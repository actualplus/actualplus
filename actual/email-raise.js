'use strict';
// @ts-check
//
// Aumento do salário base nos e-mails. Fonte única da decisão: o mensal usa a
// competência do aumento (`salaryRaise`); o diário e o semanal só celebram quando
// o salário dessa competência foi creditado de fato — o lançamento real de receita
// na categoria de salário é que data o selo. Sem crédito, não há selo.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { salaryRaise } = require('./holerite-raio-x.js');
const { resolveSalaryCategoryIds } = require('./budget.js');

/** Data ISO → inteiro YYYYMMDD do extrato. @param {string} iso */
const _dateInt = iso => Number(iso.replaceAll('-', ''));

/** Créditos de salário entre `from` (inclusive) e `to` (exclusivo), do mais antigo para o mais novo.
 * @param {import('better-sqlite3').Database} db @param {string} from @param {string} to
 * @param {Set<string>} salaryCategoryIds
 * @returns {Array<{date: string, amount: number, accountId: string|null, categoryId: string|null}>} */
function _salaryCredits(db, from, to, salaryCategoryIds) {
  const ids = [...salaryCategoryIds];
  if (ids.length === 0) return [];
  const rows = db.prepare(`
    SELECT date, amount, acct AS accountId, category FROM transactions
    WHERE tombstone = 0 AND amount > 0 AND (isParent IS NULL OR isParent = 0)
      AND date >= ? AND date < ? AND category IN (${ids.map(() => '?').join(', ')})
    ORDER BY date
  `).all(_dateInt(from), _dateInt(to), ...ids);
  return rows.map(/** @param {any} row */ row => ({
    date: dates.isoDate(dates.parseAbDate(row.date)), amount: row.amount,
    accountId: row.accountId ?? null, categoryId: row.category ?? null,
  }));
}

/** Conta esperada do crédito pelo banco impresso no holerite e o mapeamento do documento.
 * Sem banco ou sem vínculo no documento, não restringe — como na conferência do líquido.
 * @param {import('./holerite.js').PayslipDocument} doc
 * @param {import('./holerite.js').Payslip} payslip
 * @returns {string|undefined} */
function _payslipAccount(doc, payslip) {
  return payslip.bancoCredito ? doc.bancos?.[payslip.bancoCredito]?.conta : undefined;
}

/** Aumento de uma competência cujo salário já caiu na conta: casa o crédito real com a
 * disponibilidade do holerite `mensal` (janela curta, como a conferência do líquido) e
 * devolve o aumento daquela competência. Crédito sem holerite com aumento na janela não conta.
 * @param {import('./holerite.js').PayslipDocument} doc
 * @param {Array<{date: string, amount: number, accountId: string|null}>} credits
 * @param {number} windowDays
 * @returns {{month: string, from: number, to: number, ratio: number, diff: number,
 *   previousMonth: string, creditedOn: string}|null} */
function _creditedRaise(doc, credits, windowDays) {
  const monthly = Object.values(doc.holerites)
    .filter(p => p.tipo === 'mensal' && p.disponibilidade);
  for (const credit of credits) {
    const candidates = monthly
      .filter(payslip => {
        const account = _payslipAccount(doc, payslip);
        return !account || credit.accountId === account;
      })
      .map(payslip => ({
        payslip,
        gap: Math.abs(dates.daysBetween(/** @type {string} */ (payslip.disponibilidade), credit.date)),
      }))
      .filter(candidate => candidate.gap <= windowDays)
      .sort((a, b) => a.gap - b.gap || b.payslip.competencia.localeCompare(a.payslip.competencia));
    for (const { payslip } of candidates) {
      const raise = salaryRaise(doc, payslip.competencia);
      if (raise) return { month: payslip.competencia, ...raise, creditedOn: credit.date };
    }
  }
  return null;
}

/**
 * Aumento a celebrar no e-mail de um período.
 *
 * - Mensal (`month`): o aumento da própria competência, independentemente do crédito.
 * - Diário/semanal (`from`/`to`, `to` exclusivo): só o aumento cuja competência teve
 *   lançamento real de salário na janela, datado pelo crédito (`creditedOn`).
 *
 * @param {object} input
 * @param {import('./holerite.js').PayslipDocument} input.doc
 * @param {string} [input.month] competência AAAA-MM (mensal)
 * @param {string} [input.from] início ISO do período (diário/semanal)
 * @param {string} [input.to] fim ISO exclusivo do período (diário/semanal)
 * @param {import('better-sqlite3').Database|null} [input.db] exigido no período
 * @param {Set<string>} [input.salaryCategoryIds] injetável nos testes
 * @param {number} [input.windowDays]
 * @returns {{month: string, from: number, to: number, ratio: number, diff: number,
 *   previousMonth: string, creditedOn?: string}|null}
 */
function raiseForPeriod({
  doc, month, from, to, db = null, salaryCategoryIds = null,
  windowDays = config.limits.payslipNetWindowDays,
}) {
  if (!doc?.holerites) return null;
  if (month) {
    const raise = salaryRaise(doc, month);
    return raise ? { month, ...raise } : null;
  }
  if (!db || !from || !to) return null;
  const ids = salaryCategoryIds ?? resolveSalaryCategoryIds(db);
  return _creditedRaise(doc, _salaryCredits(db, from, to, ids), windowDays);
}

module.exports = { raiseForPeriod };
