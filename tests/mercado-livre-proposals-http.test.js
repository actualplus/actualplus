'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMercadoLivreHandler } = require('../daemon/mercado-livre-http');
const { tryAcquireSdk } = require('../daemon/sdk-gate');
const PREFIX = '/api/integrations/mercado-livre';

/** @param {{service?: any, reconciler?: any}} [options] */
function harness({ service = { status: () => ({ connected: true }) }, reconciler } = {}) {
  const handler = createMercadoLivreHandler(() => service, undefined, undefined, () => reconciler);
  /** @param {string} method @param {string} suffix @param {{session?: string, body?: any}} [options] */
  async function request(method, suffix, { session = 'a', body } = {}) {
    const res = { status: null, body: null, headers: {}, setHeader(name, value) { this.headers[name] = value; },
      writeHead() {}, end() {} };
    const helpers = { authed: req => Boolean(req.session), sessionId: req => req.session,
      json: (r, status, payload) => { r.status = status; r.body = payload; }, readJson: async () => body };
    await handler({ method, session, headers: {} }, res, new URL(`https://dash.example${PREFIX}${suffix}`), helpers);
    return res;
  }
  return { request };
}

function fakeReconciler() {
  const calls = [];
  return { calls,
    list: () => [{ orderId: '1', status: 'unico', slots: [] }],
    apply: async input => { calls.push(['apply', input]); return { applied: input.transactionIds, skipped: [], dryRun: false }; },
    dismiss: async input => { calls.push(['dismiss', input]); return { dismissed: 1 }; } };
}

test('rotas de propostas exigem login', async () => {
  const { request } = harness({ reconciler: fakeReconciler() });
  for (const [method, suffix] of [['GET', '/proposals'], ['POST', '/proposals/apply'], ['POST', '/proposals/dismiss']]) {
    assert.equal((await request(method, suffix, { session: '' })).status, 401);
  }
});

test('GET /proposals devolve as pendentes', async () => {
  const { request } = harness({ reconciler: fakeReconciler() });
  const res = await request('GET', '/proposals');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, proposals: [{ orderId: '1', status: 'unico', slots: [] }] });
});

test('POST /proposals/apply repassa pedido e lançamentos e devolve o resultado', async () => {
  const reconciler = fakeReconciler();
  const { request } = harness({ reconciler });
  const res = await request('POST', '/proposals/apply', { body: { orderId: '1', transactionIds: ['t1'] } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, applied: ['t1'], skipped: [], dryRun: false });
  assert.deepEqual(reconciler.calls, [['apply', { orderId: '1', transactionIds: ['t1'] }]]);
});

test('apply com a trava do SDK ocupada responde 409 sdk_busy sem tocar no reconciliador', async () => {
  const reconciler = fakeReconciler();
  const { request } = harness({ reconciler });
  const release = tryAcquireSdk();
  try {
    const res = await request('POST', '/proposals/apply', { body: { orderId: '1', transactionIds: ['t1'] } });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { ok: false, error: 'sdk_busy' });
    assert.deepEqual(reconciler.calls, []);
  } finally { release(); }
});

test('apply libera a trava após sucesso e após erro', async () => {
  const reconciler = fakeReconciler();
  const { request } = harness({ reconciler });
  await request('POST', '/proposals/apply', { body: { orderId: '1', transactionIds: ['t1'] } });
  const free = tryAcquireSdk();
  assert.ok(free, 'trava presa após sucesso');
  free();
  reconciler.apply = async () => { throw new Error('MELI_SPLIT_UNSUPPORTED'); };
  const res = await request('POST', '/proposals/apply', { body: { orderId: '1', transactionIds: ['t1'] } });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, { ok: false, error: 'MELI_SPLIT_UNSUPPORTED' });
  const freeAgain = tryAcquireSdk();
  assert.ok(freeAgain, 'trava presa após erro');
  freeAgain();
});

test('POST /proposals/dismiss repassa o pedido', async () => {
  const reconciler = fakeReconciler();
  const { request } = harness({ reconciler });
  const res = await request('POST', '/proposals/dismiss', { body: { orderId: '1' } });
  assert.deepEqual(res.body, { ok: true, dismissed: 1 });
});

test('corpo inválido é 400 e nada é gravado', async () => {
  const reconciler = fakeReconciler();
  const { request } = harness({ reconciler });
  for (const body of [null, {}, { orderId: 1, transactionIds: ['t'] }, { orderId: '1' },
    { orderId: '1', transactionIds: 'x' }, { orderId: '1', transactionIds: ['t'], extra: 1 }]) {
    const res = await request('POST', '/proposals/apply', { body });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'MELI_REQUEST_INVALID');
  }
  assert.equal((await request('POST', '/proposals/dismiss', { body: { orderId: '1', x: 1 } })).status, 400);
  assert.deepEqual(reconciler.calls, []);
});

test('proposta inexistente é 404 e método errado é 405', async () => {
  const reconciler = fakeReconciler();
  reconciler.dismiss = async () => { throw new Error('MELI_PROPOSAL_NOT_FOUND'); };
  const { request } = harness({ reconciler });
  assert.equal((await request('POST', '/proposals/dismiss', { body: { orderId: '9' } })).status, 404);
  assert.equal((await request('POST', '/proposals')).status, 405);
  assert.equal((await request('GET', '/proposals/apply')).status, 405);
});

test('lançamento já conciliado com outra compra é 409 de negócio', async () => {
  const reconciler = fakeReconciler();
  reconciler.apply = async () => { throw new Error('MELI_TRANSACTION_ALREADY_APPLIED'); };
  const { request } = harness({ reconciler });
  const res = await request('POST', '/proposals/apply', { body: { orderId: '1', transactionIds: ['t1'] } });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'MELI_TRANSACTION_ALREADY_APPLIED');
});

test('sem integração configurada as rotas respondem 503', async () => {
  const { request } = harness({ service: null, reconciler: fakeReconciler() });
  assert.equal((await request('GET', '/proposals')).status, 503);
});
