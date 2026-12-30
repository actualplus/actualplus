// @ts-check
'use strict';
// Receita que só apareceu em alguns meses não é renda mensal: fora de
// `categorias.receitaRecorrente`, o histórico só estima com 9 meses desde o
// primeiro lançamento e valor em 80% deles.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { fetchBudgetForecastData, shapeForecastForWeb } = require('../actual/forecast.js');
const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');

const NOW = new Date(2026, 11, 15);
const HIST = [202512, 202601, 202602, 202603, 202604, 202605,
  202606, 202607, 202608, 202609, 202610, 202611];
const NEXT = 202701;

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT,
      description TEXT, schedule TEXT, notes TEXT,
      starting_balance_flag INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT, parent_id TEXT
    );
    CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE TABLE v_schedules (
      id TEXT, name TEXT, _date TEXT, _amount INTEGER, next_date INTEGER, _actions TEXT,
      _payee TEXT, _account TEXT DEFAULT 'a1', tombstone INTEGER DEFAULT 0,
      completed INTEGER DEFAULT 0, posts_transaction INTEGER DEFAULT 0, _conditions TEXT
    );
    INSERT INTO category_groups (id, name, is_income, sort_order) VALUES
      ('g-inc', 'Receita', 1, 0), ('g-casa', 'Casa', 0, 1), ('g-inv', 'Investimentos', 0, 2);
    INSERT INTO categories (id, name, cat_group) VALUES
      ('c-sal', 'Salário', 'g-inc'), ('c-avulsa', 'Diárias', 'g-inc'),
      ('c-des', 'Mercado', 'g-casa'), ('c-apo', 'Aporte', 'g-inv');
    INSERT INTO accounts (id, name) VALUES ('a1', 'Corrente');
  `);
  return db;
}

/** Um lançamento por mês de `meses`, alinhados ao fim do histórico (Nov/26). */
function lancar(db, category, valores) {
  const meses = HIST.slice(-valores.length);
  const insert = db.prepare(
    'INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)');
  valores.forEach((valor, i) => {
    if (valor !== 0) insert.run(`${category}-${meses[i]}`, valor, meses[i] * 100 + 5, category, 'a1');
  });
}

/** Lê a Projeção viva com a configuração de categorias do teste. */
function projetar(t, db, { recorrentes = /** @type {any[]} */ ([{ id: 'c-sal', tipo: 'categoria', rotulo: 'x' }]) } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const anterior = { ...config.actualBudget };
  Object.assign(config.actualBudget, {
    recurringIncomeCategories: recorrentes, investmentCategoryName: 'Aporte',
  });
  t.after(() => { Object.assign(config.actualBudget, anterior); db.close(); });
  return fetchBudgetForecastData({ horizonMonths: 13, nMonths: 12 }, db);
}

const serie = (data, id) => data.fcMonths.map(mo => data.catData[id].fc[mo]);
const tudo = valor => Array(13).fill(valor);
const TRES_DE_CINCO = [160000, 260000, 350000, 0, 0];

test('3 de 5 meses: receita avulsa não vira renda mensal', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', TRES_DE_CINCO);
  assert.deepEqual(serie(projetar(t, db), 'c-avulsa'), tudo(0));
});

test('valor único não projeta', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', [200000]);
  assert.deepEqual(serie(projetar(t, db), 'c-avulsa'), tudo(0));
});

test('9 meses com valor em 80% ou mais projetam a mediana', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', [100, 200, 300, 400, 500, 600, 700, 800, 0]);
  assert.equal(projetar(t, db).catData['c-avulsa'].fc[NEXT], 400);
});

test('9 meses com menos de 80% não projetam', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', [100, 200, 300, 400, 500, 600, 700, 0, 0]);
  assert.deepEqual(serie(projetar(t, db), 'c-avulsa'), tudo(0));
});

test('8 meses completos: só a receita recorrente projeta', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', Array(8).fill(500000));
  lancar(db, 'c-sal', Array(8).fill(500000));
  const data = projetar(t, db);
  assert.equal(data.catData['c-avulsa'].fc[NEXT], 0);
  assert.equal(data.catData['c-sal'].fc[NEXT], 500000);
});

test('recorrente configurada só por nome mantém o critério de 4 meses', t => {
  const db = makeDb();
  lancar(db, 'c-sal', Array(4).fill(500000));
  assert.equal(projetar(t, db, { recorrentes: ['Salário'] }).catData['c-sal'].fc[NEXT], 500000);
});

test('recorrente por ID: homônima não herda o critério da configurada', t => {
  const db = makeDb();
  db.exec("INSERT INTO categories (id, name, cat_group) VALUES ('c-homo', 'Salário', 'g-inc')");
  lancar(db, 'c-sal', Array(4).fill(500000));
  lancar(db, 'c-homo', Array(4).fill(500000));
  const data = projetar(t, db);
  assert.equal(data.catData['c-sal'].fc[NEXT], 500000);
  assert.equal(data.catData['c-homo'].fc[NEXT], 0);
});

test('recorrente configurada por grupo vale para as categorias do grupo', t => {
  const db = makeDb();
  lancar(db, 'c-sal', Array(4).fill(500000));
  const data = projetar(t, db, { recorrentes: [{ id: 'g-inc', tipo: 'grupo', rotulo: 'x' }] });
  assert.equal(data.catData['c-sal'].fc[NEXT], 500000);
});

test('receita avulsa agendada entra pelo valor agendado', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', TRES_DE_CINCO);
  db.prepare(`INSERT INTO v_schedules (id, name, _date, _amount, next_date, _actions)
    VALUES ('s1', 'Diária', '2027-01-20', 90000, 20270120, ?)`)
    .run(JSON.stringify([{ field: 'category', op: 'set', value: 'c-avulsa' }]));
  const { fc } = projetar(t, db).catData['c-avulsa'];
  assert.equal(fc[NEXT], 90000);
  assert.equal(fc[202702], 0);
});

test('receita avulsa só orçada entra pelo valor orçado', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', TRES_DE_CINCO);
  db.exec(`INSERT INTO reflect_budgets VALUES ('b', 'c-avulsa', ${NEXT}, 70000)`);
  const { fc } = projetar(t, db).catData['c-avulsa'];
  assert.equal(fc[NEXT], 70000);
  assert.equal(fc[202702], 0);
});

test('mês em andamento: o realizado conta e não há pendente estimado', t => {
  const db = makeDb();
  lancar(db, 'c-avulsa', TRES_DE_CINCO);
  db.exec(`INSERT INTO transactions (id, amount, date, category, acct)
    VALUES ('hoje', 45000, 20261210, 'c-avulsa', 'a1')`);
  const data = projetar(t, db);
  assert.equal(data.catData['c-avulsa'].curMoRealized, 45000);
  assert.equal(data.catData['c-avulsa'].curMoPending, 0);
  assert.equal(data.catData['c-avulsa'].fc[202612], 45000);
});

test('despesa e aportes mantêm o critério de 4 meses e 50%', t => {
  const db = makeDb();
  lancar(db, 'c-des', TRES_DE_CINCO.map(v => -v));
  lancar(db, 'c-apo', TRES_DE_CINCO.map(v => -v));
  const data = projetar(t, db);
  // Mês em curso: 17 dos 31 dias restantes.
  const esperado = [Math.round(160000 * 17 / 31), ...Array(12).fill(160000)];
  assert.deepEqual(serie(data, 'c-des'), esperado);
  assert.deepEqual(serie(data, 'c-apo'), esperado);
});

test('tela, previsao_saldo, comparação e e-mail publicam a mesma receita projetada', async t => {
  const db = makeDb();
  lancar(db, 'c-sal', Array(12).fill(500000));
  lancar(db, 'c-avulsa', TRES_DE_CINCO);
  const data = projetar(t, db);
  const payload = shapeForecastForWeb(data, { fixos: [], guilt: [] });
  const sources = /** @type {any} */ ({
    ...fakeSources(), today: () => '2026-12-15', forecast: async () => payload,
  });
  const janeiro = payload.months.find(month => month.ym === NEXT);
  assert.equal(janeiro?.receita, 500000);

  const previsao = await runTool(sources, 'previsao_saldo', {});
  const linha = previsao.decomposicao.projetado.meses.find(m => m.mes === '2027-01');
  assert.equal(linha.receita, 5000);

  const comparacao = await runTool(sources, 'comparar_orcado_previsto_realizado',
    { de: '2027-01', ate: '2027-01' });
  assert.equal(comparacao.rows[0].previsto.receita, 5000);

  const { text } = /** @type {any} */ (buildBudgetForecastDocument(data));
  const receitaDeJaneiro = text.split('\n').find(line => /Jan\/27/.test(line)) || '';
  assert.match(receitaDeJaneiro, /5\.000/);
  assert.doesNotMatch(text, /6\.600/);
});
