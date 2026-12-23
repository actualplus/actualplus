'use strict';
// Sinais de disponibilidade, configuração, moeda e dado parcial que a UI respeita:
// o conector os repassa explicitamente e nunca entrega número de fallback como observação.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');

const outputOf = name => TOOLS.find(tool => tool.name === name).outputSchema;

function withUsdAccount(overrides = {}) {
  return {
    ...fakeSources(),
    accounts: () => [{ id: 'a1', name: 'Banco Aurora' }, { id: 'a2', name: 'Wise USD' }, { id: 'a3', name: 'Corretora' }],
    accountBalances: async () => [
      { id: 'a1', balance: 1253071, offBudget: false },
      { id: 'a2', balance: 100000, offBudget: false },
      { id: 'a3', balance: 50000, offBudget: true },
    ],
    ...overrides,
  };
}

test('listar_contas: moeda por linha, saldo em dólar nunca rotulado como real e total só das contas em real', async () => {
  const result = await runTool(withUsdAccount(), 'listar_contas', {});
  const byId = Object.fromEntries(result.rows.map(row => [row.id, row]));
  assert.deepEqual([byId.a1.currency, byId.a2.currency, byId.a3.currency], ['BRL', 'USD', 'BRL']);
  assert.equal(byId.a2.balance, 1000, 'saldo na moeda da conta');
  assert.equal(result.balanceTotalBrl, 13030.71, 'sem somar o dólar');
  assert.equal(result.balancesAvailable, true);
  assert.ok(result.rows.every(row => ['BRL', 'USD'].includes(row.currency)));
});

test('listar_contas: o total em reais cobre o catálogo filtrado inteiro, não só a página', async () => {
  const result = await runTool(withUsdAccount(), 'listar_contas', { busca: 'a' });
  assert.equal(result.balanceTotalBrl, 13030.71);
});

test('listar_contas: saldo indisponível vira null e o total em reais também', async () => {
  const sources = withUsdAccount({ accountBalances: async () => { throw new Error('falha'); } });
  const result = await runTool(sources, 'listar_contas', {});
  assert.equal(result.balancesAvailable, false);
  assert.equal(result.balanceTotalBrl, null);
  assert.ok(result.rows.every(row => row.balance === null));
});

test('listar_contas: conta ausente do mapa de saldos (ex.: investimento não configurado) fica indisponível', async () => {
  const sources = withUsdAccount({ accountBalances: async () => [{ id: 'a1', balance: 1253071, offBudget: false }] });
  const result = await runTool(sources, 'listar_contas', {});
  assert.equal(result.rows.find(row => row.id === 'a3').balance, null);
  assert.equal(result.balanceTotalBrl, null);
  assert.equal(result.balancesAvailable, false);
});

test('listar_contas: empréstimo quitado, entregue com saldo 0 pela fonte, não anula o total em reais', async () => {
  const sources = withUsdAccount({ accountBalances: async () => [
    { id: 'a1', balance: 1253071, offBudget: false }, { id: 'a3', balance: 0, offBudget: true }] });
  const result = await runTool(sources, 'listar_contas', {});
  assert.equal(result.balanceTotalBrl, 12530.71);
  assert.equal(result.balancesAvailable, true);
  assert.equal(result.rows.find(row => row.id === 'a3').balance, 0);
});

const issue = { path: 'categorias.gastoLivre', rotulo: 'Lazer', id: 'x1' };
const unconfiguredSpendFree = (issues = []) => async () => ({ asOf: '2026-06-12', lastDay: '2026-06-11', configured: false,
  categoryIssues: issues, last30: { days: 30, free: 30 }, last90: { days: 90, free: 90 }, longest: { days: 90 }, current: 90, lastSpend: null });
const unconfiguredWeekend = (issues = []) => async () => ({ asOf: '2026-06-12', configured: false, categoryIssues: issues,
  completeCount: 8, average: 0, weekends: [{ start: '2026-04-17', end: '2026-04-19', complete: true, total: 0 }] });

test('insights sem categorias de gasto livre: números de fallback saem null com estado e motivo', async () => {
  const result = await runTool({ ...fakeSources(), spendFree: unconfiguredSpendFree(), weekend: unconfiguredWeekend() }, 'insights', {});
  for (const section of [result.diasSemGasto, result.fimDeSemana]) {
    assert.equal(section.configured, false);
    assert.equal(section.state, 'unconfigured');
    assert.match(section.reason, /gasto livre/i);
    assert.deepEqual(section.categoryIssues, []);
  }
  assert.deepEqual([result.diasSemGasto.last30, result.diasSemGasto.last90, result.diasSemGasto.longest,
    result.diasSemGasto.current, result.diasSemGasto.lastSpend], [null, null, null, null, null]);
  assert.deepEqual([result.fimDeSemana.average, result.fimDeSemana.completeCount, result.fimDeSemana.weekends], [null, null, null]);
});

test('insights com referência quebrada e nenhuma categoria resolvida: estado e problemas repassados', async () => {
  const sources = { ...fakeSources(), spendFree: unconfiguredSpendFree([issue]), weekend: unconfiguredWeekend([issue]) };
  const result = await runTool(sources, 'insights', {});
  assert.equal(result.diasSemGasto.state, 'unconfigured');
  assert.deepEqual(result.diasSemGasto.categoryIssues, [{ path: 'categorias.gastoLivre', label: 'Lazer' }]);
  assert.deepEqual(result.fimDeSemana.categoryIssues, [{ path: 'categorias.gastoLivre', label: 'Lazer' }]);
  assert.match(result.fimDeSemana.reason, /não encontrada|não resolv/i);
  assert.equal(result.diasSemGasto.last30, null);
});

test('insights configurado com referência quebrada: números saem, marcados parciais com os problemas', async () => {
  const configured = { ...fakeSources() };
  const sources = { ...configured,
    spendFree: async () => ({ ...(await configured.spendFree()), configured: true, categoryIssues: [issue] }),
    weekend: async () => ({ ...(await configured.weekend()), configured: true, categoryIssues: [issue] }) };
  const result = await runTool(sources, 'insights', {});
  for (const section of [result.diasSemGasto, result.fimDeSemana]) {
    assert.equal(section.state, 'partial');
    assert.equal(section.categoryIssues.length, 1);
  }
  assert.equal(result.diasSemGasto.last30.free, 4);
  assert.equal(result.fimDeSemana.average, 367.46);
});

test('insights configurado e sem problemas: estado ok, sem motivo', async () => {
  const configured = fakeSources();
  const sources = { ...configured,
    spendFree: async () => ({ ...(await configured.spendFree()), configured: true, categoryIssues: [] }),
    weekend: async () => ({ ...(await configured.weekend()), configured: true, categoryIssues: [] }) };
  const result = await runTool(sources, 'insights', {});
  assert.equal(result.diasSemGasto.state, 'ok');
  assert.equal(result.fimDeSemana.state, 'ok');
  assert.equal(result.diasSemGasto.reason, undefined);
});

test('insights: fora da curva repassa se as categorias fixas estão configuradas', async () => {
  const configured = fakeSources();
  const sources = { ...configured, outliers: async () => ({ ...(await configured.outliers()), fixedConfigured: false }) };
  assert.equal((await runTool(sources, 'insights', {})).foraDaCurva.fixedConfigured, false);
});

test('insights: custo do dinheiro repassa contas e prestações sem custo registrado como cobertura incompleta', async () => {
  const sources = { ...fakeSources(), moneyCost: async () => ({ windowStart: '2025-06-12', total: 1000,
    components: [{ id: 'juros', label: 'Juros', total: 1000 }], loansWithoutSplit: ['Empréstimo A'], installmentsWithoutCost: ['Parcela B'] }) };
  const money = (await runTool(sources, 'insights', {})).custoDoDinheiro;
  assert.deepEqual(money.loansWithoutSplit, ['Empréstimo A']);
  assert.deepEqual(money.installmentsWithoutCost, ['Parcela B']);
  assert.equal(money.coverageComplete, false);
  const full = { ...fakeSources(), moneyCost: async () => ({ windowStart: '2025-06-12', total: 0, components: [], loansWithoutSplit: [], installmentsWithoutCost: [] }) };
  assert.equal((await runTool(full, 'insights', {})).custoDoDinheiro.coverageComplete, true);
});

test('previsão: saldo de hoje indisponível sai null, sem mascarar com o saldo calculado', async () => {
  const sources = { ...fakeSources(), forecast: async () => ({
    kpis: { saldoHoje: 0, saldoBase: 1157601, saldoFimAno: 120841, saldo12m: -2549224, saldoIndisponivel: true, saldoHojeIndisponivel: true },
    months: [] }) };
  const forecast = await runTool(sources, 'previsao_saldo', {});
  assert.equal(forecast.saldoHoje, null);
  assert.equal(forecast.saldoAoVivoDisponivel, false);
  assert.equal(forecast.saldoBaseDisponivel, true);
});

test('resumo do mês: indica mês em andamento e o modo do orçamento', async () => {
  const sources = { ...fakeSources(), budgetMonth: async month => ({ ...(await fakeSources().budgetMonth(month)), budgetMode: 'tracking' }) };
  const current = await runTool(sources, 'resumo_mes', {});
  assert.equal(current.inProgress, true);
  assert.equal(current.budgetMode, 'tracking');
  const past = await runTool(fakeSources(), 'resumo_mes', { mes: '2026-05' });
  assert.equal(past.inProgress, false);
  assert.equal(past.budgetMode, null);
});

test('pendências: valor sem número vira total null; fonte que falha é listada como indisponível', async () => {
  const sources = { ...fakeSources(), uncategorized: async () => [{ amount: -1500 }, { amount: undefined }],
    unlinkedTransfers: async () => { throw new Error('x'); },
    unlinkedTransferList: async () => { throw new Error('z'); }, consents: async () => { throw new Error('y'); } };
  const result = await runTool(sources, 'pendencias', {});
  assert.deepEqual([result.semCategoria.count, result.semCategoria.total], [2, null]);
  assert.equal(result.transferenciasNaoVinculadas, null);
  assert.equal(result.openFinance, null);
  assert.deepEqual(result.indisponiveis, ['transferenciasNaoVinculadas', 'transferenciasPendentes', 'openFinance']);
  const ok = await runTool(fakeSources(), 'pendencias', {});
  assert.deepEqual(ok.indisponiveis, []);
});

test('holerite: saldo do FGTS traz a competência dele e o líquido só vem do holerite mensal', async () => {
  const base = await fakeSources().holerite();
  const sources = { ...fakeSources(), holerite: async () => ({ ...base,
    latest: { ...base.latest, month: '2026-05', fgtsBalance: { month: '2026-04', valor: 4656750 } },
    history: [{ month: '2026-05', type: '13o', parcel: 1, net: 500000, savings: { total: 0 } }] }) };
  const result = await runTool(sources, 'holerite', {});
  assert.equal(result.latest.fgtsBalanceMonth, '2026-04');
  assert.equal(result.latest.net, null, 'só há 13º na competência: não é o líquido mensal');
  const ok = await runTool(fakeSources(), 'holerite', {});
  assert.equal(ok.latest.net, 7704.77);
});

test('transações: o escopo (sem transferências, contas fora do orçamento e em dólar) vem explícito', async () => {
  for (const name of ['buscar_transacoes', 'agregar', 'comparar_periodos']) {
    const args = name === 'comparar_periodos' ? { from: '2026-06-01', to: '2026-06-12' } : {};
    const result = await runTool(fakeSources({ transactions: 3 }), name, args);
    assert.deepEqual(result.excludes, ['transferencias', 'contas-fora-do-orcamento', 'contas-em-usd'], name);
  }
});

test('esquemas declaram os sinais novos', () => {
  assert.ok(outputOf('listar_contas').properties.balanceTotalBrl);
  assert.ok(outputOf('listar_contas').properties.balancesAvailable);
  assert.ok(outputOf('pendencias').properties.indisponiveis);
  assert.ok(outputOf('resumo_mes').properties.inProgress);
  for (const name of ['buscar_transacoes', 'agregar', 'comparar_periodos']) assert.ok(outputOf(name).properties.excludes, name);
});

test('pendências: compra no débito é identificada pelo lançamento e falha da leitura fica explícita', async () => {
  const sources = { ...fakeSources(), uncapturedDebits: async () => [
    { id: 'tx-debito', accountId: 'cc', accountName: 'Banco Exemplo', date: '2026-06-11', amount: -1250 },
  ] };
  const found = await runTool(sources, 'pendencias', {});
  assert.deepEqual(found.debitosSemCaptura?.rows, [
    { id: 'tx-debito', accountId: 'cc', account: 'Banco Exemplo', date: '2026-06-11', amount: -12.5 },
  ]);
  const failed = await runTool({ ...sources, uncapturedDebits: async () => {
    throw new Error('capturas indisponíveis');
  } }, 'pendencias', {});
  assert.equal(failed.debitosSemCaptura, null);
  assert.ok(failed.indisponiveis.includes('debitosSemCaptura'));
});
