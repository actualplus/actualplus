'use strict';
// @ts-check
//
// Juros previstos de cada parcela agendada de um empréstimo com a divisão de juros e principal
// ligada. É a conta que `actual/parcela-divida.js` fará quando o pagamento for lançado, feita
// antes: os juros de cada data-base ainda não lançada saem da mesma estimativa de
// `nextCorrection` (saldo e taxa do período, último índice conhecido), e cada pagamento leva os
// juros acumulados desde o anterior, limitados ao valor pago.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { estimateNext } = require('./correcao-divida.js');
const { conditionsStore, isEligible, splitEnabled, segmentsOf, pendingPeriods } = require('./condicoes-divida.js');
const { splitPayment } = require('./parcela-divida.js');
const { findCategoryId, IMPORTED_PREFIX } = require('./correcao-divida-lancamento.js');

/**
 * @typedef {import('./correcao-divida.js').Movement} Movement
 * @typedef {{date: string, paid: number, key?: string}} Payment `key` só no que ainda é agendado
 */

/** @param {Movement[]} movements */
const _sum = movements => movements.reduce((total, movement) => total + movement.amount, 0);

/** Juros estimados de cada período ainda não lançado até `until`; para no primeiro sem índice.
 * @param {{record: any, movements: Movement[], known: Record<string, number>, until: string}} input */
function _estimatedCharges({ record, movements, known, until }) {
  const periods = pendingPeriods(record, until);
  /** @type {Movement[]} */
  const charges = [];
  if (!periods.length) return { charges, knownUntil: until };
  let balance = _sum(movements.filter(movement => movement.date <= periods[0].from));
  for (const period of periods) {
    const within = movements.filter(movement => movement.date > period.from && movement.date <= period.to);
    const result = estimateNext({ segments: segmentsOf(record), openingBalance: balance, movements: within,
      period, nominal: period.nominal, known });
    if (result.status !== 'ok') return { charges, knownUntil: dates.addDays(period.to, -1) };
    charges.push({ date: period.to, amount: result.amount });
    balance += _sum(within) - result.amount;
  }
  return { charges, knownUntil: until };
}

/**
 * Juros de cada pagamento agendado, em centavos positivos.
 * @param {{record: any, ledger: Movement[], posted: Movement[], payments: Payment[],
 *   known: Record<string, number>, until: string}} input `ledger`: razão da dívida; `posted`: juros
 *   já lançados (valor positivo); `payments`: os lançados (já no razão) e os agendados (com `key`)
 * @returns {Map<string, number>}
 */
function estimateInterest({ record, ledger, posted, payments, known, until }) {
  const scheduled = payments.filter(payment => payment.key);
  const movements = ledger.concat(scheduled.map(payment => ({ date: payment.date, amount: payment.paid })));
  const estimated = _estimatedCharges({ record, movements, known, until });
  const charges = posted.concat(estimated.charges);
  const interest = new Map();
  let current = '';
  let due = 0;
  for (const payment of [...payments].sort((a, b) => a.date.localeCompare(b.date))) {
    if (payment.date !== current) {
      due = _sum(charges.filter(charge => charge.date > current && charge.date <= payment.date));
      current = payment.date;
    }
    const part = splitPayment(payment.paid, due);
    due -= part.interest;
    if (payment.key && payment.date <= estimated.knownUntil) interest.set(payment.key, part.interest);
  }
  return interest;
}

/** Registro de condições da conta, quando ela divide os pagamentos.
 * @returns {(accountId: string) => any} */
function splitRecords() {
  const doc = conditionsStore.read();
  if (!Object.values(doc.contas).some(splitEnabled)) return () => null;
  const { debtContractsStore } = require('./contratos-divida.js');
  const { loansStore } = require('./loans-store.js');
  const contracts = debtContractsStore.read().contas;
  const loans = new Set(Object.values(loansStore.read().items || {})
    .flatMap((/** @type {any} */ item) => (item.loans || []).map((/** @type {any} */ loan) => loan.id)));
  return accountId => {
    const record = doc.contas[accountId];
    if (!record || !splitEnabled(record)) return null;
    const conta = (config.actualBudget.contas || []).find((/** @type {any} */ c) => c.id === accountId);
    const eligible = isEligible({ conta, contract: contracts[accountId], loanLinked: !!conta?.dividaId && loans.has(conta.dividaId) });
    return eligible ? record : null;
  };
}

/** Categoria dos juros no orçamento, a mesma da correção. @param {any} db @returns {string|null} */
function interestCategoryId(db) {
  return findCategoryId(db.prepare('SELECT id, name FROM categories WHERE tombstone = 0').all());
}

/** Razão da dívida, juros já lançados e pagamentos recebidos de conta do orçamento.
 * @param {any} db @param {string} accountId */
function readDebt(db, accountId) {
  const iso = (/** @type {number} */ value) => dates.isoDate(dates.parseAbDate(value));
  const rows = db.prepare(`
    SELECT t.date, t.amount, t.financial_id AS importedId, source.offbudget AS sourceOffbudget
    FROM transactions t
    LEFT JOIN transactions peer ON peer.id = t.transferred_id AND peer.tombstone = 0
    LEFT JOIN accounts source ON source.id = peer.acct AND source.tombstone = 0
    WHERE t.acct = ? AND t.tombstone = 0 AND COALESCE(t.isParent, 0) = 0
    ORDER BY t.date`).all(accountId);
  const prefix = `${IMPORTED_PREFIX}:${accountId}:`;
  return {
    ledger: rows.map((/** @type {any} */ row) => ({ date: iso(row.date), amount: row.amount })),
    posted: rows.filter((/** @type {any} */ row) => row.importedId?.startsWith(prefix))
      .map((/** @type {any} */ row) => ({ date: iso(row.date), amount: -row.amount })),
    payments: rows.filter((/** @type {any} */ row) => row.amount > 0 && row.sourceOffbudget === 0)
      .map((/** @type {any} */ row) => ({ date: iso(row.date), paid: row.amount })),
  };
}

module.exports = { estimateInterest, splitRecords, interestCategoryId, readDebt };
