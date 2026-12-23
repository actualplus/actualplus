'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { emBanco, linha, bancoDe } = require('./_documentos.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'financial-profile-store-'));
const filePath = path.join(tmp, 'financial-profiles.json');
const {
  createFinancialProfileStore, emptyDocument, mergeFinancialProfileBatch,
} = require('../actual/financial-profile-store.js');

/** @param {string} actualAccountId @param {number} contracted @returns {FinancialProfile} */
function profile(actualAccountId, contracted) {
  return {
    schemaVersion: 1, actualAccountId, pluggyAccountId: `pluggy-${actualAccountId}`,
    collectedAt: '2026-08-24T10:00:00.000Z', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
    source: 'pluggy', kind: 'bank', currency: 'BRL',
    overdraft: { contracted, used: 0, unarranged: 0 }, creditCard: null,
  };
}
const profileA = profile('a', 100000);
const profileANew = profile('a', 200000);
const profileB = profile('b', 300000);
const persisted = value => {
  const { pluggyAccountId: _pluggyAccountId, ...stored } = value;
  return stored;
};
const batchWith = oneProfile => ({
  attemptedAt: '2026-08-24T10:00:00.000Z',
  successes: new Map([[oneProfile.actualAccountId, oneProfile]]), failures: new Map(),
});

test.afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
});

test('recordBatch substitui sucessos e preserva perfil em falhas', () => {
  const store = createFinancialProfileStore(emBanco(filePath));
  store.recordBatch({
    attemptedAt: '2026-08-24T10:00:00.000Z',
    successes: new Map([['a', profileA], ['b', profileB]]), failures: new Map(),
  });
  store.recordBatch({
    attemptedAt: '2026-08-24T11:00:00.000Z',
    successes: new Map([['a', profileANew]]),
    failures: new Map([['b', 'unavailable'], ['c', 'not-found']]),
  });
  const doc = store.read();
  assert.deepEqual(doc.accounts.a.profile, persisted(profileANew));
  assert.deepEqual(doc.accounts.b.profile, persisted(profileB));
  assert.equal(doc.accounts.b.lastAttemptState, 'unavailable');
  assert.equal(doc.accounts.c.profile, null);
  assert.equal(doc.accounts.c.lastAttemptState, 'not-found');
});

test('mergeFinancialProfileBatch aplica o lote em memória sem mutar o cache de entrada', () => {
  /** @type {FinancialProfileDocument} */
  const original = {
    schemaVersion: 1,
    accounts: {
      b: {
        profile: persisted(profileB),
        lastAttemptAt: '2026-08-24T10:00:00.000Z',
        lastAttemptState: 'success',
      },
    },
  };
  const merged = mergeFinancialProfileBatch(original, {
    attemptedAt: '2026-08-24T11:00:00.000Z',
    successes: new Map([['a', profileA]]),
    failures: new Map([['b', 'unavailable']]),
  });

  assert.equal(original.accounts.b.lastAttemptState, 'success');
  assert.deepEqual(merged.accounts.a.profile, persisted(profileA));
  assert.deepEqual(merged.accounts.b.profile, persisted(profileB));
  assert.equal(merged.accounts.b.lastAttemptState, 'unavailable');
});

test('lotes de stores independentes fazem merge por conta sem apagar entradas anteriores', () => {
  const first = createFinancialProfileStore(emBanco(filePath));
  const second = createFinancialProfileStore(emBanco(filePath));
  first.recordBatch(batchWith(profileA));
  second.recordBatch(batchWith(profileB));

  const doc = first.read();
  assert.deepEqual(Object.keys(doc.accounts).sort(), ['a', 'b']);
  assert.deepEqual(doc.accounts.a.profile, persisted(profileA));
  assert.deepEqual(doc.accounts.b.profile, persisted(profileB));
});

test('arquivo corrompido ou versão desconhecida degrada para documento vazio', () => {
  const warnings = [];
  fs.writeFileSync(filePath, '{quebrado');
  assert.deepEqual(createFinancialProfileStore(emBanco(filePath, { onWarning: m => warnings.push(m) })).read(), emptyDocument());
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 99, accounts: { a: {} } }));
  assert.deepEqual(createFinancialProfileStore(emBanco(filePath, { onWarning: m => warnings.push(m) })).read(), emptyDocument());
  assert.equal(warnings.length, 2);
  assert.equal(warnings.some(message => message.includes('pluggy-')), false);
});

test('a gravação vai ao banco e não cria o JSON legado nem tmp', () => {
  const store = createFinancialProfileStore(emBanco(filePath));
  store.recordBatch(batchWith(profileA));
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
  assert.equal(fs.existsSync(`${filePath}.tmp`), false);
  assert.doesNotThrow(() => JSON.parse(linha(filePath)));
});

test('persistência remove UUID Pluggy e campos brutos do perfil', () => {
  const rawProfile = {
    ...profileA,
    bankData: { owner: 'Pessoa', taxNumber: '123', accountNumber: '999' },
    creditData: { cardNumber: '4111111111111111' },
  };
  createFinancialProfileStore(emBanco(filePath)).recordBatch(batchWith(rawProfile));
  const json = linha(filePath);
  assert.equal(json.includes('pluggy-a'), false);
  assert.equal(json.includes('bankData'), false);
  assert.equal(json.includes('creditData'), false);
  assert.equal(json.includes('cardNumber'), false);
  assert.equal(json.includes('Pessoa'), false);
});

test('falha ao persistir relança sem vazar dados', () => {
  const store = createFinancialProfileStore(emBanco(filePath));
  bancoDe(filePath).exec(`CREATE TRIGGER disco_cheio BEFORE INSERT ON documentos
    BEGIN SELECT RAISE(ABORT, 'disco cheio'); END`);

  assert.throws(() => store.recordBatch(batchWith(profileA)),
    (/** @type {Error} */ error) => /disco cheio/.test(error.message) && !error.message.includes('pluggy-'));
  assert.deepEqual(store.read(), emptyDocument());
});
