'use strict';
require('./_setup');
const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert    = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'consent-health-store-'));
const filePath = path.join(tmp, 'consent-health.json');
const { createConsentHealthStore, emptyDocument } = require('../actual/consent-health-store.js');
const { emBanco } = require('./_documentos.js');

const status = (itemId, state) => ({
  itemId, institutionName: 'CEF', state, products: ['ACCOUNTS'],
  expiresAt: '2027-01-01T00:00:00.000Z', revokedAt: null, sourceUpdatedAt: '2026-08-25T10:00:00.000Z',
});

test.afterEach(() => {
  for (const name of fs.readdirSync(tmp)) fs.unlinkSync(path.join(tmp, name));
});

test('recordBatch substitui sucesso e preserva último válido em falha', () => {
  const store = createConsentHealthStore(emBanco(filePath));
  store.recordBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    successes: new Map([['item-1', status('item-1', 'connected')]]), failures: new Map(),
  });
  store.recordBatch({
    attemptedAt: '2026-08-25T11:00:00.000Z',
    successes: new Map(), failures: new Map([['item-1', 'unavailable']]),
  });
  const doc = store.read();
  assert.equal(doc.items['item-1'].status.state, 'connected');
  assert.equal(doc.items['item-1'].lastAttemptState, 'unavailable');
});

test('cache corrompido degrada para documento vazio, sem derrubar o processo', () => {
  fs.writeFileSync(filePath, '{quebrado');
  const warnings = [];
  const doc = createConsentHealthStore(emBanco(filePath, { onWarning: m => warnings.push(m) })).read();
  assert.deepEqual(doc, emptyDocument());
  assert.equal(warnings.length, 1);
});

test('a gravação não cria o JSON legado', () => {
  const store = createConsentHealthStore(emBanco(filePath));
  store.recordBatch({ attemptedAt: '2026-08-25T10:00:00.000Z', successes: new Map([['item-1', status('item-1', 'connected')]]), failures: new Map() });
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
  assert.equal(fs.existsSync(`${filePath}.tmp`), false);
});

test('rejeita failure state "success"', () => {
  const store = createConsentHealthStore(emBanco(filePath));
  assert.throws(
    () => store.recordBatch({ attemptedAt: '2026-08-25T10:00:00.000Z', successes: new Map(), failures: new Map([['item-1', 'success']]) }),
    /failure state is invalid/
  );
});

test('rejeita documento com entrada malformada na leitura', () => {
  fs.writeFileSync(filePath, JSON.stringify({
    schemaVersion: 1,
    items: { 'item-1': 'garbage' },
  }), 'utf8');
  const warnings = [];
  const doc = createConsentHealthStore(emBanco(filePath, { onWarning: m => warnings.push(m) })).read();
  assert.deepEqual(doc, emptyDocument());
  assert.equal(warnings.length, 1);
});

test('rejeita documento com ConsentStatus malformado', () => {
  fs.writeFileSync(filePath, JSON.stringify({
    schemaVersion: 1,
    items: {
      'item-1': {
        status: { itemId: 'item-1', institutionName: 'CEF', state: 'invalid-state' },
        lastAttemptAt: '2026-08-25T10:00:00.000Z',
        lastAttemptState: 'success',
      },
    },
  }), 'utf8');
  const warnings = [];
  const doc = createConsentHealthStore(emBanco(filePath, { onWarning: m => warnings.push(m) })).read();
  assert.deepEqual(doc, emptyDocument());
  assert.equal(warnings.length, 1);
});

test('rejeita entrada com campos extras', () => {
  fs.writeFileSync(filePath, JSON.stringify({
    schemaVersion: 1,
    items: {
      'item-1': {
        status: status('item-1', 'connected'),
        lastAttemptAt: '2026-08-25T10:00:00.000Z',
        lastAttemptState: 'success',
        extra: 'campo',
      },
    },
  }), 'utf8');
  const warnings = [];
  const doc = createConsentHealthStore(emBanco(filePath, { onWarning: m => warnings.push(m) })).read();
  assert.deepEqual(doc, emptyDocument());
  assert.equal(warnings.length, 1);
});

test('campos novos persistem, e documento gravado sem eles continua válido', () => {
  const store = createConsentHealthStore(emBanco(filePath));
  const antigo = { schemaVersion: 1, items: { 'item-1': { status: status('item-1', 'connected'),
    lastAttemptAt: '2026-08-25T10:00:00.000Z', lastAttemptState: 'success' } } };
  fs.writeFileSync(filePath, JSON.stringify(antigo));
  assert.equal(store.read().items['item-1'].status.state, 'connected');
  const novo = { ...status('item-2', 'authorization-expiring'), authorizationExpiresAt: '2026-09-01T00:00:00.000Z',
    staleProducts: [{ product: 'creditCards', lastUpdatedAt: null }] };
  store.recordBatch({ attemptedAt: '2026-08-25T11:00:00.000Z', successes: new Map([['item-2', novo]]), failures: new Map() });
  assert.deepEqual(store.read().items['item-2'].status, novo);
  assert.equal(store.read().items['item-1'].status.state, 'connected');
});

test('estados novos de item persistem', () => {
  const store = createConsentHealthStore(emBanco(filePath));
  store.recordBatch({ attemptedAt: '2026-08-25T11:00:00.000Z', failures: new Map(),
    successes: new Map([['a', status('a', 'updating')], ['b', status('b', 'waiting-user-input')]]) });
  assert.deepEqual(['a', 'b'].map(id => store.read().items[id].status.state), ['updating', 'waiting-user-input']);
});

test('pruneTo remove só os itens fora do catálogo e informa quais', () => {
  const store = createConsentHealthStore(emBanco(filePath));
  store.recordBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    successes: new Map([['vivo', status('vivo', 'connected')], ['morto', status('morto', 'error')]]),
    failures: new Map(),
  });
  assert.deepEqual(store.pruneTo(['vivo']), ['morto']);
  assert.deepEqual(Object.keys(store.read().items), ['vivo']);
  assert.deepEqual(store.pruneTo(['vivo']), [], 'repetir não altera nada');
});

test('pruneTo com catálogo vazio não poda nada', () => {
  const store = createConsentHealthStore(emBanco(filePath));
  store.recordBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    successes: new Map([['a', status('a', 'connected')]]), failures: new Map(),
  });
  assert.deepEqual(store.pruneTo([]), []);
  assert.deepEqual(Object.keys(store.read().items), ['a']);
});
