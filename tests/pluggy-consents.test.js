'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const API = require.resolve('../pluggy/api.js');
const CONSENTS = require.resolve('../pluggy/consents.js');
const originalApi = require.cache[API];
const originalConsents = require.cache[CONSENTS];

function carregarComApi(respostas) {
  const pedidos = [];
  require.cache[API] = /** @type {any} */ ({
    id: API, filename: API, loaded: true, children: [], paths: [],
    exports: {
      _ensureApiKey: async () => 'test-key',
      _apiGet: async (_key, pathname) => {
        pedidos.push(pathname);
        const resposta = respostas[pathname];
        if (resposta instanceof Error) throw resposta;
        return resposta ?? null;
      },
    },
  });
  delete require.cache[CONSENTS];
  return { ...require('../pluggy/consents.js'), pedidos };
}

test.afterEach(() => {
  if (originalApi) require.cache[API] = originalApi; else delete require.cache[API];
  if (originalConsents) require.cache[CONSENTS] = originalConsents; else delete require.cache[CONSENTS];
});

test('fetchItemStatus lê /items/{id}', async () => {
  const { fetchItemStatus, pedidos } = carregarComApi({
    '/items/item-1': { id: 'item-1', status: 'UPDATED', executionStatus: 'SUCCESS' },
  });
  const status = await fetchItemStatus('item-1');
  assert.deepEqual(pedidos, ['/items/item-1']);
  assert.equal(status.status, 'UPDATED');
});

test('item inexistente (404) devolve null, nunca lança', async () => {
  const { fetchItemStatus } = carregarComApi({ '/items/item-x': null });
  assert.equal(await fetchItemStatus('item-x'), null);
});

test('fetchItemConsents lê /consents?itemId= e devolve lista', async () => {
  const { fetchItemConsents, pedidos } = carregarComApi({
    '/consents?itemId=item-1': {
      total: 1,
      totalPages: 1,
      page: 1,
      results: [
        { id: 'c-1', products: ['ACCOUNTS', 'CREDIT_CARDS'], expiresAt: '2026-12-01T00:00:00.000Z', revokedAt: null },
      ],
    },
  });
  const consents = await fetchItemConsents('item-1');
  assert.deepEqual(pedidos, ['/consents?itemId=item-1']);
  assert.equal(consents.length, 1);
  assert.equal(consents[0].products[1], 'CREDIT_CARDS');
});

test('falha de rede propaga como erro, sem inventar resposta vazia', async () => {
  const { fetchItemStatus } = carregarComApi({ '/items/item-1': new Error('ETIMEDOUT') });
  await assert.rejects(() => fetchItemStatus('item-1'));
});

test('statusDetail: só isUpdated false conta; aviso com isUpdated true não', async () => {
  const { fetchItemStatus } = carregarComApi({ '/items/item-1': { status: 'UPDATED', executionStatus: 'PARTIAL_SUCCESS', statusDetail: {
    accounts: { isUpdated: true, lastUpdatedAt: '2026-12-01T14:28:50.307Z', warnings: [{ code: 'ACCT_001' }] },
    creditCards: { isUpdated: false, lastUpdatedAt: '2026-12-01T11:23:08.318Z', warnings: [] },
    loans: { isUpdated: false, lastUpdatedAt: null }, identity: { isUpdated: false }, transactions: null } } });
  assert.deepEqual((await fetchItemStatus('item-1')).staleProducts, [
    { product: 'creditCards', lastUpdatedAt: '2026-12-01T11:23:08.318Z' }, { product: 'loans', lastUpdatedAt: null }]);
});

test('statusDetail nulo (execução completa) não inventa produto parado', async () => {
  const { fetchItemStatus } = carregarComApi({ '/items/item-1': { status: 'UPDATED', executionStatus: 'SUCCESS', statusDetail: null } });
  assert.deepEqual((await fetchItemStatus('item-1')).staleProducts, []);
});

test('autorização: acha o espelho pela conta', async () => {
  const { fetchItemAuthorization } = carregarComApi({
    '/accounts?itemId=orig': { results: [{ id: 'a1', itemId: 'orig' }] }, '/accounts/a1': { id: 'a1', itemId: 'esp' },
    '/items/esp': { status: 'UPDATED', consentExpiresAt: '2027-08-04T13:01:34.590Z' } });
  assert.deepEqual(await fetchItemAuthorization('orig'), { expiresAt: '2027-08-04T13:01:34.590Z', expired: false });
});

test('autorização: corretora sem conta usa o investimento, e o código de vencimento conta', async () => {
  const { fetchItemAuthorization } = carregarComApi({
    '/accounts?itemId=orig': { results: [] }, '/investments?itemId=orig': { results: [{ id: 'i1' }] }, '/investments/i1': { itemId: 'esp' },
    '/items/esp': { status: 'LOGIN_ERROR', error: { code: 'USER_AUTHORIZATION_EXPIRED' }, consentExpiresAt: null } });
  assert.deepEqual(await fetchItemAuthorization('orig'), { expiresAt: null, expired: true });
});

test('autorização: sem recurso para achar o espelho devolve null', async () => {
  const { fetchItemAuthorization } = carregarComApi({ '/accounts?itemId=orig': { results: [] }, '/investments?itemId=orig': { results: [] } });
  assert.equal(await fetchItemAuthorization('orig'), null);
});
