'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { operate } = require('../integrations/mercado-livre-store');
const { createProposalStore } = require('../integrations/mercado-livre-proposals');
const { createReconciler } = require('../integrations/mercado-livre-reconcile');
const { createAmazonPurchaseService } = require('../integrations/amazon-purchases');
const { memoryCoverage } = require('./_amazon-coverage-memory');

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const ID = '702-0000000-0000001';

const card = (titles = ['Copo térmico']) => ({ id: ID, date: { iso: '2026-10-03', source: 'x', confidence: 'confirmed' },
  titles, installmentHint: false, detail: null, detailError: null });
const transaction = (over = {}) => ({ date: '2026-10-03', section: 'Concluído', method: { kind: 'pix' },
  cents: -15990, refund: false, orderId: ID, merchant: 'AmazonBRRetail', ...over });
const debit = (id, date, cents) => ({ id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: -cents, text: '' });
const credit = (id, date, cents) => ({ id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: cents, text: '' });

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-tx-prop-'));
  operate(dir, true, 'AMAZON_STORAGE_ERROR', () => {});
  return createProposalStore(dir, 'AMAZON_STORAGE_ERROR');
}

function setup({ transactions, debits = [], credits = [], orders = [card()], coverage = memoryCoverage() }) {
  const state = { transactions, debits, credits, orders, queries: [], writes: [], debitSince: null };
  const manager = { status: () => ({ connected: true }), query: async opts => {
    state.queries.push(opts);
    return { orders: state.orders, transactions: state.transactions, coverage: {},
      transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' } };
  } };
  const actual = {
    listDebits: async since => { state.debitSince = since; return state.debits; },
    listCredits: async () => state.credits,
    applyDescriptions: async items => { state.writes.push(items); return { applied: items.map(item => item.id), skipped: [], dryRun: false }; },
  };
  const proposals = makeStore();
  const reconciler = createReconciler({ source: 'amazon', getService: () => createAmazonPurchaseService(() => manager, () => {}, { coverage, now: () => NOW }),
    proposals, actual, now: () => NOW });
  return { reconciler, state, proposals };
}

test('cobrança vira proposta com meio de pagamento e duas cobranças viram duas vagas', async () => {
  const { reconciler } = setup({
    transactions: [transaction({ cents: -10000, date: '2026-10-03', method: { kind: 'card', brand: 'Visa', last4: '1234' } }),
      transaction({ cents: -5990, date: '2026-10-04', method: { kind: 'pix' } })],
    debits: [debit('d1', '2026-10-04', 10000), debit('d2', '2026-10-05', 5990)],
  });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.orderId, ID);
  assert.deepEqual(proposal.slots.map(slot => [slot.slot, slot.expectedCents, slot.method, slot.candidates[0].transactionId]),
    [['0', 10000, { kind: 'card', brand: 'Visa', last4: '1234' }, 'd1'], ['1', 5990, { kind: 'pix' }, 'd2']]);
});

test('parcelamento do detalhe divide a cobrança única em vagas mensais', async () => {
  const installmentOrder = card(['Tênis de corrida']);
  installmentOrder.installmentHint = true;
  installmentOrder.detail = { scope: 'order', products: [], values: [{ label: 'total', cents: 15990, confidence: 'confirmed' }],
    installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, confidence: 'confirmed' }] }, date: null };
  const { reconciler } = setup({ orders: [installmentOrder], transactions: [transaction({ cents: -5330, date: '2026-10-03' })],
    debits: [debit('p1', '2026-10-04', 5330), debit('p2', '2026-11-04', 5330), debit('p3', '2026-12-02', 5330)] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list()[0].slots.map(slot => [slot.slot, slot.candidates[0].transactionId]),
    [['0.1', 'p1'], ['0.2', 'p2'], ['0.3', 'p3']]);
});

test('reembolso gera proposta própria e casa só com o crédito, nunca com a compra original', async () => {
  const refundDate = '2026-10-06';
  const { reconciler, state } = setup({
    transactions: [transaction({ method: { kind: 'pix' } }),
      transaction({ cents: 4499, refund: true, date: refundDate, method: { kind: 'pix' } })],
    debits: [debit('d1', '2026-10-04', 15990)],
    credits: [credit('c1', '2026-10-07', 4499), credit('fora', '2026-10-20', 4499)],
  });
  await reconciler.sync();
  const list = reconciler.list();
  const refund = list.find(item => item.orderId !== ID);
  assert.equal(refund.orderId, `${ID}#reembolso`);
  assert.equal(refund.refund, true);
  assert.equal(refund.description, 'Reembolso: Copo térmico');
  assert.deepEqual(refund.slots.map(slot => [slot.expectedCents, slot.method, slot.candidates.map(candidate => candidate.transactionId)]),
    [[4499, { kind: 'pix' }, ['c1']]]);
  assert.deepEqual(refund.slots[0].candidates[0].amountCents, 4499);

  await reconciler.apply({ orderId: refund.orderId, transactionIds: ['c1'] });
  assert.deepEqual(state.writes, [[{ id: 'c1', description: 'Reembolso: Copo térmico', expectedAmount: 4499, accountId: 'a1' }]]);
});

test('reembolso fora da janela de 5 dias não vira proposta', async () => {
  const { reconciler } = setup({ transactions: [transaction({ cents: 4499, refund: true, date: '2026-10-06' })],
    credits: [credit('c1', '2026-10-20', 4499)] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('sem listCredits no cliente atual, cobranças continuam funcionando', async () => {
  const state = { transactions: [transaction()], debits: [debit('d1', '2026-10-04', 15990)] };
  const manager = { status: () => ({ connected: true }), query: async () => ({ orders: [card()], transactions: state.transactions,
    coverage: {}, transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' } }) };
  const actual = { listDebits: async () => state.debits,
    applyDescriptions: async items => ({ applied: items.map(item => item.id), skipped: [], dryRun: false }) };
  const reconciler = createReconciler({ source: 'amazon', getService: () => createAmazonPurchaseService(() => manager, () => {}, { coverage: memoryCoverage(), now: () => NOW }),
    proposals: makeStore(), actual, now: () => NOW });
  await reconciler.sync();
  assert.equal(reconciler.list().length, 1);
});

test('cobrança nova, mais recente, não reabre a vaga concluída e propõe só a vaga nova', async () => {
  const { reconciler, state } = setup({ transactions: [transaction({ cents: -10000, date: '2026-10-03' })],
    debits: [debit('d1', '2026-10-04', 10000)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: ID, transactionIds: ['d1'] });
  state.transactions = [transaction({ cents: -5990, date: '2026-10-08' }), transaction({ cents: -10000, date: '2026-10-03' })];
  state.debits = [debit('d1', '2026-10-04', 10000), debit('d2', '2026-10-09', 5990)];
  await reconciler.sync();
  assert.deepEqual(reconciler.list().map(proposal => proposal.slots.map(slot => [slot.slot, slot.candidates.map(candidate => candidate.transactionId)])),
    [[['1', ['d2']]]]);
});

test('consulta ao Actual começa na cobrança mais antiga do pedido', async () => {
  const { reconciler, state } = setup({ transactions: [transaction({ cents: -5990, date: '2026-10-08' }),
    transaction({ cents: -10000, date: '2026-10-03' })], debits: [] });
  await reconciler.sync();
  assert.equal(state.debitSince, '2026-09-28');
});

test('cobrança já registrada mantém as vagas de parcelas pendentes', async () => {
  const installmentOrder = card(['Tênis de corrida']);
  installmentOrder.installmentHint = true;
  installmentOrder.detail = { scope: 'order', products: [], values: [{ label: 'total', cents: 15990, confidence: 'confirmed' }],
    installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, confidence: 'confirmed' }] }, date: null };
  const { reconciler, state } = setup({ orders: [installmentOrder], transactions: [transaction({ cents: -5330, date: '2026-10-03' })],
    debits: [debit('p1', '2026-10-04', 5330), debit('p2', '2026-11-04', 5330), debit('p3', '2026-12-02', 5330)] });
  await reconciler.sync();
  const before = reconciler.list()[0].slots.map(slot => [slot.slot, slot.candidates[0].transactionId]);
  state.orders = [{ ...installmentOrder, detail: null }];
  await reconciler.sync();
  assert.deepEqual(reconciler.list()[0].slots.map(slot => [slot.slot, slot.candidates[0].transactionId]), before);
});

test('compra parcelada já analisada continua propondo as vagas quando a cobrança sai das transações', async () => {
  const installmentOrder = card(['Tênis de corrida']);
  installmentOrder.installmentHint = true;
  installmentOrder.detail = { scope: 'order', products: [], values: [{ label: 'total', cents: 15990, confidence: 'confirmed' }],
    installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, confidence: 'confirmed' }] }, date: null };
  const { reconciler, state } = setup({ orders: [installmentOrder], transactions: [transaction({ cents: -5330, date: '2026-10-03' })],
    debits: [debit('p1', '2026-10-04', 5330)] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list()[0].slots.map(slot => [slot.slot, slot.candidates[0].transactionId]), [['0.1', 'p1']]);

  state.transactions = [];
  state.orders = [{ ...installmentOrder, detail: null }];
  state.debits = [debit('p1', '2026-10-04', 5330), debit('p2', '2026-11-04', 5330)];
  await reconciler.sync();
  assert.deepEqual(reconciler.list()[0].slots.map(slot => [slot.slot, slot.candidates[0].transactionId]),
    [['0.1', 'p1'], ['0.2', 'p2']]);
});

test('dois reembolsos iguais no mesmo dia geram duas vagas; aplicar um não conclui o outro', async () => {
  const refund = transaction({ cents: 4499, refund: true, date: '2026-10-06' });
  const { reconciler, state } = setup({ transactions: [refund, { ...refund }],
    credits: [credit('c1', '2026-10-07', 4499), credit('c2', '2026-10-07', 4499)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.orderId, `${ID}#reembolso`);
  assert.deepEqual(proposal.slots.map(slot => slot.slot), ['0', '1']);
  await reconciler.apply({ orderId: proposal.orderId, transactionIds: ['c1'] });
  state.credits = [credit('c1', '2026-10-07', 4499), credit('c2', '2026-10-07', 4499)];
  await reconciler.sync();
  assert.deepEqual(reconciler.list().map(item => item.slots.map(slot => [slot.slot, slot.candidates.map(c => c.transactionId)])),
    [[['1', ['c2']]]]);
});
