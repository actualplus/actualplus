'use strict';
// Invariantes do pareamento pagamento/ocorrência: regra de data exata não usa
// tolerância; ocorrência pulada não consome transação; pagamento atribuído não
// é reaproveitado. Matriz exata/flexível × pulo, antecipação, lacuna, split,
// transação independente, datas adjacentes, recarga e borda do mês.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-invariantes-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const { deriveOccurrences, scheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const db = new Database(dbPath);
db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, 0)')
  .run('conta', 'Conta Exemplo', 0, 0);
db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)').run('g', 'Casa', 0, 0);
db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, 0)')
  .run('cat', '🏠 Moradia', 'g', 0);
db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)').run('cat', 'cat');

/** @param {string} id @param {number} next @param {'is'|'isapprox'} op */
function daily(id, next, op) {
  db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)').run(
    `r_${id}`, null,
    JSON.stringify([
      { field: 'account', op: 'is', value: 'conta' },
      { field: 'amount', op: 'is', value: -10000 },
      { field: 'date', op, value: { frequency: 'daily', interval: 1,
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
const read = day => fetchSchedulesPage(undefined, new Date(2026, 10, day, 12));
/** @param {any} page @param {string} id @param {string} date */
function statusOf(page, id, date) {
  const status = page.months.flatMap(entry => entry.occurrences)
    .find(occurrence => occurrence.id === id && occurrence.date === date)?.status;
  return status === 'upcoming' || status === 'overdue' || status === 'today' ? 'pending' : status;
}

/** @type {Array<[string, 'is'|'isapprox', boolean]>} */
const CASES = [['exata', 'is', false], ['flexível', 'isapprox', true]];
for (const [label, op, flexible] of CASES) {
  test(`${label}: pagamento de 11/11 após o salto 12/11→13/11`, () => {
    const id = `salto-${op}`;
    daily(id, 20261112, op);
    read(12);
    payment(`${id}-p`, id, 20261111);
    setNext(id, 20261113);
    for (const name of ['primeira', 'recarga']) {
      const page = read(13);
      const status = statusOf(page, id, '2026-11-12');
      assert.notEqual(status, 'paid', `${name} ${label}: 11/11 tem vencimento próprio`);
      assert.equal(statusOf(page, id, '2026-11-11'), 'paid');
    }
    const persisted = scheduleOccurrencesStore.read().schedules[id]?.occurrences['2026-11-12'];
    assert.equal(persisted?.transactionId, undefined);
  });

  test(`${label}: ocorrência pulada não consome o pagamento antecipado da seguinte`, () => {
    const id = `pulo-${op}`;
    daily(id, 20261112, op);
    read(12);
    scheduleOccurrencesStore.record({ scheduleId: id, date: '2026-11-12', status: 'pulada', source: 'pular' });
    setNext(id, 20261113);
    payment(`${id}-p`, id, 20261112);
    for (const name of ['primeira', 'recarga']) {
      const page = read(12);
      assert.equal(statusOf(page, id, '2026-11-12'), 'skipped', name);
      assert.equal(statusOf(page, id, '2026-11-13'), flexible ? 'paid' : 'pending', `${name} ${label}`);
    }
  });

  test(`${label}: dois pagamentos independentes e split quitam uma ocorrência cada`, () => {
    const id = `indep-${op}`;
    daily(id, 20261112, op);
    read(12);
    payment(`${id}-a`, id, 20261112);
    payment(`${id}-b`, id, 20261112);
    setNext(id, 20261114);
    const page = read(14);
    assert.equal(statusOf(page, id, '2026-11-12'), 'paid');
    if (!flexible) assert.notEqual(statusOf(page, id, '2026-11-13'), 'paid');
  });
}

test('flexível: pulo em 12/11 e pagamento de 12/11 deixa 13/11 paga e 14/11 pendente', () => {
  const id = 'pulo-adjacente';
  daily(id, 20261112, 'isapprox');
  read(12);
  scheduleOccurrencesStore.record({ scheduleId: id, date: '2026-11-12', status: 'pulada', source: 'pular' });
  setNext(id, 20261113);
  payment(`${id}-p`, id, 20261112);
  const page = read(12);
  assert.equal(statusOf(page, id, '2026-11-13'), 'paid');
  assert.equal(statusOf(page, id, '2026-11-14'), 'pending');
});

const exactStart = dateInt => dateInt;

test('derivação: âncora de regra exata não aceita pagamento antecipado', () => {
  const derived = deriveOccurrences({
    dates: [20261112], nextDateInt: 20261113, observedNextDateInt: 20261112,
    linked: [{ id: 't', date: 20261111 }], matchStart: exactStart,
  });
  assert.equal(derived.covered.get(20261112)?.transactionId, undefined);
  assert.equal(derived.covered.has(20261112), false);
});

test('derivação: pagamentos independentes no mesmo dia cobrem duas ocorrências na regra flexível', () => {
  const derived = deriveOccurrences({
    dates: [20261112, 20261113], nextDateInt: 20261114, observedNextDateInt: 20261112,
    linked: [{ id: 'a', date: 20261112 }, { id: 'b', date: 20261112 }],
  });
  assert.deepEqual([derived.covered.get(20261112)?.transactionId, derived.covered.get(20261113)?.transactionId],
    ['a', 'b']);
});

test('derivação: âncora flexível aceita pagamento antecipado dentro de 2 dias', () => {
  const derived = deriveOccurrences({
    dates: [20261112], nextDateInt: 20261113, observedNextDateInt: 20261112,
    linked: [{ id: 't', date: 20261111 }],
  });
  assert.equal(derived.covered.get(20261112)?.transactionId, 't');
});

test('derivação: lacuna exata não usa pagamento adjacente para as ocorrências sem data própria', () => {
  const derived = deriveOccurrences({
    dates: [20261112, 20261113, 20261114], nextDateInt: 20261115, observedNextDateInt: 20261112,
    linked: [{ id: 't', date: 20261112 }, { id: 'u', date: 20261112 }], matchStart: exactStart,
  });
  assert.equal(derived.covered.get(20261112)?.transactionId, 't');
  assert.equal(derived.covered.has(20261113), false);
  assert.deepEqual(derived.inferred, [20261113, 20261114]);
});

test('derivação: borda do mês, 30/11 não reusa pagamento já atribuído em 01/12', () => {
  const derived = deriveOccurrences({
    dates: [20261130, 20261201], nextDateInt: 20261202, observedNextDateInt: 20261130,
    linked: [{ id: 't', date: 20261130 }],
  });
  assert.equal(derived.covered.get(20261130)?.transactionId, 't');
  assert.equal(derived.covered.has(20261201), false);
});

test('sem observação anterior, pagamento de novembro não quita de novo em dezembro', () => {
  const id = 'virada-sem-observacao';
  daily(id, 20261201, 'isapprox');
  payment('novembro-pago', id, 20261130);
  assert.equal(statusOf(read(30), id, '2026-11-30'), 'paid');
  for (const name of ['primeira', 'recarga']) {
    const page = fetchSchedulesPage(db, new Date(2026, 11, 1, 12));
    assert.equal(statusOf(page, id, '2026-12-01'), 'pending', name);
  }
});
