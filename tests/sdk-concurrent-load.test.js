'use strict';
// @ts-check
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const tmpRoot    = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-concurrent-'));
const tmpDataDir = path.join(tmpRoot, 'actual-budget');
fs.mkdirSync(tmpDataDir, { recursive: true });
process.env.AB_DATA_DIR = tmpDataDir;
process.env.AB_BUDGET_ID = 'budget-concurrent-test';

const sdkPath    = require.resolve('../actual/sdk.js');
const configPath = require.resolve('../config/config.js');
const apiPath    = require.resolve('@actual-app/api');

let initCalls = 0;
let downloadCalls = 0;
let emAndamento = 0;
let pico = 0;
let falharInit = 0;

const mockApi = {
  init: async () => {
    initCalls++;
    await new Promise(r => setTimeout(r, 20));
    if (falharInit > 0) { falharInit--; throw new Error('servidor fora'); }
  },
  getBudgets: async () => [{ id: 'local-id', groupId: 'test-budget-id', name: 'B', state: 'local' }],
  downloadBudget: async () => {
    downloadCalls++;
    emAndamento++;
    pico = Math.max(pico, emAndamento);
    await new Promise(r => setTimeout(r, 20));
    emAndamento--;
  },
  shutdown: async () => {},
};

function loadFreshSdk() {
  initCalls = 0; downloadCalls = 0; emAndamento = 0; pico = 0; falharInit = 0;
  delete require.cache[configPath];
  delete require.cache[sdkPath];
  require.cache[apiPath] = /** @type {any} */ ({ exports: mockApi });
  return /** @type {any} */ (require('../actual/sdk.js'));
}

test('loadActualAPI paralelo faz um único init/downloadBudget e devolve o mesmo objeto', async () => {
  const sdk = loadFreshSdk();
  const [a, b] = await Promise.all([sdk.loadActualAPI(), sdk.loadActualAPI()]);
  assert.equal(a, b);
  assert.equal(initCalls, 1);
  assert.equal(downloadCalls, 1);
});

test('loadActualAPI: falha na primeira carga não é memoizada e a seguinte tenta de novo', async () => {
  const sdk = loadFreshSdk();
  falharInit = 1;
  const [r1, r2] = await Promise.allSettled([sdk.loadActualAPI(), sdk.loadActualAPI()]);
  assert.equal(r1.status, 'rejected');
  assert.equal(r2.status, 'rejected');
  assert.equal(initCalls, 1, 'as duas esperaram a mesma tentativa');
  const ok = await sdk.loadActualAPI();
  assert.equal(ok, mockApi);
  assert.equal(initCalls, 2);
});

test('stabilizeActualAPI durante uma carga em curso não baixa o orçamento em paralelo', async () => {
  const sdk = loadFreshSdk();
  const [a, b] = await Promise.all([sdk.loadActualAPI(), sdk.stabilizeActualAPI()]);
  assert.equal(a, b);
  assert.equal(initCalls, 1);
  assert.equal(pico, 1, 'nunca dois downloadBudget simultâneos');
});

test('shutdown espera a carga pendente: a API não é publicada depois dele', async () => {
  const sdk = loadFreshSdk();
  const originalDownload = mockApi.downloadBudget;
  mockApi.downloadBudget = async () => { await new Promise(r => setTimeout(r, 40)); };
  mockApi.loadBudget = async () => {};
  try {
    const carga = sdk.loadActualAPI();
    await new Promise(r => setTimeout(r, 30)); // init terminou, download em curso
    await sdk.shutdown();
    await carga.catch(() => {});
    // Sem API publicada, a reabertura pelo cache é permitida.
    assert.equal(await sdk.loadActualAPIFromCache(), mockApi);
    await sdk.shutdown();
  } finally {
    mockApi.downloadBudget = originalDownload;
    delete mockApi.loadBudget;
  }
});

test('loadActualAPIFromCache não abre init enquanto a carga pendente se recupera de out-of-sync', async () => {
  const sdk = loadFreshSdk();
  let ativos = 0; let picoInit = 0; let downloads = 0;
  const originalInit = mockApi.init;
  const originalDownload = mockApi.downloadBudget;
  mockApi.init = async () => {
    ativos++; picoInit = Math.max(picoInit, ativos);
    await new Promise(r => setTimeout(r, 20));
    ativos--;
  };
  mockApi.downloadBudget = async () => {
    await new Promise(r => setTimeout(r, 40));
    if (downloads++ === 0) throw new Error('out-of-sync');
  };
  mockApi.loadBudget = async () => {};
  try {
    const carga = sdk.loadActualAPI();
    await new Promise(r => setTimeout(r, 30));
    const desligar = sdk.shutdown();
    const reabrir = sdk.loadActualAPIFromCache();
    await Promise.allSettled([carga, desligar, reabrir]);
    assert.equal(picoInit, 1, 'nunca dois init simultâneos');
    await sdk.shutdown();
  } finally {
    mockApi.init = originalInit;
    mockApi.downloadBudget = originalDownload;
    delete mockApi.loadBudget;
  }
});
