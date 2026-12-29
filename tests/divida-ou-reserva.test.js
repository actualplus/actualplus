'use strict';
require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const {
  buildDestinationLadder, measuredOverdraftRate, annualFromMonthly, costlyThreshold, _averageFixed, _overdrafts,
} = require('../actual/divida-ou-reserva.js');

/** Dívida de teste; `any` porque cada caso sobrescreve só o que importa.
 * @param {Partial<any>} over @returns {any} */
function debt(over) {
  return { id: 'x', name: 'X', kind: 'emprestimo', amount: 100000, annualRate: null, rateSource: null,
    installment: null, payroll: false, ...over };
}

const RESERVE = { balance: 500000, minimum: 1000000, minimumBasis: /** @type {const} */ ('despesa'),
  month: 1000000, target: 6000000, targetMonths: 6 };
const YIELD = { cdiAnnual: 0.15, netAnnual: 0.1275, refDate: '2026-10-07' };

test('escada: rotativo, Reserva de 1 mês, parceladas por juro, Reserva completa, consignado, não antecipar', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [debt({ id: 'cc', kind: 'chequeEspecial', amount: 300000, annualRate: 1.5, rateSource: 'medido' })],
    revolving: [debt({ id: 'card', kind: 'rotativo', amount: 50000 })],
    loans: [
      debt({ id: 'barato', annualRate: 0.3 }),
      debt({ id: 'caro', annualRate: 0.6 }),
      debt({ id: 'sem-taxa' }),
      debt({ id: 'folha', kind: 'consignado', annualRate: 0.185, payroll: true }),
      debt({ id: 'casa', annualRate: 0.099 }),
    ],
    reserve: RESERVE, reserveYield: YIELD,
  });
  assert.deepEqual(steps.map(s => s.id),
    ['rotativo', 'reserva-minima', 'parceladas', 'reserva-completa', 'consignado', 'nao-antecipar']);
  assert.deepEqual(steps[0].items.map(i => i.id), ['cc', 'card']);
  assert.equal(steps[0].cap, 350000);
  assert.equal(steps[1].cap, 500000, 'falta meio mês de despesa');
  assert.deepEqual(steps[2].items.map(i => i.id), ['caro', 'barato', 'sem-taxa'], 'maior juro primeiro, sem taxa no fim');
  assert.equal(steps[3].cap, 5000000, 'Reserva completa conta a partir de 1 mês');
  assert.deepEqual(steps[4].items.map(i => i.id), ['folha']);
  assert.deepEqual(steps[5].items.map(i => i.id), ['casa']);
  assert.equal(steps[5].cap, 0, 'não antecipar nunca recebe');
  assert.equal('payroll' in steps[4].items[0], false, 'o marcador interno não vai ao payload');
});

test('escada: consignado mais barato que a Reserva também fica em não antecipar', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [],
    loans: [debt({ id: 'folha', kind: 'consignado', annualRate: 0.1, payroll: true })],
    reserve: RESERVE, reserveYield: YIELD,
  });
  assert.deepEqual(steps.map(s => s.id), ['rotativo', 'reserva-minima', 'reserva-completa', 'nao-antecipar']);
  assert.equal(steps[0].cap, 0, 'sem rotativo: passo feito');
});

test('escada sem CDI: nenhuma dívida vira "não antecipar"', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [], loans: [debt({ id: 'casa', annualRate: 0.05 })],
    reserve: RESERVE, reserveYield: null,
  });
  assert.deepEqual(steps.map(s => s.id), ['rotativo', 'reserva-minima', 'parceladas', 'reserva-completa']);
});

test('escada sem conta de Reserva: os passos da Reserva saem', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [], loans: [debt({ id: 'a', annualRate: 0.4 })], reserve: null, reserveYield: YIELD,
  });
  assert.deepEqual(steps.map(s => s.id), ['rotativo', 'parceladas']);
});

test('alvo de Reserva de 1 mês: não há passo de Reserva completa', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [], loans: [debt({ id: 'a', annualRate: 0.4 })],
    reserve: { balance: 0, minimum: 1000000, minimumBasis: 'despesa', month: 1000000, target: 1000000, targetMonths: 1 }, reserveYield: YIELD,
  });
  assert.deepEqual(steps.map(s => s.id), ['rotativo', 'reserva-minima', 'parceladas']);
});

test('Reserva acima de 1 mês: passo mínimo feito e o completo conta do saldo', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [], loans: [],
    reserve: { ...RESERVE, balance: 2500000 }, reserveYield: YIELD,
  });
  assert.equal(steps.find(s => s.id === 'reserva-minima')?.cap, 0);
  assert.equal(steps.find(s => s.id === 'reserva-completa')?.cap, 3500000);
});

test('ordem "só por juro": rotativo sem taxa à frente, conhecidas desc, parcelada sem taxa no fim', () => {
  const { ranking } = buildDestinationLadder({
    overdrafts: [debt({ id: 'cc', kind: 'chequeEspecial', annualRate: 1.5 })],
    revolving: [debt({ id: 'card', kind: 'rotativo' })],
    loans: [debt({ id: 'sem' }), debt({ id: 'folha', annualRate: 2, payroll: true }), debt({ id: 'b', annualRate: 0.2 })],
    reserve: RESERVE, reserveYield: YIELD,
  });
  assert.deepEqual(ranking.map(i => i.id), ['card', 'folha', 'cc', 'b', 'sem']);
});

test('taxa medida usa a média de cada mês, inclusive dias sem saldo negativo', () => {
  const months = [new Date(2026, 1, 1), new Date(2026, 2, 1)];
  const input = { opening: -100000, deltas: new Map([['2026-02-15', 100000], ['2026-03-01', -100000]]),
    months, charges: new Map([['2026-02', { jurosConta: 3500, iof: 500 }], ['2026-03', { jurosConta: 7000, iof: 1000 }]]) };
  assert.deepEqual(measuredOverdraftRate(input), { monthly: 0.08, rateMonths: ['2026-02', '2026-03'] });
});

test('taxa medida exige cobrança e uso médio suficiente no mesmo mês', () => {
  const months = [new Date(2026, 1, 1), new Date(2026, 2, 1)];
  const input = { opening: -100000, deltas: new Map([['2026-03-01', 100000]]), months,
    charges: new Map([['2026-03', { jurosConta: 100, iof: 0 }], ['2026-01', { jurosConta: 100, iof: 0 }]]) };
  assert.equal(measuredOverdraftRate(input).monthly, null, 'cobrança sem uso no mês, ou fora da janela');
  assert.equal(measuredOverdraftRate({ ...input, opening: -9999,
    charges: new Map([['2026-02', { jurosConta: 100, iof: 0 }]]) }).monthly,
    null, 'uso médio abaixo do piso');
});

/**
 * Saldos constantes dentro de cada mês. Os lançamentos na própria conta são
 * compensados pelo movimento do dia para preservar o uso planejado na fixture.
 * @param {import('node:test').TestContext} t @param {number[]} balances
 * @param {number[]} [chargedMonths]
 * @param {{interestDay?: number, iofDay?: number|null}} [postingDays]
 */
function overdraftFixture(t, balances, chargedMonths = [2, 3, 4], { interestDay = 3, iofDay = 5 } = {}) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT, name TEXT, closed INTEGER, tombstone INTEGER, offbudget INTEGER);
    INSERT INTO accounts VALUES ('cc', 'Conta de teste', 0, 0, 0);
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, acct TEXT, date INTEGER, amount INTEGER,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, description TEXT, notes TEXT,
      imported_description TEXT, transferred_id TEXT, parent_id TEXT, raw_synced_data TEXT);
  `);
  const insert = db.prepare('INSERT INTO transactions (acct, date, amount, raw_synced_data) VALUES (?, ?, ?, ?)');
  let previous = 0;
  balances.forEach((used, index) => {
    const month = index + 2;
    const first = 20260101 + (month - 1) * 100;
    insert.run('cc', first, previous - used, null);
    previous = used;
    if (!chargedMonths.includes(month)) return;
    const posting = first + 100;
    for (const [day, amount, category] of /** @type {const} */ ([
      [interestDay, used * 0.07, 'Interests charged'], [iofDay, used * 0.01, 'Tax on financial operations'],
    ])) {
      if (day === null) continue;
      insert.run('cc', posting + day - 1, -amount, JSON.stringify({ category }));
      insert.run('cc', posting + day - 1, amount, null);
    }
  });
  return (date = '2026-05-28') => _overdrafts(db, new Date(date + 'T12:00:00'));
}

/** @param {number|null} annual @param {number} expected */
function assertMonthlyRate(annual, expected) {
  assert.notEqual(annual, null);
  const monthly = (1 + Number(annual)) ** (1 / 12) - 1;
  assert.ok(Math.abs(monthly - expected) <= 0.001, `taxa mensal obtida: ${monthly}`);
}

for (const [scenario, latest] of /** @type {const} */ ([['cai', 20000], ['sobe', 400000], ['é constante', 100000]])) {
  test(`taxa de 8% quando o uso ${scenario} no último mês`, t => {
    const measure = overdraftFixture(t, [100000, 100000, 100000, latest]);
    const { items, emergencyRate } = measure();
    assertMonthlyRate(emergencyRate, 0.08);
    assert.equal(items[0].annualRate, emergencyRate);
    assert.deepEqual(items[0].rateMonths, ['2026-02', '2026-03', '2026-04']);
  });
}

test('juros antes do IOF esperado só entram na taxa depois da cobrança completa', t => {
  const measure = overdraftFixture(t, [100000, 100000, 300000, 400000]);
  assertMonthlyRate(measure('2026-05-01').emergencyRate, 0.08);
  assert.deepEqual(measure('2026-05-01').items[0].rateMonths, ['2026-02', '2026-03']);
  assertMonthlyRate(measure('2026-05-03').emergencyRate, 0.08);
  assert.deepEqual(measure('2026-05-03').items[0].rateMonths, ['2026-02', '2026-03']);
  assertMonthlyRate(measure('2026-05-05').emergencyRate, 0.08);
  assert.deepEqual(measure('2026-05-05').items[0].rateMonths, ['2026-02', '2026-03', '2026-04']);
});

test('IOF no dia 1 mantém a taxa dos meses completos até os juros chegarem no dia 5', t => {
  const measure = overdraftFixture(t, [100000, 100000, 300000, 400000], [2, 3, 4], { interestDay: 5, iofDay: 1 });
  for (const date of ['2026-04-30', '2026-05-01', '2026-05-04']) {
    const { items, emergencyRate } = measure(date);
    assertMonthlyRate(emergencyRate, 0.08);
    assert.deepEqual(items[0].rateMonths, ['2026-02', '2026-03']);
  }
  const { items, emergencyRate } = measure('2026-05-05');
  assertMonthlyRate(emergencyRate, 0.08);
  assert.deepEqual(items[0].rateMonths, ['2026-02', '2026-03', '2026-04']);
});

test('IOF sem juros e sem outro mês completo deixa a taxa desconhecida até o dia 5', t => {
  const measure = overdraftFixture(t, [100000, 100000, 300000, 400000], [4], { interestDay: 5, iofDay: 1 });
  for (const date of ['2026-04-30', '2026-05-01', '2026-05-04']) {
    const { items, emergencyRate } = measure(date);
    assert.equal(emergencyRate, null);
    assert.equal(items[0].annualRate, null);
    assert.deepEqual(items[0].rateMonths, []);
  }
  const { items, emergencyRate } = measure('2026-05-05');
  assertMonthlyRate(emergencyRate, 0.08);
  assert.deepEqual(items[0].rateMonths, ['2026-04']);
});

test('conta sem IOF na janela continua medida pelos juros', t => {
  const measure = overdraftFixture(t, [100000, 100000, 300000, 400000], [2, 3, 4], { iofDay: null });
  const { items, emergencyRate } = measure('2026-05-03');
  assertMonthlyRate(emergencyRate, 0.07);
  assert.deepEqual(items[0].rateMonths, ['2026-02', '2026-03', '2026-04']);
});

test('mês intermediário sem cobrança não reduz a taxa nem aparece no período medido', t => {
  const measure = overdraftFixture(t, [100000, 400000, 100000, 100000], [2, 4]);
  const { items, emergencyRate } = measure();
  assertMonthlyRate(emergencyRate, 0.08);
  assert.deepEqual(items[0].rateMonths, ['2026-02', '2026-04']);
});

test('sem mês comparável, a taxa fica desconhecida', t => {
  const measure = overdraftFixture(t, [100000, 100000, 100000, 100000], []);
  const { items, emergencyRate } = measure();
  assert.equal(emergencyRate, null);
  assert.equal(items[0].annualRate, null);
});

test('a taxa corrigida antecipa uma parcelada que ficava depois da Reserva', t => {
  const measure = overdraftFixture(t, [100000, 100000, 100000, 20000]);
  const { items, emergencyRate } = measure();
  // No cenário fictício, os R$ 240 de encargos sobre 90 dias de uso
  // desalinhado davam mais de 10% a.m.
  const oldRate = annualFromMonthly(24000 / (62 * 100000 + 28 * 20000) * 30);
  const loan = debt({ id: 'parcelada', annualRate: 0.8 });
  const ladder = { overdrafts: items, revolving: [], loans: [loan], reserve: RESERVE, reserveYield: YIELD };
  const before = buildDestinationLadder({ ...ladder, emergencyRate: oldRate });
  assert.equal(before.steps[2].items[0].id, 'parcelada');
  const after = buildDestinationLadder({ ...ladder, emergencyRate });
  assert.deepEqual(after.steps[0].items.map(item => item.id), ['cc', 'parcelada']);
});

test('taxa anual equivalente compõe a mensal', () => {
  assert.ok(Math.abs(annualFromMonthly(0.08) - 1.5181701) < 1e-6);
});

test('teto de dívida cara: média das taxas mensais do cheque especial e do rendimento da Reserva', () => {
  const threshold = /** @type {number} */ (costlyThreshold(annualFromMonthly(0.09), annualFromMonthly(0.01)));
  assert.ok(Math.abs(threshold - annualFromMonthly(0.05)) < 1e-12);
  assert.ok(Math.abs(/** @type {number} */ (costlyThreshold(annualFromMonthly(0.08), null)) - annualFromMonthly(0.04)) < 1e-12,
    'sem rendimento conhecido, a Reserva rende zero na conta');
  assert.equal(costlyThreshold(null, 0.12), null, 'sem cheque especial medido não há teto');
});

test('parcelada acima do teto sobe para o passo 1, depois do rotativo; no limite também', () => {
  const emergencyRate = annualFromMonthly(0.09);
  const threshold = /** @type {number} */ (costlyThreshold(emergencyRate, YIELD.netAnnual));
  const { steps, ranking, costlyThreshold: returned } = buildDestinationLadder({
    overdrafts: [debt({ id: 'cc', kind: 'chequeEspecial', amount: 300000, annualRate: emergencyRate, rateSource: 'medido' })],
    revolving: [],
    loans: [
      debt({ id: 'mp', annualRate: 1.75 }),
      debt({ id: 'limite', annualRate: threshold }),
      debt({ id: 'abaixo', annualRate: threshold - 0.001 }),
      debt({ id: 'folha', kind: 'consignado', annualRate: 1.6, payroll: true }),
    ],
    reserve: RESERVE, reserveYield: YIELD, emergencyRate,
  });
  assert.equal(returned, threshold, 'o teto volta no resultado para a tela citar');
  assert.deepEqual(steps[0].items.map(i => i.id), ['cc', 'mp', 'folha', 'limite'],
    'rotativo primeiro; depois as caras por custo, inclusive no limite e o consignado');
  assert.deepEqual(steps.find(s => s.id === 'parceladas')?.items.map(i => i.id), ['abaixo']);
  assert.equal(steps.some(s => s.id === 'consignado'), false);
  assert.deepEqual(ranking.map(i => i.id), ['cc', 'mp', 'folha', 'limite', 'abaixo'], 'ordem só por juro não muda');
});

test('parcela de 2,5% a.m. com cheque especial a 9% a.m. fica depois da Reserva de 1 mês', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [], loans: [debt({ id: 'p', annualRate: annualFromMonthly(0.025) })],
    reserve: RESERVE, reserveYield: YIELD, emergencyRate: annualFromMonthly(0.09),
  });
  assert.deepEqual(steps.map(s => s.id).slice(0, 3), ['rotativo', 'reserva-minima', 'parceladas']);
});

test('sem taxa medida do cheque especial nenhuma parcelada passa à frente da Reserva', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [], loans: [debt({ id: 'mp', annualRate: 1.75 })],
    reserve: RESERVE, reserveYield: YIELD, emergencyRate: null,
  });
  assert.deepEqual(steps.map(s => s.id), ['rotativo', 'reserva-minima', 'parceladas', 'reserva-completa']);
});

test('Reserva de 1 mês usa a base mínima (Fixos), e a completa conta a partir dela', () => {
  const { steps } = buildDestinationLadder({
    overdrafts: [], revolving: [], loans: [],
    reserve: { balance: 100000, minimum: 400000, minimumBasis: 'fixos', month: 1000000, target: 1000000, targetMonths: 1 },
    reserveYield: YIELD,
  });
  const minimum = /** @type {any} */ (steps.find(s => s.id === 'reserva-minima'));
  assert.equal(minimum.cap, 300000);
  assert.equal(minimum.reserveTarget, 400000);
  assert.equal(steps.find(s => s.id === 'reserva-completa')?.cap, 600000, 'alvo de 1 mês de despesa passa dos Fixos');
});

test('rotativo do cartão com taxa de mercado passa o cheque especial mais barato; sem taxa, fica atrás', () => {
  const overdraft = debt({ id: 'cc', kind: 'chequeEspecial', amount: 100000, annualRate: annualFromMonthly(0.092), rateSource: 'medido' });
  const card = debt({ id: 'card', kind: 'rotativo', amount: 50000, annualRate: annualFromMonthly(0.1518), rateSource: 'mercado' });
  const withRate = buildDestinationLadder({ overdrafts: [overdraft], revolving: [card], loans: [], reserve: null, reserveYield: null });
  assert.deepEqual(withRate.steps[0].items.map(i => i.id), ['card', 'cc']);
  assert.deepEqual(withRate.ranking.map(i => i.id), ['card', 'cc'], 'só por juro também');
  const noRate = buildDestinationLadder({ overdrafts: [overdraft], revolving: [{ ...card, annualRate: null, rateSource: null }],
    loans: [], reserve: null, reserveYield: null });
  assert.deepEqual(noRate.steps[0].items.map(i => i.id), ['cc', 'card']);
  assert.deepEqual(noRate.ranking.map(i => i.id), ['card', 'cc'], 'na ordem só por juro o rotativo sem taxa vai à frente');
});

test('média dos Fixos lê só o agregado do Plano, sem as transações por categoria', () => {
  const insights = require('../actual/insights.js');
  const originalReport = insights.fetchMonthlySpendingReport;
  const originalPath = config.actualBudget.directDbPath;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-fixos-'));
  const dbFile = path.join(dir, 'db.sqlite');
  new Database(dbFile).close();
  const calls = /** @type {any[]} */ ([]);
  config.actualBudget.directDbPath = dbFile;
  insights.fetchMonthlySpendingReport = (/** @type {string} */ month, /** @type {any} */ _db,
    /** @type {number} */ income, /** @type {any} */ options) => {
    calls.push({ month, income, options });
    return /** @type {any} */ ({ fixos: { spent: 100000 } });
  };
  try {
    const now = new Date('2026-06-15T12:00:00');
    assert.equal(_averageFixed(now), 100000);
    assert.equal(calls.length, config.limits.avgSpendingMonths);
    for (const call of calls) {
      assert.equal(call.options.includeTransactions, false, 'não consulta a lista de transações por categoria');
      assert.equal(call.options.includeAccounts, false);
      assert.deepEqual(call.options.referenceDate, now);
    }
    assert.deepEqual(calls.map(call => call.month),
      ['2026-05', '2026-04', '2026-03'].slice(0, config.limits.avgSpendingMonths));
  } finally {
    insights.fetchMonthlySpendingReport = originalReport;
    config.actualBudget.directDbPath = originalPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
