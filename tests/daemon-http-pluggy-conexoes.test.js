'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `http-pluggy-conexoes-${process.pid}-`));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { writeParameters, baseParameters } = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, req, login } = require('./_http-helpers.js');
const { loadParameters } = require('../lib/parameters.js');
const { loadState, saveState } = require('../lib/utils.js');
const api = require('../pluggy/api.js');
const conectar = require('../pluggy/conectar.js');
const investments = require('../pluggy/investments.js');
const originalFetchItemInvestments = investments.fetchItemInvestments;

const ITEM = '11111111-2222-4333-8444-555555555555';
const OUTRO = '66666666-7777-4888-8999-000000000000';

const CONTAS_ITAU = [
  { id: 'p-itau', name: 'Conta Corrente', type: 'BANK', institution: 'Itaú', last4: '1234', balance: 100, currency: 'BRL' },
  { id: 'p-itau-cc', name: 'Cartão', type: 'CREDIT', institution: 'Itaú', last4: '9876', balance: -50, currency: 'BRL' },
];
const CONTAS_MULTI = [
  { id: 'p-nu', name: 'Cartão', type: 'CREDIT', institution: 'Nubank', last4: '4321', balance: -10, currency: 'BRL' },
  { id: 'p-inter', name: 'Conta', type: 'BANK', institution: 'Inter', last4: '5555', balance: 5, currency: 'BRL' },
];
const ORCAMENTO = {
  budgetAccounts: [
    { id: 'b-itau', name: 'Itaú Conta Corrente', kind: 'bank' },
    { id: 'b-nu', name: 'Nubank Cartão 4321', kind: 'credit-card' },
    { id: 'b-outra', name: 'Carteira', kind: 'unknown' },
  ],
  actualLinks: [{ id: 'b-outra', pluggyId: 'p-itau-cc' }],
};

function comPluggy(extra = {}) {
  const p = baseParameters();
  p.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [], ...extra };
  return p;
}

function enviar(method, port, cookie, rota, corpo) {
  const body = JSON.stringify(corpo);
  return req(port, rota, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
}
const post = (...a) => enviar('POST', ...a);
const put = (...a) => enviar('PUT', ...a);

/** @param {Record<string, any[]>} contasPorItem @param {Record<string, any[]|Error>} [investimentosPorItem] */
function dubles(contasPorItem, investimentosPorItem = {}) {
  const chamadas = { contas: [], investimentos: [] };
  api.getItemStatus = async id => ({ id, status: 'UPDATED', connector: { id: 200, name: 'MeuPluggy' } });
  api.listarContasDoItem = async id => { chamadas.contas.push(id); return contasPorItem[id] ?? []; };
  investments.fetchItemInvestments = async id => {
    chamadas.investimentos.push(id);
    const valor = investimentosPorItem[id];
    if (valor instanceof Error) throw valor;
    return valor ?? [];
  };
  conectar._deps.refreshHealth = async () => {};
  conectar._deps.contasDoOrcamento = () => ORCAMENTO;
  return chamadas;
}

test.beforeEach(() => { saveState({ pluggyConexoes: {} }); });
test.afterEach(() => { investments.fetchItemInvestments = originalFetchItemInvestments; writeParameters(); });

test('lista de conexões: item com contas de vários bancos e item de um banco entram, com contas e instituições', async () => {
  writeParameters(comPluggy());
  dubles({ [ITEM]: CONTAS_MULTI, [OUTRO]: CONTAS_ITAU });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    await post(port, cookie, '/api/pluggy/itens', { itemId: OUTRO });
    const cfg = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    const porId = Object.fromEntries(cfg.pluggyConexoes.map(c => [c.itemId, c]));
    assert.deepEqual(Object.keys(porId).sort(), [ITEM, OUTRO].sort());
    assert.deepEqual(porId[ITEM].institutions.sort(), ['Inter', 'Nubank']);
    assert.equal(porId[ITEM].accounts.length, 2);
    assert.deepEqual(porId[OUTRO].institutions, ['Itaú']);
    assert.equal(porId[OUTRO].accounts.length, 2);
  } finally { await stop(); }
});

test('lista de conexões: mostra os itens já configurados, mesmo sem contas lidas e sem saúde', async () => {
  const inv = baseParameters();
  inv.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [OUTRO] };
  writeParameters(inv);
  dubles({});
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const cfg = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    assert.equal(cfg.pluggyConexoes.length, 1);
    assert.equal(cfg.pluggyConexoes[0].itemId, OUTRO);
    assert.equal(cfg.pluggyConexoes[0].accounts, null);
    assert.equal(cfg.pluggyConexoes[0].state, null);
  } finally { await stop(); }
});

test('remover da lista: tira de itemIds e dos vínculos das contas dele, sem chamar a Pluggy', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM, OUTRO], vinculos: { 'p-nu': 'b-nu', 'p-itau': 'b-itau' } }));
  const chamadas = dubles({ [ITEM]: CONTAS_MULTI, [OUTRO]: CONTAS_ITAU });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    const antes = chamadas.contas.length;
    const r = await post(port, cookie, '/api/pluggy/itens/remover', { itemId: ITEM });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).removed, true);
    const pluggy = loadParameters().data.pluggy;
    assert.deepEqual(pluggy.itemIds, [OUTRO]);
    assert.deepEqual(pluggy.vinculos, { 'p-itau': 'b-itau' });
    assert.equal(chamadas.contas.length, antes);
    assert.equal(loadState().pluggyConexoes?.[ITEM], undefined);
  } finally { await stop(); }
});

test('remover da lista: repetir não falha nem altera o resto', async () => {
  writeParameters(comPluggy({ itemIds: [OUTRO] }));
  dubles({});
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/itens/remover', { itemId: ITEM });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).removed, false);
    assert.deepEqual(loadParameters().data.pluggy.itemIds, [OUTRO]);
  } finally { await stop(); }
});

test('remover da lista: id inválido é recusado', async () => {
  writeParameters(comPluggy());
  dubles({});
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/itens/remover', { itemId: 7 });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).code, 'invalidItemBody');
  } finally { await stop(); }
});

test('janela de vínculo: sugere pelo vínculo do Actual e pela heurística, e lista o orçamento', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: [...CONTAS_ITAU, CONTAS_MULTI[0]] });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/vinculos/janela', { itemId: ITEM });
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    assert.deepEqual(j.budgetAccounts.map(b => b.id), ['b-itau', 'b-nu', 'b-outra']);
    const sug = Object.fromEntries(j.accounts.map(a => [a.id, a.suggestion]));
    assert.deepEqual(sug['p-itau-cc'], { budgetAccountId: 'b-outra', origin: 'actual' });
    assert.deepEqual(sug['p-itau'], { budgetAccountId: 'b-itau', origin: 'heuristic' });
    assert.deepEqual(sug['p-nu'], { budgetAccountId: 'b-nu', origin: 'heuristic' });
  } finally { await stop(); }
});

test('janela de vínculo: só para item que está na lista', async () => {
  writeParameters(comPluggy({ itemIds: [] }));
  dubles({});
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/vinculos/janela', { itemId: OUTRO });
    assert.equal(r.status, 400);
    assert.equal(JSON.parse(r.body).code, 'unknownItem');
  } finally { await stop(); }
});

test('janela de vínculo: leitura do orçamento indisponível não vira lista vazia', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: CONTAS_ITAU });
  conectar._deps.contasDoOrcamento = () => null;
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/vinculos/janela', { itemId: ITEM });
    assert.equal(r.status, 502);
    assert.equal(JSON.parse(r.body).code, 'budgetUnavailable');
  } finally { await stop(); }
});

test('vínculos: confirmar grava só em pluggy.vinculos; "Não vincular" remove a entrada', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM], vinculos: { 'p-itau-cc': 'b-outra' } }));
  dubles({ [ITEM]: CONTAS_ITAU });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await put(port, cookie, '/api/pluggy/vinculos', { itemId: ITEM, vinculos: { 'p-itau': 'b-itau', 'p-itau-cc': null } });
    assert.equal(r.status, 200);
    const dados = loadParameters().data;
    assert.deepEqual(dados.pluggy.vinculos, { 'p-itau': 'b-itau' });
    assert.deepEqual(dados.pluggy.itemIds, [ITEM]);
    const repete = await put(port, cookie, '/api/pluggy/vinculos', { itemId: ITEM, vinculos: { 'p-itau': 'b-itau', 'p-itau-cc': null } });
    assert.equal(repete.status, 200);
    assert.deepEqual(loadParameters().data.pluggy.vinculos, { 'p-itau': 'b-itau' });
  } finally { await stop(); }
});

test('vínculos: conflito dentro do envio avisa e não grava', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: CONTAS_ITAU });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await put(port, cookie, '/api/pluggy/vinculos', { itemId: ITEM, vinculos: { 'p-itau': 'b-itau', 'p-itau-cc': 'b-itau' } });
    assert.equal(r.status, 409);
    const corpo = JSON.parse(r.body);
    assert.equal(corpo.code, 'linkConflict');
    assert.deepEqual(corpo.conflicts, [{ budgetAccountId: 'b-itau', pluggyIds: ['p-itau', 'p-itau-cc'] }]);
    assert.equal(loadParameters().data.pluggy.vinculos === undefined || Object.keys(loadParameters().data.pluggy.vinculos).length === 0, true);
  } finally { await stop(); }
});

test('vínculos: conta do orçamento já ligada a outro item também é conflito', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM, OUTRO], vinculos: { 'p-nu': 'b-itau' } }));
  dubles({ [ITEM]: CONTAS_MULTI, [OUTRO]: CONTAS_ITAU });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await put(port, cookie, '/api/pluggy/vinculos', { itemId: OUTRO, vinculos: { 'p-itau': 'b-itau' } });
    assert.equal(r.status, 409);
    assert.deepEqual(loadParameters().data.pluggy.vinculos, { 'p-nu': 'b-itau' });
  } finally { await stop(); }
});

test('vínculos: conta que não é do item, conta de orçamento inexistente e corpo inválido são recusados', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: CONTAS_ITAU });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    for (const vinculos of [{ 'outra-conta': 'b-itau' }, { 'p-itau': 'fantasma' }, { 'p-itau': 7 }, 'x']) {
      const r = await put(port, cookie, '/api/pluggy/vinculos', { itemId: ITEM, vinculos });
      assert.equal(r.status, 400, JSON.stringify(vinculos));
      assert.equal(JSON.parse(r.body).code, 'invalidLinks');
    }
  } finally { await stop(); }
});


// ─── Item só de investimentos na janela de vínculo ───────────────────────────

const POSICOES = Array.from({ length: 43 }, (_, i) => ({
  id: `pos-${i + 1}`, type: 'EQUITY', subtype: 'STOCK', balance: 100, institution: null,
  issuer: i === 0 ? 'Banco Emissor' : null,
}));

test('janela de vínculo: item sem contas e com investimentos devolve investmentsOnly e investmentCount', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  const chamadas = dubles({ [ITEM]: [] }, { [ITEM]: POSICOES });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/vinculos/janela', { itemId: ITEM });
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    assert.deepEqual(j.accounts, []);
    assert.equal(j.investmentsOnly, true);
    assert.equal(j.investmentCount, 43);
    assert.deepEqual(chamadas.investimentos, [ITEM]);
    assert.equal(r.body.includes('Banco Emissor'), false, 'issuer da posição não vira nome');
  } finally { await stop(); }
});

test('janela de vínculo: item sem contas e sem investimentos não inventa dados', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: [] }, { [ITEM]: [] });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/vinculos/janela', { itemId: ITEM });
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    assert.deepEqual(j.accounts, []);
    assert.equal(j.investmentsOnly, false);
    assert.equal(j.investmentCount, 0);
  } finally { await stop(); }
});

test('janela de vínculo: falha ao ler investimentos segue o tratamento de erro da Pluggy', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: [] }, { [ITEM]: new Error('timeout') });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/vinculos/janela', { itemId: ITEM });
    assert.equal(r.status, 502);
    assert.equal(JSON.parse(r.body).code, 'pluggyUnavailable');
  } finally { await stop(); }
});

test('janela de vínculo: item com contas não consulta investimentos', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  const chamadas = dubles({ [ITEM]: CONTAS_ITAU }, { [ITEM]: POSICOES });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const r = await post(port, cookie, '/api/pluggy/vinculos/janela', { itemId: ITEM });
    assert.equal(r.status, 200);
    assert.deepEqual(chamadas.investimentos, []);
  } finally { await stop(); }
});

// ─── Apelido da conexão ──────────────────────────────────────────────────────

test('apelido: grava, valida, prevalece no nome da lista e pode ser limpo', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: [] });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    const salvo = await post(port, cookie, '/api/pluggy/itens/apelido', { itemId: ITEM, alias: '  Minha corretora  ' });
    assert.equal(salvo.status, 200);
    assert.equal(JSON.parse(salvo.body).alias, 'Minha corretora');
    assert.equal(loadState().pluggyConexoes[ITEM].alias, 'Minha corretora');
    assert.equal(loadState().pluggyConexoes[ITEM].institutionName, 'MeuPluggy');
    const cfg = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    assert.equal(cfg.pluggyConexoes[0].institutionName, 'Minha corretora');
    assert.equal(cfg.pluggyConexoes[0].alias, 'Minha corretora');

    const limpo = await post(port, cookie, '/api/pluggy/itens/apelido', { itemId: ITEM, alias: null });
    assert.equal(limpo.status, 200);
    assert.equal(loadState().pluggyConexoes[ITEM].alias, undefined);
    const depois = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    assert.equal(depois.pluggyConexoes[0].institutionName, 'MeuPluggy');
  } finally { await stop(); }
});

test('apelido: recusa texto longo, com controle ou tipo errado sem gravar', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: [] });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    for (const alias of ['x'.repeat(61), 'linha\nquebrada', 'tab\taqui', 7, {}, ['a']]) {
      const r = await post(port, cookie, '/api/pluggy/itens/apelido', { itemId: ITEM, alias });
      assert.equal(r.status, 400, JSON.stringify(alias));
      assert.equal(JSON.parse(r.body).code, 'invalidAlias');
    }
    assert.equal(loadState().pluggyConexoes[ITEM].alias, undefined);
    const desconhecido = await post(port, cookie, '/api/pluggy/itens/apelido', { itemId: OUTRO, alias: 'x' });
    assert.equal(desconhecido.status, 400);
    assert.equal(JSON.parse(desconhecido.body).code, 'unknownItem');
  } finally { await stop(); }
});

test('apelido sobrevive a uma nova leitura de contas (gravarConexoes)', async () => {
  writeParameters(comPluggy({ itemIds: [ITEM] }));
  dubles({ [ITEM]: [] });
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await post(port, cookie, '/api/pluggy/itens', { itemId: ITEM });
    await post(port, cookie, '/api/pluggy/itens/apelido', { itemId: ITEM, alias: 'Corretora X' });
    const { gravarConexoes } = require('../pluggy/contas.js');
    gravarConexoes({ [ITEM]: { institutionName: 'MeuPluggy', accounts: [], connectorId: 200 } });
    assert.equal(loadState().pluggyConexoes[ITEM].alias, 'Corretora X');
    const cfg = JSON.parse((await req(port, '/api/config', { headers: { Cookie: cookie } })).body);
    assert.equal(cfg.pluggyConexoes[0].institutionName, 'Corretora X');
  } finally { await stop(); }
});
