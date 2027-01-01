'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fetchDebtServiceForMonth } = require('../actual/comprometimento.js');
const { invalidateBudgetDbPathCache } = require('../actual/db.js');
const { performance } = require('node:perf_hooks');
const { PLAN, budget, rub, slip, doc } = require('./_grade-holerite-fixture.js');
const config = require('../config/config.js');
const { parseIso } = require('../lib/dates.js');
const { buildAllocationSummary, fetchMonthlySpendingReport } = require('../actual/insights.js');
const { _monthResultFromReport } = require('../actual/big4.js');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');
const { _summarizeMonth } = require('../actual/historico.js');
const { buildContributionIndicators } = require('../web/relatorios-model.js');
const { accountType } = require('../actual/account-type.js');
const { fetchAnnualSummary, readAnnualSummary } = require('../actual/resumo-anual.js');
const { annualWealth, readMonthlyWealth, readWealthAccounts } = require('../actual/resumo-anual-patrimonio.js');
const { plan } = require('../daemon/mcp-plano.js');
const { compositionView } = require('../web/plano-model.js');
const { fechoDaFolha } = require('../actual/grade-folha.js');
const { buildAnnualReviewDocument } = require('../email/annual-review.js');
const { createLocaleContext } = require('../lib/i18n.js');

const YEAR = 2024;
const END = '2024-12-31';
const planConfig = { ...PLAN, contas: [
  { id: 'a1', papel: 'corrente', chequeEspecial: 10_000 },
  { id: 'inv', papel: 'investimento' },
  { id: 'loan', papel: 'emprestimo' },
  { id: 'reserve', papel: 'reserva' },
] };
const options = { asOf: END, payslipDoc: null, contractsDoc: null, conditionsDoc: null,
  planConfig, history: {}, indicators: { series: {} }, profiles: {} };
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

function fixture(t) {
  const db = budget({ credits: [], rent: 0 });
  t.after(() => db.close());
  db.exec(`
    DELETE FROM transactions;
    ALTER TABLE transactions ADD COLUMN starting_balance_flag INTEGER DEFAULT 0;
    ALTER TABLE transactions ADD COLUMN raw_synced_data TEXT;
    ALTER TABLE transactions ADD COLUMN financial_id TEXT;
    ALTER TABLE transactions ADD COLUMN schedule TEXT;
    ALTER TABLE v_schedules ADD COLUMN id TEXT;
    ALTER TABLE v_schedules ADD COLUMN name TEXT;
    ALTER TABLE payees ADD COLUMN tombstone INTEGER DEFAULT 0;
    INSERT INTO accounts (id,name,offbudget) VALUES ('loan','Empréstimo',1), ('reserve','Reserva',1);
    INSERT INTO categories (id,name,cat_group,tombstone) VALUES ('old','Aluguel antigo','g-fix',1);
    INSERT INTO categories (id,name,cat_group,hidden) VALUES ('hidden','Tarifas','g-fix',1);
    INSERT INTO category_mapping VALUES ('old','c-fix');
  `);
  const insert = db.prepare(`INSERT INTO transactions (id, date, amount, category, acct, transferred_id,
    starting_balance_flag, raw_synced_data) VALUES (?,?,?,?,?,?,?,?)`);
  let id = 0;
  /** @param {number} date @param {number} amount @param {string|null} [category]
   * @param {string} [account] @param {string|null} [peer] @param {number} [opening]
   * @param {string|null} [raw] @param {string|null} [key] */
  const tx = (date, amount, category = null, account = 'a1', peer = null, opening = 0, raw = null, key = null) =>
    insert.run(key ?? String(++id), date, amount, category, account, peer, opening, raw);
  const pair = (date, amount, account, key) => {
    tx(date, amount, null, 'a1', key + '-peer', 0, null, key);
    tx(date, -amount, null, account, key, 0, null, key + '-peer');
  };
  return { db, tx, pair };
}

function payment(month, amount, type = 'mensal', extra = []) {
  const item = slip(type, month + '-15', [rub('Salário base', 'vencimento', amount, 'provento'), ...extra]);
  return { ...item, competencia: month };
}

function proveParity(db, annual, overrides) {
  for (const row of annual.months.filter(row => !row.reason)) {
    const report = fetchMonthlySpendingReport(row.month, db, 0, { includeAccounts: false, includeTransactions: false,
      planConfig: overrides.planConfig, payslipDoc: overrides.payslipDoc, contractsDoc: overrides.contractsDoc, conditionsDoc: null,
      referenceDate: parseIso(overrides.asOf), budgetSnapshot: overrides.snapshots?.get(row.month) });
    const expected = buildAllocationSummary(report, { isCurrentMonth: report.regime === 'current' }).monthResult;
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(row[key], value, row.month + ' ' + key);
  }
}

for (const withExtra of [false, true]) {
  test(`previdência em folha ${withExtra ? 'regular e extraordinária' : 'regular'} com e sem conta de investimento`, async t => {
    const { db, tx } = fixture(t);
    const month = '2024-08';
    const regular = payment(month, 1_150_000, 'mensal', [
      rub('IR', 'desconto', 50_000, 'imposto'), rub('Previdência', 'desconto', 100_000, 'previdencia'),
    ]);
    tx(20240815, 1_000_000, 'c-inc');
    const extra = payment(month, 230_000, 'plr', [rub('Previdência', 'desconto', 30_000, 'previdencia')]);
    if (withExtra) tx(20240815, 200_000, 'c-bonus');
    const payslipDoc = withExtra ? doc(regular, extra) : doc(regular);
    const extraIncome = withExtra ? 200_000 : 0;
    const extraPension = withExtra ? 30_000 : 0;
    const leftovers = [];
    for (const configured of [true, false]) {
      const settings = { ...planConfig, savingsAccountName: 'Reserva',
        investmentAccountName: configured ? 'Investimentos' : '',
        contas: planConfig.contas.filter(account => configured || account.papel !== 'investimento') };
      const report = fetchMonthlySpendingReport(month, db, 0, { ...options, planConfig: settings, payslipDoc,
        includeAccounts: false, includeTransactions: false, referenceDate: parseIso(END) });
      const allocation = buildAllocationSummary(report);
      const data = { ...report, allocation, expenses: allocation.expenses };
      const annual = readAnnualSummary(db, YEAR, { ...options, planConfig: settings, payslipDoc });

      assert.equal(allocation.incomeBasis, 1_100_000);
      assert.equal(allocation.expenses.total, 0);
      assert.equal(allocation.extraordinaryIncome, extraIncome);
      assert.equal(allocation.signedUses, 100_000);
      assert.equal(allocation.incomeBasis, allocation.signedUses + allocation.unallocated - extraIncome);
      assert.equal(allocation.monthResult.cash, 1_000_000 + extraIncome);
      leftovers.push(allocation.unallocated);
      assert.deepEqual(annual.transfers.contributions, { in: 0, out: 0, payroll: 100_000,
        payrollExtraordinary: extraPension });
      const view = compositionView(data);
      assert.equal(view.totalUsed, allocation.signedUses);
      assert.equal(view.unallocated, allocation.unallocated);
      const mcp = await plan({ today: () => END, plano: async () => data }, { mes: month });
      assert.equal(mcp.composicao.naoAlocado, allocation.unallocated / 100);
      assert.equal(mcp.pilares.ponte.residual, 0);
      if (configured) {
        assert.equal(report.pillars.investment.amount, 100_000);
        assert.equal(mcp.pilares.investimentos.previdenciaExtraordinaria, extraPension / 100);
      } else {
        assert.equal(report.pillars.investment.reason, 'not_configured');
        for (const key of ['amount', 'target', 'targetAmount', 'ok']) assert.equal(report.pillars.investment[key], null);
        assert.equal(view.segments.find(segment => segment.key === 'payrollPension')?.amount, 100_000);
        assert.equal(view.payrollPensionExtraordinary, extraPension);
        assert.deepEqual(fechoDaFolha(report)?.terms, [{ key: 'payrollPension', amount: 100_000 }]);
        assert.equal(mcp.pilares.investimentos.valor, null);
        assert.equal(mcp.pilares.investimentos.alvo, null);
        assert.equal(mcp.pilares.ponte.parcelas.find(row => row.rotulo === 'previdencia-em-folha')?.valor, 1_000);
        assert.equal(mcp.composicao.usos.previdenciaEmFolha, 1_000);
        assert.equal(mcp.composicao.previdenciaExtraordinaria?.valor ?? 0, extraPension / 100);
      }
    }
    assert.deepEqual(leftovers, [1_000_000 + extraIncome, 1_000_000 + extraIncome]);
  });
}

for (const mode of ['tracking', 'envelope']) {
  test(`${mode}: previdência em folha fecha a sobra, o saldo e os aportes com ou sem conta`, t => {
    const { db, tx } = fixture(t);
    const month = '2024-08';
    const payslipDoc = doc(payment(month, 1_150_000, 'mensal', [
      rub('IR', 'desconto', 50_000, 'imposto'), rub('Previdência', 'desconto', 100_000, 'previdencia'),
    ]));
    tx(20240815, 1_000_000, 'c-inc');
    for (const [label, investmentAccountName, savingsAccountName] of [
      ['com as duas contas', 'Investimentos', 'Reserva'],
      ['sem investimento', '', 'Reserva'],
      ['sem as duas contas', '', ''],
    ]) {
      const settings = { ...planConfig, investmentAccountName, savingsAccountName,
        contas: planConfig.contas.filter(account => (investmentAccountName || account.papel !== 'investimento')
          && (savingsAccountName || account.papel !== 'reserva')) };
      const report = fetchMonthlySpendingReport(month, db, 0, { ...options, planConfig: settings, payslipDoc,
        referenceDate: parseIso(END), budgetSnapshot: { mode, available: true, groups: [] } });
      assert.equal(report.budgetSemantics.mode, mode);
      assert.equal(_monthResultFromReport(report, settings).unallocated.amount, 1_000_000, label);
      const grade = buildHistoricalGrade([{ month, label, report, cashChange: 1_000_000 }]);
      const [flow] = grade.months;
      assert.equal(flow.aportes, 100_000, label);
      assert.equal(flow.saldo, 1_000_000, label);
      assert.equal(flow.transferencias, 0, label);
      const investment = grade.buckets.find(bucket => bucket.key === 'inv');
      assert.deepEqual(investment?.values, [100_000], label);
      assert.deepEqual(investment?.cats?.map(row => row.cat), ['Previdência'], label);
      const historical = _summarizeMonth(month, report);
      assert.equal(historical.savingsRate, 9, label);
      assert.equal(buildContributionIndicators([historical]).yearContribution, 100_000, label);
    }
  });
}

test('ano bissexto com holerite fecha em centavos e reconcilia as mesmas doze leituras do Dashboard', t => {
  const { db, tx, pair } = fixture(t);
  const previous = config.actualBudget.contas;
  config.actualBudget.contas = planConfig.contas;
  t.after(() => { config.actualBudget.contas = previous; });
  const payslips = [];
  tx(20231215, 92_000, 'c-inc');
  payslips.push(payment('2023-12', 100_000, 'mensal', [rub('IR', 'desconto', 8_000, 'imposto')]));
  tx(20240101, 1_500_000, 'c-inc', 'a1', null, 1);
  for (let m = 1; m <= 12; m++) {
    const month = `2024-${String(m).padStart(2, '0')}`;
    const deductions = [rub('IR', 'desconto', m < 8 ? 8_000 : 11_000, 'imposto'),
      { ...rub('Parcela', 'desconto', 4_000, 'consignado'), conta: 'loan' }];
    const monthly = payment(month, m < 8 ? 100_000 : 120_000, 'mensal', deductions);
    payslips.push(monthly);
    tx(20240015 + m * 100, monthly.liquido, 'c-inc');
    tx(20240010 + m * 100, -81_001, m === 8 ? 'old' : 'c-fix');
  }
  const vacation = payment('2024-06', 2_000, 'ferias');
  const plr = payment('2024-08', 30_000, 'plr');
  const thirteenth = payment('2024-12', 40_000, 'decimoTerceiro');
  for (const item of [vacation, plr, thirteenth]) {
    payslips.push(item);
    tx(Number(item.disponibilidade.replaceAll('-', '')), item.liquido, 'c-bonus');
  }
  tx(20240229, -1_111);
  tx(20240829, -500, 'hidden', 'a1', null, 0, JSON.stringify({ category: 'Account fees' }));
  pair(20240801, -12_000, 'inv', 'contribution');
  pair(20240901, 3_000, 'inv', 'withdrawal');
  pair(20240401, 20_000, 'loan', 'borrowing');
  pair(20240501, -2_000, 'loan', 'repayment');
  tx(20240502, 25_000, null, 'reserve', null, 1);
  db.exec("INSERT INTO reflect_budgets VALUES ('first','c-fix',202408,82000), ('income','c-inc',202408,110000)");
  const history = {
    '2023-12': { balances: { Conta: 100_000, 'Empréstimo': -3_000 } },
    '2024-08': { balances: { Conta: 120_000, 'Empréstimo': -4_000, Reserva: 25_000 } },
    '2024-12': { balances: { Conta: 140_000, 'Empréstimo': -5_000, Reserva: 25_000 } },
  };
  const contractsDoc = { schemaVersion: 1, contas: { loan: { contrato: { numero: '1' }, anteriores: [],
    prestacoes: [{ vencimento: '2024-08-15', pagamento: '2024-08-15', juros: 1_000 }] } } };
  const indicators = { series: { ipca12: { history: [{ refDate: '2024-12-01', value: 5, firstSeen: '2025-01-10' }] } } };
  const overrides = { ...options, asOf: '2025-01-11', payslipDoc: doc(...payslips), history, contractsDoc, indicators };
  const annual = readAnnualSummary(db, YEAR, overrides);
  const { result } = annual;

  proveParity(db, annual, overrides);
  assert.equal(annual.coverage.days, 366);
  for (const key of Object.keys(result).filter(key => typeof result[key] === 'number')) {
    assert.equal(result[key], sum(annual.months, key));
  }
  assert.equal(result.income, 1_261_000);
  assert.equal(result.expense, 974_623);
  assert.equal(result.result, result.income - result.expense);
  assert.equal(result.consignadoPrincipal, 3_000);
  assert.equal(result.consignadoSemComposicao, 44_000);
  const august = annual.months[7];
  assert.equal(august.cash, august.result - august.aportes - august.consignadoPrincipal);
  assert.equal(result.cash, result.result - result.aportes - result.consignadoPrincipal - result.consignadoSemComposicao);
  assert.equal(result.regularIncome + result.extraordinaryIncome, result.income);
  assert.equal(result.extraordinaryIncome, 72_000);
  assert.equal(sum(annual.expenses.groups, 'total'), result.expense);
  const housing = annual.expenses.groups.find(group => group.id === 'g-fix');
  assert.equal(sum(housing.categories, 'total'), housing.total);
  assert.equal(housing.categories.find(category => category.id === 'c-fix').total, 972_012);
  assert.equal(housing.categories.find(category => category.id === 'hidden').total, 500);
  assert.equal(housing.secondHalf - housing.firstHalf, 500);
  assert.equal(annual.expenses.groups.find(group => group.id === null).total, 1_111);
  assert.equal(annual.budget.months[0].reason, 'no_budget');
  assert.equal(annual.budget.expense.monthsCompared, 1);
  assert.equal(annual.budget.expense.actual, 81_501);
  assert.equal(sum(annual.budget.expense.groups, 'budgeted'), annual.budget.expense.budgeted);
  assert.deepEqual(annual.payroll.receivedByType.filter(row => row.type !== 'mensal'), [
    { type: 'ferias', amount: 2_000 }, { type: 'decimoTerceiro', amount: 40_000 }, { type: 'plr', amount: 30_000 },
  ]);
  assert.equal(annual.payroll.raises[0].month, '2024-08');
  const bridge = annual.payroll.bridge;
  assert.equal(bridge.gross, 20_000);
  assert.equal(bridge.cash, 17_000);
  assert.equal(bridge.gross, Object.values(bridge.destinations).reduce((a, b) => a + b, bridge.cash));
  assert.ok(Math.abs(annual.payroll.realGain.value - (1.2 / 1.05 - 1)) < 1e-12);
  assert.equal(annual.wealth.closing, 1_856_377);
  assert.equal(annual.wealth.change, 1_739_377);
  assert.deepEqual(annual.wealth.excludedAccounts, []);
  assert.deepEqual(annual.wealth.entrants[0], { month: '2024-08', added: ['Reserva'], removed: [], usd: false });
  assert.equal(annual.transfers.loans.in, 20_000);
  assert.equal(annual.transfers.loans.out, 2_000);
  assert.deepEqual(annual.transfers.contributions, { in: 3_000, out: 12_000, payroll: 0, payrollExtraordinary: 0 });
  assert.equal(annual.debt.cost.total, 1_500);
  assert.equal(sum(annual.debt.cost.byNature, 'total'), 1_500);
  assert.equal(sum(annual.debt.cost.byDay, 'total'), 1_500);
  assert.equal(annual.debt.service, null);
  assert.equal(annual.health.debtService.reason, 'no_debt_configuration');
  assert.equal(annual.debt.overdraftDays, 0);
  assert.equal(annual.health.reserve.numerator, 25_000);
  assert.equal(annual.health.debtToAssets.numerator, 18_000);
  assert.equal(Object.keys(annual.health).length, 7);
});

test('corte em agosto, orçamento explícito em agosto, sem holerite, patrimônio anterior ou limite', t => {
  const { db, tx } = fixture(t);
  tx(20240801, -300, 'old');
  tx(20240802, 1_000, 'c-inc');
  tx(20240803, 500, 'c-bonus');
  tx(20240804, -50, 'hidden');
  tx(20240815, -100, 'c-fix');
  tx(20240901, 20_000, 'c-inc');
  db.exec(`INSERT INTO reflect_budgets VALUES ('i','c-inc',202408,950), ('e','c-fix',202408,400),
    ('h','hidden',202408,0)`);
  const overrides = { ...options, asOf: '2024-08-14', planConfig: { ...PLAN, contas: [] },
    history: { '2024-08': { balances: { Conta: 99_999 } }, '2024-12': { balances: { Conta: 1_000 } } } };
  const annual = readAnnualSummary(db, YEAR, overrides);

  proveParity(db, annual, overrides);
  assert.deepEqual(annual.coverage, { from: '2024-08-01', days: 14,
    startReason: 'year_started_late', endReason: 'year_in_progress' });
  assert.equal(annual.months[0].income, null);
  assert.equal(annual.months.at(-1).reason, 'year_in_progress');
  assert.equal(annual.result.income, 1_500);
  assert.equal(annual.result.expense, 350);
  assert.equal(annual.result.cash, 1_150);
  assert.equal(annual.result.regularIncome, null);
  assert.equal(annual.result.extraordinaryIncome, null);
  assert.equal(annual.result.unclassifiedIncome, 1_500);
  assert.equal(annual.expenses.groups[0].firstHalf, null);
  assert.equal(annual.budget.income.actual, 1_500);
  assert.equal(annual.budget.income.monthsWithin, 1);
  assert.equal(annual.budget.expense.actual, 350);
  assert.equal(annual.budget.expense.budgeted, 400);
  assert.equal(annual.budget.expense.monthsWithin, 1);
  assert.equal(annual.budget.expense.groups[0].categories.find(row => row.id === 'hidden').monthsWithin, 0);
  assert.equal(sum(annual.budget.expense.groups, 'budgeted'), annual.budget.expense.budgeted);
  assert.deepEqual(annual.budget.excluded, ['payroll_deductions']);
  assert.equal(annual.payroll.reason, 'no_payslip');
  assert.equal(annual.wealth.closing, null);
  assert.equal(annual.health.creditUsage.value, null);
  assert.equal(annual.health.creditUsage.reason, 'no_credit_limit');
  assert.equal(annual.debt.overdraftDays, null);
  const closed = readAnnualSummary(db, YEAR, { ...overrides, asOf: END });
  assert.equal(closed.wealth.change, null);
  assert.equal(closed.wealth.openingMonth, null);
  const missing = readAnnualSummary(db, 2023, overrides);
  assert.equal(missing.result.income, null);
  assert.equal(missing.result.reason, 'no_history');
  assert.equal(missing.expenses.total, null);
  assert.equal(missing.budget.expense.budgeted, null);
  assert.equal(missing.debt.cost, null);
});

test('referências salariais pulam férias e substituição e conciliam o primeiro aumento com dezembro anterior', t => {
  const { db, tx } = fixture(t);
  const permanent = rub('Vantagem pessoal incorporada', 'vencimento', 500, 'provento');
  const predecessor = payment('2023-12', 10_000, 'mensal', [permanent]);
  const jan = payment('2024-01', 11_000, 'mensal', [permanent]);
  const vacation = payment('2024-02', 4_000, 'ferias');
  const feb = payment('2024-02', 15_000);
  const mar = payment('2024-03', 12_000, 'mensal', [rub('Substituição de chefia', 'vencimento', 2_000, 'provento')]);
  const apr = payment('2024-04', 12_000, 'mensal', [permanent]);
  const slips = [predecessor, jan, vacation, feb, mar, apr];
  for (const item of slips) tx(Number(item.disponibilidade.replaceAll('-', '')), item.liquido, 'c-inc');
  const annual = readAnnualSummary(db, YEAR, { ...options, asOf: '2024-04-20', payslipDoc: doc(...slips) });
  assert.equal(annual.payroll.start.month, '2024-01');
  assert.equal(annual.payroll.finish.month, '2024-04');
  assert.deepEqual(annual.payroll.salaryMonths.slice(1, 3), [
    { month: '2024-02', reason: 'vacation' }, { month: '2024-03', reason: 'incomplete_fixed_pay' },
  ]);
  assert.deepEqual(annual.payroll.raises.map(({ month, previousMonth, component, from, to }) =>
    [month, previousMonth, component, from, to]), [
    ['2024-01', '2023-12', 'Salário base', 10_000, 11_000],
    ['2024-04', '2024-01', 'Salário base', 11_000, 12_000],
  ]);
  assert.deepEqual(annual.payroll.bridge, { from: '2024-01', to: '2024-04', gross: 1_000,
    destinations: { imposto: 0, previdencia: 0, consignado: 0, outro: 0 },
    creditAdjustment: 0, cash: 1_000, reason: null });
  assert.deepEqual(annual.months.slice(0, 4).map(row => row.income), [11_500, 19_000, 14_000, 12_500]);
  assert.equal(annual.result.income, 57_000);
  assert.deepEqual(annual.payroll.receivedByType, [{ type: 'mensal', amount: 53_000 }, { type: 'ferias', amount: 4_000 }]);
  assert.equal(annual.payroll.realGain.from, '2023-12');
  assert.equal(annual.payroll.realGain.reason, 'no_ipca');
  assert.equal(annual.payroll.realGain.value, null);
});

test('parcela temporária com rubrica fixa alterada fica sem referência de remuneração', t => {
  const { db, tx } = fixture(t);
  const fixed = rub('Gratificação fixa', 'vencimento', 2_001, 'provento');
  const temporary = rub('Gratificação temporária', 'vencimento', 1_503, 'provento');
  const jan = payment('2024-01', 100_000, 'mensal', [{ ...fixed, valor: 1_002 }, temporary]);
  const feb = payment('2024-02', 100_000, 'mensal', [fixed]);
  tx(20240115, 102_505, 'c-inc');
  tx(20240215, 102_001, 'c-inc');
  const { payroll, result } = readAnnualSummary(db, YEAR, { ...options, payslipDoc: doc(jan, feb) });
  assert.deepEqual(payroll.salaryMonths[0], { month: '2024-01', reason: 'variable_pay' });
  assert.deepEqual([payroll.start.month, payroll.start.gross], ['2024-02', 102_001]);
  assert.deepEqual(payroll.raises, []);
  assert.equal(payroll.bridge.reason, 'no_salary_comparison');
  assert.deepEqual(payroll.receivedByType, [{ type: 'mensal', amount: 204_506 }]);
  assert.equal(result.income, 204_506);
});

test('orçamento anual compara apenas meses cobertos por natureza', t => {
  const { db, tx } = fixture(t);
  tx(20240110, 1_100, 'c-inc');
  tx(20240111, -300, 'c-fix');
  tx(20240112, -50, 'hidden');
  tx(20240210, 900, 'c-inc');
  tx(20240211, 200, 'c-bonus');
  tx(20240212, -500, 'c-fix');
  db.exec("INSERT INTO reflect_budgets VALUES ('expense','c-fix',202401,400), ('income','c-inc',202402,1000)");
  const { budget: compared, result } = readAnnualSummary(db, YEAR, options);
  const fields = ({ budgeted, actual, monthsCompared, monthsWithin, reason }) =>
    [budgeted, actual, monthsCompared, monthsWithin, reason];
  assert.deepEqual(fields(compared.expense), [400, 350, 1, 1, null]);
  assert.deepEqual(fields(compared.income), [1_000, 1_100, 1, 1, null]);
  assert.deepEqual(compared.expense.exclusions, { uncompared: 500, payrollDeductions: 0, payrollIncomeAdjustment: 0 });
  assert.deepEqual(compared.income.exclusions, { uncompared: 1_100, payrollDeductions: 0, payrollIncomeAdjustment: 0 });
  assert.equal(result.expense, compared.expense.actual + compared.expense.exclusions.uncompared);
  assert.equal(result.income, compared.income.actual + compared.income.exclusions.uncompared);
  const categories = side => side.groups.flatMap(group => group.categories);
  assert.deepEqual(fields(categories(compared.expense).find(row => row.id === 'hidden')), [0, 50, 1, 0, null]);
  assert.deepEqual(fields(categories(compared.income).find(row => row.id === 'c-bonus')), [0, 200, 1, 1, null]);

  const january = readAnnualSummary(db, YEAR, { ...options, asOf: '2024-01-31' });
  assert.deepEqual(fields(january.budget.income), [null, null, 0, null, 'no_budget']);
  db.exec("DELETE FROM reflect_budgets WHERE id = 'expense'");
  assert.deepEqual(fields(readAnnualSummary(db, YEAR, options).budget.expense), [null, null, 0, null, 'no_budget']);
});

test('orçamento anual separa descontos dos meses comparados e a diferença de base da receita', t => {
  const { db, tx } = fixture(t);
  tx(20240115, 100_000, 'c-inc');
  tx(20240116, -1_501, 'c-fix');
  tx(20240215, 200_000, 'c-inc');
  tx(20240216, -2_502, 'c-fix');
  db.exec("INSERT INTO reflect_budgets VALUES ('expense','c-fix',202401,2000), ('income','c-inc',202401,99000)");
  const payslipDoc = doc(
    payment('2024-01', 110_001, 'mensal', [rub('Saúde', 'desconto', 10_001, 'saude')]),
    payment('2024-02', 220_002, 'mensal', [rub('Saúde', 'desconto', 20_002, 'saude')]),
  );
  const annual = readAnnualSummary(db, YEAR, { ...options, payslipDoc });
  proveParity(db, annual, { ...options, payslipDoc });
  const { budget: { expense, income }, result } = annual;
  assert.equal(expense.actual, 1_501);
  assert.equal(income.actual, 100_000);
  assert.deepEqual(expense.exclusions, { uncompared: 22_504, payrollDeductions: 10_001, payrollIncomeAdjustment: 0 });
  assert.deepEqual(income.exclusions, { uncompared: 220_002, payrollDeductions: 0, payrollIncomeAdjustment: 10_001 });
  assert.equal(result.expense, expense.actual + expense.exclusions.uncompared + expense.exclusions.payrollDeductions);
  assert.equal(result.income, income.actual + income.exclusions.uncompared + income.exclusions.payrollIncomeAdjustment);
  const { html, text } = require('../email/annual-review.js').buildAnnualReviewDocument(annual);
  for (const body of [html, text]) {
    assert.match(body, /Descontos do holerite nos meses comparados somam \+R\$\s100,01 na despesa anual/);
    assert.match(body, /Ajuste do holerite conciliado nos meses comparados soma \+R\$\s100,01 na receita anual/);
    assert.doesNotMatch(body, /Diferença sem detalhamento disponível/);
  }
});

test('férias de competência futura recebidas em dezembro entram no total por tipo', t => {
  const { db, tx } = fixture(t);
  const december = payment('2024-12', 100_000);
  const january = { ...payment('2025-01', 25_000, 'ferias'), disponibilidade: '2024-12-27' };
  tx(20241215, 100_000, 'c-inc');
  tx(20241227, 25_000, 'c-bonus');
  const { result, payroll } = readAnnualSummary(db, YEAR, {
    ...options, asOf: '2025-01-05', payslipDoc: doc(december, january),
  });
  assert.equal(result.income, 125_000);
  assert.equal(result.extraordinaryIncome, 25_000);
  assert.deepEqual(payroll.receivedByType, [{ type: 'mensal', amount: 100_000 }, { type: 'ferias', amount: 25_000 }]);
  assert.equal(payroll.finish.month, '2024-12');
});

test('patrimônio compara pelo razão as duas pontas de uma conta renomeada', t => {
  const { db, tx } = fixture(t);
  tx(20231231, 1_000_000, null, 'a1', null, 1);
  tx(20241201, -100, 'c-fix');
  tx(20231231, 20_000, null, 'reserve', null, 1);
  db.exec("UPDATE accounts SET name = 'Conta nova' WHERE id = 'a1'");
  const history = {
    '2023-12': { balances: { Conta: 1_000_000, Reserva: 20_000 } },
    '2024-11': { balances: { Conta: 1_000_000, Reserva: 20_000 } },
    '2024-12': { balances: { 'Conta nova': 999_900, Reserva: 20_000 } },
  };
  const { wealth } = readAnnualSummary(db, YEAR, { ...options, history });
  assert.equal(wealth.change, -100);
  assert.equal(wealth.classes[0].comparableAccounts, 2);
  assert.equal(wealth.classes[0].comparableClosing, 1_019_900);
  assert.deepEqual(wealth.excludedAccounts, []);
  assert.deepEqual(wealth.entrants, [
    { month: '2024-12', added: ['Conta nova'], removed: ['Conta'], usd: false },
  ]);

  history['2024-12'].balances['Conta nova'] = 999_950;
  assert.equal(readAnnualSummary(db, YEAR, { ...options, history }).wealth.change, -100);
});

test('patrimônio inclui conta fora da configuração na variação da conta renomeada', t => {
  const { db, tx } = fixture(t);
  db.exec("UPDATE accounts SET name = 'Conta nova' WHERE id = 'a1'");
  db.exec("INSERT INTO accounts (id,name,offbudget) VALUES ('extra','Conta avulsa',1)");
  tx(20231231, 1_000_000, null, 'a1');
  tx(20231231, 5_000_000, null, 'extra');
  tx(20241231, -100, null, 'a1');
  tx(20241231, 100_000, null, 'extra');
  const history = {
    '2023-12': { balances: { Conta: 1_000_000 } },
    '2024-12': { balances: { Conta: 999_900 } },
  };
  const { wealth } = readAnnualSummary(db, YEAR, { ...options, history });
  assert.equal(wealth.openingMonth, '2023-12');
  assert.equal(wealth.change, 99_900);
  assert.equal(wealth.classes[0].comparableAccounts, 2);
  assert.equal(wealth.closing, 6_099_900);
  assert.equal(wealth.assets, 6_099_900);

  db.exec("DELETE FROM transactions WHERE acct = 'extra'");
  const solo = readAnnualSummary(db, YEAR, { ...options, history }).wealth;
  assert.equal(solo.change, -100);
  assert.equal(solo.classes[0].comparableAccounts, 1);
});

test('patrimônio fecha pelos lançamentos quando o retrato usa outro rótulo e omite uma conta', t => {
  const { db, tx } = fixture(t);
  db.exec("INSERT INTO accounts (id,name,offbudget) VALUES ('extra','Conta avulsa',1)");
  tx(20240131, 1_000_000, null, 'a1');
  tx(20241231, -100, null, 'a1');
  tx(20241231, 5_100_000, null, 'extra', null, 1);
  const plan = { ...planConfig, contas: [{ id: 'a1', papel: 'corrente', rotulo: 'Saldo diário' }] };
  const history = { '2024-12': { balances: { 'Saldo diário': 999_900 } } };
  const { wealth } = readAnnualSummary(db, YEAR, { ...options, planConfig: plan, history });
  assert.equal(wealth.closing, 6_099_900);
  assert.equal(wealth.assets, 6_099_900);
  assert.equal(wealth.debt, 0);
  assert.equal(wealth.change, -100);
  assert.deepEqual(wealth.excludedAccounts, []);
});

test('patrimônio compara dívida nova ausente do retrato de fechamento', t => {
  const { db, tx, pair } = fixture(t);
  tx(20240131, 25_000, null, 'a1');
  pair(20240901, 50_000, 'loan', 'borrowing');
  const history = { '2024-12': { balances: { Conta: 75_000 } } };
  const { wealth, health } = readAnnualSummary(db, YEAR, { ...options, history });
  assert.equal(wealth.closing, 25_000);
  assert.equal(wealth.assets, 75_000);
  assert.equal(wealth.debt, 50_000);
  assert.equal(health.debtToAssets.value, 50_000 / 75_000);
  assert.equal(health.debtToAssets.status, 'above');
  assert.equal(wealth.change, 0);
  assert.deepEqual(wealth.classes.find(row => row.classification === 'liability'), {
    classification: 'liability', closing: -50_000, change: -50_000, comparableAccounts: 1,
    comparableOpening: 0, comparableClosing: -50_000,
  });
});

test('em 5 de janeiro o limite do perfil de 4 de janeiro usa o saldo de 31 de dezembro', t => {
  const { db, tx } = fixture(t);
  tx(20241229, 2_000, 'c-inc');
  tx(20241230, -5_000, 'c-fix');
  tx(20250101, -4_000, 'c-fix');
  const plan = { ...planConfig, contas: [{ id: 'a1', papel: 'corrente' }] };
  const timestamp = '2025-01-05T01:00:00.000Z';
  const profile = {
    actualAccountId: 'a1', kind: 'bank', currency: 'BRL',
    collectedAt: timestamp, sourceUpdatedAt: timestamp,
    overdraft: { contracted: 12_000, used: 7_000, unarranged: 0 },
  };
  const overrides = {
    ...options, asOf: '2025-01-05', planConfig: plan,
    profiles: { accounts: { a1: { profile, lastAttemptState: 'success' } } },
  };
  const { through, debt, health } = readAnnualSummary(db, YEAR, overrides);
  assert.equal(through, '2024-12-31');
  assert.equal(debt.overdraftDays, 2);
  assert.equal(debt.overdraftReason, null);
  assert.equal(health.creditUsage.numerator, 3_000);
  assert.equal(health.creditUsage.denominator, 12_000);
  assert.equal(health.creditUsage.value, 0.25);

  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-01-01T01:00:00.000Z') });
  const december = readAnnualSummary(db, YEAR, { ...overrides, asOf: undefined });
  assert.equal(december.asOf, '2024-12-31');
  assert.deepEqual(december.health.creditUsage, health.creditUsage);
});

test('ganho real de ano passado usa o IPCA até dezembro daquele ano, mesmo consultado depois', t => {
  const { db, tx } = fixture(t);
  const slips = [payment('2023-12', 100_000), payment('2024-01', 103_000), payment('2024-12', 110_000)];
  for (const item of slips) tx(Number(item.disponibilidade.replaceAll('-', '')), item.liquido, 'c-inc');
  const december = { refDate: '2024-12-01', value: 5, firstSeen: '2025-01-10' };
  const later = { refDate: '2026-11-01', value: 10, firstSeen: '2026-12-10' };
  const realGain = (asOf, ...history) => readAnnualSummary(db, YEAR, { ...options, asOf, payslipDoc: doc(...slips),
    indicators: { series: { ipca12: { refDate: '2026-11-01', value: 10, firstSeen: '2026-12-10', history } } } }).payroll.realGain;

  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-20T15:00:00.000Z') });
  const consulted = realGain('2026-12-20', december, later);
  assert.deepEqual(consulted, { value: 110 / 100 / 1.05 - 1, ipcaRate: 0.05, ipcaMonth: '2024-12',
    from: '2023-12', to: '2024-12', reason: null });
  assert.deepEqual(consulted, realGain('2025-01-20', december, later));

  assert.deepEqual(realGain('2026-12-20', { refDate: '2025-01-01', value: 4, firstSeen: '2025-02-11' }, later),
    { value: null, ipcaRate: null, ipcaMonth: null, from: '2023-12', to: '2024-12', reason: 'no_ipca' });
});

/** Conta corrente com limite de R$ 120,00 e cartão com limite de R$ 80,00, cada um com a data do seu perfil.
 * @param {import('node:test').TestContext} t @param {{bank?: string, card?: string}} dates */
function creditAccounts(t, { bank, card }) {
  const { db, tx } = fixture(t);
  db.exec("INSERT INTO accounts (id,name,offbudget) VALUES ('card','Cartão',0)");
  tx(20241229, 2_000, 'c-inc');
  tx(20241230, -5_000, 'c-fix');
  tx(20241230, -1_000, 'c-fix', 'card');
  const stamp = timestamp => ({ currency: 'BRL', collectedAt: timestamp, sourceUpdatedAt: timestamp });
  const accounts = {
    a1: bank && { ...stamp(bank), actualAccountId: 'a1', kind: 'bank',
      overdraft: { contracted: 12_000, used: 0, unarranged: 0 } },
    card: card && { ...stamp(card), actualAccountId: 'card', kind: 'credit-card',
      creditCard: { totalLimit: 8_000, availableLimit: 8_000, usedLimit: 0, flexible: false, lines: [] } },
  };
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-20T15:00:00.000Z') });
  return contas => readAnnualSummary(db, YEAR, { ...options, asOf: '2026-12-20',
    planConfig: { ...planConfig, contas: contas ?? [{ id: 'a1', papel: 'corrente' }, { id: 'card', papel: 'cartao' }] },
    profiles: { accounts: Object.fromEntries(Object.entries(accounts).filter(([, profile]) => profile)
      .map(([id, profile]) => [id, { profile, lastAttemptState: 'success' }])) } });
}

const NO_PERIOD_LIMIT = { numerator: null, denominator: null, value: null, reference: { min: null, max: 0.3 },
  status: 'unavailable', reason: 'no_period_limit' };

test('limite de crédito vale até 31 dias depois do corte, no dia de Brasília', t => {
  // 1º de fevereiro às 02:59 UTC ainda é 31 de janeiro em Brasília.
  const { health } = creditAccounts(t, { bank: '2025-02-01T02:59:59.000Z' })();
  assert.equal(health.creditUsage.numerator, 3_000);
  assert.equal(health.creditUsage.denominator, 12_000);
  assert.equal(health.creditUsage.value, 0.25);
  assert.equal(health.creditUsage.reason, null);
});

for (const [label, bank] of [['no 32º dia', '2025-02-01T03:00:00.000Z'], ['em 2026', '2026-12-19T12:00:00.000Z']]) {
  test(`limite de crédito coletado ${label} não vira denominador de 2024`, t => {
    const { health, debt } = creditAccounts(t, { bank })();
    assert.deepEqual(health.creditUsage, NO_PERIOD_LIMIT);
    assert.equal(debt.overdraftDays, 2);
    assert.equal(debt.overdraftReason, null);
  });
}

test('uso de crédito soma as contas com limite do período e fica indisponível se faltar uma', t => {
  const inPeriod = '2025-01-04T12:00:00.000Z';
  const both = creditAccounts(t, { bank: inPeriod, card: inPeriod })().health.creditUsage;
  assert.equal(both.numerator, 4_000);
  assert.equal(both.denominator, 20_000);
  assert.equal(both.value, 0.2);
  t.mock.timers.reset();
  const partial = creditAccounts(t, { bank: inPeriod, card: '2026-12-19T12:00:00.000Z' })();
  assert.deepEqual(partial.health.creditUsage, NO_PERIOD_LIMIT);
  assert.equal(partial.debt.overdraftDays, 2);
});

test('limite digitado na configuração não tem data e só vale na consulta perto do corte', t => {
  const manual = [{ id: 'a1', papel: 'corrente', chequeEspecial: 12_000, chequeEspecialModo: 'manual' }];
  const { health } = creditAccounts(t, { bank: '2025-01-04T12:00:00.000Z' })(manual);
  assert.deepEqual(health.creditUsage, NO_PERIOD_LIMIT);
});

test('onze folhas com rubricas abreviadas têm referência salarial e ponte em centavos', t => {
  const { db, tx } = fixture(t);
  const slips = [];
  for (let m = 1; m <= 11; m++) {
    const month = `2024-${String(m).padStart(2, '0')}`;
    const extras = [
      rub('Anuênio', 'vencimento', 2_000, 'provento'),
      rub('Adicional regional', 'vencimento', 3_000, 'provento'),
      { ...rub('42', 'vencimento', m < 9 ? 8_000 : 9_000, 'provento'),
        descricao: m < 9 ? 'GF Setor 15%' : 'GF Setor' },
      rub('Prêmio Seguro de Vida', 'vencimento', 500, 'outro'),
      rub('IRRF', 'desconto', m === 1 ? 10_731 : m === 11 ? 12_000 : 10_000, 'imposto'),
    ];
    if (m === 1 || m === 8) extras.push(rub('GF Subst Chefia 20%', 'vencimento', 2_000, 'provento'));
    if (m === 8) extras.push(rub('Dif. função', 'vencimento', 1_000, 'provento'));
    if (m === 2) extras.push(rub('Reemb Plano Tributavel', 'vencimento', 1_500, 'provento'));
    if (m === 4 || m === 6) extras.push(rub('Terço de férias', 'vencimento', 4_000, 'provento'));
    const monthly = payment(month, m < 9 ? 100_000 : m < 11 ? 110_000 : 120_000, 'mensal', extras);
    slips.push(monthly);
    tx(20240015 + m * 100, monthly.liquido, 'c-inc');
  }
  const indicators = { series: { ipca12: { history: [{ refDate: '2024-11-01', value: 4, firstSeen: '2024-12-11' }] } } };
  const overrides = { ...options, payslipDoc: doc(...slips), indicators };
  const annual = readAnnualSummary(db, YEAR, overrides);
  const { payroll } = annual;
  assert.deepEqual([payroll.start?.month, payroll.start?.gross, payroll.finish?.month, payroll.finish?.gross],
    ['2024-01', 113_000, '2024-11', 134_000]);
  assert.equal(payroll.start.deductions, null);
  assert.deepEqual(payroll.start.components.map(({ name }) => name),
    ['Salário base', 'Anuênio', 'Adicional regional', 'GF Setor 15%']);
  assert.deepEqual(payroll.raises.map(({ month, code }) => [month, code]),
    [['2024-09', 'Salário base'], ['2024-09', '42'], ['2024-11', 'Salário base']]);
  assert.deepEqual(payroll.bridge, { from: '2024-02', to: '2024-11', gross: 21_000,
    destinations: { imposto: 2_000, previdencia: 0, consignado: 0, outro: 1_500 },
    creditAdjustment: 1_500, cash: 17_500, reason: null,
    excludedMonths: [{ month: '2024-01', reason: 'temporary_payroll_unseparated' }] });
  assert.deepEqual(payroll.realGain, { value: null, ipcaRate: 0.04, ipcaMonth: '2024-11',
    from: '2024-01', to: '2024-11', reason: 'ipca_window_mismatch' });
  assert.deepEqual(payroll.salaryMonths.filter(row => row.reason), [
    { month: '2024-04', reason: 'vacation' },
    { month: '2024-06', reason: 'vacation' }, { month: '2024-08', reason: 'variable_pay' },
    { month: '2024-12', reason: 'no_monthly_payslip' },
  ]);
  assert.deepEqual(annual.months.slice(0, 11).map(row => row.income),
    [104_769, 105_000, 103_500, 107_500, 103_500, 107_500, 103_500, 106_500, 114_500, 114_500, 122_500]);
  assert.equal(annual.result.income, 1_193_269);
  assert.deepEqual(payroll.receivedByType, [{ type: 'mensal', amount: 1_193_269 }]);
  const january = readAnnualSummary(db, YEAR, { ...overrides, asOf: '2024-01-31' }).payroll;
  assert.equal(january.start, null);
  const throughFebruary = readAnnualSummary(db, YEAR, { ...overrides, asOf: '2024-02-29' });
  const february = throughFebruary.payroll;
  assert.deepEqual([february.start.month, february.finish.month], ['2024-01', '2024-02']);
  assert.deepEqual(february.bridge, { from: '2024-02', to: '2024-02', gross: null,
    destinations: null, creditAdjustment: null, cash: null, reason: 'temporary_payroll_unseparated',
    excludedMonths: [{ month: '2024-01', reason: 'temporary_payroll_unseparated' }] });
  for (const locale of ['pt-BR', 'en']) {
    const render = summary => buildAnnualReviewDocument(summary, undefined, { context: createLocaleContext(locale) });
    const { html, text } = render(annual);
    for (const body of [html, text]) {
      assert.match(body, /Jan\/2024 → .*Nov\/2024/);
      assert.match(body, /Fe[vb]\/2024 → Nov\/2024/);
      assert.match(body, locale === 'pt-BR' ? /descontos e crédito da parcela temporária/ : /deductions and deposit cannot be isolated from the payment/);
    }
    const unavailable = render(throughFebruary);
    for (const body of [unavailable.html, unavailable.text]) {
      assert.match(body, locale === 'pt-BR' ? /faltam duas competências para conciliar/ : /two eligible pay months are needed/);
    }
  }
});

test('parcela conciliada fica uma vez nas transferências do ano', t => {
  const { db, tx, pair } = fixture(t);
  const previous = config.actualBudget.contas;
  config.actualBudget.contas = planConfig.contas;
  t.after(() => { config.actualBudget.contas = previous; });
  const month = '2024-08';
  const payslip = payment(month, 120_000, 'mensal',
    [{ ...rub('Parcela', 'desconto', 4_000, 'consignado'), conta: 'loan' }]);
  tx(20240815, payslip.liquido, 'c-inc');
  pair(20240815, -4_000, 'loan', 'parcela');
  pair(20240815, 20_000, 'loan', 'renovacao');
  pair(20240819, -2_000, 'loan', 'avulso');
  const contractsDoc = { contas: { loan: { contrato: { numero: '1' },
    prestacoes: [{ vencimento: '2024-08-15', juros: 1_000 }] } } };
  const annual = readAnnualSummary(db, YEAR, { ...options, payslipDoc: doc(payslip), contractsDoc });
  assert.equal(annual.result.income, 120_000);
  assert.equal(annual.result.expense, 1_000);
  assert.deepEqual(annual.transfers.loans, { in: 20_000, out: 2_000, payrollPrincipal: 3_000, payrollUnclassified: 0 });
});

const annualLoanCases = [
  { name: 'estorno parcial', debits: [-100_000], reversal: 40_000, recorded: 60_000, incoming: 0, outgoing: 0 },
  { name: 'estorno integral', debits: [-100_000], reversal: 100_000, recorded: 0, incoming: 0, outgoing: 0 },
  { name: 'estorno no mês da renovação', debits: [-100_000], reversal: 40_000, renewal: 200_000,
    extra: -2_000, recorded: 60_000, incoming: 200_000, outgoing: 2_000 },
  { name: 'excedente de um centavo', debits: [-100_001], recorded: 100_000, incoming: 0, outgoing: 1 },
  { name: 'estorno distribuído entre dois débitos', debits: [-30_000, -70_000], reversal: 40_000,
    recorded: 60_000, incoming: 0, outgoing: 0 },
  { name: 'estorno parcial com excedente de um centavo', debits: [-140_001], reversal: 40_000,
    recorded: 100_000, incoming: 0, outgoing: 1 },
];

for (const { name, debits, reversal = 0, renewal = 0, extra = 0, recorded, incoming, outgoing } of annualLoanCases) {
  test(`transferências anuais do consignado com ${name}`, t => {
    const { db, tx, pair } = fixture(t);
    const previous = config.actualBudget.contas;
    config.actualBudget.contas = planConfig.contas;
    t.after(() => { config.actualBudget.contas = previous; });
    const month = '2024-08';
    const payslip = payment(month, 250_000, 'mensal',
      [{ ...rub('Parcela', 'desconto', 100_000, 'consignado'), conta: 'loan' }]);
    tx(20240815, payslip.liquido, 'c-inc');
    debits.forEach((amount, index) => pair(20240815, amount, 'loan', `parcela-${index}`));
    if (reversal) pair(20240816, reversal, 'loan', 'estorno');
    if (renewal) pair(20240816, renewal, 'loan', 'renovacao');
    if (extra) pair(20240815, extra, 'loan', 'avulso');
    const note = db.prepare('UPDATE transactions SET notes = ? WHERE id = ?');
    note.run('Estorno parcela', 'estorno');
    note.run('Crédito de renovação', 'renovacao');
    note.run('Amortização avulsa', 'avulso');

    const contractsDoc = { contas: { loan: { contrato: { numero: '1' },
      prestacoes: [{ vencimento: '2024-08-15', juros: 25_000 }] } } };
    const { result, transfers } = readAnnualSummary(db, YEAR, { ...options, payslipDoc: doc(payslip), contractsDoc });
    assert.equal(result.income, 250_000);
    assert.equal(result.expense, 25_000);
    assert.equal(result.result, 225_000);
    assert.equal(result.consignadoPrincipal, 75_000);
    assert.deepEqual(transfers.loans, { in: incoming, out: outgoing, payrollPrincipal: 75_000, payrollUnclassified: 0 });
    const before = debits.reduce((total, amount) => total + amount, reversal + renewal + extra);
    assert.equal(transfers.loans.in - transfers.loans.out, before + recorded);
  });
}

test('patrimônio reconstrói janeiro pelo razão quando os retratos por conta começam em julho', t => {
  const { db, tx } = fixture(t);
  db.exec("INSERT INTO accounts (id,name,offbudget) VALUES ('usd','Corretora USD',1)");
  tx(20240131, 110_000, null, 'a1', null, 1);
  tx(20240131, -10_000, null, 'loan', null, 1);
  tx(20240131, 1_000, null, 'usd', null, 1);
  tx(20240201, 40_000, null, 'a1');
  tx(20240701, 20_000, null, 'reserve', null, 1);
  tx(20241231, 2_000, null, 'loan');
  const history = {
    '2024-01': 105_000,
    '2024-02': { balances: {} },
    '2024-03': 145_000,
    '2024-04': { balances: {} },
    '2024-05': 145_000,
    '2024-06': { balances: {} },
    '2024-07': { balances: { Conta: 150_000, 'Empréstimo': -10_000, Reserva: 20_000 } },
    '2024-12': { balances: { Conta: 150_000, 'Empréstimo': -8_000, Reserva: 20_000 },
      usd: { balance: 1_000, ptax: 6, byId: { usd: 1_000 } } },
  };
  const { wealth } = readAnnualSummary(db, YEAR, { ...options, history });
  assert.equal(wealth.openingMonth, '2024-01');
  assert.equal(wealth.closingMonth, '2024-12');
  assert.equal(wealth.closing, 168_000);
  assert.equal(wealth.change, 42_000);
  assert.equal(wealth.classes.find(row => row.classification === 'liability').change, 2_000);
  assert.deepEqual(wealth.excludedAccounts, ['Corretora USD']);
  const june = readAnnualSummary(db, YEAR, { ...options, history, asOf: '2024-06-30' }).wealth;
  assert.equal(june.closing, 140_000);
  assert.deepEqual(june.unquotedAccounts, ['Corretora USD']);
  assert.equal(june.change, 40_000);
  assert.deepEqual(june.excludedAccounts, ['Corretora USD']);
  const withoutJune = { ...history };
  delete withoutJune['2024-06'];
  const juneLedger = readAnnualSummary(db, YEAR, { ...options, history: withoutJune, asOf: '2024-06-30' }).wealth;
  assert.equal(juneLedger.closing, 140_000);

  tx(20231231, 30_000, null, 'a1', null, 1);
  tx(20231231, -2_000, null, 'loan', null, 1);
  const withDecember = readAnnualSummary(db, YEAR, { ...options, history: { ...history, '2023-12': 28_000 } }).wealth;
  assert.equal(withDecember.openingMonth, '2024-01');
  assert.equal(withDecember.change, 42_000);

  const decemberSnapshot = { ...history, '2023-12': { balances: { Conta: 30_000, 'Empréstimo': -2_000 } } };
  const withSnapshot = readAnnualSummary(db, YEAR, { ...options, history: decemberSnapshot }).wealth;
  assert.equal(withSnapshot.openingMonth, '2024-01');
  assert.equal(withSnapshot.change, 42_000);

  tx(20231231, 100, null, 'a1');
  const withMovement = readAnnualSummary(db, YEAR, { ...options, history }).wealth;
  assert.equal(withMovement.openingMonth, '2023-12');
  assert.equal(withMovement.change, 142_000);
});

test('patrimônio parte de janeiro, inclui dívidas e aportes novos e não conta o cadastro como ganho', t => {
  const { db, tx, pair } = fixture(t);
  db.exec(`
    INSERT INTO accounts (id,name,offbudget) VALUES
      ('loan-opening','Crédito novo',1), ('loan-transfer','Crédito por transferência',1),
      ('card','Cartão novo',0), ('pension','Previdência',1), ('usd','Corretora USD',1);
    UPDATE accounts SET closed = 1 WHERE id = 'loan';
  `);
  const plan = { ...planConfig, contas: [...planConfig.contas,
    { id: 'loan-opening', papel: 'emprestimo' }, { id: 'loan-transfer', papel: 'emprestimo' },
    { id: 'card', papel: 'cartao' }, { id: 'pension', papel: 'previdencia' },
  ] };
  tx(20231231, 100_000, null, 'a1', null, 1);
  tx(20240107, -20_000, null, 'loan', null, 1);
  pair(20240301, -20_000, 'loan', 'payoff');
  pair(20240501, -5_000, 'reserve', 'deposit');
  tx(20240701, -2_300, 'c-fix', 'card');
  tx(20240901, -30_000, null, 'loan-opening', null, 1);
  tx(20240901, 30_000, null, 'a1');
  pair(20240902, 10_000, 'loan-transfer', 'borrowing');
  tx(20241001, 80_000, null, 'pension', null, 1);
  tx(20241101, 500, null, 'pension');
  tx(20241201, 1_000, null, 'usd');

  const snapshot = { balances: { Conta: 115_000, Reserva: 5_000, 'Crédito novo': -30_000,
    'Crédito por transferência': -10_000, 'Cartão novo': -2_300, Previdência: 80_500 } };
  for (const history of [{}, { '2024-12': snapshot }]) {
    const { wealth } = readAnnualSummary(db, YEAR, { ...options, planConfig: plan, history });
    assert.equal(wealth.openingMonth, '2024-01');
    assert.equal(wealth.closingMonth, '2024-12');
    assert.equal(wealth.change, -1_800);
    assert.deepEqual(wealth.excludedAccounts, ['Corretora USD']);
    const classes = Object.fromEntries(wealth.classes.map(row => [row.classification, row]));
    assert.deepEqual(classes.asset, { classification: 'asset', closing: 200_500, change: 20_500,
      comparableAccounts: 3, comparableOpening: 180_000, comparableClosing: 200_500 });
    assert.deepEqual(classes.liability, { classification: 'liability', closing: -42_300, change: -22_300,
      comparableAccounts: 4, comparableOpening: -20_000, comparableClosing: -42_300 });
  }
});

test('patrimônio não varia quando o dinheiro do empréstimo fica na conta', t => {
  const { db, tx, pair } = fixture(t);
  tx(20240101, 25_000, null, 'a1', null, 1);
  pair(20240901, 50_000, 'loan', 'borrowing');
  const { wealth } = readAnnualSummary(db, YEAR, options);
  assert.equal(wealth.change, 0);
  assert.equal(wealth.classes.find(row => row.classification === 'asset').change, 50_000);
  assert.equal(wealth.classes.find(row => row.classification === 'liability').change, -50_000);
  assert.deepEqual(wealth.excludedAccounts, []);
});

test('Envelope mantém o crédito sem categoria com sinal e conta dias corridos no cheque especial', t => {
  const { db, tx } = fixture(t);
  db.exec("UPDATE preferences SET value = 'envelope'");
  tx(20240801, -300, 'c-fix');
  tx(20240803, 20);
  tx(20240805, 1_000, 'c-inc');
  db.exec("INSERT INTO zero_budgets VALUES ('e','c-fix',202408,200)");
  const snapshots = new Map([['2024-08', { mode: 'envelope', available: true,
    groups: [{ categories: [{ id: 'c-fix', allocated: 200, carriedIn: 100, capacity: 300, netActivity: -300 }] }] }]]);
  const overrides = { ...options, snapshots, asOf: '2024-08-05' };
  const annual = readAnnualSummary(db, YEAR, overrides);
  proveParity(db, annual, overrides);
  assert.equal(annual.result.expense, 280);
  assert.equal(annual.expenses.groups.find(group => group.id === null).total, -20);
  assert.equal(annual.budget.expense.budgeted, 200);
  assert.equal(annual.budget.expense.comparisonLimit, 300);
  assert.equal(annual.budget.expense.monthsWithin, 1);
  assert.equal(annual.budget.income.reason, 'not_applicable');
  assert.equal(annual.debt.overdraftDays, 4);
  assert.equal(annual.health.creditUsage.value, 0);
});

test('API assíncrona calcula 5.000 lançamentos no worker em até 2 s', async t => {
  const { db, tx } = fixture(t);
  db.transaction(() => {
    for (let i = 0; i < 5000; i++) {
      const day = 20240101 + (i % 12) * 100 + (i % 28);
      tx(day, i % 2 === 0 ? -111 : 222, i % 2 === 0 ? 'c-fix' : 'c-inc');
    }
  })();
  const cacheDir = process.env.ACTUALPLUS_CACHE_DIR;
  assert.ok(cacheDir);
  const dbPath = path.join(cacheDir, 'resumo-anual-teste.sqlite');
  await db.backup(dbPath);
  const previousDb = config.actualBudget.directDbPath;
  config.actualBudget.directDbPath = dbPath;
  invalidateBudgetDbPathCache();
  t.after(() => {
    config.actualBudget.directDbPath = previousDb;
    invalidateBudgetDbPathCache();
  });
  const start = performance.now();
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const annual = await fetchAnnualSummary(YEAR, { asOf: END, budgetContext: null });
  assert.equal(yielded, true);
  assert.equal(annual.result.income, 555_000);
  assert.equal(annual.result.expense, 277_500);
  const ms = performance.now() - start;
  t.diagnostic(`5.000 lançamentos em ${Math.round(ms)} ms`);
  assert.ok(ms < 2000, `levou ${ms} ms`);
});

/** O patrimônio fecha entre si em centavos. */
function assertWealthTies(wealth) {
  assert.equal(wealth.closing, wealth.assets - wealth.debt);
  assert.equal(sum(wealth.classes, 'closing'), wealth.closing);
  assert.equal(sum(wealth.classes, 'change') + wealth.transfersToExcluded, wealth.change);
}

/** Transferência com valor próprio em cada ponta, como entre moedas. */
function transfer(tx, date, [from, sent], [to, received], key) {
  tx(date, -sent, null, from, `${key}-in`, 0, null, `${key}-out`);
  tx(date, received, null, to, `${key}-out`, 0, null, `${key}-in`);
}

test('patrimônio não perde o dinheiro enviado a uma reserva cadastrada no ano nem o resgate dela', t => {
  const { db, tx } = fixture(t);
  tx(20231201, 1_000_000, null, 'a1');
  tx(20240301, 50_000, null, 'reserve', null, 1);
  transfer(tx, 20240401, ['a1', 100_000], ['reserve', 100_000], 'aporte');
  tx(20240402, -100, 'c-fix');
  const sent = readAnnualSummary(db, YEAR, options).wealth;
  assert.equal(sent.change, -100);
  assert.equal(sent.transfersToExcluded, 0);
  assert.equal(sent.closing, 1_049_900);
  assert.deepEqual(sent.excludedAccounts, []);
  assertWealthTies(sent);

  transfer(tx, 20240501, ['reserve', 120_000], ['a1', 120_000], 'resgate');
  const redeemed = readAnnualSummary(db, YEAR, options).wealth;
  assert.equal(redeemed.change, -100);
  assert.equal(redeemed.transfersToExcluded, 0);
  assertWealthTies(redeemed);
});

for (const [name, startingDate, starting, closing] of /** @type {[string, number, number, number][]} */ ([
  ['com saldo inicial zero', 20240201, 0, 910_000],
  ['com saldo inicial de R$ 500,00', 20240201, 50_000, 960_000],
  ['com saldo inicial lançado depois do primeiro movimento', 20240601, 50_000, 960_000],
])) {
  test(`patrimônio conta o gasto feito em conta aberta no ano ${name}`, t => {
    const { db, tx } = fixture(t);
    db.exec("INSERT INTO accounts (id,name) VALUES ('wallet','Carteira')");
    tx(20231201, 1_000_000, null, 'a1');
    tx(startingDate, starting, null, 'wallet', null, 1);
    transfer(tx, 20240210, ['a1', 100_000], ['wallet', 100_000], 'carteira');
    tx(20240220, -90_000, 'c-fix', 'wallet');
    const { wealth } = readAnnualSummary(db, YEAR, options);
    assert.equal(wealth.change, -90_000);
    assert.equal(wealth.closing, closing);
    assert.equal(wealth.transfersToExcluded, 0);
    assert.deepEqual(wealth.excludedAccounts, []);
    assertWealthTies(wealth);
  });
}

test('patrimônio conta o depósito externo, e não o cadastro, de uma reserva aberta no ano', t => {
  const { db, tx } = fixture(t);
  tx(20231201, 1_000_000, null, 'a1');
  tx(20240301, 5_000_000, null, 'reserve', null, 1);
  tx(20240401, 80_000, 'c-inc', 'reserve');
  const { wealth } = readAnnualSummary(db, YEAR, options);
  assert.equal(wealth.change, 80_000);
  assert.equal(wealth.closing, 6_080_000);
  assert.deepEqual(wealth.excludedAccounts, []);
  assertWealthTies(wealth);
});

test('patrimônio neutraliza ida e volta de conta em moeda estrangeira e só converte com cotação', t => {
  const { db, tx } = fixture(t);
  db.exec("INSERT INTO accounts (id,name,offbudget) VALUES ('usd','Corretora USD',1), ('idle','Parada USD',1)");
  tx(20231201, 1_000_000, null, 'a1');
  transfer(tx, 20240401, ['a1', 60_000], ['usd', 10_000], 'ida');
  transfer(tx, 20240501, ['usd', 4_000], ['a1', 25_000], 'volta');
  tx(20240502, 700, null, 'idle');
  tx(20240503, -700, null, 'idle');
  const history = { '2024-12': { balances: { Conta: 1 }, usd: { balance: 99, ptax: 6, byId: { usd: 99 } } } };
  const quoted = readAnnualSummary(db, YEAR, { ...options, history }).wealth;
  assert.equal(quoted.change, 0);
  assert.equal(quoted.transfersToExcluded, 35_000);
  assert.equal(quoted.closing, 1_001_000);
  assert.deepEqual(quoted.excludedAccounts, ['Corretora USD']);
  assert.deepEqual(quoted.unquotedAccounts, []);
  assertWealthTies(quoted);

  const unquoted = readAnnualSummary(db, YEAR, options).wealth;
  assert.equal(unquoted.change, 0);
  assert.equal(unquoted.closing, 965_000);
  assert.deepEqual(unquoted.unquotedAccounts, ['Corretora USD']);
  assertWealthTies(unquoted);

  transfer(tx, 20240601, ['usd', 6_000], ['a1', 35_000], 'encerramento');
  const emptied = readAnnualSummary(db, YEAR, options).wealth;
  assert.equal(emptied.transfersToExcluded, 0);
  assert.deepEqual(emptied.excludedAccounts, ['Corretora USD']);
  assert.deepEqual(emptied.unquotedAccounts, []);
});

test('patrimônio conta só a parcela transferida de um lançamento dividido', t => {
  const { db, tx } = fixture(t);
  tx(20231201, 1_000_000, null, 'a1');
  tx(20240301, 50_000, null, 'reserve', null, 1);
  tx(20240401, -30_000, null, 'a1', null, 0, null, 'pai');
  transfer(tx, 20240401, ['a1', 20_000], ['reserve', 20_000], 'parcela');
  tx(20240401, -10_000, 'c-fix', 'a1', null, 0, null, 'gasto');
  db.exec(`UPDATE transactions SET isParent = 1 WHERE id = 'pai';
    UPDATE transactions SET isChild = 1, parent_id = 'pai' WHERE id IN ('parcela-out','gasto')`);
  const { wealth } = readAnnualSummary(db, YEAR, options);
  assert.equal(wealth.change, -10_000);
  assert.equal(wealth.transfersToExcluded, 0);
  assertWealthTies(wealth);
});

test('patrimônio soma cartão com saldo a favor aos ativos', t => {
  const { db, tx } = fixture(t);
  db.exec("INSERT INTO accounts (id,name) VALUES ('card','Cartão')");
  tx(20231201, 100_000, null, 'a1');
  tx(20240401, 3_000, null, 'card');
  const plan = { ...planConfig, contas: [...planConfig.contas, { id: 'card', papel: 'cartao' }] };
  const { wealth } = readAnnualSummary(db, YEAR, { ...options, planConfig: plan });
  assert.deepEqual([wealth.closing, wealth.assets, wealth.debt], [103_000, 103_000, 0]);
  assertWealthTies(wealth);
});

/** Contas antigas, cadastradas no ano, dívida nova e moeda estrangeira no mesmo orçamento. */
function mixedWealth(t) {
  const { db, tx } = fixture(t);
  db.exec(`INSERT INTO accounts (id,name,offbudget) VALUES ('card','Cartão',0), ('usd','Corretora USD',1),
    ('second','Conta cadastrada',0)`);
  const plan = { ...planConfig, contas: [...planConfig.contas, { id: 'card', papel: 'cartao' }] };
  const history = { '2024-12': { balances: { Conta: 1 }, usd: { balance: 1, ptax: 5.4321, byId: {} } } };
  tx(20231201, 1_000_000, null, 'a1');
  tx(20231202, -4_000, 'c-fix', 'card');
  tx(20240601, 50_000, null, 'reserve', null, 1);
  tx(20240601, 8_000, null, 'second', null, 1);
  tx(20240701, -30_000, null, 'loan', null, 1);
  tx(20240801, 7_000, null, 'usd');
  tx(20240901, -1_234, 'c-fix');
  const accounts = db.prepare('SELECT id, name FROM accounts').all()
    .map(account => ({ ...account, type: accountType(account.name, account.id, plan) }));
  const read = () => annualWealth(db, history, YEAR, END, accounts);
  const base = read();
  assert.equal(base.change, -31_234);
  assertWealthTies(base);
  return { db, tx, read, base, history, accounts };
}

test('variações mensais do patrimônio somam a variação anual em centavos', t => {
  const { db, tx, read, history, accounts } = mixedWealth(t);
  tx(20240101, 20_000);
  tx(20240602, 501, null, 'reserve');
  // O dólar participa do fechamento com a cotação de cada mês, sem mudar a variação.
  history['2024-08'] = { usd: { ptax: 5 } };
  history['2024-09'] = { usd: { ptax: 6 } };
  const months = Array.from({ length: 12 }, (_, i) =>
    readMonthlyWealth(db, history, `2024-${String(i + 1).padStart(2, '0')}`, accounts));
  assert.deepEqual(months.map(month => month.delta), [20_000, 0, 0, 0, 0, 501, -30_000, 0, -1_234, 0, 0, 0]);
  assert.equal(sum(months, 'delta'), read().change);
  assert.equal(months.at(-1).current, read().closing);
  assert.equal(months[0].prevMonth, '2023-12');
  assert.equal(months[0].pct, 2);
  for (const month of months.slice(5, 8)) {
    assert.equal(month.entrants, true);
    assert.equal(month.pct, null);
  }
  assert.equal(months[7].current, 1_079_501);
  assert.equal(months[8].current, 1_085_267);
  assert.equal(months[8].pct, null);
});

test('primeiro ano só compara a partir da abertura reconhecida pelo resumo anual', t => {
  const { db, tx } = fixture(t);
  const accounts = readWealthAccounts(db, planConfig);
  const read = month => readMonthlyWealth(db, {}, month, accounts);
  tx(20231201, 100_000, null, 'a1', null, 1);
  tx(20240102, 10_000);
  tx(20240202, 2_345);
  assert.deepEqual([read('2023-11').current, read('2023-11').delta], [null, null]);
  assert.deepEqual([read('2024-01').current, read('2024-01').delta], [110_000, null]);
  assert.deepEqual([read('2024-02').delta, read('2024-02').pct], [2_345, 2]);
  assert.equal(read('2024-02').delta, annualWealth(db, {}, YEAR, '2024-02-29', accounts).change);
});

test('transferência entre contas próprias nunca muda a variação do patrimônio', t => {
  const { db, tx, read, base } = mixedWealth(t);
  const ids = ['a1', 'reserve', 'loan', 'card', 'usd', 'second'];
  // Antes e depois dos cadastros, no primeiro e no último dia do ano.
  for (const date of [20240101, 20240301, 20240601, 20241231]) {
    for (const from of ids) for (const to of ids.filter(id => id !== from)) for (const amount of [1, 90_000]) {
      db.exec('SAVEPOINT caso');
      transfer(tx, date, [from, amount], [to, amount], 'caso');
      const wealth = read();
      const label = `${date} ${from} → ${to} ${amount}`;
      assert.equal(wealth.change, base.change, label);
      assert.deepEqual(wealth.excludedAccounts, base.excludedAccounts, label);
      assertWealthTies(wealth);
      db.exec('ROLLBACK TO caso; RELEASE caso');
    }
  }
});

test('despesa em qualquer conta em reais reduz a variação do patrimônio no mesmo valor', t => {
  const { db, tx, read, base } = mixedWealth(t);
  for (const date of [20240101, 20240301, 20240601, 20241231]) {
    for (const id of ['a1', 'reserve', 'loan', 'card', 'second']) for (const amount of [1, 90_000]) {
      db.exec('SAVEPOINT caso');
      tx(date, -amount, 'c-fix', id);
      const wealth = read();
      assert.equal(wealth.change, base.change - amount, `${date} ${id} ${amount}`);
      assertWealthTies(wealth);
      db.exec('ROLLBACK TO caso; RELEASE caso');
    }
  }
});

test('primeiro ano: geração em 5 de janeiro com o IPCA de novembro', async t => {
  const { db, tx } = fixture(t);
  const plan = { ...planConfig, debtCategories: ['Aluguel'] };
  const oldConfig = { ...config.actualBudget };
  Object.assign(config.actualBudget, plan);
  t.after(() => {
    Object.assign(config.actualBudget, oldConfig);
    invalidateBudgetDbPathCache();
  });
  db.exec(`
    INSERT INTO category_groups (id, name, is_income) VALUES ('g-xfer', 'xfer', 0);
    INSERT INTO categories (id, name, cat_group) VALUES
      ('x-loan', 'Empréstimo avulso', 'g-xfer'), ('x-move', 'Movimentação', 'g-xfer');
    INSERT INTO reflect_budgets VALUES ('e3','c-fix',202403,82000), ('e4','c-fix',202404,82000);
  `);
  db.prepare(`INSERT INTO v_schedules (id, name, _amount, _actions, _date) VALUES (?, ?, ?, ?, ?)`)
    .run('s', 'Parcela mensal', JSON.stringify({ num1: -60_000, num2: -60_000 }), JSON.stringify([
      { op: 'set', field: 'category', value: 'c-fix' },
    ]), JSON.stringify({ frequency: 'monthly', start: '2024-01-10' }));

  const slips = [];
  for (let m = 1; m <= 12; m++) {
    const month = `2024-${String(m).padStart(2, '0')}`;
    const extras = [
      rub('Anuênio', 'vencimento', m < 4 ? 2_000 : 3_000, 'provento'),
      rub('Gratificação fixa', 'vencimento', m < 9 ? 8_000 : 10_000, 'provento'),
      rub('Auxílio-creche', 'vencimento', 8_000, 'isento'),
      rub('Reembolso', 'vencimento', 2_000, 'isento'),
      rub('IRRF', 'desconto', m === 11 ? 18_000 : m >= 10 ? 13_000 : 10_000, 'imposto'),
      rub('Previdência', 'desconto', m < 10 ? 4_000 : 5_000, 'previdencia'),
    ];
    if (m === 1) extras.push(rub('Substituição de chefia', 'vencimento', 20_000, 'provento'));
    if (m === 2) extras.push(rub('Gratificação variável', 'vencimento', 10_000, 'provento'));
    if (m === 12) extras.push(rub('Rest. IRRF Retido', 'vencimento', 2_000, 'imposto'));
    const monthly = { ...payment(month, m < 7 ? 100_000 : m < 10 ? 110_000 : 120_000, 'mensal', extras),
      // O IRRF de novembro cobre também o abono da mesma data.
      baseIrrf: m === 11 ? 158_000 : null };
    slips.push(monthly);
    tx(20240015 + m * 100, monthly.liquido, 'c-inc');
    tx(20240010 + m * 100, -80_000, 'c-fix');
  }
  const extraordinary = [
    slip('ferias', '2024-06-15', [rub('Terço de férias', 'vencimento', 5_000, 'provento')]),
    slip('plr', '2024-08-15', [rub('PLR', 'vencimento', 50_000, 'provento')]),
    slip('outro', '2024-11-15', [rub('Abono salarial', 'vencimento', 30_000, 'provento')]),
    slip('decimoTerceiro', '2024-12-15', [rub('13º salário', 'vencimento', 40_000, 'provento'),
      rub('Previdência 13º', 'desconto', 4_000, 'previdencia')]),
  ].map(item => ({ ...item, competencia: item.disponibilidade.slice(0, 7) }));
  slips.push(...extraordinary);
  for (const item of extraordinary) {
    tx(Number(item.disponibilidade.replaceAll('-', '')), item.liquido, 'c-bonus');
  }
  tx(20240316, -2_000, 'hidden');
  tx(20240317, -1_000);
  tx(20240512, 10_000, 'x-loan');
  tx(20240513, -2_500, 'x-move');
  const asOf = '2025-01-05';
  const indicators = { series: { ipca12: { refDate: '2024-11-01', firstSeen: '2024-12-11', history: [
    { refDate: '2024-10-01', value: 3 }, { refDate: '2024-11-01', value: 4 },
  ] } } };
  const payslipDoc = doc(...slips);
  const overrides = { ...options, asOf, planConfig: plan, payslipDoc, indicators, history: {
    '2024-01': { balances: { Conta: 110_000, 'Empréstimo': -10_000 } },
    '2024-12': { balances: { Conta: 190_000, 'Empréstimo': -8_000, Reserva: 50_000 } },
  } };
  const annual = readAnnualSummary(db, YEAR, overrides);
  proveParity(db, annual, overrides);

  assert.equal(annual.coverage.from, '2024-01-01');
  assert.equal(annual.coverage.startReason, null);
  const { payroll, budget: compared, debt, wealth, transfers } = annual;
  assert.ok(payroll.start && payroll.finish && payroll.receivedByType);
  assert.deepEqual([payroll.start.month, payroll.start.gross, payroll.finish.month, payroll.finish.gross],
    ['2024-01', 110_000, '2024-12', 133_000]);
  assert.deepEqual(payroll.start.components.map(item => item.name), ['Salário base', 'Anuênio', 'Gratificação fixa']);
  assert.deepEqual(payroll.raises.map(({ month, component, from, to }) => [month, component, from, to]), [
    ['2024-04', 'Anuênio', 2_000, 3_000], ['2024-07', 'Salário base', 100_000, 110_000],
    ['2024-09', 'Gratificação fixa', 8_000, 10_000], ['2024-10', 'Salário base', 110_000, 120_000],
  ]);
  assert.deepEqual(payroll.bridge, { from: '2024-03', to: '2024-12', gross: 23_000,
    destinations: { imposto: 3_000, previdencia: 1_000, consignado: 0, outro: -2_000 },
    creditAdjustment: -2_000, cash: 21_000, reason: null, excludedMonths: [
      { month: '2024-01', reason: 'temporary_payroll_unseparated' },
      { month: '2024-02', reason: 'temporary_payroll_unseparated' },
    ] });
  assert.equal(sum(payroll.receivedByType, 'amount'), 1_515_000);
  const received = Object.fromEntries(payroll.receivedByType.map(item => [item.type, item.amount]));
  assert.deepEqual(received, { mensal: 1_392_000, ferias: 5_000, plr: 50_000, outro: 30_000,
    decimoTerceiro: 36_000, taxRefund: 2_000 });
  assert.deepEqual(payroll.realGain, { value: null, ipcaRate: 0.04,
    ipcaMonth: '2024-11', from: '2024-01', to: '2024-12', reason: 'ipca_window_mismatch' });

  // O histórico de uma consulta posterior já pode ter dezembro, com o dia da primeira leitura.
  const laterIndicators = { series: { ipca12: { refDate: '2024-12-01', firstSeen: '2025-01-10',
    history: [...indicators.series.ipca12.history, { refDate: '2024-12-01', value: 5 }] } } };
  assert.deepEqual(readAnnualSummary(db, YEAR, { ...overrides, indicators: laterIndicators }).payroll.realGain,
    payroll.realGain);
  const legacyIndicators = { series: { ipca12: { ...laterIndicators.series.ipca12, firstSeen: null } } };
  assert.deepEqual(readAnnualSummary(db, YEAR, { ...overrides, indicators: legacyIndicators }).payroll.realGain,
    payroll.realGain);
  const november = readAnnualSummary(db, YEAR, { ...overrides, asOf: '2024-11-30' }).payroll;
  assert.equal(november.finish?.month, '2024-11');
  assert.equal(november.bridge.reason, 'shared_payroll_tax');
  assert.equal(november.bridge.cash, null);

  assert.equal(wealth.openingMonth, '2024-01');
  assert.equal(wealth.closing, 559_500);
  assert.equal(wealth.change, 513_500);
  assert.deepEqual(wealth.excludedAccounts, []);
  assert.equal(compared.expense.actual, 163_000);
  assert.equal(compared.expense.budgeted, 164_000);
  assert.equal(compared.expense.monthsCompared, 2);
  assert.equal(compared.expense.monthsWithin, 1);
  assert.equal(compared.months[5].reason, 'no_budget');
  assert.equal(compared.expense.groups.find(group => group.id === null)?.actual, 1_000);
  assert.equal(transfers.contributions?.payroll, 51_000);
  assert.equal(transfers.contributions?.payrollExtraordinary, 4_000);
  assert.deepEqual(transfers.other, { in: 10_000, out: 2_500, byCategory: [
    { id: 'x-loan', name: 'Empréstimo avulso', in: 10_000, out: 0 },
    { id: 'x-move', name: 'Movimentação', in: 0, out: 2_500 },
  ] });

  const income = [0, 0, 116_000, 116_000, 107_000, 107_000, 107_000, 112_000, 117_000, 119_000, 125_000, 125_000];
  assert.deepEqual(debt.byMonth.map(row => row.income), income);
  assert.deepEqual(debt.byMonth.slice(0, 2).map(row => row.reason), ['no_positive_denominator', 'no_positive_denominator']);
  assert.deepEqual(debt.byMonth[0].incomeMonths, ['10', '11', '12'].map(month => ({ month: '2023-' + month, observed: false })));
  assert.equal(debt.service, 600_000);
  assert.equal(debt.income, 1_151_000);
  assert.deepEqual(debt.months, ['2024-03', '2024-04', '2024-05', '2024-06', '2024-07',
    '2024-08', '2024-09', '2024-10', '2024-11', '2024-12']);
  assert.deepEqual(annual.health.debtService.months, debt.months);
  assert.equal(annual.health.debtService.value, 600_000 / 1_151_000);
  assert.equal(annual.health.debtService.status, 'above');

  const cacheDir = process.env.ACTUALPLUS_CACHE_DIR;
  assert.ok(cacheDir);
  const dbPath = path.join(cacheDir, 'paridade-anual.sqlite');
  await db.backup(dbPath);
  config.actualBudget.directDbPath = dbPath;
  invalidateBudgetDbPathCache();
  const incomeOf = month => fetchMonthlySpendingReport(month, db, 0, { includeAccounts: false,
    includeTransactions: false, planConfig: plan, payslipDoc, referenceDate: parseIso(asOf) }).income.receivedRaw;
  for (const row of debt.byMonth) {
    const monthly = fetchDebtServiceForMonth(row.month, incomeOf, { today: parseIso(asOf) });
    assert.deepEqual([row.service, row.income, row.ratio],
      [monthly.debtMonthly, monthly.incomeMonthly, monthly.ratio], row.month);
  }
});

test('mês fechado converte o dólar sem cotação no histórico e não soma parcial', t => {
  const { db, tx } = fixture(t);
  db.exec("INSERT INTO accounts (id,name,offbudget) VALUES ('usd','Corretora USD',1)");
  tx(20231201, 100_999, null, 'a1');
  tx(20231201, 200_000, null, 'usd');
  const accounts = readWealthAccounts(db, planConfig);
  const read = (history, ptax) => readMonthlyWealth(db, history, '2024-05', accounts, ptax);
  const stored = { '2024-05': { balances: {}, usd: { balance: 200_000, ptax: 4 } } };

  assert.deepEqual([read({}, 5).current, read({}, 5).unquoted], [1_100_999, false]);
  assert.equal(read(stored, 5).current, 900_999, 'a cotação gravada prevalece');
  assert.deepEqual([read({}, null).current, read({}, null).unquoted], [null, true]);
  assert.equal(read({}, null).delta, read({}, 5).delta, 'a variação em reais não muda');
  const annual = annualWealth(db, {}, YEAR, '2024-05-31', accounts);
  assert.equal(annual.closing, 100_999);
  assert.deepEqual(annual.unquotedAccounts, ['Corretora USD']);
});

test('o razão do ano inclui 1º de janeiro e 31 de dezembro e usa a renda anterior só para a dívida', t => {
  const { db, tx } = fixture(t);
  for (let m = 10; m <= 12; m++) tx(20230001 + m * 100, m * 10_001, 'c-inc');
  for (let m = 1; m <= 12; m++) {
    tx(20240000 + m * 100 + (m === 12 ? 31 : 1), m * 10_007, 'c-inc');
    tx(20240000 + m * 100 + (m === 12 ? 31 : 1), -m * 1_103, 'c-fix');
  }
  tx(20250101, 999_999, 'c-inc');
  const annual = readAnnualSummary(db, YEAR, { ...options, asOf: '2025-01-01',
    planConfig: { ...planConfig, debtCategories: ['Aluguel'] } });
  assert.equal(annual.through, END);
  assert.equal(annual.coverage.days, 366);
  assert.equal(annual.coverage.endReason, null);
  for (const [i, row] of annual.months.entries()) {
    const month = i + 1;
    assert.deepEqual([row.income, row.expense, row.result, row.cash], [month * 10_007, month * 1_103, month * 8_904, month * 8_904]);
  }
  assert.equal(annual.result.income, 78 * 10_007);
  assert.equal(annual.expenses.total, 78 * 1_103);
  assert.equal(sum(annual.expenses.groups, 'firstHalf'), 21 * 1_103);
  assert.equal(sum(annual.expenses.groups, 'secondHalf'), 57 * 1_103);
  assert.equal(annual.debt.byMonth[0].income, 11 * 10_001);
  assert.equal(annual.debt.months.length, 12);
  const { annualReadingFacts, buildAnnualReviewDocument } = require('../email/annual-review.js');
  const { html, text } = buildAnnualReviewDocument(annual);
  const facts = annualReadingFacts(annual);
  for (const body of [facts, html, text]) {
    const normalized = body.replace(/\s+/g, ' ');
    assert.match(normalized, /1º semestre, Jan\/2024 a Jun\/2024 \(6 meses\): despesa R\$ 231,63/);
    assert.match(normalized, /2º semestre, Jul\/2024 a Dez\/2024 \(6 meses\): despesa R\$ 628,71/);
    assert.match(normalized, /R\$ 89,04 em Jan\/2024 e \+R\$ 1\.068,48 em Dez\/2024/);
  }
});

test('prévia distingue ausência de histórico, mês observado sem movimento e movimento após o corte', t => {
  const { db, tx } = fixture(t);
  tx(20240320, 10_001, 'c-inc');
  tx(20240530, 20_001, 'c-inc');
  const before = readAnnualSummary(db, YEAR, { ...options, asOf: '2024-03-19' });
  assert.equal(before.coverage.startReason, 'no_history');
  assert.equal(before.months[2].result, null);
  const preview = readAnnualSummary(db, YEAR, { ...options, asOf: '2024-05-15' });
  assert.equal(preview.coverage.startReason, 'year_started_late');
  assert.equal(preview.coverage.endReason, 'year_in_progress');
  assert.deepEqual(preview.months.slice(0, 6).map(row => [row.result, row.reason]), [
    [null, 'no_history'], [null, 'no_history'], [10_001, null], [0, null], [0, null], [null, 'year_in_progress'],
  ]);
  assert.equal(preview.wealth.reason, 'no_prior_history');
});
