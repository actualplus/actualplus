'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const API = require.resolve('../pluggy/api.js');
const INVESTMENTS = require.resolve('../pluggy/investments.js');
const originalApi = require.cache[API];
const originalInvestments = require.cache[INVESTMENTS];

function carregarComApi(resposta) {
  const pedidos = [];
  require.cache[API] = /** @type {any} */ ({
    id: API, filename: API, loaded: true, children: [], paths: [],
    exports: {
      _ensureApiKey: async () => 'test-key',
      _apiGet: async (_key, pathname) => { pedidos.push(pathname); if (resposta instanceof Error) throw resposta; return resposta; },
    },
  });
  delete require.cache[INVESTMENTS];
  return { ...require('../pluggy/investments.js'), pedidos };
}

test.afterEach(() => {
  if (originalApi) require.cache[API] = originalApi; else delete require.cache[API];
  if (originalInvestments) require.cache[INVESTMENTS] = originalInvestments; else delete require.cache[INVESTMENTS];
});

test('fetchItemInvestments lê /investments?itemId= e devolve a lista crua', async () => {
  const { fetchItemInvestments, pedidos } = carregarComApi({ results: [{ id: 'POS-1', type: 'FIXED_INCOME' }] });
  const positions = await fetchItemInvestments('item-1');
  assert.deepEqual(pedidos, ['/investments?itemId=item-1']);
  assert.equal(positions.length, 1);
  assert.equal(positions[0].id, 'POS-1');
});

test('resposta sem results vira lista vazia, nunca lança', async () => {
  const { fetchItemInvestments } = carregarComApi({});
  assert.deepEqual(await fetchItemInvestments('item-1'), []);
});

test('item sem investimento nenhum (null) vira lista vazia', async () => {
  const { fetchItemInvestments } = carregarComApi(null);
  assert.deepEqual(await fetchItemInvestments('item-1'), []);
});
