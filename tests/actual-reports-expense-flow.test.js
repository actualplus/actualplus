'use strict';
require('./_setup');

const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const config   = require('../config/config.js');

// ─── DB fixture (mesmo padrão de tests/actual-budget.test.js) ────────────────

function setupExpenseFlowDb() {
  const tmpDir    = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-expense-flow-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const dbPath = path.join(budgetDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT,
      description TEXT, notes TEXT, imported_description TEXT,
      sort_order REAL DEFAULT 0
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0,
      sort_order REAL DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      sort_order REAL DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, sort_order REAL DEFAULT 0
    );
    CREATE TABLE payees (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE reflect_budgets (
      id TEXT, category TEXT, month INTEGER, amount INTEGER
    );
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
  `);
  db.close();
  return { tmpDir, dbPath };
}

function openTestDb(tmpDir) {
  return new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'));
}

function withExpenseFlowTest(fn) {
  const { tmpDir } = setupExpenseFlowDb();
  const origDataDir = config.actualBudget.dataDir;
  const origFixed    = config.actualBudget.fixedCategories;
  const origGuiltFree = config.actualBudget.guiltFreeCategories;
  const origRecurring = config.actualBudget.recurringIncomeCategories;
  config.actualBudget.dataDir = tmpDir;

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/big4.js')];
  delete require.cache[require.resolve('../actual/reports.js')];
  delete require.cache[require.resolve('../actual/index.js')];

  const freshActual = require('../actual');

  try {
    return fn(freshActual, tmpDir);
  } finally {
    config.actualBudget.dataDir           = origDataDir;
    config.actualBudget.fixedCategories   = origFixed;
    config.actualBudget.guiltFreeCategories = origGuiltFree;
    config.actualBudget.recurringIncomeCategories = origRecurring;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/big4.js')];
    delete require.cache[require.resolve('../actual/reports.js')];
    delete require.cache[require.resolve('../actual/index.js')];
  }
}

test('neutral expense flow separates generated labels from identical budget names and preserves cents', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.exec(`INSERT INTO accounts (id,name) VALUES ('a','Outros');
      INSERT INTO category_groups (id,name) VALUES ('large','Outros'),('small','Encargos');
      INSERT INTO categories (id,name,cat_group) VALUES ('c','Sem categoria','large'),('s','Taxa','small'),('tiny','Micro','large');
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('1',-150000,20200601,'c','a'),('2',-500,20200601,'s','a'),
        ('3',-700,20200601,NULL,'a'),('4',-200,20200601,'tiny','a');`);
    db.close();
    config.actualBudget.fixedCategories = ['Outros'];
    const flow = fetchExpenseFlowForMonth('2020-06', { neutral: true });
    assert.deepEqual(flow.totals, { income: 0, expense: 151400 });
    assert.ok(flow.spending.some(row => row.group === 'Outros' && row.value === 150200));
    assert.ok(flow.spending.some(row => row.group == null && row.groupKind === 'other' && row.value === 500));
    assert.ok(flow.spending.some(row => row.group == null && row.groupKind === 'uncategorized' && row.value === 700));
    assert.ok(flow.category.some(row => row.category === 'Sem categoria' && !row.uncategorized));
    assert.ok(flow.category.some(row => row.category == null && row.categoryKind === 'other' && row.value === 200));
    assert.ok(flow.category.some(row => row.category == null && row.categoryKind === 'uncategorized' && row.value === 700));
    assert.ok(flow.pillars.fixed.categories.some(row => row.category == null && row.categoryKind === 'groupOther' && row.group === 'Outros' && row.value === 200));
    assert.equal(flow.buckets[JSON.stringify(['name', 'Outros'])], 'fixed');
    assert.equal(flow.buckets[JSON.stringify(['other', null])], 'other');
    assert.equal(flow.pillars.fixed.total + flow.pillars.guiltFree.total + flow.pillars.other.total, 151400);
    const legacy = fetchExpenseFlowForMonth('2020-06');
    assert.ok(legacy.category.some(row => row.category === 'Outros'));
    assert.ok(legacy.pillars.fixed.categories.some(row => row.category === 'Outros · outras'));
  });
});

test('fetchExpenseFlowForMonth slim: income, spending e totals iguais ao formato completo, sem o resto', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.exec(`INSERT INTO accounts (id,name) VALUES ('a','CC'),('b','Cartão');
      INSERT INTO category_groups (id,name) VALUES ('large','Moradia'),('small','Encargos'),('tiny','Micro');
      INSERT INTO category_groups (id,name,is_income) VALUES ('inc','Receitas',1);
      INSERT INTO categories (id,name,cat_group) VALUES ('c','Aluguel','large'),('s','Taxa','small'),
        ('m','Cafezinho','tiny'),('sal','Salário','inc');
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('1',-150000,20200601,'c','a'),('2',-500,20200601,'s','a'),('3',-300,20200601,'m','b'),
        ('4',-700,20200601,NULL,'a'),('5',2000,20200601,'c','a'),
        ('6',500000,20200601,'sal','a'),('7',-4000,20200601,'sal','a');`);
    db.close();
    config.actualBudget.fixedCategories = ['Moradia'];
    for (const neutral of [true, false]) {
      const full = fetchExpenseFlowForMonth('2020-06', { neutral });
      const slim = fetchExpenseFlowForMonth('2020-06', { neutral, slim: true });
      assert.deepEqual(slim.income, full.income);
      assert.deepEqual(slim.spending, full.spending);
      assert.deepEqual(slim.totals, full.totals);
      assert.deepEqual(Object.keys(slim).sort(), ['income', 'spending', 'totals']);
    }
    const full = fetchExpenseFlowForMonth('2020-06', { neutral: true });
    assert.ok(full.spending.some(row => row.groupKind === 'other'), 'fixture funde grupos pequenos');
    assert.ok(full.spending.some(row => row.groupKind === 'uncategorized'), 'fixture tem sem categoria');
  });
});

test('fetchExpenseFlowForMonth: retorna income/spending/category/totals + buckets por grupo', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_inc', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_fixed', 'Moradia', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_other', 'Lazer', 0, 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_salary', 'Salário', 'g_inc', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fixed', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_fun', 'Cinema', 'g_other', 0, 0);

    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t1', 500000, 20260615, 'c_salary', 'acc1', 0, 0, null);
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t2', -150000, 20260610, 'c_rent', 'acc1', 0, 0, null);
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t3', -50000, 20260612, 'c_fun', 'acc1', 0, 0, null);
    db.close();

    config.actualBudget.fixedCategories    = ['Moradia'];
    config.actualBudget.guiltFreeCategories = [];

    const result = fetchExpenseFlowForMonth('2026-06');
    assert.equal(result.totals.income, 500000);
    assert.equal(result.totals.expense, 200000);
    assert.ok(result.income.length > 0);
    assert.ok(result.spending.length > 0);
    assert.ok(result.category.length > 0);
    assert.equal(result.buckets['Moradia'], 'fixed');
    assert.equal(result.buckets['Lazer'], 'other');
  });
});

test('fetchExpenseFlowForMonth: marca como salário só a categoria configurada em "O que é salário?"', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_inc', 'Receitas', 1, 0, 0);
    const cat = db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)');
    cat.run('c_salary', 'Salário', 'g_inc', 0, 0);
    cat.run('c_freelance', 'Freelance', 'g_inc', 0, 0);
    const ins = db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)');
    ins.run('t1', 500000, 20260615, 'c_salary', 'acc1', 0, 0, null);
    ins.run('t2', 100000, 20260616, 'c_freelance', 'acc1', 0, 0, null);
    db.close();

    config.actualBudget.recurringIncomeCategories = ['Salário'];
    const result = fetchExpenseFlowForMonth('2026-06');
    const salary = result.income.find(row => row.source === 'Salário');
    const freelance = result.income.find(row => row.source === 'Freelance');
    assert.equal(salary.salary, true, 'a categoria configurada é o salário');
    assert.equal(freelance.salary, undefined, 'as demais receitas não recebem a marca');
    assert.deepEqual(result.totals, { income: 600000, expense: 0 });
  });
});

// O corte "Por pilar" sai por CATEGORIA, com a regra do Plano: o grupo pequeno de
// Fixos continua em Fixos mesmo fundido no "Outros" do corte por grupo, e oculta e
// sem categoria contam em Outros. As categorias pequenas somam por GRUPO dentro do
// pilar: o grupo leva o próprio nome, ou "<grupo> · outras" quando o pilar já lista
// outra categoria dele.
test('fetchExpenseFlowForMonth: pillars classifica por categoria antes de fundir os grupos pequenos', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Conta Corrente', 0, 0, 0);
    const grp = db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)');
    grp.run('g_fixed', 'Moradia', 0, 0, 0);
    grp.run('g_tax', 'Encargos', 0, 0, 0);
    grp.run('g_gf', 'Lazer', 0, 0, 0);
    grp.run('g_hidden', 'Antigo', 0, 1, 0);
    const cat = db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)');
    cat.run('c_rent', 'Aluguel', 'g_fixed', 0, 0);
    cat.run('c_garden', 'Jardim', 'g_fixed', 0, 0);
    cat.run('c_iof', 'IOF', 'g_tax', 0, 0);
    cat.run('c_ipva', 'IPVA', 'g_tax', 0, 0);
    cat.run('c_fun', 'Cinema', 'g_gf', 0, 0);
    cat.run('c_old', 'Assinatura', 'g_hidden', 0, 0);
    const ins = db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)');
    ins.run('t1', -150000, 20260612, 'c_rent', 'acc1', 0, 0, null);
    ins.run('t2',   -1000, 20260612, 'c_iof',  'acc1', 0, 0, null);
    ins.run('t6',    -800, 20260612, 'c_ipva', 'acc1', 0, 0, null);
    ins.run('t7',    -500, 20260612, 'c_garden', 'acc1', 0, 0, null);
    ins.run('t3',  -50000, 20260612, 'c_fun',  'acc1', 0, 0, null);
    ins.run('t4',   -3000, 20260612, 'c_old',  'acc1', 0, 0, null);
    ins.run('t5',   -2000, 20260612, null,     'acc1', 0, 0, null);
    db.close();

    config.actualBudget.fixedCategories     = ['Moradia', 'Encargos'];
    config.actualBudget.guiltFreeCategories = ['Lazer'];

    const result = fetchExpenseFlowForMonth('2026-06');
    assert.ok(result.spending.some(s => s.group === 'Outros'), 'Encargos é pequeno e vira "Outros" no corte por grupo');
    const pick = pillar => ({ total: pillar.total, categories: pillar.categories.map(c => [c.category, c.value]) });
    assert.deepEqual(pick(result.pillars.fixed), { total: 152300,
      categories: [['Aluguel', 150000], ['Encargos', 1800], ['Moradia · outras', 500]] });
    assert.deepEqual(pick(result.pillars.guiltFree), { total: 50000, categories: [['Cinema', 50000]] });
    assert.deepEqual(pick(result.pillars.other), { total: 5000, categories: [['Assinatura', 3000], ['Sem categoria', 2000]] });
    const pillarsSum = result.pillars.fixed.total + result.pillars.guiltFree.total + result.pillars.other.total;
    assert.equal(pillarsSum, result.totals.expense, 'o corte por pilar soma a mesma despesa do corte por grupo');
  });
});

test('fetchExpenseFlowForMonth: exclui transações de contas off-budget do total de despesa', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc2', 'Investimentos', 1, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_inc', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_other', 'Lazer', 0, 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_salary', 'Salário', 'g_inc', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_fun', 'Cinema', 'g_other', 0, 0);

    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t1', 500000, 20260615, 'c_salary', 'acc1', 0, 0, null);
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t2', -50000, 20260612, 'c_fun', 'acc1', 0, 0, null);
    // Despesa na conta off-budget "Investimentos" — não deve entrar no total de despesa.
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t3', -300000, 20260610, 'c_fun', 'acc2', 0, 0, null);
    db.close();

    config.actualBudget.fixedCategories    = [];
    config.actualBudget.guiltFreeCategories = [];

    const result = fetchExpenseFlowForMonth('2026-06');
    assert.equal(result.totals.expense, 50000); // não 350000
  });
});

test('expense flow and timeline include hidden/uncategorized BRL but exclude USD and Xfers', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth, fetchDailyTimeline }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc_brl', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc_usd', 'Cartão Dólar USD', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_regular', 'Lazer', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_hidden', 'Oculto', 0, 1, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_xfers', '🔄 Xfers', 0, 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_regular', 'Cinema', 'g_regular', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_income', 'Salário', 'g_income', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_hidden', 'Ajuste oculto', 'g_hidden', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_xfers', 'Transferência', 'g_xfers', 0, 0);
    const ins = db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)');
    ins.run('brl-income', 100000, 20260610, 'c_income', 'acc_brl', 0, 0, null);
    ins.run('usd-income', 200000, 20260610, 'c_income', 'acc_usd', 0, 0, null);
    ins.run('regular', -30000, 20260610, 'c_regular', 'acc_brl', 0, 0, null);
    ins.run('hidden', -27000, 20260610, 'c_hidden', 'acc_brl', 0, 0, null);
    ins.run('uncategorized', -5000, 20260610, null, 'acc_brl', 0, 0, null);
    ins.run('usd', -21000, 20260610, 'c_regular', 'acc_usd', 0, 0, null);
    ins.run('xfers', -15000, 20260610, 'c_xfers', 'acc_brl', 0, 0, null);
    db.close();

    const flow = fetchExpenseFlowForMonth('2026-06');
    assert.equal(flow.totals.income, 100000);
    assert.equal(flow.totals.expense, 62000);
    assert.deepEqual(
      flow.category.find(row => row.category === 'Sem categoria'),
      { group: 'Sem categoria', category: 'Sem categoria', value: 5000,
        hidden: false, uncategorized: true },
    );
    assert.equal(flow.category.some(row => row.group === 'Oculto' && row.hidden), true);
    assert.equal(flow.spending.some(row => row.account === 'Cartão Dólar USD'), false);

    const day = fetchDailyTimeline('2026-06').days.find(row => row.day === 10);
    assert.equal(day.expense, 62000);
  });
});

test('expense flow resolves mapped income/Xfers/hidden categories and preserves minor data-quality identities', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth, fetchDailyTimeline }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc_brl', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_regular', 'Lazer', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_hidden', 'Oculto', 0, 1, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_xfers', '🔄 Xfers', 0, 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_income', 'Salário', 'g_income', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_regular', 'Cinema', 'g_regular', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_hidden', 'Ajuste oculto', 'g_hidden', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_xfers', 'Transferência', 'g_xfers', 0, 0);
    db.prepare('INSERT INTO category_mapping (id,transferId) VALUES (?,?)').run('old-income', 'c_income');
    db.prepare('INSERT INTO category_mapping (id,transferId) VALUES (?,?)').run('old-hidden', 'c_hidden');
    db.prepare('INSERT INTO category_mapping (id,transferId) VALUES (?,?)').run('old-xfers', 'c_xfers');

    const insert = db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)');
    insert.run('mapped-income', 100000, 20260610, 'old-income', 'acc_brl', 0, 0, null);
    insert.run('regular', -30000, 20260610, 'c_regular', 'acc_brl', 0, 0, null);
    insert.run('mapped-hidden-minor', -400, 20260610, 'old-hidden', 'acc_brl', 0, 0, null);
    insert.run('uncategorized-minor', -300, 20260610, null, 'acc_brl', 0, 0, null);
    insert.run('mapped-xfers', -7000, 20260610, 'old-xfers', 'acc_brl', 0, 0, null);
    db.close();

    const flow = fetchExpenseFlowForMonth('2026-06');
    assert.equal(flow.totals.income, 100000);
    assert.equal(flow.totals.expense, 30700);
    assert.deepEqual(
      flow.category.find(row => row.category === 'Ajuste oculto'),
      { group: 'Oculto', category: 'Ajuste oculto', value: 400, hidden: true, uncategorized: false },
    );
    assert.deepEqual(
      flow.category.find(row => row.category === 'Sem categoria'),
      { group: 'Sem categoria', category: 'Sem categoria', value: 300, hidden: false, uncategorized: true },
    );
    assert.equal(flow.spending.some(row => row.group === 'Oculto'), true);
    assert.equal(flow.spending.some(row => row.group === 'Sem categoria'), true);

    const day = fetchDailyTimeline('2026-06').days.find(row => row.day === 10);
    assert.equal(day.income, 100000);
    assert.equal(day.expense, 30700);
  });
});

test('fetchExpenseFlowForMonth: mês sem transações retorna arrays vazios sem lançar', () => {
  withExpenseFlowTest(({ fetchExpenseFlowForMonth }) => {
    const result = fetchExpenseFlowForMonth('2020-01');
    assert.deepEqual(result.income, []);
    assert.deepEqual(result.spending, []);
    assert.deepEqual(result.category, []);
    assert.deepEqual(result.buckets, {});
  });
});

// ─── fetchDailyTimeline: mesma convenção de "despesa operacional" que o Destino da Despesa ──

test('fetchDailyTimeline: exclui despesas de contas off-budget do total do dia', () => {
  withExpenseFlowTest(({ fetchDailyTimeline }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc2', 'Investimentos', 1, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_other', 'Lazer', 0, 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_fun', 'Cinema', 'g_other', 0, 0);

    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t1', -50000, 20260612, 'c_fun', 'acc1', 0, 0, null);
    // Despesa na conta off-budget "Investimentos" — não deve entrar no total do dia.
    db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)').run('t2', -300000, 20260612, 'c_fun', 'acc2', 0, 0, null);
    db.close();

    const timeline = fetchDailyTimeline('2026-06');
    const day12 = timeline.days.find(d => d.date === '2026-06-12');
    assert.equal(day12.expense, 50000); // não 350000
  });
});

// ─── buckets por grupo nos relatórios de período (Destino da despesa) ─────────

test('fetchDailyReportData: payload traz buckets por grupo classificados pela config', async () => {
  await withExpenseFlowTest(async ({ fetchDailyReportData }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_fixed', 'Moradia', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_gf',    'Lazer',   0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g_other', 'Saúde',   0, 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_rent',   'Aluguel', 'g_fixed', 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_fun',    'Cinema',  'g_gf',    0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c_doctor', 'Médico',  'g_other', 0, 0);
    const ins = db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)');
    ins.run('t1', -150000, 20260612, 'c_rent',   'acc1', 0, 0, null);
    ins.run('t2',  -50000, 20260612, 'c_fun',    'acc1', 0, 0, null);
    ins.run('t3',  -30000, 20260612, 'c_doctor', 'acc1', 0, 0, null);
    db.close();

    config.actualBudget.fixedCategories     = ['Moradia'];
    config.actualBudget.guiltFreeCategories = ['Lazer'];

    const data = await fetchDailyReportData('2026-06-12');
    assert.deepEqual(data.buckets, { Moradia: 'fixed', Lazer: 'guiltFree', 'Saúde': 'other' });
  });
});

test('fetchWeeklyReportData: big4Config opcional inclui snapshot e mantém chamada de um argumento', () => {
  withExpenseFlowTest(({ fetchWeeklyReportData }) => {
    const legacyData = fetchWeeklyReportData('2026-06-12');
    assert.equal(legacyData.big4Snapshot, null);

    const data = fetchWeeklyReportData('2026-06-12', {
      fixedCategories: [],
      guiltFreeCategories: [],
      investmentAccountName: 'Investimentos',
      savingsAccountName: 'Economias',
      fixedRatioMax: 0.55,
      investmentRatioMin: 0.10,
      savingsRatioMin: 0.05,
      guiltFreeRatioMax: 0.20,
      investmentGoal: 0,
    });

    assert.match(data.big4Snapshot.currentMonth, /^\d{4}-\d{2}$/);
    assert.ok(data.big4Snapshot.fixed);
    assert.ok(data.big4Snapshot.investment);
    assert.ok(data.big4Snapshot.savings);
  });
});

test('semanal de domingo a sábado usa só os lançamentos até sábado, inclusive no Plano', () => {
  withExpenseFlowTest(({ fetchWeeklyReportData }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.exec(`INSERT INTO accounts (id,name) VALUES ('a','Conta');
      INSERT INTO category_groups (id,name) VALUES ('g','Moradia');
      INSERT INTO categories (id,name,cat_group) VALUES ('c','Aluguel','g');
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('anterior',-1000,20260621,'c','a'),
        ('domingo',-2000,20260628,'c','a'),
        ('sabado-importado-depois',-3000,20260704,'c','a'),
        ('fora-do-periodo',-7000,20260705,'c','a');`);
    db.close();
    const report = fetchWeeklyReportData('2026-07-05', { fixedCategories: ['Moradia'] });
    assert.equal(report.startDate, '2026-06-28');
    assert.equal(report.endDate, '2026-07-05');
    assert.equal(report.prevStartDate, '2026-06-21');
    assert.equal(report.total, 5000);
    assert.equal(report.prevTotal, 1000);
    assert.equal(report.onBudgetBalances[0].balance, -6000);
    assert.equal(report.big4Snapshot.currentMonth, '2026-07');
    assert.equal(report.big4Snapshot.fixed.amount, 3000);
    const monthEnd = fetchWeeklyReportData('2027-08-01', { fixedCategories: ['Moradia'] });
    assert.equal(monthEnd.big4Snapshot.currentMonth, '2027-07');
    assert.equal(monthEnd.big4Snapshot.partial, false);
  });
});

// O Big-4 embutido nos e-mails diário e semanal lia o mês corrente SEM receber o
// snapshot canônico. Em Tracking passava despercebido; em Envelope o relatório
// mensal cai no caminho de snapshot ausente (alocações vazias) e os dois e-mails
// divergem do que a web mostra no mesmo dia, sem nada acusando.
test('diário e semanal repassam o budgetSnapshot ao Big-4 embutido', () => {
  withExpenseFlowTest(({ fetchDailyReportData, fetchWeeklyReportData }) => {
    const big4Config = {
      fixedCategories: [], guiltFreeCategories: [],
      investmentAccountName: 'Investimentos', savingsAccountName: 'Economias',
      fixedRatioMax: 0.55, guiltFreeRatioMax: 0.20,
    };
    const snapshot = {
      mode: 'envelope', available: true, unavailableReason: null,
      totals: { toBudget: 0, allocated: 0, receivedIncome: 0, spent: 0, balance: 0 },
      groups: [],
    };

    for (const [nome, data] of [
      ['diário', fetchDailyReportData('2026-06-12', big4Config, { budgetSnapshot: snapshot })],
      ['semanal', fetchWeeklyReportData('2026-06-12', big4Config, { budgetSnapshot: snapshot })],
    ]) {
      assert.equal(data.big4Snapshot.budgetSemantics.mode, 'envelope', nome);
      assert.equal(data.big4Snapshot.budgetSemantics.available, true,
        `${nome}: snapshot chegou degradado — é o bug que este teste guarda`);
      assert.equal(data.big4Snapshot.budgetSemantics.referenceKind, 'funding', nome);
    }
  });
});

// 24% das despesas operacionais de fixture sintético não têm payee vinculado, e TODAS têm o
// nome do comerciante em `notes`. Sem a cadeia de fallback, o texto do e-mail
// imprimia a string "null" e o HTML imprimia "—" com o nome real rebaixado a
// cinza 12px na linha de baixo. `t.description` é a FK de payee, não texto.
test('_fetchPeriodSpending: payee cai para notes e depois para imported_description', () => {
  withExpenseFlowTest(({ fetchDailyReportData }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('a1', 'CC', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g1', 'Alimentação', 0, 0, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)').run('c1', 'Restaurante', 'g1', 0, 0);
    db.prepare('INSERT INTO payees (id,name,tombstone) VALUES (?,?,?)').run('p1', 'Mercado X', 0);

    const ins = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,tombstone,isParent,transferred_id,description,notes,imported_description)
      VALUES (?,?,?,?,?,0,0,NULL,?,?,?)`);
    ins.run('t1', -40000, 20260610, 'c1', 'a1', 'p1',  null,                 null);
    ins.run('t2', -30000, 20260610, 'c1', 'a1', null,  'RESTAURANTE BETA',  null);
    ins.run('t3', -20000, 20260610, 'c1', 'a1', null,  null,                 'IMPORTADO LTDA');
    ins.run('t4', -10000, 20260610, 'c1', 'a1', null,  '   ',                null);
    db.close();

    const data = fetchDailyReportData('2026-06-10', null);
    const byValor = Object.fromEntries(data.topTransactions.map(t => [t.valor, t.payee]));
    assert.equal(byValor[40000], 'Mercado X',         'payee vinculado ganha');
    assert.equal(byValor[30000], 'RESTAURANTE BETA', 'sem payee, vale a nota');
    assert.equal(byValor[20000], 'IMPORTADO LTDA',    'sem nota, vale a descrição importada');
    assert.equal(byValor[10000], null,                'nota só de espaços não conta — o e-mail imprime —');

    // txCount conta o período INTEIRO; topTransactions é truncado em 10 e não
    // serve para decidir se agregar por categoria informa alguma coisa.
    assert.equal(data.txCount, 4);
    assert.equal(data.byCategory.length, 1, '4 transações numa categoria: a agregação informa');
  });
});

test('e-mails de período: parte de divisão herda o favorecido do pai; variação por categoria', () => {
  withExpenseFlowTest(({ fetchDailyReportData }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.exec('ALTER TABLE transactions ADD COLUMN parent_id TEXT');
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('a1', 'CC', 0, 0, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)').run('g1', 'Casa', 0, 0, 0);
    const category = db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,hidden) VALUES (?,?,?,?,?)');
    category.run('c1', 'Limpeza', 'g1', 0, 0);
    category.run('c2', 'Viagem', 'g1', 0, 0);
    db.prepare('INSERT INTO payees (id,name,tombstone) VALUES (?,?,?)').run('p1', 'Mercado X', 0);
    const ins = db.prepare(`INSERT INTO transactions
      (id,amount,date,category,acct,tombstone,isParent,transferred_id,description,parent_id)
      VALUES (?,?,?,?,'a1',0,?,NULL,?,?)`);
    ins.run('pai', -3000, 20260610, null, 1, 'p1', null);
    ins.run('filho', -3000, 20260610, 'c1', 0, null, 'pai');
    ins.run('ontem', -9000, 20260609, 'c2', 0, null, null);
    db.close();

    const data = fetchDailyReportData('2026-06-10', null);
    assert.deepEqual(data.topTransactions.map(t => t.payee), ['Mercado X']);
    assert.deepEqual(data.categoryChanges, [
      { categoria: 'Viagem', delta: -9000 }, { categoria: 'Limpeza', delta: 3000 },
    ]);
  });
});
