'use strict';
// Fixture sintética de folha regular e extraordinária sobre um orçamento Tracking em memória.
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { fetchMonthlySpendingReport, buildAllocationSummary } = require('../actual/insights.js');

const MONTH = '2026-08';
const REF = new Date(2026, 9, 15);
const PLAN = Object.freeze({
  ...config.actualBudget, transferGroupPatterns: ['xfer'], fixedCategories: ['Moradia'], guiltFreeCategories: ['Lazer'],
  fixedRefs: undefined, guiltFreeRefs: undefined, investmentCategoryName: 'Aporte', savingsCategoryName: 'Colchao',
  fixedRatioMax: 0.6, guiltFreeRatioMax: 0.2, investmentRatioMin: 0.1, savingsRatioMin: 0.05,
  recurringIncomeCategories: [], recurringIncomeRefs: undefined,
});

const SCHEMA = `
  CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
  CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
  CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER, isChild INTEGER, parent_id TEXT, transferred_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0);
  CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
  CREATE TABLE category_mapping (id TEXT, transferId TEXT);
  CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT);
  CREATE TABLE v_schedules (tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, _amount INTEGER, _actions TEXT, _date TEXT, next_date INTEGER, posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
  CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
  CREATE TABLE zero_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
  CREATE TABLE preferences (id TEXT, value TEXT);
  CREATE VIEW v_transactions AS SELECT id, amount, date, category, tombstone, isParent AS is_parent, transferred_id AS transfer_id,
    acct AS account, sort_order, NULL AS notes, NULL AS imported_payee, NULL AS schedule FROM transactions;
`;

/** Orçamento sintético: salário 800.000, gasto 1.000.000, PLR de 300.000
 * (creditado só quando `extraCredit`; `extraCredits` permite vários créditos). */
function budget({ extraCredit = true, extraCredits = null, salaryCredit = 800_000, extraCreditAmount = 300_000,
  rent = -1_000_000, invest = false } = {}) {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  db.prepare("INSERT INTO preferences VALUES ('budgetType', ?)").run('tracking');
  const group = db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)');
  for (const row of [['g-inc', 'Receitas', 1], ['g-fix', 'Moradia', 0], ['g-free', 'Lazer', 0], ['g-save', 'Futuro', 0]]) group.run(...row);
  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income) VALUES (?,?,?,?)');
  for (const row of [['c-inc', 'Salario', 'g-inc', 1], ['c-fix', 'Aluguel', 'g-fix', 0], ['c-free', 'Cinema', 'g-free', 0],
    ['c-inv', 'Aporte', 'g-save', 0], ['c-res', 'Colchao', 'g-save', 0]]) category.run(...row);
  const account = db.prepare('INSERT INTO accounts (id, name, offbudget) VALUES (?,?,?)');
  account.run('a1', 'Conta', 0);
  if (invest) account.run('inv', 'Investimentos', 1);
  const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, isParent, acct) VALUES (?,?,?,?,0,?)');
  tx.run('sal', salaryCredit, 20260830, 'c-inc', 'a1');
  if (extraCredits) {
    extraCredits.forEach((amount, index) => tx.run(`extra-${index}`, amount, 20260815 + index, 'c-inc', 'a1'));
  } else if (extraCredit) tx.run('plr', extraCreditAmount, 20260815, 'c-inc', 'a1');
  tx.run('rent', rent, 20260810, 'c-fix', 'a1');
  return db;
}

/** Aporte já lançado no extrato da conta Investimentos, pareado com a conta corrente. */
function addContribution(db, amount, id = 'aporte') {
  const tx = db.prepare(`INSERT INTO transactions (id, amount, date, category, isParent, transferred_id, acct)
    VALUES (?,?,?,?,0,?,?)`);
  tx.run(`${id}-in`, amount, 20260820, null, `${id}-out`, 'inv');
  tx.run(`${id}-out`, -amount, 20260820, null, `${id}-in`, 'a1');
}

const rub = (codigo, tipo, valor, natureza) => ({ codigo, descricao: codigo, referencia: null, tipo, valor, natureza, saldoDevedor: null });
function slip(tipo, competencia, disponibilidade, rubricas) {
  const sum = t => rubricas.filter(r => r.tipo === t).reduce((total, r) => total + r.valor, 0);
  return { competencia, tipo, parcela: null, rubricas, totalVencimentos: sum('vencimento'), totalDescontos: sum('desconto'),
    liquido: sum('vencimento') - sum('desconto'), disponibilidade, fgtsRecolher: 0 };
}
const doc = (...list) => ({ schemaVersion: 2, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p])) });
const mensal = () => slip('mensal', '2026-08', '2026-08-30', [
  rub('1', 'vencimento', 1_000_000, 'provento'), rub('2', 'desconto', 200_000, 'imposto'),
]);
const plr = () => slip('plr', '2026-08', '2026-08-15', [
  rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto'),
]);
const mensalComPrevidencia = (previdencia = 50_000) => slip('mensal', '2026-08', '2026-08-30', [
  rub('1', 'vencimento', 1_000_000, 'provento'), rub('2', 'desconto', 200_000, 'imposto'),
  rub('3', 'desconto', previdencia, 'previdencia'),
]);
const plrComPrevidencia = ({ previdencia = 30_000, compensacao = 0, disponibilidade = '2026-08-15' } = {}) =>
  slip('plr', '2026-08', disponibilidade, [
    rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 100_000, 'imposto'),
    ...(previdencia ? [rub('3', 'desconto', previdencia, 'previdencia')] : []),
    ...(compensacao ? [rub('4', 'desconto', compensacao, 'compensacao')] : []),
  ]);
const decimoComPrevidencia = ({ previdencia = 20_000, disponibilidade = '2026-08-20' } = {}) =>
  slip('decimoTerceiro', '2026-08', disponibilidade, [
    rub('1', 'vencimento', 150_000, 'provento'), rub('2', 'desconto', 30_000, 'imposto'),
    ...(previdencia ? [rub('3', 'desconto', previdencia, 'previdencia')] : []),
  ]);

function report({ extraCredit = true, extraCredits = null, payslips = doc(mensal(), plr()), salaryCredit = 800_000,
  extraCreditAmount = 300_000, rent = -1_000_000, contribution = null, plan = {} } = {}) {
  const db = budget({ extraCredit, extraCredits, salaryCredit, extraCreditAmount, rent, invest: contribution != null });
  if (contribution != null) addContribution(db, contribution);
  const r = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: { ...PLAN, ...plan }, referenceDate: REF, payslipDoc: payslips,
    contractsDoc: null, includeAccounts: false });
  db.close();
  const allocation = buildAllocationSummary(r, { isCurrentMonth: false });
  return { report: r, allocation };
}

module.exports = {
  MONTH, PLAN, REF, budget, addContribution, rub, slip, doc, mensal, plr, mensalComPrevidencia,
  plrComPrevidencia, decimoComPrevidencia, report,
};
