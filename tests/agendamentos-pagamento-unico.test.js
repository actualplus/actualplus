'use strict';
// Uma transação vinculada quita UMA ocorrência. O pagamento atrasado que o
// Actual usa para avançar o `next_date` não pode quitar de novo, pela data, a
// ocorrência seguinte que ele pulou: isso contava o mesmo pagamento duas vezes
// e apagava a divergência da ocorrência pulada.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-pagamento-unico-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const { scheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const db = new Database(dbPath);
db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, 0)')
  .run('conta', 'Conta Exemplo', 0, 0);
db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)').run('g', 'Casa', 0, 0);
db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, 0)')
  .run('cat', '🏠 Moradia', 'g', 0);
db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)').run('cat', 'cat');

/** @param {string} id @param {number} amount @param {number} next */
function weekly(id, amount, next) {
  db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)').run(
    `r_${id}`, null,
    JSON.stringify([
      { field: 'account', op: 'is', value: 'conta' },
      { field: 'amount', op: 'is', value: amount },
      { field: 'date', op: 'isapprox', value: { frequency: 'weekly', interval: 1,
        start: '2026-10-04', patterns: [], endMode: 'never' } },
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
/** @param {string} id @param {string} scheduleId @param {number} date @param {number} [amount] */
function payment(id, scheduleId, date, amount = -10000) {
  db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, isParent, isChild,
    parent_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, 0)`)
    .run(id, 'conta', 'cat', amount, date, scheduleId);
}

weekly('semanal', -10000, 20261101); // observado em 01/11, agora em 22/11
weekly('atrasado', -20000, 20261101); // pagamento atrasado verdadeiro: 03/11 quita 01/11
weekly('pulado', -30000, 20261101); // ocorrência de 08/11 pulada pelo usuário

// Primeira leitura: o Actual+ observa o `next_date` de cada agendamento (01/11).
const first = fetchSchedulesPage(undefined, new Date(2026, 10, 2, 12));
assert.equal(first.items.length, 3);

// O pagamento de 08/11 chega vinculado e o Actual salta de 01/11 para 22/11.
payment('semanal-08-11', 'semanal', 20261108);
setNext('semanal', 20261122);
// Pagamento atrasado de verdade: 03/11 quita a ocorrência de 01/11 e o Actual
// avança para a próxima (08/11), sem pular nada.
payment('atrasado-03-11', 'atrasado', 20261103, -20000);
setNext('atrasado', 20261108);
// No terceiro, o usuário pula a ocorrência de 08/11 e o pagamento de 08/11 quitou 01/11.
payment('pulado-08-11', 'pulado', 20261108, -30000);
scheduleOccurrencesStore.record({ scheduleId: 'pulado', date: '2026-11-08', status: 'pulada', source: 'pular' });
setNext('pulado', 20261115);

const page = fetchSchedulesPage(undefined, new Date(2026, 10, 20, 12));
const byId = id => page.items.find(item => item.id === id);
const november = page.months.find(entry => entry.month === '2026-11');
/** @param {string} id */
const occurrencesOf = id => november.occurrences.filter(occurrence => occurrence.id === id);

test('o pagamento de 08/11 quita somente o vencimento da data exata', () => {
  assert.deepEqual(occurrencesOf('semanal').map(occurrence => [occurrence.date, occurrence.status]), [
    ['2026-11-08', 'paid'],
    ['2026-11-15', 'overdue'],
    ['2026-11-22', 'upcoming'],
    ['2026-11-29', 'upcoming'],
  ]);
  // O pagamento conta uma vez, no vencimento de 08/11.
  const paid = occurrencesOf('semanal').filter(occurrence => occurrence.status === 'paid');
  assert.equal(paid.length, 1);
  assert.equal(paid.length * Math.abs(byId('semanal').amount), 10000);
  assert.equal(byId('semanal').detail.payments.length, 1);
});

test('o vencimento intermediário de 15/11 sem pagamento fica em divergência', () => {
  assert.deepEqual(byId('semanal').divergences.map(occurrence => [occurrence.dueDate, occurrence.status,
    occurrence.divergence]), [['2026-11-15', 'overdue', true]]);
  assert.equal(byId('semanal').next.dueDate, '2026-11-15');
  assert.equal(byId('semanal').next.divergence, true);
});

test('pagamento atrasado real continua quitando a ocorrência observada', () => {
  assert.deepEqual(occurrencesOf('atrasado').map(occurrence => [occurrence.date, occurrence.status]), [
    ['2026-11-01', 'paid'],
    ['2026-11-08', 'overdue'],
    ['2026-11-15', 'overdue'],
    ['2026-11-22', 'upcoming'],
    ['2026-11-29', 'upcoming'],
  ]);
  assert.deepEqual(byId('atrasado').divergences, []);
  assert.equal(byId('atrasado').next.dueDate, '2026-11-08');
  assert.equal(byId('atrasado').next.divergence, undefined);
});

test('ocorrência pulada continua pulada, fora de pago, pendente e total', () => {
  const skipped = occurrencesOf('pulado').find(occurrence => occurrence.date === '2026-11-08');
  assert.equal(skipped.status, 'skipped');
  assert.equal(occurrencesOf('pulado').filter(occurrence => occurrence.status === 'skipped').length, 1);
  assert.deepEqual(byId('pulado').divergences, []);
});
