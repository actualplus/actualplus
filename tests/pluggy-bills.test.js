'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const API = require.resolve('../pluggy/api.js');
const BILLS = require.resolve('../pluggy/bills.js');
const originalApi = require.cache[API];
const originalBills = require.cache[BILLS];

function carregarComApi(resposta) {
  const pedidos = [];
  require.cache[API] = /** @type {any} */ ({
    id: API, filename: API, loaded: true, children: [], paths: [],
    exports: {
      _ensureApiKey: async () => 'test-key',
      _apiGet: async (_key, pathname) => { pedidos.push(pathname); if (resposta instanceof Error) throw resposta; return resposta; },
    },
  });
  delete require.cache[BILLS];
  return { ...require('../pluggy/bills.js'), pedidos };
}

test.afterEach(() => {
  if (originalApi) require.cache[API] = originalApi; else delete require.cache[API];
  if (originalBills) require.cache[BILLS] = originalBills; else delete require.cache[BILLS];
});

test('fetchAccountBills lê /bills?accountId= e devolve a lista crua', async () => {
  const { fetchAccountBills, pedidos } = carregarComApi({ results: [{ id: 'b-1', totalAmount: 103.39 }] });
  const bills = await fetchAccountBills('acc-1');
  assert.deepEqual(pedidos, ['/bills?accountId=acc-1']);
  assert.equal(bills.length, 1);
  assert.equal(bills[0].id, 'b-1');
});

test('resposta sem results vira lista vazia, nunca lança', async () => {
  const { fetchAccountBills } = carregarComApi({});
  assert.deepEqual(await fetchAccountBills('acc-1'), []);
});

test('conta sem fatura nenhuma (null) vira lista vazia', async () => {
  const { fetchAccountBills } = carregarComApi(null);
  assert.deepEqual(await fetchAccountBills('acc-1'), []);
});
