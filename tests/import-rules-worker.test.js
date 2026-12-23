'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createProposalStore } = require('../actual/import-rules/store.js');
const { tryAcquireSdk, withSdkGate } = require('../daemon/sdk-gate.js');
const {
  enqueueManualAnalysis,
  enqueueDailyAnalysis,
  runPendingAnalysisJob,
  hasPendingAnalysisJob,
  recoverImportRuleJobs,
} = require('../daemon/import-rules-worker.js');

function makeStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-worker-'));
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

test('sync completo sem falha AB enfileira no máximo uma análise por dia', t => {
  const store = makeStore(t);
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const evening = new Date(noon);
  evening.setHours(19, 0, 0, 0);

  assert.equal(enqueueDailyAnalysis({ light: false, abFailed: [] }, noon, { store }), true);
  assert.equal(enqueueDailyAnalysis({ light: false, abFailed: [] }, evening, { store }), false);
  assert.equal(store.getStatus().job.source, 'daily');
});

test('sync leve ou falho não enfileira análise diária', t => {
  const store = makeStore(t);
  const now = new Date();

  assert.equal(enqueueDailyAnalysis({ light: true, abFailed: [] }, now, { store }), false);
  assert.equal(enqueueDailyAnalysis({ light: false, abFailed: [{ name: 'Conta' }] }, now, { store }), false);
  assert.equal(store.getStatus().job, undefined);
});

test('job diário falho ainda ocupa a cota persistente daquele dia', t => {
  const store = makeStore(t);
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const evening = new Date(noon);
  evening.setHours(20, 0, 0, 0);

  assert.equal(enqueueDailyAnalysis({ light: false, abFailed: [] }, noon, { store }), true);
  const running = store.claimAnalysisJob();
  store.failAnalysisJob(running.id, 'falha do analisador');

  assert.equal(enqueueDailyAnalysis({ light: false, abFailed: [] }, evening, { store }), false);
});

test('enqueue diário retorna true mesmo se persistência cruzar meia-noite', () => {
  const calls = [];
  const store = {
    enqueueAnalysisInWindow: (options, startIso, endIso) => {
      calls.push({ source: options.source, startIso, endIso });
      return {
      id: 'daily-after-midnight', source: 'daily', force: false, status: 'pending',
      createdAt: '2026-08-22T03:00:00.001Z',
      };
    },
  };
  const beforeMidnight = new Date('2026-08-21T23:59:59.999-03:00');

  assert.equal(enqueueDailyAnalysis({ light: false, abFailed: [] }, beforeMidnight, { store }), true);
  assert.deepEqual(calls, [{
    source: 'daily',
    startIso: '2026-08-21T03:00:00.000Z',
    endIso: '2026-08-22T03:00:00.000Z',
  }]);
});

test('daily não declara enqueue quando corrida devolve job já aberto', () => {
  const store = {
    enqueueAnalysisInWindow: () => null,
  };

  assert.equal(enqueueDailyAnalysis({ light: false, abFailed: [] }, new Date(), { store }), false);
});

test('enqueue manual persiste, acorda o daemon e recuperação repõe running como pending', t => {
  const store = makeStore(t);
  let wakeups = 0;

  const job = enqueueManualAnalysis({ store, interruptSleep: () => { wakeups++; } });

  assert.equal(job.source, 'manual');
  assert.equal(job.force, true);
  assert.equal(wakeups, 1);
  assert.equal(hasPendingAnalysisJob({ store }), true);
  store.claimAnalysisJob();
  assert.equal(hasPendingAnalysisJob({ store }), false);
  assert.equal(recoverImportRuleJobs({ store }), 1);
  assert.equal(hasPendingAnalysisJob({ store }), true);
});

test('rejeição do analisador falha só o job, permanece sob gate e não escapa', async t => {
  const store = makeStore(t);
  store.enqueueAnalysis({ source: 'manual', force: true });
  const warnings = [];
  let observedGate = false;

  const result = await runPendingAnalysisJob({
    store,
    withGate: withSdkGate,
    loadApi: async () => ({}),
    runAnalysis: async () => {
      const unexpectedRelease = tryAcquireSdk();
      observedGate = unexpectedRelease === null;
      unexpectedRelease?.();
      throw new Error('analisador indisponível');
    },
    warnFn: message => warnings.push(message),
  });

  assert.deepEqual(result, { handled: true, status: 'failed' });
  assert.equal(observedGate, true);
  assert.equal(store.getStatus().job.status, 'failed');
  assert.match(store.getStatus().job.error, /analisador indisponível/);
  assert.ok(warnings.some(message => message.includes('⚠️  Análise de regras falhou')));

  const release = tryAcquireSdk();
  assert.equal(typeof release, 'function');
  release();
});

test('falhas de persistência e logger não deixam erro escapar nem fingem job concluído', async () => {
  const warnings = [];
  const store = {
    claimAnalysisJob: () => ({ id: 'claimed-job', source: 'manual', force: true, status: 'running' }),
    failAnalysisJob: () => { throw new Error('sidecar indisponível'); },
  };

  const result = await runPendingAnalysisJob({
    store,
    withGate: withSdkGate,
    loadApi: async () => ({}),
    runAnalysis: async () => { throw new Error('erro original do analisador'); },
    warnFn: message => {
      warnings.push(message);
      throw new Error('logger indisponível');
    },
  });

  assert.deepEqual(result, { handled: true, status: 'persistence_deferred' });
  assert.equal(warnings.length, 3);
  assert.ok(warnings.some(message => /erro original do analisador/.test(message)));
  assert.ok(warnings.some(message => /persistência/i.test(message)));
});

test('falha secundária ao marcar job tenta recovery durável e agenda retry', async t => {
  const realStore = makeStore(t);
  realStore.enqueueAnalysis({ source: 'manual', force: true });
  const warnings = [];
  const store = {
    claimAnalysisJob: () => realStore.claimAnalysisJob(),
    failAnalysisJob: () => { throw new Error('write de falha indisponível'); },
    recoverInterruptedJobs: () => realStore.recoverInterruptedJobs(),
  };

  const result = await runPendingAnalysisJob({
    store,
    withGate: withSdkGate,
    loadApi: async () => ({}),
    runAnalysis: async () => { throw new Error('analisador caiu'); },
    warnFn: message => warnings.push(message),
  });

  assert.deepEqual(result, { handled: true, status: 'retry_scheduled' });
  assert.equal(realStore.getStatus().job.status, 'pending');
  assert.ok(warnings.some(message => /persist/i.test(message)));
});

test('falha ao reivindicar job do sidecar não escapa para o loop', async () => {
  const warnings = [];
  const result = await runPendingAnalysisJob({
    store: { claimAnalysisJob: () => { throw new Error('sidecar bloqueado'); } },
    withGate: withSdkGate,
    warnFn: message => warnings.push(message),
  });

  assert.deepEqual(result, { handled: true, status: 'failed' });
  assert.match(warnings[0], /sidecar bloqueado/);
});

test('falha ao obter o sidecar também não escapa para o loop', async () => {
  const warnings = [];
  const deps = { withGate: withSdkGate, warnFn: message => warnings.push(message) };
  Object.defineProperty(deps, 'store', {
    get() { throw new Error('sidecar inacessível'); },
  });

  const result = await runPendingAnalysisJob(deps);

  assert.deepEqual(result, { handled: true, status: 'failed' });
  assert.match(warnings[0], /sidecar inacessível/);
});

test('sem job pendente retorna handled false sem carregar SDK', async t => {
  const store = makeStore(t);
  let loads = 0;

  const result = await runPendingAnalysisJob({
    store,
    withGate: withSdkGate,
    loadApi: async () => { loads++; return {}; },
    runAnalysis: async () => ({ status: 'completed' }),
  });

  assert.deepEqual(result, { handled: false });
  assert.equal(loads, 0);
});

test('análise concluída poda backups; falha da poda só avisa', async t => {
  // Fails if retention stops running with the analysis, or if a prune failure fails the job.
  const store = makeStore(t);
  store.enqueueAnalysis({ source: 'daily', force: false });
  const pruned = [];
  const done = await runPendingAnalysisJob({
    store, withGate: withSdkGate, loadApi: async () => ({}),
    runAnalysis: async ({ job }) => { store.completeRun(store.beginRun(job).id, { status: 'completed' }); return { status: 'completed' }; },
    pruneBackups: target => { pruned.push(target); return { applications: 0, files: 0 }; },
    warnFn: () => {},
  });
  assert.deepEqual(done, { handled: true, status: 'completed' });
  assert.deepEqual(pruned, [store]);

  store.enqueueAnalysis({ source: 'manual', force: true });
  const warnings = [];
  const stillDone = await runPendingAnalysisJob({
    store, withGate: withSdkGate, loadApi: async () => ({}),
    runAnalysis: async ({ job }) => { store.completeRun(store.beginRun(job).id, { status: 'completed' }); return { status: 'completed' }; },
    pruneBackups: () => { throw new Error('disco somente leitura'); },
    warnFn: message => warnings.push(message),
  });
  assert.deepEqual(stillDone, { handled: true, status: 'completed' });
  assert.ok(warnings.some(message => message.includes('Retenção de backups') && message.includes('disco somente leitura')));
});

test('poda padrão cobre também os backups dos scripts avulsos', async t => {
  // Falha se a retenção dos one-off deixar de rodar junto com a análise diária.
  const backupDir = path.join(/** @type {string} */ (process.env.ACTUALPLUS_CACHE_DIR), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const names = [1, 2, 3, 4].map(day => `db.sqlite.worker-test.2020-01-0${day}T00-00-00-000Z.bak`);
  for (const name of names) fs.writeFileSync(path.join(backupDir, name), 'x');
  t.after(() => { for (const name of names) fs.rmSync(path.join(backupDir, name), { force: true }); });
  const store = makeStore(t);
  store.enqueueAnalysis({ source: 'daily', force: false });

  await runPendingAnalysisJob({
    store, withGate: withSdkGate, loadApi: async () => ({}),
    runAnalysis: async ({ job }) => { store.completeRun(store.beginRun(job).id, { status: 'completed' }); return { status: 'completed' }; },
    warnFn: () => {},
  });

  assert.deepEqual(names.filter(name => fs.existsSync(path.join(backupDir, name))), names.slice(1));
});
