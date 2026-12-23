'use strict';
// @ts-check
require('./_setup');

/**
 * Cache de resposta das rotas de tela (daemon/response-cache.js): a resposta
 * guardada só vale enquanto nada que entra nela mudou — banco, arquivos do
 * CACHE_DIR, data, geração — e por no máximo 30 min.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createResponseCache, etagOf, matchesEtag, MAX_AGE_MS } = require('../daemon/response-cache.js');
const { openDatabase, geracaoAtual } = require('../lib/db.js');
const { createDocumentStore } = require('../lib/document-store.js');

/**
 * Pasta de cache com um store e um banco, relógio e data controlados pelo teste.
 * @param {{maxEntries?: number}} [opcoes]
 */
function cenario(opcoes = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resp-cache-'));
  const db = path.join(dir, 'orcamento', 'db.sqlite');
  fs.mkdirSync(path.dirname(db));
  fs.writeFileSync(db, 'v1');
  fs.writeFileSync(path.join(dir, 'parameters.json'), '{}');
  fs.writeFileSync(path.join(dir, 'telemetry.json'), '{}');
  fs.writeFileSync(path.join(dir, 'sessions.json'), '{}');
  const relogio = { agora: 1_000_000, hoje: '2026-10-08' };
  const cache = createResponseCache({
    cacheDir: dir, dbPath: () => db, today: () => relogio.hoje, now: () => relogio.agora,
    ...opcoes,
  });
  let calculos = 0;
  const montar = async () => { calculos++; return JSON.stringify({ ok: true, n: calculos }); };
  return { dir, db, relogio, cache, montar, calculos: () => calculos };
}

/** Grava o arquivo com mtime claramente diferente (o teste roda no mesmo milissegundo). */
function tocar(file, conteudo) {
  fs.writeFileSync(file, conteudo);
  const t = new Date(Date.now() + 5000);
  fs.utimesSync(file, t, t);
}

test('mesma chave sob os mesmos dados: calcula uma vez', async () => {
  const c = cenario();
  const a = await c.cache.get('/api/dashboard?2026-10', c.montar);
  const b = await c.cache.get('/api/dashboard?2026-10', c.montar);
  assert.equal(c.calculos(), 1);
  assert.equal(b.body, a.body);
  assert.equal(b.etag, etagOf(a.body));
});

test('chaves diferentes (outro mês) não se misturam', async () => {
  const c = cenario();
  await c.cache.get('/api/dashboard?2026-10', c.montar);
  await c.cache.get('/api/dashboard?2026-09', c.montar);
  assert.equal(c.calculos(), 2);
});

test('banco gravado, store gravado, geração e data invalidam', async () => {
  const c = cenario();
  const chave = '/api/horizonte';
  await c.cache.get(chave, c.montar);

  tocar(c.db, 'v2');
  await c.cache.get(chave, c.montar);
  assert.equal(c.calculos(), 2, 'banco');

  tocar(path.join(c.dir, 'parameters.json'), '{"x":1}');
  await c.cache.get(chave, c.montar);
  assert.equal(c.calculos(), 3, 'arquivo do CACHE_DIR');

  fs.writeFileSync(path.join(c.dir, 'bills.json'), '{}');
  await c.cache.get(chave, c.montar);
  assert.equal(c.calculos(), 3, 'arquivo irrelevante não invalida');

  c.cache.bump();
  await c.cache.get(chave, c.montar);
  assert.equal(c.calculos(), 4, 'geração');

  c.relogio.hoje = '2026-10-09';
  await c.cache.get(chave, c.montar);
  assert.equal(c.calculos(), 5, 'virada do dia');
});

test('gravação num store migrado para o SQLite invalida, com o banco ainda aberto', async () => {
  const config = require('../config/config.js');
  const { loansStore } = require('../actual/loans-store.js');
  const record = () => loansStore.recordBatch({
    attemptedAt: new Date().toISOString(), successes: new Map([['item', []]]), failures: new Map(),
  });
  const cache = createResponseCache({
    cacheDir: config.CACHE_DIR, dbPath: () => null, today: () => '2026-10-08',
    geracao: () => geracaoAtual(),
  });
  let calculos = 0;
  const montar = async () => { calculos++; return JSON.stringify(loansStore.read()); };
  record();
  await cache.get('/api/dividas', montar);
  await cache.get('/api/dividas', montar);
  assert.equal(calculos, 1, 'ler o store não invalida');
  for (let i = 2; i <= 4; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    record();
    await cache.get('/api/dividas', montar);
    assert.equal(calculos, i, 'gravação');
  }
});

test('telemetria, sessões, temporário e .bak não invalidam', async () => {
  const c = cenario();
  const chave = '/api/horizonte';
  await c.cache.get(chave, c.montar);
  tocar(path.join(c.dir, 'telemetry.json'), '{"a":1}');
  tocar(path.join(c.dir, 'sessions.json'), '{"a":1}');
  fs.writeFileSync(path.join(c.dir, 'state.json.tmp'), 'x');
  fs.writeFileSync(path.join(c.dir, 'state.json.bak'), 'x');
  fs.writeFileSync(path.join(c.dir, 'import-rule-learning.sqlite-shm'), 'x');
  await c.cache.get(chave, c.montar);
  assert.equal(c.calculos(), 1);
});

test('evento no banco único não invalida; só o dado de tela muda a impressão', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resp-cache-db-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  fs.writeFileSync(path.join(dir, 'parameters.json'), '{}');
  const cache = createResponseCache({
    cacheDir: dir, dbPath: () => null, today: () => '2026-10-08',
    geracao: () => geracaoAtual(db),
  });
  let calculos = 0;
  const montar = async () => { calculos++; return JSON.stringify({ ok: true, n: calculos }); };
  await cache.get('/api/horizonte', montar);
  db.prepare(`INSERT INTO telemetria_hist(dia, aparelho, categoria, rota, n, soma_ms, max_ms, histograma, bytes)
    VALUES ('2026-10-08', '', 'servidor', '/api/x', 1, 1, 1, '[1,0,0,0,0,0,0,0,0,0,0,0]', 1)`).run();
  db.prepare(`INSERT INTO sessoes(chave, criada_em, renovada_em, expira_em, epoca)
    VALUES ('abc', 1, 1, 9e15, 'e')`).run();
  db.prepare(`INSERT INTO mcp_acessos(em, cliente, ferramenta, ok, duracao_ms)
    VALUES ('2026-10-08T10:00:00.000Z', 'c', 't', 1, 1)`).run();
  db.prepare(`INSERT INTO notificacoes(id, chave, tipo, tom, titulo, criado_em, atualizado_em, visto_em)
    VALUES ('0123456789abcdef0123', 'k', 'push', 'info', 't', '2026-10-08T10:00:00.000Z',
      '2026-10-08T10:00:00.000Z', '2026-10-08T10:00:00.000Z')`).run();
  db.prepare(`INSERT INTO pergunte_uso(mes, perguntas, tokens_in, tokens_out)
    VALUES ('2026-10', 1, 1, 1)`).run();
  await cache.get('/api/horizonte', montar);
  assert.equal(calculos, 1, 'tabelas de evento não mudam tela');
  db.prepare(`INSERT INTO documentos VALUES ('tela', 1, '{}', '2026-10-08T10:00:00.000Z')`).run();
  await cache.get('/api/horizonte', montar);
  assert.equal(calculos, 2, 'documento de tela invalida');
});

test('o contador de geração sobe a cada gravação, mesmo no mesmo milissegundo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resp-cache-token-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  const store = /** @param {string} nome */ (nome) => createDocumentStore({
    nome, versao: 1, padrao: () => ({}), db,
  });
  const a = store('a');
  const b = store('b');
  const realNow = Date.now;
  const relogio = { agora: 1_000_000 };
  Date.now = () => relogio.agora;
  try {
    const inicial = geracaoAtual(db);
    a.gravar({ v: 1 });
    const depoisDeA = geracaoAtual(db);
    b.gravar({ v: 1 });
    assert.ok(depoisDeA > inicial);
    assert.ok(geracaoAtual(db) > depoisDeA, 'duas gravações no mesmo milissegundo');
    relogio.agora = 900_000;
    a.gravar({ v: 2 });
    assert.ok(geracaoAtual(db) > depoisDeA);
  } finally {
    Date.now = realNow;
    db.close();
  }
});

test('a resposta guardada vence em 30 min mesmo sem mudança nos dados', async () => {
  const c = cenario();
  await c.cache.get('/api/horizonte', c.montar);
  c.relogio.agora += MAX_AGE_MS - 1;
  await c.cache.get('/api/horizonte', c.montar);
  assert.equal(c.calculos(), 1);
  c.relogio.agora += 1;
  await c.cache.get('/api/horizonte', c.montar);
  assert.equal(c.calculos(), 2);
});

test('pedidos simultâneos da mesma chave esperam o mesmo cálculo', async () => {
  const c = cenario();
  /** @type {(v: string) => void} */
  let solta = () => {};
  let calculos = 0;
  const lento = () => { calculos++; return new Promise((resolve) => { solta = resolve; }); };
  const a = c.cache.get('/api/forecast', lento);
  const b = c.cache.get('/api/forecast', lento);
  solta('{"ok":true}');
  assert.deepEqual(await a, await b);
  assert.equal(calculos, 1);
});

test('resposta que o chamador marca como não guardável é recalculada no pedido seguinte', async () => {
  const c = cenario();
  const incompleta = { store: () => false };
  const a = await c.cache.get('/api/dashboard?2026-10', c.montar, incompleta);
  const b = await c.cache.get('/api/dashboard?2026-10', c.montar, incompleta);
  assert.equal(c.calculos(), 2);
  assert.notEqual(b.body, a.body);
  // a completa que vem depois fica guardada normalmente
  await c.cache.get('/api/dashboard?2026-10', c.montar);
  await c.cache.get('/api/dashboard?2026-10', c.montar);
  assert.equal(c.calculos(), 3);
});

test('erro não fica guardado: o pedido seguinte calcula de novo', async () => {
  const c = cenario();
  await assert.rejects(c.cache.get('/api/forecast', async () => { throw new Error('banco ilegível'); }));
  const ok = await c.cache.get('/api/forecast', c.montar);
  assert.equal(JSON.parse(ok.body).ok, true);
});

test('dado que muda durante o cálculo não é guardado sob a impressão nova', async () => {
  const c = cenario();
  /** @type {(v: string) => void} */
  let solta = () => {};
  const pendente = c.cache.get('/api/forecast', () => new Promise((resolve) => { solta = resolve; }));
  c.cache.bump();
  solta('{"velho":true}');
  await pendente;
  const depois = await c.cache.get('/api/forecast', c.montar);
  assert.equal(JSON.parse(depois.body).n, 1, 'recalculado sob a geração nova');
});

test('entradas são limitadas: a mais antiga sai quando uma nova entra', async () => {
  const c = cenario({ maxEntries: 2 });
  await c.cache.get('/a', c.montar);
  await c.cache.get('/b', c.montar);
  await c.cache.get('/c', c.montar);
  assert.equal(c.calculos(), 3);
  await c.cache.get('/a', c.montar);
  assert.equal(c.calculos(), 4, '/a era a mais antiga e foi descartada');
  await c.cache.get('/a', c.montar);
  assert.equal(c.calculos(), 4, '/a voltou ao mapa');
});

test('entrada vencida sai do mapa ao ser consultada, em vez de empurrar a recém-calculada', async () => {
  const c = cenario({ maxEntries: 2 });
  await c.cache.get('/a', c.montar);
  await c.cache.get('/b', c.montar);
  c.relogio.agora += MAX_AGE_MS;
  await c.cache.get('/a', c.montar);
  await c.cache.get('/c', c.montar);
  // /a venceu e foi recalculada; se a vencida tivesse ficado na posição antiga,
  // seria ela (e não /b) a descartada, e o pedido abaixo recalcularia de novo.
  await c.cache.get('/a', c.montar);
  assert.equal(c.calculos(), 4);
});

test('If-None-Match: casa a ETag, com W/ e com o sufixo de compressão do proxy', () => {
  const etag = etagOf('{"ok":true}');
  assert.equal(matchesEtag(etag, etag), true);
  assert.equal(matchesEtag(`W/${etag}`, etag), true);
  assert.equal(matchesEtag(etag.replace(/"$/, '-zstd"'), etag), true);
  assert.equal(matchesEtag(`"outra", ${etag.replace(/"$/, '-gzip"')}`, etag), true);
  assert.equal(matchesEtag('"outra"', etag), false);
  assert.equal(matchesEtag(undefined, etag), false);
});
