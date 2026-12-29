'use strict';
// @ts-check

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb, _operationalSpendSql, _brlAccountSql } = require('./db.js');
const { resolveCategories } = require('./categories.js');
const { _bucketizeRow } = require('./insights.js');

const COMPLETE_WEEKENDS = 8;

/** A janela é calendário local: domingo só fecha na segunda-feira.
 * @param {Date} now */
function weekendWindow(now) {
  const asOf = dates.isoDate(now);
  const weekday = now.getDay();
  const current = weekday === 0 || weekday >= 5;
  const friday = dates.addDays(asOf, -((weekday + 2) % 7));
  const lastComplete = current ? dates.addDays(friday, -7) : friday;
  const starts = Array.from({ length: COMPLETE_WEEKENDS }, (_, i) =>
    dates.addDays(lastComplete, (i - COMPLETE_WEEKENDS + 1) * 7));
  if (current) starts.push(friday);
  return { asOf, starts, currentStart: current ? friday : null,
    nextRefreshAt: dates.rollingWindow(now, 1).nextRefreshAt };
}

/** Categorias de gasto livre VIVAS (visíveis, não apagadas, fora de receita), por
 * id. Fonte única do universo dos cards de gasto livre do Insights — finais de
 * semana e dias sem gasto livre respondem sobre o MESMO conjunto.
 * @param {import('better-sqlite3').Database} db
 * @param {Parameters<typeof resolveCategories>[1]} [ab] */
function guiltFreeCategories(db, ab = config.actualBudget) {
  const resolved = resolveCategories(db, ab);
  const fixed = new Set(resolved.fixedNames);
  const free = new Set(resolved.guiltFreeNames);
  const ids = new Set(db.prepare(`
    SELECT c.id, c.name AS cat, g.name AS grp
    FROM categories c JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0 AND g.tombstone = 0
      AND c.hidden = 0 AND g.hidden = 0 AND g.is_income = 0
  `).all().filter(row => _bucketizeRow(row, fixed, free) === 'guiltFree').map(row => row.id));
  return { ids, issues: resolved.missing.filter(item => item.path === 'categorias.gastoLivre') };
}

/** Uma consulta para toda a janela; detalhes e totais vêm das mesmas linhas.
 * @param {import('better-sqlite3').Database} db
 * @param {Date} [now]
 * @param {Parameters<typeof resolveCategories>[1]} [ab] */
function readWeekendSpending(db, now = new Date(), ab = config.actualBudget) {
  const window = weekendWindow(now);
  const { ids: categoryIds, issues } = guiltFreeCategories(db, ab);
  const weekends = window.starts.map(start => ({
    start, end: dates.addDays(start, 2), complete: start !== window.currentStart,
    total: 0,
    days: [0, 1, 2].map(offset => ({ date: dates.addDays(start, offset), total: 0 })),
    categories: /** @type {{id: string, name: string, group: string, total: number}[]} */ ([]),
    transactions: /** @type {{id: string, date: string, description: string, category: string, categoryId: string, amount: number}[]} */ ([]),
  }));
  const byStart = new Map(weekends.map(weekend => [weekend.start, weekend]));
  if (categoryIds.size) {
    const rows = db.prepare(`
      SELECT t.id, t.date, -t.amount AS amount, c.id AS categoryId,
        c.name AS category, g.name AS categoryGroup,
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
      ORDER BY t.date, t.id
    `).all(dates.abDateInt(dates.parseIso(window.starts[0])), dates.abDateInt(now));
    for (const row of rows) {
      if (!categoryIds.has(row.categoryId)) continue;
      const date = dates.parseAbDate(row.date);
      const weekday = date.getDay();
      if (weekday > 0 && weekday < 5) continue;
      const iso = dates.isoDate(date);
      const start = dates.addDays(iso, -((weekday + 2) % 7));
      const weekend = byStart.get(start);
      if (!weekend) continue;
      weekend.total += row.amount;
      weekend.days[(weekday + 2) % 7].total += row.amount;
      let category = weekend.categories.find(item => item.id === row.categoryId);
      if (!category) {
        category = { id: row.categoryId, name: row.category, group: row.categoryGroup, total: 0 };
        weekend.categories.push(category);
      }
      category.total += row.amount;
      weekend.transactions.push({ id: row.id, date: iso, description: row.description,
        category: row.category, categoryId: row.categoryId, amount: row.amount });
    }
  }
  for (const weekend of weekends) {
    weekend.categories.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }
  return {
    asOf: window.asOf, nextRefreshAt: window.nextRefreshAt,
    configured: categoryIds.size > 0,
    categoryIssues: issues,
    completeCount: COMPLETE_WEEKENDS,
    average: Math.round(weekends.filter(w => w.complete).reduce((sum, w) => sum + w.total, 0) / COMPLETE_WEEKENDS),
    weekends,
  };
}

/** @returns {ReturnType<typeof readWeekendSpending>} */
function fetchWeekendSpending() {
  return withDb(db => readWeekendSpending(db));
}

module.exports = { fetchWeekendSpending, readWeekendSpending, weekendWindow, guiltFreeCategories };
