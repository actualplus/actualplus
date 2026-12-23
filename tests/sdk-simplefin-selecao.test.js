'use strict';
// @ts-check
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-simplefin-'));
const dbPath  = path.join(tmpRoot, 'db.sqlite');
process.env.AB_DATA_DIR = path.join(tmpRoot, 'actual-budget');
fs.mkdirSync(process.env.AB_DATA_DIR, { recursive: true });
process.env.AB_BUDGET_ID = 'budget-simplefin-test';

const sdkPath    = require.resolve('../actual/sdk.js');
const dbModPath  = require.resolve('../actual/db.js');
const configPath = require.resolve('../config/config.js');
const apiPath    = require.resolve('@actual-app/api');

/** @type {string[]} */
let chamadas = [];
/** @type {Set<string>} */
let lentas = new Set();

const mockApi = {
  init: async () => {},
  getBudgets: async () => [{ id: 'local-id', groupId: 'test-budget-id', name: 'B', state: 'local' }],
  downloadBudget: async () => {},
  shutdown: async () => {},
  runBankSync: async ({ accountId }) => {
    chamadas.push(accountId);
    if (lentas.has(accountId)) throw Object.assign(new Error('network-failure'), { reason: 'network-failure' });
  },
};

/** @param {Array<[string, string, string]>} contas [id, nome, provedor] */
function carregarSdk(contas, pluggy = []) {
  const db = new Database(dbPath);
  db.exec(`
    DROP TABLE IF EXISTS accounts; DROP TABLE IF EXISTS transactions;
    CREATE TABLE accounts (id TEXT, name TEXT, account_sync_source TEXT, closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, acct TEXT, amount INTEGER, date INTEGER, notes TEXT,
      imported_description TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, transferred_id TEXT);
  `);
  const ins = db.prepare('INSERT INTO accounts (id, name, account_sync_source) VALUES (?, ?, ?)');
  for (const [id, nome, fonte] of contas) ins.run(id, nome, fonte);
  db.close();
  chamadas = []; lentas = new Set();
  delete require.cache[configPath];
  delete require.cache[dbModPath];
  delete require.cache[sdkPath];
  require.cache[apiPath] = /** @type {any} */ ({ exports: mockApi });
  const config = require('../config/config.js');
  config.actualBudget.directDbPath = dbPath;
  config.actualBudget.accounts = contas.map(([id, name]) => ({ id, name }));
  config.pluggy.accounts = pluggy;
  return /** @type {any} */ (require('../actual/sdk.js'));
}

test('timeout do SimpleFIN não adia conta GoCardless/Akahu/local nem usa ausência em pluggy.accounts', async () => {
  const sdk = carregarSdk([
    ['sf1', 'Cartão Dólar (USD)', 'simplefin'],
    ['gc', 'Banco GC', 'gocardless'],
    ['ak', 'Banco Akahu', 'akahu'],
    ['loc', 'Carteira', ''],
    ['sf2', 'Conta em Dólar (USD)', 'simplefin'],
  ], ['Conta B']);
  lentas.add('sf1');
  const r = await sdk.runBankSync();
  assert.deepEqual(chamadas, ['sf1', 'gc', 'ak', 'loc'], 'só a conta SimpleFIN seguinte é adiada');
  assert.deepEqual(r.failed.map(f => f.name), ['Cartão Dólar (USD)', 'Conta em Dólar (USD)']);
});

test('conta SimpleFIN que estourou o timeout não bloqueia as seguintes no ciclo seguinte', async () => {
  const sdk = carregarSdk([
    ['sf1', 'Cartão Dólar (USD)', 'simplefin'],
    ['sf2', 'Conta em Dólar (USD)', 'simplefin'],
    ['sf3', 'Cartão Exterior (USD)', 'simplefin'],
  ]);
  lentas.add('sf1');
  await sdk.runBankSync();
  assert.deepEqual(chamadas, ['sf1'], 'ciclo 1: as demais ficam adiadas');
  chamadas = [];
  const r = await sdk.runBankSync();
  assert.ok(chamadas.includes('sf2') && chamadas.includes('sf3'), `ciclo 2 sincroniza as saudáveis: ${chamadas}`);
  assert.equal(chamadas[0], 'sf2', 'a conta que estourou deixa de abrir o ciclo');
  assert.deepEqual(r.failed.map(f => f.name), ['Cartão Dólar (USD)']);
});
