// @ts-check
'use strict';

/**
 * Backtest do forecast. O valor deste módulo é ser um juiz honesto: se ele
 * medir errado, a decisão de podar estimador vira pior que chute — vira chute
 * com aparência de número. Os testes cobrem sobretudo o que enviesaria a nota.
 */
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { backtestForecast, _moAntes, _moStr, _mediana } = require('../actual/backtest.js');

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
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT,
      description TEXT, schedule TEXT,
      starting_balance_flag INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, transferred_id TEXT, parent_id TEXT
    );
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE TABLE v_schedules (
      name TEXT, _date TEXT, _amount INTEGER, next_date INTEGER, _actions TEXT, _payee TEXT,
      tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT
    );
  `);
  db.prepare(`INSERT INTO category_groups (id, name, is_income) VALUES (?, ?, ?)`).run('g', 'Casa', 0);
  db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`).run('c1', 'Aluguel', 'g');
  db.prepare(`INSERT INTO accounts (id, name) VALUES (?, ?)`).run('a1', 'Corrente');
  return db;
}

/** Lança `valor` (centavos, positivo = despesa) na categoria em cada mês. */
function lancar(db, catId, porMes) {
  const ins = db.prepare(`INSERT INTO transactions (id, amount, date, category, acct) VALUES (?, ?, ?, ?, ?)`);
  Object.entries(porMes).forEach(([ym, v]) =>
    ins.run(`t-${catId}-${ym}`, -v, Number(ym) * 100 + 10, catId, 'a1'));
}

/** 8 meses estáveis de R$ 1.000 em Aluguel, Jan–Ago/2026. */
function mesesEstaveis(db, valor = 100000) {
  const meses = {};
  for (let m = 1; m <= 8; m++) meses[202600 + m] = valor;
  lancar(db, 'c1', meses);
}

const NOW = new Date('2026-09-15T12:00:00-03:00');

test('_moAntes atravessa a virada de ano', () => {
  assert.equal(_moAntes(202601), 202512);
  assert.equal(_moAntes(202603), 202602);
});

test('_moStr formata o mês como endMonth espera', () => {
  assert.equal(_moStr(202603), '2026-03');
  assert.equal(_moStr(202612), '2026-12');
});

test('_mediana: ímpar, par e vazio', () => {
  assert.equal(_mediana([3, 1, 2]), 2);
  assert.equal(_mediana([1, 2, 3, 4]), 2.5);
  assert.equal(_mediana([]), 0);
});

test('histórico curto devolve ok:false com o motivo, não um número inventado', () => {
  const db = makeDb();
  try {
    lancar(db, 'c1', { 202601: 100000, 202602: 100000 });
    const r = backtestForecast({ now: NOW }, db);

    assert.equal(r.ok, false);
    assert.match(r.motivo, /histórico insuficiente/);
    assert.deepEqual(r.meses, []);
  } finally { db.close(); }
});

test('série perfeitamente estável é projetada sem erro', () => {
  const db = makeDb();
  try {
    mesesEstaveis(db);
    const r = backtestForecast({ meses: 3, now: NOW }, db);

    assert.equal(r.ok, true);
    assert.equal(r.erroTotalMediano, 0, 'mediana constante acerta em cheio');
    assert.equal(r.viesMediano, 0, 'e sem viés');
  } finally { db.close(); }
});

test('o mês corrente nunca vira alvo — está incompleto por definição', () => {
  const db = makeDb();
  try {
    mesesEstaveis(db);
    // Setembro é o mês corrente em NOW e tem só um lançamento parcial.
    lancar(db, 'c1', { 202609: 500 });
    const r = backtestForecast({ meses: 12, now: NOW }, db);

    assert.ok(r.meses.every(m => m.alvo < 202609),
      'usar o mês corrente faria todo estimador parecer que superestima');
  } finally { db.close(); }
});

test('a janela de histórico nunca excede o que a base cobre', () => {
  const db = makeDb();
  try {
    mesesEstaveis(db);
    const r = backtestForecast({ meses: 12, now: NOW }, db);

    // Base cobre Jan–Ago. O alvo mais antigo elegível tem 3 meses atrás dele.
    assert.ok(r.meses.length > 0);
    r.meses.forEach((m) => {
      const disponiveis = (m.alvo % 100) - 1; // meses de Jan até o anterior ao alvo
      assert.equal(m.histMeses, Math.min(12, disponiveis),
        'pedir 12 meses numa base curta injetaria meses vazios como gasto zero');
    });
  } finally { db.close(); }
});

test('erro é medido com sinal: subestimar aparece negativo', () => {
  const db = makeDb();
  try {
    // Estável em 1.000 e um salto para 3.000 no último mês fechado.
    mesesEstaveis(db);
    db.prepare(`UPDATE transactions SET amount = ? WHERE id = ?`).run(-300000, 't-c1-202608');
    const r = backtestForecast({ meses: 1, now: NOW }, db);

    const ago = r.meses.find(m => m.alvo === 202608);
    assert.ok(ago, 'agosto é o último mês fechado');
    assert.ok(ago.erroTotal < 0, 'projetou 1.000 e saiu 3.000 → subestimou');
    assert.equal(ago.projetado, 100000);
    assert.equal(ago.realizado, 300000);
  } finally { db.close(); }
});

test('cada mês reporta qual ramo do estimador produziu a projeção', () => {
  const db = makeDb();
  try {
    mesesEstaveis(db);
    const r = backtestForecast({ meses: 3, now: NOW }, db);

    assert.ok(r.ramos.length > 0, 'sem etiqueta de ramo não há como podar estimador');
    assert.ok(r.ramos.every(x => typeof x.fonte === 'string' && x.n > 0));
    assert.ok(r.ramos.some(x => x.fonte === 'mediana'), 'série estável é regime regular');
  } finally { db.close(); }
});

test('backtest Envelope separa funding de erro comportamental e não pontua orçado', () => {
  const db = makeDb();
  try {
    mesesEstaveis(db);
    const r = backtestForecast({ meses: 3, now: NOW, budgetMode: 'envelope' }, db);

    assert.equal(r.ok, true);
    assert.equal(r.budgetMode, 'envelope');
    assert.ok(r.meses.every(m => m.budgetMode === 'envelope'));
    assert.ok(!r.ramos.some(x => x.fonte === 'orcado'),
      'alocação não é estimador comportamental no Envelope');
  } finally { db.close(); }
});

test('categoria irrisória não entra na nota por ramo', () => {
  const db = makeDb();
  try {
    mesesEstaveis(db);
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c2', 'Trocado', 'g');
    // R$ 1,00/mês: qualquer desvio vira percentual explosivo e domina a mediana.
    const centavos = {};
    for (let m = 1; m <= 8; m++) centavos[202600 + m] = 100;
    lancar(db, 'c2', centavos);
    const r = backtestForecast({ meses: 3, now: NOW }, db);

    const total = r.ramos.reduce((s, x) => s + x.n, 0);
    assert.ok(total > 0);
    assert.equal(r.erroTotalMediano, 0, 'a categoria de centavos não distorce a nota');
  } finally { db.close(); }
});

// ─── SEGUNDA MÉTRICA: INFLAÇÃO ANUAL POR CATEGORIA ───────────────────────────

const { inflacaoAnual, compararVariantes } = require('../actual/backtest.js');

const fakeData = (cats) => ({
  fcMonths: [202701, 202702],
  expCats: cats.map((c, i) => ({ id: `c${i}`, cat: c.cat })),
  catData: Object.fromEntries(cats.map((c, i) => [`c${i}`, {
    histVals: c.hist,
    fc: { 202701: c.proj[0], 202702: c.proj[1] },
  }])),
});

test('inflação anual pega categoria projetada muito acima do realizado', () => {
  const r = inflacaoAnual(fakeData([
    { cat: 'Vestuário', hist: [100000, 0, 0], proj: [200000, 200000] }, // 1.000 → 4.000
    { cat: 'Aluguel', hist: [100000, 100000], proj: [100000, 100000] }, // estável
  ]));

  assert.equal(r.n, 1);
  assert.equal(r.piores[0].cat, 'Vestuário');
  assert.equal(r.piores[0].fator, 4);
});

test('inflação anual ignora categoria irrisória — múltiplo de troco é ruído', () => {
  const r = inflacaoAnual(fakeData([
    { cat: 'Troco', hist: [100], proj: [50000, 50000] }, // 1.000x, mas R$ 1/ano
  ]));

  assert.equal(r.n, 0, 'abaixo do piso anual o múltiplo não diz nada');
});

test('inflação anual ordena do pior para o melhor', () => {
  const r = inflacaoAnual(fakeData([
    { cat: 'Duplica', hist: [100000], proj: [150000, 150000] },
    { cat: 'Quadruplica', hist: [100000], proj: [200000, 200000] },
  ]));

  assert.equal(r.piores[0].cat, 'Quadruplica');
  assert.equal(r.piores[1].cat, 'Duplica');
});

test('compararVariantes devolve as duas métricas por configuração', () => {
  const db = makeDb();
  try {
    mesesEstaveis(db);
    const r = compararVariantes([
      { nome: 'atual' },
      { nome: 'só mediana', config: { minJanelaRegular: 1, minDensidadeRegular: 0 } },
    ], { meses: 3, now: NOW }, db);

    assert.equal(r.length, 2);
    r.forEach((x) => {
      assert.ok(typeof x.erroTotalMediano === 'number', 'métrica principal');
      assert.ok(x.inflacao && typeof x.inflacao.n === 'number', 'métrica secundária junto');
    });
  } finally { db.close(); }
});

test('compararVariantes repassa a config ao estimador — variante muda o resultado', (t) => {
  // A métrica de inflação roda o forecast VIVO, que lê a data do sistema — sem
  // fixar o relógio o teste depende de quando roda.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-15T12:00:00-03:00') });
  const db = makeDb();
  try {
    // Categoria de 1 ocorrência: com o corte atual é esporádica (run rate);
    // com "só mediana" vira regular e a projeção infla.
    mesesEstaveis(db);
    db.prepare(`INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)`)
      .run('c9', 'Pontual', 'g');
    lancar(db, 'c9', { 202608: 500000 });
    const r = compararVariantes([
      { nome: 'atual' },
      { nome: 'só mediana', config: { minJanelaRegular: 1, minDensidadeRegular: 0 } },
    ], { meses: 3, now: NOW }, db);

    assert.notDeepEqual(
      r[0].inflacao.piores.map(x => x.cat),
      r[1].inflacao.piores.map(x => x.cat),
      'se a config não chegasse ao estimador, as variantes seriam idênticas');
  } finally { db.close(); }
});
