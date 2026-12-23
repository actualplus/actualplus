'use strict';
require('./_setup');
const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { createInvestmentsStore, emptyDocument } = require('../actual/investments-store.js');
const { emBanco } = require('./_documentos.js');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'investments-store-')), 'investments.json');
}

const POS = {
  id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: 'CDB',
  netValue: 300000, amountWithdrawal: 300000, dueDate: '2027-01-01',
  gracePeriodEnd: null, rate: 1.02, quantity: 1, updatedAt: '2026-08-19',
};

test('arquivo ausente devolve documento vazio', () => {
  const store = createInvestmentsStore(emBanco(tmpFile()));
  assert.deepEqual(store.read(), emptyDocument());
});

test('recordBatch grava sucesso, marca lastSuccessAt, e read devolve de volta', () => {
  const store = createInvestmentsStore(emBanco(tmpFile()));
  store.recordBatch({ attemptedAt: '2026-08-20T00:00:00Z', successes: new Map([['item-1', [POS]]]), failures: new Map() });
  const doc = store.read();
  assert.equal(doc.items['item-1'].lastAttemptState, 'success');
  assert.equal(doc.items['item-1'].lastSuccessAt, '2026-08-20T00:00:00Z');
  assert.deepEqual(doc.items['item-1'].positions, [POS]);
});

test('falha não apaga o último valor válido nem lastSuccessAt, só lastAttemptState/lastAttemptAt', () => {
  const filePath = tmpFile();
  const store = createInvestmentsStore(emBanco(filePath));
  store.recordBatch({ attemptedAt: '2026-08-20T00:00:00Z', successes: new Map([['item-1', [POS]]]), failures: new Map() });
  store.recordBatch({ attemptedAt: '2026-08-21T00:00:00Z', successes: new Map(), failures: new Map([['item-1', 'unavailable']]) });
  const doc = store.read();
  assert.deepEqual(doc.items['item-1'].positions, [POS]);
  assert.equal(doc.items['item-1'].lastAttemptState, 'unavailable');
  assert.equal(doc.items['item-1'].lastAttemptAt, '2026-08-21T00:00:00Z');
  assert.equal(doc.items['item-1'].lastSuccessAt, '2026-08-20T00:00:00Z');
});

test('item que nunca teve sucesso mantém lastSuccessAt null através de falhas', () => {
  const store = createInvestmentsStore(emBanco(tmpFile()));
  store.recordBatch({ attemptedAt: '2026-08-20T00:00:00Z', successes: new Map(), failures: new Map([['item-1', 'unavailable']]) });
  assert.equal(store.read().items['item-1'].lastSuccessAt, null);
});

test('a gravação não cria o JSON legado', () => {
  const filePath = tmpFile();
  const store = createInvestmentsStore(emBanco(filePath));
  store.recordBatch({ attemptedAt: '2026-08-20T00:00:00Z', successes: new Map([['item-1', [POS]]]), failures: new Map() });
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
});

test('documento corrompido em disco devolve documento vazio, não derruba o processo', () => {
  const filePath = tmpFile();
  fs.writeFileSync(filePath, '{not json');
  const store = createInvestmentsStore(emBanco(filePath));
  assert.deepEqual(store.read(), emptyDocument());
});

test('documento com campo estranho no disco é rejeitado (validação estrita)', () => {
  const filePath = tmpFile();
  fs.writeFileSync(filePath, JSON.stringify({
    schemaVersion: 1,
    items: { 'item-1': { positions: [{ ...POS, ownerTaxNumber: '00000000000' }], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: null } },
  }));
  const store = createInvestmentsStore(emBanco(filePath));
  assert.deepEqual(store.read(), emptyDocument());
});

test('recordBatch recusa posição inválida em vez de gravar documento corrompido', () => {
  const store = createInvestmentsStore(emBanco(tmpFile()));
  assert.throws(() => store.recordBatch({
    attemptedAt: '2026-08-20T00:00:00Z',
    successes: new Map([['item-1', /** @type {any} */ ([{ id: 'x' }])]]),
    failures: new Map(),
  }), TypeError);
});
