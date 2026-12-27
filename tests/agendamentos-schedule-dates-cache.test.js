'use strict';
// @ts-check
require('./_setup');

// Memorização da projeção de datas entre chamadas: só a via padrão do SDK
// compartilha o cache; getDates injetado continua isolado.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const sdk = require('../actual/sdk.js');
const { projectScheduleDates } = require('../actual/schedule-dates.js');

/**
 * @param {(date: any, options: any) => string[]} compute
 * @returns {{calls: Array<{date: any, options: any}>, restore: () => void}}
 */
function stubSdk(compute) {
  const original = sdk.loadActualAPI;
  /** @type {Array<{date: any, options: any}>} */
  const calls = [];
  sdk.loadActualAPI = async () => ({
    getScheduleDates: async (date, options) => {
      calls.push({ date, options });
      return compute(date, options);
    },
  });
  return { calls, restore() { sdk.loadActualAPI = original; } };
}

const monthly = (/** @type {string} */ start, extra = {}) => ({
  frequency: 'monthly', interval: 1, start, patterns: [], endMode: 'never', ...extra,
});

test('projectScheduleDates: a segunda projeção com as mesmas regras e opções não chama o SDK', async () => {
  const rule = monthly('2031-01-31');
  const options = { start: '2031-01-01', end: '2031-12-31' };
  const expected = ['2031-01-31', '2031-03-31', '2031-05-31'];
  const stub = stubSdk(() => expected);
  try {
    const first = await projectScheduleDates([{ key: 'a', date: rule, options }]);
    const second = await projectScheduleDates([{ key: 'b', date: rule, options }]);
    assert.equal(stub.calls.length, 1);
    assert.deepEqual(first.get('a'), expected);
    assert.deepEqual(second.get('b'), expected);
  } finally { stub.restore(); }
});

test('projectScheduleDates: mudar regra, início, fim ou contagem chama o SDK de novo', async () => {
  const rule = monthly('2032-01-31');
  const options = { start: '2032-01-01', end: '2032-12-31' };
  const stub = stubSdk(() => ['2032-01-31']);
  try {
    await projectScheduleDates([{ key: 'base', date: rule, options }]);
    assert.equal(stub.calls.length, 1);

    await projectScheduleDates([{ key: 'regra', date: { ...rule, interval: 2 }, options }]);
    assert.equal(stub.calls.length, 2, 'mudar a regra é outra chave');

    await projectScheduleDates([{ key: 'inicio', date: rule, options: { ...options, start: '2032-02-01' } }]);
    assert.equal(stub.calls.length, 3, 'mudar o início é outra chave');

    await projectScheduleDates([{ key: 'fim', date: rule, options: { ...options, end: '2032-11-30' } }]);
    assert.equal(stub.calls.length, 4, 'mudar o fim é outra chave');

    await projectScheduleDates([{ key: 'contagem', date: rule, options: { start: options.start, count: 3 } }]);
    assert.equal(stub.calls.length, 5, 'mudar a contagem é outra chave');
  } finally { stub.restore(); }
});

test('projectScheduleDates: falha da API não fica guardada', async () => {
  const rule = monthly('2033-01-31');
  const options = { start: '2033-01-01', end: '2033-12-31' };
  let attempt = 0;
  const stub = stubSdk(() => {
    attempt++;
    if (attempt === 1) throw { type: 'APIError', message: 'recusado' };
    return ['2033-01-31'];
  });
  try {
    const failed = await projectScheduleDates([{ key: 'a', date: rule, options }]);
    assert.equal(failed.size, 0);
    assert.equal(stub.calls.length, 1);
    const retried = await projectScheduleDates([{ key: 'b', date: rule, options }]);
    assert.equal(stub.calls.length, 2, 'a falha anterior não virou cache');
    assert.deepEqual(retried.get('b'), ['2033-01-31']);
    const cached = await projectScheduleDates([{ key: 'c', date: rule, options }]);
    assert.equal(stub.calls.length, 2, 'o sucesso passa a ser memorizado');
    assert.deepEqual(cached.get('c'), ['2033-01-31']);
  } finally { stub.restore(); }
});

test('projectScheduleDates: o chamador recebe cópia e alterar a leitura não afeta o cache', async () => {
  const rule = monthly('2034-01-31');
  const options = { start: '2034-01-01', end: '2034-12-31' };
  const source = ['2034-01-31', '2034-03-31'];
  const stub = stubSdk(() => source);
  try {
    const first = await projectScheduleDates([{ key: 'a', date: rule, options }]);
    const returned = /** @type {string[]} */ (first.get('a'));
    returned.push('2034-12-31');
    assert.deepEqual(source, ['2034-01-31', '2034-03-31'], 'alterar a leitura não altera a origem');

    const second = await projectScheduleDates([{ key: 'b', date: rule, options }]);
    assert.equal(stub.calls.length, 1);
    assert.deepEqual(second.get('b'), ['2034-01-31', '2034-03-31']);
    assert.notEqual(second.get('b'), source);
  } finally { stub.restore(); }
});

test('projectScheduleDates: getDates injetado não lê nem grava o cache compartilhado', async () => {
  const rule = monthly('2035-01-31');
  const options = { start: '2035-01-01', end: '2035-12-31' };
  let injectedCalls = 0;
  const injected = async () => {
    injectedCalls++;
    return ['2035-01-31'];
  };
  const stub = stubSdk(() => ['2036-01-31']);
  try {
    await projectScheduleDates([{ key: 'i1', date: rule, options }], injected);
    await projectScheduleDates([{ key: 'i2', date: rule, options }], injected);
    assert.equal(injectedCalls, 2, 'cada projeção injetada chama o injetado');

    await projectScheduleDates([{ key: 's1', date: rule, options }]);
    assert.equal(stub.calls.length, 1, 'o injetado não populou o cache do SDK');
    assert.deepEqual(stub.calls[0], { date: rule, options });

    await projectScheduleDates([{ key: 'i3', date: rule, options }], injected);
    assert.equal(injectedCalls, 3, 'o cache do SDK não é usado pelo injetado');
  } finally { stub.restore(); }
});

test('projectScheduleDates: o cache compartilhado tem tamanho limitado', async () => {
  const options = { start: '2037-01-01', end: '2037-12-31' };
  const stub = stubSdk(() => ['2037-01-31']);
  try {
    const rule = (/** @type {number} */ i) => ({ ...monthly('2037-01-31'), marker: i });
    await projectScheduleDates([{ key: 'primeira', date: rule(0), options }]);
    assert.equal(stub.calls.length, 1);
    for (let i = 1; i <= 1100; i++) {
      await projectScheduleDates([{ key: `k${i}`, date: rule(i), options }]);
    }
    assert.equal(stub.calls.length, 1101);
    await projectScheduleDates([{ key: 'recente', date: rule(1100), options }]);
    assert.equal(stub.calls.length, 1101, 'a entrada recente continua no cache');
    await projectScheduleDates([{ key: 'antiga', date: rule(0), options }]);
    assert.equal(stub.calls.length, 1102, 'a entrada mais antiga saiu do cache limitado');
  } finally { stub.restore(); }
});
