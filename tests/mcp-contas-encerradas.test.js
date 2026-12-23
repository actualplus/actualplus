'use strict';
// Conta encerrada consultável por ID nas ferramentas de leitura, sem mudar o padrão,
// e `resumo_mes` sem o grupo de transferência nos totais.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createToolbox } = require('../daemon/pergunte-tools.js');
const { fetchClosedAccounts } = require('../actual/account-balances.js');
const { fakeSources } = require('./_mcp-fixture.js');

const CLOSED = { id: 'z1', name: 'Conta Antiga', offBudget: false, balance: 0,
  clearedBalance: 0, unclearedBalance: 0, lastTransactionDate: '2026-06-05' };
const tx = (id, date, amount, accountId, accountName) => ({ id, date, amount, accountId,
  accountName, payeeName: 'Padaria', payeeId: 'p2', categoryId: 'c1', categoryName: 'Mercado',
  notes: '', flowKind: 'despesa', transferAccount: null, offBudget: false });
const ROWS = [tx('o1', '2026-06-03', -1000, 'a1', 'Banco Aurora'),
  tx('z-gasto', '2026-06-05', -2500, 'z1', 'Conta Antiga'),
  tx('z-maio', '2026-05-05', -700, 'z1', 'Conta Antiga')];

function sources(overrides = {}) {
  return { ...fakeSources(),
    transactions: async month => ROWS.filter(row => row.date.startsWith(month)),
    closedAccounts: async () => [CLOSED], ...overrides };
}

const period = { from: '2026-06-01', to: '2026-06-12' };

test('listar_contas sem o parâmetro não lê nem mostra contas encerradas', async () => {
  const result = await runTool(sources({ closedAccounts: () => assert.fail('não deve ler') }),
    'listar_contas', {});
  assert.deepEqual(result.rows.map(row => row.id), ['a1']);
  assert.equal('closed' in result.rows[0], false);
});

test('listar_contas com encerradas marca closed e mantém os totais das abertas', async () => {
  const open = await runTool(sources(), 'listar_contas', {});
  const closed = { ...CLOSED, balance: 990 };
  const all = await runTool(sources({ closedAccounts: async () => [closed] }),
    'listar_contas', { incluirEncerradas: true });
  assert.deepEqual(all.rows.map(row => [row.id, row.closed, row.balance]),
    [['a1', false, 12530.71], ['z1', true, 9.9]]);
  assert.equal(all.total, 2);
  for (const key of ['balanceTotalBrl', 'balancesAvailable', 'totalsBrl', 'usd']) {
    assert.deepEqual(all[key], open[key], key);
  }
});

test('buscar_transacoes, agregar e comparar_periodos aceitam ID de conta encerrada', async () => {
  const args = { ...period, accountIds: ['z1'] };
  const list = await runTool(sources(), 'buscar_transacoes', args);
  assert.deepEqual(list.rows.map(row => row.id), ['z-gasto']);
  assert.equal((await runTool(sources(), 'agregar', args)).total, 25);
  const compared = await runTool(sources(), 'comparar_periodos', args);
  assert.deepEqual(compared.rows.map(row => [row.current, row.previous]), [[25, 7]]);
});

test('ID que não é de conta aberta nem encerrada continua recusado', async () => {
  const args = { ...period, accountIds: ['nao-existe'] };
  await assert.rejects(runTool(sources(), 'buscar_transacoes', args), /ID fora do catálogo/);
  await assert.rejects(runTool(sources(), 'historico_saldo', { accountIds: ['nao-existe'] }),
    /conta desconhecida/);
});

test('historico_saldo aceita ID de conta encerrada e reconstrói o saldo pelo livro', async () => {
  const result = await runTool(sources(), 'historico_saldo',
    { data: '2026-06-04', accountIds: ['z1'] });
  assert.deepEqual(result.rows.map(row => [row.accountId, row.saldo]), [['z1', 25]]);
  assert.equal(result.balancesAvailable, true);
});

test('historico_saldo sem accountIds segue só com as contas abertas', async () => {
  const result = await runTool(sources(), 'historico_saldo', { data: '2026-06-10' });
  assert.deepEqual(result.accounts.map(account => account.id), ['a1']);
});

test('Pergunte: a consulta por ID de conta encerrada passa pelos mesmos catálogos', async () => {
  const box = createToolbox({ catalogs: { categories: [], payees: [], accounts: [] },
    today: '2026-06-12', transactions: sources().transactions, recurring: null, allowance: null,
    sources: sources() });
  await box.handlers.agregar({ ...period, accountIds: ['z1'] });
  assert.equal(box.outputs.at(-1).display.total, 2500);
});

test('fetchClosedAccounts lê só as encerradas, com o saldo do livro', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, closed INTEGER,
      tombstone INTEGER);
    CREATE TABLE transactions (acct TEXT, amount INTEGER, date INTEGER, cleared INTEGER,
      tombstone INTEGER, isParent INTEGER);
    INSERT INTO accounts VALUES ('a1','Aberta',0,0,0), ('z1','Antiga',1,1,0),
      ('z2','Vazia',0,1,0), ('z3','Apagada',0,1,1);
    INSERT INTO transactions VALUES ('z1',500,20260105,1,0,0), ('z1',-200,20260106,0,0,0),
      ('a1',900,20260105,1,0,0);`);
  try {
    assert.deepEqual(fetchClosedAccounts({ today: '2026-06-12' }, db), [
      { id: 'z1', name: 'Antiga', offBudget: true, balance: 300, clearedBalance: 500,
        unclearedBalance: -200, lastTransactionDate: '2026-01-06' },
      { id: 'z2', name: 'Vazia', offBudget: false, balance: 0, clearedBalance: 0,
        unclearedBalance: 0, lastTransactionDate: null },
    ]);
  } finally { db.close(); }
});

/** Mês com um empréstimo recebido e uma parcela paga no grupo de transferência. */
function budgetWithLoan(month, budgetMode, loan) {
  const sign = budgetMode === 'envelope' ? -1 : 1;
  const xfer = loan ? { budgeted: 3000, spent: 80000, balance: 83000 }
    : { budgeted: 0, spent: 0, balance: 0 };
  return { month, budgetMode, totalBudgeted: sign * (100000 + xfer.budgeted),
    totalIncome: 500000, totalSpent: -90000 + xfer.spent, totalBalance: 10000 + xfer.balance,
    categoryGroups: [
      { name: 'Receitas', is_income: true, hidden: false,
        categories: [{ id: 'c-inc', name: 'Salário', hidden: false, received: 500000 }] },
      { name: 'Casa', is_income: false, hidden: false, categories: [{ id: 'c-exp',
        name: 'Aluguel', hidden: false, budgeted: 100000, spent: -90000, balance: 10000 }] },
      { name: 'Xfers', is_income: false, hidden: true,
        categories: [{ id: 'c-x', name: 'Empréstimo', hidden: false, ...xfer }] },
      { name: 'Xfers visíveis', is_income: false, hidden: false,
        categories: [{ id: 'c-v', name: 'Entre contas', hidden: false, budgeted: 0,
          spent: 0, balance: 0 }] },
    ] };
}

const totalsOf = async (mes, budgetMode, loan) => (await runTool(sources({
  budgetMonth: async month => budgetWithLoan(month, budgetMode, loan),
  monthActivity: async () => ({ income: 500000, spent: -90000,
    byCategory: new Map([['c-inc', 500000], ['c-exp', -90000]]) }),
}), 'resumo_mes', { mes })).totals;

for (const [mes, label] of [['2026-05', 'fechado'], ['2026-06', 'em andamento']]) {
  test(`resumo_mes de mês ${label}: grupo de transferência não altera os totais`, async () => {
    for (const mode of ['envelope', 'tracking']) {
      const budgeted = mode === 'envelope' ? -1000 : 1000;
      const expected = { budgeted, income: 5000, spent: -900, balance: 100 };
      assert.deepEqual(await totalsOf(mes, mode, true), expected, mode);
      assert.deepEqual(await totalsOf(mes, mode, false), expected, mode);
    }
  });
}

test('resumo_mes mantém as linhas do grupo de transferência', async () => {
  const result = await runTool(sources({
    budgetMonth: async month => budgetWithLoan(month, 'tracking', true),
  }), 'resumo_mes', { mes: '2026-05' });
  assert.ok(result.rows.some(row => row.group === 'Xfers visíveis'));
});

/** Entrada e saída sem contraparte no grupo de transferência de uma conta encerrada. */
const XFER_ROWS = [
  { ...tx('z-transfer-in', '2026-06-04', 500000, 'z1', 'Conta Antiga'),
    accountClosed: true, groupName: '🔄 Xfers', flowKind: 'fora', transferAccount: null },
  { ...tx('z-transfer-out', '2026-06-05', -300000, 'z1', 'Conta Antiga'),
    accountClosed: true, groupName: '🔄 Xfers', flowKind: 'fora', transferAccount: null },
];
const xferSources = (overrides = {}) => sources({
  transactions: async month => XFER_ROWS.filter(row => row.date.startsWith(month)), ...overrides });

test('conta encerrada no grupo de transferência: accountIds explícito usa o motivo transferencias nas três ferramentas', async () => {
  const args = { ...period, accountIds: ['z1'], flow: 'ambos' };
  const groups = [{ reason: 'transferencias', currency: 'BRL', count: 2, total: 2000 }];
  const list = await runTool(xferSources(), 'buscar_transacoes', args);
  assert.deepEqual([list.rows, list.total, list.count], [[], 0, 0]);
  assert.deepEqual(list.excludedMatches, { count: 2, groups });
  assert.match(list.message, /incluir=\[transferencias\]/);
  assert.ok(list.excludes.includes('transferencias'));
  const listed = await runTool(xferSources(), 'buscar_transacoes', { ...args, incluir: ['transferencias'] });
  assert.deepEqual(listed.rows.map(row => [row.id, row.amount]), [['z-transfer-out', -3000], ['z-transfer-in', 5000]]);
  assert.deepEqual([listed.total, listed.count, listed.excludedMatches], [2000, 2, undefined]);
  assert.ok(!listed.excludes.includes('transferencias'));

  const aggregate = await runTool(xferSources(), 'agregar', { ...args, groupBy: 'account' });
  assert.equal(aggregate.total, 0);
  assert.deepEqual(aggregate.excludedMatches, { count: 2, groups });
  const aggregated = await runTool(xferSources(), 'agregar',
    { ...args, groupBy: 'account', incluir: ['transferencias'] });
  assert.deepEqual(aggregated.rows, [{ label: 'Conta Antiga', amount: 2000 }]);
  assert.equal(aggregated.excludedMatches, undefined);

  const compared = await runTool(xferSources(), 'comparar_periodos', { ...args, groupBy: 'account' });
  assert.deepEqual(compared.rows, []);
  assert.deepEqual(compared.excludedMatches, { count: 2, groups });
  const comparison = await runTool(xferSources(), 'comparar_periodos',
    { ...args, groupBy: 'account', incluir: ['transferencias'] });
  assert.deepEqual(comparison.rows.map(row => [row.label, row.current, row.previous]), [['Conta Antiga', 2000, 0]]);
  assert.equal(comparison.excludedMatches, undefined);
});

test('mesma base sem accountIds continua igual, inclusive com incluir transferencias', async () => {
  for (const incluir of [undefined, ['transferencias']]) {
    const args = { ...period, flow: 'ambos', ...(incluir ? { incluir } : {}) };
    const list = await runTool(xferSources(), 'buscar_transacoes', args);
    assert.deepEqual([list.rows, list.total, list.count], [[], 0, 0]);
    assert.equal(list.excludedMatches, undefined);
    const aggregate = await runTool(xferSources(), 'agregar', { ...args, groupBy: 'account' });
    assert.deepEqual([aggregate.rows, aggregate.total], [[], 0]);
    assert.equal(aggregate.excludedMatches, undefined);
    const compared = await runTool(xferSources(), 'comparar_periodos', { ...args, groupBy: 'account' });
    assert.deepEqual([compared.rows, compared.excludedMatches], [[], undefined]);
  }
});

test('historico_saldo sem saldos vivos: encerradas mantêm o livro, abertas seguem indisponíveis', async () => {
  const down = sources({ accountBalances: async () => { throw new Error('falha sintética'); } });
  const closed = await runTool(down, 'historico_saldo', { data: '2026-06-04', accountIds: ['z1'] });
  assert.deepEqual(closed.rows.map(row => [row.accountId, row.saldo]), [['z1', 25]]);
  assert.equal(closed.balancesAvailable, true);

  const open = await runTool(down, 'historico_saldo', { data: '2026-06-04', accountIds: ['a1'] });
  assert.deepEqual(open.rows.map(row => [row.accountId, row.saldo]), [['a1', null]]);
  assert.equal(open.balancesAvailable, false);
  assert.deepEqual(open.totals.map(row => row.saldo), [null]);

  const both = await runTool(down, 'historico_saldo', { data: '2026-06-04', accountIds: ['a1', 'z1'] });
  assert.deepEqual(Object.fromEntries(both.rows.map(row => [row.accountId, row.saldo])), { a1: null, z1: 25 });
  assert.equal(both.balancesAvailable, false);
  assert.deepEqual(both.totals.map(row => row.saldo), [null]);
});
