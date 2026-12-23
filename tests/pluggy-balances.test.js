'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const API = require.resolve('../pluggy/api.js');
const BALANCES = require.resolve('../pluggy/balances.js');
const originalApi = require.cache[API];
const originalBalances = require.cache[BALANCES];

function carregarComApi(respostas) {
  const pedidos = [];
  const apiExports = {
    _ensureApiKey: async () => 'test-key',
    _apiGet: async (_key, pathname) => {
      pedidos.push(pathname);
      const id = decodeURIComponent(pathname.split('/').pop());
      const resposta = respostas[id];
      if (resposta instanceof Error) throw resposta;
      return resposta ?? null;
    },
  };
  const apiModule = /** @type {NodeJS.Module & {exports: typeof apiExports}} */ (/** @type {unknown} */ ({
    id: API, filename: API, loaded: true, children: [], paths: [],
    exports: apiExports,
  }));
  require.cache[API] = apiModule;
  delete require.cache[BALANCES];
  return { ...require('../pluggy/balances.js'), pedidos };
}

test.afterEach(() => {
  if (originalApi) require.cache[API] = originalApi; else delete require.cache[API];
  if (originalBalances) require.cache[BALANCES] = originalBalances;
  else delete require.cache[BALANCES];
});

test('fetchPluggyAccounts preserva os campos necessários do mesmo GET usado pelo saldo', async () => {
  const { fetchPluggyAccounts } = carregarComApi({
    'p-bank': {
      id: 'p-bank', balance: -500, type: 'BANK', subtype: 'CHECKING_ACCOUNT',
      currencyCode: 'BRL', updatedAt: '2026-08-24T10:00:00.000Z',
      bankData: {
        overdraftContractedLimit: 10000,
        overdraftUsedLimit: 500,
        unarrangedOverdraftAmount: 0,
      },
      creditData: null,
      owner: 'não deve atravessar', taxNumber: '00000000000',
    },
  });
  const result = await fetchPluggyAccounts(['p-bank']);
  assert.equal(result.accounts.get('p-bank').balance, -500);
  assert.equal(result.accounts.get('p-bank').bankData.overdraftContractedLimit, 10000);
  assert.equal(result.accounts.get('p-bank').owner, undefined);
  assert.deepEqual(result.failures, new Map());
});

test('uma conta indisponível não descarta a conta seguinte', async () => {
  const { fetchPluggyAccounts, pedidos } = carregarComApi({
    'p-fail': new Error('ETIMEDOUT'),
    'p-card': {
      id: 'p-card', balance: 3500, type: 'CREDIT', subtype: 'CREDIT_CARD',
      currencyCode: 'BRL', updatedAt: '2026-08-24T10:00:00.000Z',
      bankData: null,
      creditData: { creditLimit: 10000, availableCreditLimit: 6500, isLimitFlexible: false },
    },
  });
  const result = await fetchPluggyAccounts(['p-fail', 'p-card']);
  assert.deepEqual(pedidos, ['/accounts/p-fail', '/accounts/p-card']);
  assert.equal(result.accounts.has('p-fail'), false);
  assert.equal(result.accounts.get('p-card').creditData.creditLimit, 10000);
  assert.equal(result.failures.get('p-fail'), 'unavailable');
});

test('404 vira not-found e nunca vira saldo zero', async () => {
  const { fetchPluggyAccounts } = carregarComApi({ 'p-gone': null });
  const result = await fetchPluggyAccounts(['p-gone']);
  assert.equal(result.accounts.has('p-gone'), false);
  assert.equal(result.failures.get('p-gone'), 'not-found');
});

/** Carrega balances.js com um _apiGet dirigido por função (pathname cru). */
function carregarComApiFn(handler) {
  const pedidos = [];
  const apiExports = {
    _ensureApiKey: async () => 'test-key',
    _apiGet: async (_key, pathname) => { pedidos.push(pathname); return handler(pathname); },
  };
  require.cache[API] = /** @type {any} */ ({
    id: API, filename: API, loaded: true, children: [], paths: [], exports: apiExports,
  });
  delete require.cache[BALANCES];
  return { ...require('../pluggy/balances.js'), pedidos };
}

test('resolveCatalogItemForAccount: casa a conta ao item do catálogo por UUID', async () => {
  const contas = {
    'toro-1': { results: [] },
    'cef-1':  { results: [
      { id: 'uuid-cef-cc', number: '4963' },
      { id: 'uuid-cef-cx', number: '000000-0' },
    ] },
    'mp-1':   { results: [{ id: 'uuid-mp', number: '2363' }] },
  };
  const { resolveCatalogItemForAccount, pedidos } = carregarComApiFn(pathname => {
    const id = pathname.split('itemId=')[1];
    return contas[decodeURIComponent(id)] ?? { results: [] };
  });
  const catalog = [
    { id: 'toro-1', institutionName: 'Toro Investimentos' },
    { id: 'cef-1', institutionName: 'Caixa Econômica Federal' },
    { id: 'mp-1', institutionName: 'Mercado Pago' },
  ];
  const match = await resolveCatalogItemForAccount('uuid-cef-cx', catalog);
  assert.deepEqual(match, { itemId: 'cef-1', institutionName: 'Caixa Econômica Federal' });
  // Para no primeiro match — não consulta Mercado Pago.
  assert.deepEqual(pedidos, ['/accounts?itemId=toro-1', '/accounts?itemId=cef-1']);
});

test('resolveCatalogItemForAccount: nenhum item contém o UUID → null', async () => {
  const { resolveCatalogItemForAccount } = carregarComApiFn(() => ({ results: [{ id: 'outro' }] }));
  assert.equal(
    await resolveCatalogItemForAccount('uuid-fantasma', [{ id: 'i1', institutionName: 'X' }]),
    null,
  );
});

test('resolveCatalogItemForAccount: falha de um item não aborta a varredura', async () => {
  const { resolveCatalogItemForAccount } = carregarComApiFn(pathname => {
    if (pathname.includes('quebra')) throw new Error('ETIMEDOUT');
    return { results: [{ id: 'uuid-alvo' }] };
  });
  const match = await resolveCatalogItemForAccount('uuid-alvo', [
    { id: 'quebra', institutionName: 'A' },
    { id: 'ok', institutionName: 'B' },
  ]);
  assert.deepEqual(match, { itemId: 'ok', institutionName: 'B' });
});

test('resolveCatalogItemForAccount: catálogo vazio ou UUID ausente → null sem tocar a rede', async () => {
  const { resolveCatalogItemForAccount, pedidos } = carregarComApiFn(() => ({ results: [] }));
  assert.equal(await resolveCatalogItemForAccount('uuid', []), null);
  assert.equal(await resolveCatalogItemForAccount('', [{ id: 'i1', institutionName: 'X' }]), null);
  assert.deepEqual(pedidos, []);
});
