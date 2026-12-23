'use strict';
require('./_setup');
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const pipeline = /** @type {any} */ (require('../orchestration/pipeline.js'));
const { loadState, saveState } = require('../lib/state.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');
const dates = require('../lib/dates.js');

function reconciler(outcome) {
  const calls = { sync: 0 };
  return { calls, prefix: 'AMAZON', sync: async () => { calls.sync++; if (outcome instanceof Error) throw outcome; return outcome; } };
}
const context = () => ({ warnings: [] });
const sourceWith = savedAt => ({ ...pipeline.PROPOSAL_SOURCES.amazon, sessionSavedAt: () => savedAt });
const clearState = () => saveState({ lastAmazonProposals: null, lastAmazonProposalsBlock: null });

test('a etapa da Amazon roda no tick completo, depois da do Mercado Livre, e não no leve', () => {
  const names = pipeline.PHASES.map(phase => phase.name);
  assert.ok(names.indexOf('amazonProposals') > names.indexOf('meliProposals'));
  assert.ok(!pipeline.LIGHT_PHASES.some(phase => phase.name === 'amazonProposals'));
});

test('consulta em toda sincronização completa no mesmo dia e guarda o último instante', async () => {
  clearState();
  const fake = reconciler({ status: 'ok', orders: 2 });
  await pipeline.doAmazonProposals(context(), fake);
  const first = loadState().lastAmazonProposals;
  await pipeline.doAmazonProposals(context(), fake);
  assert.equal(fake.calls.sync, 2);
  assert.equal(dates.isoDate(new Date(first)), dates.isoDate());
  assert.equal(dates.isoDate(new Date(loadState().lastAmazonProposals)), dates.isoDate());
  assert.equal(loadState().lastAmazonProposalsBlock, null);
  assert.equal(loadState().lastMeliProposals ?? null, null);
});

test('conexão Amazon inativa: a etapa não consulta nem grava estado', async () => {
  clearState();
  await pipeline.doAmazonProposals(context(), reconciler({ status: 'skipped' }));
  assert.equal(loadState().lastAmazonProposals, null);
  assert.equal(loadState().lastAmazonProposalsBlock, null);
});

test('sessão inválida, verificação e 429 bloqueiam novas consultas no mesmo dia', async () => {
  for (const code of ['AMAZON_SESSION_INVALID', 'AMAZON_VERIFICATION_REQUIRED', 'AMAZON_RATE_LIMITED']) {
    clearState();
    const fake = reconciler(new Error(code));
    const ctx = context();
    await pipeline.doAmazonProposals(ctx, fake);
    await pipeline.doAmazonProposals(ctx, fake);
    assert.equal(fake.calls.sync, 1, code);
    assert.deepEqual(ctx.warnings, [{ phase: 'amazonProposals', msg: code }], code);
    const block = loadState().lastAmazonProposalsBlock;
    assert.equal(block.code, code);
    assert.equal(dates.isoDate(new Date(block.at)), dates.isoDate());
  }
});

test('bloqueio no detalhe (stoppedBy) impede nova consulta no mesmo dia', async () => {
  clearState();
  const fake = reconciler({ status: 'ok', orders: 1, stoppedBy: 'AMAZON_RATE_LIMITED' });
  await pipeline.doAmazonProposals(context(), fake);
  await pipeline.doAmazonProposals(context(), fake);
  assert.equal(fake.calls.sync, 1);
  assert.equal(loadState().lastAmazonProposalsBlock.code, 'AMAZON_RATE_LIMITED');
});

test('sessão salva depois do bloqueio libera a consulta seguinte', async () => {
  clearState();
  let savedAt = null;
  const fake = reconciler(new Error('AMAZON_RATE_LIMITED'));
  await pipeline.syncProposals(context(), sourceWith(savedAt), fake);
  await pipeline.syncProposals(context(), sourceWith(savedAt), fake);
  assert.equal(fake.calls.sync, 1);
  savedAt = new Date(Date.now() + 1000).toISOString();
  const afterSave = reconciler({ status: 'ok', orders: 1 });
  await pipeline.syncProposals(context(), sourceWith(savedAt), afterSave);
  assert.equal(afterSave.calls.sync, 1);
  assert.equal(loadState().lastAmazonProposalsBlock, null);
});

test('sessão salva antes do bloqueio não libera nova consulta no mesmo dia', async () => {
  clearState();
  const savedAt = '2000-01-01T00:00:00.000Z';
  const fake = reconciler(new Error('AMAZON_SESSION_INVALID'));
  await pipeline.syncProposals(context(), sourceWith(savedAt), fake);
  await pipeline.syncProposals(context(), sourceWith(savedAt), fake);
  assert.equal(fake.calls.sync, 1);
});

test('às 22h BRT (dia UTC seguinte) o bloqueio do mesmo dia continua valendo', async () => {
  const previousTz = process.env.TZ;
  process.env.TZ = 'America/Sao_Paulo';
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-13T01:00:00.000Z') });
  try {
    const ctx = context();
    const fake = reconciler(new Error('AMAZON_RATE_LIMITED'));
    clearState();
    await pipeline.doAmazonProposals(ctx, fake);
    mock.timers.setTime(Date.parse('2026-11-13T02:30:00.000Z'));
    await pipeline.doAmazonProposals(ctx, fake);
    assert.equal(fake.calls.sync, 1);
    assert.equal(loadState().lastAmazonProposalsBlock.at.slice(0, 10), '2026-11-13');
    assert.equal(dates.isoDate(new Date(loadState().lastAmazonProposalsBlock.at)), '2026-11-12');
    mock.timers.setTime(Date.parse('2026-11-13T04:00:00.000Z'));
    await pipeline.doAmazonProposals(ctx, fake);
    assert.equal(fake.calls.sync, 2, 'após a meia-noite BRT o bloqueio do dia anterior expira');
  } finally {
    mock.timers.reset();
    if (previousTz === undefined) delete process.env.TZ; else process.env.TZ = previousTz;
  }
});

test('bloqueio de um dia anterior não impede a consulta do dia seguinte', async () => {
  saveState({ lastAmazonProposals: null, lastAmazonProposalsBlock: { code: 'AMAZON_RATE_LIMITED', at: '2000-01-01T00:00:00.000Z' } });
  const fake = reconciler({ status: 'ok', orders: 1 });
  await pipeline.doAmazonProposals(context(), fake);
  assert.equal(fake.calls.sync, 1);
  assert.equal(loadState().lastAmazonProposalsBlock, null);
});

test('falha transitória (rede) avisa o código, tenta de novo e não bloqueia', async () => {
  clearState();
  const ctx = context();
  const fake = reconciler(new Error('AMAZON_NETWORK_ERROR'));
  await pipeline.doAmazonProposals(ctx, fake);
  await pipeline.doAmazonProposals(ctx, fake);
  assert.deepEqual(ctx.warnings, [{ phase: 'amazonProposals', msg: 'AMAZON_NETWORK_ERROR' },
    { phase: 'amazonProposals', msg: 'AMAZON_NETWORK_ERROR' }]);
  assert.equal(fake.calls.sync, 2);
  assert.equal(loadState().lastAmazonProposalsBlock, null);
});

test('erro inesperado vira código interno, sem a mensagem original', async () => {
  clearState();
  const ctx = context();
  await pipeline.doAmazonProposals(ctx, reconciler(new Error('boom cookie=SECRET')));
  assert.deepEqual(ctx.warnings, [{ phase: 'amazonProposals', msg: 'AMAZON_INTERNAL_ERROR' }]);
  assert.equal(loadState().lastAmazonProposalsBlock, null);
});

test('trava do SDK ocupada: não sincroniza nem grava estado', async () => {
  clearState();
  const fake = reconciler({ status: 'ok', orders: 1 });
  const release = tryAcquireSdk();
  try { await pipeline.doAmazonProposals(context(), fake); } finally { release(); }
  assert.equal(fake.calls.sync, 0);
  assert.equal(loadState().lastAmazonProposals, null);
  assert.equal(loadState().lastAmazonProposalsBlock, null);
});

test('libera a trava após sucesso e após bloqueio', async () => {
  for (const outcome of [{ status: 'ok', orders: 1 }, new Error('AMAZON_RATE_LIMITED')]) {
    clearState();
    await pipeline.doAmazonProposals(context(), reconciler(outcome));
    const free = tryAcquireSdk();
    assert.ok(free, 'trava presa');
    free();
  }
});

test('coleta parcial por falha transitória tenta de novo; bloqueio no detalhe para', async () => {
  clearState();
  const transient = reconciler({ status: 'ok', orders: 1, stoppedBy: 'AMAZON_NETWORK_ERROR' });
  await pipeline.doAmazonProposals(context(), transient);
  await pipeline.doAmazonProposals(context(), transient);
  assert.equal(transient.calls.sync, 2);
  const blocked = reconciler({ status: 'ok', orders: 1, stoppedBy: 'AMAZON_RATE_LIMITED' });
  await pipeline.doAmazonProposals(context(), blocked);
  await pipeline.doAmazonProposals(context(), blocked);
  assert.equal(blocked.calls.sync, 1);
  assert.equal(loadState().lastAmazonProposalsBlock.code, 'AMAZON_RATE_LIMITED');
});
