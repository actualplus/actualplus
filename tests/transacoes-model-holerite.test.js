'use strict';
// Linhas do holerite na lista de Transações: fora de todos os totais (dados fictícios).
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../web/transacoes-model.js');

const rows = [
  { id: 'in', date: '2026-09-05', amount: 100000, currency: 'BRL', accountName: 'Conta',
    description: 'Salário', flowKind: 'receita' },
  { id: 'out', date: '2026-09-06', amount: -25000, currency: 'BRL', accountName: 'Conta',
    description: 'Compra', flowKind: 'despesa', groupId: 'g1', payeeName: 'Loja' },
  // Conta REAL chamada Holerite não se mistura com as linhas do holerite.
  { id: 'real', date: '2026-09-06', amount: -1000, currency: 'BRL', accountName: 'Holerite',
    description: 'Real', flowKind: 'despesa' },
];
const line = (id, groupId, amount, extra = {}) => ({ id, date: '2026-09-05', amount, groupId,
  accountId: 'holerite:conta', accountName: 'Holerite', flowKind: 'holerite', readOnly: true,
  editable: false, offBudget: false, currency: 'BRL', rubric: '', labelKey: null, ...extra });
const json = { transactions: rows, payslipLines: [
  line('h1', 'holerite:despesas', -4000, { rubric: 'PLANO SAUDE' }),
  line('h2', 'holerite:despesas', -99999999, { labelKey: 'charges' }),
] };
const all = model.withPayslipLines(json);
const lines = all.filter(model.isPayslipLine);

test('as linhas entram na lista com descrição e grupo legíveis', () => {
  assert.equal(all.length, 5);
  assert.deepEqual(lines.map(l => [l.description, l.groupName]), [
    ['PLANO SAUDE', 'Despesas descontadas no holerite'],
    ['Juros e encargos do consignado', 'Despesas descontadas no holerite'],
  ]);
  assert.deepEqual(model.withPayslipLines({ transactions: rows }), rows);
});

test('resultado, maior despesa, grupos, favorecidos e acumulado iguais com e sem linhas', () => {
  const view = list => {
    const { totalIn, totalOut, net, excludedCount, largestExpense } = model.aggregate(list);
    return { totalIn, totalOut, net, excludedCount, largest: largestExpense?.id,
      groups: model.spendingByGroup(list), payees: model.topPayees(list),
      days: model.cumulativeByDay(list, 30) };
  };
  assert.deepEqual(view(all), view(rows));
});

test('total indisponível não conta as linhas como motivo', () => {
  const xfer = { id: 'x', date: '2026-09-05', amount: -1, accountName: 'Conta',
    flowKind: 'interna' };
  assert.equal(model.noTotalTip([xfer, ...lines]), model.noTotalTip([xfer]));
});

test('filtro de conta separa o holerite da conta real homônima', () => {
  const by = acct => all.filter(t => model.matchesTransaction(t,
    { ...model.FILTER_REST, q: '', acct })).map(t => t.id);
  assert.deepEqual(by(model.PAYSLIP_ACCOUNT), ['h1', 'h2']);
  assert.deepEqual(by('Holerite'), ['real']);
});

test('linhas aparecem no orçamento e em Saídas, somem fora do orçamento, filtram por grupo', () => {
  const shown = state => lines.filter(t => model.matchesTransaction(t,
    { ...model.FILTER_REST, q: '', ...state })).length;
  assert.equal(shown({ scope: 'on' }), 2);
  assert.equal(shown({ kind: 'out' }), 2);
  assert.equal(shown({ scope: 'off' }), 0);
  assert.equal(shown({ kind: 'xfer' }), 0);
  assert.equal(shown({ grupo: 'holerite:despesas' }), 2);
  assert.equal(model.validGroupParam('holerite:despesas', all), 'holerite:despesas');
});

test('reconciliar mantém o filtro da conta do holerite só quando há linhas', () => {
  const state = { ...model.FILTER_REST, q: '', acct: model.PAYSLIP_ACCOUNT };
  assert.equal(model.reconcileFilters(state, all).acct, model.PAYSLIP_ACCOUNT);
  assert.equal(model.reconcileFilters(state, rows).acct, '');
});
