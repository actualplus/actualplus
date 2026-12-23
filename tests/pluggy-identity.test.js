'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const API = require.resolve('../pluggy/api.js');
const IDENTITY = require.resolve('../pluggy/identity.js');
const originalApi = require.cache[API];
const originalIdentity = require.cache[IDENTITY];

function carregarComApi(resposta) {
  const pedidos = [];
  require.cache[API] = /** @type {any} */ ({
    id: API, filename: API, loaded: true, children: [], paths: [],
    exports: {
      _ensureApiKey: async () => 'test-key',
      _apiGet: async (_key, pathname) => { pedidos.push(pathname); if (resposta instanceof Error) throw resposta; return resposta; },
    },
  });
  delete require.cache[IDENTITY];
  return { ...require('../pluggy/identity.js'), pedidos };
}

test.afterEach(() => {
  if (originalApi) require.cache[API] = originalApi; else delete require.cache[API];
  if (originalIdentity) require.cache[IDENTITY] = originalIdentity; else delete require.cache[IDENTITY];
});

test('fetchItemIdentity lê /identity?itemId= e devolve o objeto cru', async () => {
  const { fetchItemIdentity, pedidos } = carregarComApi({ id: 'idt-1', document: '222.222.222-22', documentType: 'CPF' });
  const identity = await fetchItemIdentity('item-1');
  assert.deepEqual(pedidos, ['/identity?itemId=item-1']);
  assert.equal(identity.document, '222.222.222-22');
});

test('item sem Identity (404 → null da API) devolve null, nunca lança', async () => {
  const { fetchItemIdentity } = carregarComApi(null);
  assert.equal(await fetchItemIdentity('item-1'), null);
});

test('erro de rede propaga (fase decide o que fazer)', async () => {
  const { fetchItemIdentity } = carregarComApi(new Error('boom'));
  await assert.rejects(() => fetchItemIdentity('item-1'), /boom/);
});
