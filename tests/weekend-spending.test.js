'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { readWeekendSpending, weekendWindow } = require('../actual/weekend-spending.js');
const { buildWeekendView, weekendAxisParts } = require('../web/insights-model.js');
const { buildWeekendFixture } = require('../tools/screenshots/weekend-fixture.js');

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT DEFAULT 'brl', category TEXT DEFAULT 'fun',
      description TEXT, notes TEXT, imported_description TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, transferred_id TEXT);
    INSERT INTO accounts (id, name, offbudget) VALUES ('brl', 'Banco', 0), ('usd', 'Wise USD', 0), ('off', 'Investimentos', 1);
    INSERT INTO category_groups (id, name) VALUES ('leisure', 'Lazer'), ('mixed', 'Pessoal'), ('xfers', 'Xfers');
    INSERT INTO categories (id, name, cat_group) VALUES ('fun', 'Passeios', 'leisure'), ('fixed', 'Seguro', 'leisure'), ('shopping', 'Compras', 'mixed'), ('other', 'Outros', 'mixed'), ('xfer', 'Transferência', 'xfers');
    INSERT INTO payees VALUES ('payee', 'Comerciante');
  `);
  const insert = db.prepare(`INSERT INTO transactions (id, date, amount, acct, category, description, notes, imported_description, tombstone, isParent, transferred_id)
    VALUES (@id, @date, @amount, @acct, @category, @description, @notes, @imported_description, @tombstone, @isParent, @transferred_id)`);
  const add = row => insert.run({ date: 20260904, amount: -10000, acct: 'brl', category: 'fun', description: null, notes: null,
    imported_description: null, tombstone: 0, isParent: 0, transferred_id: null, ...row });
  const config = { fixedCategories: ['Seguro'], guiltFreeCategories: [{ id: 'leisure', tipo: 'grupo', rotulo: 'Nome antigo' }, 'Compras', 'Xfers'] };
  return { db, add, config };
}

test('janela fecha só na segunda e não inventa período em dias úteis', () => {
  for (const [date, length, last, partial] of [
    ['2026-09-10', 8, '2026-09-04', null],
    ['2026-09-11', 9, '2026-09-11', '2026-09-11'],
    ['2026-09-12', 9, '2026-09-11', '2026-09-11'],
    ['2026-09-13', 9, '2026-09-11', '2026-09-11'],
    ['2026-09-14', 8, '2026-09-11', null],
  ]) {
    const window = weekendWindow(new Date(date + 'T12:00:00'));
    assert.equal(window.starts.length, length);
    assert.equal(window.starts.at(-1), last);
    assert.equal(window.currentStart, partial);
    assert.ok(Date.parse(window.nextRefreshAt) > Date.parse(date + 'T12:00:00'));
  }
});

test('uma mesma despesa aparece uma vez na barra, no dia, na categoria e nas transações', t => {
  const { db, add, config } = fixture(t);
  add({ id: 'friday', amount: -8001, description: 'payee' });
  add({ id: 'saturday', date: 20260905, amount: -19000, category: 'shopping', notes: 'Nota' });
  add({ id: 'sunday', date: 20260906, amount: -9000, imported_description: 'Importado' });
  add({ id: 'current', date: 20260911, amount: -99999 });
  add({ id: 'future', date: 20260912, amount: -99999 });
  for (const [id, props] of Object.entries({
    monday: { date: 20260907 }, thursday: { date: 20260910 },
    parent: { isParent: 1 }, deleted: { tombstone: 1 }, transfer: { transferred_id: 'other' },
    technical: { category: 'xfer' }, fixed: { category: 'fixed' }, other: { category: 'other' },
    usd: { acct: 'usd' }, offbudget: { acct: 'off' }, refund: { amount: 9000 },
  })) add({ id, ...props });
  const result = readWeekendSpending(db, new Date('2026-09-11T14:00:00'), config);
  const weekend = result.weekends.at(-2);
  assert.equal(weekend.total, 36001);
  assert.equal(weekend.days.reduce((sum, d) => sum + d.total, 0), weekend.total);
  assert.equal(weekend.categories.reduce((sum, c) => sum + c.total, 0), weekend.total);
  assert.equal(weekend.transactions.reduce((sum, tr) => sum + tr.amount, 0), weekend.total);
  assert.deepEqual(weekend.transactions.map(tr => tr.description), ['Comerciante', 'Nota', 'Importado']);
  assert.equal(result.average, 4500);
  assert.equal(result.weekends.at(-1).total, 99999);
  assert.equal(result.weekends[0].total, 0);
});

test('renome de grupo preserva classificação; referência ausente não usa rótulo antigo', t => {
  const { db, add, config } = fixture(t);
  add({ id: 'one' });
  db.exec("UPDATE category_groups SET name = 'Diversão' WHERE id = 'leisure'");
  assert.equal(readWeekendSpending(db, new Date('2026-09-07T12:00:00'), config).weekends.at(-1).total, 10000);
  const result = readWeekendSpending(db, new Date('2026-09-07T12:00:00'), {
    guiltFreeCategories: [{ id: 'missing', tipo: 'grupo', rotulo: 'Diversão' }],
  });
  assert.equal(result.configured, false);
  assert.equal(result.categoryIssues.length, 1);
});

test('categorias ocultas/apagadas não viram gasto livre e ausência de configuração não afirma gastos', t => {
  const { db, add, config } = fixture(t);
  add({ id: 'hidden' });
  add({ id: 'deleted-category', category: 'shopping' });
  db.exec("UPDATE categories SET hidden = 1 WHERE id = 'fun'; UPDATE categories SET tombstone = 1 WHERE id = 'shopping'");
  assert.equal(readWeekendSpending(db, new Date('2026-09-07T12:00:00'), config).average, 0);
  const result = readWeekendSpending(db, new Date('2026-09-07T12:00:00'), {});
  assert.equal(result.configured, false);
  assert.equal(result.average, 0);
});

test('final de semana continua inteiro na virada de mês e ano', t => {
  const { db, add, config } = fixture(t);
  add({ id: 'july', date: 20260731 });
  add({ id: 'august', date: 20260802 });
  let result = readWeekendSpending(db, new Date('2026-08-03T12:00:00'), config);
  assert.equal(result.weekends.at(-1).total, 20000);
  assert.equal(result.weekends.at(-1).start, '2026-07-31');
  add({ id: 'dec', date: 20271231 });
  add({ id: 'jan', date: 20280102 });
  result = readWeekendSpending(db, new Date('2028-01-03T12:00:00'), config);
  assert.equal(result.weekends.at(-1).total, 20000);
  assert.equal(buildWeekendView(result).selected.label, '31/12/2027–02/01/2028');
});

test('modelo seleciona último completo e distingue dia futuro de gasto zero', () => {
  const fixture = buildWeekendFixture(new Date('2026-09-11T12:00:00'));
  const view = buildWeekendView(fixture);
  assert.equal(view.selected.start, '2026-09-04');
  assert.equal(view.averageReais, 370);
  assert.equal(view.weekends[2].label, '31/07–02/08');
  const current = buildWeekendView(fixture, '2026-09-11').selected;
  assert.deepEqual(current.days.map(d => d.pending), [false, true, true]);
  assert.equal(current.status, 'Em andamento');
  // A média é só dos completos — a frase não pode sugerir que o atual entra.
  assert.equal(view.subtitle,
    `média de ${fixture.completeCount} finais de semana completos (sexta a domingo)`);
  assert.doesNotMatch(view.subtitle, /atual/);
  assert.equal(buildWeekendView(fixture, 'missing').selected.start, '2026-09-04');
});

test('eixo estreito: dia da sexta sempre, mês na primeira barra e quando muda', () => {
  const weekends = [
    { start: '2027-12-17', end: '2027-12-19' },
    { start: '2027-12-24', end: '2027-12-26' },
    { start: '2027-12-31', end: '2028-01-02' },
    { start: '2028-01-07', end: '2028-01-09' },
  ];
  assert.deepEqual(weekendAxisParts(weekends), [['17', 'dez'], ['24'], ['31'], ['7', 'jan']],
    'a sexta de 31/12 ainda é dezembro; o mês troca na primeira sexta de janeiro');
  assert.deepEqual(weekendAxisParts([]), []);
  const view = buildWeekendView(buildWeekendFixture(new Date('2026-09-11T12:00:00')));
  assert.deepEqual(view.weekends.map(w => w.axisParts.join(' ')),
    ['17 jul', '24', '31', '7 ago', '14', '21', '28', '4 set', '11']);
});
