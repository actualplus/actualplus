'use strict';
// @ts-check
// Livro do demo vivo: os MESMOS módulos das capturas
// (`tools/screenshots/demo/`), com as datas deslocadas para o dia de hoje.
// Nenhum número é escrito aqui — o semeador (`semear.js`) só grava o que este
// módulo devolve, convertendo os ids simbólicos do livro (`aurora`, `c_salario`)
// nos ids que o servidor do Actual Budget gerar.

const catalog = require('../screenshots/demo/catalog.js');
const { buildLedger, balanceAt } = require('../screenshots/demo/ledger.js');
const { SCHEDULES, budgets: anchorBudgets } = require('../screenshots/demo/agenda.js');
const { payslipDocument } = require('../screenshots/demo/payroll.js');
const deslocamento = require('./deslocamento.js');

const { FIRST_MONTH, ACCOUNTS, GROUPS, CATEGORIES, OPENING_DATE, monthRange } = catalog;

/**
 * @typedef {import('../screenshots/demo/ledger.js').Entry} Entry
 * @typedef {{id: string, name: string, category: string|null, acct: string, amount: number,
 *   rule: {frequency: string, interval: number, start: string, patterns: any[], endMode: string,
 *     endDate?: string, skipWeekend?: boolean, weekendSolveMode?: string},
 *   payee?: string|null, transfer?: string, approx?: boolean}} Schedule
 */

/** Data do último dia do mês como string comparável pelo `balanceAt`. @param {string} month */
const _monthEnd = month => `${month}-31`;

/**
 * Monta o livro deslocado.
 * @param {string} [today] data de hoje em São Paulo; padrão é a do relógio
 * @returns {{
 *   plan: ReturnType<typeof deslocamento.shiftPlan>,
 *   calendar: ReturnType<typeof deslocamento.shiftCalendar>,
 *   entries: Entry[],
 *   schedules: Schedule[],
 *   budgets: Record<string, Record<string, number>>,
 *   payslips: ReturnType<typeof payslipDocument>,
 *   netWorthHistory: Record<string, {balances: Record<string, number>}>,
 * }}
 */
function buildBook(today = deslocamento.todayInSaoPaulo()) {
  const plan = deslocamento.shiftPlan(today);
  const calendar = deslocamento.shiftCalendar(plan, catalog);
  const delta = plan.delta;

  // O livro é gerado com o relógio da âncora e só depois deslocado: os valores,
  // os jitters e os saldos continuam sendo os mesmos das capturas.
  const entries = buildLedger()
    .map(entry => ({ ...entry, date: deslocamento.shiftDate(entry.date, delta) }))
    .filter(entry => entry.date <= plan.asOf)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const schedules = SCHEDULES.map(([id, name, category, acct, amount, rule, extra = {}]) => ({
    id, name, category, acct, amount,
    rule: {
      ...rule,
      start: deslocamento.shiftDate(rule.start, delta),
      ...(rule.endDate ? { endDate: deslocamento.shiftDate(rule.endDate, delta) } : {}),
    },
    payee: extra.payee ?? null,
    ...(extra.transfer ? { transfer: extra.transfer } : {}),
    ...(extra.approx ? { approx: true } : {}),
  }));

  const budgets = Object.fromEntries(Object.entries(anchorBudgets())
    .map(([month, cells]) => [deslocamento.shiftMonth(month, delta), cells]));

  const payslips = shiftPayslips(
    payslipDocument(iso => balanceAt(entries, 'fgts', deslocamento.shiftDate(iso, delta))),
    delta);

  return { plan, calendar, entries, schedules, budgets, payslips, netWorthHistory: netWorthHistory(entries, plan) };
}

/**
 * Desloca o documento de holerites (competência, disponibilidade e período de
 * gozo das férias) sem tocar nas rubricas: os valores são os mesmos.
 * @param {ReturnType<typeof payslipDocument>} doc @param {number} delta
 * @returns {ReturnType<typeof payslipDocument>}
 */
function shiftPayslips(doc, delta) {
  /** @type {Record<string, any>} */
  const holerites = {};
  for (const slip of Object.values(doc.holerites ?? {})) {
    const competencia = deslocamento.shiftMonth(slip.competencia, delta);
    const periodo = slip.periodoFruicao
      ? { inicio: deslocamento.shiftDate(slip.periodoFruicao.inicio, delta),
        fim: deslocamento.shiftDate(slip.periodoFruicao.fim, delta) }
      : null;
    holerites[`${competencia}:${slip.tipo}`] = {
      ...slip, competencia, periodoFruicao: periodo,
      disponibilidade: deslocamento.shiftDate(slip.disponibilidade, delta),
    };
  }
  return { ...doc, holerites };
}

/**
 * Fechamento de cada mês do livro deslocado: saldos por conta, como o relatório
 * mensal grava no dia 1º. É o Histórico de patrimônio das telas.
 * @param {Entry[]} entries @param {ReturnType<typeof deslocamento.shiftPlan>} plan
 */
function netWorthHistory(entries, plan) {
  /** @type {Record<string, {balances: Record<string, number>}>} */
  const out = {};
  const first = deslocamento.shiftMonth(FIRST_MONTH, plan.delta);
  for (const month of monthRange(first, plan.asOf.slice(0, 7))) {
    const last = month === plan.asOf.slice(0, 7) ? plan.asOf : _monthEnd(month);
    out[month] = { balances: Object.fromEntries(
      ACCOUNTS.map(([id, name]) => [name, balanceAt(entries, String(id), last)])) };
  }
  return out;
}

/**
 * Nomes de favorecidos do livro, em ordem estável (o semeador cria um por nome).
 * @param {Entry[]} entries @param {Schedule[]} schedules
 * @returns {string[]}
 */
function payeeNames(entries, schedules) {
  return [...new Set([
    ...entries.map(e => e.payee).filter(Boolean),
    ...schedules.map(s => s.payee).filter(Boolean),
  ])].sort();
}

module.exports = {
  buildBook, shiftPayslips, netWorthHistory, payeeNames,
  ACCOUNTS, GROUPS, CATEGORIES, OPENING_DATE, FIRST_MONTH,
};
