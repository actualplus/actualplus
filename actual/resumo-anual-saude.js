'use strict';
// @ts-check

const { reserveHealthFrom } = require('./insights.js');

const REFERENCES = Object.freeze({
  expenses: { min: null, max: 1 }, fixed: { min: 0.5, max: 0.6 },
  debtService: { min: null, max: 0.36 }, creditUsage: { min: null, max: 0.3 },
  reserve: { min: 3, max: 6 }, contributions: { min: 0.15, max: 0.2 },
  debtToAssets: { min: null, max: 0.5 },
});

/** @param {keyof typeof REFERENCES} key
 * @param {number|null} numerator @param {number|null} denominator
 * @param {string|null} reason @param {number|null} measured */
function indicator(key, numerator, denominator, reason = null, measured = null) {
  const { min, max } = REFERENCES[key];
  const value = numerator != null && denominator != null && denominator > 0 ? (measured ?? numerator / denominator) : null;
  return { numerator, denominator, value, reference: { min, max },
    status: value == null ? 'unavailable' : min != null && value < min ? 'below'
      : value > max ? 'above' : 'within',
    reason: value == null ? reason ?? 'no_positive_denominator' : null };
}

function annualHealth(result, months, fixed, debtService, credit, wealth) {
  const avgExpense = months ? result.expense / months : null;
  const reserve = credit.reserveBalance == null || avgExpense == null || avgExpense <= 0 ? null : reserveHealthFrom({
    name: '', balance: credit.reserveBalance, avgSpending: avgExpense, reserveTargetMonths: REFERENCES.reserve.max,
    liquidity: { state: 'unknown', reason: 'unavailable', availableToday: null, locked: null, lockedUntil: null,
      unknown: null, collectedAt: null },
  });
  const regular = result.unclassifiedIncome == null || result.unclassifiedIncome === 0 ? result.regularIncome : null;
  return {
    expenses: indicator('expenses', result.expense, result.income, result.reason),
    fixed: indicator('fixed', fixed, regular, 'regular_income_unavailable'),
    debtService: { ...indicator('debtService', debtService.service, debtService.income, debtService.reason),
      months: debtService.months },
    creditUsage: indicator('creditUsage', credit.used, credit.limit, credit.reason),
    reserve: indicator('reserve', reserve?.currentBalance ?? credit.reserveBalance, avgExpense,
      credit.reserveBalance == null ? 'no_reserve_balance' : result.reason, reserve?.currentMonths ?? null),
    contributions: indicator('contributions', result.aportes, regular, 'regular_income_unavailable'),
    debtToAssets: indicator('debtToAssets', wealth.debt, wealth.assets, wealth.reason),
  };
}

module.exports = { annualHealth };
