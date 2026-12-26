'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { balanceColumns } = require('../web/insights-model.js');

const HOME = [0, 0, 1, 1, 1];
/** Diferença de altura entre as colunas. */
const uneven = (heights, columns) => Math.abs(heights.reduce(
  (sum, height, i) => sum + (columns[i] === 0 ? height : -height), 0));

test('colunas parecidas ficam como o assunto manda', () => {
  assert.deepEqual(balanceColumns([400, 400, 300, 250, 260], HOME, 0), HOME);
});

test('coluna muito mais curta recebe card da outra', () => {
  const heights = [350, 1100, 400, 260, 300];
  const columns = balanceColumns(heights, HOME, 0);
  assert.equal(uneven(heights, HOME), 490);
  assert.ok(uneven(heights, columns) <= 210, `sobrou ${uneven(heights, columns)}px`);
});

test('o espaço entre cards conta na altura da coluna', () => {
  const heights = [250, 50, 50, 50, 50];
  const home = [0, 1, 1, 1, 1];
  assert.deepEqual(balanceColumns(heights, home, 0, 0), home);
  assert.notDeepEqual(balanceColumns(heights, home, 100, 0), home);
});
