'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `http-pluggy-conectar-${process.pid}-`));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { writeParameters, baseParameters } = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, req, login } = require('./_http-helpers.js');
const { loadParameters } = require('../lib/parameters.js');
const api = require('../pluggy/api.js');
const conectar = require('../pluggy/conectar.js');

const ITEM = '11111111-2222-4333-8444-555555555555';
const OUTRO = '66666666-7777-4888-8999-000000000000';

function comPluggy(extra = {}) {
  const p = baseParameters();
  p.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [], ...extra };
  return p;
}

/** @param {number} port @param {string} cookie @param {string} rota @param {any} corpo @param {Record<string,string>} [extra] */
function post(port, cookie, rota, corpo, extra = {}) {
  const body = JSON.stringify(corpo);
  return req(port, rota, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)), ...extra },
    body,
  });
}

/** @typedef {{item?: any, contas?: any[], orcamento?: any}} Dubles */

const CONTA = { id: 'a1', name: 'Conta', type: 'BANK', institution: 'Itaú', last4: '1234', balance: 10.5, currency: 'BRL' };
const ORCAMENTO = {
  budgetAccounts: [{ id: 'b1', name: 'Itaú Conta', kind: 'bank' }, { id: 'b2', name: 'Nubank Cartão', kind: 'credit-card' }],
  actualLinks: [],
};

/** Troca a API da Pluggy e a atualização de saúde por dublês; devolve o que foi chamado. */
/** @param {Dubles} [opcoes] */
function dubles({ item, contas = [CONTA], orcamento = ORCAMENTO } = /** @type {Dubles} */ ({})) {
  const chamadas = { tokens: [], items: [], saude: 0 };
  api.criarConnectToken = async (p = {}) => { chamadas.tokens.push(p); return 'tok-secreto-xyz'; };
  api.getItemStatus = async id => { chamadas.items.push(id); return item === undefined ? { id, status: 'UPDATED', connector: { id: 200, name: 'MeuPluggy' } } : item; };
  api.listarContasDoItem = async () => contas;
  conectar._deps.refreshHealth = async () => { chamadas.saude++; };
  conectar._deps.contasDoOrcamento = () => orcamento;
  return chamadas;
}

test.afterEach(() => { writeParameters(); });

test('as rotas de conexão exigem sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const rota of ['/api/pluggy/connect-token', '/api/pluggy/itens']) {
      const r = await req(port, rota, { method: 'POST' });
      assert.equal(r.status, 401, rota);
    }
  } finally { await stop(); }
});

test('as rotas de conexão recusam origem de outro site (CSRF)', async () => {
  writeParameters(comPluggy());
  const chamadas = dubles();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    for (const rota of ['/api/pluggy/connect-token', '/api/pluggy/itens']) {
      const r = await post(port, cookie, rota, { itemId: ITEM }, { 'Sec-Fetch-Site': 'cross-site' });
      assert.equal(r.status, 403, rota);
    }
    assert.equal(chamadas.tokens.length, 0);
    assert.deepEqual(loadParameters().data.pluggy.itemIds, []);
  } finally { await stop(); }
});

test('connect-token devolve só o accessToken, sem cache', async () => {
  writeParameters(comPluggy());
  const chamadas = dubles();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/connect-token', {});
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, accessToken: 'tok-secreto-xyz' });
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.deepEqual(chamadas.tokens, [{}]);
  } finally { await stop(); }
});

test('connect-token em modo de atualização só aceita item que já está na lista', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  const chamadas = dubles();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const ok = await post(port, cookie, '/api/pluggy/connect-token', { itemId: ITEM });
    assert.equal(ok.status, 200);
    assert.deepEqual(chamadas.tokens, [{ itemId: ITEM }]);
    const desconhecido = await post(port, cookie, '/api/pluggy/connect-token', { itemId: OUTRO });
    assert.equal(desconhecido.status, 400);
    assert.equal(JSON.parse(desconhecido.body).code, 'unknownItem');
    assert.equal(chamadas.tokens.length, 1);
  } finally { await stop(); }
});

test('connect-token sem credenciais da Pluggy responde erro claro', async () => {
  writeParameters(comPluggy({ clientId: '', clientSecret: '' }));
  dubles();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/connect-token', {});
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).code, 'pluggyNotConfigured');
  } finally { await stop(); }
});

test('connect-token: falha da Pluggy vira 502 sem vazar detalhe', async () => {
  writeParameters(comPluggy());
  dubles();
  api.criarConnectToken = async () => { throw new Error('Pluggy /connect_token → 500 tok-secreto-xyz'); };
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/connect-token', {});
    assert.equal(r.status, 502);
    assert.equal(r.body.includes('tok-secreto-xyz'), false);
    assert.equal(JSON.parse(r.body).code, 'pluggyUnavailable');
  } finally { await stop(); }
});

test('itens: valida na API, grava em pluggy.itemIds e atualiza a saúde', async () => {
  writeParameters(comPluggy({ itemIds: [OUTRO] }));
  const chamadas = dubles();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    assert.equal(r.status, 200);
    const corpo = JSON.parse(r.body);
    assert.equal(corpo.ok, true);
    assert.equal(corpo.item.id, ITEM);
    assert.equal(corpo.item.status, 'UPDATED');
    assert.deepEqual(corpo.item.accounts, [CONTA]);
    assert.equal('syncing' in corpo.item, false);
    assert.equal(corpo.added, true);
    assert.deepEqual(loadParameters().data.pluggy.itemIds, [OUTRO, ITEM]);
    assert.equal(chamadas.saude, 1);
    assert.equal(r.body.includes('tok-secreto-xyz'), false);
  } finally { await stop(); }
});

test('itens: o mesmo itemId duas vezes não duplica', async () => {
  writeParameters(comPluggy());
  dubles();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const a = await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    const b = await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    assert.equal(JSON.parse(a.body).added, true);
    assert.equal(b.status, 200);
    assert.equal(JSON.parse(b.body).added, false);
    assert.deepEqual(loadParameters().data.pluggy.itemIds, [ITEM]);
  } finally { await stop(); }
});

test('itens: aceita item de qualquer conector (instituição) e o põe na lista', async () => {
  writeParameters(comPluggy());
  dubles({ item: { id: ITEM, status: 'UPDATED', connector: { id: 201, name: 'Outro banco' } } });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    assert.equal(r.status, 200);
    assert.deepEqual(loadParameters().data.pluggy.itemIds, [ITEM]);
  } finally { await stop(); }
});

test('itens: item que a Pluggy não enxerga é recusado', async () => {
  writeParameters(comPluggy());
  dubles({ item: null });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).code, 'itemNotFound');
    assert.deepEqual(loadParameters().data.pluggy.itemIds, []);
  } finally { await stop(); }
});

test('itens: corpo inválido (sem itemId, não-UUID, campo extra) é recusado', async () => {
  writeParameters(comPluggy());
  const chamadas = dubles();
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    for (const corpo of [{}, { itemId: 7 }, { itemId: '../x' }, { itemId: ITEM, extra: 1 }]) {
      const r = await post(port, cookie, '/api/pluggy/itens', corpo);
      assert.equal(r.status, 400, JSON.stringify(corpo));
      assert.equal(JSON.parse(r.body).code, 'invalidItemBody');
    }
    assert.equal(chamadas.items.length, 0);
  } finally { await stop(); }
});

test('itens: não lê a configuração nem os vínculos do Actual para montar a lista', async () => {
  writeParameters(comPluggy());
  dubles();
  let leituras = 0;
  conectar._deps.contasDoOrcamento = () => { leituras++; return ORCAMENTO; };
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    assert.equal(r.status, 200);
    assert.equal(leituras, 0);
  } finally { await stop(); }
});

test('itens: falha de atualização da saúde não desfaz o registro', async () => {
  writeParameters(comPluggy());
  dubles();
  conectar._deps.refreshHealth = async () => { throw new Error('boom'); };
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    assert.equal(r.status, 200);
    assert.deepEqual(loadParameters().data.pluggy.itemIds, [ITEM]);
  } finally { await stop(); }
});

test('pluggy/conectar.js nunca escreve segredo no servidor do Actual', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'pluggy', 'conectar.js'), 'utf8');
  assert.doesNotMatch(fonte, /secret-set|pluggyai_itemIds|internal\.send/);
  assert.doesNotMatch(fonte, /MEUPLUGGY_CONNECTOR_ID|wrongConnector|syncing/);
});

test('CSP: só a página de Configuração libera o CDN e o iframe do widget da Pluggy', async () => {
  writeParameters(comPluggy());
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const cfg = await req(port, '/configuracao', { headers: { Cookie: cookie } });
    const csp = String(cfg.headers['content-security-policy']);
    assert.match(csp, /script-src 'self' https:\/\/cdn\.pluggy\.ai;/);
    assert.match(csp, /frame-src https:\/\/connect\.pluggy\.ai;/);
    for (const pagina of ['/agendamentos', '/login']) {
      const r = await req(port, pagina, { headers: { Cookie: cookie } });
      assert.equal(r.status, 200, pagina);
      const outro = String(r.headers['content-security-policy']);
      assert.doesNotMatch(outro, /pluggy/, pagina);
      assert.match(outro, /script-src 'self';/, pagina);
    }
  } finally { await stop(); }
});
