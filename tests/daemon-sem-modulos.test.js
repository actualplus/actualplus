'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

// Laço real do daemon, com o carregador de módulos real e nenhum módulo
// instalado: horários, tipo de tick e consultas ao banco não mudam.

/** @param {string} id @param {object} exports */
function stub(id, exports) {
  const file = require.resolve(id);
  require.cache[file] = /** @type {any} */ ({ id: file, filename: file, loaded: true, exports });
}

/** @typedef {{ticks: number[], kinds: string[], queries: number, queriesAtSleep: number,
 *   onTick: (count: number) => void, sdkError: (reason: Error) => void}} Cena */
/** @type {Cena} */
let cena;
stub('../actual', {
  loadActualAPI: async () => {}, shutdown: async () => {},
  clearBudgetCache: () => {}, _requestReinit: async () => {},
});
stub('../orchestration/pipeline.js', {
  PHASES: ['completo'], LIGHT_PHASES: ['leve'],
  runPhases: async phases => {
    cena.ticks.push((Date.now() - START) / 1000);
    cena.kinds.push(phases[0]);
    cena.onTick(cena.ticks.length);
  },
  doStructuredOutput: () => {}, doLightStructuredOutput: () => {},
  doNotifications: async () => {}, doErrorNotifications: async () => {},
});
stub('../lib/netcheck.js', {
  ...require('../lib/netcheck.js'),
  probeConnectivity: async () => ({ internet: true, actualServer: true, probes: [] }),
});
stub('../lib/backup.js', { snapshotCacheDir: async () => null, snapshotCacheDirDe: () => null });
stub('../daemon/frontend-bootstrap.js', { startFrontend: async () => async () => {} });
stub('../daemon/http.js', {
  setNextWake: () => { cena.queriesAtSleep = cena.queries; }, setActualProbe: () => {},
  dataChanged: async () => {}, _assetToken: () => 'teste',
});
stub('../daemon/import-rules-snapshot-cache.js', {
  refreshLastValidSnapshot: async () => {}, invalidateSnapshotCache: () => {},
});
stub('../daemon/import-rules-worker.js', {
  recoverImportRuleJobs: () => 0, enqueueDailyAnalysis: () => false,
  hasPendingAnalysisJob: () => false, runPendingAnalysisJob: async () => ({ handled: false }),
});
stub('../daemon/trigger.js', {
  readTrigger: () => null, markTriggerDone: () => {}, watchTrigger: () => () => {},
});

const config = require('../config/config.js');
const START = new Date(2027, 0, 4, 2, 0).getTime();

/** Espera o laço assentar sem avançar o relógio falso. */
async function settle() {
  for (let i = 0; i < 50; i++) await new Promise(resolve => setImmediate(resolve));
}

/** Daemon novo a cada cenário, com o handler de erro do SDK fora do processo. */
function freshDaemon() {
  delete require.cache[require.resolve('../daemon/daemon.js')];
  const before = process.listeners('unhandledRejection');
  const daemon = require('../daemon/daemon.js');
  for (const listener of process.listeners('unhandledRejection')) {
    if (before.includes(listener)) continue;
    process.removeListener('unhandledRejection', listener);
    cena.sdkError = reason => listener(reason, Promise.resolve());
  }
  return daemon;
}

/** Ticks leves às 03:01 e 04:01; completo só às 13h.
 * @param {import('node:test').TestContext} t @param {string|undefined} modulesDir
 * @param {Cena['onTick']} onTick */
async function startLoop(t, modulesDir, onTick = () => {}) {
  cena = { ticks: [], kinds: [], queries: 0, queriesAtSleep: 0, onTick, sdkError: () => {} };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  t.mock.method(Math, 'random', () => 0); // jitter de 1 min
  const { prepare } = Database.prototype;
  t.mock.method(Database.prototype, 'prepare', function (/** @type {string} */ sql) {
    cena.queries += 1;
    return prepare.call(this, sql);
  });
  const original = { ...config.daemon };
  Object.assign(config.daemon, { tickCapMinutes: 600, lightSyncWindows: [3, 4], syncWindows: [13] });
  if (modulesDir !== undefined) process.env.ACTUALPLUS_MODULES_DIR = modulesDir;
  const daemon = freshDaemon();
  const loop = daemon.runDaemon();
  t.after(async () => {
    await daemon._shutdownDaemon('teste', { exit: /** @type {any} */ (() => {}) });
    await loop;
    Object.assign(config.daemon, original);
    delete process.env.ACTUALPLUS_MODULES_DIR;
  });
  await settle();
}

/** @param {import('node:test').TestContext} t @param {number} untilSeconds */
async function advanceTo(t, untilSeconds) {
  while (Date.now() < START + untilSeconds * 1000) {
    t.mock.timers.tick(10_000);
    await settle();
  }
}

const outOfSync = () => cena.sdkError(new Error('out-of-sync'));
const emptyDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'modules-empty-'));

/** @type {[string, () => string|undefined][]} */
const SEM_MODULOS = [['sem a variável', () => undefined], ['pasta vazia', emptyDir]];

for (const [label, modulesDir] of SEM_MODULOS) {
  test(`${label}: out-of-sync durante um tick não torna o leve seguinte completo`, async t => {
    await startLoop(t, modulesDir(), count => { if (count === 1) outOfSync(); });
    await advanceTo(t, 7300);
    assert.deepEqual(cena.ticks, [0, 3660, 7260]);
    assert.deepEqual(cena.kinds, ['completo', 'leve', 'leve']);
  });

  test(`${label}: out-of-sync no cooldown não torna o leve seguinte completo`, async t => {
    // O tick do primeiro out-of-sync falha, então o cooldown de 30 min segue valendo.
    await startLoop(t, modulesDir(), count => { if (count === 2) throw new Error('falha'); });
    await advanceTo(t, 600);
    outOfSync();
    await settle();
    await advanceTo(t, 1200);
    outOfSync();
    await settle();
    await advanceTo(t, 7300);
    assert.deepEqual(cena.ticks, [0, 600, 3660, 7260]);
    assert.deepEqual(cena.kinds, ['completo', 'completo', 'leve', 'leve']);
  });

  test(`${label}: adormecer não consulta o banco`, async t => {
    await startLoop(t, modulesDir());
    assert.equal(cena.queries, cena.queriesAtSleep);
  });
}
