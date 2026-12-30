'use strict';
// @ts-check
// Saldo previsto de um mês que ainda não começou: resultado dos agendamentos,
// mais transferências, menos o que está orçado e ainda não tem agendamento nem
// lançamento (mais a receita orçada sem nada no mês).

const { withDb } = require('./db.js');
const { readBudgetMode, readRawAllocations } = require('./budget-semantics.js');
const { _coverEstimate } = require('./forecast.js');

/** @typedef {{id: string, isIncome: boolean, amount: number}} CategoryBudget */
/** @typedef {{categoryId?: string|null, amount: number, parts?: KnownFact[]}} KnownFact */

/** Categorias vivas e visíveis, o universo da base Orçado da Projeção, com o
 * grupo de transferências incluído.
 * @param {any} db @returns {Map<string, boolean>} id → é receita */
function _visibleCategories(db) {
  return new Map(db.prepare(`
    SELECT c.id, g.is_income AS isIncome
    FROM categories c
    JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0 AND g.tombstone = 0 AND c.hidden = 0 AND g.hidden = 0
  `).all().map(row => [row.id, Boolean(row.isIncome)]));
}

/** @param {any} snapshot @returns {CategoryBudget[]|null} */
function _envelopeBudget(snapshot) {
  if (snapshot?.mode !== 'envelope' || snapshot.available !== true) return null;
  return snapshot.groups.filter(group => !group.isIncome && !group.hidden)
    .flatMap(group => group.categories.filter(category => !category.hidden))
    .map(category => ({ id: category.id, isIncome: false, amount: category.allocated }));
}

/**
 * Orçado do mês por categoria, em centavos. `null` quando o Envelope não tem
 * dado confiável do mês. O Envelope não orça receita.
 * @param {any} db
 * @param {string} month YYYY-MM
 * @param {any} snapshot retrato Envelope do mês (`loadBudgetContext`); ignorado em Tracking
 * @returns {CategoryBudget[]|null}
 */
function readForecastBudget(db, month, snapshot) {
  const mode = readBudgetMode(db);
  if (mode === 'envelope') return _envelopeBudget(snapshot);
  const categories = _visibleCategories(db);
  return readRawAllocations(db, mode, month)
    .filter(row => categories.has(row.category))
    .map(row => ({
      id: row.category, isIncome: categories.get(row.category) === true, amount: row.amount,
    }));
}

/** Soma dos fatos do mês por categoria; agendamento dividido entra pelas partes.
 * @param {KnownFact[]} events @returns {Map<string, number>} */
function _knownByCategory(events) {
  const known = new Map();
  for (const fact of events.flatMap(event => event.parts || [event])) {
    if (!fact.categoryId) continue;
    known.set(fact.categoryId, (known.get(fact.categoryId) || 0) + fact.amount);
  }
  return known;
}

/**
 * Saldo previsto do mês, em centavos. Saída: soma o que o orçado passa do que já
 * está agendado ou lançado (crédito abate). Receita: categoria com qualquer fato
 * no mês vale por ele; só a sem nada soma o orçado. Sem nenhum valor orçado, o
 * saldo é indisponível — nunca zero.
 * @param {{budget: CategoryBudget[]|null, events: KnownFact[], net: number,
 *   transfers: number}} input
 * @returns {{available: false}|{available: true, unscheduled: number,
 *   budgetedIncome: number, balance: number}}
 */
function computeForecastBalance({ budget, events, net, transfers }) {
  if (!budget?.some(row => row.amount !== 0)) return { available: false };
  const known = _knownByCategory(events);
  let unscheduled = 0, budgetedIncome = 0;
  for (const { id, isIncome, amount } of budget) {
    if (isIncome) {
      if (!known.has(id)) budgetedIncome += amount;
      continue;
    }
    const spent = -(known.get(id) || 0);
    unscheduled += _coverEstimate(amount, spent) - spent;
  }
  return {
    available: true, unscheduled, budgetedIncome,
    balance: net + transfers - unscheduled + budgetedIncome,
  };
}

/**
 * Saldo previsto de um mês futuro, lido do orçamento aberto.
 * @param {{month: string, events: KnownFact[], net: number, transfers: number,
 *   snapshot?: any}} input
 */
function fetchForecastBalance({ month, events, net, transfers, snapshot = null }) {
  const budget = withDb(db => readForecastBudget(db, month, snapshot));
  return computeForecastBalance({ budget, events, net, transfers });
}

module.exports = { computeForecastBalance, readForecastBudget, fetchForecastBalance };
