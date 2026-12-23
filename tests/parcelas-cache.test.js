'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function deferred() {
  /** @type {(value:any)=>void} */
  let resolve = () => {};
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function cacheContext() {
  const writes = [], updates = [];
  const context = vm.createContext({ AbortController, setTimeout, clearTimeout, console,
    serverReachable: () => true, probeServer: async () => 'online', noteServerResponse: () => {},
    localStorage: { setItem() {} } });
  vm.runInContext(fs.readFileSync(require.resolve('../web/lib/cache.js'), 'utf8'), context);
  context._get = async () => null;
  context._put = async (url, data) => { writes.push(data); };
  context._openDB = async () => ({ transaction() {
    const transaction = { objectStore: () => ({ clear() { queueMicrotask(() => transaction.oncomplete()); } }), oncomplete: () => {} };
    return transaction;
  } });
  return { context, writes, updates };
}

test('a network response started before an edit cannot repopulate financial cache', async () => {
  const { context, writes } = cacheContext();
  const network = deferred(); context._fetchServer = () => network.promise;
  const request = context.cachedFetch('/api/transacoes?month=2026-11');
  await Promise.resolve();
  await context.invalidateFinancialCache();
  network.resolve({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ notes: 'old' }) });
  assert.equal((await request).data, null);
  assert.deepEqual(writes, []);
});

test('background revalidation started before an edit cannot repaint old notes', async () => {
  const { context, writes, updates } = cacheContext();
  const network = deferred(); context._fetchServer = () => network.promise;
  context._revalidate('/api/dashboard', { data: { notes: 'cached' } }, data => updates.push(data));
  await context.invalidateFinancialCache();
  network.resolve({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ notes: 'old' }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, []);
  assert.deepEqual(updates, []);
});

function okResponse(body) {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
}

test('duas chamadas simultâneas sem cache geram um único fetch e o mesmo resultado', async () => {
  const { context, writes } = cacheContext();
  const network = deferred();
  const pedidos = [];
  context._fetchServer = url => { pedidos.push(url); return network.promise; };
  const a = context.cachedFetch('/api/month-range');
  const b = context.cachedFetch('/api/month-range');
  const outra = context.cachedFetch('/api/month/2026-11');
  await new Promise(resolve => setImmediate(resolve));
  network.resolve(okResponse({ ok: true, v: 1 }));
  const [ra, rb] = await Promise.all([a, b]);
  await outra;
  assert.deepEqual(pedidos, ['/api/month-range', '/api/month/2026-11']);
  assert.deepEqual(ra.data, { ok: true, v: 1 });
  assert.equal(JSON.stringify(rb.data), JSON.stringify(ra.data));
  assert.ok(rb.data !== ra.data, 'cada consumidor recebe a sua cópia');
  assert.equal(writes.length, 2);
});

test('a busca compartilhada é liberada ao terminar: a chamada seguinte busca de novo', async () => {
  const { context } = cacheContext();
  let n = 0;
  context._fetchServer = async () => okResponse({ n: ++n });
  assert.deepEqual((await context.cachedFetch('/api/x')).data, { n: 1 });
  assert.deepEqual((await context.cachedFetch('/api/x')).data, { n: 2 });
});

test('falha da rede compartilhada chega a todos e não fica presa no mapa', async () => {
  const { context } = cacheContext();
  const network = deferred();
  let n = 0;
  context._fetchServer = () => { n++; return n === 1 ? network.promise : Promise.resolve(okResponse({ ok: true })); };
  const a = context.cachedFetch('/api/x').catch(e => e.message);
  const b = context.cachedFetch('/api/x').catch(e => e.message);
  await new Promise(resolve => setImmediate(resolve));
  network.resolve({ ok: false, status: 500, json: async () => null });
  assert.deepEqual(await Promise.all([a, b]), ['HTTP 500', 'HTTP 500']);
  assert.equal(n, 1);
  assert.deepEqual((await context.cachedFetch('/api/x')).data, { ok: true });
});

test('busca iniciada antes de uma edição não é compartilhada com a chamada posterior', async () => {
  const { context } = cacheContext();
  const velha = deferred();
  const respostas = [velha.promise, Promise.resolve(okResponse({ v: 'nova' }))];
  context._fetchServer = () => respostas.shift();
  const antes = context.cachedFetch('/api/x');
  await new Promise(resolve => setImmediate(resolve));
  await context.invalidateFinancialCache();
  const depois = context.cachedFetch('/api/x');
  velha.resolve(okResponse({ v: 'velha' }));
  assert.equal((await antes).data, null);
  assert.deepEqual((await depois).data, { v: 'nova' });
});
