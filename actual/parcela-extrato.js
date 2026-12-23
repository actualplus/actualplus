'use strict';
// @ts-check
//
// Casa pagamentos com as prestações do extrato do contrato, que informa os juros de cada uma.
// Usado na divisão do pagamento (`actual/parcela-divida.js`) e na projeção das parcelas
// agendadas (`actual/cash-events.js`). Puro.

const dates = require('../lib/dates.js');
const { MATCH_ADVANCE_DAYS } = require('./schedule-occurrences.js');
const { accountInstallments } = require('./contratos-divida.js');

/** Centavo de arredondamento entre o extrato e o que o banco debita. */
const CENTS_TOLERANCE = 1;

/** @typedef {import('./contratos-divida.js').Installment} Installment */

/** Juros e mora da prestação em centavos; `null` quando o extrato não informa os juros.
 * @param {Installment} p @returns {number|null} */
const installmentInterest = p => (p.juros === null ? null : p.juros + (p.mora ?? 0));

/** O extrato informa juros prestação a prestação (e não só os da próxima, como o do banco SAC)?
 * @param {import('./contratos-divida.js').DebtContract} contract */
function hasInstallmentInterest(contract) {
  const rows = contract.prestacoes ?? [];
  return rows.filter(p => (p.juros ?? 0) > 0).length * 2 > rows.length;
}

/** Distância em dias do pagamento à prestação, ou `null` se valor ou data não casam. O
 * vencimento vale na janela da conferência de agendamentos; na paga, a data do pagamento também.
 * @param {Installment} p @param {{date: string, paid: number}} payment @returns {number|null} */
function _distance(p, { date, paid }) {
  const values = [p.prestacao, p.prestacao + (p.mora ?? 0)];
  // O extrato traz a prestação bruta, antes do FGTS; o débito na conta é o líquido.
  if (p.fgts) values.push(p.prestacao - p.fgts, p.prestacao + (p.mora ?? 0) - p.fgts);
  if (!values.some(value => Math.abs(value - paid) <= CENTS_TOLERANCE)) return null;
  const gaps = [p.vencimento, p.pagamento].filter(Boolean)
    .map(day => Math.abs(dates.daysBetween(/** @type {string} */ (day), date)))
    .filter(gap => gap <= MATCH_ADVANCE_DAYS);
  return gaps.length ? Math.min(...gaps) : null;
}

/**
 * Prestação de cada pagamento, dos contratos atual e anteriores. Os pares mais próximos saem
 * primeiro e cada prestação serve a um pagamento só.
 * @param {import('./contratos-divida.js').DebtAccountRecord} record
 * @param {Array<{id: string, date: string, paid: number}>} payments
 * @returns {Map<string, Installment>} por `id` do pagamento
 */
function assignInstallments(record, payments) {
  const pairs = [];
  for (const { installment } of accountInstallments(record)) {
    for (const payment of payments) {
      const gap = _distance(installment, payment);
      if (gap !== null) pairs.push({ gap, payment, installment });
    }
  }
  pairs.sort((a, b) => a.gap - b.gap || a.payment.date.localeCompare(b.payment.date)
    || a.payment.id.localeCompare(b.payment.id));
  const assigned = new Map();
  const used = new Set();
  for (const { payment, installment } of pairs) {
    if (assigned.has(payment.id) || used.has(installment)) continue;
    assigned.set(payment.id, installment);
    used.add(installment);
  }
  return assigned;
}

/** Juros da prestação a vencer que casa com a parcela agendada, limitados ao valor; `null` sem ela.
 * @param {import('./contratos-divida.js').DebtAccountRecord} record
 * @param {{date: string, paid: number}} payment */
function futureInterest(record, payment) {
  const match = (record.prestacoes ?? [])
    .filter(p => p.pagamento === null && _distance(p, payment) !== null)
    .sort((a, b) => /** @type {number} */ (_distance(a, payment)) - /** @type {number} */ (_distance(b, payment)))[0];
  const interest = match ? installmentInterest(match) : null;
  return interest === null ? null : Math.min(interest, payment.paid);
}

module.exports = { installmentInterest, hasInstallmentInterest, assignInstallments, futureInterest };
