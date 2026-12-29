'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createToolbox } = require('../daemon/pergunte-tools.js');
const { EXECUTORES } = require('../daemon/ferramentas/registro.js');
const C = require('../daemon/ferramentas/comum.js');
const { getDb, closeDb, isReadOnlyDomain, ReadOnlyUnavailableError } = require('../lib/db.js');

const catalogs = { categories: [], payees: [], accounts: [] };
const NOVA = 'patrimonio';

function box(extra = {}) {
  return createToolbox({ catalogs, today: '2026-11-09', transactions: async () => [],
    recurring: async () => ({ active: [], monthlyTotal: 0, asOf: '2026-11-09' }),
    allowance: async () => ({}), ...extra });
}

/** Troca o executor de uma ferramenta por um falso durante o teste. */
function fakeExecutor(t, run) {
  const original = EXECUTORES[NOVA];
  EXECUTORES[NOVA] = run;
  t.after(() => { EXECUTORES[NOVA] = original; });
}

const write = () => getDb().prepare("INSERT INTO importacoes_legado(nome, importado_em) VALUES ('falso', 'x')").run();

test('executor que tenta gravar é recusado no Pergunte e nada vira bloco', async t => {
  getDb();
  closeDb();
  /** @type {any} */
  let failure;
  fakeExecutor(t, async () => {
    try { write(); } catch (error) { failure = error; throw error; }
    return {};
  });
  const { handlers, outputs } = box();
  await assert.rejects(handlers[NOVA]({}), { message: 'unavailable', toolError: true });
  assert.equal(outputs.length, 0);
  assert.match(failure.message, /readonly/);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM importacoes_legado WHERE nome = 'falso'").get().n, 0);
});

test('sem banco local, o escopo recusa em vez de criá-lo', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  closeDb();
  const file = path.join(process.env.ACTUALPLUS_CACHE_DIR, 'actualplus.sqlite');
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true });
  /** @type {any} */
  let failure;
  fakeExecutor(t, async () => {
    try { write(); } catch (error) { failure = error; throw error; }
    return {};
  });
  await assert.rejects(box().handlers[NOVA]({}), { toolError: true });
  assert.ok(failure instanceof ReadOnlyUnavailableError);
  assert.equal(fs.existsSync(file), false);
});

test('consultas de plano, catálogo e contas também rodam no escopo de leitura', async () => {
  const seen = [];
  const spy = value => async () => { seen.push(isReadOnlyDomain()); return value; };
  const { handlers } = box({ transactions: spy([]),
    recurring: spy({ active: [], monthlyTotal: 0, asOf: '2026-11-09' }),
    allowance: spy({ available: 100, perDay: 10, until: '2026-11-30', untilSalary: true, asOf: '2026-11-09', mode: 'diario' }) });
  await handlers.agregar({ from: '2026-10-01', to: '2026-10-31' });
  await handlers.recorrentes({});
  await handlers.livre_ate_salario({});
  assert.deepEqual(seen, [true, true, true]);
});

test('executor mais lento que o prazo vira erro de ferramenta e o resultado tardio é descartado', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {(value: any) => void} */
  let release = () => {};
  fakeExecutor(t, () => new Promise(resolve => { release = resolve; }));
  const { handlers, outputs } = box();
  const pending = assert.rejects(handlers[NOVA]({}), { message: /^timeout:/, toolError: true });
  t.mock.timers.tick(C.CALL_TIMEOUT_MS);
  await pending;
  release({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(outputs.length, 0);
});

test('consulta de plano que estoura o prazo não deixa bloco deslocado para a chamada seguinte', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {(value: any) => void} */
  let release = () => {};
  const { handlers, outputs } = box({ recurring: () => new Promise(resolve => { release = resolve; }) });
  const pending = assert.rejects(handlers.recorrentes({}), { message: /^timeout:/, toolError: true });
  t.mock.timers.tick(C.CALL_TIMEOUT_MS);
  await pending;
  release({ active: [], monthlyTotal: 0, asOf: '2026-11-09' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(outputs.length, 0);
});

test('argumentos fora do schema publicado são recusados antes do executor', async t => {
  let calls = 0;
  fakeExecutor(t, async () => { calls++; return {}; });
  await assert.rejects(box().handlers[NOVA]({ sql: 'x' }), { message: /invalid_arguments/, toolError: true });
  assert.equal(calls, 0);
});
