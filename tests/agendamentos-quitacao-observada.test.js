'use strict';
// A quitação de um pagamento atrasado não pode depender de quando a leitura
// acontece: a primeira leitura que vê o salto do `next_date` atribui o pagamento
// ao vencimento anterior, e a seguinte tem que ver o mesmo. No split, pai e
// filho podem carregar a mesma FK do agendamento: o conjunto é UM lançamento,
// mesmo que as datas difiram, e não quita a ocorrência seguinte.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-quitacao-observada-'));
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
/**
 * @param {string} id @param {string} scheduleId @param {number} date
 * @param {{parent?: string, isParent?: boolean}} [options] `parent` marca o filho do split
 */
function payment(id, scheduleId, date, options = {}) {
  db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, isParent, isChild,
    parent_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
    .run(id, 'conta', 'cat', -10000, date, scheduleId,
      options.isParent ? 1 : 0, options.parent ? 1 : 0, options.parent ?? null);
}

weekly('atrasado', -10000, 20261101);
weekly('dividido', -10000, 20261101);
weekly('saltado', -10000, 20261101);
weekly('explicito', -10000, 20261101);
weekly('prazo', -10000, 20261101);

// Primeira leitura: o Actual+ observa o `next_date` de cada agendamento (01/11).
fetchSchedulesPage(undefined, new Date(2026, 10, 2, 12));

// Salto direto no Actual sem lançamento: 01/11 vira 08/11 sem pagamento nenhum.
setNext('saltado', 20261108);
// Quitação explícita do usuário na ocorrência de 01/11.
scheduleOccurrencesStore.record({ scheduleId: 'explicito', date: '2026-11-01', status: 'paga', source: 'manual' });
setNext('explicito', 20261108);
// Pagamento no prazo: FK na própria data de 01/11.
payment('prazo-01-11', 'prazo', 20261101);
setNext('prazo', 20261108);

// Pagamento atrasado de 03/11 quita a ocorrência de 01/11 e o Actual avança
// para 08/11, sem pular nada.
payment('atrasado-03-11', 'atrasado', 20261103);
setNext('atrasado', 20261108);

// Split: pai e filho carregam a FK do agendamento em datas diferentes. Só o pai
// conta; o filho não pode quitar a ocorrência seguinte de 08/11.
payment('dividido-pai', 'dividido', 20261103, { isParent: true });
payment('dividido-filho', 'dividido', 20261108, { parent: 'dividido-pai' });
setNext('dividido', 20261115);

const firstRead = fetchSchedulesPage(undefined, new Date(2026, 10, 10, 12));
const secondRead = fetchSchedulesPage(undefined, new Date(2026, 10, 10, 12));
/** @param {any} page @param {string} id */
const novemberOf = (page, id) => page.months.find(entry => entry.month === '2026-11')
  .occurrences.filter(occurrence => occurrence.id === id);
/** @param {any} page @param {string} id @param {string} date */
const statusOf = (page, id, date) => novemberOf(page, id)
  .find(occurrence => occurrence.date === date)?.status;
/** @param {any} page @param {string} id */
const itemOf = (page, id) => page.items.find(item => item.id === id);
/** @param {any} page @param {string} id */
const paidCount = (page, id) => novemberOf(page, id)
  .filter(occurrence => occurrence.status === 'paid').length;
/** @param {any} page */
const novemberPaid = page => page.months.find(entry => entry.month === '2026-11').paid;

test('pagamento atrasado fica pago nas duas leituras consecutivas', () => {
  for (const [name, page] of [['primeira', firstRead], ['segunda', secondRead]]) {
    assert.equal(statusOf(page, 'atrasado', '2026-11-01'), 'paid', name);
    assert.equal(novemberOf(page, 'atrasado').filter(occurrence => occurrence.status === 'paid').length, 1, name);
  }
});

test('o pagamento atrasado não volta a quitar a ocorrência seguinte', () => {
  assert.equal(statusOf(secondRead, 'atrasado', '2026-11-08'), 'overdue');
  assert.deepEqual(itemOf(secondRead, 'atrasado').divergences, []);
  assert.equal(itemOf(secondRead, 'atrasado').next.dueDate, '2026-11-08');
});

test('split com FK no pai e no filho conta uma vez e deixa 08/11 pendente', () => {
  for (const [name, page] of [['primeira', firstRead], ['segunda', secondRead]]) {
    assert.equal(statusOf(page, 'dividido', '2026-11-01'), 'paid', name);
    assert.equal(statusOf(page, 'dividido', '2026-11-08'), 'overdue', name);
    assert.equal(novemberOf(page, 'dividido').filter(occurrence => occurrence.status === 'paid').length, 1, name);
    assert.equal(itemOf(page, 'dividido').detail.payments.length, 1, name);
  }
});

test('salto sem lançamento não conta a âncora como paga em nenhuma leitura', () => {
  for (const [name, page] of [['primeira', firstRead], ['segunda', secondRead]]) {
    assert.equal(statusOf(page, 'saltado', '2026-11-01'), undefined, name);
    assert.equal(paidCount(page, 'saltado'), 0, name);
    assert.deepEqual(itemOf(page, 'saltado').detail.payments, [], name);
    assert.deepEqual(itemOf(page, 'saltado').divergences, [], name);
  }
  // Recarga: os totais pagos das duas leituras são idênticos e a ocorrência
  // saltada não entrou como quitação em nenhuma delas.
  assert.equal(novemberPaid(firstRead), novemberPaid(secondRead));
  assert.equal(paidCount(firstRead, 'saltado'), 0);
  assert.equal(paidCount(secondRead, 'saltado'), 0);
});

test('registro manual resolve a divergência sem somar pagamento sem FK', () => {
  for (const [name, page] of [['primeira', firstRead], ['segunda', secondRead]]) {
    assert.notEqual(statusOf(page, 'explicito', '2026-11-01'), 'paid', name);
    assert.equal(paidCount(page, 'explicito'), 0, name);
    assert.deepEqual(itemOf(page, 'explicito').divergences, [], name);
  }
});

test('pagamento no prazo com FK na data da âncora conta como pago', () => {
  for (const [name, page] of [['primeira', firstRead], ['segunda', secondRead]]) {
    assert.equal(statusOf(page, 'prazo', '2026-11-01'), 'paid', name);
    assert.equal(paidCount(page, 'prazo'), 1, name);
    assert.equal(itemOf(page, 'prazo').detail.payments.length, 1, name);
  }
});

test('sem histórico anterior ao primeiro vencimento, a leitura observa o atraso e preserva a quitação', () => {
  weekly('primeiro-vencimento', -10000, 20261004);
  fetchSchedulesPage(db, new Date(2026, 9, 4, 12));
  payment('primeiro-atrasado', 'primeiro-vencimento', 20261006);
  setNext('primeiro-vencimento', 20261011);
  const read = () => fetchSchedulesPage(db, new Date(2026, 9, 11, 12));
  const pages = [read(), read()];
  for (const page of pages) {
    const rows = page.months[0].occurrences.filter(row => row.id === 'primeiro-vencimento');
    assert.deepEqual(rows.filter(row => row.status === 'paid').map(row => row.date), ['2026-10-04']);
  }
  assert.deepEqual(pages[0], pages[1]);
});

test('pulo direto no Actual em 01/11 deixa o pagamento de 07/11 para 08/11', () => {
  const id = 'pulo-direto-antecipado';
  weekly(id, -10000, 20261101);
  fetchSchedulesPage(db, new Date(2026, 10, 1, 12));
  setNext(id, 20261108);
  payment('antecipado-07-11', id, 20261107);
  const read = () => fetchSchedulesPage(db, new Date(2026, 10, 8, 12));
  for (const page of [read(), read()]) {
    assert.deepEqual(novemberOf(page, id).filter(row => row.status === 'paid').map(row => row.date),
      ['2026-11-08']);
  }
});

test('pagamento atrasado quita 08/11 sem leitura intermediária do next_date', () => {
  const id = 'atraso-ocorrencia-intermediaria';
  weekly(id, -10000, 20261101);
  fetchSchedulesPage(db, new Date(2026, 10, 1, 12));

  payment(`${id}-01`, id, 20261101);
  setNext(id, 20261108);
  payment(`${id}-10`, id, 20261110);
  setNext(id, 20261115);
  const read = day => fetchSchedulesPage(db, new Date(2026, 10, day, 12));
  const before = read(12);
  assert.equal(statusOf(before, id, '2026-11-08'), 'paid');
  assert.deepEqual(itemOf(before, id).divergences, []);
  assert.equal(itemOf(before, id).next.dueDate, '2026-11-15');

  payment(`${id}-15`, id, 20261115);
  setNext(id, 20261122);
  for (const page of [read(16), read(16)]) {
    assert.deepEqual(novemberOf(page, id).filter(row => row.status === 'paid').map(row => row.date),
      ['2026-11-01', '2026-11-08', '2026-11-15']);
    assert.deepEqual(itemOf(page, id).divergences, []);
  }
});

test('pagamento de 17/11 continua quitando 15/11 após o avanço para 22/11', () => {
  for (const anchorPaid of [false, true]) {
    const id = `atraso-com-lacuna-${anchorPaid}`;
    weekly(id, -10000, 20261101);
    if (anchorPaid) payment(`${id}-01`, id, 20261101);
    fetchSchedulesPage(db, new Date(2026, 10, 1, 12));
    setNext(id, 20261115);
    payment(`${id}-17`, id, 20261117);
    const read = () => fetchSchedulesPage(db, new Date(2026, 10, 18, 12));
    const expected = anchorPaid ? ['2026-11-01', '2026-11-15'] : ['2026-11-15'];
    const paidDates = page => novemberOf(page, id).filter(row => row.status === 'paid').map(row => row.date);
    const before = read();
    assert.equal(statusOf(before, id, '2026-11-08'), 'overdue');
    assert.deepEqual(paidDates(before), expected);
    setNext(id, 20261122);
    for (const page of [read(), read()]) {
      assert.equal(statusOf(page, id, '2026-11-08'), 'overdue');
      assert.deepEqual(paidDates(page), expected);
    }
    assert.equal(scheduleOccurrencesStore.read().schedules[id].occurrences['2026-11-15']?.transactionId,
      `${id}-17`);
  }

  const id = 'sem-leitura-intermediaria';
  weekly(id, -10000, 20261101);
  fetchSchedulesPage(db, new Date(2026, 10, 1, 12));
  payment('sem-leitura-17-11', id, 20261117);
  setNext(id, 20261122);
  const page = fetchSchedulesPage(db, new Date(2026, 10, 22, 12));
  assert.equal(statusOf(page, id, '2026-11-01'), undefined);
  assert.equal(statusOf(page, id, '2026-11-08'), 'overdue');
  assert.equal(statusOf(page, id, '2026-11-15'), 'overdue');
});
