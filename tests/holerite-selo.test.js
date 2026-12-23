'use strict';
// Selo "Holerite": o que vem do holerite é identificado em Relatórios e no Plano,
// com as mesmas palavras, e as linhas abertas fecham com os totais.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { gradeTable, payslipBadge } = require('../web/components.js');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');
const model = require('../web/plano-model.js');
const { fechoDaFolha } = require('../actual/grade-folha.js');
const { loadRelatorios } = require('./_relatorios-harness');

const plain = text => text.replace(/\u00a0/g, ' ');
const sum = list => list.reduce((total, value) => total + value, 0);

/** @param {any} over */
const report = (over = {}) => ({
  income: {
    effective: 1_000_000, receivedRaw: 600_000, resultReceived: 1_000_000,
    categories: [{ name: 'Salario', received: 600_000 }],
    payroll: { state: 'regular', extraordinaryCreditedInvestment: 0, matchedRegularCompensation: 0 },
  },
  fixos: { spent: 150_000, groups: [], payroll: { consignado: 0, contribuicao: 150_000,
    saude: 0, outro: 0, consignadoPrincipal: 10_000, consignadoSemComposicao: 5_000, total: 150_000 } },
  expenses: { total: 150_000 },
  investimento: { spent: 0, payroll: 0 },
  ...over,
});
const gradeOf = (r, cashChange = 700_000) =>
  buildHistoricalGrade([{ month: '2026-08', label: 'ago/26', report: r, cashChange }]);
const noPayslip = () => report({
  income: { effective: 600_000, receivedRaw: 600_000, resultReceived: 600_000,
    categories: [{ name: 'Salario', received: 600_000 }], payroll: { state: 'none' } },
  fixos: { spent: 0, groups: [] }, expenses: { total: 0 },
});

test('selo diz a origem em texto e usa a pill de ação', () => {
  const html = payslipBadge();
  assert.match(html, /class="pill pill--sm pill--action payslip-badge"/);
  assert.match(html, />Holerite</);
});

test('gradeTable marca só a linha do holerite', () => {
  const html = gradeTable({ columns: ['ago/26'], labelHead: 'x', labelVar: '--grade-lbl', rows: [
    { type: 'row', label: 'Retido na folha', cells: [1], payslip: true },
    { type: 'row', label: 'Salario', cells: [1] },
    { type: 'group', key: 'g', level: 'group', label: 'Descontos', cells: [1], payslip: true, children: [] },
  ] });
  assert.equal((html.match(/payslip-badge/g) || []).length, 2);
  assert.equal((html.match(/grade-row--payroll/g) || []).length, 2);
});

test('Outras transferências abre no consignado e a soma fecha com o total', () => {
  const grade = gradeOf(report());
  const parts = grade.transfers;
  assert.deepEqual(parts.map(p => [p.labelKey, p.origin]),
    [['amortization', 'payroll'], ['unknownLoan', 'payroll'], ['restTransfers', 'transaction']]);
  assert.equal(parts[0].values[0], -10_000);
  assert.equal(parts[1].values[0], -5_000);
  assert.equal(sum(parts.map(p => p.values[0])), grade.months[0].transferencias);
});

test('sem caixa medido o restante fica indisponível, nunca zero', () => {
  const grade = gradeOf(report(), null);
  assert.equal(grade.transfers.at(-1).values[0], null);
});

test('sem folha casada ou sem consignado, Outras transferências não abre', () => {
  assert.equal(gradeOf(noPayslip()).transfers, undefined);
  const unmatched = report();
  unmatched.income.payroll.state = 'none';
  assert.equal(gradeOf(unmatched).transfers, undefined);
});

const render = grade => {
  const { api, host } = loadRelatorios();
  api.renderGrade(grade, [], [], []);
  return host.innerHTML;
};

test('Relatórios: nota e selo só com holerite no período', () => {
  const withSlip = render(gradeOf(report()));
  assert.match(withSlip, /grade-payslip-note/);
  assert.match(plain(withSlip), /vem do holerite\. O resto vem das transações/);
  assert.match(withSlip, /Amortização do consignado/);
  const without = render(gradeOf(noPayslip()));
  assert.doesNotMatch(without, /payslip|Holerite|vem do holerite/);
});

const fixosOf = (total, principal = 20_000, unknown = 0) =>
  ({ payroll: { total, consignadoPrincipal: principal, consignadoSemComposicao: unknown } });
const planData = (over = {}) => ({
  regime: 'closed',
  income: { effective: 1_000_000, pillarBase: 1_000_000, receivedRaw: 600_000,
    resultReceived: 1_000_000, pillarBaseKind: 'received',
    payroll: { state: 'regular', regularNet: 600_000, regularBasis: 1_000_000,
      matchedRegularNet: 600_000, matchedRegularBasis: 1_000_000,
      matchedRegularRetentions: 420_000, matchedRegularCompensation: -20_000,
      extraordinaryCreditedNet: 300_000,
      holdbacksComplete: true, regularPensionRecorded: 0, regularLoanRecorded: 0 } },
  fixos: fixosOf(200_000),
  investimento: { payroll: 190_000 },
  ...over,
});

test('Plano, base: líquido, retido, compensação com sinal, base e extraordinário fora', () => {
  const view = model.baseFormationView(planData());
  assert.deepEqual(view.rows.map(r => [r.key, r.amount, Boolean(r.payslip)]), [
    ['salaryNet', 600_000, false], ['withheld', 420_000, true],
    ['advanceOffset', -20_000, true], ['other', 0, false],
    ['extraordinary', 300_000, false]]);
  assert.equal(sum(view.components.map(r => r.amount)), view.total);
  assert.equal(view.rows[1].label, 'Descontos do holerite');
  assert.match(view.rows[1].tip, /imposto de renda não entram/);
});

const closingOf = data => fechoDaFolha(data);

test('Plano, fecho: retido = Fixos + Investimentos + amortização', () => {
  const closing = closingOf(planData({ fixos: fixosOf(210_000) }));
  assert.equal(closing.retained, 420_000);
  const view = model.payslipClosingView({ payslipClosing: closing });
  assert.deepEqual(view.terms.map(t => t.label),
    ['foi para Fixos', 'foi para Investimentos', 'abateu o consignado']);
  assert.deepEqual(closing.terms.map(t => [t.key, t.amount]),
    [['fixed', 210_000], ['investment', 190_000], ['amortization', 20_000]]);
  assert.equal(sum(closing.terms.map(t => t.amount)), 420_000);
});

const viewOf = data => model.payslipClosingView({ payslipClosing: closingOf(data) });
const cents = item => Number(item.amountText.replace(/[^\d]/g, ''));

test('Plano: os descontos do holerite em "Ver cálculo" têm as parcelas que os somam', () => {
  for (const regime of ['closed', 'current']) {
    const data = planData({ regime, fixos: fixosOf(210_000) });
    const calc = model.baseFormationView(data).rows.find(r => r.key === 'withheld');
    const view = viewOf(data);
    assert.equal(view.retained, calc.amount);
    assert.equal(sum(view.terms.map(cents)), view.retained);
  }
});

test('Plano, fecho: com diferença não explicada o retido segue o de Ver cálculo', () => {
  const view = viewOf(planData());
  assert.equal(view.retained, 420_000);
  assert.equal(view.terms.at(-1).key, 'unexplained');
  assert.ok(view.unexplained);
});

test('Plano, fecho: omitido se o retido não puder ser garantido igual', () => {
  const diverging = planData();
  diverging.income.resultReceived += 1_000;
  assert.equal(closingOf(diverging), null);
  const missing = planData();
  delete missing.income.payroll.matchedRegularRetentions;
  assert.equal(closingOf(missing), null);
});

test('Plano, fecho: o que não bate fica declarado e o desconhecido aparece', () => {
  const closing = closingOf(planData({ fixos: fixosOf(200_000, 0, 20_000) }));
  assert.deepEqual(closing.terms.map(t => [t.key, t.amount]), [['fixed', 200_000],
    ['investment', 190_000], ['unknownLoan', 20_000], ['unexplained', 10_000]]);
});

test('Plano, fecho: ausente sem holerite ou sem os campos (ausência não é zero)', () => {
  assert.equal(closingOf(planData({ fixos: { payroll: { total: 200_000 } } })), null);
  const none = planData();
  none.income.payroll.state = 'none';
  assert.equal(closingOf(none), null);
  const legacy = planData();
  delete legacy.income.resultReceived;
  assert.equal(closingOf(legacy), null);
});

test('num mês sem o total de transferências, as partes também ficam sem valor', () => {
  const parts = gradeOf(report(), null).transfers;
  assert.ok(parts === undefined || parts.every(p => p.values[0] === null));
});

const twoMonths = (second, cash) => buildHistoricalGrade([
  { month: '2026-07', label: 'jul/26', report: report(), cashChange: 700_000 },
  { month: '2026-08', label: 'ago/26', report: second, cashChange: cash }]);

test('médias das partes usam os mesmos meses que a do total', () => {
  const grade = twoMonths(report(), null);
  assert.deepEqual(grade.transfers.map(p => p.values[1]), [null, null, null]);
});

test('mês casado em parte: partes sem valor e sem média', () => {
  const partial = report();
  partial.income.payroll.holdbacksComplete = false;
  const grade = twoMonths(partial, 700_000);
  assert.deepEqual(grade.transfers.map(p => p.values[1]), [null, null, null]);
  assert.ok(grade.transfers.every(p => p.noAverage));
});

test('Plano, composição: parcelas do consignado levam selo', () => {
  const view = model.compositionView({ ...planData(), allocation: { incomeBasis: 1_000_000,
    parcels: { fixed: 1, investment: 1, savings: 0, guiltFree: 0, other: 1 },
    consignadoPrincipal: 20_000, consignadoSemComposicao: 5_000 } });
  assert.deepEqual(view.segments.filter(s => s.payslip).map(s => s.key),
    ['amortization', 'unknownLoan']);
});
