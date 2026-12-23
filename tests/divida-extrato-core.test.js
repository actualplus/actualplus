'use strict';
// Núcleo compartilhado pelo script e pelo app: `actual/divida-extrato.js`.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDebtContractsStore } = require('../actual/contratos-divida.js');
const core = require('../actual/divida-extrato.js');
const { emBanco } = require('./_documentos.js');

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'contratos', name), 'utf8'));
const CREDORA = () => fixture('credora-exemplo.json');
const BANCO = () => fixture('banco-exemplo.json');
const ANTERIOR = () => fixture('credora-anterior-exemplo.json');

function tmpStore(record) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-core-'));
  const filePath = path.join(dir, 'contratos-divida.json');
  if (record) fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, contas: { c1: record } }));
  return createDebtContractsStore(emBanco(filePath));
}

/** SDK em memória: um lançamento inicial em 2026-08-25. */
function fakeApi(initial, { drop = false } = {}) {
  const entries = [{ date: '2026-08-25', amount: initial }];
  return {
    entries,
    getTransactions: async (_id, from, to) => entries.filter(e => e.date >= from && e.date <= to),
    addTransactions: async (_id, list) => { if (!drop) entries.push(...list); },
    sync: async () => {},
  };
}

test('previewStatement: credora ⇒ alvo, razão e lançamento corretos, sem gravar', () => {
  const store = tmpStore();
  const { merged, plan } = core.previewStatement({
    contaId: 'c1', incoming: CREDORA(), store, readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 0 }),
  });
  assert.equal(merged.contrato.numero, 'CONTRATO-TESTE-CREDORA');
  assert.deepEqual(plan, {
    action: 'post', date: '2026-08-25', amount: -350000, target: -180350000,
    notes: 'Saldo do extrato de 16/09/2026 (prestação de 08/2026)',
  });
  assert.deepEqual(store.read().contas, {});
});

test('previewStatement: contrato de outro número ⇒ StatementError otherContract, mesma mensagem de sempre', () => {
  const store = tmpStore(CREDORA());
  assert.throws(() => core.previewStatement({ contaId: 'c1', incoming: BANCO(), store, readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) }),
    (/** @type {any} */ e) => e.code === 'otherContract' && /≠ registrado CONTRATO-TESTE-CREDORA; contrato encerrado vai com --anterior/.test(e.message)
      && e.found === BANCO().contrato.numero && e.expected === 'CONTRATO-TESTE-CREDORA');
});

test('previewStatement: extrato inválido e extrato que não fecha viram erros com código e lista', () => {
  const store = tmpStore();
  const bad = CREDORA();
  bad.prestacoes[1].saldoApos += 100;
  assert.throws(() => core.previewStatement({ contaId: 'c1', incoming: bad, store, readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) }),
    (/** @type {any} */ e) => e.code === 'invalid' && /^extrato inválido:\n {4}prestação 2026-09-25: saldo após não fecha/.test(e.message)
      && e.errors.length === 1);
});

test('applyStatement: lança, sincroniza, confere e grava o contrato (nessa ordem)', async () => {
  const store = tmpStore();
  const api = fakeApi(-180000000);
  const seen = [];
  const result = await core.applyStatement({
    contaId: 'c1', incoming: CREDORA(), api, store, onPlan: (_merged, plan) => seen.push(plan.action),
  });
  assert.deepEqual(seen, ['post']);
  assert.equal(result.ledgerAfter, -180350000);
  assert.equal(api.entries.at(-1).amount, -350000);
  assert.equal(store.read().contas.c1.contrato.numero, 'CONTRATO-TESTE-CREDORA');
});

test('applyStatement: razão que não confere depois do sync NÃO grava o contrato', async () => {
  const store = tmpStore();
  await assert.rejects(core.applyStatement({ contaId: 'c1', incoming: CREDORA(), api: fakeApi(-180000000, { drop: true }), store }),
    /razão ficou em .*esperado .*contrato NÃO gravado/);
  assert.deepEqual(store.read().contas, {});
});

test('applyStatement: lançamento depois da data do alvo bloqueia sem lançar nem gravar', async () => {
  const store = tmpStore();
  const api = fakeApi(-180000000);
  api.entries.push({ date: '2026-09-01', amount: -1 });
  await assert.rejects(core.applyStatement({ contaId: 'c1', incoming: CREDORA(), api, store }), /lançamento depois de 2026-08-25/);
  assert.equal(api.entries.length, 2);
  assert.deepEqual(store.read().contas, {});
});

test('applyStatement: extrato adulterado que não fecha é recusado antes de tocar no razão', async () => {
  const store = tmpStore();
  const api = fakeApi(-180000000);
  const bad = CREDORA();
  bad.prestacoes[1].saldoApos += 100;
  await assert.rejects(core.applyStatement({ contaId: 'c1', incoming: bad, api, store }), /extrato inválido/);
  assert.equal(api.entries.length, 1);
});

test('planLines: mesmas linhas do dry-run e do --apply', () => {
  const store = tmpStore();
  const { merged, plan } = core.previewStatement({
    contaId: 'c1', incoming: CREDORA(), store, readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 0 }),
  });
  const lines = core.planLines({ rotulo: 'Empréstimo', id: 'c1' }, merged, plan, { apply: false, source: 'SQLite do daemon' });
  assert.equal(lines[0], '');
  assert.equal(lines[1], '  DRY-RUN (nada será gravado) · razão lido do SQLite do daemon');
  assert.equal(lines.at(-1), '  Lançamento : -R$ 3.500,00 em 2026-08-25 — "Saldo do extrato de 16/09/2026 (prestação de 08/2026)"');
  assert.equal(core.planLines({ rotulo: 'E', id: 'c1' }, merged, plan, { apply: true, source: 'SDK' })[1], '  APLICAR · razão lido do SDK');
});

test('summarizePlan: o resumo do app traz contrato, prestações, alvo, razão e lançamento', () => {
  const store = tmpStore(CREDORA());
  const { merged, plan } = core.previewStatement({
    contaId: 'c1', incoming: CREDORA(), store, readLedger: () => ({ ledgerAtDate: -180000000, entriesAfter: 0 }),
  });
  assert.deepEqual(core.summarizePlan(merged, plan), {
    contract: { institution: 'Credora Exemplo', number: 'CONTRATO-TESTE-CREDORA', statementDate: '2026-09-16' },
    installments: { total: 2, paid: 1 },
    action: 'post', date: '2026-08-25', target: -180350000, ledger: -180000000, amount: -350000,
    notes: 'Saldo do extrato de 16/09/2026 (prestação de 08/2026)',
  });
});

test('assertOwnDataDir: recusa a pasta do daemon, aceita outra', () => {
  const config = { CACHE_DIR: '/x/cache', actualBudget: { dataDir: '/x/cache/actual-budget' } };
  assert.throws(() => core.assertOwnDataDir(config), /AB_DATA_DIR aponta para a pasta do daemon/);
  assert.doesNotThrow(() => core.assertOwnDataDir({ ...config, actualBudget: { dataDir: '/tmp/outra' } }));
});

test('ANTERIOR: previous grava só o registro (mergePrevious) e exige contrato atual', () => {
  const store = tmpStore(CREDORA());
  const { merged } = core.previewStatement({ contaId: 'c1', incoming: ANTERIOR(), previous: true, store,
    readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) });
  assert.equal(merged.anteriores.length, 1);
});

test('previewStatement: extrato do banco com prestação líquida do FGTS ⇒ invalid com a mensagem do encargo total', () => {
  const store = tmpStore();
  const liquido = BANCO();
  for (const p of liquido.prestacoes) if (p.fgts !== null) p.prestacao -= p.fgts;
  assert.throws(() => core.previewStatement({ contaId: 'c1', incoming: liquido, store, readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) }),
    (/** @type {any} */ e) => e.code === 'invalid' && /encargo total, antes da dedução do FGTS/.test(e.message));
});
