'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FONTE_URL, REFRESH_DAYS, parseParticipantesCsv, validarBancos,
  fetchParticipantesBancos, refreshBancosBcb,
} = require('../integrations/bcb/bancos.js');
const { createBancosBcbStore, bancosBcbStore } = require('../lib/bancos-bcb.js');
const { nomeLegivel, bancoPorCompe } = require('../pluggy/compe.js');
const { esquecerDocumentos } = require('./_documentos.js');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'bcb', 'participantes-str.csv'), 'utf8');
const versionado = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'pluggy', 'bancos-bcb.json'), 'utf8'));
const entrada = (nome = 'BANCO TESTE S.A.') => ({ ispb: '00000000', nomeReduzido: nome, nomeExtenso: nome });
const listaValida = () => Object.fromEntries(
  Array.from({ length: 300 }, (_, i) => [String(i + 1).padStart(3, '0'), entrada()]));

test('parseParticipantesCsv remove BOM, lê aspas e vírgulas, ignora n/a e normaliza o código', () => {
  const bancos = parseParticipantesCsv(fixture);
  assert.deepEqual(Object.keys(bancos).sort(), ['001', '104', '352']);
  assert.deepEqual(bancos['104'], {
    ispb: '00360305',
    nomeReduzido: 'CAIXA ECONOMICA FEDERAL',
    nomeExtenso: 'CAIXA ECONOMICA FEDERAL, "CAIXA"',
  });
  assert.equal(bancos['001'].nomeReduzido, 'BCO DO BRASIL S.A.');
  assert.equal(bancos['352'].nomeReduzido, 'SANTANDER CTVM S.A.');
});

test('serializarDocumento grava chaves ordenadas de forma determinística', () => {
  const { serializarDocumento } = require('../tools/atualizar-bancos-bcb.js');
  const a = { fonte: FONTE_URL, atualizadoEm: '2026-12-17',
    bancos: { '352': entrada('C'), '001': entrada('A'), '104': entrada('B') } };
  const b = { fonte: FONTE_URL, atualizadoEm: '2026-12-17',
    bancos: { '104': entrada('B'), '352': entrada('C'), '001': entrada('A') } };
  const texto = serializarDocumento(a);
  assert.equal(texto, serializarDocumento(b));
  const codigos = [...texto.matchAll(/^    "(\d{3})":/gm)].map(m => m[1]);
  assert.deepEqual(codigos, ['001', '104', '352']);
  assert.deepEqual(JSON.parse(texto), a);
});

test('validarBancos exige pelo menos 300 códigos e os bancos 001 e 104', () => {
  assert.doesNotThrow(() => validarBancos(listaValida()));
  assert.throws(() => validarBancos(Object.fromEntries(
    Array.from({ length: 299 }, (_, i) => [String(i + 1).padStart(3, '0'), entrada()]))), /300/);
  const sem104 = listaValida();
  sem104['301'] = entrada();
  delete sem104['104'];
  assert.throws(() => validarBancos(sem104), /104/);
  const sem001 = Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => [String(i + 2).padStart(3, '0'), entrada()]));
  assert.throws(() => validarBancos(sem001), /001/);
});

test('nomeLegivel deriva o nome do BCB no padrão pedido, preservando siglas', () => {
  assert.equal(nomeLegivel('BCO DO BRASIL S.A.'), 'Banco do Brasil');
  assert.equal(nomeLegivel('CAIXA ECONOMICA FEDERAL'), 'Caixa Economica Federal');
  assert.equal(nomeLegivel('SANTANDER CTVM S.A.'), 'Santander CTVM');
  assert.equal(nomeLegivel('NU PAGAMENTOS - IP'), 'Nu Pagamentos');
  assert.equal(nomeLegivel('BANCO XP S.A.'), 'Banco XP');
  assert.equal(nomeLegivel('BCO BRB - IP'), 'Banco BRB');
  assert.equal(nomeLegivel('BANCO C6 S.A.'), 'Banco C6');
  assert.equal(nomeLegivel('BTG PACTUAL IP LTDA.'), 'BTG Pactual');
  assert.equal(nomeLegivel('XP INVESTIMENTOS S/A'), 'XP Investimentos');
});

test('o JSON versionado é válido, tem >= 300 códigos, 001 e 104 e nomes do BCB', () => {
  assert.equal(versionado.fonte, FONTE_URL);
  assert.match(versionado.atualizadoEm, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Object.keys(versionado.bancos).length >= 300);
  assert.doesNotThrow(() => validarBancos(versionado.bancos));
  assert.match(versionado.bancos['104'].nomeReduzido, /CAIXA ECONOMICA FEDERAL/);
  assert.equal(bancoPorCompe('104'), 'Caixa Economica Federal');
  assert.equal(bancoPorCompe('352'), nomeLegivel(versionado.bancos['352'].nomeReduzido));
  assert.notEqual(bancoPorCompe('352'), 'Toro Investimentos');
});

test('lista em cache válida prevalece sobre a versionada', t => {
  t.after(() => esquecerDocumentos('bancos-bcb'));
  const lista = listaValida();
  lista['352'] = entrada('BANCO DO CACHE S.A.');
  bancosBcbStore.write({
    schemaVersion: 1, tentadoEm: new Date().toISOString(), atualizadoEm: '2026-12-17',
    fonte: FONTE_URL, bancos: lista,
  });
  assert.equal(bancoPorCompe('352'), 'Banco do Cache');
});

test('fetchParticipantesBancos baixa o CSV e usa noRetry, sem rede nos testes', async () => {
  const [header] = fixture.split(/\r?\n/);
  const csvGrande = [header, ...Array.from({ length: 300 }, (_, i) => {
    const codigo = i + 1;
    return `00000000,BANCO ${codigo} S.A.,${codigo},Sim,RSFN,BANCO ${codigo} S.A.,01/01/2000`;
  })].join('\r\n');
  /** @type {{url:string, opts:any}} */
  let chamada = { url: '', opts: {} };
  const doc = await fetchParticipantesBancos({
    now: new Date('2026-12-17T15:00:00Z'),
    requestImpl: async (url, opts) => {
      chamada = { url, opts };
      return { status: 200, body: csvGrande };
    },
  });
  assert.equal(chamada.url, FONTE_URL);
  assert.equal(chamada.opts.noRetry, true);
  assert.equal(doc.fonte, FONTE_URL);
  assert.equal(doc.atualizadoEm, '2026-12-17');
  assert.equal(Object.keys(doc.bancos).length, 300);
  assert.equal(doc.bancos['104'].nomeReduzido, 'BANCO 104 S.A.');
});

test('fetchParticipantesBancos recusa status != 200', async () => {
  await assert.rejects(() => fetchParticipantesBancos({
    requestImpl: async () => ({ status: 503, body: '' }),
  }), /503/);
});

test('refreshBancosBcb atualiza cache válido e só tenta de novo após 30 dias', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-bcb-refresh-'));
  const store = createBancosBcbStore({ filePath: path.join(dir, 'bancos-bcb.json'), db: require('./_documentos').dbFor(path.join(dir, 'bancos-bcb.json')) });
  const lista = listaValida();
  const doc = { fonte: FONTE_URL, atualizadoEm: '2026-12-17', bancos: lista };
  const agora = new Date('2026-12-17T12:00:00Z');
  let chamadas = 0;
  const fetchBancos = async () => { chamadas += 1; return doc; };
  const avisos = [];
  const warn = msg => avisos.push(msg);

  const r1 = await refreshBancosBcb({ store, fetchBancos, now: agora, warn });
  assert.equal(r1.status, 'updated');
  assert.equal(store.read().atualizadoEm, '2026-12-17');
  assert.deepEqual(Object.keys(store.read().bancos).length, 300);

  const r2 = await refreshBancosBcb({
    store, fetchBancos, warn,
    now: new Date(agora.getTime() + (REFRESH_DAYS - 1) * 86400e3),
  });
  assert.equal(r2.status, 'skipped');
  assert.equal(chamadas, 1);
  assert.deepEqual(avisos, []);

  const r3 = await refreshBancosBcb({
    store, fetchBancos, warn,
    now: new Date(agora.getTime() + (REFRESH_DAYS + 1) * 86400e3),
  });
  assert.equal(r3.status, 'updated');
  assert.equal(chamadas, 2);
});

test('refreshBancosBcb: falha preserva a última lista, avisa uma vez e não retenta em laço', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-bcb-falha-'));
  const filePath = path.join(dir, 'bancos-bcb.json');
  const store = createBancosBcbStore({ filePath, db: require('./_documentos').dbFor(filePath) });
  const anterior = listaValida();
  anterior['352'] = entrada('BANCO ANTERIOR S.A.');
  const agora = new Date('2026-12-17T12:00:00Z');
  store.write({
    schemaVersion: 1, tentadoEm: new Date(agora.getTime() - 40 * 86400e3).toISOString(),
    atualizadoEm: '2026-11-01', fonte: FONTE_URL, bancos: anterior,
  });
  let tentativas = 0;
  const avisos = [];
  const opts = {
    store, now: agora, warn: msg => avisos.push(msg),
    fetchBancos: async () => { tentativas += 1; throw new Error('BCB fora do ar'); },
  };

  const r1 = await refreshBancosBcb(opts);
  assert.equal(r1.status, 'failed');
  assert.match(r1.error, /fora do ar/);
  assert.equal(tentativas, 1);
  assert.equal(avisos.length, 1);
  assert.equal(store.read().bancos['352'].nomeReduzido, 'BANCO ANTERIOR S.A.');
  assert.equal(store.read().atualizadoEm, '2026-11-01');

  const r2 = await refreshBancosBcb({ ...opts, now: new Date(agora.getTime() + 3600e3) });
  assert.equal(r2.status, 'skipped');
  assert.equal(tentativas, 1);
  assert.equal(avisos.length, 1);
});

test('refreshBancosBcb: lista baixada inválida é rejeitada e preserva a anterior', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-bcb-invalida-'));
  const filePath = path.join(dir, 'bancos-bcb.json');
  const store = createBancosBcbStore({ filePath, db: require('./_documentos').dbFor(filePath) });
  const anterior = listaValida();
  const agora = new Date('2026-12-17T12:00:00Z');
  store.write({
    schemaVersion: 1, tentadoEm: new Date(agora.getTime() - 40 * 86400e3).toISOString(),
    atualizadoEm: '2026-11-01', fonte: FONTE_URL, bancos: anterior,
  });
  const avisos = [];
  const r = await refreshBancosBcb({
    store, now: agora, warn: msg => avisos.push(msg),
    fetchBancos: async () => ({ fonte: FONTE_URL, atualizadoEm: '2026-12-17', bancos: { '104': entrada() } }),
  });
  assert.equal(r.status, 'failed');
  assert.equal(avisos.length, 1);
  assert.equal(Object.keys(store.read().bancos).length, 300);
  assert.equal(store.read().atualizadoEm, '2026-11-01');
});
