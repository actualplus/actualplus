'use strict';
// @ts-check
require('./_setup');

// Parcela agendada de empréstimo com extrato: juros e principal da prestação a vencer.
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const cfg = require('../config/config.js');
const { fetchKnownCashEvents, fetchScheduleOccurrences, _expandEventParts } = require('../actual/cash-events.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const { conditionsStore } = require('../actual/condicoes-divida.js');
const { priceStatement, INSTALLMENT } = require('./_extrato-price.js');

const NOW = new Date(2026, 4, 1, 12);
const MONTHLY = JSON.stringify({ frequency: 'monthly', interval: 1, start: '2026-05-10', endMode: 'never', patterns: [] });
const statement = priceStatement();
let contas;

before(() => {
  contas = cfg.actualBudget.contas;
  cfg.actualBudget.contas = [{ id: 'pessoal', rotulo: 'Empréstimo Pessoal', papel: 'emprestimo' }];
  debtContractsStore.upsert('pessoal', statement);
});
after(() => {
  cfg.actualBudget.contas = contas;
  fs.rmSync(debtContractsStore.filePath, { force: true });
  fs.rmSync(conditionsStore.filePath, { force: true });
});

function makeDb({ category = null, amount = -INSTALLMENT } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payee_mapping (id TEXT, targetId TEXT);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT, schedule TEXT,
      description TEXT, notes TEXT, starting_balance_flag INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, parent_id TEXT, transferred_id TEXT);
    CREATE TABLE v_schedules (id TEXT, name TEXT, _amount INTEGER, completed INTEGER DEFAULT 0, next_date INTEGER,
      _date TEXT, _account TEXT, _payee TEXT, tombstone INTEGER DEFAULT 0, _actions TEXT,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
    INSERT INTO accounts (id, name, offbudget) VALUES ('corrente', 'Corrente', 0), ('pessoal', 'Empréstimo Pessoal', 1);
    INSERT INTO category_groups (id, name) VALUES ('g_casa', '🏠 Moradia'), ('g_xfers', '🔄 Xfers');
    INSERT INTO categories (id, name, cat_group) VALUES ('c_casa', 'Aluguel', 'g_casa'),
      ('c_juros', '💸 Juros e encargos de crédito', 'g_casa'), ('c_parcelas', 'Parcelas', 'g_xfers');
    INSERT INTO payees (id, name, transfer_acct) VALUES ('p_to_pessoal', 'Empréstimo Pessoal', 'pessoal');
    INSERT INTO payee_mapping (id, targetId) SELECT id, id FROM payees;
  `);
  const actions = category ? [{ op: 'set', field: 'category', value: category }] : [];
  db.prepare(`INSERT INTO v_schedules (id, name, _amount, next_date, _date, _account, _payee, _actions)
    VALUES ('s1', 'Parcela', ?, 20260510, ?, 'corrente', 'p_to_pessoal', ?)`).run(amount, MONTHLY, JSON.stringify(actions));
  return db;
}

const brief = event => event.parts.map(part => [part.amount, part.categoryId, part.classe]);
const expected = index => {
  const { juros, amortizacao } = statement.prestacoes[index];
  return [[-juros, 'c_juros', 'despesa'], [-amortizacao, null, 'transferencia']];
};

test('cada parcela futura leva os juros e o principal da prestação do extrato', () => {
  const events = fetchKnownCashEvents(70, makeDb(), NOW);
  assert.deepEqual(events.map(event => event.originalDueDate), ['2026-05-10', '2026-06-10', '2026-07-10']);
  assert.deepEqual(events.map(brief), [expected(4), expected(5), expected(6)]);
  assert.deepEqual(events.map(event => event.amount), [-INSTALLMENT, -INSTALLMENT, -INSTALLMENT]);
  assert.equal(_expandEventParts(events).length, 6);
  const [first] = fetchScheduleOccurrences('2026-05-31', makeDb(), NOW);
  assert.deepEqual(first.parts.map(part => part.amount), expected(4).map(part => part[0]));
});

test('categoria do grupo de transferência continua no principal', () => {
  const [event] = fetchKnownCashEvents(15, makeDb({ category: 'c_parcelas' }), NOW);
  assert.deepEqual(brief(event).map(part => part[1]), ['c_juros', 'c_parcelas']);
});

test('parcela categorizada como despesa, ou de valor que não casa, fica inteira', () => {
  const [housing] = fetchKnownCashEvents(15, makeDb({ category: 'c_casa' }), NOW);
  assert.equal(housing.parts, undefined);
  const [other] = fetchKnownCashEvents(15, makeDb({ amount: -5000 }), NOW);
  assert.equal(other.parts, undefined);
});

test('opção desligada não divide a projeção', () => {
  conditionsStore.write({ schemaVersion: 1, contas: {}, extratos: { pessoal: { separarJuros: false } } });
  const [event] = fetchKnownCashEvents(15, makeDb(), NOW);
  assert.equal(event.parts, undefined);
  fs.rmSync(conditionsStore.filePath, { force: true });
});
