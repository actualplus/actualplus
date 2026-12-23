'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const API = require.resolve('../pluggy/api.js');
const LOANS = require.resolve('../pluggy/loans.js');
const originalApi = require.cache[API];
const originalLoans = require.cache[LOANS];

function carregarComApi(resposta) {
  const pedidos = [];
  require.cache[API] = /** @type {any} */ ({
    id: API, filename: API, loaded: true, children: [], paths: [],
    exports: {
      _ensureApiKey: async () => 'test-key',
      _apiGet: async (_key, pathname) => { pedidos.push(pathname); if (resposta instanceof Error) throw resposta; return resposta; },
    },
  });
  delete require.cache[LOANS];
  return { ...require('../pluggy/loans.js'), pedidos };
}

test.afterEach(() => {
  if (originalApi) require.cache[API] = originalApi; else delete require.cache[API];
  if (originalLoans) require.cache[LOANS] = originalLoans; else delete require.cache[LOANS];
});

test('fetchItemLoans lê /loans?itemId= e devolve a lista crua', async () => {
  const { fetchItemLoans, pedidos } = carregarComApi({ results: [{ ipoc: 'IPOC-1', type: 'FINANCING' }] });
  const loans = await fetchItemLoans('item-1');
  assert.deepEqual(pedidos, ['/loans?itemId=item-1']);
  assert.equal(loans.length, 1);
  assert.equal(loans[0].ipoc, 'IPOC-1');
});

test('resposta sem results vira lista vazia, nunca lança', async () => {
  const { fetchItemLoans } = carregarComApi({});
  assert.deepEqual(await fetchItemLoans('item-1'), []);
});

test('item sem dívida nenhuma (null) vira lista vazia', async () => {
  const { fetchItemLoans } = carregarComApi(null);
  assert.deepEqual(await fetchItemLoans('item-1'), []);
});
