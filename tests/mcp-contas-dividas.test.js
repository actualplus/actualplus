'use strict';
// MCP: `incluir` (transferências, contas fora do orçamento e USD), aviso do que ficou de fora e
// a ferramenta `dividas`. Só leitura; as fontes são dados em memória no formato das telas.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TOOLS, excludesFor } = require('../daemon/mcp-tools.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources, CONTAS_DIVIDAS } = require('./_mcp-fixture.js');

const base = { notes: '', payeeName: 'Fulano', payeeId: 'p9', categoryId: null, categoryName: '', transferAccount: null, offBudget: 0 };
const ROWS = [
  { ...base, id: 'n1', date: '2026-06-02', amount: -10000, accountName: 'Banco Aurora', accountId: 'a1', flowKind: 'despesa', categoryId: 'c1', categoryName: 'Mercado' },
  { ...base, id: 'n2', date: '2026-06-03', amount: -2500, accountName: 'Banco Aurora', accountId: 'a1', flowKind: 'despesa', categoryId: 'c1', categoryName: 'Mercado' },
  { ...base, id: 'f1', date: '2026-06-04', amount: 500000, accountName: 'Previdência PREVIX', accountId: 'previx', flowKind: 'fora', offBudget: 1 },
  { ...base, id: 'f2', date: '2026-06-05', amount: -20000, accountName: 'Previdência PREVIX', accountId: 'previx', flowKind: 'fora', offBudget: 1 },
  { ...base, id: 't1', date: '2026-06-06', amount: -30000, accountName: 'Banco Aurora', accountId: 'a1', flowKind: 'interna',
    transferAccount: 'Conta Digital', transferAccountId: 'mp' },
  { ...base, id: 'u1', date: '2026-06-07', amount: -1500, accountName: 'Conta Global (USD)', accountId: 'usd1', flowKind: 'fora', currency: 'USD' },
  { ...base, id: 'u2', date: '2026-06-08', amount: -500, accountName: 'Conta Global (USD)', accountId: 'usd1', flowKind: 'fora', currency: 'USD' },
];

function sources() {
  const fake = fakeSources({ transactions: 0 });
  return { ...fake, accounts: () => [{ id: 'a1', name: 'Banco Aurora' }, { id: 'previx', name: 'Previdência PREVIX' },
    { id: 'usd1', name: 'Conta Global (USD)' }, { id: 'mp', name: 'Conta Digital' }],
  transactions: async month => (month === '2026-06' ? ROWS : []) };
}

const run = (name, args) => runTool(sources(), name, { from: '2026-06-01', to: '2026-06-12', ...args });

test('padrão: transferência, conta fora do orçamento e USD ficam fora, como antes', async () => {
  const result = await run('buscar_transacoes', { flow: 'ambos' });
  assert.deepEqual(result.rows.map(row => row.id).sort(), ['n1', 'n2']);
  assert.equal(result.total, -125);
  assert.deepEqual(result.excludes, ['transferencias', 'contas-fora-do-orcamento', 'contas-em-usd']);
  assert.equal(result.excludedMatches, undefined, 'sem filtro de conta e com resultado, não há aviso');
  assert.equal(result.byCurrency, undefined);
});

test('incluir fora-do-orcamento traz a conta da previdência e tira o item de excludes', async () => {
  const result = await run('buscar_transacoes', { flow: 'ambos', accountIds: ['previx'], incluir: ['fora-do-orcamento'] });
  assert.deepEqual(result.rows.map(row => row.id).sort(), ['f1', 'f2']);
  assert.equal(result.count, 2);
  assert.equal(result.total, 4800, 'receita 5000 e saída 200, soma líquida do fluxo');
  assert.deepEqual(result.excludes, ['transferencias', 'contas-em-usd']);
  assert.equal(result.excludedMatches, undefined);
});

test('filtro que só alcança conta excluída avisa, em vez de total 0 mudo', async () => {
  const result = await run('buscar_transacoes', { accountIds: ['previx'] });
  assert.equal(result.total, 0);
  assert.equal(result.count, 0);
  assert.equal(result.excludedMatches.count, 2);
  assert.deepEqual(result.excludedMatches.groups, [{ reason: 'fora-do-orcamento', currency: 'BRL', count: 2, total: 4800 }]);
  assert.match(result.message, /^Total zerado: 2 lançamento\(s\) do filtro ficaram de fora; use incluir=\[fora-do-orcamento\]$/);
  assert.deepEqual(result.excludes, ['transferencias', 'contas-fora-do-orcamento', 'contas-em-usd']);
});

test('agregar e comparar_periodos também avisam e aceitam incluir', async () => {
  const aggregate = await run('agregar', { accountIds: ['previx'], groupBy: 'account' });
  assert.equal(aggregate.total, 0);
  assert.equal(aggregate.excludedMatches.count, 2);
  const included = await run('agregar', { accountIds: ['previx'], groupBy: 'account', flow: 'ambos', incluir: ['fora-do-orcamento'] });
  assert.deepEqual(included.rows, [{ label: 'Previdência PREVIX', amount: 4800 }]);
  assert.equal(included.excludedMatches, undefined);
  const compare = await run('comparar_periodos', { accountIds: ['previx'], groupBy: 'account', incluir: ['fora-do-orcamento'], flow: 'ambos' });
  assert.deepEqual(compare.rows.map(row => [row.label, row.current, row.previous]), [['Previdência PREVIX', 4800, 0]]);
  const warned = await run('comparar_periodos', { accountIds: ['previx'], groupBy: 'account' });
  assert.equal(warned.excludedMatches.count, 2);
});

test('transferências: incluir traz a conta do outro lado do par em cada linha', async () => {
  const result = await run('buscar_transacoes', { incluir: ['transferencias'] });
  const transfer = result.rows.find(row => row.id === 't1');
  assert.equal(transfer.transferAccountId, 'mp');
  assert.equal(transfer.transferAccount, 'Conta Digital');
  assert.equal(transfer.amount, -300);
  assert.equal(result.rows.find(row => row.id === 'n1').transferAccountId, undefined);
  assert.equal(result.total, 425);
  assert.ok(!result.excludes.includes('transferencias'));
});

test('USD nunca soma com BRL: total e count em reais, byCurrency e currency por linha', async () => {
  const listed = await run('buscar_transacoes', { incluir: ['usd'] });
  assert.equal(listed.total, 125);
  assert.equal(listed.count, 2);
  assert.deepEqual(listed.byCurrency, [{ currency: 'BRL', total: 125, count: 2 }, { currency: 'USD', total: 20, count: 2 }]);
  assert.deepEqual(listed.rows.map(row => [row.id, row.currency]), [['n2', 'BRL'], ['n1', 'BRL'], ['u2', 'USD'], ['u1', 'USD']]);
  const aggregate = await run('agregar', { incluir: ['usd'], groupBy: 'account' });
  assert.equal(aggregate.total, 125);
  assert.deepEqual(aggregate.rows, [{ label: 'Banco Aurora', amount: 125, currency: 'BRL' }, { label: 'Conta Global (USD)', amount: 20, currency: 'USD' }]);
  const compare = await run('comparar_periodos', { incluir: ['usd'], groupBy: 'account' });
  assert.deepEqual(compare.rows.map(row => [row.label, row.currency, row.current]), [['Banco Aurora', 'BRL', 125], ['Conta Global (USD)', 'USD', 20]]);
  assert.deepEqual(compare.byCurrency.map(item => item.currency), ['BRL', 'USD']);
});

test('comparar_periodos com BRL e USD incluídos não vira "Total zerado" por haver fora do orçamento no filtro', async () => {
  const result = await run('comparar_periodos', { groupBy: 'account', incluir: ['usd'], text: 'Fulano' });
  assert.deepEqual(result.byCurrency.map(item => item.currency), ['BRL', 'USD'], 'há resultado nas duas moedas');
  assert.ok(result.rows.some(row => row.currency === 'BRL' && row.current > 0));
  assert.ok(result.rows.some(row => row.currency === 'USD' && row.current > 0));
  assert.equal(result.excludedMatches, undefined, 'resultado não vazio não pode recomendar incluir para o que ficou de fora');
  assert.equal(result.message, undefined);
});

test('conta USD isolada sem incluir: aviso por moeda, sem somar com reais', async () => {
  const result = await run('buscar_transacoes', { accountIds: ['usd1'] });
  assert.equal(result.count, 0);
  assert.deepEqual(result.excludedMatches.groups, [{ reason: 'usd', currency: 'USD', count: 2, total: -20 }]);
  assert.match(result.message, /incluir=\[usd\]/);
  const included = await run('buscar_transacoes', { accountIds: ['usd1'], incluir: ['usd'], flow: 'despesa' });
  assert.equal(included.total, 0, 'o total de topo é só em reais');
  assert.deepEqual(included.byCurrency, [{ currency: 'BRL', total: 0, count: 0 }, { currency: 'USD', total: 20, count: 2 }]);
  assert.equal(included.rows.length, 2);
});

test('incluir inválido é erro de entrada e excludesFor respeita cada item', async () => {
  await assert.rejects(run('buscar_transacoes', { incluir: ['tudo'] }), /invalid_arguments/);
  assert.deepEqual(excludesFor(['transferencias', 'fora-do-orcamento', 'usd']), []);
  assert.equal(TOOLS.find(tool => tool.name === 'dividas').annotations.readOnlyHint, true);
  for (const name of ['buscar_transacoes', 'agregar', 'comparar_periodos']) {
    assert.deepEqual(TOOLS.find(tool => tool.name === name).inputSchema.properties.incluir.items.enum, ['transferencias', 'fora-do-orcamento', 'usd']);
  }
});

test('dividas: empréstimo com contrato, saldo do holerite, desatualizada e sem contrato', async () => {
  const result = await runTool(sources(), 'dividas', {});
  const loan = result.rows.find(row => row.accountId === 'emp1');
  assert.equal(loan.kind, 'emprestimo');
  assert.equal(loan.balance, -45000);
  assert.equal(loan.owed, 45000);
  assert.deepEqual(loan.contractBalance.payslip, { month: '2026-05', date: '2026-05-29', informed: 44000, actual: 45000, difference: -1000 });
  assert.deepEqual(loan.contractBalance.statement, { date: '2026-05-01', balance: -44800, ledger: -45000, difference: -200 });
  assert.equal(loan.bankPayoff, 43000);
  assert.equal(loan.installment, 1200);
  assert.deepEqual(loan.rate, { rate: 0.021, period: 'mensal', index: 'INPC' });
  assert.equal(loan.remainingMonths, 48);
  assert.equal(loan.installmentsOverdue, 1);
  assert.equal(loan.stale, true);
  assert.equal(loan.lastUpdate, '2026-05-01');
  const plain = result.rows.find(row => row.accountId === 'emp2');
  assert.equal(plain.owed, 3000);
  assert.deepEqual(plain.contractBalance, { statement: null, payslip: null });
  assert.equal(plain.installment, null);
  assert.equal(plain.rate, null);
  assert.equal(plain.stale, false);
  assert.equal(plain.lastUpdate, null);
  assert.deepEqual(result.unlinked, [{ state: 'unlinked', institution: 'Banco Solto', balance: 10000, account: null }]);
  assert.equal(result.currency, 'BRL');
});

test('dividas: cartão com limite, fatura aberta e fechada, e cheque especial', async () => {
  const result = await runTool(sources(), 'dividas', {});
  const card = result.rows.find(row => row.kind === 'cartao');
  assert.deepEqual(card.limit, { total: 10000, used: 1500, available: 8500 });
  assert.deepEqual(card.openBill, { total: 300, from: '2026-06-10', to: '2026-07-10', due: '2026-07-20', toPay: 300, revolving: 0 });
  assert.deepEqual(card.closedBill, { total: 1200, paid: 200, remaining: 1000, dueDate: '2026-06-20', closingDate: '2026-06-10', minimumPayment: 120 });
  assert.deepEqual(card.revolving, { amount: 1000, dueDate: '2026-06-20' });
  assert.equal(card.stale, true);
  assert.equal(card.lastUpdate, '2026-06-01T08:00:00Z');
  const overdraft = result.rows.find(row => row.kind === 'cheque-especial');
  assert.deepEqual(overdraft.limit, { total: 2000, used: 0, available: 2000 });
  assert.equal(overdraft.stale, false);
  assert.equal(result.rows.filter(row => row.kind === 'cartao').length, 1, 'conta corrente não vira cartão');
});

test('dividas: pagina por cursor e não aceita argumento a mais', async () => {
  const first = await runTool(sources(), 'dividas', {});
  assert.equal(first.rows.length, 4);
  await assert.rejects(runTool(sources(), 'dividas', { limite: 1 }), /campo não permitido/);
  await assert.rejects(runTool(sources(), 'dividas', { cursor: 'x' }), /invalid_cursor/);
  assert.ok(CONTAS_DIVIDAS.debts.cards.length === 2);
});

test('dividas: cartão em USD mantém os valores na moeda nativa, sem rótulo BRL', async () => {
  const usdCard = { id: 'ccusd', name: 'Cartão Global (USD)', balance: -10000, isCreditCard: true,
    financialProfile: { kind: 'credit-card', currency: 'USD', sourceState: 'fresh', sourceUpdatedAt: null,
      creditCard: { totalLimit: 500000, availableLimit: 490000, usedLimit: 10000 }, overdraft: null },
    bills: { latest: null, openEstimate: { total: 10000, from: '2026-06-10', to: '2026-07-10', due: '2026-07-20', toPay: 10000, revolving: 0 } } };
  const data = { ...CONTAS_DIVIDAS, accounts: { onBudget: [...CONTAS_DIVIDAS.accounts.onBudget, usdCard], offBudget: [] } };
  const result = await runTool({ ...fakeSources({ transactions: 0 }), debts: async () => data }, 'dividas', {});
  const usd = result.rows.find(row => row.accountId === 'ccusd');
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.balance, -100);
  assert.equal(usd.limit.total, 5000);
  assert.equal(usd.openBill.total, 100);
  assert.equal(result.rows.find(row => row.accountId === 'cc1').currency, 'BRL');
});

test('agregar mensal: só lançamento fora do orçamento ainda avisa excludedMatches', async () => {
  const onlyExcluded = { ...fakeSources({ transactions: 0 }),
    transactions: async month => (month === '2026-06' ? [{ ...base, id: 'x1', date: '2026-06-05', amount: -8000, payeeName: 'Academia',
      accountName: 'Previdência PREVIX', accountId: 'previx', flowKind: 'fora', offBudget: 1 }] : []) };
  const result = await runTool(onlyExcluded, 'agregar', { from: '2026-06-01', to: '2026-06-12', text: 'academia' });
  assert.equal(result.count, 0);
  assert.equal(result.total, 0);
  assert.equal(result.rows.length, 1, 'o agrupamento mensal devolve o mês mesmo zerado');
  assert.equal(result.excludedMatches.count, 1);
  assert.deepEqual(result.excludedMatches.groups, [{ reason: 'fora-do-orcamento', currency: 'BRL', count: 1, total: -80 }]);
  assert.match(result.message, /^Total zerado: 1 lançamento\(s\) do filtro ficaram de fora; use incluir=\[fora-do-orcamento\]$/);
});

test('dividas: empréstimo sem extrato devolve taxa, custo anual e próxima correção das condições', async () => {
  const base = sources();
  const debts = await base.debts();
  const conditions = {
    terms: { tipo: 'indice-taxa', taxa: { valor: 0.02, periodo: 'mensal' }, indice: { chave: 'inpc', percentualCdi: null }, diaBase: 7, deflacao: false },
    annualCost: 0.2824, next: { date: '2026-07-07', from: '2026-06-07', estimate: 7450 },
  };
  const cards = debts.debts.cards.map(card => (card.accountId === 'emp2' ? { ...card, conditions } : card));
  const result = await runTool({ ...base, debts: async () => ({ ...debts, debts: { ...debts.debts, cards } }) }, 'dividas', {});
  const row = result.rows.find(r => r.accountId === 'emp2');
  assert.deepEqual(row.rate, { rate: 0.02, period: 'mensal', index: 'inpc', type: 'indice-taxa' });
  assert.equal(row.annualCost, 0.2824);
  assert.deepEqual(row.nextCorrection, { date: '2026-07-07', estimate: 74.5, estimated: true });
  assert.match(TOOLS.find(tool => tool.name === 'dividas').description, /nextCorrection/);
});

test('dividas: empréstimo com extrato mantém a taxa do contrato e não ganha próxima correção', async () => {
  const result = await runTool(sources(), 'dividas', {});
  const loan = result.rows.find(row => row.accountId === 'emp1');
  assert.deepEqual(loan.rate, { rate: 0.021, period: 'mensal', index: 'INPC' });
  assert.equal(loan.nextCorrection, null);
});
