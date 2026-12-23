'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAmazonHandler } = require('../daemon/amazon-http');
const { tryAcquireSdk } = require('../daemon/sdk-gate');
const PREFIX = '/api/integrations/amazon';

function harness(reconciler) {
  const handler = createAmazonHandler(() => ({ status: () => ({ connected: true, state: 'active' }) }), () => reconciler);
  /** @param {string} method @param {string} suffix @param {{session?: string, body?: any}} [options] */
  return async (method, suffix, { session = 'a', body } = {}) => {
    const res = { status: null, body: null, headers: {}, setHeader(n, v) { this.headers[n] = v; }, writeHead() {}, end() {} };
    const helpers = { authed: req => Boolean(req.session), json: (r, status, payload) => { r.status = status; r.body = payload; }, readJson: async () => body };
    await handler({ method, session, headers: {} }, res, new URL(`https://dash.example${PREFIX}${suffix}`), helpers);
    return res;
  };
}
function fakeReconciler() {
  const calls = [];
  return { calls, list: () => [{ orderId: '702-1111111-2222222', status: 'unico', slots: [] }],
    apply: async input => { calls.push(['apply', input]); return { applied: input.transactionIds, skipped: [], dryRun: false }; },
    dismiss: async input => { calls.push(['dismiss', input]); return { dismissed: 1 }; } };
}

test('rotas de propostas da Amazon exigem login', async () => {
  const request = harness(fakeReconciler());
  for (const [method, suffix] of [['GET', '/proposals'], ['POST', '/proposals/apply'], ['POST', '/proposals/dismiss']]) {
    assert.equal((await request(method, suffix, { session: '' })).status, 401);
  }
});

test('GET /proposals lista, apply repassa e dismiss repassa', async () => {
  const reconciler = fakeReconciler();
  const request = harness(reconciler);
  assert.deepEqual((await request('GET', '/proposals')).body, { ok: true, proposals: [{ orderId: '702-1111111-2222222', status: 'unico', slots: [] }] });
  const applied = await request('POST', '/proposals/apply', { body: { orderId: '702-1111111-2222222', transactionIds: ['t1'] } });
  assert.deepEqual(applied.body, { ok: true, applied: ['t1'], skipped: [], dryRun: false });
  assert.deepEqual((await request('POST', '/proposals/dismiss', { body: { orderId: '702-1111111-2222222' } })).body, { ok: true, dismissed: 1 });
  assert.equal(reconciler.calls.length, 2);
});

test('apply com a trava do SDK ocupada responde 409 sdk_busy', async () => {
  const reconciler = fakeReconciler();
  const request = harness(reconciler);
  const release = tryAcquireSdk();
  try {
    const res = await request('POST', '/proposals/apply', { body: { orderId: 'x', transactionIds: ['t1'] } });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { ok: false, error: 'sdk_busy' });
    assert.deepEqual(reconciler.calls, []);
  } finally { release(); }
});

test('corpo inválido é 400 com código da Amazon e nada é gravado', async () => {
  const reconciler = fakeReconciler();
  const request = harness(reconciler);
  for (const body of [null, {}, { orderId: 1, transactionIds: ['t'] }, { orderId: 'x' }, { orderId: 'x', transactionIds: ['t'], extra: 1 }]) {
    const res = await request('POST', '/proposals/apply', { body });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'AMAZON_REQUEST_INVALID');
  }
  assert.deepEqual(reconciler.calls, []);
});

test('códigos de erro das propostas viram status HTTP próprios', async () => {
  const cases = /** @type {Array<[string, number]>} */ ([['AMAZON_PROPOSAL_NOT_FOUND', 404], ['AMAZON_TRANSACTION_ALREADY_APPLIED', 409], ['AMAZON_SPLIT_UNSUPPORTED', 409]]);
  for (const [code, status] of cases) {
    const reconciler = fakeReconciler();
    reconciler.dismiss = async () => { throw new Error(code); };
    const res = await harness(reconciler)('POST', '/proposals/dismiss', { body: { orderId: 'x' } });
    assert.deepEqual([res.status, res.body.error], [status, code]);
  }
});

test('método errado nas propostas é 405', async () => {
  const request = harness(fakeReconciler());
  assert.equal((await request('POST', '/proposals')).status, 405);
  assert.equal((await request('GET', '/proposals/apply')).status, 405);
});
