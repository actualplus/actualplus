'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('../tools/screenshots/fixtures.js');

// O Fluxo rotula os saldos com a data de hoje e do fim do mês, lida de `days[].date`.
// Sem o campo o rótulo sai "Saldo realizado até --".
test('cada dia do Fluxo da fixture do mês corrente traz a data ISO do próprio mês', () => {
  const { month, days } = fixtures.relatorios.timeline;
  assert.ok(days.length > 0);
  for (const entry of days) {
    const expected = `${month}-${String(entry.day).padStart(2, '0')}`;
    assert.equal(entry.date, expected);
  }
});
