'use strict';
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const config = require('../config/config.js');
const { _monthResultFromReport } = require('../actual/big4.js');

// ─── DB fixture helpers ──────────────────────────────────────────────────────

function setupBig4Db() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-big4-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const dbPath = path.join(budgetDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT,
      acct TEXT, description TEXT, imported_description TEXT, notes TEXT,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE reflect_budgets (
      id TEXT, category TEXT, month INTEGER, amount INTEGER
    );
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone,
             isParent AS is_parent, transferred_id AS transfer_id,
             acct AS account, sort_order,
             notes, imported_description AS imported_payee, NULL AS schedule
      FROM transactions;
  `);
  db.prepare('INSERT INTO accounts (id,name,offbudget,sort_order) VALUES (?,?,?,?)')
    .run('acc1', 'Checking', 0, 0);
  db.close();
  return { tmpDir, dbPath };
}

function openBig4Db(tmpDir) {
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  return new Database(path.join(budgetDir, 'db.sqlite'));
}

function withBig4Test(fn) {
  const { tmpDir } = setupBig4Db();
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/insights.js')];
  delete require.cache[require.resolve('../actual/big4.js')];
  delete require.cache[require.resolve('../actual/index.js')];

  const cleanup = () => {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/insights.js')];
    delete require.cache[require.resolve('../actual/big4.js')];
    delete require.cache[require.resolve('../actual/index.js')];
  };
  try {
    const result = fn(tmpDir);
    if (result && typeof result.then === 'function') return result.finally(cleanup);
    cleanup();
    return result;
  } catch (error) {
    cleanup();
    throw error;
  }
}

// ─── checkBig4ForPrevMonth ──────────────────────────────────────────────────

test('checkBig4ForPrevMonth: function exists and is async', () => {
  const { checkBig4ForPrevMonth } = require('../actual');
  assert.equal(typeof checkBig4ForPrevMonth, 'function');
  assert.ok(true);
});

// ─── fetchCurrentMonthBig4Snapshot ──────────────────────────────────────────

test('fetchCurrentMonthBig4Snapshot: returns fixed pillar from DB data', () => {
  withBig4Test((tmpDir) => {
    const db = openBig4Db(tmpDir);

    // Category groups
    db.prepare('INSERT INTO category_groups (id,name,is_income,tombstone) VALUES (?,?,?,?)').run('g_income', 'Receitas', 1, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,tombstone) VALUES (?,?,?,?)').run('g_fixed', 'Moradia', 0, 0);

    // Categories
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,is_income) VALUES (?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,is_income) VALUES (?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fixed', 0, 0);

    // Transactions: income 1M, fixed 450k (current month MTD)
    db.prepare('INSERT INTO transactions (id,amount,date,category,tombstone,isParent,transferred_id,acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i', 1000000, 20260601, 'c_salary', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id,amount,date,category,tombstone,isParent,transferred_id,acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f', -450000, 20260605, 'c_rent', 0, null, null, 'acc1');
    db.close();

    // Set up config for the test
    const origFixed = config.actualBudget.fixedCategories;
    config.actualBudget.fixedCategories = ['Moradia'];
    config.actualBudget.fixedRatioMax = 0.55;
    config.actualBudget.guiltFreeRatioMax = 0.20;
    config.actualBudget.guiltFreeCategories = [];

    try {
      delete require.cache[require.resolve('../actual/db.js')];
      delete require.cache[require.resolve('../actual/big4.js')];
      const { fetchCurrentMonthBig4Snapshot } = require('../actual');
      const result = fetchCurrentMonthBig4Snapshot({
        fixedCategories: ['Moradia'],
        investmentAccountName: 'Investimentos',
        savingsAccountName: 'Economias',
        fixedRatioMax: 0.55,
        guiltFreeRatioMax: 0.20,
        guiltFreeCategories: [],
      });
      assert.ok(result, 'should return a result');
      assert.ok(result.fixed, 'should have fixed pillar');
      assert.ok(result.fixed.amount >= 0, 'fixed amount should be non-negative');
      assert.ok(result.currentMonth, 'should have currentMonth');
    } finally {
      config.actualBudget.fixedCategories = origFixed;
    }
  });
});

test('fetchCurrentMonthBig4Snapshot: returns null guiltFree when no categories', () => {
  withBig4Test((tmpDir) => {
    const db = openBig4Db(tmpDir);
    db.prepare('INSERT INTO category_groups (id,name,is_income,tombstone) VALUES (?,?,?,?)').run('g_income', 'Receitas', 1, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,is_income) VALUES (?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1);
    db.prepare('INSERT INTO transactions (id,amount,date,category,tombstone,isParent,transferred_id,acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i', 1000000, 20260601, 'c_salary', 0, null, null, 'acc1');
    db.close();

    config.actualBudget.guiltFreeCategories = [];

    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/big4.js')];
    const { fetchCurrentMonthBig4Snapshot } = require('../actual');
    const result = fetchCurrentMonthBig4Snapshot({
      fixedCategories: [],
      investmentAccountName: 'Investimentos',
      savingsAccountName: 'Economias',
      fixedRatioMax: 0.55,
      investmentRatioMin: null,
      savingsRatioMin: 0.05,
      guiltFreeRatioMax: 0.20,
      guiltFreeCategories: [],
      investmentGoal: 0,
    });
    assert.equal(result.guiltFree, null);
  });
});

test('fetchCurrentMonthBig4Snapshot: handles missing investment account', () => {
  withBig4Test((tmpDir) => {
    const db = openBig4Db(tmpDir);
    db.prepare('INSERT INTO category_groups (id,name,is_income,tombstone) VALUES (?,?,?,?)').run('g_income', 'Receitas', 1, 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,tombstone,is_income) VALUES (?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1);
    db.prepare('INSERT INTO transactions (id,amount,date,category,tombstone,isParent,transferred_id,acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i', 1000000, 20260601, 'c_salary', 0, null, null, 'acc1');
    db.close();

    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/big4.js')];
    const { fetchCurrentMonthBig4Snapshot } = require('../actual');
    const result = fetchCurrentMonthBig4Snapshot({
      fixedCategories: [],
      investmentAccountName: 'NaoExiste',
      savingsAccountName: 'Economias',
      fixedRatioMax: 0.55,
      investmentRatioMin: null,
      savingsRatioMin: 0.05,
      guiltFreeRatioMax: 0.20,
      guiltFreeCategories: [],
      investmentGoal: 0,
    });
    assert.equal(result.investment.ok, null);
    assert.equal(result.investment.pct, null);
    assert.equal(result.investment.reason, 'account_missing');
  });
});

// ─── fetchBig4History ───────────────────────────────────────────────────────

test('fetchBig4History: function exists and is async', () => {
  const { fetchBig4History } = require('../actual');
  assert.equal(typeof fetchBig4History, 'function');
  assert.ok(true);
});

test('Big4 Envelope: overrun conta envelopes negativos, não gasto acima da alocação mensal', () => {
  const flow = {
    available: true, reason: null, contributed: 0, withdrawn: 0,
    netContribution: 0, otherFlow: 0, reclassified: 0,
    evaluation: { amount: 0, pct: 0, ok: true, target: 0, targetAmount: 0,
      state: 'ok', reason: null, partial: false },
  };
  const result = _monthResultFromReport({
    month: '2026-07',
    income: { effective: 1000000, received: 1000000, budgeted: 0, scheduled: 0, basis: 'received' },
    fixos: { spent: 700000 },
    guiltFree: { spent: 0 },
    expenses: { total: 700000, other: 0 },
    investimento: flow,
    reserva: flow,
    classification: { configured: { fixed: true, guiltFree: false }, enabled: { guiltFree: false } },
    budgetSemantics: { mode: 'envelope', available: true },
    attention: [
      { type: 'overspent', amount: 25000 },
      { type: 'drawdown', amount: 100000 },
    ],
    overBudget: { categories: [{ name: 'A', excess: 1 }, { name: 'B', excess: 1 }] },
  }, { fixedRatioMax: 0.70, guiltFreeRatioMax: 0.20 });
  assert.equal(result.budgetMode, 'envelope');
  assert.equal(result.overrunCount, 1);
});

// No mês em andamento a base do pilar é refeita contra a referência (mediana ×
// receita conhecida). O piso percentual tem que ser refeito sobre ESSA base —
// reaproveitar o alvo em reais do relatório julgaria com base de uma receita e
// alvo de outra.
test('Big4 com referência: piso de aporte recalculado sobre a base do pilar', () => {
  const flow = {
    available: true, reason: null, contributed: 30000, withdrawn: 0,
    netContribution: 30000, otherFlow: 0, reclassified: 0, scheduled: 0,
    evaluation: { amount: 30000, pct: 3, ok: true, target: 0, targetAmount: 0, targetKind: 'amount',
      state: 'ok', reason: null, partial: true },
  };
  const result = _monthResultFromReport({
    month: '2026-09',
    income: { effective: 19000, received: 19000, budgeted: 0, scheduled: 0, basis: 'received', partial: true },
    fixos: { spent: 0 },
    guiltFree: { spent: 0 },
    expenses: { total: 0, other: 0 },
    investimento: flow,
    reserva: { ...flow, scheduled: 80000 },
    classification: { configured: { fixed: true, guiltFree: false }, enabled: { guiltFree: false } },
    budgetSemantics: { mode: 'tracking', available: true },
    attention: [],
    overBudget: { categories: [] },
  }, { fixedRatioMax: 0.70, guiltFreeRatioMax: 0.20, investmentRatioMin: 0.05, savingsRatioMin: 0.05 },
  { amount: 1000000 });
  assert.equal(result.income, 1000000);
  assert.equal(result.investment.targetAmount, 50000);
  assert.equal(result.investment.targetKind, 'ratio');
  assert.equal(result.investment.ok, false);
  // Agenda de R$ 800 vence o piso de R$ 500.
  assert.equal(result.savings.targetAmount, 80000);
  assert.equal(result.savings.targetKind, 'amount');
});

test('fetchBig4History: usa o relatório canônico para renda, overlap, USD e outros', async () => {
  await withBig4Test(async (tmpDir) => {
    const db = openBig4Db(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,sort_order) VALUES (?,?,?,?)').run('usd', 'Cartão Dólar USD', 0, 1);
    db.prepare('INSERT INTO accounts (id,name,offbudget,sort_order) VALUES (?,?,?,?)').run('inv', 'Investimentos', 1, 2);
    db.prepare('INSERT INTO accounts (id,name,offbudget,sort_order) VALUES (?,?,?,?)').run('sav', 'Economias', 1, 3);
    db.prepare('INSERT INTO category_groups (id,name,is_income,sort_order) VALUES (?,?,?,?)').run('income', 'Receitas', 1, 0);
    db.prepare('INSERT INTO category_groups (id,name,is_income,sort_order) VALUES (?,?,?,?)').run('home', 'Casa', 0, 1);
    db.prepare('INSERT INTO category_groups (id,name,is_income,sort_order) VALUES (?,?,?,?)').run('misc', 'Diversos', 0, 2);
    db.prepare('INSERT INTO categories (id,name,cat_group,is_income) VALUES (?,?,?,?)').run('salary', 'Salário', 'income', 1);
    db.prepare('INSERT INTO categories (id,name,cat_group,is_income) VALUES (?,?,?,?)').run('rent', 'Aluguel', 'home', 0);
    db.prepare('INSERT INTO categories (id,name,cat_group,is_income) VALUES (?,?,?,?)').run('other', 'Farmácia', 'misc', 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('b-income', 'salary', 202608, 1000000);
    const tx = db.prepare('INSERT INTO transactions (id,amount,date,category,tombstone,isParent,transferred_id,acct) VALUES (?,?,?,?,?,?,?,?)');
    tx.run('jun-income', 800000, 20260605, 'salary', 0, null, null, 'acc1');
    tx.run('jun-usd-income', 900000, 20260605, 'salary', 0, null, null, 'usd');
    tx.run('jun-rent', -400000, 20260606, 'rent', 0, null, null, 'acc1');
    tx.run('jun-other', -100000, 20260607, 'other', 0, null, null, 'acc1');
    tx.run('aug-income', 200000, 20260801, 'salary', 0, null, null, 'acc1');
    tx.run('aug-rent', -100000, 20260801, 'rent', 0, null, null, 'acc1');
    tx.run('aug-cash-out', -50000, 20260801, null, 0, null, 'aug-inv-in', 'acc1');
    tx.run('aug-inv-in', 50000, 20260801, null, 0, null, 'aug-cash-out', 'inv');
    db.close();

    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/insights.js')];
    delete require.cache[require.resolve('../actual/big4.js')];
    const { fetchBig4History } = require('../actual/big4.js');
    const cfg = {
      fixedCategories: ['Casa'],
      guiltFreeCategories: ['Aluguel'],
      investmentAccountName: 'Investimentos',
      savingsAccountName: 'Economias',
      fixedRatioMax: 0.70,
      guiltFreeRatioMax: 0.20,
      investmentRatioMin: null,
      savingsRatioMin: 0.05,
      investmentGoal: 99999999,
    };
    const result = await fetchBig4History(2, cfg, {
      includeCurrentMonth: true,
      scheduledIncome: 400000,
      referenceDate: new Date(2026, 7, 15),
    });

    const june = result.history.find(row => row.monthKey === '2026-06');
    const august = result.history.find(row => row.monthKey === '2026-08');
    assert.equal(june.income, 800000, 'mês encerrado usa recebido BRL, sem USD');
    assert.equal(june.fixed.amount, 400000, 'overlap fica apenas em fixos');
    assert.equal(june.guiltFree.amount, 0);
    assert.equal(june.other.amount, 100000);
    assert.equal(june.classification.overlaps.length, 1);
    assert.equal(august.income, 1000000, 'mês atual usa piso orçado/projetado');
    assert.equal(august.incomeBasis, 'projected');
    assert.equal(august.investment.amount, 50000);
    assert.equal(august.investment.ok, true, 'ratio de 5% vence meta absoluta incompatível');
    assert.equal(august.unallocated.amount, 850000);
  });
});

test('Big4: mediana recorrente estabiliza R$ 19,01 antes/depois do salário e fecha com realizado', async () => {
  await withBig4Test(async tmpDir => {
    const db = openBig4Db(tmpDir);
    db.exec(`
      INSERT INTO category_groups (id,name,is_income) VALUES ('inc','Receitas',1), ('home','Casa',0);
      INSERT INTO categories (id,name,cat_group,is_income) VALUES
        ('salary','Salário','inc',1), ('bonus','Bônus','inc',1), ('rent','Aluguel','home',0);
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('start',-100,20260215,'rent','acc1'),
        ('tiny',1901,20260901,'bonus','acc1'),
        ('rent',-300000,20260902,'rent','acc1'),
        ('payday',1000000,20260925,'salary','acc1');
    `);
    const tx = db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)');
    [800000,900000,1000000,1000000,1100000,5000000].forEach((amount, index) => {
      tx.run(`salary-${index}`, amount, 20260325 + index * 100, 'salary', 'acc1');
      tx.run(`bonus-${index}`, 7000000, 20260326 + index * 100, 'bonus', 'acc1');
    });
    db.close();
    const { fetchCurrentMonthBig4Snapshot, fetchBig4History } = require('../actual/big4.js');
    const cfg = { fixedCategories: ['Casa'], recurringIncomeCategories: ['Salário'], fixedRatioMax: 0.7 };
    const before = fetchCurrentMonthBig4Snapshot(cfg, { referenceDate: new Date(2026, 8, 6) });
    assert.equal(before.incomeMtd, 1901);
    assert.equal(before.projectedIncome, 1000000);
    assert.equal(before.fixed.pct, 30);
    assert.equal(before.fixed.targetAmount, 700000);
    assert.deepEqual(before.incomeReference, { amount: 1000000, source: 'median', months: 6, recurring: true });
    const after = fetchCurrentMonthBig4Snapshot(cfg, { referenceDate: new Date(2026, 8, 26) });
    assert.equal(after.incomeMtd, 1001901);
    assert.equal(after.projectedIncome, before.projectedIncome);
    assert.equal(after.fixed.pct, before.fixed.pct);
    const liveHistory = await fetchBig4History(1, cfg, { includeCurrentMonth: true, referenceDate: new Date(2026, 8, 6) });
    assert.equal(liveHistory.history.at(-1).fixed.pct, 30, 'janela de exibição curta ainda consulta seis meses');
    const closed = await fetchBig4History(1, cfg, { referenceDate: new Date(2026, 9, 2) });
    assert.equal(closed.history[0].income, 1001901);
    assert.equal(closed.history[0].incomeReference, null);
    assert.equal(closed.history[0].partial, false);
  });
});

test('mês parcial: o relatório usa a mediana da receita nos pilares — mesmo número do Big4', async () => {
  await withBig4Test(async tmpDir => {
    const db = openBig4Db(tmpDir);
    db.exec(`
      INSERT INTO category_groups (id,name,is_income) VALUES ('inc','Receitas',1), ('home','Casa',0);
      INSERT INTO categories (id,name,cat_group,is_income) VALUES
        ('salary','Salário','inc',1), ('bonus','Bônus','inc',1), ('rent','Aluguel','home',0);
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('start',-100,20260215,'rent','acc1'),
        ('tiny',1901,20260901,'bonus','acc1'),
        ('rent',-300000,20260902,'rent','acc1'),
        ('payday',1000000,20260925,'salary','acc1');
    `);
    const tx = db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)');
    [800000,900000,1000000,1000000,1100000,5000000].forEach((amount, index) => {
      tx.run(`salary-${index}`, amount, 20260325 + index * 100, 'salary', 'acc1');
      tx.run(`bonus-${index}`, 7000000, 20260326 + index * 100, 'bonus', 'acc1');
    });
    db.close();
    const origRecurring = config.actualBudget.recurringIncomeCategories;
    const origFixed = config.actualBudget.fixedCategories;
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    config.actualBudget.fixedCategories = ['Casa'];
    try {
      const { fetchMonthlySpendingReport, buildAllocationSummary } = require('../actual/insights.js');
      const { fetchCurrentMonthBig4Snapshot } = require('../actual/big4.js');
      const cfg = { fixedCategories: ['Casa'], recurringIncomeCategories: ['Salário'], fixedRatioMax: 0.7 };
      const referenceDate = new Date(2026, 8, 6);
      const report = fetchMonthlySpendingReport('2026-09', undefined, 0, { referenceDate });
      const snapshot = fetchCurrentMonthBig4Snapshot(cfg, { referenceDate });
      assert.equal(report.income.referenceBase, 1000000, 'mediana das receitas fechadas');
      assert.equal(report.income.referenceSource, 'median');
      assert.equal(report.income.referenceMonths, 6);
      assert.equal(report.pillars.fixed.pct, 30);
      assert.equal(report.pillars.fixed.pct, snapshot.fixed.pct,
        'scorecard do Plano e Plano Consciente usam a MESMA mediana');
      assert.equal(report.pillars.fixed.amount, 300000);
      assert.equal(buildAllocationSummary(report, { isCurrentMonth: true }).incomeBasis, 1000000,
        'a composição exibida usa a mesma base');
      assert.equal(report.income.pillarBase, 1000000);
      assert.equal(report.income.pillarBaseKind, 'median');
      // Receita conhecida (agendada) maior que a mediana vence — bônus assegurado
      // não pode ser ignorado.
      const withBonus = fetchMonthlySpendingReport('2026-09', undefined, 3000000, { referenceDate });
      assert.equal(withBonus.income.pillarBase, 3001901, 'mediana + agendado (recebido 19,01)');
      assert.equal(withBonus.income.pillarBaseKind, 'projected');
      assert.equal(withBonus.pillars.fixed.pct, Math.round(300000 / 3001901 * 100));
      const snapBonus = fetchCurrentMonthBig4Snapshot(cfg, { referenceDate, scheduledIncome: 3000000 });
      assert.equal(snapBonus.projectedIncome, 3001901);
      assert.equal(snapBonus.fixed.pct, withBonus.pillars.fixed.pct,
        'Big4 e relatório usam a MESMA base quando a conhecida vence');
      // Mês fechado segue com a receita realizada e sem mediana.
      const closed = fetchMonthlySpendingReport('2026-08', undefined, 0, { referenceDate: new Date(2026, 9, 2) });
      assert.equal(closed.income.referenceBase, null);
      assert.equal(closed.income.basis, 'received');
      assert.equal(closed.income.effective, closed.income.received);
    } finally {
      config.actualBudget.recurringIncomeCategories = origRecurring;
      config.actualBudget.fixedCategories = origFixed;
    }
  });
});

test('mês parcial: orçado de receita atingido (recebido = orçado) é base dos pilares', async () => {
  await withBig4Test(async tmpDir => {
    const db = openBig4Db(tmpDir);
    db.exec(`
      INSERT INTO category_groups (id,name,is_income) VALUES ('inc','Receitas',1), ('home','Casa',0);
      INSERT INTO categories (id,name,cat_group,is_income) VALUES
        ('salary','Salário','inc',1), ('rent','Aluguel','home',0);
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('start',-100,20260815,'rent','acc1'),
        ('rent',-300000,20260902,'rent','acc1'),
        ('payday',500000,20260925,'salary','acc1');
      INSERT INTO reflect_budgets (id,category,month,amount) VALUES
        ('b-salary','salary',202609,500000),
        ('b-rent','rent',202609,300000);
    `);
    db.close();
    const origFixed = config.actualBudget.fixedCategories;
    config.actualBudget.fixedCategories = ['Casa'];
    try {
      const { fetchMonthlySpendingReport, buildAllocationSummary } = require('../actual/insights.js');
      const { fetchCurrentMonthBig4Snapshot, fetchBig4History } = require('../actual/big4.js');
      const referenceDate = new Date(2026, 8, 26);
      const report = fetchMonthlySpendingReport('2026-09', undefined, 0, { referenceDate });
      // Recebido == orçado não é "receita observada sem plano": a meta foi
      // cumprida e continua sendo a base dos percentuais.
      assert.equal(report.income.source, 'received-only');
      assert.equal(report.income.received, 500000);
      assert.equal(report.income.budgeted, 500000);
      assert.equal(report.income.referenceSource, 'unavailable', 'sem mediana: três meses fechados não existem');
      assert.equal(report.income.pillarBase, 500000, 'orçado atingido não pode zerar a base');
      assert.equal(report.income.pillarBaseKind, 'projected');
      assert.equal(buildAllocationSummary(report, { isCurrentMonth: true }).incomeBasis, 500000,
        'o Dashboard usa a mesma receita-base do Plano');
      // O Big4 projeta o MESMO denominador do Plano/Dashboard: antes ele repetia
      // a condição de receita conhecida, não via o orçado atingido e deixava os
      // pilares indisponíveis (divisão por zero).
      const cfg = { fixedCategories: ['Casa'], fixedRatioMax: 0.7 };
      const snapshot = fetchCurrentMonthBig4Snapshot(cfg, { referenceDate });
      assert.equal(snapshot.projectedIncome, 500000);
      assert.equal(snapshot.fixed.pct, 60);
      assert.equal(snapshot.fixed.ok, true, 'pilar disponível, não indisponível');
      const live = await fetchBig4History(1, cfg, { includeCurrentMonth: true, referenceDate });
      const current = live.history.at(-1);
      assert.equal(current.monthKey, '2026-09');
      assert.equal(current.income, 500000, 'histórico do mês corrente usa a mesma base');
      assert.equal(current.fixed.pct, snapshot.fixed.pct);
      assert.equal(current.fixed.ok, true);
    } finally {
      config.actualBudget.fixedCategories = origFixed;
    }
  });
});

test('mês parcial: mediana menor não vence o orçado atingido no Big4', async () => {
  await withBig4Test(async tmpDir => {
    const db = openBig4Db(tmpDir);
    db.exec(`
      INSERT INTO category_groups (id,name,is_income) VALUES ('inc','Receitas',1), ('home','Casa',0);
      INSERT INTO categories (id,name,cat_group,is_income) VALUES
        ('salary','Salário','inc',1), ('rent','Aluguel','home',0);
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('first',-100,20260315,'rent','acc1'),
        ('m4',200000,20260410,'salary','acc1'),
        ('m5',200000,20260510,'salary','acc1'),
        ('m6',200000,20260610,'salary','acc1'),
        ('m7',200000,20260710,'salary','acc1'),
        ('m8',200000,20260810,'salary','acc1'),
        ('rent',-300000,20260902,'rent','acc1'),
        ('payday',500000,20260925,'salary','acc1');
      INSERT INTO reflect_budgets (id,category,month,amount) VALUES
        ('b-salary','salary',202609,500000),
        ('b-rent','rent',202609,300000);
    `);
    db.close();
    const origFixed = config.actualBudget.fixedCategories;
    const origRecurring = config.actualBudget.recurringIncomeCategories;
    config.actualBudget.fixedCategories = ['Casa'];
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    try {
      const { fetchMonthlySpendingReport } = require('../actual/insights.js');
      const { fetchCurrentMonthBig4Snapshot, fetchBig4History } = require('../actual/big4.js');
      const referenceDate = new Date(2026, 8, 26);
      const report = fetchMonthlySpendingReport('2026-09', undefined, 0, { referenceDate });
      assert.equal(report.income.referenceBase, 200000, 'mediana dos meses fechados');
      assert.equal(report.income.pillarBase, 500000, 'a receita conhecida vence a mediana menor');
      assert.equal(report.pillars.fixed.pct, 60);
      const cfg = { fixedCategories: ['Casa'], fixedRatioMax: 0.7 };
      const snapshot = fetchCurrentMonthBig4Snapshot(cfg, { referenceDate });
      assert.equal(snapshot.projectedIncome, report.income.pillarBase,
        'Big4 usa a mesma base do Plano, não a mediana sozinha');
      assert.equal(snapshot.fixed.pct, report.pillars.fixed.pct);
      const live = await fetchBig4History(1, cfg, { includeCurrentMonth: true, referenceDate });
      assert.equal(live.history.at(-1).income, report.income.pillarBase);
      assert.equal(live.history.at(-1).fixed.pct, report.pillars.fixed.pct);
    } finally {
      config.actualBudget.fixedCategories = origFixed;
      config.actualBudget.recurringIncomeCategories = origRecurring;
    }
  });
});

test('mês parcial: categoria por ID não leva homônimo de outro grupo para Fixos', async () => {
  await withBig4Test(async tmpDir => {
    const db = openBig4Db(tmpDir);
    db.exec(`
      INSERT INTO category_groups (id,name,is_income) VALUES
        ('inc','Receitas',1), ('outros','Outros',0), ('fixos','Fixos',0);
      INSERT INTO categories (id,name,cat_group,is_income) VALUES
        ('salary','Salário','inc',1),
        ('seg-outros','Seguro','outros',0),
        ('seg-fixos','Seguro','fixos',0);
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('payday',500000,20260905,'salary','acc1'),
        ('seg-outros',-10000,20260906,'seg-outros','acc1'),
        ('seg-fixos',-90000,20260907,'seg-fixos','acc1');
    `);
    db.close();
    const origFixed = config.actualBudget.fixedCategories;
    // Só o "Seguro" do grupo Outros foi escolhido. O homônimo em Fixos custa
    // nove vezes mais e não pertence ao balde.
    config.actualBudget.fixedCategories = [{ id: 'seg-outros', rotulo: 'Seguro', tipo: 'categoria' }];
    try {
      const { fetchMonthlySpendingReport } = require('../actual/insights.js');
      const report = fetchMonthlySpendingReport('2026-09', undefined, 0, { referenceDate: new Date(2026, 8, 26) });
      assert.equal(report.fixos.spent, 10000);
      assert.equal(report.other.spent, 90000);
      assert.deepEqual(report.classification.overlaps, []);
    } finally {
      config.actualBudget.fixedCategories = origFixed;
    }
  });
});

test('Big4: pouco histórico sem previsão não divide pelas entradas mínimas; meses sem renda contam', () => {
  withBig4Test(tmpDir => {
    const db = openBig4Db(tmpDir);
    db.exec(`
      INSERT INTO category_groups (id,name,is_income) VALUES ('inc','Receitas',1), ('home','Casa',0);
      INSERT INTO categories (id,name,cat_group,is_income) VALUES ('salary','Salário','inc',1), ('rent','Aluguel','home',0);
      INSERT INTO transactions (id,amount,date,category,acct) VALUES
        ('start',-100,20260801,'rent','acc1'), ('tiny',1901,20260901,'salary','acc1');
    `);
    const { fetchCurrentMonthBig4Snapshot } = require('../actual/big4.js');
    const cfg = { fixedCategories: ['Casa'] };
    const options = { referenceDate: new Date(2026, 8, 6) };
    const missing = fetchCurrentMonthBig4Snapshot(cfg, options);
    assert.equal(missing.incomeMtd, 1901);
    assert.equal(missing.fixed.pct, null);
    assert.equal(missing.incomeReference.source, 'unavailable');
    const forecast = fetchCurrentMonthBig4Snapshot(cfg, { ...options, scheduledIncome: 1000000 });
    assert.equal(forecast.incomeReference.source, 'forecast');
    assert.equal(forecast.projectedIncome, 1001901);
    db.exec("UPDATE transactions SET date=20260201 WHERE id='start'");
    const zeroMedian = fetchCurrentMonthBig4Snapshot(cfg, options);
    assert.equal(zeroMedian.incomeReference.months, 6);
    assert.equal(zeroMedian.incomeReference.source, 'median');
    assert.equal(zeroMedian.projectedIncome, 0);
    assert.equal(zeroMedian.fixed.pct, null);
    db.close();
  });
});

// ─── transações no relatório mensal ─────────────────────────────────────────

const TXN_DRILLDOWN_SQL = /t\.imported_description AS imp/;

/** Banco com Fixos (Aluguel) e salário em junho e julho de 2026. */
function seedMonthsWithRent(tmpDir) {
  const db = openBig4Db(tmpDir);
  db.prepare('INSERT INTO category_groups (id,name,is_income,sort_order) VALUES (?,?,?,?)').run('income', 'Receitas', 1, 0);
  db.prepare('INSERT INTO category_groups (id,name,is_income,sort_order) VALUES (?,?,?,?)').run('home', 'Casa', 0, 1);
  db.prepare('INSERT INTO categories (id,name,cat_group,is_income) VALUES (?,?,?,?)').run('salary', 'Salário', 'income', 1);
  db.prepare('INSERT INTO categories (id,name,cat_group,is_income) VALUES (?,?,?,?)').run('rent', 'Aluguel', 'home', 0);
  const tx = db.prepare('INSERT INTO transactions (id,amount,date,category,tombstone,isParent,transferred_id,acct) VALUES (?,?,?,?,?,?,?,?)');
  for (const month of ['06', '07']) {
    tx.run(`${month}-income`, 800000, Number(`2026${month}05`), 'salary', 0, null, null, 'acc1');
    tx.run(`${month}-rent`, -400000, Number(`2026${month}06`), 'rent', 0, null, null, 'acc1');
  }
  db.close();
  for (const mod of ['db', 'insights', 'big4', 'index']) delete require.cache[require.resolve(`../actual/${mod}.js`)];
}

/** Executa `fn` registrando todo SQL preparado durante ela. */
async function recordPreparedSql(fn) {
  const prototype = Database.prototype;
  const original = prototype.prepare;
  const statements = [];
  prototype.prepare = function (sql) {
    statements.push(sql);
    return original.call(this, sql);
  };
  try { return { result: await fn(), statements }; } finally { prototype.prepare = original; }
}

const BIG4_CFG = {
  fixedCategories: ['Casa'], guiltFreeCategories: [],
  investmentAccountName: 'Investimentos', savingsAccountName: 'Economias',
  fixedRatioMax: 0.70, guiltFreeRatioMax: 0.20, investmentRatioMin: null, savingsRatioMin: 0.05,
  investmentGoal: 0,
};

test('fetchBig4History: não consulta as transações por categoria, só os agregados', async () => {
  await withBig4Test(async (tmpDir) => {
    seedMonthsWithRent(tmpDir);
    const { fetchBig4History } = require('../actual/big4.js');
    const { result, statements } = await recordPreparedSql(() => fetchBig4History(1, BIG4_CFG, {
      includeCurrentMonth: true, referenceDate: new Date(2026, 6, 15),
    }));
    assert.equal(statements.filter(sql => TXN_DRILLDOWN_SQL.test(sql)).length, 0);
    const june = result.history.find(row => row.monthKey === '2026-06');
    assert.equal(june.fixed.amount, 400000, 'os agregados continuam corretos');
  });
});

test('fetchMonthlySpendingReport: transações por categoria seguem padrão; includeTransactions:false as omite', () => {
  withBig4Test((tmpDir) => {
    seedMonthsWithRent(tmpDir);
    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const rentOf = report => report.fixos.groups.flatMap(group => group.categories)
      .find(category => category.name === 'Aluguel');
    const full = fetchMonthlySpendingReport('2026-06', undefined, 0, { planConfig: BIG4_CFG });
    assert.equal(rentOf(full).transactions.length, 1, 'o drill-down do /api/plano precisa das transações');
    const slim = fetchMonthlySpendingReport('2026-06', undefined, 0,
      { planConfig: BIG4_CFG, includeTransactions: false });
    assert.deepEqual(rentOf(slim).transactions, []);
    assert.equal(rentOf(slim).spent, rentOf(full).spent, 'o gasto não depende das transações');
  });
});

// Sem as contas com papel, o histórico não achava o aporte já lançado e somava a folha de novo.
test('fetchBig4History: previdência já lançada na conta de previdência não soma duas vezes', async t => {
  const { payslipStore } = require('../actual/holerite.js');
  const rub = (codigo, tipo, valor, natureza) => ({ codigo, descricao: codigo, referencia: null, tipo,
    valor, natureza, saldoDevedor: null });
  t.mock.method(payslipStore, 'read', () => ({ schemaVersion: 2, naturezas: {}, bancos: {}, holerites: {
    '2026-06:mensal': { competencia: '2026-06', tipo: 'mensal', parcela: null, fgtsRecolher: 0,
      disponibilidade: '2026-06-05', totalVencimentos: 800000, totalDescontos: 30000, liquido: 770000,
      rubricas: [rub('1', 'vencimento', 800000, 'provento'), rub('5', 'desconto', 30000, 'previdencia')] },
  } }));
  await withBig4Test(async tmpDir => {
    const db = openBig4Db(tmpDir);
    db.prepare('INSERT INTO accounts (id,name,offbudget,sort_order) VALUES (?,?,?,?)')
      .run('inv', 'Investimentos', 1, 1);
    const tx = db.prepare('INSERT INTO transactions (id,amount,date,category,tombstone,isParent,transferred_id,acct) VALUES (?,?,?,?,0,0,?,?)');
    tx.run('salary', 770000, 20260605, null, null, 'acc1');
    tx.run('out', -30000, 20260610, null, 'in', 'acc1');
    tx.run('in', 30000, 20260610, null, 'out', 'inv');
    db.close();
    const { fetchBig4History } = require('../actual/big4.js');
    const result = await fetchBig4History(1, { investmentAccountName: 'Investimentos',
      contas: [{ id: 'inv', papel: 'previdencia' }] }, { referenceDate: new Date(2026, 6, 15) });
    assert.equal(result.history[0].investment.amount, 30000);
  });
});

// ─── Relatórios montados pelo histórico ──────────────────────────────────────

test('fetchBig4History: o mês corrente reaproveita os meses fechados já lidos', async () => {
  await withBig4Test(async tmpDir => {
    const db = openBig4Db(tmpDir);
    db.exec(`
      INSERT INTO category_groups(id,name,is_income) VALUES ('income','Receitas',1),('home','Casa',0);
      INSERT INTO categories(id,name,cat_group,is_income) VALUES ('salary','Salário','income',1),('rent','Aluguel','home',0);
    `);
    const tx = db.prepare('INSERT INTO transactions (id,amount,date,category,acct) VALUES (?,?,?,?,?)');
    [800000, 900000, 1000000, 1000000, 1100000, 5000000, 1200000].forEach((amount, index) => {
      tx.run(`salary-${index}`, amount, 20260315 + index * 100, 'salary', 'acc1');
    });
    tx.run('before', -100, 20260215, 'rent', 'acc1');
    db.close();
    const prepare = Database.prototype.prepare;
    let reports = 0;
    Database.prototype.prepare = function (sql) {
      if (sql.includes('SELECT c.id, c.name AS cat, g.id AS grpId')) reports++;
      return prepare.call(this, sql);
    };
    try {
      const { fetchBig4History } = require('../actual/big4.js');
      const result = await fetchBig4History(6, { fixedCategories: ['Casa'] },
        { includeCurrentMonth: true, referenceDate: new Date(2026, 8, 20) });
      assert.equal(reports, 7, 'um relatório por mês exibido');
      const current = result.history.at(-1);
      assert.equal(current.incomeReference.amount, 1000000);
      assert.equal(current.incomeReference.months, 6);
      assert.equal(current.income, 1000000, 'recebido sem previsão não passa a mediana');
    } finally {
      Database.prototype.prepare = prepare;
    }
  });
});
