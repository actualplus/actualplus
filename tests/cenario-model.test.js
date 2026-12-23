// @ts-check
'use strict';
require('./_setup');

/**
 * Operações do cenário da Projeção (`web/cenario-model.js`): cada uma traduzida
 * nas duas escalas da página — eventos dos 60 dias e valores mensais por
 * categoria. Os valores são sintéticos e a conta esperada é feita à mão.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Cenario = require('../web/cenario-model.js');
const Liquidez = require('../web/liquidez-model.js');

const SALARY = { id: 's-sal', kind: 'schedule', scheduleId: 's-sal', name: 'Salário', date: '2026-10-25',
  originalDueDate: '2026-10-25', amount: 800000, catId: 'sal', category: 'Salário', overdue: false };
const RENT = { id: 's-alu', kind: 'schedule', scheduleId: 's-alu', name: 'Aluguel', date: '2026-10-20',
  originalDueDate: '2026-10-20', amount: -200000, catId: 'alu', category: 'Aluguel', overdue: false };
const PARCEL = { id: 't-parc', kind: 'future-transaction', scheduleId: null, name: 'Parcela', date: '2026-11-03',
  originalDueDate: '2026-11-03', amount: -10000, catId: 'rest', category: 'Restaurante', overdue: false };

/** Payload sintético de `/api/forecast`: quatro meses, uma categoria estimada,
 * uma guiada por agenda, um aporte, uma receita; banco com R$ 1.000 e um cartão. */
function payload() {
  const cat = (id, name, values, extra = {}) => ({ id, cat: name, values, valuesBgt: [null, null, null, null],
    driven: false, floor: [0, 0, 0, 0], ...extra });
  const events = [RENT, SALARY, PARCEL];
  let run = 100000;
  return {
    asOf: '2026-10-12', projecaoFim: '2026-12-11',
    kpis: { saldoHoje: 100000, saldoBase: 50000 },
    budgetCoverage: [true, true, false, false],
    months: [202610, 202611, 202612, 202701].map((ym, i) => ({ ym, label: ['Out', 'Nov', 'Dez', 'Jan'][i],
      receita: 800000, receitaOrcada: i < 2 ? 800000 : null, transferencias: 0 })),
    buckets: [
      { key: 'fixos', groups: [{ grp: 'Casa', cats: [
        cat('alu', 'Aluguel', [200000, 200000, 200000, 200000], { driven: true }) ] }] },
      { key: 'guilt', groups: [{ grp: 'Lazer', cats: [
        cat('rest', 'Restaurante', [60000, 60000, 60000, 60000],
          { floor: [20000, 10000, 0, 0], valuesBgt: [50000, 50000, null, null] }) ] }] },
      { key: 'inv', groups: [{ grp: 'Xfers', cats: [cat('apo', 'Investimentos', [50000, 50000, 50000, 50000])] }] },
    ],
    incomeSources: [{ id: 'sal', cat: 'Salário', grp: 'Receitas', values: [800000, 800000, 800000, 800000],
      valuesBgt: [800000, 800000, null, null] }],
    oneoffs: [],
    divergences: [{ id: 'rest', fcTotal: 120000, bgtTotal: 100000, delta: 20000 }],
    projecao: events.map(event => { run += event.amount; return { ...event, cumulative: run }; }),
    accountCash: {
      asOf: '2026-10-12', end: '2026-12-11', undatedCards: [], salary: null,
      accounts: [
        { id: 'banco', name: 'Banco Sintético', tipo: 'caixa', balance: 100000, limite: 0 },
        { id: 'cartao', name: 'Cartão Sintético', tipo: 'cartao', balance: -30000, limite: null },
        { id: 'cartao-sem-data', name: 'Cartão Sem Data', tipo: 'cartao', balance: 0, limite: null },
      ],
      events: [
        { ...RENT, account: 'banco', transferAccount: null, peerId: null },
        { ...SALARY, account: 'banco', transferAccount: null, peerId: null },
        { ...PARCEL, account: 'cartao', transferAccount: null, peerId: null },
      ],
      cardBills: [{ cardId: 'cartao', name: 'Cartão Sintético', date: '2026-11-05', amount: 30000,
        estimated: true, cycle: 'open',
        detail: { state: 'open', start: '2026-09-29', end: '2026-10-28', posted: { count: 1, amount: 30000 },
          future: { count: 0, amount: 0 }, scheduled: { count: 0, amount: 0 },
          largest: { name: 'Compra', amount: 30000 } } }],
      cardCycles: [
        { cardId: 'cartao', from: '2026-09-28', to: '2026-10-28', start: '2026-09-29', date: '2026-11-05' },
        { cardId: 'cartao', from: '2026-10-28', to: '2026-11-28', start: '2026-10-29', date: '2026-12-04' },
      ],
    },
  };
}

const eventOp = (target, change) => ({ id: 'op-e', type: 'event', scheduleId: target.id,
  originalDueDate: target.originalDueDate, baseDate: target.date, baseAmount: target.amount, name: target.name, ...change });
const categoryOp = change => ({ id: 'op-c', type: 'category', catId: 'rest', name: 'Restaurante', mode: 'amount',
  value: -30000, fromYm: 202611, toYm: 202701, ...change });
const extraOp = change => ({ id: 'op-x', type: 'extra', name: 'Geladeira', total: 100000, direction: 'out',
  date: '2026-10-20', accountId: 'cartao', catId: 'rest', count: 3, ...change });

const catValues = (data, id, key = 'values') => data.buckets.flatMap(b => b.groups).flatMap(g => g.cats)
  .find(c => c.id === id)[key];
const sum = list => list.reduce((total, value) => total + value, 0);
const bank = data => Liquidez.accountCash(data.accountCash).bank.own;

test('comparação calcula compras independentes sobre o mesmo saldo de R$ 1.000', () => {
  const base = payload();
  base.projecao = [];
  base.accountCash.events = [];
  base.accountCash.cardBills = [];
  const alternatives = [10000, 20000].map(total => ({
    id: `compra-${total}`, ops: [extraOp({ total, accountId: 'banco', count: 1 })],
  }));
  const original = structuredClone({ base, alternatives });
  const comparison = Cenario.compare(base, alternatives);
  assert.equal(comparison.baseline, base);
  assert.equal(bank(comparison.baseline).minimum, 100000);
  assert.deepEqual(comparison.alternatives.map(({ id, data, results }) => [
    id, bank(data).minimum, data.projecao[0].cumulative, results[0].op.id,
  ]), [['compra-10000', 90000, 90000, 'op-x'], ['compra-20000', 80000, 80000, 'op-x']]);
  assert.deepEqual({ base, alternatives }, original);
  assert.deepEqual(Cenario.compare(base, alternatives), comparison);
});

test('comparação preserva cobertura ausente e motivos de operações sem efeito', () => {
  const base = { ...debtPayload(), accountCash: null, budgetCoverage: [false, false, false, false] };
  const { baseline, alternatives } = Cenario.compare(base, [
    { id: 'mista', ops: [
      debtOp({ effect: 'payoff', validUntil: '2026-10-14', accountId: null }),
      extraOp({ catId: 'ausente', accountId: null }),
      extraOp({ accountId: null, count: 1 }),
    ] },
    { id: 'vazia', ops: [] },
    { id: 'outra', ops: [categoryOp({})] },
  ], new Set(['rest']));
  assert.deepEqual(alternatives.map(item => item.id), ['mista', 'vazia', 'outra']);
  assert.deepEqual(alternatives[0].results.map(result => [Boolean(result.expired), result.stale]),
    [[true, false], [false, true], [false, false]]);
  assert.equal(alternatives[0].data.oneoffs.length, 1);
  assert.equal(alternatives[1].data, baseline);
  assert.deepEqual(alternatives[1].results, []);
  assert.equal(alternatives[2].results[0].noEffect, true);
  for (const data of [baseline, ...alternatives.map(item => item.data)]) {
    assert.equal(data.accountCash, null);
    assert.deepEqual(data.budgetCoverage, [false, false, false, false]);
  }
});

test('comparação aceita só a base e rejeita uma quarta alternativa', () => {
  const base = payload();
  assert.deepEqual(Cenario.compare(base, []), { baseline: base, alternatives: [] });
  const alternatives = ['a', 'b', 'c', 'd'].map(id => ({ id, ops: [] }));
  assert.throws(() => Cenario.compare(base, alternatives), RangeError);
});

test('sem operação a vista é o próprio payload', () => {
  const data = payload();
  assert.equal(Cenario.apply(data, []).data, data);
  assert.equal(Cenario.apply(data, undefined).data, data);
});

test('parcelas: a soma é o total, os centavos que sobram vão nas primeiras, o dia prende no mês curto', () => {
  assert.deepEqual(Cenario.installments(100000, 3, '2026-01-31'), [
    { date: '2026-01-31', amount: 33334 }, { date: '2026-02-28', amount: 33333 }, { date: '2026-03-31', amount: 33333 }]);
  assert.deepEqual(Cenario.installments(100001, 3, '2026-12-10').map(p => p.amount), [33334, 33334, 33333]);
  assert.equal(Cenario.installments(100001, 3, '2026-12-10')[1].date, '2027-01-10');
  assert.deepEqual(Cenario.installments(5000, 1, '2026-10-20'), [{ date: '2026-10-20', amount: 5000 }]);
});

test('cortar R$ 300 por mês durante três meses altera R$ 900, uma vez', () => {
  const base = payload();
  const { data, results } = Cenario.apply(base, [categoryOp({})]);
  assert.deepEqual(catValues(data, 'rest'), [60000, 30000, 30000, 30000]);
  assert.equal(sum(catValues(base, 'rest')) - sum(catValues(data, 'rest')), 90000);
  assert.deepEqual([results[0].months, results[0].requested, results[0].applied], [3, -90000, -90000]);
  // O payload do servidor não muda.
  assert.deepEqual(catValues(base, 'rest'), [60000, 60000, 60000, 60000]);
});

test('o corte para no que já é fato, e a operação diz quanto não coube', () => {
  const { data, results } = Cenario.apply(payload(), [categoryOp({ value: -55000, fromYm: 202610, toYm: 202611 })]);
  // Outubro: 600 − 200 de fato = 400 cortáveis. Novembro: 600 − 100 = 500.
  assert.deepEqual(catValues(data, 'rest'), [20000, 10000, 60000, 60000]);
  assert.deepEqual([results[0].requested, results[0].applied], [-110000, -90000]);
  // No orçado o piso é zero, e mês sem orçamento continua lacuna.
  assert.deepEqual(catValues(data, 'rest', 'valuesBgt'), [0, 0, null, null]);
  assert.equal(results[0].appliedBudget, -100000);
});

test('ajuste em percentual segue o valor de cada mês; aumento não tem teto', () => {
  const corte = Cenario.apply(payload(), [categoryOp({ mode: 'percent', value: -50, fromYm: 202611, toYm: 202612 })]);
  assert.deepEqual(catValues(corte.data, 'rest'), [60000, 30000, 30000, 60000]);
  assert.deepEqual(catValues(corte.data, 'rest', 'valuesBgt'), [50000, 25000, null, null]);
  const alta = Cenario.apply(payload(), [categoryOp({ value: 500000, fromYm: 202612, toYm: 202612 })]);
  assert.deepEqual(catValues(alta.data, 'rest'), [60000, 60000, 560000, 60000]);
});

test('categoria guiada por agenda e aporte não se ajustam por valor', () => {
  const guiada = Cenario.apply(payload(), [categoryOp({ catId: 'alu' })]);
  assert.equal(guiada.results[0].stale, true);
  assert.deepEqual(catValues(guiada.data, 'alu'), [200000, 200000, 200000, 200000]);
  assert.equal(Cenario.apply(payload(), [categoryOp({ catId: 'apo' })]).results[0].stale, true);
  assert.equal(Cenario.apply(payload(), [categoryOp({ catId: 'sumiu' })]).results[0].stale, true);
  assert.deepEqual(Cenario.adjustableCategories(payload()).map(c => c.id), ['rest']);
  assert.deepEqual(Cenario.expenseCategories(payload()).map(c => c.id), ['alu', 'rest']);
});

test('adiar R$ 8.000 de salário por 15 dias preserva o total e muda o caixa do intervalo', () => {
  const base = payload();
  const { data, results } = Cenario.apply(base, [eventOp(SALARY, { date: '2026-11-09' })]);
  assert.equal(sum(data.projecao.map(row => row.amount)), sum(base.projecao.map(row => row.amount)));
  assert.deepEqual(data.projecao.map(row => [row.name, row.date]),
    [['Aluguel', '2026-10-20'], ['Parcela', '2026-11-03'], ['Salário', '2026-11-09']]);
  // A âncora do acumulado é a do servidor, e a última linha fecha no mesmo saldo.
  assert.equal(data.projecao[0].cumulative - data.projecao[0].amount, 100000);
  assert.equal(data.projecao[2].cumulative, base.projecao[2].cumulative);
  // No mensal a receita sai de outubro e entra em novembro; o total não muda.
  assert.deepEqual(data.months.map(m => m.receita), [0, 1600000, 800000, 800000]);
  assert.deepEqual(data.incomeSources[0].values, [0, 1600000, 800000, 800000]);
  assert.deepEqual(data.months.map(m => m.receitaOrcada), [0, 1600000, null, null]);
  // O banco fica 15 dias a mais sem o salário: o menor saldo dura até a fatura.
  assert.equal(bank(base).points.find(p => p.date === '2026-11-05').cumulative, 670000);
  assert.equal(bank(data).points.find(p => p.date === '2026-11-05').cumulative, -130000);
  assert.equal(bank(data).firstDeficit.date, '2026-10-20');
  assert.equal(bank(data).closing, bank(base).closing);
  assert.deepEqual([results[0].stale, results[0].outsideWindow, results[0].beyondMonths], [false, false, false]);
});

test('valor e data no mesmo agendamento compõem uma vez; a segunda operação sobre ele não é aplicada', () => {
  const ops = [eventOp(RENT, { date: '2026-11-10', amount: -250000 }),
    { ...eventOp(RENT, { amount: -999999 }), id: 'op-e2' }];
  const { data, results } = Cenario.apply(payload(), ops);
  assert.deepEqual(catValues(data, 'alu'), [0, 450000, 200000, 200000]);
  const moved = data.projecao.find(row => row.id === 's-alu');
  assert.deepEqual([moved.date, moved.amount, moved.scenario, moved.baseDate, moved.baseAmount],
    ['2026-11-10', -250000, 'changed', '2026-10-20', -200000]);
  assert.deepEqual(results.map(r => r.stale), [false, true]);
});

test('"não acontece" tira o evento do saldo e do mês, e a linha continua na lista', () => {
  const base = payload();
  const { data } = Cenario.apply(base, [eventOp(RENT, { skip: true })]);
  const row = data.projecao.find(r => r.id === 's-alu');
  assert.deepEqual([row.off, row.scenario, row.date], [true, 'skip', '2026-10-20']);
  assert.deepEqual(catValues(data, 'alu'), [0, 200000, 200000, 200000]);
  assert.equal(bank(data).closing, bank(base).closing + 200000);
});

test('adiado para depois dos 60 dias sai do saldo da janela e segue rastreável; depois do horizonte avisa', () => {
  const fora = Cenario.apply(payload(), [eventOp(RENT, { date: '2026-12-20' })]);
  const row = fora.data.projecao.find(r => r.id === 's-alu');
  assert.deepEqual([row.off, row.scenario, row.movedTo, row.date], [true, 'out', '2026-12-20', '2026-10-20']);
  assert.deepEqual(catValues(fora.data, 'alu'), [0, 200000, 400000, 200000]);
  assert.deepEqual([fora.results[0].outsideWindow, fora.results[0].beyondMonths], [true, false]);
  const longe = Cenario.apply(payload(), [eventOp(RENT, { date: '2027-06-20' })]);
  assert.deepEqual(catValues(longe.data, 'alu'), [0, 200000, 200000, 200000]);
  assert.equal(longe.results[0].beyondMonths, true);
});

test('agendamento que mudou ou sumiu desde a operação fica para rever, sem ser aplicado', () => {
  const mudou = Cenario.apply(payload(), [eventOp({ ...RENT, amount: -180000 }, { date: '2026-11-01' })]);
  assert.equal(mudou.results[0].stale, true);
  assert.equal(mudou.data.projecao.find(r => r.id === 's-alu').date, '2026-10-20');
  assert.equal(Cenario.apply(payload(), [eventOp({ ...RENT, id: 'outro' }, { skip: true })]).results[0].stale, true);
  // Lançamento futuro já está no razão: é fato, não alvo.
  assert.equal(Cenario.apply(payload(), [eventOp(PARCEL, { skip: true })]).results[0].stale, true);
  assert.deepEqual(Cenario.schedulableEvents(payload()).map(e => e.id), ['s-alu', 's-sal']);
});

test('compra de R$ 1.000 em três vezes no cartão soma R$ 1.000 e cai nas faturas certas', () => {
  const base = payload();
  const { data, results } = Cenario.apply(base, [extraOp({})]);
  assert.equal(sum(results[0].parcels.map(p => p.amount)), 100000);
  // Mensal: a despesa entra no mês de cada parcela.
  assert.deepEqual(catValues(data, 'rest'), [93334, 93333, 93333, 60000]);
  // 60 dias: duas parcelas na janela (a de 20/12 fica depois de 11/12).
  const rows = data.projecao.filter(row => row.scenario === 'extra');
  assert.deepEqual(rows.map(row => [row.name, row.date, row.amount]),
    [['Geladeira (1/3)', '2026-10-20', -33334], ['Geladeira (2/3)', '2026-11-20', -33333]]);
  assert.equal(results[0].outsideWindow, 1);
  // Fatura: a 1ª parcela entra no ciclo que fecha em 28/10 (paga 05/11, que já
  // tinha R$ 300); a 2ª abre a fatura de 04/12.
  assert.deepEqual(data.accountCash.cardBills.map(b => [b.date, b.amount]),
    [['2026-11-05', 63334], ['2026-12-04', 33333]]);
  assert.deepEqual(base.accountCash.cardBills.map(b => b.amount), [30000], 'a base não muda');
  // A conta da fatura ganha a parte do cenário e continua somando o valor; a
  // fatura que só existe no cenário nasce com o ciclo e essa parte.
  const [alterada, criada] = data.accountCash.cardBills;
  assert.equal(alterada.detail.scenario, 33334);
  assert.equal(alterada.detail.posted.amount + alterada.detail.scenario, alterada.amount);
  assert.deepEqual(criada.detail, { state: 'open', start: '2026-10-29', end: '2026-11-28', scenario: 33333 });
  assert.equal(base.accountCash.cardBills[0].detail.scenario, undefined, 'o detalhe da base não muda');
  // A compra fica no cartão: o banco só vê as faturas.
  assert.equal(bank(base).closing - bank(data).closing, 33334 + 33333);
  assert.deepEqual(data.oneoffs, [{ name: 'Geladeira', months: ['Out', 'Nov', 'Dez'], amt: -33334,
    catId: 'rest', category: 'Restaurante', scenario: true }]);
});

test('compra em conta bancária mexe no saldo dela no dia; entrada soma à receita', () => {
  const base = payload();
  const compra = Cenario.apply(base, [extraOp({ accountId: 'banco', count: 1, total: 50000 })]);
  const conta = Liquidez.accountCash(compra.data.accountCash).accounts[0].own;
  assert.equal(conta.points.find(p => p.scenario === 'extra').cumulative, -150000);
  assert.deepEqual(compra.data.accountCash.cardBills, base.accountCash.cardBills);
  const entrada = Cenario.apply(base, [extraOp({ direction: 'in', catId: 'sal', accountId: 'banco', count: 1,
    total: 120000, date: '2026-11-15', name: 'Bônus' })]);
  assert.deepEqual(entrada.data.months.map(m => m.receita), [800000, 920000, 800000, 800000]);
  assert.equal(entrada.data.projecao.find(r => r.name === 'Bônus').amount, 120000);
});

test('cartão sem data de fatura e fatura depois da janela são declarados, não inventados', () => {
  const semData = Cenario.apply(payload(), [extraOp({ accountId: 'cartao-sem-data', count: 1 })]);
  assert.equal(semData.results[0].billUndated, true);
  assert.equal(semData.data.accountCash.cardBills.length, 1);
  const depois = Cenario.apply(payload(), [extraOp({ date: '2026-12-01', count: 1 })]);
  assert.equal(depois.results[0].billOutside, true);
  assert.equal(depois.data.accountCash.cardBills.length, 1);
  assert.equal(Cenario.apply(payload(), [extraOp({ accountId: 'sumiu' })]).results[0].stale, true);
  assert.equal(Cenario.apply(payload(), [extraOp({ catId: 'sumiu' })]).results[0].stale, true);
});

test('divergências seguem o projetado do cenário só nos meses que o servidor comparou', () => {
  const { data } = Cenario.apply(payload(), [categoryOp({ fromYm: 202610, toYm: 202701 })]);
  // −300 em cada um dos quatro meses; só outubro e novembro têm orçamento.
  assert.deepEqual(data.divergences, [{ id: 'rest', fcTotal: 60000, bgtTotal: 100000, delta: -40000 }]);
});

test('operação em categoria fora do cenário é marcada como sem efeito', () => {
  const { results } = Cenario.apply(payload(), [categoryOp({}), eventOp(RENT, { skip: true })], new Set(['rest', 'alu']));
  assert.deepEqual(results.map(r => r.noEffect), [true, true]);
});

test('valor digitado vira centavos; o que não é valor positivo é recusado', () => {
  assert.deepEqual(['1.234,56', '1234,5', '300', 'R$ 2.000,00', '1234.56', '0,01'].map(Cenario.parseAmount),
    [123456, 123450, 30000, 200000, 123456, 1]);
  // Milhar com ponto e sem centavos é R$ 1.234, não R$ 1,23.
  assert.deepEqual(['1.234', '12.345.678', '1.5', '2.000'].map(Cenario.parseAmount), [123400, 1234567800, 150, 200000]);
  assert.deepEqual(['', '0', '-5', '1,2,3', 'abc', '1.23.4', '12,345'].map(Cenario.parseAmount),
    [null, null, null, null, null, null, null]);
  assert.deepEqual([200000, -33334, 5].map(Cenario.amountText), ['2000,00', '333,34', '0,05']);
});

test('o próximo salário acompanha o cenário: adiado muda de data, sem acontecer some', () => {
  const base = payload();
  base.accountCash.salary = { id: 's-sal', name: 'Salário', date: '2026-10-25', overdue: false, originalDueDate: '2026-10-25' };
  assert.equal(Cenario.apply(base, [eventOp(SALARY, { date: '2026-11-09' })]).data.accountCash.salary.date, '2026-11-09');
  assert.equal(Cenario.apply(base, [eventOp(SALARY, { skip: true })]).data.accountCash.salary, null);
  assert.equal(Cenario.apply(base, [eventOp(RENT, { skip: true })]).data.accountCash.salary, base.accountCash.salary);
});

// ─── Amortizar ou quitar uma dívida (T7) ─────────────────────────────────────
// Dívida PRICE de R$ 10.000 a 1% ao mês. Em 12 meses a prestação é 888,49; em 3
// meses, 3.400,22. O agendamento leva ainda um seguro, por isso vale mais.

/** @param {{remaining?: number, scheduled?: number, debt?: object}} [options] */
function debtPayload({ remaining = 12, scheduled = 90000, debt = {} } = {}) {
  const data = payload();
  const due = (date) => ({ id: 's-fin', kind: 'schedule', scheduleId: 's-fin', name: 'Dívida Imóvel', date,
    originalDueDate: date, amount: -scheduled, catId: 'fin', category: 'Dívida Imóvel', overdue: false });
  data.buckets[0].groups[0].cats.push({ id: 'fin', cat: 'Dívida Imóvel', values: [scheduled, scheduled, scheduled, scheduled],
    valuesBgt: [null, null, null, null], driven: true, floor: [0, 0, 0, 0] });
  for (const date of ['2026-10-28', '2026-11-28']) {
    data.projecao.push({ ...due(date), cumulative: 0 });
    data.accountCash.events.push({ ...due(date), account: 'banco', transferAccount: null, peerId: null });
  }
  data.netWorthProjection = { labels: [], serie: [], parts: { anchorCash: 0, anchorOffBudget: -1000000, drift: 0 } };
  data.debts = [{ id: 'divida', name: 'Dívida Imóvel', balance: 1000000, system: 'PRICE', monthlyRate: 0.01,
    installment: scheduled, remaining, indexed: false, payroll: false, offBudget: true, scheduleId: 's-fin', ...debt }];
  return data;
}
const debtOp = change => ({ id: 'op-d', type: 'debt', debtId: 'divida', name: 'Dívida Imóvel', amount: 200000,
  date: '2026-10-15', accountId: 'banco', effect: 'installment', ...change });
const finRows = data => data.projecao.filter(row => row.id === 's-fin').map(row => [row.date, row.amount, Boolean(row.off)]);

/** Prestação dividida como o servidor entrega: o principal sai como transferência
 * para fora do orçamento e só os juros são despesa. @param {{scheduled?: number}} [options] */
function splitDebtPayload({ scheduled = 53000 } = {}) {
  const data = debtPayload({ scheduled });
  data.buckets[0].groups[0].cats = data.buckets[0].groups[0].cats.map(cat => cat.id === 'fin'
    ? { ...cat, id: 'juros', cat: 'Juros', values: [3000, 3000, 3000, 3000] } : cat);
  const split = date => ({ id: 's-fin', kind: 'schedule', scheduleId: 's-fin', name: 'Dívida Imóvel', date,
    originalDueDate: date, amount: -scheduled, catId: 'juros', category: 'Juros', overdue: false,
    parts: [{ catId: null, amount: -(scheduled - 3000) }, { catId: 'juros', amount: -3000 }] });
  data.projecao = data.projecao.filter(row => row.id !== 's-fin');
  data.accountCash.events = data.accountCash.events.filter(row => row.id !== 's-fin');
  for (const date of ['2026-10-28', '2026-11-28']) {
    data.projecao.push({ ...split(date), cumulative: 0 });
    data.accountCash.events.push({ ...split(date), account: 'banco', transferAccount: null, peerId: null });
  }
  // O mensal também divide: os juros na categoria e o principal nas transferências.
  data.months.forEach(month => { month.transferencias = -(scheduled - 3000); });
  return data;
}

test('plano de amortização: PRICE e SAC pela taxa e pelo prazo do contrato', () => {
  const price = { balance: 1000000, system: 'PRICE', monthlyRate: 0.01, remaining: 12 };
  const menor = Cenario.debtPlan(price, 200000, 'installment');
  assert.deepEqual([menor.base[0], menor.next[0], menor.base.length, menor.next.length], [88849, 71079, 12, 12]);
  const curto = Cenario.debtPlan(price, 200000, 'term');
  assert.deepEqual([curto.next[0], curto.next.length, curto.next[9]], [88849, 10, 42990]);
  assert.ok(curto.interestSaved > menor.interestSaved, 'reduzir o prazo evita mais juros que reduzir a prestação');
  // SAC de R$ 12.000 em 12 meses: amortização de 1.000 e juros sobre o saldo.
  const sac = { balance: 1200000, system: 'SAC', monthlyRate: 0.01, remaining: 12 };
  assert.deepEqual(Cenario.debtPlan(sac, 240000, 'installment').next.slice(0, 2), [89600, 88800]);
  const sacCurto = Cenario.debtPlan(sac, 240000, 'term');
  assert.deepEqual([sacCurto.next.length, sacCurto.next[0], sacCurto.interestSaved], [10, 109600, 27000]);
  // O número do credor prevalece sobre o cálculo.
  assert.deepEqual(Cenario.debtPlan(price, 200000, 'installment', 72000).next.slice(0, 2), [72000, 72000]);
});

test('sem sistema, taxa ou prazo não há plano; nem quando o valor cobre o saldo', () => {
  const price = { balance: 1000000, system: 'PRICE', monthlyRate: 0.01, remaining: 12 };
  assert.equal(Cenario.debtPlan({ ...price, system: 'percentual-fixo' }, 200000, 'term'), null);
  assert.equal(Cenario.debtPlan({ ...price, monthlyRate: null }, 200000, 'term'), null);
  assert.equal(Cenario.debtPlan({ ...price, remaining: null }, 200000, 'term'), null);
  assert.equal(Cenario.debtPlan(price, 1000000, 'term'), null);
  // Prestação informada que não cobre os juros não vira plano.
  assert.equal(Cenario.debtPlan(price, 200000, 'installment', 5000), null);
});

test('amortizar reduzindo a prestação: o desembolso é transferência e as prestações caem pela diferença', () => {
  const base = debtPayload();
  const { data, results } = Cenario.apply(base, [debtOp({})]);
  // 888,49 − 710,79 = 177,70 a menos em cada prestação; o seguro continua.
  assert.deepEqual(finRows(data), [['2026-10-28', -72230, false], ['2026-11-28', -72230, false]]);
  assert.deepEqual(catValues(data, 'fin'), [72230, 72230, 72230, 72230]);
  const paid = data.projecao.find(row => row.id === 'op-d');
  assert.deepEqual([paid.name, paid.date, paid.amount, paid.catId], ['Amortização · Dívida Imóvel', '2026-10-15', -200000, null]);
  // Não é despesa: nenhuma outra categoria muda, e o mês leva a saída nas transferências.
  assert.deepEqual(catValues(data, 'rest'), catValues(base, 'rest'));
  assert.deepEqual(data.months.map(m => m.transferencias), [-200000, 0, 0, 0]);
  // O caixa cai e a dívida cai no mesmo valor, do mês do pagamento em diante.
  assert.deepEqual(data.netWorthProjection.parts.offBudgetDelta, [200000, 200000, 200000, 200000]);
  assert.equal(bank(base).closing - bank(data).closing, 200000 - 2 * 17770);
  assert.deepEqual([results[0].partial, results[0].plan.next.length, results[0].stale], [null, 12, false]);
});

test('amortizar reduzindo o prazo mantém a prestação e tira as últimas parcelas', () => {
  const longo = Cenario.apply(debtPayload(), [debtOp({ effect: 'term' })]);
  assert.deepEqual(finRows(longo.data), [['2026-10-28', -90000, false], ['2026-11-28', -90000, false]]);
  assert.deepEqual(catValues(longo.data, 'fin'), [90000, 90000, 90000, 90000], 'o prazo cai de 12 para 10, fora da janela');
  assert.deepEqual([longo.results[0].plan.base.length, longo.results[0].plan.next.length], [12, 10]);
  // Faltando 3 parcelas de 3.400,22 (agendadas a 3.450 com o seguro), R$ 4.000
  // deixam duas: a 2ª cai para 2.686,38 e a 3ª não acontece.
  const curto = Cenario.apply(debtPayload({ remaining: 3, scheduled: 345000 }), [debtOp({ effect: 'term', amount: 400000 })]);
  assert.deepEqual(finRows(curto.data), [['2026-10-28', -345000, false], ['2026-11-28', -273616, false]]);
  assert.deepEqual(catValues(curto.data, 'fin'), [345000, 273616, 0, 345000],
    'a 3ª parcela some; o mês seguinte já estava além do contrato e não é tocado');
});

test('quitar tira todas as prestações depois do pagamento; cotação vencida não é aplicada', () => {
  const base = debtPayload();
  const { data, results } = Cenario.apply(base, [debtOp({ effect: 'payoff', amount: 950000, validUntil: '2026-10-20' })]);
  assert.deepEqual(finRows(data), [['2026-10-28', -90000, true], ['2026-11-28', -90000, true]]);
  assert.deepEqual(catValues(data, 'fin'), [0, 0, 0, 0]);
  assert.equal(data.projecao.find(row => row.id === 'op-d').name, 'Quitação · Dívida Imóvel');
  assert.equal(results[0].partial, null);
  // Cotação de R$ 9.500 para um saldo de R$ 10.000: o caixa perde 9.500 e a dívida some inteira —
  // não sobra dívida de R$ 500 no patrimônio.
  assert.deepEqual(data.months.map(m => m.transferencias), [-950000, 0, 0, 0]);
  assert.deepEqual(data.netWorthProjection.parts.offBudgetDelta, [1000000, 1000000, 1000000, 1000000]);
  const vencida = Cenario.apply(base, [debtOp({ effect: 'payoff', amount: 950000, validUntil: '2026-10-14' })]);
  assert.equal(vencida.results[0].expired, true);
  assert.equal(vencida.data, base, 'nada aplicado: a página é a do servidor');
});

test('quitar prestação dividida estorna os juros e o principal no destino de cada parte', () => {
  const base = splitDebtPayload();
  const { data, results } = Cenario.apply(base, [debtOp({ effect: 'payoff', amount: 950000 })]);
  assert.equal(results[0].partial, null);
  // Os juros do mês zeram; o principal deixa de sair como transferência. Antes,
  // o total caía na categoria dos juros e a transferência continuava agendada.
  assert.deepEqual(catValues(data, 'juros'), [0, 0, 0, 0]);
  // A transferência do principal some dos meses; em outubro sobra só o desembolso da quitação.
  assert.deepEqual(data.months.map(m => m.transferencias), [-950000, 0, 0, 0]);
  // A visão dos 60 dias e a de eventos de caixa continuam marcando a parcela como pulada.
  const skipped = rows => rows.filter(row => row.id === 's-fin').map(row => [row.off, row.scenario]);
  assert.deepEqual(skipped(data.projecao), [[true, 'skip'], [true, 'skip']]);
  assert.deepEqual(skipped(data.accountCash.events), [[true, 'skip'], [true, 'skip']]);
});

test('cenário parcial: consignado, prestação sem agendamento e contrato incompleto só têm o desembolso', () => {
  for (const [debt, reason] of [[{ payroll: true }, 'payroll'], [{ scheduleId: null }, 'no-schedule'],
    [{ system: 'percentual-fixo' }, 'not-computable'], [{ scheduleId: 'outro' }, 'no-occurrence']]) {
    const base = debtPayload({ debt });
    const { data, results } = Cenario.apply(base, [debtOp({})]);
    assert.equal(results[0].partial, reason);
    assert.deepEqual(catValues(data, 'fin'), [90000, 90000, 90000, 90000], `${reason}: prestação intocada`);
    assert.deepEqual(data.months.map(m => m.transferencias), [-200000, 0, 0, 0]);
  }
  assert.equal(Cenario.apply(debtPayload(), [debtOp({ debtId: 'sumiu' })]).results[0].stale, true);
});

test('prestação que o usuário já mudou no cenário não é mudada de novo pela amortização', () => {
  const fin = { id: 's-fin', originalDueDate: '2026-10-28', date: '2026-10-28', amount: -90000, name: 'Dívida Imóvel' };
  const { data } = Cenario.apply(debtPayload(), [eventOp(fin, { amount: -50000 }), debtOp({})]);
  assert.deepEqual(finRows(data), [['2026-10-28', -50000, false], ['2026-11-28', -72230, false]]);
  // A grade diz o mesmo que os 60 dias: outubro fica nos R$ 500 do usuário, sem a diferença do plano por cima.
  assert.deepEqual(catValues(data, 'fin'), [50000, 72230, 72230, 72230]);
});

test('sem agendamento identificado, o que o usuário aponta na operação vale; o identificado prevalece', () => {
  const semVinculo = debtPayload({ debt: { scheduleId: null } });
  const apontado = Cenario.apply(semVinculo, [debtOp({ scheduleId: 's-fin' })]);
  assert.equal(apontado.results[0].partial, null);
  assert.deepEqual(catValues(apontado.data, 'fin'), [72230, 72230, 72230, 72230]);
  // Com o vínculo identificado pelo app, um apontamento divergente não o troca.
  const identificado = Cenario.apply(debtPayload(), [debtOp({ scheduleId: 's-alu' })]);
  assert.deepEqual(catValues(identificado.data, 'alu'), [200000, 200000, 200000, 200000]);
  assert.deepEqual(catValues(identificado.data, 'fin'), [72230, 72230, 72230, 72230]);
  // Consignado continua só com o desembolso, apontando ou não.
  const folha = Cenario.apply(debtPayload({ debt: { scheduleId: null, payroll: true } }), [debtOp({ scheduleId: 's-fin' })]);
  assert.equal(folha.results[0].partial, 'payroll');
});

test('dois cortes na mesma categoria e mês não passam juntos do que já é fato', () => {
  // Outubro: 600 projetados, 200 já são fato. O 1º corte de 300 cabe inteiro; do 2º só cabem 100.
  const first = categoryOp({ id: 'op-c1', fromYm: 202610, toYm: 202610 });
  const second = categoryOp({ id: 'op-c2', fromYm: 202610, toYm: 202610 });
  const { data, results } = Cenario.apply(payload(), [first, second]);
  assert.deepEqual(catValues(data, 'rest'), [20000, 60000, 60000, 60000]);
  assert.deepEqual(results.map(r => [r.requested, r.applied]), [[-30000, -30000], [-30000, -10000]]);
  // No orçado (500, piso zero) o 2º corte fica com os 200 que sobraram.
  assert.deepEqual(catValues(data, 'rest', 'valuesBgt'), [0, 50000, null, null]);
  // Um aumento anterior abre espaço para o corte seguinte, e só esse espaço.
  const alta = Cenario.apply(payload(), [{ ...first, value: 10000 }, { ...second, value: -60000 }]);
  assert.deepEqual(catValues(alta.data, 'rest'), [20000, 60000, 60000, 60000]);
});

test('a dívida na data do pagamento: prestações que vencem antes já reduziram saldo e prazo', () => {
  const price = { balance: 1000000, system: 'PRICE', monthlyRate: 0.01, remaining: 12 };
  // 1ª prestação de 888,49: 100,00 de juros e 788,49 de amortização.
  assert.deepEqual(Cenario.debtAfter(price, 1), { ...price, balance: 921151, remaining: 11 });
  assert.equal(Cenario.debtAfter(price, 0), price);
  assert.equal(Cenario.debtAfter({ ...price, system: null }, 3).balance, 1000000, 'sem contrato completo não há o que avançar');
  // Amortização em 05/11, depois da prestação de 28/10: o plano parte de 9.211,51 em 11 meses,
  // e a nova prestação é 695,58 — 192,91 a menos, não os 177,70 de quem amortiza hoje.
  const { data, results } = Cenario.apply(debtPayload(), [debtOp({ date: '2026-11-05' })]);
  assert.deepEqual([results[0].plan.base.length, results[0].plan.base[0], results[0].plan.next[0]], [11, 88849, 69558]);
  assert.deepEqual(finRows(data), [['2026-10-28', -90000, false], ['2026-11-28', -70709, false]]);
  assert.deepEqual(catValues(data, 'fin'), [90000, 70709, 70709, 70709]);
});

// Compra AGENDADA no cartão (assinatura de R$ 50 em 20/10): o servidor já a somou
// na fatura do ciclo que fecha em 28/10 (R$ 300, paga em 05/11).
const SUBSCRIPTION = { id: 's-ass', kind: 'schedule', scheduleId: 's-ass', name: 'Assinatura', date: '2026-10-20',
  originalDueDate: '2026-10-20', amount: -5000, catId: 'rest', category: 'Restaurante', overdue: false };
function cardSchedulePayload() {
  const data = payload();
  data.projecao.push({ ...SUBSCRIPTION, cumulative: 0 });
  data.accountCash.events.push({ ...SUBSCRIPTION, account: 'cartao', transferAccount: null, peerId: null });
  return data;
}
const billsOf = data => data.accountCash.cardBills.map(b => [b.date, b.amount]);

test('mudar uma compra agendada no cartão muda a fatura que o banco paga', () => {
  const base = cardSchedulePayload();
  const semEla = Cenario.apply(base, [eventOp(SUBSCRIPTION, { skip: true })]);
  assert.deepEqual(billsOf(semEla.data), [['2026-11-05', 25000]]);
  assert.equal(bank(semEla.data).closing - bank(base).closing, 5000, 'o banco paga R$ 50 a menos de fatura');
  const maisCara = Cenario.apply(base, [eventOp(SUBSCRIPTION, { amount: -8000 })]);
  assert.deepEqual(billsOf(maisCara.data), [['2026-11-05', 33000]]);
  // Adiada para 10/11, cai no ciclo seguinte: sai da fatura de 05/11 e abre a de 04/12.
  const outroCiclo = Cenario.apply(base, [eventOp(SUBSCRIPTION, { date: '2026-11-10' })]);
  assert.deepEqual(billsOf(outroCiclo.data), [['2026-11-05', 25000], ['2026-12-04', 5000]]);
  assert.equal(bank(outroCiclo.data).closing, bank(base).closing, 'o total pago na janela não muda');
  // Adiada para um ciclo que vence depois dos 60 dias: sai da fatura e a operação diz.
  const depois = Cenario.apply(base, [eventOp(SUBSCRIPTION, { date: '2026-12-05' })]);
  assert.deepEqual(billsOf(depois.data), [['2026-11-05', 25000]]);
  assert.equal(depois.results[0].billOutside, true);
  assert.deepEqual(billsOf(base), [['2026-11-05', 30000]], 'a base não muda');
});

test('fatura que zera sai da lista; agendamento em conta bancária não mexe em fatura', () => {
  const base = cardSchedulePayload();
  base.accountCash.cardBills[0].amount = 5000;
  assert.deepEqual(billsOf(Cenario.apply(base, [eventOp(SUBSCRIPTION, { skip: true })]).data), []);
  const banco = Cenario.apply(cardSchedulePayload(), [eventOp(RENT, { skip: true })]);
  assert.deepEqual(billsOf(banco.data), [['2026-11-05', 30000]]);
});

test('prestação que é transferência interna é achada na leitura por conta, sem efeito no caixa', () => {
  // O agendamento da prestação não está no caixa consolidado (que tem outros eventos), só na conta.
  const internal = debtPayload();
  internal.projecao = internal.projecao.filter(row => row.id !== 's-fin');
  const { data, results } = Cenario.apply(internal, [debtOp({})]);
  assert.equal(results[0].partial, null, 'não é "sem prestação na janela": ela está na leitura por conta');
  assert.deepEqual(data.accountCash.events.filter(e => e.id === 's-fin').map(e => e.amount), [-72230, -72230]);
  assert.deepEqual(catValues(data, 'fin'), [90000, 90000, 90000, 90000], 'transferência interna não é despesa do mês');
  assert.equal(bank(internal).closing - bank(data).closing, 200000 - 2 * 17770);
});

test('dívida em conta do orçamento: pagar não mexe no caixa nem no patrimônio, só na conta que paga', () => {
  const base = debtPayload({ debt: { offBudget: false } });
  base.projecao = base.projecao.filter(row => row.id !== 's-fin');
  const { data, results } = Cenario.apply(base, [debtOp({})]);
  assert.equal(results[0].internal, true);
  assert.equal(data.projecao.some(row => row.id === 'op-d'), false, 'sem linha no caixa consolidado');
  assert.deepEqual(data.months.map(m => m.transferencias), [0, 0, 0, 0]);
  assert.equal(data.netWorthProjection, base.netWorthProjection);
  const paid = data.accountCash.events.find(e => e.id === 'op-d');
  assert.deepEqual([paid.account, paid.transferAccount, paid.amount], ['banco', 'divida', -200000]);
  assert.equal(bank(base).closing - bank(data).closing, 200000 - 2 * 17770);
});

test('prestação anterior ao pagamento mudada no cenário: o plano não é calculado, em qualquer ordem', () => {
  const first = { id: 's-fin', originalDueDate: '2026-10-28', date: '2026-10-28', amount: -90000, name: 'Dívida Imóvel' };
  const skip = eventOp(first, { skip: true });
  const pay = debtOp({ date: '2026-11-05' });
  for (const ops of [[skip, pay], [pay, skip]]) {
    const { data, results } = Cenario.apply(debtPayload(), ops);
    const debt = results.find(r => r.op.type === 'debt');
    assert.deepEqual([debt.partial, debt.plan], ['edited-before', null]);
    // A prestação tirada sai; a de 28/11 fica como o Actual a tem, sem diferença de plano.
    assert.deepEqual(finRows(data), [['2026-10-28', -90000, true], ['2026-11-28', -90000, false]]);
    assert.deepEqual(catValues(data, 'fin'), [0, 90000, 90000, 90000]);
    assert.deepEqual(data.months.map(m => m.transferencias), [0, -200000, 0, 0]);
    assert.equal(results.find(r => r.op.type === 'event').stale, false, 'a mudança do usuário vale, criada antes ou depois');
  }
  // Mudança numa prestação DEPOIS do pagamento não impede o plano; e a quitação não depende dele.
  const later = { ...first, originalDueDate: '2026-11-28', date: '2026-11-28' };
  assert.equal(Cenario.apply(debtPayload(), [eventOp(later, { amount: -50000 }), debtOp({})]).results[1].partial, null);
  assert.equal(Cenario.apply(debtPayload(), [skip, debtOp({ date: '2026-11-05', effect: 'payoff', amount: 950000,
    validUntil: '2026-11-30' })]).results[1].partial, null);
});

test('prestação que já virou lançamento futuro conta ao avançar a dívida e não é alterada', () => {
  // A de 28/10 já está lançada no razão (vinculada ao agendamento); a de 28/11 ainda é agendamento.
  const base = debtPayload();
  const posted = row => (row.id === 's-fin' && row.date === '2026-10-28'
    ? { ...row, id: 't-fin-out', kind: 'future-transaction', scheduleId: 's-fin' } : row);
  base.projecao = base.projecao.map(posted);
  base.accountCash.events = base.accountCash.events.map(posted);
  const { data, results } = Cenario.apply(base, [debtOp({ date: '2026-11-05' })]);
  // O plano parte de 11 parcelas, como quando a de outubro ainda era agendamento.
  assert.deepEqual([results[0].partial, results[0].plan.base.length, results[0].plan.next[0]], [null, 11, 69558]);
  assert.deepEqual(data.projecao.filter(r => r.scheduleId === 's-fin').map(r => [r.date, r.amount]),
    [['2026-10-28', -90000], ['2026-11-28', -70709]]);
  // Amortizando ANTES dela, o lançamento ocupa a 1ª vez do plano e fica como está no razão.
  const antes = Cenario.apply(base, [debtOp({})]);
  assert.deepEqual(antes.data.projecao.filter(r => r.scheduleId === 's-fin').map(r => [r.date, r.amount]),
    [['2026-10-28', -90000], ['2026-11-28', -72230]]);
  assert.deepEqual(catValues(antes.data, 'fin'), [90000, 72230, 72230, 72230]);
});

test('saúde abatida pelo holerite entra como valor fixo na base do IRRF do cenário', () => {
  const gain = [{ id: 'op-1', type: 'payroll', kind: 'gain', amount: 10000, from: '2026-10-01' }];
  const payroll = { month: '2026-09', gross: 520000, taxable: 520000, net: 400000, pension: 0, dependents: 0,
    earnings: [], consignados: [], salary: null };
  const semSaude = Cenario.payrollImpact({ payroll }, gain).deltaNet;
  const comZero = Cenario.payrollImpact({ payroll: { ...payroll, healthDeducted: 0 } }, gain).deltaNet;
  const comSaude = Cenario.payrollImpact({ payroll: { ...payroll, healthDeducted: 20000 } }, gain).deltaNet;
  assert.equal(comZero, semSaude, 'sem saúde, nada muda');
  assert.equal(comSaude, 5333, 'R$ 5.200 tributáveis, saúde R$ 200, aumento R$ 100 => R$ 53,33');
});

const SPLIT_PARTS = [{ catId: 'amortizacao', amount: -50000 }, { catId: 'juros', amount: -3000 }];

test('agendamento dividido: desligar uma categoria tira só a parte dela', () => {
  const row = { id: 's1', amount: -53000, catId: 'juros', parts: SPLIT_PARTS };
  assert.deepEqual(
    [Cenario.withoutCategories(row, new Set(['juros'])), Cenario.withoutCategories(row, new Set(['juros', 'amortizacao']))]
      .map(r => [r.off, r.amount]),
    [[false, -50000], [true, -53000]]);
  assert.equal(Cenario.withoutCategories(row, new Set(['outra'])).amount, -53000);
  assert.equal(Cenario.withoutCategories({ amount: -10, catId: 'juros' }, new Set(['juros'])).off, true);
});

/** Agendamento dividido como o servidor o entrega: no consolidado, só a despesa; por conta,
 * a linha do pai e a perna interna, com o mesmo `id` e vencimento. */
function splitPayload() {
  const data = payload();
  const base = { ...RENT, amount: -437000,
    parts: [{ catId: 'alu', amount: -400000 }, { catId: 'rest', amount: -37000 }] };
  const internal = { ...RENT, amount: -100000, catId: null, category: null,
    account: 'banco', transferAccount: 'reserva', peerId: null };
  data.projecao = [{ ...base, cumulative: -337000 }];
  data.accountCash.events = [{ ...base, account: 'banco', transferAccount: null, peerId: null }, internal];
  return data;
}
const accountRows = data => data.accountCash.events.map(event => [event.date, event.amount, event.transferAccount]);

test('agendamento dividido: mudar só a data preserva o valor de cada parte', () => {
  const data = splitPayload();
  const view = Cenario.apply(data, [eventOp(data.projecao[0], { date: '2026-10-22' })]).data;
  assert.deepEqual(accountRows(view), [['2026-10-22', -437000, null], ['2026-10-22', -100000, 'reserva']]);
  assert.deepEqual(view.projecao.map(row => [row.date, row.amount]), [['2026-10-22', -437000]]);
  assert.deepEqual(catValues(view, 'alu'), catValues(data, 'alu'));
});

test('agendamento dividido: mudar o valor distribui na proporção, com o resto na última parte', () => {
  const data = splitPayload();
  const view = Cenario.apply(data, [eventOp(data.projecao[0], { amount: -500000 })]).data;
  assert.deepEqual(accountRows(view), [['2026-10-20', -500000, null], ['2026-10-20', -114416, 'reserva']]);
  assert.deepEqual(view.accountCash.events[0].parts.map(part => part.amount), [-457666, -42334]);
  assert.equal(catValues(view, 'alu')[0], 200000 + 57666);
  assert.equal(catValues(view, 'rest')[0], 60000 + 5334);
});

test('agendamento dividido só entre contas do orçamento: a ocorrência é uma só e as pernas acompanham', () => {
  const data = splitPayload();
  const leg = (amount, to) => ({ ...data.accountCash.events[1], amount, transferAccount: to });
  data.projecao = [];
  data.accountCash.events = [leg(-300000, 'reserva'), leg(-100000, 'outra')];
  const [target] = Cenario.schedulableEvents(data);
  const { data: view, results } = Cenario.apply(data, [eventOp(target, { amount: -200000 })]);
  assert.equal(results[0].stale, false);
  assert.deepEqual(accountRows(view), [['2026-10-20', -200000, 'reserva'], ['2026-10-20', -66667, 'outra']]);
});

test('agendamento dividido do salário: o delta da folha entra uma vez, fora da perna interna', () => {
  const data = splitPayload();
  data.payroll = { month: '2026-09', gross: 520000, taxable: 520000, net: 400000, pension: 0, dependents: 0,
    earnings: [], consignados: [], salary: { id: 's-alu', catId: 'alu' } };
  const gain = { id: 'op-1', type: 'payroll', kind: 'gain', amount: 10000, from: '2026-10-01' };
  const view = Cenario.apply(data, [gain]).data;
  assert.equal(view.accountCash.events[1].amount, -100000);
  assert.ok(view.accountCash.events[0].amount > -437000);
});

/** Parte que é transferência com categoria de despesa (destino fora do orçamento que não é
 * dívida): o servidor a soma nas transferências, não na categoria. */
function categorizedTransferPayload() {
  const data = /** @type {any} */ (splitPayload());
  const parts = [{ catId: 'alu', amount: -50000, classe: 'transferencia' }, { catId: 'rest', amount: -3000, classe: 'despesa' }];
  data.projecao = [{ ...data.projecao[0], amount: -53000, parts }];
  data.accountCash.events = [{ ...data.accountCash.events[0], amount: -53000, parts }];
  data.months.forEach(month => { month.transferencias = -50000; });
  return data;
}

test('agendamento dividido: estornar e substituir respeitam a transferência categorizada', () => {
  const data = categorizedTransferPayload();
  const skipped = Cenario.apply(data, [eventOp(data.projecao[0], { skip: true })]).data;
  assert.equal(skipped.months[0].transferencias, 0);
  assert.equal(catValues(skipped, 'alu')[0], 200000);
  assert.equal(catValues(skipped, 'rest')[0], 57000);
  const moved = Cenario.apply(data, [eventOp(data.projecao[0], { date: '2026-11-20' })]).data;
  assert.deepEqual(moved.months.map(m => m.transferencias), [0, -100000, -50000, -50000]);
  assert.deepEqual(catValues(moved, 'alu'), catValues(data, 'alu'));
});

test('amortização: a parte da prestação que é transferência categorizada ajusta as transferências', () => {
  const data = /** @type {any} */ (splitDebtPayload());
  for (const row of data.projecao.filter((/** @type {any} */ item) => item.id === 's-fin')) {
    row.parts = [{ catId: 'rest', amount: -50000, classe: 'transferencia' }, { catId: 'juros', amount: -3000, classe: 'despesa' }];
  }
  const { data: view } = Cenario.apply(data, [debtOp({ effect: 'payoff', amount: 1000000 })]);
  assert.deepEqual(catValues(view, 'rest'), catValues(data, 'rest'));
  assert.deepEqual(view.months.map(m => m.transferencias), [-1000000, 0, 0, 0]);
});
