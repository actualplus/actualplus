'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEmittedForecastStore, KEEP_MONTHS } = require('../actual/projecao-emitida-store.js');
const emitted = require('../actual/projecao-emitida.js');
const { emBanco } = require('./_documentos.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'projecao-emitida-'));
const store = name => createEmittedForecastStore(emBanco(path.join(tmp, name)));
const at = iso => new Date(`${iso}T09:00:00-03:00`);
const ACTUAL_PATH = require.resolve('../actual');

/** Projeção sintética no formato de `fetchBudgetForecastData`: dois meses, uma
 * despesa estimada, uma guiada por agenda, um aporte, uma receita e uma
 * categoria zerada. Só o primeiro mês tem orçamento. */
function forecastData(overrides = {}) {
  return {
    fcMonths: [202610, 202611],
    budgetMode: 'tracking',
    budgetedMoSet: new Set([202610]),
    budgeted: { mercado: { 202610: 90000 }, aluguel: { 202610: 200000 }, salario: { 202610: 800000 } },
    expCats: [{ id: 'mercado' }, { id: 'aluguel' }, { id: 'vazia' }],
    investSavCats: [{ id: 'reserva' }],
    incCats: [{ id: 'salario' }],
    catData: {
      mercado: { fc: { 202610: 100000, 202611: 110000 }, fcFonte: { 202610: 'mediana', 202611: 'sazonal' } },
      aluguel: { fc: { 202610: 200000, 202611: 200000 }, fcFonte: { 202610: 'agenda', 202611: 'agenda' } },
      vazia: { fc: {}, fcFonte: { 202610: 'zero', 202611: 'zero' } },
      reserva: { fc: { 202611: 50000 }, fcFonte: { 202610: 'zero', 202611: 'agenda' } },
      salario: { fc: { 202610: 800000, 202611: 800000 }, fcFonte: { 202610: 'agenda', 202611: 'agenda' } },
    },
    ...overrides,
  };
}

const EVENTS = [
  { id: 'sched-aluguel', kind: 'schedule', scheduleId: 'sched-aluguel', date: '2026-10-13',
    originalDueDate: '2026-10-10', amount: -200000, catId: 'aluguel', category: 'Aluguel' },
  { id: 'txn-parcela', kind: 'future-transaction', scheduleId: null, date: '2026-11-05',
    originalDueDate: '2026-11-05', amount: -33334, catId: null },
];

const build = (overrides = {}) => emitted.buildForecastRecord({
  data: forecastData(), events: EVENTS, now: at('2026-10-01'), budgetId: 'orc-1', appVersion: '1.2.3', ...overrides,
});

/** Roda `fn` com a fachada `actual/` trocada no cache de módulos.
 * @param {Record<string, any>} exports @param {() => Promise<void>} fn */
async function withActual(exports, fn) {
  const previous = require.cache[ACTUAL_PATH];
  require.cache[ACTUAL_PATH] = /** @type {any} */ ({ id: ACTUAL_PATH, filename: ACTUAL_PATH, loaded: true, exports });
  try { await fn(); }
  finally {
    if (previous) require.cache[ACTUAL_PATH] = previous;
    else delete require.cache[ACTUAL_PATH];
  }
}

test('o registro guarda projetado, orçado e ramo por categoria com valor, mês a mês', () => {
  const record = build();
  assert.ok(!('absent' in record));
  assert.deepEqual(record.months, [202610, 202611]);
  assert.deepEqual(record.categories.map(c => [c.id, c.kind]), [
    ['mercado', 'expense'], ['aluguel', 'expense'], ['reserva', 'contribution'], ['salario', 'income'],
  ]);
  const mercado = record.categories[0];
  assert.deepEqual(mercado.values, [100000, 110000]);
  assert.deepEqual(mercado.source, ['mediana', 'sazonal']);
  // Mês sem orçamento é lacuna, não "orçou zero".
  assert.deepEqual(mercado.budget, [90000, null]);
  assert.deepEqual(record.categories[2].budget, [0, null]);
});

test('o registro identifica orçamento, mês, data-base, versão e o evento pelo ID', () => {
  const record = build();
  assert.ok(!('absent' in record));
  assert.deepEqual(
    [record.budgetId, record.month, record.asOf, record.appVersion, record.budgetMode],
    ['orc-1', '2026-10', '2026-10-01', '1.2.3', 'tracking']);
  assert.equal(record.emittedAt, at('2026-10-01').toISOString());
  assert.deepEqual(record.events, [
    { kind: 'schedule', id: 'sched-aluguel', originalDueDate: '2026-10-10', date: '2026-10-13',
      amount: -200000, categoryId: 'aluguel' },
    { kind: 'future-transaction', id: 'txn-parcela', originalDueDate: '2026-11-05', date: '2026-11-05',
      amount: -33334, categoryId: null },
  ]);
  assert.ok(!JSON.stringify(record).includes('Aluguel'), 'nome não entra: a identidade é o ID');
});

test('Envelope não tem plano Tracking: o orçado fica nulo em todo mês', () => {
  const record = build({ data: forecastData({ budgetMode: 'envelope' }) });
  assert.ok(!('absent' in record));
  assert.deepEqual(record.categories[0].budget, [null, null]);
});

test('projeção sem meses vira registro de ausência, nunca projeção zerada', () => {
  const record = build({ data: forecastData({ fcMonths: [] }) });
  assert.ok('absent' in record);
  assert.equal(record.absent, 'projeção sem meses');
  assert.ok(!('categories' in record));
});

test('abertura vale até o primeiro dia útil do mês; depois é meio do mês', () => {
  // Outubro de 2026 começa numa quinta: o dia 1 é o primeiro dia útil.
  assert.equal(emitted.forecastOrigin(at('2026-10-01')), 'opening');
  assert.equal(emitted.forecastOrigin(at('2026-10-02')), 'mid-month');
  assert.equal(emitted.forecastOrigin(at('2026-10-12')), 'mid-month');
  // Agosto de 2026 começa num sábado: sábado, domingo e a segunda, dia 3, ainda são abertura.
  assert.equal(emitted.forecastOrigin(at('2026-08-01')), 'opening');
  assert.equal(emitted.forecastOrigin(at('2026-08-03')), 'opening');
  assert.equal(emitted.forecastOrigin(at('2026-08-04')), 'mid-month');
});

test('a primeira projeção do mês fica: repetir a chave não regrava', () => {
  const s = store('primeira.json');
  assert.equal(s.record(build()), 'recorded');
  const depois = build({ now: at('2026-10-09'), data: forecastData({ fcMonths: [202610] }) });
  assert.equal(s.record(depois), 'kept');
  const saved = s.get('orc-1', '2026-10');
  assert.ok(saved && !('absent' in saved));
  assert.deepEqual([saved.asOf, saved.months.length], ['2026-10-01', 2]);
});

test('ausência cede à primeira projeção válida e nunca troca uma projeção', () => {
  const s = store('ausencia.json');
  const absent = build({ data: forecastData({ fcMonths: [] }) });
  assert.equal(s.record(absent), 'recorded');
  assert.equal(s.record(absent), 'kept');
  assert.equal(s.record(build({ now: at('2026-10-05') })), 'recorded');
  assert.equal(s.record(absent), 'kept');
  const saved = s.get('orc-1', '2026-10');
  assert.ok(saved && !('absent' in saved));
  assert.equal(saved.origin, 'mid-month');
});

test('outro orçamento e outro mês não dividem a chave', () => {
  const s = store('chaves.json');
  s.record(build());
  assert.equal(s.record(build({ budgetId: 'orc-2' })), 'recorded');
  assert.equal(s.record(build({ now: at('2026-11-02') })), 'recorded');
  assert.equal(Object.keys(s.read().forecasts).length, 3);
  assert.equal(s.get('orc-3', '2026-10'), null);
});

test(`ficam os últimos ${KEEP_MONTHS} meses, contados da projeção mais nova`, () => {
  const s = store('retencao.json');
  for (let index = 0; index <= KEEP_MONTHS; index++) {
    s.record(build({ now: new Date(2026, 9 + index, 1, 9) }));
  }
  const months = Object.values(s.read().forecasts).map(f => f.month).sort();
  assert.equal(months.length, KEEP_MONTHS);
  assert.deepEqual([months[0], months[months.length - 1]], ['2026-11', '2028-10']);
});

test('a gravação vai ao banco; documento inválido é tratado como ausente e avisa', () => {
  const s = store('forma.json');
  s.record(build());
  assert.equal(fs.existsSync(s.filePath), false, 'a gravação vai ao banco');
  const warnings = [];
  const broken = createEmittedForecastStore(emBanco(path.join(tmp, 'quebrado.json'), { onWarning: m => warnings.push(m) }));
  fs.writeFileSync(broken.filePath, '{"schemaVersion":1,"forecasts":{"x":{"month":"2026-10"}}}');
  assert.deepEqual(broken.read().forecasts, {});
  assert.equal(warnings.length, 1);
  assert.throws(() => s.record(/** @type {any} */ ({ month: '2026-10' })), /invalid/);
});

test('a leitura com contexto pede os meses da janela e calcula a projeção uma vez só', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 24) });
  const calls = [];
  const contextCalls = [];
  const snapshots = new Map();
  await withActual({
    fetchBudgetForecastData: opts => { calls.push(opts); return { fcMonths: [202610], budgetMode: 'envelope' }; },
    loadBudgetContext: async months => { contextCalls.push(months); return { mode: 'envelope', snapshots, months }; },
  }, async () => {
    const { data, budgetContext } = await emitted.fetchForecastWithContext();
    assert.equal(data.budgetMode, 'envelope');
    assert.equal(budgetContext.mode, 'envelope');
  });
  const hist = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(2025, 9 + i, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  });
  const fc = Array.from({ length: 13 }, (_, i) => {
    const d = new Date(2026, 9 + i, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  });
  assert.deepEqual(contextCalls, [hist.concat(fc)], 'os meses pedidos são os da janela');
  assert.deepEqual(calls, [
    { ...emitted.EMITTED_WINDOW, budgetMode: 'envelope', budgetContextByMonth: snapshots },
  ], 'nada de primeira passagem completa');
});

test('contexto que falha avisa quem chamou e mantém a primeira leitura', async () => {
  const errors = [];
  let reads = 0;
  await withActual({
    fetchBudgetForecastData: () => { reads++; return { fcMonths: [202610] }; },
    loadBudgetContext: async () => { throw new Error('SDK fora'); },
  }, async () => {
    const { data, budgetContext } = await emitted.fetchForecastWithContext(
      e => errors.push(/** @type {Error} */ (e).message));
    assert.deepEqual([data.fcMonths, budgetContext], [[202610], null]);
  });
  assert.deepEqual([reads, errors], [1, ['SDK fora']]);
});

test('sem loadBudgetContext o resultado é a leitura única, sem contexto', async () => {
  const calls = [];
  await withActual({
    fetchBudgetForecastData: opts => { calls.push(opts); return { fcMonths: [202610] }; },
  }, async () => {
    const { data, budgetContext } = await emitted.fetchForecastWithContext();
    assert.deepEqual([data.fcMonths, budgetContext], [[202610], null]);
  });
  assert.deepEqual(calls, [emitted.EMITTED_WINDOW]);
});

test('registrar o mês: grava uma vez, e mês já gravado não relê a projeção', async () => {
  const s = store('fase.json');
  let reads = 0;
  await withActual({
    fetchBudgetForecastData: () => { reads++; return forecastData(); },
    fetchKnownCashEvents: () => EVENTS,
  }, async () => {
    const input = { now: at('2026-10-01'), actualBudget: { budgetId: 'orc-1' }, appVersion: '1.2.3', store: s };
    assert.deepEqual(await emitted.recordEmittedForecast(input), { status: 'recorded', month: '2026-10' });
    assert.deepEqual(await emitted.recordEmittedForecast(input), { status: 'kept', month: '2026-10' });
  });
  assert.equal(reads, 1);
  const saved = s.get('orc-1', '2026-10');
  assert.ok(saved && !('absent' in saved));
  assert.equal(saved.events.length, 2);
});

test('leitura que falha registra a ausência com o motivo, e a execução seguinte tenta de novo', async () => {
  const s = store('falha.json');
  const input = { now: at('2026-10-01'), actualBudget: { budgetId: 'orc-1' }, appVersion: '1.2.3', store: s };
  await withActual({
    fetchBudgetForecastData: () => { throw new Error('banco ilegível'); },
  }, async () => {
    assert.deepEqual(await emitted.recordEmittedForecast(input),
      { status: 'absent', month: '2026-10', reason: 'banco ilegível' });
  });
  await withActual({
    fetchBudgetForecastData: () => forecastData(),
    fetchKnownCashEvents: () => [],
  }, async () => {
    assert.equal((await emitted.recordEmittedForecast({ ...input, now: at('2026-10-02') })).status, 'recorded');
  });
  const saved = s.get('orc-1', '2026-10');
  assert.ok(saved && !('absent' in saved));
  assert.equal(saved.origin, 'mid-month');
});

test('registro já gravado com 12 meses continua legível e comparável mês a mês', () => {
  const months = Array.from({ length: 12 }, (_, i) => (i < 3 ? 202610 + i : 202701 + i - 3));
  const antigo = build({ data: forecastData({ fcMonths: months }) });
  const s = store('antigo.json');
  assert.equal(s.record(antigo), 'recorded');
  const lido = /** @type {any} */ (s.get('orc-1', '2026-10'));
  assert.deepEqual(lido.months, months);
  const mercado = lido.categories.find(c => c.id === 'mercado');
  assert.equal(mercado.values[lido.months.indexOf(202611)], 110000);
});
