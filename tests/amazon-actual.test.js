'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMeliLancamentos } = require('../actual/meli-lancamentos');

const item = (id, description) => ({ id, description, expectedAmount: -1000, accountId: 'a1' });

function fakeSdk({ payees = [], splitIds = [], current = {} } = {}) {
  const calls = { created: [], updates: [] };
  const ab = {
    getPayees: async () => payees,
    createPayee: async ({ name }) => { calls.created.push(name); return 'novo-1'; },
    updateTransaction: async (id, fields) => { calls.updates.push([id, fields]); },
    sync: async () => {},
    q: () => ({ filter(f) { this.ids = f.id.$oneof; return this; }, select() { return this; } }),
    aqlQuery: async query => ({ data: query.ids.map(id => ({ id, amount: -1000, account: 'a1', transfer_id: null, is_parent: false,
      is_child: splitIds.includes(id), ...current[id] })) }),
  };
  return { ab, calls };
}
const lancamentos = (sdk, extra = {}) => createMeliLancamentos({ loadApi: async () => sdk.ab, accounts: () => [], fetchTransactions: async () => [],
  isDryRun: () => false, payeeName: 'Amazon', splitError: 'AMAZON_SPLIT_UNSUPPORTED', ...extra });

test('Amazon: cria o beneficiário "Amazon" e troca a nota pela descrição curta', async () => {
  const sdk = fakeSdk();
  await lancamentos(sdk).applyDescriptions([item('t1', 'Copo térmico 1,2 L')]);
  assert.deepEqual(sdk.calls.created, ['Amazon']);
  assert.deepEqual(sdk.calls.updates, [['t1', { payee: 'novo-1', notes: 'Copo térmico 1,2 L' }]]);
});

test('Amazon: reusa o beneficiário "amazon" existente, sem diferenciar maiúsculas', async () => {
  const sdk = fakeSdk({ payees: [{ id: 'p1', name: ' AMAZON ' }, { id: 'p2', name: 'Mercado Livre' }] });
  await lancamentos(sdk).applyDescriptions([item('t1', 'A')]);
  assert.deepEqual(sdk.calls.created, []);
  assert.equal(sdk.calls.updates[0][1].payee, 'p1');
});

test('Amazon: lançamento dividido é recusado com o código da Amazon, sem escrever', async () => {
  const sdk = fakeSdk({ splitIds: ['t2'] });
  await assert.rejects(lancamentos(sdk).applyDescriptions([item('t1', 'A'), item('t2', 'A')]),
    { message: 'AMAZON_SPLIT_UNSUPPORTED' });
  assert.deepEqual(sdk.calls.updates, []);
});
