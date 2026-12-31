'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildAllocationSummary, fetchMonthlySpendingReport } = require('../actual/insights.js');
const { readAnnualSummary } = require('../actual/resumo-anual.js');
const { fetchCashMonth } = require('../actual/cash-month.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { fechoDaFolha } = require('../actual/grade-folha.js');
const { categoriasPorPilar, reconciliarRealizadoFixos } = require('../actual/categoria-pilar.js');
const { effectsOfMonth } = require('../actual/holerite-efeitos.js');
const { loanPaymentCandidates } = require('../actual/consignado-lancado.js');
const { MONTH, PLAN, budget, doc, gradeOf, rub, slip } = require('./_grade-holerite-fixture.js');

const DAY = 20260830;
const CONTRACTS = { contas: Object.fromEntries([['loan', 70_000], ['other', 10_000]].map(([id, juros]) =>
  [id, { contrato: { numero: id }, prestacoes: [{ vencimento: '2026-08-30', juros,
    correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0 }] }])) };
const loan = (accountId, amount) => ({ ...rub(accountId, 'desconto', amount, 'consignado'), conta: accountId });
/** @returns {import('../actual/holerite.js').Payslip} */
const slipOf = two => /** @type {any} */ (slip('mensal', '2026-08-30', [
  rub('salário', 'vencimento', 1_000_000, 'provento'),
  rub('imposto', 'desconto', 150_000, 'imposto'),
  rub('contribuição', 'desconto', 12_000, 'contribuicao'),
  rub('previdência', 'desconto', 28_000, 'previdencia'),
  loan('loan', 100_000), ...(two ? [loan('other', 50_000)] : []),
]));

/** @type {Array<[string, Record<string, any[]>, number, number, boolean?]>} */
const cases = [
  ['renovação no dia do crédito', { loan: [1_000_000] }, 0, 0],
  ['renovação e boleto avulso no dia do crédito', { loan: [1_000_000, [-30_000, DAY, 'c-xfer', 'Boleto avulso']] }, 0, 0],
  ['amortização extraordinária no valor da prestação', { loan: [[-100_000, DAY, 'c-xfer', 'Amortização extraordinária']] }, 0, 0],
  ['débito menor sem identificação da parcela', { loan: [-30_000] }, 0, 0],
  ['liquidação de valor maior', { loan: [-110_000] }, 0, 0],
  ['valor exato em outro dia', { loan: [[-100_000, 20260829]] }, 0, 0],
  ['parcela lançada como transferência', { loan: [-100_000] }, 100_000, 0],
  ['parcela lançada em categoria de despesa', { loan: [[-100_000, DAY, 'c-fix']] }, 100_000, 70_000],
  ['parcela lançada parcialmente como despesa', { loan: [[-20_001, DAY, 'c-fix', 'Parte da parcela']] }, 20_001, 20_001],
  ['parcela lançada parcialmente como transferência', { loan: [[-12_345, DAY, 'c-xfer', 'Parte da parcela']] }, 12_345, 0],
  ['dois consignados, renovação em uma só conta', { loan: [1_000_000] }, 0, 0, true],
  ['dois consignados, parcela lançada em uma só conta', { loan: [-100_000] }, 100_000, 0, true],
];

for (const [name, loans, recorded, postedCharges, two] of cases) {
  test(name, t => {
    const payslip = slipOf(two);
    const db = budget({ credits: [[payslip.liquido, 'c-inc', DAY]], rent: 0, loans });
    t.after(() => db.close());
    // A categoria de transferência tem precedência sobre a flag de receita do grupo.
    db.exec("UPDATE category_groups SET is_income = 1 WHERE id = 'g-xfer'");
    const report = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: PLAN,
      referenceDate: new Date(2026, 9, 15), payslipDoc: doc(payslip), contractsDoc: CONTRACTS,
      conditionsDoc: null, includeAccounts: false });
    const { monthResult } = buildAllocationSummary(report);
    const { fixed } = report.payroll;
    const charges = two ? 80_000 : 70_000;
    const principal = two ? 70_000 : 30_000;
    assert.equal(report.income.payroll.regularLoanRecorded, recorded);
    assert.equal(report.income.receivedRaw, payslip.liquido);
    assert.equal(fixed.consignado, charges - postedCharges);
    assert.equal(monthResult.expense, charges + 12_000);
    assert.equal(monthResult.consignadoPrincipal, principal);
    assert.equal(monthResult.result, 850_000 - charges - 12_000);
    assert.equal(monthResult.income - payslip.liquido, monthResult.expense + principal + report.investimento.payroll);
    assert.equal(payslip.totalVencimentos - payslip.liquido,
      monthResult.expense + principal + report.investimento.payroll + 150_000);
    const closing = fechoDaFolha(report);
    assert.equal(closing.terms.some(term => term.key === 'unexplained'), false);
    assert.equal(closing.terms.reduce((sum, term) => sum + term.amount, 0), closing.retained);

    const loanPayments = loanPaymentCandidates(db, { from: 20260801, to: 20260901 });
    const effects = effectsOfMonth({ payslips: [payslip], month: MONTH, naturezas: {},
      evidence: { contas: [], contractsDoc: CONTRACTS, fgtsStatement: null,
        months: { [MONTH]: { loanPayments, aportes: [], investmentAccountId: null } } } }).get(payslip);
    const row = effects.rubricas.find(row => row.rubrica === 'loan');
    assert.equal(row.valorReconhecido ?? 0, recorded);
    assert.equal(row.composicao.principal, 30_000);
    assert.equal(row.composicao.juros, 70_000);
    assert.equal(effects.ponte.rendaEconomica, monthResult.income);
  });
}

test('renovação sem composição conhecida conserva o valor total da parcela', t => {
  const payslip = slipOf(false);
  const db = budget({ credits: [[payslip.liquido, 'c-inc', DAY]], rent: 0, loans: { loan: [1_000_000] } });
  t.after(() => db.close());
  const report = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: PLAN,
    referenceDate: new Date(2026, 9, 15), payslipDoc: doc(payslip), contractsDoc: null, conditionsDoc: null, includeAccounts: false });
  const { monthResult } = buildAllocationSummary(report);
  assert.equal(monthResult.consignadoSemComposicao, 100_000);
  assert.equal(report.income.payroll.regularLoanRecorded, 0);
  assert.equal(monthResult.income - payslip.liquido,
    monthResult.expense + monthResult.consignadoSemComposicao + report.investimento.payroll);
});

function categorizedLoanReport(t, payslip, loans, contractsDoc) {
  const db = budget({ credits: [[payslip.liquido, 'c-inc', DAY]], rent: 0, loans });
  t.after(() => db.close());
  db.exec("INSERT INTO categories (id, name, cat_group) VALUES ('c-extra', 'Amortização', 'g-fix')");
  const report = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: PLAN,
    referenceDate: new Date(2026, 9, 15), payslipDoc: doc(payslip), contractsDoc,
    conditionsDoc: null, includeAccounts: false, annualFacts: true });
  const { monthResult } = buildAllocationSummary(report);
  const categories = report.categoryFacts.filter(row => row.kind === 'expense');
  assert.equal(categories.reduce((sum, row) => sum + row.actual, report.fixos.payroll.total), monthResult.expense);
  assert.equal(monthResult.income - monthResult.expense, monthResult.result);
  return { report, monthResult, spent: id => categories.find(row => row.id === id)?.actual };
}

test('parcela sem composição lançada em despesa permanece integralmente na categoria', t => {
  const payslip = slipOf(false);
  const { report, monthResult, spent } = categorizedLoanReport(t, payslip, { loan: [[-100_000, DAY, 'c-fix']] }, null);
  assert.equal(spent('c-fix'), 100_000);
  assert.equal(monthResult.expense, 112_000);
  assert.equal(monthResult.consignadoPrincipal, 0);
  assert.equal(monthResult.cash, payslip.liquido);
  const fixed = reconciliarRealizadoFixos(report, categoriasPorPilar(report).fixos);
  assert.ok(fixed.reasons.includes('consignado_sem_composicao'));
  const closing = fechoDaFolha(report);
  assert.equal(closing.terms.find(term => term.key === 'loanRecorded')?.amount, 100_000);
  assert.equal(closing.terms.some(term => term.key === 'unexplained'), false);
});

test('composição parcial preserva os encargos conhecidos e a parte sem composição lançada', t => {
  const payslip = slipOf(true);
  const { report, monthResult, spent } = categorizedLoanReport(t, payslip, {
    loan: [[-100_000, DAY, 'c-fix']], other: [[-20_001, DAY, 'c-extra']],
  }, { contas: { loan: CONTRACTS.contas.loan } });
  assert.equal(spent('c-fix'), 70_000);
  assert.equal(spent('c-extra'), 20_001);
  assert.equal(monthResult.expense, 102_001);
  assert.equal(monthResult.consignadoPrincipal, 30_000);
  assert.equal(monthResult.consignadoSemComposicao, 29_999);
  assert.equal(monthResult.cash, payslip.liquido);
  assert.equal(fechoDaFolha(report).terms.some(term => term.key === 'unexplained'), false);
});

for (const amortizationDate of [20260812, 20260831]) {
  test(`parcela exata tem precedência sobre amortização de ${amortizationDate}`, t => {
    const { monthResult, spent } = categorizedLoanReport(t, slipOf(false), {
      loan: [[-100_000, DAY, 'c-fix'], [-500_000, amortizationDate, 'c-extra']],
    }, CONTRACTS);
    assert.equal(spent('c-extra'), 500_000);
    assert.equal(spent('c-fix'), 70_000);
    assert.equal(monthResult.expense, 582_000);
  });
}

function slipWithTwoRubrics() {
  const base = slipOf(false);
  return { ...base, rubricas: [
    ...base.rubricas.filter(r => r.natureza !== 'consignado'),
    { ...loan('loan', 60_000), codigo: 'contrato-60' },
    { ...loan('loan', 40_000), codigo: 'contrato-40' },
  ] };
}

test('débitos exatos de duas rubricas na mesma conta têm precedência sobre amortização', t => {
  const { monthResult, spent } = categorizedLoanReport(t, slipWithTwoRubrics(), {
    loan: [[-500_000, 20260812, 'c-extra'], [-60_000, DAY, 'c-fix'], [-40_000, DAY, 'c-fix']],
  }, CONTRACTS);
  assert.equal(spent('c-extra'), 500_000);
  assert.equal(spent('c-fix'), 70_000);
  assert.equal(monthResult.expense, 582_000);
});

/** @type {Array<[string, any[], number, boolean?]>} */
const inexactExpenseCases = [
  ['um centavo a mais em outra data', [[-100_001, 20260829, 'c-fix']], 1],
  ['mora no dia da folha', [[-101_500, DAY, 'c-fix']], 1_500],
  ['mora em outra data com descrição de parcela', [[-101_500, 20260829, 'c-fix', 'Parcela com mora']], 1_500],
  ['duas partes com evidência de parcela', [
    [-40_000, 20260829, 'c-fix', 'Parte da prestação'], [-61_500, DAY, 'c-fix'],
  ], 1_500],
  ['duas rubricas na mesma conta com um débito exato', [
    [-60_000, 20260829, 'c-fix'], [-40_001, 20260829, 'c-fix'],
  ], 1, true],
  ['estorno parcial no mês', [
    [-101_500, DAY, 'c-fix'], [1_000, 20260831, 'c-fix', 'Estorno'],
  ], 500],
];

for (const [name, entries, excess, twoRubrics] of inexactExpenseCases) {
  for (const amortizationDate of [20260812, 20260831]) {
    test(`parcela de valor diferente (${name}), amortização em ${amortizationDate}`, t => {
      const payslip = twoRubrics ? slipWithTwoRubrics() : slipOf(false);
      const { monthResult, spent } = categorizedLoanReport(t, payslip, {
        loan: [[-500_000, amortizationDate, 'c-extra'], ...entries],
      }, CONTRACTS);
      assert.equal(monthResult.expense, 582_000 + excess);
      assert.equal(spent('c-extra'), 500_000);
      assert.equal(spent('c-fix'), 70_000 + excess);
    });
  }
}

test('descrição de pagamento avulso afasta a evidência da data e do valor próximo', t => {
  const { monthResult, spent } = categorizedLoanReport(t, slipOf(false), {
    loan: [[-100_001, DAY, 'c-extra', 'Boleto avulso'], [-101_500, DAY, 'c-fix']],
  }, CONTRACTS);
  assert.equal(monthResult.expense, 183_501);
  assert.equal(spent('c-extra'), 100_001);
  assert.equal(spent('c-fix'), 71_500);
});

/** @type {Array<[string, any[], any[]]>} */
const closestCases = [
  ['sem descrição nem data da folha', [-500_000, 20260812, 'c-extra'], [-101_500, 20260829, 'c-fix']],
  ['amortização que cita a parcela', [-500_000, 20260812, 'c-extra', 'Amortização para reduzir a parcela'], [-101_500, DAY, 'c-fix']],
  ['amortização no dia da folha', [-500_000, DAY, 'c-extra'], [-101_500, 20260805, 'c-fix']],
];

for (const [name, extra, installment] of closestCases) {
  test(`o valor mais próximo identifica a parcela: ${name}`, t => {
    const { monthResult, spent } = categorizedLoanReport(t, slipOf(false), { loan: [extra, installment] }, CONTRACTS);
    assert.equal(monthResult.expense, 583_500);
    assert.equal(spent('c-extra'), 500_000);
    assert.equal(spent('c-fix'), 71_500);
  });
}

for (const [first, second] of [[-40_000, -60_000], [-40_000, -61_500], [-50_000, -50_001]]) {
  for (const extraDate of [20260805, 20260820]) {
    test(`parcela em partes ${first} e ${second} vence amortização próxima em ${extraDate}`, t => {
      const { monthResult, spent } = categorizedLoanReport(t, slipOf(false), {
        loan: [[-120_000, extraDate, 'c-extra'], [first, DAY, 'c-fix', 'Parcela 1/2'], [second, DAY, 'c-fix', 'Parcela 2/2']],
      }, CONTRACTS);
      const paid = -first - second;
      assert.equal(spent('c-extra'), 120_000);
      assert.equal(spent('c-fix'), 70_000 + paid - 100_000);
      assert.equal(monthResult.expense, 202_000 + paid - 100_000);
    });
  }
}

test('débito totalmente estornado não atrai o reconhecimento para a categoria dele', t => {
  const { monthResult, spent } = categorizedLoanReport(t, slipOf(false), { loan: [
    [-100_001, 20260812, 'c-extra'], [100_001, 20260813, 'c-extra', 'Estorno'], [-500_000, 20260814, 'c-extra'],
    [-101_500, 20260829, 'c-fix'],
  ] }, CONTRACTS);
  assert.equal(spent('c-extra'), 500_000);
  assert.equal(spent('c-fix'), 71_500);
  assert.equal(monthResult.expense, 583_500);
});

test('valores igualmente distantes são desempatados pela descrição da parcela', t => {
  const { monthResult, spent } = categorizedLoanReport(t, slipOf(false), {
    loan: [[-101_500, 20260812, 'c-extra'], [-101_500, 20260829, 'c-fix', 'Parcela com mora']],
  }, CONTRACTS);
  assert.equal(monthResult.expense, 185_000);
  assert.equal(spent('c-extra'), 101_500);
  assert.equal(spent('c-fix'), 71_500);
});

/** @type {Array<[string, any[], number, number, boolean?]>} */
const monthlyCases = [
  ['débito descrito como liquidação de parcela', [[-100_000, DAY, 'c-fix', 'Liquidação de parcela']], 100_000, 0],
  ['débito descrito como refinanciamento', [[-100_000, DAY, 'c-fix', 'Contrato de refinanciamento']], 100_000, 0],
  ['débito descrito como parcela via boleto', [[-100_000, DAY, 'c-fix', 'Parcela via boleto']], 100_000, 0],
  ['parcela e amortização à parte', [[-100_000, DAY, 'c-fix'], [-500_000, 20260812, 'c-fix', 'Amortização']],
    100_000, 500_000],
  ['dois débitos iguais e um estorno', [
    [-100_000, DAY, 'c-fix'], [-100_000, DAY, 'c-fix'], [100_000, 20260831, 'c-fix', 'Estorno'],
  ], 100_000, 0],
  ['crédito de renovação na categoria de despesa, sem débito', [[1_000_000, DAY, 'c-fix']], 0, -1_000_000],
  ['despesa em outro dia do mês', [[-100_000, 20260829, 'c-fix']], 100_000, 0],
  ['despesa com um centavo a mais', [[-100_001, DAY, 'c-fix']], 100_000, 1],
  ['dois contratos na mesma conta, em dois débitos', [[-60_000, DAY, 'c-fix'], [-40_000, DAY, 'c-fix']], 100_000, 0, true],
  ['estorno integral na categoria de despesa', [[-100_000, DAY, 'c-fix'], [100_000, 20260831, 'c-fix']], 0, 0],
  ['estorno parcial na categoria de despesa', [[-100_000, DAY, 'c-fix'], [40_000, 20260831, 'c-fix']], 60_000, 0],
  ['um estorno integral para dois débitos', [
    [-60_000, DAY, 'c-fix'], [-40_000, DAY, 'c-fix'], [100_000, 20260831, 'c-fix'],
  ], 0, 0, true],
  ['estorno parcial no mês de renovação', [
    [-100_000, DAY, 'c-fix'], [40_000, 20260831, 'c-fix', 'Estorno'], [60_000, 20260831, 'c-xfer', 'Crédito de renovação'],
  ], 60_000, 0],
];

for (const [name, entries, recorded, excess, split] of monthlyCases) {
  test(name, t => {
    const payslip = split ? slipWithTwoRubrics() : slipOf(false);
    const db = budget({ credits: [[payslip.liquido, 'c-inc', DAY]], rent: 0, loans: { loan: entries } });
    t.after(() => db.close());
    const report = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: PLAN,
      referenceDate: new Date(2026, 9, 15), payslipDoc: doc(payslip), contractsDoc: CONTRACTS,
      conditionsDoc: null, includeAccounts: false });
    const { monthResult } = buildAllocationSummary(report);
    assert.equal(report.income.payroll.regularLoanRecorded, recorded);
    assert.equal(report.income.receivedRaw, payslip.liquido);
    assert.equal(report.payroll.fixed.consignado, 70_000 - Math.min(70_000, recorded));
    assert.equal(monthResult.expense, 70_000 + 12_000 + excess);
    assert.equal(monthResult.consignadoPrincipal, 30_000);
    assert.equal(monthResult.result, 850_000 - 70_000 - 12_000 - excess);
    assert.equal(monthResult.income - monthResult.expense - monthResult.consignadoPrincipal - monthResult.aportes,
      monthResult.cash);
    assert.equal(monthResult.cash, payslip.liquido - excess);
    const closing = fechoDaFolha(report);
    assert.equal(closing.terms.some(term => term.key === 'unexplained'), false);
    assert.equal(closing.terms.reduce((sum, term) => sum + term.amount, 0), closing.retained);
    assert.equal(payslip.totalVencimentos - payslip.liquido,
      monthResult.expense - excess + monthResult.consignadoPrincipal + report.investimento.payroll + 150_000);

    const loanPayments = loanPaymentCandidates(db, { from: 20260801, to: 20260901 });
    const effects = effectsOfMonth({ payslips: [payslip], month: MONTH, naturezas: {},
      evidence: { contas: [], contractsDoc: CONTRACTS, fgtsStatement: null,
        months: { [MONTH]: { loanPayments, aportes: [], investmentAccountId: null } } } }).get(payslip);
    const rows = effects.rubricas.filter(row => row.economic === 'debtService');
    assert.equal(rows.reduce((sum, row) => sum + (row.valorReconhecido ?? 0), 0), recorded);
    assert.equal(rows.reduce((sum, row) => sum + (row.consignadoDespesaCaixa ?? 0), 0), recorded);
    assert.equal(rows.reduce((sum, row) => sum + row.composicao.principal, 0), 30_000);
    assert.equal(rows.reduce((sum, row) => sum + row.composicao.juros, 0), 70_000);
  });
}

test('débito em outro dia: a mesma despesa e o mesmo resultado em todas as leituras', async t => {
  const payslip = slipOf(false);
  const db = budget({ credits: [[payslip.liquido, 'c-inc', DAY]], rent: 0,
    loans: { loan: [[-100_000, 20260812, 'c-fix', 'Liquidação de parcela']] } });
  t.after(() => db.close());
  db.exec(`ALTER TABLE transactions ADD COLUMN starting_balance_flag INTEGER DEFAULT 0;
    ALTER TABLE transactions ADD COLUMN raw_synced_data TEXT;
    ALTER TABLE transactions ADD COLUMN financial_id TEXT;
    ALTER TABLE transactions ADD COLUMN schedule TEXT;
    ALTER TABLE v_schedules ADD COLUMN id TEXT;
    ALTER TABLE v_schedules ADD COLUMN name TEXT;
    ALTER TABLE payees ADD COLUMN tombstone INTEGER DEFAULT 0;`);
  const referenceDate = new Date(2026, 9, 15);
  const sources = { planConfig: PLAN, payslipDoc: doc(payslip), contractsDoc: CONTRACTS, conditionsDoc: null };
  const report = fetchMonthlySpendingReport(MONTH, db, 0, { ...sources, referenceDate, includeAccounts: false });
  const { expense, result } = buildAllocationSummary(report).monthResult;
  assert.deepEqual([expense, result], [82_000, 768_000]);

  const [grade] = gradeOf(report).months;
  assert.deepEqual([grade.despesa, grade.saldo + grade.aportes], [expense, result]);

  const annual = readAnnualSummary(db, 2026, { ...sources, asOf: '2026-10-15', history: {},
    indicators: { series: {} }, profiles: {} });
  const august = annual.months.find(row => row.month === MONTH);
  assert.deepEqual([august.expense, august.result], [expense, result]);

  const loanPayments = loanPaymentCandidates(db, { from: 20260801, to: 20260901 });
  const mcp = await runTool(/** @type {any} */ ({ ...fakeSources(), today: () => '2026-10-15',
    forecast: async () => ({ budgetMode: 'tracking', budgetCoverage: [true], aporteCatIds: [], currentMo: 202610,
      months: [], buckets: [], kpis: { saldoBase: 0, saldoHoje: 0, saldoFimAno: 0, saldo12m: 0 } }),
    cashMonth: async month => fetchCashMonth(month, referenceDate, db),
    payslips: async () => sources.payslipDoc,
    payrollEvidence: async () => ({ contas: [], contractsDoc: CONTRACTS, fgtsStatement: {},
      months: { [MONTH]: { loanPayments, aportes: [], investmentAccountId: null } } }),
  }), 'comparar_orcado_previsto_realizado', { de: MONTH, ate: MONTH, visao: 'ambas' });
  const economic = mcp.rows[0].economica.realizado;
  assert.deepEqual([economic.despesa.valor * 100, economic.resultado.valor * 100], [expense, result]);
});
