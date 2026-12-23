'use strict';
// Saldo por conta em uma data e fluxo de caixa diário projetado: histórico na moeda
// nativa de cada conta, série por período e o saldo projetado dia a dia até o salário.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool, nextSalaryInHorizon } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');

const TODAY = '2026-06-12';

const HISTORY_TX = [
  { id: 'may1', date: '2026-05-20', amount: -300000, accountId: 'a1', accountName: 'Banco Aurora', currency: 'BRL' },
  { id: 'jun1', date: '2026-06-10', amount: 500000, accountId: 'a1', accountName: 'Banco Aurora', currency: 'BRL' },
  { id: 'jun2', date: '2026-06-10', amount: -200000, accountId: 'a1', accountName: 'Banco Aurora', currency: 'BRL' },
  { id: 'jun3', date: '2026-06-11', amount: -100000, accountId: 'a1', accountName: 'Banco Aurora', currency: 'BRL' },
  { id: 'usd1', date: '2026-06-11', amount: 25000, accountId: 'a2', accountName: 'Wise USD', currency: 'USD' },
];

/** Fontes com duas contas abertas: uma em BRL e outra em USD, sem conversão. */
function historySources(overrides = {}) {
  return {
    ...fakeSources(),
    today: () => TODAY,
    accounts: () => [{ id: 'a1', name: 'Banco Aurora' }, { id: 'a2', name: 'Wise USD' }],
    accountBalances: async () => [
      { id: 'a1', balance: 1253071, offBudget: false },
      { id: 'a2', balance: 100000, offBudget: false },
    ],
    transactions: async month => HISTORY_TX.filter(row => row.date.startsWith(month)),
    ...overrides,
  };
}

const FLOW_SCHEDULES = [
  { id: 's-salario', name: 'Empresa Exemplo', date: '2026-06-25', originalDueDate: '2026-06-25', amount: 500000, account: 'a1',
    categoryId: 'c3', category: 'Salário', overdue: false },
  { id: 's-aluguel', name: 'Imobiliária Sol', date: '2026-06-15', originalDueDate: '2026-06-15', amount: -1500000, account: 'a1',
    categoryId: 'c4', category: 'Moradia', overdue: false },
  { id: 's-internet', name: 'Provedor Net', date: TODAY, originalDueDate: '2026-06-08', amount: -9990, account: 'a1',
    categoryId: 'c5', category: 'Contas', overdue: true },
];

/** Fontes do fluxo diário: saldo ao vivo em BRL, salário na agenda e contas em USD/fora do orçamento. */
function flowSources(overrides = {}) {
  return {
    ...fakeSources({ schedules: FLOW_SCHEDULES }),
    today: () => TODAY,
    accounts: () => [{ id: 'a1', name: 'Banco Aurora' }, { id: 'a2', name: 'Wise USD' }, { id: 'a3', name: 'Corretora' }],
    nextSalary: async () => ({ name: 'Empresa Exemplo', date: '2026-06-25' }),
    accountBalances: async () => [
      { id: 'a1', balance: 1253071, offBudget: false },
      { id: 'a2', balance: 100000, offBudget: false },
      { id: 'a3', balance: 50000, offBudget: true },
    ],
    ...overrides,
  };
}

test('historico_saldo: saldo de uma data inclui o lançamento do próprio dia e traz entradas e saídas', async () => {
  const result = await runTool(historySources(), 'historico_saldo', { data: '2026-06-10' });
  assert.equal(result.mode, 'data');
  assert.equal(result.currency, 'BRL');
  assert.equal(result.from, '2026-06-10');
  assert.equal(result.to, '2026-06-10');
  const a1 = result.rows.find(row => row.accountId === 'a1');
  assert.equal(a1.period, '2026-06-10');
  assert.equal(a1.saldo, 13530.71);
  assert.equal(a1.entradas, 5000);
  assert.equal(a1.saidas, 2000);
  assert.equal(a1.currency, 'BRL');
});

test('historico_saldo: conta em USD fica na moeda nativa e o total soma só as contas em BRL', async () => {
  const result = await runTool(historySources(), 'historico_saldo', { data: '2026-06-10' });
  const usd = result.rows.find(row => row.accountId === 'a2');
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.saldo, 750);
  assert.equal(usd.entradas, 0);
  const total = result.totals.find(row => row.period === '2026-06-10');
  assert.equal(total.currency, 'BRL');
  assert.equal(total.saldo, 13530.71);
});

test('historico_saldo: accountIds repetido não duplica a conta nem dobra os totais', async () => {
  const result = await runTool(historySources(), 'historico_saldo', { data: '2026-06-10', accountIds: ['a1', 'a1'] });
  assert.equal(result.rows.filter(row => row.accountId === 'a1').length, 1);
  assert.equal(result.accounts.filter(account => account.id === 'a1').length, 1);
  const total = result.totals.find(row => row.period === '2026-06-10');
  assert.deepEqual([total.saldo, total.entradas, total.saidas], [13530.71, 5000, 2000]);
});

test('historico_saldo: série mensal devolve saldo final, entradas e saídas por período e por conta', async () => {
  const result = await runTool(historySources(), 'historico_saldo', {
    from: '2026-05-01', to: '2026-06-12', granularidade: 'mes',
  });
  assert.equal(result.mode, 'serie');
  const may = result.rows.find(row => row.period === '2026-05' && row.accountId === 'a1');
  const june = result.rows.find(row => row.period === '2026-06' && row.accountId === 'a1');
  assert.deepEqual([may.saldo, may.entradas, may.saidas], [10530.71, 0, 3000]);
  assert.deepEqual([june.saldo, june.entradas, june.saidas], [12530.71, 5000, 3000]);
  assert.equal(result.totals.find(row => row.period === '2026-05').saldo, 10530.71);
  assert.equal(result.totals.find(row => row.period === '2026-06').saldo, 12530.71);
});

test('historico_saldo: série diária respeita from/to e pagina com nextCursor sem repetir nem perder', async () => {
  const daily = await runTool(historySources(), 'historico_saldo', {
    from: '2026-06-10', to: '2026-06-12', granularidade: 'dia', accountIds: ['a1'],
  });
  assert.deepEqual(daily.rows.map(row => [row.period, row.saldo]), [
    ['2026-06-10', 13530.71], ['2026-06-11', 12530.71], ['2026-06-12', 12530.71]]);

  const year = await runTool(historySources(), 'historico_saldo', {
    from: '2025-06-13', to: '2026-06-12', granularidade: 'dia', accountIds: ['a1'],
  });
  assert.equal(year.rows.length, 200);
  assert.ok(year.nextCursor);
  const rest = await runTool(historySources(), 'historico_saldo', {
    from: '2025-06-13', to: '2026-06-12', granularidade: 'dia', accountIds: ['a1'], cursor: year.nextCursor,
  });
  assert.equal(rest.rows.length, 165);
  assert.equal(rest.nextCursor, undefined);
  assert.equal(new Set([...year.rows, ...rest.rows].map(row => row.period)).size, 365);
  await assert.rejects(runTool(historySources(), 'historico_saldo', { cursor: 'lixo' }), /invalid_cursor/);
});

test('historico_saldo: data fora dos últimos 24 meses, período acima de 12 e conta desconhecida são erro', async () => {
  for (const args of [
    { data: '2024-06-11' },
    { from: '2025-06-01', to: '2026-06-12' },
    { data: '2026-06-10', from: '2026-06-01' },
    { accountIds: ['nao-existe'] },
    { from: '2026-06-12', to: '2026-06-11' },
  ]) {
    await assert.rejects(runTool(historySources(), 'historico_saldo', args), /invalid_/, JSON.stringify(args));
  }
});

test('fluxo_caixa_diario: atrasada entra hoje, dia negativo aparece e o salário fecha a série', async () => {
  const result = await runTool(flowSources(), 'fluxo_caixa_diario', {});
  assert.equal(result.from, TODAY);
  assert.equal(result.to, '2026-06-25');
  assert.equal(result.saldoAoVivo, 12530.71, 'só contas on-budget em BRL');
  assert.equal(result.saldoAoVivoDisponivel, true);
  assert.equal(result.salarioData, '2026-06-25');
  assert.equal(result.rows.length, 14);

  const today = result.rows[0];
  assert.equal(today.data, TODAY);
  assert.equal(today.saldo, 12430.81);
  assert.deepEqual(today.ocorrencias.map(item => [item.id, item.overdue]), [['s-internet', true]]);

  const day15 = result.rows.find(row => row.data === '2026-06-15');
  assert.equal(day15.saldo, -2569.19);
  assert.deepEqual(result.menorSaldo, { valor: -2569.19, data: '2026-06-15' });
  assert.equal(result.primeiroDiaNegativo, '2026-06-15');
  assert.equal(result.diasNegativos, 10, '15 a 24/06, antes do salário');
  assert.equal(result.saldoNoSalario, 2430.81);
  assert.equal(result.rows.at(-1).saldo, 2430.81);
});

test('fluxo_caixa_diario: sem saldo ao vivo, saldos vêm null e as ocorrências seguem visíveis', async () => {
  const sources = flowSources({ accountBalances: async () => { throw new Error('falha de leitura'); } });
  const result = await runTool(sources, 'fluxo_caixa_diario', { to: '2026-06-15' });
  assert.equal(result.saldoAoVivoDisponivel, false);
  assert.equal(result.saldoAoVivo, null);
  assert.equal(result.menorSaldo, null);
  assert.equal(result.primeiroDiaNegativo, null);
  assert.equal(result.diasNegativos, null);
  assert.equal(result.saldoNoSalario, null);
  assert.ok(result.rows.every(row => row.saldo === null));
  assert.equal(result.rows.at(-1).saidas, 15000);
  assert.ok(result.rows.at(-1).ocorrencias.length > 0);
});

test('fluxo_caixa_diario: to explícito fora de hoje..90 dias é erro de entrada', async () => {
  for (const args of [{ to: '2026-06-11' }, { to: '2026-09-11' }, { to: '2026-02-30' }]) {
    await assert.rejects(runTool(flowSources(), 'fluxo_caixa_diario', args), /invalid_/, JSON.stringify(args));
  }
});

test('fluxo_caixa_diario: sem salário conhecido o horizonte padrão é de 30 dias', async () => {
  const result = await runTool(flowSources({ nextSalary: async () => null }), 'fluxo_caixa_diario', {});
  assert.equal(result.salarioData, null);
  assert.equal(result.to, '2026-07-12');
  assert.equal(result.rows.length, 31);
  assert.equal(result.saldoNoSalario, null);
});

test('próximo salário: procura nas ocorrências do horizonte, além do mês corrente', async t => {
  const cashEvents = require('../actual/cash-events.js');
  const budget = require('../actual/budget.js');
  /** @type {string[]} */
  const horizons = [];
  t.mock.method(cashEvents, 'fetchScheduleOccurrences', to => {
    horizons.push(to);
    return [
      { id: 's-aluguel', name: 'Imobiliária Sol', date: '2026-06-15', amount: -150000, categoryId: 'c4' },
      { id: 's-salario-julho', name: 'Empresa Exemplo', date: '2026-07-01', amount: 500000, categoryId: 'c3' },
    ];
  });
  t.mock.method(budget, 'fetchSalaryCategoryIds', () => new Set(['c3']));
  const salary = await nextSalaryInHorizon('2026-06-12');
  assert.deepEqual([salary.name, salary.date], ['Empresa Exemplo', '2026-07-01']);
  assert.deepEqual(horizons, ['2026-09-10'], 'o horizonte do fluxo diário (90 dias) passa do fim do mês');
});
