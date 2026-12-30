'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { computeForecastBalance, readForecastBudget } = require('../actual/saldo-previsto.js');

const out = (categoryId, amount = 100000) => ({ id: categoryId, isIncome: false, amount });
const inc = (categoryId, amount) => ({ id: categoryId, isIncome: true, amount });
const ev = (categoryId, amount, extra = {}) => ({ categoryId, amount, ...extra });

/** @returns {any} */
function compute(budget, events, { net = 0, transfers = 0 } = {}) {
  return computeForecastBalance({ budget, events, net, transfers });
}

test('categoria só orçada entra inteira', () => {
  assert.equal(compute([out('a')], []).unscheduled, 100000);
});

test('categoria coberta em parte soma só o que falta', () => {
  assert.equal(compute([out('a')], [ev('a', -80000)]).unscheduled, 20000);
});

test('categoria coberta por inteiro não soma', () => {
  assert.equal(compute([out('a')], [ev('a', -100000)]).unscheduled, 0);
});

test('agendado acima do orçado nunca vira parcela negativa', () => {
  assert.equal(compute([out('a'), out('b')], [ev('a', -120000)]).unscheduled, 100000);
});

test('lançamento futuro (parcela de cartão) cobre como o agendamento', () => {
  const events = [ev('a', -30000, { kind: 'future-transaction' }), ev('a', -20000)];
  assert.equal(compute([out('a')], events).unscheduled, 50000);
});

test('crédito agendado abate o agendado antes da comparação', () => {
  assert.equal(compute([out('a')], [ev('a', -80000), ev('a', 30000)]).unscheduled, 50000);
  assert.equal(compute([out('a')], [ev('a', 30000)]).unscheduled, 100000);
});

test('agendamento dividido cobre cada categoria pela sua parte', () => {
  const split = { categoryId: 'a', amount: -90000,
    parts: [ev('a', -60000), ev('b', -30000)] };
  assert.equal(compute([out('a'), out('b')], [split]).unscheduled, 40000 + 70000);
});

test('transferência orçada e agendada não conta em dobro', () => {
  const result = compute([out('t', 1300000)], [ev('t', -1300000, { transfer: true })],
    { net: 700000, transfers: -1300000 });
  assert.equal(result.unscheduled, 0);
  assert.equal(result.balance, -600000);
});

test('receita com valor no mês vale por ele; só a sem nada soma o orçado', () => {
  const result = compute([inc('salario', 5000000), inc('extra', 70000)],
    [ev('salario', 4000000)], { net: 4000000 });
  assert.equal(result.budgetedIncome, 70000);
  assert.equal(result.balance, 4070000);
});

test('identidade em centavos: resultado + transferências − sem agenda + receita', () => {
  const result = compute([out('a', 500001), inc('b', 33)], [], { net: 700000, transfers: -1300000 });
  assert.equal(result.balance, 700000 - 1300000 - result.unscheduled + result.budgetedIncome);
  assert.equal(result.balance, -1099968);
});

test('mês sem orçamento é indisponível, nunca zero', () => {
  for (const budget of [null, [], [out('a', 0), inc('b', 0)]]) {
    assert.deepEqual(compute(budget, [], { net: 5 }), { available: false });
  }
});

function budgetDb(mode = 'tracking') {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INT, hidden INT, tombstone INT);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, hidden INT, tombstone INT);
    CREATE TABLE reflect_budgets (id TEXT, month INT, category TEXT, amount INT);
    INSERT INTO category_groups VALUES
      ('g', 'Casa', 0, 0, 0), ('x', 'Transferências', 0, 0, 0), ('i', 'Receitas', 1, 0, 0),
      ('h', 'Antigos', 0, 1, 0);
    INSERT INTO categories VALUES
      ('a', 'Mercado', 'g', 0, 0), ('t', 'Empréstimos', 'x', 0, 0), ('r', 'Salário', 'i', 0, 0),
      ('oculta', 'Oculta', 'g', 1, 0), ('grupo-oculto', 'Velha', 'h', 0, 0),
      ('apagada', 'Apagada', 'g', 0, 1);
  `);
  db.prepare("INSERT INTO preferences VALUES ('budgetType', ?)").run(mode);
  const insert = db.prepare('INSERT INTO reflect_budgets VALUES (?, ?, ?, ?)');
  for (const id of ['a', 't', 'r', 'oculta', 'grupo-oculto', 'apagada']) {
    insert.run(`2099-${id}`, 209902, id, 1000);
  }
  return db;
}

test('readForecastBudget: só categorias vivas e visíveis, inclusive transferências', () => {
  const db = budgetDb();
  try {
    assert.deepEqual(readForecastBudget(db, '2099-02', null)
      .sort((x, y) => x.id.localeCompare(y.id)),
    [out('a', 1000), inc('r', 1000), out('t', 1000)]);
    assert.deepEqual(readForecastBudget(db, '2099-03', null)
      .filter(row => row.amount !== 0), [], 'mês sem linha não tem orçado');
  } finally {
    db.close();
  }
});

const snapshot = available => ({
  mode: 'envelope', available,
  groups: [
    { isIncome: false, hidden: false, categories: [
      { id: 'a', hidden: false, allocated: 2000 }, { id: 'z', hidden: true, allocated: 9 }] },
    { isIncome: true, hidden: false, categories: [{ id: 'r', hidden: false, allocated: null }] },
    { isIncome: false, hidden: true, categories: [{ id: 'y', hidden: false, allocated: 9 }] },
  ],
});

test('readForecastBudget: Envelope usa o alocado do snapshot, sem receita orçada', () => {
  const db = budgetDb('envelope');
  try {
    assert.deepEqual(readForecastBudget(db, '2099-02', snapshot(true)), [out('a', 2000)]);
    assert.equal(readForecastBudget(db, '2099-02', snapshot(false)), null);
    assert.equal(readForecastBudget(db, '2099-02', null), null);
  } finally {
    db.close();
  }
});
