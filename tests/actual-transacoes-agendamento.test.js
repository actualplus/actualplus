'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const config = require('../config/config.js');

/** Banco mínimo com o vínculo de agendamento como o Actual guarda.
 * @param {{withSchedule: boolean, scheduleName?: boolean}} options */
function createBudget({ withSchedule, scheduleName = true }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-trx-agendamento-'));
  fs.mkdirSync(path.join(root, 'budget'));
  const db = new Database(path.join(root, 'budget', 'db.sqlite'));
  const column = withSchedule ? ', schedule TEXT' : '';
  const schedules = scheduleName
    ? `CREATE TABLE schedules (id TEXT, name TEXT, completed INTEGER DEFAULT 0,
        tombstone INTEGER DEFAULT 0);
      INSERT INTO schedules (id, name) VALUES ('s-ativo', 'Aluguel');
      INSERT INTO schedules (id, name, completed) VALUES ('s-concluido', 'Curso', 1);
      INSERT INTO schedules (id, name, tombstone) VALUES ('s-apagado', 'Antigo', 1);
      INSERT INTO schedules (id, name) VALUES ('s-sem-nome', NULL);`
    : `CREATE TABLE schedules (id TEXT, completed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
      INSERT INTO schedules (id) VALUES ('s-ativo');`;
  db.exec(`
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT, parent_id TEXT,
      acct TEXT, description TEXT, imported_description TEXT, notes TEXT,
      sort_order INTEGER DEFAULT 0${column}
    );
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0);
    ${schedules}
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone, isParent AS is_parent, isChild AS is_child,
             parent_id, transferred_id AS transfer_id, acct AS account, sort_order, notes,
             description AS payee, imported_description AS imported_payee${withSchedule ? ', schedule' : ''}
      FROM transactions;
    INSERT INTO accounts (id, name) VALUES ('acc', 'Conta Exemplo');
  `);
  return { root, db };
}

/** Schema real do Actual: garante que os joins valem contra as views de produção. */
function createRealBudget() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-trx-agendamento-real-'));
  fs.mkdirSync(path.join(root, 'budget'));
  const db = new Database(path.join(root, 'budget', 'db.sqlite'));
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.exec(`
    INSERT INTO accounts (id, name, offbudget, closed, tombstone) VALUES ('acc', 'Conta', 0, 0, 0);
    INSERT INTO schedules (id, name, completed, tombstone) VALUES ('s-ativo', 'Aluguel', 0, 0);
    INSERT INTO transactions (id, acct, amount, date, isParent, isChild, tombstone, schedule)
      VALUES ('pai', 'acc', -2000, 20260610, 1, 0, 0, 's-ativo');
    INSERT INTO transactions (id, acct, amount, date, isParent, isChild, tombstone, parent_id)
      VALUES ('pai/filho', 'acc', -2000, 20260610, 0, 1, 0, 'pai');
  `);
  return { root, db };
}

/** @param {any} db @param {Record<string, any>} row */
function insert(db, row) {
  const full = { amount: -1000, date: 20260610, acct: 'acc', ...row };
  const keys = Object.keys(full);
  db.prepare(`INSERT INTO transactions (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...Object.values(full));
}

/** @param {any} t @param {{withSchedule?: boolean, scheduleName?: boolean, real?: boolean}} options @param {(db: any) => void} seed */
function monthById(t, { withSchedule = true, scheduleName = true, real = false }, seed) {
  const { root, db } = real ? createRealBudget() : createBudget({ withSchedule, scheduleName });
  const original = config.actualBudget.dataDir;
  config.actualBudget.dataDir = root;
  const modules = ['../actual/db.js', '../actual/insights.js'].map(id => require.resolve(id));
  modules.forEach(id => delete require.cache[id]);
  t.after(() => {
    config.actualBudget.dataDir = original;
    modules.forEach(id => delete require.cache[id]);
    fs.rmSync(root, { recursive: true, force: true });
  });
  seed(db);
  db.close();
  const rows = require('../actual/insights.js').fetchMonthTransactions('2026-06');
  return Object.fromEntries(rows.map(row => [row.id, row]));
}

const linkOf = row => [row.linkedScheduleId, row.scheduleName];

test('vínculo direto com agendamento ativo, concluído e sem nome', t => {
  const rows = monthById(t, {}, db => {
    insert(db, { id: 'ativo', schedule: 's-ativo' });
    insert(db, { id: 'concluido', schedule: 's-concluido' });
    insert(db, { id: 'sem-nome', schedule: 's-sem-nome' });
    insert(db, { id: 'solto' });
  });
  assert.deepEqual(linkOf(rows.ativo), ['s-ativo', 'Aluguel']);
  assert.deepEqual(linkOf(rows.concluido), ['s-concluido', 'Curso']);
  assert.deepEqual(linkOf(rows['sem-nome']), ['s-sem-nome', null]);
  assert.deepEqual(linkOf(rows.solto), [null, null]);
});

test('filho de split herda o vínculo do pai só na tela: scheduleId continua o próprio', t => {
  const rows = monthById(t, {}, db => {
    insert(db, { id: 'pai', isParent: 1, schedule: 's-ativo' });
    insert(db, { id: 'herdado', isChild: 1, parent_id: 'pai' });
    insert(db, { id: 'proprio', isChild: 1, parent_id: 'pai', schedule: 's-concluido' });
  });
  assert.deepEqual(linkOf(rows.herdado), ['s-ativo', 'Aluguel']);
  assert.equal(rows.herdado.scheduleId, null);
  assert.deepEqual(linkOf(rows.proprio), ['s-concluido', 'Curso']);
  assert.equal(rows.pai, undefined);
});

test('agendamento apagado ou inexistente não vira vínculo', t => {
  const rows = monthById(t, {}, db => {
    insert(db, { id: 'apagado', schedule: 's-apagado' });
    insert(db, { id: 'sumido', schedule: 's-nao-existe' });
  });
  assert.deepEqual(linkOf(rows.apagado), [null, null]);
  assert.deepEqual(linkOf(rows.sumido), [null, null]);
});

test('orçamento antigo sem a coluna de agendamento devolve os dois campos nulos', t => {
  const rows = monthById(t, { withSchedule: false }, db => insert(db, { id: 'antigo' }));
  assert.deepEqual(linkOf(rows.antigo), [null, null]);
});

test('tabela schedules sem a coluna name mantém o vínculo e deixa o nome nulo', t => {
  const rows = monthById(t, { scheduleName: false }, db => {
    insert(db, { id: 'sem-coluna', schedule: 's-ativo' });
  });
  assert.deepEqual(linkOf(rows['sem-coluna']), ['s-ativo', null]);
});

test('schema real do Actual: o filho de split herda o agendamento do pai', t => {
  const rows = monthById(t, { real: true }, () => {});
  assert.deepEqual(linkOf(rows['pai/filho']), ['s-ativo', 'Aluguel']);
  assert.equal(rows['pai/filho'].scheduleId, null);
});
