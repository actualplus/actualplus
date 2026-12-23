'use strict';
require('./_setup');
const { memoryCoverage } = require('./_amazon-coverage-memory');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { operate } = require('../integrations/mercado-livre-store');
const { createProposalStore } = require('../integrations/mercado-livre-proposals');
const { createReconciler, syncSafely } = require('../integrations/mercado-livre-reconcile');
const { createAmazonPurchaseService } = require('../integrations/amazon-purchases');

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const ID = '702-1111111-2222222';
const ID2 = '702-3333333-4444444';

const confirmed = (cents, label = 'total') => ({ label, cents, currency: 'BRL', source: label, confidence: 'confirmed' });
function order(id, overrides = {}) {
  return { id, date: { iso: '2026-10-03', source: 's', confidence: 'confirmed' }, detailError: null,
    detail: { id, scope: 'order', products: [{ asin: 'B0CUPSTAN1', title: 'Copo térmico 1,2 L', confidence: 'confirmed' }],
      values: [confirmed(15990)], installments: { state: 'not_stated', entries: [] } }, ...overrides };
}
const debit = (id, date, cents, text = '') => ({ id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: -cents, text });
const coverage = (extra = {}) => ({ pagesRead: 1, pagesLimit: 3, detailsRead: 1, detailsLimit: 3, ordersFound: 1, stopReason: 'no_next_page',
  complete: true, period: null, ...extra });

/** Linha de proposta do Mercado Livre para o lançamento t1. */
const meliRow = orderId => ({ orderId, transactionId: 't1', slot: '0', suggested: true, orderTitle: 'x', description: 'x',
  orderDate: '2026-10-03', expectedCents: 15990, txDate: '2026-10-05', txAmountCents: 15990, txLabel: '', accountName: '' });

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-prop-'));
  operate(dir, true, 'AMAZON_STORAGE_ERROR', () => {});
  return createProposalStore(dir, 'AMAZON_STORAGE_ERROR');
}

function setup({ orders = [], transactions = [], others = [] } = {}) {
  const state = { orders, transactions, writes: [], queries: [], blocked: null, connected: true };
  const manager = { status: () => ({ connected: state.connected }),
    query: async opts => { state.queries.push(opts); if (state.blocked instanceof Error) throw state.blocked;
      return { orders: state.orders, coverage: coverage(state.blocked ? { stopReason: 'error', error: state.blocked } : {}) }; } };
  const actual = { listDebits: async () => state.transactions,
    applyDescriptions: async items => { state.writes.push(items); return { applied: items.map(item => item.id), skipped: [], dryRun: false }; } };
  const proposals = makeStore();
  const reconciler = createReconciler({ source: 'amazon', getService: () => createAmazonPurchaseService(() => manager, console.log, { coverage: memoryCoverage(), now: () => NOW }),
    proposals, actual, now: () => NOW, others });
  return { state, reconciler, proposals };
}

test('pedido confirmado com débito igual vira proposta com a descrição curta do produto', async () => {
  const { reconciler, state } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)] });
  assert.deepEqual(await reconciler.sync(), { status: 'ok', orders: 1, stoppedBy: undefined });
  const [proposal] = reconciler.list();
  assert.equal(proposal.orderId, ID);
  assert.equal(proposal.description, 'Copo térmico 1,2 L');
  assert.equal(proposal.status, 'unico');
  assert.deepEqual(state.queries.map(query => query.keepSession), [true]);
});

test('dado candidate não gera proposta e remove a proposta pendente antiga', async () => {
  const { reconciler, state } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  assert.equal(reconciler.list().length, 1);
  state.orders = [order(ID, { detail: { ...order(ID).detail, scope: 'page',
    values: [{ ...confirmed(15990), confidence: 'candidate' }] } })];
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('pedido sem detalhe lido nesta rodada mantém a proposta anterior', async () => {
  const { reconciler, state } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  state.orders = [order(ID, { detail: null })];
  await reconciler.sync();
  assert.equal(reconciler.list().length, 1);
});

test('parcelado: cada parcela é uma vaga própria', async () => {
  const o = order(ID);
  o.detail.installments = { state: 'explicit', entries: [{ count: 2, amountCents: 7995, currency: 'BRL', source: '2 x', confidence: 'confirmed' }] };
  const { reconciler } = setup({ orders: [o], transactions: [debit('p1', '2026-10-04', 7995), debit('p2', '2026-11-03', 7995)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots.map(s => [s.slot, s.installments, s.candidates[0].transactionId]), [['0.1', 2, 'p1'], ['0.2', 2, 'p2']]);
});

test('aplicar grava só o lançamento escolhido com a descrição curta e marca a proposta como aplicada', async () => {
  const { reconciler, state, proposals } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  const result = await reconciler.apply({ orderId: ID, transactionIds: ['t1'] });
  assert.deepEqual(result.applied, ['t1']);
  assert.deepEqual(state.writes, [[{ id: 't1', description: 'Copo térmico 1,2 L', expectedAmount: -15990, accountId: 'a1' }]]);
  assert.deepEqual(reconciler.list(), []);
  assert.ok(proposals.exclusions().applied.has('t1'));
});

const installmentOrder = () => {
  const o = order(ID);
  o.detail.installments = { state: 'explicit', entries: [{ count: 3, amountCents: 5330, currency: 'BRL', source: '3 x', confidence: 'confirmed' }] };
  return o;
};
const monthAfter = debit('u1', '2026-11-04', 5330, 'OUTRA COMPRA');

test('parcelado: aplicar o total conclui todas as vagas e nenhuma parcela reaparece nem entra no lote', async () => {
  const { reconciler, state } = setup({ orders: [installmentOrder()], transactions: [debit('t1', '2026-10-05', 15990), monthAfter] });
  await reconciler.sync();
  await reconciler.apply({ orderId: ID, transactionIds: ['t1'] });
  state.transactions = [debit('t1', '2026-10-05', 15990), monthAfter, debit('u2', '2026-12-04', 5330)];
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('parcelado: aplicar só a 1ª parcela mantém as demais vagas', async () => {
  const { reconciler } = setup({ orders: [installmentOrder()],
    transactions: [debit('p1', '2026-10-04', 5330), monthAfter] });
  await reconciler.sync();
  await reconciler.apply({ orderId: ID, transactionIds: ['p1'] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots.map(s => [s.slot, s.candidates[0].transactionId]), [['0.2', 'u1']]);
});

test('aplicar com lançamento fora da proposta ou pedido inexistente usa códigos da Amazon', async () => {
  const { reconciler, state } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  await assert.rejects(reconciler.apply({ orderId: ID, transactionIds: ['outro'] }), { message: 'AMAZON_REQUEST_INVALID' });
  await assert.rejects(reconciler.apply({ orderId: 'nao-existe', transactionIds: ['t1'] }), { message: 'AMAZON_PROPOSAL_NOT_FOUND' });
  assert.deepEqual(state.writes, []);
});

test('descartar tira a proposta da lista e não a recria na sincronização seguinte', async () => {
  const { reconciler } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  assert.deepEqual(await reconciler.dismiss({ orderId: ID }), { dismissed: 1 });
  assert.deepEqual(reconciler.list(), []);
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
  await assert.rejects(reconciler.dismiss({ orderId: ID }), { message: 'AMAZON_PROPOSAL_NOT_FOUND' });
});

test('duplicidade entre fontes: lançamento já aplicado ao Mercado Livre não vira proposta da Amazon', async () => {
  const meli = makeStore();
  meli.save([{ orderId: '9001', rows: [meliRow('9001')] }]);
  meli.markApplied('9001', [{ transactionId: 't1', slot: '0' }]);
  const { reconciler } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)], others: [meli] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('duplicidade entre fontes: o inverso vale, e aplicar na Amazon descarta a sugestão pendente do outro', async () => {
  const meli = makeStore();
  meli.save([{ orderId: '9001', rows: [meliRow('9001')] }]);
  const amazon = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)], others: [meli] });
  await amazon.reconciler.sync();
  await amazon.reconciler.apply({ orderId: ID, transactionIds: ['t1'] });
  assert.deepEqual(meli.pending(), []);
  assert.ok(amazon.proposals.exclusions().applied.has('t1'));
});

test('duplicidade entre fontes: aplicar na Amazon recusa lançamento já aplicado no outro store', async () => {
  const meli = makeStore();
  const { reconciler, state } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)], others: [meli] });
  await reconciler.sync();
  meli.save([{ orderId: '9001', rows: [meliRow('9001')] }]);
  meli.markApplied('9001', [{ transactionId: 't1', slot: '0' }]);
  await assert.rejects(reconciler.apply({ orderId: ID, transactionIds: ['t1'] }), { message: 'AMAZON_TRANSACTION_ALREADY_APPLIED' });
  assert.deepEqual(state.writes, []);
});

test('sugestão pendente da outra fonte para o mesmo lançamento tira a pré-seleção (disputado)', async () => {
  const meli = makeStore();
  meli.save([{ orderId: '9001', rows: [meliRow('9001')] }]);
  const { reconciler } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)], others: [meli] });
  await reconciler.sync();
  assert.equal(reconciler.list()[0].slots[0].candidates[0].suggested, false);
});

test('disputa entre fontes: nenhum dos dois lados fica pré-selecionado nem elegível ao lote', async () => {
  const meli = makeStore();
  meli.save([{ orderId: '9001', rows: [meliRow('9001')] }]);
  const { reconciler } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)], others: [meli] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual([proposal.status, proposal.batchEligible, proposal.slots[0].candidates[0].contested], ['ambiguo', false, true]);
});

test('disputa entre fontes continua na sincronização seguinte: segue ambíguo e fora do lote', async () => {
  const meli = makeStore();
  meli.save([{ orderId: '9001', rows: [meliRow('9001')] }]);
  const { reconciler } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)], others: [meli] });
  await reconciler.sync();
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.status, 'ambiguo');
  assert.equal(proposal.slots[0].candidates[0].suggested, false);
});

test('proposta descartada do outro store não conta como disputa', async () => {
  const meli = makeStore();
  meli.save([{ orderId: '9001', rows: [meliRow('9001')] }]);
  meli.dismiss('9001');
  const { reconciler } = setup({ orders: [order(ID)], transactions: [debit('t1', '2026-10-05', 15990)], others: [meli] });
  await reconciler.sync();
  assert.equal(reconciler.list()[0].status, 'unico');
});

test('serviço da Amazon: pedido sem detalhe provado é inelegível; bloqueio no detalhe vira stoppedBy', async () => {
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [order(ID), order(ID2, { detail: { ...order(ID2).detail, scope: 'page' } })],
    coverage: coverage({ stopReason: 'error', error: 'AMAZON_RATE_LIMITED' }) }) };
  const result = await createAmazonPurchaseService(() => manager, console.log, { coverage: memoryCoverage(), now: () => NOW }).listPurchases();
  assert.deepEqual(result.purchases.map(p => p.id), [ID]);
  assert.deepEqual(result.ineligibleIds, [ID2]);
  assert.equal(result.stoppedBy, 'AMAZON_RATE_LIMITED');
});

test('serviço da Amazon: falha transitória na lista devolve stoppedBy para a coleta não ser dada como concluída', async () => {
  const manager = { status: () => ({ connected: true }), query: async () => ({ orders: [order(ID)],
    coverage: coverage({ stopReason: 'error', error: 'AMAZON_NETWORK_ERROR', complete: false }) }) };
  assert.equal((await createAmazonPurchaseService(() => manager, console.log, { coverage: memoryCoverage(), now: () => NOW }).listPurchases()).stoppedBy, 'AMAZON_NETWORK_ERROR');
});

test('serviço da Amazon: falha transitória num detalhe devolve stoppedBy, mesmo com a lista completa', async () => {
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [order(ID), order(ID2, { detail: null, detailError: 'AMAZON_NETWORK_ERROR' })],
    coverage: coverage({ complete: false }) }) };
  const result = await createAmazonPurchaseService(() => manager, console.log, { coverage: memoryCoverage(), now: () => NOW }).listPurchases();
  assert.equal(result.stoppedBy, 'AMAZON_NETWORK_ERROR');
  assert.deepEqual(result.purchases.map(p => p.id), [ID]);
});

test('sincronização com falha transitória informa o código em stoppedBy', async () => {
  const { reconciler } = setup({ orders: [order(ID, { detail: null, detailError: 'AMAZON_TIMEOUT' })] });
  assert.equal((await reconciler.sync()).stoppedBy, 'AMAZON_TIMEOUT');
});

test('falha da Amazon devolve só o código com o prefixo da fonte', async () => {
  const sync = code => ({ prefix: 'AMAZON', sync: async () => { throw new Error(code); } });
  assert.deepEqual(await syncSafely(sync('AMAZON_SESSION_INVALID')), { status: 'failed', code: 'AMAZON_SESSION_INVALID' });
  assert.deepEqual(await syncSafely(sync('boom cookie=SECRET')), { status: 'failed', code: 'AMAZON_INTERNAL_ERROR' });
});

test('sem conexão ativa não consulta nada', async () => {
  const { reconciler, state } = setup();
  state.connected = false;
  assert.deepEqual(await reconciler.sync(), { status: 'skipped' });
  assert.deepEqual(state.queries, []);
});
