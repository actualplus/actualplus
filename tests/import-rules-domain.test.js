'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../actual/import-rules/domain.js');

test('PRE seguro contém onBudget e altera somente payee', () => {
  const rule = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [domain.ON_BUDGET, { field: 'notes', op: 'contains', value: 'mercado' }],
    actions: [{ field: 'payee', op: 'set', value: 'p1' }],
  };
  assert.deepEqual(domain.validateManagedRule(rule), { ok: true, kind: 'pre' });
});

test('PRE com mais de uma ação é recusada', () => {
  const result = domain.validateManagedRule({
    stage: 'pre', conditionsOp: 'and',
    conditions: [domain.ON_BUDGET, { field: 'notes', op: 'contains', value: 'mercado' }],
    actions: [
      { field: 'payee', op: 'set', value: 'p1' },
      { field: 'payee', op: 'set', value: 'p2' },
    ],
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /exactly one action/);
});

test('REGULAR sem category is null é recusada', () => {
  const result = domain.validateManagedRule({
    stage: null, conditionsOp: 'and',
    conditions: [domain.ON_BUDGET, { field: 'payee', op: 'is', value: 'p1' }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }],
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /category is null/);
});

test('simulação protegida e diagnóstico sem guard divergem em OFF BUDGET', () => {
  const row = { offbudget: 1, notes: 'DL*UBER', payee: null, imported_payee: '' };
  const rule = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [domain.ON_BUDGET, { field: 'notes', op: 'contains', value: 'uber' }],
    actions: [{ field: 'payee', op: 'set', value: 'p1' }],
  };
  assert.equal(domain.ruleMatches(row, rule), false);
  assert.equal(domain.ruleMatches(row, rule, { ignoreBudgetGuard: true }), true);
});

test('canonicalização semântica ignora metadados e estabiliza a chave', () => {
  const first = { actions: [{ value: 'p1', field: 'payee', op: 'set' }], type: 'user', options: {}, stage: 'pre' };
  const second = { stage: 'pre', actions: [{ op: 'set', field: 'payee', value: 'p1', tombstone: false }], _migrationKey: 'old' };
  assert.equal(domain.normalizeText('  MÊS\tDO  Café  '), 'mês do café');
  assert.deepEqual(domain.semanticRule(first), domain.semanticRule(second));
  assert.equal(domain.semanticHash(first), domain.semanticHash(second));
  assert.equal(domain.semanticKey(first), domain.semanticHash(first));
});

test('REGULAR segura exige guard de category vazio e altera somente category', () => {
  const rule = {
    stage: null, conditionsOp: 'and',
    conditions: [domain.ON_BUDGET, domain.CATEGORY_EMPTY, { field: 'payee', op: 'oneOf', value: ['p1', 'p2'] }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }],
  };
  assert.deepEqual(domain.validateManagedRule(rule), { ok: true, kind: 'regular' });
  assert.equal(domain.validateManagedRule({ ...rule, actions: [{ field: 'payee', op: 'set', value: 'p3' }] }).ok, false);
});

test('REGULAR com mais de uma ação é recusada', () => {
  const result = domain.validateManagedRule({
    stage: null, conditionsOp: 'and',
    conditions: [domain.ON_BUDGET, domain.CATEGORY_EMPTY, { field: 'payee', op: 'is', value: 'p1' }],
    actions: [
      { field: 'category', op: 'set', value: 'c1' },
      { field: 'category', op: 'set', value: 'c2' },
    ],
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /exactly one action/);
});

test('ruleMatches rejeita regra sem guard ON BUDGET antes de avaliar OFF BUDGET', () => {
  const row = { offbudget: 1, notes: 'DL*UBER', payee: null, imported_payee: '' };
  const rule = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'contains', value: 'uber' }],
    actions: [{ field: 'payee', op: 'set', value: 'p1' }],
  };
  assert.throws(() => domain.ruleMatches(row, rule), /Invalid managed rule:.*onBudget/);
});

test('matching aceita operadores permitidos e rejeita condição desconhecida', () => {
  const row = { offbudget: 0, notes: 'DL*UBER viagem', payee: 'p1', imported_payee: '' };
  assert.equal(domain.conditionMatches(row, { field: 'account', op: 'onBudget', value: '' }), true);
  assert.equal(domain.conditionMatches({ ...row, offbudget: 1 }, { field: 'account', op: 'onBudget', value: '' }, { ignoreBudgetGuard: true }), true);
  assert.equal(domain.conditionMatches(row, { field: 'payee', op: 'is', value: 'p1' }), true);
  assert.equal(domain.conditionMatches(row, { field: 'payee', op: 'oneOf', value: ['p1', 'p2'] }), true);
  assert.equal(domain.conditionMatches(row, { field: 'notes', op: 'contains', value: 'uber' }), true);
  assert.throws(() => domain.conditionMatches(row, { field: 'amount', op: 'is', value: 1 }), /Unsupported condition/);
});

test('confidence é classificada por ocorrências, consistência, recência e conflitos', () => {
  assert.equal(domain.classifyConfidence({ occurrences: 5, consistency: 0.9, recentOccurrences: 1, conflicts: [] }), 'high');
  assert.equal(domain.classifyConfidence({ occurrences: 5, consistency: 0.9, recentOccurrences: 1, conflicts: ['other'] }), 'medium');
  assert.equal(domain.classifyConfidence({ occurrences: 2, consistency: 0.7, recentOccurrences: 0, conflicts: ['other'] }), 'low');
  assert.equal(domain.classifyConfidence({ occurrences: 4, consistency: 1, recentOccurrences: 4, conflicts: [] }), 'low');
  assert.equal(domain.classifyConfidence({ occurrences: 1, consistency: 1, recentOccurrences: 1, conflicts: [] }), 'low');
});
