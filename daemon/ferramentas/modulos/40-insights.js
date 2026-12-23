'use strict';
// @ts-check
// Ferramenta MCP `insights`: as leituras da tela Insights. Uma seção que falha vira
// `unavailable`, sem derrubar as outras; sem configuração, os números vêm null, não zero.

const C = require('../comum.js');

const WEEKENDS_MAX = 10;
const SPEND_FREE_REASON = 'nenhuma categoria de gasto livre configurada';
const BROKEN_REFERENCE_REASON = 'categoria de gasto livre configurada não encontrada no orçamento';

const definicoes = [
  { name: 'insights', title: 'Insights do orçamento', description: 'Leituras da tela Insights: lançamentos fora da curva, custo do dinheiro (juros e tarifas em 12 meses), dias sem gasto e gasto de fim de semana. Seção que falhar vem como unavailable. Dias sem gasto e fim de semana trazem state (ok, partial ou unconfigured), reason e categoryIssues: sem categoria de gasto livre configurada (unconfigured) os números vêm null, não zero. Custo do dinheiro: coverageComplete=false lista contas e prestações sem juros registrados. Fora da curva: fixedConfigured=false indica que as categorias fixas não estão configuradas.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ foraDaCurva: { type: 'object' }, custoDoDinheiro: { type: 'object' }, diasSemGasto: { type: 'object' }, fimDeSemana: { type: 'object' } }) },
];

/**
 * Estado de configuração dos cards de gasto livre, como a tela Insights: sem categoria resolvida os
 * números de fallback não são observação (`unconfigured`); com referência quebrada são parciais.
 */
function configState(data) {
  const issues = (data.categoryIssues || []).map(item => ({ path: item.path, label: item.rotulo }));
  if (!data.configured) return { configured: false, state: 'unconfigured', categoryIssues: issues,
    reason: issues.length ? `${SPEND_FREE_REASON}: ${BROKEN_REFERENCE_REASON}` : SPEND_FREE_REASON };
  if (issues.length) return { configured: true, state: 'partial', categoryIssues: issues, reason: BROKEN_REFERENCE_REASON };
  return { configured: true, state: 'ok', categoryIssues: issues };
}

function spendFreeSection(data) {
  const status = configState(data);
  const facts = status.configured
    ? { last30: data.last30, last90: data.last90, longest: data.longest, current: data.current, lastSpend: data.lastSpend }
    : { last30: null, last90: null, longest: null, current: null, lastSpend: null };
  return { asOf: data.asOf ?? null, lastDay: data.lastDay ?? null, ...status, ...facts };
}

function weekendSection(data) {
  const status = configState(data);
  const facts = status.configured
    ? { average: C.reais(data.average), completeCount: data.completeCount,
      weekendsCount: (data.weekends || []).length, truncated: (data.weekends || []).length > WEEKENDS_MAX,
      weekends: (data.weekends || []).slice(-WEEKENDS_MAX).map(item => ({ start: item.start, end: item.end, complete: item.complete, total: C.reais(item.total) })) }
    : { average: null, completeCount: null, weekendsCount: null, truncated: null, weekends: null };
  return { asOf: data.asOf ?? null, ...status, ...facts };
}

function moneyCostSection(data) {
  const loansWithoutSplit = data.loansWithoutSplit || [];
  const installmentsWithoutCost = data.installmentsWithoutCost || [];
  return { windowStart: data.windowStart, total: C.reais(data.total),
    components: (data.components || []).map(item => ({ id: item.id, label: item.label, total: C.reais(item.total) })),
    loansWithoutSplit, installmentsWithoutCost, coverageComplete: !loansWithoutSplit.length && !installmentsWithoutCost.length };
}

async function insights(sources) {
  const [foraDaCurva, custoDoDinheiro, diasSemGasto, fimDeSemana] = await Promise.all([
    C.section(sources.outliers, data => ({ windowStart: data.windowStart, fixedConfigured: data.fixedConfigured ?? null,
      count: (data.items || []).length, truncated: (data.items || []).length > C.LIST_MAX,
      items: (data.items || []).slice(0, C.LIST_MAX).map(item => ({ date: item.date, amount: C.reais(item.amount), category: item.category,
        description: item.description, account: item.account, median: C.reais(item.median), ratio: Math.round(item.ratio * 10) / 10 })) })),
    C.section(sources.moneyCost, moneyCostSection),
    C.section(sources.spendFree, spendFreeSection),
    C.section(sources.weekend, weekendSection),
  ]);
  return { foraDaCurva, custoDoDinheiro, diasSemGasto, fimDeSemana };
}

module.exports = { definicoes, executores: { insights }, argsDeTeste: { insights: {} } };
