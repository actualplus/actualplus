'use strict';
// Linhas somente leitura dos descontos do holerite (dados fictícios).

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildPayrollMonth, payrollRubrics } = require('../actual/plano.js');
const { payslipLines, payslipLinesFromReport, EXPENSE_GROUP, PENSION_GROUP, AMORTIZATION_GROUP,
  UNKNOWN_LOAN_GROUP } =
  require('../actual/holerite-lancamentos.js');

const rubric = (codigo, natureza, valor, extra = {}) => ({
  codigo, descricao: `RUBRICA ${codigo}`, tipo: 'desconto', natureza, valor, ...extra,
});
const slip = (disponibilidade, rubricas, tipo = 'mensal') => ({
  competencia: disponibilidade.slice(0, 7), tipo, disponibilidade, liquido: 100000,
  rubricas: [{ codigo: '1', descricao: 'SALARIO', tipo: 'vencimento', natureza: 'provento',
    valor: 900000 }, ...rubricas],
});
const DEDUCTIONS = [
  rubric('10', 'consignado', 50000, { conta: 'loan' }), rubric('11', 'contribuicao', 3000),
  rubric('12', 'saude', 4000), rubric('13', 'outro', 500), rubric('14', 'previdencia', 7000),
  rubric('15', 'imposto', 90000), rubric('16', 'compensacao', 1234),
];

/** As linhas saem das MESMAS parcelas do relatório.
 * @param {any[]} payslips @param {Record<string, any>} [options] */
function linesOf(payslips, { pension, ...input } = {}) {
  const payroll = buildPayrollMonth({ payslips, month: '2026-03', ...input });
  const missing = pension ?? payroll.regularInvestment;
  const lines = payslipLines({
    month: '2026-03', today: '2026-03-31', fixed: payroll.fixed, pension: missing, payslips,
    destinations: payrollRubrics(payroll, [missing]).destinations,
  });
  return { lines, fixed: payroll.fixed };
}
const sumOf = (lines, group) => 0 - lines.filter(l => l.groupId === group)
  .reduce((total, l) => total + l.amount, 0);

const contractsDoc = { contas: { loan: { contrato: { numero: '1' }, prestacoes: [
  { numero: 1, vencimento: '2026-03-05', pagamento: '2026-03-05', prestacao: 50000,
    amortizacao: 38000, juros: 12000 },
] } } };

describe('linhas do holerite', () => {
  test('consignado sem composição: fora das despesas, e o grupo soma a fatia', () => {
    const { lines, fixed } = linesOf([slip('2026-03-05', DEDUCTIONS)]);
    assert.equal(sumOf(lines, EXPENSE_GROUP), fixed.total);
    assert.equal(fixed.total, 7500);
    assert.equal(sumOf(lines, UNKNOWN_LOAN_GROUP), 50000);
    assert.equal(sumOf(lines, AMORTIZATION_GROUP), 0);
    assert.equal(sumOf(lines, PENSION_GROUP), 7000);
    assert.equal(lines.filter(l => l.groupId === UNKNOWN_LOAN_GROUP).length, 1);
  });

  test('consignado com composição conhecida: juros nas despesas, principal à parte', () => {
    const { lines, fixed } = linesOf([slip('2026-03-05', DEDUCTIONS)],
      { correctionCharges: new Map([['loan', 12000]]) });
    assert.equal(sumOf(lines, EXPENSE_GROUP), fixed.total);
    assert.equal(fixed.total, 19500);
    assert.equal(sumOf(lines, AMORTIZATION_GROUP), 38000);
    assert.equal(sumOf(lines, UNKNOWN_LOAN_GROUP), 0);
  });

  test('encargos já lançados em despesa não reaparecem e o principal é separado', () => {
    const { lines, fixed } = linesOf([slip('2026-03-05', DEDUCTIONS)],
      { loanPayments: [{ accountId: 'loan', date: 20260305, amount: 50000, expenseCategory: 'charges' }], contractsDoc });
    assert.equal(sumOf(lines, EXPENSE_GROUP), fixed.total);
    assert.equal(fixed.consignado, 0);
    assert.equal(sumOf(lines, AMORTIZATION_GROUP), 38000);
    assert.equal(sumOf(lines, UNKNOWN_LOAN_GROUP), 0);
  });

  test('previdência lançada em parte vira uma linha só, com o que falta; lançada, nenhuma', () => {
    const payslips = [slip('2026-03-05', [rubric('14', 'previdencia', 7000),
      rubric('17', 'previdencia', 1000)])];
    const partial = linesOf(payslips, { pension: 1000 }).lines;
    assert.deepEqual(partial.map(l => [l.groupId, l.amount, l.labelKey]),
      [[PENSION_GROUP, -1000, 'pension']]);
    assert.deepEqual(linesOf(payslips, { pension: 0 }).lines, []);
  });

  test('dois holerites no mês: ids únicos e estáveis, data de cada pagamento', () => {
    const payslips = [slip('2026-03-05', DEDUCTIONS),
      slip('2026-03-20', DEDUCTIONS, 'adiantamento')];
    const { lines, fixed } = linesOf(payslips);
    assert.equal(sumOf(lines, EXPENSE_GROUP), fixed.total);
    assert.equal(new Set(lines.map(l => l.id)).size, lines.length);
    assert.deepEqual(linesOf(payslips).lines.map(l => l.id), lines.map(l => l.id));
    assert.deepEqual([...new Set(lines.filter(l => l.rubric === 'RUBRICA 12').map(l => l.date))],
      ['2026-03-05', '2026-03-20']);
  });

  test('consignado e previdência levam a data de um holerite regular, não a do PLR', () => {
    const { lines } = linesOf([slip('2026-03-05', DEDUCTIONS),
      slip('2026-03-20', DEDUCTIONS, 'plr')], { pension: 1000 });
    assert.deepEqual(lines.filter(l => l.labelKey === 'unknown' || l.labelKey === 'pension')
      .map(l => [l.labelKey, l.date]), [['pension', '2026-03-05'], ['unknown', '2026-03-05']]);
  });

  test('linha é somente leitura, da conta Holerite, negativa e sem imposto', () => {
    const [line] = linesOf([slip('2026-03-05', [rubric('12', 'saude', 4000),
      rubric('15', 'imposto', 9)])]).lines;
    assert.deepEqual(
      { ...line, id: undefined },
      { id: undefined, date: '2026-03-05', amount: -4000, accountId: 'holerite:conta',
        accountName: 'Holerite', flowKind: 'holerite', readOnly: true, editable: false,
        offBudget: false, currency: 'BRL', groupId: EXPENSE_GROUP, rubric: 'RUBRICA 12',
        labelKey: null });
    assert.match(line.id, /^holerite:2026-03:/);
  });

  test('o que as rubricas não cobrem vai para juros e encargos, nunca some', () => {
    const lines = payslipLines({
      month: '2026-03', today: '2026-03-31', pension: 0, payslips: [slip('2026-03-05', [])],
      fixed: { consignado: 0, total: 101, consignadoPrincipal: 0, consignadoSemComposicao: 0 },
      destinations: { contribuicao: [], saude: [], outro: [], investment: [] },
    });
    assert.deepEqual(lines.map(l => [l.amount, l.labelKey, l.groupId]),
      [[-101, 'charges', EXPENSE_GROUP]]);
  });

  test('mês sem holerite não tem linha', () => {
    assert.deepEqual(linesOf([]).lines, []);
  });
});

describe('linhas do holerite a partir do relatório mensal', () => {
  const fixture = require('./_grade-holerite-fixture.js');
  const { buildAllocationSummary } = require('../actual/insights.js');
  const linesFor = (report, payslips) => payslipLinesFromReport(report,
    { month: fixture.MONTH, today: '2026-10-15', payslips });
  const expenseOf = report => buildAllocationSummary(report).monthResult.expense;

  /** @type {Array<[string, {loans?: Record<string, number[]>}]>} */
  const cases = [
    ['composição desconhecida', {}],
    ['já lançado no orçamento', { loans: { loan: [-10_000] } }],
  ];
  for (const [name, spec] of cases) {
    test(`grupo de despesas soma a fatia do Dashboard: ${name}`, () => {
      const payslip = fixture.mensal();
      payslip.rubricas.find(r => r.natureza === 'consignado').conta = 'loan';
      const input = { credits: [600_000], rent: 100_000, ...spec };
      const report = fixture.report({ ...input, payslips: fixture.doc(payslip) });
      const lines = linesFor(report, [payslip]);
      // A fatia é a despesa do Resultado menos a das transações (a do mesmo banco sem holerite).
      const slice = expenseOf(report) - expenseOf(fixture.report(input));
      assert.equal(sumOf(lines, EXPENSE_GROUP), slice);
      assert.equal(sumOf(lines, PENSION_GROUP), 190_000);
      assert.equal(sumOf(lines, UNKNOWN_LOAN_GROUP), spec.loans ? 0 : 10_000);
    });
  }

  test('previdência já lançada como aporte não reaparece', () => {
    const payslip = fixture.mensal();
    const report = fixture.report({ credits: [600_000], rent: 100_000, contribution: 190_000,
      contas: [{ id: 'inv', papel: 'previdencia' }], payslips: fixture.doc(payslip) });
    assert.equal(sumOf(linesFor(report, [payslip]), PENSION_GROUP), 0);
  });

  describe('Envelope com crédito sem categoria: a fatia é a soma das linhas', () => {
    const CREDIT = 50_000;
    const input = { mode: 'envelope', rent: 100_000 };
    // Despesa das transações, com sinal, como o fluxo do Dashboard soma.
    const transactions = input.rent - CREDIT;
    const sliceOf = report => expenseOf(report) - transactions;

    test('com contribuição e saúde descontadas', () => {
      const payslip = fixture.mensal();
      const report = fixture.report({ ...input, credits: [600_000, [CREDIT, null]],
        payslips: fixture.doc(payslip) });
      assert.equal(sumOf(linesFor(report, [payslip]), EXPENSE_GROUP), 200_000);
      assert.equal(sliceOf(report), 200_000);
      const summary = buildAllocationSummary(report);
      assert.equal(summary.monthResult.expense, report.expenses.total);
      assert.equal(summary.expenses.total, report.expenses.total);
      assert.equal(summary.expenses.uncategorized, -CREDIT);
      assert.equal(summary.parcels.other, report.expenses.other);
    });

    test('só PLR, sem despesa descontada: a fatia não aparece', () => {
      const payslip = fixture.plr();
      const report = fixture.report({ ...input, credits: [300_000, [CREDIT, null]],
        payslips: fixture.doc(payslip) });
      assert.equal(sumOf(linesFor(report, [payslip]), EXPENSE_GROUP), 0);
      assert.equal(sliceOf(report), 0);
    });
  });

  test('relatório sem folha não tem linha', () => {
    assert.deepEqual(linesFor({}, []), []);
  });
});
