'use strict';
// Serviço e rotas HTTP das condições do contrato: allowlist, elegibilidade, sem retroatividade.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createConditionsService } = require('../daemon/condicoes-divida.js');
const { createConditionsStore } = require('../actual/condicoes-divida.js');
const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const { emBanco } = require('./_documentos.js');

const PRE = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };
const CONTAS = [
  { id: 'a1', rotulo: 'Empréstimo Teste', papel: 'emprestimo', dividaId: null },
  { id: 'a2', rotulo: 'Com extrato', papel: 'emprestimo', dividaId: null },
  { id: 'a3', rotulo: 'Com Pluggy', papel: 'emprestimo', dividaId: 'L1' },
  { id: 'a4', rotulo: 'Corrente', papel: 'corrente', dividaId: null },
];

/** @param {{today?: string}} [options] */
function makeService({ today = '2026-12-02' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  const store = createConditionsStore(emBanco(path.join(dir, 'c.json')));
  const service = createConditionsService({
    store, contas: () => CONTAS, contractsDoc: () => ({ contas: { a2: {} } }),
    loanIds: () => new Set(['L1']), today: () => today,
  });
  return { store, service };
}

test('grava as condições da conta elegível, ativando hoje', () => {
  const { store, service } = makeService();
  const result = service.save({ conta: 'a1', condicoes: PRE });
  assert.equal(result.status, 200);
  assert.equal(store.read().contas.a1.ativadaEm, '2026-12-02');
  assert.deepEqual(service.read('a1').body.condicoes?.condicoes, PRE);
  assert.deepEqual(Object.keys(service.read().body.contas), ['a1']);
});

test('opção de separar juros: padrão pelo tipo, escolha gravada e valor inválido recusado', () => {
  const { store, service } = makeService();
  service.save({ conta: 'a1', condicoes: PRE });
  assert.equal(store.read().contas.a1.separarDesde, '2026-12-02');
  service.save({ conta: 'a1', condicoes: PRE, separarJuros: false });
  assert.equal(store.read().contas.a1.separarJuros, false);
  assert.equal(store.read().contas.a1.separarDesde, undefined);
  service.save({ conta: 'a1', condicoes: PRE });
  assert.equal(store.read().contas.a1.separarJuros, false);
  assert.equal(service.save({ conta: 'a1', condicoes: PRE, separarJuros: 'sim' }).code, 'invalid');
});

test('conta com extrato, com Loan da Pluggy ou que não é empréstimo é recusada', () => {
  const { store, service } = makeService();
  for (const conta of ['a2', 'a3', 'a4']) {
    const result = service.save({ conta, condicoes: PRE });
    assert.equal(result.status, 409);
    assert.equal(result.code, 'notEligible');
  }
  assert.deepEqual(store.read().contas, {});
});

test('conta desconhecida e corpo inválido', () => {
  const { service } = makeService();
  assert.equal(service.save({ conta: 'zzz', condicoes: PRE }).status, 404);
  assert.equal(service.save(null).code, 'badBody');
  assert.equal(service.save({ conta: 'a1', condicoes: { ...PRE, diaBase: 40 } }).code, 'invalid');
});

test('campos fora da allowlist não chegam ao arquivo', () => {
  const { store, service } = makeService();
  service.save({ conta: 'a1', condicoes: { ...PRE, ultimoPeriodo: '2099-01-01', ativadaEm: '2000-01-01' } });
  const record = store.read().contas.a1;
  assert.equal(record.ultimoPeriodo, null);
  assert.equal(record.ativadaEm, '2026-12-02');
});

test('taxa pela parcela (Price): 20.000 / 530 / 60 = 1,6676% a.m.', () => {
  const { service } = makeService();
  const result = service.price({ financiado: 20000, parcela: 530, parcelas: 60 });
  assert.equal(result.status, 200);
  assert.equal((result.body.taxaMensal * 100).toFixed(4), '1.6676');
  assert.equal(service.price({ financiado: 20000, parcela: 100, parcelas: 60 }).code, 'badPrice');
  assert.equal(service.price({ financiado: 'x', parcela: 530, parcelas: 60 }).code, 'badPrice');
});

test('conta com extrato: grava a escolha de separar juros; sem extrato ou valor inválido é recusado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  const store = createConditionsStore(emBanco(path.join(dir, 'c.json')));
  const service = createConditionsService({
    store, contas: () => CONTAS, contractsDoc: () => ({ contas: { a2: require('./_extrato-price.js').priceStatement() } }),
    loanIds: () => new Set(), today: () => '2026-12-02',
  });
  assert.equal(service.saveStatementSplit({ conta: 'a2', separarJuros: true }).status, 200);
  assert.deepEqual(store.read().extratos.a2, { separarJuros: true, separarDesde: '2026-12-02' });
  service.saveStatementSplit({ conta: 'a2', separarJuros: false });
  assert.deepEqual(store.read().extratos.a2, { separarJuros: false });
  assert.equal(service.saveStatementSplit({ conta: 'a1', separarJuros: true }).code, 'noStatement');
  assert.equal(service.saveStatementSplit({ conta: 'a2', separarJuros: 'sim' }).code, 'badSplitBody');
  assert.equal(service.saveStatementSplit({ conta: 'zzz', separarJuros: true }).status, 404);
});

test('rotas exigem sessão e respondem JSON', async () => {
  const { port, stop } = await startTestServer();
  try {
    for (const [method, url] of [['GET', '/api/condicoes-divida'], ['PUT', '/api/condicoes-divida'],
      ['POST', '/api/condicoes-divida/taxa-price'], ['PUT', '/api/divisao-extrato'],
      ['POST', '/api/divida-extrato/dividir-pagos']]) {
      assert.equal((await req(port, url, { method, ...(method === 'GET' ? {} : { body: '{}' }) })).status, 401, `${method} ${url}`);
    }
    const headers = { cookie: makeSessionCookie(createSession()), 'content-type': 'application/json' };
    const list = await req(port, '/api/condicoes-divida', { headers });
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.body).ok, true);
    const unknown = await req(port, '/api/condicoes-divida', { method: 'PUT', headers,
      body: JSON.stringify({ conta: 'nao-existe', condicoes: PRE }) });
    assert.equal(unknown.status, 404);
    const price = await req(port, '/api/condicoes-divida/taxa-price', { method: 'POST', headers,
      body: JSON.stringify({ financiado: 20000, parcela: 530, parcelas: 60 }) });
    assert.equal((JSON.parse(price.body).taxaMensal * 100).toFixed(4), '1.6676');
  } finally { await stop(); }
});
