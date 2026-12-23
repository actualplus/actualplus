'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const actual = require('../actual/index.js');

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE schedules (id TEXT PRIMARY KEY, name TEXT, completed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, posts_transaction INTEGER DEFAULT 0, next_date INTEGER,
      account TEXT, payee TEXT, date, amount, amount_op TEXT, actions TEXT);
    CREATE VIEW v_schedules AS
      SELECT *, account AS _account, payee AS _payee, date AS _date, amount AS _amount,
             amount_op AS _amountOp, actions AS _actions, NULL AS _conditions FROM schedules;
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER, closed INTEGER, tombstone INTEGER);
    INSERT INTO accounts VALUES ('brl', 'Conta', 0, 0, 0), ('usd', 'Reserva (USD)', 1, 1, 0),
      ('apagada', 'Conta apagada', 0, 0, 1);
    CREATE TABLE payees (id TEXT PRIMARY KEY, transfer_acct TEXT, tombstone INTEGER);
    INSERT INTO payees VALUES ('transferencia', 'usd', 0), ('apagado', 'usd', 1),
      ('destino-apagado', 'apagada', 1), ('sem-transferencia', NULL, 1);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER, hidden INTEGER,
      tombstone INTEGER);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, hidden INTEGER,
      tombstone INTEGER);
    CREATE TABLE category_mapping (id TEXT PRIMARY KEY, transferId TEXT);
  `);
  function add(id, values = {}) {
    db.prepare(`
      INSERT INTO schedules VALUES (@id, @name, @completed, @deleted, 0, @nextDate,
        @account, @payee, @date, @amount, @operator, @actions)
    `).run({
      id, name: null, completed: 0, deleted: 0, nextDate: null, account: null, payee: null,
      date: null, amount: null, operator: null, actions: null, ...values,
    });
  }
  return { db, add };
}

test('inventário ordena por ID, ignora tombstones e mantém definições fora do caixa', t => {
  const { db, add } = fixture(t);
  const rule = { start: '2026-01-31', frequency: 'monthly', interval: 1, patterns: [],
    endMode: 'on_date', endDate: '2026-10-31', skipWeekend: true, weekendSolveMode: 'after' };
  add('z', { completed: 1, account: 'usd', date: JSON.stringify(rule) });
  add('a', { account: 'brl', payee: 'transferencia', date: '2026-12-22', nextDate: 20261223, name: '' });
  add('b', { account: 'apagada', nextDate: 0 });
  add('apagado', { deleted: 1 });
  const [active, missing, completed] = actual.fetchScheduleDefinitions(db);
  assert.deepEqual(actual.fetchScheduleDefinitions(db).map(row => row.id), ['a', 'b', 'z']);
  assert.equal(active.status, 'active');
  assert.equal(active.name, '');
  assert.deepEqual(active.calendar, { rule: null, startDate: '2026-12-22', endDate: '2026-12-22',
    nextDate: '2026-12-23', weekendAdjustment: null });
  assert.equal(active.account.currency, 'BRL');
  assert.equal(active.transferAccount.id, 'usd');
  assert.equal(completed.status, 'completed');
  assert.equal(completed.name, null);
  assert.deepEqual(completed.calendar, { rule, startDate: '2026-01-31', endDate: '2026-10-31',
    nextDate: null, weekendAdjustment: { enabled: true, direction: 'after' } });
  assert.deepEqual(completed.account, { id: 'usd', name: 'Reserva (USD)', closed: true, offBudget: true,
    currency: 'USD', currencySource: 'account-name' });
  assert.equal(missing.account.id, 'apagada');
  assert.equal(missing.account.currency, null);
  assert.equal(missing.transferAccount, null);
  assert.equal(missing.calendar.nextDate, null);
});

test('inventário preserva o destino registrado em favorecido apagado', t => {
  const { db, add } = fixture(t);
  const schedule = { account: 'brl', nextDate: 20261222, date: JSON.stringify({
    start: '2026-12-22', frequency: 'monthly', interval: 1, endMode: 'never',
  }) };
  add('destino', { ...schedule, payee: 'apagado' });
  add('destino-sem-metadados', { ...schedule, payee: 'destino-apagado' });
  add('sem-favorecido', { ...schedule, payee: 'inexistente' });
  add('sem-referencia', { ...schedule, payee: 'sem-transferencia' });
  db.pragma('query_only = ON');

  const [destination, missingMetadata, missingPayee, missingReference] = actual.fetchScheduleDefinitions(db);
  assert.equal(destination.status, 'active');
  assert.deepEqual(destination.transferAccount, { id: 'usd', name: 'Reserva (USD)', closed: true,
    offBudget: true, currency: 'USD', currencySource: 'account-name' });
  assert.deepEqual(missingMetadata.transferAccount, { id: 'apagada', name: null, closed: null,
    offBudget: null, currency: null, currencySource: null });
  assert.equal(missingPayee.transferAccount, null);
  assert.equal(missingReference.transferAccount, null);
});

test('valor cadastrado preserva centavos e operador sem estimar valores ausentes', t => {
  const { db, add } = fixture(t);
  add('aproximado', { account: 'usd', amount: 125, operator: 'isapprox' });
  add('faixa', { amount: '{"num1":-710,"num2":-101}', operator: 'isbetween' });
  add('faixa-parcial', { amount: '{"num1":0}', operator: 'isbetween' });
  add('fixo', { amount: -105, operator: 'is' });
  add('operador-sem-valor', { operator: 'is' });
  add('sem-operador', { amount: 0 });
  add('sem-valor');
  add('zero', { amount: 0, operator: 'is' });
  const amounts = actual.fetchScheduleDefinitions(db).map(row => row.amount);
  const source = 'schedule-rule-condition';
  assert.deepEqual(amounts, [
    { kind: 'variable', operator: 'isapprox', cents: 125, range: null, source },
    { kind: 'variable', operator: 'isbetween', cents: null, range: { num1: -710, num2: -101 }, source },
    { kind: 'variable', operator: 'isbetween', cents: null, range: { num1: 0, num2: null }, source },
    { kind: 'fixed', operator: 'is', cents: -105, range: null, source },
    { kind: 'fixed', operator: 'is', cents: null, range: null, source },
    { kind: 'unknown', operator: null, cents: 0, range: null, source },
    null,
    { kind: 'fixed', operator: 'is', cents: 0, range: null, source },
  ]);
});

test('término por contagem continua registrado na regra sem data final configurada', t => {
  const { db, add } = fixture(t);
  const rule = { start: '2026-10-02', frequency: 'weekly', interval: 2,
    endMode: 'after_n_occurrences', endOccurrences: 3, skipWeekend: false };
  add('quinzenal', { account: 'usd', date: JSON.stringify(rule), nextDate: 20261016 });
  const [row] = actual.fetchScheduleDefinitions(db);
  assert.deepEqual(row.calendar, { rule, startDate: '2026-10-02', endDate: null,
    nextDate: '2026-10-16', weekendAdjustment: { enabled: false, direction: null } });
  assert.equal(row.status, 'active');
  assert.equal(row.account.currency, 'USD');
});

test('split com fórmula mantém uma definição e as ações observadas', t => {
  const { db, add } = fixture(t);
  const actions = [
    { op: 'set', field: 'category', value: 'pai' },
    { op: 'set', field: 'category', value: 'filho', options: { splitIndex: 1 } },
    { op: 'set', field: 'payee', value: 'transferencia', options: { splitIndex: 2 } },
    { op: 'set-split-amount', value: 'formula', options: { splitIndex: 2, method: 'formula' } },
  ];
  add('categoria', { actions: JSON.stringify(actions.slice(0, 1)) });
  add('sem-acoes');
  add('split', { actions: JSON.stringify(actions) });
  add('vazio', { actions: '[]' });
  const rows = actual.fetchScheduleDefinitions(db);
  assert.deepEqual(rows.map(row => [row.id, row.categoryId, row.split, row.actions]), [
    ['categoria', 'pai', false, actions.slice(0, 1)],
    ['sem-acoes', null, null, null],
    ['split', null, true, actions],
    ['vazio', null, false, []],
  ]);
});

test('categoria mesclada é resolvida como no caixa, sem remapear as ações', t => {
  const { db, add } = fixture(t);
  db.exec(`
    INSERT INTO category_groups VALUES ('g', 'Casa', 0, 0, 0);
    INSERT INTO categories VALUES ('antiga', 'Antiga', 'g', 0, 1), ('nova', 'Nova', 'g', 0, 0);
    INSERT INTO category_mapping VALUES ('antiga', 'nova'), ('nova', 'nova');
  `);
  const actions = [{ op: 'set', field: 'category', value: 'antiga' }];
  add('mesclada', { actions: JSON.stringify(actions) });
  const [row] = actual.fetchScheduleDefinitions(db);
  assert.equal(row.categoryId, 'nova');
  assert.deepEqual(row.actions, actions);
});

test('a leitura funciona em bancos distintos com escrita desabilitada', t => {
  const first = fixture(t);
  const second = fixture(t);
  first.add('mesmo-id', { name: 'Primeiro' });
  second.add('mesmo-id', { name: 'Segundo' });
  first.db.pragma('query_only = ON');
  second.db.pragma('query_only = ON');
  assert.equal(actual.fetchScheduleDefinitions(first.db)[0].name, 'Primeiro');
  assert.equal(actual.fetchScheduleDefinitions(second.db)[0].name, 'Segundo');
  assert.equal(actual.fetchScheduleDefinitions(first.db)[0].name, 'Primeiro');
});
