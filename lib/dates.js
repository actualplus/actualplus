'use strict';
// @ts-check
const { addMonths, daysInMonth } = require('./format-shared.js');
// Helpers de data centralizados. Todos os formatos de data do projeto:
//   - YYYY-MM-DD  (ISO string — queries SDK, state, comparações)
//   - YYYYMMDD    (integer  — formato interno do Actual Budget)
//   - YYYY-MM     (month key — state, relatórios)

/**
 * Data atual (ou `d`) como string YYYY-MM-DD.
 * @param {Date} [d]
 * @returns {string}
 */
function isoDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const BRT = 'America/Sao_Paulo';
const _brtDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: BRT, year: 'numeric', month: '2-digit', day: '2-digit',
});
const _brtHourFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: BRT, hour: 'numeric', hourCycle: 'h23',
});
const _brtTimeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: BRT, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/**
 * Dia de `d` em BRT como YYYY-MM-DD, independente do `TZ` do processo. É a
 * leitura dos carimbos de envio (`last*Email`), que guardam o instante em ISO
 * UTC: o dia de um envio é sempre o dia de Brasília.
 * @param {Date} [d]
 * @returns {string}
 */
function isoDateBRT(d = new Date()) {
  return _brtDateFmt.format(d);
}

/**
 * Hora cheia (0–23) de `valor` no fuso da instalação (BRT), independente do
 * `TZ` do processo. Serve para a sugestão de nota por refeição na captura.
 * @param {string|Date|null|undefined} valor
 * @returns {number|null}
 */
function horaBRT(valor) {
  if (valor == null || valor === '') return null;
  const instante = valor instanceof Date ? valor : new Date(valor);
  if (!Number.isFinite(instante.getTime())) return null;
  const hora = Number(_brtHourFmt.format(instante));
  return Number.isInteger(hora) ? hora : null;
}

/**
 * Horário local (HH:MM) de `valor` no fuso da instalação (BRT), independente do
 * `TZ` do processo. Serve para a nota padrão da captura, que carrega o horário
 * da compra.
 * @param {string|Date|null|undefined} valor
 * @returns {string|null} `HH:MM`, ou `null` quando a data não é legível
 */
function horaMinutoBRT(valor) {
  if (valor == null || valor === '') return null;
  const instante = valor instanceof Date ? valor : new Date(valor);
  if (!Number.isFinite(instante.getTime())) return null;
  return _brtTimeFmt.format(instante);
}

/**
 * Data atual (ou `d`) como inteiro YYYYMMDD usado pelo schema do Actual Budget.
 * @param {Date} [d]
 * @returns {number}
 */
function abDateInt(d = new Date()) {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

/**
 * Data atual (ou `d`) como month key YYYY-MM.
 * @param {Date} [d]
 * @returns {string}
 */
function monthKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * Converte string YYYY-MM-DD em Date (interpretada como data local, sem TZ shift).
 * @param {string} s
 * @returns {Date}
 */
function parseIso(s) {
  const [y, m, day] = s.split('-').map(Number);
  return new Date(y, m - 1, day);
}

/**
 * Converte inteiro YYYYMMDD em Date local.
 * @param {number} n
 * @returns {Date}
 */
function parseAbDate(n) {
  const y   = Math.trunc(n / 10000);
  const m   = Math.trunc((n % 10000) / 100);
  const day = n % 100;
  return new Date(y, m - 1, day);
}

/**
 * Adiciona `n` dias a uma string YYYY-MM-DD e retorna nova string YYYY-MM-DD.
 * `n` pode ser negativo.
 * @param {string} s
 * @param {number} n
 * @returns {string}
 */
function addDays(s, n) {
  const d = parseIso(s);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

/**
 * Janela móvel de `days` dias que TERMINA hoje (hoje incluso), no calendário
 * local. É a janela dos cards de Insights: não pertence a mês nenhum, e o dado
 * de ontem não pode ser servido depois da meia-noite como se fosse de hoje —
 * daí `nextRefreshAt`, a próxima meia-noite local em ISO.
 * @param {Date} now
 * @param {number} days  ≥ 1
 * @returns {{asOf: string, start: string, startInt: number, endInt: number, nextRefreshAt: string}}
 */
function rollingWindow(now, days) {
  const asOf = isoDate(now);
  const start = addDays(asOf, 1 - days);
  return {
    asOf, start,
    startInt: abDateInt(parseIso(start)),
    endInt: abDateInt(now),
    nextRefreshAt: parseIso(addDays(asOf, 1)).toISOString(),
  };
}

/**
 * Dias inteiros de `from` até `to` (ambos YYYY-MM-DD). Negativo se `to` < `from`.
 * Normaliza para meio-dia antes de subtrair, para que horário de verão não
 * produza 0.96 ou 1.04 dia e o arredondamento erre a conta.
 * @param {string} from
 * @param {string} to
 * @returns {number}
 */
function daysBetween(from, to) {
  const a = parseIso(from); a.setHours(12, 0, 0, 0);
  const b = parseIso(to);   b.setHours(12, 0, 0, 0);
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/**
 * Último dia do mês de `d` como Date.
 * @param {Date} [d]
 * @returns {Date}
 */
function endOfMonth(d = new Date()) {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

/**
 * Primeiro dia do mês de `d` como Date.
 * @param {Date} [d]
 * @returns {Date}
 */
function startOfMonth(d = new Date()) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

/**
 * `n` meses antes de `d`, primeiro dia do mês resultante como Date.
 * @param {Date} d
 * @param {number} n
 * @returns {Date}
 */
function monthsAgo(d, n) {
  return new Date(d.getFullYear(), d.getMonth() - n, 1);
}

// ─── FERIADOS E DIAS ÚTEIS ────────────────────────────────────────────────────
// A fonte é a lista oficial da ANBIMA (`lib/feriados.js`, mantida pela fase
// `feriados`), com Carnaval, Paixão e Corpus Christi. Ano sem lista oficial em
// cache cai nos feriados nacionais de data fixa (MM-DD) — aí os móveis passam
// como dia útil; quem avisa é a fase, quando a ANBIMA falha.

const { feriadosStore } = require('./feriados.js');

const _FIXED_HOLIDAYS = new Set([
  '01-01', '04-21', '05-01', '09-07', '10-12',
  '11-02', '11-15', '11-20', '12-25',
]);

/**
 * Retorna true se `date` for feriado nacional (lista oficial do ano ou, sem
 * ela, data fixa).
 * @param {Date} date
 * @returns {boolean}
 */
function isHoliday(date) {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const official = feriadosStore.officialHolidays(date.getFullYear());
  if (official) return official.has(`${date.getFullYear()}-${mm}-${dd}`);
  return _FIXED_HOLIDAYS.has(`${mm}-${dd}`);
}

/**
 * Dia útil: seg–sex e não feriado nacional.
 * @param {Date} date
 * @returns {boolean}
 */
function isBusinessDay(date) {
  const dow = date.getDay();
  return dow !== 0 && dow !== 6 && !isHoliday(date);
}

/**
 * Dia em que um banco que só publica o extrato do Open Finance em dia útil
 * ainda está atrasado: o próprio dia não útil e o dia útil seguinte inteiro,
 * quando o lançamento do fim de semana ou feriado costuma chegar ao longo do dia.
 * @param {Date} [_now]
 * @returns {boolean}
 */
function isOpenFinanceLagDay(_now = new Date()) {
  const yesterday = new Date(_now.getFullYear(), _now.getMonth(), _now.getDate() - 1);
  return !isBusinessDay(_now) || !isBusinessDay(yesterday);
}

/**
 * Retorna true se `_now` for o primeiro dia útil (seg–sex, não feriado) do mês.
 * @param {Date} [_now]
 * @returns {boolean}
 */
function isFirstBusinessDayOfMonth(_now = new Date()) {
  const day = _now.getDate();
  if (day > 7 || !isBusinessDay(_now)) return false;
  for (let d = 1; d < day; d++) {
    if (isBusinessDay(new Date(_now.getFullYear(), _now.getMonth(), d))) return false;
  }
  return true;
}

/**
 * Retorna true se `_now` for o dia 1 do mês, qualquer que seja o dia da semana
 * ou feriado. Usado para rotinas de calendário como a foto mensal da projeção.
 * @param {Date} [_now]
 * @returns {boolean}
 */
function isFirstCalendarDayOfMonth(_now = new Date()) {
  return _now.getDate() === 1;
}

/**
 * Retorna true se `_now` for o último dia do mês.
 * @param {Date} [_now]
 * @returns {boolean}
 */
function isLastDayOfMonth(_now = new Date()) {
  const last = new Date(_now.getFullYear(), _now.getMonth() + 1, 0).getDate();
  return _now.getDate() === last;
}

/** Primeiro dia útil na data ou depois dela. @param {string} iso @returns {string} */
function nextBusinessDayOnOrAfter(iso) {
  let day = parseIso(iso);
  while (!isBusinessDay(day)) day = parseIso(addDays(isoDate(day), 1));
  return isoDate(day);
}

/** Último dia útil na data ou antes dela. @param {string} iso @returns {string} */
function lastBusinessDayOnOrBefore(iso) {
  let day = parseIso(iso);
  while (!isBusinessDay(day)) day = parseIso(addDays(isoDate(day), -1));
  return isoDate(day);
}

/**
 * Dia efetivo do crédito do salário: o banco antecipa para o dia útil anterior
 * quando a data cai em feriado ou fim de semana (nunca adia). Se o dia
 * antecipado já passou, o crédito ainda pendente vale hoje — o horizonte nunca
 * fica no passado. Só o salário usa esta regra; faturas e boletos seguem
 * `nextBusinessDayOnOrAfter`.
 * @param {string} salaryDate data do salário na agenda
 * @param {string} today hoje (YYYY-MM-DD)
 * @returns {string}
 */
function salaryPayday(salaryDate, today) {
  const early = lastBusinessDayOnOrBefore(salaryDate);
  return early < today ? today : early;
}

/** Mesmo dia um ano depois; 29/02 vira 28/02 se o ano seguinte não for bissexto.
 * @param {string} from YYYY-MM-DD */
function oneYearAfter(from) {
  const date = parseIso(from);
  const next = new Date(date.getFullYear() + 1, date.getMonth(), date.getDate());
  if (next.getMonth() !== date.getMonth()) next.setDate(0);
  return isoDate(next);
}

module.exports = {
  oneYearAfter,
  isoDate, isoDateBRT, horaBRT, horaMinutoBRT, abDateInt, monthKey, parseIso, parseAbDate, addDays, daysBetween,
  rollingWindow, addMonths, daysInMonth,
  endOfMonth, startOfMonth, monthsAgo,
  isHoliday, isBusinessDay, nextBusinessDayOnOrAfter, lastBusinessDayOnOrBefore, salaryPayday, isOpenFinanceLagDay, isFirstBusinessDayOfMonth, isFirstCalendarDayOfMonth, isLastDayOfMonth,
};
