'use strict';
require('./_setup');
const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { createLoansStore, emptyDocument } = require('../actual/loans-store.js');
const { openDatabase } = require('../lib/db.js');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'loans-store-')), 'loans.json');
}

/** Store com banco próprio ao lado do JSON legado. */
function createStore(filePath = tmpFile()) {
  const db = openDatabase(path.join(path.dirname(filePath), 'actualplus.sqlite'));
  return createLoansStore({ filePath, db });
}

const LOAN = {
  id: 'IPOC-1', itemId: 'item-1', institutionName: 'CEF', type: 'FINANCING',
  originalAmount: 2500000000, outstandingBalance: 1800000000, cet: 12.5, interestRate: 0.89,
  termMonths: 360, installmentsPaid: 24, installmentsRemaining: 336, installmentsOverdue: 0,
  contractDate: '2024-01-15', dueDate: '2026-09-10',
};

test('arquivo ausente devolve documento vazio', () => {
  const store = createStore();
  assert.deepEqual(store.read(), emptyDocument());
});

test('recordBatch grava sucesso e read devolve de volta', () => {
  const store = createStore();
  store.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['item-1', [LOAN]]]),
    failures: new Map(),
  });
  const doc = store.read();
  assert.equal(doc.items['item-1'].lastAttemptState, 'success');
  assert.deepEqual(doc.items['item-1'].loans, [LOAN]);
});

test('falha não apaga o último valor válido, só atualiza lastAttemptState', () => {
  const filePath = tmpFile();
  const store = createStore(filePath);
  store.recordBatch({ attemptedAt: new Date().toISOString(), successes: new Map([['item-1', [LOAN]]]), failures: new Map() });
  store.recordBatch({ attemptedAt: new Date().toISOString(), successes: new Map(), failures: new Map([['item-1', 'unavailable']]) });
  const doc = store.read();
  assert.deepEqual(doc.items['item-1'].loans, [LOAN]);
  assert.equal(doc.items['item-1'].lastAttemptState, 'unavailable');
});

test('JSON legado é importado e a gravação seguinte não o reescreve', () => {
  const filePath = tmpFile();
  const legado = JSON.stringify({
    schemaVersion: 1,
    items: { 'item-1': { loans: [LOAN], lastAttemptAt: null, lastAttemptState: 'success' } },
  });
  fs.writeFileSync(filePath, legado);
  const store = createStore(filePath);
  store.recordBatch({ attemptedAt: new Date().toISOString(), successes: new Map(), failures: new Map([['item-1', 'unavailable']]) });
  assert.deepEqual(store.read().items['item-1'].loans, [LOAN]);
  assert.equal(fs.readFileSync(filePath, 'utf8'), legado);
});

test('documento corrompido em disco devolve documento vazio, não derruba o processo', () => {
  const filePath = tmpFile();
  fs.writeFileSync(filePath, '{not json');
  const store = createStore(filePath);
  assert.deepEqual(store.read(), emptyDocument());
});

test('documento com campo estranho no disco é rejeitado (validação estrita)', () => {
  const filePath = tmpFile();
  fs.writeFileSync(filePath, JSON.stringify({
    schemaVersion: 1,
    items: { 'item-1': { loans: [{ ...LOAN, ownerTaxNumber: '00000000000' }], lastAttemptAt: null, lastAttemptState: 'success' } },
  }));
  const store = createStore(filePath);
  assert.deepEqual(store.read(), emptyDocument());
});

test('recordBatch recusa Loan inválido em vez de gravar documento corrompido', () => {
  const store = createStore();
  assert.throws(() => store.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['item-1', /** @type {any} */ ([{ id: 'x' }])]]),
    failures: new Map(),
  }), TypeError);
});
