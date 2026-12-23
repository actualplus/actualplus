'use strict';
require('./_setup');

/** Vínculo do Actual+ (`pluggy.vinculos`) primeiro, vínculo do Actual como reserva. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { listPluggyAccounts, checkBalanceDrift } = require('../actual/balance-check.js');

const HOJE = 20260817;

/**
 * Banco mínimo com o schema que a checagem consulta.
 * @param {Array<object>} contas
 * @param {Array<object>} transacoes
 */
function bancoCom(contas, transacoes = []) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (
      id TEXT, name TEXT, account_id TEXT, account_sync_source TEXT,
      offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, acct TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0
    );
  `);
  const insConta = db.prepare(`
    INSERT INTO accounts (id, name, account_id, account_sync_source, closed, tombstone)
    VALUES (@id, @name, @pluggyId, @source, @closed, @tombstone)
  `);
  for (const c of contas) {
    insConta.run({
      pluggyId: null, source: 'pluggyai', closed: 0, tombstone: 0, ...c,
    });
  }
  const insTxn = db.prepare(`
    INSERT INTO transactions (id, amount, date, acct, tombstone, isParent)
    VALUES (@id, @amount, @date, @acct, @tombstone, @isParent)
  `);
  let seq = 0;
  for (const t of transacoes) {
    insTxn.run({ id: `t${++seq}`, date: HOJE, tombstone: 0, isParent: 0, ...t });
  }
  return db;
}

/**
 * Snapshot completo da coleta compartilhada, com saldo em REAIS.
 * @param {number} reais
 * @param {string} [type]
 * @returns {PluggyAccountSnapshot}
 */
function saldoBanco(reais, type = 'BANK') {
  return {
    id: 'fixture-account', balance: reais, type, subtype: 'CHECKING_ACCOUNT',
    currencyCode: 'BRL', updatedAt: null, bankData: null, creditData: null,
  };
}

test('listPluggyAccounts: sem vínculo do Actual+ mantém o vínculo do Actual', () => {
  const db = bancoCom([{ id: 'b1', name: 'Itaú', pluggyId: 'p1' }]);
  assert.deepEqual(listPluggyAccounts(db, {}).map(a => [a.id, a.pluggyId]), [['b1', 'p1']]);
  db.close();
});

test('listPluggyAccounts: conta sem vínculo no Actual entra pelo vínculo do Actual+', () => {
  const db = bancoCom([{ id: 'b1', name: 'Itaú', source: null }]);
  assert.deepEqual(listPluggyAccounts(db, { p9: 'b1' }).map(a => [a.id, a.pluggyId]), [['b1', 'p9']]);
  db.close();
});

test('listPluggyAccounts: o vínculo do Actual+ vence o do Actual na mesma conta', () => {
  const db = bancoCom([{ id: 'b1', name: 'Itaú', pluggyId: 'velho' }]);
  assert.deepEqual(listPluggyAccounts(db, { novo: 'b1' }).map(a => a.pluggyId), ['novo']);
  db.close();
});

test('listPluggyAccounts: vínculo para conta fechada ou apagada é ignorado', () => {
  const db = bancoCom([{ id: 'b1', name: 'A', source: null, closed: 1 }, { id: 'b2', name: 'B', source: null, tombstone: 1 }]);
  assert.deepEqual(listPluggyAccounts(db, { p1: 'b1', p2: 'b2', p3: 'nao-existe' }), []);
  db.close();
});

test('checkBalanceDrift: compara o saldo da conta vinculada só no Actual+', () => {
  const db = bancoCom([{ id: 'b1', name: 'Itaú', source: null }], [{ acct: 'b1', amount: -1000 }]);
  const check = checkBalanceDrift(new Map([['p9', saldoBanco(-10)]]),
    { db, todayInt: HOJE, vinculos: { p9: 'b1' } });
  db.close();
  assert.equal(check.compared, 1);
  assert.equal(check.ok, true);
});

test('checkBalanceDrift: sem vínculo do Actual+ segue pelo vínculo do Actual', () => {
  const db = bancoCom([{ id: 'b1', name: 'Itaú', pluggyId: 'p1' }], [{ acct: 'b1', amount: -2000 }]);
  const check = checkBalanceDrift(new Map([['p1', saldoBanco(-10)]]), { db, todayInt: HOJE, vinculos: {} });
  db.close();
  assert.equal(check.compared, 1);
  assert.equal(check.drifts.length, 1);
});

test('checkBalanceDrift: saldo remapeado para outra conta não é comparado duas vezes', () => {
  const db = bancoCom(
    [{ id: 'b1', name: 'Antiga', pluggyId: 'p1' }, { id: 'b2', name: 'Nova', source: null }],
    [{ acct: 'b1', amount: -5000 }, { acct: 'b2', amount: -1000 }]);
  const check = checkBalanceDrift(new Map([['p1', saldoBanco(-10)]]),
    { db, todayInt: HOJE, vinculos: { p1: 'b2' } });
  db.close();
  assert.equal(check.compared, 1);
  assert.deepEqual(check.drifts, []);
});
