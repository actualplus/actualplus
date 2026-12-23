'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const sdk    = require('../actual/sdk.js');
const config = require('../config/config.js');

// Em dry-run, `_runBankSync` só loga por conta e devolve o shape vazio — sem
// tocar o SDK do Actual. Basta para exercitar o filtro por ID.
sdk.configure({ dryRun: true });

const originalAccounts = config.actualBudget.accounts;

test.afterEach(() => { config.actualBudget.accounts = originalAccounts; });

test('runBankSyncForAccountId resolve o nome pelo ID e sincroniza só essa conta', async () => {
  config.actualBudget.accounts = [
    { id: 'a1', name: 'Conta B' },
    { id: 'a2', name: 'Conta Corrente A' },
  ];
  const logs = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => { logs.push(String(chunk)); return true; };
  try {
    const r = await sdk.runBankSyncForAccountId('a1');
    assert.deepEqual(r, { failed: [], newTransactions: [], attempted: [] });
  } finally {
    process.stderr.write = origWrite;
  }
  const texto = logs.join('');
  assert.match(texto, /Conta B dry-run/);
  assert.doesNotMatch(texto, /Conta Corrente A dry-run/);
});

test('runBankSyncForAccountId lança para ID desconhecido', async () => {
  config.actualBudget.accounts = [{ id: 'a1', name: 'Conta B' }];
  await assert.rejects(
    () => sdk.runBankSyncForAccountId('nao-existe'),
    /não está configurada em \/configuracao/,
  );
});
