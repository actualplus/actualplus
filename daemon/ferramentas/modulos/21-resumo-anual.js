'use strict';
// @ts-check

const C = require('../comum.js');

const NAME = 'resumo_anual';
const sections = ['coverage', 'months', 'result', 'expenses', 'budget', 'payroll', 'debt', 'wealth', 'transfers', 'health'];
const blocks = Object.fromEntries(sections.map(key => [key, { type: [key === 'months' ? 'array' : 'object', 'null'] }]));

const definicoes = [{
  name: NAME, title: 'Resumo financeiro do ano',
  description: 'Resumo de um ano (ano, YYYY) com resultado mensal e anual, despesas, orçado e realizado, holerite, dívida, patrimônio, transferências e indicadores financeiros. through é o corte das transações e asOf é a data da consulta. Valores monetários em reais (BRL), razões como frações e datas em formato ISO. A dívida na renda informa os meses usados e o ganho real informa o mês de referência do IPCA. Dados ausentes vêm com null e motivo.',
  inputSchema: { type: 'object', properties: { ano: C.YEAR }, required: ['ano'], additionalProperties: false },
  outputSchema: C.objectOut({ year: { type: 'integer' }, asOf: { type: 'string' }, through: { type: ['string', 'null'] },
    ...blocks, reason: { type: 'string' } }, ['currency', 'year', 'asOf', 'through', ...sections]),
}];

// Campos monetários do contrato anual. Datas e blocos de mesmo nome passam intactos.
const MONEY = new Set([
  'income', 'expense', 'result', 'aportes', 'consignadoPrincipal', 'consignadoSemComposicao', 'cash',
  'regularIncome', 'extraordinaryIncome', 'unclassifiedIncome', 'total', 'monthlyAverage', 'firstHalf',
  'secondHalf', 'difference', 'budgeted', 'actual', 'comparisonLimit', 'base', 'gross', 'amount',
  'imposto', 'previdencia', 'consignado', 'outro', 'from', 'to', 'creditAdjustment', 'closing', 'change',
  'transfersToExcluded', 'comparableOpening', 'comparableClosing', 'assets', 'debt', 'in', 'out', 'payroll', 'payrollExtraordinary',
  'payrollPrincipal', 'payrollUnclassified', 'dailyAverage', 'service', 'numerator', 'denominator',
]);

/** @returns {any} */
function inReais(value, key = '') {
  if (Array.isArray(value)) return value.map(item => inReais(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, inReais(item, name)]));
  }
  return typeof value === 'number' && MONEY.has(key) ? C.reais(value) : value;
}

async function resumoAnual(sources, { ano }) {
  const year = Number(ano);
  const asOf = sources.today();
  if (year < 1001 || year > 9998 || ano > asOf.slice(0, 4)) {
    throw C.toolError('invalid_range: ano fora do intervalo disponível');
  }
  const summary = await C.section(() => sources.annualSummary(year, asOf), inReais);
  return summary.unavailable ? { year, asOf, through: null,
    ...Object.fromEntries(sections.map(key => [key, null])), reason: 'annual_summary_unavailable' } : summary;
}

module.exports = { definicoes, executores: { resumo_anual: resumoAnual }, argsDeTeste: { resumo_anual: { ano: '2026' } } };
