'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const EventEmitter = require('events');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-lifecycle-gate-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

function deferred() {
  let resolve = /** @type {(value?: any) => void} */ (() => {});
  const promise = new Promise(res => { resolve = res; });
  return { promise, resolve };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

let loadImpl = async () => {};
let shutdownImpl = async () => {};
let reinitImpl = async () => {};

const actualPath = require.resolve('../actual');
require.cache[actualPath] = /** @type {any} */ ({
  id: actualPath,
  filename: actualPath,
  loaded: true,
  exports: {
    loadActualAPI: () => loadImpl(),
    shutdown: () => shutdownImpl(),
    clearBudgetCache: () => {},
    _requestReinit: () => reinitImpl(),
  },
});

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.killSignals = [];
  }

  kill(signal) {
    this.killSignals.push(signal);
    return true;
  }
}

const spawned = [];
const childProcessPath = require.resolve('child_process');
require.cache[childProcessPath] = /** @type {any} */ ({
  id: childProcessPath,
  filename: childProcessPath,
  loaded: true,
  exports: {
    spawn: () => {
      const child = new FakeChild();
      spawned.push(child);
      return child;
    },
  },
});

const gate = require('../daemon/sdk-gate.js');
const daemon = require('../daemon/daemon.js');

test('startup aguarda owner anterior e libera gate em sucesso e exceção', async () => {
  assert.equal(typeof daemon._initializeSdk, 'function');
  const events = [];
  const releaseOwner = await gate.acquireSdk();
  const startup = daemon._initializeSdk(async () => { events.push('startup'); });
  await delay(0);
  assert.deepEqual(events, []);

  releaseOwner();
  await startup;
  assert.deepEqual(events, ['startup']);

  await assert.rejects(
    daemon._initializeSdk(async () => { throw new Error('startup falhou'); }),
    /startup falhou/,
  );
  const releaseAfterError = gate.tryAcquireSdk();
  assert.equal(typeof releaseAfterError, 'function');
  releaseAfterError();
});

test('recovery possui gate, preserva ordem e libera depois de erro', async () => {
  assert.equal(typeof daemon._recoverSdkAfterTickFailure, 'function');
  const events = [];
  const releaseOwner = await gate.acquireSdk();
  const recovery = daemon._recoverSdkAfterTickFailure(false, {
    shutdownSdk: async () => { events.push('shutdown'); },
    loadSdk: async () => { events.push('load'); },
    clearCache: () => { events.push('clear'); },
  });
  await delay(0);
  assert.deepEqual(events, []);

  releaseOwner();
  await recovery;
  assert.deepEqual(events, ['shutdown', 'load']);

  await assert.rejects(
    daemon._recoverSdkAfterTickFailure(false, {
      shutdownSdk: async () => {},
      loadSdk: async () => { throw new Error('recovery falhou'); },
      clearCache: () => {},
    }),
    /recovery falhou/,
  );
  const releaseAfterError = gate.tryAcquireSdk();
  assert.equal(typeof releaseAfterError, 'function');
  releaseAfterError();
});

test('rajada out-of-sync coalesce em uma única recovery pendente', async () => {
  assert.equal(typeof daemon._queueBackgroundReinit, 'function');
  const entered = deferred();
  const finish = deferred();
  let calls = 0;
  const reinit = async () => {
    calls++;
    entered.resolve();
    await finish.promise;
  };

  const releaseOwner = await gate.acquireSdk();
  const first = daemon._queueBackgroundReinit(reinit);
  const second = daemon._queueBackgroundReinit(reinit);
  assert.strictEqual(second, first);
  releaseOwner();

  await entered.promise;
  const third = daemon._queueBackgroundReinit(reinit);
  assert.strictEqual(third, first);
  assert.equal(calls, 1);
  finish.resolve();
  await first;

  await daemon._queueBackgroundReinit(async () => { calls++; });
  assert.equal(calls, 2);
});

test('triggers legados têm prioridade e job pendente antecede trabalho de rede', async () => {
  assert.equal(typeof daemon._processQueuedWork, 'function');
  const events = [];
  const triggerResult = await daemon._processQueuedWork({
    readTriggerFn: () => {
      events.push('read-trigger');
      return { id: 'legacy', type: 'force-sync', args: {}, requestedAt: new Date().toISOString(), requestedBy: process.pid };
    },
    processTriggerFn: async () => { events.push('legacy-trigger'); },
    runPendingAnalysisJobFn: async () => { events.push('analysis'); return { handled: true, status: 'completed' }; },
  });
  assert.deepEqual(events, ['read-trigger', 'legacy-trigger']);
  assert.equal(triggerResult.kind, 'trigger');

  events.length = 0;
  const analysisResult = await daemon._processQueuedWork({
    readTriggerFn: () => { events.push('read-trigger'); return null; },
    processTriggerFn: async () => { events.push('legacy-trigger'); },
    runPendingAnalysisJobFn: async () => { events.push('analysis'); return { handled: true, status: 'completed' }; },
  });
  events.push('network-probe');

  assert.deepEqual(events, ['read-trigger', 'analysis', 'network-probe']);
  assert.equal(analysisResult.kind, 'analysis');
});

test('análise tratada suprime tick neste wake, inclusive a continuação diária', () => {
  assert.equal(typeof daemon._shouldRunTickThisWake, 'function');
  assert.equal(daemon._shouldRunTickThisWake({ queuedKind: 'analysis', skipNextTick: false, setupNeeded: false, crashStorm: false }), false);
  assert.equal(daemon._shouldRunTickThisWake({ queuedKind: null, skipNextTick: true, setupNeeded: false, crashStorm: false }), false);
  assert.equal(daemon._shouldRunTickThisWake({ queuedKind: null, skipNextTick: false, setupNeeded: false, crashStorm: false }), true);
});

test('setup e safe-mode deferem analysis pendente, mas trigger legado permanece prioritário', async () => {
  let analysisCalls = 0;
  const deferred = await daemon._processQueuedWork({
    canRunAnalysis: false,
    readTriggerFn: () => null,
    runPendingAnalysisJobFn: async () => { analysisCalls++; return { handled: true }; },
  });
  assert.equal(deferred.kind, null);
  assert.equal(analysisCalls, 0);

  const trigger = await daemon._processQueuedWork({
    canRunAnalysis: false,
    readTriggerFn: () => ({ id: 'legacy-safe', type: 'force-sync', args: {}, requestedAt: new Date().toISOString(), requestedBy: process.pid }),
    processTriggerFn: async () => {},
    runPendingAnalysisJobFn: async () => { analysisCalls++; return { handled: true }; },
  });
  assert.equal(trigger.kind, 'trigger');
  assert.equal(analysisCalls, 0);
  assert.equal(daemon._shouldRecheckPendingBeforeSleep({ handledAnalysis: false, canRunAnalysis: false }), false);
  assert.equal(daemon._shouldRecheckPendingBeforeSleep({ handledAnalysis: true, analysisStatus: 'completed', canRunAnalysis: true }), true);
  assert.equal(daemon._shouldRecheckPendingBeforeSleep({ handledAnalysis: true, analysisStatus: 'retry_scheduled', canRunAnalysis: true }), false);
  assert.equal(daemon._shouldRecheckPendingBeforeSleep({ handledAnalysis: true, analysisStatus: 'persistence_deferred', canRunAnalysis: true }), false);
  assert.equal(daemon._shouldRecheckPendingBeforeSleep({ handledAnalysis: false, canRunAnalysis: true }), true);
});

test('trigger child travado expira, é terminado e libera o gate', async () => {
  assert.equal(typeof daemon._processTrigger, 'function');
  const before = spawned.length;
  const trigger = daemon._processTrigger({
    id: 'trigger-timeout',
    type: 'force-sync',
    args: {},
  }, {
    timeoutMs: 10,
    terminateGraceMs: 5,
  });

  while (spawned.length === before) await delay(0);
  const child = spawned.at(-1);
  const outcome = await Promise.race([
    trigger.then(() => 'done'),
    delay(100).then(() => 'hung'),
  ]);
  if (outcome === 'hung') child.emit('exit', -1);
  assert.equal(outcome, 'done');
  assert.deepEqual(child.killSignals, ['SIGTERM', 'SIGKILL']);

  const releaseAfterTimeout = gate.tryAcquireSdk();
  assert.equal(typeof releaseAfterTimeout, 'function');
  releaseAfterTimeout();
});

test('graceful shutdown termina trigger ativo sem reabrir SDK nem sair do runner', async () => {
  assert.equal(typeof daemon._shutdownDaemon, 'function');
  const before = spawned.length;
  let loadCalls = 0;
  loadImpl = async () => { loadCalls++; };
  const trigger = daemon._processTrigger({
    id: 'trigger-shutdown',
    type: 'force-sync',
    args: {},
  }, {
    timeoutMs: 60_000,
    terminateGraceMs: 5,
  });
  while (spawned.length === before) await delay(0);
  const child = spawned.at(-1);

  const events = [];
  const shutdown = daemon._shutdownDaemon('SIGTERM', {
    stopHttp: async () => { events.push('http-stop'); },
    shutdownSdk: async () => { events.push('sdk-shutdown'); },
    releaseLock: () => { events.push('lock-release'); },
    exit: /** @type {any} */ (code => { events.push(`exit-${code}`); }),
    childGraceMs: 5,
  });

  const outcome = await Promise.race([
    shutdown.then(() => 'done'),
    delay(100).then(() => 'hung'),
  ]);
  if (outcome === 'hung') child.emit('exit', -1);
  assert.equal(outcome, 'done');
  await trigger;
  assert.deepEqual(child.killSignals, ['SIGTERM', 'SIGKILL']);
  assert.equal(loadCalls, 0);
  assert.deepEqual(events, ['http-stop', 'sdk-shutdown', 'lock-release', 'exit-0']);

  let lateReinitCalls = 0;
  await daemon._queueBackgroundReinit(async () => { lateReinitCalls++; });
  assert.equal(lateReinitCalls, 0, 'shutdown não deve iniciar uma nova recovery em background');
});
