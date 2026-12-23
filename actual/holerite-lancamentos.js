'use strict';
// @ts-check
// Descontos do holerite como linhas somente leitura da lista de Transações. Puro: recebe as MESMAS
// parcelas do relatório mensal (`fixos.payroll`, `payrollRubrics().destinations` e a previdência
// ainda não lançada). Nada é gravado no Actual.

const { payslipCreditMonth, REGULAR_PAYSLIP_TYPES } = require('./plano.js');

const EXPENSE_GROUP = 'holerite:despesas';
const PENSION_GROUP = 'holerite:previdencia';
const AMORTIZATION_GROUP = 'holerite:amortizacao';
const UNKNOWN_LOAN_GROUP = 'holerite:sem-composicao';
const ACCOUNT_ID = 'holerite:conta';
const EXPENSE_NATURES = /** @type {const} */ (['contribuicao', 'saude', 'outro']);

/**
 * @typedef {{codigo?: string, descricao?: string, data: string, valor: number}} RubricItem
 * @typedef {{key: string, group: string, date: string, value: number, rubric?: string,
 *   label?: 'charges'|'principal'|'unknown'|'pension'}} Entry
 */

/** Data do último holerite do mês que tem a natureza; sem data de pagamento, `fallback`.
 * @param {any[]} payslips @param {string} natureza @param {string} fallback */
function _lastPayDay(payslips, natureza, fallback) {
  const days = payslips.filter(p => p.rubricas.some((/** @type {any} */ r) => r.natureza === natureza))
    .map(p => p.disponibilidade || fallback).sort();
  return days.at(-1) ?? fallback;
}

/** @param {string} group @param {RubricItem[]} items @param {string} fallback @returns {Entry[]} */
function _rubricEntries(group, items, fallback) {
  return items.map(item => ({
    key: `${group.split(':')[1]}:${item.codigo ?? ''}`, group, value: item.valor,
    date: item.data.length === 10 ? item.data : fallback, rubric: item.descricao ?? '',
  }));
}

/** O id junta mês, origem e data; a ocorrência desempata rubricas repetidas no mesmo dia.
 * @param {string} month @param {Entry[]} entries */
function _toLines(month, entries) {
  const seen = new Map();
  return entries.filter(entry => entry.value !== 0).map(entry => {
    const base = `holerite:${month}:${entry.key}:${entry.date}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return {
      id: `${base}:${count}`, date: entry.date, amount: -entry.value,
      accountId: ACCOUNT_ID, accountName: 'Holerite', flowKind: 'holerite',
      readOnly: true, editable: false, offBudget: false, currency: 'BRL',
      groupId: entry.group, rubric: entry.rubric ?? '', labelKey: entry.label ?? null,
    };
  });
}

/**
 * As linhas do mês. As do grupo de despesas somam exatamente `fixed.total`: o que as rubricas não
 * cobrem vai para juros e encargos.
 * @param {{month: string, today: string, payslips: any[], pension: number,
 *   fixed: {consignado: number, total: number, consignadoPrincipal: number,
 *     consignadoSemComposicao: number},
 *   destinations: {contribuicao: RubricItem[], saude: RubricItem[], outro: RubricItem[],
 *     investment: RubricItem[]}}} input valores em centavos; `pension`, a previdência não lançada
 */
function payslipLines({ month, today, payslips, fixed, destinations, pension }) {
  const paid = payslips.filter(p => payslipCreditMonth(p) === month
    && !(p.disponibilidade && p.disponibilidade > today));
  const [year, number] = month.split('-').map(Number);
  const lastDay = `${month}-${new Date(Date.UTC(year, number, 0)).getUTCDate()}`;
  const fallback = lastDay < today ? lastDay : today;
  // Consignado e previdência em aberto saem só dos holerites regulares: a data também.
  const regular = paid.filter(p => REGULAR_PAYSLIP_TYPES.includes(p.tipo));
  const loanDay = _lastPayDay(regular, 'consignado', fallback);
  const expenses = EXPENSE_NATURES.flatMap(nature =>
    _rubricEntries(EXPENSE_GROUP, destinations[nature], fallback));
  const charges = fixed.total - expenses.reduce((sum, entry) => sum + entry.value, 0);
  const pensions = destinations.investment.reduce((sum, item) => sum + item.valor, 0) === pension
    ? _rubricEntries(PENSION_GROUP, destinations.investment, fallback)
    : [{ key: 'previdencia', group: PENSION_GROUP, value: pension, label: /** @type {const} */ ('pension'),
      date: _lastPayDay(regular, 'previdencia', fallback) }];
  return _toLines(month, [
    { key: 'juros', group: EXPENSE_GROUP, value: charges, date: loanDay, label: 'charges' },
    ...expenses,
    ...pensions,
    { key: 'principal', group: AMORTIZATION_GROUP, value: fixed.consignadoPrincipal,
      date: loanDay, label: 'principal' },
    { key: 'prestacao', group: UNKNOWN_LOAN_GROUP, value: fixed.consignadoSemComposicao,
      date: loanDay, label: 'unknown' },
  ]);
}

/** As linhas pelas parcelas de um relatório mensal; sem folha nele, nenhuma.
 * @param {any} report saída de `fetchMonthlySpendingReport`
 * @param {{month: string, today: string, payslips: any[]}} input */
function payslipLinesFromReport(report, { month, today, payslips }) {
  const fixed = report?.payroll?.fixed;
  const destinations = report?.payrollRubrics?.destinations;
  if (!fixed || !destinations) return [];
  return payslipLines({
    month, today, payslips, fixed, destinations, pension: report.investimento?.payroll ?? 0,
  });
}

module.exports = {
  payslipLines, payslipLinesFromReport, EXPENSE_GROUP, PENSION_GROUP, AMORTIZATION_GROUP, UNKNOWN_LOAN_GROUP,
};
