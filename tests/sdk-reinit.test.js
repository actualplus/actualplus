'use strict';
// @ts-check
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const tmpRoot    = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-reinit-'));
const tmpDataDir = path.join(tmpRoot, 'actual-budget');
fs.mkdirSync(tmpDataDir, { recursive: true });
fs.writeFileSync(path.join(tmpDataDir, 'db.sqlite'), 'sentinel');
process.env.AB_DATA_DIR = tmpDataDir;
process.env.AB_BUDGET_ID = 'budget-lifecycle-test';

const sdkPath    = require.resolve('../actual/sdk.js');
const configPath = require.resolve('../config/config.js');
const apiPath    = require.resolve('@actual-app/api');

let _initCalls    = 0;
let _downloadCalls = 0;
let _loadBudgetCalls = 0;
let _loadedBudgetIds = [];
let _downloadedSyncIds = [];
let _getBudgetsCalls = 0;
let _localBudgetId = 'local-budget-directory-id';
let _syncId = 'test-budget-id';
let _budgetName = 'Lifecycle Budget';
let _budgets = [];
let _catalogAvailable = true;
let _shutdownDeferred = null;

const mockApi = {
  init: async () => { _initCalls++; },
  getBudgets: async () => {
    _getBudgetsCalls++;
    if (!_catalogAvailable) throw new Error('local catalog unavailable before redownload');
    return _budgets;
  },
  downloadBudget: async syncId => {
    _downloadCalls++;
    _downloadedSyncIds.push(syncId);
    if (syncId !== _syncId) throw new Error(`expected sync id ${_syncId}, received ${syncId}`);
    _catalogAvailable = true;
    _budgets = [
      { id: _localBudgetId, groupId: _syncId, name: _budgetName, state: 'local' },
      { cloudFileId: 'cloud-file-id', groupId: _syncId, name: _budgetName, state: 'remote' },
    ];
  },
  loadBudget: async budgetId => {
    _loadBudgetCalls++;
    _loadedBudgetIds.push(budgetId);
    if (budgetId !== _localBudgetId) {
      throw new Error(`loadBudget requires local id ${_localBudgetId}, received ${budgetId}`);
    }
  },
  shutdown: async () => {
    if (_shutdownDeferred) await _shutdownDeferred.promise;
  },
};

function makeDeferred() {
  /** @type {(value?: any) => void} */
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function loadFreshSdk() {
  _initCalls = 0;
  _downloadCalls = 0;
  _loadBudgetCalls = 0;
  _loadedBudgetIds = [];
  _downloadedSyncIds = [];
  _getBudgetsCalls = 0;
  _localBudgetId = 'local-budget-directory-id';
  _syncId = 'test-budget-id';
  _budgetName = 'Lifecycle Budget';
  _budgets = [];
  _catalogAvailable = true;
  _shutdownDeferred = null;
  fs.mkdirSync(tmpDataDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDataDir, 'db.sqlite'), 'sentinel');

  try { delete require.cache[configPath]; } catch {}
  try { delete require.cache[sdkPath]; } catch {}

  /** @type {any} */
  const cacheEntry = { exports: mockApi };
  require.cache[apiPath] = cacheEntry;

  return /** @type {any} */ (require('../actual/sdk.js'));
}

test('stabilizeActualAPI baixa novamente quando o singleton já estava aberto', async () => {
  // Fails if application backup can be based on a stale already-open SDK cache.
  const sdk = loadFreshSdk();
  const first = await sdk.stabilizeActualAPI();
  const second = await sdk.stabilizeActualAPI();
  assert.equal(first, second);
  assert.equal(_initCalls, 1);
  assert.equal(_downloadCalls, 2);
  assert.equal(_loadBudgetCalls, 0);
});

test('loadActualAPIFromCache reabre o budget local sem download remoto', async () => {
  // Fails if the sync/group ID is incorrectly passed to loadBudget instead of the local directory ID.
  const sdk = loadFreshSdk();
  await sdk.stabilizeActualAPI();
  await sdk.shutdown();
  _initCalls = 0;
  _downloadCalls = 0;
  _loadBudgetCalls = 0;

  const reopened = await sdk.loadActualAPIFromCache();

  assert.equal(reopened, mockApi);
  assert.equal(_initCalls, 1);
  assert.equal(_loadBudgetCalls, 1);
  assert.deepEqual(_loadedBudgetIds, ['local-budget-directory-id']);
  assert.equal(_downloadCalls, 0);
});

test('cache-only reopen resolves distinct local ID when budget is configured by name', async () => {
  // Fails if name resolution conflates the matching budget's groupId with its local id.
  const sdk = loadFreshSdk();
  const config = require('../config/config.js');
  config.actualBudget.budgetId = '';
  config.actualBudget.budgetName = _budgetName;
  _syncId = 'named-budget-sync-id';
  _localBudgetId = 'named-budget-local-id';
  _budgets = [
    { cloudFileId: 'cloud-file-id', groupId: _syncId, name: _budgetName, state: 'remote' },
  ];

  await sdk.stabilizeActualAPI();
  await sdk.shutdown();
  const catalogCallsAfterStabilize = _getBudgetsCalls;
  _downloadCalls = 0;
  _loadedBudgetIds = [];
  await sdk.loadActualAPIFromCache();

  assert.deepEqual(_downloadedSyncIds, [_syncId]);
  assert.deepEqual(_loadedBudgetIds, ['named-budget-local-id']);
  assert.equal(_getBudgetsCalls, catalogCallsAfterStabilize);
  assert.equal(_downloadCalls, 0);
});

test('cache clear discards stale local ID and reopens the recreated local budget', async () => {
  // Fails if reinit preserves a local directory ID that was invalidated by clearBudgetCache.
  const sdk = loadFreshSdk();
  await sdk.loadActualAPI();
  await sdk._requestReinit();

  _localBudgetId = 'recreated-local-budget-id';
  _budgets = [{ cloudFileId: 'cloud-file-id', groupId: _syncId, name: _budgetName, state: 'remote' }];
  await sdk.loadActualAPI();
  await sdk.shutdown();
  _loadedBudgetIds = [];
  await sdk.loadActualAPIFromCache();

  assert.deepEqual(_loadedBudgetIds, ['recreated-local-budget-id']);
});

test('name-config reinit preserves sync ID until a new local budget exists', async () => {
  // Fails if clearBudgetCache erases the resolved group ID and requires a now-empty local catalog before redownload.
  const sdk = loadFreshSdk();
  const config = require('../config/config.js');
  config.actualBudget.budgetId = '';
  config.actualBudget.budgetName = _budgetName;
  _syncId = 'named-reinit-sync-id';
  _localBudgetId = 'named-original-local-id';
  _budgets = [{ cloudFileId: 'cloud-file-id', groupId: _syncId, name: _budgetName, state: 'remote' }];
  await sdk.stabilizeActualAPI();
  await sdk._requestReinit();

  _localBudgetId = 'named-recreated-local-id';
  _budgets = [];
  _catalogAvailable = false;
  await sdk.stabilizeActualAPI();
  await sdk.shutdown();
  _loadedBudgetIds = [];
  await sdk.loadActualAPIFromCache();

  assert.deepEqual(_downloadedSyncIds, [_syncId, _syncId]);
  assert.deepEqual(_loadedBudgetIds, ['named-recreated-local-id']);
});

test('_requestReinit: clears the cache directory after shutdown completes', async () => {
  const sdk = loadFreshSdk();

  await sdk.loadActualAPI();
  assert.equal(_initCalls, 1);
  assert.equal(_downloadCalls, 1);
  assert.ok(fs.existsSync(path.join(tmpDataDir, 'db.sqlite')), 'cache file should exist after init');

  const deferred = makeDeferred();
  _shutdownDeferred = deferred;

  const reinitPromise = sdk._requestReinit();
  await new Promise(r => setImmediate(r));

  assert.ok(
    fs.existsSync(path.join(tmpDataDir, 'db.sqlite')),
    'cache file should still exist while shutdown is in flight'
  );

  deferred.resolve();
  await reinitPromise;

  assert.equal(
    fs.existsSync(path.join(tmpDataDir, 'db.sqlite')),
    false,
    'cache file should be gone after _requestReinit completes'
  );
});

test('loadActualAPI: blocks on in-flight _reinitPromise before re-init', async () => {
  const sdk = loadFreshSdk();

  await sdk.loadActualAPI();
  assert.equal(_initCalls, 1);
  assert.equal(_downloadCalls, 1);

  const deferred = makeDeferred();
  _shutdownDeferred = deferred;

  const reinitPromise = sdk._requestReinit();
  await new Promise(r => setImmediate(r));

  _initCalls = 0;
  _downloadCalls = 0;

  const secondLoad = sdk.loadActualAPI();

  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));

  assert.equal(_initCalls, 0, 'second loadActualAPI must not call init while reinit is pending');
  assert.equal(_downloadCalls, 0, 'second loadActualAPI must not call download while reinit is pending');

  deferred.resolve();
  await Promise.all([reinitPromise, secondLoad]);

  assert.equal(_initCalls, 1, 'second loadActualAPI should re-init after reinit completes');
  assert.equal(_downloadCalls, 1, 'second loadActualAPI should re-download after reinit completes');
});

test('cleanup', () => {
  try { delete require.cache[apiPath]; } catch {}
  try { delete require.cache[configPath]; } catch {}
  try { delete require.cache[sdkPath]; } catch {}
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('configuração incompleta não inicializa o SDK', async () => {
  // Durante a Configuração inicial o teste de conexão usa o mesmo módulo do SDK;
  // uma rota de dados que o inicializasse ao mesmo tempo derrubaria o teste.
  const sdk = loadFreshSdk();
  const config = require('../config/config.js');
  const previous = config.setupNeeded;
  config.setupNeeded = true;
  try {
    await assert.rejects(sdk.loadActualAPI(), /Configuração inicial/);
    await assert.rejects(sdk.loadActualAPIFromCache(), /Configuração inicial/);
    assert.equal(_initCalls, 0);
  } finally { config.setupNeeded = previous; }
});

test('consulta somente leitura não abre o orçamento nem conecta', async () => {
  const sdk = loadFreshSdk();
  const { runReadOnlyDomain } = require('../lib/escopo-leitura.js');
  await assert.rejects(runReadOnlyDomain(() => sdk.loadActualAPI()), { code: 'READONLY_UNAVAILABLE' });
  assert.equal(_initCalls, 0);
  assert.equal(_downloadCalls, 0);
});

test('consulta somente leitura usa o orçamento que o daemon já abriu', async () => {
  const sdk = loadFreshSdk();
  const { runReadOnlyDomain } = require('../lib/escopo-leitura.js');
  const opened = await sdk.loadActualAPI();
  assert.equal(await runReadOnlyDomain(() => sdk.loadActualAPI()), opened);
  assert.equal(_initCalls, 1);
  assert.equal(_downloadCalls, 1);
  await sdk.shutdown();
});
