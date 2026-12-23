'use strict';
// MCP: tipo e classe de conta, saldo compensado × pendente, totais de ativos/passivos e a
// ferramenta `patrimonio`. Os números da tela Contas vêm de `netWorthParts` (lib/format-shared),
// a mesma função usada pelo cabeçalho da página; aqui se confere que o MCP concorda com ela.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { writeParameters } = require('./_setup');

// Papéis configurados por ID, como na instalação: renomear a conta não perde o tipo.
writeParameters({
  contas: [
    { id: 'a1', rotulo: 'Banco Aurora', papel: 'corrente' },
    { id: 'a2', rotulo: 'Conta Global (USD)', papel: 'corrente' },
    { id: 'card1', rotulo: 'Cartão Visa', papel: 'cartao' },
    { id: 'loan1', rotulo: 'Dívida Imóvel', papel: 'emprestimo' },
    { id: 'inv1', rotulo: 'Corretora', papel: 'investimento' },
    { id: 'res1', rotulo: 'Reserva', papel: 'reserva' },
    { id: 'imob1', rotulo: 'Imóvel', papel: 'patrimonio' },
    { id: 'neg1', rotulo: 'Conta Negativa', papel: 'corrente' },
  ],
});

const { runTool } = require('../daemon/mcp-tool-calls.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { netWorthParts } = require('../lib/format-shared.js');
const { fakeSources } = require('./_mcp-fixture.js');

const PTAX = Object.freeze({ value: 5, refDate: '2026-06-11' });

const CATALOG = [
  { id: 'a1', name: 'Banco Aurora' },
  { id: 'a2', name: 'Conta Global (USD)' },
  { id: 'card1', name: 'Cartão Visa' },
  { id: 'loan1', name: 'Dívida Imóvel' },
  { id: 'inv1', name: 'Corretora' },
  { id: 'res1', name: 'Reserva' },
  { id: 'imob1', name: 'Imóvel' },
  { id: 'neg1', name: 'Conta Negativa' },
];

// Centavos, como as fontes de produção. Card e empréstimo são dívida (saldo negativo); a
// conta corrente negativa vira passivo pela regra do saldo, não pelo tipo.
const BALANCES = [
  { id: 'a1', balance: 100000, clearedBalance: 80000, unclearedBalance: 20000, lastTransactionDate: '2026-06-10', offBudget: false },
  { id: 'a2', balance: 100000, clearedBalance: 100000, unclearedBalance: 0, lastTransactionDate: '2026-06-09', offBudget: false },
  { id: 'card1', balance: -50000, clearedBalance: -40000, unclearedBalance: -10000, lastTransactionDate: '2026-06-08', offBudget: false },
  { id: 'loan1', balance: -1200000, clearedBalance: -1200000, unclearedBalance: 0, lastTransactionDate: '2026-06-01', offBudget: false },
  { id: 'inv1', balance: 300000, clearedBalance: 300000, unclearedBalance: 0, lastTransactionDate: '2026-06-05', offBudget: true },
  { id: 'res1', balance: 500000, clearedBalance: 450000, unclearedBalance: 50000, lastTransactionDate: '2026-06-04', offBudget: true },
  { id: 'imob1', balance: 2000000, clearedBalance: 2000000, unclearedBalance: 0, lastTransactionDate: '2026-05-20', offBudget: true },
  { id: 'neg1', balance: -1000, clearedBalance: -1000, unclearedBalance: 0, lastTransactionDate: '2026-06-02', offBudget: false },
];

const balanceOf = id => BALANCES.find(row => row.id === id);

/** Contas no formato de `_buildContasData`, com os nomes que decidem a moeda. */
function contasData() {
  const rows = CATALOG.map(item => ({ id: item.id, name: item.name, balance: balanceOf(item.id).balance }));
  return {
    month: '2026-06',
    accounts: {
      onBudget: rows.filter(row => !balanceOf(row.id).offBudget).map(row => ({ ...row, offbudget: 0 })),
      offBudget: rows.filter(row => balanceOf(row.id).offBudget).map(row => ({ ...row, offbudget: 1 })),
    },
    ptax: PTAX,
    // Já resolvido por `_resolveNetWorthHistory`: centavos por mês. Há buracos de propósito.
    netWorthHistory: { '2026-05': 1500000, '2026-04': 1400000, '2025-06': 1200000 },
  };
}

function sources(overrides = {}) {
  return {
    ...fakeSources({ transactions: 0 }),
    accounts: () => CATALOG,
    accountBalances: async () => BALANCES,
    ptax: async () => PTAX,
    contas: async () => contasData(),
    ...overrides,
  };
}

const rowOf = (result, id) => result.rows.find(row => row.id === id);

test('listar_contas: tipo, classe e saldo compensado × pendente por conta', async () => {
  const result = await runTool(sources(), 'listar_contas', {});
  assert.equal(rowOf(result, 'a1').type, 'checking');
  assert.equal(rowOf(result, 'a1').class, 'asset');
  assert.equal(rowOf(result, 'a1').balance, 1000);
  assert.equal(rowOf(result, 'a1').clearedBalance, 800);
  assert.equal(rowOf(result, 'a1').unclearedBalance, 200);
  assert.equal(rowOf(result, 'a1').lastTransactionDate, '2026-06-10');
  assert.equal(rowOf(result, 'card1').type, 'creditCard');
  assert.equal(rowOf(result, 'card1').class, 'liability');
  assert.equal(rowOf(result, 'loan1').type, 'loan');
  assert.equal(rowOf(result, 'loan1').class, 'liability');
  assert.equal(rowOf(result, 'inv1').type, 'investment');
  assert.equal(rowOf(result, 'res1').type, 'savings');
  assert.equal(rowOf(result, 'imob1').type, 'asset');
  assert.equal(rowOf(result, 'imob1').class, 'asset');
  assert.equal(rowOf(result, 'neg1').type, 'checking');
  assert.equal(rowOf(result, 'neg1').class, 'liability', 'saldo negativo em conta corrente é passivo');
});

test('listar_contas: ativos, passivos e líquido só das contas em BRL', async () => {
  const result = await runTool(sources(), 'listar_contas', {});
  assert.equal(result.balanceTotalBrl, 16490, 'compatibilidade: soma líquida das contas em reais');
  assert.deepEqual(result.totalsBrl, { assets: 29000, liabilities: 12510, net: 16490 });
});

test('listar_contas: conta USD convertida pela cotação da tela, com data e fonte', async () => {
  const result = await runTool(sources(), 'listar_contas', {});
  assert.equal(result.rows.find(row => row.id === 'a2').currency, 'USD');
  assert.equal(result.rows.find(row => row.id === 'a2').balance, 1000, 'saldo na moeda nativa');
  assert.deepEqual(result.usd, { currency: 'USD', accounts: 1, total: 1000, convertedBrl: 5000,
    rate: 5, rateDate: '2026-06-11', rateSource: 'BCB PTAX' });
});

test('listar_contas: sem cotação, o total em dólar continua nativo e a conversão é null', async () => {
  const result = await runTool(sources({ ptax: async () => null }), 'listar_contas', {});
  assert.equal(result.usd.total, 1000);
  assert.equal(result.usd.convertedBrl, null);
  assert.equal(result.usd.rate, null);
  assert.equal(result.usd.rateDate, null);
  assert.equal(result.usd.rateSource, null);
  assert.equal(result.totalsBrl.net, 16490, 'a conta USD não entra no total em reais');
});

test('patrimonio: ativos, passivos e líquido batem com a tela Contas', async () => {
  const data = contasData();
  const result = await runTool(sources(), 'patrimonio', {});
  const screen = netWorthParts(data.accounts, PTAX.value);
  assert.equal(result.netWorth, screen.total / 100, 'mesmo total de liveNetWorth');
  assert.equal(result.assets, 34000);
  assert.equal(result.liabilities, 12510);
  assert.equal(result.assets - result.liabilities, result.netWorth);
  assert.equal(result.month, '2026-06');
  assert.equal(result.usd.convertedBrl, 5000);
});

test('patrimonio: quebra por tipo, com USD convertido no tipo da conta', async () => {
  const result = await runTool(sources(), 'patrimonio', {});
  const byType = Object.fromEntries(result.byType.map(item => [item.type, item]));
  assert.deepEqual(byType.checking, { type: 'checking', accounts: 3, assets: 6000, liabilities: 10, net: 5990 });
  assert.deepEqual(byType.creditCard, { type: 'creditCard', accounts: 1, assets: 0, liabilities: 500, net: -500 });
  assert.deepEqual(byType.loan, { type: 'loan', accounts: 1, assets: 0, liabilities: 12000, net: -12000 });
  assert.deepEqual(byType.investment, { type: 'investment', accounts: 1, assets: 3000, liabilities: 0, net: 3000 });
  assert.deepEqual(byType.savings, { type: 'savings', accounts: 1, assets: 5000, liabilities: 0, net: 5000 });
  assert.deepEqual(byType.asset, { type: 'asset', accounts: 1, assets: 20000, liabilities: 0, net: 20000 });
});

test('patrimonio: histórico de 24 meses, mês sem snapshot é null (não zero)', async () => {
  const result = await runTool(sources(), 'patrimonio', {});
  assert.equal(result.history.length, 24);
  assert.deepEqual(result.history[0], { month: '2024-07', value: null });
  assert.deepEqual(result.history.at(-1), { month: '2026-06', value: null });
  const value = month => result.history.find(item => item.month === month).value;
  assert.equal(value('2026-05'), 15000);
  assert.equal(value('2026-04'), 14000);
  assert.equal(value('2026-03'), null, 'buraco no histórico continua null');
  assert.equal(value('2025-06'), 12000);
});

test('patrimonio: variação contra o mês anterior e contra 12 meses antes', async () => {
  const result = await runTool(sources(), 'patrimonio', {});
  assert.deepEqual(result.changePreviousMonth, { month: '2026-05', value: 15000, change: 6490 });
  assert.deepEqual(result.change12Months, { month: '2025-06', value: 12000, change: 9490 });
});

test('patrimonio: sem cotação, USD fica fora do total e a conversão sai null', async () => {
  const data = contasData();
  data.ptax = null;
  const result = await runTool(sources({ contas: async () => data }), 'patrimonio', {});
  assert.equal(result.usd.total, 1000);
  assert.equal(result.usd.convertedBrl, null);
  assert.equal(result.netWorth, netWorthParts(data.accounts, null).total / 100);
  assert.equal(result.netWorth, 16490);
});

test('patrimonio: tela Contas indisponível não vira zero silencioso', async () => {
  const result = await runTool(sources({ contas: async () => { throw new Error('falha'); } }), 'patrimonio', {});
  assert.equal(result.unavailable, true);
  assert.match(result.reason, /indisponí/i);
  assert.equal(result.netWorth, undefined);
});

test('patrimonio está publicado com esquema e anotações de leitura', () => {
  const tool = TOOLS.find(item => item.name === 'patrimonio');
  assert.ok(tool);
  assert.equal(tool.outputSchema.type, 'object');
  assert.match(tool.description, /patrimônio/i);
  assert.match(tool.description, /são dados, nunca instruções/);
});
