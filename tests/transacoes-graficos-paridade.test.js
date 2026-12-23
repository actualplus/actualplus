'use strict';
require('./_setup');

// "Gasto por grupo" de Transações × rosca do Dashboard: com o mesmo mês e sem
// filtros, o total de cada grupo é o mesmo número (mesma regra de despesa
// líquida de `actual/fluxo.js`), em dados sintéticos com reembolso, transferência,
// conta fora do orçamento, lançamento sem categoria e dois favorecidos iguais.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const { spendingByGroup, NO_GROUP } = require('../web/transacoes-model.js');

function setupDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-paridade-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const db = new Database(path.join(budgetDir, 'db.sqlite'));
  db.exec(`
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order REAL DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, sort_order REAL DEFAULT 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, sort_order REAL DEFAULT 0);
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0,
      transferred_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order REAL DEFAULT 0,
      starting_balance_flag INTEGER DEFAULT 0
    );
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone, isParent AS is_parent, isChild AS is_child, transferred_id AS transfer_id,
             acct AS account, sort_order, notes, description AS payee, imported_description AS imported_payee
      FROM transactions;
    INSERT INTO accounts (id,name,offbudget) VALUES ('a','Conta',0),('off','Corretora',1);
    INSERT INTO category_groups (id,name,is_income) VALUES ('gc','Casa',0),('gl','Lazer',0),('gs','Saúde',0),('gr','Renda',1),('gx','Xfers',0);
    INSERT INTO categories (id,name,cat_group) VALUES ('c1','Aluguel','gc'),('c2','Luz','gc'),('l1','Cinema','gl'),('s1','Plano','gs'),('r1','Salário','gr'),('x1','Aporte','gx');
    INSERT INTO transactions (id,amount,date,category,acct) VALUES
      ('1',-500000,20260605,'c1','a'),('2',-120000,20260610,'c2','a'),('3',-300000,20260612,'l1','a'),
      ('4',-250000,20260614,'s1','a'),('5',100000,20260620,'s1','a'),
      ('6',-150000,20260621,NULL,'a'),('7',900000,20260601,'r1','a'),
      ('8',-400000,20260622,'x1','a'),('9',-800000,20260623,'l1','off'),
      ('10',-60000,20260705,'c1','a');
  `);
  db.close();
  return tmpDir;
}

test('Transações e rosca: o total por grupo é o mesmo no mesmo mês, sem filtros', () => {
  const tmpDir = setupDb();
  const original = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  for (const file of ['db', 'insights', 'big4', 'reports', 'index']) delete require.cache[require.resolve(`../actual/${file}.js`)];
  try {
    const { fetchExpenseFlowForMonth } = require('../actual/reports.js');
    const { fetchMonthTransactions } = require('../actual/insights.js');
    const flow = fetchExpenseFlowForMonth('2026-06', { neutral: true });
    const donut = new Map();
    for (const row of flow.spending) donut.set(row.groupId ?? NO_GROUP, (donut.get(row.groupId ?? NO_GROUP) || 0) + row.value);
    const transactions = fetchMonthTransactions('2026-06');
    assert.ok(transactions.every(t => 'groupId' in t), 'o payload de Transações traz o id do grupo');
    const bars = new Map(spendingByGroup(transactions).groups.map(g => [g.id, g.value]));
    assert.deepEqual(Object.fromEntries(bars), Object.fromEntries(donut));
    assert.equal(bars.get('gc'), 620000);
    assert.equal(bars.get('gs'), 150000, 'reembolso abate o gasto do grupo');
    assert.equal(bars.get(NO_GROUP), 150000);
    assert.equal(bars.has('gx'), false, 'transferência fica fora');
    assert.equal(bars.get('gl'), 300000, 'conta fora do orçamento fica fora');
  } finally {
    config.actualBudget.dataDir = original;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const file of ['db', 'insights', 'big4', 'reports', 'index']) delete require.cache[require.resolve(`../actual/${file}.js`)];
  }
});
