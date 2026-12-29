'use strict';
// @ts-check
//
// Dias sem gasto livre — em quantos dias dos últimos 30 e 90 nada saiu das
// categorias de gasto livre.
//
// É uma leitura de ritmo, não um placar: Ramit trata gasto livre como política,
// não como culpa, e o card não veste verde nem vermelho. O universo é o MESMO do
// card de finais de semana (`guiltFreeCategories`): saídas em reais, em contas do
// orçamento, sem transferência, pai de split nem estorno.
//
// Hoje não conta: um dia em andamento ainda pode ganhar um gasto, e anunciar
// "sem gasto hoje" às 10h seria afirmar o que ainda não aconteceu. As janelas
// terminam ONTEM.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb, _operationalSpendSql, _brlAccountSql } = require('./db.js');
const { guiltFreeCategories } = require('./weekend-spending.js');

const LONG_DAYS = 90;
const SHORT_DAYS = 30;

/**
 * Núcleo puro: dias com gasto (YYYY-MM-DD) → contagens e sequências.
 * @param {Set<string>} spendDays
 * @param {string} lastDay  ontem, YYYY-MM-DD
 */
function summarizeSpendDays(spendDays, lastDay) {
  const days = Array.from({ length: LONG_DAYS }, (_, i) => dates.addDays(lastDay, i - LONG_DAYS + 1));
  const free = days.map(day => !spendDays.has(day));
  const count = (/** @type {boolean[]} */ list) => list.filter(Boolean).length;

  let longest = { days: 0, start: /** @type {string|null} */ (null), end: /** @type {string|null} */ (null) };
  let runStart = -1;
  free.forEach((isFree, index) => {
    if (isFree && runStart < 0) runStart = index;
    const endsHere = isFree && (index === free.length - 1 || !free[index + 1]);
    if (endsHere) {
      const length = index - runStart + 1;
      if (length > longest.days) longest = { days: length, start: days[runStart], end: days[index] };
      runStart = -1;
    }
  });
  let current = 0;
  for (let i = free.length - 1; i >= 0 && free[i]; i--) current++;

  return {
    last30: { days: SHORT_DAYS, free: count(free.slice(-SHORT_DAYS)) },
    last90: { days: LONG_DAYS, free: count(free) },
    longest, current,
    lastSpend: [...spendDays].filter(day => day <= lastDay).sort().at(-1) || null,
  };
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {Date} [now]
 * @param {Parameters<typeof guiltFreeCategories>[1]} [ab]
 */
function readSpendFreeDays(db, now = new Date(), ab = config.actualBudget) {
  const today = dates.rollingWindow(now, 1);
  const lastDay = dates.addDays(today.asOf, -1);
  const window = dates.rollingWindow(dates.parseIso(lastDay), LONG_DAYS);
  const { ids, issues } = guiltFreeCategories(db, ab);
  const spendDays = new Set();
  if (ids.size) {
    const placeholders = [...ids].map(() => '?').join(',');
    for (const row of db.prepare(`
      SELECT DISTINCT t.date
      FROM transactions t
      JOIN accounts a ON a.id = t.acct
      JOIN categories c ON c.id = t.category
      JOIN category_groups g ON g.id = c.cat_group
      WHERE ${_operationalSpendSql(db)} AND ${_brlAccountSql()}
        AND a.tombstone = 0 AND c.tombstone = 0 AND g.tombstone = 0
        AND t.amount < 0 AND t.date >= ? AND t.date <= ?
        AND c.id IN (${placeholders})
    `).all(window.startInt, window.endInt, ...ids)) {
      spendDays.add(dates.isoDate(dates.parseAbDate(row.date)));
    }
  }
  return {
    asOf: today.asOf, lastDay, windowStart: window.start, nextRefreshAt: today.nextRefreshAt,
    configured: ids.size > 0, categoryIssues: issues,
    ...summarizeSpendDays(spendDays, lastDay),
  };
}

/** @returns {ReturnType<typeof readSpendFreeDays>} */
function fetchSpendFreeDays() {
  return withDb(db => readSpendFreeDays(db));
}

module.exports = { fetchSpendFreeDays, readSpendFreeDays, summarizeSpendDays };
