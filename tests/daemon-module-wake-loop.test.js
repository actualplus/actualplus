'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');

// Laço real do daemon com relógio falso: o que chega enquanto o módulo roda
// (`onWake`) não tem sono para interromper e precisa ser visto depois dele.

/** @param {string} id @param {object} exports */
function stub(id, exports) {
  const file = require.resolve(id);
  require.cache[file] = /** @type {any} */ ({ id: file, filename: file, loaded: true, exports });
}

/** @typedef {{ticks: number[], kinds: string[], probes: number[], analyses: number[],
 *   wakes: number, loads: number, pending: boolean, status: string, due: Date|null,
 *   announced: number, internet: boolean, trigger: any, host: any, onWake: () => void,
 *   firstTick: () => void, sdkError: (reason: Error) => void}} Cena */
/** @type {Cena} */
let cena;
stub('../actual', {
  loadActualAPI: async () => {}, shutdown: async () => {},
  clearBudgetCache: () => {}, _requestReinit: async () => {},
});
stub('../orchestration/pipeline.js', {
  PHASES: ['completo'], LIGHT_PHASES: ['leve'],
  runPhases: async phases => {
    cena.ticks.push(Date.now());
    cena.kinds.push(phases[0]);
    if (cena.ticks.length === 1) cena.firstTick();
  },
  doStructuredOutput: () => {}, doLightStructuredOutput: () => {},
  doNotifications: async () => {}, doErrorNotifications: async () => {},
});
stub('../lib/netcheck.js', {
  ...require('../lib/netcheck.js'),
  probeConnectivity: async () => {
    cena.probes.push(Date.now());
    return { internet: cena.internet, actualServer: true, probes: [] };
  },
});
stub('../lib/backup.js', { snapshotCacheDir: async () => null, snapshotCacheDirDe: () => null });
stub('../daemon/frontend-bootstrap.js', { startFrontend: async () => async () => {} });
stub('../daemon/http.js', {
  setNextWake: at => { cena.announced = at.getTime(); }, setActualProbe: () => {},
  dataChanged: async () => {}, _assetToken: () => 'teste',
});
stub('../daemon/import-rules-snapshot-cache.js', {
  refreshLastValidSnapshot: async () => {}, invalidateSnapshotCache: () => {},
});
stub('../daemon/import-rules-worker.js', {
  recoverImportRuleJobs: () => 0,
  enqueueDailyAnalysis: () => false,
  hasPendingAnalysisJob: () => cena.pending,
  runPendingAnalysisJob: async () => {
    if (!cena.pending) return { handled: false };
    cena.analyses.push(Date.now());
    cena.pending = cena.status === 'retry_scheduled';
    return { handled: true, status: cena.status };
  },
});
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const real = require('../lib/modules.js');
stub('../daemon/trigger.js', {
  readTrigger: () => cena.trigger,
  markTriggerDone: () => { cena.trigger = null; }, watchTrigger: () => () => {},
});
stub('../lib/modules.js', {
  hasModuleCandidates: () => true,
  loadModules: () => {
    cena.loads += 1;
    return cena.host ?? {
      modules: [{}],
      nextWakeAt: () => cena.due,
      runDue: async (now = new Date()) => {
        if (!cena.due || cena.due > now) return false;
        cena.due = null;
        cena.wakes += 1;
        cena.onWake();
        return true;
      },
    };
  },
});

const config = require('../config/config.js');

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

/** @param {import('node:test').TestContext} t @param {Partial<Cena>} options */
async function startLoop(t, options) {
  cena = { ticks: [], kinds: [], probes: [], analyses: [], wakes: 0, loads: 0, pending: false,
    status: 'completed', due: null, announced: 0, internet: true, trigger: null, host: null,
    onWake: () => {}, firstTick: () => {}, sdkError: () => {}, ...options };
  const daemon = freshDaemon();
  const loop = daemon.runDaemon();
  t.after(async () => {
    await daemon._shutdownDaemon('teste', { exit: /** @type {any} */ (() => {}) });
    // Um `onWake` ainda em curso só termina com o relógio falso andando.
    t.mock.timers.tick(3_700_000);
    await loop;
  });
  await settle();
}

/**
 * Sobe o laço com o módulo vencendo em 10 min e avança até lá.
 * @param {import('node:test').TestContext} t
 * @param {Partial<Cena> & {onWake: () => void}} options
 */
async function wakeModule(t, options) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2027, 0, 4, 2, 0).getTime() });
  await startLoop(t, { due: new Date(2027, 0, 4, 2, 10), ...options });
  t.mock.timers.tick(10 * 60_000);
  await settle();
  assert.equal(cena.wakes, 1);
}

test('análise pedida durante o módulo é atendida antes do próximo tick', async t => {
  await wakeModule(t, { onWake: () => { cena.pending = true; } });
  assert.equal(cena.analyses.length, 1);
  assert.ok(cena.analyses[0] < cena.announced);
  assert.equal(cena.ticks.length, 1);
});

test('análise em espera não faz o daemon girar depois do módulo', async t => {
  await wakeModule(t, { pending: true, status: 'retry_scheduled', onWake: () => {} });
  assert.equal(cena.analyses.length, 1);
  assert.equal(cena.ticks.length, 0);
});

test('análise pedida com a configuração incompleta não roda nem gira', async t => {
  t.after(() => { config.setupNeeded = false; });
  await wakeModule(t, { onWake: () => { config.setupNeeded = true; cena.pending = true; } });
  assert.equal(cena.analyses.length, 0);
  assert.equal(cena.ticks.length, 1);
});

test('out-of-sync durante o módulo antecipa o tick que re-sincroniza', async t => {
  await wakeModule(t, { onWake: () => { cena.sdkError(new Error('out-of-sync')); } });
  assert.equal(cena.ticks.length, 2);
  assert.ok(cena.ticks[1] < cena.announced);
});

test('out-of-sync durante o módulo que roda antes do sono também é atendido', async t => {
  // O módulo vence durante o primeiro tick e roda na conferência antes do sono.
  await wakeModule(t, {
    due: null,
    firstTick: () => { cena.due = new Date(); },
    onWake: () => { cena.sdkError(new Error('out-of-sync')); },
  });
  assert.equal(cena.ticks.length, 2);
});

const START = new Date(2027, 0, 4, 2, 0).getTime();
const after = ms => ms.map(t => (t - START) / 1000);

/** Relógio falso em 02:00 e a config do daemon restaurada no fim.
 * @param {import('node:test').TestContext} t @param {object} daemonConfig */
function clock(t, daemonConfig) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  t.mock.method(Math, 'random', () => 0); // jitter de 1 min
  const original = { ...config.daemon };
  Object.assign(config.daemon, daemonConfig);
  t.after(() => { Object.assign(config.daemon, original); config.setupNeeded = false; });
}

/** @param {import('node:test').TestContext} t @param {number} seconds */
async function advance(t, seconds) {
  for (let i = 0; i < seconds; i++) {
    t.mock.timers.tick(1000);
    await settle();
  }
}

/** Módulos de verdade, num diretório e banco temporários, cujo `onWake` dura 200 s.
 * @param {import('node:test').TestContext} t @param {string[]} names */
function slowModules(t, names, onWake = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-loop-'));
  const runs = [];
  globalThis.__slowWake = async name => {
    runs.push([name, Date.now()]);
    onWake();
    await new Promise(resolve => setTimeout(resolve, 200_000));
  };
  t.after(() => { delete globalThis.__slowWake; });
  for (const name of names) {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(path.join(root, name, 'module.json'),
      JSON.stringify({ name, version: '1.0.0', contract: 1 }));
    fs.writeFileSync(path.join(root, name, 'index.js'), `let due = ${START + 1000};
      module.exports = { nextWakeAt: () => new Date(due),
        onWake: async () => { await globalThis.__slowWake('${name}'); } };`);
  }
  const db = openDatabase(path.join(root, 'actualplus.sqlite'));
  return { runs, host: real.loadModules({ dir: root, db, onWarning: () => {} }) };
}

const CAP_100S = { tickCapMinutes: 100 / 60 };

for (const names of [['um'], ['um', 'dois']]) {
  test(`módulo lento (${names.length}) só adia o tick até o fim do onWake em curso`, async t => {
    clock(t, CAP_100S);
    const { runs, host } = slowModules(t, names);
    await startLoop(t, { host });
    await advance(t, 200);
    assert.equal(runs.length, 1);
    await advance(t, 1);
    assert.deepEqual(after(cena.ticks), [0, 201]);
    // O segundo módulo, se houver, só começa depois do tick.
    assert.ok(runs.slice(1).every(([name, at]) => name !== runs[0][0] && at >= cena.ticks[1]));
  });
}

test('módulo antes do sono não consome o retry offline de 120 s', async t => {
  clock(t, {});
  const { host } = slowModules(t, ['um']);
  await startLoop(t, { host, internet: false });
  await advance(t, 201);
  assert.deepEqual(after(cena.probes), [0, 201]);
});

test('análise pedida durante o módulo não descarta o tick vencido', async t => {
  clock(t, CAP_100S);
  const { host } = slowModules(t, ['um'], () => { cena.pending = true; });
  await startLoop(t, { host });
  await advance(t, 201);
  assert.deepEqual(after(cena.analyses), [201]);
  assert.deepEqual(after(cena.ticks), [0, 201]);
});

test('trigger chegado durante o módulo não descarta o tick vencido', async t => {
  clock(t, CAP_100S);
  const spawned = [];
  t.mock.method(require('node:child_process'), 'spawn', (_node, args) => {
    spawned.push(args);
    const child = Object.assign(new EventEmitter(), { kill: () => true });
    setImmediate(() => { child.emit('exit', 0); child.emit('close', 0); });
    return child;
  });
  const { host } = slowModules(t, ['um'], () => {
    cena.trigger = { id: 'x', type: 'tipo-ficticio' };
  });
  await startLoop(t, { host });
  await advance(t, 201);
  assert.equal(spawned.length, 1);
  assert.deepEqual(after(cena.ticks), [0, 201]);
});

/** Tick leve às 03:01 e completo às `full` horas. */
const lightAt3 = full => ({ tickCapMinutes: 600, lightWindows: undefined,
  lightSyncWindows: [3], syncWindows: [full] });

test('out-of-sync durante o módulo perto do alvo leve recupera com tick completo', async t => {
  clock(t, lightAt3(13));
  await startLoop(t, { due: new Date(2027, 0, 4, 3, 0, 30),
    onWake: () => { cena.sdkError(new Error('out-of-sync')); } });
  await advance(t, 3660);
  assert.deepEqual(cena.kinds, ['completo', 'completo']);
});

test('módulo que atravessa a janela completa não deixa o tick atrasado virar leve', async t => {
  clock(t, lightAt3(4));
  await startLoop(t, { host: {
    modules: [{}],
    nextWakeAt: () => (cena.wakes ? null : new Date(2027, 0, 4, 3, 0)),
    runDue: async () => {
      cena.wakes += 1;
      await new Promise(resolve => setTimeout(resolve, 3_700_000));
      return true;
    },
  } });
  await advance(t, 7400);
  assert.equal(cena.kinds[1], 'completo');
});

test('configuração incompleta durante o módulo impede o módulo seguinte', async t => {
  clock(t, {});
  const { runs, host } = slowModules(t, ['um', 'dois'], () => { config.setupNeeded = true; });
  await startLoop(t, { host });
  await advance(t, 500);
  assert.equal(runs.length, 1);
});

test('com a configuração incompleta nenhum módulo é carregado', async t => {
  clock(t, {});
  config.setupNeeded = true;
  await startLoop(t, {});
  assert.equal(cena.loads, 0);
});

/** Módulo que vence às 02:30, na espera do leve das 03:01.
 * @param {import('node:test').TestContext} t @param {Date|null} due */
async function outOfSyncInFirstTick(t, due) {
  clock(t, lightAt3(13));
  await startLoop(t, { due, firstTick: () => { cena.sdkError(new Error('out-of-sync')); } });
  await advance(t, 3660);
}

test('out-of-sync antes de um módulo rodar na espera torna o tick leve completo', async t => {
  await outOfSyncInFirstTick(t, new Date(2027, 0, 4, 2, 30));
  assert.deepEqual(cena.kinds, ['completo', 'completo']);
});

test('out-of-sync sem módulo rodar na espera deixa o tick leve', async t => {
  await outOfSyncInFirstTick(t, null);
  assert.deepEqual(cena.kinds, ['completo', 'leve']);
});
