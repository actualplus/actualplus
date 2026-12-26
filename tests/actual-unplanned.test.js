'use strict';
require('./_setup');

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const config = require('../config/config.js');

// ─── DB fixture helpers ───────────────────────────────────────────────────────

function setupDb() {
  const tmpDir    = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-unplanned-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const db = new Database(path.join(budgetDir, 'db.sqlite'));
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
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE payees (
      id TEXT, name TEXT
    );
    CREATE TABLE category_mapping (
      id TEXT, transferId TEXT
    );
    CREATE TABLE reflect_budgets (
      id TEXT, category TEXT, month INTEGER, amount INTEGER
    );
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone,
             isParent AS is_parent, transferred_id AS transfer_id,
             acct AS account, sort_order,
             NULL AS notes, NULL AS imported_payee, NULL AS schedule
      FROM transactions;
  `);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc1', 'Checking', 0, 0, 0, 0);
  db.close();
  return tmpDir;
}

function openDb(tmpDir) {
  return new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'));
}

function withTest(fn) {
  const tmpDir     = setupDb();
  const origDir    = config.actualBudget.dataDir;
  const origXfer   = config.actualBudget.transferGroupPatterns;
  const origFixed  = config.actualBudget.fixedCategories;
  const origGuilt  = config.actualBudget.guiltFreeCategories;
  const origInv    = config.actualBudget.investmentAccountName;
  const origSav    = config.actualBudget.savingsAccountName;
  config.actualBudget.dataDir              = tmpDir;
  config.actualBudget.transferGroupPatterns = ['xfer'];

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/insights.js')];

  try {
    fn(openDb(tmpDir));
  } finally {
    config.actualBudget.dataDir              = origDir;
    config.actualBudget.transferGroupPatterns = origXfer;
    config.actualBudget.fixedCategories       = origFixed;
    config.actualBudget.guiltFreeCategories   = origGuilt;
    config.actualBudget.investmentAccountName = origInv;
    config.actualBudget.savingsAccountName    = origSav;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/insights.js')];
  }
}

function currentMonthFixture() {
  const now = new Date();
  const ym = now.getFullYear() * 100 + now.getMonth() + 1;
  return {
    month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`,
    ym,
    date: ym * 100 + 1,
  };
}

function getReport(month, scheduledIncome) {
  const { fetchMonthlySpendingReport } = require('../actual/insights.js');
  return fetchMonthlySpendingReport(month, undefined, scheduledIncome);
}

// ─── Tests ───────────────────────────────────────────────────────────────────

test('unplanned: empty DB returns zero totals', () => {
  withTest(db => {
    db.close();
    const r = getReport('2026-05');
    assert.deepEqual(r.unplanned, {
      total: 0,
      zeroBudget: [],
      uncategorized: { total: 0, count: 0 },
    });
  });
});

test('mês corrente recorta realizado em hoje e deixa lançamento futuro fora do gasto', () => {
  withTest(db => {
    config.actualBudget.fixedCategories = ['Moradia'];
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g_exp', 'Moradia', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c_exp', 'Manutenção', 'g_exp', 0, 0, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb_exp', 'c_exp', 202609, 100000);
    const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    insert.run('today', -10000, 20260901, 'c_exp', 0, 0, null, 'acc1');
    insert.run('future', -61000, 20260916, 'c_exp', 0, 0, null, 'acc1');

    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const report = fetchMonthlySpendingReport('2026-09', db, 0, {
      referenceDate: new Date(2026, 8, 1, 12),
    });
    assert.equal(report.fixos.spent, 10000);
    assert.equal(report.expenses.total, 10000);
    assert.deepEqual(report.fixos.groups[0].categories[0].transactions.map(t => t.date), ['2026-09-01']);
  });
});

// ─── O mesmo mês lido em cinco momentos ──────────────────────────────────────
// O relatório é consumido em dias muito diferentes do mês, e cada um deles é um
// regime distinto: no dia 1 o salário ainda não caiu e quase todo "realizado" é
// zero; no dia 15 o mês já anda; no dia 25 o salário entra e a evidência da
// receita deixa de ser o agendamento; no dia 30 o corte de "até hoje" já cobre
// o mês inteiro; com o mês fechado nada mais é parcial. A revisão de conteúdo
// de 01/09/2026 nasceu inteira de um desses regimes ser tratado como outro.
//
// Setembro/2026 tem uma parcela de cartão pós-datada em 28/09 — a forma exata
// do achado B1: ela não pode consumir orçamento antes de acontecer.
function seedSetembro(db) {
  config.actualBudget.fixedCategories     = ['Moradia'];
  config.actualBudget.guiltFreeCategories = ['Lazer'];
  const group = db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)');
  const cat   = db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)');
  const bgt   = db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)');
  const txn   = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');

  group.run('g_income', 'Receitas', 1, 0, 0, 0);
  group.run('g_fix',    'Moradia',  0, 0, 0, 1);
  group.run('g_free',   'Lazer',    0, 0, 0, 2);
  cat.run('c_salary', 'Salário', 'g_income', 0, 1, 0, 0);
  cat.run('c_rent',   'Aluguel', 'g_fix',    0, 0, 0, 0);
  cat.run('c_fun',    'Cinema',  'g_free',   0, 0, 0, 0);
  bgt.run('rb_salary', 'c_salary', 202609, 500000);
  bgt.run('rb_rent',   'c_rent',   202609, 150000);
  bgt.run('rb_fun',    'c_fun',    202609,  20000);

  txn.run('rent_01',   -120000, 20260901, 'c_rent',   0, 0, null, 'acc1');
  txn.run('fun_15',      -8000, 20260915, 'c_fun',    0, 0, null, 'acc1');
  txn.run('salary_25',  500000, 20260925, 'c_salary', 0, 0, null, 'acc1');
  txn.run('fun_28',     -10833, 20260928, 'c_fun',    0, 0, null, 'acc1');
  txn.run('rent_30',     -5000, 20260930, 'c_rent',   0, 0, null, 'acc1');
}

// `scheduledIncome` é o que o chamador real passa: a receita AINDA pendente.
// Depois do dia 25 não há mais salário a receber, e o mês fechado nunca recebe
// agendamento no denominador.
const MOMENTOS = [
  {
    nome: 'dia 1 — salário não caiu',
    referenceDate: new Date(2026, 8, 1, 12), scheduledIncome: 500000,
    fixos: 120000, guiltFree: 0, total: 120000,
    received: 0, remaining: 500000, partial: true, basis: 'projected', scheduled: 500000,
  },
  {
    nome: 'dia 15 — mês em andamento',
    referenceDate: new Date(2026, 8, 15, 12), scheduledIncome: 500000,
    fixos: 120000, guiltFree: 8000, total: 128000,
    received: 0, remaining: 500000, partial: true, basis: 'projected', scheduled: 500000,
  },
  {
    nome: 'dia 25 — salário cai',
    referenceDate: new Date(2026, 8, 25, 12), scheduledIncome: 0,
    fixos: 120000, guiltFree: 8000, total: 128000,
    received: 500000, remaining: 0, partial: true, basis: 'projected', scheduled: 0,
  },
  {
    nome: 'dia 30 — último dia',
    referenceDate: new Date(2026, 8, 30, 12), scheduledIncome: 0,
    fixos: 125000, guiltFree: 18833, total: 143833,
    received: 500000, remaining: 0, partial: true, basis: 'projected', scheduled: 0,
  },
  {
    nome: 'mês fechado',
    referenceDate: new Date(2026, 9, 5, 12), scheduledIncome: 0,
    fixos: 125000, guiltFree: 18833, total: 143833,
    received: 500000, remaining: 0, partial: false, basis: 'received', scheduled: 0,
  },
];

for (const momento of MOMENTOS) {
  test(`fetchMonthlySpendingReport: ${momento.nome}`, () => {
    withTest(db => {
      seedSetembro(db);
      const { fetchMonthlySpendingReport } = require('../actual/insights.js');
      const report = fetchMonthlySpendingReport('2026-09', db, momento.scheduledIncome, {
        referenceDate: momento.referenceDate,
      });

      assert.equal(report.fixos.spent, momento.fixos);
      assert.equal(report.guiltFree.spent, momento.guiltFree);
      assert.equal(report.expenses.total, momento.total);

      assert.equal(report.income.received, momento.received);
      assert.equal(report.income.remaining, momento.remaining);
      assert.equal(report.income.partial, momento.partial);
      assert.equal(report.income.basis, momento.basis);
      assert.equal(report.income.scheduled, momento.scheduled);

      // A receita-base não oscila com o dia do mês — só a evidência por trás
      // dela muda. É o que impede razões de 1015% no dia 1, quando o salário
      // ainda não caiu mas as contas fixas já saíram.
      assert.equal(report.income.effective, 500000);
    });
  });
}

// O sexto regime: o mês visto ANTES de começar. Nada aconteceu — os lançamentos
// que já existem nele são lançamento futuro, não gasto — e os pilares avaliam o
// plano: o orçado contra o teto.
test('fetchMonthlySpendingReport: mês futuro não tem realizado e avalia o orçado', () => {
  withTest(db => {
    seedSetembro(db);
    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const report = fetchMonthlySpendingReport('2026-09', db, 500000, {
      referenceDate: new Date(2026, 7, 20, 12),
    });
    assert.equal(report.regime, 'future');
    assert.equal(report.fixos.spent, 0);
    assert.equal(report.guiltFree.spent, 0);
    assert.equal(report.expenses.total, 0, 'lançamento com data no mês não é gasto antes de o mês começar');
    assert.equal(report.income.received, 0);
    assert.equal(report.income.scheduled, 500000);
    assert.equal(report.income.partial, true);
    assert.equal(report.income.effective, 500000);
    assert.deepEqual(report.unplanned.zeroBudget, []);
    assert.deepEqual(report.overBudget.categories, []);

    // Pilares: o valor avaliado é o orçado (R$ 1.500 de Fixos, R$ 200 de Gasto livre).
    assert.equal(report.fixos.budgeted, 150000);
    assert.equal(report.pillars.fixed.amount, 150000);
    assert.equal(report.pillars.fixed.pct, 30);
    assert.equal(report.pillars.guiltFree.amount, 20000);
    assert.equal(report.pillars.fixed.partial, true);
  });
});

test('fetchMonthlySpendingReport: o regime acompanha o mês pedido', () => {
  withTest(db => {
    seedSetembro(db);
    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const regime = referenceDate => fetchMonthlySpendingReport('2026-09', db, 0, { referenceDate }).regime;
    assert.equal(regime(new Date(2026, 7, 31, 12)), 'future');
    assert.equal(regime(new Date(2026, 8, 1, 12)), 'current');
    assert.equal(regime(new Date(2026, 9, 1, 12)), 'closed');
  });
});

test('a parcela pós-datada de 28/09 só consome orçamento a partir do dia 28', () => {
  withTest(db => {
    seedSetembro(db);
    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const cinema = referenceDate => fetchMonthlySpendingReport('2026-09', db, 0, { referenceDate })
      .guiltFree.groups[0].categories[0];

    const vespera = cinema(new Date(2026, 8, 27, 12));
    assert.equal(vespera.spent, 8000);
    assert.deepEqual(vespera.transactions.map(t => t.date), ['2026-09-15']);
    assert.equal(vespera.budgeted - vespera.spent, 12000,
      'na véspera o orçado de Lazer ainda não foi consumido pela parcela');

    const noDia = cinema(new Date(2026, 8, 28, 12));
    assert.equal(noDia.spent, 18833);
    assert.deepEqual(noDia.transactions.map(t => t.date), ['2026-09-28', '2026-09-15']);
  });
});

test('o realizado do mês nunca anda para trás ao longo dele', () => {
  withTest(db => {
    seedSetembro(db);
    const { fetchMonthlySpendingReport } = require('../actual/insights.js');
    const totais = Array.from({ length: 30 }, (_, index) =>
      fetchMonthlySpendingReport('2026-09', db, 0, {
        referenceDate: new Date(2026, 8, index + 1, 12),
      }).expenses.total);

    for (let day = 1; day < totais.length; day++) {
      assert.ok(totais[day] >= totais[day - 1],
        `o realizado encolheu do dia ${day} para o dia ${day + 1}`);
    }
    assert.equal(totais[0], 120000, 'o dia 1 conta o que já saiu no dia 1');
    assert.equal(totais.at(-1), 143833, 'o último dia cobre o mês inteiro');
  });
});

test('fetchMonthlySpendingReport: mês encerrado ignora orçamento e agenda no denominador', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c_salary', 'Salário', 'g_income', 0, 1, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb_income', 'c_salary', 202605, 1000000);
    // recebido (1.200.000) já supera o orçado (1.000.000) — ex: bônus
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx_salary', 1200000, 20260505, 'c_salary', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05', 300000);
    assert.equal(r.income.budgeted, 1000000);
    assert.equal(r.income.received, 1200000);
    assert.equal(r.income.effective, 1200000);
    assert.equal(r.income.basis, 'received');
    assert.equal(r.income.partial, false);
  });
});

test('fetchMonthlySpendingReport: mês corrente usa receita projetada e declara parcial', () => {
  withTest(db => {
    const fixture = currentMonthFixture();
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c_salary', 'Salário', 'g_income', 0, 1, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb_income', 'c_salary', fixture.ym, 1000000);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx_salary', 1200000, fixture.date, 'c_salary', 0, null, null, 'acc1');
    db.close();

    const r = getReport(fixture.month, 300000);
    assert.equal(r.income.effective, 1500000);
    assert.equal(r.income.basis, 'projected');
    assert.equal(r.income.partial, true);
    assert.equal(r.income.scheduled, 300000);
  });
});

test('fetchMonthlySpendingReport: preserva despesa oculta no total financeiro', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)')
      .run('g_hidden', 'Oculto', 0, 0, 1, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)')
      .run('c_hidden', 'Despesa antiga', 'g_hidden', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx_hidden', -45000, 20260510, 'c_hidden', 0, null, null, 'acc1');
    db.close();

    assert.equal(getReport('2026-05').hiddenExpenses, 45000);
  });
});

test('fetchMonthlySpendingReport: aporte/resgate exige transferência on-budget e separa ajustes', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('inv', 'Investimentos', 1, 0, 0, 1);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('sav', 'Economias', 1, 0, 0, 2);
    const insert = db.prepare(
      'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
    );
    insert.run('cash_to_inv', -50000, 20260505, null, 0, null, 'inv_in', 'acc1');
    insert.run('inv_in', 50000, 20260505, null, 0, null, 'cash_to_inv', 'inv');
    insert.run('cash_from_inv', 20000, 20260520, null, 0, null, 'inv_out', 'acc1');
    insert.run('inv_out', -20000, 20260520, null, 0, null, 'cash_from_inv', 'inv');
    insert.run('cash_to_sav', -10000, 20260506, null, 0, null, 'sav_in', 'acc1');
    insert.run('sav_in', 10000, 20260506, null, 0, null, 'cash_to_sav', 'sav');
    insert.run('cash_from_sav', 30000, 20260521, null, 0, null, 'sav_out', 'acc1');
    insert.run('sav_out', -30000, 20260521, null, 0, null, 'cash_from_sav', 'sav');
    insert.run('inv_interest', 2500, 20260528, null, 0, null, null, 'inv');
    db.close();

    const report = getReport('2026-05');
    assert.equal(report.investimento.netFlow, 30000);
    assert.equal(report.investimento.contribution, 30000);
    assert.equal(report.investimento.contributed, 50000);
    assert.equal(report.investimento.withdrawn, 20000);
    assert.equal(report.investimento.otherFlow, 2500);
    assert.equal(report.reserva.netFlow, -20000);
    assert.equal(report.reserva.contribution, 0);
    assert.equal(report.reserva.withdrawn, 30000);
  });
});

// Alvo do pilar de aporte = maior entre o piso (% da receita-base) e o agendado.
// `budgeted` é o alvo que a folga diária reserva (`dailyBudgetGoals`), então o
// piso tem que chegar nele — senão o Plano cobraria 5% e a folga não reservaria.
test('fetchMonthlySpendingReport: piso percentual vira alvo sem agendamento', () => {
  const orig = [config.actualBudget.investmentRatioMin, config.actualBudget.savingsRatioMin];
  config.actualBudget.investmentRatioMin = 0.05;
  config.actualBudget.savingsRatioMin = 0;
  try {
    withTest(db => {
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('inv', 'Investimentos', 1, 0, 0, 1);
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('sav', 'Economias', 1, 0, 0, 2);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g_inc', 'Receitas', 1, 0, 0, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c_sal', 'Salário', 'g_inc', 0, 1, 0, 0);
      const insert = db.prepare(
        'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
      );
      insert.run('salario', 1000000, 20260505, 'c_sal', 0, 0, null, 'acc1');
      insert.run('cash_to_inv', -30000, 20260510, null, 0, null, 'inv_in', 'acc1');
      insert.run('inv_in', 30000, 20260510, null, 0, null, 'cash_to_inv', 'inv');
      db.close();

      const report = getReport('2026-05');
      assert.equal(report.income.pillarBase, 1000000);
      assert.equal(report.investimento.budgeted, 50000);
      assert.equal(report.investimento.evaluation.targetKind, 'ratio');
      assert.equal(report.investimento.evaluation.targetAmount, 50000);
      assert.equal(report.investimento.evaluation.target, 5);
      assert.equal(report.investimento.evaluation.ok, false);
      // Piso 0 e sem agenda: o mês sem compromisso de sempre.
      assert.equal(report.reserva.budgeted, 0);
      assert.equal(report.reserva.evaluation.targetKind, 'amount');
    });
  } finally {
    [config.actualBudget.investmentRatioMin, config.actualBudget.savingsRatioMin] = orig;
  }
});

test('fetchMonthlySpendingReport: transferência off-budget é reclassificação, não aporte', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('inv', 'Investimentos', 1, 0, 0, 1);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('sav', 'Economias', 1, 0, 0, 2);
    const insert = db.prepare(
      'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
    );
    insert.run('sav_out', -40000, 20260505, null, 0, null, 'inv_in', 'sav');
    insert.run('inv_in', 40000, 20260505, null, 0, null, 'sav_out', 'inv');
    db.close();

    const report = getReport('2026-05');
    assert.equal(report.investimento.contributed, 0);
    assert.equal(report.investimento.netFlow, 0);
    assert.equal(report.investimento.reclassified, 40000);
  });
});

test('fetchMonthlySpendingReport: transferência de contraparte USD não vira aporte BRL', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('inv', 'Investimentos', 1, 0, 0, 1);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('sav', 'Economias', 1, 0, 0, 2);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('usd', 'Cartão Dólar USD', 0, 0, 0, 3);
    const insert = db.prepare(
      'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
    );
    insert.run('usd_out', -50000, 20260505, null, 0, null, 'inv_in', 'usd');
    insert.run('inv_in', 50000, 20260505, null, 0, null, 'usd_out', 'inv');
    db.close();

    const report = getReport('2026-05');
    assert.equal(report.investimento.contributed, 0);
    assert.equal(report.investimento.netFlow, 0);
    assert.equal(report.investimento.reclassified, 50000);
  });
});

test('fetchMonthlySpendingReport: conta configurada ausente fica indisponível', () => {
  withTest(db => {
    config.actualBudget.investmentAccountName = 'Conta inexistente';
    db.close();
    const report = getReport('2026-05');
    assert.equal(report.investimento.available, false);
    assert.equal(report.investimento.reason, 'account_missing');
    assert.equal(report.investimento.evaluation.ok, null);
  });
});

test('fetchMonthlySpendingReport: conta renomeada no Actual resolve por ID', () => {
  // IDs do config (tests/_setup.js: inv001/eco001) com nomes renomeados no
  // orçamento — o rótulo configurado ('Investimentos'/'Economias') não casa
  // mais com nada. Sem a resolução por ID: account_missing nos dois pilares.
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('inv001', 'Invest', 1, 0, 0, 1);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('eco001', 'Reserva', 1, 0, 0, 2);
    const insert = db.prepare(
      'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
    );
    insert.run('cash_to_inv', -50000, 20260505, null, 0, null, 'inv_in', 'acc1');
    insert.run('inv_in', 50000, 20260505, null, 0, null, 'cash_to_inv', 'inv001');
    insert.run('cash_from_sav', 30000, 20260521, null, 0, null, 'sav_out', 'acc1');
    insert.run('sav_out', -30000, 20260521, null, 0, null, 'cash_from_sav', 'eco001');
    db.close();

    const report = getReport('2026-05');
    assert.equal(report.investimento.available, true);
    assert.equal(report.investimento.contributed, 50000);
    assert.equal(report.reserva.available, true);
    assert.equal(report.reserva.withdrawn, 30000);
  });
});

test('fetchMonthlySpendingReport: USD não contamina receita, despesa nem sem categoria', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('usd', 'Cartão Dólar USD', 0, 0, 0, 1);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g_exp', 'Casa', 0, 0, 0, 1);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('salary', 'Salário', 'g_income', 0, 1, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('rent', 'Aluguel', 'g_exp', 0, 0, 0, 0);
    const insert = db.prepare(
      'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
    );
    insert.run('brl_income', 500000, 20260505, 'salary', 0, null, null, 'acc1');
    insert.run('usd_income', 900000, 20260505, 'salary', 0, null, null, 'usd');
    insert.run('brl_expense', -100000, 20260506, 'rent', 0, null, null, 'acc1');
    insert.run('usd_expense', -300000, 20260506, 'rent', 0, null, null, 'usd');
    insert.run('usd_uncat', -70000, 20260507, null, 0, null, null, 'usd');
    db.close();

    const report = getReport('2026-05');
    assert.equal(report.income.received, 500000);
    assert.equal(report.other.spent, 100000);
    assert.equal(report.unplanned.uncategorized.count, 0);
    assert.equal(report.unplanned.uncategorized.total, 0);
    assert.equal(report.expenses.total, 100000);
  });
});

test('fetchMonthlySpendingReport: total reconciliado inclui ocultas e sem categoria sem duplicar zero-budget', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('visible', 'Casa', 0, 0, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('hidden', 'Arquivado', 0, 0, 1, 1);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('rent', 'Aluguel', 'visible', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('legacy', 'Antiga', 'hidden', 0, 0, 0, 0);
    const insert = db.prepare(
      'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
    );
    insert.run('rent_spend', -100000, 20260505, 'rent', 0, null, null, 'acc1');
    insert.run('hidden_spend', -20000, 20260506, 'legacy', 0, null, null, 'acc1');
    insert.run('uncat_spend', -7500, 20260507, null, 0, null, null, 'acc1');
    db.close();

    const report = getReport('2026-05');
    assert.deepEqual(report.expenses, {
      fixed: 0,
      guiltFree: 0,
      categorizedOther: 100000,
      hidden: 20000,
      uncategorized: 7500,
      other: 127500,
      total: 127500,
    });
    assert.equal(report.unplanned.total, 107500);
  });
});

test('fetchMonthlySpendingReport: overlap é fixo uma vez e aparece no diagnóstico', () => {
  withTest(db => {
    config.actualBudget.fixedCategories = ['Casa'];
    config.actualBudget.guiltFreeCategories = ['Aluguel'];
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g', 'Casa', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c', 'Aluguel', 'g', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx', -50000, 20260505, 'c', 0, null, null, 'acc1');
    db.close();

    const report = getReport('2026-05');
    assert.equal(report.fixos.spent, 50000);
    assert.equal(report.guiltFree.spent, 0);
    assert.equal(report.classification.overlaps.length, 1);
    assert.equal(report.expenses.total, 50000);
  });
});

test('unplanned: category with budgeted=0 and spending appears in zeroBudget', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    // No reflect_budgets row → budgeted defaults to 0
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -31200, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.zeroBudget.length, 1);
    assert.equal(r.unplanned.zeroBudget[0].name, 'Cinema');
    assert.equal(r.unplanned.zeroBudget[0].group, 'Lazer');
    assert.equal(r.unplanned.zeroBudget[0].spent, 31200);
    assert.equal(r.unplanned.total, 31200);
  });
});

test('unplanned: category with reflect_budgets amount=0 appears in zeroBudget', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -31200, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.zeroBudget.length, 1);
    assert.equal(r.unplanned.total, 31200);
  });
});

test('unplanned: category with budgeted>0 does NOT appear in zeroBudget', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 50000);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -31200, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.zeroBudget.length, 0);
    assert.equal(r.unplanned.total, 0);
  });
});

test('unplanned: income category with budgeted=0 is excluded', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Receitas', 1, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Salario', 'g1', 0, 1, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', 1000000, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.zeroBudget.length, 0);
    assert.equal(r.unplanned.total, 0);
  });
});

test('unplanned: transfer group category is excluded', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Xfer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'CC Pagamento', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -50000, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.zeroBudget.length, 0);
    assert.equal(r.unplanned.total, 0);
  });
});

test('unplanned: uncategorized transactions appear in uncategorized field', () => {
  withTest(db => {
    // Two uncategorized transactions in May 2026
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -15000, 20260510, null, 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx2', -8000,  20260515, null, 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.uncategorized.count, 2);
    assert.equal(r.unplanned.uncategorized.total, 23000);
    assert.equal(r.unplanned.total, 23000);
  });
});

test('unplanned: non-UUID category pair netting to zero still counts (same-person transfer)', () => {
  withTest(db => {
    // Two transactions with non-UUID category that net to zero (a same-person
    // transfer imported by Pluggy). Count must be 2; total stays 0.
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -31476, 20260510, 'Same person transfer', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx2',  31476, 20260510, 'Same person transfer', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.uncategorized.count, 2);
    assert.equal(r.unplanned.uncategorized.total, 0);
  });
});

test('unplanned: uncategorized non-UUID category expense-only triggers count', () => {
  withTest(db => {
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -31476, 20260510, 'Same person transfer', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.uncategorized.count, 1);
    assert.equal(r.unplanned.uncategorized.total, 31476);
  });
});

test('unplanned: uncategorized with empty-string category (AB stores both NULL and "")', () => {
  withTest(db => {
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -15000, 20260510, '',   0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx2', -8000,  20260515, null, 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.uncategorized.count, 2);
    assert.equal(r.unplanned.uncategorized.total, 23000);
  });
});

test('unplanned: zeroBudget sorted by spent descending', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Outros', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Barato',  'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c2', 'Caro',    'g1', 0, 0, 0, 1);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -5000,  20260510, 'c1', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx2', -80000, 20260511, 'c2', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.zeroBudget.length, 2);
    assert.equal(r.unplanned.zeroBudget[0].name, 'Caro');
    assert.equal(r.unplanned.zeroBudget[1].name, 'Barato');
  });
});

test('unplanned: total = zeroBudgetTotal + uncategorizedTotal', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -20000, 20260510, 'c1',  0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx2', -7500,  20260511, null, 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.zeroBudget[0].spent, 20000);
    assert.equal(r.unplanned.uncategorized.total, 7500);
    assert.equal(r.unplanned.total, 27500);
  });
});

test('unplanned: transactions outside the month are excluded', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    // April transaction — outside May 2026
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -20000, 20260430, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.total, 0);
  });
});

// ─── overBudget tests ─────────────────────────────────────────────────────────

test('overBudget: empty DB returns empty overBudget', () => {
  withTest(db => {
    db.close();
    const r = getReport('2026-05');
    assert.deepEqual(r.overBudget, { total: 0, categories: [] });
  });
});

test('overBudget: category with spent > budgeted appears in categories', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Alimentação', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Mercado', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 80000);
    // spent = 90000 > budgeted = 80000 → excess = 10000
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -90000, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.overBudget.categories.length, 1);
    assert.equal(r.overBudget.categories[0].name, 'Mercado');
    assert.equal(r.overBudget.categories[0].group, 'Alimentação');
    assert.equal(r.overBudget.categories[0].budgeted, 80000);
    assert.equal(r.overBudget.categories[0].excess, 10000);
    assert.equal(r.overBudget.total, 10000);
  });
});

test('overBudget: category with spent <= budgeted does NOT appear', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Alimentação', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Mercado', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 80000);
    // spent = 80000 = budgeted → not exceeded
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -80000, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.overBudget.categories.length, 0);
    assert.equal(r.overBudget.total, 0);
  });
});

test('overBudget: sorted by excess descending', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Outros', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'PequenaExtra', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c2', 'GrandeExtra',  'g1', 0, 0, 0, 1);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 10000);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb2', 'c2', 202605, 10000);
    // PequenaExtra: excess = 1000; GrandeExtra: excess = 50000
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -11000, 20260510, 'c1', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx2', -60000, 20260511, 'c2', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.overBudget.categories.length, 2);
    assert.equal(r.overBudget.categories[0].name, 'GrandeExtra');
    assert.equal(r.overBudget.categories[1].name, 'PequenaExtra');
  });
});

test('overBudget: income category excluded even if received > budgeted', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Receitas', 1, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Salario', 'g1', 0, 1, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 50000);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', 90000, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.overBudget.categories.length, 0);
    assert.equal(r.overBudget.total, 0);
  });
});

test('overBudget: transfer group category excluded', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Xfer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'CC Pagamento', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 10000);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -90000, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.overBudget.categories.length, 0);
    assert.equal(r.overBudget.total, 0);
  });
});

test('overBudget: sub-floor overrun appears — o relatório não tem piso', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Moradia', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Manutenção Residencial', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('rb1', 'c1', 202605, 20000);
    // Manutenção Residencial 17/09/2026: R$ 211,96 sobre R$ 200 = R$ 11,96 (5,98%).
    // Passa no relatório; `computePredictiveAlerts` derruba pelos dois pisos.
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -21196, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.overBudget.categories.length, 1);
    assert.equal(r.overBudget.categories[0].name, 'Manutenção Residencial');
    assert.equal(r.overBudget.categories[0].excess, 1196);
    assert.equal(r.overBudget.total, 1196);
  });
});

// ─── per-category transactions (drill-down) ──────────────────────────────────

function findCategory(report, name) {
  for (const bucket of [report.fixos, report.guiltFree, report.other]) {
    for (const g of bucket.groups) {
      const c = g.categories.find(c => c.name === name);
      if (c) return c;
    }
  }
  return null;
}

test('transactions: category exposes its month transactions, payee resolved, sorted desc', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO payees VALUES (?,?)').run('p1', 'Cinemark');
    // tx2 is newer than tx1 → must come first
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct, description, imported_description) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run('tx1', -2000, 20260510, 'c1', 0, null, null, 'acc1', 'p1', null);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct, description, imported_description) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run('tx2', -3000, 20260520, 'c1', 0, null, null, 'acc1', null, 'STARBUCKS *LOJA');
    db.close();

    const r = getReport('2026-05');
    const cat = findCategory(r, 'Cinema');
    assert.ok(cat, 'category present');
    assert.equal(cat.transactions.length, 2);
    assert.equal(cat.transactions[0].date, '2026-05-20');
    assert.equal(cat.transactions[0].payee, 'STARBUCKS *LOJA'); // falls back to imported_description
    assert.equal(cat.transactions[0].amount, -3000);            // negative preserved
    assert.equal(cat.transactions[1].payee, 'Cinemark');        // resolved via payees FK
  });
});

test('transactions: excludes transfers, off-budget accounts and other months', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-off', 'Investimentos', 1, 0, 0, 1);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    // valid in-month on-budget
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx1', -2000, 20260510, 'c1', 0, null, null, 'acc1');
    // transfer → excluded
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx2', -3000, 20260511, 'c1', 0, null, 'xfer', 'acc1');
    // off-budget → excluded
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx3', -4000, 20260512, 'c1', 0, null, null, 'acc-off');
    // other month → excluded
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx4', -5000, 20260410, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    const cat = findCategory(r, 'Cinema');
    assert.ok(cat);
    assert.equal(cat.transactions.length, 1);
    assert.equal(cat.transactions[0].amount, -2000);
  });
});

test('unplanned: off-budget account transactions are excluded', () => {
  withTest(db => {
    // off-budget account (investment account — no categories assigned)
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-offbgt', 'Investimentos', 1, 0, 0, 1);
    // uncategorized transaction in off-budget account — must NOT appear
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx1', -50000, 20260510, null, 0, null, null, 'acc-offbgt');
    // categorized transaction in on-budget account — zeroBudget
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx2', -10000, 20260511, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.uncategorized.count, 0);
    assert.equal(r.unplanned.uncategorized.total, 0);
    assert.equal(r.unplanned.zeroBudget.length, 1);
    assert.equal(r.unplanned.total, 10000);
  });
});

// ─── Auditoria de indicadores: categoria/grupo oculto ────────────────────────

test('categoria oculta: despesa sai dos totais (fixos/livre/outros) sem virar falso "sem categoria"', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    // categoria oculta: despesa não deve entrar no bucket, mas segue com id válido
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c2', 'Categoria Antiga', 'g1', 0, 0, 1, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx1', -10000, 20260510, 'c1', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx2', -20000, 20260511, 'c2', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(findCategory(r, 'Categoria Antiga'), null, 'categoria oculta não aparece em nenhum bucket');
    assert.equal(r.other.spent, 10000, 'despesa da categoria oculta não entra no total');
    assert.equal(r.unplanned.uncategorized.count, 0, 'categoria oculta com id válido não vira falso "sem categoria"');
    // Cinema (visível, budgeted=0, spent>0) aparece normalmente em zeroBudget;
    // a categoria oculta NÃO deve gerar uma segunda entrada.
    assert.equal(r.unplanned.zeroBudget.length, 1, 'só a categoria visível aparece em zeroBudget');
    assert.equal(r.unplanned.zeroBudget[0].name, 'Cinema');
  });
});

test('grupo oculto: despesa sai dos totais sem virar falso "sem categoria"', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Grupo Antigo', 0, 0, 1, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cat', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx1', -15000, 20260510, 'c1', 0, null, null, 'acc1');
    db.close();

    const r = getReport('2026-05');
    assert.equal(findCategory(r, 'Cat'), null);
    assert.equal(r.fixos.spent + r.guiltFree.spent + r.other.spent, 0);
    assert.equal(r.unplanned.uncategorized.count, 0);
  });
});

test('sem categoria: exclui contas USD explicitamente (defesa além de offbudget)', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-usd', 'Cartão Exterior (USD)', 0, 0, 0, 1);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx1', -5000, 20260510, null, 0, null, null, 'acc-usd');
    db.close();

    const r = getReport('2026-05');
    assert.equal(r.unplanned.uncategorized.count, 0);
  });
});

// ─── fetchAvgMonthlySpending: a despesa do relatório mensal ─────────────

function getAvgSpending(monthsBack, refDate) {
  const { fetchAvgMonthlySpending } = require('../actual/insights.js');
  return fetchAvgMonthlySpending(monthsBack, refDate);
}

test('fetchAvgMonthlySpending: exclui despesa de conta off-budget', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-off', 'Investimentos', 1, 0, 0, 1);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx1', -10000, 20260510, 'c1', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx2', -99999900, 20260510, 'c1', 0, null, null, 'acc-off');
    db.close();

    // referenceDate = próximo mês → agrega maio inteiro num único mês (monthsBack=1)
    const avg = getAvgSpending(1, new Date(2026, 5, 1));
    assert.equal(avg, 10000); // não 100009900
  });
});

test('fetchAvgMonthlySpending: categoria oculta entra, como no relatório mensal', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c2', 'Categoria Antiga', 'g1', 0, 0, 1, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx1', -10000, 20260510, 'c1', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx2', -20000, 20260510, 'c2', 0, null, null, 'acc1');
    db.close();

    const avg = getAvgSpending(1, new Date(2026, 5, 1));
    assert.equal(avg, 30000);
  });
});

test('fetchAvgMonthlySpending: exclui grupo de transferência (Xfers)', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g2', '🔄 Xfers', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c2', 'CC Pagamento', 'g2', 0, 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx1', -10000, 20260510, 'c1', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
      .run('tx2', -50000, 20260510, 'c2', 0, null, null, 'acc1');
    db.close();

    const avg = getAvgSpending(1, new Date(2026, 5, 1));
    assert.equal(avg, 10000);
  });
});

test('fetchAvgMonthlySpending: estorno e gasto sem categoria entram líquidos na média', () => {
  withTest(db => {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g1', 'Lazer', 0, 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c1', 'Cinema', 'g1', 0, 0, 0, 0);
    const insert = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    insert.run('buy', -90000, 20260510, 'c1', 0, null, null, 'acc1');
    insert.run('refund', 30000, 20260520, 'c1', 0, null, null, 'acc1');
    insert.run('loose', -6000, 20260410, null, 0, null, null, 'acc1');
    db.close();

    // abril 6.000 + maio 60.000 + março sem lançamento, na janela de 3 meses
    assert.equal(getAvgSpending(3, new Date(2026, 5, 1)), 22000);
  });
});
