'use strict';
// Atribuição um-para-um dos pagamentos no intervalo inteiro (exatos, tolerância,
// split, leitura posterior) e término nominal da recorrência: só uma ocorrência
// real da regra desloca a data final. Banco sintético no schema real do Actual.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-atribuicao-unica-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const { _recurrenceLastDateInt } = require('../actual/cash-events.js');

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
/** Split: pai e filho carregam a mesma FK. */
function split(id, scheduleId, date) {
  db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, isParent, isChild,
    parent_id, sort_order) VALUES (?, ?, NULL, ?, ?, ?, 1, 0, NULL, 0)`)
    .run(id, 'conta', -10000, date, scheduleId);
  db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, isParent, isChild,
    parent_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, 0)`)
    .run(`${id}-filho`, 'conta', 'cat', -10000, date, scheduleId, id);
}

const READ_DAY = new Date(2026, 10, 13, 12);
const statusesOf = (page, id) => new Map(page.months.find(entry => entry.month === '2026-11')
  .occurrences.filter(occurrence => occurrence.id === id)
  .map(occurrence => [occurrence.date, occurrence.status]));
const paidDates = (page, id) => [...statusesOf(page, id)].filter(([, status]) => status === 'paid')
  .map(([date]) => date);

daily('tolerancia', 20261112);
daily('split', 20261112);
daily('sem-transacao', 20261112);
daily('atrasado', 20261112);
fetchSchedulesPage(undefined, new Date(2026, 10, 12, 12));

payment('tol-11', 'tolerancia', 20261111);
payment('tol-12', 'tolerancia', 20261112);
setNext('tolerancia', 20261113);

payment('split-11', 'split', 20261111);
split('split-12', 'split', 20261112);
setNext('split', 20261113);

setNext('sem-transacao', 20261113);

payment('atr-14', 'atrasado', 20261114);
setNext('atrasado', 20261115);

const reads = [fetchSchedulesPage(undefined, new Date(2026, 10, 15, 12)),
  fetchSchedulesPage(undefined, new Date(2026, 10, 15, 12))];
const earlyReads = [fetchSchedulesPage(undefined, READ_DAY), fetchSchedulesPage(undefined, READ_DAY)];

test('pagamentos de 11 e 12/11 não quitam também 13/11 pela tolerância', () => {
  for (const page of earlyReads) {
    assert.deepEqual(paidDates(page, 'tolerancia').filter(date => date <= '2026-11-13'),
      ['2026-11-11', '2026-11-12']);
  }
});

test('split (pai e filho) conta uma vez e não quita a ocorrência seguinte', () => {
  for (const page of earlyReads) {
    assert.deepEqual(paidDates(page, 'split').filter(date => date <= '2026-11-13'),
      ['2026-11-11', '2026-11-12']);
  }
});

test('sem transação nenhuma ocorrência fica paga', () => {
  for (const page of earlyReads) assert.deepEqual(paidDates(page, 'sem-transacao'), []);
});

test('pagamento atrasado quita uma ocorrência só, estável na recarga', () => {
  assert.deepEqual(reads.map(page => paidDates(page, 'atrasado')),
    [paidDates(reads[0], 'atrasado'), paidDates(reads[0], 'atrasado')]);
  assert.ok(paidDates(reads[0], 'atrasado').length <= 1, paidDates(reads[0], 'atrasado').join());
});

test('invariante: pagas nunca excedem os lançamentos vinculados', () => {
  const linked = { tolerancia: 2, split: 2, 'sem-transacao': 0, atrasado: 1 };
  for (const page of [...reads, ...earlyReads]) {
    for (const [id, count] of Object.entries(linked)) {
      assert.ok(paidDates(page, id).length <= count, `${id}: ${paidDates(page, id).join()}`);
    }
  }
});

const monthly = (day, endDate, extra = {}) => ({ frequency: 'monthly', interval: 1,
  start: `2026-01-${String(day).padStart(2, '0')}`, patterns: [], endMode: 'on_date', endDate,
  skipWeekend: true, weekendSolveMode: 'after', ...extra });

test('término em 31/10 sem vencimento nessa data não é deslocado para 02/11', () => {
  assert.equal(_recurrenceLastDateInt(monthly(15, '2026-10-31')), 20261031);
  assert.equal(_recurrenceLastDateInt(monthly(17, '2026-10-20')), 20261020);
});

test('vencimento efetivo em 31/10 (sábado) segue para 02/11', () => {
  assert.equal(_recurrenceLastDateInt(monthly(31, '2026-10-31')), 20261102);
});

test('ocorrência real no término nominal é deslocada pelo modo do fim de semana', () => {
  assert.equal(_recurrenceLastDateInt(monthly(17, '2026-10-17')), 20261019);
  assert.equal(_recurrenceLastDateInt(monthly(31, '2026-10-31', { weekendSolveMode: 'before' })), 20261030);
  assert.equal(_recurrenceLastDateInt(monthly(15, '2026-10-15')), 20261015);
});
