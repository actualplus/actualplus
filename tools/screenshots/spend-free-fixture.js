'use strict';
// Dias sem gasto livre sintéticos, passados pelo núcleo REAL: gasto livre na
// maioria dos dias, com pausas de dois a quatro dias — com Lazer, Restaurante e Delivery como gasto livre.
const dates = require('../../lib/dates.js');
const { summarizeSpendDays } = require('../../actual/dias-sem-gasto.js');

function buildSpendFreeFixture(now = new Date('2026-06-12T14:00:00')) {
  const today = dates.rollingWindow(now, 1);
  const lastDay = dates.addDays(today.asOf, -1);
  const free = new Set([2, 3, 9, 10, 11, 17, 24, 25, 33, 40, 41, 42, 43, 51, 58, 66, 67, 75, 82, 88]);
  const spendDays = new Set();
  for (let back = 1; back <= 90; back++) if (!free.has(back)) spendDays.add(dates.addDays(lastDay, 1 - back));
  return { ok: true, asOf: today.asOf, lastDay, windowStart: dates.addDays(lastDay, -89),
    nextRefreshAt: today.nextRefreshAt, configured: true, categoryIssues: [],
    ...summarizeSpendDays(spendDays, lastDay) };
}

module.exports = { buildSpendFreeFixture };
