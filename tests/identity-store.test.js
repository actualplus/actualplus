'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('node:fs');
const os       = require('node:os');
const path     = require('node:path');
const { createIdentityStore } = require('../actual/identity-store.js');
const { candidateId } = require('../actual/identity.js');
const { emBanco } = require('./_documentos.js');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'identity-store-')), 'identity-candidates.json');
}

test('arquivo ausente devolve documento vazio', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  assert.deepEqual(store.read(), { schemaVersion: 1, candidates: {}, items: {} });
});

test('mergeBatch grava candidato novo com proveniência', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(),
    confirmedDocuments: [],
  });
  const doc = store.read();
  const id = candidateId('22222222222');
  assert.equal(doc.candidates[id].digits, '22222222222');
  assert.deepEqual(doc.candidates[id].institutionNames, ['CEF']);
  assert.deepEqual(doc.candidates[id].itemIds, ['item-1']);
  assert.equal(doc.candidates[id].dismissed, false);
});

test('mesmo documento em dois itens: institutionNames/itemIds acumulam sem duplicar', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  store.mergeBatch({
    attemptedAt: '2026-08-25T11:00:00.000Z',
    foundByItem: new Map([['item-2', { institutionName: 'Mercado Pago', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  const id = candidateId('22222222222');
  const doc = store.read();
  assert.deepEqual(doc.candidates[id].institutionNames, ['CEF', 'Mercado Pago']);
  assert.deepEqual(doc.candidates[id].itemIds, ['item-1', 'item-2']);
  assert.equal(doc.candidates[id].firstSeenAt, '2026-08-25T10:00:00.000Z');
  assert.equal(doc.candidates[id].lastSeenAt, '2026-08-25T11:00:00.000Z');
});

test('documento já em confirmedDocuments NUNCA vira/permanece candidato', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: ['22222222222'],
  });
  assert.deepEqual(store.read().candidates, {});
});

test('confirmedDocuments PRUNA candidato pendente que foi confirmado por outro caminho', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  assert.notEqual(Object.keys(store.read().candidates).length, 0);
  store.mergeBatch({
    attemptedAt: '2026-08-25T11:00:00.000Z',
    foundByItem: new Map(), failures: new Map(), confirmedDocuments: ['22222222222'],
  });
  assert.deepEqual(store.read().candidates, {});
});

test('dismissed sobrevive a um novo mergeBatch com o mesmo documento', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  const id = candidateId('22222222222');
  store.dismiss(id);
  store.mergeBatch({
    attemptedAt: '2026-08-25T12:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  assert.equal(store.read().candidates[id].dismissed, true);
});

test('falha de um item não apaga candidatos de outro item', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  store.mergeBatch({
    attemptedAt: '2026-08-25T11:00:00.000Z',
    foundByItem: new Map(), failures: new Map([['item-2', 'unavailable']]), confirmedDocuments: [],
  });
  const id = candidateId('22222222222');
  assert.ok(store.read().candidates[id]);
  assert.equal(store.read().items['item-2'].lastAttemptState, 'unavailable');
});

test('dismiss de id desconhecido devolve false, não lança', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  assert.equal(store.dismiss('inexistente'), false);
});

test('remove apaga o candidato; remove de id desconhecido devolve false', () => {
  const store = createIdentityStore(emBanco(tmpFile()));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  const id = candidateId('22222222222');
  assert.equal(store.remove(id), true);
  assert.deepEqual(store.read().candidates, {});
  assert.equal(store.remove(id), false);
});

test('a gravação não cria o JSON legado', () => {
  const filePath = tmpFile();
  const store = createIdentityStore(emBanco(filePath));
  store.mergeBatch({
    attemptedAt: '2026-08-25T10:00:00.000Z',
    foundByItem: new Map([['item-1', { institutionName: 'CEF', candidates: [{ digits: '22222222222', documentType: 'CPF' }] }]]),
    failures: new Map(), confirmedDocuments: [],
  });
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
});

test('JSON corrompido no disco devolve documento vazio, não derruba o processo', () => {
  const filePath = tmpFile();
  fs.writeFileSync(filePath, '{not json', { mode: 0o600 });
  const warnings = [];
  const store = createIdentityStore(emBanco(filePath, { onWarning: m => warnings.push(m) }));
  assert.deepEqual(store.read(), { schemaVersion: 1, candidates: {}, items: {} });
  assert.equal(warnings.length, 1);
});
