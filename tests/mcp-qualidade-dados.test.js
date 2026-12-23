'use strict';
// Ferramenta MCP `qualidade_dados` (AUD-04): índice de qualidade dos dados com
// métricas explicáveis, cobertura medida e versão do índice. Fixtures sintéticas,
// sem rede, sem escrita e sem banco real.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const MODULO = require('../daemon/ferramentas/modulos/96-qualidade-dados.js');

const TOOL = 'qualidade_dados';
const HOJE = '2026-06-30';
const DE = '2026-06-01';
const ATE = '2026-06-30';

const ask = (sources, args = {}) => runTool(sources, TOOL, args);
const metrica = (out, id) => out.metrics.find(item => item.id === id);

/** Item da coleta com as contagens de correspondência que o produtor pode gravar. */
function itemColeta({ contaId = 'a1', recebidos = 100, importados = 95, fundidos = 0, ignorados = 0,
  completo = true, desfecho = 'ok', janelaDe = DE, janelaAte = ATE } = {}) {
  return { itemId: `item-${contaId}`, contaId, janelaDe, janelaAte, paginas: 2, completo,
    recebidos, importados, fundidos, ignorados, desfecho, erroCodigo: null, erroMensagem: null };
}

function leituraCompletude(itens = [itemColeta()], { parcial = false } = {}) {
  return async () => ({ estado: 'ok', motivo: null, inicioCaptura: '2026-01-01T00:00:00.000Z',
    parcial, execucoes: [{ id: 'exec-1', estado: 'ok', iniciadaEm: '2026-06-30T10:00:00.000Z',
      terminadaEm: '2026-06-30T10:05:00.000Z', itens }] });
}

/** Leitura da conciliação com uma conta integrada e cobertura completa por padrão. */
function leituraConciliacao({ id = 'a1', integrada = true, diff = 0, cobertura = 'completa',
  sourceItems = [], ledgerItems = [], comSnapshot = true, deferred = false } = {}) {
  const completo = cobertura === 'completa';
  return {
    estado: 'ok', motivo: null, inicioCaptura: '2026-01-01T00:00:00.000Z',
    snapshot: comSnapshot ? { checkedAt: `${HOJE}T12:00:00.000Z`, rows: integrada
      ? [{ accountId: id, ledger: 100000, bank: 100000 - diff, diff, deferred, currency: 'BRL' }]
      : [] } : null,
    accounts: integrada ? [{ id, name: `Banco ${id}`, integrated: true, balanceIntegrated: true,
      currency: 'BRL', offbudget: false, closed: false }] : [],
    sourceItems, ledgerItems,
    collection: integrada ? [{ contaId: id, janelaDe: DE, janelaAte: ATE, completo,
      desfecho: completo ? 'ok' : 'partial' }] : [],
  };
}

const TRANSACOES = [
  { id: 't1', date: '2026-06-03', amount: -1000, categoryId: 'c1', categoryName: 'Mercado',
    accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: null, flowKind: 'despesa', currency: 'BRL' },
  { id: 't2', date: '2026-06-04', amount: -2000, categoryId: 'c2', categoryName: 'Casa',
    accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: null, flowKind: 'despesa', currency: 'BRL' },
  { id: 't3', date: '2026-06-05', amount: 5000, categoryId: 'c3', categoryName: 'Salário',
    accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: null, flowKind: 'receita', currency: 'BRL' },
  { id: 't4', date: '2026-06-06', amount: -3000, categoryId: null, categoryName: null,
    accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: null, flowKind: 'despesa', currency: 'BRL' },
  { id: 't5', date: '2026-06-07', amount: -900, categoryId: null, categoryName: null,
    accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: 'Banco B',
    transferAccountId: 'a2', flowKind: 'transferencia', currency: 'BRL' },
  { id: 't6', date: '2026-06-08', amount: -700, categoryId: null, categoryName: null,
    accountId: 'a3', accountName: 'Conta fora', offBudget: 1, transferAccount: null, flowKind: 'fora', currency: 'BRL' },
  // Par vinculado entre contas próprias: duas pernas, um par.
  { id: 't7', date: '2026-06-09', amount: -4000, categoryId: null, categoryName: null,
    accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: 'Banco B',
    transferAccountId: 'a2', flowKind: 'interna', currency: 'BRL' },
  { id: 't8', date: '2026-06-09', amount: 4000, categoryId: null, categoryName: null,
    accountId: 'a2', accountName: 'Banco B', offBudget: 0, transferAccount: 'Banco A',
    transferAccountId: 'a1', flowKind: 'interna', currency: 'BRL' },
];

const CONTAS = {
  accounts: {
    onBudget: [
      { id: 'of-ok', name: 'Banco OF recente', offbudget: 0, closed: 0, pluggySync: true,
        financialProfile: { sourceState: 'fresh', sourceUpdatedAt: '2026-06-29T08:00:00Z' } },
      { id: 'of-velha', name: 'Banco OF antigo', offbudget: 0, closed: 0, pluggySync: true,
        financialProfile: { sourceState: 'stale', sourceUpdatedAt: '2026-06-20T08:00:00Z' } },
      { id: 'manual-ok', name: 'Conta manual recente', offbudget: 0, closed: 0 },
      { id: 'manual-velha', name: 'Conta manual antiga', offbudget: 0, closed: 0 },
    ],
    offBudget: [],
  },
};

const SALDOS = [
  { id: 'of-ok', lastTransactionDate: '2026-06-29' },
  { id: 'of-velha', lastTransactionDate: '2026-06-20' },
  { id: 'manual-ok', lastTransactionDate: '2026-06-20' },
  { id: 'manual-velha', lastTransactionDate: '2026-05-01' },
];

const MONEY_COST = {
  windowStart: '2025-07-01', total: 30000,
  components: [{ id: 'jurosEmprestimo', label: 'Juros de empréstimo', total: 30000 }],
  transactions: [{ id: 'extrato:1', date: '2026-06-10', description: 'Prestação 06/2026',
    account: 'Empréstimo', component: 'jurosEmprestimo', amount: 30000,
    competencia: '2026-06', origem: 'extrato' }],
  loansWithoutSplit: [], installmentsWithoutCost: [],
};

/** Fontes completas: todas as métricas medem; a nota é comparável. */
function fontesCompletas(overrides = {}) {
  const base = fakeSources();
  return {
    ...base,
    today: () => HOJE,
    transactions: async month => (month === '2026-06' ? TRANSACOES : []),
    completudeImportacao: leituraCompletude(),
    conciliacao: async () => leituraConciliacao(),
    contas: async () => CONTAS,
    accountBalances: async () => SALDOS,
    unlinkedTransferList: async () => [
      { id: 't9', date: '2026-06-11', account: 'Banco A', amount: -123400,
        description: 'Pix entre contas', pluggyCategory: 'Same person transfer', reason: 'sem par' }],
    unlinkedTransfers: async () => true,
    moneyCost: async () => MONEY_COST,
    ...overrides,
  };
}

test('A04.1: 95 de 100 itens elegíveis da fonte completa viram 95%', async () => {
  const out = await ask(fontesCompletas(), { de: DE, ate: ATE });
  const importacao = metrica(out, 'import_completeness');
  assert.equal(importacao.numerator, 95);
  assert.equal(importacao.denominator, 100);
  assert.equal(importacao.valuePct, 95);
  assert.equal(importacao.weight, 25);
  assert.equal(importacao.coverageState, 'complete');
  assert.equal(importacao.issuesCount, 5);
  assert.deepEqual(importacao.byCurrency, [{ currency: 'BRL', numerator: 95, denominator: 100, valuePct: 95 }]);
  assert.match(importacao.definition, /fonte completa/);
  assert.ok(importacao.evidenceRefs.some(ref => ref.tool === 'completude_importacao'));
});

test('importação: período anterior ao início da captura rebaixa a cobertura nos dois caminhos', async () => {
  const contagem = await ask(fontesCompletas({
    completudeImportacao: leituraCompletude([itemColeta()], { parcial: true }),
  }), { de: DE, ate: ATE });
  const porContagem = metrica(contagem, 'import_completeness');
  assert.equal(porContagem.numerator, 95);
  assert.equal(porContagem.denominator, 100);
  assert.equal(porContagem.coverageState, 'partial');
  assert.match(porContagem.coverageReason, /captura/);

  const fonte = [
    { rowId: 's1', externalId: 'e1', accountId: 'a1', date: '2026-06-02', amount: -1000, status: 'POSTED' },
    { rowId: 's2', externalId: 'e2', accountId: 'a1', date: '2026-06-03', amount: -2000, status: 'POSTED' },
    { rowId: 's3', externalId: 'e3', accountId: 'a1', date: '2026-06-04', amount: -3000, status: 'POSTED' },
  ];
  const razao = [
    { id: 'r1', externalId: 'e1', financialId: 'e1', accountId: 'a1', date: '2026-06-02', amount: -1000, description: 'Compra 1' },
    { id: 'r2', externalId: 'e2', financialId: 'e2', accountId: 'a1', date: '2026-06-03', amount: -2000, description: 'Compra 2' },
  ];
  const conciliacao = await ask(fontesCompletas({
    completudeImportacao: leituraCompletude([itemColeta({ recebidos: 3, importados: null, fundidos: null, ignorados: null })],
      { parcial: true }),
    conciliacao: async () => leituraConciliacao({ sourceItems: fonte, ledgerItems: razao }),
  }), { de: DE, ate: ATE });
  const porConciliacao = metrica(conciliacao, 'import_completeness');
  assert.equal(porConciliacao.numerator, 2);
  assert.equal(porConciliacao.denominator, 3);
  assert.equal(porConciliacao.coverageState, 'partial');
  assert.match(porConciliacao.coverageReason, /captura/);
});

test('A04.2: denominador zero não divide e vira not_applicable com motivo', async () => {
  const sources = fontesCompletas({
    transactions: async () => [],
    unlinkedTransferList: async () => [],
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  const categorizacao = metrica(out, 'categorization');
  assert.equal(categorizacao.denominator, 0);
  assert.equal(categorizacao.valuePct, null);
  assert.equal(categorizacao.coverageState, 'not_applicable');
  assert.match(categorizacao.coverageReason, /sem_lancamentos_elegiveis/);
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.denominator, 0);
  assert.equal(transferencias.valuePct, null);
  assert.equal(transferencias.coverageState, 'not_applicable');
  assert.ok(!JSON.stringify(out).includes('Infinity'));
  assert.ok(!JSON.stringify(out).includes('NaN'));
});

test('importação: coleta completa sem itens recebidos é not_applicable e não entra no score', async () => {
  const out = await ask(fontesCompletas({
    completudeImportacao: leituraCompletude([itemColeta({ recebidos: 0, importados: 0, fundidos: 0, ignorados: 0 })]),
  }), { de: DE, ate: ATE, metrics: ['import_completeness'] });
  const importacao = metrica(out, 'import_completeness');
  assert.equal(importacao.denominator, 0);
  assert.equal(importacao.valuePct, null);
  assert.equal(importacao.coverageState, 'not_applicable');
  assert.match(importacao.coverageReason, /sem_item_externo_elegivel/);
  assert.equal(out.score, null);
  assert.equal(out.scoreStatus, 'not_applicable');
});

test('score ignora métrica completa sem percentual e não soma o peso dela', () => {
  const completa = (id, weight, valuePct) => ({ id, weight, coverageState: 'complete', valuePct });
  const score = MODULO.calcularScore([
    completa('import_completeness', 25, 100),
    completa('reconciliation', 25, 100),
    completa('categorization', 15, 100),
    completa('transfer_integrity', 15, 100),
    completa('debt_cost_coverage', 10, 100),
    completa('freshness', 10, null),
  ]);
  assert.equal(score.coveragePct, 90);
  assert.equal(score.status, 'partial');
  assert.equal(score.score, 100);
  assert.deepEqual(score.completas,
    ['import_completeness', 'reconciliation', 'categorization', 'transfer_integrity', 'debt_cost_coverage']);
});

test('A04.3: fonte crítica ausente deixa score nulo e declara o critério não atendido', async () => {
  const sources = fontesCompletas({
    completudeImportacao: async () => { throw new Error('fonte fora'); },
    conciliacao: async () => ({ estado: 'unavailable', motivo: 'fonte_indisponivel', inicioCaptura: null,
      snapshot: null, accounts: [], sourceItems: [], ledgerItems: [], collection: [] }),
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  assert.equal(out.score, null);
  assert.equal(out.scoreStatus, 'critical_unavailable');
  assert.equal(metrica(out, 'import_completeness').coverageState, 'unavailable');
  assert.equal(metrica(out, 'reconciliation').coverageState, 'unavailable');
  assert.deepEqual(out.meta.scoreCriteria.criticalMetricsUnavailable.sort(),
    ['import_completeness', 'reconciliation']);
  assert.ok(out.criticalIssues.some(item => item.metricId === 'import_completeness'));
  assert.ok(out.meta.scoreCriteria.unmet.some(item => /crítica/i.test(item)));
});

test('A04.4: custo da dívida com coverageComplete=false fica parcial, nunca zero', async () => {
  const sources = fontesCompletas({
    moneyCost: async () => ({ ...MONEY_COST,
      installmentsWithoutCost: ['Prestação 06/2026 · Empréstimo'],
      installmentsWithoutCostDetails: [{ competencia: '2026-06', origem: 'extrato', account: 'Empréstimo' }] }),
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  const divida = metrica(out, 'debt_cost_coverage');
  assert.equal(divida.coverageState, 'partial');
  assert.equal(divida.numerator, 1);
  assert.equal(divida.denominator, 2);
  assert.equal(divida.valuePct, 50);
  assert.notEqual(divida.valuePct, 0);
  assert.equal(divida.issuesCount, 1);
  assert.equal(out.meta.scoreCriteria.completeMetrics.includes('debt_cost_coverage'), false);
});

test('custo da dívida: empréstimo coberto por split ou correção conta como custo identificado', async () => {
  const out = await ask(fontesCompletas({ moneyCost: async () => ({
    windowStart: '2025-07-01', asOf: '2026-06-30', total: 1500, components: [],
    transactions: [
      { id: 'split:1', date: '2026-06-10', account: 'Empréstimo', component: 'jurosEmprestimo', amount: 1000 },
      { id: 'correcao:1', date: '2026-06-12', account: 'Empréstimo', component: 'correcao', amount: 500 },
    ],
    loansWithoutSplit: [], installmentsWithoutCost: [], installmentsWithoutCostDetails: [],
  }) }), { de: DE, ate: ATE });
  const divida = metrica(out, 'debt_cost_coverage');
  assert.equal(divida.numerator, 2);
  assert.equal(divida.denominator, 2);
  assert.equal(divida.valuePct, 100);
  assert.equal(divida.coverageState, 'complete');
});

test('custo da dívida: cobertos e sem custo respeitam accountIds e de/ate', async () => {
  const contas = { accounts: { onBudget: [
    { id: 'd1', name: 'Empréstimo A', offbudget: 0, closed: 0 },
    { id: 'd2', name: 'Empréstimo B', offbudget: 0, closed: 0 },
  ], offBudget: [] } };
  const moneyCost = {
    windowStart: '2025-07-01', asOf: '2026-06-30', total: 9000, components: [],
    transactions: [
      { id: 'split:a', date: '2026-06-10', account: 'Empréstimo A', component: 'jurosEmprestimo', amount: 1000 },
      { id: 'split:b', date: '2026-06-10', account: 'Empréstimo B', component: 'jurosEmprestimo', amount: 2000 },
      { id: 'split:a-antigo', date: '2025-12-10', account: 'Empréstimo A', component: 'jurosEmprestimo', amount: 3000 },
    ],
    loansWithoutSplit: [],
    installmentsWithoutCost: ['Prestação A 06/2026', 'Prestação B 06/2026', 'Prestação A 01/2026'],
    installmentsWithoutCostDetails: [
      { competencia: '2026-06', origem: 'extrato', account: 'Empréstimo A' },
      { competencia: '2026-06', origem: 'extrato', account: 'Empréstimo B' },
      { competencia: '2026-01', origem: 'extrato', account: 'Empréstimo A' },
    ],
  };
  const out = await ask(fontesCompletas({ contas: async () => contas, moneyCost: async () => moneyCost }),
    { de: DE, ate: ATE, accountIds: ['d1'] });
  const divida = metrica(out, 'debt_cost_coverage');
  assert.equal(divida.numerator, 1, 'só o custo coberto da conta e do período pedidos');
  assert.equal(divida.denominator, 2);
  assert.equal(divida.valuePct, 50);
  assert.equal(divida.issuesCount, 1);
});

test('custo da dívida: período fora da janela fixa da fonte fica parcial com motivo', async () => {
  const out = await ask(fontesCompletas({ moneyCost: async () => ({
    windowStart: '2025-07-01', asOf: '2026-06-30', total: 1000, components: [],
    transactions: [{ id: 'old:1', date: '2025-02-10', account: 'Empréstimo', component: 'jurosEmprestimo', amount: 1000 }],
    loansWithoutSplit: [], installmentsWithoutCost: [], installmentsWithoutCostDetails: [],
  }) }), { de: '2025-01-01', ate: '2025-03-31' });
  const divida = metrica(out, 'debt_cost_coverage');
  assert.equal(divida.coverageState, 'partial');
  assert.match(divida.coverageReason, /fonte_nao_cobre/);
});

test('score parcial: cobertura entre 80% e 100% publica a média, mas não a rotula como comparável', async () => {
  const sources = fontesCompletas({
    moneyCost: async () => ({ ...MONEY_COST,
      installmentsWithoutCost: ['Prestação 06/2026 · Empréstimo'],
      installmentsWithoutCostDetails: [{ competencia: '2026-06', origem: 'extrato', account: 'Empréstimo' }] }),
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  assert.equal(out.scoreCoverage, 90);
  assert.equal(out.scoreStatus, 'partial');
  assert.equal(out.score, 80.6);
  assert.ok(out.meta.scoreCriteria.unmet.some(item => /100%/.test(item)));
  assert.notEqual(out.scoreStatus, 'comparable');
});

test('A04.5: o mesmo insumo devolve o mesmo score e a mesma scoreVersion', async () => {
  const primeira = await ask(fontesCompletas(), { de: DE, ate: ATE });
  const segunda = await ask(fontesCompletas(), { de: DE, ate: ATE });
  assert.equal(primeira.score, segunda.score);
  assert.equal(primeira.scoreCoverage, segunda.scoreCoverage);
  assert.equal(primeira.scoreVersion, segunda.scoreVersion);
  assert.equal(typeof primeira.scoreVersion, 'string');
  assert.ok(primeira.scoreVersion.length > 0);
  assert.deepEqual(primeira.metrics.map(item => item.id), segunda.metrics.map(item => item.id));
});

test('score: pesos do índice, média só das métricas completas e cobertura de 100%', async () => {
  const out = await ask(fontesCompletas(), { de: DE, ate: ATE });
  assert.equal(out.scoreCoverage, 100);
  assert.equal(out.scoreStatus, 'comparable');
  assert.equal(out.score, 82.5);
  assert.deepEqual(out.metrics.map(item => [item.id, item.weight, item.valuePct]), [
    ['import_completeness', 25, 95],
    ['reconciliation', 25, 100],
    ['categorization', 15, 75],
    ['transfer_integrity', 15, 50],
    ['freshness', 10, 50],
    ['debt_cost_coverage', 10, 100],
  ]);
  assert.deepEqual(out.criticalIssues.map(item => item.metricId),
    ['import_completeness', 'reconciliation']);
});

test('cobertura abaixo de 80% deixa o score nulo com o critério de cobertura', async () => {
  const sources = fontesCompletas({
    transactions: async () => { throw new Error('lançamentos fora'); },
    moneyCost: async () => ({ ...MONEY_COST,
      installmentsWithoutCost: ['Prestação 06/2026 · Empréstimo'],
      installmentsWithoutCostDetails: [{ competencia: '2026-06', origem: 'extrato', account: 'Empréstimo' }] }),
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  assert.equal(out.score, null);
  assert.equal(out.scoreStatus, 'insufficient_coverage');
  assert.ok(out.scoreCoverage < 80, String(out.scoreCoverage));
  assert.equal(out.meta.scoreCriteria.coverageMet, false);
  assert.ok(out.meta.scoreCriteria.unmet.some(item => /cobertura/i.test(item)));
  assert.equal(metrica(out, 'categorization').coverageState, 'unavailable');
});

test('freshness: 2 dias para Open Finance e 35 dias para conta manual, limites inclusos', async () => {
  const contas = { accounts: { onBudget: [
    { id: 'of-2d', name: 'OF no limite', offbudget: 0, closed: 0, pluggySync: true,
      financialProfile: { sourceState: 'fresh', sourceUpdatedAt: '2026-06-28T08:00:00Z' } },
    { id: 'of-3d', name: 'OF atrasada', offbudget: 0, closed: 0, pluggySync: true,
      financialProfile: { sourceState: 'stale', sourceUpdatedAt: '2026-06-27T08:00:00Z' } },
    { id: 'manual-35d', name: 'Manual no limite', offbudget: 0, closed: 0 },
    { id: 'manual-36d', name: 'Manual atrasada', offbudget: 0, closed: 0 },
  ], offBudget: [] } };
  const saldos = [
    { id: 'of-2d', lastTransactionDate: '2026-06-28' },
    { id: 'of-3d', lastTransactionDate: '2026-06-27' },
    { id: 'manual-35d', lastTransactionDate: '2026-05-26' },
    { id: 'manual-36d', lastTransactionDate: '2026-05-25' },
  ];
  const out = await ask(fontesCompletas({ contas: async () => contas, accountBalances: async () => saldos }), { de: DE, ate: ATE });
  const frescor = metrica(out, 'freshness');
  assert.equal(frescor.numerator, 2);
  assert.equal(frescor.denominator, 4);
  assert.equal(frescor.valuePct, 50);
  assert.equal(frescor.coverageState, 'complete');
  assert.equal(frescor.examples, undefined, 'sem includeExamples não publica exemplos');
});

test('freshness: conta sem data comparável conta no denominador e rebaixa a métrica para parcial', async () => {
  const contas = { accounts: { onBudget: [
    { id: 'sem-data', name: 'Conta sem extrato', offbudget: 0, closed: 0 },
    { id: 'manual-ok', name: 'Conta manual recente', offbudget: 0, closed: 0 },
  ], offBudget: [] } };
  const out = await ask(fontesCompletas({ contas: async () => contas,
    accountBalances: async () => [{ id: 'manual-ok', lastTransactionDate: '2026-06-20' }] }), { de: DE, ate: ATE });
  const frescor = metrica(out, 'freshness');
  assert.equal(frescor.coverageState, 'partial');
  assert.equal(frescor.numerator, 1);
  assert.equal(frescor.denominator, 2);
  assert.match(frescor.coverageReason, /sem_data_comparavel/);
});

test('categorização exclui transferências, contas fora do orçamento e lançamento sem categoria', async () => {
  const out = await ask(fontesCompletas(), { de: DE, ate: ATE });
  const categorizacao = metrica(out, 'categorization');
  assert.equal(categorizacao.numerator, 3);
  assert.equal(categorizacao.denominator, 4, 't5 (transferência) e t6 (fora do orçamento) ficam fora');
  assert.equal(categorizacao.valuePct, 75);
  assert.equal(categorizacao.coverageState, 'complete');
});

test('transferências: pares vinculados sobre o que deveria ter vínculo, com exemplos limitados', async () => {
  const out = await ask(fontesCompletas(), { de: DE, ate: ATE, includeExamples: true, exampleLimit: 1 });
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.numerator, 1);
  assert.equal(transferencias.denominator, 2);
  assert.equal(transferencias.valuePct, 50);
  assert.equal(transferencias.examples.length, 1);
  assert.equal(transferencias.examples[0].id, 't9');
  assert.ok(transferencias.evidenceRefs.some(ref => ref.tool === 'pendencias'));
});

test('transferências: pares vinculados respeitam o período pedido, não o mês inteiro', async () => {
  const foraDoPeriodo = [
    { id: 't10', date: '2026-05-01', amount: -5000, categoryId: null, categoryName: null,
      accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: 'Banco B',
      transferAccountId: 'a2', flowKind: 'interna', currency: 'BRL' },
    { id: 't11', date: '2026-05-01', amount: 5000, categoryId: null, categoryName: null,
      accountId: 'a2', accountName: 'Banco B', offBudget: 0, transferAccount: 'Banco A',
      transferAccountId: 'a1', flowKind: 'interna', currency: 'BRL' },
  ];
  const sources = fontesCompletas({ transactions: async month => (month === '2026-06' ? TRANSACOES
    : month === '2026-05' ? foraDoPeriodo : []) });
  const out = await ask(sources, { de: '2026-05-15', ate: ATE });
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.numerator, 1, 'o par de 01/05 fica fora da janela');
  assert.equal(transferencias.denominator, 2);
});

const CONTAS_COM_RESERVA = {
  accounts: {
    onBudget: [{ id: 'a1', name: 'Banco A', offbudget: 0, closed: 0 }],
    offBudget: [{ id: 'off1', name: 'Reserva', offbudget: 1, closed: 0 }],
  },
};

test('transferências: par vinculado entre conta no orçamento e conta fora dele conta no numerador e no denominador', async () => {
  const par = [
    { id: 'v1', date: '2026-06-12', amount: -5000, categoryId: null, categoryName: null,
      accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: 'Reserva',
      transferAccountId: 'off1', transferId: 'v2', flowKind: 'transferencia', currency: 'BRL' },
    { id: 'v2', date: '2026-06-12', amount: 5000, categoryId: null, categoryName: null,
      accountId: 'off1', accountName: 'Reserva', offBudget: 1, transferAccount: 'Banco A',
      transferAccountId: 'a1', transferId: 'v1', flowKind: 'fora', currency: 'BRL' },
  ];
  const out = await ask(fontesCompletas({
    contas: async () => CONTAS_COM_RESERVA,
    transactions: async month => (month === '2026-06' ? par : []),
    unlinkedTransferList: async () => [],
  }), { de: DE, ate: ATE, metrics: ['transfer_integrity'] });
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.numerator, 1);
  assert.equal(transferencias.denominator, 1);
  assert.equal(transferencias.valuePct, 100);
});

test('transferências: mesmo par no orçamento × fora dele pendente conta uma vez só no denominador', async () => {
  const pendencias = [
    { id: 'p1', date: '2026-06-12', account: 'Banco A', amount: -5000,
      description: 'Pix entre contas', reason: 'par encontrado, aguardando vínculo' },
    { id: 'p2', date: '2026-06-12', account: 'Reserva', amount: 5000,
      description: 'Pix entre contas', reason: 'par encontrado, aguardando vínculo' },
  ];
  const out = await ask(fontesCompletas({
    contas: async () => CONTAS_COM_RESERVA,
    transactions: async () => [],
    unlinkedTransferList: async () => pendencias,
  }), { de: DE, ate: ATE, metrics: ['transfer_integrity'] });
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.numerator, 0);
  assert.equal(transferencias.denominator, 1);
  assert.equal(transferencias.valuePct, 0);
});

test('transferências: um par vinculado e um par pendente medem 50%, não 33,3%', async () => {
  const sources = fontesCompletas({
    unlinkedTransferList: async () => [
      { id: 'p1', date: '2026-06-11', account: 'Banco A', amount: -123400,
        description: 'Pix entre contas', reason: 'par encontrado, aguardando vínculo' },
      { id: 'p2', date: '2026-06-11', account: 'Banco B', amount: 123400,
        description: 'Pix entre contas', reason: 'par encontrado, aguardando vínculo' },
    ],
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.numerator, 1);
  assert.equal(transferencias.denominator, 2);
  assert.equal(transferencias.valuePct, 50);
});

test('transferências: duas transferências idênticas no mesmo dia contam como dois pares', async () => {
  const identicas = [
    { id: 'x1', date: '2026-06-15', amount: -4000, categoryId: null, categoryName: null,
      accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: 'Banco B',
      transferAccountId: 'a2', flowKind: 'interna', currency: 'BRL', transferId: 'x2' },
    { id: 'x2', date: '2026-06-15', amount: 4000, categoryId: null, categoryName: null,
      accountId: 'a2', accountName: 'Banco B', offBudget: 0, transferAccount: 'Banco A',
      transferAccountId: 'a1', flowKind: 'interna', currency: 'BRL', transferId: 'x1' },
    { id: 'x3', date: '2026-06-15', amount: -4000, categoryId: null, categoryName: null,
      accountId: 'a1', accountName: 'Banco A', offBudget: 0, transferAccount: 'Banco B',
      transferAccountId: 'a2', flowKind: 'interna', currency: 'BRL', transferId: 'x4' },
    { id: 'x4', date: '2026-06-15', amount: 4000, categoryId: null, categoryName: null,
      accountId: 'a2', accountName: 'Banco B', offBudget: 0, transferAccount: 'Banco A',
      transferAccountId: 'a1', flowKind: 'interna', currency: 'BRL', transferId: 'x3' },
  ];
  const sources = fontesCompletas({
    transactions: async month => (month === '2026-06' ? identicas : []),
    unlinkedTransferList: async () => [],
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.numerator, 2);
  assert.equal(transferencias.denominator, 2);
  assert.equal(transferencias.valuePct, 100);
});

test('transferências pendentes: a métrica consulta a janela pedida e não fecha 100% sem a pendência', async () => {
  const janelas = [];
  const sources = fontesCompletas({
    unlinkedTransferList: async query => {
      janelas.push(query);
      const de = query?.de ?? '2026-06-20';
      const ate = query?.ate ?? ATE;
      return [{ id: 't-historico', date: '2026-05-20', account: 'Banco A', amount: -5000, reason: 'sem par' }]
        .filter(item => item.date >= de && item.date <= ate);
    },
  });
  const out = await ask(sources, { de: '2026-05-15', ate: ATE });
  assert.deepEqual(janelas[0], { de: '2026-05-15', ate: ATE });
  const transferencias = metrica(out, 'transfer_integrity');
  assert.equal(transferencias.numerator, 1);
  assert.equal(transferencias.denominator, 2);
  assert.equal(transferencias.valuePct, 50);
});

test('importação usa a conciliação quando as contagens de correspondência não foram gravadas', async () => {
  const fonte = [
    { rowId: 's1', externalId: 'e1', accountId: 'a1', date: '2026-06-02', amount: -1000, status: 'POSTED' },
    { rowId: 's2', externalId: 'e2', accountId: 'a1', date: '2026-06-03', amount: -2000, status: 'POSTED' },
    { rowId: 's3', externalId: 'e3', accountId: 'a1', date: '2026-06-04', amount: -3000, status: 'POSTED' },
  ];
  const razao = [
    { id: 'r1', externalId: 'e1', financialId: 'e1', accountId: 'a1', date: '2026-06-02', amount: -1000, description: 'Compra 1' },
    { id: 'r2', externalId: 'e2', financialId: 'e2', accountId: 'a1', date: '2026-06-03', amount: -2000, description: 'Compra 2' },
  ];
  const sources = fontesCompletas({
    completudeImportacao: leituraCompletude([itemColeta({ recebidos: 3, importados: null, fundidos: null, ignorados: null })]),
    conciliacao: async () => leituraConciliacao({ sourceItems: fonte, ledgerItems: razao }),
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  const importacao = metrica(out, 'import_completeness');
  assert.equal(importacao.numerator, 2);
  assert.equal(importacao.denominator, 3);
  assert.equal(importacao.valuePct, 66.7);
  assert.match(importacao.definition, /conciliação/);
});

test('accountIds restringe as métricas por conta e não inventa conta fora do escopo', async () => {
  const out = await ask(fontesCompletas(), { de: DE, ate: ATE, accountIds: ['a1'] });
  const categorizacao = metrica(out, 'categorization');
  assert.equal(categorizacao.denominator, 4, 'só os lançamentos elegíveis da conta a1');
  assert.equal(categorizacao.numerator, 3);
  const frescor = metrica(out, 'freshness');
  assert.equal(frescor.denominator, 0, 'nenhuma das contas de frescor está no escopo');
  assert.equal(frescor.coverageState, 'not_applicable');
  assert.deepEqual(out.meta.accountIds, ['a1']);
});

test('metrics filtra a publicação, mantém a ordem canônica e recusa id desconhecido', async () => {
  const out = await ask(fontesCompletas(), { de: DE, ate: ATE, metrics: ['freshness', 'import_completeness'] });
  assert.deepEqual(out.metrics.map(item => item.id), ['import_completeness', 'freshness']);
  assert.deepEqual(out.meta.metrics, ['import_completeness', 'freshness']);
  await assert.rejects(ask(fontesCompletas(), { metrics: ['tudo'] }), /invalid_arguments/);
});

test('exampleLimit acima de 10 é erro de entrada; sem includeExamples não há exemplos', async () => {
  await assert.rejects(ask(fontesCompletas(), { includeExamples: true, exampleLimit: 11 }), /invalid_arguments/);
  await assert.rejects(ask(fontesCompletas(), { includeExamples: true, exampleLimit: 0 }), /invalid_arguments/);
  const out = await ask(fontesCompletas(), { exampleLimit: 10 });
  assert.ok(out.metrics.every(item => item.examples === undefined));
});

test('consulta não escreve, não sincroniza e não chama fonte fora das leituras previstas', async () => {
  const chamadas = [];
  const base = fontesCompletas();
  const sources = new Proxy(base, {
    get(target, prop) {
      const value = target[prop];
      return typeof value === 'function'
        ? (...args) => { chamadas.push(String(prop)); return value(...args); }
        : value;
    },
  });
  const out = await ask(sources, { de: DE, ate: ATE });
  assert.equal(out.currency, 'BRL');
  for (const proibida of ['sync', 'sincronizar', 'write', 'gravar', 'fetchTransactions']) {
    assert.equal(chamadas.includes(proibida), false, `chamou ${proibida}`);
  }
  const permitidas = new Set(['today', 'transactions', 'completudeImportacao', 'conciliacao', 'contas',
    'accountBalances', 'unlinkedTransferList', 'moneyCost', 'budgetId']);
  assert.deepEqual([...new Set(chamadas)].filter(nome => !permitidas.has(nome)), []);
});

test('conciliação com divergência confirmada reduz a métrica e aponta o problema', async () => {
  const out = await ask(fontesCompletas({ conciliacao: async () => leituraConciliacao({ diff: 500 }) }),
    { de: DE, ate: ATE, includeExamples: true });
  const conciliacao = metrica(out, 'reconciliation');
  assert.equal(conciliacao.numerator, 0);
  assert.equal(conciliacao.denominator, 1);
  assert.equal(conciliacao.valuePct, 0);
  assert.ok(conciliacao.issuesCount >= 1);
  assert.equal(conciliacao.examples.length >= 1, true);
});

test('conciliação: saldo sem fotografia ou adiado sai da população e deixa a métrica parcial', async () => {
  for (const leitura of [leituraConciliacao({ comSnapshot: false }), leituraConciliacao({ deferred: true })]) {
    const out = await ask(fontesCompletas({ conciliacao: async () => leitura }),
      { de: DE, ate: ATE, metrics: ['reconciliation'] });
    const conciliacao = metrica(out, 'reconciliation');
    assert.equal(conciliacao.coverageState, 'partial');
    assert.match(conciliacao.coverageReason, /saldo/);
    assert.equal(conciliacao.numerator, 0);
    assert.equal(conciliacao.denominator, 0);
    assert.equal(conciliacao.valuePct, null);
    assert.notEqual(out.scoreStatus, 'comparable');
    assert.equal(out.score, null);
  }
});

test('conciliação sem conta integrada é not_applicable, não zero', async () => {
  const out = await ask(fontesCompletas({ conciliacao: async () => leituraConciliacao({ integrada: false }) }),
    { de: DE, ate: ATE });
  const conciliacao = metrica(out, 'reconciliation');
  assert.equal(conciliacao.denominator, 0);
  assert.equal(conciliacao.valuePct, null);
  assert.equal(conciliacao.coverageState, 'not_applicable');
  assert.match(conciliacao.coverageReason, /integra/i);
});

test('saída carrega meta, versão, cobertura, status e referências de evidência', async () => {
  const out = await ask(fontesCompletas(), { de: DE, ate: ATE });
  assert.equal(out.meta.asOf, HOJE);
  assert.equal(out.meta.de, DE);
  assert.equal(out.meta.ate, ATE);
  assert.equal(typeof out.scoreVersion, 'string');
  assert.equal(typeof out.scoreCoverage, 'number');
  assert.equal(['comparable', 'partial', 'insufficient_coverage', 'critical_unavailable', 'not_applicable']
    .includes(out.scoreStatus), true);
  for (const item of out.metrics) {
    for (const campo of ['id', 'label', 'numerator', 'denominator', 'valuePct', 'weight',
      'coverageState', 'definition', 'byCurrency', 'issuesCount', 'evidenceRefs']) {
      assert.ok(campo in item, `${item.id}: falta ${campo}`);
    }
    assert.equal(item.weight, MODULO.PESOS[item.id]);
    assert.ok(Array.isArray(item.evidenceRefs) && item.evidenceRefs.length > 0);
  }
});
