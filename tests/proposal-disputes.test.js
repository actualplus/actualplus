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

const NOW = Date.parse('2026-10-10T12:00:00.000Z');
const purchase = (id, date, cents = 15990) => ({ id, date: `${date}T12:00:00.000-03:00`, titles: ['Produto'],
  payments: [{ index: 0, totalPaidCents: cents, installments: 1, installmentCents: cents }] });
const debit = (id, date, cents = 15990) => ({ id, accountId: 'a1', accountName: 'Conta', date, amount: -cents, text: '' });

function makeSource(source, errorCode, others = () => []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `disputa-${source}-`));
  operate(dir, true, errorCode, () => {});
  return { source, errorCode, store: createProposalStore(dir, errorCode), purchases: [], others };
}

/** Duas fontes com stores reais, um orçamento simulado e as gravações registradas. */
function world({ meli = [], amazon = [], transactions = [] } = {}) {
  const state = { transactions, writes: [] };
  const actual = { listDebits: async () => state.transactions,
    applyDescriptions: async items => { state.writes.push(items); return { applied: items.map(item => item.id), skipped: [], dryRun: false }; } };
  const a = makeSource('mercado-livre', 'MELI_STORAGE_ERROR');
  const b = makeSource('amazon', 'AMAZON_STORAGE_ERROR');
  const build = (own, other, purchases) => {
    own.purchases = purchases;
    const service = { status: () => ({ connected: true }), listPurchases: async () => ({ purchases: own.purchases, ineligibleIds: [] }) };
    return createReconciler({ source: own.source, getService: () => service, proposals: own.store, actual, now: () => NOW, others: [other.store] });
  };
  return { state, meli: build(a, b, meli), amazon: build(b, a, amazon), stores: { meli: a.store, amazon: b.store } };
}

// Pedido ML só encaixa t1 (3 a 8/10); pedido Amazon encaixa t1 e t2 (5 a 10/10): t1 é disputado.
const SCENARIO = { meli: [purchase('M1', '2026-10-03')], amazon: [purchase('A1', '2026-10-05')],
  transactions: [debit('t1', '2026-10-06'), debit('t2', '2026-10-09')] };
const suggestedIds = list => list.flatMap(order => order.slots.flatMap(slot => slot.candidates.filter(c => c.suggested).map(c => c.transactionId)));

for (const order of [['meli', 'amazon'], ['amazon', 'meli']]) {
  test(`disputa entre fontes resolve igual na ordem ${order.join('→')}`, async () => {
    const w = world(SCENARIO);
    for (const name of order) await w[name].sync();
    for (const name of ['meli', 'amazon']) {
      const [proposal] = w[name].list();
      assert.equal(proposal.status, 'ambiguo', name);
      assert.deepEqual(suggestedIds(w[name].list()), [], name);
      assert.equal(proposal.batchEligible, false, name);
    }
    await assert.rejects(w.meli.applyBatch({ orderId: 'M1', transactionIds: ['t1'] }), { message: 'MELI_PROPOSAL_CONFLICT' });
    assert.deepEqual(w.state.writes, []);
  });
}

test('sincronizar de novo, em qualquer ordem e quantas vezes, não muda o resultado', async () => {
  const w = world(SCENARIO);
  const snapshots = [];
  for (const name of ['meli', 'amazon', 'meli', 'amazon', 'amazon', 'meli']) {
    await w[name].sync();
    snapshots.push(JSON.stringify([w.meli.list(), w.amazon.list()]));
  }
  assert.equal(new Set(snapshots.slice(1)).size, 1);
  assert.equal(w.meli.list()[0].status, 'ambiguo');
});

test('singleton e vaga ambígua de pedidos do mesmo lote disputam o mesmo lançamento', async () => {
  const w = world({ meli: [purchase('M1', '2026-10-03'), purchase('M2', '2026-10-05')], transactions: SCENARIO.transactions });
  await w.meli.sync();
  assert.deepEqual(w.meli.list().map(order => order.status), ['ambiguo', 'ambiguo']);
});

test('flag suggested velha no banco não decide: a leitura reavalia', async () => {
  const w = world(SCENARIO);
  await w.meli.sync();
  assert.equal(w.meli.list()[0].status, 'unico');
  const rows = w.stores.meli.pending().map(row => ({ ...row, suggested: true }));
  w.stores.amazon.save([{ orderId: 'A1', rows: [
    { ...rows[0], orderId: 'A1', suggested: true }, { ...rows[0], orderId: 'A1', transactionId: 't2', suggested: false }] }]);
  assert.equal(w.meli.list()[0].status, 'ambiguo');
  assert.deepEqual(suggestedIds(w.meli.list()), []);
});

test('descartar o pedido concorrente devolve a sugestão sem nova sincronização', async () => {
  const w = world(SCENARIO);
  await w.meli.sync();
  await w.amazon.sync();
  assert.equal(w.meli.list()[0].status, 'ambiguo');
  await w.amazon.dismiss({ orderId: 'A1' });
  assert.equal(w.meli.list()[0].status, 'unico');
  assert.deepEqual(suggestedIds(w.meli.list()), ['t1']);
});

test('lote aplica pedido elegível e recusa ids diferentes da sugestão', async () => {
  const w = world({ meli: [purchase('M1', '2026-10-03')], transactions: SCENARIO.transactions });
  await w.meli.sync();
  await assert.rejects(w.meli.applyBatch({ orderId: 'M1', transactionIds: ['t2'] }), { message: 'MELI_PROPOSAL_CONFLICT' });
  assert.deepEqual(w.state.writes, []);
  const result = await w.meli.applyBatch({ orderId: 'M1', transactionIds: ['t1'] });
  assert.deepEqual(result.applied, ['t1']);
  await assert.rejects(w.meli.applyBatch({ orderId: 'M1', transactionIds: ['t1'] }), { message: 'MELI_PROPOSAL_NOT_FOUND' });
});

test('aplicação individual resolve a disputa e descarta a reivindicação da outra fonte', async () => {
  const w = world(SCENARIO);
  await w.meli.sync();
  await w.amazon.sync();
  const result = await w.meli.apply({ orderId: 'M1', transactionIds: ['t1'] });
  assert.deepEqual(result.applied, ['t1']);
  const [amazon] = w.amazon.list();
  assert.deepEqual(amazon.slots[0].candidates.map(c => c.transactionId), ['t2']);
  assert.equal(amazon.status, 'unico');
  await w.amazon.sync();
  assert.deepEqual(w.amazon.list()[0].slots[0].candidates.map(c => c.transactionId), ['t2']);
});

test('falha ao ler um store impede o lote', async () => {
  const w = world({ meli: [purchase('M1', '2026-10-03')], transactions: SCENARIO.transactions });
  await w.meli.sync();
  const failing = { ...w.stores.amazon, pending: () => { throw new Error('AMAZON_STORAGE_ERROR'); } };
  const service = { status: () => ({ connected: true }), listPurchases: async () => ({ purchases: [] }) };
  const reconciler = createReconciler({ source: 'mercado-livre', getService: () => service, proposals: w.stores.meli,
    actual: { listDebits: async () => [], applyDescriptions: async () => { throw new Error('não deveria gravar'); } },
    now: () => NOW, others: [failing] });
  await assert.rejects(reconciler.applyBatch({ orderId: 'M1', transactionIds: ['t1'] }), { message: 'AMAZON_STORAGE_ERROR' });
});

// ─── Endpoint HTTP do lote, com stores reais ─────────────────────────────────
const { createMercadoLivreHandler } = require('../daemon/mercado-livre-http');
const { createAmazonHandler } = require('../daemon/amazon-http');
const { tryAcquireSdk } = require('../daemon/sdk-gate');

function request(handler, prefix) {
  return async (method, suffix, body) => {
    const res = { status: null, body: null, setHeader() {}, writeHead() {}, end() {} };
    const helpers = { authed: () => true, json: (r, status, payload) => { r.status = status; r.body = payload; }, readJson: async () => body };
    await handler({ method, headers: {} }, res, new URL(`https://dash.example${prefix}${suffix}`), helpers);
    return res;
  };
}
const meliHttp = w => request(createMercadoLivreHandler(() => ({ status: () => ({ connected: true }) }), undefined, undefined, () => w.meli),
  '/api/integrations/mercado-livre');
const amazonHttp = w => request(createAmazonHandler(() => ({ status: () => ({ connected: true }) }), () => w.amazon),
  '/api/integrations/amazon');

test('POST apply-batch responde 409 com código próprio quando a disputa surge entre o GET e o POST', async () => {
  const w = world({ meli: SCENARIO.meli, transactions: SCENARIO.transactions });
  await w.meli.sync();
  assert.equal(w.meli.list()[0].status, 'unico');
  w.stores.amazon.save([{ orderId: 'A1', rows: ['t1', 't2'].map(id => ({ orderId: 'A1', transactionId: id, slot: '0', suggested: false,
    orderTitle: 'x', description: 'x', orderDate: '2026-10-05', expectedCents: 15990, txDate: '2026-10-06', txAmountCents: 15990,
    txLabel: '', accountName: '' })) }]);
  const res = await meliHttp(w)('POST', '/proposals/apply-batch', { orderId: 'M1', transactionIds: ['t1'] });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, { ok: false, error: 'MELI_PROPOSAL_CONFLICT' });
  assert.deepEqual(w.state.writes, []);
});

test('POST apply-batch na Amazon usa o código da Amazon e valida o corpo', async () => {
  const w = world({ amazon: [purchase('A1', '2026-10-05')], meli: [purchase('M1', '2026-10-03')], transactions: SCENARIO.transactions });
  await w.meli.sync();
  await w.amazon.sync();
  const post = amazonHttp(w);
  const conflict = await post('POST', '/proposals/apply-batch', { orderId: 'A1', transactionIds: ['t2'] });
  assert.deepEqual([conflict.status, conflict.body.error], [409, 'AMAZON_PROPOSAL_CONFLICT']);
  assert.equal((await post('POST', '/proposals/apply-batch', { orderId: 'A1' })).status, 400);
  assert.equal((await post('POST', '/proposals/apply-batch', { orderId: 'A1', transactionIds: ['t2'], mode: 'x' })).status, 400);
  assert.deepEqual(w.state.writes, []);
});

test('POST apply-batch elegível grava; com a trava do SDK ocupada responde sdk_busy sem validar nem gravar', async () => {
  const w = world({ meli: [purchase('M1', '2026-10-03')], transactions: SCENARIO.transactions });
  await w.meli.sync();
  const post = meliHttp(w);
  const release = tryAcquireSdk();
  try {
    const busy = await post('POST', '/proposals/apply-batch', { orderId: 'M1', transactionIds: ['t1'] });
    assert.deepEqual([busy.status, busy.body], [409, { ok: false, error: 'sdk_busy' }]);
  } finally { release(); }
  assert.deepEqual(w.state.writes, []);
  const ok = await post('POST', '/proposals/apply-batch', { orderId: 'M1', transactionIds: ['t1'] });
  assert.deepEqual([ok.status, ok.body.applied], [200, ['t1']]);
});

test('POST apply individual continua resolvendo uma disputa', async () => {
  const w = world(SCENARIO);
  await w.meli.sync();
  await w.amazon.sync();
  const res = await meliHttp(w)('POST', '/proposals/apply', { orderId: 'M1', transactionIds: ['t1'] });
  assert.deepEqual([res.status, res.body.applied], [200, ['t1']]);
});

test('parcelado: o mesmo lançamento nunca é pré-selecionado para duas parcelas do mesmo pedido', async () => {
  const installments = { id: 'M1', date: '2026-10-03T12:00:00.000-03:00', titles: ['Produto'],
    payments: [{ index: 0, totalPaidCents: 9000, installments: 2, installmentCents: 4500 }] };
  const w = world({ meli: [installments], transactions: [
    { ...debit('p1', '2026-10-20', 4500), installment: { number: 1, total: 2 } },
    { ...debit('p2', '2026-11-05', 4500), installment: { number: 2, total: 2 } }] });
  await w.meli.sync();
  const [proposal] = w.meli.list();
  assert.deepEqual(proposal.slots.map(slot => slot.candidates.map(c => c.transactionId)), [['p1'], ['p2']]);
  assert.equal(proposal.batchEligible, true);
  w.stores.meli.save([{ orderId: 'M1', rows: w.stores.meli.pending().map(row => ({ ...row, transactionId: 'p1' })) }]);
  assert.equal(w.meli.list()[0].batchEligible, false);
  assert.deepEqual(suggestedIds(w.meli.list()), []);
});

test('pedido que deixa de ser elegível libera o concorrente sem nova sincronização', async () => {
  const w = world(SCENARIO);
  await w.meli.sync();
  await w.amazon.sync();
  w.stores.amazon.discardOrders(['A1']);
  assert.equal(w.meli.list()[0].batchEligible, true);
  assert.deepEqual(w.amazon.list(), []);
});

test('proposta descartada pelo usuário não volta a disputar depois de nova sincronização', async () => {
  const w = world(SCENARIO);
  await w.amazon.sync();
  await w.amazon.dismiss({ orderId: 'A1' });
  await w.meli.sync();
  await w.amazon.sync();
  assert.deepEqual(w.amazon.list(), []);
  assert.equal(w.meli.list()[0].batchEligible, true);
});
