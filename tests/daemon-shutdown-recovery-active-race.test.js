'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-shutdown-recovery-active-race-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

function deferred() {
  let resolve = /** @type {(value?: any) => void} */ (() => {});
  const promise = new Promise(res => { resolve = res; });
  return { promise, resolve };
}

const actualPath = require.resolve('../actual');
require.cache[actualPath] = /** @type {any} */ ({
  id: actualPath,
  filename: actualPath,
  loaded: true,
  exports: {
    loadActualAPI: async () => {},
    shutdown: async () => {},
    clearBudgetCache: () => {},
    _requestReinit: async () => {},
  },
});

const daemon = require('../daemon/daemon.js');

test('shutdown iniciado durante recovery impede reabertura posterior do SDK', async () => {
  const recoveryShutdownEntered = deferred();
  const releaseRecoveryShutdown = deferred();
  let recoveryLoadCalls = 0;
  const recovery = daemon._recoverSdkAfterTickFailure(false, {
    shutdownSdk: async () => {
      recoveryShutdownEntered.resolve();
      await releaseRecoveryShutdown.promise;
    },
    loadSdk: async () => { recoveryLoadCalls++; },
    clearCache: () => {},
  });
  await recoveryShutdownEntered.promise;

  const events = [];
  const shutdown = daemon._shutdownDaemon('SIGTERM', {
    shutdownSdk: async () => { events.push('sdk-shutdown'); },
    releaseLock: () => { events.push('lock-release'); },
    exit: /** @type {any} */ (code => { events.push(`exit-${code}`); }),
  });

  releaseRecoveryShutdown.resolve();
  await Promise.all([recovery, shutdown]);

  assert.equal(recoveryLoadCalls, 0);
  assert.deepEqual(events, ['sdk-shutdown', 'lock-release', 'exit-0']);
});
