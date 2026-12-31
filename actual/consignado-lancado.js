'use strict';
// @ts-check

/** @typedef {{id?: string, accountId: string, date: number, amount: number, expenseCategory: string|null,
 *   description?: string, sourceAccountId?: string}} LoanPayment */
/** @typedef {{amount: number, dates: Set<number>, rubrics: import('./holerite.js').Rubric[]}} LoanDue */

const INSTALLMENT = /\b(?:parcela|presta[çc][ãa]o|install?ment)\b/iu;
const OUTSIDE_INSTALLMENT = /\b(?:boleto|liquida\p{L}*|quita\p{L}*|renova\p{L}*|refinancia\p{L}*|extraordin[aá]ri\p{L}*|antecipa\p{L}*|avuls\p{L}*|libera\p{L}*|desembolso)\b/iu;
const REVERSAL = /\bestorn\p{L}*\b/iu;
const EXCESS_CENTS = 1;

/** Débitos para a conta do consignado e créditos que podem estornar esses débitos.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number, openAccountsOnly?: boolean}} window
 * @returns {LoanPayment[]} */
function loanPaymentCandidates(db, { from, to, openAccountsOnly = false }) {
  const { aberturaSql, aporteCategoryIds, naturezaDe } = require('./classificacao.js');
  const { flowAccountSql, flowPerimeterSql } = require('./fluxo.js');
  const opts = { openAccountsOnly };
  const { joins, where } = flowPerimeterSql(db, opts);
  const aporteCatIds = aporteCategoryIds(db);
  const rows = db.prepare(`
    SELECT t.id, t.acct AS sourceAccountId, COALESCE(peer.acct, p.transfer_acct) AS accountId, t.date, -t.amount AS amount,
      CASE WHEN ${where} THEN c.id END AS expenseCategory,
      CONCAT_WS(' ', t.notes, t.imported_description) AS description,
      c.id AS categoryId, g.is_income AS isIncome, g.is_income IS NOT NULL AS hasGroupNature,
      g.name AS groupName, peer.id AS peerId
    FROM transactions t
    ${joins}
    LEFT JOIN payees p ON p.id = t.description
    LEFT JOIN transactions peer ON peer.id = t.transferred_id AND peer.tombstone = 0
    WHERE t.tombstone = 0 AND COALESCE(t.isParent, 0) = 0
      AND ${flowAccountSql('a', opts)} AND NOT (${aberturaSql(db)})
      AND COALESCE(peer.acct, p.transfer_acct) IS NOT NULL
      AND t.amount <> 0 AND t.date >= ? AND t.date < ?
    ORDER BY t.date, t.id
  `).all(from, to);
  return rows.filter(({ categoryId, isIncome, hasGroupNature, groupName, peerId, amount, expenseCategory, description }) => {
    const { natureza, subtipo } = naturezaDe({ categoryId, isIncome, group: groupName, aporteCatIds, amount: -amount,
      transfer: categoryId === null && peerId !== null });
    if (amount < 0) return natureza === 'despesa' ? Boolean(expenseCategory)
      : natureza === 'transferencia' && subtipo !== 'resgate' && REVERSAL.test(description);
    // Despesa precisa de um grupo identificado. Sem categoria, só entra com vínculo.
    return (natureza === 'transferencia' && subtipo !== 'aporte') || (natureza === 'despesa' && hasGroupNature);
  })
    .map(({ id, sourceAccountId, accountId, date, amount, expenseCategory, description }) =>
      ({ id, sourceAccountId, accountId, date, amount, expenseCategory, description }));
}

/** @param {Array<{amount: number}>} list */
const total = list => list.reduce((sum, p) => sum + p.amount, 0);

/** Abate cada crédito dos débitos da mesma conta bancária e categoria. Crédito maior que o
 * que resta a abater é dinheiro novo (renovação), não estorno.
 * @param {LoanPayment[]} entries */
function netDebits(entries) {
  const debits = entries.filter(p => p.amount > 0).map(p => ({
    gross: p.amount, ...p, reversals: /** @type {Array<{id?: string, amount: number}>} */ ([]),
  }));
  for (const credit of entries.filter(p => p.amount < 0)) {
    const origin = debits.filter(p => p.sourceAccountId === credit.sourceAccountId
      && p.expenseCategory === credit.expenseCategory);
    let left = -credit.amount;
    if (total(origin) < left) continue;
    const exact = origin.find(p => p.amount === left);
    for (const debit of exact ? [exact] : origin) {
      const used = Math.min(left, debit.amount);
      if (used > 0) debit.reversals.push({ id: credit.id, amount: used });
      debit.amount -= used;
      left -= used;
    }
  }
  return debits;
}

/** @param {ReturnType<typeof netDebits>} debits @param {number} limit */
function upTo(debits, limit) {
  let left = limit;
  return debits.map(p => {
    const amount = Math.min(p.amount, left);
    left -= amount;
    return { ...p, amount };
  }).filter(p => p.amount > 0);
}

/** Débitos da categoria mais provável primeiro: a que tem um débito, ou a soma deles, mais perto da parcela.
 * A soma cobre a parcela paga em partes. Descrição e data da folha só desempatam: uma amortização pode citar
 * a parcela ou cair no dia da folha. Pagamento avulso fica por último.
 * @param {ReturnType<typeof netDebits>} debits @param {number[]} amounts @param {Set<number>} dates */
function byClosestCategory(debits, amounts, dates) {
  const outside = (/** @type {LoanPayment} */ p) => OUTSIDE_INSTALLMENT.test(p.description || '');
  /** @type {Map<string, ReturnType<typeof netDebits>>} */
  const groups = new Map();
  for (const debit of debits.filter(p => p.amount > 0)) {
    const key = `${outside(debit)}:${debit.expenseCategory}`;
    groups.set(key, [...(groups.get(key) ?? []), debit]);
  }
  return [...groups.values()].map(group => {
    // O estorno pode alterar o líquido sem apagar o valor original.
    const values = [...group.flatMap(p => [p.amount, p.gross]), total(group)];
    return { group, rank: [Number(outside(group[0])),
      Math.min(...amounts.flatMap(amount => values.map(value => Math.abs(value - amount)))),
      Number(!group.some(p => INSTALLMENT.test(p.description || ''))), Number(!group.some(p => dates.has(p.date)))] };
  }).sort((a, b) => a.rank.reduce((order, value, i) => order || value - b.rank[i], 0)).flatMap(({ group }) => group);
}

/** Prioriza débitos exatos e depois a categoria de valor mais próximo da parcela.
 * @param {ReturnType<typeof netDebits>} debits @param {LoanDue} due */
function expensePayments(debits, { amount: limit, dates, rubrics }) {
  const aggregate = debits.find(p => p.amount === limit);
  if (aggregate) return [aggregate];
  const amounts = rubrics.map(r => r.valor);
  const exact = [];
  const remaining = debits.filter(p => {
    const index = amounts.indexOf(p.amount);
    if (index < 0) return true;
    amounts.splice(index, 1);
    exact.push(p);
    return false;
  });
  const room = limit - total(exact);
  if (room === 0) return exact;
  const targets = [room, ...amounts];
  return [...exact, ...upTo(byClosestCategory(remaining, targets, dates), room)];
}

/** Transferência não entra na despesa, então só é reconhecida com evidência: a data da
 * folha ou a descrição da parcela, e um valor que feche. Na dúvida, não reconhece.
 * @param {LoanPayment[]} entries @param {LoanDue} due @param {number} expensed */
function identifiedTransfers(entries, due, expensed) {
  const identified = (/** @type {LoanPayment} */ p) => INSTALLMENT.test(p.description || '');
  const candidates = netDebits(entries.filter(p => !OUTSIDE_INSTALLMENT.test(p.description || '')
    && (p.amount < 0 || due.dates.has(p.date) || identified(p))));
  const fits = (/** @type {number} */ value) => value >= due.amount && value <= due.amount + EXCESS_CENTS;
  const amounts = due.rubrics.map(r => r.valor);
  const partial = candidates.every(p => {
    if (identified(p)) return true;
    const index = amounts.indexOf(p.gross);
    if (index < 0) return false;
    amounts.splice(index, 1);
    return true;
  });
  const net = total(candidates);
  const gross = candidates.reduce((sum, p) => sum + p.gross, 0);
  const room = due.amount - expensed;
  const conciliates = net <= room + EXCESS_CENTS && (fits(expensed + net) || fits(expensed + gross) || partial);
  const payments = conciliates ? upTo(candidates, room) : [];
  // Inclui pares totalmente estornados, cujo líquido não entra em payments.
  const transferOffsets = [...payments, ...candidates.filter(p => p.amount === 0)]
    .flatMap(({ id, amount, reversals }) => [{ id, amount: -(amount + total(reversals)) }, ...reversals]);
  return { payments, transferOffsets };
}

/** A conta pode receber parcelas de várias rubricas no mesmo mês. Em despesa vale o
 * líquido do mês, até o valor da parcela; o que passar continua despesa.
 * @param {import('./holerite.js').Payslip[]} payslips
 * @param {string} month @param {LoanPayment[]} payments */
function matchLoanPayments(payslips, month, payments) {
  /** @type {Map<string, LoanDue>} */
  const dues = new Map();
  for (const slip of payslips) {
    const date = Number((slip.disponibilidade || '').replaceAll('-', ''));
    for (const rubric of slip.rubricas) {
      if (rubric.tipo !== 'desconto' || rubric.natureza !== 'consignado' || !rubric.conta || rubric.valor <= 0) continue;
      const due = dues.get(rubric.conta) ?? { amount: 0, dates: new Set(), rubrics: [] };
      due.amount += rubric.valor;
      if (date) due.dates.add(date);
      due.rubrics.push(rubric);
      dues.set(rubric.conta, due);
    }
  }
  const ym = Number(month.replace('-', ''));
  const inMonth = payments.filter(p => Math.trunc(p.date / 100) === ym);
  const matches = [];
  for (const [accountId, due] of dues) {
    const entries = inMonth.filter(p => p.accountId === accountId);
    const expensed = expensePayments(netDebits(entries.filter(p => p.expenseCategory)), due);
    const { payments: transferred, transferOffsets } =
      identifiedTransfers(entries.filter(p => !p.expenseCategory), due, total(expensed));
    const paid = [...expensed, ...transferred];
    if (paid.length || transferOffsets.length) matches.push({ payments: paid, rubrics: due.rubrics, transferOffsets });
  }
  return matches;
}

module.exports = { loanPaymentCandidates, matchLoanPayments };
