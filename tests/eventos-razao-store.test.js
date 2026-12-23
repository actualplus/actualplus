'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const { createEventosRazaoStore } = require('../actual/eventos-razao-store.js');

const dbDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eventos-razao-db-'));
const ORCAMENTO = 'orcamento-sintetico';

/** @param {string} dbDirPath @param {() => string} [agora] */
function criarBanco(dbDirPath = dbDir(), agora = () => '2026-06-10T12:00:00.000Z') {
  const db = openDatabase(path.join(dbDirPath, 'a.sqlite'));
  const store = createEventosRazaoStore({ db, agora });
  return { db, store };
}

function evento(over = {}) {
  return {
    orcamento: ORCAMENTO,
    entidade: 'lancamento',
    entidadeId: 'tx-1',
    operacao: 'update',
    camposAlterados: ['category'],
    antes: { amount: 0, category: null },
    depois: { category: 'cat-1' },
    ator: 'system',
    proveniencia: 'teste',
    chaveIdempotencia: 'chave-1',
    ...over,
  };
}

test('A01.1 registra antes/depois e a presença de campo distinta de null', () => {
  const { db, store } = criarBanco();
  const intencao = store.registrarIntencao(evento());

  assert.equal(intencao.estado, 'intent');
  assert.equal(intencao.nova, true);
  const pagina = store.listar({ orcamento: ORCAMENTO });
  assert.equal(pagina.estado, 'ok');
  assert.equal(pagina.eventos.length, 1);
  const [linha] = pagina.eventos;
  assert.equal(linha.entidadeId, 'tx-1');
  assert.equal(linha.operacao, 'update');
  assert.deepEqual(linha.camposAlterados, ['category']);
  assert.deepEqual(linha.antes, { amount: 0, category: null });
  assert.deepEqual(linha.depois, { category: 'cat-1' });

  const confirmada = store.confirmar('chave-1');
  assert.equal(confirmada, true);
  const [depois] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(depois.estado, 'committed');
  assert.ok(depois.confirmadoEm);
  db.close();
});

test('A01.2 retry com a mesma chave não duplica o evento', () => {
  const { db, store } = criarBanco();
  const primeira = store.registrarIntencao(evento());
  const segunda = store.registrarIntencao(evento({ depois: { category: 'outra' } }));

  assert.equal(segunda.nova, false);
  assert.equal(segunda.id, primeira.id);
  assert.equal(segunda.seq, primeira.seq);
  assert.equal(store.listar({ orcamento: ORCAMENTO }).eventos.length, 1);
  db.close();
});

test('X10 cobertura fica indisponível antes da primeira captura', () => {
  const { db, store } = criarBanco();
  const antes = store.cobertura('razao', ORCAMENTO);
  assert.equal(antes.estado, 'unavailable');
  assert.equal(antes.inicioCaptura, null);

  store.registrarIntencao(evento());
  const depois = store.cobertura('razao', ORCAMENTO);
  assert.equal(depois.estado, 'ok');
  assert.equal(depois.inicioCaptura, '2026-06-10T12:00:00.000Z');
  db.close();
});

test('A01.5 janela anterior ao início da captura devolve indisponível', () => {
  let agora = '2026-06-10T12:00:00.000Z';
  const { db, store } = criarBanco(dbDir(), () => agora);
  store.registrarIntencao(evento());
  agora = '2026-06-11T12:00:00.000Z';

  const anterior = store.listar({ orcamento: ORCAMENTO, ate: '2026-06-09T23:59:59.999Z' });
  assert.equal(anterior.estado, 'unavailable');
  assert.equal(anterior.eventos.length, 0);
  assert.equal(anterior.inicioCaptura, '2026-06-10T12:00:00.000Z');

  const dentro = store.listar({ orcamento: ORCAMENTO, desde: '2026-06-10T12:00:00.000Z' });
  assert.equal(dentro.estado, 'ok');
  assert.equal(dentro.eventos.length, 1);
  db.close();
});

test('X15 zero, null e ausência sobrevivem no antes/depois', () => {
  const { db, store } = criarBanco();
  store.registrarIntencao(evento({
    chaveIdempotencia: 'zero-null-ausente',
    antes: { amount: 0, category: null },
    depois: { amount: 0, category: null, notes: undefined },
  }));
  const [linha] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(linha.antes.amount, 0);
  assert.equal(linha.antes.category, null);
  assert.ok(Object.hasOwn(linha.antes, 'category'));
  assert.equal(linha.depois.amount, 0);
  assert.equal(linha.depois.category, null);
  assert.ok(Object.hasOwn(linha.depois, 'category'));
  assert.equal(Object.hasOwn(linha.depois, 'notes'), false);
  db.close();
});

test('X17 intenção sem confirmação fica como lacuna identificável', () => {
  const { db, store } = criarBanco();
  store.registrarIntencao(evento({ chaveIdempotencia: 'crash' }));
  const [linha] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(linha.estado, 'intent');
  assert.equal(linha.confirmadoEm, null);
  db.close();
});

test('A01.3 marcarFalha registra failed sem confirmar a intenção', () => {
  const { db, store } = criarBanco();
  store.registrarIntencao(evento({ chaveIdempotencia: 'falha' }));
  assert.equal(store.marcarFalha('falha'), true);
  const [linha] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(linha.estado, 'failed');
  assert.equal(linha.confirmadoEm, null);
  assert.equal(store.marcarFalha('nao-existe'), false);
  db.close();
});

test('ignorar registra no-op sem confirmar mutação e o evento fica fora das alterações', () => {
  const { db, store } = criarBanco();
  store.registrarIntencao(evento({ chaveIdempotencia: 'no-op', operacao: 'import' }));
  assert.equal(store.ignorar('no-op'), true);
  assert.equal(store.ignorar('no-op'), false, 'no-op já resolvido não muda de novo');

  const alteracoes = store.listar({ orcamento: ORCAMENTO });
  assert.equal(alteracoes.eventos.length, 0, 'no-op não é alteração do razão');
  const [linha] = store.listar({ orcamento: ORCAMENTO, incluirIgnorados: true }).eventos;
  assert.equal(linha.estado, 'skipped');
  assert.ok(linha.confirmadoEm, 'o no-op foi resolvido, não é lacuna de crash');
  db.close();
});

test('ignorar não rebaixa evento já confirmado', () => {
  const { db, store } = criarBanco();
  store.registrarIntencao(evento({ chaveIdempotencia: 'ja-confirmado' }));
  store.confirmar('ja-confirmado');
  assert.equal(store.ignorar('ja-confirmado'), false);
  const [linha] = store.listar({ orcamento: ORCAMENTO }).eventos;
  assert.equal(linha.estado, 'committed');
  db.close();
});

test('listar pagina por keyset de seq no orçamento', () => {
  const { db, store } = criarBanco();
  for (let i = 1; i <= 3; i++) {
    store.registrarIntencao(evento({ chaveIdempotencia: `k-${i}`, entidadeId: `tx-${i}` }));
  }
  const primeira = store.listar({ orcamento: ORCAMENTO, limite: 2 });
  assert.deepEqual(primeira.eventos.map(e => e.entidadeId), ['tx-1', 'tx-2']);
  assert.equal(primeira.temMais, true);
  const segunda = store.listar({ orcamento: ORCAMENTO, depoisSeq: primeira.proximoSeq, limite: 2 });
  assert.deepEqual(segunda.eventos.map(e => e.entidadeId), ['tx-3']);
  assert.equal(segunda.temMais, false);
  assert.equal(store.listar({ orcamento: 'outro' }).eventos.length, 0);
  db.close();
});

test('consulta por aliases do mesmo orçamento une as chaves antigas e isola os demais', () => {
  const { db, store } = criarBanco();
  store.registrarIntencao(evento({ orcamento: 'Casa', chaveIdempotencia: 'k-antigo',
    entidadeId: 'tx-antes', criadoEm: '2026-06-01T10:00:00.000Z' }));
  store.registrarIntencao(evento({ orcamento: 'grupo-casa', chaveIdempotencia: 'k-resolvido',
    entidadeId: 'tx-depois', criadoEm: '2026-06-10T10:00:00.000Z' }));
  store.registrarIntencao(evento({ orcamento: 'Outra', chaveIdempotencia: 'k-outra',
    entidadeId: 'tx-alheia', criadoEm: '2026-06-05T10:00:00.000Z' }));

  const mesmaTrilha = store.consultarAlteracoes({ orcamentos: ['Casa', 'grupo-casa'],
    desde: '2026-05-30T00:00:00.000Z' });
  assert.deepEqual(mesmaTrilha.eventos.map(item => item.entidadeId), ['tx-antes', 'tx-depois']);
  assert.equal(mesmaTrilha.inicioCaptura, '2026-06-01T10:00:00.000Z',
    'o marco é o primeiro entre as chaves do mesmo orçamento');
  assert.equal(mesmaTrilha.parcial, true, 'janela anterior ao primeiro marco continua parcial');
  assert.deepEqual(store.consultarAlteracoes({ orcamentos: ['Casa'] }).eventos.map(item => item.entidadeId),
    ['tx-antes']);
  assert.deepEqual(store.consultarAlteracoes({ orcamentos: ['Casa', 'grupo-casa'],
    lancamentoId: 'tx-alheia' }).eventos, [], 'alias não abre o orçamento alheio');
  assert.throws(() => store.consultarAlteracoes({ orcamentos: ['Casa', ''] }), /orçamento inválido/);
  db.close();
});

test('migração 009 é aditiva sobre banco na versão 008 e preserva dados', () => {
  const dir = dbDir();
  const dbPath = path.join(dir, 'a.sqlite');
  const migrations = path.join(dir, 'migrations');
  fs.mkdirSync(migrations, { recursive: true });
  for (const file of fs.readdirSync(path.join(__dirname, '..', 'db', 'migrations'))) {
    if (Number(file.slice(0, 3)) <= 8) {
      fs.copyFileSync(path.join(__dirname, '..', 'db', 'migrations', file), path.join(migrations, file));
    }
  }

  const antigo = openDatabase(dbPath, { migrationsDir: migrations });
  antigo.prepare("INSERT INTO documentos VALUES ('preservado', 1, '{\"x\":1}', '2026-06-01T00:00:00.000Z')").run();
  antigo.close();

  const atual = openDatabase(dbPath);
  const versao = atual.prepare('SELECT max(versao) AS v FROM schema_migrations').get().v;
  // A abertura com o diretório real aplica todas as migrações seguintes; o que
  // este teste prova é que a 009 roda sobre a 008 sem perder o banco anterior.
  assert.ok(versao >= 9, `esperava ao menos a versão 9, veio ${versao}`);
  assert.deepEqual(atual.prepare('SELECT nome, conteudo FROM documentos').all(),
    [{ nome: 'preservado', conteudo: '{"x":1}' }]);
  assert.ok(atual.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'eventos_razao'").get());
  assert.ok(atual.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cobertura_captura'").get());
  atual.close();
});
