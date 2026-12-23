'use strict';
require('./_setup');

const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const config   = require('../config/config.js');

function setupDb() {
  const tmpDir    = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-trend-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const db = new Database(path.join(budgetDir, 'db.sqlite'));
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
  `);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('acc', 'Corrente', 0, 0);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('acc_off', 'Externa', 1, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_fix', 'Moradia', 0, 0, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_var', 'Lazer', 0, 0, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_xfer', 'Xfers', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fix', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_fun', 'Cinema', 'g_var', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_xfer', 'Aporte', 'g_xfer', 0, 0, 0);
  db.close();
  return tmpDir;
}

function openDb(tmpDir) {
  return new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'));
}

function withTest(fn) {
  const tmpDir = setupDb();
  const origDataDir = config.actualBudget.dataDir;
  const origFixed = config.actualBudget.fixedCategories;
  config.actualBudget.dataDir = tmpDir;
  config.actualBudget.fixedCategories = ['Moradia'];
  for (const m of ['../actual/db.js', '../actual/tendencia.js', '../actual/index.js']) {
    delete require.cache[require.resolve(m)];
  }
  const freshActual = require('../actual');
  try {
    return fn(freshActual, tmpDir);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    config.actualBudget.fixedCategories = origFixed;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const m of ['../actual/db.js', '../actual/tendencia.js', '../actual/index.js']) {
      delete require.cache[require.resolve(m)];
    }
  }
}

// referenceDate 2026-08-01 ⇒ janela termina em 2026-08. 8 meses de dado: dez/25..jul/26.
const REF = new Date(2026, 7, 1);
const MONTHS = [202512, 202601, 202602, 202603, 202604, 202605, 202606, 202607];
const dateOf = ym => ym * 100 + 15;

function insert(db, ym, cat, cents) {
  db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
    .run(`${cat}-${ym}`, -cents, dateOf(ym), cat, 0, null, null, 'acc');
}

test('menos de 6 meses de dado ⇒ null', () => {
  withTest(({ computeSpendTrend }, tmpDir) => {
    const db = openDb(tmpDir);
    MONTHS.slice(-4).forEach(ym => insert(db, ym, 'c_rent', 100000));
    db.close();
    assert.equal(computeSpendTrend({ months: 18, referenceDate: REF }), null);
  });
});

test('fixos subindo mês a mês ⇒ inclinação e pctVsFirst positivos', () => {
  withTest(({ computeSpendTrend }, tmpDir) => {
    const db = openDb(tmpDir);
    // aluguel: 100000 + 5000 por mês; lazer estável
    MONTHS.forEach((ym, i) => {
      insert(db, ym, 'c_rent', 100000 + 5000 * i);
      insert(db, ym, 'c_fun', 40000);
    });
    db.close();
    const r = computeSpendTrend({ months: 18, referenceDate: REF });
    assert.equal(r.monthsUsed, 8);
    assert.ok(r.fixed.slopePerMonth > 4000 && r.fixed.slopePerMonth < 6000, `slope ${r.fixed.slopePerMonth}`);
    assert.ok(r.fixed.pctVsFirst > 0.2, `pctVsFirst ${r.fixed.pctVsFirst}`);
    // operacional (fixo+lazer) também sobe, mas menos em termos relativos
    assert.ok(r.operational.slopePerMonth > 4000);
    assert.ok(r.operational.pctVsFirst < r.fixed.pctVsFirst);
  });
});

test('gasto plano ⇒ inclinação ≈ 0', () => {
  withTest(({ computeSpendTrend }, tmpDir) => {
    const db = openDb(tmpDir);
    MONTHS.forEach(ym => { insert(db, ym, 'c_rent', 100000); insert(db, ym, 'c_fun', 40000); });
    db.close();
    const r = computeSpendTrend({ months: 18, referenceDate: REF });
    assert.ok(Math.abs(r.fixed.slopePerMonth) < 1, `slope ${r.fixed.slopePerMonth}`);
    assert.ok(Math.abs(r.fixed.pctVsFirst) < 0.001);
  });
});

test('exclui off-budget, transferência, e mês parcial corrente', () => {
  withTest(({ computeSpendTrend }, tmpDir) => {
    const db = openDb(tmpDir);
    MONTHS.forEach(ym => insert(db, ym, 'c_rent', 100000));
    const ins = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    ins.run('off',  -900000, dateOf(202603), 'c_rent',  0, null, null, 'acc_off');
    ins.run('xfer', -900000, dateOf(202603), 'c_xfer',  0, null, null, 'acc');
    ins.run('fut',  -900000, dateOf(202608), 'c_rent',  0, null, null, 'acc'); // agosto = parcial
    db.close();
    const r = computeSpendTrend({ months: 18, referenceDate: REF });
    assert.equal(r.monthsUsed, 8);
    // aluguel plano em 100000 → inclinação nula apesar do lixo injetado
    assert.ok(Math.abs(r.fixed.slopePerMonth) < 1, `slope ${r.fixed.slopePerMonth}`);
  });
});

test('sem fixedCategories configuradas ⇒ fixed é null, operational segue', () => {
  withTest(({ computeSpendTrend }, tmpDir) => {
    config.actualBudget.fixedCategories = [];
    const db = openDb(tmpDir);
    MONTHS.forEach(ym => insert(db, ym, 'c_fun', 40000));
    db.close();
    const r = computeSpendTrend({ months: 18, referenceDate: REF });
    assert.equal(r.fixed, null);
    assert.ok(r.operational);
    assert.equal(r.monthsUsed, 8);
  });
});

test('referência por ID de grupo resolve fixos e acompanha renomeação no banco', () => {
  withTest(({ computeSpendTrend }, tmpDir) => {
    config.actualBudget.fixedCategories = [{ id: 'g_fix', rotulo: 'Moradia', tipo: 'grupo' }];
    const db = openDb(tmpDir);
    MONTHS.forEach(ym => { insert(db, ym, 'c_rent', 100000); insert(db, ym, 'c_fun', 40000); });
    db.prepare("UPDATE category_groups SET name = '🏠 Casa' WHERE id = 'g_fix'").run();
    db.close();
    const r = computeSpendTrend({ months: 18, referenceDate: REF, db: openDb(tmpDir) });
    assert.ok(r.fixed, 'a referência precisa achar o grupo pelo id, não pelo rótulo guardado');
    assert.ok(r.fixed.pctVsFirst != null);
  });
});
