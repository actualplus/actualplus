'use strict';
// @ts-check
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const tmpDataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-auth-')), 'actual-budget');
fs.mkdirSync(tmpDataDir, { recursive: true });
process.env.AB_DATA_DIR = tmpDataDir;

const sdkPath    = require.resolve('../actual/sdk.js');
const configPath = require.resolve('../config/config.js');
const apiPath    = require.resolve('@actual-app/api');

const KEY = 'actual_' + 'C'.repeat(43);

/** @type {any[]} */
let initArgs = [];
/** @type {Error|null} */
let initError = null;

const mockApi = {
  init: async (/** @type {any} */ args) => { initArgs.push(args); if (initError) throw initError; },
  getBudgets: async () => [{ id: 'local', groupId: 'test-budget-id', name: 'B', state: 'local' }],
  downloadBudget: async () => {},
  loadBudget: async () => {},
  shutdown: async () => {},
};

/** @param {{apiKey?: string, password?: string}} credentials */
function loadSdk(credentials) {
  initArgs = [];
  initError = null;
  delete require.cache[configPath];
  delete require.cache[sdkPath];
  /** @type {any} */
  const entry = { exports: mockApi };
  require.cache[apiPath] = entry;
  const config = require('../config/config.js');
  config.setupNeeded = false;
  config.actualBudget.serverURL = 'https://demo.local';
  config.actualBudget.apiKey = credentials.apiKey ?? '';
  config.actualBudget.password = credentials.password ?? '';
  return /** @type {any} */ (require('../actual/sdk.js'));
}

test('com chave configurada o init usa sessionToken e não envia a senha', async () => {
  const sdk = loadSdk({ apiKey: KEY, password: 'senha-do-servidor' });
  await sdk.stabilizeActualAPI();
  assert.equal(initArgs.length, 1);
  assert.equal(initArgs[0].sessionToken, KEY);
  assert.equal('password' in initArgs[0], false);
});

test('sem chave o init segue usando a senha', async () => {
  const sdk = loadSdk({ password: 'senha-do-servidor' });
  await sdk.stabilizeActualAPI();
  assert.equal(initArgs[0].password, 'senha-do-servidor');
  assert.equal('sessionToken' in initArgs[0], false);
});

test('chave recusada falha com mensagem localizada, sem cair para a senha nem vazar a chave', async () => {
  const sdk = loadSdk({ apiKey: KEY, password: 'senha-do-servidor' });
  initError = Object.assign(new Error(`invalid or expired session token (${KEY})`), { reason: 'token-expired' });
  const logs = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  for (const name of /** @type {const} */ (['log', 'warn', 'error'])) {
    console[name] = (...args) => { logs.push(args.join(' ')); };
  }
  let failure;
  try { await sdk.stabilizeActualAPI(); } catch (e) { failure = e; }
  finally { Object.assign(console, original); }
  assert.ok(failure, 'a abertura do orçamento precisa falhar');
  const expected = require('../lib/i18n.js').createLocaleContext('pt-BR').t('setup:probe.apiKeyRejected');
  assert.equal(failure.message, expected);
  assert.equal(initArgs.length, 1, 'não pode tentar a senha depois da chave');
  assert.equal(`${failure.message}\n${failure.stack}\n${logs.join('\n')}`.includes(KEY), false);
});
