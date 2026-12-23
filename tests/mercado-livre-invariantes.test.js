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
const DATE = '2026-10-03T21:15:00.000-03:00';

/** @param {number} paidCents @param {{id?: string, key?: string, couponCents?: number, transactionCents?: number}} [extra] */
function payment(paidCents, extra = {}) {
  const { id, key, ...rest } = extra;
  return { index: 0, key: key ?? (id ? `p${id}` : '0'), id: id ?? null, totalPaidCents: paidCents,
    installments: 1, installmentCents: paidCents, ...rest };
}
/** @param {string} id @param {Record<string, any>} [options] */
function purchase(id, options = {}) {
  const { paidCents = 1000, payments, titles = [`Item ${id}`], ...rest } = options;
  return { id, date: DATE, titles, payments: payments ?? [payment(paidCents)], ...rest };
}
function debit(id, cents, date = '2026-10-04') { return { id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: -cents, text: '' }; }

function setup({ purchases = [], transactions = [], stoppedBy = null, resumeFrom = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-inv-'));
  const state = { purchases, transactions, stoppedBy, resumeFrom, searches: [], writes: [], connected: true };
  const service = { status: () => ({ connected: state.connected }),
    listPurchases: async query => {
      state.searches.push(query.since);
      return { purchases: state.purchases, ineligibleIds: state.ineligibleIds ?? [], stoppedBy: state.stoppedBy,
        resumeFrom: state.resumeFrom ?? query.since };
    } };
  const actual = { listDebits: async () => state.transactions,
    applyDescriptions: async items => {
      state.writes.push(items);
      return { applied: items.map(item => item.id), skipped: [], dryRun: state.dryRun === true };
    } };
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  const reconciler = createReconciler({ getService: () => service, proposals, actual, now: () => NOW });
  return { state, reconciler, proposals, dir, service, actual };
}

test('lançamento disputado entre propostas fica sem pré-seleção e o apply revalida', async () => {
  const orders = [purchase('1', { paidCents: 1000 }), purchase('2', { paidCents: 1000 })];
  const { reconciler } = setup({ purchases: orders, transactions: [debit('t1', 1000), debit('t2', 1000)] });
  await reconciler.sync();
  const listed = reconciler.list();
  assert.deepEqual(listed.map(item => [item.orderId, item.status]), [['1', 'ambiguo'], ['2', 'ambiguo']]);
  assert.ok(listed.every(item => item.slots[0].candidates.every(candidate => candidate.suggested === false)));
  await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  const remaining = reconciler.list();
  assert.deepEqual(remaining.map(item => item.orderId), ['2']);
  assert.deepEqual(remaining[0].slots[0].candidates.map(candidate => [candidate.transactionId, candidate.suggested]), [['t2', true]]);
});

test('conclusão é monotônica e o apply repetido não escreve de novo', async () => {
  const order = purchase('1', { payments: [
    payment(1000, { id: '10' }), payment(2000, { id: '20' })] });
  const { reconciler, proposals, state } = setup({ purchases: [order],
    transactions: [debit('t1', 1000), debit('t2', 2000)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  const partial = new Set(proposals.exclusions().completed);
  await reconciler.apply({ orderId: '1', transactionIds: ['t2'] });
  const total = new Set(proposals.exclusions().completed);
  for (const slot of partial) assert.ok(total.has(slot), `conclusão perdida: ${slot}`);
  assert.deepEqual([...total].sort(), ['1:p10', '1:p20']);
  const writes = state.writes.length;
  const repeated = await reconciler.apply({ orderId: '1', transactionIds: ['t2'] });
  assert.deepEqual(repeated.applied, []);
  assert.equal(state.writes.length, writes);
  assert.deepEqual([...proposals.exclusions().completed].sort(), ['1:p10', '1:p20']);
});

test('valor esperado considera só a vaga aberta do pedido com dois pagamentos', async () => {
  const order = purchase('1', { payments: [payment(1000, { id: '10' }), payment(2000, { id: '20' })] });
  const { reconciler, state } = setup({ purchases: [order],
    transactions: [debit('t1', 1000), debit('t2', 2000), debit('t3', 3000)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  state.transactions = [debit('t1', 1000), debit('t2', 2000), debit('t3', 3000)];
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots.map(slot => [slot.slot, slot.expectedCents, slot.candidates.map(c => c.transactionId)]),
    [['p20', 2000, ['t2']]]);
});

test('reordenar os pagamentos não reabre a vaga concluída porque o id é estável', async () => {
  const first = payment(1000, { id: '10' });
  const second = payment(2000, { id: '20' });
  const order = purchase('1', { payments: [first, second] });
  const { reconciler, state } = setup({ purchases: [order],
    transactions: [debit('t1', 1000), debit('t2', 2000)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  state.purchases = [purchase('1', { payments: [{ ...second, index: 0 }, { ...first, index: 1 }] })];
  state.transactions = [debit('t1', 1000), debit('t2', 2000), debit('t3', 1000)];
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots.map(slot => [slot.slot, slot.candidates.map(c => c.transactionId)]), [['p20', ['t2']]]);
});

