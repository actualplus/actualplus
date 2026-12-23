'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const { buildAccountInventory, pendingAccounts, suggestedPapel } = require('../actual/account-inventory.js');

/** @param {Array<{id:string,name:string,closed?:number,syncSource?:string|null,pluggyId?:string|null}>} rows */
function makeDb(rows) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE accounts (
    id TEXT, name TEXT, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
    account_sync_source TEXT, account_id TEXT
  );`);
  const ins = db.prepare(
    'INSERT INTO accounts (id, name, tombstone, closed, account_sync_source, account_id) VALUES (?,?,0,?,?,?)'
  );
  for (const r of rows) ins.run(r.id, r.name, r.closed ?? 0, r.syncSource ?? null, r.pluggyId ?? null);
  return db;
}

const CONFIGURED = [{ id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente' }];

const PROFILE_DOC = {
  schemaVersion: 1,
  accounts: {
    'card-pending': {
      profile: {
        schemaVersion: 1, actualAccountId: 'card-pending', pluggyAccountId: 'p-card',
        collectedAt: '2026-08-25T10:00:00.000Z', sourceUpdatedAt: '2026-08-25T10:00:00.000Z',
        source: 'pluggy', kind: 'credit-card', currency: 'BRL', overdraft: null,
        creditCard: { totalLimit: 500000, availableLimit: 200000, usedLimit: 300000,
          flexible: false, customizedLimit: null, lines: [] },
      },
      lastAttemptAt: '2026-08-25T10:00:00.000Z', lastAttemptState: 'success',
    },
  },
};

test('conta configurada aparece marcada, mesmo sem link Pluggy', () => {
  const db = makeDb([{ id: 'cef', name: 'Conta Corrente A' }]);
  const inventory = buildAccountInventory(db, CONFIGURED, { accounts: {} });
  assert.equal(inventory[0].configured.rotulo, 'Conta Corrente A');
  assert.equal(inventory[0].pluggyLinked, false);
  assert.equal(inventory[0].kind, 'unknown');
});

test('conta pendente ligada à Pluggy deriva kind do cache de perfis já coletado', () => {
  const db = makeDb([{ id: 'card-pending', name: 'Visa Nova', syncSource: 'pluggyai', pluggyId: 'p-card' }]);
  const inventory = buildAccountInventory(db, [], PROFILE_DOC);
  assert.equal(inventory[0].configured, null);
  assert.equal(inventory[0].pluggyLinked, true);
  assert.equal(inventory[0].pluggyAccountId, 'p-card');
  assert.equal(inventory[0].kind, 'credit-card');
});

test('conta pendente sem link Pluggy nunca é sondada; kind fica unknown', () => {
  const db = makeDb([{ id: 'manual-1', name: 'Carteira' }]);
  const inventory = buildAccountInventory(db, [], PROFILE_DOC);
  assert.equal(inventory[0].pluggyLinked, false);
  assert.equal(inventory[0].kind, 'unknown');
});

test('conta fechada nunca entra na fila de pendências, configurada ou não', () => {
  const db = makeDb([
    { id: 'cef', name: 'Conta Corrente A', closed: 1 },
    { id: 'closed-new', name: 'Extinta', closed: 1 },
  ]);
  const inventory = buildAccountInventory(db, CONFIGURED, { accounts: {} });
  assert.equal(pendingAccounts(inventory).length, 0);
});

test('pendingAccounts só lista aberta e não configurada', () => {
  const db = makeDb([
    { id: 'cef', name: 'Conta Corrente A' },
    { id: 'nova', name: 'Conta B' },
  ]);
  const inventory = buildAccountInventory(db, CONFIGURED, { accounts: {} });
  const pendentes = pendingAccounts(inventory);
  assert.equal(pendentes.length, 1);
  assert.equal(pendentes[0].id, 'nova');
});

test('papel sugerido nunca é reserva nem investimento', () => {
  assert.equal(suggestedPapel('credit-card'), 'cartao');
  assert.equal(suggestedPapel('bank'), 'corrente');
  assert.equal(suggestedPapel('unknown'), 'corrente');
});
