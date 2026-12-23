'use strict';
// @ts-check
//
// Correção automática de empréstimo sem extrato nem Pluggy: funções puras de data-base,
// taxa Price e cálculo do período. Valores em centavos; taxas e índices em razão (0,02 = 2%).
//
// Período (data-base anterior, data-base]. Cada trecho entre movimentos do razão e entre
// condições rende pelos seus dias, composto: `saldo × ((1 + i_período)^(dias/dias_do_período) − 1)`,
// com `i_período = (1 + taxa mensal equivalente) × (1 + índice) − 1`. Índice mensal (IPCA, INPC)
// é o da competência anterior à da data-base; TR e Poupança, o ponto vigente na data-base
// anterior; CDI e Selic acumulam dia útil a dia útil dentro do trecho (base 252, com o % do CDI).
// Índice ainda não divulgado devolve `pending`: o chamador espera e lança com a data-base.

const dates = require('../lib/dates.js');

const BUSINESS_DAYS_PER_YEAR = 252;
const MONTHLY_KEYS = new Set(['ipca', 'inpc']);
const DATED_KEYS = new Set(['tr', 'poupanca']);
const DAILY_KEYS = new Set(['cdi', 'selic']);

/**
 * @typedef {{valor: number, periodo: 'mensal'|'anual'}} Rate
 * @typedef {{chave: string, percentualCdi: number|null}} IndexRef
 * @typedef {{tipo: 'sem-correcao'|'prefixado'|'indice'|'indice-taxa', taxa: Rate|null,
 *   indice: IndexRef|null, diaBase: number, deflacao: boolean}} Terms
 * @typedef {{condicoes: Terms, de: string, ate: string}} Segment
 * @typedef {{mensal: Record<string, Record<string, number>>, datado: Record<string, Record<string, number>>,
 *   diario: Record<string, Record<string, number>>}} Indices
 * @typedef {{date: string, amount: number}} Movement
 */

/** @param {number} year @param {number} month 1-12 @param {number} day */
function baseDate(year, month, day) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

/** @param {string} iso */
const _ym = iso => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });

/** Primeira data-base estritamente posterior a `after`. @param {number} day @param {string} after */
function nextBaseDate(day, after) {
  const { year, month } = _ym(after);
  const sameMonth = baseDate(year, month, day);
  if (sameMonth > after) return sameMonth;
  return month === 12 ? baseDate(year + 1, 1, day) : baseDate(year, month + 1, day);
}

/** Última data-base estritamente anterior a `before`. @param {number} day @param {string} before */
function _previousBaseDate(day, before) {
  const { year, month } = _ym(before);
  const sameMonth = baseDate(year, month, day);
  if (sameMonth < before) return sameMonth;
  return month === 1 ? baseDate(year - 1, 12, day) : baseDate(year, month - 1, day);
}

/** Período nominal que termina na data-base. @param {number} day @param {string} base */
function nominalPeriod(day, base) { return { from: _previousBaseDate(day, base), to: base }; }

/** @param {Rate} rate @returns {number} taxa mensal equivalente composta */
function monthlyEquivalent(rate) {
  return rate.periodo === 'anual' ? (1 + rate.valor) ** (1 / 12) - 1 : rate.valor;
}

/**
 * Taxa mensal da tabela Price (parcela fixa, juros compostos), por bisseção.
 * `null` quando a parcela não cobre o principal ou os dados são inválidos.
 * @param {{financed: number, installment: number, count: number}} input centavos
 * @returns {number|null}
 */
function priceMonthlyRate({ financed, installment, count }) {
  if (!(financed > 0) || !(installment > 0) || !Number.isInteger(count) || count < 1) return null;
  if (installment * count <= financed) return null;
  const present = (/** @type {number} */ i) => installment * (1 - (1 + i) ** -count) / i;
  let low = 1e-9;
  let high = 1;
  for (let i = 0; i < 200; i++) {
    const mid = (low + high) / 2;
    if (present(mid) > financed) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

/** Competência (YYYY-MM) anterior à da data-base. @param {string} base */
function _previousCompetence(base) {
  const { year, month } = _ym(base);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

/** Último ponto com data ≤ `date`. @param {Record<string, number>|undefined} series @param {string} date */
function _pointOnOrBefore(series, date) {
  let best = null;
  for (const key of Object.keys(series ?? {})) if (key <= date && (best === null || key > best)) best = key;
  return best === null ? null : /** @type {Record<string, number>} */ (series)[best];
}

/**
 * Série diária completa até `periodEnd`: cobre o último dia útil ≤ `periodEnd` (data-base em fim de
 * semana ou feriado não tem observação) e já saiu observação posterior OU `today` passou do próximo
 * dia útil depois de `periodEnd` (a observação do último dia já não muda).
 * @param {Record<string, number>} series @param {string} periodEnd @param {string} today
 */
function _dailyComplete(series, periodEnd, today) {
  const dates_ = Object.keys(series);
  if (!(dates.lastBusinessDayOnOrBefore(periodEnd) in series)) return false;
  return dates_.some(d => d > periodEnd) || today > dates.nextBusinessDayOnOrAfter(dates.addDays(periodEnd, 1));
}

/**
 * @typedef {{monthly: number, index: {kind: 'rate', value: number}|{kind: 'daily', key: string, pct: number}|null}} Resolved
 */

/** Índice mensal (já com o piso da deflação) ou `null` se ainda não divulgado.
 * @param {Terms} terms @param {Indices} indices @param {{from: string, to: string}} nominal @param {string} periodEnd
 * @returns {Resolved|{pending: string}} */
function _resolve(terms, indices, nominal, periodEnd, today) {
  const taxaMonthly = terms.taxa && terms.tipo !== 'indice' && terms.tipo !== 'sem-correcao'
    ? monthlyEquivalent(terms.taxa) : 0;
  if (terms.tipo === 'sem-correcao' || terms.tipo === 'prefixado' || !terms.indice) {
    return { monthly: taxaMonthly, index: null };
  }
  const key = terms.indice.chave;
  if (DAILY_KEYS.has(key)) {
    const series = indices.diario[key] ?? {};
    if (!_dailyComplete(series, periodEnd, today)) return { pending: key };
    return { monthly: taxaMonthly, index: { kind: 'daily', key, pct: (terms.indice.percentualCdi ?? 100) / 100 } };
  }
  const found = MONTHLY_KEYS.has(key)
    ? indices.mensal[key]?.[_previousCompetence(nominal.to)]
    : DATED_KEYS.has(key) ? _pointOnOrBefore(indices.datado[key], nominal.from) : undefined;
  if (typeof found !== 'number') return { pending: key };
  return { monthly: taxaMonthly, index: { kind: 'rate', value: found < 0 && !terms.deflacao ? 0 : found } };
}

/** Crescimento (razão) do trecho (from, to]. @param {Resolved} r @param {Indices} indices
 * @param {string} from @param {string} to @param {number} nominalDays */
function _growth(r, indices, from, to, nominalDays) {
  const days = dates.daysBetween(from, to);
  if (r.index?.kind === 'daily') {
    const series = indices.diario[r.index.key] ?? {};
    let factor = 1;
    for (const [date, annual] of Object.entries(series)) {
      if (date > from && date <= to && dates.isBusinessDay(dates.parseIso(date))) {
        factor *= 1 + ((1 + annual) ** (1 / BUSINESS_DAYS_PER_YEAR) - 1) * r.index.pct;
      }
    }
    return (1 + r.monthly) ** (days / nominalDays) * factor - 1;
  }
  const period = (1 + r.monthly) * (1 + (r.index?.value ?? 0)) - 1;
  return (1 + period) ** (days / nominalDays) - 1;
}

/** Trechos recortados ao período, em ordem. @param {Segment[]} segments @param {{from: string, to: string}} period */
function _clip(segments, period) {
  return segments
    .map(s => ({ ...s, de: s.de < period.from ? period.from : s.de, ate: s.ate > period.to ? period.to : s.ate }))
    .filter(s => s.de < s.ate)
    .sort((a, b) => a.de.localeCompare(b.de));
}

/**
 * Correção de um período.
 * @param {{segments: Segment[], openingBalance: number, movements: Movement[],
 *   period: {from: string, to: string}, nominal: {from: string, to: string}, indices: Indices,
 *   today?: string}} input
 *   `openingBalance`: razão em `period.from` (negativo = dívida); `movements`: lançamentos em (from, to];
 *   `today`: decide se a série diária (CDI/Selic) já está completa.
 * @returns {{status: 'ok', amount: number, owed: number, index: {key: string, value: number}|null,
 *   terms: Terms|null}|{status: 'pending', missing: string}}
 */
function correctPeriod({ segments, openingBalance, movements, period, nominal, indices, today = dates.isoDate() }) {
  const nominalDays = dates.daysBetween(nominal.from, nominal.to);
  const clipped = _clip(segments, period);
  const resolved = [];
  for (const s of clipped) {
    const r = _resolve(s.condicoes, indices, nominal, s.ate, today);
    if ('pending' in r) return { status: 'pending', missing: r.pending };
    resolved.push(r);
  }
  const sorted = [...movements].sort((a, b) => a.date.localeCompare(b.date));
  let balance = openingBalance;
  let next = 0;
  let total = 0;
  clipped.forEach((s, i) => {
    let cursor = s.de;
    while (cursor < s.ate) {
      while (next < sorted.length && sorted[next].date <= cursor) balance += sorted[next++].amount;
      const upcoming = sorted.slice(next).find(m => m.date < s.ate);
      const stop = upcoming ? upcoming.date : s.ate;
      total += Math.max(-balance, 0) * _growth(resolved[i], indices, cursor, stop, nominalDays);
      cursor = stop;
    }
  });
  const last = clipped.at(-1);
  const lastResolved = resolved.at(-1);
  return {
    status: 'ok', amount: Math.round(total), owed: Math.max(-openingBalance, 0),
    terms: last ? last.condicoes : null,
    index: last && lastResolved?.index
      ? { key: /** @type {IndexRef} */ (last.condicoes.indice).chave, value: _indexValue(lastResolved, indices, period) }
      : null,
  };
}

/** Valor do índice para a nota: razão do período (CDI/Selic: acumulado no período).
 * @param {Resolved} r @param {Indices} indices @param {{from: string, to: string}} period */
function _indexValue(r, indices, period) {
  if (!r.index) return 0;
  if (r.index.kind === 'rate') return r.index.value;
  return _growth({ monthly: 0, index: r.index }, indices, period.from, period.to, 1);
}

/**
 * Estimativa do período com o último índice conhecido: IPCA/INPC/TR/Poupança valem para qualquer
 * competência; CDI/Selic (a.a.) valem em cada dia útil do período.
 * @param {{segments: Segment[], openingBalance: number, movements: Movement[],
 *   period: {from: string, to: string}, nominal: {from: string, to: string},
 *   known: Record<string, number>}} input
 */
function estimateNext({ known, ...input }) {
  /** @type {Record<string, Record<string, number>>} */
  const diario = {};
  for (const key of DAILY_KEYS) {
    if (typeof known[key] !== 'number') continue;
    /** @type {Record<string, number>} */
    const series = {};
    for (let date = dates.addDays(input.period.from, 1); date <= input.period.to; date = dates.addDays(date, 1)) {
      if (dates.lastBusinessDayOnOrBefore(date) === date) series[date] = known[key];
    }
    diario[key] = series;
  }
  const competence = _previousCompetence(input.nominal.to);
  const mensal = Object.fromEntries([...MONTHLY_KEYS].filter(k => typeof known[k] === 'number')
    .map(k => [k, { [competence]: known[k] }]));
  const datado = Object.fromEntries([...DATED_KEYS].filter(k => typeof known[k] === 'number')
    .map(k => [k, { [input.nominal.from]: known[k] }]));
  return correctPeriod({ ...input, indices: { mensal, datado, diario }, today: '9999-12-31' });
}

module.exports = {
  baseDate, nextBaseDate, nominalPeriod, monthlyEquivalent, priceMonthlyRate, correctPeriod, estimateNext,
};
