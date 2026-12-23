'use strict';
// Realizado de mês fechado: receita e despesa operacionais não incluem a
// abertura de conta (saldo inicial), que é patrimônio e não resultado.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { fetchCashMonth } = require('../actual/cash-month.js');

const MES = '2026-07';
const AGORA = new Date(2026, 7, 15);

/**
 * Orçamento mínimo com uma conta on-budget e as categorias configuradas vivas.
 * @param {{comAbertura?: boolean}} [opcoes]
 */
function orcamento({ comAbertura } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, transferred_id TEXT,
      acct TEXT, starting_balance_flag INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
  `);
  const grupo = db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)');
  for (const linha of [['g-inc', 'Receitas', 1], ['g-fix', 'Casa', 0], ['g-save', 'Futuro', 0]]) grupo.run(...linha);
  const categoria = db.prepare('INSERT INTO categories (id, name, cat_group, is_income) VALUES (?,?,?,?)');
  for (const linha of [
    ['c-inc', 'Salario', 'g-inc', 1],
    ['c-sal', '💼 Salário Líquido', 'g-inc', 1],
    ['c-fix', 'Aluguel', 'g-fix', 0],
    ['c-inv', 'Investimentos', 'g-save', 0],
    ['c-res', 'Economias', 'g-save', 0],
  ]) categoria.run(...linha);
  db.prepare('INSERT INTO accounts (id, name) VALUES (?,?)').run('a1', 'Conta Corrente');

  const txn = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct, starting_balance_flag)
    VALUES (?,?,?,?,?,?)`);
  if (comAbertura) txn.run('abertura', 500000, 20260701, 'c-inc', 'a1', 1);
  txn.run('receita', 100000, 20260705, 'c-inc', 'a1', 0);
  txn.run('despesa', -40000, 20260710, 'c-fix', 'a1', 0);
  return db;
}

const resultado = caixa => caixa.receita - caixa.despesa;

test('mês fechado: abertura de conta não entra como receita nem como despesa', () => {
  const db = orcamento({ comAbertura: true });
  const caixa = fetchCashMonth(MES, AGORA, db);
  db.close();

  assert.equal(caixa.receita, 100000);
  assert.equal(caixa.despesa, 40000);
  assert.equal(resultado(caixa), 60000);
});

test('mês fechado: com e sem abertura, o resultado operacional é o mesmo', () => {
  const comAbertura = orcamento({ comAbertura: true });
  const semAbertura = orcamento({ comAbertura: false });
  const caixaCom = fetchCashMonth(MES, AGORA, comAbertura);
  const caixaSem = fetchCashMonth(MES, AGORA, semAbertura);
  comAbertura.close();
  semAbertura.close();

  assert.equal(resultado(caixaCom), resultado(caixaSem));
  assert.equal(caixaCom.receita, caixaSem.receita);
  assert.equal(caixaCom.despesa, caixaSem.despesa);
});
