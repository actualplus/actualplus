'use strict';
require('./_setup');

const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const config   = require('../config/config.js');
const { _lastNMonths, _monthLabel } = require('../actual/historico.js');

// ─── DB fixture (mesmo padrão de tests/actual-budget.test.js) ────────────────
// historico.js importa `withDb`/`SAFE_TXN` de db.js no topo do arquivo — por
// isso o cache de historico.js precisa ser invalidado junto com o de db.js,
// senão a referência capturada aponta para o db.sqlite do teste anterior.

function setupXfersDb() {
  const tmpDir    = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-xfers-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const dbPath = path.join(budgetDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT
    );
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0
    );
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
  `);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('grp-xfer', '🔄 Xfers', 0, 0, 0);
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('grp-desp', '🏠 Moradia', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-emprestimo', '🔁 Empréstimos', 'grp-xfer', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-invest', '📈 Investimentos', 'grp-xfer', 0, 0, 0);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-moradia', 'Aluguel', 'grp-desp', 0, 0, 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget,tombstone) VALUES (?,?,?,?)').run('acc1', 'Conta Corrente', 0, 0);
  db.prepare('INSERT INTO accounts (id,name,offbudget,tombstone) VALUES (?,?,?,?)').run('acc-usd', 'Cartão USD', 0, 0);
  db.close();
  return { tmpDir, dbPath };
}

function openTestDb(tmpDir) {
  return new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'));
}

function withXfersTest(fn) {
  const { tmpDir } = setupXfersDb();
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/historico.js')];
  delete require.cache[require.resolve('../actual/index.js')];

  const freshActual = require('../actual');

  try {
    return fn(freshActual, tmpDir);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/historico.js')];
    delete require.cache[require.resolve('../actual/index.js')];
  }
}

/** Data (YYYYMMDD int) no meio do mês mais recente completo, via _lastNMonths(1). */
function midOfLastCompleteMonth() {
  const [year, month] = _lastNMonths(1)[0].split('-').map(Number);
  return year * 10000 + month * 100 + 15;
}

test('fetchXfersFlowHistory: inclui só categorias do grupo de transferência (Xfers)', () => {
  withXfersTest(({ fetchXfersFlowHistory }, tmpDir) => {
    const db = openTestDb(tmpDir);
    const dateInt = midOfLastCompleteMonth();
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t1', 500000, dateInt, 'cat-emprestimo', 0, 0, null, 'acc1');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t2', -300000, dateInt, 'cat-moradia', 0, 0, null, 'acc1');
    db.close();

    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory, { '🔁 Empréstimos': { credit: 500000, debit: 0 } });
    assert.equal(Object.hasOwn(result.byCategory, 'Aluguel'), false, 'categoria fora do grupo Xfers não deve aparecer');
  });
});

test('fetchXfersFlowHistory: separa o sentido (crédito entra no caixa, débito sai)', () => {
  withXfersTest(({ fetchXfersFlowHistory }, tmpDir) => {
    const db = openTestDb(tmpDir);
    const dateInt = midOfLastCompleteMonth();
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t1', 1000000, dateInt, 'cat-emprestimo', 0, 0, null, 'acc1');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t2', -250000, dateInt, 'cat-invest', 0, 0, null, 'acc1');
    db.close();

    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory['🔁 Empréstimos'], { credit: 1000000, debit: 0 },
      'empréstimo recebido é crédito');
    assert.deepEqual(result.byCategory['📈 Investimentos'], { credit: 0, debit: 250000 },
      'aporte para investimento é débito');
  });
});

test('fetchXfersFlowHistory: soma múltiplas transações da mesma categoria no mês', () => {
  withXfersTest(({ fetchXfersFlowHistory }, tmpDir) => {
    const db = openTestDb(tmpDir);
    const dateInt = midOfLastCompleteMonth();
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t1', -100000, dateInt, 'cat-invest', 0, 0, null, 'acc1');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t2', -50000, dateInt, 'cat-invest', 0, 0, null, 'acc1');
    db.close();

    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory['📈 Investimentos'], { credit: 0, debit: 150000 });
  });
});

test('fetchXfersFlowHistory: movimentos opostos no mesmo dia e categoria não se anulam', () => {
  // Renovação de empréstimo que quita outro no mesmo dia: o líquido esconderia os
  // dois valores, e o card mostraria só a diferença.
  withXfersTest(({ fetchXfersFlowHistory }, tmpDir) => {
    const db = openTestDb(tmpDir);
    const dateInt = midOfLastCompleteMonth();
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t1', 5000000, dateInt, 'cat-emprestimo', 0, 0, null, 'acc1');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t2', -3000000, dateInt, 'cat-emprestimo', 0, 0, null, 'acc1');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t3', 100000, dateInt + 1, 'cat-emprestimo', 0, 0, null, 'acc1');
    db.close();

    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory['🔁 Empréstimos'], { credit: 5100000, debit: 3000000 });
  });
});

test('fetchXfersFlowHistory: exclui tombstoned, mas INCLUI transferred_id (transferência p/ Investimentos/Economias)', () => {
  // Transferências do checking p/ Investimentos/Economias vêm com transferred_id
  // setado — excluí-las (como SAFE_TXN faria) zerava os valores reais (bug real,
  // pego comparando contra a análise manual da base de produção). O mesmo padrão
  // já existe em insights.js (comentário "ACCT_TXN"/"deliberately skip").
  withXfersTest(({ fetchXfersFlowHistory }, tmpDir) => {
    const db = openTestDb(tmpDir);
    const dateInt = midOfLastCompleteMonth();
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t1', 999999, dateInt, 'cat-emprestimo', 1, 0, null, 'acc1'); // tombstone — excluído
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t2', -70000, dateInt, 'cat-emprestimo', 0, 0, 'x', 'acc1'); // transferred_id — incluído
    db.close();

    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory['🔁 Empréstimos'], { credit: 0, debit: 70000 },
      'transação com transferred_id deve contar; a tombstoned não');
  });
});

test('fetchXfersFlowHistory: resolve category_mapping e exclui contas USD', () => {
  withXfersTest(({ fetchXfersFlowHistory }, tmpDir) => {
    const db = openTestDb(tmpDir);
    const dateInt = midOfLastCompleteMonth();
    db.prepare('INSERT INTO category_mapping VALUES (?,?)').run('cat-invest-antiga', 'cat-invest');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('mapped', -70000, dateInt, 'cat-invest-antiga', 0, 0, null, 'acc1');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('usd', -50000, dateInt, 'cat-invest', 0, 0, null, 'acc-usd');
    db.close();

    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory, { '📈 Investimentos': { credit: 0, debit: 70000 } });
  });
});

test('fetchXfersFlowHistory: retorna n meses com month/label corretos', () => {
  withXfersTest(({ fetchXfersFlowHistory }) => {
    const months = _lastNMonths(3);
    const result = fetchXfersFlowHistory(3);
    assert.equal(result.length, 3);
    result.forEach((r, i) => {
      assert.equal(r.month, months[i]);
      assert.equal(r.label, _monthLabel(months[i]));
    });
  });
});

test('fetchXfersFlowHistory: mês sem nenhuma transação retorna byCategory vazio', () => {
  withXfersTest(({ fetchXfersFlowHistory }) => {
    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory, {});
  });
});

test('fetchXfersFlowHistory: nome de categoria herdado não colide com o protótipo', () => {
  // `byCategory` era um objeto comum: uma categoria chamada "constructor"
  // herdava a função do protótipo e virava NaN, e "__proto__" trocava o
  // protótipo do mapa — o movimento sumia de `Object.keys` e do total.
  withXfersTest(({ fetchXfersFlowHistory }, tmpDir) => {
    const db = openTestDb(tmpDir);
    const dateInt = midOfLastCompleteMonth();
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-constr', 'constructor', 'grp-xfer', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-proto', '__proto__', 'grp-xfer', 0, 0, 0);
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t1', 100000, dateInt, 'cat-constr', 0, 0, null, 'acc1');
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)').run('t2', -50000, dateInt, 'cat-proto', 0, 0, null, 'acc1');
    db.close();

    const [result] = fetchXfersFlowHistory(1);
    assert.deepEqual(result.byCategory, Object.fromEntries([
      ['constructor', { credit: 100000, debit: 0 }],
      ['__proto__', { credit: 0, debit: 50000 }],
    ]));
    assert.equal(Object.hasOwn(result.byCategory, '__proto__'), true,
      'o movimento de __proto__ precisa ser chave própria, não o protótipo');
  });
});
