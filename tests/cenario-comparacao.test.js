'use strict';
require('./_setup');

// Comparação das alternativas da Projeção: colunas, linhas, diferenças e avisos.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../web/cenario-comparacao-model.js');
const Cenario = require('../web/cenario-model.js');
const Totais = require('../web/forecast-totais-model.js');
const { loadForecast } = require('./_forecast-page.js');
const { payload } = require('./_forecast-harness.js');

/** Caixa de R$ 1.000, um mês sem outros eventos. */
const tiny = () => ({
  kpis: { saldoBase: 100000, saldoHoje: 100000, saldo12m: 100000, saldoFimAno: 100000,
    receitaTotal: 0, despesaTotal: 0, result12m: 0 },
  months: [{ ym: 202607, label: 'Jul', receita: 0, despesa: 0, aportes: 0, transferencias: 0 }],
  cumulative: [100000], incomeSources: [], projecao: [],
  buckets: [{ key: 'fixos', groups: [{ grp: 'Casa', cats: [
    { id: 'aluguel', cat: 'Aluguel', values: [0], valuesBgt: [0] }] }] }],
});

function column(data, extra = {}) {
  return { id: null, letter: null, name: null, view: data, results: [], live: null,
    cen: Totais.porBase(data, []).proj, ...extra };
}

const rowOf = (model, key) => model.rows.find(row => row.key === key);

const purchase = (id, total) => ({ id, type: 'extra', name: id, total, count: 1,
  direction: 'out', date: '2026-07-15', catId: 'aluguel' });

test('compras em alternativas separadas não se somam: 900 e 800, a base segue 1.000', () => {
  const data = tiny();
  const compared = Cenario.compare(data, [
    { id: 'a', ops: [purchase('p1', 10000)] }, { id: 'b', ops: [purchase('p2', 20000)] },
  ]);
  const model = Model.build([column(data)].concat(compared.alternatives.map(alt =>
    column(alt.data, { id: alt.id, letter: alt.id, results: alt.results }))));
  const cash = rowOf(model, 'cash');
  assert.deepEqual(cash.cells.map(cell => cell.value), [100000, 90000, 80000]);
  assert.deepEqual(cash.cells.map(cell => cell.delta), [null,
    { value: -10000, tone: 'bad' }, { value: -20000, tone: 'bad' }]);
  assert.deepEqual(model.series.map(serie => serie.values), [[100000], [90000], [80000]]);
});

test('as linhas vêm na ordem da tabela', () => {
  assert.deepEqual(Model.build([column(tiny())]).rows.map(row => row.key),
    ['cash', 'lowest', 'credit', 'income', 'expense', 'contributions', 'transfers', 'interest']);
});

/** Duas colunas que só diferem no que o teste muda em `cen`. */
function pair(before, after) {
  const data = tiny();
  const base = column(data);
  const make = change => ({ ...base, cen: { ...base.cen, ...change } });
  return Model.build([make(before), { ...make(after), id: 'a', letter: 'a' }]);
}

test('o sentido da diferença segue o indicador; zero é sem mudança', () => {
  const months = (aportes, transferencias) => [{ ym: 202607, aportes, transferencias }];
  const bank = minimum => ({ bank: { own: { minimum, minimumEvent: null } }, undatedCards: [] });
  const model = pair(
    { receitaTotal: 500, despesaTotal: 500, months: months(100, -100), contas: bank(100) },
    { receitaTotal: 700, despesaTotal: 300, months: months(150, -900), contas: bank(50) });
  const delta = key => rowOf(model, key).cells[1].delta;
  assert.deepEqual(delta('income'), { value: 200, tone: 'good' });
  assert.deepEqual(delta('expense'), { value: -200, tone: 'good' });
  assert.deepEqual(delta('contributions'), { value: 50, tone: 'good' });
  assert.deepEqual(delta('lowest'), { value: -50, tone: 'bad' });
  assert.deepEqual(delta('transfers'), { value: -800, tone: 'neutral' });
  assert.deepEqual(delta('cash'), { value: 0, tone: 'same' });
});

test('dado ausente vira traço com motivo, nunca zero, e não tem diferença', () => {
  const data = tiny();
  const cen = { ...column(data).cen, orc: true, budgetIncomplete: true, receitaTotal: null,
    despesaTotal: null, cumulative: [null], months: [{ ym: 202607, aportes: null }],
    liquidityUnavailable: true, contas: null };
  const model = Model.build([column(data, { cen }), column(data, { id: 'a', letter: 'a', cen })]);
  const reasons = Object.fromEntries(model.rows.map(row => [row.key, row.cells[1].reason]));
  assert.deepEqual(reasons, { cash: 'budget', lowest: 'accounts', credit: 'liquidity',
    income: 'budget', expense: 'budget', contributions: 'budget', transfers: 'data',
    interest: 'noDebt' });
  for (const row of model.rows) {
    assert.equal(row.cells[1].value, null, row.key);
    assert.equal(row.cells[1].delta, null, row.key);
  }
});

test('sem saldo inicial não há caixa nem linha no gráfico', () => {
  const data = tiny();
  data.kpis.saldoIndisponivel = true;
  const model = Model.build([column(data)]);
  assert.equal(rowOf(model, 'cash').cells[0].reason, 'balance');
  assert.deepEqual(model.series[0].values, [null]);
});

test('horizonte de orçamento incompleto e crédito: cada estado é distinto', () => {
  const state = (cen, live) => Model.creditState(cen, live);
  assert.equal(state({ budgetHorizonIncomplete: true, runway: {} }).kind, 'incomplete');
  assert.equal(state({ runway: {} }, { disponivel: 0 }).kind, 'exhausted');
  assert.deepEqual(state({ runway: { date: '2026-07-14' } }), { kind: 'date', date: '2026-07-14' });
  assert.equal(state({ runway: { month: { ym: 202608 } } }).kind, 'month');
  assert.equal(state({ runway: { date: null, month: null } }).kind, 'none');
  assert.equal(state({ runway: null }).kind, 'unknown');
});

const debt = (interestSaved, extra = {}) => ({ op: { type: 'debt' }, stale: false,
  plan: interestSaved == null ? null : { interestSaved }, partial: null, ...extra });
const interestCell = results => rowOf(Model.build([column(tiny()),
  column(tiny(), { id: 'a', letter: 'a', results })]), 'interest').cells[1];

test('juros: soma o que o motor calcula; contrato sem plano vira traço ou parcial', () => {
  assert.equal(interestCell([debt(1000), debt(40)]).value, 1040);
  assert.equal(interestCell([debt(null)]).value, null);
  const partly = interestCell([debt(1000), debt(null)]);
  assert.deepEqual([partly.value, partly.partial], [1000, ['missing']]);
  assert.equal(interestCell([debt(1000, { stale: true })]).reason, 'noDebt');
  assert.equal(interestCell([debt(null, { expired: true })]).reason, 'noDebt');
});

test('juros: o traço diz o caso, a partir do `partial` do motor', () => {
  const reason = (partial, op = {}) => interestCell(
    [debt(null, { partial, op: { type: 'debt', ...op } })]).reason;
  assert.deepEqual(reason('payroll'), ['payroll']);
  assert.deepEqual(reason('no-schedule'), ['noSchedule']);
  assert.deepEqual(reason('edited-before'), ['editedBefore']);
  assert.deepEqual(reason('no-occurrence'), ['noOccurrence']);
  assert.deepEqual(reason('not-computable'), ['contract']);
  assert.deepEqual(reason(null, { effect: 'payoff' }), ['payoff']);
  assert.deepEqual(interestCell([debt(null, { partial: 'payroll' }),
    debt(null, { partial: 'no-schedule' }), debt(null, { partial: 'payroll' })]).reason,
  ['payroll', 'noSchedule']);
});

test('juros: dívida indexada e outra sem dados mostram as duas ressalvas', () => {
  const cell = interestCell([debt(1000, { indexed: true }), debt(null)]);
  assert.deepEqual(cell.partial, ['missing', 'indexed']);
  assert.deepEqual(interestCell([debt(1000, { indexed: true })]).partial, ['indexed']);
});

test('mudança para rever ou expirada conta no aviso com o nome da alternativa', () => {
  const model = Model.build([column(tiny()), column(tiny(), { id: 'a', letter: 'a', name: 'Notebook',
    results: [{ stale: true }, { expired: true }, { stale: false }] })]);
  assert.deepEqual(model.warnings, [{ letter: 'a', name: 'Notebook', count: 2, total: 3 }]);
});

test('rótulos no fim das linhas se afastam sem sair da área', () => {
  const ys = Model.spreadLabels([100, 101, 99, 300], { gap: 14, min: 0, max: 300 });
  const sorted = [...ys].sort((a, b) => a - b);
  sorted.slice(1).forEach((y, i) => assert.ok(y - sorted[i] >= 14, String(sorted)));
  assert.ok(sorted[0] >= 0 && sorted[sorted.length - 1] <= 300);
  assert.ok(ys[2] < ys[0] && ys[0] < ys[1], 'a ordem vertical se mantém');
  assert.equal(ys[3], 300);
});

/** Orçamento completo na janela: a base Orçado e o crédito têm número para comparar. */
function fullBudget(data) {
  data.budgetCoverage = data.months.map(() => true);
  data.months.forEach(month => { month.receitaOrcada ??= month.receita; });
  data.buckets.forEach(b => b.groups.forEach(g => g.cats.forEach(cat => {
    cat.valuesBgt = cat.values.map((value, i) => cat.valuesBgt?.[i] ?? value);
  })));
  return data;
}

for (const base of ['proj', 'orc']) {
  for (const off of [[], ['cinema']]) {
    test(`a ativa no card é a da página: base ${base}, ${off.length} categoria desligada`, () => {
      const F = loadForecast();
      const data = fullBudget(payload());
      F.setOps([purchase('p1', 123456)]);
      F.disable(off);
      F.setBase(base);
      const page = F._scenario(F._cenarioView(data));
      const columns = F._comparisonColumns(data);
      const model = Model.build(columns);
      const at = key => rowOf(model, key).cells[1].value;
      assert.equal(at('cash'), page.saldo12m);
      assert.equal(at('income'), page.receitaTotal);
      assert.equal(at('expense'), page.despesaTotal);
      assert.deepEqual(model.series[1].values, [...page.cumulative]);
      assert.notEqual(rowOf(model, 'cash').cells[0].value, at('cash'), 'a base fica sem a compra');
    });
  }
}

/** Conta com R$ 5.000 e sem limite; cartão zerado, com ou sem data de fatura. */
function cardPayload({ dated }) {
  const data = fullBudget(payload());
  data.accountCash = {
    asOf: data.asOf, end: data.projecaoFim, undatedCards: [], cardBills: [], salary: null,
    accounts: [{ id: 'conta', name: 'Conta', tipo: 'caixa', balance: 500000, limite: 0 },
      { id: 'cartao', name: 'Cartão', tipo: 'cartao', balance: 0, limite: null }],
    events: [{ id: 's1', kind: 'schedule', account: 'cartao', name: 'Assinatura',
      date: '2026-07-20', originalDueDate: '2026-07-20', amount: -1000, catId: 'cinema' }],
    cardCycles: dated ? [{ cardId: 'cartao', from: '2026-07-01', to: '2026-07-31',
      start: '2026-07-02', date: '2026-08-10' }] : [],
  };
  return data;
}

const cardPurchase = (accountId = 'cartao') => ({ ...purchase('compra', 600000),
  catId: 'cinema', accountId });
const movedSchedule = (extra = {}) => ({ id: 'mv', type: 'event', scheduleId: 's1',
  originalDueDate: '2026-07-20', baseDate: '2026-07-20', baseAmount: -1000,
  name: 'Assinatura', amount: -600000, ...extra });

/** Linhas de menor saldo e crédito, montadas pela própria página. */
function cardRows(alternatives, { dated = false } = {}) {
  const F = loadForecast();
  F.setAlternatives(alternatives);
  const model = Model.build(F._comparisonColumns(cardPayload({ dated })));
  return { lowest: rowOf(model, 'lowest').cells, credit: rowOf(model, 'credit').cells };
}

const hasCards = cell => Boolean(cell.partial && cell.partial.includes('cards'));

for (const [name, op] of [['compra', cardPurchase()], ['agendamento', movedSchedule()]]) {
  test(`cartão sem data de fatura: ${name} marca menor saldo e crédito como parciais`, () => {
    const { lowest, credit } = cardRows([[op]]);
    assert.deepEqual([hasCards(lowest[0]), hasCards(lowest[1])], [false, true]);
    assert.deepEqual([hasCards(credit[0]), hasCards(credit[1])], [false, true]);
    assert.equal(lowest[1].value, 500000);
    assert.equal(lowest[1].delta.tone, 'same');
    assert.equal(credit[1].reason, undefined);
  });

  test(`cartão com data de fatura: ${name} entra no saldo, sem ressalva`, () => {
    const { lowest, credit } = cardRows([[op]], { dated: true });
    assert.ok(lowest[1].value < 0, String(lowest[1].value));
    assert.equal(credit[1].reason, undefined);
    assert.equal(hasCards(lowest[1]), false);
    assert.equal(hasCards(credit[1]), false);
  });
}

test('mudança descartada no cartão sem data não marca parcial', () => {
  const { lowest, credit } = cardRows([[movedSchedule({ baseAmount: -999 })]]);
  assert.equal(hasCards(lowest[1]), false);
  assert.equal(hasCards(credit[1]), false);
});

test('só a alternativa com compra no cartão sem data fica parcial', () => {
  const { lowest, credit } = cardRows([[cardPurchase()], [cardPurchase('conta')]]);
  assert.deepEqual(Array.from(lowest, hasCards), [false, true, false]);
  assert.deepEqual(Array.from(credit, hasCards), [false, true, false]);
});

test('no crédito, a nota do cartão convive com a de precisão mensal', () => {
  const data = tiny();
  const { cen } = column(data);
  const monthly = { ...cen, runway: { month: { ym: 202608 }, precisionReduced: true } };
  const model = Model.build([column(data, { cen: monthly,
    results: [{ op: { type: 'extra' }, billUndated: true }] })]);
  assert.deepEqual(rowOf(model, 'credit').cells[0].partial, ['monthly', 'cards']);
});

for (const base of ['proj', 'orc']) {
  test(`mês a mês repete as séries e fecha no caixa final: base ${base}`, () => {
    const F = loadForecast();
    F.setAlternatives([[purchase('p1', 123456)], [purchase('p2', 7000)]]);
    F.setBase(base);
    const model = Model.build(F._comparisonColumns(fullBudget(payload())));
    assert.ok(model.monthly.length > 1);
    assert.equal(model.monthly.length, model.series[0].values.length);
    model.monthly.forEach((row, i) => {
      assert.deepEqual(row.cells.map(cell => cell.value),
        model.series.map(serie => serie.values[i]));
    });
    const last = model.monthly[model.monthly.length - 1];
    assert.deepEqual(last.cells.map(cell => cell.value),
      rowOf(model, 'cash').cells.map(cell => cell.value));
    assert.deepEqual(last.cells.map(cell => cell.delta),
      rowOf(model, 'cash').cells.map(cell => cell.delta));
  });
}

test('mês a mês: mês sem orçamento vira traço com motivo, sem diferença', () => {
  const data = tiny();
  const { cen } = column(data);
  const gap = { ...cen, orc: true, budgetIncomplete: true, cumulative: [100000, null],
    months: [{ ym: 202607 }, { ym: 202608 }] };
  const model = Model.build([column(data, { cen: gap }),
    column(data, { id: 'a', letter: 'a', cen: { ...gap, cumulative: [90000, null] } })]);
  assert.deepEqual(model.monthly.map(row => row.ym), [202607, 202608]);
  assert.deepEqual(model.monthly[0].cells[1].delta, { value: -10000, tone: 'bad' });
  assert.deepEqual(model.monthly[1].cells,
    [{ value: null, reason: 'budget', delta: null }, { value: null, reason: 'budget', delta: null }]);
});

test('mês a mês: sem saldo inicial ou sem o número, o motivo é dito', () => {
  const data = tiny();
  data.kpis.saldoIndisponivel = true;
  assert.equal(Model.build([column(data)]).monthly[0].cells[0].reason, 'balance');
  const other = tiny();
  const cen = { ...column(other).cen, cumulative: [] };
  const [cell] = Model.build([column(other, { cen })]).monthly[0].cells;
  assert.deepEqual([cell.value, cell.reason], [null, 'data']);
});

test('cartão sem data com saldo devedor marca o crédito em toda coluna', () => {
  const data = cardPayload({ dated: false });
  data.accountCash.accounts[1].balance = -20000;
  data.accountCash.undatedCards = [{ id: 'cartao', name: 'Cartão' }];
  const F = loadForecast();
  F.setAlternatives([[cardPurchase('conta')]]);
  const model = Model.build(F._comparisonColumns(data));
  assert.deepEqual(Array.from(rowOf(model, 'lowest').cells, hasCards), [true, true]);
  assert.deepEqual(Array.from(rowOf(model, 'credit').cells, hasCards), [true, true]);
});

const payrollPayoff = (extra = {}) => ({ op: { type: 'payroll', kind: 'payoff', payoff: true },
  stale: false, ...extra });

test('juros: quitar consignado tem motivo próprio, não "sem amortização"', () => {
  assert.equal(interestCell([payrollPayoff()]).reason, 'payrollPayoff');
  assert.equal(interestCell([payrollPayoff({ stale: true })]).reason, 'noDebt');
  const ends = { op: { type: 'payroll', kind: 'payoff' }, stale: false };
  assert.equal(interestCell([ends]).reason, 'noDebt');
  const mixed = interestCell([debt(1000), payrollPayoff()]);
  assert.deepEqual([mixed.value, mixed.partial], [1000, ['missing']]);
  assert.deepEqual(interestCell([debt(null, { partial: 'no-schedule' }), payrollPayoff()]).reason,
    ['noSchedule', 'payrollPayoff']);
});

test('crédito já esgotado hoje: a fatura sem data não muda o estado, então não há nota parcial', () => {
  const data = tiny();
  const contas = { bank: { own: { minimum: 0, minimumEvent: null } }, undatedCards: ['Cartão'] };
  const cen = { ...column(data).cen, contas, runway: { precisionReduced: true } };
  const exhausted = column(data, { cen, live: { disponivel: 0 } });
  const credit = rowOf(Model.build([exhausted]), 'credit').cells[0];
  assert.deepEqual(credit.credit, { kind: 'exhausted' });
  assert.equal(credit.partial, undefined);
});

test('gráfico sem série diz o mesmo motivo que a tabela', () => {
  const data = tiny();
  const base = column(data);
  const gap = change => Model.build([{ ...base, ...change }]).gap;
  assert.equal(gap({ cen: { ...base.cen, orc: true, budgetIncomplete: true,
    cumulative: [null] } }), 'budget');
  assert.equal(gap({ view: { ...data, kpis: { ...data.kpis, saldoIndisponivel: true } } }), 'balance');
  assert.equal(gap({ cen: { ...base.cen, cumulative: [null] } }), 'data');
  assert.equal(gap({}), null);
});
