'use strict';
// @ts-check
//
// O que a tela e o MCP mostram das condições de um empréstimo sem extrato: condições, custo
// anual e a próxima correção, estimada com o último índice conhecido (a divulgação real pode
// mudar o valor). Puro: recebe o razão e os índices já lidos.

const { monthlyEquivalent, estimateNext } = require('./correcao-divida.js');
const { nextPeriod, segmentsOf } = require('./condicoes-divida.js');

const DAILY_KEYS = new Set(['cdi', 'selic']);
const BUSINESS_DAYS_PER_YEAR = 252;

/** Últimos índices conhecidos, em razão (CDI e Selic a.a.). Série ausente fica de fora.
 * @param {{series?: Record<string, {value: number|null, available?: boolean}>}|null|undefined} doc
 * @returns {Record<string, number>} */
function knownIndices(doc) {
  /** @type {Record<string, number>} */
  const known = {};
  for (const key of ['ipca', 'inpc', 'tr', 'poupanca', 'cdi', 'selic']) {
    const serie = doc?.series?.[key];
    if (serie && serie.available !== false && typeof serie.value === 'number') known[key] = serie.value / 100;
  }
  return known;
}

/** Custo anual composto das condições com o índice conhecido, ou `null` se falta o índice.
 * @param {import('./correcao-divida.js').Terms} terms @param {Record<string, number>} known */
function annualCost(terms, known) {
  const monthly = terms.taxa && terms.tipo !== 'indice' ? monthlyEquivalent(terms.taxa) : 0;
  let annual = (1 + monthly) ** 12;
  if (terms.indice && terms.tipo !== 'sem-correcao') {
    const value = known[terms.indice.chave];
    if (typeof value !== 'number') return null;
    if (DAILY_KEYS.has(terms.indice.chave)) {
      const pct = (terms.indice.percentualCdi ?? 100) / 100;
      annual *= (1 + ((1 + value) ** (1 / BUSINESS_DAYS_PER_YEAR) - 1) * pct) ** BUSINESS_DAYS_PER_YEAR;
    } else {
      annual *= (1 + (value < 0 && !terms.deflacao ? 0 : value)) ** 12;
    }
  }
  return annual - 1;
}

/**
 * @param {{record: import('./condicoes-divida.js').AccountConditions, opening: number,
 *   movements: import('./correcao-divida.js').Movement[], known: Record<string, number>}} input
 *   `opening`: razão na data inicial do próximo período.
 */
function summarizeConditions({ record, opening, movements, known }) {
  const period = nextPeriod(record);
  const estimate = estimateNext({
    segments: segmentsOf(record), openingBalance: opening, movements, period, nominal: period.nominal, known,
  });
  return {
    terms: record.condicoes,
    splitPayments: record.separarJuros ?? null,
    activatedOn: record.ativadaEm,
    monthlyRate: record.condicoes.taxa ? monthlyEquivalent(record.condicoes.taxa) : 0,
    annualCost: annualCost(record.condicoes, known),
    next: { date: period.to, from: period.from, estimate: estimate.status === 'ok' ? estimate.amount : null },
  };
}

module.exports = { knownIndices, annualCost, summarizeConditions };
