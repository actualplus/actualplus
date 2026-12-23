'use strict';
// @ts-check

// Diagnóstico de quitação por agendamento, só para leitura, derivado do histórico
// de ocorrências. Ausência de evidência nunca conta como falta de pagamento, e
// amostra vazia dá `null`, não zero.

const dates = require('../lib/dates.js');
const { _medianCents } = require('./historico.js');
const { _median } = require('./recorrencias.js');
const { fetchScheduleHistoryProjected } = require('./schedule-history.js');
const { isIsoDate } = require('./schedule-history-calendar.js');
const { dateIntToIso } = require('./schedule-occurrences.js');

/** @typedef {import('./schedule-history.js').ScheduleHistory} ScheduleHistory */
/** @typedef {import('./schedule-history.js').HistoryOccurrence} HistoryOccurrence */
/** @typedef {HistoryOccurrence['status']} Status */
/**
 * `min` e `max` seguem o valor com sinal: numa despesa (negativa), `min` é o
 * maior desembolso.
 * @typedef {{sample: number, median: number|null, min: number|null, max: number|null}} Stats
 */
/**
 * @typedef {{paid: number, eligible: number, rate: number|null, reason: 'sem-elegiveis'|null,
 *   excluded: Record<'vencimento-nao-alcancado'|'pagamento-futuro'|'pulada'|'pendente'
 *     |'resolvida-manualmente'|'desconhecida', number>}} Settlement
 * @typedef {Stats & {early: number, onTime: number, late: number}} Delay  dias; negativo antecipa
 * @typedef {{byCurrency: Record<'BRL'|'USD', Stats>,
 *   excluded: Record<string, number>}} PaidAmounts  centavos; `excluded` por `paymentReason`
 * @typedef {{key: string, dueDate: string, effectiveDate: string}} Evidence
 * @typedef {{scheduleId: string, name: string|null, completed: boolean, cutoffDate: string,
 *   coverage: ScheduleHistory['coverage'], total: number, byStatus: Record<Status, number>,
 *   unassignedCount: number, futurePaymentCount: number, settlement: Settlement,
 *   delay: Delay, paidAmounts: PaidAmounts,
 *   lastEvidence: Evidence|null, expectedDifference: null,
 *   expectedDifferenceReason: 'sem-fonte-historica'}} ScheduleDiagnostics
 */

/** @param {HistoryOccurrence[]} occurrences */
function _countByStatus(occurrences) {
  const counts = { paga: 0, pulada: 0, pendente: 0, atrasada: 0, 'resolvida-manualmente': 0,
    desconhecida: 0 };
  for (const { status } of occurrences) counts[status] += 1;
  return counts;
}

/**
 * Paga por lançamento com data posterior ao corte: quita nas telas, mas o
 * pagamento ainda não aconteceu.
 * @param {HistoryOccurrence} occurrence @param {string} cutoff
 */
function isFuturePayment({ status, effectiveDate }, cutoff) {
  return status === 'paga' && effectiveDate > cutoff;
}

/** @param {HistoryOccurrence[]} occurrences @param {string} cutoff @returns {Settlement} */
function _settlement(occurrences, cutoff) {
  const excluded = { 'vencimento-nao-alcancado': 0, 'pagamento-futuro': 0, pulada: 0,
    pendente: 0, 'resolvida-manualmente': 0, desconhecida: 0 };
  let paid = 0;
  let eligible = 0;
  for (const occurrence of occurrences) {
    const { dueDate, status } = occurrence;
    if (dueDate >= cutoff) excluded['vencimento-nao-alcancado'] += 1;
    else if (isFuturePayment(occurrence, cutoff)) excluded['pagamento-futuro'] += 1;
    else if (status === 'paga' || status === 'atrasada') {
      eligible += 1;
      if (status === 'paga') paid += 1;
    } else excluded[status] += 1;
  }
  return { paid, eligible, rate: eligible ? paid / eligible : null,
    reason: eligible ? null : 'sem-elegiveis', excluded };
}

/** @param {number[]} values @param {(values: number[]) => number} median @returns {Stats} */
function _stats(values, median) {
  if (!values.length) return { sample: 0, median: null, min: null, max: null };
  return { sample: values.length, median: median(values),
    min: values.reduce((a, b) => Math.min(a, b)), max: values.reduce((a, b) => Math.max(a, b)) };
}

/** @param {HistoryOccurrence[]} paid @returns {Delay} */
function _delay(paid) {
  const days = paid.map(item => item.delayDays).filter(value => value !== null);
  return {
    ..._stats(days, _median),
    early: days.filter(value => value < 0).length,
    onTime: days.filter(value => value === 0).length,
    late: days.filter(value => value > 0).length,
  };
}

/** @param {HistoryOccurrence[]} paid @returns {PaidAmounts} */
function _paidAmounts(paid) {
  const values = { BRL: [], USD: [] };
  const excluded = { 'moedas-diferentes': 0, 'valor-ausente': 0, 'moeda-desconhecida': 0 };
  for (const { paidAmount, currency, paymentReason } of paid) {
    if (paidAmount !== null && currency !== null) values[currency].push(paidAmount);
    else excluded[paymentReason] += 1;
  }
  return { excluded, byCurrency: {
    BRL: _stats(values.BRL, _medianCents), USD: _stats(values.USD, _medianCents) } };
}

/** A paga de data efetiva mais recente; empate vai ao maior vencimento e `key`.
 * @param {HistoryOccurrence[]} paid @returns {Evidence|null} */
function _lastEvidence(paid) {
  const order = item => `${item.effectiveDate}|${item.dueDate}|${item.key}`;
  const last = [...paid].sort((a, b) => order(a).localeCompare(order(b))).at(-1);
  if (!last) return null;
  return { key: last.key, dueDate: last.dueDate, effectiveDate: last.effectiveDate };
}

/**
 * Resume o histórico de um agendamento. A taxa só considera vencimentos anteriores
 * ao corte, pagos ou atrasados; atraso, valor e última evidência usam toda paga
 * cujo pagamento não tem data posterior ao corte.
 * @param {ScheduleHistory} history
 * @param {string} cutoffDate YYYY-MM-DD
 * @returns {ScheduleDiagnostics}
 */
function diagnoseSchedule(history, cutoffDate) {
  if (!isIsoDate(cutoffDate)) {
    throw new TypeError(`data de corte inválida: ${cutoffDate} (YYYY-MM-DD)`);
  }
  const { scheduleId, name, completed, coverage, occurrences } = history;
  const settled = occurrences.filter(item => item.status === 'paga');
  const paid = settled.filter(item => !isFuturePayment(item, cutoffDate));
  return {
    scheduleId, name, completed, cutoffDate, coverage,
    total: occurrences.length,
    byStatus: _countByStatus(occurrences),
    unassignedCount: history.unassignedTransactionIds.length,
    futurePaymentCount: settled.length - paid.length,
    settlement: _settlement(occurrences, cutoffDate),
    delay: _delay(paid),
    paidAmounts: _paidAmounts(paid),
    lastEvidence: _lastEvidence(paid),
    expectedDifference: null,
    expectedDifferenceReason: 'sem-fonte-historica',
  };
}

/**
 * Diagnóstico de cada agendamento, na ordem do histórico. O corte é o dia de `now`.
 * @param {{from: string, to: string}} range datas YYYY-MM-DD, inclusivas
 * @param {import('better-sqlite3').Database} [db]
 * @param {Date} [now]
 * @param {import('./schedule-dates.js').GetScheduleDates} [getDates] injetável em testes
 * @returns {Promise<ScheduleDiagnostics[]>}
 */
async function fetchScheduleDiagnostics(range, db, now = new Date(), getDates) {
  const histories = await fetchScheduleHistoryProjected(range, db, now, getDates);
  const cutoff = dateIntToIso(dates.abDateInt(now));
  return histories.map(history => diagnoseSchedule(history, cutoff));
}

module.exports = { diagnoseSchedule, fetchScheduleDiagnostics, isFuturePayment };
