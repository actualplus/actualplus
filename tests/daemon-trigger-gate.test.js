'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const EventEmitter = require('events');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-trigger-gate-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

function deferred() {
  let resolve = /** @type {() => void} */ (() => {});
  const promise = new Promise(res => { resolve = () => res(); });
  return { promise, resolve };
}

const actualPath = require.resolve('../actual');
const childProcessPath = require.resolve('child_process');
const spawnEntered = deferred();
let spawnedChild;
let categoryWrites = 0;

require.cache[actualPath] = /** @type {any} */ ({
  id: actualPath,
  filename: actualPath,
  loaded: true,
  exports: {
    loadActualAPI: async () => {},
    shutdown: async () => {},
    clearBudgetCache: () => {},
    _requestReinit: async () => {},
    getOnBudgetAccountIds: async () => new Set(['abc123']),
    filterOnBudgetAccounts: (accounts, ids) => accounts.filter(account => ids.has(account.id)),
    fetchCurrentMonthUncategorized: async () => [{
      id: 'category-current',
      account: 'Test Account',
      date: '2026-07-29',
      amount: -1500,
      notes: 'PADARIA',
      payee: '',
    }],
    fetchEditLockCodes: ids => new Map(ids.map(id => [id, null])),
    setTransactionCategories: async items => {
      categoryWrites++;
      return { applied: items, skipped: [], dryRun: false };
    },
  },
});

require.cache[childProcessPath] = /** @type {any} */ ({
  id: childProcessPath,
  filename: childProcessPath,
  loaded: true,
  exports: {
    spawn: () => {
      spawnedChild = new EventEmitter();
      spawnEntered.resolve();
      return spawnedChild;
    },
  },
});

const daemon = require('../daemon/daemon.js');
const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');

function authedCategoryPost(port) {
  const cookie = makeSessionCookie(createSession());
  return req(port, '/api/apply-categorization', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      items: [{ id: 'category-current', categoryId: 'food' }],
    }),
  });
}

test('trigger possui o gate durante shutdown, child standalone e re-init', async () => {
  assert.equal(typeof daemon._processTrigger, 'function');
  const { port, stop } = await startTestServer();
  const trigger = daemon._processTrigger({
    id: 'trigger-gate-test',
    type: 'force-sync',
    args: {},
  });
  try {
    await spawnEntered.promise;
    const blocked = await authedCategoryPost(port);
    assert.equal(blocked.status, 409);
    assert.equal(categoryWrites, 0);

    spawnedChild.emit('exit', 0);
    await trigger;

    const afterRelease = await authedCategoryPost(port);
    assert.equal(afterRelease.status, 200);
    assert.equal(categoryWrites, 1);
  } finally {
    if (spawnedChild) spawnedChild.emit('exit', -1);
    await trigger.catch(() => {});
    await stop();
  }
});
