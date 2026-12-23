'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const pipeline = /** @type {any} */ (require('../orchestration/pipeline.js'));
const { loadState, saveState } = require('../lib/state.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');
const dates = require('../lib/dates.js');

function reconciler(outcome) {
  const calls = { sync: 0 };
  return { calls, sync: async () => { calls.sync++; if (outcome instanceof Error) throw outcome; return outcome; } };
}
function context() { return { warnings: [] }; }
const clearState = () => saveState({ lastMeliProposals: null });

test('a fase roda no tick completo e não no leve', () => {
  assert.ok(pipeline.PHASES.some(p => p.name === 'meliProposals'));
  assert.ok(!pipeline.LIGHT_PHASES.some(p => p.name === 'meliProposals'));
});

test('consulta em toda sincronização completa no mesmo dia e guarda o instante', async () => {
  clearState();
  const fake = reconciler({ status: 'ok', orders: 2, stoppedBy: null });
  await pipeline.doMeliProposals(context(), fake);
  await pipeline.doMeliProposals(context(), fake);
  assert.equal(fake.calls.sync, 2);
  assert.equal(dates.isoDate(new Date(loadState().lastMeliProposals)), dates.isoDate());
});

test('integração não conectada não consulta nem grava estado', async () => {
  clearState();
  await pipeline.doMeliProposals(context(), reconciler({ status: 'skipped' }));
  assert.equal(loadState().lastMeliProposals, null);
});

test('falha do Mercado Livre não lança, registra só o código e tenta de novo', async () => {
  clearState();
  const ctx = context();
  const fake = reconciler(new Error('MELI_UPSTREAM_ERROR'));
  await pipeline.doMeliProposals(ctx, fake);
  await pipeline.doMeliProposals(ctx, fake);
  assert.deepEqual(ctx.warnings, [{ phase: 'meliProposals', msg: 'MELI_UPSTREAM_ERROR' },
    { phase: 'meliProposals', msg: 'MELI_UPSTREAM_ERROR' }]);
  assert.equal(fake.calls.sync, 2);
  assert.equal(loadState().lastMeliProposals, null);
});

test('parada por limite de taxa consulta de novo na próxima execução', async () => {
  clearState();
  const fake = reconciler({ status: 'ok', orders: 1, stoppedBy: 'MELI_RATE_LIMITED' });
  await pipeline.doMeliProposals(context(), fake);
  await pipeline.doMeliProposals(context(), fake);
  assert.equal(fake.calls.sync, 2);
  assert.equal(dates.isoDate(new Date(loadState().lastMeliProposals)), dates.isoDate());
});

test('trava do SDK ocupada: não sincroniza nem grava estado', async () => {
  clearState();
  const fake = reconciler({ status: 'ok', orders: 1, stoppedBy: null });
  const release = tryAcquireSdk();
  try { await pipeline.doMeliProposals(context(), fake); } finally { release(); }
  assert.equal(fake.calls.sync, 0);
  assert.equal(loadState().lastMeliProposals, null);
});

test('fase dentro da trava do tick (já adquirida) prossegue em vez de se declarar ocupada', async () => {
  clearState();
  const fake = reconciler({ status: 'ok', orders: 1, stoppedBy: null });
  const release = tryAcquireSdk();
  try {
    await pipeline.doMeliProposals({ warnings: [], sdkGateHeld: true }, fake);
  } finally { release(); }
  assert.equal(fake.calls.sync, 1);
  assert.equal(dates.isoDate(new Date(loadState().lastMeliProposals)), dates.isoDate());
});

test('libera a trava após sucesso e após erro da sincronização', async () => {
  for (const outcome of [{ status: 'ok', orders: 1, stoppedBy: null }, new Error('MELI_UPSTREAM_ERROR')]) {
    clearState();
    await pipeline.doMeliProposals(context(), reconciler(outcome));
    const free = tryAcquireSdk();
    assert.ok(free, 'trava presa');
    free();
  }
});
