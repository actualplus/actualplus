'use strict';
// Dado desconhecido nunca vira zero no conector MCP: leitura impossível é erro com código, e
// saldo ou valor ausente sai null ou como total parcial declarado.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { handleMessage } = require('../daemon/mcp-server.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createToolbox } = require('../daemon/pergunte-tools.js');
const config = require('../config/config.js');
const { loadActualAPI } = require('../actual/sdk.js');
const { fakeSources } = require('./_mcp-fixture.js');

const call = async (sources, name, args = {}) => (await handleMessage(
  { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  { sources })).result;

/** A leitura real do orçamento no escopo somente leitura, com o orçamento fechado. */
const semOrcamento = () => loadActualAPI();

/** O erro vale para o cliente oficial: `structuredContent` cabe no esquema de saída. */
function assertErro(result, name, code) {
  assert.equal(result.isError, true, name);
  assert.ok(result.content[0].text.startsWith(`${code}: `), result.content[0].text);
  assert.deepEqual(result.structuredContent, { currency: 'BRL', error: { code } });
  const { required } = TOOLS.find(tool => tool.name === name).outputSchema;
  for (const key of required) assert.ok(key in result.structuredContent, `${name}: ${key}`);
}

test('resumo_mes sem orçamento aberto responde erro budget_not_open, nunca zero', async () => {
  const result = await call({ ...fakeSources(), budgetMonth: semOrcamento }, 'resumo_mes');
  assertErro(result, 'resumo_mes', 'budget_not_open');
});

test('orçamento fechado não se esconde atrás de falha de catálogo', async () => {
  const sources = { ...fakeSources(), accounts: semOrcamento, categories: semOrcamento };
  for (const name of ['buscar_transacoes', 'agregar', 'historico_saldo']) {
    assertErro(await call(sources, name), name, 'budget_not_open');
  }
});

test('outra leitura impossível responde unavailable, sem detalhe interno', async () => {
  const budgetMonth = async () => {
    throw Object.assign(new Error('/var/db segredo'), { code: 'READONLY_UNAVAILABLE' });
  };
  const result = await call({ ...fakeSources(), budgetMonth }, 'resumo_mes');
  assertErro(result, 'resumo_mes', 'unavailable');
  assert.doesNotMatch(JSON.stringify(result), /segredo/);
});

test('falha ao ler lançamentos nas ferramentas agregadas mantém o código', async () => {
  const generica = async () => {
    throw Object.assign(new Error('/var/db segredo'), { code: 'READONLY_UNAVAILABLE' });
  };
  for (const name of ['agregar', 'comparar_periodos']) {
    for (const [transactions, code] of [[semOrcamento, 'budget_not_open'],
      [generica, 'unavailable']]) {
      const result = await call({ ...fakeSources(), transactions }, name);
      assertErro(result, name, code);
      assert.doesNotMatch(JSON.stringify(result), /segredo/);
    }
  }
});

test('dividas: saldo null sai com owed null; saldo zero continua zero', async () => {
  const cards = [{ accountId: 'n', name: 'n', balance: null },
    { accountId: 'z', name: 'z', balance: 0 }];
  const debts = async () => ({ accounts: {}, debts: { cards } });
  const result = await runTool({ ...fakeSources(), debts }, 'dividas', {});
  assert.deepEqual(result.rows.map(row => [row.balance, row.owed]), [[null, null], [0, 0]]);
});

// O papel `cartao` da configuração define o segundo tipo.
config.actualBudget.contas = [{ id: 'b', papel: 'cartao' }];

const contas = onBudget => ({ ...fakeSources(), contas: async () => ({ month: '2026-06',
  accounts: { onBudget, offBudget: [] }, ptax: { value: 5, refDate: '2026-06-11' },
  netWorthHistory: { '2026-05': 1000 } }) });

test('patrimonio: saldo desconhecido anula os totais que dependem dele e lista a conta', async () => {
  const result = await runTool(contas([{ id: 'a', name: 'Banco Aurora', balance: 5000 },
    { id: 'b', name: 'Cartão Exemplo', balance: null }]), 'patrimonio', {});
  assert.deepEqual([result.netWorth, result.assets, result.liabilities], [null, null, null]);
  assert.equal(result.balancesAvailable, false);
  assert.deepEqual(result.accountsWithoutBalance, [{ id: 'b', name: 'Cartão Exemplo' }]);
  assert.deepEqual(result.byType.map(row => [row.type, row.net]),
    [['checking', 50], ['creditCard', null]]);
  assert.deepEqual(result.changePreviousMonth, { month: '2026-05', value: 10, change: null });
});

test('patrimonio: conta em USD sem saldo anula o total nativo e o convertido', async () => {
  const result = await runTool(contas([{ id: 'u', name: 'Conta Exemplo USD' }]), 'patrimonio', {});
  assert.deepEqual([result.usd.total, result.usd.convertedBrl, result.netWorth], [null, null, null]);
});

const linha = extra => ({ date: '2026-06-05', payeeId: 'p2', payeeName: 'Padaria',
  accountId: 'a1', accountName: 'Banco Aurora', categoryId: 'c1', categoryName: 'Mercado',
  flowKind: 'despesa', ...extra });

const lancamentos = byMonth => ({ ...fakeSources(),
  transactions: async month => byMonth[month] ?? [] });

const SEM_VALOR = { '2026-06': [linha({ id: 'n', amount: null }), linha({ id: 'u' })] };
const JUNHO = { from: '2026-06-01', to: '2026-06-12' };

test('só lançamento sem valor: total null e declarado, nunca 0', async () => {
  for (const name of ['buscar_transacoes', 'agregar']) {
    const result = await runTool(lancamentos(SEM_VALOR), name, JUNHO);
    assert.deepEqual([result.total, result.count, result.partial, result.missingAmount],
      [null, 0, true, 2], name);
    assert.match(result.warning, /2 lançamento\(s\) sem valor/, name);
  }
});

test('agregar: grupo só com lançamento sem valor aparece com amount null', async () => {
  const sources = lancamentos({ '2026-06': [linha({ id: 'ok', amount: -1000 }),
    linha({ id: 'n', amount: null, categoryId: 'c2', categoryName: 'Lazer' })] });
  const result = await runTool(sources, 'agregar', { ...JUNHO, groupBy: 'category' });
  assert.deepEqual(result.rows, [{ label: 'Mercado', amount: 10 },
    { label: 'Lazer', amount: null, partial: true, missingAmount: 1 }]);
  assert.deepEqual([result.total, result.partial, result.missingAmount], [10, true, 1]);
});

test('comparar_periodos: lado sem nenhum valor conhecido sai null, e a diferença também',
  async () => {
    const sources = lancamentos({ '2026-06': [linha({ id: 'n', amount: null })],
      '2026-05': [linha({ id: 'ok', date: '2026-05-05', amount: -4000 })] });
    const result = await runTool(sources, 'comparar_periodos', JUNHO);
    assert.deepEqual(result.rows, [{ label: 'Mercado', current: null, previous: 40, amount: null,
      partial: true, missingAmount: 1 }]);
    assert.deepEqual([result.partial, result.missingAmount], [true, 1]);
  });

test('sem valor em USD: a moeda aparece em byCurrency com total null', async () => {
  const sources = lancamentos({ '2026-06': [linha({ id: 'ok', amount: -1000 }),
    linha({ id: 'n', amount: null, accountName: 'Conta Exemplo USD', accountId: 'a3' })] });
  const result = await runTool(sources, 'agregar', { ...JUNHO, incluir: ['usd'] });
  assert.deepEqual(result.byCurrency, [{ currency: 'BRL', total: 10, count: 1 },
    { currency: 'USD', total: null, count: 0, partial: true, missingAmount: 1 }]);
});

test('sem valor fora do filtro não é contado; filtro de valor não o descarta', async () => {
  const sources = lancamentos({ '2026-06': [linha({ id: 'fora', amount: null, offBudget: 1 }),
    linha({ id: 'receita', amount: null, flowKind: 'receita' }),
    linha({ id: 'n', amount: null })] });
  const result = await runTool(sources, 'buscar_transacoes',
    { ...JUNHO, flow: 'despesa', minAmount: 5 });
  assert.equal(result.missingAmount, 1);
});

test('o Pergunte não muda: lançamento sem valor segue fora do resultado', async () => {
  const toolbox = createToolbox({ catalogs: { categories: [], payees: [], accounts: [] },
    today: '2026-06-12', transactions: async () => SEM_VALOR['2026-06'],
    recurring: null, allowance: null });
  await toolbox.handlers.agregar(JUNHO);
  const { display } = toolbox.outputs.at(-1);
  assert.deepEqual([display.total, display.missingAmount], [0, undefined]);
});
