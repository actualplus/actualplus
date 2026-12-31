'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { readOutliers, detectOutliers } = require('../actual/fora-do-padrao.js');

const NOW = new Date('2026-09-14T12:00:00');
// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: NOW });

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT, category TEXT,
      description TEXT, notes TEXT, imported_description TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, transferred_id TEXT);
    INSERT INTO accounts VALUES ('brl', 'Conta C', 0, 0), ('usd', 'Conta em Dólar (USD)', 0, 0), ('off', 'Reserva', 1, 0);
    INSERT INTO category_groups (id, name, is_income) VALUES ('food', '🍽️ Alimentação', 0), ('home', '🏠 Moradia', 0),
      ('inc', '💰 Receitas', 1), ('x', '🔄 Xfers', 0);
    INSERT INTO categories (id, name, cat_group) VALUES ('market', '🛒 Mercado', 'food'), ('rent', '🏘️ Aluguel', 'home'),
      ('pharma', '💊 Farmácia', 'food'), ('salary', 'Salário', 'inc'), ('xfer', 'Transferência', 'x');
  `);
  const insert = db.prepare(`INSERT INTO transactions VALUES (@id, @date, @amount, @acct, @category, @description,
    @notes, @imported_description, @tombstone, @isParent, @transferred_id)`);
  let seq = 0;
  const add = row => insert.run({ id: `t${++seq}`, date: 20260910, amount: -5000, acct: 'brl', category: 'market',
    description: null, notes: null, imported_description: 'SUPERMERCADO', tombstone: 0, isParent: 0,
    transferred_id: null, ...row });
  /** Seis compras de R$ 100 no histórico (antes de 16/08/2026, início da janela de 30 dias). */
  const history = (category = 'market', amount = -10000, count = 6) => {
    for (let i = 0; i < count; i++) add({ category, amount, date: 20260801 - i * 100 });
  };
  return { db, add, history, ab: { fixedCategories: ['🏠 Moradia'], guiltFreeCategories: [] } };
}

const ids = result => result.items.map(item => item.description);

test('régua: mais de 4× a mediana e pelo menos R$ 300, com seis lançamentos de histórico', t => {
  const { db, add, history, ab } = fixture(t);
  history();
  add({ amount: -40000, imported_description: 'exatamente 4×' });
  add({ amount: -40001, imported_description: 'acima de 4×' });
  const result = readOutliers(db, NOW, { ab });
  assert.deepEqual(ids(result), ['acima de 4×']);
  assert.equal(result.items[0].median, 10000);
  assert.ok(Math.abs(result.items[0].ratio - 4.0001) < 1e-9);
});

test('piso de R$ 300 vale mesmo quando a razão é enorme', t => {
  const { db, add, history, ab } = fixture(t);
  history('market', -1000);
  add({ amount: -29999, imported_description: 'abaixo do piso' });
  add({ amount: -30000, imported_description: 'no piso' });
  assert.deepEqual(ids(readOutliers(db, NOW, { ab })), ['no piso']);
});

test('menos de seis lançamentos no histórico não tem normal', t => {
  const { db, add, history, ab } = fixture(t);
  history('pharma', -10000, 5);
  add({ category: 'pharma', amount: -90000, imported_description: 'farmácia sem histórico' });
  assert.deepEqual(readOutliers(db, NOW, { ab }).items, []);
});

test('mediana, não média: uma compra grande no histórico não esconde a próxima', t => {
  const { db, add, history, ab } = fixture(t);
  history();
  add({ amount: -500000, date: 20260701 });
  add({ amount: -60000, imported_description: 'segunda grande' });
  assert.deepEqual(ids(readOutliers(db, NOW, { ab })), ['segunda grande'],
    'a média do histórico seria R$ 800 e esconderia os R$ 600');
});

test('categoria fixa fica fora, pelo nome do grupo ou da categoria', t => {
  const { db, add, history } = fixture(t);
  history('rent', -200000);
  add({ category: 'rent', amount: -980000, imported_description: 'parcela da Caixa' });
  assert.deepEqual(readOutliers(db, NOW, { ab: { fixedCategories: ['🏠 Moradia'] } }).items, []);
  assert.deepEqual(readOutliers(db, NOW, { ab: { fixedCategories: ['🏘️ Aluguel'] } }).items, []);
  const unconfigured = readOutliers(db, NOW, { ab: { fixedCategories: [] } });
  assert.deepEqual(ids(unconfigured), ['parcela da Caixa']);
  assert.equal(unconfigured.fixedConfigured, false);
});

test('perímetro: sem transferência, pai de split, apagada, USD, fora do orçamento, receita nem Xfers', t => {
  const { db, add, history, ab } = fixture(t);
  history();
  history('xfer', -10000);
  history('salary', -10000);
  for (const props of [{ transferred_id: 'x' }, { isParent: 1 }, { tombstone: 1 }, { acct: 'usd' },
    { acct: 'off' }, { amount: 90000 }, { category: 'xfer' }, { category: 'salary' }]) {
    add({ amount: -90000, ...props });
  }
  add({ amount: -90000, imported_description: 'válida' });
  assert.deepEqual(ids(readOutliers(db, NOW, { ab })), ['válida']);
});

test('card cobre 30 dias até hoje; o 31º dia é histórico; alerta do dia usa a MESMA mediana', t => {
  const { db, add, history, ab } = fixture(t);
  history();
  // Compras comuns DENTRO da janela: se entrassem no histórico do alerta, a
  // mediana subiria para R$ 250 e os R$ 800 de hoje (3,2×) deixariam de ser
  // marcados no alerta enquanto o card os marca.
  for (let day = 20; day < 28; day++) add({ date: 20260800 + day, amount: -25000 });
  add({ date: 20260816, amount: -80000, imported_description: 'primeiro dia da janela' });
  add({ date: 20260815, amount: -80000, imported_description: 'dia 31 (histórico)' });
  add({ date: 20260914, amount: -80000, imported_description: 'hoje' });
  add({ date: 20260915, amount: -80000, imported_description: 'amanhã' });
  const card = readOutliers(db, NOW, { ab });
  assert.deepEqual(ids(card).sort(), ['hoje', 'primeiro dia da janela']);
  assert.equal(card.windowStart, '2026-08-16');
  const alert = readOutliers(db, NOW, { days: 1, ab });
  assert.deepEqual(ids(alert), ['hoje']);
  assert.equal(alert.items[0].median, card.items.find(item => item.description === 'hoje').median);
});

test('ordem: maior excesso sobre a mediana primeiro', () => {
  const history = new Map([['a', [100, 100, 100, 100, 100, 100].map(v => v * 100)],
    ['b', [1000, 1000, 1000, 1000, 1000, 1000].map(v => v * 100)]]);
  const row = (id, categoryId, amount) => ({ id, date: '2026-09-10', amount, categoryId, category: categoryId,
    group: 'g', description: id, account: 'Banco' });
  const found = detectOutliers([row('pequena', 'a', 50000), row('grande', 'b', 500000)], history);
  assert.deepEqual(found.map(item => item.id), ['grande', 'pequena']);
});

test('view do card: cinco no topo, resto recolhido, múltiplo com mediana e aviso sem fixos', () => {
  const { buildOutliersView } = require('../web/insights-model.js');
  const { buildOutliersFixture } = require('../tools/screenshots/outliers-fixture.js');
  const view = buildOutliersView(buildOutliersFixture(new Date('2026-06-12T14:00:00')));
  assert.equal(view.countLabel, '6 compras');
  assert.equal(view.windowLabel, '14/05 a 12/06');
  assert.equal(view.top.length, 5);
  assert.equal(view.rest.length, 1);
  assert.match(view.top[0].tags[0].text, /^55,2× o seu gasto típico em \S/);
  assert.match(view.top[0].tags[0].tooltip, /mediana dos lançamentos da categoria.*R\$.145,00$/);
  assert.equal(view.top[0].detail, '🎁 Aniversário / Presentes · Conta Corrente A');
  assert.equal(view.fixedNote, null);

  const empty = buildOutliersView({ asOf: '2026-09-14', windowStart: '2026-08-16', items: [], fixedConfigured: false });
  assert.equal(empty.empty, true);
  assert.match(empty.fixedNote, /Sem categorias fixas configuradas/);
});

test('detectOutliers: várias candidatas da mesma categoria dão o mesmo resultado, com uma mediana por categoria', () => {
  const history = new Map([
    ['market', [10000, 10000, 10000, 10000, 10000, 10000]],
    ['pharma', [2000, 2000, 2000, 2000, 2000, 90000]],
  ]);
  const row = (id, categoryId, amount) => ({ id, date: '2026-09-10', amount, categoryId,
    category: categoryId, group: 'g', description: id, account: 'a' });
  const candidates = [row('a', 'market', 50000), row('b', 'market', 40000), row('c', 'market', 90000),
    row('d', 'pharma', 35000), row('e', 'pharma', 30000)];
  const original = Array.prototype.sort;
  let calls = 0;
  Array.prototype.sort = function (...args) { calls++; return original.apply(this, args); };
  let found;
  try { found = detectOutliers(candidates, history); } finally { Array.prototype.sort = original; }
  assert.deepEqual(found.map(item => item.id), ['c', 'a', 'd', 'e']);
  assert.deepEqual(found.map(item => item.median), [10000, 10000, 2000, 2000]);
  assert.ok(calls <= 3, `uma ordenação por categoria mais a final; houve ${calls}`);
});
