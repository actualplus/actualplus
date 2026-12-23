'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeDailyBudgetTracking, buildAllocationSummary } = require('../actual');

test('Tracking characterization: gasto sem meta continua sendo sem orçamento', () => {
  const report = {
    income: { budgeted: 0, received: 0 },
    unplanned: {
      total: 12500,
      zeroBudget: [{ name: 'Lanche', spent: 12500 }],
      uncategorized: { total: 12500 },
    },
    fixos: { budgeted: 0, spent: 12500, groups: {} },
    guiltFree: { budgeted: 0, spent: 0, groups: {} },
    other: { budgeted: 0, spent: 0, groups: {} },
  };
  const summary = buildAllocationSummary(report, { isCurrentMonth: false });
  assert.equal(report.unplanned.total, 12500);
  assert.equal(summary.expenses.uncategorized, 12500);
});

test('Tracking characterization: folga continua baseada em dinheiro em conta e agendamentos, nunca em saldo de categoria', () => {
  const result = computeDailyBudgetTracking({
    cash: {
      asOf: '2026-05-15', end: '2026-07-14',
      accounts: [{ id: 'checking', name: 'Conta BRL', tipo: 'caixa', balance: 100000, limite: null }],
      events: [{ id: 'e', kind: 'schedule', account: 'checking', date: '2026-05-20', amount: -30000 }],
      cardBills: [], undatedCards: [], salary: { id: 's', date: '2026-06-01', overdue: false },
    },
    essentials: { amount: 0, categories: 0 },
  }, new Date(2026, 4, 15));
  assert.equal(result.available, 70000);
  assert.equal(result.perDay, Math.floor(70000 / 17));
});

// ─── readLatestBudgetMonth ───────────────────────────────────────────────────
// Até onde o usuário já planejou: é o que limita a navegação de mês das páginas
// que mostram agendamentos (a recorrência sozinha não tem fim).

function latestBudgetDb(mode) {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE preferences (id TEXT, value TEXT);
    CREATE TABLE categories (id TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
    CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
  `);
  db.prepare('INSERT INTO preferences VALUES (?, ?)').run('budgetType', mode);
  db.prepare('INSERT INTO categories VALUES (?, ?)').run('viva', 0);
  db.prepare('INSERT INTO categories VALUES (?, ?)').run('apagada', 1);
  return db;
}

test('readLatestBudgetMonth: último mês com valor em categoria viva, na tabela do modo', () => {
  const { readLatestBudgetMonth } = require('../actual/budget-semantics.js');
  const db = latestBudgetDb('tracking');
  try {
    const insert = db.prepare('INSERT INTO reflect_budgets VALUES (?, ?, ?, ?)');
    insert.run('a', 202610, 'viva', 50000);
    insert.run('b', 202703, 'viva', 50000);
    insert.run('c', 202706, 'viva', 0);        // mês criado sem valor não é plano
    insert.run('d', 202709, 'apagada', 50000); // categoria apagada não conta
    db.prepare('INSERT INTO zero_budgets VALUES (?, ?, ?, ?)').run('e', 202712, 'viva', 50000);
    assert.equal(readLatestBudgetMonth(db), '2027-03', 'Tracking não lê a tabela do Envelope');
  } finally { db.close(); }
});

test('readLatestBudgetMonth: Envelope lê a própria tabela; sem orçado devolve null', () => {
  const { readLatestBudgetMonth } = require('../actual/budget-semantics.js');
  const db = latestBudgetDb('envelope');
  try {
    assert.equal(readLatestBudgetMonth(db), null);
    db.prepare('INSERT INTO zero_budgets VALUES (?, ?, ?, ?)').run('e', 202701, 'viva', 30000);
    db.prepare('INSERT INTO reflect_budgets VALUES (?, ?, ?, ?)').run('a', 202705, 'viva', 50000);
    assert.equal(readLatestBudgetMonth(db), '2027-01');
  } finally { db.close(); }
});
