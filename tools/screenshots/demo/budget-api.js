'use strict';
// @ts-check
// O pedaço do SDK do Actual que o orçamento usa (`getBudgetMonths`,
// `getBudgetMonth`), respondido a partir do banco semeado: orçado Tracking lido
// pela fronteira semântica (`actual/budget-semantics.js`) e realizado somado dos
// lançamentos do mês nas contas do orçamento, como a planilha do Actual faz.

const Database = require('better-sqlite3');
const config = require('../../../config/config.js');

/** Tardio: a fronteira semântica guarda o `loadActualAPI` do SDK ao carregar, e
 * `build.js` só troca o SDK por esta API depois de carregar este módulo.
 * @param {any} db @param {string} start AAAA-MM @param {string} [end] */
function _allocations(db, start, end = start) {
  return require('../../../actual/budget-semantics.js').readRawAllocations(db, 'tracking', start, end);
}

/** @param {any} db @param {string} month AAAA-MM */
function _month(db, month) {
  const monthInt = Number(month.replace('-', ''));
  const budgeted = new Map(_allocations(db, month).map(r => [r.category, r.amount]));
  const activity = new Map(db.prepare(`
    SELECT t.category, SUM(t.amount) AS amount FROM transactions t JOIN accounts a ON a.id = t.acct
    WHERE a.offbudget = 0 AND t.tombstone = 0 AND t.category IS NOT NULL
      AND t.date >= ? AND t.date <= ? GROUP BY t.category`).all(monthInt * 100 + 1, monthInt * 100 + 31)
    .map((/** @type {any} */ r) => [r.category, r.amount]));
  const groups = db.prepare('SELECT id, name, is_income FROM category_groups ORDER BY sort_order').all();
  const categories = db.prepare('SELECT id, name, cat_group FROM categories ORDER BY sort_order').all();
  const categoryGroups = groups.map((/** @type {any} */ g) => {
    const income = g.is_income === 1;
    const cats = categories.filter((/** @type {any} */ c) => c.cat_group === g.id).map((/** @type {any} */ c) => {
      const b = budgeted.get(c.id) ?? 0;
      const a = activity.get(c.id) ?? 0;
      return income
        ? { id: c.id, name: c.name, is_income: true, hidden: false, group_id: g.id, budgeted: b, received: a, balance: a - b, carryover: false }
        : { id: c.id, name: c.name, is_income: false, hidden: false, group_id: g.id, budgeted: b, spent: a, balance: b + a, carryover: false };
    });
    const sum = (/** @type {string} */ key) => cats.reduce((s, c) => s + (/** @type {any} */ (c))[key], 0);
    return income
      ? { id: g.id, name: g.name, is_income: true, hidden: false, budgeted: sum('budgeted'), received: sum('received'), balance: sum('balance'), categories: cats }
      : { id: g.id, name: g.name, is_income: false, hidden: false, budgeted: sum('budgeted'), spent: sum('spent'), balance: sum('balance'), categories: cats };
  });
  const expense = categoryGroups.filter(g => !g.is_income);
  const income = categoryGroups.filter(g => g.is_income);
  const totalBudgeted = expense.reduce((s, g) => s + g.budgeted, 0);
  const totalSpent = expense.reduce((s, g) => s + (/** @type {any} */ (g)).spent, 0);
  const totalIncome = income.reduce((s, g) => s + (/** @type {any} */ (g)).received, 0);
  return {
    month, totalBudgeted, totalBudgetIncome: income.reduce((s, g) => s + g.budgeted, 0),
    totalIncome, totalSpent, totalBalance: totalBudgeted + totalSpent, realSaved: totalIncome + totalSpent,
    categoryGroups,
  };
}

/** API mínima com as leituras de orçamento; qualquer outra chamada falha como o SDK offline. */
function budgetApi() {
  const withDb = (/** @type {(db: any) => any} */ fn) => {
    const db = new Database(/** @type {string} */ (config.actualBudget.directDbPath), { readonly: true });
    try { return fn(db); } finally { db.close(); }
  };
  return {
    getBudgetMonths: async () => withDb(db => [...new Set(_allocations(db, '1900-01', '2999-12')
      .map(r => `${String(r.month).slice(0, 4)}-${String(r.month).slice(4)}`))]),
    getBudgetMonth: async (/** @type {string} */ month) => withDb(db => _month(db, month)),
  };
}

module.exports = { budgetApi };
