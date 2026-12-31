'use strict';
// Banco e holerites sintéticos para a grade "Realizado mês a mês" com folha.
require('./_setup');

const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { fetchMonthlySpendingReport } = require('../actual/insights.js');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');

const MONTH = '2026-08';
const PLAN = Object.freeze({
  ...config.actualBudget, transferGroupPatterns: config.actualBudget.transferGroupPatterns, fixedCategories: ['Moradia'],
  guiltFreeCategories: ['Lazer'], fixedRefs: undefined, guiltFreeRefs: undefined,
  investmentCategoryName: 'Aporte', savingsCategoryName: 'Colchao', fixedRatioMax: 0.6,
  guiltFreeRatioMax: 0.2, investmentRatioMin: 0.1, savingsRatioMin: 0.05,
  investmentAccountName: 'Investimentos', recurringIncomeCategories: [], recurringIncomeRefs: undefined,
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

/** Créditos de renda, um gasto em Fixos e, se pedido, um aporte lançado. */
/** @param {any} spec */
function budget({ credits, rent, contribution = 0, mode = 'tracking', loans = {}, categories = [] }) {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  db.prepare("INSERT INTO preferences VALUES ('budgetType', ?)").run(mode);
  const group = db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)');
  for (const row of [['g-inc', 'Receitas', 1], ['g-fix', 'Moradia', 0], ['g-save', 'Futuro', 0]]) group.run(...row);
  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income) VALUES (?,?,?,?)');
  for (const row of [['c-inc', 'Salario', 'g-inc', 1], ['c-fix', 'Aluguel', 'g-fix', 0],
    ['c-bonus', 'Bonus', 'g-inc', 1], ['c-inv', 'Aporte', 'g-save', 0]]) category.run(...row);
  if (Object.keys(loans).length) {
    group.run('g-xfer', config.actualBudget.transferGroupPatterns[0], 0);
    category.run('c-xfer', 'Transferência', 'g-xfer', 0);
  }
  // Categorias de renda extras, cada uma no seu próprio grupo: `[id, nome]`.
  for (const [id, name] of categories) {
    group.run(`g-${id}`, `Grupo ${id}`, 1);
    category.run(id, name, `g-${id}`, 1);
  }
  db.prepare("INSERT INTO accounts (id, name, offbudget) VALUES ('a1','Conta',0)").run();
  db.prepare("INSERT INTO accounts (id, name, offbudget) VALUES ('inv','Investimentos',1)").run();
  const tx = db.prepare(`INSERT INTO transactions (id, amount, date, category, isParent, transferred_id, acct)
    VALUES (?,?,?,?,0,?,?)`);
  // Crédito é o valor, em Salario, ou `[valor, categoria, data]`.
  credits.map(c => [c].flat()).forEach(([amount, cat = 'c-inc', date], i) =>
    tx.run(`in-${i}`, amount, date ?? 20260815 + i, cat, null, 'a1'));
  tx.run('rent', -rent, 20260810, 'c-fix', null, 'a1');
  for (const [conta, amounts] of Object.entries(loans)) {
    db.prepare('INSERT INTO accounts (id, name, offbudget) VALUES (?,?,1)').run(conta, conta);
    db.prepare('INSERT INTO payees (id, name, transfer_acct) VALUES (?,?,?)')
      .run(`p-${conta}`, conta, conta);
    amounts.forEach((entry, i) => {
      const [amount, date = 20260830, category = 'c-xfer', notes] = [entry].flat();
      tx.run(`${conta}-${i}`, amount, date, category, null, 'a1');
      db.prepare('UPDATE transactions SET description = ?, notes = ? WHERE id = ?')
        .run(`p-${conta}`, notes ?? null, `${conta}-${i}`);
    });
  }
  if (contribution) {
    tx.run('ap-in', contribution, 20260820, null, 'ap-out', 'inv');
    tx.run('ap-out', -contribution, 20260820, null, 'ap-in', 'a1');
  }
  return db;
}

const rub = (codigo, tipo, valor, natureza) =>
  ({ codigo, descricao: codigo, referencia: null, tipo, valor, natureza, saldoDevedor: null });
function slip(tipo, disponibilidade, rubricas) {
  const sum = t => rubricas.filter(r => r.tipo === t).reduce((total, r) => total + r.valor, 0);
  return { competencia: MONTH, tipo, parcela: null, rubricas, totalVencimentos: sum('vencimento'),
    totalDescontos: sum('desconto'), liquido: sum('vencimento') - sum('desconto'), disponibilidade,
    fgtsRecolher: 0 };
}
const doc = (...list) => ({ schemaVersion: 2, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p])) });

// Líquido 6.000; descontos em folha 4.000 = 1.500 contribuição + 500 saúde + 1.900 previdência + 100 consignado.
const mensal = () => slip('mensal', '2026-08-30', [
  rub('1', 'vencimento', 1_200_000, 'provento'), rub('2', 'desconto', 200_000, 'imposto'),
  rub('3', 'desconto', 150_000, 'contribuicao'), rub('4', 'desconto', 50_000, 'saude'),
  rub('5', 'desconto', 190_000, 'previdencia'), rub('6', 'desconto', 10_000, 'consignado'),
]);
// Líquido 3.000, previdência extraordinária 300.
const plr = () => slip('plr', '2026-08-15', [
  rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 70_000, 'imposto'),
  rub('5', 'desconto', 30_000, 'previdencia'),
]);

// Bônus de 10.000 creditado, sem retenção: extraordinário, fora da receita-base.
const bonus = () => slip('plr', '2026-08-15', [rub('1', 'vencimento', 1_000_000, 'provento')]);

/** @param {any} input */
function report({ payslips = null, contas = undefined, contractsDoc = null, ...spec }) {
  const db = budget(spec);
  const planConfig = contas ? { ...PLAN, contas } : PLAN;
  const r = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig, referenceDate: new Date(2026, 9, 15),
    payslipDoc: payslips, contractsDoc, includeAccounts: false });
  db.close();
  return r;
}
const gradeOf = (r, cashChange = 700_000) =>
  buildHistoricalGrade([{ month: MONTH, label: 'ago/26', report: r, cashChange }]);
const TABLE = { credits: [600_000, 1_000_000], rent: 900_000 };
const comHolerite = () => doc(mensal(), bonus());

/** Mensal com 2.000 de desconto de adiantamento: líquido 4.000, descontos em folha 4.000. */
const comCompensacao = () => slip('mensal', '2026-08-30', [
  ...mensal().rubricas, rub('7', 'desconto', 200_000, 'compensacao'),
]);

module.exports = { MONTH, PLAN, budget, rub, slip, doc, mensal, plr, bonus, comCompensacao, report, gradeOf,
  TABLE, comHolerite };
