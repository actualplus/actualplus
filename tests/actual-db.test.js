'use strict';
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const config = require('../config/config.js');
const {
  SAFE_TXN, _transferExclusionSql, _brlAccountSql, _dateStrToInt, _addDays,
  isNonMerchantNotes, isCardPaymentNotes,
} = require('../actual/db.js');

// ─── _dateStrToInt ───────────────────────────────────────────────────────────

test('_dateStrToInt: converts YYYY-MM-DD to YYYYMMDD int', () => {
  assert.equal(_dateStrToInt('2026-06-06'), 20260606);
  assert.equal(_dateStrToInt('2026-01-01'), 20260101);
  assert.equal(_dateStrToInt('2026-12-31'), 20261231);
});

test('_dateStrToInt: time component not supported (returns NaN)', () => {
  assert.ok(Number.isNaN(_dateStrToInt('2026-06-06T12:00:00.000Z')));
});

// ─── _transferExclusionSql ──────────────────────────────────────────────────

test('_transferExclusionSql: generates SQL excluding transfer patterns', () => {
  const sql = _transferExclusionSql('g');
  assert.ok(sql.includes('NOT'));
  assert.ok(sql.includes('LIKE'));
  assert.ok(sql.includes('xfer'));
});

test('_transferExclusionSql: null alias uses default', () => {
  const sql = _transferExclusionSql(null);
  assert.ok(sql.includes('NOT'));
  assert.ok(sql.includes('null'));
});

test("_transferExclusionSql: empty alias uses empty string", () => {
  const sql = _transferExclusionSql('');
  assert.ok(sql.includes('NOT'));
  assert.ok(sql.includes('LIKE'));
});

test('_brlAccountSql: exclui os dois sufixos USD com a mesma regra do app', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE accounts (name TEXT)');
  const insert = db.prepare('INSERT INTO accounts VALUES (?)');
  for (const name of ['Corrente', 'Cartão Dólar USD', 'Conta em Dólar (USD)', 'usd no meio conta']) insert.run(name);
  const rows = db.prepare(`SELECT name FROM accounts a WHERE ${_brlAccountSql('a')} ORDER BY name`).all();
  assert.deepEqual(rows.map(row => row.name), ['Corrente', 'usd no meio conta']);
});

// ─── SAFE_TXN ───────────────────────────────────────────────────────────────

test('SAFE_TXN: is a string', () => {
  assert.equal(typeof SAFE_TXN, 'string');
});

test('SAFE_TXN: contains tombstone=0', () => {
  assert.ok(SAFE_TXN.includes('tombstone = 0'));
});

test('SAFE_TXN: excludes parent transactions', () => {
  assert.ok(SAFE_TXN.includes('isParent'));
});

test('SAFE_TXN: excludes transferred transactions', () => {
  assert.ok(SAFE_TXN.includes('transferred_id'));
});

test('SAFE_TXN: filters out tombstoned rows from query', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE t (
      id INTEGER, tombstone INTEGER,
      isParent INTEGER, transferred_id TEXT
    )
  `);
  db.prepare('INSERT INTO t VALUES (1, 0, NULL, NULL)').run();
  db.prepare('INSERT INTO t VALUES (2, 1, NULL, NULL)').run();
  db.prepare("INSERT INTO t VALUES (3, 0, NULL, '')").run();
  const rows = db.prepare(`SELECT id FROM t WHERE ${SAFE_TXN}`).all();
  assert.equal(rows.length, 2);
  assert.ok(rows.some(r => r.id === 1));
  assert.ok(rows.some(r => r.id === 3));
});

// ─── isNonMerchantNotes / isCardPaymentNotes ────────────────────────────────

test('isNonMerchantNotes: boleto/pagamento por extenso não é não-comerciante', () => {
  // "PAGAMENTO DE BOLETO" é boleto de condomínio na conta corrente: pode ter
  // beneficiário, então a lista de não-comerciante não pode ampliá-la.
  assert.equal(isNonMerchantNotes('PAGAMENTO DE BOLETO'), false);
  assert.equal(isNonMerchantNotes('Fatura Parcelada'), false);
});

test('isNonMerchantNotes: mantém os padrões pontuados da main', () => {
  assert.equal(isNonMerchantNotes('PGTO.BOLETO'), true);
  assert.equal(isNonMerchantNotes('PAGTO.BOLETO'), true);
  assert.equal(isNonMerchantNotes('SAQUE DINHEIRO'), true);
});

test('isCardPaymentNotes: reconhece pagamento de fatura com acento e caixa', () => {
  assert.equal(isCardPaymentNotes('AUT. PGTO. BOLETO REGISTRADO'), true);
  assert.equal(isCardPaymentNotes('Pagamento de fatura'), true);
  assert.equal(isCardPaymentNotes('Crédito Fatura'), true);
  assert.equal(isCardPaymentNotes('Farmácia X'), false);
});

// ─── withDb ──────────────────────────────────────────────────────────────────

function setupTempBudgetDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-db-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const dbPath = path.join(budgetDir, 'db.sqlite');
  const setupDb = new Database(dbPath);
  setupDb.exec('CREATE TABLE test_table (id INTEGER, name TEXT)');
  setupDb.prepare('INSERT INTO test_table VALUES (?, ?)').run(1, 'hello');
  setupDb.close();
  return { tmpDir, dbPath };
}

function withTempDataDir(fn) {
  const { tmpDir } = setupTempBudgetDb();
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  delete require.cache[require.resolve('../actual/db.js')];
  const freshDb = require('../actual/db.js');
  try {
    return fn(freshDb, tmpDir);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
  }
}

test('withDb: executes callback with Database instance', () => {
  withTempDataDir((freshDb) => {
    const result = freshDb.withDb((d) => {
      return d.prepare('SELECT name FROM test_table WHERE id = 1').get().name;
    });
    assert.equal(result, 'hello');
  });
});

test('withDb: propagates error from callback', () => {
  withTempDataDir((freshDb) => {
    assert.throws(() => {
      freshDb.withDb(() => { throw new Error('callback error'); });
    }, /callback error/);
  });
});

test('withDb: closes database on error', () => {
  withTempDataDir((freshDb) => {
    assert.throws(() => {
      freshDb.withDb(() => { throw new Error('boom'); });
    });
    // The database is closed in the finally block, so subsequent
    // calls should work (they open a new connection).
    const result = freshDb.withDb((d) => {
      return d.prepare('SELECT name FROM test_table WHERE id = 1').get().name;
    });
    assert.equal(result, 'hello');
  });
});

// ─── fetchEarliestTxnMonth ───────────────────────────────────────────────────

function setupTempBudgetDbWithTransactions(rows) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-db-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const dbPath = path.join(budgetDir, 'db.sqlite');
  const setupDb = new Database(dbPath);
  setupDb.exec('CREATE TABLE transactions (id INTEGER, date INTEGER, tombstone INTEGER)');
  const insert = setupDb.prepare('INSERT INTO transactions VALUES (?, ?, ?)');
  for (const r of rows) insert.run(r.id, r.date, r.tombstone);
  setupDb.close();
  return tmpDir;
}

function withTempTransactions(rows, fn) {
  const tmpDir = setupTempBudgetDbWithTransactions(rows);
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  delete require.cache[require.resolve('../actual/db.js')];
  const freshDb = require('../actual/db.js');
  try {
    return fn(freshDb);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
  }
}

test('fetchEarliestTxnMonth: retorna o mês da transação mais antiga não-tombstoned', () => {
  withTempTransactions([
    { id: 1, date: 20250315, tombstone: 0 },
    { id: 2, date: 20240601, tombstone: 0 },
    { id: 3, date: 20230101, tombstone: 1 }, // tombstoned — deve ser ignorada
  ], (freshDb) => {
    assert.equal(freshDb.fetchEarliestTxnMonth(), '2024-06');
  });
});

// ─── fetchLatestTxnMonth ─────────────────────────────────────────────────────

/** Banco com contas e transações: o teto de Transações só conta conta aberta. */
function withTempLedger(accounts, transactions, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-db-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const setupDb = new Database(path.join(budgetDir, 'db.sqlite'));
  setupDb.exec('CREATE TABLE accounts (id TEXT, tombstone INTEGER, closed INTEGER)');
  setupDb.exec('CREATE TABLE transactions (id INTEGER, acct TEXT, date INTEGER, tombstone INTEGER)');
  const insertAccount = setupDb.prepare('INSERT INTO accounts VALUES (?, ?, ?)');
  for (const account of accounts) insertAccount.run(account.id, account.tombstone ?? 0, account.closed ?? 0);
  const insertTransaction = setupDb.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?)');
  transactions.forEach((row, index) => insertTransaction.run(index + 1, row.acct, row.date, row.tombstone ?? 0));
  setupDb.close();
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  delete require.cache[require.resolve('../actual/db.js')];
  try {
    return fn(require('../actual/db.js'));
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
  }
}

test('fetchLatestTxnMonth: mês do lançamento mais à frente, inclusive futuro', () => {
  withTempLedger([{ id: 'cartao' }], [
    { acct: 'cartao', date: 20260915 },
    { acct: 'cartao', date: 20270110 }, // parcela já lançada
    { acct: 'cartao', date: 20261105 },
  ], (freshDb) => {
    assert.equal(freshDb.fetchLatestTxnMonth(), '2027-01');
  });
});

test('fetchLatestTxnMonth: ignora lançamento apagado e conta fechada ou apagada', () => {
  withTempLedger([
    { id: 'aberta' }, { id: 'fechada', closed: 1 }, { id: 'apagada', tombstone: 1 },
  ], [
    { acct: 'aberta', date: 20260915 },
    { acct: 'aberta', date: 20270301, tombstone: 1 },
    { acct: 'fechada', date: 20270201 },
    { acct: 'apagada', date: 20270101 },
  ], (freshDb) => {
    assert.equal(freshDb.fetchLatestTxnMonth(), '2026-09',
      'a página não lista essas linhas; o teto não pode levar a um mês vazio');
  });
});

test('fetchLatestTxnMonth: base sem transações retorna null', () => {
  withTempLedger([{ id: 'aberta' }], [], (freshDb) => {
    assert.equal(freshDb.fetchLatestTxnMonth(), null);
  });
});

test('fetchEarliestTxnMonth: base sem transações retorna null', () => {
  withTempTransactions([], (freshDb) => {
    assert.equal(freshDb.fetchEarliestTxnMonth(), null);
  });
});

test('fetchEarliestTxnMonth: só transações tombstoned retorna null', () => {
  withTempTransactions([
    { id: 1, date: 20240101, tombstone: 1 },
  ], (freshDb) => {
    assert.equal(freshDb.fetchEarliestTxnMonth(), null);
  });
});

// ─── _addDays ────────────────────────────────────────────────────────────────

test('_addDays: delegates to dates.addDays', () => {
  assert.equal(typeof _addDays, 'function');
  const result = _addDays('2026-06-06', 1);
  assert.equal(result, '2026-06-07');
});

test('_addDays: negative days', () => {
  const result = _addDays('2026-06-06', -1);
  assert.equal(result, '2026-06-05');
});

// ─── probeDb ─────────────────────────────────────────────────────────────────
// Prova de vida do SQLite para o /api/health. Em 07/08/2026 o Node do servidor
// subiu de major, o binário nativo do better-sqlite3 ficou na ABI antiga e toda
// leitura falhou por ~40min — com o health respondendo `ok:true`. O probe existe
// para que `ok` signifique "este processo consegue abrir o banco".

function withEmptyDataDir(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-db-empty-'));
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  delete require.cache[require.resolve('../actual/db.js')];
  const freshDb = require('../actual/db.js');
  try {
    return fn(freshDb);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
  }
}

function withCorruptBudgetDb(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-db-corrupt-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  fs.writeFileSync(path.join(budgetDir, 'db.sqlite'), 'isto não é um banco SQLite');
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  delete require.cache[require.resolve('../actual/db.js')];
  const freshDb = require('../actual/db.js');
  try {
    return fn(freshDb);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
  }
}

test('probeDb: true quando o banco do orçamento abre e responde', () => {
  withTempDataDir((freshDb) => {
    assert.equal(freshDb.probeDb(), true);
  });
});

test('probeDb: false quando não há db.sqlite no dataDir', () => {
  withEmptyDataDir((freshDb) => {
    assert.equal(freshDb.probeDb(), false);
  });
});

// Arquivo existe e o path resolve, mas não é um banco: o open pode passar (o
// SQLite lê o header preguiçosamente) e só a consulta ao schema derruba. Por
// isso o probe consulta `sqlite_master`, não `SELECT 1`.
test('probeDb: false quando o arquivo existe mas não é SQLite', () => {
  withCorruptBudgetDb((freshDb) => {
    assert.equal(freshDb.probeDb(), false);
  });
});

test('probeDb: nunca lança — devolve false em qualquer falha', () => {
  withEmptyDataDir((freshDb) => {
    assert.doesNotThrow(() => freshDb.probeDb());
  });
});

// ─── fetchMonthRangeBounds ───────────────────────────────────────────────────

test('fetchMonthRangeBounds: lê os três limites do orçamento na mesma conexão', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-month-range-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const setupDb = new Database(path.join(budgetDir, 'db.sqlite'));
  setupDb.exec(`
    CREATE TABLE preferences (id TEXT, value TEXT);
    CREATE TABLE accounts (id TEXT, tombstone INTEGER, closed INTEGER);
    CREATE TABLE transactions (id INTEGER, acct TEXT, date INTEGER, tombstone INTEGER);
    CREATE TABLE categories (id TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER);
  `);
  setupDb.prepare('INSERT INTO preferences VALUES (?, ?)').run('budgetType', 'tracking');
  setupDb.prepare('INSERT INTO accounts VALUES (?, 0, 0)').run('cartao');
  setupDb.prepare('INSERT INTO transactions VALUES (1, ?, ?, 0)').run('cartao', 20240601);
  setupDb.prepare('INSERT INTO transactions VALUES (2, ?, ?, 0)').run('cartao', 20270315);
  setupDb.prepare('INSERT INTO categories VALUES (?, 0)').run('viva');
  setupDb.prepare('INSERT INTO reflect_budgets VALUES (?, ?, ?, ?)').run('a', 202709, 'viva', 50000);
  setupDb.close();
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/budget-semantics.js')];
  const freshDb = require('../actual/db.js');
  try {
    assert.deepEqual(freshDb.fetchMonthRangeBounds(), {
      earliest: '2024-06', latest: '2027-03', budgeted: '2027-09',
    });
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/budget-semantics.js')];
  }
});
