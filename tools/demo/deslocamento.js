'use strict';
// @ts-check
// Deslocamento do livro de demonstração para o dia de hoje.
//
// O livro das capturas (`tools/screenshots/demo/`) é gerado com o relógio parado
// em 12/06/2026 (`FIXED_NOW` do `build.js`). Num demo vivo esse mês já passou: o
// mês corrente ficaria vazio e a Projeção, no passado. Este módulo desloca o
// livro inteiro para o mês corrente sem tocar nos valores.
//
// Regra do deslocamento (uma só, aplicada a toda data):
//
//   1. Meses inteiros. `delta` = diferença em meses entre o mês da âncora e o
//      mês corrente no fuso America/Sao_Paulo. Salário, fatura, condomínio e
//      agendamentos continuam no mesmo dia do mês em que foram desenhados.
//   2. Dia do mês preservado, com clamp no mês curto: 31/01 +1 mês vira 28/02
//      (ou 29/02 em ano bissexto). Data que era o ÚLTIMO dia do mês continua no
//      último dia do mês novo — é o caso dos rendimentos, que fecham o mês.
//   3. Fim de semana: data que era dia útil e caiu em sábado/domingo recua para
//      a sexta (mesmo `businessDay` do calendário do livro). Data que já era de
//      fim de semana fica onde está — os passeios de sábado e domingo do livro
//      são de fim de semana de propósito.
//   4. Nada de futuro: a data-âncora (12/06/2026) vira o dia 12 do mês
//      corrente, limitado ao dia de hoje. Lançamentos depois desse limite (12
//      quando hoje é dia 20, hoje quando hoje é dia 8) saem do livro — o demo
//      nunca mostra gasto que ainda não aconteceu.

const { addMonths, businessDay } = require('../screenshots/demo/catalog.js');

/** Data-âncora do gerador das capturas (`build.js`, FIXED_NOW). */
const ANCHOR_DATE = '2026-06-12';
const TIME_ZONE = 'America/Sao_Paulo';

/** @param {number} n */
const _pad = n => String(n).padStart(2, '0');

/**
 * Data de hoje (AAAA-MM-DD) no fuso da persona, independente do TZ do processo.
 * @param {Date} [now]
 * @returns {string}
 */
function todayInSaoPaulo(now = new Date()) {
  // en-CA devolve AAAA-MM-DD, a mesma ordem do resto do livro.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

/** @param {string} month AAAA-MM @returns {number} dias do mês */
function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Sábado ou domingo. @param {string} iso @returns {boolean} */
function isWeekend(iso) {
  return [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay());
}

/**
 * Meses inteiros entre o mês de `anchor` e o mês de `today` (pode ser negativo).
 * @param {string} anchor @param {string} today
 * @returns {number}
 */
function deltaMonths(anchor, today) {
  const [ay, am] = anchor.slice(0, 7).split('-').map(Number);
  const [ty, tm] = today.slice(0, 7).split('-').map(Number);
  return (ty - ay) * 12 + (tm - am);
}

/**
 * Desloca uma data pela regra do topo. Idempotente em `delta = 0` (exceto o
 * ajuste de fim de semana, que o livro já aplicou na origem).
 * @param {string} iso AAAA-MM-DD @param {number} delta meses
 * @returns {string}
 */
function shiftDate(iso, delta) {
  if (delta === 0) return iso;
  const [year, month, day] = iso.split('-').map(Number);
  const from = `${year}-${_pad(month)}`;
  const target = addMonths(from, delta);
  const lastFrom = daysInMonth(from);
  const lastTo = daysInMonth(target);
  const wasMonthEnd = day === lastFrom;
  const shifted = `${target}-${_pad(wasMonthEnd ? lastTo : Math.min(day, lastTo))}`;
  if (wasMonthEnd || !isWeekend(shifted) || isWeekend(iso)) return shifted;
  // Dia útil que caiu no fim de semana volta para a sexta, como no livro.
  return businessDay(shifted);
}

/** Chave de mês deslocada (AAAA-MM). @param {string} month @param {number} delta */
function shiftMonth(month, delta) {
  return addMonths(month, delta);
}

/**
 * A data-âncora deslocada, nunca depois de hoje: o livro não tem lançamento
 * futuro.
 * @param {string} today data de hoje em São Paulo
 * @param {number} delta
 * @returns {string}
 */
function asOfDate(today, delta) {
  const anchor = shiftDate(ANCHOR_DATE, delta);
  return anchor < today ? anchor : today;
}

/**
 * Plano de deslocamento de um dia: delta de meses, data de hoje e o limite do
 * livro. É o que o semeador precisa e o que os testes fixam.
 * @param {string} today data de hoje em São Paulo (AAAA-MM-DD)
 * @returns {{today: string, delta: number, asOf: string, anchor: string}}
 */
function shiftPlan(today) {
  const delta = deltaMonths(ANCHOR_DATE, today);
  return { today, delta, asOf: asOfDate(today, delta), anchor: shiftDate(ANCHOR_DATE, delta) };
}

/**
 * Calendário do livro deslocado, no formato que `stores.js` consome: `TODAY` e
 * `OPENING_DATE` já deslocados e `dateOf` deslocando o dia. `MONTHS` continua
 * com os meses da ÂNCORA porque os ids dos lançamentos (`fatura-2026-05`) e os
 * arrays do livro são indexados por eles.
 * @param {{today: string, delta: number, asOf: string}} plan
 * @param {{MONTHS: string[], TODAY: string, OPENING_DATE: string, dateOf: (month: string, day: number) => string}} catalog
 */
function shiftCalendar(plan, catalog) {
  /** @param {string} month @param {number} day */
  const dateOf = (month, day) => shiftDate(catalog.dateOf(month, day), plan.delta);
  return {
    MONTHS: catalog.MONTHS,
    TODAY: plan.asOf,
    OPENING_DATE: shiftDate(catalog.OPENING_DATE, plan.delta),
    dateOf,
    addMonths,
  };
}

module.exports = {
  ANCHOR_DATE, TIME_ZONE, todayInSaoPaulo, daysInMonth, isWeekend, deltaMonths,
  shiftDate, shiftMonth, asOfDate, shiftPlan, shiftCalendar,
};
