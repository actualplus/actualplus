'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validatePlan, summarizeSpending, compareSpending, listTransactions, summarizeResult } = require('../actual/pergunte.js');
const today = '2026-11-09';
const plan = { kind: 'expenses', from: '2026-08-01', to: today, categoryId: 'delivery' };
const categories = [{ id: 'delivery', name: 'Delivery' }];
const txn = (amount, extra = {}) => ({ amount, date: '2026-08-12', flowKind: 'despesa', currency: 'BRL', categoryId: 'delivery', categoryName: 'Delivery', ...extra });

test('aceita apenas consultas delimitadas e categorias existentes', () => {
  const normalized = validatePlan(plan, categories, today);
  assert.equal(normalized.kind, 'expenses');
  assert.deepEqual(normalized.categoryIds, ['delivery']);
  assert.equal(normalized.flow, 'despesa');
  assert.equal(normalized.groupBy, 'month');
  for (const bad of [
    { ...plan, kind: 'sql', sql: 'DELETE FROM transactions' },
    { ...plan, from: '2026-02-30' }, { ...plan, from: '2024-01-01' },
    { ...plan, to: '2027-01-01' }, { ...plan, categoryId: 'inventada' },
    { ...plan, from: '2026-12-01' }, { ...plan, sql: 'SELECT 1' },
  ]) assert.throws(() => validatePlan(bad, categories, today));
});

test('soma centavos e estornos, exclui transferências, USD e datas fora do recorte', () => {
  const result = summarizeSpending([
    txn(-35290), txn(1000), txn(-41840, { date: '2026-09-10' }),
    txn(-9999, { currency: 'USD' }), txn(-10000, { flowKind: 'transferencia' }),
    txn(-200, { date: '2026-11-10' }), txn(-500, { categoryId: 'other' }),
  ], plan);
  assert.equal(result.total, 76130);
  assert.equal(result.count, 3);
  assert.deepEqual(result.rows.map(row => row.amount), [34290, 41840, 0, 0]);
});

test('comparação inclui categorias que só existiam no mês anterior', () => {
  const result = compareSpending([
    txn(-10000, { date: '2026-10-02' }), txn(-15000, { date: '2026-11-02' }),
    txn(-8000, { date: '2026-10-03', categoryId: 'old', categoryName: 'Antiga' }),
  ], { from: '2026-11-01', to: today, categoryId: null });
  assert.deepEqual(result.rows.find(row => row.label === 'Delivery'), { label: 'Delivery', current: 15000, previous: 10000, amount: 5000 });
  assert.deepEqual(result.rows.find(row => row.label === 'Antiga'), { label: 'Antiga', current: 0, previous: 8000, amount: -8000 });
  assert.equal(result.previousTo, '2026-10-09');
});

test('consultas de estado atual recusam período histórico e categoria ignorada', () => {
  for (const kind of ['allowance', 'recurring', 'unsupported']) {
    assert.throws(() => validatePlan({ kind, from: '2026-10-01', to: '2026-10-31', categoryId: null }, categories, today));
    assert.throws(() => validatePlan({ kind, from: '2026-11-01', to: today, categoryId: 'delivery' }, categories, today));
  }
});

const catalogs = {
  categories: [{ id: 'mercado', name: 'Mercado' }, { id: 'delivery', name: 'Delivery' }],
  payees: [{ id: 'p1', name: 'Padaria' }, { id: 'p2', name: 'Posto' }],
  accounts: [{ id: 'a1', name: 'Conta B' }],
};
const rich = { kind: 'transactions', from: '2026-10-01', to: '2026-10-31', categoryIds: ['mercado'], payeeIds: ['p1'],
  accountIds: ['a1'], minAmount: 10.5, maxAmount: 200, text: 'pão', flow: 'despesa', sort: 'amount', order: 'desc', limit: 5 };

test('filtros ricos são validados contra os catálogos e normalizados', () => {
  const ok = validatePlan(rich, catalogs, today);
  assert.deepEqual([ok.categoryIds, ok.payeeIds, ok.accountIds, ok.minAmount, ok.maxAmount, ok.limit, ok.sort, ok.order],
    [['mercado'], ['p1'], ['a1'], 1050, 20000, 5, 'amount', 'desc']);
  assert.equal(ok.text, 'pão');
  for (const bad of [
    { ...rich, categoryIds: ['mercado', 'inventada'] }, { ...rich, payeeIds: ['p9'] }, { ...rich, accountIds: ['x'] },
    { ...rich, payeeIds: 'p1' }, { ...rich, limit: 51 }, { ...rich, limit: 0 }, { ...rich, text: 'x'.repeat(101) },
    { ...rich, flow: 'tudo' }, { ...rich, sort: 'sql' }, { ...rich, minAmount: -1 }, { ...rich, minAmount: 300 },
    { ...rich, groupBy: 'sql' }, { ...rich, categoryIds: Array(21).fill('mercado') }, { ...rich, extra: 1 },
    { ...rich, categoryId: 'mercado' },
  ]) assert.throws(() => validatePlan(bad, catalogs, today), /invalid_/, JSON.stringify(bad).slice(0, 80));
});

test('formato antigo com categoryId continua aceito e vira categoryIds', () => {
  const old = validatePlan({ kind: 'expenses', from: '2026-10-01', to: '2026-10-31', categoryId: 'mercado' }, catalogs, today);
  assert.deepEqual(old.categoryIds, ['mercado']);
  assert.deepEqual(validatePlan({ kind: 'expenses', from: '2026-10-01', to: '2026-10-31', categoryId: null }, catalogs, today).categoryIds, []);
});

test('clarify e unsupported trazem só texto curto e opções validadas', () => {
  const clarify = validatePlan({ kind: 'clarify', question: 'Qual mercado?', options: [
    { label: 'Mercado', question: 'Quanto gastei com Mercado em outubro?' }, { label: 'Padaria', question: 'Quanto gastei na Padaria em outubro?' }] }, catalogs, today);
  assert.equal(clarify.options.length, 2);
  assert.equal(validatePlan({ kind: 'unsupported', suggestion: 'Quanto gastei neste mês?' }, catalogs, today).suggestion, 'Quanto gastei neste mês?');
  for (const bad of [
    { kind: 'clarify', question: 'Qual?', options: [] },
    { kind: 'clarify', question: 'Qual?', options: Array(5).fill({ label: 'a', question: 'b' }) },
    { kind: 'clarify', question: 'Qual?', options: [{ label: 'a' }] },
    { kind: 'clarify', question: 'x'.repeat(201), options: [{ label: 'a', question: 'b' }] },
    { kind: 'clarify', question: 'Qual?', options: [{ label: 'a', question: 'b' }], payeeIds: ['p1'] },
  ]) assert.throws(() => validatePlan(bad, catalogs, today), /invalid_/);
});

const rows = [
  { date: '2026-10-03', amount: -5000, flowKind: 'despesa', currency: 'BRL', categoryId: 'mercado', categoryName: 'Mercado', payeeId: 'p1', payeeName: 'Padaria', accountId: 'a1', accountName: 'Conta B', notes: 'pão e leite' },
  { date: '2026-10-09', amount: -15000, flowKind: 'despesa', currency: 'BRL', categoryId: 'mercado', categoryName: 'Mercado', payeeId: 'p2', payeeName: 'Posto', accountId: 'a1', accountName: 'Conta B', notes: '' },
  { date: '2026-10-20', amount: -700, flowKind: 'despesa', currency: 'BRL', categoryId: 'delivery', categoryName: 'Delivery', payeeId: 'p1', payeeName: 'Padaria', accountId: 'a1', accountName: 'Conta B', notes: '' },
  { date: '2026-10-21', amount: 900000, flowKind: 'receita', currency: 'BRL', categoryId: 'sal', categoryName: 'Salário', payeeId: 'p9', payeeName: 'Empresa', accountId: 'a1', accountName: 'Conta B', notes: '' },
];
const tplan = over => validatePlan({ ...rich, minAmount: undefined, maxAmount: undefined, text: undefined, payeeIds: undefined, accountIds: undefined, categoryIds: undefined, ...over }, catalogs, today);

test('transactions ordena, limita e informa o total encontrado', () => {
  const result = listTransactions(rows, tplan({ limit: 1 }));
  assert.equal(result.count, 3);
  assert.equal(result.shown, 1);
  assert.equal(result.total, 20700);
  assert.deepEqual(result.rows.map(r => [r.date, r.payee, r.category, r.account, r.amount, r.notes]), [['2026-10-09', 'Posto', 'Mercado', 'Conta B', -15000, '']]);
  const byDate = listTransactions(rows, tplan({ sort: 'date', order: 'asc' }));
  assert.deepEqual(byDate.rows.map(r => r.date), ['2026-10-03', '2026-10-09', '2026-10-20']);
});

test('filtros de categoria, favorecido, conta, valor, texto e fluxo se combinam', () => {
  const pick = over => listTransactions(rows, tplan({ limit: 50, ...over })).rows.length;
  assert.equal(pick({ categoryIds: ['mercado'] }), 2);
  assert.equal(pick({ payeeIds: ['p1'] }), 2);
  assert.equal(pick({ payeeIds: ['p1'], categoryIds: ['delivery'] }), 1);
  assert.equal(pick({ minAmount: 100 }), 1);
  assert.equal(pick({ maxAmount: 50 }), 2);
  assert.equal(pick({ text: 'PÃO' }), 1);
  assert.equal(pick({ text: 'posto' }), 1);
  assert.equal(pick({ flow: 'receita' }), 1);
  assert.equal(pick({ flow: 'ambos' }), 4);
});

test('groupBy agrupa por favorecido, conta e categoria e ordena por valor', () => {
  const sum = summarizeSpending(rows, validatePlan({ kind: 'expenses', from: '2026-10-01', to: '2026-10-31', groupBy: 'payee' }, catalogs, today));
  assert.deepEqual(sum.rows, [{ label: 'Posto', amount: 15000 }, { label: 'Padaria', amount: 5700 }]);
  assert.equal(sum.total, 20700);
  const byCat = summarizeSpending(rows, validatePlan({ kind: 'expenses', from: '2026-10-01', to: '2026-10-31', groupBy: 'category', payeeIds: ['p1'] }, catalogs, today));
  assert.deepEqual(byCat.rows, [{ label: 'Mercado', amount: 5000 }, { label: 'Delivery', amount: 700 }]);
});

test('compare respeita filtros', () => {
  const result = compareSpending(rows, validatePlan({ kind: 'compare', from: '2026-10-01', to: '2026-10-31', payeeIds: ['p1'] }, catalogs, today));
  assert.deepEqual(result.rows.map(r => r.label).sort(), ['Delivery', 'Mercado']);
});

test('resumo do turno guarda total, contagem e as 5 maiores linhas', () => {
  const many = { rows: Array.from({ length: 8 }, (_, i) => ({ label: 'L' + i, amount: 100 - i })), total: 700, count: 8 };
  const summary = summarizeResult('expenses', many);
  assert.equal(summary.rows.length, 5);
  assert.deepEqual([summary.total, summary.count], [700, 8]);
  assert.equal(summarizeResult('transactions', { rows: [{ date: '2026-10-09', payee: 'Posto', amount: -15000 }], total: 15000, count: 1 }).rows[0].label, '2026-10-09 Posto');
});

test('pagamento de dívida classificado como despesa soma no gasto', () => {
  const result = summarizeSpending([
    txn(-45000, { transferAccount: 'Empréstimo Fictício' }),
    txn(-3000, { transferAccount: 'Reserva', flowKind: 'transferencia' }),
  ], plan);
  assert.equal(result.total, 45000);
  assert.equal(result.count, 1);
});
