'use strict';
// Saldo compensado × pendente e último lançamento por conta: a leitura que o MCP usa para
// preencher `clearedBalance`, `unclearedBalance` e `lastTransactionDate` sem tocar no
// relatório da tela.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { fetchAccountFlowDetails } = require('../actual/account-balances.js');

function setupDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, acct TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, cleared INTEGER
    );
  `);
  return db;
}

function insert(db, { id, amount, date, acct = 'a1', cleared = 1, tombstone = 0, isParent = 0 }) {
  db.prepare('INSERT INTO transactions (id, amount, date, acct, tombstone, isParent, cleared) VALUES (?,?,?,?,?,?,?)')
    .run(id, amount, date, acct, tombstone, isParent, cleared);
}

test('compensado é cleared; pendente é o resto, no corte do saldo', () => {
  const db = setupDb();
  try {
    insert(db, { id: 't1', amount: 80000, date: 20260601, cleared: 1 });
    insert(db, { id: 't2', amount: 20000, date: 20260610, cleared: 0 });
    insert(db, { id: 't3', amount: 5000, date: 20260611, cleared: null });
    insert(db, { id: 't4', amount: 99999, date: 20260613, cleared: 1, acct: 'a2' }); // depois do corte
    insert(db, { id: 't5', amount: 77777, date: 20260601, tombstone: 1 });
    insert(db, { id: 't6', amount: 66666, date: 20260601, isParent: 1 });
    const details = fetchAccountFlowDetails({ today: '2026-06-12' }, db);
    assert.deepEqual(details.get('a1'), { clearedBalance: 80000, unclearedBalance: 25000, lastTransactionDate: '2026-06-11' });
    assert.deepEqual(details.get('a2'), { clearedBalance: 0, unclearedBalance: 0, lastTransactionDate: '2026-06-13' },
      'conta sem lançamento no corte ainda tem a data do livro');
    assert.equal(details.get('nao-existe'), undefined);
  } finally { db.close(); }
});

test('corte acompanha a tela: conta fora do orçamento soma o mês inteiro', () => {
  const db = setupDb();
  try {
    insert(db, { id: 'on', amount: 10000, date: 20260620, cleared: 1 });
    insert(db, { id: 'off', amount: 30000, date: 20260620, cleared: 1, acct: 'off1' });
    const details = fetchAccountFlowDetails({ today: '2026-06-12', offBudgetIds: new Set(['off1']) }, db);
    assert.deepEqual(details.get('a1'), { clearedBalance: 0, unclearedBalance: 0, lastTransactionDate: '2026-06-20' });
    assert.deepEqual(details.get('off1'), { clearedBalance: 30000, unclearedBalance: 0, lastTransactionDate: '2026-06-20' });
  } finally { db.close(); }
});

test('pendente inclui cleared nulo; data é a do livro inteiro (inclusive futura)', () => {
  const db = setupDb();
  try {
    insert(db, { id: 'f1', amount: -3000, date: 20260701, cleared: 1 });
    insert(db, { id: 'f2', amount: -2000, date: 20260620, cleared: null });
    const details = fetchAccountFlowDetails({ today: '2026-06-12' }, db);
    assert.deepEqual(details.get('a1'), { clearedBalance: 0, unclearedBalance: 0, lastTransactionDate: '2026-07-01' });
  } finally { db.close(); }
});
