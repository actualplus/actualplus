'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fetchInstallmentDetails, IDS_PER_REQUEST } = require('../pluggy/transactions.js');
const { installmentDetailsOf } = require('../pluggy/payload.js');

/** Transação sintética no formato JSON da API, com o instante ISO intacto. */
const apiTransaction = (id, metadata = {}) => ({ id, creditCardMetadata: { installmentNumber: 2, totalInstallments: 3,
  purchaseDate: '2026-10-10T03:00:00.000Z', billId: 'bill-1', billForecastDate: '2026-11', billPostDate: '2026-11-03',
  transactionDateTime: '2026-10-10T15:31:00.000Z', ...metadata } });

test('installmentDetailsOf keeps only valid installment fields from the API shape', () => {
  assert.deepEqual(installmentDetailsOf(apiTransaction('t')),
    { purchaseDate: '2026-10-10', billId: 'bill-1', billForecastDate: '2026-11' });
  assert.deepEqual(installmentDetailsOf(apiTransaction('t', { purchaseDate: 'x', billId: '', billForecastDate: '2026-13' })),
    { purchaseDate: null, billId: null, billForecastDate: null });
  assert.equal(installmentDetailsOf({ id: 't' }), null);
  assert.equal(installmentDetailsOf(null), null);
});

test('fetchInstallmentDetails asks by ids in batches and ignores unrequested rows', async () => {
  const ids = Array.from({ length: IDS_PER_REQUEST + 1 }, (_, i) => 'id-' + i);
  const urls = [];
  const details = await fetchInstallmentDetails('pluggy-card', ids, { apiKey: 'key', apiGet: async (_key, url) => {
    urls.push(url);
    const asked = new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('ids').split(',');
    return { results: [...asked.slice(0, 2).map(id => apiTransaction(id)), apiTransaction('intruder')], next: null };
  } });
  assert.equal(urls.length, 2);
  assert.ok(urls.every(url => url.startsWith('/v2/transactions?accountId=pluggy-card&ids=')));
  assert.deepEqual(Object.keys(details).sort(), ['id-0', 'id-1', 'id-' + IDS_PER_REQUEST]);
});

test('an incomplete answer fails the account instead of dropping cached rows', async () => {
  await assert.rejects(fetchInstallmentDetails('pluggy-card', ['a'], { apiKey: 'key', apiGet: async () => null }),
    /incompleta/);
});
