'use strict';
require('./_setup');

const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const { auditEnvelopeReadiness } = require('../scripts/audit-envelope-readiness.js');

test('auditor Envelope é read-only, não vaza nomes e aponta bloqueadores operacionais', t => {
  // O plano inativo só conta meses a partir do corrente.
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-envelope-readiness-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
    INSERT INTO preferences VALUES ('budgetType', 'envelope');
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    INSERT INTO reflect_budgets VALUES ('r1', 'cat1', 202701, 90000);
    INSERT INTO reflect_budgets VALUES ('r2', 'cat1', 202708, 90000);
    CREATE TABLE zero_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    INSERT INTO zero_budgets VALUES ('z1', 'cat1', 202608, 100000);
    CREATE TABLE categories (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    INSERT INTO categories VALUES ('cat1', 'Mercado', 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0);
    INSERT INTO accounts VALUES ('a1', 'Conta Sensível', 0, 0, 0);
    INSERT INTO accounts VALUES ('a2', 'Cartão USD', 0, 0, 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, acct TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER);
    INSERT INTO transactions VALUES ('t1', -50000, 'a1', 0, 0);
    INSERT INTO transactions VALUES ('t2', -30000, 'a2', 0, 0);
  `);
  db.close();

  const previousPool = config.actualBudget.envelopeDailyCategories;
  const previousAccounts = config.actualBudget.accounts;
  const previousCreditCards = config.actualBudget.creditCardAccounts;
  const previousLoans = config.actualBudget.loanAccounts;
  config.actualBudget.envelopeDailyCategories = [{ id: 'missing-pool', rotulo: 'Pool' }];
  config.actualBudget.accounts = [];
  config.actualBudget.creditCardAccounts = [];
  config.actualBudget.loanAccounts = [];
  try {
    const result = auditEnvelopeReadiness({
      dbPath,
      state: { sdkCompat: { apiVersion: 'old', serverVersion: 'new', mismatch: true } },
    });
    assert.equal(result.mode, 'envelope');
    assert.equal(result.source, 'sqlite-readonly');
    assert.equal(result.budgetTables.envelope.months, 1);
    assert.deepEqual(result.inactiveTrackingPlan, {
      preserved: true,
      firstMonth: '2027-01',
      lastMonth: '2027-08',
      months: 2,
      rows: 2,
      reason: 'tracking_plan_inactive_in_envelope',
    });
    assert.equal(result.snapshots.toBudget.available, false);
    assert.equal(result.dailyPool.missing, 1);
    assert.ok(result.blockers.includes('envelope_pool_category_missing'));
    assert.ok(result.blockers.includes('unconfigured_on_budget_debt'));
    assert.ok(result.blockers.includes('sdk_server_version_mismatch'));
    assert.equal(JSON.stringify(result).includes('Conta Sensível'), false);
    assert.equal(fs.statSync(dbPath).size > 0, true);
  } finally {
    config.actualBudget.envelopeDailyCategories = previousPool;
    config.actualBudget.accounts = previousAccounts;
    config.actualBudget.creditCardAccounts = previousCreditCards;
    config.actualBudget.loanAccounts = previousLoans;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
