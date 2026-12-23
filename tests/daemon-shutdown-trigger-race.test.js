'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('events');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-shutdown-trigger-race-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

function deferred() {
  let resolve = /** @type {(value?: any) => void} */ (() => {});
  const promise = new Promise(res => { resolve = res; });
  return { promise, resolve };
}

const triggerShutdownEntered = deferred();
const releaseTriggerShutdown = deferred();
let loadCalls = 0;

const actualPath = require.resolve('../actual');
require.cache[actualPath] = /** @type {any} */ ({
  id: actualPath,
  filename: actualPath,
  loaded: true,
  exports: {
    loadActualAPI: async () => { loadCalls++; },
    shutdown: async () => {
      triggerShutdownEntered.resolve();
      await releaseTriggerShutdown.promise;
    },
    clearBudgetCache: () => {},
    _requestReinit: async () => {},
  },
});

class FakeChild extends EventEmitter {
  kill() { return true; }
}

let spawnCalls = 0;
const childProcessPath = require.resolve('child_process');
require.cache[childProcessPath] = /** @type {any} */ ({
  id: childProcessPath,
  filename: childProcessPath,
  loaded: true,
  exports: {
    spawn: () => {
      spawnCalls++;
      const child = new FakeChild();
      queueMicrotask(() => child.emit('exit', 0));
      return child;
    },
  },
});

const daemon = require('../daemon/daemon.js');

test('shutdown iniciado durante release do SDK impede spawn tardio do trigger', async () => {
  const trigger = daemon._processTrigger({
    id: 'trigger-shutdown-before-spawn',
    type: 'force-sync',
    args: {},
  });
  await triggerShutdownEntered.promise;

  const events = [];
  const shutdown = daemon._shutdownDaemon('SIGTERM', {
    shutdownSdk: async () => { events.push('sdk-shutdown'); },
    releaseLock: () => { events.push('lock-release'); },
    exit: /** @type {any} */ (code => { events.push(`exit-${code}`); }),
  });

  releaseTriggerShutdown.resolve();
  await Promise.all([trigger, shutdown]);

  assert.equal(spawnCalls, 0);
  assert.equal(loadCalls, 0);
  assert.deepEqual(events, ['sdk-shutdown', 'lock-release', 'exit-0']);
});
