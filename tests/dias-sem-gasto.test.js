'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { readSpendFreeDays, summarizeSpendDays } = require('../actual/dias-sem-gasto.js');
const dates = require('../lib/dates.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const LAST = '2026-09-13';
/** @param {string[]} days */
const spent = days => new Set(days);

test('contagens de 30 e 90 dias terminam ontem; sem gasto nenhum é tudo livre', () => {
  const all = summarizeSpendDays(spent([]), LAST);
  assert.deepEqual([all.last30, all.last90], [{ days: 30, free: 30 }, { days: 90, free: 90 }]);
  assert.deepEqual(all.longest, { days: 90, start: '2026-06-16', end: LAST });
  assert.equal(all.current, 90);
  assert.equal(all.lastSpend, null);
});

test('bordas da janela: 31º e 91º dia não contam', () => {
  const edge = summarizeSpendDays(spent(['2026-08-14', '2026-08-15', '2026-06-15', '2026-06-16']), LAST);
  assert.equal(edge.last30.free, 29, '15/08 é o 30º dia; 14/08 fica fora');
  assert.equal(edge.last90.free, 87, '16/06 é o 90º dia; 15/06 fica fora');
});

test('maior sequência e sequência atual', () => {
  const result = summarizeSpendDays(spent([
    '2026-09-13', '2026-09-05', '2026-08-20', '2026-08-26',
  ]), LAST);
  assert.equal(result.current, 0, 'gasto ontem zera a sequência atual');
  assert.equal(result.lastSpend, '2026-09-13');
  const everyOther = [];
  for (let i = 0; i < 90; i += 2) everyOther.push(dates.addDays(LAST, -i));
  assert.deepEqual(summarizeSpendDays(spent(everyOther), LAST).longest.days, 1);
  const quiet = summarizeSpendDays(spent(['2026-09-10']), LAST);
  assert.equal(quiet.current, 3);
});

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, transferred_id TEXT);
    INSERT INTO accounts VALUES ('brl', 'Conta C', 0, 0), ('usd', 'Conta em Dólar (USD)', 0, 0), ('off', 'Reserva', 1, 0);
    INSERT INTO category_groups (id, name) VALUES ('fun', '🎮 Lazer'), ('home', '🏠 Moradia');
    INSERT INTO categories (id, name, cat_group) VALUES ('show', '🎭 Entretenimento', 'fun'), ('rent', '🏢 Condomínio', 'home');
  `);
  let seq = 0;
  const insert = db.prepare('INSERT INTO transactions VALUES (@id, @date, @amount, @acct, @category, @tombstone, @isParent, @transferred_id)');
  const add = row => insert.run({ id: `t${++seq}`, amount: -5000, acct: 'brl', category: 'show', tombstone: 0,
    isParent: 0, transferred_id: null, ...row });
  return { db, add, ab: { fixedCategories: ['🏠 Moradia'], guiltFreeCategories: ['🎮 Lazer'] } };
}

test('perímetro no banco: só saída de gasto livre, em reais, do orçamento; hoje não conta', t => {
  const { db, add, ab } = fixture(t);
  add({ date: 20260912 });
  for (const props of [{ category: 'rent' }, { acct: 'usd' }, { acct: 'off' }, { amount: 5000 },
    { tombstone: 1 }, { isParent: 1 }, { transferred_id: 'x' }]) add({ date: 20260911, ...props });
  add({ date: 20260914, amount: -99999 });
  const result = readSpendFreeDays(db, new Date('2026-09-14T15:00:00'), ab);
  assert.equal(result.configured, true);
  assert.equal(result.lastDay, LAST);
  assert.equal(result.lastSpend, '2026-09-12');
  assert.equal(result.current, 1);
  assert.equal(result.last30.free, 29);
});

test('sem categoria de gasto livre configurada: não afirma dias livres', t => {
  const { db } = fixture(t);
  const result = readSpendFreeDays(db, new Date('2026-09-14T15:00:00'), { fixedCategories: [], guiltFreeCategories: [] });
  assert.equal(result.configured, false);
});

test('view do card: 30 dias na manchete, sequências com período no tooltip, gasto de ontem dito com clareza', () => {
  const { buildSpendFreeView } = require('../web/insights-model.js');
  const { buildSpendFreeFixture } = require('../tools/screenshots/spend-free-fixture.js');
  const view = buildSpendFreeView(buildSpendFreeFixture(new Date('2026-06-12T14:00:00')));
  assert.equal(view.leadLabel, '8 de 30 dias', 'pausas nos dias 2, 3, 9–11, 17, 24 e 25');
  assert.equal(view.contextLabel, 'sem gasto livre até 11/06');
  assert.deepEqual(view.rows.map(row => [row.label, row.value]), [
    ['Últimos 90 dias', '20 de 90'], ['Maior sequência em 90 dias', '4 dias'], ['Dias seguidos sem gasto livre até ontem', '0 dias'],
  ]);
  assert.match(view.rows[1].tooltip, /^\d{2}\/\d{2} a \d{2}\/\d{2}$/);
  const one = buildSpendFreeView({ configured: true, lastDay: LAST, last30: { days: 30, free: 1 },
    last90: { days: 90, free: 1 }, longest: { days: 1, start: LAST, end: LAST }, current: 1, lastSpend: null });
  assert.equal(one.rows[2].value, '1 dia');
  assert.equal(one.rows[2].tooltip, '');
});
