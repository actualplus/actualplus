'use strict';
require('./_setup');
const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert    = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'installments-store-'));
const filePath = path.join(tmp, 'installments.json');
const { createInstallmentsStore, emptyDocument } = require('../actual/installments-store.js');
const { emBanco } = require('./_documentos.js');

const details = (billId = null) => ({ purchaseDate: '2026-10-10', billId, billForecastDate: '2026-11' });

test.afterEach(() => { for (const name of fs.readdirSync(tmp)) fs.unlinkSync(path.join(tmp, name)); });

test('sucesso substitui a conta inteira; falha preserva o último válido', () => {
  const store = createInstallmentsStore(emBanco(filePath));
  store.recordBatch({ attemptedAt: '2026-10-10T10:00:00.000Z',
    successes: new Map([['card', { 'p-1': details(), 'p-2': details('bill-1') }]]), failures: new Map() });
  store.recordBatch({ attemptedAt: '2026-10-10T11:00:00.000Z',
    successes: new Map([['card', { 'p-2': details('bill-1') }]]), failures: new Map() });
  assert.deepEqual(Object.keys(store.read().accounts.card.transactions), ['p-2']);
  store.recordBatch({ attemptedAt: '2026-10-10T12:00:00.000Z', successes: new Map(), failures: new Map([['card', 'unavailable']]) });
  const entry = store.read().accounts.card;
  assert.equal(entry.transactions['p-2'].billId, 'bill-1');
  assert.equal(entry.lastAttemptState, 'unavailable');
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
});

test('documento inválido vira cache vazio e escrita inválida lança', () => {
  const warnings = [];
  const store = createInstallmentsStore(emBanco(filePath, { onWarning: message => warnings.push(message) }));
  assert.deepEqual(createInstallmentsStore(emBanco(path.join(tmp, 'nao-existe.json'))).read(), emptyDocument());
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, accounts: { card: { transactions: { x: { purchaseDate: 'ontem' } },
    lastAttemptAt: null, lastAttemptState: 'success' } } }));
  assert.deepEqual(store.read(), emptyDocument());
  assert.equal(warnings.length, 1);
  assert.throws(() => store.recordBatch({ attemptedAt: '2026-10-10T10:00:00.000Z',
    successes: new Map([['card', { x: { ...details(), billForecastDate: '2026-13' } }]]), failures: new Map() }), TypeError);
  assert.throws(() => store.recordBatch({ attemptedAt: '2026-10-10T10:00:00.000Z',
    successes: new Map(), failures: new Map([['card', 'not-found']]) }), TypeError);
});
