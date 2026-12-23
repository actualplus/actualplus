'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

function loadInsightsWithFetch(fetchTransactions) {
  const sdkPath = require.resolve('../actual/sdk.js');
  const insightsPath = require.resolve('../actual/insights.js');
  delete require.cache[sdkPath];
  delete require.cache[insightsPath];
  const sdk = require('../actual/sdk.js');
  sdk.fetchTransactions = fetchTransactions;
  return require('../actual/insights.js');
}

function loadInsightsWithApi(api) {
  const sdkPath = require.resolve('../actual/sdk.js');
  const insightsPath = require.resolve('../actual/insights.js');
  delete require.cache[sdkPath];
  delete require.cache[insightsPath];
  const sdk = require('../actual/sdk.js');
  sdk.loadActualAPI = async () => api;
  return require('../actual/insights.js');
}

test('fetchPayeeCatalog não sugere favorecido de transferência nem apagado', async () => {
  // A sugestão vem daqui: um favorecido com transfer_acct faria o Actual criar
  // a contrapartida em outra conta ao ser escolhido na edição da linha.
  const insights = loadInsightsWithApi({
    getPayees: async () => [
      { id: 'pay-padaria', name: 'Padaria Estrela' },
      { id: 'pay-transfer', name: 'Conta Investimento', transfer_acct: 'acc-inv' },
      { id: 'pay-apagado', name: 'Apagado', tombstone: 1 },
    ],
  });
  assert.deepEqual(await insights.fetchPayeeCatalog(), [{ id: 'pay-padaria', name: 'Padaria Estrela' }]);
});

test('fetchCurrentMonthUncategorized consulta do dia 1 até hoje em todas as contas', async () => {
  const calls = [];
  const insights = loadInsightsWithFetch(async (id, from, to) => {
    calls.push({ id, from, to });
    return [{ id: `${id}-1`, date: to, amount: -100, notes: id, category: null }];
  });
  const today = require('../lib/utils.js').todayStr();
  const result = await insights.fetchCurrentMonthUncategorized([
    { id: 'a1', name: 'Conta 1' },
    { id: 'a2', name: 'Conta 2' },
  ]);
  assert.deepEqual(calls, [
    { id: 'a1', from: `${today.slice(0, 7)}-01`, to: today },
    { id: 'a2', from: `${today.slice(0, 7)}-01`, to: today },
  ]);
  assert.equal(result.length, 2);
});

test('fetchCurrentMonthUncategorized rejeita a revisão se uma conta falhar', async () => {
  const insights = loadInsightsWithFetch(async id => {
    if (id === 'a2') throw new Error('conta indisponível');
    return [];
  });
  await assert.rejects(
    insights.fetchCurrentMonthUncategorized([
      { id: 'a1', name: 'Conta 1' },
      { id: 'a2', name: 'Conta 2' },
    ]),
    /conta indisponível/,
  );
});
