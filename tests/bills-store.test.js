'use strict';
require('./_setup');
const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert    = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bills-store-'));
const filePath = path.join(tmp, 'bills.json');
const { createBillsStore, emptyDocument } = require('../actual/bills-store.js');
const { openDatabase } = require('../lib/db.js');

const db = openDatabase(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bills-db-')), 'a.sqlite'));

const billsFor = id => [{ id, dueDate: '2026-08-25', closingDate: '2026-08-10', totalAmount: 20678,
  minimumPaymentAmount: 4000, totalInstallments: 1, payments: [], paidAmount: 0, remainingAmount: 20678 }];

test.afterEach(() => { db.prepare('DELETE FROM documentos').run(); });

test('recordBatch grava por conta e preserva último válido em falha', () => {
  const store = createBillsStore({ filePath, db });
  store.recordBatch({ attemptedAt: '2026-08-25T10:00:00.000Z', successes: new Map([['cc', billsFor('b-1')]]), failures: new Map() });
  store.recordBatch({ attemptedAt: '2026-08-25T11:00:00.000Z', successes: new Map(), failures: new Map([['cc', 'unavailable']]) });
  const doc = store.read();
  assert.equal(doc.accounts.cc.bills[0].id, 'b-1');
  assert.equal(doc.accounts.cc.lastAttemptState, 'unavailable');
});

test('stamp muda a cada gravação', () => {
  const store = createBillsStore({ filePath, db });
  const record = () => store.recordBatch({ attemptedAt: '2026-08-25T10:00:00.000Z', successes: new Map([['cc', billsFor('b-1')]]), failures: new Map() });
  const antes = store.stamp();
  record();
  const depois = store.stamp();
  record();
  assert.equal(new Set([antes, depois, store.stamp()]).size, 3);
});

test('cache ausente devolve documento vazio', () => {
  assert.deepEqual(createBillsStore({ filePath: path.join(tmp, 'nao-existe.json'), db }).read(), emptyDocument());
});
