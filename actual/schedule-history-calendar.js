'use strict';
// @ts-check

// Calendário do histórico de um agendamento: o da regra ATUAL, pois o Actual não
// guarda versões. A fonte é a projeção do SDK; sem ela, o cálculo local da página
// só vale nos padrões em que os dois concordam (há teste comparando). Ele não depende do intervalo consultado: vai do começo da regra até
// onde o pareamento precisa, para um pagamento quitar sempre o mesmo vencimento.

const dates = require('../lib/dates.js');
const { _nominalDates, _nominalsByAdjusted } = require('./agendamentos.js');
const { _scheduleDates } = require('./cash-events.js');
const { dateIntToIso } = require('./schedule-occurrences.js');
const { _scheduleRule } = require('./schedule-definitions.js');
const { isIsoDate } = require('./schedule-calendar.js');

/** Acima disto o mês curto separa o SDK (pula) do cálculo local (encaixa no fim). */
const LAST_SAFE_DAY = 28;
/** Tetos de períodos da expansão local (`_scheduleDates`). */
const MAX_MONTHLY_PERIODS = 300;
const MAX_DAILY_STEPS = 20_000;
/** Folga do ajuste de fim de semana e da antecipação de um pagamento. */
const MARGIN_DAYS = 7;
/** Janela que engole qualquer data: sem calendário, nada é expandido localmente. */
const EVERYTHING = { dates: [], fromInt: 0, toInt: 99991231 };

/** @typedef {{dates: number[], nominals: number[]|null}} Projection */
/** @typedef {'sdk'|'local'|'data-unica'|null} DateSource de onde vieram as datas */
/** @typedef {{startInt: number|null, once: number|null, fromInt: number, toInt: number}} Window */

/** @param {string} iso @returns {number} */
const toDateInt = iso => Number(iso.replace(/-/g, ''));

/** @param {number} int @param {number} days @returns {number} */
const _shift = (int, days) => toDateInt(dates.addDays(dateIntToIso(int), days));

/** @param {any} row @returns {number|null} */
const nextDateOf = row => (/^\d{8}$/.test(String(row.next_date)) ? Number(row.next_date) : null);

/**
 * @param {any} row @param {Record<string, any>|null} rule
 * @param {Array<{date: number}>} payments @param {number} rangeToInt
 * @returns {Window}
 */
function calendarWindow(row, rule, payments, rangeToInt) {
  const once = !rule && isIsoDate(row._date) ? toDateInt(row._date) : null;
  const startInt = isIsoDate(rule?.start) ? toDateInt(rule.start) : once;
  const paid = payments.map(payment => payment.date).filter(Number.isFinite);
  const lastPaid = paid.length ? _shift(Math.max(...paid), MARGIN_DAYS) : 0;
  return {
    startInt, once,
    fromInt: startInt === null ? 0 : _shift(startInt, -MARGIN_DAYS),
    toInt: Math.max(rangeToInt, nextDateOf(row) ?? 0, lastPaid, once ?? 0),
  };
}

/** Pedidos à API: a regra e, com fim de semana, as nominais dela.
 * @param {any} row @param {Record<string, any>|null} rule @param {Window} window
 * @returns {import('./schedule-dates.js').DateRequest[]} */
function projectionRequests(row, rule, { startInt, fromInt, toInt }) {
  if (!rule?.frequency || startInt === null) return [];
  const options = { start: dateIntToIso(fromInt), end: dateIntToIso(toInt) };
  const requests = [{ key: row.id, date: rule, options }];
  if (rule.skipWeekend) {
    requests.push({ key: `${row.id}#nominal`, date: { ...rule, skipWeekend: false },
      options: { start: dateIntToIso(_shift(fromInt, -MARGIN_DAYS)),
        end: dateIntToIso(_shift(toInt, MARGIN_DAYS)) } });
  }
  return requests;
}

/**
 * O SDK ignora `patterns` fora da frequência mensal, mas a expansão local usa o dia
 * deles. A interface os mantém na troca para anual: aqui saem antes de calcular.
 * @param {any} row
 */
function asSdkReads(row) {
  const rule = _scheduleRule(row._date);
  if (rule?.frequency !== 'yearly' || !rule.patterns?.length) return row;
  return { ...row, _date: JSON.stringify({ ...rule, patterns: [] }) };
}

/** Padrões em que o cálculo local concorda com o SDK.
 * @param {Record<string, any>} rule */
function _localAgrees(rule) {
  if (!['never', 'on_date', undefined].includes(rule.endMode)) return false;
  if (rule.endMode === 'on_date' && !isIsoDate(rule.endDate)) return false;
  if (rule.frequency === 'daily' || rule.frequency === 'weekly') return true;
  const startDay = Number(rule.start.slice(8, 10));
  if (rule.frequency === 'yearly') return startDay <= LAST_SAFE_DAY;
  const patterns = rule.patterns ?? [];
  if (rule.frequency !== 'monthly' || patterns.length > 1) return false;
  const day = patterns.length ? patterns[0].value : startDay;
  return (patterns[0]?.type ?? 'day') === 'day' && day >= 1 && day <= LAST_SAFE_DAY;
}

/** Se a expansão local para no teto antes de chegar ao fim pedido.
 * @param {Record<string, any>} rule @param {number} toInt */
function _exceedsLocalLimit(rule, toInt) {
  const end = rule.endMode === 'on_date' && isIsoDate(rule.endDate)
    ? Math.min(toInt, toDateInt(rule.endDate)) : toInt;
  const [from, to] = [rule.start, dateIntToIso(end)];
  const interval = Number(rule.interval) || 1;
  if (rule.frequency === 'daily' || rule.frequency === 'weekly') {
    const step = rule.frequency === 'weekly' ? 7 * interval : interval;
    return dates.daysBetween(from, to) / step > MAX_DAILY_STEPS;
  }
  const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12
    + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
  const step = rule.frequency === 'yearly' ? 12 * interval : interval;
  return Math.floor(months / step) >= MAX_MONTHLY_PERIODS;
}

/**
 * Datas ajustadas da regra e as nominais de cada uma. `null` sem fonte confiável.
 * @param {any} row @param {Record<string, any>} rule @param {Window} window
 * @param {Projection} [projected]
 * @returns {{dates: number[], nominals: Map<number, number[]>|null, truncated: boolean}|null}
 */
function _recurring(row, rule, { startInt, fromInt, toInt }, projected) {
  const agrees = _localAgrees(rule);
  if (!projected && !agrees) return null;
  const range = { fromInt: _shift(fromInt, -MARGIN_DAYS), toInt: _shift(toInt, MARGIN_DAYS) };
  const raw = !rule.skipWeekend ? null
    : projected?.nominals ?? (agrees ? _nominalDates(row, rule, range) : []);
  const nominals = raw && _nominalsByAdjusted(raw.filter(date => date >= startInt),
    rule.weekendSolveMode ?? 'after');
  if (projected) {
    return { dates: projected.dates.filter(date => date <= toInt), nominals, truncated: false };
  }
  // O começo da regra é nominal: o ajuste pode levar a 1ª data para antes dele.
  const local = _scheduleDates(row, fromInt, toInt)
    .filter(date => (nominals ? nominals.has(date) : date >= startInt));
  // Como no SDK, nominais que o ajuste junta numa data são um vencimento só.
  return { dates: [...new Set(local)], nominals, truncated: _exceedsLocalLimit(rule, toInt) };
}

/**
 * @param {any} row @param {Record<string, any>|null} rule @param {Window} window
 * @param {Projection} [projected]
 */
function scheduleCalendar(row, rule, window, projected) {
  const next = nextDateOf(row);
  // Sem `next_date`, 0 impede o pareamento de aceitar atraso sem evidência.
  const base = { startInt: window.startInt, hasNext: next !== null, nextDateInt: next ?? 0 };
  let found = null;
  /** @type {DateSource} */
  let dateSource = null;
  if (window.once !== null) {
    found = { dates: [window.once], nominals: null, truncated: false };
    dateSource = 'data-unica';
  } else if (rule?.frequency && window.startInt !== null) {
    found = _recurring(row, rule, window, projected);
    if (found) dateSource = projected ? 'sdk' : 'local';
  }
  if (!found) {
    return { ...base, dateSource, available: false, truncated: false, dates: [], display: EVERYTHING,
      nominalOf: () => null };
  }
  const onCalendar = new Set(found.dates);
  const { nominals } = found;
  return {
    ...base, dateSource, available: true, truncated: found.truncated, dates: found.dates,
    display: { dates: found.dates, fromInt: window.fromInt, toInt: window.toInt },
    /** @param {number} date @returns {number|null} a primeira nominal da data */
    nominalOf: date => {
      if (!onCalendar.has(date)) return null;
      return nominals ? nominals.get(date)?.[0] ?? null : date;
    },
  };
}

module.exports = {
  asSdkReads, calendarWindow, isIsoDate, projectionRequests, scheduleCalendar, toDateInt,
};
