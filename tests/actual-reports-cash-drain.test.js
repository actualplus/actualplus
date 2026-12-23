'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { _fetchCashDrain } = require('../actual/reports.js');

/** Schema mínimo do perímetro canônico de fluxo e transferências. */
function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT,
      acct TEXT, starting_balance_flag INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT);
  `);
  db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)')
    .run('g-inc', 'Receita', 1);
  db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)')
    .run('g-casa', 'Casa', 0);
  db.prepare('INSERT INTO category_groups (id, name) VALUES (?,?)').run('g-xfer', '🔄 Xfers');
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)')
    .run('c-sal', 'Salário', 'g-inc');
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)')
    .run('c-alu', 'Aluguel', 'g-casa');
  db.prepare('INSERT INTO accounts (id, name) VALUES (?,?)').run('a1', 'Corrente');
  db.prepare('INSERT INTO accounts (id, name, offbudget) VALUES (?,?,?)')
    .run('a-inv', 'Investimentos', 1);
  return db;
}

test('_fetchCashDrain: saída líquida soma despesa líquida e transferências com sinal', () => {
  const db = makeDb();
  try {
    const tx = db.prepare(`INSERT INTO transactions
      (id, amount, date, category, acct, transferred_id) VALUES (?,?,?,?,?,?)`);
    tx.run('sal', 100000, 20261005, 'c-sal', 'a1', null);
    tx.run('alu', -40000, 20261010, 'c-alu', 'a1', null);
    tx.run('abat', 10000, 20261012, 'c-alu', 'a1', null);
    // Aporte de 100 para conta fora do orçamento: transferência vinculada.
    tx.run('aporte', -10000, 20261015, null, 'a1', 'aporte-peer');
    tx.run('aporte-peer', 10000, 20261015, null, 'a-inv', 'aporte');
    // Empréstimo recebido de 200: transferência vinculada em sentido contrário.
    tx.run('loan', 20000, 20261020, null, 'a1', 'loan-peer');
    tx.run('loan-peer', -20000, 20261020, null, 'a-inv', 'loan');

    // Despesa líquida 400 − 100 = 300; transferência líquida 100 − 200 = −100.
    // Saída de caixa sem a receita = 300 + 100 − 200 = 200.
    assert.equal(_fetchCashDrain(db, 20261001, 20261101), 20000);
  } finally { db.close(); }
});

test('_fetchCashDrain: perímetro canônico ignora conta USD e não soma a receita', () => {
  const db = makeDb();
  try {
    db.prepare('INSERT INTO accounts (id, name) VALUES (?,?)').run('a-usd', 'Wise USD');
    const tx = db.prepare(`INSERT INTO transactions
      (id, amount, date, category, acct, transferred_id) VALUES (?,?,?,?,?,?)`);
    tx.run('sal', 100000, 20261005, 'c-sal', 'a1', null);
    tx.run('alu', -40000, 20261010, 'c-alu', 'a1', null);
    tx.run('usd', -50000, 20261011, 'c-alu', 'a-usd', null);

    assert.equal(_fetchCashDrain(db, 20261001, 20261101), 40000,
      'a despesa em USD fica fora do perímetro e a receita não abate a saída');
  } finally { db.close(); }
});
