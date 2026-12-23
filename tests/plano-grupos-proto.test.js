'use strict';
require('./_setup');

const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fetchMonthlySpendingReport } = require('../actual/insights.js');

/** Relatório mínimo com um grupo cujo nome pode coincidir com uma propriedade
 * herdada de Object. O nome vem do orçamento, então é dado de terceiro. */
function dbWithGroup(groupName) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE v_schedules (tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, _amount INTEGER, _actions TEXT, _date TEXT, next_date INTEGER,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
  `);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g-x', groupName, 0, 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c-x', 'Despesa', 'g-x', 0, 0, 0, 0);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('a1', 'Conta', 0, 0, 0, 0);
  db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('t1', -500, 20260815, 'c-x', 0, 0, null, 'a1', null, null, null, 0);
  return db;
}

for (const groupName of ['__proto__', 'constructor', 'toString']) {
  test(`grupo "${groupName}" não altera objetos compartilhados nem derruba o relatório`, () => {
    const db = dbWithGroup(groupName);
    try {
      const report = fetchMonthlySpendingReport('2026-08', db, 0);
      assert.deepEqual(report.other.groups.map(group => group.group), [groupName]);
      assert.equal(report.other.groups[0].categories[0].name, 'Despesa');
      assert.equal(report.other.spent, 500);
      const proto = /** @type {any} */ (Object.prototype);
      assert.equal(proto.budgeted, undefined, 'o valor não pode vazar para o protótipo');
      assert.equal(proto.categories, undefined, 'o agrupamento não pode vazar para o protótipo');
    } finally {
      db.close();
      // O bug antigo podia deixar resíduo no protótipo antes do assert falhar.
      const proto = /** @type {any} */ (Object.prototype);
      delete proto.budgeted;
      delete proto.categories;
    }
  });
}
