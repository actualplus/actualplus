'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMeliLancamentos } = require('../actual/meli-lancamentos');

const item = (id, description) => ({ id, description, expectedAmount: -1000, accountId: 'a1' });

function fakeSdk({ payees = [], splitIds = [], current = {} } = {}) {
  const calls = { created: [], updates: [], syncs: 0 };
  let counter = 0;
  const ab = {
    getPayees: async () => payees,
    createPayee: async ({ name }) => { calls.created.push(name); return `novo-${++counter}`; },
    updateTransaction: async (id, fields) => { calls.updates.push([id, fields]); },
    sync: async () => { calls.syncs++; },
    q: () => ({ filter(f) { this.ids = f.id.$oneof; return this; }, select() { return this; } }),
    aqlQuery: async query => ({ data: query.ids.map(id => ({ id, amount: -1000, account: 'a1', transfer_id: null, is_parent: false,
      is_child: splitIds.includes(id), ...current[id] })) }),
  };
  return { ab, calls };
}

function lancamentos(sdk, extra = {}) {
  return createMeliLancamentos({ loadApi: async () => sdk.ab, accounts: () => [{ id: 'a1', name: 'Conta B' }, { id: 'a2', name: 'Itaú' }],
    fetchTransactions: async () => [], isDryRun: () => false, ...extra });
}

test('cria o beneficiário "Mercado Livre" quando não existe e substitui a nota', async () => {
  const sdk = fakeSdk();
  const result = await lancamentos(sdk).applyDescriptions([item('t1', 'Fone de ouvido')]);
  assert.deepEqual(sdk.calls.created, ['Mercado Livre']);
  assert.deepEqual(sdk.calls.updates, [['t1', { payee: 'novo-1', notes: 'Fone de ouvido' }]]);
  assert.deepEqual(result, { applied: ['t1'], skipped: [], dryRun: false });
  assert.equal(sdk.calls.syncs, 1);
});

test('reusa o beneficiário existente, sem diferenciar maiúsculas, e cria uma só vez para vários', async () => {
  const sdk = fakeSdk({ payees: [{ id: 'p9', name: ' mercado LIVRE ' }] });
  await lancamentos(sdk).applyDescriptions([item('t1', 'A'), item('t2', 'B')]);
  assert.deepEqual(sdk.calls.created, []);
  assert.deepEqual(sdk.calls.updates.map(([id, fields]) => [id, fields.payee]), [['t1', 'p9'], ['t2', 'p9']]);
});

test('só altera beneficiário e nota: nunca valor, data, conta nem categoria', async () => {
  const sdk = fakeSdk({ payees: [{ id: 'p9', name: 'Mercado Livre' }] });
  await lancamentos(sdk).applyDescriptions([item('t1', 'A')]);
  assert.deepEqual(Object.keys(sdk.calls.updates[0][1]).sort(), ['notes', 'payee']);
});

test('falha ao gravar um lançamento não impede os outros e fica em skipped', async () => {
  const sdk = fakeSdk({ payees: [{ id: 'p9', name: 'Mercado Livre' }] });
  const original = sdk.ab.updateTransaction;
  sdk.ab.updateTransaction = async (id, fields) => { if (id === 't1') throw new Error('boom'); return original(id, fields); };
  const result = await lancamentos(sdk).applyDescriptions([item('t1', 'A'), item('t2', 'B')]);
  assert.deepEqual(result.applied, ['t2']);
  assert.deepEqual(result.skipped, [{ id: 't1', reason: 'erro ao gravar' }]);
});

test('dry-run não grava nada', async () => {
  const sdk = fakeSdk();
  const result = await lancamentos(sdk, { isDryRun: () => true }).applyDescriptions([item('t1', 'A')]);
  assert.deepEqual(result, { applied: [], skipped: [], dryRun: true });
  assert.deepEqual(sdk.calls, { created: [], updates: [], syncs: 0 });
});

test('listDebits devolve só débitos reais das contas do orçamento, com o texto para a preferência', async () => {
  const sdk = fakeSdk({ payees: [{ id: 'p1', name: 'Mercado Pago' }] });
  const byAccount = {
    a1: [{ id: 'd1', amount: -1000, date: '2026-10-05', payee: 'p1', imported_payee: 'MP*X', notes: 'nota' },
      { id: 'credito', amount: 500, date: '2026-10-05' },
      { id: 'transf', amount: -700, date: '2026-10-05', transfer_id: 'x' },
      { id: 'pai', amount: -300, date: '2026-10-05', is_parent: true, subtransactions: [] }],
    a2: [{ id: 'd2', amount: -2000, date: '2026-10-06', notes: 'outra' }],
  };
  const debits = await lancamentos(sdk, { fetchTransactions: async id => byAccount[id] })
    .listDebits('2026-10-01', '2026-10-10');
  assert.deepEqual(debits.map(d => [d.id, d.accountId, d.amount, d.date]),
    [['d1', 'a1', -1000, '2026-10-05'], ['d2', 'a2', -2000, '2026-10-06']]);
  assert.deepEqual(debits.map(d => d.accountName), ['Conta B', 'Itaú']);
  assert.match(debits[0].text, /Mercado Pago/);
  assert.match(debits[0].text, /MP\*X/);
});

test('lançamento dividido via subtransactions: nem o pai nem os filhos são candidatos', async () => {
  const sdk = fakeSdk();
  const parent = { id: 'pai', is_parent: true, amount: -9000, date: '2026-10-05',
    subtransactions: [{ id: 'f1', amount: -5000, date: '2026-10-05', notes: 'parte' },
      { id: 'f2', amount: -4000, date: '2026-10-05' }] };
  const comum = { id: 'c1', amount: -1000, date: '2026-10-05' };
  const api = lancamentos(sdk, { accounts: () => [{ id: 'a1' }], fetchTransactions: async () => [parent, comum] });
  const debits = await api.listDebits('2026-10-01', '2026-10-10');
  assert.deepEqual(debits.map(d => d.id), ['c1']);
});

test('leitura direta: filho de divisão (is_child/parent_id) não é candidato', async () => {
  const sdk = fakeSdk();
  const rows = [{ id: 'f1', amount: -5000, date: '2026-10-05', is_child: true, parent_id: 'pai' },
    { id: 'f2', amount: -4000, date: '2026-10-05', parent_id: 'pai' },
    { id: 'c1', amount: -1000, date: '2026-10-05', is_child: false, parent_id: null }];
  const api = lancamentos(sdk, { accounts: () => [{ id: 'a1' }], fetchTransactions: async () => rows });
  assert.deepEqual((await api.listDebits('2026-10-01', '2026-10-10')).map(d => d.id), ['c1']);
});

test('applyDescriptions recusa id de divisão com MELI_SPLIT_UNSUPPORTED, sem escrever nem criar beneficiário', async () => {
  const sdk = fakeSdk({ splitIds: ['f1'] });
  await assert.rejects(
    lancamentos(sdk).applyDescriptions([item('t1', 'A'), item('f1', 'B')]),
    { message: 'MELI_SPLIT_UNSUPPORTED' });
  assert.deepEqual(sdk.calls, { created: [], updates: [], syncs: 0 });
});

test('applyDescriptions recusa o pai de divisão', async () => {
  const sdk = fakeSdk();
  sdk.ab.aqlQuery = async () => ({ data: [{ id: 'pai', is_parent: true, is_child: false }] });
  await assert.rejects(lancamentos(sdk).applyDescriptions([item('pai', 'A')]),
    { message: 'MELI_SPLIT_UNSUPPORTED' });
  assert.deepEqual(sdk.calls.updates, []);
});

test('conta adicionada na configuração aparece na sincronização seguinte', async () => {
  const sdk = fakeSdk();
  let accounts = [{ id: 'a1' }];
  const seen = [];
  const api = createMeliLancamentos({ loadApi: async () => sdk.ab, accounts: () => accounts,
    fetchTransactions: async id => { seen.push(id); return []; }, isDryRun: () => false });
  await api.listDebits('2026-10-01', '2026-10-10');
  accounts = [{ id: 'a1' }, { id: 'a3' }];
  await api.listDebits('2026-10-01', '2026-10-10');
  assert.deepEqual(seen, ['a1', 'a1', 'a3']);
});

test('listDebits ignora contas em dólar', async () => {
  const sdk = fakeSdk();
  const asked = [];
  const api = lancamentos(sdk, { accounts: () => [{ id: 'a1', name: 'Conta B' }, { id: 'u1', name: 'Wise USD' }, { id: 'u2', name: 'Conta (USD)' }],
    fetchTransactions: async id => { asked.push(id); return [{ id: `d-${id}`, amount: -10000, date: '2026-10-05' }]; } });
  assert.deepEqual((await api.listDebits('2026-10-01', '2026-10-10')).map(d => d.id), ['d-a1']);
  assert.deepEqual(asked, ['a1']);
});

test('applyDescriptions não grava quando o lançamento virou crédito do mesmo valor', async () => {
  // Falha se a gravação confiar só na proposta e não reler sinal e valor.
  const sdk = fakeSdk({ current: { t1: { amount: 1000 } } });
  const result = await lancamentos(sdk).applyDescriptions([item('t1', 'A'), item('t2', 'B')]);
  assert.deepEqual(result.applied, ['t2']);
  assert.deepEqual(result.skipped.map(entry => entry.id), ['t1']);
  assert.deepEqual(sdk.calls.updates.map(([id]) => id), ['t2']);
});

test('applyDescriptions não grava quando valor, conta ou vínculo de transferência mudaram', async () => {
  const sdk = fakeSdk({ current: { v: { amount: -1500 }, c: { account: 'a2' }, x: { transfer_id: 'outra' } } });
  const result = await lancamentos(sdk).applyDescriptions(
    [item('v', 'A'), item('c', 'A'), item('x', 'A'), item('ok', 'A')]);
  assert.deepEqual(result.applied, ['ok']);
  assert.deepEqual(result.skipped.map(entry => entry.id), ['v', 'c', 'x']);
});

test('falha ao sincronizar não perde os aplicados e sinaliza sincronização pendente', async () => {
  const sdk = fakeSdk({ payees: [{ id: 'p9', name: 'Mercado Livre' }] });
  sdk.ab.sync = async () => { throw new Error('sync indisponível'); };
  const result = await lancamentos(sdk).applyDescriptions([item('t1', 'A'), item('t2', 'B')]);
  assert.deepEqual(result.applied, ['t1', 't2']);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.syncPending, true);
  assert.deepEqual(sdk.calls.updates.map(([id]) => id), ['t1', 't2']);
});

test('applyDescriptions não grava lançamento que sumiu e não sincroniza sem nada aplicado', async () => {
  const sdk = fakeSdk();
  sdk.ab.aqlQuery = async () => ({ data: [] });
  const result = await lancamentos(sdk).applyDescriptions([item('t1', 'A')]);
  assert.deepEqual(result.applied, []);
  assert.equal(result.skipped.length, 1);
  assert.equal(sdk.calls.syncs, 0);
});
