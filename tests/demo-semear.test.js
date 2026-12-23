'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.ACTUALPLUS_TEST = '1';
process.env.ACTUALPLUS_CACHE_DIR = path.join(require('node:os').tmpdir(), `demo-semear-${process.pid}`);

const { syncWithRetry, prepareDemoBudget } = require('../tools/demo/semear.js');

test('sync bem-sucedido na primeira tentativa não repete', async () => {
  let calls = 0;
  await syncWithRetry({ sync: async () => { calls++; } });
  assert.equal(calls, 1);
});

test('sync repete network-failure e tem sucesso na segunda tentativa', async () => {
  let calls = 0;
  await syncWithRetry({ sync: async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error('conexão fechada'), { code: 'network-failure' });
  } });
  assert.equal(calls, 2);
});

test('sync propaga outro erro imediatamente, sem repetir', async () => {
  const error = Object.assign(new Error('orçamento inválido'), { code: 'budget-not-found' });
  let calls = 0;
  await assert.rejects(syncWithRetry({ sync: async () => {
    calls++;
    throw error;
  } }), actual => actual === error);
  assert.equal(calls, 1);
});

test('sync propaga a terceira falha de rede e encerra as tentativas', async () => {
  const errors = Array.from({ length: 3 }, (_, i) =>
    Object.assign(new Error(`conexão fechada ${i + 1}`), { code: 'network-failure' }));
  let calls = 0;
  await assert.rejects(syncWithRetry({ sync: async () => {
    throw errors[calls++];
  } }), actual => actual === errors[2]);
  assert.equal(calls, 3);
});

test('sem --reset reaproveita orçamento remoto existente sem apagar nem recriar', async () => {
  const remote = { cloudFileId: 'file-1', groupId: 'grupo-1', name: 'Demonstração', state: 'remote' };
  const local = { id: 'local-1', cloudFileId: 'file-1', groupId: 'grupo-1', name: 'Demonstração' };
  const calls = [];
  let downloaded = false;
  const apiRef = {
    getBudgets: async () => (downloaded ? [local] : [remote]),
    downloadBudget: async syncId => { calls.push(`download:${syncId}`); downloaded = true; },
  };
  const sendFn = async name => { calls.push(name); };

  const { budget, recreated } = await prepareDemoBudget({
    reset: false, name: 'Demonstração', serverURL: 'http://actual.invalid', password: 'x', apiRef, sendFn,
  });

  assert.equal(recreated, false);
  assert.equal(budget.id, 'local-1');
  assert.deepEqual(calls, ['download:grupo-1']);
  assert.ok(!calls.includes('delete-budget'), 'sem --reset não pode apagar o orçamento existente');
  assert.ok(!calls.includes('create-budget'), 'sem --reset não pode recriar o orçamento existente');
});
