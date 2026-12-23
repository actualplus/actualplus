'use strict';
require('./_setup');

const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  readBudgetMode,
  budgetTableForMode,
  UnsupportedBudgetModeError,
} = require('../actual/budget-semantics.js');

function dbWithPreference(value) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE preferences (id TEXT, value TEXT)');
  if (value !== undefined) db.prepare('INSERT INTO preferences VALUES (?, ?)').run('budgetType', value);
  return db;
}

test('budget mode: tracking e envelope são lidos da preferência', () => {
  const tracking = dbWithPreference('tracking');
  const envelope = dbWithPreference('envelope');
  assert.equal(readBudgetMode(tracking), 'tracking');
  assert.equal(readBudgetMode(envelope), 'envelope');
  tracking.close();
  envelope.close();
});

test('budget mode: report legado vira Tracking e ausente segue default Envelope', () => {
  const legacy = dbWithPreference('report');
  const missing = dbWithPreference();
  assert.equal(readBudgetMode(legacy), 'tracking');
  assert.equal(readBudgetMode(missing), 'envelope');
  legacy.close();
  missing.close();
});

test('budget mode: valor desconhecido não sofre fallback silencioso', () => {
  const db = dbWithPreference('future-mode');
  assert.throws(() => readBudgetMode(db), error =>
    error instanceof UnsupportedBudgetModeError && error.value === 'future-mode');
  db.close();
});

test('budget table boundary: somente os pares oficiais são permitidos', () => {
  assert.equal(budgetTableForMode('tracking'), 'reflect_budgets');
  assert.equal(budgetTableForMode('envelope'), 'zero_budgets');
  assert.throws(() => budgetTableForMode('reflect_budgets'), UnsupportedBudgetModeError);
});
