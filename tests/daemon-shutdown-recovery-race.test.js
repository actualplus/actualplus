'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-shutdown-recovery-race-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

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

const gate = require('../daemon/sdk-gate.js');
const daemon = require('../daemon/daemon.js');

test('recoveries enfileiradas antes do sinal não tocam no SDK depois do shutdown', async () => {
  let backgroundCalls = 0;
  let recoveryShutdownCalls = 0;
  let recoveryLoadCalls = 0;
  const releaseOwner = await gate.acquireSdk();

  const background = daemon._queueBackgroundReinit(async () => { backgroundCalls++; });
  const recovery = daemon._recoverSdkAfterTickFailure(false, {
    shutdownSdk: async () => { recoveryShutdownCalls++; },
    loadSdk: async () => { recoveryLoadCalls++; },
    clearCache: () => {},
  });

  const events = [];
  const shutdown = daemon._shutdownDaemon('SIGTERM', {
    shutdownSdk: async () => { events.push('sdk-shutdown'); },
    releaseLock: () => { events.push('lock-release'); },
    exit: /** @type {any} */ (code => { events.push(`exit-${code}`); }),
  });

  releaseOwner();
  await Promise.all([background, recovery, shutdown]);

  assert.equal(backgroundCalls, 0);
  assert.equal(recoveryShutdownCalls, 0);
  assert.equal(recoveryLoadCalls, 0);
  assert.deepEqual(events, ['sdk-shutdown', 'lock-release', 'exit-0']);
});
