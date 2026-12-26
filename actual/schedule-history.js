'use strict';
// @ts-check

// Histórico de ocorrências dos agendamentos, só para leitura. Não há pareamento
// próprio: a atribuição de pagamentos é a de `_deriveScheduleDivergence`, sobre o
// calendário de `schedule-history-calendar.js`. O intervalo só filtra a saída.
// Nada é gravado, nem a observação do `next_date`.

const dates = require('../lib/dates.js');
const { accountCurrency } = require('../lib/format-shared.js');
const { withDb } = require('./db.js');
const {
  _fetchAllScheduleRows, _fetchCategoryMap, _fetchLinkedTransactions, _deriveScheduleDivergence,
  _budgetNamespace, _scheduleNamespace, _placePastDue,
} = require('./cash-events.js');
const {
  asSdkReads, calendarWindow, isIsoDate, projectionRequests, scheduleCalendar, toDateInt,
} = require('./schedule-history-calendar.js');
const { projectScheduleDates } = require('./schedule-dates.js');
const { _scheduleRule } = require('./schedule-definitions.js');
const {
  scheduleOccurrencesStore, coverageBySchedule, coverageTransactions, paymentKey,
  isManualResolution, dateIntToIso,
} = require('./schedule-occurrences.js');

const MAX_RANGE_DAYS = 3660;
const PAYMENT_REASONS = {
  pulada: 'pulada', 'resolvida-manualmente': 'sem-comprovacao', pendente: 'sem-pagamento',
  atrasada: 'sem-pagamento', desconhecida: 'sem-evidencia',
};

/** @typedef {import('./schedule-occurrences.js').LinkedPayment & {amount: number}} Payment */
/** @typedef {ReturnType<typeof scheduleCalendar>} Calendar */
/**
 * @typedef {{id: string, date: string, amount: number|null, currency: 'BRL'|'USD'|null}} HistoryTransaction
 * @typedef {{key: string, scheduleId: string, nominalDate: string|null, dueDate: string,
 *   status: 'paga'|'pulada'|'pendente'|'atrasada'|'resolvida-manualmente'|'desconhecida',
 *   evidence: string|null, reason: string|null, transactions: HistoryTransaction[],
 *   effectiveDate: string|null, paidAmount: number|null,
 *   currency: 'BRL'|'USD'|null, delayDays: number|null, paymentReason: string|null,
 *   expectedAmount: null, expectedAmountReason: string}} HistoryOccurrence
 * @typedef {{scheduleId: string, name: string|null, completed: boolean,
 *   calendarSource: 'regra-atual'|null,
 *   dateSource: import('./schedule-history-calendar.js').DateSource,
 *   coverage: {status: 'completa'|'parcial', from: string, to: string, reasons: string[]},
 *   unassignedTransactionIds: string[], occurrences: HistoryOccurrence[]}} ScheduleHistory
 */

/** @param {{from: string, to: string}} range */
function _parseRange({ from, to }) {
  if (!isIsoDate(from) || !isIsoDate(to) || from > to
    || dates.daysBetween(from, to) > MAX_RANGE_DAYS) {
    throw new TypeError(`intervalo inválido: from=${from} to=${to} `
      + `(YYYY-MM-DD, from <= to, até ${MAX_RANGE_DAYS} dias)`);
  }
  return { from, to, fromInt: toDateInt(from), toInt: toDateInt(to) };
}

/** Lançamentos de um pagamento: o próprio ou, sem FK no pai, os filhos do split.
 * @param {Payment} payment @param {Payment[]} payments */
function _members(payment, payments) {
  if (!payment.isChild) return [payment];
  const key = paymentKey(payment);
  return payments.filter(member => paymentKey(member) === key)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Pagamentos atribuídos a cada vencimento. Cada grupo é um pagamento: o pai do
 * split, ou os filhos deste agendamento quando só eles têm a FK.
 * @param {Payment[]} payments @param {Map<string, number>} paymentDueDates
 */
function _paymentsByDue(payments, paymentDueDates) {
  /** @type {Map<number, Payment[]>} */
  const byDue = new Map();
  const ordered = coverageTransactions(payments)
    .sort((a, b) => a.date - b.date || a.id.localeCompare(b.id));
  for (const payment of ordered) {
    const key = paymentKey(payment);
    const due = paymentDueDates.get(key);
    if (due === undefined || payment.unsettled) continue;
    byDue.set(due, [...(byDue.get(due) ?? []), ..._members(payment, payments)]);
  }
  return byDue;
}

/**
 * Situação de um vencimento sem pagamento atribuído.
 * @param {number} date
 * @param {{derived: any, calendar: Calendar, completed: boolean,
 *   todayInt: number, rawDate: string|null}} ctx
 * @returns {{status: HistoryOccurrence['status'], evidence: string|null, reason: string|null}}
 */
function _openState(date, { derived, calendar, completed, todayInt, rawDate }) {
  const record = derived.records.get(date);
  const due = () => (_placePastDue({ next_date: date, _date: rawDate }, todayInt).overdue ? 'atrasada' : 'pendente');
  if (derived.covered.get(date)?.status === 'pulada') {
    return { status: 'pulada', evidence: 'pular', reason: null };
  }
  if (isManualResolution(record)) {
    return { status: 'resolvida-manualmente', evidence: 'manual', reason: 'sem-comprovacao' };
  }
  if (record?.status === 'paga') {
    return { status: 'desconhecida', evidence: record.source,
      reason: 'lancamento-do-registro-ausente' };
  }
  if (derived.inferred.includes(date) || record?.status === 'pendente') {
    return { status: due(), evidence: record?.source ?? 'inferida', reason: null };
  }
  if (!completed && calendar.hasNext && date >= calendar.nextDateInt) {
    return { status: due(), evidence: 'proxima-data', reason: null };
  }
  return { status: 'desconhecida', evidence: null, reason: 'sem-evidencia' };
}

/** @param {Payment[]} payments @param {Map<string, any>} details @param {string} dueDate */
function _paidFields(payments, details, dueDate) {
  const transactions = payments.map(payment => {
    // O leitor de vínculos troca valor ausente por 0; aqui a ausência é preservada.
    const { accountName: name, amount } = details.get(payment.id);
    return { id: payment.id, date: dateIntToIso(payment.date), amount,
      currency: name ? accountCurrency(name) : null };
  });
  const currencies = [...new Set(transactions.map(transaction => transaction.currency))];
  const mixed = currencies.length > 1;
  const currency = mixed ? null : currencies[0];
  const effectiveDate = transactions.map(transaction => transaction.date).sort().at(-1);
  const incomplete = transactions.some(transaction => transaction.amount === null);
  const reason = (mixed && 'moedas-diferentes') || (incomplete && 'valor-ausente')
    || (!currency && 'moeda-desconhecida') || null;
  return {
    transactions, effectiveDate, currency,
    paidAmount: mixed || incomplete ? null
      : transactions.reduce((total, item) => total + item.amount, 0),
    delayDays: dates.daysBetween(dueDate, effectiveDate),
    paymentReason: reason,
  };
}

/** @param {HistoryOccurrence['status']} status */
function _unpaidFields(status) {
  return { transactions: [], effectiveDate: null, paidAmount: null, currency: null,
    delayDays: null, paymentReason: PAYMENT_REASONS[status] };
}

/** @param {number} date @param {Payment[]} payments @param {any} ctx
 * @returns {HistoryOccurrence} */
function _occurrenceOn(date, payments, ctx) {
  const dueDate = dateIntToIso(date);
  const nominal = ctx.calendar.nominalOf(date);
  const nominalDate = nominal === null ? null : dateIntToIso(nominal);
  const base = { key: `${ctx.id}@${dueDate}@${nominalDate ?? '#0'}`, scheduleId: ctx.id,
    nominalDate, dueDate, expectedAmount: null, expectedAmountReason: 'sem-fonte-historica' };
  if (payments.length > 0) {
    return { ...base, status: 'paga', evidence: ctx.derived.covered.get(date).source, reason: null,
      ..._paidFields(payments, ctx.details, dueDate) };
  }
  const state = _openState(date, ctx);
  return { ...base, ...state, ..._unpaidFields(state.status) };
}

/** Vencimentos do intervalo: os do calendário e os que só a evidência conhece.
 * @param {Calendar} calendar @param {any} derived
 * @param {{fromInt: number, toInt: number}} range */
function _dueDates(calendar, derived, { fromInt, toInt }) {
  const inRange = date => date >= fromInt && date <= toInt;
  const due = new Set(calendar.dates.filter(inRange));
  const offCalendar = calendar.available
    && [...derived.records.keys()].some(date => inRange(date) && !due.has(date));
  const known = [...derived.records.keys(), ...derived.covered.keys(), ...derived.inferred];
  for (const date of known.filter(inRange)) due.add(date);
  return { due: [...due].sort((a, b) => a - b), offCalendar };
}

/**
 * O trecho passado do intervalo só é completo com evidência histórica: a regra
 * atual nada diz sobre antes do começo dela nem prova que um vencimento existiu.
 * @param {HistoryOccurrence[]} occurrences @param {Calendar} calendar @param {any} ctx
 */
function _lacksPastEvidence(occurrences, calendar, { range, todayInt }) {
  if (!calendar.available || range.fromInt >= todayInt) return false;
  const today = dateIntToIso(todayInt);
  return range.fromInt < calendar.startInt
    || !occurrences.some(occurrence => occurrence.evidence && occurrence.dueDate < today);
}

/** @param {HistoryOccurrence[]} occurrences @param {string[]} unassigned
 * @param {Calendar} calendar @param {{offCalendar: boolean, noPastEvidence: boolean}} gaps */
function _coverageReasons(occurrences, unassigned, calendar, { offCalendar, noPastEvidence }) {
  const has = status => occurrences.some(occurrence => occurrence.status === status);
  return [
    !calendar.available && 'calendario-indisponivel',
    calendar.truncated && 'calendario-truncado',
    !calendar.hasNext && 'sem-proxima-data',
    has('desconhecida') && 'ocorrencia-sem-evidencia',
    offCalendar && 'registro-fora-do-calendario',
    noPastEvidence && 'sem-evidencia-historica',
    unassigned.length > 0 && 'pagamento-nao-atribuido',
  ].filter(Boolean);
}

/** O que o calendário e o pareamento precisam de um agendamento.
 * @param {any} row @param {any} ctx */
function _scheduleInput(row, ctx) {
  const rule = _scheduleRule(row._date);
  /** @type {Payment[]} */
  const payments = ctx.linked.get(row.id) ?? [];
  return { rule, payments, window: calendarWindow(row, rule, payments, ctx.range.toInt) };
}

/** @param {any} row @param {any} ctx @returns {ScheduleHistory} */
function _scheduleHistory(row, ctx) {
  const { rule, payments, window } = _scheduleInput(row, ctx);
  const nominals = ctx.projected.get(`${row.id}#nominal`);
  const projected = ctx.projected.get(row.id);
  const calendar = scheduleCalendar(row, rule, window, projected && {
    dates: projected.map(toDateInt), nominals: nominals ? nominals.map(toDateInt) : null });
  const derived = _deriveScheduleDivergence({ ...row, next_date: calendar.nextDateInt }, rule,
    payments, ctx.document, _scheduleNamespace(ctx.namespace, row), calendar.display);
  const byDue = _paymentsByDue(payments, derived.paymentDueDates);
  const completed = Boolean(row.completed);
  const occurrenceCtx = { id: row.id, derived, calendar, completed, details: ctx.details,
    todayInt: ctx.todayInt, rawDate: row._date };
  const { due, offCalendar } = _dueDates(calendar, derived, ctx.range);
  const occurrences = due.map(date => _occurrenceOn(date, byDue.get(date) ?? [], occurrenceCtx));
  const unassigned = coverageTransactions(payments)
    .filter(payment => (payment.unsettled || !derived.paymentDueDates.has(paymentKey(payment)))
      && payment.date >= ctx.range.fromInt && payment.date <= ctx.range.toInt)
    .flatMap(payment => _members(payment, payments)).map(payment => payment.id).sort();
  const reasons = _coverageReasons(occurrences, unassigned, calendar,
    { offCalendar, noPastEvidence: _lacksPastEvidence(occurrences, calendar, ctx) });
  return {
    scheduleId: row.id, name: row.name, completed,
    calendarSource: calendar.available ? 'regra-atual' : null,
    dateSource: calendar.dateSource,
    coverage: { status: reasons.length ? 'parcial' : 'completa',
      from: ctx.range.from, to: ctx.range.to, reasons },
    unassignedTransactionIds: unassigned, occurrences,
  };
}

/** Conta e valor de cada lançamento vinculado.
 * @param {import('better-sqlite3').Database} db */
function _fetchPaymentDetails(db) {
  return new Map(db.prepare(`
    SELECT t.id, t.amount, a.name AS accountName
    FROM transactions t LEFT JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND t.schedule IS NOT NULL
  `).all().map(row => [row.id, row]));
}

/** @param {import('better-sqlite3').Database} handle
 * @param {ReturnType<typeof _parseRange>} range @param {Date} now */
function _load(handle, range, now) {
  const rows = _fetchAllScheduleRows(handle, _fetchCategoryMap(handle), now)
    .map(asSdkReads)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const ctx = {
    range, todayInt: dates.abDateInt(now), namespace: _budgetNamespace(handle),
    document: scheduleOccurrencesStore.read(), details: _fetchPaymentDetails(handle),
    linked: coverageBySchedule(_fetchLinkedTransactions(handle, rows.map(row => row.id))),
  };
  return { rows, ctx };
}

/**
 * Histórico por agendamento (concluídos entram, apagados não), ordenado por ID e,
 * dentro dele, por vencimento. `key` de cada ocorrência serve de cursor.
 * @param {{from: string, to: string}} range datas YYYY-MM-DD, inclusivas
 * @param {import('better-sqlite3').Database} [db]
 * @param {Date} [now] decide entre pendente e atrasada
 * @param {Map<string, string[]>} [projected] datas da API; sem elas, cálculo local
 * @returns {ScheduleHistory[]}
 */
function fetchScheduleHistory(range, db, now = new Date(), projected = new Map()) {
  const parsed = _parseRange(range);
  const read = handle => {
    const { rows, ctx } = _load(handle, parsed, now);
    return rows.map(row => _scheduleHistory(row, { ...ctx, projected }));
  };
  return db ? read(db) : withDb(read);
}

/**
 * O mesmo histórico, com o calendário da API do Actual (o que a UI mostra).
 * @param {{from: string, to: string}} range
 * @param {import('better-sqlite3').Database} [db]
 * @param {Date} [now]
 * @param {import('./schedule-dates.js').GetScheduleDates} [getDates] injetável em testes
 * @returns {Promise<ScheduleHistory[]>}
 */
async function fetchScheduleHistoryProjected(range, db, now = new Date(), getDates) {
  const parsed = _parseRange(range);
  const plan = handle => {
    const { rows, ctx } = _load(handle, parsed, now);
    return rows.flatMap(row => {
      const { rule, window } = _scheduleInput(row, ctx);
      return projectionRequests(row, rule, window);
    });
  };
  const projected = await projectScheduleDates(db ? plan(db) : withDb(plan), getDates);
  return fetchScheduleHistory(range, db, now, projected);
}

module.exports = { fetchScheduleHistory, fetchScheduleHistoryProjected };
