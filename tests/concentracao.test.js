'use strict';
require('./_setup');

const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const config   = require('../config/config.js');

// ─── DB fixture (mesmo padrão de tests/actual-budget.test.js) ────────────────

function setupDb() {
  const tmpDir    = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-conc-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const db = new Database(path.join(budgetDir, 'db.sqlite'));
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT,
      notes TEXT, imported_description TEXT, description TEXT
    );
    CREATE TABLE payees (id TEXT, name TEXT);
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
  `);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('acc', 'Corrente', 0, 0);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('acc_off', 'Poupança externa', 1, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_op', 'Casa', 0, 0, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_inc', 'Receitas', 1, 0, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_xfer', 'Xfers', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_op', 'Mercado', 'g_op', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_hidden', 'Oculta', 'g_op', 0, 0, 1);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_inc', 'Salário', 'g_inc', 0, 1, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_xfer', 'Aporte', 'g_xfer', 0, 0, 0);
  db.close();
  return tmpDir;
}

function openDb(tmpDir) {
  return new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'));
}

function withTest(fn) {
  const tmpDir = setupDb();
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  for (const m of ['../actual/db.js', '../actual/concentracao.js', '../actual/index.js']) {
    delete require.cache[require.resolve(m)];
  }
  const freshActual = require('../actual');
  try {
    return fn(freshActual, tmpDir);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const m of ['../actual/db.js', '../actual/concentracao.js', '../actual/index.js']) {
      delete require.cache[require.resolve(m)];
    }
  }
}

// Tudo em março/2026; referenceDate 2026-07-01 ⇒ janela [2026-01-01 .. 2026-07-01).
const REF = new Date(2026, 6, 1);
const DATE = 20260315;

function insertOp(db, id, cents) {
  db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, -cents, DATE, 'c_op', 0, null, null, 'acc');
}

/** Igual a insertOp, mas com os campos que alimentam a descrição do expansor. */
function insertOpDetail(db, id, cents, { notes = null, imported = null, payee = null } = {}) {
  db.prepare(`INSERT INTO transactions
    (id, amount, date, category, tombstone, isParent, transferred_id, acct,
     notes, imported_description, description)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, -cents, DATE, 'c_op', 0, null, null, 'acc', notes, imported, payee);
}

// ─── guardas de ausência ────────────────────────────────────────────────────

test('janela < 3 meses ⇒ null', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    for (let i = 0; i < 50; i++) insertOp(db, `t${i}`, 1000);
    db.close();
    assert.equal(computeSpendConcentration({ months: 2, referenceDate: REF }), null);
  });
});

test('menos de 30 transações ⇒ null', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    for (let i = 0; i < 29; i++) insertOp(db, `t${i}`, 1000);
    db.close();
    assert.equal(computeSpendConcentration({ months: 6, referenceDate: REF }), null);
  });
});

test('gasto total zero (só receita na janela) ⇒ null', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    for (let i = 0; i < 40; i++) {
      db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)')
        .run(`inc${i}`, 500000, DATE, 'c_inc', 0, null, null, 'acc');
    }
    db.close();
    assert.equal(computeSpendConcentration({ months: 6, referenceDate: REF }), null);
  });
});

// ─── forma ──────────────────────────────────────────────────────────────────

test('uma transação dominante ⇒ n50 = 1', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    insertOp(db, 'big', 100000);
    for (let i = 0; i < 39; i++) insertOp(db, `t${i}`, 100);
    db.close();
    const r = computeSpendConcentration({ months: 6, referenceDate: REF });
    assert.equal(r.totalTxns, 40);
    assert.equal(r.totalCents, 100000 + 39 * 100);
    assert.equal(r.n50, 1);
    assert.ok(r.n50Share < 0.03);
    assert.ok(r.top10Share > 0.97, `top10Share ${r.top10Share}`);
  });
});

test('largest: TOP_N maiores em ordem, com ISO, descrição canônica e sinal negativo', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    db.prepare('INSERT INTO payees VALUES (?,?)').run('p1', 'Concessionária');
    for (let i = 0; i < 30; i++) insertOp(db, `small${i}`, 100);
    const bigs = [
      { notes: 'Padaria' },   // notes vence
      { payee: 'p1' },        // resolve o nome via payees
      { imported: 'Posto' },  // último fallback
      {}, {}, {}, {}, {}, {}, {},
    ];
    bigs.forEach((d, i) => insertOpDetail(db, `big${i}`, 10000 - i * 1000, d));
    db.close();

    const r = computeSpendConcentration({ months: 6, referenceDate: REF });
    assert.equal(r.totalTxns, 40);
    assert.equal(r.largest.length, 10);
    assert.deepEqual(r.largest[0],
      { date: '2026-03-15', description: 'Padaria', amount: -10000 });
    assert.equal(r.largest[1].description, 'Concessionária');
    assert.equal(r.largest[2].description, 'Posto');
    assert.equal(r.largest[3].description, '');
    assert.equal(r.largest[9].amount, -1000);
    for (let i = 1; i < r.largest.length; i++) {
      assert.ok(r.largest[i].amount > r.largest[i - 1].amount,
        `posição ${i} fora de ordem: ${r.largest[i - 1].amount} → ${r.largest[i].amount}`);
    }
    assert.ok(r.largest.every(t => t.amount <= -1000),
      'as 30 pequenas de R$ 1,00 entraram no expansor');
  });
});

test('texto das maiores é lido só para as TOP_N, não para todo o extrato', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    db.prepare('INSERT INTO payees VALUES (?,?)').run('p1', 'Concessionária');
    for (let i = 0; i < 30; i++) insertOpDetail(db, `small${i}`, 100, { notes: `nota ${i}` });
    for (let i = 0; i < 10; i++) insertOpDetail(db, `big${i}`, 10000 - i * 1000, { notes: `grande ${i}` });
    const queries = [];
    const spy = {
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          all: (...args) => {
            // A lista de contas de dívida não lê o extrato.
            if (/FROM transactions/.test(sql)) queries.push({ sql, args });
            return stmt.all(...args);
          },
        };
      },
    };
    const r = computeSpendConcentration({ months: 6, referenceDate: REF, db: spy });
    db.close();

    // A extração que percorre o extrato inteiro carrega só o necessário para as
    // métricas; notas/favorecido/descrição importada não são materializados
    // para linhas que nunca aparecem no expansor.
    assert.equal(queries.length, 2, 'extração + texto dos dez selecionados');
    assert.doesNotMatch(queries[0].sql, /notes|imported_description|payees/i);
    assert.match(queries[1].sql, /WHERE t\.id IN/);
    assert.equal(queries[1].args.length, 10, 'texto consultado apenas para as dez maiores');
    assert.equal(r.largest[0].description, 'grande 0');
    assert.equal(r.largest[9].description, 'grande 9');
    assert.equal(r.totalTxns, 40);
    assert.equal(r.n50, 4, 'as dez grandes são 10000..1000; metade do gasto cai na 4ª');
  });
});

test('gasto uniforme ⇒ n50 ≈ metade das transações', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    for (let i = 0; i < 40; i++) insertOp(db, `t${i}`, 1000);
    db.close();
    const r = computeSpendConcentration({ months: 6, referenceDate: REF });
    assert.equal(r.totalTxns, 40);
    assert.equal(r.n50, 20);
    assert.equal(r.n50Share, 0.5);
    assert.equal(r.top10Share, 0.25);
  });
});

test('valores grandes: n50Share e top10Share entre 0 e 1, coerentes com os totais', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    for (let i = 0; i < 500; i++) insertOp(db, `t${i}`, 1000 + i);
    db.close();
    const r = computeSpendConcentration({ months: 6, referenceDate: REF });
    assert.equal(r.totalTxns, 500);
    assert.ok(r.n50 >= 1 && r.n50 <= 500);
    assert.equal(r.n50Share, r.n50 / 500);
    assert.ok(r.top10Share > 0 && r.top10Share < 1);
    // curva de valores quase uniforme (1000..1499): metade das transações ≈ metade do gasto
    assert.ok(Math.abs(r.n50Share - 0.5) < 0.05, `n50Share ${r.n50Share}`);
  });
});

// ─── universo casa com fetchAvgMonthlySpending ──────────────────────────────

test('exclui off-budget, transferência, receita, categoria oculta, split-pai, transferido e mês parcial', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    // 35 operacionais legítimas de 1000 cada = 35000
    for (let i = 0; i < 35; i++) insertOp(db, `ok${i}`, 1000);
    const ins = db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)');
    ins.run('off',      -999999, DATE, 'c_op',     0, null, null, 'acc_off'); // conta off-budget
    ins.run('xfer',     -999999, DATE, 'c_xfer',   0, null, null, 'acc');     // grupo transferência
    ins.run('income',   -999999, DATE, 'c_inc',    0, null, null, 'acc');     // grupo de receita
    ins.run('hidden',   -999999, DATE, 'c_hidden', 0, null, null, 'acc');     // categoria oculta
    ins.run('parent',   -999999, DATE, 'c_op',     0, 1,    null, 'acc');     // split-pai
    ins.run('moved',    -999999, DATE, 'c_op',     0, null, 'x1', 'acc');     // já transferido
    ins.run('tomb',     -999999, DATE, 'c_op',     1, null, null, 'acc');     // tombstone
    ins.run('future',   -999999, 20260815, 'c_op', 0, null, null, 'acc');     // agosto = mês corrente parcial
    ins.run('positive',   50000, DATE, 'c_op',     0, null, null, 'acc');     // amount >= 0 (estorno)
    db.close();
    const r = computeSpendConcentration({ months: 6, referenceDate: REF });
    assert.equal(r.totalTxns, 35);
    assert.equal(r.totalCents, 35000);
    assert.equal(r.largest.length, 10);
    assert.ok(r.largest.every(t => t.amount === -1000),
      'transação excluída do universo vazou para o expansor');
  });
});

// ─── reuso de handle ────────────────────────────────────────────────────────

test('aceita um db já aberto (caminho de reuso)', () => {
  withTest(({ computeSpendConcentration }, tmpDir) => {
    const db = openDb(tmpDir);
    for (let i = 0; i < 40; i++) insertOp(db, `t${i}`, 1000);
    const r = computeSpendConcentration({ months: 6, referenceDate: REF, db });
    db.close();
    assert.equal(r.totalTxns, 40);
    assert.equal(r.n50, 20);
  });
});
