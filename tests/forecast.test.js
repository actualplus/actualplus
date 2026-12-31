'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  median,
  scheduleCategory,
  expandSchedule,
  computeNetWorthProjection,
  forecastWindowMonths,
  PAGE_WINDOW,
  _coverEstimate,
} = require('../actual/forecast.js');

// ── known-fact coverage ─────────────────────────────────────────────────────────

test('_coverEstimate: known facts cover only the pending estimate', () => {
  assert.equal(typeof _coverEstimate, 'function', 'forecast must export the coverage contract');
  assert.equal(_coverEstimate(50000, 30000), 50000);
  assert.equal(_coverEstimate(50000, 70000), 70000);
  assert.equal(_coverEstimate(50000, -10000), 40000);
});

// ── median ────────────────────────────────────────────────────────────────────

test('median: empty array → 0', () => {
  assert.equal(median([]), 0);
});

test('median: single element', () => {
  assert.equal(median([500]), 500);
});

test('median: odd length', () => {
  assert.equal(median([1, 5, 3]), 3);
});

test('median: even length → rounded average of two middle', () => {
  assert.equal(median([1, 3, 5, 7]), 4);
});

test('median: even length rounds correctly', () => {
  // (3 + 4) / 2 = 3.5 → rounds to 4
  assert.equal(median([4, 3, 10, 1]), 4);
});

test('median: ignores outliers (uses sorted middle)', () => {
  // sorted: [1, 2, 100, 1000] → middle: (2+100)/2 = 51
  assert.equal(median([1000, 1, 2, 100]), 51);
});

// ── scheduleCategory ──────────────────────────────────────────────────────────

test('scheduleCategory: returns category id from action set', () => {
  const actions = JSON.stringify([
    { field: 'payee', op: 'set', value: 'foo' },
    { field: 'category', op: 'set', value: 'cat-123' },
  ]);
  assert.equal(scheduleCategory(actions), 'cat-123');
});

test('scheduleCategory: returns null when no category action', () => {
  const actions = JSON.stringify([{ field: 'payee', op: 'set', value: 'foo' }]);
  assert.equal(scheduleCategory(actions), null);
});

test('scheduleCategory: returns null on invalid JSON', () => {
  assert.equal(scheduleCategory('not-json'), null);
});

test('scheduleCategory: returns null on empty array', () => {
  assert.equal(scheduleCategory('[]'), null);
});

// ── expandSchedule ────────────────────────────────────────────────────────────

// Helpers
const fcEnd = new Date(2026, 11, 31); // Dec 31, 2026
const fcSet = new Set([202607, 202608, 202609, 202610, 202611, 202612]);

const nextDate = 20260701; // July 1, 2026 as YYYYMMDD

function rule(freq, interval = 1, extra = {}) {
  return JSON.stringify({ frequency: freq, interval, ...extra });
}

test('expandSchedule: monthly — fires every month in window', () => {
  const occ = expandSchedule(rule('monthly'), nextDate, fcEnd, fcSet);
  assert.deepEqual(occ, [202607, 202608, 202609, 202610, 202611, 202612]);
});

test('expandSchedule: monthly with interval 2 — every other month', () => {
  const occ = expandSchedule(rule('monthly', 2), nextDate, fcEnd, fcSet);
  assert.deepEqual(occ, [202607, 202609, 202611]);
});

test('expandSchedule: yearly — fires once if next_date in window', () => {
  const occ = expandSchedule(rule('yearly'), nextDate, fcEnd, fcSet);
  assert.deepEqual(occ, [202607]); // July 2026 only
});

test('expandSchedule: weekly — multiple firings per month', () => {
  const nd = 20260701; // July 1
  const occ = expandSchedule(rule('weekly'), nd, fcEnd, fcSet);
  // July 1, 8, 15, 22, 29, Aug 5, 12, 19, 26, Sep 2, 9, 16, 23, 30...
  // All map to months Jul–Dec
  assert.ok(occ.length >= 6);
  assert.ok(occ.every(m => fcSet.has(m)));
});

test('expandSchedule: endMode never — ignores endDate', () => {
  const r = rule('monthly', 1, { endMode: 'never', endDate: '2026-08-01' });
  const occ = expandSchedule(r, nextDate, fcEnd, fcSet);
  // endDate ignored when endMode=never — fires all 6 months
  assert.deepEqual(occ, [202607, 202608, 202609, 202610, 202611, 202612]);
});

test('expandSchedule: endMode with endDate stops early', () => {
  const r = rule('monthly', 1, { endMode: 'on_date', endDate: '2026-09-01' });
  const occ = expandSchedule(r, nextDate, fcEnd, fcSet);
  // Only Jul, Aug (Sep 1 is the bound, Sep fires on Sep 1 which is <= bound)
  assert.ok(occ.length <= 3);
  assert.ok(!occ.includes(202611));
  assert.ok(!occ.includes(202612));
});

test('expandSchedule: unknown frequency → empty', () => {
  assert.deepEqual(expandSchedule(rule('biweekly'), nextDate, fcEnd, fcSet), []);
});

test('expandSchedule: invalid JSON → empty', () => {
  assert.deepEqual(expandSchedule('not-json', nextDate, fcEnd, fcSet), []);
});

test('expandSchedule: no frequency in rule → empty', () => {
  assert.deepEqual(expandSchedule('{"interval":1}', nextDate, fcEnd, fcSet), []);
});

test('expandSchedule: next_date outside fcSet → empty', () => {
  // next_date in Jan 2027, past fcEnd
  const occ = expandSchedule(rule('monthly'), 20270101, fcEnd, fcSet);
  assert.deepEqual(occ, []);
});

// ── expandSchedule: rolling window crossing the year boundary ─────────────────

const fcEndRolling = new Date(2027, 5, 30); // Jun 30, 2027
const fcSetRolling = new Set([
  202607, 202608, 202609, 202610, 202611, 202612,
  202701, 202702, 202703, 202704, 202705, 202706,
]);

test('expandSchedule: monthly crosses year boundary — fires all 12 months', () => {
  const occ = expandSchedule(rule('monthly'), 20260701, fcEndRolling, fcSetRolling);
  assert.deepEqual(occ, [
    202607, 202608, 202609, 202610, 202611, 202612,
    202701, 202702, 202703, 202704, 202705, 202706,
  ]);
});

test('expandSchedule: yearly landing in the next year is captured', () => {
  // IPVA-like schedule: next_date Feb 2027, window Jul/26–Jun/27
  const occ = expandSchedule(rule('yearly'), 20270210, fcEndRolling, fcSetRolling);
  assert.deepEqual(occ, [202702]);
});

test('expandSchedule: endDate before the year boundary truncates the expansion', () => {
  const r = rule('monthly', 1, { endMode: 'on_date', endDate: '2026-10-15' });
  const occ = expandSchedule(r, 20260701, fcEndRolling, fcSetRolling);
  assert.deepEqual(occ, [202607, 202608, 202609, 202610]);
});

// ── expandSchedule: day clamping (short-month overflow) ────────────────────────

test('expandSchedule: monthly day-31 fires every month, clamped in short months', () => {
  // next_date Jul 31 — Sep/Nov/Feb/Apr/Jun have no day 31.
  const occ = expandSchedule(rule('monthly'), 20260731, fcEndRolling, fcSetRolling);
  assert.deepEqual(occ, [
    202607, 202608, 202609, 202610, 202611, 202612,
    202701, 202702, 202703, 202704, 202705, 202706,
  ], 'every month fires exactly once — none dropped, none drifted to the 1st');
});

test('expandSchedule: monthly day-31 does not drift later months to the 1st', () => {
  const occ = expandSchedule(rule('monthly'), 20260731, fcEndRolling, fcSetRolling);
  // Reusing a mutated getDate() after the Sep overflow used to permanently
  // drift every later occurrence to the 1st of the month instead of the 31st.
  // We can't observe the day-of-month directly through the YYYYMM output, so
  // assert the month set is exactly the 12 expected months (no gaps, no dupes).
  assert.equal(occ.length, 12);
  assert.equal(new Set(occ).size, 12);
});

test('expandSchedule: monthly day-30 clamps to Feb 28 in a non-leap year', () => {
  const occ = expandSchedule(rule('monthly'), 20260730, fcEndRolling, fcSetRolling);
  assert.ok(occ.includes(202702), 'Feb still fires via clamping, not dropped');
});

test('expandSchedule: yearly on Feb 29 clamps to Feb 28 in a non-leap year', () => {
  const fcEnd2 = new Date(2028, 5, 30);
  const fcSet2 = new Set([202702, 202802]);
  const occ = expandSchedule(rule('yearly'), 20260229, fcEnd2, fcSet2);
  assert.deepEqual(occ, [202702, 202802], 'both Feb 2027 and Feb 2028 fire, clamped');
});

// ── expandSchedule: bare ISO date (one-shot schedule) ─────────────────────────

test('expandSchedule: bare ISO date in window → single occurrence', () => {
  // Actual Budget stores one-shot schedules as "YYYY-MM-DD" instead of JSON.
  const occ = expandSchedule('2026-07-23', 20260723, fcEnd, fcSet);
  assert.deepEqual(occ, [202607]);
});

test('expandSchedule: bare ISO date outside fcSet → empty', () => {
  const occ = expandSchedule('2027-03-15', 20270315, fcEnd, fcSet);
  assert.deepEqual(occ, []);
});

test('expandSchedule: bare ISO date derives month from nextDateInt, not the string', () => {
  // The string and next_date always match in practice, but expandSchedule must
  // use nextDateInt (YYYYMMDD int) to compute the month — the string is only a
  // format signal, not a parseable date in this branch.
  const occ = expandSchedule('2026-07-23', 20260723, fcEndRolling, fcSetRolling);
  assert.deepEqual(occ, [202607]);
});

// ── expandSchedule: daily ──────────────────────────────────────────────────────
// Antes do fix, `daily` não estava na lista de frequências aceitas — o
// schedule sumia inteiro do forecast mensal/Big-4/divergências (mas a tabela
// de 60 dias, que usa outra implementação, continuava mostrando).

test('expandSchedule: daily — fires every day, um push por ocorrência (soma no schedAmt)', () => {
  const occ = expandSchedule(rule('daily'), nextDate, fcEnd, fcSet);
  // 1 push por dia (mesmo padrão do weekly) — 184 dias de 01/07 a 31/12/2026.
  assert.equal(occ.length, 184);
  assert.deepEqual([...new Set(occ)].sort((a, b) => a - b),
    [202607, 202608, 202609, 202610, 202611, 202612]);
});

test('expandSchedule: daily com interval 10 — só os meses realmente atingidos', () => {
  const occ = expandSchedule(rule('daily', 10), nextDate, fcEnd, fcSet);
  assert.ok(occ.every(m => fcSet.has(m)));
  assert.ok(occ.length >= 6);
});

test('expandSchedule: daily respeita endMode on_date', () => {
  const r = rule('daily', 1, { endMode: 'on_date', endDate: '2026-07-05' });
  const occ = expandSchedule(r, nextDate, fcEnd, fcSet);
  // 01 a 05/07 inclusive = 5 ocorrências, todas em julho.
  assert.deepEqual(occ, [202607, 202607, 202607, 202607, 202607]);
});

test('expandSchedule: daily ancorado em 2024 cobre a janela de 2026 (guarda proporcional ao span)', () => {
  // O aporte é ancorado em rule.start, que pode ser muito anterior à janela.
  // Com a guarda fixa de 500 iterações (~16 meses de diário), um anchor 913
  // dias atrás parava em 2025-08 e a janela de 2026 saía vazia — o alvo do mês
  // caía a R$ 0 justamente no mês em que o compromisso era cumprido.
  const occ = expandSchedule(rule('daily'), 20240701, fcEnd, fcSet);
  assert.deepEqual([...new Set(occ)].sort((a, b) => a - b),
    [202607, 202608, 202609, 202610, 202611, 202612]);
});

// ── expandSchedule: endMode after_n_occurrences ────────────────────────────────
// Antes do fix, endOccurrences nunca era lido — um parcelamento com número
// fixo de parcelas era projetado indefinidamente.

test('expandSchedule: after_n_occurrences para na Nª parcela (monthly)', () => {
  // rule.start = 1ª parcela (mai/26); next_date = 3ª parcela (jul/26);
  // endOccurrences=5 → restam as parcelas 3,4,5 → jul, ago, set.
  const r = rule('monthly', 1, { endMode: 'after_n_occurrences', endOccurrences: 5, start: '2026-05-01' });
  const occ = expandSchedule(r, nextDate, fcEnd, fcSet);
  assert.deepEqual(occ, [202607, 202608, 202609]);
});

test('expandSchedule: after_n_occurrences sem rule.start não trava (comportamento anterior preservado)', () => {
  // Sem rule.start não dá pra saber a posição de next_date na série — mantém
  // o comportamento anterior (sem cap) em vez de adivinhar errado.
  const r = rule('monthly', 1, { endMode: 'after_n_occurrences', endOccurrences: 2 });
  const occ = expandSchedule(r, nextDate, fcEnd, fcSet);
  assert.deepEqual(occ, [202607, 202608, 202609, 202610, 202611, 202612]);
});

test('expandSchedule: after_n_occurrences (weekly) respeita a última ocorrência', () => {
  const r = rule('weekly', 1, { endMode: 'after_n_occurrences', endOccurrences: 3, start: '2026-07-01' });
  const occ = expandSchedule(r, nextDate, fcEnd, fcSet);
  // 3 ocorrências no total: 01/07, 08/07, 15/07 — todas em julho, cada
  // ocorrência empurra o mês de novo (soma no schedAmt, padrão já existente
  // pro weekly). 22/07 seria a 4ª e fica de fora.
  assert.deepEqual(occ, [202607, 202607, 202607]);
});

// ── Default period derivation ─────────────────────────────────────────────────

test('fcEnd defaults to December: fcMonths last entry is Dec', () => {
  // We can't easily call fetchBudgetForecastData without a real DB,
  // but we can verify the period logic by checking MONTH_ABR is exported
  const { MONTH_ABR } = require('../actual/forecast.js');
  assert.equal(MONTH_ABR[12], 'Dez');
  assert.equal(MONTH_ABR[1],  'Jan');
});

// ── shapeForecastForWeb ───────────────────────────────────────────────────────

const {
  shapeForecastForWeb,
  forecastMonthBreakdown,
  computeForecastDivergences,
  computeFundingDivergences,
} = require('../actual/forecast.js');

/**
 * Minimal synthetic data stub — only the fields shapeForecastForWeb reads.
 * @param {Partial<object>} overrides
 */
function makeData(overrides = {}) {
  return {
    fcMonths: [],
    incFcH2: 0,
    totFcH2: 0,
    incFcHybrid: {},
    totExpFcHybrid: {},
    grpFcHybrid: {},
    grpFcBgt: {},
    grpFcSched: {},
    incFcBgt: {},
    incFcSched: {},
    expGrps: [],
    catSummary: [],
    catData: {},
    catById: {},
    aporteScheduled: {},
    oneoffs: [],
    fcLabel: 'Test',
    histLabel: 'Test',
    ...overrides,
  };
}

test('shapeForecastForWeb: cumulative balance accumulates correctly', () => {
  // Month 1: receita=5000, despesa=3000 → saldo=2000, cumulative=2000
  // Month 2: receita=4000, despesa=4500 → saldo=-500,  cumulative=1500
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcH2: 9000,
    totFcH2: 7500,
    incFcHybrid:    { 202601: 5000, 202602: 4000 },
    totExpFcHybrid: { 202601: 3000, 202602: 4500 },
  });
  const result = shapeForecastForWeb(data);

  assert.deepEqual(result.cumulative, [2000, 1500]);
  assert.equal(result.kpis.saldoFimAno, 1500,
    'saldoFimAno must equal last cumulative entry');
});

test('shapeForecastForWeb: expõe fontes de receita que reconciliam com o total mensal', () => {
  const data = makeData({
    fcMonths: [202601, 202602, 202603],
    budgetedMoSet: new Set([202601, 202602]),
    incFcHybrid: { 202601: 500000, 202602: 550000, 202603: 530000 },
    incFcBgt: { 202601: 480000, 202602: 510000 },
    incCats: [
      { id: 'salario', cat: 'Salário', grp: 'Receitas' },
      { id: 'freelance', cat: 'Renda extra', grp: 'Receitas' },
      { id: 'sem-movimento', cat: 'Sem movimento', grp: 'Receitas' },
    ],
    catData: {
      salario: { fc: { 202601: 450000, 202602: 450000, 202603: 450000 } },
      freelance: { fc: { 202601: 50000, 202602: 100000, 202603: 80000 } },
      'sem-movimento': { fc: {} },
    },
    budgeted: {
      salario: { 202601: 430000, 202602: 430000 },
      freelance: { 202601: 50000, 202602: 80000 },
      'sem-movimento': {},
    },
  });

  const result = shapeForecastForWeb(data);

  // Em ordem alfabética: Renda extra antes de Salário.
  assert.deepEqual(result.incomeSources, [
    {
      id: 'freelance', cat: 'Renda extra', grp: 'Receitas',
      values: [50000, 100000, 80000],
      valuesBgt: [50000, 80000, null],
    },
    {
      id: 'salario', cat: 'Salário', grp: 'Receitas',
      values: [450000, 450000, 450000],
      valuesBgt: [430000, 430000, null],
    },
    {
      id: 'sem-movimento', cat: 'Sem movimento', grp: 'Receitas',
      values: [0, 0, 0],
      valuesBgt: [0, 0, null],
    },
  ]);
  assert.deepEqual(result.months.map(month => month.receita), [500000, 550000, 530000]);
  assert.deepEqual(result.incomeSources.map(source => source.values)
    .reduce((totals, values) => totals.map((total, i) => total + values[i]), [0, 0, 0]),
  [500000, 550000, 530000]);
});

test('shapeForecastForWeb: saldoBase ancora o acumulado e o KPI de dezembro', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid:    { 202601: 5000, 202602: 4000 },
    totExpFcHybrid: { 202601: 3000, 202602: 4500 },
  });
  const result = shapeForecastForWeb(data, null, 10000);

  assert.deepEqual(result.cumulative, [12000, 11500], 'saldo base + saldo do mês, acumulado');
  assert.equal(result.kpis.saldoFimAno, 11500);
  assert.equal(result.kpis.saldoBase, 10000, 'exposto no payload para o hero explicar o número');
});

test('shapeForecastForWeb: saldoHoje é só exibição — a série ancora em saldoBase', () => {
  // Mês corrente inteiro (realizado + pendente) vive em months[0]; ancorar no saldo
  // vivo somaria o realizado duas vezes. saldoHoje entra no payload só p/ o rótulo.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid:    { 202601: 5000 },
    totExpFcHybrid: { 202601: 3000 },
  });
  const result = shapeForecastForWeb(data, null, 10000, 11800);

  assert.equal(result.kpis.saldoBase, 10000);
  assert.equal(result.kpis.saldoHoje, 11800, 'saldo vivo exposto à parte');
  assert.equal(result.cumulative[0], 12000,
    'acumulado = saldoBase + resultado do mês inteiro, sem passar por saldoHoje');
});

test('shapeForecastForWeb: acumulado[0] − saldoBase é exatamente o resultado do 1º mês', () => {
  // Invariante que trava a regressão da dupla contagem do mês corrente.
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid:    { 202601: 5000, 202602: 4000 },
    totExpFcHybrid: { 202601: 3000, 202602: 4500 },
  });
  const result = shapeForecastForWeb(data, null, -2500000);
  const m0 = result.months[0];

  assert.equal(result.cumulative[0] - result.kpis.saldoBase, m0.receita - m0.despesa);
  assert.equal(result.cumulative[0], -2500000 + 2000);
});

test('shapeForecastForWeb: sem saldoBase o acumulado continua a partir de zero (compat)', () => {
  const data = makeData({ fcMonths: [202601], incFcHybrid: { 202601: 5000 }, totExpFcHybrid: { 202601: 3000 } });
  const result = shapeForecastForWeb(data);
  assert.equal(result.cumulative[0], 2000);
  assert.equal(result.kpis.saldoBase, 0);
  assert.equal(result.kpis.saldoHoje, 0, 'default é o próprio saldoBase');
});

test('shapeForecastForWeb: despesaTotal reconcilia com a soma dos meses', () => {
  // catSummary filtra categorias com fcTotal ≤ 0 e sem orçado (reembolso), mas a
  // grade soma todas — o card "Despesa" e a linha "Despesa total" discordavam.
  const data = makeData({
    fcMonths: [202601, 202602],
    totFcH2: 99999,  // valor de catSummary, deliberadamente fora de sincronia
    incFcHybrid:    { 202601: 5000, 202602: 4000 },
    totExpFcHybrid: { 202601: 3000, 202602: 4500 },
  });
  const result = shapeForecastForWeb(data);

  const somaMeses = result.months.reduce((s, m) => s + m.despesa, 0);
  assert.equal(result.kpis.despesaTotal, somaMeses);
  assert.equal(result.kpis.despesaTotal, 7500);
});

test('shapeForecastForWeb: mês corrente expõe realizado × pendente sem duplicar', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    currentMo: 202601,
    incFcHybrid: { 202601: 5000, 202602: 4000 },
    totExpFcHybrid: { 202601: 3000, 202602: 4500 },
    incCats: [{ id: 'salario', cat: 'Salário', grp: 'Receitas' }],
    expCats: [{ id: 'aluguel', cat: 'Aluguel', grp: 'Casa' }],
    investSavCats: [{ id: 'aporte', cat: 'Aporte', grp: 'Investimentos' }],
    catData: {
      salario: { fc: { 202601: 5000, 202602: 4000 }, curMoRealized: 2000, curMoPending: 3000 },
      aluguel: { fc: { 202601: 3000, 202602: 4500 }, curMoRealized: 1000, curMoPending: 2000 },
      aporte: { fc: { 202601: 500, 202602: 500 }, curMoRealized: 200, curMoPending: 300 },
    },
  });
  const result = shapeForecastForWeb(data);
  const [atual, futuro] = result.months;

  assert.deepEqual(atual.realizado, { receita: 2000, despesa: 1000, aportes: 200 });
  assert.deepEqual(atual.pendente, { receita: 3000, despesa: 2000, aportes: 300 });
  assert.equal(atual.realizado.receita + atual.pendente.receita, atual.receita);
  assert.equal(atual.realizado.despesa + atual.pendente.despesa, atual.despesa);
  assert.equal(atual.realizado.aportes + atual.pendente.aportes, atual.aportes);
  assert.equal('realizado' in futuro, false, 'mês futuro não tem coluna realizado');
});

test('shapeForecastForWeb: currentMo identifica o mês em andamento no payload', () => {
  // Sem o identificador, quem lê a série só vê `realizado`/`pendente` num mês e
  // não sabe que é o corrente sem consultar o relógio — a ferramenta MCP errava
  // por isso. Ausente no cru, vira null explícito.
  assert.equal(shapeForecastForWeb(makeData({ fcMonths: [202601], currentMo: 202601 })).currentMo, 202601);
  assert.equal(shapeForecastForWeb(makeData({ fcMonths: [202601] })).currentMo, null);
});

test('shapeForecastForWeb: empty fcMonths returns empty months and cumulative', () => {
  const data = makeData({ fcMonths: [] });
  const result = shapeForecastForWeb(data);

  assert.deepEqual(result.months, []);
  assert.deepEqual(result.cumulative, []);
  assert.equal(result.kpis.saldoFimAno, 0);
});

test('shapeForecastForWeb: negative saldo is preserved (no Math.abs)', () => {
  // despesa > receita — saldo and cumulative must remain negative
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid:    { 202601: 1000 },
    totExpFcHybrid: { 202601: 3000 },
  });
  const result = shapeForecastForWeb(data);

  assert.equal(result.months[0].saldo, -2000, 'saldo must be negative when despesa > receita');
  assert.equal(result.cumulative[0], -2000, 'cumulative must be negative too');
  assert.equal(result.kpis.saldoFimAno, -2000);
});

test('shapeForecastForWeb: one-off category resolved from catById', () => {
  const data = makeData({
    fcMonths: [202607],
    catById: { 'cat-abc': { cat: 'Aluguel' } },
    oneoffs: [{ name: 'Aluguel anual', occ: [202607], amt: -120000, catId: 'cat-abc' }],
  });
  const result = shapeForecastForWeb(data);

  assert.equal(result.oneoffs.length, 1);
  assert.equal(result.oneoffs[0].category, 'Aluguel');
  assert.equal(result.oneoffs[0].name, 'Aluguel anual');
  // catId cru além do nome: é por ele que o cenário what-if da página de
  // Projeção reconhece a categoria. Nome não serve — pode repetir entre grupos.
  assert.equal(result.oneoffs[0].catId, 'cat-abc');
});

test('shapeForecastForWeb: avulso sem categoria tem catId null, não undefined', () => {
  const data = makeData({
    fcMonths: [202607],
    oneoffs: [{ name: 'Transferência', occ: [202607], amt: -1000, catId: null }],
  });
  assert.equal(shapeForecastForWeb(data).oneoffs[0].catId, null);
});

test('shapeForecastForWeb: sigmaByCat reproduz sigmaMes e exclui categoria agendada', () => {
  // A banda de incerteza tem que encolher quando uma categoria sai do cenário —
  // sem a dispersão por categoria, o cliente não teria como recompô-la. Categoria
  // agendada não entra: valor conhecido não é estimativa.
  const data = makeData({
    fcMonths: [202607],
    expCats: [
      { id: 'a', cat: 'A', grp: 'G' },
      { id: 'b', cat: 'B', grp: 'G' },
      { id: 'c', cat: 'C', grp: 'G' },
    ],
    catData: {
      a: { sigma: 300, fc: {} },
      b: { sigma: 400, fc: {} },
      c: { sigma: 900, isDriven: true, fc: {} },
    },
  });
  const result = shapeForecastForWeb(data);

  assert.deepEqual(result.kpis.sigmaByCat, { a: 300, b: 400 }, 'agendada fica de fora');
  assert.equal(result.kpis.sigmaMes, 500, '√(300² + 400²) — soma em quadratura');
});

test('shapeForecastForWeb: window crossing year → labels carry the two-digit year', () => {
  const data = makeData({
    fcMonths: [202611, 202612, 202701],
    incFcHybrid:    { 202611: 1000, 202612: 2000, 202701: 3000 },
    totExpFcHybrid: {},
    oneoffs: [{ name: 'IPVA', occ: [202701], amt: -50000, catId: null }],
  });
  const result = shapeForecastForWeb(data);

  assert.deepEqual(result.months.map((m) => m.label), ['Nov/26', 'Dez/26', 'Jan/27']);
  assert.deepEqual(result.oneoffs[0].months, ['Jan/27']);
});

test('shapeForecastForWeb: single-year window keeps plain month labels', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid: { 202601: 1000, 202602: 1000 },
  });
  const result = shapeForecastForWeb(data);

  assert.deepEqual(result.months.map((m) => m.label), ['Jan', 'Fev']);
});

test('shapeForecastForWeb: saldoFimAno anchors to December mid-series; saldo12m is the horizon end', () => {
  // saldos: Nov=1000, Dez=2000, Jan=3000 → cumulative [1000, 3000, 6000]
  const data = makeData({
    fcMonths: [202611, 202612, 202701],
    incFcHybrid:    { 202611: 1000, 202612: 2000, 202701: 3000 },
    totExpFcHybrid: {},
  });
  const result = shapeForecastForWeb(data);

  assert.equal(result.kpis.saldoFimAno, 3000, 'must be the cumulative at December, not the series end');
  assert.equal(result.kpis.saldo12m, 6000, 'must be the last cumulative entry');
});

test('shapeForecastForWeb: December as first month → saldoFimAno = cumulative[0]', () => {
  const data = makeData({
    fcMonths: [202612, 202701],
    incFcHybrid:    { 202612: 1500, 202701: 1000 },
    totExpFcHybrid: {},
  });
  const result = shapeForecastForWeb(data);

  assert.equal(result.kpis.saldoFimAno, 1500);
  assert.equal(result.kpis.saldo12m, 2500);
});

test('shapeForecastForWeb: removed redundant fields stay out of the payload', () => {
  // kpis.margem duplicava saldo12m e months[].saldoAgendado saiu da grade —
  // regressão aqui significa payload inflado sem consumidor.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid:    { 202601: 5000 },
    totExpFcHybrid: { 202601: 3000 },
  });
  const result = shapeForecastForWeb(data);

  assert.equal('margem' in result.kpis, false, 'kpis.margem was removed (equals saldo12m)');
  assert.equal('saldoAgendado' in result.months[0], false, 'months[].saldoAgendado was removed');
});

test('computeForecastDivergences: months without budget rows → divergences restricted', () => {
  const result = computeForecastDivergences({
    fcMonths: [202611, 202612],
    incFcHybrid: { 202611: 1000, 202612: 1000 },
    incFcBgt: {},
    budgeted: { 'cat-a': { 202611: 50000 } }, // only Nov is budgeted
    expCats: [{ id: 'cat-a', cat: 'Mercado', grp: 'Casa' }],
    catData: { 'cat-a': { fc: { 202611: 80000, 202612: 90000 }, isDriven: false } },
  });

  assert.equal(result.divergences.length, 1);
  assert.equal(result.divergences[0].fcTotal, 80000, 'forecast total restricted to budgeted months');
  assert.equal(result.divergences[0].bgtTotal, 50000);
  assert.equal(result.divergences[0].delta, 30000);
  assert.equal(result.divergLabel, 'Nov');
  assert.deepEqual(result.divMonths, [202611]);
  assert.equal(result.divTotals.fcExp, 80000);
  assert.equal(result.divTotals.fcInc, 1000, 'income restricted to budgeted months');
});

test('computeForecastDivergences: no budget rows at all → falls back to the full window', () => {
  const result = computeForecastDivergences({
    fcMonths: [202611, 202612],
    incFcHybrid: {},
    incFcBgt: {},
    budgeted: {},
    expCats: [{ id: 'cat-a', cat: 'Mercado', grp: 'Casa' }],
    catData: { 'cat-a': { fc: { 202611: 80000, 202612: 90000 }, isDriven: false } },
  });

  assert.equal(result.divergences[0].fcTotal, 170000);
  assert.equal(result.divergences[0].bgtTotal, 0);
  assert.equal(result.divergLabel, 'Nov–Dez');
});

test('computeFundingDivergences: capacity mede funding gap sem virar forecast', () => {
  const snapshots = new Map([
    ['2026-11', {
      mode: 'envelope', available: true,
      totals: { toBudget: 700 },
      groups: [{ isIncome: false, hidden: false, categories: [
        { id: 'cat-a', capacity: 100 }, { id: 'cat-b', capacity: 0 },
      ] }],
    }],
  ]);
  const result = computeFundingDivergences({
    fcMonths: [202611, 202612],
    fundingReferenceMonth: 202611,
    expCats: [{ id: 'cat-a', cat: 'Mercado', grp: 'Casa' }, { id: 'cat-b', cat: 'Viagem', grp: 'Casa' }],
    catData: { 'cat-a': { fc: { 202611: 250, 202612: 999 } }, 'cat-b': { fc: { 202611: 50 } } },
    budgetContextByMonth: snapshots,
  });

  assert.equal(result.fundedExpenses[202611], 100);
  assert.equal(result.projectedExpenses[202611], 300);
  assert.equal(result.fundingGap[202611], 200);
  assert.equal(result.fundingCoveragePct[202611], 33.33);
  assert.equal(result.fundingByCategory['cat-a'][202611], 100);
  assert.equal(result.fundedExpenses[202612], null, 'sem snapshot não é funding zero');
  assert.equal(result.fundingGap[202612], null);
  assert.equal(result.fundingReason[202612], 'future_funding_not_defined');
  assert.equal(result.toBudget[202611], 700);
  assert.equal(result.divMonths.length, 1);
});

test('shapeForecastForWeb: saldoOrcado null em mês sem orçamento; divergences vão inteiras e COM id', () => {
  const data = makeData({
    fcMonths: [202611, 202612],
    incFcHybrid: { 202611: 1000, 202612: 1000 },
    budgeted: { 'cat-a': { 202611: 50000 } }, // only Nov is budgeted
    divergences: Array.from({ length: 25 }, (_, i) => ({
      id: `cat-${i}`, cat: `Cat ${i}`, grp: 'Casa',
      fcTotal: 1000 - i, bgtTotal: 0, delta: 1000 - i, isDriven: false,
    })),
    divergLabel: 'Nov',
    divTotals: { fcExp: 12000, bgtExp: 10000, fcInc: 1000, bgtInc: 900 },
  });
  const result = shapeForecastForWeb(data);

  assert.notEqual(result.months[0].saldoOrcado, null, 'budgeted month keeps a numeric saldoOrcado');
  assert.equal(result.months[1].saldoOrcado, null, 'unbudgeted month must be null, not 0');
  // O corte do top 20 mudou de lado: é o cliente que corta, DEPOIS de tirar as
  // categorias fora do cenário what-if — senão a 21ª maior nunca ocuparia a
  // vaga aberta. E `id` passou a ser necessário no payload: sem ele o cliente
  // não sabe qual linha é qual categoria, e `divTotals` (que soma TODAS, não só
  // as 20 exibidas) ficaria errado ao desligar uma que não está na tela.
  assert.equal(result.divergences.length, 25, 'lista completa, o corte é do cliente');
  assert.equal(result.divergences[0].id, 'cat-0', 'id é a chave do cenário what-if');
  assert.equal(result.divergLabel, 'Nov');
  // Sem isso a tabela de divergências não tinha linha de fechamento — linhas
  // soltas, sem total, ao contrário do email (que já usa divTotals).
  assert.deepEqual(result.divTotals, { fcExp: 12000, bgtExp: 10000, fcInc: 1000, bgtInc: 900 });
});

test('shapeForecastForWeb: cobertura e séries orçadas preservam a lacuna alinhada', () => {
  // Quebra protegida: inferir cobertura pela existência do valor da categoria
  // transforma Fev em zero e permite somar um orçamento que não existe.
  const data = makeData({
    fcMonths: [202601, 202602, 202603],
    budgetedMoSet: new Set([202601, 202603]),
    incFcBgt: { 202601: 500000, 202603: 520000 },
    expGrps: [{ grp: 'Casa', gsort: 0 }],
    grpFcBgt: { Casa: { 202601: 100000, 202603: 120000 } },
    expCats: [{ id: 'c1', cat: 'Aluguel', grp: 'Casa' }],
    catData: { c1: { fc: { 202601: 90000, 202602: 90000, 202603: 90000 } } },
    budgeted: { c1: { 202601: 100000, 202603: 120000 } },
  });

  const result = shapeForecastForWeb(data);

  assert.deepEqual(result.budgetCoverage, [true, false, true]);
  assert.deepEqual(result.months.map((m) => m.receitaOrcada), [500000, null, 520000]);
  assert.deepEqual(result.months.map((m) => m.saldoOrcado), [400000, null, 400000]);
  assert.deepEqual(result.buckets[0].groups[0].cats[0].valuesBgt,
    [100000, null, 120000]);
  assert.deepEqual(result.buckets[0].groups[0].valuesBgt,
    [100000, null, 120000]);
  assert.deepEqual(result.buckets[0].valuesBgt,
    [100000, null, 120000]);
});

test('shapeForecastForWeb: em Envelope as séries de PLANO são null, não zero', () => {
  // `budgetedMoSet` em Envelope marca todo mês com SNAPSHOT disponível — os de
  // 2026 inclusive, cujo snapshot é válido e vazio. Mas `budgeted`
  // (planByCategory) só é preenchido em Tracking. Sem separar as duas
  // coberturas, cada mês "coberto" publicaria `receitaOrcada: 0` e
  // `saldoOrcado: 0` — que se lê como "orçou zero", exatamente a afirmação que
  // o `null` existe para impedir.
  const data = makeData({
    budgetMode: 'envelope',
    fcMonths: [202601, 202602],
    budgetedMoSet: new Set([202601, 202602]),
    incFcBgt: {},
    expGrps: [{ grp: 'Casa', gsort: 0 }],
    expCats: [{ id: 'c1', cat: 'Aluguel', grp: 'Casa' }],
    catData: { c1: { fc: { 202601: 90000, 202602: 90000 } } },
    budgeted: {},
  });

  const result = shapeForecastForWeb(data);

  assert.deepEqual(result.budgetCoverage, [true, true],
    'a cobertura de SNAPSHOT continua verdadeira — a camada de financiamento depende dela');
  assert.deepEqual(result.months.map((m) => m.receitaOrcada), [null, null]);
  assert.deepEqual(result.months.map((m) => m.saldoOrcado), [null, null]);
  assert.deepEqual(result.buckets[0].groups[0].cats[0].valuesBgt, [null, null]);
  assert.deepEqual(result.buckets[0].valuesBgt, [null, null]);
  assert.equal(result.mesesOrcados, 0, 'nenhum mês tem plano Tracking em Envelope');
});

test('shapeForecastForWeb: divTotals ausente em data vira null (compat)', () => {
  const data = makeData({ fcMonths: [202611] });
  const result = shapeForecastForWeb(data);
  assert.equal(result.divTotals, null);
});

test('shapeForecastForWeb: zero-value groups are included in buckets[]', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    expCats: [
      { id: 'z1', cat: 'Vazia', grp: 'GrpZero' },
      { id: 'n1', cat: 'Cheia', grp: 'GrpNonZero' },
    ],
    catData: {
      z1: { fc: { 202601: 0, 202602: 0 } },
      n1: { fc: { 202601: 500, 202602: 300 } },
    },
  });
  const result = shapeForecastForWeb(data);

  const grpNames = result.buckets.flatMap((b) => b.groups.map((g) => g.grp));
  assert.ok(grpNames.includes('GrpZero'), 'zero-value group is sent for client-side filtering');
  assert.ok(grpNames.includes('GrpNonZero'), 'non-zero group must be included');
});

test('shapeForecastForWeb: grade em ordem alfabética — fontes, grupos e categorias; Sem categoria sintético por último', () => {
  // A ordem de entrada é a do Actual (sort_order): Transporte, Casa, e o grupo
  // sintético de caixa sem categoria no fim. O emoji do começo não conta.
  const data = makeData({
    fcMonths: [202601],
    incCats: [
      { id: 'i1', cat: '💼 Salário', grp: 'Receitas' },
      { id: 'i2', cat: 'Aluguel recebido', grp: 'Receitas' },
    ],
    expCats: [
      { id: 't1', cat: '🛡️ Seguro', grp: '🚗 Transporte' },
      { id: 't2', cat: 'Estacionamento', grp: '🚗 Transporte' },
      { id: 'c1', cat: 'Condomínio', grp: '🏠 Casa' },
      { id: 'c2', cat: '💡 Água', grp: '🏠 Casa' },
      { id: '__forecast_unallocated__', cat: 'Sem categoria', grp: 'Sem categoria' },
      { id: 'a1', cat: 'Academia', grp: 'Academia' },
    ],
    catData: Object.fromEntries(['i1', 'i2', 't1', 't2', 'c1', 'c2', '__forecast_unallocated__', 'a1']
      .map((id) => [id, { fc: { 202601: 100 } }])),
  });
  const result = shapeForecastForWeb(data);
  const outros = result.buckets.find((b) => b.key === 'outros');
  assert.deepEqual(outros.groups.map((g) => g.grp), ['Academia', '🏠 Casa', '🚗 Transporte', 'Sem categoria']);
  assert.deepEqual(outros.groups[1].cats.map((c) => c.cat), ['💡 Água', 'Condomínio']);
  assert.deepEqual(outros.groups[2].cats.map((c) => c.cat), ['Estacionamento', '🛡️ Seguro']);
  assert.deepEqual(result.incomeSources.map((f) => f.cat), ['Aluguel recebido', '💼 Salário']);
});

test('shapeForecastForWeb: buckets carry per-category monthly values (cats com id)', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    expCats: [
      { id: 'c1', cat: 'Aluguel', grp: 'Casa' },
      { id: 'c2', cat: 'Luz', grp: 'Casa' },
    ],
    catData: {
      c1: { fc: { 202601: 200, 202602: 300 } },
      c2: { fc: { 202601: 100, 202602: 200 } },
    },
  });
  const result = shapeForecastForWeb(data);

  // sem big4Cfg → tudo em 'outros'
  const outros = result.buckets.find((b) => b.key === 'outros');
  assert.ok(outros, 'bucket outros presente');
  const casa = outros.groups.find((g) => g.grp === 'Casa');
  // valuesBgt é a série paralela do orçado (aqui sem cobertura — a
  // fixture não orça nenhum mês),
  // usada pelo seletor de base "Projetado × Orçado" no cliente.
  assert.deepEqual(casa.cats, [
    { id: 'c1', cat: 'Aluguel', values: [200, 300], valuesBgt: [null, null], driven: false, floor: [0, 0] },
    { id: 'c2', cat: 'Luz', values: [100, 200], valuesBgt: [null, null], driven: false, floor: [0, 0] },
  ]);
  // soma das categorias = valores do grupo
  for (let i = 0; i < casa.values.length; i++) {
    const catSum = casa.cats.reduce((s, c) => s + c.values[i], 0);
    assert.equal(catSum, casa.values[i]);
  }
});

// ── shapeForecastForWeb: aportes (Investimentos/Reserva, grupo Xfers) ──────────

test('shapeForecastForWeb: investSavCats caem nos buckets inv/res', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    investSavCats: [
      { id: 'inv', cat: 'Investimentos', grp: '🔄 Xfers' },
      { id: 'sav', cat: 'Economias', grp: '🔄 Xfers' },
    ],
    catData: {
      inv: { fc: { 202601: 900, 202602: 900 } },
      sav: { fc: { 202601: 800, 202602: 800 } },
    },
  });
  const result = shapeForecastForWeb(data, {
    investmentCategoryName: 'Investimentos',
    savingsCategoryName: 'Economias',
  });

  const inv = result.buckets.find((b) => b.key === 'inv');
  const res = result.buckets.find((b) => b.key === 'res');
  assert.ok(inv && res, 'buckets inv e res presentes');
  assert.deepEqual(inv.values, [900, 900]);
  assert.deepEqual(res.values, [800, 800]);
  assert.equal(inv.groups[0].cats[0].cat, 'Investimentos');
  assert.equal(res.groups[0].cats[0].cat, 'Economias');
});

// Regra Caixa × Resultado: resultado é receita − despesa operacional; aporte
// é transferência e só a variação de caixa o desconta.
test('shapeForecastForWeb: aporte sai da despesa e do resultado, mas reduz o caixa', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid:    { 202601: 5000, 202602: 5000 },
    totExpFcHybrid: { 202601: 3000, 202602: 3000 },
    investSavCats: [{ id: 'inv', cat: '📈 Investimentos', grp: '🔄 Xfers' }],
    catData: { inv: { fc: { 202601: 900, 202602: 900 } } },
  });
  const result = shapeForecastForWeb(data);

  assert.equal(result.months[0].despesa, 3000, 'aporte não é despesa');
  assert.equal(result.months[0].aportes, 900, 'aporte sai em campo próprio');
  assert.equal(result.months[0].saldo, 2000, 'resultado = 5000 − 3000');
  assert.equal(result.months[0].transferencias, 0);
  assert.equal(result.months[0].acumulado, 2000 - 900, 'caixa desconta o aporte');
  assert.deepEqual(result.cumulative, [1100, 2200], 'caixa desconta o aporte');
});

test('shapeForecastForWeb: aporte e transferência ficam fora da despesa e do resultado', () => {
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid:    { 202601: 50000 },
    totExpFcHybrid: { 202601: 40000 },
    transferencias: { 202601: 20000 },
    investSavCats: [{ id: 'inv', cat: '📈 Investimentos', grp: '🔄 Xfers' }],
    catData: { inv: { fc: { 202601: 10000 } } },
  });
  const result = shapeForecastForWeb(data);
  const month = result.months[0];

  assert.equal(month.despesa, 40000, 'despesa é só operacional');
  assert.equal(month.aportes, 10000, 'aporte sai em campo próprio');
  assert.equal(month.saldo, 10000, 'resultado = 50000 − 40000');
  assert.equal(month.acumulado, 10000 - 10000 + 20000,
    'caixa = resultado − aporte + transferências');
  assert.equal(result.kpis.despesaTotal, 40000, 'KPI de despesa não soma aporte');
  assert.equal(result.kpis.result12m, 10000, 'resultado da janela exclui aporte');
});

test('shapeForecastForWeb: result12m é o resultado da janela, não a variação de caixa', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid:    { 202601: 50000, 202602: 50000 },
    totExpFcHybrid: { 202601: 30000, 202602: 30000 },
    transferencias: { 202601: 10000, 202602: 0 },
    investSavCats: [{ id: 'inv', cat: '📈 Investimentos', grp: '🔄 Xfers' }],
    catData: { inv: { fc: { 202601: 10000, 202602: 10000 } } },
  });
  const result = shapeForecastForWeb(data, null, 100000);

  assert.equal(result.kpis.result12m, 40000, '2 × (50000 − 30000)');
  assert.equal(result.kpis.saldo12m, 100000 + 40000 - 20000 + 10000,
    'caixa final soma âncora, desconta aportes e soma transferências');
});

test('forecastMonthBreakdown: fonte única do resultado e da variação de caixa', () => {
  const breakEven = forecastMonthBreakdown({
    income: 1000, expense: 400, contributions: 100, transfers: 200,
  });

  assert.equal(breakEven.saldo, 600, 'resultado = receita − despesa');
  assert.equal(breakEven.cashVariation, 700, 'caixa = resultado − aporte + transferência');
  assert.equal(forecastMonthBreakdown({ income: 0, expense: 0 }).cashVariation, 0,
    'campos opcionais valem zero');
});

test('shapeForecastForWeb: aportes orçados reduzem saldoOrcado', () => {
  const data = makeData({
    fcMonths: [202601],
    incFcBgt: { 202601: 5000 },
    expGrps: [{ grp: 'Casa', gsort: 0 }],
    grpFcBgt: { Casa: { 202601: 2000 } },
    budgeted: { inv: { 202601: 900 } },
    investSavCats: [{ id: 'inv', cat: '📈 Investimentos', grp: '🔄 Xfers' }],
    catData: { inv: { fc: { 202601: 900 } } },
  });
  const result = shapeForecastForWeb(data);

  assert.equal(result.months[0].saldoOrcado, 5000 - 2000 - 900);
});

test('shapeForecastForWeb: despesaTotal KPI é só operacional (sem aportes)', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    totExpFcHybrid: { 202601: 3000, 202602: 3000 },
    investSavCats: [{ id: 'inv', cat: '📈 Investimentos', grp: '🔄 Xfers' }],
    catData: { inv: { fc: { 202601: 900, 202602: 900 } } },
  });
  const result = shapeForecastForWeb(data);

  assert.equal(result.kpis.despesaTotal, 6000);
});

test('shapeForecastForWeb: no investSavCats → no inv/res buckets (regression)', () => {
  const data = makeData({
    fcMonths: [202601],
    expCats: [{ id: 'c1', cat: 'Aluguel', grp: 'Casa' }],
    catData: { c1: { fc: { 202601: 500 } } },
  });
  const result = shapeForecastForWeb(data);

  assert.ok(!result.buckets.some((b) => b.key === 'inv' || b.key === 'res'));
});

test('shapeForecastForWeb: all-zero categories are included in cats', () => {
  const data = makeData({
    fcMonths: [202601],
    expCats: [
      { id: 'c1', cat: 'Aluguel', grp: 'Casa' },
      { id: 'c2', cat: 'Vazia', grp: 'Casa' },
    ],
    catData: {
      c1: { fc: { 202601: 200 } },
      c2: { fc: { 202601: 0 } },
    },
  });
  const result = shapeForecastForWeb(data);

  const casa = result.buckets[0].groups[0];
  assert.deepEqual(casa.cats.map(c => c.cat), ['Aluguel', 'Vazia']);
  assert.deepEqual(casa.cats[1].values, [0]);
});

test('shapeForecastForWeb: bucket com soma zero conserva categorias de valores opostos', () => {
  const shaped = shapeForecastForWeb(makeData({
    fcMonths: [202601],
    expCats: [
      { id: 'compra', cat: 'Compra', grp: 'Casa' },
      { id: 'estorno', cat: 'Estorno', grp: 'Casa' },
    ],
    catData: { compra: { fc: { 202601: 500 } }, estorno: { fc: { 202601: -500 } } },
  }));
  assert.deepEqual(shaped.buckets[0].values, [0]);
  assert.deepEqual(shaped.buckets[0].groups[0].cats.map(cat => cat.values), [[500], [-500]]);
});

test('shapeForecastForWeb: Envelope envia categoria financiada mesmo sem projeção', () => {
  const shaped = shapeForecastForWeb(makeData({
    budgetMode: 'envelope',
    fcMonths: [202601],
    expCats: [{ id: 'material', cat: 'Material', grp: 'Casa' }],
    fundingByCategory: { material: { 202601: 12300 } },
  }));
  const category = shaped.buckets[0].groups[0].cats[0];
  assert.deepEqual(category.values, [0]);
  assert.deepEqual(category.fundingValues, [12300]);
});

test('shapeForecastForWeb: categorias caem em fixos/guilt/outros por config', () => {
  const data = makeData({
    fcMonths: [202601],
    expCats: [
      { id: 'a', cat: 'Aluguel', grp: '🏠 Moradia' },
      { id: 'r', cat: 'Restaurante', grp: '🍴 Restaurante' },
      { id: 'm', cat: 'Mercado', grp: '🛒 Mercado' },
    ],
    catData: {
      a: { fc: { 202601: 2000 } },
      r: { fc: { 202601: 500 } },
      m: { fc: { 202601: 600 } },
    },
  });
  const result = shapeForecastForWeb(data, {
    fixedCategories: ['🏠 Moradia'],
    guiltFreeCategories: ['Restaurante'],
  });

  const byKey = Object.fromEntries(result.buckets.map((b) => [b.key, b]));
  assert.deepEqual(byKey.fixos.values, [2000]);
  assert.deepEqual(byKey.guilt.values, [500]);
  assert.deepEqual(byKey.outros.values, [600]);
  assert.deepEqual(result.buckets.map((b) => b.key), ['fixos', 'guilt', 'outros'],
    'ordem canônica dos buckets');
});

test('shapeForecastForWeb: Σ buckets por mês == despesa operacional + aportes', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid:    { 202601: 5000, 202602: 5000 },
    totExpFcHybrid: { 202601: 2600, 202602: 1100 },
    expCats: [
      { id: 'a', cat: 'Aluguel', grp: '🏠 Moradia' },
      { id: 'r', cat: 'Restaurante', grp: '🍴 Restaurante' },
    ],
    investSavCats: [{ id: 'inv', cat: 'Investimentos', grp: '🔄 Xfers' }],
    catData: {
      a: { fc: { 202601: 2000, 202602: 800 } },
      r: { fc: { 202601: 600, 202602: 300 } },
      inv: { fc: { 202601: 900, 202602: 900 } },
    },
  });
  const result = shapeForecastForWeb(data, {
    fixedCategories: ['🏠 Moradia'],
    guiltFreeCategories: ['Restaurante'],
    investmentCategoryName: 'Investimentos',
  });

  result.months.forEach((m, i) => {
    const sumB = result.buckets.reduce((s, b) => s + b.values[i], 0);
    assert.equal(sumB, m.despesa + m.aportes,
      'Σ buckets == despesa operacional + aportes no mês ' + i);
  });
});

// ── shapeForecastForWeb: big4Forecast ────────────────────────────────────────

/**
 * Minimal big4Cfg mirroring daemon/pagedata.js _big4Cfg().
 */
function makeBig4Cfg(overrides = {}) {
  return {
    investmentAccountName: 'Investimentos',
    savingsAccountName:    'Economias',
    fixedCategories:       ['Moradia'],
    guiltFreeCategories:   ['Lazer'],
    fixedRatioMax:         0.5,
    guiltFreeRatioMax:     0.2,
    ...overrides,
  };
}

test('shapeForecastForWeb: big4Forecast null when big4Cfg omitted', () => {
  const data = makeData({ fcMonths: [202601], incFcHybrid: { 202601: 1000 } });
  const result = shapeForecastForWeb(data);
  assert.equal(result.big4Forecast, null);
});

test('shapeForecastForWeb: big4Forecast null when fcMonths empty', () => {
  const data = makeData({ fcMonths: [] });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  assert.equal(result.big4Forecast, null);
});

test('shapeForecastForWeb: big4Forecast computes % per pillar and livre clamp', () => {
  // receita 10000; fixos 5000 → 50%, gasto livre 1000 → 10%, inv 500 → 5%, res 500 → 5%,
  // livre = 100 - (50+10+5+5) = 30%.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: { 202601: 10000 },
    expCats: [
      { id: 'f1', cat: 'Aluguel', grp: 'Moradia', is_income: 0 },
      { id: 'g1', cat: 'Restaurante', grp: 'Lazer', is_income: 0 },
      { id: 'i1', cat: 'Investimentos', grp: 'Invest', is_income: 0 },
      { id: 's1', cat: 'Economias', grp: 'Reserva', is_income: 0 },
    ],
    catData: {
      f1: { fc: { 202601: 5000 } },
      g1: { fc: { 202601: 1000 } },
      i1: { fc: { 202601: 500 } },
      s1: { fc: { 202601: 500 } },
    },
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const m = result.big4Forecast.months[0];

  assert.equal(m.inc, 10000);
  assert.equal(m.fixed.pct, 50);
  assert.equal(m.guiltFree.pct, 10);
  assert.equal(m.investment.pct, 5);
  assert.equal(m.savings.pct, 5);
  assert.equal(m.livre, 30);
});

test('shapeForecastForWeb: big4Forecast ok flags honor cap vs floor mode', () => {
  // fixos ≤50% (cap): 60% → not ok. Investimento tem compromisso agendado de 500
  // (5% da receita do mês) e projeta 300 → abaixo do piso, not ok.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: { 202601: 10000 },
    aporteScheduled: { 202601: { investment: 500, savings: 500 } },
    expCats: [
      { id: 'f1', cat: 'Aluguel', grp: 'Moradia', is_income: 0 },
      { id: 'i1', cat: 'Investimentos', grp: 'Invest', is_income: 0 },
    ],
    catData: {
      f1: { fc: { 202601: 6000 } }, // 60% fixos
      i1: { fc: { 202601: 300 } },   // 3% investimento
    },
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const m = result.big4Forecast.months[0];

  assert.equal(m.fixed.ok, false, 'fixos over cap → not ok');
  assert.equal(m.investment.ok, false, 'investment below floor → not ok');
  assert.equal(m.fixed.target, 50);
  assert.equal(m.investment.target, 5);
});

// Alvo de aporte de cada mês projetado = maior entre o piso (% da receita
// projetada do MÊS) e o agendado — a mesma regra do Plano.
test('shapeForecastForWeb: big4Forecast alvo de aporte = maior entre piso e agendado', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid: { 202601: 10000, 202602: 20000 },
    aporteScheduled: { 202601: { investment: 0, savings: 800 }, 202602: { investment: 0, savings: 0 } },
    expCats: [{ id: 'i1', cat: 'Investimentos', grp: 'Invest', is_income: 0 }],
    catData: { i1: { fc: { 202601: 600, 202602: 600 } } },
  });
  const cfg = makeBig4Cfg({ investmentRatioMin: 0.05, savingsRatioMin: 0.05 });
  const [jan, fev] = shapeForecastForWeb(data, cfg).big4Forecast.months;
  assert.equal(jan.investment.targetAmount, 500);
  assert.equal(jan.investment.ok, true, '600 ≥ piso de 500');
  assert.equal(jan.savings.targetAmount, 800, 'agenda de 800 vence o piso de 500');
  assert.equal(fev.investment.targetAmount, 1000, 'piso sobre a receita de fevereiro');
  assert.equal(fev.investment.ok, false);
});

// Antes do fix, mês sem receita mostrava "100% livre" — o pior mês possível
// (nada para gastar) desenhado como o mais folgado. Com receita <= 0 nenhum
// pilar é calculável; livre passa a refletir isso (0), não uma folga inventada.
test('shapeForecastForWeb: big4Forecast month without income → all 0%, livre 0% (não 100%)', () => {
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: {},
    expCats: [{ id: 'f1', cat: 'Aluguel', grp: 'Moradia', is_income: 0 }],
    catData: { f1: { fc: { 202601: 5000 } } },
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const m = result.big4Forecast.months[0];

  assert.equal(m.inc, 0);
  assert.equal(m.fixed.pct, 0);
  assert.equal(m.investment.pct, 0);
  assert.equal(m.livre, 0, 'sem receita não há "folga" — mostrar 100% livre inverteria o sinal de alerta');
  assert.equal(m.fixed.ok, false, 'no income → pillar not ok');
});

// Antes do fix, qualquer despesa fora de Fixos/G.Livre/Invest./Reserva virava
// "Livre" — a mesma grade logo abaixo já mostra esse dinheiro no bucket
// "outros" (FC_BUCKET_ORDER), então o gráfico e a tabela discordavam sobre o
// que sobra de verdade.
test('shapeForecastForWeb: big4Forecast categoria fora dos 4 pilares vira Outros, não Livre', () => {
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: { 202601: 10000 },
    expCats: [
      { id: 'f1', cat: 'Aluguel', grp: 'Moradia', is_income: 0 },
      { id: 'x1', cat: 'Presente', grp: 'Diversos', is_income: 0 }, // não casa com nenhum dos 4 pilares
    ],
    catData: {
      f1: { fc: { 202601: 5000 } }, // 50% fixos
      x1: { fc: { 202601: 2000 } }, // 20% — deveria virar "outros", não "livre"
    },
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const m = result.big4Forecast.months[0];

  assert.equal(m.fixed.pct, 50);
  assert.equal(m.outros.pct, 20, 'despesa não classificada aparece como Outros');
  assert.equal(m.outros.amt, 2000);
  assert.equal(m.livre, 30, 'livre = 100 - fixos - outros, sem absorver a despesa não classificada');
});

test('shapeForecastForWeb: big4Forecast matches group OR category name', () => {
  // FIXED_CATEGORIES = ['Moradia'] — 'Aluguel' matches via group 'Moradia';
  // a category literally named 'Moradia' also matches.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: { 202601: 10000 },
    expCats: [
      { id: 'f1', cat: 'Aluguel', grp: 'Moradia', is_income: 0 },
      { id: 'g1', cat: 'Moradia', grp: 'Outro', is_income: 0 },
    ],
    catData: {
      f1: { fc: { 202601: 2000 } },
      g1: { fc: { 202601: 1000 } },
    },
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const m = result.big4Forecast.months[0];

  // 2000 + 1000 = 3000 → 30%
  assert.equal(m.fixed.pct, 30);
  assert.equal(m.fixed.amt, 3000);
});

test('shapeForecastForWeb: big4Forecast invest/reserva missing → pillar 0, livre absorbs', () => {
  // No Investimentos/Economias categories present — graceful degradation.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: { 202601: 10000 },
    expCats: [
      { id: 'f1', cat: 'Aluguel', grp: 'Moradia', is_income: 0 },
    ],
    catData: { f1: { fc: { 202601: 5000 } } }, // 50% fixos
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const m = result.big4Forecast.months[0];

  assert.equal(m.investment.amt, 0);
  assert.equal(m.investment.pct, 0);
  assert.equal(m.savings.amt, 0);
  assert.equal(m.livre, 50, 'livre absorbs the unbudgeted 50%');
});

test('shapeForecastForWeb: big4Forecast uses INVESTMENT_CATEGORY_NAME / SAVINGS_CATEGORY_NAME when set', () => {
  // Categorias no orçamento: '📈 Investimentos' / '🐷 Reserva' — diferentes das
  // contas (Investimentos / Economias). Sem as vars de categoria, o matcher
  // não casaria nada; com elas, casam exatamente.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: { 202601: 10000 },
    expCats: [
      { id: 'i1', cat: '📈 Investimentos', grp: 'Invest', is_income: 0 },
      { id: 's1', cat: '🐷 Reserva',        grp: 'Reserva', is_income: 0 },
    ],
    catData: {
      i1: { fc: { 202601: 500 } },
      s1: { fc: { 202601: 500 } },
    },
  });
  const cfg = makeBig4Cfg({
    investmentCategoryName: '📈 Investimentos',
    savingsCategoryName:    '🐷 Reserva',
  });
  const result = shapeForecastForWeb(data, cfg);
  const m = result.big4Forecast.months[0];

  assert.equal(m.investment.pct, 5, 'casa pela categoria com emoji');
  assert.equal(m.savings.pct,    5, 'casa pela categoria com nome distinto');
});

test('shapeForecastForWeb: big4Forecast falls back to account name when category name unset', () => {
  // Sem INVESTMENT_CATEGORY_NAME/SAVINGS_CATEGORY_NAME — usa o account name.
  const data = makeData({
    fcMonths: [202601],
    incFcHybrid: { 202601: 10000 },
    expCats: [
      { id: 'i1', cat: 'Investimentos', grp: 'Invest', is_income: 0 },
      { id: 's1', cat: 'Economias',     grp: 'Reserva', is_income: 0 },
    ],
    catData: {
      i1: { fc: { 202601: 500 } },
      s1: { fc: { 202601: 500 } },
    },
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const m = result.big4Forecast.months[0];

  assert.equal(m.investment.pct, 5);
  assert.equal(m.savings.pct, 5);
});

test('shapeForecastForWeb: big4Forecast carries pillars metadata for legend', () => {
  const data = makeData({ fcMonths: [202601], incFcHybrid: { 202601: 1000 } });
  const result = shapeForecastForWeb(data, makeBig4Cfg());
  const keys = result.big4Forecast.pillars.map((p) => p.key);

  assert.deepEqual(keys, ['fixed', 'guiltFree', 'investment', 'savings', 'outros', 'livre']);
  assert.equal(result.big4Forecast.pillars[0].colorKey, '--seg-fixos');
  assert.equal(result.big4Forecast.pillars[4].colorKey, '--seg-other');
  assert.equal(result.big4Forecast.pillars[4].target, null);
  assert.equal(result.big4Forecast.pillars[5].colorKey, '--seg-free');
  assert.equal(result.big4Forecast.pillars[5].target, null);
});

test('shapeForecastForWeb: big4Forecast labels match months[] (cross-year)', () => {
  const data = makeData({
    fcMonths: [202612, 202701],
    incFcHybrid: { 202612: 1000, 202701: 1000 },
  });
  const result = shapeForecastForWeb(data, makeBig4Cfg());

  assert.deepEqual(result.big4Forecast.months.map((m) => m.label), ['Dez/26', 'Jan/27']);
  assert.deepEqual(result.months.map((m) => m.label), ['Dez/26', 'Jan/27']);
});

// ── fetchBudgetForecastData: rolling horizon (in-memory DB integration) ───────

const Database = require('better-sqlite3');
const { fetchBudgetForecastData } = require('../actual/forecast.js');

function makeForecastDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT,
      description TEXT, schedule TEXT, notes TEXT,
      starting_balance_flag INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT, parent_id TEXT
    );
    CREATE TABLE payees (
      id TEXT, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE TABLE v_schedules (
      id TEXT DEFAULT ('schedule-' || lower(hex(randomblob(8)))),
      name TEXT, _date TEXT, _amount INTEGER, next_date INTEGER, _actions TEXT, _payee TEXT,
      _account TEXT DEFAULT 'a1',
      tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT
    );
  `);
  db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
    .run('g-inc', 'Receita', 1, 0);
  db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
    .run('g-casa', 'Casa', 0, 1);
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`).run('c-sal', 'Salário', 'g-inc');
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`).run('c-alu', 'Aluguel', 'g-casa');
  db.prepare(`INSERT INTO accounts (id, name) VALUES (?, ?)`).run('a1', 'Corrente');

  // 12 full history months, Dec/2025–Nov/2026: +5000,00 income, −1000,00 expense
  const insTx = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
  const histMonths = [202512, 202601, 202602, 202603, 202604, 202605,
    202606, 202607, 202608, 202609, 202610, 202611];
  for (const ym of histMonths) {
    insTx.run(`inc-${ym}`, 500000, ym * 100 + 5, 'c-sal', 'a1');
    insTx.run(`exp-${ym}`, -100000, ym * 100 + 10, 'c-alu', 'a1');
  }

  // Budget rows only for Dec/2026 — the next year is intentionally unbudgeted
  const insBgt = db.prepare(`INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)`);
  insBgt.run('b1', 'c-sal', 202612, 500000);
  insBgt.run('b2', 'c-alu', 202612, 100000);
  return db;
}

function addFutureTransaction(db, {
  id,
  amount,
  date,
  category = 'c-alu',
  account = 'a1',
  schedule = null,
  description = null,
  notes = null,
}) {
  db.prepare(`
    INSERT INTO transactions (id, amount, date, category, acct, schedule, description, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, amount, date, category, account, schedule, description, notes);
}

function addSchedule(db, {
  id,
  name,
  amount,
  nextDate,
  category = 'c-alu',
  account = 'a1',
  payee = null,
  dateRule = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' }),
}) {
  const actions = category == null
    ? '[]'
    : JSON.stringify([{ field: 'category', op: 'set', value: category }]);
  db.prepare(`
    INSERT INTO v_schedules (id, name, _date, _amount, next_date, _actions, _payee, _account)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, name, dateRule, amount, nextDate, actions, payee, account);
}

test('fetchBudgetForecastData: recorta meses anteriores ao primeiro dado sem diluir médias', () => {
  const db = makeForecastDb();
  try {
    db.prepare('DELETE FROM transactions WHERE date < 20260101').run();

    const data = fetchBudgetForecastData({ endMonth: '2026-08', nMonths: 12, horizonMonths: 12 }, db);
    assert.deepEqual(data.histMonths, [
      202601, 202602, 202603, 202604, 202605, 202606, 202607, 202608,
    ]);
    assert.equal(data.nMonths, 8);
    assert.equal(data.histLabel, 'Jan–Ago 2026');
    assert.equal(data.avgInc, 500000, 'quatro meses pré-base não diluem a receita em 12');
    assert.equal(data.totalAvgExp, 100000, 'quatro meses pré-base não diluem a despesa em 12');
    assert.equal(data.catData['c-alu'].histVals.length, 8,
      'categorias permanecem alinhadas 1:1 à janela efetiva');
    assert.equal(data.budgetContextMonths[0], 202509,
      'a carga de snapshots preserva o teto original para descobrir funding anterior');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: preserva lacuna depois que a cobertura começa', () => {
  const db = makeForecastDb();
  try {
    db.prepare('DELETE FROM transactions WHERE date < 20260101 OR (date >= 20260301 AND date < 20260401)').run();

    const data = fetchBudgetForecastData({ endMonth: '2026-08', nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.nMonths, 8);
    assert.equal(data.histMonths[2], 202603, 'lacuna interna continua na sequência densa');
    assert.equal(data.avgInc, 437500, 'março zerado conta depois do início da base');
    assert.equal(data.totalAvgExp, 87500);
  } finally {
    db.close();
  }
});

test('forecastWindowMonths: os meses da janela batem com o contrato do _compute', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 24) });
  const db = makeForecastDb();
  try {
    const cases = [
      {
        opts: { nMonths: 12, horizonMonths: 12 },
        hist: [202510, 202511, 202512, 202601, 202602, 202603, 202604, 202605, 202606, 202607, 202608, 202609],
        fc: [202610, 202611, 202612, 202701, 202702, 202703, 202704, 202705, 202706, 202707, 202708, 202709],
      },
      {
        opts: { endMonth: '2026-08', nMonths: 12, horizonMonths: 12 },
        hist: [202509, 202510, 202511, 202512, 202601, 202602, 202603, 202604, 202605, 202606, 202607, 202608],
        fc: [202609, 202610, 202611, 202612, 202701, 202702, 202703, 202704, 202705, 202706, 202707, 202708],
      },
      {
        opts: { nMonths: 6 },
        hist: [202601, 202602, 202603, 202604, 202605, 202606, 202607, 202608, 202609],
        fc: [202610, 202611, 202612],
      },
    ];
    for (const { opts, hist, fc } of cases) {
      const window = forecastWindowMonths(opts);
      assert.deepEqual(window.requestedHistMonths, hist, JSON.stringify(opts) + ': histórico');
      assert.deepEqual(window.requestedHistMonths, window.histMonths);
      assert.deepEqual(window.fcMonths, fc, JSON.stringify(opts) + ': projeção');
      const data = fetchBudgetForecastData(opts, db);
      assert.deepEqual(data.budgetContextMonths, [...hist, ...fc], JSON.stringify(opts) + ': mesma lista do _compute');
    }
  } finally {
    db.close();
  }
});

test('projeção vista depois da virada mantém o pago, o pós-datado e o agendamento pendente', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 0, 4, 22) });
  const db = makeForecastDb();
  t.after(() => db.close());
  // Aluguel pago no dia 2: o agendamento já avançou para fevereiro.
  addSchedule(db, { id: 'aluguel', name: 'Aluguel', amount: -50000, nextDate: 20270202 });
  addFutureTransaction(db, { id: 'pagamento', date: 20270102, amount: -50000, schedule: 'aluguel' });
  addFutureTransaction(db, { id: 'parcela', date: 20270220, amount: -30000 });
  addSchedule(db, { id: 'condominio', name: 'Condomínio', amount: -20000, nextDate: 20270120 });

  const data = fetchBudgetForecastData(PAGE_WINDOW, db);
  assert.equal(data.catData['c-alu'].curMoRealized, 50000);
  assert.equal(data.catData['c-alu'].fc[202701], 70000);
  assert.equal(data.knownAmt['c-alu'][202702], 30000);
  assert.equal(data.schedAmt['c-alu'][202702], 70000);
});

test('fetchBudgetForecastData: só alocação Tracking real e reconhecida inicia cobertura', () => {
  const db = makeForecastDb();
  try {
    db.prepare('DELETE FROM transactions WHERE date < 20260201').run();
    const insert = db.prepare('INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)');
    insert.run('nov-orphan-budget-row', 'categoria-removida', 202511, 4500000);
    insert.run('dec-zero-budget-row', 'c-alu', 202512, 0);
    insert.run('jan-real-budget-row', 'c-alu', 202601, 100000);

    const data = fetchBudgetForecastData({ endMonth: '2026-08', nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.histMonths[0], 202601,
      'linha órfã não zero e linha reconhecida zero são estrutura, não início dos dados');
    assert.equal(data.nMonths, 8);
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: funding Envelope pode iniciar cobertura antes das transações', () => {
  const db = makeForecastDb();
  try {
    db.prepare('DELETE FROM transactions WHERE date < 20260201').run();
    const snapshots = new Map([
      ['2025-12', {
        mode: 'envelope', available: true,
        totals: { allocated: 0, balance: 0, toBudget: 0, fromLastMonth: 0 },
        groups: [],
      }],
      ['2026-01', {
        mode: 'envelope', available: true,
        totals: { allocated: 100000, balance: 100000, toBudget: 0, fromLastMonth: 0 },
        groups: [],
      }],
    ]);

    const data = fetchBudgetForecastData({
      endMonth: '2026-08', nMonths: 12, horizonMonths: 12,
      budgetMode: 'envelope', budgetContextByMonth: snapshots,
    }, db);
    assert.equal(data.histMonths[0], 202601,
      'snapshot estrutural vazio de dezembro não cobre; funding real de janeiro cobre');
    assert.equal(data.nMonths, 8);
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: base vazia preserva a janela segura existente', () => {
  const db = makeForecastDb();
  try {
    db.prepare('DELETE FROM transactions').run();
    db.prepare('DELETE FROM reflect_budgets').run();

    const data = fetchBudgetForecastData({ endMonth: '2026-08', nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.nMonths, 12);
    assert.equal(data.histMonths[0], 202509);
    assert.equal(data.histMonths.at(-1), 202608);
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: independent future expense below estimate covers instead of adding', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addFutureTransaction(db, { id: 'known-30', amount: -30000, date: 20270110 });

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.catData['c-alu'].fc[202701], 100000,
      'R$300 known is already covered by the R$1000 monthly estimate');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: independent future expense above estimate raises the forecast to the fact', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addFutureTransaction(db, { id: 'known-130', amount: -130000, date: 20270110 });

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.catData['c-alu'].fc[202701], 130000,
      'a known R$1300 payment cannot be forecast below R$1300');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: future reimbursement reduces the uncovered estimate', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addFutureTransaction(db, { id: 'known-refund', amount: 20000, date: 20270110 });

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.catData['c-alu'].fc[202701], 80000,
      'a signed R$200 reimbursement offsets the R$1000 expense estimate');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: fatos elegíveis sem categoria visível reconciliam diário e mensal em Sem categoria', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO category_groups (id,name,is_income,hidden,sort_order)
      VALUES ('g-hidden','Interno',0,0,9)`).run();
    db.prepare(`INSERT INTO categories (id,name,cat_group,hidden,sort_order)
      VALUES ('c-hidden','Ajuste oculto','g-hidden',1,0)`).run();
    db.prepare(`INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)`)
      .run('a-usd', 'Conta USD', 0, 0);
    db.prepare(`INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)`)
      .run('a-off', 'Conta externa', 1, 0);
    db.prepare(`INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)`)
      .run('a-closed', 'Conta encerrada', 0, 1);

    addFutureTransaction(db, {
      id: 'uncategorized-income', amount: 20000, date: 20270110, category: null,
    });
    addFutureTransaction(db, {
      id: 'hidden-outflow', amount: -30000, date: 20270111, category: 'c-hidden',
    });
    addFutureTransaction(db, {
      id: 'excluded-usd', amount: -900000, date: 20270112, category: null, account: 'a-usd',
    });
    addFutureTransaction(db, {
      id: 'excluded-offbudget', amount: -900000, date: 20270113, category: null, account: 'a-off',
    });
    addFutureTransaction(db, {
      id: 'excluded-closed', amount: -900000, date: 20270114, category: null, account: 'a-closed',
    });

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    const unallocated = Object.values(data.catData).find(cat => cat.cat === 'Sem categoria');
    assert.ok(unallocated, 'o ajuste elegível precisa de uma categoria explícita e não técnica');
    assert.equal(unallocated.fc[202701], 10000,
      '+R$200 de entrada e −R$300 de saída equivalem a R$100 de despesa líquida');

    const timeline = require('../actual/cash-events.js')._fetchKnownCashTimeline(db, {
      todayInt: 20261215,
      endInclusiveInt: 20270131,
    });
    assert.deepEqual(timeline.events.map(event => event.id), [
      'uncategorized-income', 'hidden-outflow',
    ], 'USD, off-budget e encerrada continuam fora antes de criar Sem categoria');
    const dailyNet = timeline.events.reduce((sum, event) => sum + event.amount, 0);
    assert.equal(dailyNet, -10000);

    const shaped = shapeForecastForWeb(data);
    const january = shaped.months.find(month => month.ym === 202701);
    assert.equal(january.despesa, 110000);
    assert.equal(january.saldo, 390000);
    assert.equal(january.saldo - (500000 - 100000), dailyNet,
      'o mesmo fato líquido altera o saldo mensal pelos mesmos centavos da timeline diária');
    assert.ok(shaped.buckets.some(bucket => bucket.groups.some(group =>
      group.cats.some(cat => cat.cat === 'Sem categoria'))));
  } finally { db.close(); }
});

// Production mutation caught: passing histEndInt as canonical `todayInt` leaves
// the first pending day outside both `t.date < histEndInt` and `t.date > todayInt`.
test('fetchBudgetForecastData: transaction on the first pending day is counted exactly once', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addFutureTransaction(db, { id: 'first-pending-day', amount: -70000, date: 20261215 });

    const cd = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db)
      .catData['c-alu'];
    assert.equal(cd.curMoRealized, 0, 'the first pending day is not historical actual');
    assert.equal(cd.curMoPending, 70000, 'the R$700 fact covers the hand-prorated R$548,39 estimate');
    assert.equal(cd.fc[202612], 70000, 'the R$700 transaction is neither omitted nor duplicated');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: historical cutoff does not learn from later independent transactions', () => {
  const db = makeForecastDb();
  try {
    // Production mutation caught: enabling known-fact coverage for explicit
    // cutoffs would leak this first forecast-day truth into the backtest.
    addFutureTransaction(db, { id: 'future-after-cutoff', amount: -130000, date: 20261201 });

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.catData['c-alu'].fc[202612], 100000,
      'historical backtests must retain the estimator instead of leaking future truth');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: schedule-linked future transaction replaces its occurrence', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addSchedule(db, {
      id: 'sched-rent', name: 'Aluguel conhecido', amount: -100000, nextDate: 20270110,
    });
    addFutureTransaction(db, {
      id: 'future-rent', amount: -120000, date: 20270110, schedule: 'sched-rent',
    });

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.isDriven, true);
    assert.equal(cd.fc[202701], 120000,
      'the concrete R$1200 transaction replaces, rather than adds to, the R$1000 occurrence');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: live known facts cover curMoPending without changing curMoRealized', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`)
      .run('dec-realized-known-test', -40000, 20261205, 'c-alu', 'a1');
    addFutureTransaction(db, { id: 'dec-known-pending', amount: -70000, date: 20261220 });

    const cd = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db).catData['c-alu'];
    assert.equal(cd.curMoRealized, 40000, 'future facts never alter the already-realized amount');
    assert.equal(cd.curMoPending, 70000, 'known R$700 covers the prorated R$548,39 pending estimate');
    assert.equal(cd.fc[202612], 110000, 'the month is realized R$400 + pending R$700');
    // Piso do cenário: o que já saiu e o que já está lançado não se desfaz.
    assert.equal(cd.fcFloor[202612], 110000, 'realized + known, capped at the month value');
    assert.equal(cd.fcFloor[202701], 0, 'a month with no fact is all estimate');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: USD and closed-account history do not change BRL estimates', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO accounts (id, name) VALUES (?, ?)`).run('a-usd', 'Cartão USD');
    db.prepare(`INSERT INTO accounts (id, name, closed) VALUES (?, ?, ?)`)
      .run('a-closed-history', 'Conta encerrada histórica', 1);
    const ins = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
    for (const ym of [202512, 202601, 202602, 202603, 202604, 202605,
      202606, 202607, 202608, 202609, 202610, 202611]) {
      ins.run(`usd-${ym}`, -900000, ym * 100 + 12, 'c-alu', 'a-usd');
      ins.run(`closed-${ym}`, -800000, ym * 100 + 13, 'c-alu', 'a-closed-history');
    }

    const cd = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db)
      .catData['c-alu'];
    assert.equal(cd.med, 100000, 'the BRL median remains R$1000');
    assert.equal(cd.fc[202612], 100000);
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: USD, off-budget, and closed schedules do not drive BRL forecast', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO accounts (id, name, offbudget, closed) VALUES (?, ?, ?, ?)`)
      .run('a-usd', 'Conta USD', 0, 0);
    db.prepare(`INSERT INTO accounts (id, name, offbudget, closed) VALUES (?, ?, ?, ?)`)
      .run('a-off', 'Carteira externa', 1, 0);
    db.prepare(`INSERT INTO accounts (id, name, offbudget, closed) VALUES (?, ?, ?, ?)`)
      .run('a-closed', 'Conta encerrada', 0, 1);
    addSchedule(db, { id: 's-usd', name: 'USD', amount: -200000, nextDate: 20270110, account: 'a-usd' });
    addSchedule(db, { id: 's-off', name: 'Off-budget', amount: -300000, nextDate: 20270111, account: 'a-off' });
    addSchedule(db, { id: 's-closed', name: 'Closed', amount: -400000, nextDate: 20270112, account: 'a-closed' });

    const cd = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db)
      .catData['c-alu'];
    assert.equal(cd.isDriven, false, 'ineligible schedules cannot mark the category as driven');
    assert.equal(cd.fc[202701], 100000, 'the BRL forecast retains its historical estimate');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: on-budget to off-budget investment contribution remains bucketed', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
      .run('g-xfer-known', '🔄 Xfers', 0, 2);
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-inv-known', 'Investimentos', 'g-xfer-known');
    db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
      .run('a-invest', 'Investimentos', 1);
    db.prepare(`INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)`)
      .run('p-invest', 'Transferência : Investimentos', 'a-invest');
    addSchedule(db, {
      id: 's-invest', name: 'Aporte', amount: -30000, nextDate: 20270120,
      category: 'c-inv-known', payee: 'p-invest',
    });

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.catData['c-inv-known'].fc[202701], 30000,
      'a valid cash-boundary contribution remains in the monthly forecast');
    const shaped = shapeForecastForWeb(data, {
      investmentAccountName: 'Investimentos', savingsAccountName: 'Economias',
    });
    const inv = shaped.buckets.find(bucket => bucket.key === 'inv');
    assert.ok(inv, 'the investment bucket remains present');
    assert.equal(inv.values[data.fcMonths.indexOf(202701)], 30000,
      'the contribution remains in the investment bucket');
  } finally {
    db.close();
  }
});

/**
 * Conta de Reserva off-budget (id da config de teste) e a categoria de Reserva no
 * grupo técnico, com um aporte vinculado por mês: o lado do orçamento carrega a
 * categoria e o `transferred_id`, como o Actual grava.
 * @param {any} db @param {Array<[string, number, number]>} aportes id, data, centavos
 */
function addLinkedReservaAportes(db, aportes) {
  db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
    .run('g-xfer-res', '🔄 Xfers', 0, 2);
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
    .run('c-res', 'Economias', 'g-xfer-res');
  db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
    .run('eco001', 'Economias', 1);
  const ins = db.prepare(`INSERT INTO transactions
    (id, amount, date, category, acct, transferred_id) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const [id, date, amount] of aportes) {
    ins.run(id, -amount, date, 'c-res', 'a1', `${id}-peer`);
    ins.run(`${id}-peer`, amount, date, null, 'eco001', id);
  }
}

test('fetchBudgetForecastData: aporte realizado da Reserva vem da conta, não do SAFE_TXN', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addLinkedReservaAportes(db, [
      ['res-nov', 20261105, 40002],
      ['res-dez', 20261205, 40002],
    ]);

    const cd = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db).catData['c-res'];
    assert.equal(cd.curMoRealized, 40002,
      'o aporte vinculado de dezembro já saiu do caixa e é o realizado do mês');
    assert.equal(cd.fc[202612], 40002);
    assert.equal(cd.histVals[cd.histVals.length - 1], 40002, 'novembro também entra no histórico');
  } finally {
    db.close();
  }
});

/**
 * Conta de Economias off-budget (id da config de teste) e categoria de mesmo
 * nome no grupo indicado — o pilar de aporte da Projeção. Não lança transação.
 * @param {any} db @param {string} groupId @param {string} groupName
 */
function addReservaPilar(db, groupId = 'g-xfer-res', groupName = '🔄 Xfers') {
  if (!db.prepare('SELECT 1 FROM category_groups WHERE id = ?').get(groupId)) {
    db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
      .run(groupId, groupName, 0, 2);
  }
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
    .run('c-res', 'Economias', groupId);
  db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
    .run('eco001', 'Economias', 1);
}

/**
 * Roda a Projeção duas vezes no mesmo banco: antes e depois de `lancar`, que
 * insere o aporte. Devolve os dois payloads e a variação de caixa (centavos)
 * medida pelo acumulado do 1º mês, ancorado no mesmo saldo.
 * @param {any} db @param {() => void} lancar
 */
function compararAporteComCaixa(db, lancar) {
  const opts = { nMonths: 12, horizonMonths: 12 };
  const antes = fetchBudgetForecastData(opts, db);
  lancar();
  const depois = fetchBudgetForecastData(opts, db);
  const acumulado = (data) => shapeForecastForWeb(data, undefined, 1000000).months[0].acumulado;
  return { antes, depois, quedaCaixa: acumulado(antes) - acumulado(depois) };
}

test('fetchBudgetForecastData: aporte sem vínculo em Xfers não duplica o caixa', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addReservaPilar(db);
    const { antes, depois, quedaCaixa } = compararAporteComCaixa(db, () => {
      // Débito de R$ 100 na categoria de aporte sem `transferred_id`: o SAFE_TXN
      // o mantém no histórico da categoria, mas o ledger da conta não o vê.
      db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`)
        .run('res-sem-vinculo', -10000, 20261210, 'c-res', 'a1');
    });
    assert.equal(depois.transferencias[202612], 0,
      'o aporte sem vínculo não pode reaparecer como Transferências');
    assert.equal(depois.catData['c-res'].curMoRealized, 10000,
      'o aporte realizado continua no pilar de aportes');
    assert.equal(depois.totExpFcHybrid[202612], antes.totExpFcHybrid[202612],
      'o resultado operacional não muda com o aporte');
    assert.equal(quedaCaixa, 10000, 'o caixa cai R$ 100 uma única vez');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: aporte vinculado não duplica o caixa', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addReservaPilar(db);
    const { antes, depois, quedaCaixa } = compararAporteComCaixa(db, () => {
      // Par vinculado como o Actual grava: o lado do orçamento tem
      // `transferred_id` e o ledger da conta de Economias o classifica.
      const ins = db.prepare(`INSERT INTO transactions
        (id, amount, date, category, acct, transferred_id) VALUES (?, ?, ?, ?, ?, ?)`);
      ins.run('res-vinculado', -10000, 20261210, 'c-res', 'a1', 'res-vinculado-par');
      ins.run('res-vinculado-par', 10000, 20261210, null, 'eco001', 'res-vinculado');
    });
    assert.equal(depois.transferencias[202612], 0,
      'o aporte vinculado fica no pilar, não em Transferências');
    assert.equal(depois.catData['c-res'].curMoRealized, 10000);
    assert.equal(depois.totExpFcHybrid[202612], antes.totExpFcHybrid[202612],
      'o resultado operacional não muda com o aporte');
    assert.equal(quedaCaixa, 10000, 'o caixa cai R$ 100 uma única vez');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: aporte sem vínculo em grupo comum não duplica o caixa', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    // Categoria de aporte num grupo comum (não-Xfers): o fluxo operacional a
    // enxerga, então o resíduo de caixa já a desconta. Não pode somar de novo.
    addReservaPilar(db, 'g-casa', 'Casa');
    const { antes, depois, quedaCaixa } = compararAporteComCaixa(db, () => {
      db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`)
        .run('res-grupo-comum', -10000, 20261210, 'c-res', 'a1');
    });
    assert.equal(depois.transferencias[202612], 0);
    assert.equal(depois.catData['c-res'].curMoRealized, 10000);
    assert.equal(depois.totExpFcHybrid[202612], antes.totExpFcHybrid[202612],
      'o resultado operacional não muda com o aporte');
    assert.equal(quedaCaixa, 10000, 'o caixa cai R$ 100 uma única vez');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: transferência vai para a linha própria e o Caixa fecha', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
      .run('a-loan', 'Empréstimo', 1);
    db.prepare(`INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)`)
      .run('p-loan', 'Transferência : Empréstimo', 'a-loan');
    // Empréstimo recebido em dezembro (realizado, vinculado, sem categoria) e
    // o capital da parcela agendado a partir de janeiro.
    const ins = db.prepare(`INSERT INTO transactions
      (id, amount, date, category, acct, transferred_id) VALUES (?, ?, ?, ?, ?, ?)`);
    ins.run('loan-in', 3000000, 20261203, null, 'a1', 'loan-in-peer');
    ins.run('loan-in-peer', -3000000, 20261203, null, 'a-loan', 'loan-in');
    ins.run('rent-dec', -100000, 20261210, 'c-alu', 'a1', null);
    addSchedule(db, {
      id: 's-loan', name: 'Parcela', amount: -50000, nextDate: 20270110,
      category: null, payee: 'p-loan',
    });

    // Hoje: empréstimo lançado em Xfers sem vínculo (a timeline o descarta) e
    // uma despesa categorizada (a timeline a entrega como lançamento do dia).
    db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
      .run('g-xfer-emp', '🔄 Xfers', 0, 3);
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-emp', 'Empréstimos', 'g-xfer-emp');
    ins.run('loan-today', 500000, 20261215, 'c-emp', 'a1', null);
    ins.run('rent-today', -20000, 20261215, 'c-alu', 'a1', null);

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.transferencias[202612], 3500000,
      'os empréstimos recebidos no mês, inclusive hoje, movem o caixa sem ser receita');
    assert.equal(data.transferencias[202701], -50000, 'o capital agendado é transferência');
    const semCategoria = data.catData['__forecast_unallocated__'];
    assert.ok(!semCategoria || !semCategoria.fc[202701],
      'o capital da parcela não é despesa "Sem categoria"');

    const shaped = shapeForecastForWeb(data, undefined, 1000000);
    const [dez, jan] = shaped.months;
    assert.equal(dez.transferencias, 3500000);
    assert.equal(dez.acumulado, 1000000 + dez.saldo + 3500000,
      'Caixa = caixa anterior + Não alocado + Transferências');
    assert.equal(jan.acumulado, dez.acumulado + jan.saldo - 50000);
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: horizonMonths crosses the year boundary', () => {
  const db = makeForecastDb();
  try {
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);

    assert.deepEqual(data.fcMonths, [
      202612, 202701, 202702, 202703, 202704, 202705,
      202706, 202707, 202708, 202709, 202710, 202711,
    ], 'forecast window must roll into 2027 instead of stopping at December');
    assert.equal(data.nMonths, 12, 'history must span the 12 months before the window');
    assert.equal(data.histMonths[0], 202512);
    assert.equal(data.histMonths[11], 202611);
    assert.equal(data.fcLabel, 'Dez/26–Nov/27');
    assert.equal(data.histLabel, 'Dez/25–Nov/26');

    const shaped = shapeForecastForWeb(data);
    assert.deepEqual(shaped.months.map((m) => m.label).slice(0, 2), ['Dez/26', 'Jan/27']);
    // Median income 5000,00 − median expense 1000,00 = +4000,00/month
    assert.equal(shaped.months[0].saldo, 400000);
    assert.equal(shaped.kpis.saldoFimAno, 400000, 'December is the first month of the series');
    assert.equal(shaped.kpis.saldo12m, 4800000);
    assert.equal(shaped.months[0].saldoOrcado, 400000, 'Dec/26 is budgeted');
    assert.equal(shaped.months[1].saldoOrcado, null, '2027 months carry no budget');
    // Budget comparison restricted to the only budgeted month (Dec/26)
    assert.equal(shaped.divergLabel, 'Dez/26');
    const alu = shaped.divergences.find((d) => d.cat === 'Aluguel');
    assert.equal(alu.fcTotal, 100000);
    assert.equal(alu.bgtTotal, 100000);
    assert.equal(alu.delta, 0);
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: default window still stops at December (email path)', () => {
  const db = makeForecastDb();
  try {
    const data = fetchBudgetForecastData({ endMonth: '2026-06', nMonths: 6 }, db);
    assert.equal(data.fcMonths[data.fcMonths.length - 1], 202612, 'no horizonMonths → calendar-year bound');
    assert.equal(data.fcLabel, 'Jul–Dez 2026', 'single-year label keeps the legacy format');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: schedule-driven day-31 monthly fires every month via day clamping', () => {
  const db = makeForecastDb();
  try {
    const insSched = db.prepare(
      `INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`,
    );
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    insSched.run('Aluguel', monthly, -100000, 20261231, setCat);

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.isDriven, true, 'category must be schedule-driven');
    assert.equal(cd.fc[202612], 100000, 'Dec fires normally (day 31 exists)');
    assert.equal(cd.fc[202701], 100000, 'Jan fires normally (day 31 exists)');
    // Feb has no day 31 — the day must clamp to Feb's last day (28/29) rather
    // than dropping the occurrence or drifting later months to the 1st.
    assert.equal(cd.fc[202702], 100000, 'Feb fires via clamped day, not dropped');
    assert.equal(cd.fc[202703], 100000, 'Mar still anchored to day 31, not drifted to the 1st');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: schedule-driven month before next_date falls back to budget', () => {
  const db = makeForecastDb();
  try {
    const insSched = db.prepare(
      `INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`,
    );
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    // Schedule starts in Mar 2027 — Dec 2026 to Feb 2027 have no schedule firing
    insSched.run('Aluguel', monthly, -100000, 20270315, setCat);

    const insBgt = db.prepare(`INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)`);
    insBgt.run('b3', 'c-alu', 202701, 100000);
    insBgt.run('b4', 'c-alu', 202702, 100000);

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.isDriven, true);
    assert.equal(cd.fc[202612], 100000, 'Dec: no schedule → fallback to budget');
    assert.equal(cd.fc[202701], 100000, 'Jan: no schedule → fallback to budget');
    assert.equal(cd.fc[202702], 100000, 'Feb: no schedule → fallback to budget');
    assert.equal(cd.fc[202703], 100000, 'Mar: schedule fires');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: schedule-driven gap before next_date with no budget → fc=0', () => {
  const db = makeForecastDb();
  try {
    const insSched = db.prepare(
      `INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`,
    );
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    // Schedule starts in Mar 2027 — Dec 2026/Jan/Feb 2027 have no schedule
    // firing and (unlike the sibling test above) no budget either.
    insSched.run('Aluguel', monthly, -100000, 20270315, setCat);

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.fc[202702], 0, 'Feb: no schedule + no budget → 0');
  } finally {
    db.close();
  }
});

// ── mês corrente (live window, sem endMonth) ────────────────────────────────
// fcMonths[0] == mês de "hoje" só quando opts.endMonth é omitido (daemon/web) —
// só nesse caminho existe "hoje" de verdade pra prorratear/realizar. Testes
// acima usam endMonth explícito de propósito (mês futuro, sem dado realizado).

test('fetchBudgetForecastData: mês corrente soma realizado + mediana prorateada (não-driven)', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) }); // Dez/26, dia 15 de 31
  const db = makeForecastDb();
  try {
    // R$400 já gastos em Dez/26 antes do corte (mediana histórica = R$1000/mês)
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`)
      .run('dec-partial', -40000, 20261205, 'c-alu', 'a1');

    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db);
    assert.equal(data.fcMonths[0], 202612);
    const cd = data.catData['c-alu'];
    // 17 dias restantes de 31 (15 a 31 inclusive) × mediana 100000 = 54839
    assert.equal(cd.fc[202612], 40000 + 54839, 'realizado (40000) + mediana prorateada pelos dias restantes');
    assert.equal(cd.fc[202701], 100000, 'mês futuro continua com a mediana cheia, sem prorateio');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: mês corrente, driven ainda não disparado → pendente é o valor cheio do agendamento', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('Aluguel', monthly, -88000, 20261225, setCat); // ainda não venceu (hoje é dia 15)

    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.isDriven, true);
    assert.equal(cd.fc[202612], 88000, 'nada realizado ainda + o valor cheio do agendamento pendente');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: pagamento sem FK do mesmo favorecido não abate o agendamento', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions, _payee)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run('Doméstica', monthly, -260000, 20261231, setCat, 'p-dom');
    // R$700 no dia 1º, sem FK: o Actual não registra como pagamento do agendamento,
    // então ele segue cheio (nada de inferir adiantamento pelo favorecido).
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, description)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run('dez-adiant', -70000, 20261201, 'c-alu', 'a1', 'p-dom');

    const cd = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db).catData['c-alu'];
    assert.equal(cd.curMoRealized, 70000, 'os R$700 já saíram');
    assert.equal(cd.curMoPending, 260000, 'o agendamento segue com o valor do Actual');
    assert.equal(cd.fc[202612], 330000);
    assert.equal(cd.fc[202701], 260000, 'o mês seguinte segue com o valor cheio');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: adiantamento a outro payee não abate o agendamento', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions, _payee)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run('Doméstica', monthly, -260000, 20261231, setCat, 'p-dom');
    // Mesma categoria, payee diferente: gasto avulso, não adiantamento.
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, description)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run('dez-avulso', -70000, 20261201, 'c-alu', 'a1', 'p-outro');

    const cd = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db).catData['c-alu'];
    assert.equal(cd.curMoPending, 260000, 'o agendamento continua devendo o valor cheio');
    assert.equal(cd.fc[202612], 330000, 'gasto avulso SOMA ao agendado — 700 + 2.600');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: mês corrente, driven já disparado → usa o realizado, não o orçado', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    // next_date já avançou para Jan/27 — a ocorrência de Dez/26 já disparou.
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('Aluguel', monthly, -88000, 20270105, setCat);
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`)
      .run('dec-paid', -88000, 20261205, 'c-alu', 'a1');
    // Orçado deliberadamente diferente do realizado, para provar que não é o
    // orçado que aparece.
    db.prepare(`INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)`)
      .run('b-dec', 'c-alu', 202612, 999999);

    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.fc[202612], 88000, 'usa o que foi realmente pago em Dez, não os R$9999,99 orçados');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: mês corrente com endMonth explícito não recebe tratamento de "hoje"', () => {
  const db = makeForecastDb();
  try {
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.fc[202612], 100000, 'sem endMonth omitido não há "hoje" — mediana cheia como antes');
  } finally {
    db.close();
  }
});

// Antes do fix, um agendamento de sinal invertido (reembolso positivo numa
// categoria de despesa) era zerado por Math.max(0, -raw) em vez de reduzir a
// despesa projetada — o reembolso simplesmente sumia da projeção.
test('fetchBudgetForecastData: agendamento de sinal invertido (reembolso) reduz a despesa, não some', () => {
  const db = makeForecastDb();
  try {
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    // Aluguel é despesa (is_income=0), mas o schedule tem valor POSITIVO —
    // um reembolso/estorno recorrente na mesma categoria.
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('Reembolso Aluguel', monthly, 20000, 20270315, setCat);

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-alu'];
    assert.equal(cd.fc[202703], -20000, 'reembolso reduz a despesa (negativa), não vira zero');
  } finally {
    db.close();
  }
});

// Antes do fix, a mediana era tirada sobre os 12 meses fixos da janela,
// contando como 0 os meses em que a categoria não existia — uma categoria
// criada há 3 meses herdava 9 zeros artificiais e a mediana afundava pra 0,
// fazendo a categoria "desaparecer" do forecast mesmo com gasto real recente.
test('fetchBudgetForecastData: categoria nova com 4+ meses ativos usa mediana da janela', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-nova', 'Streaming Novo', 'g-casa');
    const insTx = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
    // Só existe desde Ago/26 — 4 dos 12 meses, densidade 100%: evidência suficiente
    // de recorrência, então a mediana não é diluída pelos 8 meses de inexistência.
    for (const ym of [202608, 202609, 202610, 202611]) insTx.run(`nova-${ym}`, -50000, ym * 100 + 10, 'c-nova', 'a1');

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-nova'];
    assert.equal(cd.med, 50000, 'mediana dos 4 meses reais, não diluída pelos meses de inexistência');
    assert.equal(cd.fc[202612], 50000, 'a categoria continua projetada, não some por mediana zerada');
    // histVals continua alinhado 1:1 com histMonths (12 valores) — outros
    // consumidores (agregações por grupo, computeInvestmentProjection) dependem
    // desse alinhamento posicional.
    assert.equal(cd.histVals.length, 12);
    assert.equal(cd.histVals[8], 50000, 'Ago/26 é o índice 8 de histMonths');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: 1 ocorrência em 12 meses vira run rate, não gasto mensal', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-viagem', 'Viagem a Trabalho', 'g-casa');
    // Uma única viagem, no último mês do histórico. A mediana de um valor só é o
    // próprio valor — sem o corte por janela mínima isso projetava R$ 2.016 todo
    // mês (R$ 24.192 no ano) para algo que aconteceu uma vez.
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`)
      .run('viagem-1', -201600, 20261110, 'c-viagem', 'a1');

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-viagem'];
    assert.equal(cd.med, 16800, 'run rate: R$ 2.016 distribuídos em 12 meses');
    const total = data.fcMonths.reduce((s, mo) => s + (cd.fc[mo] || 0), 0);
    assert.equal(total, 201600, 'o ano projetado reconcilia com o ano realizado');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: esporádica de longa data não some por mediana zerada', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-lazer', 'Viagem', 'g-casa');
    const insTx = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
    // 3 ocorrências espalhadas em 12 meses: a maioria dos meses é zero, então a
    // mediana dava 0 e a categoria sumia do forecast — R$ 9.000/ano projetando nada.
    for (const ym of [202601, 202605, 202610]) insTx.run(`lazer-${ym}`, -300000, ym * 100 + 10, 'c-lazer', 'a1');

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-lazer'];
    assert.equal(cd.med, 75000, 'run rate: R$ 9.000 em 12 meses');
    const total = data.fcMonths.reduce((s, mo) => s + (cd.fc[mo] || 0), 0);
    assert.equal(total, 900000, 'o ano projetado reconcilia com o ano realizado');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: categoria regular mantém mediana, robusta ao pico isolado', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-merc', 'Mercado', 'g-casa');
    const insTx = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
    // Ativa em 11 dos 12 meses: regime regular. Um pico isolado (Dez, 10×) não
    // pode virar a projeção de todo mês — é justamente para isso que a mediana serve.
    const meses = [202512, 202601, 202602, 202603, 202604, 202605,
      202606, 202607, 202608, 202609, 202610];
    for (const ym of meses) insTx.run(`merc-${ym}`, ym === 202512 ? -1000000 : -100000, ym * 100 + 10, 'c-merc', 'a1');

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-merc'];
    assert.equal(cd.med, 100000, 'mediana ignora o pico; run rate daria 158.333');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: saldo de abertura de conta não entra no histórico', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-ini', 'Saldos Iniciais', 'g-inc');
    // Lançamento de abertura: posição inicial da conta, não fluxo. Com o run rate
    // ele passaria a projetar saldo de abertura como receita recorrente.
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, starting_balance_flag)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run('ini-1', 5000000, 20260110, 'c-ini', 'a1', 1);

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-ini'];
    assert.equal(cd.med, 0, 'não vira receita projetada');
    assert.deepEqual(cd.histVals, Array.from({ length: 12 }, () => 0), 'nem aparece no histórico');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: one-offs sorted by date (earliest first)', () => {
  const db = makeForecastDb();
  try {
    const insSched = db.prepare(
      `INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`,
    );
    const yearly = (start) => JSON.stringify({ frequency: 'yearly', interval: 1, endMode: 'never', start });
    // Insert in reverse chronological order to prove the sort reorders them.
    insSched.run('Restituição IR', yearly('2027-07-01'), -30000, 20270701, '[]');
    insSched.run('IPVA',           yearly('2027-03-15'), -12000, 20270315, '[]');
    insSched.run('Bônus anual',    yearly('2027-01-20'),  50000, 20270120, '[]');

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const names = data.oneoffs.map((o) => o.name);
    assert.deepEqual(names, ['Bônus anual', 'IPVA', 'Restituição IR'],
      'one-offs must be sorted by first occurrence date, not insertion order');

    const shaped = shapeForecastForWeb(data);
    assert.deepEqual(shaped.oneoffs.map((o) => o.name), ['Bônus anual', 'IPVA', 'Restituição IR'],
      'shaped payload must preserve the sorted order');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: one-offs on the same first-occurrence date list income before expense', () => {
  const db = makeForecastDb();
  try {
    const insSched = db.prepare(
      `INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`,
    );
    const yearly = (start) => JSON.stringify({ frequency: 'yearly', interval: 1, endMode: 'never', start });
    // Insert expense first to prove the tiebreak reorders them, not insertion order.
    insSched.run('IPVA',           yearly('2027-03-15'), -12000, 20270315, '[]');
    insSched.run('Restituição IR', yearly('2027-03-15'),  30000, 20270315, '[]');

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    assert.deepEqual(data.oneoffs.map((o) => o.name), ['Restituição IR', 'IPVA'],
      'todo quadro de agendamento lista o crédito primeiro no empate da mesma data');
  } finally {
    db.close();
  }
});

// "Avulsos" = coisas que não acontecem todo mês — anual cabe nesse conceito
// (visto do grid mensal, IPVA/13º parecem um evento isolado, teste acima
// confirma que isso é proposital). Semanal e diário não: são claramente
// regulares, e cada ocorrência vira uma linha própria em "Meses" — uma
// assinatura semanal apareceria repetida ~4x, poluindo a lista.
test('fetchBudgetForecastData: agendamento semanal ou diário não aparece em Avulsos', () => {
  const db = makeForecastDb();
  try {
    const weekly = JSON.stringify({ frequency: 'weekly', interval: 1, endMode: 'never' });
    const daily  = JSON.stringify({ frequency: 'daily',  interval: 1, endMode: 'never' });
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('Feira semanal', weekly, -5000, 20261205, setCat);
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('App de transporte', daily, -1000, 20261205, setCat);

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const names = data.oneoffs.map((o) => o.name);
    assert.ok(!names.includes('Feira semanal'), 'semanal não é avulso — é regular');
    assert.ok(!names.includes('App de transporte'), 'diário não é avulso — é regular');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: bare-date one-shot schedule counted in forecast + one-offs', () => {
  // Reproduces the PCE/Reembolsos bug: a monthly schedule (Plano Familiar) +
  // a bare-date one-shot (PCE CSIRT) in the same income category. Before the
  // fix, expandSchedule threw on bare dates → the one-shot was invisible,
  // undercounting the receita forecast by the one-shot amount.
  const db = makeForecastDb();
  try {
    const insSched = db.prepare(
      `INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`,
    );
    const setCat = JSON.stringify([{ field: 'category', op: 'set', value: 'c-sal' }]);
    const monthly = JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' });
    insSched.run('Mensal', monthly,  200000, 20261210, setCat);
    insSched.run('One-shot', '2027-01-15', 348000, 20270115, setCat);

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-sal'];
    assert.equal(cd.isDriven, true, 'category with any schedule is schedule-driven');
    assert.equal(cd.fc[202612], 200000, 'Dec: monthly schedule only');
    assert.equal(cd.fc[202701], 548000, 'Jan: monthly 2000 + bare-date one-shot 3480');

    const oneoff = data.oneoffs.find((o) => o.name === 'One-shot');
    assert.ok(oneoff, 'bare-date schedule must appear in oneoffs');
    assert.deepEqual(oneoff.occ, [202701]);

    const shaped = shapeForecastForWeb(data);
    assert.equal(shaped.months[1].receita, 548000,
      'Jan receita reflects both the monthly schedule and the bare-date one-shot');
  } finally {
    db.close();
  }
});

// Regressão real: Investimentos/Reserva vivem no grupo Xfers neste app
// (tracking budget — o lado on-budget da transferência carrega a categoria).
// _compute() exclui Xfers do universo de categorias de propósito (correto pras
// tabelas de despesa operacional) — mas sem o fix, isso também apagava
// Investimentos/Reserva de catById/budgeted/catData, e o Big-4 projetado
// (_computeBig4Forecast, via shapeForecastForWeb) sempre mostrava 0% pros dois
// pilares, mesmo com orçamento real lançado no Actual. Pego comparando contra
// o orçado manual da base de produção.
test('fetchBudgetForecastData: categoria Investimentos dentro do grupo Xfers fica visível (regressão do bug real)', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
      .run('g-xfer', '🔄 Xfers', 0, 2);
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-inv', 'Investimentos', 'g-xfer');
    // Orçamento pra Dez/26 (mesmo mês orçado no fixture base — ver makeForecastDb)
    db.prepare(`INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)`)
      .run('b-inv', 'c-inv', 202612, 30000);
    // Aporte mensal agendado — determinístico (o forecast híbrido usa a mediana
    // histórica pra categorias SEM agendamento; com 1 transação em 12 meses de
    // histórico a mediana cairia em zero, então agendamento é o jeito realista
    // e previsível de testar o valor projetado).
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('Aporte Investimentos', JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' }),
        -30000, 20261225, JSON.stringify([{ field: 'category', op: 'set', value: 'c-inv' }]));

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);

    assert.equal(data.expCats.some(c => c.cat === 'Investimentos'), false,
      'Investimentos não deve poluir expCats/expGrps (tabelas de despesa operacional continuam excluindo Xfers)');
    assert.ok(data.investSavCats.some(c => c.cat === 'Investimentos'),
      'Investimentos deve aparecer em investSavCats, a lista dedicada');
    assert.ok(data.catData['c-inv'], 'catData deve ter entrada pra Investimentos');
    assert.equal(data.budgeted['c-inv']?.[202612], 30000,
      'orçamento real deve ser capturado — sem o fix, budgeted["c-inv"] nunca existia');

    const big4Cfg = { investmentAccountName: 'Investimentos', savingsAccountName: 'Economias', savingsRatioMin: 0.05 };
    const shaped = shapeForecastForWeb(data, big4Cfg);
    const dec = shaped.big4Forecast.months.find(m => m.label === 'Dez/26' || m.ym === 202612);
    assert.ok(dec, 'mês de Dezembro deve existir no Big-4 projetado');
    assert.ok(dec.investment.pct > 0,
      'pilar Investimento não pode ficar em 0% quando há orçamento real lançado — esse era o bug');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: referência por ID de categoria de aporte entra em investSavCats (renomeação incluída)', () => {
  const db = makeForecastDb();
  const ab = cfg.actualBudget;
  const orig = { i: ab.investmentCategoryName, s: ab.savingsCategoryName };
  try {
    db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
      .run('g-xfer', '🔄 Xfers', 0, 2);
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-inv', 'Investimentos', 'g-xfer');
    ab.investmentCategoryName = { id: 'c-inv', rotulo: 'Investimentos', tipo: 'categoria' };
    db.prepare("UPDATE categories SET name = '📈 Carteira' WHERE id = 'c-inv'").run();

    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    assert.ok(data.investSavCats.some(c => c.cat === '📈 Carteira'),
      'a referência precisa achar a categoria pelo id, não pelo rótulo guardado');
    assert.equal(data.expCats.some(c => c.cat === '📈 Carteira'), false,
      'a categoria de aporte não polui o universo de despesa operacional');
  } finally {
    ab.investmentCategoryName = orig.i;
    ab.savingsCategoryName = orig.s;
    db.close();
  }
});

// ── computeNetWorthProjection ────────────────────────────────────────────────
// Patrimônio = caixa on-budget projetado + contas off-budget. A Projeção já
// projeta a primeira metade; estas asserções travam a segunda e, sobretudo, o
// invariante que faz as duas se somarem sem contar o mesmo dinheiro duas vezes.

const _NW_OFF = { anchor: 80000000, drift: 150000 };

test('computeNetWorthProjection: âncora é caixa + off-budget, e o drift acumula linearmente', () => {
  const data = makeData({
    fcMonths: [202608, 202609],
    incFcHybrid:    { 202608: 500000, 202609: 500000 },
    totExpFcHybrid: { 202608: 300000, 202609: 300000 },
  });
  const shaped = shapeForecastForWeb(data, null, -100000);
  assert.deepEqual(shaped.cumulative, [100000, 300000], 'pré-condição do teste');

  const r = computeNetWorthProjection(shaped, data, _NW_OFF);

  assert.deepEqual(r.labels, ['Jul', 'Ago', 'Set'],
    'a âncora é o FECHAMENTO do mês anterior e ocupa a 1ª posição da série');
  assert.deepEqual(r.serie, [
    -100000 + 80000000,
    100000 + 80000000 + 150000,
    300000 + 80000000 + 150000 * 2,
  ]);
});

// O teste central. A Projeção lança o aporte como saída de caixa (grupo
// sintético 💸 Aportes), então `cumulative` já o subtraiu. Sem devolvê-lo pelo
// lado do ativo, o patrimônio cairia R$ 1.000/mês POR POUPAR — o contrário do
// que o número deve dizer. Aqui o aporte é a ÚNICA movimentação: se o
// invariante vale, a linha é reta.
test('computeNetWorthProjection: aporte é movimento, não perda — patrimônio fica constante', () => {
  const data = makeData({
    fcMonths: [202608, 202609],
    investSavCats: [{ id: 'res1', cat: '🐷 Reserva', grp: '🔄 Xfers' }],
    catData: { res1: { fc: { 202608: 100000, 202609: 100000 } } },
  });
  const cfg = { savingsCategoryName: '🐷 Reserva' };
  const shaped = shapeForecastForWeb(data, cfg, 0);
  assert.deepEqual(shaped.cumulative, [-100000, -200000],
    'pré-condição: o caixa CAI com o aporte, e é isso que precisa ser devolvido');

  const off = { anchor: 5000000, drift: 0 };
  const r = computeNetWorthProjection(shaped, data, off);

  assert.deepEqual(r.serie, [5000000, 5000000, 5000000],
    'transferência não altera patrimônio');
});

// Ano no rótulo só quando a série cruza o ano, igual ao card de saldo acumulado
// ao lado. A janela inclui a ÂNCORA: sem ela, uma projeção de janeiro a dezembro
// pareceria não cruzar, e o ponto de dezembro do ano anterior sairia como "Dez"
// ao lado do "Dez" do ano corrente.
test('computeNetWorthProjection: rótulo ganha ano quando a âncora cai no ano anterior', () => {
  const data = makeData({
    fcMonths: [202601, 202602],
    incFcHybrid: { 202601: 100, 202602: 100 },
  });
  const shaped = shapeForecastForWeb(data, null, 0);
  const r = computeNetWorthProjection(shaped, data, _NW_OFF);
  assert.deepEqual(r.labels, ['Dez/25', 'Jan/26', 'Fev/26']);
});

test('computeNetWorthProjection: drift negativo é preservado — sem Math.abs', () => {
  const data = makeData({ fcMonths: [202608, 202609] });
  const shaped = shapeForecastForWeb(data, null, 0);
  const off = { anchor: 1000000, drift: -50000 };
  const r = computeNetWorthProjection(shaped, data, off);

  assert.deepEqual(r.serie, [1000000, 950000, 900000],
    'conta que perde valor tem que puxar o patrimônio para baixo');
});

// `parts` são os insumos com que o cliente recompõe a série sob o cenário
// what-if. Os aportes NÃO são copiados para cá: eles já viajam por categoria
// dentro de `buckets`, e uma segunda cópia é a forma de as duas divergirem.
test('computeNetWorthProjection: parts publica os insumos e os ids de aporte, nunca os valores', () => {
  const data = makeData({
    fcMonths: [202608, 202609],
    investSavCats: [
      { id: 'res1', cat: '🐷 Reserva',       grp: '🔄 Xfers' },
      { id: 'inv1', cat: '📈 Investimentos', grp: '🔄 Xfers' },
    ],
    catData: {
      res1: { fc: { 202608: 100000, 202609: 100000 } },
      inv1: { fc: { 202608: 30000,  202609: 30000  } },
    },
    budgeted: { res1: { 202608: 120000 } },
    budgetedMoSet: new Set([202608]),
  });
  const cfg = { savingsCategoryName: '🐷 Reserva', investmentCategoryName: '📈 Investimentos' };
  const shaped = shapeForecastForWeb(data, cfg, 0);
  const r = computeNetWorthProjection(shaped, data, _NW_OFF);

  assert.deepEqual(r.parts.aporteCatIds.slice().sort(), ['inv1', 'res1']);
  assert.equal(r.parts.anchorCash, 0);
  assert.equal(r.parts.anchorOffBudget, 80000000);
  assert.equal(r.parts.drift, 150000);
  assert.deepEqual(r.parts.budgetCoverage, [true, false],
    'a cobertura vem de shaped — recalculá-la aqui daria uma segunda resposta');
  assert.ok(!('aportes' in r.parts), 'valor de aporte mora em buckets, e só lá');
});

// Recompor a série a partir de `parts` + `buckets` — que é exatamente o que o
// cliente faz — tem que reproduzir o servidor centavo a centavo. Se as duas
// pontas divergirem, a página mostra dois patrimônios para o mesmo mês.
test('computeNetWorthProjection: a recomposição do cliente reproduz o servidor', () => {
  const data = makeData({
    fcMonths: [202608, 202609, 202610],
    incFcHybrid:    { 202608: 500000, 202609: 400000, 202610: 600000 },
    totExpFcHybrid: { 202608: 300000, 202609: 450000, 202610: 200000 },
    investSavCats: [{ id: 'res1', cat: '🐷 Reserva', grp: '🔄 Xfers' }],
    catData: { res1: { fc: { 202608: 100000, 202609: 100000, 202610: 100000 } } },
  });
  const cfg = { savingsCategoryName: '🐷 Reserva' };
  const shaped = shapeForecastForWeb(data, cfg, -20000);
  const r = computeNetWorthProjection(shaped, data, _NW_OFF);

  const ids = new Set(r.parts.aporteCatIds);
  const aporteAt = (i) => shaped.buckets.reduce((s, b) => s + b.groups.reduce((gs, g) =>
    gs + g.cats.reduce((cs, c) => cs + (ids.has(c.id) ? c.values[i] : 0), 0), 0), 0);

  let acc = 0;
  const refeita = [r.parts.anchorCash + r.parts.anchorOffBudget];
  shaped.cumulative.forEach((caixa, i) => {
    acc += aporteAt(i);
    refeita.push(caixa + r.parts.anchorOffBudget + r.parts.drift * (i + 1) + acc);
  });
  assert.deepEqual(refeita, r.serie);
});

// daemon/pagedata.js zera `kpis.saldoBase` quando a leitura de saldo falha.
// Sem âncora de caixa não há patrimônio — e um número plausível e errado é pior
// que card ausente, porque ninguém o audita.
test('computeNetWorthProjection: saldoBase nulo devolve null, não trata como zero', () => {
  const data = makeData({ fcMonths: [202608], incFcHybrid: { 202608: 500000 } });
  const shaped = shapeForecastForWeb(data, null, 50000);
  shaped.kpis.saldoBase = null;
  assert.equal(computeNetWorthProjection(shaped, data, _NW_OFF), null);
});

test('computeNetWorthProjection: sem meses de forecast devolve null', () => {
  const shaped = shapeForecastForWeb(makeData({ fcMonths: [] }), null, 0);
  assert.equal(computeNetWorthProjection(shaped, makeData(), _NW_OFF), null);
});

// Orçamento sem imóvel, empréstimo ou investimento: patrimônio É o caixa. O
// card continua válido, e esconder a única leitura de longo prazo da página
// porque o usuário não tem casa própria seria perder informação real.
test('computeNetWorthProjection: sem conta off-budget o patrimônio é o próprio caixa', () => {
  const data = makeData({
    fcMonths: [202608],
    incFcHybrid:    { 202608: 500000 },
    totExpFcHybrid: { 202608: 300000 },
  });
  const shaped = shapeForecastForWeb(data, null, 50000);
  const r = computeNetWorthProjection(shaped, data, { anchor: 0, drift: 0 });
  assert.deepEqual(r.serie, [50000, 250000]);
});


// ── Cadência: sazonalidade e vínculo com agendamento ─────────────────────────

const cfg = require('../config/config.js');

// Roda `fn` com pares de FORECAST_CADENCE_FOLLOWS ativos. _compute lê o config
// em tempo de chamada, então dá para exercitar o caminho real sem recarregar
// o módulo.
function comCadencia(pares, fn) {
  const antes = cfg.actualBudget.cadenceFollows;
  cfg.actualBudget.cadenceFollows = pares;
  try { return fn(); } finally { cfg.actualBudget.cadenceFollows = antes; }
}

// Histórico da fixture é Dez/25–Nov/26 e o forecast Dez/26–Nov/27: alinhados
// 1:1 com um ano de diferença, que é o que a sazonalidade explora.
function comViagem(db, meses) {
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
    .run('c-via', 'Viagem', 'g-casa');
  const ins = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
  Object.entries(meses).forEach(([ym, v]) => ins.run(`via-${ym}`, -v, Number(ym) * 100 + 10, 'c-via', 'a1'));
}

function agendaFerias(db, nome, nextDate, yearly = true) {
  const d = yearly
    ? JSON.stringify({ start: '2026-01-01', interval: 1, frequency: 'yearly', endMode: 'never' })
    : null;
  db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
    .run(nome, d, 500000, nextDate, null);
}

test('cadência sazonal: esporádica repete os meses do ano anterior', () => {
  const db = makeForecastDb();
  try {
    // 2 viagens em 12 meses → esporádica. Jan/26 e Mai/26.
    comViagem(db, { 202601: 300000, 202605: 500000 });
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const fc = data.catData['c-via'].fc;

    assert.equal(fc[202701], 300000, 'Jan/27 herda Jan/26');
    assert.equal(fc[202705], 500000, 'Mai/27 herda Mai/26');
    assert.equal(fc[202702], 0, 'mês sem viagem no ano anterior fica zerado');
    const total = data.fcMonths.reduce((s, mo) => s + (fc[mo] || 0), 0);
    assert.equal(total, 800000, 'total anual preservado por construção');
  } finally { db.close(); }
});

test('cadência sazonal: menos de 12 meses de histórico cai para run rate plano', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000, 202605: 500000 });
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 6, horizonMonths: 12 }, db);
    const fc = data.catData['c-via'].fc;
    const vals = data.fcMonths.map(mo => fc[mo] || 0);

    assert.equal(new Set(vals).size, 1, 'sem 12 meses não há sazonalidade — série plana');
  } finally { db.close(); }
});

test('cadência ligada: total anual concentra no mês do agendamento', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000, 202605: 500000 });
    agendaFerias(db, 'Férias - 1a. parte', 20270712);
    const data = comCadencia([{ category: 'Viagem', schedule: 'Férias' }],
      () => fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db));
    const fc = data.catData['c-via'].fc;

    assert.equal(fc[202707], 800000, 'todo o total anual no mês da férias');
    assert.equal(fc[202701], 0, 'o mês sazonal esvazia — o agendamento tem precedência');
    assert.equal(data.fcMonths.reduce((s, mo) => s + (fc[mo] || 0), 0), 800000);
  } finally { db.close(); }
});

test('cadência ligada: duas ocorrências dividem o total anual', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000, 202605: 500000 });
    agendaFerias(db, 'Férias - 1a. parte', 20270312);
    agendaFerias(db, 'Férias - 2a. parte', 20270712);
    const data = comCadencia([{ category: 'Viagem', schedule: 'Férias' }],
      () => fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db));
    const fc = data.catData['c-via'].fc;

    assert.equal(fc[202703], 400000);
    assert.equal(fc[202707], 400000);
    assert.equal(data.fcMonths.reduce((s, mo) => s + (fc[mo] || 0), 0), 800000);
  } finally { db.close(); }
});

test('cadência ligada: sem agendamento correspondente, mantém a sazonalidade', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000, 202605: 500000 });
    agendaFerias(db, 'Seguro do carro', 20270712); // nome não casa com "Férias"
    const data = comCadencia([{ category: 'Viagem', schedule: 'Férias' }],
      () => fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db));
    const fc = data.catData['c-via'].fc;

    assert.equal(fc[202701], 300000, 'volta a repetir o ano anterior');
    assert.equal(fc[202707], 0);
  } finally { db.close(); }
});

test('cadência ligada: categoria fora da config não é afetada', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000, 202605: 500000 });
    agendaFerias(db, 'Férias', 20270712);
    const data = comCadencia([{ category: 'Outra Coisa', schedule: 'Férias' }],
      () => fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db));

    assert.equal(data.catData['c-via'].fc[202701], 300000);
  } finally { db.close(); }
});

test('cadência ligada: horizonte curto não infla a fatia da ocorrência', () => {
  const db = makeForecastDb();
  try {
    // 2 férias no ano (Mar e Jul), mas o horizonte só alcança a de março.
    // A fatia continua sendo 1/2 do ano, não o total inteiro.
    comViagem(db, { 202601: 300000, 202605: 500000 });
    agendaFerias(db, 'Férias - 1a. parte', 20270312);
    agendaFerias(db, 'Férias - 2a. parte', 20270712);
    const data = comCadencia([{ category: 'Viagem', schedule: 'Férias' }],
      () => fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 5 }, db));
    const fc = data.catData['c-via'].fc;

    assert.ok(data.fcMonths.includes(202703), 'março está na janela curta');
    assert.ok(!data.fcMonths.includes(202707), 'julho não');
    assert.equal(fc[202703], 400000, 'metade do ano, não o total');
  } finally { db.close(); }
});

// ── Orçado preenche o vazio da estimativa ────────────────────────────────────

function orcar(db, catId, meses) {
  const ins = db.prepare(`INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)`);
  Object.entries(meses).forEach(([ym, v]) => ins.run(`b-${catId}-${ym}`, catId, Number(ym), v));
}

test('fetchBudgetForecastData: linha orçada de categoria desconhecida ainda cobre o mês', () => {
  // Quebra protegida: registrar o mês depois do filtro de catById apaga a
  // evidência de que o Actual contém um plano mensal naquele período.
  const db = makeForecastDb();
  try {
    orcar(db, 'c-via', { 202612: 10000 });
    orcar(db, 'categoria-removida', { 202701: 12345 });
    const data = fetchBudgetForecastData(
      { endMonth: '2026-11', nMonths: 12, horizonMonths: 3 }, db);
    const shaped = shapeForecastForWeb(data);
    const jan = data.fcMonths.indexOf(202701);

    assert.ok(jan >= 0, 'fixture inclui Jan/27 na janela');
    assert.equal(data.budgetedMoSet.has(202701), true);
    assert.deepEqual(data.divMonths, [202612, 202701],
      'comparativo usa a mesma cobertura bruta, sem perder Jan/27 no filtro de categoria');
    assert.equal(shaped.budgetCoverage[jan], true);
    assert.equal(shaped.months[jan].receitaOrcada, 0,
      'mês coberto sem receita conhecida é zero, não lacuna');
  } finally { db.close(); }
});

test('orçado preenche mês em que a estimativa é zero', () => {
  const db = makeForecastDb();
  try {
    // Uma viagem só, em Jan/26 → sazonal projeta Jan/27 e zera o resto.
    comViagem(db, { 202601: 300000 });
    orcar(db, 'c-via', { 202702: 150000 });
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const fc = data.catData['c-via'].fc;

    assert.equal(fc[202702], 150000, 'mês vazio recebe o plano do usuário');
    assert.equal(fc[202701], 300000, 'mês com histórico segue o histórico');
  } finally { db.close(); }
});

test('orçado NÃO substitui a estimativa onde há histórico', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000 });
    orcar(db, 'c-via', { 202701: 50000 }); // orça bem menos do que gastou
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);

    assert.equal(data.catData['c-via'].fc[202701], 300000,
      'esconder estouro é o oposto do que a página serve');
  } finally { db.close(); }
});

test('orçado zero não sobrescreve nada — é "não orcei", não "planejei zero"', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000 });
    orcar(db, 'c-via', { 202701: 0, 202702: 0 });
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const fc = data.catData['c-via'].fc;

    assert.equal(fc[202701], 300000);
    assert.equal(fc[202702], 0);
  } finally { db.close(); }
});

test('categoria com cadência ligada ignora o orçado nos meses vazios', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000, 202605: 500000 });
    agendaFerias(db, 'Férias', 20270712);
    orcar(db, 'c-via', { 202702: 900000 });
    const data = comCadencia([{ category: 'Viagem', schedule: 'Férias' }],
      () => fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db));
    const fc = data.catData['c-via'].fc;

    assert.equal(fc[202702], 0, 'o vínculo é declaração explícita de quando o gasto acontece');
    assert.equal(fc[202707], 800000);
  } finally { db.close(); }
});

test('orçado do mês corrente entra prorateado pelos dias restantes', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-16T12:00:00-03:00') });
  const db = makeForecastDb();
  try {
    // Dez/26 é o mês corrente e a categoria não tem histórico nenhum em dezembro.
    comViagem(db, { 202601: 300000 });
    orcar(db, 'c-via', { 202612: 310000 });
    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db);
    const cd = data.catData['c-via'];

    assert.equal(cd.curMoRealized, 0, 'nada realizado em dezembro');
    // 16 dias restantes de 31 → 310000 * 16/31 = 160000
    assert.equal(cd.curMoPending, 160000, 'plano do mês corrente entra proporcional ao que falta');
  } finally { db.close(); }
});

test('Envelope: alocação em reflect_budgets não vira forecast comportamental', () => {
  const db = makeForecastDb();
  try {
    comViagem(db, { 202601: 300000 });
    orcar(db, 'c-via', { 202702: 900000 });
    const data = fetchBudgetForecastData({
      endMonth: '2026-11', nMonths: 12, horizonMonths: 12, budgetMode: 'envelope',
    }, db);

    assert.equal(data.budgetMode, 'envelope');
    assert.deepEqual(data.planByCategory, {}, 'Envelope não deve carregar reflect_budgets como plano');
    assert.deepEqual(data.inactiveTrackingPlan, {
      preserved: true,
      firstMonth: '2026-12',
      lastMonth: '2027-02',
      months: 2,
      rows: 3,
      reason: 'tracking_plan_inactive_in_envelope',
    });
    assert.equal(data.catData['c-via'].fc[202702], 0,
      'sinking fund/alocação não pode preencher mês sem evidência histórica');
    assert.equal(data.catData['c-via'].fcFonte[202702], 'zero');
  } finally { db.close(); }
});

test('Envelope: categoria nova com agenda entra pelo evento, sem alocação', () => {
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-new', 'Curso', 'g-casa');
    addSchedule(db, {
      id: 's-new', name: 'Curso', amount: -70000, nextDate: 20270205,
      category: 'c-new',
    });
    const data = fetchBudgetForecastData({
      endMonth: '2026-11', nMonths: 12, horizonMonths: 12, budgetMode: 'envelope',
    }, db);
    const cd = data.catData['c-new'];

    assert.ok(cd, 'categoria da agenda deve aparecer no universo');
    assert.equal(cd.isDriven, true);
    assert.equal(cd.fc[202702], 70000);
    assert.equal(cd.fc[202703], 70000);
    assert.equal(cd.fcFonte[202702], 'agenda');
  } finally { db.close(); }
});


// ── Receita esporádica: só agendamento ou orçado ─────────────────────────────
// O run rate e a sazonalidade são conservadores para DESPESA esporádica (gasto
// que pode voltar) e otimistas para RECEITA esporádica (entrada que depende de um
// evento). Receita fora do regime regular só entra na projeção agendada ou orçada.

function comReceitaEsporadica(db, meses) {
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
    .run('c-dep', 'Depósito', 'g-inc');
  const ins = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
  Object.entries(meses).forEach(([ym, v]) => ins.run(`dep-${ym}`, v, Number(ym) * 100 + 10, 'c-dep', 'a1'));
}

const totalFc = (data, catId) => data.fcMonths.reduce((s, mo) => s + (data.catData[catId].fc[mo] || 0), 0);

test('receita esporádica: uma entrada no histórico não vira receita projetada', () => {
  const db = makeForecastDb();
  try {
    comReceitaEsporadica(db, { 202603: 550000 });
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(totalFc(data, 'c-dep'), 0, 'nenhum mês projeta a entrada incerta');
    assert.equal(data.catData['c-dep'].fcFonte[202701], 'zero');
  } finally { db.close(); }
});

test('receita esporádica: 12 meses de histórico não repetem o ano anterior', () => {
  const db = makeForecastDb();
  try {
    comReceitaEsporadica(db, { 202601: 300000, 202605: 500000 });
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const fc = data.catData['c-dep'].fc;
    assert.equal(fc[202701], 0, 'Jan/27 não herda Jan/26');
    assert.equal(fc[202705], 0, 'Mai/27 não herda Mai/26');
    assert.equal(totalFc(data, 'c-dep'), 0);
  } finally { db.close(); }
});

test('receita esporádica: o orçado do mês (Tracking) entra', () => {
  const db = makeForecastDb();
  try {
    comReceitaEsporadica(db, { 202603: 550000 });
    db.prepare(`INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)`)
      .run('b-dep', 'c-dep', 202703, 200000);
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-dep'];
    assert.equal(cd.fc[202703], 200000, 'o plano do usuário é a única fonte');
    assert.equal(cd.fcFonte[202703], 'orcado');
    assert.equal(totalFc(data, 'c-dep'), 200000, 'mês sem orçado fica zerado');
  } finally { db.close(); }
});

test('receita esporádica: Envelope também não projeta pela média', () => {
  const db = makeForecastDb();
  try {
    comReceitaEsporadica(db, { 202603: 550000 });
    const data = fetchBudgetForecastData({
      endMonth: '2026-11', nMonths: 12, horizonMonths: 12,
      budgetMode: 'envelope', budgetContextByMonth: new Map(),
    }, db);
    assert.equal(totalFc(data, 'c-dep'), 0);
  } finally { db.close(); }
});

test('receita esporádica: mês corrente soma o realizado e não estima o pendente', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    // 6 meses de histórico (Jun–Nov/26): sem sazonalidade, o run rate daria R$ 1.000/mês.
    comReceitaEsporadica(db, { 202606: 600000, 202612: 100000 });
    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 6 }, db);
    assert.equal(data.fcMonths[0], 202612);
    const cd = data.catData['c-dep'];
    assert.equal(cd.curMoRealized, 100000, 'o que já entrou continua');
    assert.equal(cd.curMoPending, 0, 'o resto do mês não ganha fatia da média');
    assert.equal(cd.fc[202612], 100000);
  } finally { db.close(); }
});

test('receita regular sem agendamento continua na mediana', () => {
  const db = makeForecastDb();
  try {
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db);
    const cd = data.catData['c-sal'];
    assert.equal(cd.fc[202701], 500000);
    assert.equal(cd.fcFonte[202701], 'mediana');
  } finally { db.close(); }
});

test('receita esporádica com cadência ligada segue o agendamento', () => {
  const db = makeForecastDb();
  try {
    comReceitaEsporadica(db, { 202601: 300000, 202605: 500000 });
    agendaFerias(db, 'Bônus anual', 20270712);
    const data = comCadencia([{ category: 'Depósito', schedule: 'Bônus' }],
      () => fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 12 }, db));
    const fc = data.catData['c-dep'].fc;
    assert.equal(fc[202707], 800000, 'a declaração explícita do usuário continua valendo');
    assert.equal(totalFc(data, 'c-dep'), 800000);
  } finally { db.close(); }
});

// Resíduo dos essenciais para a folga até o salário (T3). Aluguel/Casa tem
// mediana de R$ 1.000; em 15/12 restam 17 de 31 dias ⇒ estimativa pendente
// R$ 548,39. O resíduo é o que ela espera ALÉM do que já é fato.
const { essentialResidual } = require('../actual/forecast.js');
const FIXOS_CASA = { fixedCategories: ['Casa'], guiltFreeCategories: [] };
const residuo = (db, until, cfg = FIXOS_CASA) => essentialResidual(
  fetchBudgetForecastData({ horizonMonths: 3, nMonths: 12 }, db), cfg, { asOf: '2026-12-15', until });

test('essenciais: sem fato conhecido, o resíduo é a estimativa pendente, prorateada pelo horizonte', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    assert.deepEqual(residuo(db, '2026-12-31'), { amount: 54839, categories: 1 });
    // 8 dos 17 dias que restam: 548,39 × 8/17 = 258,07.
    assert.equal(residuo(db, '2026-12-22').amount, 25807);
    // Atravessa o mês: dezembro inteiro + 10/31 da estimativa cheia de janeiro (1.000).
    assert.equal(residuo(db, '2027-01-10').amount, Math.round(54839 + 100000 * 10 / 31));
    assert.deepEqual(residuo(db, '2026-12-31', { fixedCategories: [], guiltFreeCategories: ['Casa'] }),
      { amount: 0, categories: 0 }, 'só categoria de Fixos é essencial');
  } finally { db.close(); }
});

test('essenciais: o dia do salário não entra no resíduo — o corte é a véspera', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    // 7 dos 17 dias restantes (15 a 21/12): 548,39 × 7/17 = 225,81.
    assert.equal(residuo(db, '2026-12-21').amount, 22581);
    // O dia do salário (22/12) dobraria o dia: 8/17 = 258,07.
    assert.equal(residuo(db, '2026-12-22').amount, 25807);
  } finally { db.close(); }
});

test('essenciais: o fato conhecido abate a estimativa uma vez — nunca soma a ela', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    // R$ 200 já lançados para o dia 20: dos R$ 548,39 esperados sobram R$ 348,39.
    addFutureTransaction(db, { id: 'known-200', amount: -20000, date: 20261220 });
    assert.equal(residuo(db, '2026-12-31').amount, 34839);
    // O fato passa da estimativa: nada a reservar além dele.
    addFutureTransaction(db, { id: 'known-700', amount: -70000, date: 20261222 });
    assert.deepEqual(residuo(db, '2026-12-31'), { amount: 0, categories: 0 });
  } finally { db.close(); }
});

test('essenciais: categoria regida pela agenda não tem resíduo — o agendado já é compromisso', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('Aluguel', JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' }), -100000, 20261220,
        JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]));
    assert.deepEqual(residuo(db, '2027-01-10'), { amount: 0, categories: 0 });
  } finally { db.close(); }
});

// ─── classificação única: roteamento dos eventos conhecidos ──────────────────

test('_routeKnownEvents: aporte em categoria oculta não vira transferência', () => {
  const { _routeKnownEvents } = require('../actual/forecast.js');
  const unallocated = { id: '__forecast_unallocated__', is_income: 0 };
  const evento = (over) => ({ date: '2026-12-10', amount: -30000, kind: 'future-transaction',
    transfer: true, catId: '__forecast_unallocated__', ...over });
  const { transferencias, knownAmt } = _routeKnownEvents({
    knownEvents: [
      evento({ id: 'aporte-oculto', classe: 'aporte' }),
      evento({ id: 'emprestimo', amount: 500000, classe: 'transferencia' }),
      evento({ id: 'despesa-oculta', transfer: false, classe: 'despesa' }),
    ],
    schedRows: [], catById: { [unallocated.id]: unallocated }, aporteCatIds: new Set(['c-inv']),
    fcEnd: new Date(2027, 0, 1), fcSet: new Set([202612]), isLiveWindow: true,
  });
  assert.equal(transferencias[202612], 500000, 'só a transferência vai para a linha própria');
  assert.equal(knownAmt['__forecast_unallocated__'][202612], 30000 + 30000,
    'aporte oculto e despesa oculta ficam no ajuste de caixa sem categoria');
});

test('shapeForecastForWeb: publica aporteCatIds no payload', () => {
  const data = makeData({
    fcMonths: [202608],
    investSavCats: [{ id: 'inv1', cat: '📈 Investimentos', grp: '🔄 Xfers' }],
    catData: { inv1: { fc: { 202608: 30000 } } },
  });
  const shaped = shapeForecastForWeb(data, { investmentCategoryName: '📈 Investimentos' }, 0);
  assert.deepEqual(shaped.aporteCatIds, ['inv1']);
});

// ─── conciliação do realizado: abertura, aportes e categorias fora do catálogo ──
// Cada fato tem UMA classificação (abertura, aporte, transferência, receita ou
// despesa), independente da visibilidade da categoria. Resultado é receita −
// despesa operacional; Δcaixa = resultado − aportes + transferências. A abertura
// é ajuste patrimonial: entra no caixa, nunca no resultado.

/** Resumo do mês já classificado, a partir do payload cru (não do shape de tela).
 * @param {any} data @param {number} ym */
function resumoClassificado(data, ym) {
  const receita = (data.incFcHybrid || {})[ym] || 0;
  const despesa = (data.totExpFcHybrid || {})[ym] || 0;
  const aportes = (data.investSavCats || []).reduce(
    (sum, c) => sum + (((data.catData[c.id] || {}).fc || {})[ym] || 0), 0);
  const transferencias = (data.transferencias || {})[ym] || 0;
  return {
    receita, despesa, aportes, transferencias,
    resultado: receita - despesa,
    deltaCaixa: receita - despesa - aportes + transferencias,
  };
}

/** Caixa medido no mês, mesmo perímetro de `_realizedTransfers`.
 * @param {any} db @param {number} from @param {number} to */
function caixaMedido(db, from, to) {
  return db.prepare(`
    SELECT COALESCE(SUM(t.amount), 0) AS v
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
      AND t.date >= ? AND t.date < ?
  `).get(from, to).v;
}

/** Base de dez/2026: resumo classificado e caixa medido do mês. @param {any} db */
function snapshotClassificado(db) {
  const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
  return {
    data,
    resumo: resumoClassificado(data, 202612),
    caixa: caixaMedido(db, 20261201, 20261216),
  };
}

test('fetchBudgetForecastData: abertura sem categoria não altera o resultado e fica no caixa', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const base = snapshotClassificado(db);
    // Abertura de conta: +100,00 sem categoria — hoje `fetchFlowRows` a trata
    // como despesa porque o grupo é nulo. É posição inicial, não fluxo.
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, starting_balance_flag)
      VALUES (?, ?, ?, ?, ?, 1)`).run('abre', 10000, 20261205, null, 'a1');
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(resumo.receita, base.resumo.receita, 'abertura não vira receita');
    assert.equal(resumo.despesa, base.resumo.despesa, 'abertura não vira despesa');
    assert.equal(resumo.resultado, base.resumo.resultado, 'abertura não altera o resultado');
    assert.equal(resumo.transferencias, base.resumo.transferencias,
      'abertura não é transferência');
    assert.equal(data.aberturaNoMes, 10000, 'a abertura vai para a base de caixa');
    assert.equal(data.catData['__forecast_unallocated__'], undefined,
      'abertura sem categoria não cria despesa sintética');
    assert.equal(resumo.deltaCaixa - base.resumo.deltaCaixa,
      caixaMedido(db, 20261201, 20261216) - base.caixa - 10000,
      'base mais Δcaixa acompanham o caixa medido');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: receita e despesa ocultas (e sem categoria) entram no resultado, não em Transferências', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const base = snapshotClassificado(db);
    db.prepare(`INSERT INTO categories (id, name, cat_group, hidden) VALUES (?, ?, ?, ?)`)
      .run('c-rec-oculta', 'Receita oculta', 'g-inc', 1);
    db.prepare(`INSERT INTO categories (id, name, cat_group, hidden) VALUES (?, ?, ?, ?)`)
      .run('c-desp-oculta', 'Despesa oculta', 'g-casa', 1);
    const ins = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
    ins.run('rec-oculta', 10000, 20261205, 'c-rec-oculta', 'a1');
    ins.run('desp-oculta', -4000, 20261206, 'c-desp-oculta', 'a1');
    ins.run('sem-categoria', -2000, 20261207, null, 'a1');
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(resumo.receita, base.resumo.receita + 10000,
      'receita oculta entra na receita, com sinal positivo');
    assert.equal(resumo.despesa, base.resumo.despesa + 4000 + 2000,
      'despesa oculta e sem categoria entram na despesa operacional');
    assert.equal(resumo.resultado, base.resumo.resultado + 4000,
      'resultado = receita − despesa operacional');
    assert.equal(resumo.transferencias, base.resumo.transferencias,
      'nada disso vira Transferências');
    assert.equal(resumo.deltaCaixa - base.resumo.deltaCaixa,
      caixaMedido(db, 20261201, 20261216) - base.caixa,
      'Δcaixa acompanha o caixa medido');

    const despesaSintetica = data.catData['__forecast_unallocated__'];
    assert.equal(despesaSintetica?.fc[202612], 4000 + 2000,
      'despesa oculta e sem categoria num único sintético de despesa');
    const receitaSintetica = data.incCats.find(c => c.id === '__forecast_unallocated_income__');
    assert.ok(receitaSintetica, 'a receita oculta tem sintético próprio, fora da despesa');
    assert.equal(data.catData[receitaSintetica.id].fc[202612], 10000,
      'receita oculta não é abatida pela despesa oculta');
    assert.equal(data.catData['c-desp-oculta'], undefined,
      'categoria oculta continua fora do catálogo visível');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: ajuste realizado de janeiro não vira gasto recorrente', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 0, 15) });
  const db = makeForecastDb();
  try {
    // Sem horizonMonths a janela é o YTD: janeiro é o único mês de histórico, e
    // o gasto oculto de 05/01 entra no "Sem categoria" sintético como ajuste
    // realizado. Ele não pode virar base de projeção dos meses seguintes.
    const baseData = fetchBudgetForecastData({}, db);
    const baseResumo = resumoClassificado(baseData, 202701);
    const baseCaixa = caixaMedido(db, 20270101, 20270116);
    db.prepare(`INSERT INTO categories (id, name, cat_group, hidden) VALUES (?, ?, ?, ?)`)
      .run('c-oculta', 'Despesa oculta', 'g-casa', 1);
    const ins = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct)
      VALUES (?, ?, ?, ?, ?)`);
    ins.run('oculta-jan', -10000, 20270105, 'c-oculta', 'a1');

    const data = fetchBudgetForecastData({}, db);
    const sintetica = data.catData['__forecast_unallocated__'];
    assert.ok(sintetica, 'o gasto oculto de janeiro cria o sintético');
    assert.deepEqual(sintetica.histVals, [10000], 'o realizado de janeiro fica preservado');
    assert.equal(sintetica.fc[202701], 10000,
      'janeiro conserva só o realizado, sem prorratear um gasto projetado');
    for (const mo of data.fcMonths.slice(1)) {
      assert.equal(sintetica.fc[mo], 0, `${mo} sem evento conhecido não projeta o ajuste`);
    }

    const resumo = resumoClassificado(data, 202701);
    assert.equal(resumo.despesa, baseResumo.despesa + 10000,
      'o gasto realizado entra na despesa de janeiro');
    assert.equal(resumo.resultado, baseResumo.resultado - 10000,
      'resultado = receita − despesa realizada');
    assert.equal(resumo.deltaCaixa - baseResumo.deltaCaixa,
      caixaMedido(db, 20270101, 20270116) - baseCaixa,
      'Δcaixa acompanha o caixa medido, sem despesa futura inventada');

    // Evento explicitamente conhecido continua valendo: a correção tira só a
    // recorrência estimada, não o lançamento futuro que já está no razão.
    ins.run('oculta-mar', -2000, 20270310, 'c-oculta', 'a1');
    const comEvento = fetchBudgetForecastData({}, db).catData['__forecast_unallocated__'];
    assert.equal(comEvento.fc[202702], 0, 'fevereiro segue sem estimativa');
    assert.equal(comEvento.fc[202703], 2000, 'o evento conhecido de março é preservado');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: conta fechada não cria despesa nem transferência fictícias', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const base = snapshotClassificado(db);
    // Despesa de 100,00 numa conta fechada: fora do perímetro do forecast, não
    // pode virar "Sem categoria" nem um crédito igual em Transferências.
    db.prepare(`INSERT INTO accounts (id, name, closed) VALUES (?, ?, 1)`)
      .run('a-old', 'Conta antiga');
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct)
      VALUES (?, ?, ?, ?, ?)`).run('old-exp', -10000, 20261205, 'c-alu', 'a-old');

    const { data, resumo } = snapshotClassificado(db);
    assert.equal(resumo.despesa, base.resumo.despesa,
      'conta fechada não gera despesa operacional');
    assert.equal(resumo.transferencias, base.resumo.transferencias,
      'conta fechada não gera transferência de entrada fictícia');
    assert.equal(data.catData['__forecast_unallocated__'], undefined,
      'conta fechada não cria o balde "Sem categoria"');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: receita oculta lançada hoje vai para o sintético de receita', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const base = snapshotClassificado(db);
    // Hoje (15/12) entra pela timeline, não pelo ajuste até ontem. Categoria
    // oculta continua sendo receita, e não despesa negativa no balde único.
    db.prepare(`INSERT INTO categories (id, name, cat_group, hidden) VALUES (?, ?, ?, ?)`)
      .run('c-rec-oculta', 'Receita oculta', 'g-inc', 1);
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`)
      .run('rec-oculta', 10000, 20261215, 'c-rec-oculta', 'a1');
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(resumo.receita, base.resumo.receita + 10000,
      'receita oculta de hoje sobe a receita');
    assert.equal(resumo.despesa, base.resumo.despesa,
      'receita oculta de hoje não vira despesa negativa');
    const receitaSintetica = data.incCats.find(c => c.id === '__forecast_unallocated_income__');
    assert.ok(receitaSintetica, 'o sintético de receita existe para o evento de hoje');
    assert.equal(data.catData[receitaSintetica.id].fc[202612], 10000);
    assert.equal(resumo.transferencias, base.resumo.transferencias);
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: grupo visível "Sem categoria" não é duplicado pelo ajuste', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const base = snapshotClassificado(db);
    db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, 0, 5)`)
      .run('g-semcat', 'Sem categoria');
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c-visivel', 'Avulsos', 'g-semcat');
    db.prepare(`INSERT INTO categories (id, name, cat_group, hidden) VALUES (?, ?, ?, ?)`)
      .run('c-desp-oculta', 'Despesa oculta', 'g-casa', 1);
    const ins = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
    ins.run('avulso', -7000, 20261205, 'c-visivel', 'a1');
    ins.run('oculta', -4000, 20261206, 'c-desp-oculta', 'a1');
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(data.expGrps.filter(g => g.grp === 'Sem categoria').length, 1,
      'o grupo sintético aparece uma vez só quando o nome já existe');
    assert.equal(resumo.despesa, base.resumo.despesa + 7000 + 4000,
      'cada despesa entra uma única vez no resultado');
  } finally {
    db.close();
  }
});

/** Categoria de aporte configurada num grupo COMUM de despesas (fora do Xfers).
 * @param {any} db @param {{account?: boolean}} [opts] */
function addAporteForaDoXfers(db, { account = false } = {}) {
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
    .run('c-inv', 'Investimentos', 'g-casa');
  if (account) {
    db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
      .run('inv001', 'Investimentos', 1);
  }
}

test('fetchBudgetForecastData: aporte fora do Xfers sem conta fica no pilar e fora do resultado', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addAporteForaDoXfers(db);
    const base = snapshotClassificado(db);
    // Débito sem vínculo de transferência: está em fetchFlowRows (canônico) e
    // no histórico da categoria (fallback). A reconciliação tem que ser
    // simétrica, senão ele volta como despesa em "Sem categoria".
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, transferred_id)
      VALUES (?, ?, ?, ?, ?, ?)`).run('inv-debito', -10000, 20261210, 'c-inv', 'a1', null);
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(data.expCats.some(c => c.id === 'c-inv'), false,
      'categoria de aporte configurada não é despesa operacional, mesmo fora do Xfers');
    assert.ok(data.investSavCats.some(c => c.id === 'c-inv'),
      'categoria de aporte fora do Xfers entra no pilar');
    assert.equal(data.catData['c-inv'].curMoRealized, 10000,
      'o fallback do histórico preserva o débito sem vínculo');
    assert.equal(data.catData['__forecast_unallocated__'], undefined,
      'o aporte não é duplicado em "Sem categoria"');
    assert.equal(resumo.despesa, base.resumo.despesa, 'aporte fica fora da despesa');
    assert.equal(resumo.resultado, base.resumo.resultado, 'aporte fica fora do resultado');
    assert.equal(resumo.aportes, base.resumo.aportes + 10000, 'o débito sai no pilar de aporte');
    assert.equal(resumo.transferencias, base.resumo.transferencias,
      'débito sem vínculo na categoria de aporte não vira transferência');
    assert.equal(resumo.deltaCaixa - base.resumo.deltaCaixa,
      caixaMedido(db, 20261201, 20261216) - base.caixa,
      'o caixa desconta o aporte uma única vez');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: resgate fora do Xfers sem conta sobe o caixa uma única vez', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addAporteForaDoXfers(db);
    const base = snapshotClassificado(db);
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, transferred_id)
      VALUES (?, ?, ?, ?, ?, ?)`).run('inv-resgate', 10000, 20261210, 'c-inv', 'a1', null);
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(data.catData['c-inv'].curMoRealized, -10000,
      'o resgate sem vínculo entra no fallback com o sinal oposto');
    assert.equal(data.catData['__forecast_unallocated__'], undefined,
      'o resgate não é duplicado em "Sem categoria"');
    assert.equal(resumo.resultado, base.resumo.resultado, 'resgate fica fora do resultado');
    assert.equal(resumo.aportes, base.resumo.aportes - 10000, 'o resgate abate o pilar de aporte');
    assert.equal(resumo.deltaCaixa - base.resumo.deltaCaixa,
      caixaMedido(db, 20261201, 20261216) - base.caixa,
      'o caixa sobe o resgate uma única vez');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: conta de aporte disponível não descarta o lançamento sem vínculo', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addAporteForaDoXfers(db, { account: true });
    const base = snapshotClassificado(db);
    // Conta existe, mas o débito não tem vínculo: o ledger responde disponível
    // e vazio. O histórico da categoria não pode ser apagado — sem ele o valor
    // sumiria do caixa e do pilar ao mesmo tempo.
    db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, transferred_id)
      VALUES (?, ?, ?, ?, ?, ?)`).run('inv-debito', -10000, 20261210, 'c-inv', 'a1', null);
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(data.catData['c-inv'].curMoRealized, 10000,
      'o lançamento sem vínculo sobrevive ao ledger disponível');
    assert.equal(resumo.aportes, base.resumo.aportes + 10000, 'o débito sai no pilar de aporte');
    assert.equal(resumo.resultado, base.resumo.resultado, 'aporte fica fora do resultado');
    assert.equal(resumo.deltaCaixa - base.resumo.deltaCaixa,
      caixaMedido(db, 20261201, 20261216) - base.caixa,
      'o caixa desconta o débito uma única vez');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: aporte e resgate vinculados não reduzem o caixa duas vezes', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    // Aporte de 400,02 em 05/12 e resgate de 100,00 em 10/12: já estão no
    // realizado da categoria (ledger da conta de Reserva). O resgate de 50,00
    // hoje ainda não entrou no ledger.
    addLinkedReservaAportes(db, [
      ['res-aporte', 20261205, 40002],
      ['res-resgate', 20261210, -10000],
      ['res-hoje', 20261215, -5000],
    ]);
    // Empréstimo recebido e amortização vinculados a conta fora do orçamento:
    // movem o caixa sem pilar e continuam na linha Transferências.
    db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
      .run('a-loan', 'Empréstimo', 1);
    const ins = db.prepare(`INSERT INTO transactions
      (id, amount, date, category, acct, transferred_id) VALUES (?, ?, ?, ?, ?, ?)`);
    ins.run('loan-in', 20000, 20261212, null, 'a1', 'loan-in-peer');
    ins.run('loan-in-peer', -20000, 20261212, null, 'a-loan', 'loan-in');
    ins.run('loan-amort', -5000, 20261213, null, 'a1', 'loan-amort-peer');
    ins.run('loan-amort-peer', 5000, 20261213, null, 'a-loan', 'loan-amort');

    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);
    assert.equal(data.catData['c-res'].curMoRealized, 30002,
      'aporte menos resgate antes de hoje é o realizado do mês');
    assert.equal(data.transferencias[202612], 15000,
      'resíduo = empréstimo 200 − amortização 50; aporte, resgate antigo e de hoje ficam no pilar');
  } finally {
    db.close();
  }
});

// ─── classificação única no ajuste e no resíduo de transferências ──────────────
// A linha Transferências fica com o que move o caixa sem ser receita, despesa
// nem aporte. Abertura é patrimonial: entra no caixa, nunca no resultado.

test('_realizedTransfers e _realizedUnallocatedAdjustment: abertura não é despesa nem receita', () => {
  const { _realizedTransfers, _realizedUnallocatedAdjustment } = require('../actual/forecast.js');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT,
      starting_balance_flag INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
  `);
  try {
    db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)')
      .run('g-casa', 'Casa', 0);
    db.prepare('INSERT INTO category_groups (id, name) VALUES (?,?)').run('g-xfer', '🔄 Xfers');
    db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)')
      .run('c-vis', 'Aluguel', 'g-casa');
    db.prepare('INSERT INTO categories (id, name, cat_group, hidden) VALUES (?,?,?,?)')
      .run('c-hidden', 'Despesa oculta', 'g-casa', 1);
    db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)')
      .run('c-loan', 'Empréstimo', 'g-xfer');
    db.prepare('INSERT INTO accounts (id, name) VALUES (?,?)').run('a1', 'Corrente');

    const tx = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, starting_balance_flag)
      VALUES (?,?,?,?,?,?)`);
    tx.run('vis', -5000, 20261015, 'c-vis', 'a1', 0);
    tx.run('hidden', -10000, 20261015, 'c-hidden', 'a1', 0);
    tx.run('uncat', -2000, 20261016, null, 'a1', 0);
    tx.run('loan', 20000, 20261020, 'c-loan', 'a1', 0);
    tx.run('abertura', 7000, 20261005, null, 'a1', 1);

    const transferencias = _realizedTransfers(db, {
      knownEvents: [], currentMo: 202610, histEndInt: 20261030, openAccountSql: '',
    });
    assert.equal(transferencias, 20000,
      'só o empréstimo (200) é transferência; a abertura (70) vai para a base de caixa');

    const adjustment = _realizedUnallocatedAdjustment(db, {
      histRows: [{ cat_id: 'c-vis', month: 202610, total: -5000 }],
      catById: { 'c-vis': { id: 'c-vis' } },
      aporteCatIds: new Set(),
      currentMo: 202610,
      histEndInt: 20261030,
    });
    assert.deepEqual(adjustment, { income: 0, expense: -12000 },
      'oculto 100 + sem categoria 20 são despesa; abertura de 70 fica fora');

    // Aporte é transferência: não pode entrar como categoria visível nem como
    // despesa canônica, senão o mesmo valor viraria ajuste em "Sem categoria".
    const withAporte = _realizedUnallocatedAdjustment(db, {
      histRows: [
        { cat_id: 'c-vis', month: 202610, total: -5000 },
        { cat_id: 'c-inv', month: 202610, total: -3000 },
      ],
      catById: { 'c-vis': { id: 'c-vis' }, 'c-inv': { id: 'c-inv' } },
      aporteCatIds: new Set(['c-inv']),
      currentMo: 202610,
      histEndInt: 20261030,
    });
    assert.deepEqual(withAporte, { income: 0, expense: -12000 },
      'despesa oculta/sem categoria continua 120; o aporte de 30 sai dos dois lados');
  } finally {
    db.close();
  }
});

// ── Transferência categorizada para conta de dívida ───────────────────────────

/**
 * Dívida fora do orçamento (papel `emprestimo`), categoria de juros numa conta de
 * despesa e categoria de empréstimo no grupo técnico.
 * @param {any} t contexto do teste @param {any} db
 */
function addDivida(t, db) {
  const antes = cfg.actualBudget.contas;
  cfg.actualBudget.contas = [...(antes || []),
    { id: 'a-div', rotulo: 'Empréstimo Fictício', papel: 'emprestimo' }];
  t.after(() => { cfg.actualBudget.contas = antes; });
  db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
    .run('a-div', 'Empréstimo Fictício', 1);
  db.prepare(`INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)`)
    .run('a-bem', 'Veículo Fictício', 1);
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
    .run('c-juros', 'Juros', 'g-casa');
  db.prepare(`INSERT INTO category_groups (id, name, is_income, sort_order) VALUES (?, ?, ?, ?)`)
    .run('g-xfer-div', '🔄 Xfers', 0, 2);
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
    .run('c-emp', 'Empréstimos', 'g-xfer-div');
  const payee = db.prepare(`INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)`);
  payee.run('p-div', '', 'a-div');
  payee.run('p-bem', '', 'a-bem');
}

/** As duas pernas como o Actual grava: a categoria fica só no lado do orçamento.
 * @param {any} db
 * @param {{id: string, amount: number, date: number, category?: string|null, peer?: string}} tx */
function addTransferencia(db, { id, amount, date, category = null, peer = 'a-div' }) {
  const ins = db.prepare(`INSERT INTO transactions
    (id, amount, date, category, acct, description, transferred_id) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  ins.run(id, amount, date, category, 'a1', peer === 'a-div' ? 'p-div' : 'p-bem', `${id}-peer`);
  ins.run(`${id}-peer`, -amount, date, null, peer, null, id);
}

/** @param {any} data @param {number} ym */
const somaItens = (data, ym) => (data.transferenciasItens[ym] || [])
  .reduce((sum, item) => sum + item.amount, 0);

test('transferência categorizada para dívida é despesa da categoria no mês corrente', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addDivida(t, db);
    const base = snapshotClassificado(db);
    addTransferencia(db, { id: 'juros', amount: -45000, date: 20261209, category: 'c-juros' });
    const { data, resumo, caixa } = snapshotClassificado(db);

    assert.equal(data.catData['c-juros'].curMoRealized, 45000);
    assert.equal(resumo.despesa, base.resumo.despesa + 45000);
    assert.equal(resumo.transferencias, base.resumo.transferencias, 'sai de Transferências');
    assert.equal(resumo.deltaCaixa - base.resumo.deltaCaixa, caixa - base.caixa, 'uma vez só');
    assert.deepEqual(data.transferenciasItens[202612] || [], []);
    assert.equal(data.catData['__forecast_unallocated__'], undefined);
  } finally {
    db.close();
  }
});

test('transferência sem categoria, no grupo técnico ou para outro ativo segue em Transferências', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addDivida(t, db);
    const base = snapshotClassificado(db);
    addTransferencia(db, { id: 'sem-cat', amount: -3000, date: 20261204 });
    addTransferencia(db, { id: 'recebido', amount: 180000, date: 20261202, category: 'c-emp' });
    addTransferencia(db, { id: 'bem', amount: -5000, date: 20261205, category: 'c-juros', peer: 'a-bem' });
    const { data, resumo } = snapshotClassificado(db);

    assert.equal(resumo.despesa, base.resumo.despesa);
    assert.equal(resumo.transferencias - base.resumo.transferencias, 172000);
    assert.deepEqual(data.transferenciasItens[202612], [
      { date: '2026-12-02', label: 'Empréstimo Fictício', amount: 180000, scheduled: false },
      { date: '2026-12-04', label: 'Empréstimo Fictício', amount: -3000, scheduled: false },
      { date: '2026-12-05', label: 'Veículo Fictício', amount: -5000, scheduled: false },
    ]);
    assert.equal(somaItens(data, 202612), resumo.transferencias);
  } finally {
    db.close();
  }
});

test('juro lançado dentro da conta de dívida não entra de novo na despesa', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addDivida(t, db);
    const base = snapshotClassificado(db);
    addFutureTransaction(db, {
      id: 'correcao', amount: -9000, date: 20261208, category: 'c-juros', account: 'a-div',
    });
    const { resumo } = snapshotClassificado(db);

    assert.equal(resumo.despesa, base.resumo.despesa);
    assert.equal(resumo.transferencias, base.resumo.transferencias);
  } finally {
    db.close();
  }
});

test('agendado e lançamento futuro categorizados para dívida são despesa; o resto é item', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addDivida(t, db);
    addTransferencia(db, { id: 'fut', amount: -11000, date: 20261220, category: 'c-juros' });
    const once = '2027-01-10';
    addSchedule(db, { id: 's-juros', name: 'Juros', amount: -12000, nextDate: 20270110,
      category: 'c-juros', payee: 'p-div', dateRule: once });
    addSchedule(db, { id: 's-parcela', name: 'Parcela', amount: -30000, nextDate: 20261222,
      category: 'c-emp', payee: 'p-div', dateRule: '2026-12-22' });
    const data = fetchBudgetForecastData({ nMonths: 12, horizonMonths: 12 }, db);

    assert.equal(data.knownAmt['c-juros'][202612], 11000);
    assert.equal(data.schedAmt['c-juros'][202701], 12000);
    assert.equal(data.transferencias[202701] || 0, 0);
    assert.equal(data.transferencias[202612], -30000);
    assert.deepEqual(data.transferenciasItens[202612], [
      { date: '2026-12-22', label: 'Empréstimo Fictício', amount: -30000, scheduled: true },
    ]);
    const shaped = shapeForecastForWeb(data, {});
    assert.deepEqual(shaped.months[0].transferenciasItens, data.transferenciasItens[202612]);
  } finally {
    db.close();
  }
});

test('Plano, card Transferências e Transações usam a mesma regra da dívida', (t) => {
  const db = makeForecastDb();
  try {
    addDivida(t, db);
    addTransferencia(db, { id: 'juros', amount: -45000, date: 20261209, category: 'c-juros' });
    addTransferencia(db, { id: 'sem-cat', amount: -3000, date: 20261204 });
    const { fetchMonthActivity } = require('../actual/budget.js');
    const { fetchTransferRows, classifyTransaction } = require('../actual/fluxo.js');

    const activity = fetchMonthActivity('2026-12', new Date(2026, 11, 15), db);
    assert.equal(activity.byCategory.get('c-juros'), -45000);
    const rows = fetchTransferRows(db, { from: 20261201, to: 20270101 });
    assert.equal(rows.reduce((sum, row) => sum + row.debit - row.credit, 0), 3000);
    const txn = { offBudget: false, accountName: 'Corrente', groupName: 'Casa', isIncome: 0,
      counterparty: { id: 'a-div', offBudget: true, closed: false, name: 'Empréstimo Fictício' } };
    assert.equal(classifyTransaction(txn), 'despesa');
    assert.equal(classifyTransaction({ ...txn, groupName: null, isIncome: null }), 'transferencia');
    assert.equal(classifyTransaction({ ...txn, groupName: '🔄 Xfers' }), 'transferencia');
  } finally {
    db.close();
  }
});

test('fetchBudgetForecastData: agendamento com split projeta cada parte na sua classe', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  const contas = cfg.actualBudget.contas;
  cfg.actualBudget.contas = [...(contas || []), { id: 'divida', rotulo: 'Empréstimo B', papel: 'emprestimo' }];
  t.after(() => { cfg.actualBudget.contas = contas; });
  try {
    db.exec(`CREATE TABLE payee_mapping (id TEXT, targetId TEXT);
      INSERT INTO category_groups (id, name) VALUES ('g-xfer', '🔄 Xfers');
      INSERT INTO categories (id, name, cat_group) VALUES ('c-amort', 'Amortização', 'g-xfer'), ('c-juros', 'Juros', 'g-casa');
      INSERT INTO accounts (id, name, offbudget) VALUES ('divida', 'Empréstimo B', 1);
      INSERT INTO payees (id, name, transfer_acct) VALUES ('p-divida', 'Empréstimo B', 'divida');
      INSERT INTO payee_mapping VALUES ('p-divida', 'p-divida');`);
    const options = splitIndex => ({ splitIndex });
    db.prepare(`INSERT INTO v_schedules (name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?)`)
      .run('Parcela', JSON.stringify({ frequency: 'monthly', interval: 1, endMode: 'never' }), -537000, 20261220,
        JSON.stringify([
          { op: 'set-split-amount', value: -500000, options: { method: 'fixed-amount', splitIndex: 1 } },
          { op: 'set', field: 'payee', value: 'p-divida', options: options(1) },
          { op: 'set', field: 'category', value: 'c-amort', options: options(1) },
          { op: 'set-split-amount', options: { method: 'remainder', splitIndex: 2 } },
          { op: 'set', field: 'category', value: 'c-juros', options: options(2) },
        ]));

    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12 }, db);
    assert.equal(data.catData['c-juros'].fc[202701], 37000, 'os juros são despesa');
    assert.equal(data.transferencias[202701], -500000, 'o principal é transferência');
  } finally { db.close(); }
});

test('decomposição no corte inclusivo distingue agenda pendente, pagamento já lançado e futuro independente', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    const schedules = [
      { id: 'feito', name: 'Compromisso realizado', amount: -10001, nextDate: 20261215 },
      { id: 'futuro', name: 'Compromisso materializado no futuro', amount: -20002, nextDate: 20261222 },
      { id: 'pendente', name: 'Compromisso pendente', amount: -30003, nextDate: 20261224 },
    ];
    for (const schedule of schedules) addSchedule(db, schedule);
    addFutureTransaction(db, { id: 'realizado', amount: -10001, date: 20261215, schedule: 'feito' });
    addFutureTransaction(db, { id: 'materializado', amount: -20002, date: 20261222, schedule: 'futuro' });
    addFutureTransaction(db, { id: 'sem-cat', amount: -1234, date: 20261226, category: null });
    db.prepare('INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)').run('usd', 'Conta USD', 0);
    db.prepare('INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)').run('off', 'Patrimônio', 1);
    for (const account of ['usd', 'off']) {
      addFutureTransaction(db, { id: account, amount: -99999, date: 20261222, account });
      addSchedule(db, { id: 's-' + account, name: account, amount: -99999, nextDate: 20261222, account });
    }

    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12, incluirDesvios: true }, db);
    assert.equal(data.decomposicaoDesvios?.referencia, '2026-12-15');
    assert.deepEqual(data.decomposicaoDesvios.porCategoria['c-alu'], {
      realizadoNoCorte: 10001, agendamentosPendentes: 30003, lancamentosFuturos: 20002,
      estimativaRestante: 0, projetadoCanonico: 60006, motivo: null,
    });
    assert.equal(data.catData['c-alu'].fc[202612], 60006);
    assert.equal(data.decomposicaoDesvios.semCategoria, 1234);

    // A composição de caixa cobre a agenda com o lançamento independente.
    // Os fatos distintos continuam visíveis, e a diferença não vira estimativa.
    addFutureTransaction(db, { id: 'independente', amount: -40004, date: 20261228 });
    const comIndependente = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12, incluirDesvios: true }, db);
    assert.deepEqual(comIndependente.decomposicaoDesvios.porCategoria['c-alu'], {
      realizadoNoCorte: 10001, agendamentosPendentes: 30003, lancamentosFuturos: 60006,
      estimativaRestante: null, projetadoCanonico: 60006, motivo: 'fatos_nao_conciliados_com_a_projecao',
    });
  } finally {
    db.close();
  }
});

test('decomposição usa somente a parte da estimativa canônica ainda descoberta pelos fatos', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15) });
  const db = makeForecastDb();
  try {
    addFutureTransaction(db, { id: 'hoje', amount: -10000, date: 20261215 });
    addFutureTransaction(db, { id: 'depois', amount: -20000, date: 20261220 });
    const data = fetchBudgetForecastData({ horizonMonths: 12, nMonths: 12, incluirDesvios: true }, db);
    assert.deepEqual(data.decomposicaoDesvios?.porCategoria['c-alu'], {
      realizadoNoCorte: 10000, agendamentosPendentes: 0, lancamentosFuturos: 20000,
      estimativaRestante: 24839, projetadoCanonico: 54839, motivo: null,
    });
  } finally {
    db.close();
  }
});

// ── Avulsos na janela da página: mês em curso + 12 meses seguintes ───────────

/** Projeção da página com o relógio em `now` e agendamentos de demonstração.
 * @param {import('node:test').TestContext} t @param {Date} now
 * @param {any[][]} schedules nome, regra/data e next_date */
function avulsosEm(t, now, schedules) {
  t.mock.timers.enable({ apis: ['Date'], now });
  const db = makeForecastDb();
  try {
    const insert = db.prepare(
      `INSERT INTO v_schedules (id, name, _date, _amount, next_date, _actions) VALUES (?, ?, ?, ?, ?, ?)`);
    const actions = JSON.stringify([{ field: 'category', op: 'set', value: 'c-alu' }]);
    for (const [name, rule, next] of schedules) insert.run(name, name, rule, -5000, next, actions);
    return fetchBudgetForecastData(PAGE_WINDOW, db);
  } finally {
    db.close();
    t.mock.timers.reset();
  }
}

const anual = start => JSON.stringify({ frequency: 'yearly', interval: 1, endMode: 'never', start });
const occPorNome = data => Object.fromEntries(data.oneoffs.map(o => [o.name, o.occ]));

test('avulsos: em 29/12/2026 a lista vai até dezembro de 2027', (t) => {
  const data = avulsosEm(t, new Date(2026, 11, 29, 12), [
    ['Único de dezembro', '2027-12-10', 20271210],
    ['Anual de dezembro', anual('2027-12-05'), 20271205],
    ['Anual do mês em curso', anual('2025-12-30'), 20261230],
    ['Único de janeiro de 2028', '2028-01-05', 20280105],
  ]);
  assert.deepEqual(occPorNome(data), {
    'Anual do mês em curso': [202612, 202712],
    'Anual de dezembro': [202712],
    'Único de dezembro': [202712],
  });
  const shaped = shapeForecastForWeb(data);
  assert.deepEqual(shaped.oneoffs.find(o => o.name === 'Único de dezembro').months, ['Dez/27']);
});

for (const { rotulo, now, dentro, fora, ym } of [
  { rotulo: 'janeiro', now: new Date(2027, 0, 15, 12), dentro: 20280120, fora: 20280203, ym: 202801 },
  { rotulo: 'julho', now: new Date(2026, 6, 15, 12), dentro: 20270720, fora: 20270803, ym: 202707 },
]) {
  test(`avulsos: com o relógio em ${rotulo} a janela é o mês em curso mais 12`, (t) => {
    const iso = n => String(n).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
    const data = avulsosEm(t, now, [['Dentro', iso(dentro), dentro], ['Fora', iso(fora), fora]]);
    assert.deepEqual(occPorNome(data), { Dentro: [ym] });
    // A janela cruza o ano: o rótulo leva o ano.
    assert.match(shapeForecastForWeb(data).oneoffs[0].months[0], new RegExp(`/${String(ym).slice(2, 4)}$`));
  });
}

// ── Janela de 13 meses e totais dos 12 completos ─────────────────────────────

/** Projeção com o relógio em `now`: receita e despesa mensais, um anual no mês em
 * curso (que se repete no 13º) e os doze meses anteriores de histórico.
 * @param {import('node:test').TestContext} t @param {Date} now
 * @param {{horizonMonths: number, nMonths: number}} opts
 * @param {(db: any) => void} [preparar] */
function projecaoEm(t, now, opts, preparar) {
  t.mock.timers.enable({ apis: ['Date'], now });
  const db = makeForecastDb();
  try {
    db.exec('DELETE FROM transactions; DELETE FROM v_schedules; DELETE FROM reflect_budgets');
    const ym = i => {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      return d.getFullYear() * 100 + d.getMonth() + 1;
    };
    for (let i = -12; i < 0; i++) {
      addFutureTransaction(db, { id: `h${i}`, amount: -10000 - (i + 12) * 100, date: ym(i) * 100 + 5 });
    }
    const dia = ym(0) * 100 + 28;
    addSchedule(db, { id: 'anual', name: 'Anual', amount: -777000, nextDate: dia,
      dateRule: anual(`${String(dia).slice(0, 4)}-${String(dia).slice(4, 6)}-28`) });
    preparar?.(db);
    return fetchBudgetForecastData(opts, db);
  } finally {
    db.close();
    t.mock.timers.reset();
  }
}

for (const { rotulo, now, primeiro, ultimo, fimAno } of [
  { rotulo: '29/12/2026', now: new Date(2026, 11, 29, 12), primeiro: 202612, ultimo: 202712, fimAno: 202712 },
  { rotulo: '01/01/2027', now: new Date(2027, 0, 1, 12), primeiro: 202701, ultimo: 202801, fimAno: 202712 },
  { rotulo: 'meio de julho', now: new Date(2026, 6, 15, 12), primeiro: 202607, ultimo: 202707, fimAno: 202612 },
]) {
  test(`janela em ${rotulo}: 13 meses e totais só dos 12 completos`, (t) => {
    const data = projecaoEm(t, now, PAGE_WINDOW);
    const shaped = shapeForecastForWeb(data, undefined, 100000);
    assert.equal(shaped.months.length, 13);
    assert.deepEqual([shaped.months[0].ym, shaped.months[12].ym], [primeiro, ultimo]);
    assert.equal(shaped.inicioTotais, 1);
    const completos = shaped.months.slice(1);
    const soma = campo => completos.reduce((s, m) => s + m[campo], 0);
    assert.equal(shaped.kpis.despesaTotal, soma('despesa'));
    assert.equal(shaped.kpis.receitaTotal, soma('receita'));
    assert.equal(shaped.kpis.result12m, soma('saldo'));
    // O acumulado continua passando pelo mês em curso.
    assert.equal(shaped.kpis.saldo12m, shaped.months[12].acumulado);
    assert.equal(shaped.kpis.saldoFimAno, shaped.months.find(m => m.ym === fimAno).acumulado);
    for (const linha of data.catSummary) {
      assert.equal(linha.fcTotal,
        data.fcMonths.slice(1).reduce((s, mo) => s + data.catData[linha.id].fc[mo], 0));
    }
    assert.ok(data.divMonths.every(mo => mo !== primeiro), 'divergências sem o mês em curso');
  });

  test(`janela em ${rotulo}: o anual conta uma vez no total`, (t) => {
    // Categoria regida pela agenda: só tem valor no mês em que o anual cai.
    const data = projecaoEm(t, now, PAGE_WINDOW);
    assert.deepEqual(data.oneoffs[0].occ, [primeiro, ultimo], 'o mês se repete na janela');
    assert.equal(data.catData['c-alu'].fc[ultimo], 777000);
    assert.equal(shapeForecastForWeb(data).kpis.despesaTotal, 777000);
  });

  test(`janela em ${rotulo}: os 12 meses que já existiam não mudam de valor`, (t) => {
    const antes = shapeForecastForWeb(projecaoEm(t, now, { horizonMonths: 12, nMonths: 12 }), undefined, 100000);
    const depois = shapeForecastForWeb(projecaoEm(t, now, PAGE_WINDOW), undefined, 100000);
    const campos = ({ label: _label, ...m }) => m;
    assert.equal(antes.inicioTotais, 0, 'outra janela soma todos os meses');
    assert.deepEqual(depois.months.slice(0, 12).map(campos), antes.months.map(campos));
  });
}

test('janela: a cadência ligada alcança o 13º mês sem mudar o divisor do ano', (t) => {
  const preparar = db => {
    db.exec('DELETE FROM v_schedules');
    addSchedule(db, { id: 'ferias', name: 'Férias', amount: -1000, nextDate: 20261228,
      category: null, dateRule: anual('2026-12-28') });
  };
  const data = comCadencia([{ category: 'Aluguel', schedule: 'Férias' }],
    () => projecaoEm(t, new Date(2026, 11, 29, 12), PAGE_WINDOW, preparar));
  const cat = data.catData['c-alu'];
  const anoTodo = cat.histVals.reduce((s, v) => s + v, 0);
  assert.equal(cat.fc[202712], anoTodo);
  assert.equal(cat.fc[202701], 0);
});

test('janela: página, e-mail, cenário e MCP publicam os mesmos totais', async (t) => {
  const data = projecaoEm(t, new Date(2026, 11, 29, 12), PAGE_WINDOW);
  const shaped = shapeForecastForWeb(data, undefined, 100000);
  const Totais = require('../web/forecast-totais-model.js');
  const recalculado = Totais.porBase(shaped, ['inexistente']).proj;
  for (const campo of ['receitaTotal', 'despesaTotal', 'result12m', 'saldo12m', 'saldoFimAno']) {
    assert.equal(recalculado[campo], shaped.kpis[campo], `cenário: ${campo}`);
  }
  const { text } = require('../email/budget-forecast.js').buildBudgetForecastDocument(data);
  assert.match(text, /Jan–Dez 2027 · sem o mês em curso/);
  const margem = Math.abs(shaped.kpis.result12m / 100)
    .toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  assert.ok(text.includes(margem), `e-mail imprime a margem ${margem}`);
  const mcp = require('../daemon/ferramentas/modulos/30-previsao-saldo.js')
    .executores.previsao_saldo;
  const saida = await mcp({ forecast: async () => shaped }, {});
  assert.equal(saida.decomposicao.projetado.meses.length, 13);
  assert.equal(saida.saldo12mPorBase.proj.valor, shaped.kpis.saldo12m / 100);
  assert.equal(saida.saldoFimAnoPorBase.proj.valor, shaped.kpis.saldoFimAno / 100);
});

// ── Agendamento que só cai no 13º mês ────────────────────────────────────────

const DOZE = { horizonMonths: 12, nMonths: 12 };
const EM_DEZEMBRO = new Date(2026, 11, 29, 12);

/** Histórico regular de receita, ao lado do de despesa que `projecaoEm` já grava. */
function comSalario(db) {
  for (let mes = 0; mes < 12; mes++) {
    const d = new Date(2025, 11 + mes, 5);
    addFutureTransaction(db, { id: `s${mes}`, amount: 500000, category: 'c-sal',
      date: d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + 5 });
  }
}

/** O que a grade e o cenário leem de cada categoria nos 12 primeiros meses. */
function dozeMeses(data) {
  const meses = data.fcMonths.slice(0, 12);
  return Object.fromEntries(Object.entries(data.catData).map(([id, c]) => [id, {
    fc: meses.map(mo => c.fc[mo]), fcFloor: meses.map(mo => c.fcFloor[mo]),
    isDriven: c.isDriven, sigma: c.sigma,
  }]));
}

const agendaUnica = (db, extra = {}) => addSchedule(db, { id: 'unico', name: 'Único',
  amount: -333000, nextDate: 20271215, dateRule: '2027-12-15', ...extra });

for (const { rotulo, cat, valor, agendar, opts = {} } of [
  { rotulo: 'despesa, agendamento único', cat: 'c-alu', valor: 333000, agendar: agendaUnica },
  { rotulo: 'despesa, agendamento anual', cat: 'c-alu', valor: 333000,
    agendar: db => agendaUnica(db, { dateRule: anual('2027-12-15') }) },
  { rotulo: 'receita', cat: 'c-sal', valor: 900000,
    agendar: db => agendaUnica(db, { amount: 900000, category: 'c-sal' }) },
  { rotulo: 'agendamento dividido', cat: 'c-alu', valor: 300000,
    agendar: db => {
      db.exec(`CREATE TABLE payee_mapping (id TEXT, targetId TEXT);
        INSERT INTO categories (id, name, cat_group) VALUES ('c-juros', 'Juros', 'g-casa');`);
      agendaUnica(db);
      db.prepare('UPDATE v_schedules SET _actions = ? WHERE id = ?').run(JSON.stringify([
        { op: 'set-split-amount', value: -300000, options: { method: 'fixed-amount', splitIndex: 1 } },
        { op: 'set', field: 'category', value: 'c-alu', options: { splitIndex: 1 } },
        { op: 'set-split-amount', options: { method: 'remainder', splitIndex: 2 } },
        { op: 'set', field: 'category', value: 'c-juros', options: { splitIndex: 2 } },
      ]), 'unico');
    } },
  { rotulo: 'Envelope', cat: 'c-alu', valor: 333000, agendar: agendaUnica,
    opts: { budgetMode: 'envelope', budgetContextByMonth: new Map() } },
]) {
  test(`13º mês, ${rotulo}: os meses anteriores seguem pelo histórico`, (t) => {
    const projetar = janela => projecaoEm(t, EM_DEZEMBRO, { ...janela, ...opts }, db => {
      db.exec('DELETE FROM v_schedules');
      comSalario(db);
      agendar(db);
    });
    const antes = projetar(DOZE);
    const depois = projetar(PAGE_WINDOW);
    assert.ok(antes.catData[cat].fc[202701] > 0, 'o cenário tem estimativa histórica');
    assert.deepEqual(dozeMeses(depois), dozeMeses(antes));
    assert.equal(depois.catData[cat].fc[202712], valor, 'o agendamento, sem somar o histórico');
    assert.equal(depois.catData[cat].fcFonte[202712], 'agenda');
  });
}

for (const { rotulo, opts } of [
  { rotulo: 'Tracking', opts: {} },
  { rotulo: 'Envelope', opts: { budgetMode: 'envelope', budgetContextByMonth: new Map() } },
]) {
  test(`janela de 13 em ${rotulo}: várias agendas não mudam os 12 primeiros meses`, (t) => {
    const preparar = db => {
      db.exec(`DELETE FROM v_schedules;
        INSERT INTO categories (id, name, cat_group) VALUES ('c-luz', 'Luz', 'g-casa'),
          ('c-ipva', 'IPVA', 'g-casa'), ('c-obra', 'Obra', 'g-casa');`);
      comSalario(db);
      addFutureTransaction(db, { id: 'l1', amount: -4000, date: 20260905, category: 'c-luz' });
      const agendar = (id, category, nextDate, dateRule, amount = -1000) =>
        addSchedule(db, { id, name: id, amount, nextDate, category, dateRule });
      agendar('mensal', 'c-obra', 20270110, undefined);
      agendar('ipva', 'c-ipva', 20270120, anual('2027-01-20'), -90000);
      agendar('luz13', 'c-luz', 20271215, '2027-12-15', -7000);
      agendar('sal13', 'c-sal', 20271220, '2027-12-20', 80000);
      agendar('solto13', null, 20271210, '2027-12-10', -2500);
      agendar('receita-solta13', null, 20271211, '2027-12-11', 2600);
      db.prepare('INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?, ?, ?, ?)')
        .run('o13', 'c-luz', 202712, 12345);
      addFutureTransaction(db, { id: 'f13', amount: -555, date: 20271201, category: 'c-luz' });
    };
    const antes = projecaoEm(t, EM_DEZEMBRO, { ...DOZE, ...opts }, preparar);
    const depois = projecaoEm(t, EM_DEZEMBRO, { ...PAGE_WINDOW, ...opts }, preparar);
    const novos = dozeMeses(depois);
    for (const [id, valores] of Object.entries(dozeMeses(antes))) {
      assert.deepEqual(novos[id], valores, id);
      delete novos[id];
    }
    for (const [id, valores] of Object.entries(novos)) {
      assert.ok(valores.fc.every(v => v === 0), `categoria só do 13º mês: ${id}`);
    }
    const grade = data => shapeForecastForWeb(data).months.slice(0, 12)
      .map(({ label: _label, ...m }) => m);
    assert.deepEqual(grade(depois), grade(antes));
    assert.deepEqual(depois.transferencias, antes.transferencias);
    assert.equal(depois.catData['c-luz'].fc[202712], 7000);
  });
}

test('Big 4 projetado distingue pilares opcionais de um aporte observado igual a zero', () => {
  const db = makeForecastDb();
  try {
    const data = fetchBudgetForecastData({ endMonth: '2026-11', nMonths: 12, horizonMonths: 3 }, db);
    for (const missing of [['investment'], ['savings'], ['investment', 'savings']]) {
      const result = shapeForecastForWeb(data, {
        investmentAccountName: missing.includes('investment') ? '' : 'Investimentos',
        savingsAccountName: missing.includes('savings') ? '' : 'Economias',
      }).big4Forecast;
      assert.deepEqual(result.notConfigured, missing);
      for (const key of ['investment', 'savings']) {
        for (const month of result.months) {
          if (missing.includes(key)) assert.equal(month[key], null);
          else assert.equal(month[key].amt, 0);
        }
      }
    }
  } finally { db.close(); }
});
