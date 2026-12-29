'use strict';
// @ts-check
//
// Compras fora do padrão — o que saiu muito acima do normal da própria categoria.
//
// Uma regra só para o card do Insights (30 dias) e para o alerta do dia
// (Pushover/Web Push) e da Leitura da semana. Substituiu `detectAtypicalTransactions`
// (valor > 2× a MÉDIA por lançamento de 3 meses, piso R$ 50), que alertava demais,
// inclusive em categoria fixa, como uma parcela.
//
// A régua é a MEDIANA de 12 meses da categoria, não a média: uma compra grande
// já no histórico puxa a média para cima e esconde a próxima. Critério:
//
//   • categoria com ≥ 6 lançamentos no histórico (menos que isso não tem normal);
//   • valor > 4× a mediana e ≥ R$ 300;
//   • categoria FIXA fica fora — parcela e aluguel não são escolha do dia.
//
// Multiplicador e piso saíram de uma comparação entre combinações (3×, 4× e 5× a
// mediana; pisos de R$ 200 a R$ 500): 4× com piso de R$ 300 alertou o suficiente
// sem virar ruído, e a regra antiga alertava bem mais, inclusive em fixos.
//
// O histórico é o mesmo para o card e para o alerta: 365 dias que terminam no
// dia anterior à janela de 30 dias. Assim a compra de hoje recebe o mesmo
// veredito, com a mesma mediana, no alerta da manhã e no card aberto à tarde.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb, _operationalSpendSql, _brlAccountSql } = require('./db.js');
const { resolveCategories } = require('./categories.js');
const { _bucketizeRow } = require('./insights.js');

const CARD_DAYS = 30;
const HISTORY_DAYS = 365;
const MIN_HISTORY = 6;
const RATIO = 4;
const FLOOR = 30000;

/** @param {number[]} values */
function _median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * @typedef {{id: string, date: string, amount: number, categoryId: string,
 *   category: string, group: string, description: string, account: string}} OutlierRow
 */

/**
 * Núcleo puro. `amount` em centavos positivos.
 * @param {OutlierRow[]} candidates  lançamentos da janela, já sem categoria fixa
 * @param {Map<string, number[]>} history  categoria → valores do histórico
 */
function detectOutliers(candidates, history) {
  const found = [];
  /** @type {Map<string, number>} */
  const medians = new Map();
  for (const row of candidates) {
    const values = history.get(row.categoryId) || [];
    if (values.length < MIN_HISTORY || row.amount < FLOOR) continue;
    let median = medians.get(row.categoryId);
    if (median === undefined) {
      median = _median(values);
      medians.set(row.categoryId, median);
    }
    if (row.amount <= median * RATIO) continue;
    found.push({ ...row, median: Math.round(median), ratio: row.amount / median });
  }
  return found.sort((a, b) => (b.amount - b.median) - (a.amount - a.median) || b.date.localeCompare(a.date));
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {Date} [now]
 * @param {{days?: number, ab?: Parameters<typeof resolveCategories>[1]}} [opts]
 *   `days`: 30 para o card, 1 para o alerta do dia
 */
function readOutliers(db, now = new Date(), { days = CARD_DAYS, ab = config.actualBudget } = {}) {
  const card = dates.rollingWindow(now, CARD_DAYS);
  const window = dates.rollingWindow(now, days);
  const historyStart = dates.abDateInt(dates.parseIso(dates.addDays(card.start, -HISTORY_DAYS)));
  const resolved = resolveCategories(db, ab);
  const fixed = new Set(resolved.fixedNames);
  const none = new Set();

  const rows = db.prepare(`
    SELECT t.id, t.date, -t.amount AS amount, c.id AS categoryId, c.name AS category,
      g.name AS grp, a.name AS account,
      COALESCE(NULLIF(TRIM(p.name), ''), NULLIF(TRIM(t.notes), ''),
        NULLIF(TRIM(t.imported_description), ''), 'Sem descrição') AS description
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    JOIN categories c ON c.id = t.category
    JOIN category_groups g ON g.id = c.cat_group
    LEFT JOIN payees p ON p.id = t.description
    WHERE ${_operationalSpendSql(db)} AND ${_brlAccountSql()}
      AND a.tombstone = 0 AND c.tombstone = 0 AND g.tombstone = 0
      AND t.amount < 0 AND t.date >= ? AND t.date <= ?
  `).all(historyStart, window.endInt)
    .filter(row => _bucketizeRow({ grp: row.grp, cat: row.category }, fixed, none) !== 'fixed');

  /** @type {Map<string, number[]>} */
  const history = new Map();
  /** @type {OutlierRow[]} */
  const candidates = [];
  for (const row of rows) {
    if (row.date < card.startInt) {
      if (!history.has(row.categoryId)) history.set(row.categoryId, []);
      /** @type {number[]} */ (history.get(row.categoryId)).push(row.amount);
    } else if (row.date >= window.startInt) {
      candidates.push({ id: row.id, date: dates.isoDate(dates.parseAbDate(row.date)), amount: row.amount,
        categoryId: row.categoryId, category: row.category, group: row.grp,
        description: row.description, account: row.account });
    }
  }
  return {
    asOf: window.asOf, windowStart: window.start, nextRefreshAt: window.nextRefreshAt,
    fixedConfigured: fixed.size > 0,
    items: detectOutliers(candidates, history),
  };
}

/** @param {Date} [now] @param {{days?: number}} [opts] @returns {ReturnType<typeof readOutliers>} */
function fetchOutliers(now = new Date(), opts = {}) {
  return withDb(db => readOutliers(db, now, opts));
}

module.exports = { fetchOutliers, readOutliers, detectOutliers };
