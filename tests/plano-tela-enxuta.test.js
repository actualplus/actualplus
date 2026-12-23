'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../web/plano-model.js');

const plain = text => text?.replace(/\u00a0/g, ' ');
const pillar = extra => ({ amount: 300_000, pct: 30.4, target: 20, targetAmount: 200_000,
  targetKind: 'pct', ok: false, state: 'fail', reason: null, partial: true, ...extra });
const data = extra => ({ regime: 'current', income: { effective: 1_000_000, pillarBase: 1_000_000 },
  classification: { enabled: { guiltFree: true } },
  pillars: { fixed: pillar(), guiltFree: pillar(),
    savings: pillar({ amount: 0, pct: 0, target: 0, targetAmount: 0, targetKind: 'amount' }),
    investment: pillar({ targetKind: 'pct', ok: true, state: 'ok' }) },
  ...extra });
const view = (key, extra) => model.pillarViews(data(extra), true).find(item => item.key === key);

test('Situação de Gasto livre é só a comparação com o teto, sem a liquidez', () => {
  const guiltFreeDetails = { liquidez: { componentes: { resultado: -500 },
    estados: { liquidez: { estado: 'negativa', motivo: 'livre_ate_salario_abaixo_de_zero' } } } };
  const row = view('guiltFree', { guiltFreeDetails });
  assert.equal(plain(row.statusText), 'R$ 1.000,00 acima');
  assert.equal(row.statusText, view('fixed').statusText);
  assert.equal(row.pctText, '30%');
  assert.equal(row.parts, null);
});

test('só Investimentos tem detalhe, com a previdência extraordinária fora do pilar', () => {
  const extra = { fixos: { payroll: { total: 1000 }, budgetSpent: 500 },
    investimento: { payroll: 40_000, budgetNet: -5_000, payrollExtraordinary: 7_000 } };
  const items = view('investment', extra).parts.items;
  assert.deepEqual(items.map(item => [item.label, plain(item.amountText)]), [
    ['Descontado do salário', 'R$ 400,00'],
    ['Aportado pela conta', '−R$ 50,00'],
    ['Previdência do 13º, férias ou PLR (fora do pilar)', 'R$ 70,00'],
  ]);
  for (const key of ['fixed', 'guiltFree', 'savings']) assert.equal(view(key, extra).parts, null);
  assert.equal(view('investment', { investimento: { payroll: 0, budgetNet: 100 } }).parts, null);
  assert.equal(view('investment', { investimento: { payroll: 40_000 } }).parts, null);
});

test('despesas descontadas no holerite fecham o total de Fixos por natureza', () => {
  const payroll = { total: 6_000, consignado: 3_000, contribuicao: 2_000, saude: 1_000, outro: 0 };
  const group = model.payslipExpenses({ fixos: { payroll } });
  assert.equal(group.total, 6_000);
  assert.equal(group.items.reduce((sum, item) => sum + item.amount, 0), 6_000);
  assert.deepEqual(group.items.map(item => item.label),
    ['Juros e encargos do consignado', 'Contribuições', 'Saúde']);
  const open = model.payslipExpenses({ fixos: { payroll: { total: 900, saude: 100 } } });
  assert.deepEqual(open.items.map(item => [item.label, item.amount]),
    [['Despesas descontadas no holerite', 900]]);
  assert.equal(model.payslipExpenses({ fixos: { payroll: { total: 0 } } }), null);
  assert.equal(model.payslipExpenses({ fixos: {} }), null);
});

test('parcelas do desconto somam o desconto e a diferença não explicada é destacada', () => {
  const direct = model.payslipClosingView({ payslipClosing: { retained: 10_000, terms: [
    { key: 'fixed', amount: 4_000 }, { key: 'investment', amount: 3_000 },
    { key: 'amortization', amount: 2_000 }, { key: 'unexplained', amount: 1_000 },
  ] } });
  assert.deepEqual(direct.terms.map(term => term.label), ['foi para Fixos',
    'foi para Investimentos', 'abateu o consignado', 'Diferença não explicada']);
  assert.equal(plain(direct.unexplained), 'R$ 10,00');
  assert.equal(direct.terms.reduce((sum, term) => sum + term.amount, 0), direct.retained);
  assert.equal(model.payslipClosingView({ payslipClosing: { retained: 5, terms: [
    { key: 'fixed', amount: 5 }] } }).unexplained, null);
});

const line = (category, zone = 'fixed') => model.categoryLineView(category, zone);

test('categoria zerada não tem barra cheia', () => {
  const empty = line({ spent: 0, budgeted: 0 });
  assert.equal(empty.empty, true);
  assert.equal(empty.barPct, 0);
  assert.equal(line({ spent: 0, budgeted: 500 }).empty, false);
});

test('gasto e estorno que se anulam não fazem a categoria vazia', () => {
  const offset = line({ spent: 0, budgeted: 0, transactions: [{ amount: -5 }, { amount: 5 }] });
  assert.equal(offset.empty, false);
  assert.equal(offset.barPct, 0);
});

test('tooltip da receita-base no Envelope com holerite cita os descontos somados', () => {
  for (const kind of ['projected', 'received']) {
    assert.match(model.headTip({ kind, mode: 'envelope', income, base: 1_000_000 }),
      /descontos do holerite/);
  }
  const none = { ...income, payroll: { state: 'none' } };
  assert.doesNotMatch(model.headTip({ kind: 'received', mode: 'envelope', income: none,
    base: 1_000_000 }), /holerite/);
});

test('conta fixa em 100% do orçado é verde; Gasto livre avisa acima de 80%', () => {
  assert.equal(line({ spent: 500, budgeted: 500 }).state, 'ok');
  assert.equal(line({ spent: 500, budgeted: 500 }, 'guiltFree').state, 'warn');
  assert.equal(line({ spent: 501, budgeted: 500 }).state, 'over');
  assert.equal(line({ spent: 501, budgeted: 500 }).excess, 1);
  assert.equal(line({ spent: 5, budgeted: 0 }).state, 'noBudget');
  assert.equal(line({ spent: -5, budgeted: 0 }).state, 'abatement');
  assert.equal(line({ spent: -5, budgeted: 0 }).barPct, 0);
});

const regular = { state: 'regular', regularNet: 700_000, regularBasis: 900_000,
  matchedRegularNet: 700_000, matchedRegularBasis: 900_000, matchedRegularRetentions: 200_000,
  matchedRegularCompensation: 0, extraordinaryCreditedNet: 1_000 };
const income = { pillarBase: 1_000_000, received: 800_000, basis: 'received', payroll: regular };

test('"Ver cálculo" não repete o total nem a nota de método', () => {
  const formation = model.baseFormationView({ regime: 'closed', income });
  assert.deepEqual(formation.rows.map(row => row.key),
    ['salaryNet', 'withheld', 'other', 'extraordinary']);
  assert.equal(formation.rows[1].label, 'Descontos do holerite');
  assert.equal(formation.note, '');
});

test('nenhum tooltip do modelo traz valor monetário, fora a ilustração "De cada R$ 100"', () => {
  const full = data({ allocation: { incomeBasis: 1_000_000, extraordinaryIncome: 5_000,
    parcels: { fixed: 300_000, guiltFree: 100_000, savings: -10_000, investment: 5_000,
      other: 7_000 }, consignadoPrincipal: 9_000, consignadoSemComposicao: 8_000 } });
  const composition = model.compositionView(full, 'jan/26');
  const tips = [
    ...composition.segments.map(segment => model.compositionSegmentTip(segment)),
    ...model.pillarViews(full, true).map(model.pillarTip),
    model.headTip({ kind: 'received', income, base: 1_000_000 }),
    ...model.baseFormationView({ regime: 'closed', income }).rows.map(row => row.tip ?? ''),
    ...model.payslipExpenses({ fixos: { payroll: { total: 3, consignado: 1, contribuicao: 1,
      saude: 1 } } }).items.map(item => item.tip ?? ''),
  ];
  assert.ok(composition.segments.length >= 6);
  for (const tip of tips) assert.doesNotMatch(tip, /R\$\s?[\d−-]/);
});

test('tooltip do trecho de pilar é só o nome', () => {
  const composition = model.compositionView(data({ allocation: { incomeBasis: 100,
    parcels: { fixed: 50, guiltFree: 0, savings: 0, investment: 0, other: 0 } } }));
  const fixed = composition.segments.find(segment => segment.key === 'fixed');
  assert.equal(model.compositionSegmentTip(fixed), 'Fixos');
});

test('tooltip da receita-base com holerite explica em uma frase o que entra além do recebido', () => {
  const tip = model.headTip({ kind: 'received', income, base: 1_000_000 });
  assert.equal(tip.split('. ').length, 1);
  assert.match(tip, /descontos do holerite/);
  assert.equal(model.headBaseLabel({ income }), 'receita-base');
  assert.equal(model.headBaseLabel({ income: { basis: 'received', payroll: { state: 'none' } } }),
    'receita-base recebida');
});

test('os textos em português do Plano usam holerite, nunca folha', () => {
  const texts = JSON.stringify(require('../locales/pt-BR/plano.json'));
  assert.doesNotMatch(texts, /\bfolhas?\b/i);
});
