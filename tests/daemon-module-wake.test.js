'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { sleepServingModules } = require('../daemon/module-wake.js');

const min = n => new Date(Date.UTC(2027, 0, 4, 9, n)).getTime();

/** Relógio falso: `sleep` avança até o alvo; `runDue` roda no máximo um módulo. */
function cenario(t, { dues, lasts = 0, interrupt = false, interrupted = () => false }) {
  t.mock.timers.enable({ apis: ['Date'], now: min(0) });
  const slept = [];
  const runs = [];
  const host = {
    nextWakeAt: () => (dues[0] ? new Date(dues[0]) : null),
    runDue: async at => {
      if (!dues[0] || dues[0] > at.getTime()) return false;
      runs.push(dues.shift());
      t.mock.timers.setTime(Date.now() + lasts);
      return true;
    },
  };
  const sleep = async until => {
    slept.push(until);
    if (!interrupt) t.mock.timers.setTime(until);
    return interrupt;
  };
  return { slept, runs, deps: { host: () => host, sleep, interrupted } };
}

const tick = n => ({ at: new Date(min(n)), light: false });

test('atende os módulos e dorme até o tick planejado, sem antecipá-lo', async t => {
  const { slept, runs, deps } = cenario(t, { dues: [min(10), min(20)] });
  assert.equal(await sleepServingModules(tick(30), deps), true);
  assert.deepEqual(slept, [min(10), min(20), min(30)]);
  assert.equal(runs.length, 2);
});

test('sem módulo é um único sono e nada rodou', async t => {
  const { slept, deps } = cenario(t, { dues: [] });
  assert.equal(await sleepServingModules(tick(30), deps), false);
  assert.deepEqual(slept, [min(30)]);
});

test('tick vencido durante um módulo não inicia o seguinte nem dorme', async t => {
  const { slept, runs, deps } = cenario(t, { dues: [min(0), min(0)], lasts: 40 * 60_000 });
  await sleepServingModules(tick(30), deps);
  assert.equal(runs.length, 1);
  assert.deepEqual(slept, []);
});

test('acordado antes da hora devolve o controle ao laço sem rodar módulo', async t => {
  const { slept, runs, deps } = cenario(t, { dues: [min(10)], interrupt: true });
  await sleepServingModules(tick(30), deps);
  assert.equal(slept.length, 1);
  assert.equal(runs.length, 0);
});

test('pedido chegado durante o módulo encerra a espera', async t => {
  const { slept, deps } = cenario(t, { dues: [min(0)], interrupted: () => true });
  await sleepServingModules(tick(30), deps);
  assert.deepEqual(slept, []);
});

test('módulo vencido que não roda não faz o laço girar', async t => {
  const { slept, deps } = cenario(t, { dues: [min(0)] });
  deps.host().runDue = async () => false;
  await sleepServingModules(tick(3), deps);
  assert.deepEqual(slept, [min(1), min(2), min(3)]);
});
