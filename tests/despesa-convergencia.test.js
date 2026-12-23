'use strict';
// @ts-check
require('./_setup');

/**
 * "Despesa do mês" tem DOIS caminhos de agregação independentes no servidor, e
 * cada um alimenta páginas diferentes:
 *
 *   insights.fetchMonthlySpendingReport().expenses.total
 *     = fixos + gasto livre + outras + ocultas + sem categoria, derivado do
 *       budget month  →  hero do Plano, barra de alocação do Dashboard
 *
 *   reports.fetchExpenseFlowForMonth().totals.expense
 *     = Σ das categorias, direto das transações
 *       →  tile "Gasto no mês" e cabeçalho "Destino da Despesa" de Relatórios
 *
 * Os dois PRETENDEM cobrir o mesmo universo — actual/db.js documenta o filtro
 * canônico com "usar em toda métrica de despesa do mês para as páginas
 * convergirem no mesmo total". Mas nada garantia isso: eram duas derivações
 * mantidas à mão. Este teste é a garantia.
 *
 * Se ele falhar, NÃO ajuste o número esperado: duas telas do app estão
 * mostrando despesas diferentes para o mesmo mês, e a decisão de qual está
 * certa é de domínio.
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');
const config   = require('../config/config.js');

const MODULES = ['../actual/db.js', '../actual/insights.js', '../actual/reports.js',
                 '../actual/big4.js', '../actual/historico.js', '../actual/index.js'];

function setupDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-despesa-conv-'));
  fs.mkdirSync(path.join(tmpDir, 'test-budget-id'));
  const db = new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'));
  db.exec(`
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT,
      acct TEXT, description TEXT, imported_description TEXT, notes TEXT,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE payees (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone,
             isParent AS is_parent, transferred_id AS transfer_id,
             acct AS account, sort_order,
             NULL AS notes, NULL AS imported_payee, NULL AS schedule
      FROM transactions;
  `);
  db.close();
  return tmpDir;
}

function withDb(fn) {
  const tmpDir = setupDb();
  const saved = {
    dataDir: config.actualBudget.dataDir,
    xfer: config.actualBudget.transferGroupPatterns,
    fixed: config.actualBudget.fixedCategories,
    guilt: config.actualBudget.guiltFreeCategories,
  };
  config.actualBudget.dataDir = tmpDir;
  config.actualBudget.transferGroupPatterns = ['xfer'];
  config.actualBudget.fixedCategories = ['Moradia'];
  config.actualBudget.guiltFreeCategories = ['Lazer'];
  MODULES.forEach(m => delete require.cache[require.resolve(m)]);
  try {
    return fn(new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite')), tmpDir);
  } finally {
    Object.assign(config.actualBudget, {
      dataDir: saved.dataDir, transferGroupPatterns: saved.xfer,
      fixedCategories: saved.fixed, guiltFreeCategories: saved.guilt,
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    MODULES.forEach(m => delete require.cache[require.resolve(m)]);
  }
}

/** Universo completo de despesa: visível, oculta, sem categoria, e os dois
 * casos que TÊM de ficar de fora (off-budget e transferência interna). */
function seedFullExpenseUniverse(db) {
  const group = db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)');
  const cat   = db.prepare('INSERT INTO categories (id,name,cat_group,hidden,tombstone) VALUES (?,?,?,?,?)');
  const acct  = db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)');
  const txn   = db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)');

  acct.run('acc1', 'Checking', 0, 0, 0);
  acct.run('accOff', 'Corretora', 1, 0, 0);

  group.run('g_inc', 'Receitas', 1, 0, 0);
  group.run('g_fix', 'Moradia', 0, 0, 0);
  group.run('g_gf', 'Lazer', 0, 0, 0);
  group.run('g_out', 'Saúde', 0, 0, 0);
  group.run('g_hid', 'Antigo', 0, 1, 0);      // grupo oculto
  group.run('g_xfer', '🔄 Xfers', 0, 0, 0);   // transferência interna

  cat.run('c_sal', 'Salário', 'g_inc', 0, 0);
  cat.run('c_rent', 'Aluguel', 'g_fix', 0, 0);
  cat.run('c_fun', 'Cinema', 'g_gf', 0, 0);
  cat.run('c_med', 'Farmácia', 'g_out', 0, 0);
  cat.run('c_hid', 'Categoria oculta', 'g_hid', 1, 0);
  cat.run('c_xfer', '📈 Investimentos', 'g_xfer', 0, 0);

  txn.run('t_inc', 500000, 20260615, 'c_sal', 'acc1', 0, 0, null);
  txn.run('t_fix', -150000, 20260610, 'c_rent', 'acc1', 0, 0, null);   // fixo
  txn.run('t_gf', -50000, 20260612, 'c_fun', 'acc1', 0, 0, null);      // gasto livre
  txn.run('t_out', -30000, 20260613, 'c_med', 'acc1', 0, 0, null);     // fora dos pilares
  txn.run('t_hid', -12000, 20260614, 'c_hid', 'acc1', 0, 0, null);     // categoria oculta
  txn.run('t_unc', -7000, 20260616, null, 'acc1', 0, 0, null);         // sem categoria
  // Os dois que NÃO podem entrar em nenhum dos dois totais:
  txn.run('t_off', -99000, 20260617, 'c_med', 'accOff', 0, 0, null);   // conta off-budget
  txn.run('t_xfer', -80000, 20260618, 'c_xfer', 'acc1', 0, 0, null);   // transferência
}

test('os dois totais de despesa do mês convergem no mesmo número', () => {
  withDb(db => {
    seedFullExpenseUniverse(db);
    db.close();

    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const { fetchExpenseFlowForMonth }   = require('../actual/reports.js');

    const report = fetchMonthlySpendingReport('2026-06');
    const flow   = fetchExpenseFlowForMonth('2026-06');

    // 150.000 fixo + 50.000 livre + 30.000 outros + 12.000 oculto + 7.000 sem
    // categoria = 249.000. Off-budget e transferência ficam de fora dos dois.
    const esperado = 150000 + 50000 + 30000 + 12000 + 7000;

    assert.equal(flow.totals.expense, esperado,
      'Destino da Despesa (reports) mudou de universo');
    assert.equal(report.expenses.total, esperado,
      'hero do Plano (insights) mudou de universo');
    assert.equal(report.expenses.total, flow.totals.expense,
      'Plano e Relatórios mostram despesas diferentes para o mesmo mês — '
      + 'não ajuste o esperado; decida qual universo é o certo');
  });
});

test('a convergência sobrevive a despesa só oculta ou só sem categoria', () => {
  withDb(db => {
    const group = db.prepare('INSERT INTO category_groups (id,name,is_income,hidden,tombstone) VALUES (?,?,?,?,?)');
    const cat   = db.prepare('INSERT INTO categories (id,name,cat_group,hidden,tombstone) VALUES (?,?,?,?,?)');
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Checking', 0, 0, 0);
    group.run('g_hid', 'Antigo', 0, 1, 0);
    cat.run('c_hid', 'Categoria oculta', 'g_hid', 1, 0);
    const txn = db.prepare('INSERT INTO transactions (id,amount,date,category,acct,tombstone,isParent,transferred_id) VALUES (?,?,?,?,?,?,?,?)');
    txn.run('t_hid', -12000, 20260614, 'c_hid', 'acc1', 0, 0, null);
    txn.run('t_unc', -7000, 20260616, null, 'acc1', 0, 0, null);
    db.close();

    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const { fetchExpenseFlowForMonth }   = require('../actual/reports.js');
    const report = fetchMonthlySpendingReport('2026-06');
    const flow   = fetchExpenseFlowForMonth('2026-06');

    assert.equal(report.expenses.total, 19000,
      'despesa invisível (oculta/sem categoria) sumiu do total do Plano');
    assert.equal(flow.totals.expense, report.expenses.total,
      'Plano e Relatórios divergem quando toda a despesa é invisível');
  });
});

test('mês sem despesa: os dois devolvem zero, não null', () => {
  withDb(db => {
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed,tombstone) VALUES (?,?,?,?,?)').run('acc1', 'Checking', 0, 0, 0);
    db.close();
    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const { fetchExpenseFlowForMonth }   = require('../actual/reports.js');
    assert.equal(fetchMonthlySpendingReport('2026-06').expenses.total, 0);
    assert.equal(fetchExpenseFlowForMonth('2026-06').totals.expense, 0);
  });
});
