'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

/** @param {string} relative @param {any} exports */
function stubModule(relative, exports) {
  const filename = require.resolve(path.join(__dirname, '..', relative));
  require.cache[filename] = /** @type {any} */ ({ id: filename, filename, loaded: true, children: [], paths: [], exports });
}

let calls = 0;
const plan = {
  keeper: {
    id: 'rule-a', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: 'p-1' }],
    actions: [{ field: 'category', op: 'set', value: 'c-1' }],
  },
  after: {
    id: 'rule-a', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'oneOf', value: ['p-1', 'p-2'] }],
    actions: [{ field: 'category', op: 'set', value: 'c-1' }],
  },
  removes: [
    { rule: { id: 'rule-b', conditions: [], actions: [] }, reason: 'merged' },
    { rule: { id: 'rule-c', conditions: [], actions: [] }, reason: 'covered' },
  ],
};
stubModule('actual/import-rules/consolidation.js', {
  findConsolidations: rules => { calls += 1; return rules.length ? [plan] : []; },
  mergeInto: () => ({ rule: plan.after, changed: true }),
});

const { buildConsolidationPresentation } = require('../actual/import-rules/presentation.js');

function snapshot() {
  return {
    rules: [{ id: 'rule-a' }, { id: 'rule-b' }, { id: 'rule-c' }],
    transactions: [],
    payees: [{ id: 'p-1', name: 'Padaria' }, { id: 'p-2', name: 'Mercado' }],
    categories: [{ id: 'c-1', name: 'Alimentação' }],
  };
}

function proposal(removed) {
  return { id: 'cons-' + removed.join('-'), ruleTemplate: { keeperRuleId: 'rule-a', removedRuleIds: removed } };
}

test('plano de consolidações é calculado uma vez por snapshot e indexado pela chave', () => {
  calls = 0;
  const first = snapshot();
  assert.ok(buildConsolidationPresentation(first, proposal(['rule-b', 'rule-c'])));
  assert.ok(buildConsolidationPresentation(first, proposal(['rule-b', 'rule-c'])));
  assert.equal(calls, 1, 'duas propostas do mesmo snapshot não recalculam o plano');

  assert.equal(buildConsolidationPresentation(first, proposal(['rule-x'])), null);
  assert.equal(calls, 1, 'proposta fora do plano usa o índice sem recalcular');

  assert.ok(buildConsolidationPresentation(snapshot(), proposal(['rule-b', 'rule-c'])));
  assert.equal(calls, 2, 'um snapshot novo invalida o cache');
});

test('chave compara ids removidos sem depender da ordem', () => {
  calls = 0;
  const first = snapshot();
  assert.ok(buildConsolidationPresentation(first, proposal(['rule-b', 'rule-c'])));
  assert.ok(buildConsolidationPresentation(first, proposal(['rule-c', 'rule-b'])), 'ordem inversa ainda encontra o plano');
  assert.equal(calls, 1);
});

test('índice de favorecidos reaproveita a triagem e aplica todos os predicados', () => {
  const { buildRulePresentation } = require('../actual/import-rules/presentation.js');
  const { ON_BUDGET, CATEGORY_EMPTY } = require('../actual/import-rules/domain.js');
  let eligibilityReads = 0;
  const rows = [
    { payee_id: 'p-1', notes: 'Compra  São Paulo', account_name: 'Conta A' },
    { payee_id: 'p-2', notes: 'Compra  São Paulo', account_name: 'Conta B' },
    { payee: 'p-3', payee_id: 'p-1', notes: 'Compra  São Paulo', account_name: 'Conta C' },
    { payee_id: 'p-2', notes: 'Compra em Recife', account_name: 'Conta D' },
    { payee_id: 'p-1', notes: 'Compra  São Paulo', account_name: 'Fechada', closed: true },
  ].map(row => ({ ...row, offbudget: 0, get eligible() { eligibilityReads++; return true; } }));
  const history = { ...snapshot(), transactions: rows };
  const makeRule = (op, value) => ({
    stage: null, conditionsOp: 'and',
    conditions: [ON_BUDGET, CATEGORY_EMPTY, { field: 'payee', op, value },
      { field: 'notes', op: 'contains', value: 'compra  são paulo' }],
    actions: [{ field: 'category', op: 'set', value: 'c-1' }],
  });
  assert.deepEqual(buildRulePresentation(history, makeRule('oneOf', ['p-1', 'p-2', 'p-2'])).facets.accounts,
    ['Conta A', 'Conta B']);
  eligibilityReads = 0;
  assert.deepEqual(buildRulePresentation(history, makeRule('is', 'p-3')).facets.accounts, ['Conta C']);
  assert.deepEqual(buildRulePresentation(history, makeRule('is', 'missing')).facets.accounts, []);
  assert.ok(eligibilityReads < rows.length, 'o segundo cartão não deve triar todo o histórico');
});

test('oneOf preserva ordem histórica entre rótulos equivalentes na ordenação pt-BR', () => {
  const { buildRulePresentation } = require('../actual/import-rules/presentation.js');
  const { ON_BUDGET, CATEGORY_EMPTY } = require('../actual/import-rules/domain.js');
  const accounts = ['Cafe\u0301', 'Café'];
  const history = { ...snapshot(), transactions: accounts.map((account_name, i) => ({
    account_name, eligible: true, offbudget: 0, payee_id: `p-${i + 1}`,
  })) };
  const rule = {
    stage: null, conditionsOp: 'and',
    conditions: [ON_BUDGET, CATEGORY_EMPTY, { field: 'payee', op: 'oneOf', value: ['p-2', 'p-1'] }],
    actions: [{ field: 'category', op: 'set', value: 'c-1' }],
  };
  assert.deepEqual(buildRulePresentation(history, rule).facets.accounts, accounts);
});

function textRule(field, op, value, stage = null) {
  const { ON_BUDGET, CATEGORY_EMPTY } = require('../actual/import-rules/domain.js');
  return {
    stage, conditionsOp: 'and',
    conditions: [ON_BUDGET, stage === 'pre' ? { field: 'payee', op: 'is', value: 'p-1' } : CATEGORY_EMPTY,
      { field, op, value }],
    actions: [stage === 'pre' ? { field: 'payee', op: 'set', value: 'p-2' } : { field: 'category', op: 'set', value: 'c-1' }],
  };
}

test('facetas preservam a semântica de texto, os guardas e a simulação PRE', () => {
  const { buildRulePresentation } = require('../actual/import-rules/presentation.js');
  const rows = [
    { account_name: 'A', imported_payee: 'LOJA  MODELO', notes: 'LOJA  MODELO' },
    { account_name: 'B', imported_payee: 'ＬＯＪＡ MODELO', notes: 'ＬＯＪＡ MODELO' },
    { account_name: 'C', imported_payee: 'loja modelo', notes: 'loja modelo', category_id: 'c-1' },
    { account_name: 'D', imported_payee: 'loja modelo', notes: 'loja modelo', payee: 'p-2' },
    { account_name: 'E', imported_payee: 'loja modelo', notes: 'loja modelo', offbudget: 1 },
    { account_name: 'F', imported_payee: 'loja modelo', notes: 'loja modelo', closed: true },
    { account_name: 'G', imported_payee: 'loja modelo', notes: 'loja modelo', transferred_id: 'other' },
    { account_name: 'H', imported_payee: null, notes: null },
    { account_name: 'I', imported_payee: '', notes: '' },
    { account_name: 'J', imported_payee: 'loja modelo', notes: 'loja modelo', eligible: false },
  ];
  const history = { transactions: rows.map(row => ({ eligible: true, offbudget: 0, payee_id: 'p-1', ...row })) };
  const cases = [
    ['contains', 'loja modelo', ['A', 'B', 'C', 'D'], ['A', 'B', 'C']],
    ['matches', '^Loja +Modelo$', ['A', 'C', 'D'], ['A', 'C']],
    ['matches', '[', [], []],
    ['is', 'LOJA MODELO', ['C', 'D'], ['C']],
    ['is', 'loja  modelo', ['A'], ['A']],
    ['is', '', [], []],
    ['is', null, ['H'], ['H']],
    ['oneOf', ['loja modelo', null], ['C', 'D', 'H'], ['C', 'H']],
  ];
  for (const field of ['imported_payee', 'notes']) {
    for (const [op, value, regular, pre] of cases) {
      assert.deepEqual(buildRulePresentation(history, textRule(field, op, value)).facets.accounts, regular);
      assert.deepEqual(buildRulePresentation(history, textRule(field, op, value, 'pre')).facets.accounts, pre);
    }
  }
  const guardedPre = textRule('notes', 'is', 'loja modelo', 'pre');
  guardedPre.conditions.push({ field: 'category', op: 'is', value: null });
  assert.deepEqual(buildRulePresentation(history, guardedPre).facets.accounts, []);
});

test('consolidação com snapshot não-objeto tem plano vazio', () => {
  for (const value of ['snapshot', undefined, null, false, true, 0, 1, '', 1n, Symbol('snapshot')]) {
    assert.equal(buildConsolidationPresentation(/** @type {any} */ (value), proposal(['rule-b', 'rule-c'])), null);
  }
});

test('projeção de 200 regras contains em 50 mil transações', t => {
  const { buildRulePresentation } = require('../actual/import-rules/presentation.js');
  const history = { transactions: Array.from({ length: 50_000 }, (_, i) => ({
    eligible: true, offbudget: 0, imported_payee: `Compra * LOJA-${i % 200} / Ref ${i}`,
    account_name: `Conta ${i % 200}`,
  })) };
  const rules = Array.from({ length: 200 }, (_, i) => textRule('imported_payee', 'contains', `loja-${i} /`));
  // Tempo de CPU, não de parede: a concorrência da suíte inteira não infla a
  // medida com a espera por processador de outros testes.
  const cpuBefore = process.cpuUsage();
  const accounts = rules.map(rule => buildRulePresentation(history, rule).facets.accounts);
  const cpu = process.cpuUsage(cpuBefore);
  const elapsed = (cpu.user + cpu.system) / 1000;
  t.diagnostic(`50.000 transações × 200 regras contains: ${elapsed.toFixed(1)} ms de CPU (limite 5.000 ms)`);
  assert.deepEqual(accounts, rules.map((_, i) => [`Conta ${i}`]));
  assert.ok(elapsed < 5_000, `projeção consumiu ${elapsed.toFixed(1)} ms de CPU`);
});
