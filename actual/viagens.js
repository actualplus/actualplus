'use strict';
// @ts-check

const { resolveCategoryId } = require('./categories.js');
const { fetchFlowRows, summarizeFlows } = require('./fluxo.js');
const { actualBudget } = require('../config/config.js');

/** @param {import('better-sqlite3').Database} db @param {string} nome */
function categoryIdByName(db, nome) {
  const procurado = nome.trim().toLowerCase();
  if (!procurado) return null;
  const encontradas = db.prepare('SELECT id, name FROM categories WHERE tombstone = 0').all()
    .filter(row => typeof row.name === 'string' && row.name.trim().toLowerCase() === procurado);
  return encontradas.length === 1 ? resolveCategoryId(db, encontradas[0].id) : null;
}

/** @param {import('better-sqlite3').Database} db
 * @param {import('./categories.js').CategoryRef|null} ref */
function configuredId(db, ref) {
  if (typeof ref === 'string') return categoryIdByName(db, ref);
  if (!ref || typeof ref !== 'object' || ref.tipo === 'grupo') return null;
  const id = typeof ref.id === 'string' ? ref.id.trim() : '';
  if (id) return resolveCategoryId(db, id);
  return typeof ref.rotulo === 'string' ? categoryIdByName(db, ref.rotulo) : null;
}

/**
 * Linhas de viagens de qualquer período, no perímetro do fluxo do orçamento.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number}} window YYYYMMDD, fim exclusivo
 * @param {{travelAllowanceCategory: import('./categories.js').CategoryRef|null,
 *          workTravelCategory: import('./categories.js').CategoryRef|null}} [settings]
 */
function workTripRows(db, window, settings = actualBudget) {
  const allowanceId = configuredId(db, settings.travelAllowanceCategory);
  const expenseId = configuredId(db, settings.workTravelCategory);
  if (!allowanceId || !expenseId) return null;
  const allowance = resolveCategoryId(db, allowanceId);
  const expense = resolveCategoryId(db, expenseId);
  if (!allowance || !expense || allowance === expense) return null;

  return fetchFlowRows(db, window).filter(row =>
    (row.kind === 'receita' && row.categoryId === allowance)
    || (row.kind === 'despesa' && row.categoryId === expense));
}

/** Saldo em centavos, com receita líquida de estornos e despesa bruta.
 * @param {import('./fluxo.js').FlowRow[]} rows */
function summarizeWorkTrips(rows) {
  const { receita, reembolso, despesaBruta } = summarizeFlows(rows);
  return {
    allowance: receita,
    reimbursement: reembolso,
    grossExpense: despesaBruta,
    balance: receita + reembolso - despesaBruta,
    hasActivity: rows.some(row => row.credit !== 0 || row.debit !== 0),
  };
}

/** @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number}} window
 * @param {Parameters<typeof workTripRows>[2]} [settings] */
function workTripBalance(db, window, settings) {
  const rows = workTripRows(db, window, settings);
  return rows && summarizeWorkTrips(rows);
}

/** @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number}} window */
function monthlyWorkTrips(db, window) {
  const month = workTripBalance(db, window);
  if (!month?.hasActivity) return null;
  const january = Math.trunc(window.from / 10000) * 10000 + 101;
  const year = workTripBalance(db, { from: january, to: window.to });
  return year ? { ...month, yearToDate: year.balance } : null;
}

module.exports = { workTripBalance, monthlyWorkTrips };
