'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyEntry } = require('../actual/classificacao.js');

const aporteCatIds = new Set(['c-inv']);

test('classifyEntry: abertura vence qualquer outra característica', () => {
  assert.equal(classifyEntry({ startingBalance: true, isIncome: 1, categoryId: 'c-inv', aporteCatIds }), 'abertura');
});

test('classifyEntry: aporte é decidido pelo ID da categoria, não pelo grupo nem pelo nome', () => {
  assert.equal(classifyEntry({ categoryId: 'c-inv', transfer: true, aporteCatIds }), 'aporte');
  assert.equal(classifyEntry({ categoryId: 'c-inv', aporteCatIds }), 'aporte');
});

test('classifyEntry: transferência que não é aporte', () => {
  assert.equal(classifyEntry({ categoryId: 'c-loan', transfer: true, aporteCatIds }), 'transferencia');
  assert.equal(classifyEntry({ categoryId: null, transfer: true, aporteCatIds }), 'transferencia');
});

test('classifyEntry: natureza vem do grupo da categoria, oculta ou não', () => {
  assert.equal(classifyEntry({ categoryId: 'c-sal', isIncome: 1, aporteCatIds }), 'receita');
  assert.equal(classifyEntry({ categoryId: 'c-casa', isIncome: 0, aporteCatIds }), 'despesa');
});

test('classifyEntry: sem categoria é despesa (reembolso abate com sinal)', () => {
  assert.equal(classifyEntry({ categoryId: null, isIncome: null, aporteCatIds }), 'despesa');
  assert.equal(classifyEntry({}), 'despesa');
});
