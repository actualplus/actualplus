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
const { createReconciler } = require('../integrations/mercado-livre-reconcile');
const { createAmazonPurchaseService, purchasesFromOrders } = require('../integrations/amazon-purchases');
const { parseOrderDetail } = require('../integrations/amazon-parse');
const real = require('./_amazon-detail-fixture');

const NOW = Date.parse('2026-11-10T12:00:00.000Z');
const coverage = { pagesRead: 1, pagesLimit: 3, detailsRead: 1, detailsLimit: 3, ordersFound: 1, stopReason: 'no_next_page',
  complete: true, period: null };
const debit = (id, date, cents) => ({ id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: -cents, text: '' });
const orderFrom = html => ({ id: real.DETAIL_ID, date: null, detail: parseOrderDetail(html, real.DETAIL_ID), detailError: null });

function reconcilerFor(order, transactions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-real-'));
  operate(dir, true, 'AMAZON_STORAGE_ERROR', () => {});
  const manager = { status: () => ({ connected: true }), query: async () => ({ orders: [order], coverage }) };
  const actual = { listDebits: async () => transactions, applyDescriptions: async () => ({ applied: [], skipped: [], dryRun: false }) };
  return createReconciler({ source: 'amazon', getService: () => createAmazonPurchaseService(() => manager, () => {}, { coverage: memoryCoverage(), now: () => NOW }),
    proposals: createProposalStore(dir, 'AMAZON_STORAGE_ERROR'), actual, now: () => NOW, others: [] });
}

test('detalhe real vira compra confirmada com data, total geral e produto', () => {
  const [purchase] = purchasesFromOrders([orderFrom(real.realDetailPage())]);
  assert.equal(purchase.date, '2026-11-04');
  assert.equal(purchase.payments[0].totalPaidCents, 9000);
  assert.deepEqual(purchase.titles, [real.DETAIL_TITLE]);
});

test('detalhe real casa com o débito de 90,00 na mesma data e não com o total antes da promoção', async () => {
  const reconciler = reconcilerFor(orderFrom(real.realDetailPage()),
    [debit('t90', '2026-11-04', 9000), debit('t100', '2026-11-04', 10000)]);
  assert.equal((await reconciler.sync()).status, 'ok');
  const proposals = reconciler.list();
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].orderId, real.DETAIL_ID);
  assert.equal(proposals[0].description, real.DETAIL_TITLE);
  assert.deepEqual(proposals[0].slots.flatMap(slot => slot.candidates.map(c => c.transactionId)), ['t90']);
});
