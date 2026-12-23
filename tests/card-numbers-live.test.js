'use strict';
require('./_setup');

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

// `card-numbers-live` lê as lojas singleton no load; para o teste, as lojas e a
// config entram por um stub de `require.cache`, restaurado no fim do arquivo.
const PATHS = {
  billsStore: require.resolve('../actual/bills-store.js'),
  profileStore: require.resolve('../actual/financial-profile-store.js'),
  live: require.resolve('../actual/card-numbers-live.js'),
};
/** @type {Map<string, any>} */
const saved = new Map(Object.entries(PATHS).map(([key, file]) => [key, require.cache[file]]));

const billsDoc = { schemaVersion: 1, accounts: /** @type {any} */ ({}) };
const profileDoc = { schemaVersion: 1, accounts: /** @type {any} */ ({}) };
// A config real é mutada só em `actualBudget.contas` e restaurada no fim.
const config = require('../config/config.js');
const originalContas = config.actualBudget.contas;

/** @param {any} exports @param {string} file */
const stub = (exports, file) => {
  require.cache[file] = /** @type {any} */ ({ id: file, filename: file, loaded: true, exports });
};
stub({ billsStore: { read: () => billsDoc } }, PATHS.billsStore);
stub({ financialProfileStore: { read: () => profileDoc } }, PATHS.profileStore);
delete require.cache[PATHS.live];
const { cardNumbersFor } = require('../actual/card-numbers-live.js');

after(() => {
  for (const [key, file] of Object.entries(PATHS)) {
    if (key === 'live') delete require.cache[file];
    else if (saved.get(key)) require.cache[file] = saved.get(key);
    else delete require.cache[file];
  }
  config.actualBudget.contas = originalContas;
});

const NOW = new Date(2026, 10, 4, 9, 0, 0); // 04/11/2026

function reset() {
  billsDoc.accounts = {};
  profileDoc.accounts = {};
  config.actualBudget.contas = [];
}

/** @param {string} id @param {any} [card] */
function profileEntry(id, card = {}) {
  return {
    lastAttemptAt: '2026-11-04T02:29:00.000Z',
    lastAttemptState: 'success',
    profile: {
      schemaVersion: 1, actualAccountId: id, pluggyAccountId: `pluggy-${id}`,
      collectedAt: '2026-11-04T02:29:00.000Z', sourceUpdatedAt: '2026-11-04T02:29:00.000Z',
      source: 'pluggy', kind: 'credit-card', currency: 'BRL', overdraft: null,
      creditCard: {
        totalLimit: 1260000, availableLimit: 226644, usedLimit: 1033356,
        flexible: false, customizedLimit: null, lines: [], ...card,
      },
    },
  };
}

/** @param {string} id @param {Record<string, any>} [over] */
function configuredCard(id, over = {}) {
  config.actualBudget.contas.push({ id, papel: 'cartao', ...over });
}

test('cartão sem fatura nem perfil não entra no mapa: a dívida fica no saldo', () => {
  reset();
  const numbers = cardNumbersFor([{ id: 'manual', ledgerBalance: -450000 }], NOW);
  assert.equal(numbers.has('manual'), false);
});

test('cartão com fatura publicada entra no mapa', () => {
  reset();
  billsDoc.accounts['card-bill'] = {
    bills: [{
      id: 'b1', dueDate: '2026-12-10', closingDate: null, totalAmount: 500000,
      minimumPaymentAmount: 0, totalInstallments: null, payments: [],
      paidAmount: 0, remainingAmount: 500000,
    }],
    lastAttemptAt: '2026-11-01T10:00:00.000Z',
    lastAttemptState: 'success',
  };
  const numbers = cardNumbersFor([{ id: 'card-bill', ledgerBalance: -500000 }], NOW);
  const n = numbers.get('card-bill');
  assert.equal(n.currentBill.amount, 500000);
  assert.equal(n.used, null);
  assert.equal(n.available, null);
});

test('limite zero coletado entra no mapa: zero é dado, não ausência', () => {
  reset();
  configuredCard('zero-used');
  configuredCard('zero-available');
  profileDoc.accounts['zero-used'] = profileEntry('zero-used',
    { usedLimit: 0, availableLimit: 100000, totalLimit: 100000 });
  profileDoc.accounts['zero-available'] = profileEntry('zero-available',
    { usedLimit: 100000, availableLimit: 0, totalLimit: 100000 });

  const numbers = cardNumbersFor([
    { id: 'zero-used', ledgerBalance: 0 },
    { id: 'zero-available', ledgerBalance: -100000 },
  ], NOW);

  assert.equal(numbers.get('zero-used').used.amount, 0);
  assert.equal(numbers.get('zero-used').available.amount, 100000);
  assert.equal(numbers.get('zero-available').available.amount, 0);
  assert.equal(numbers.get('zero-available').used.amount, 100000);
});

test('conjunto misto: cartão com dados entra no mapa e o sem dados sai', () => {
  reset();
  configuredCard('card-data');
  profileDoc.accounts['card-data'] = profileEntry('card-data');
  const numbers = cardNumbersFor([
    { id: 'card-data', ledgerBalance: -1033356 },
    { id: 'manual', ledgerBalance: -450000 },
  ], NOW);

  assert.equal(numbers.has('card-data'), true);
  assert.equal(numbers.has('manual'), false);
  assert.equal(numbers.get('card-data').used.amount, 1033356);
});
