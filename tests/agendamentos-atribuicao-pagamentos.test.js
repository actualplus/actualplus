'use strict';
// Atribuição de pagamentos na recorrência: uma transação quita uma ocorrência,
// IDs independentes no mesmo dia continuam valendo e o pagamento que casa a data
// exata não é desviado para a ocorrência vizinha. Banco sintético mínimo no
// schema real do Actual.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-atribuicao-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const { _coverageTransactions } = require('../actual/cash-events.js');

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const db = new Database(dbPath);
db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, 0)')
  .run('conta', 'Conta Exemplo', 0, 0);
db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)').run('g', 'Casa', 0, 0);
db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, 0)')
  .run('cat', '🏠 Moradia', 'g', 0);
db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)').run('cat', 'cat');

/** @param {string} id @param {number} next */
function daily(id, next) {
  db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)').run(
    `r_${id}`, null,
    JSON.stringify([
      { field: 'account', op: 'is', value: 'conta' },
      { field: 'amount', op: 'is', value: -10000 },
      { field: 'date', op: 'isapprox', value: { frequency: 'daily', interval: 1,
        start: '2026-11-01', patterns: [], endMode: 'never' } },
    ]),
    JSON.stringify([{ field: 'category', op: 'set', value: 'cat' }]));
  db.prepare('INSERT INTO schedules (id, rule, active, completed, name) VALUES (?, ?, 1, 0, ?)').run(id, `r_${id}`, id);
  setNext(id, next);
  db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)')
    .run(id, '$[0]', '$[0]', '$[1]', '$[2]');
}
/** @param {string} id @param {number} next */
function setNext(id, next) {
  db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)
    ON CONFLICT(id) DO UPDATE SET local_next_date = excluded.local_next_date,
      base_next_date = excluded.base_next_date`).run(`nd_${id}`, id, next, next);
}
/** @param {string} id @param {string} scheduleId @param {number} date */
function payment(id, scheduleId, date) {
  db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, isParent, isChild,
    parent_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, 0)`)
    .run(id, 'conta', 'cat', -10000, date, scheduleId);
}

daily('diario-exato', 20261112);
daily('diario-mesmo-dia', 20261111);

// Primeira leitura: o Actual+ observa o `next_date` de cada recorrência diária.
fetchSchedulesPage(undefined, new Date(2026, 10, 12, 12));

// Pagamentos em 11/11 e 12/11; o Actual avança para 13/11. O pagamento da data
// exata do vencimento não pode ser desviado para a ocorrência seguinte.
payment('exato-11-11', 'diario-exato', 20261111);
payment('exato-12-11', 'diario-exato', 20261112);
setNext('diario-exato', 20261113);

// Dois pagamentos independentes no mesmo dia (12/11): cada um quita uma
// ocorrência; o segundo não pode ser descartado como duplicata do primeiro.
payment('mesmo-dia-a', 'diario-mesmo-dia', 20261112);
payment('mesmo-dia-b', 'diario-mesmo-dia', 20261112);
setNext('diario-mesmo-dia', 20261113);

const firstRead = fetchSchedulesPage(undefined, new Date(2026, 10, 13, 12));
const secondRead = fetchSchedulesPage(undefined, new Date(2026, 10, 13, 12));

/** @param {any} page @param {string} id */
const novemberOf = (page, id) => page.months.find(entry => entry.month === '2026-11')
  .occurrences.filter(occurrence => occurrence.id === id);
/** @param {any} page @param {string} id @param {string} date */
const statusOf = (page, id, date) => novemberOf(page, id)
  .find(occurrence => occurrence.date === date)?.status;

test('pagamento da data exata não é desviado para a ocorrência seguinte', () => {
  for (const [name, page] of [['primeira', firstRead], ['segunda', secondRead]]) {
    assert.equal(statusOf(page, 'diario-exato', '2026-11-11'), 'paid', name);
    assert.equal(statusOf(page, 'diario-exato', '2026-11-12'), 'paid', name);
    assert.notEqual(novemberOf(page, 'diario-exato')
      .find(occurrence => occurrence.date === '2026-11-11')?.status, 'passed', name);
  }
});

test('dois pagamentos independentes no mesmo dia quitam duas ocorrências', () => {
  for (const [name, page] of [['primeira', firstRead], ['segunda', secondRead]]) {
    assert.deepEqual(novemberOf(page, 'diario-mesmo-dia')
      .filter(occurrence => occurrence.status === 'paid').map(occurrence => occurrence.date),
    ['2026-11-12', '2026-11-13'], name);
  }
});

test('cobertura: pagamentos independentes no mesmo dia sobrevivem; split conta uma vez', () => {
  assert.deepEqual(_coverageTransactions([
    { id: 'a', date: 20261112 }, { id: 'b', date: 20261112 },
  ]).map(transaction => transaction.id), ['a', 'b']);
  assert.deepEqual(_coverageTransactions([
    { id: 'pai', date: 20261112, isChild: false, parentId: null },
    { id: 'filho', date: 20261112, isChild: true, parentId: 'pai' },
  ]).map(transaction => transaction.id), ['pai']);
  assert.deepEqual(_coverageTransactions([
    { id: 'filho', date: 20261112, isChild: true, parentId: 'outro' },
  ]).map(transaction => transaction.id), ['filho']);
});

test('dois filhos com FK do mesmo pai sem FK representam um único pagamento', () => {
  const id = 'filhos-com-fk';
  daily(id, 20261112);
  payment('pai-sem-fk', null, 20261112);
  payment('filho-a', id, 20261112);
  payment('filho-b', id, 20261113);
  db.prepare('UPDATE transactions SET isParent = 1 WHERE id = ?').run('pai-sem-fk');
  db.prepare('UPDATE transactions SET isChild = 1, parent_id = ? WHERE id IN (?, ?)')
    .run('pai-sem-fk', 'filho-a', 'filho-b');
  const page = fetchSchedulesPage(db, new Date(2026, 10, 12, 12));
  assert.equal(statusOf(page, id, '2026-11-12'), 'paid');
  assert.equal(statusOf(page, id, '2026-11-13'), 'upcoming');
});

test('o filho com FK para outro agendamento não reutiliza o pagamento do pai', () => {
  daily('agenda-pai', 20261112);
  daily('agenda-filho', 20261112);
  payment('pai-fk-distinta', 'agenda-pai', 20261112);
  payment('filho-fk-distinta', 'agenda-filho', 20261112);
  db.prepare('UPDATE transactions SET isParent = 1 WHERE id = ?').run('pai-fk-distinta');
  db.prepare('UPDATE transactions SET isChild = 1, parent_id = ? WHERE id = ?')
    .run('pai-fk-distinta', 'filho-fk-distinta');
  const page = fetchSchedulesPage(db, new Date(2026, 10, 12, 12));
  assert.equal(statusOf(page, 'agenda-pai', '2026-11-12'), 'paid');
  assert.equal(statusOf(page, 'agenda-filho', '2026-11-12'), 'today');
});
