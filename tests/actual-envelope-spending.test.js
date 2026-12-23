'use strict';
require('./_setup');

const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fetchMonthlySpendingReport } = require('../actual/insights.js');

function dbWithExpense(amount) {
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
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g-exp', 'Casa', 0, 0, 0, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g-inc', 'Receitas', 1, 0, 0, 1);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c-exp', 'Aluguel', 'g-exp', 0, 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c-inc', 'Salário', 'g-inc', 0, 1, 0, 0);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('a1', 'Conta', 0, 0, 0, 0);
  db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('t1', amount, 20260815, 'c-exp', 0, 0, null, 'a1', null, null, null, 0);
  return db;
}

function snapshot({ allocated, carriedIn, balance, netActivity, income = 0, toBudget = 0 }) {
  return {
    mode: 'envelope', month: '2026-08', source: 'actual-api', available: true,
    unavailableReason: null,
    totals: { receivedIncome: income, allocated, spent: Math.max(0, netActivity), balance, toBudget, fromLastMonth: 0, lastMonthOverspent: 0, heldForNextMonth: 0 },
    groups: [
      { id: 'g-inc', name: 'Receitas', isIncome: true, hidden: false, categories: [{ id: 'c-inc', name: 'Salário', allocated: null, netActivity: income, spent: 0, received: income, balance: null, targetHeadroom: null, carriedIn: null, capacity: null, carryover: false, overspentAmount: 0, state: null }] },
      { id: 'g-exp', name: 'Casa', isIncome: false, hidden: false, categories: [{ id: 'c-exp', name: 'Aluguel', allocated, netActivity, spent: Math.max(0, netActivity), received: Math.max(0, -netActivity), balance, targetHeadroom: null, carriedIn, capacity: carriedIn + allocated, carryover: false, overspentAmount: Math.max(0, -balance), state: balance < 0 ? 'overspent' : (carriedIn > 0 && Math.max(0, netActivity) > allocated ? 'drawdown' : 'funded') }] },
    ],
  };
}

test('Envelope usa saldo trazido para diferenciar drawdown de falta de orçamento', () => {
  const db = dbWithExpense(-400);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: snapshot({ allocated: 100, carriedIn: 500, balance: 200, netActivity: 400 }) });
  const category = result.other.groups[0].categories[0];
  assert.deepEqual({ allocated: category.allocated, carriedIn: category.carriedIn, capacity: category.capacity, available: category.available, overspentAmount: category.overspentAmount }, { allocated: 100, carriedIn: 500, capacity: 600, available: 200, overspentAmount: 0 });
  assert.equal(result.attention.some(item => item.type === 'no_plan' || item.type === 'overspent'), false);
  db.close();
});

test('Envelope: drawdown reporta só o saldo trazido consumido, não o gasto total', () => {
  // Gasto 400 com 100 alocado consome 300 do saldo trazido. O banner lia
  // `amount` como 400 e chamava gasto total de consumo do saldo.
  const db = dbWithExpense(-400);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: snapshot({ allocated: 100, carriedIn: 500, balance: 200, netActivity: 400 }) });
  const item = result.attention.find(entry => entry.type === 'drawdown');
  const category = result.other.groups[0].categories[0];
  assert.equal(item.amount, 300);
  assert.equal(item.amount, category.spent - category.allocated);
  db.close();
});

test('Envelope sinaliza overspending pelo saldo negativo, não por spent > allocated', () => {
  const db = dbWithExpense(-150);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: snapshot({ allocated: 100, carriedIn: 0, balance: -50, netActivity: 150 }) });
  assert.deepEqual(result.attention.filter(item => item.type === 'overspent').map(item => item.amount), [50]);
  // O banner "Despesas excedidas" do Plano lê `overBudget`: no Envelope a linha
  // é o envelope negativo, com a CAPACIDADE como denominador (saldo trazido +
  // alocado), nunca o `allocated` do mês.
  assert.deepEqual(result.overBudget, {
    total: 50,
    categories: [{ name: 'Aluguel', group: 'Casa', budgeted: 100, excess: 50 }],
  });
  db.close();
});

test('Envelope preserva reembolso líquido e reconcilia com SQLite', () => {
  const db = dbWithExpense(300);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: snapshot({ allocated: 100, carriedIn: 0, balance: 430, netActivity: -300 }) });
  const category = result.other.groups[0].categories[0];
  assert.equal(category.spent, 0);
  assert.equal(category.available, 430);
  assert.equal(result.budgetSemantics.reconciliation, true);
  db.close();
});

test('Envelope: a célula do envelope fica sem negativo, mas o realizado soma o reembolso com sinal', () => {
  // Fails if the envelope cell's zero floor leaks into realized totals: pillars,
  // Plano/Dashboard expense and Relatórios would disagree with actual/fluxo.js.
  const db = dbWithExpense(300);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: snapshot({ allocated: 100, carriedIn: 0, balance: 430, netActivity: -300 }) });
  assert.equal(result.other.groups[0].categories[0].spent, 0, 'célula do envelope');
  assert.equal(result.other.spent, -300);
  assert.equal(result.other.groups[0].spent, -300);
  assert.equal(result.expenses.total, -300);
  db.close();

  // Sem alocação nem saldo trazido, a linha continua no grupo que ela move.
  const unfunded = dbWithExpense(300);
  const bare = fetchMonthlySpendingReport('2026-08', unfunded, 0, { budgetSnapshot: snapshot({ allocated: 0, carriedIn: 0, balance: 300, netActivity: -300 }) });
  assert.deepEqual(bare.other.groups[0].categories.map(category => category.name), ['Aluguel']);
  unfunded.close();
});

test('Envelope: mês anterior ao início do Envelope chega marcado ao relatório', () => {
  // Fails if the report drops the snapshot's pre-Envelope mark: the e-mail would
  // call every category of that month a negative envelope.
  const db = dbWithExpense(-400);
  const before = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: { ...snapshot({ allocated: 0, carriedIn: 0, balance: -400, netActivity: 400 }), beforeEnvelopeStart: true } });
  const after = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: snapshot({ allocated: 400, carriedIn: 0, balance: 0, netActivity: 400 }) });
  assert.equal(before.budgetSemantics.beforeEnvelopeStart, true);
  assert.equal(after.budgetSemantics.beforeEnvelopeStart, undefined);
  db.close();
});

test('Envelope identifica zero omitido só no perímetro do Plano e sob demanda', t => {
  const db = dbWithExpense(0);
  t.after(() => db.close());
  const budgetSnapshot = snapshot({ allocated: 0, carriedIn: 0, balance: 0, netActivity: 0 });
  const options = { budgetSnapshot, planConfig: { fixedCategories: ['Casa'] }, referenceDate: new Date(2026, 9, 1) };
  const report = fetchMonthlySpendingReport('2026-08', db, 0, options);
  assert.equal(report.fixos.groups.flatMap(group => group.categories).length, 0);
  assert.equal(report.zerosOmitidosEnvelope, undefined);
  const ler = () => fetchMonthlySpendingReport('2026-08', db, 0, { ...options, incluirZerosOmitidos: true });
  assert.deepEqual(ler().zerosOmitidosEnvelope, [{ id: 'c-exp', grupoId: 'g-exp', pilar: 'fixos' }]);
  db.exec("UPDATE categories SET hidden = 1 WHERE id = 'c-exp'");
  assert.deepEqual(ler().zerosOmitidosEnvelope, []);
});

test('mês fechado pré-Envelope comprova zero por estorno integral ou ausência de movimento', t => {
  const db = dbWithExpense(-400);
  t.after(() => db.close());
  db.prepare('INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)')
    .run('estorno', 400, 20260820, 'c-exp', 'a1');
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)').run('c-quiet', 'Manutenção', 'g-exp');
  const budgetSnapshot = { ...snapshot({ allocated: 0, carriedIn: 0, balance: 0, netActivity: 0 }),
    beforeEnvelopeStart: true };
  budgetSnapshot.groups[1].categories.push({ ...budgetSnapshot.groups[1].categories[0], id: 'c-quiet', name: 'Manutenção' });
  const options = { budgetSnapshot, planConfig: { fixedCategories: ['Casa'] }, referenceDate: new Date(2026, 9, 1) };
  const ler = extra => fetchMonthlySpendingReport('2026-08', db, 0, { ...options, ...extra });
  assert.equal(ler().zerosOmitidosEnvelope, undefined);
  const report = ler({ incluirZerosOmitidos: true });
  assert.deepEqual(report.fixos.groups.flatMap(group => group.categories), []);
  assert.deepEqual(report.zerosOmitidosEnvelope, [
    { id: 'c-exp', grupoId: 'g-exp', pilar: 'fixos' },
    { id: 'c-quiet', grupoId: 'g-exp', pilar: 'fixos' },
  ]);
  db.prepare('UPDATE categories SET hidden = 1 WHERE id = ?').run('c-exp');
  assert.deepEqual(ler({ incluirZerosOmitidos: true }).zerosOmitidosEnvelope, [
    { id: 'c-quiet', grupoId: 'g-exp', pilar: 'fixos' },
  ]);
  assert.equal(ler({ incluirZerosOmitidos: true, budgetSnapshot: { ...budgetSnapshot, available: false } })
    .zerosOmitidosEnvelope, undefined);
  assert.equal(ler({ incluirZerosOmitidos: true, referenceDate: new Date(2026, 7, 21) }).zerosOmitidosEnvelope, undefined);
});

test('Envelope sem snapshot falha fechado e não fabrica um orçamento zero', () => {
  const db = dbWithExpense(-400);
  db.exec("CREATE TABLE preferences (id TEXT, value TEXT); INSERT INTO preferences VALUES ('budgetType', 'envelope'); CREATE TABLE reflect_budgets (category TEXT, month INTEGER, amount INTEGER); INSERT INTO reflect_budgets VALUES ('c-exp', 202608, 999999);");
  const result = fetchMonthlySpendingReport('2026-08', db, 0);
  assert.equal(result.budgetSemantics.available, false);
  assert.equal(result.budgetSemantics.reason, 'snapshot_required');
  assert.equal(result.unplanned.zeroBudget.length, 0);
  assert.equal(result.overBudget.categories.length, 0);
  assert.equal(result.other.groups[0].categories[0].allocated, null);
  db.close();
});

test('Envelope padrão sem preferência não usa reflect_budgets como Tracking', () => {
  const db = dbWithExpense(-400);
  db.exec('CREATE TABLE zero_budgets (category TEXT, month INTEGER, amount INTEGER); INSERT INTO zero_budgets VALUES (\'c-exp\', 202608, 999999);');
  const result = fetchMonthlySpendingReport('2026-08', db, 0);
  assert.equal(result.budgetSemantics.mode, 'envelope');
  assert.equal(result.budgetSemantics.available, false);
  assert.equal(result.budgetSemantics.reason, 'snapshot_required');
  assert.equal(result.other.groups[0].categories[0].allocated, null);
  db.close();
});

test('Envelope reconcilia atividade de categoria oculta e receita', () => {
  const db = dbWithExpense(-400);
  db.prepare('UPDATE category_groups SET hidden = 1 WHERE id = ?').run('g-exp');
  db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('income', 100, 20260820, 'c-inc', 0, 0, null, 'a1', null, null, null, 0);
  const budget = snapshot({ allocated: 100, carriedIn: 500, balance: 200, netActivity: 999, income: 999 });
  const result = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: budget });
  assert.equal(result.budgetSemantics.reconciliation, false);
  assert.deepEqual(result.budgetSemantics.warnings.map(warning => warning.categoryId).sort(), ['c-exp', 'c-inc']);
  db.close();
});

test('Envelope sinaliza alocação sistêmica negativa separadamente', () => {
  const db = dbWithExpense(-10);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, {
    budgetSnapshot: snapshot({ allocated: 100, carriedIn: 0, balance: 90, netActivity: 10, toBudget: -25 }),
  });
  assert.deepEqual(result.attention.filter(item => item.type === 'overallocated').map(item => item.amount), [25]);
  db.close();
});

test('Relatório usa incomeExpectation recebido na borda como fonte canônica', () => {
  const db = dbWithExpense(-10);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, {
    budgetSnapshot: snapshot({ allocated: 100, carriedIn: 0, balance: 90, netActivity: 10 }),
    incomeExpectation: {
      mode: 'envelope', received: 700, expected: 900, remaining: 200,
      source: 'received-plus-schedules', confidence: 'committed', partial: true, categories: [],
    },
  });
  assert.deepEqual({
    received: result.income.received,
    expected: result.income.expected,
    remaining: result.income.remaining,
    effective: result.income.effective,
    source: result.income.source,
  }, {
    received: 700, expected: 900, remaining: 200, effective: 900,
    source: 'received-plus-schedules',
  });
  db.close();
});

test('Envelope: crédito sem categoria abate o total de despesas e o resultado do mês', () => {
  const db = dbWithExpense(-100000);
  db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('t2', 50000, 20260816, null, 0, 0, null, 'a1', null, null, null, 0);
  const result = fetchMonthlySpendingReport('2026-08', db, 0, { budgetSnapshot: snapshot({ allocated: 100000, carriedIn: 0, balance: 0, netActivity: 100000 }) });
  assert.equal(result.expenses.uncategorized, -50000);
  assert.equal(result.expenses.total, 50000, 'aluguel 1.000 − reembolso 500');
  assert.equal(result.unplanned.uncategorized.total, 0, 'o gasto não planejado do envelope segue sem negativo');
  db.close();
});

test('Relatório: grupo técnico (Xfers) marcado como receita não alimenta income.budgeted', () => {
  const db = dbWithExpense(-400);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?,?)').run('g-xfer', '🔄 Xfers', 1, 0, 0, 2);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?,?)').run('c-loan', 'Empréstimo', 'g-xfer', 0, 1, 0, 0);
  const incomeCat = (id, name, allocated) => ({
    id, name, allocated, netActivity: 0, spent: 0, received: 0, balance: 0,
    targetHeadroom: null, carriedIn: 0, capacity: 0, carryover: false, overspentAmount: 0, state: null,
  });
  const result = fetchMonthlySpendingReport('2026-08', db, 0, {
    budgetSnapshot: {
      mode: 'tracking', month: '2026-08', source: 'actual-api', available: true, unavailableReason: null,
      totals: { receivedIncome: 1000000, allocated: 2500000, spent: 0, balance: 0, toBudget: 0, fromLastMonth: 0, lastMonthOverspent: 0, heldForNextMonth: 0 },
      groups: [
        { id: 'g-inc', name: 'Receitas', isIncome: true, hidden: false, allocated: 1000000,
          categories: [incomeCat('c-inc', 'Salário', 1000000)] },
        // Configuração inconsistente de propósito: Xfers como receita.
        { id: 'g-xfer', name: '🔄 Xfers', isIncome: true, hidden: false, allocated: 1500000,
          categories: [incomeCat('c-loan', 'Empréstimo', 1500000)] },
      ],
    },
  });
  assert.equal(result.income.budgeted, 1000000, 'só a receita real conta');
  assert.deepEqual(result.income.categories.map(category => category.name), ['Salário']);
  db.close();
});
