'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const reports = require('../actual/reports.js');

// Schema mínima exigida por _fetchAccountFlow:
//   - id, acct, tombstone, isParent, transferred_id (não usado), date, amount
function _makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE transactions (
      id            TEXT,
      acct          TEXT,
      tombstone     INTEGER DEFAULT 0,
      isParent      INTEGER DEFAULT 0,
      transferred_id TEXT    DEFAULT NULL,
      date          INTEGER,
      amount        INTEGER
    )
  `);
  return db;
}

function _insert(db, id, acct, amount, date, { tombstone = 0, isParent = 0 } = {}) {
  db.prepare(`
    INSERT INTO transactions (id, acct, tombstone, isParent, date, amount)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, acct, tombstone, isParent, date, amount);
}

test('_fetchAccountFlow: exported from actual/reports.js', () => {
  assert.equal(typeof reports._fetchAccountFlow, 'function');
});

// 1. Sem asOfDate → balance = soma de TODAS as txns (all-time)
test('_fetchAccountFlow: no asOfDate returns all-time balance', () => {
  const db = _makeDb();
  _insert(db, 'tx1', 'a1',  100000, 20260601);  // before start
  _insert(db, 'tx2', 'a1',  -30000, 20260615);  // in [start, end)
  _insert(db, 'tx3', 'a1',  500000, 20260705);  // after end
  const result = reports._fetchAccountFlow(db, 'a1', 20260601, 20260701);
  assert.equal(result.balance, 570000);
});

// 2. asOfDate = mid-period → balance = soma de txns com t.date < asOfDate
test('_fetchAccountFlow: asOfDate cuts off future transactions from balance', () => {
  const db = _makeDb();
  _insert(db, 'tx1', 'a1',  100000, 20260601);  // < asOfDate (incluída)
  _insert(db, 'tx2', 'a1',  -30000, 20260615);  // < asOfDate (incluída)
  _insert(db, 'tx3', 'a1',  500000, 20260705);  // >= asOfDate (excluída)
  const result = reports._fetchAccountFlow(db, 'a1', 20260601, 20260701, 20260701);
  assert.equal(result.balance, 70000);
});

// 3. asOfDate antes de todas as txns → balance 0
test('_fetchAccountFlow: asOfDate before all transactions yields zero balance', () => {
  const db = _makeDb();
  _insert(db, 'tx1', 'a1',  100000, 20260601);
  _insert(db, 'tx2', 'a1',  -30000, 20260615);
  const result = reports._fetchAccountFlow(db, 'a1', 20260601, 20260701, 20260101);
  assert.equal(result.balance, 0);
});

// 4. asOfDate NÃO afeta grossIn/grossOut/net (esses continuam respeitando [start, end))
test('_fetchAccountFlow: asOfDate does not affect grossIn/grossOut/net (flow still [start,end))', () => {
  const db = _makeDb();
  _insert(db, 'tx1', 'a1',  100000, 20260601);  // in range, in
  _insert(db, 'tx2', 'a1',  -30000, 20260615);  // in range, out
  _insert(db, 'tx3', 'a1',  500000, 20260705);  // AFTER end — must NOT contribute to flow
  const result = reports._fetchAccountFlow(db, 'a1', 20260601, 20260701, 20260801);
  assert.equal(result.grossIn,  100000);
  assert.equal(result.grossOut,  30000);
  assert.equal(result.net,       70000);
  // Mas balance agora = tudo antes de 20260801 = 100000 - 30000 + 500000 = 570000
  assert.equal(result.balance,   570000);
});

// 5. asOfDate respeita tombstone=0 e isParent (exclui sempre, independente da data)
test('_fetchAccountFlow: tombstoned and parent transactions excluded from balance', () => {
  const db = _makeDb();
  _insert(db, 'tx1', 'a1',  100000, 20260601);
  _insert(db, 'tx2', 'a1',  -30000, 20260615, { tombstone: 1 });  // tombstoned — exluída
  _insert(db, 'tx3', 'a1',  -30000, 20260620, { isParent: 1 });   // parent      — exluída
  const result = reports._fetchAccountFlow(db, 'a1', 20260601, 20260701, 20260801);
  assert.equal(result.balance, 100000);
});

// 6. End-of-month: asOfDate = end deve produzir o mesmo balance que end+0
//    (sanidade: limite de fechamento do mês)
test('_fetchAccountFlow: asOfDate = end matches "balance at end of month" semantics', () => {
  const db = _makeDb();
  _insert(db, 'tx1', 'a1',  100000, 20260601);
  _insert(db, 'tx2', 'a1',  -30000, 20260615);
  _insert(db, 'tx3', 'a1',  -20000, 20260630);  // último dia do mês
  _insert(db, 'tx4', 'a1',   50000, 20260701);  // 1º dia do mês seguinte — fora
  const result = reports._fetchAccountFlow(db, 'a1', 20260601, 20260701, 20260701);
  assert.equal(result.balance, 50000);  // 100000 - 30000 - 20000
});
