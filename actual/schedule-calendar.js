'use strict';
// @ts-check

// Calendário local de uma regra recorrente do Actual, síncrono e puro, com as
// mesmas datas de `getScheduleDates` do SDK (há teste de contrato):
// - como na RFC 5545, o mês (ou ano) sem o dia pedido é pulado, sem encaixe;
// - dias do mês e dias da semana são duas séries, cada uma com o seu contador de
//   ocorrências; a data repetida vale uma vez;
// - `patterns` só vale na frequência mensal;
// - o fim de semana move a data depois: os limites (começo e término) são nominais.

const dates = require('../lib/dates.js');

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** Tetos de períodos percorridos numa expansão a partir da janela pedida. */
const MAX_STEPS = { daily: 20_000, weekly: 20_000, monthly: 300, yearly: 300 };
/** Com término por N ocorrências quem limita é a contagem, desde o começo da regra;
 * este teto só segura regra malformada (são 10 mil anos de meses). */
const MAX_COUNTED_STEPS = 120_000;
/** O ajuste de fim de semana move uma data em até 2 dias. */
const WEEKEND_MARGIN_DAYS = 3;
const LAST_DATE_INT = 99991231;

/** @typedef {Record<string, any>} Rule */
/** @typedef {(year: number, month: number) => number[]} MonthDays dias de um mês, crescentes */

/** @param {unknown} value @returns {value is string} */
function isIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && dates.isoDate(dates.parseIso(value)) === value;
}

/** @param {number} int @returns {Date} */
const _date = int => new Date(Math.floor(int / 10000), Math.floor((int % 10000) / 100) - 1, int % 100);

/** @param {number} int @param {number} days @returns {number} */
function _shift(int, days) {
  const date = _date(int);
  date.setDate(date.getDate() + days);
  return dates.abDateInt(date);
}

/** @param {number} int @param {Rule} rule @returns {number} a data depois do fim de semana */
function adjustWeekend(int, rule) {
  if (!rule.skipWeekend) return int;
  const weekday = _date(int).getDay();
  const before = rule.weekendSolveMode === 'before';
  if (weekday === 6) return _shift(int, before ? -1 : 2);
  if (weekday === 0) return _shift(int, before ? -2 : 1);
  return int;
}

/**
 * Dia útil em que o vencimento acontece: feriado bancário nacional anda na mesma
 * direção da regra de fim de semana (a data do Actual só conhece o fim de semana).
 * Sem essa regra a data fica. É a única função que aplica o feriado.
 * @param {number} int data do Actual, YYYYMMDD @param {Rule|null} rule
 * @returns {number} YYYYMMDD
 */
function businessDueDate(int, rule) {
  if (!rule?.skipWeekend) return int;
  const step = rule.weekendSolveMode === 'before' ? -1 : 1;
  let date = int;
  while (!dates.isBusinessDay(_date(date))) date = _shift(date, step);
  return date;
}

/** Dias do mês pedidos pelos padrões de dia (negativo conta do fim).
 * @param {number[]} values @returns {MonthDays} */
const _byMonthDay = values => (year, month) => {
  const last = new Date(year, month, 0).getDate();
  return values.map(value => (value < 0 ? last + value + 1 : value))
    .filter(day => day >= 1 && day <= last);
};

/** N-ésimo dia da semana do mês (negativo conta do fim).
 * @param {Array<{type: string, value: number}>} patterns @returns {MonthDays} */
const _byWeekday = patterns => (year, month) => {
  const last = new Date(year, month, 0).getDate();
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  return patterns.map(({ type, value }) => {
    const weekday = WEEKDAYS.indexOf(type.slice(0, 2).toUpperCase());
    const first = 1 + ((weekday - firstWeekday + 7) % 7);
    const nth = Number(value);
    if (nth > 0) return first + 7 * (nth - 1);
    return first + 7 * (Math.floor((last - first) / 7) + nth + 1);
  }).filter(day => day >= 1 && day <= last);
};

/** As séries de dias de uma regra mensal ou anual. @param {Rule} rule @returns {MonthDays[]} */
function _monthSeries(rule) {
  const patterns = rule.frequency === 'monthly' ? rule.patterns ?? [] : [];
  if (patterns.length === 0) return [_byMonthDay([Number(rule.start.slice(8, 10))])];
  const days = patterns.filter(p => p.type === 'day').map(p => Number(p.value));
  const weekdays = patterns.filter(p => p.type !== 'day');
  return [days.length && _byMonthDay(days), weekdays.length && _byWeekday(weekdays)]
    .filter(series => typeof series === 'function');
}

/**
 * Como percorrer uma série em períodos a partir do começo da regra.
 * @param {Rule} rule @param {MonthDays|null} monthDays
 * @returns {{candidates: (k: number) => number[], periodStart: (k: number) => number,
 *   periodsUntil: (int: number) => number}}
 */
function _periods(rule, monthDays) {
  const start = dates.parseIso(rule.start);
  const [year, month, day] = [start.getFullYear(), start.getMonth(), start.getDate()];
  const interval = Number(rule.interval) || 1;
  if (!monthDays) {
    const step = rule.frequency === 'weekly' ? 7 * interval : interval;
    const at = k => dates.abDateInt(new Date(year, month, day + k * step));
    return {
      candidates: k => [at(k)], periodStart: at,
      periodsUntil: int => Math.floor(dates.daysBetween(rule.start, dates.isoDate(_date(int))) / step),
    };
  }
  const step = rule.frequency === 'yearly' ? 12 * interval : interval;
  const monthOf = k => new Date(year, month + k * step, 1);
  return {
    candidates: k => {
      const first = monthOf(k);
      const [y, m] = [first.getFullYear(), first.getMonth() + 1];
      const found = monthDays(y, m).map(d => y * 10000 + m * 100 + d);
      return [...new Set(found)].sort((a, b) => a - b);
    },
    periodStart: k => dates.abDateInt(monthOf(k)),
    periodsUntil: int => {
      const target = _date(int);
      return Math.floor(((target.getFullYear() - year) * 12 + target.getMonth() - month) / step);
    },
  };
}

/**
 * Datas nominais de uma série entre `fromInt` e `toInt`. Com término por N
 * ocorrências a contagem começa no começo da regra; sem ele, salta até a janela.
 * @param {Rule} rule @param {MonthDays|null} monthDays
 * @param {number} fromInt @param {number} toInt @returns {number[]}
 */
function _series(rule, monthDays, fromInt, toInt) {
  const { candidates, periodStart, periodsUntil } = _periods(rule, monthDays);
  const count = rule.endMode === 'after_n_occurrences' && Number(rule.endOccurrences) > 0
    ? Number(rule.endOccurrences) : Infinity;
  const endInt = rule.endMode === 'on_date' && /^\d{4}-\d{2}-\d{2}$/.test(rule.endDate ?? '')
    ? Math.min(toInt, Number(rule.endDate.replaceAll('-', ''))) : toInt;
  const startInt = Number(rule.start.replaceAll('-', ''));
  const first = count === Infinity ? Math.max(0, periodsUntil(fromInt)) : 0;
  const steps = count === Infinity ? MAX_STEPS[rule.frequency] : MAX_COUNTED_STEPS;
  const found = [];
  let seen = 0;
  for (let k = first; k < first + steps && periodStart(k) <= endInt; k++) {
    for (const date of candidates(k)) {
      if (date < startInt || date > endInt || seen >= count) continue;
      seen++;
      if (date >= fromInt) found.push(date);
    }
    if (seen >= count) break;
  }
  return found;
}

/** Datas nominais (antes do fim de semana) da regra entre `fromInt` e `toInt`.
 * @param {Rule} rule @param {number} fromInt @param {number} toInt @returns {number[]} */
function nominalDates(rule, fromInt, toInt) {
  if (!(rule?.frequency in MAX_STEPS) || !/^\d{4}-\d{2}-\d{2}$/.test(rule.start ?? '')) return [];
  const monthly = rule.frequency === 'monthly' || rule.frequency === 'yearly';
  const series = monthly ? _monthSeries(rule) : [null];
  const found = series.flatMap(monthDays => _series(rule, monthDays, fromInt, toInt));
  return [...new Set(found)].sort((a, b) => a - b);
}

/**
 * Datas em que a regra cai entre `fromInt` e `toInt`, já com o fim de semana.
 * Nominais que o ajuste junta numa data são um vencimento só.
 * @param {Rule} rule @param {number} fromInt YYYYMMDD @param {number} toInt YYYYMMDD
 * @returns {number[]}
 */
function ruleDates(rule, fromInt, toInt) {
  const margin = rule?.skipWeekend ? WEEKEND_MARGIN_DAYS : 0;
  const nominals = nominalDates(rule, _shift(fromInt, -margin),
    Math.min(LAST_DATE_INT, _shift(toInt, margin)));
  const adjusted = nominals.map(date => adjustWeekend(date, rule))
    .filter(date => date >= fromInt && date <= toInt);
  return [...new Set(adjusted)];
}

/** Última data nominal de uma regra que termina por N ocorrências.
 * @param {Rule} rule @returns {number|null} */
function lastCountedDate(rule) {
  return nominalDates(rule, 0, LAST_DATE_INT).at(-1) ?? null;
}

module.exports = { adjustWeekend, businessDueDate, isIsoDate, lastCountedDate, nominalDates, ruleDates };
