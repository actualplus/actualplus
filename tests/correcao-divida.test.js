'use strict';
// Correção automática de empréstimo sem extrato: datas-base, taxa Price e cálculo por período.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const dates = require('../lib/dates.js');
const {
  baseDate, nextBaseDate, nominalPeriod, monthlyEquivalent, priceMonthlyRate, correctPeriod,
  estimateNext,
} = require('../actual/correcao-divida.js');

/** @type {any} */
const PREFIXADO_2 = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };
const NOMINAL = { from: '2026-11-07', to: '2026-12-07' };
/** @param {any} condicoes @param {string} de @param {string} ate */
const seg = (condicoes, de, ate) => ({ condicoes, de, ate });
/** @type {any} */
const NO_INDICES = { mensal: {}, datado: {}, diario: {} };

/** @param {string} from @param {string} to @param {number} annual */
function businessDays(from, to, annual) {
  /** @type {Record<string, number>} */
  const out = {};
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d = new Date(d.getTime() + 86400000)) {
    const iso = d.toISOString().slice(0, 10);
    if (dates.isBusinessDay(dates.parseIso(iso))) out[iso] = annual;
  }
  return out;
}

/** Série SGS 432: valor em todo dia corrido, inclusive fins de semana e feriados.
 * @param {string} from @param {string} to @param {number} annual */
function everyDay(from, to, annual) {
  /** @type {Record<string, number>} */
  const out = {};
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d = new Date(d.getTime() + 86400000)) {
    out[d.toISOString().slice(0, 10)] = annual;
  }
  return out;
}

/** @param {any} [over] @returns {any} */
const run = (over) => correctPeriod({
  segments: [seg(PREFIXADO_2, '2026-11-07', '2026-12-07')], openingBalance: -100000, movements: [],
  period: NOMINAL, nominal: NOMINAL, indices: NO_INDICES, ...over,
});

test('data-base: mês sem o dia usa o último dia', () => {
  assert.equal(baseDate(2026, 2, 31), '2026-02-28');
  assert.equal(baseDate(2028, 2, 30), '2028-02-29');
  assert.equal(baseDate(2026, 12, 7), '2026-12-07');
});

test('próxima data-base é estritamente posterior; período nominal é o mês anterior', () => {
  assert.equal(nextBaseDate(7, '2026-12-02'), '2026-12-07');
  assert.equal(nextBaseDate(7, '2026-12-07'), '2027-01-07');
  assert.equal(nextBaseDate(31, '2026-01-31'), '2026-02-28');
  assert.deepEqual(nominalPeriod(7, '2026-12-07'), NOMINAL);
  assert.deepEqual(nominalPeriod(31, '2026-03-31'), { from: '2026-02-28', to: '2026-03-31' });
});

test('taxa anual vira mensal equivalente composta', () => {
  assert.ok(Math.abs(monthlyEquivalent({ valor: 0.24, periodo: 'anual' }) - (1.24 ** (1 / 12) - 1)) < 1e-12);
  assert.equal(monthlyEquivalent({ valor: 0.02, periodo: 'mensal' }), 0.02);
});

test('Price: 20.000 financiados em 60 parcelas de 530 dão ~1,6676% a.m.', () => {
  const rate = priceMonthlyRate({ financed: 2000000, installment: 53000, count: 60 });
  assert.equal((rate * 100).toFixed(4), '1.6676');
});

test('Price recusa parcela que não cobre o principal', () => {
  assert.equal(priceMonthlyRate({ financed: 2000000, installment: 30000, count: 60 }), null);
  assert.equal(priceMonthlyRate({ financed: 0, installment: 100, count: 60 }), null);
  assert.equal(priceMonthlyRate({ financed: 100, installment: 100, count: 0 }), null);
});

test('prefixado 2% a.m. sobre R$ 1.000 no período cheio rende R$ 20,00', () => {
  assert.deepEqual(run({}).amount, 2000);
});

test('índice + taxa: INPC 0,41% + 2% a.m. compõe os fatores', () => {
  const cond = { ...PREFIXADO_2, tipo: 'indice-taxa', indice: { chave: 'inpc', percentualCdi: null } };
  const result = run({
    segments: [seg(cond, '2026-11-07', '2026-12-07')],
    indices: { ...NO_INDICES, mensal: { inpc: { '2026-11': 0.0041 } } },
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.amount, Math.round(100000 * (1.02 * 1.0041 - 1)));
});

test('taxa anual 24% a.a. rende a mensal equivalente', () => {
  const cond = { ...PREFIXADO_2, taxa: { valor: 0.24, periodo: 'anual' } };
  const result = run({ segments: [seg(cond, '2026-11-07', '2026-12-07')] });
  assert.equal(result.amount, Math.round(100000 * (1.24 ** (1 / 12) - 1)));
});

test('CDI é acumulado dia a dia, com o % do CDI', () => {
  const cond = { tipo: 'indice', taxa: null, indice: { chave: 'cdi', percentualCdi: 50 }, diaBase: 7, deflacao: false };
  const diario = { cdi: businessDays('2026-11-08', '2026-12-07', 0.105) };
  const days = Object.keys(diario.cdi).length;
  const daily = (1.105 ** (1 / 252) - 1) * 0.5;
  const result = run({ segments: [seg(cond, '2026-11-07', '2026-12-07')], indices: { ...NO_INDICES, diario }, today: '2026-12-09' });
  assert.equal(result.amount, Math.round(100000 * ((1 + daily) ** days - 1)));
});

test('deflação: índice negativo conta como 0 e só reduz o saldo se a opção estiver ligada', () => {
  const cond = { tipo: 'indice', taxa: null, indice: { chave: 'ipca', percentualCdi: null }, diaBase: 7, deflacao: false };
  const indices = { ...NO_INDICES, mensal: { ipca: { '2026-11': -0.001 } } };
  assert.equal(run({ segments: [seg(cond, '2026-11-07', '2026-12-07')], indices }).amount, 0);
  const reduces = run({ segments: [seg({ ...cond, deflacao: true }, '2026-11-07', '2026-12-07')], indices });
  assert.equal(reduces.amount, -100);
});

test('pagamento no meio do período: cada trecho rende pelos seus dias', () => {
  const result = run({ movements: [{ date: '2026-11-22', amount: 50000 }] });
  assert.equal(result.amount, Math.round(150000 * (1.02 ** 0.5 - 1)));
});

test('saldo zerado ou credor não rende', () => {
  assert.equal(run({ openingBalance: 0 }).amount, 0);
  assert.equal(run({ openingBalance: 5000 }).amount, 0);
});

test('primeiro período parcial: proporcional aos dias desde a ativação', () => {
  const result = run({ period: { from: '2026-12-02', to: '2026-12-07' } });
  assert.equal(result.amount, Math.round(100000 * (1.02 ** (5 / 30) - 1)));
});

test('troca de condições no meio do período fecha o trecho antigo pro rata', () => {
  const novo = { ...PREFIXADO_2, taxa: { valor: 0.03, periodo: 'mensal' } };
  const result = run({
    segments: [seg(PREFIXADO_2, '2026-11-07', '2026-11-22'), seg(novo, '2026-11-22', '2026-12-07')],
  });
  assert.ok(Math.abs(result.amount - (100000 * (1.02 ** 0.5 - 1) + 100000 * (1.03 ** 0.5 - 1))) <= 0.5);
});

test('índice mensal ainda não divulgado adia o período', () => {
  const cond = { ...PREFIXADO_2, tipo: 'indice', indice: { chave: 'ipca', percentualCdi: null } };
  const result = run({ segments: [seg(cond, '2026-11-07', '2026-12-07')] });
  assert.deepEqual(result, { status: 'pending', missing: 'ipca' });
});

test('CDI sem ponto até a data-base adia o período', () => {
  const cond = { tipo: 'indice', taxa: null, indice: { chave: 'cdi', percentualCdi: 100 }, diaBase: 7, deflacao: false };
  const diario = { cdi: businessDays('2026-11-08', '2026-12-04', 0.105) };
  const result = run({ segments: [seg(cond, '2026-11-07', '2026-12-07')], indices: { ...NO_INDICES, diario } });
  assert.deepEqual(result, { status: 'pending', missing: 'cdi' });
});

test('TR e poupança usam o ponto vigente na data-base anterior', () => {
  const cond = { ...PREFIXADO_2, tipo: 'indice', indice: { chave: 'tr', percentualCdi: null } };
  const datado = { tr: { '2026-11-06': 0.0005, '2026-11-09': 0.0009 } };
  const result = run({ segments: [seg(cond, '2026-11-07', '2026-12-07')], indices: { ...NO_INDICES, datado } });
  assert.equal(result.amount, 50);
});

test('sem correção não rende e não depende de índice', () => {
  const cond = { tipo: 'sem-correcao', taxa: null, indice: null, diaBase: 7, deflacao: false };
  assert.equal(run({ segments: [seg(cond, '2026-11-07', '2026-12-07')] }).amount, 0);
});

test('estimativa usa o último índice conhecido para o período inteiro', () => {
  const cond = { ...PREFIXADO_2, tipo: 'indice-taxa', indice: { chave: 'ipca', percentualCdi: null } };
  /** @type {any} */
  const result = estimateNext({
    segments: [seg(cond, '2026-11-07', '2026-12-07')], openingBalance: -100000, movements: [],
    period: NOMINAL, nominal: NOMINAL, known: { ipca: 0.004 },
  });
  assert.equal(result.amount, Math.round(100000 * (1.02 * 1.004 - 1)));
});

/** CDI 100% com data-base `base` (dia `day`), período do mês anterior; série só de dias úteis.
 * @param {string} from @param {string} base @param {number} day @param {string} lastObs @param {string} today */
function cdiRun(from, base, day, lastObs, today) {
  const cond = { tipo: 'indice', taxa: null, indice: { chave: 'cdi', percentualCdi: 100 }, diaBase: day, deflacao: false };
  const diario = { cdi: businessDays(dates.addDays(from, 1), lastObs, 0.105) };
  const period = { from, to: base };
  const result = run({ segments: [seg(cond, from, base)], period, nominal: period,
    indices: { ...NO_INDICES, diario }, today });
  const count = Object.keys(diario.cdi).filter(d => d > from && d <= base).length;
  return { result, count };
}
const dailyFactor = 1.105 ** (1 / 252) - 1;

for (const [name, from, base, day, last, after] of /** @type {const} */ ([
  ['sábado', '2026-11-05', '2026-12-05', 5, '2026-12-04', '2026-12-07'],
  ['domingo', '2026-11-06', '2026-12-06', 6, '2026-12-04', '2026-12-07'],
  ['feriado nacional', '2026-10-20', '2026-11-20', 20, '2026-11-19', '2026-11-23'],
])) {
  test(`CDI com data-base em ${name}: série até o último dia útil basta depois do próximo dia útil`, () => {
    const waiting = cdiRun(from, base, day, last, after);
    assert.deepEqual(waiting.result, { status: 'pending', missing: 'cdi' });
    const ok = cdiRun(from, base, day, last, dates.addDays(after, 1));
    assert.equal(ok.result.status, 'ok');
    assert.equal(ok.result.amount, Math.round(100000 * ((1 + dailyFactor) ** ok.count - 1)));
  });
}

test('CDI com data-base em sábado: observação posterior à data-base completa a série na hora', () => {
  const { result, count } = cdiRun('2026-11-05', '2026-12-05', 5, '2026-12-07', '2026-12-07');
  assert.equal(result.status, 'ok');
  assert.equal(count, 20);
  assert.equal(result.amount, Math.round(100000 * ((1 + dailyFactor) ** 20 - 1)));
});

test('CDI sem o último dia útil do período segue pendente mesmo depois da data-base', () => {
  const { result } = cdiRun('2026-11-05', '2026-12-05', 5, '2026-12-03', '2026-12-20');
  assert.deepEqual(result, { status: 'pending', missing: 'cdi' });
});

test('estimativa de CDI não rende em feriado de dia útil (15% constante, R$ 100.000)', () => {
  const cond = { tipo: 'indice', taxa: null, indice: { chave: 'cdi', percentualCdi: 100 }, diaBase: 7, deflacao: false };
  /** @type {any} */
  const result = estimateNext({
    segments: [seg(cond, '2026-11-07', '2026-12-07')], openingBalance: -100000, movements: [],
    period: NOMINAL, nominal: NOMINAL, known: { cdi: 0.15 },
  });
  assert.ok(Math.abs(result.amount - 1115.4) <= 1, `obtido ${result.amount}`);
});

test('lançamento de Selic não rende em feriado de dia útil e coincide com a estimativa', () => {
  const cond = { tipo: 'indice', taxa: null, indice: { chave: 'selic', percentualCdi: 100 }, diaBase: 7, deflacao: false };
  // SGS 432 traz valor em todo dia corrido; 2026-11-20 é feriado em sexta-feira.
  const diario = { selic: everyDay('2026-11-08', '2026-12-07', 0.15) };
  const published = run({
    segments: [seg(cond, '2026-11-07', '2026-12-07')], indices: { ...NO_INDICES, diario }, today: '2026-12-09',
  });
  assert.equal(published.status, 'ok');
  assert.ok(Math.abs(published.amount - 1115.4) <= 1, `obtido ${published.amount}`);
  /** @type {any} */
  const estimate = estimateNext({
    segments: [seg(cond, '2026-11-07', '2026-12-07')], openingBalance: -100000, movements: [],
    period: NOMINAL, nominal: NOMINAL, known: { selic: 0.15 },
  });
  assert.equal(published.amount, estimate.amount);
});
