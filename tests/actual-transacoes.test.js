'use strict';
require('./_setup');

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const config = require('../config/config.js');

// ─── DB fixture helpers (padrão de tests/actual-unplanned.test.js) ───────────

function setupDb() {
  const tmpDir    = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-transacoes-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const db = new Database(path.join(budgetDir, 'db.sqlite'));
  db.exec(`
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, isChild INTEGER DEFAULT 0,
      transferred_id TEXT, parent_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE payees (
      id TEXT, name TEXT
    );
    CREATE TABLE category_mapping (
      id TEXT, transferId TEXT
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE tags (
      id TEXT, tag TEXT, color TEXT, description TEXT,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    -- v_transactions NÃO resolve category_mapping internamente (ao contrário da view
    -- real de produção) para que o próprio JOIN de fetchMonthTransactions seja exercitado.
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone,
             isParent AS is_parent, isChild AS is_child,
             CASE WHEN isChild = 0 THEN NULL ELSE parent_id END AS parent_id,
             transferred_id AS transfer_id,
             acct AS account, sort_order, notes,
             description AS payee, imported_description AS imported_payee
      FROM transactions;
  `);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc1', 'Checking', 0, 0, 0, 0);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc2', 'Savings', 0, 0, 0, 1);
  db.close();
  return tmpDir;
}

function openDb(tmpDir) {
  return new Database(path.join(tmpDir, 'test-budget-id', 'db.sqlite'));
}

function withTest(fn) {
  const tmpDir  = setupDb();
  const origDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/insights.js')];

  const cleanup = () => {
    config.actualBudget.dataDir = origDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/insights.js')];
  };

  try {
    const result = fn(openDb(tmpDir));
    if (result && typeof result.then === 'function') return result.finally(cleanup);
  } catch (error) {
    cleanup();
    throw error;
  }
  cleanup();
}

function fetchTxns(month) {
  const { fetchMonthTransactions } = require('../actual/insights.js');
  return fetchMonthTransactions(month);
}

function insertTxn(db, opts) {
  const {
    id, amount, date, category = null, tombstone = 0, isParent = 0, isChild = 0,
    transferredId = null, parentId = null, acct, payeeId = null, importedDescription = null,
    notes = null, sortOrder = 0,
  } = opts;
  db.prepare(`
    INSERT INTO transactions
      (id, amount, date, category, tombstone, isParent, isChild, transferred_id, parent_id, acct,
       description, imported_description, notes, sort_order)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    id, amount, date, category, tombstone, isParent, isChild, transferredId, parentId, acct,
    payeeId, importedDescription, notes, sortOrder,
  );
}

// ─── Tests ───────────────────────────────────────────────────────────────────

test('fetchMonthTransactions: resolve categoria via category_mapping (ID antigo → nome novo)', () => {
  withTest(db => {
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-old', 'Categoria Antiga', 'g1', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-new', 'Categoria Nova', 'g1', 0, 0, 0);
    db.prepare('INSERT INTO category_mapping VALUES (?,?)').run('cat-old', 'cat-new');
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?)').run('g1', 'Essenciais', 0, 0);
    insertTxn(db, { id: 'tx1', amount: -5000, date: 20260610, category: 'cat-old', acct: 'acc1' });
    db.close();

    const r = fetchTxns('2026-06');
    assert.equal(r.length, 1);
    assert.equal(r[0].categoryName, 'Categoria Nova');
    assert.equal(r[0].groupName, 'Essenciais');
    assert.equal(r[0].categoryId, 'cat-new', 'o select de edição abre na categoria VIVA');
  });
});

test('fetchMonthTransactions: transferAccount populado via transfer_id → transactions → accounts', () => {
  withTest(db => {
    insertTxn(db, { id: 'tx-dest', amount: 5000, date: 20260610, acct: 'acc2' });
    insertTxn(db, { id: 'tx1', amount: -5000, date: 20260610, acct: 'acc1', transferredId: 'tx-dest' });
    db.close();

    const r = fetchTxns('2026-06');
    const tx1 = r.find(t => t.id === 'tx1');
    assert.ok(tx1);
    assert.equal(tx1.transferAccount, 'Savings');
  });
});

test('fetchMonthTransactions: expõe transferId da perna contraparte', () => {
  withTest(db => {
    insertTxn(db, { id: 'tx-dest', amount: 5000, date: 20260610, acct: 'acc2' });
    insertTxn(db, { id: 'tx1', amount: -5000, date: 20260610, acct: 'acc1', transferredId: 'tx-dest' });
    db.close();

    const tx1 = fetchTxns('2026-06').find(t => t.id === 'tx1');
    assert.equal(tx1.transferId, 'tx-dest');
  });
});

test('fetchMonthTransactions: transação sem transfer_id tem transferAccount null', () => {
  withTest(db => {
    insertTxn(db, { id: 'tx1', amount: -5000, date: 20260610, acct: 'acc1' });
    db.close();

    const r = fetchTxns('2026-06');
    assert.equal(r[0].transferAccount, null);
  });
});

test('fetchMonthTransactions: ordena por date DESC, sort_order DESC', () => {
  withTest(db => {
    insertTxn(db, { id: 'tx-early', amount: -1000, date: 20260605, acct: 'acc1', sortOrder: 5 });
    insertTxn(db, { id: 'tx-late',  amount: -2000, date: 20260620, acct: 'acc1', sortOrder: 1 });
    insertTxn(db, { id: 'tx-same-day-lo', amount: -3000, date: 20260610, acct: 'acc1', sortOrder: 1 });
    insertTxn(db, { id: 'tx-same-day-hi', amount: -4000, date: 20260610, acct: 'acc1', sortOrder: 9 });
    db.close();

    const r = fetchTxns('2026-06');
    assert.deepEqual(r.map(t => t.id), ['tx-late', 'tx-same-day-hi', 'tx-same-day-lo', 'tx-early']);
  });
});

test('fetchMonthTransactions: empate em data e sort_order desempata por id DESC', () => {
  withTest(db => {
    for (const id of ['a', 'c', 'b']) {
      insertTxn(db, { id, amount: -1000, date: 20260610, acct: 'acc1', sortOrder: 3 });
    }
    db.close();
    assert.deepEqual(fetchTxns('2026-06').map(t => t.id), ['c', 'b', 'a']);
  });
});

test('fetchMonthTransactions: preserva todas as descrições e deriva moeda no backend', () => {
  withTest(db => {
    db.prepare('INSERT INTO payees VALUES (?,?)').run('payee-1', 'Mercado Central');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)')
      .run('usd', 'Cartão Exterior (USD)', 1, 0, 0, 2);
    insertTxn(db, {
      id: 'tx-brl',
      amount: -4321,
      date: 20260615,
      acct: 'acc1',
      payeeId: 'payee-1',
      importedDescription: 'MERCADO CENTRAL 123',
      notes: 'compras da semana',
    });
    insertTxn(db, {
      id: 'tx-usd',
      amount: -1999,
      date: 20260614,
      acct: 'usd',
      importedDescription: 'COFFEE SHOP',
    });
    db.close();

    const rows = fetchTxns('2026-06');
    const brl = rows.find(row => row.id === 'tx-brl');
    const usd = rows.find(row => row.id === 'tx-usd');
    assert.deepEqual({
      description: brl.description,
      notes: brl.notes,
      payeeName: brl.payeeName,
      importedDescription: brl.importedDescription,
      currency: brl.currency,
      offBudget: brl.offBudget,
    }, {
      description: 'compras da semana',
      notes: 'compras da semana',
      payeeName: 'Mercado Central',
      importedDescription: 'MERCADO CENTRAL 123',
      currency: 'BRL',
      offBudget: false,
    });
    assert.equal(usd.description, 'COFFEE SHOP');
    assert.equal(usd.currency, 'USD');
    assert.equal(usd.offBudget, true);
  });
});

test('fetchMonthTransactions: separa a descrição exibida das hashtags da nota', () => {
  withTest(db => {
    db.prepare('INSERT INTO payees VALUES (?,?)').run('payee-1', 'Café Central');
    insertTxn(db, {
      id: 'tx-tags', amount: -1800, date: 20260615, acct: 'acc1', payeeId: 'payee-1',
      notes: 'café #viagem #trabalho',
    });
    insertTxn(db, {
      id: 'tx-so-tags', amount: -900, date: 20260614, acct: 'acc1', payeeId: 'payee-1',
      notes: '#viagem',
    });
    db.close();

    const rows = fetchTxns('2026-06');
    const tags = rows.find(row => row.id === 'tx-tags');
    assert.equal(tags.description, 'café #viagem #trabalho', 'o contrato antigo da descrição não muda');
    assert.equal(tags.notes, 'café #viagem #trabalho');
    assert.equal(tags.descriptionText, 'café', 'a tela mostra o texto sem hashtags');
    assert.deepEqual(tags.tags, ['viagem', 'trabalho']);

    const onlyTags = rows.find(row => row.id === 'tx-so-tags');
    assert.equal(onlyTags.descriptionText, 'Café Central', 'sem texto, a descrição cai no favorecido');
    assert.deepEqual(onlyTags.tags, ['viagem']);
  });
});

test('readTransactionNotes lê o estado vigente do banco', () => {
  withTest(db => {
    insertTxn(db, { id: 'tx1', amount: -100, date: 20260615, acct: 'acc1', notes: 'café #viagem' });
    insertTxn(db, { id: 'tx2', amount: -200, date: 20260615, acct: 'acc1', notes: '' });
    db.close();

    const { readTransactionNotes } = require('../actual/insights.js');
    const notes = readTransactionNotes(['tx1', 'tx2', 'sumiu', 'tx1']);
    assert.deepEqual([...notes.entries()], [['tx1', 'café #viagem'], ['tx2', ''], ['sumiu', '']]);
  });
});

test('readCurrentTransactionNote sincroniza antes de ler a nota vigente', () => withTest(async db => {
  insertTxn(db, { id: 'tx1', amount: -100, date: 20260615, acct: 'acc1', notes: 'café #viagem' });
  db.close();

  const sdk = require('../actual/sdk.js');
  const calls = [];
  const ab = {
    // Simula o sync trazendo a nota que outro aparelho gravou: texto novo e
    // outra hashtag. A leitura tem que devolver a nota pós-sync.
    sync: async () => {
      calls.push('sync');
      const live = openDb(config.actualBudget.dataDir);
      live.prepare("UPDATE transactions SET notes = 'texto novo #outra #viagem' WHERE id = 'tx1'").run();
      live.close();
    },
  };
  assert.equal(await sdk.readCurrentTransactionNote('tx1', ab), 'texto novo #outra #viagem');
  assert.deepEqual(calls, ['sync'], 'a nota é relida depois de sincronizar, não do retrato');
}));

test('fetchNoteRows lista só linhas vivas com nota e o bloqueio de edição', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-off', 'Corretora', 1, 0, 0, 2);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-closed', 'Velha', 0, 0, 1, 3);
    insertTxn(db, { id: 'comum', amount: -100, date: 20260615, acct: 'acc1', notes: 'café #viagem' });
    insertTxn(db, { id: 'outra', amount: -200, date: 20260615, acct: 'acc1', notes: 'hotel #viagem-2026' });
    insertTxn(db, { id: 'sem-nota', amount: -300, date: 20260615, acct: 'acc1', notes: 'sem tag' });
    insertTxn(db, { id: 'split', amount: -400, date: 20260615, acct: 'acc1', isParent: 1, notes: '#viagem' });
    insertTxn(db, { id: 'off', amount: -500, date: 20260615, acct: 'acc-off', notes: '#casa' });
    insertTxn(db, { id: 'closed', amount: -600, date: 20260615, acct: 'acc-closed', notes: '#velha' });
    insertTxn(db, { id: 'pai-fechado', amount: -650, date: 20260615, acct: 'acc-closed', isParent: 1, notes: '#velha' });
    insertTxn(db, { id: 'filho-fechado', amount: -650, date: 20260615, acct: 'acc-closed', isChild: 1, parentId: 'pai-fechado', notes: 'parte #velha' });
    insertTxn(db, { id: 'morta', amount: -700, date: 20260615, acct: 'acc1', notes: '#viagem', tombstone: 1 });
    db.close();

    const { fetchNoteRows, fetchNoteRow } = require('../actual/insights.js');
    const rows = fetchNoteRows();
    assert.deepEqual(rows.map(row => row.id).sort(), ['closed', 'comum', 'filho-fechado', 'off', 'outra', 'pai-fechado', 'split']);
    assert.equal(rows.find(row => row.id === 'comum').notes, 'café #viagem');
    assert.equal(rows.find(row => row.id === 'split').editLock, 'split');
    assert.equal(rows.find(row => row.id === 'off').editLock, 'offbudget');
    assert.equal(rows.find(row => row.id === 'closed').editLock, 'closed');
    assert.equal(rows.find(row => row.id === 'comum').editLock, null);
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));
    assert.deepEqual([byId.split.is_parent, byId.split.is_child, byId.split.parent_id], [1, 0, null]);
    assert.deepEqual([byId['pai-fechado'].is_parent, byId['pai-fechado'].parent_id], [1, null]);
    assert.deepEqual([byId['filho-fechado'].is_child, byId['filho-fechado'].parent_id], [1, 'pai-fechado']);
    assert.deepEqual(fetchNoteRow('comum'), byId.comum, 'a releitura por id devolve nota e elegibilidade');
    assert.equal(fetchNoteRow('morta'), null, 'linha apagada não é elegível');
    assert.equal(fetchNoteRow('sumiu'), null);
  });
});

test('split em conta fechada entra na leitura, mas não é reescrito na nota', () => withTest(async db => {
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-closed', 'Velha', 0, 0, 1, 3);
  insertTxn(db, { id: 'pai-fechado', amount: -650, date: 20260615, acct: 'acc-closed', isParent: 1, notes: 'dividida #velha' });
  insertTxn(db, { id: 'filho-fechado', amount: -650, date: 20260615, acct: 'acc-closed', isChild: 1, parentId: 'pai-fechado', notes: 'parte #velha' });
  insertTxn(db, { id: 'comum', amount: -100, date: 20260615, acct: 'acc1', notes: 'café #velha' });
  db.close();

  const escritos = [];
  const { createTagNotes } = require('../actual/tags-notes.js');
  const notes = createTagNotes({
    sincronizar: async () => false,
    lerNota: async id => require('../actual/insights.js').readTransactionNotes([id]).get(id) || '',
    escrever: async (id, before, apply) => {
      escritos.push(id);
      const after = apply(before);
      const live = openDb(config.actualBudget.dataDir);
      live.prepare('UPDATE transactions SET notes = ? WHERE id = ?').run(after, id);
      live.close();
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  const result = await notes.renomear('velha', 'Antiga');
  assert.deepEqual(escritos, ['comum'], 'só a linha comum é escrita; o split da conta fechada fica de fora');
  assert.deepEqual([result.alterados, result.ignorados, result.restantes], [1, 2, 2],
    'as ocorrências que restaram impedem o cadastro de mudar');
}));

test('fetchMonthTransactions: filtra por mês — transação fora do range não aparece', () => {
  withTest(db => {
    insertTxn(db, { id: 'tx-in',        amount: -1000, date: 20260615, acct: 'acc1' });
    insertTxn(db, { id: 'tx-before',    amount: -2000, date: 20260531, acct: 'acc1' });
    insertTxn(db, { id: 'tx-after',     amount: -3000, date: 20260701, acct: 'acc1' });
    db.close();

    const r = fetchTxns('2026-06');
    assert.equal(r.length, 1);
    assert.equal(r[0].id, 'tx-in');
  });
});

test('fetchMonthTransactions: categoria editável só em transação comum de conta do orçamento', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-off', 'Corretora', 1, 0, 0, 2);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat1', 'Mercado', 'g1', 0, 0, 0);
    insertTxn(db, { id: 'comum', amount: -1000, date: 20260610, category: 'cat1', acct: 'acc1' });
    insertTxn(db, { id: 'sem-cat', amount: -1000, date: 20260610, acct: 'acc1' });
    insertTxn(db, { id: 'fora', amount: -1000, date: 20260610, acct: 'acc-off' });
    insertTxn(db, { id: 'pai', amount: -3000, date: 20260610, isParent: 1, acct: 'acc1' });
    insertTxn(db, { id: 'filho', amount: -3000, date: 20260610, category: 'cat1', isChild: 1, acct: 'acc1' });
    insertTxn(db, { id: 'destino', amount: 5000, date: 20260610, acct: 'acc2', transferredId: 'origem' });
    insertTxn(db, { id: 'origem', amount: -5000, date: 20260610, acct: 'acc1', transferredId: 'destino' });
    db.close();

    const editable = Object.fromEntries(fetchTxns('2026-06').map(t => [t.id, t.editable]));
    assert.deepEqual(editable, {
      comum: true, 'sem-cat': true, fora: false, filho: false, destino: false, origem: false,
    });
  });
});

test('fetchMonthTransactions: conta encerrada aparece com accountClosed e fica bloqueada para edição', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('enc', 'Antiga', 0, 0, 1, 2);
    insertTxn(db, { id: 'velha', amount: -4200, date: 20260610, acct: 'enc' });
    insertTxn(db, { id: 'atual', amount: -1000, date: 20260610, acct: 'acc1' });
    db.close();
    const byId = Object.fromEntries(fetchTxns('2026-06').map(t => [t.id, t]));
    assert.equal(byId.velha.accountClosed, true);
    assert.equal(byId.velha.editable, false);
    assert.equal(byId.atual.accountClosed, false);
    assert.equal(byId.atual.editable, true);
    const { fetchEditLock, fetchEditLockCode } = require('../actual/insights.js');
    assert.equal(fetchEditLockCode('velha'), 'closed');
    assert.match(fetchEditLock('velha'), /encerrada/);
  });
});

test('fetchEditLockCodes: resolve vários ids numa única abertura do banco', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-off', 'Corretora', 1, 0, 0, 2);
    insertTxn(db, { id: 'comum', amount: -1000, date: 20260610, acct: 'acc1' });
    insertTxn(db, { id: 'fora', amount: -1000, date: 20260610, acct: 'acc-off' });
    insertTxn(db, { id: 'pai', amount: -3000, date: 20260610, isParent: 1, acct: 'acc1' });
    insertTxn(db, { id: 'apagada', amount: -1000, date: 20260610, tombstone: 1, acct: 'acc1' });
    db.close();

    const dbPath = require.resolve('../actual/db.js');
    delete require.cache[dbPath];
    const dbModule = require(dbPath);
    const realWithDb = dbModule.withDb;
    let opens = 0;
    dbModule.withDb = fn => { opens++; return realWithDb(fn); };
    delete require.cache[require.resolve('../actual/insights.js')];
    const { fetchEditLockCode, fetchEditLockCodes } = require('../actual/insights.js');

    const codes = fetchEditLockCodes(['comum', 'fora', 'pai', 'apagada', 'inexistente']);
    assert.equal(opens, 1, 'uma só conexão para todos os candidatos');
    assert.deepEqual(Object.fromEntries(codes), {
      comum: null, fora: 'offbudget', pai: 'split', apagada: 'missing', inexistente: 'missing',
    });
    assert.equal(fetchEditLockCode('fora'), 'offbudget', 'a edição individual continua com o mesmo resultado');
  });
});

test('fetchEditLock: devolve o motivo do bloqueio, ou null quando pode trocar', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('acc-off', 'Corretora', 1, 0, 0, 2);
    insertTxn(db, { id: 'comum', amount: -1000, date: 20260610, acct: 'acc1' });
    insertTxn(db, { id: 'fora', amount: -1000, date: 20260610, acct: 'acc-off' });
    insertTxn(db, { id: 'pai', amount: -3000, date: 20260610, isParent: 1, acct: 'acc1' });
    insertTxn(db, { id: 'filho', amount: -3000, date: 20260610, isChild: 1, acct: 'acc1' });
    insertTxn(db, { id: 'origem', amount: -5000, date: 20260610, acct: 'acc1', transferredId: 'x' });
    insertTxn(db, { id: 'apagada', amount: -1000, date: 20260610, tombstone: 1, acct: 'acc1' });
    db.close();

    const { fetchEditLock } = require('../actual/insights.js');
    assert.equal(fetchEditLock('comum'), null);
    assert.match(fetchEditLock('fora'), /fora do orçamento/);
    assert.match(fetchEditLock('pai'), /dividida/);
    assert.match(fetchEditLock('filho'), /dividida/);
    assert.match(fetchEditLock('origem'), /transferência/);
    assert.match(fetchEditLock('apagada'), /não encontrada/);
    assert.match(fetchEditLock('inexistente'), /não encontrada/);
  });
});


test('fetchMonthTransactions: dia com mais de vinte movimentos preserva splits e exclui tombstones e contas excluídas, mas mantém contas encerradas', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('closed', 'Fechada', 0, 0, 1, 2);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('deleted', 'Excluída', 0, 1, 0, 3);
    for (let i = 0; i < 25; i++) {
      insertTxn(db, { id: `today-${i}`, amount: -1000, date: 20260711, acct: 'acc1' });
    }
    insertTxn(db, { id: 'yesterday', amount: -1000, date: 20260710, acct: 'acc1' });
    insertTxn(db, { id: 'tomorrow', amount: -1000, date: 20260712, acct: 'acc1' });
    insertTxn(db, { id: 'deleted-txn', amount: -1000, date: 20260711, acct: 'acc1', tombstone: 1 });
    insertTxn(db, { id: 'closed-txn', amount: -1000, date: 20260711, acct: 'closed' });
    insertTxn(db, { id: 'deleted-account-txn', amount: -1000, date: 20260711, acct: 'deleted' });
    insertTxn(db, { id: 'parent', amount: -5000, date: 20260711, acct: 'acc1', isParent: 1 });
    insertTxn(db, { id: 'child1', amount: -2000, date: 20260711, acct: 'acc1', isChild: 1 });
    insertTxn(db, { id: 'child2', amount: -3000, date: 20260711, acct: 'acc1', isChild: 1 });
    db.close();
    const rows = fetchTxns('2026-07');
    assert.equal(rows.length, 30);
    const today = rows.filter(row => row.date === '2026-07-11');
    assert.equal(today.length, 28);
    assert.deepEqual(today.map(row => row.id).sort(), [
      ...Array.from({ length: 25 }, (_, i) => `today-${i}`), 'child1', 'child2', 'closed-txn',
    ].sort());
    assert.equal(today.reduce((sum, row) => sum + row.amount, 0), -31000);
  });
});

test('fetchMonthTransactions: recorte recente preserva hoje, complemento, ordem e elegibilidade', () => {
  withTest(db => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('closed', 'Fechada', 0, 0, 1, 2);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('deleted', 'Excluída', 0, 1, 0, 3);
    // Hoje: empate em data/sort_order desempata por id DESC; ordem interna da página é preservada.
    insertTxn(db, { id: 'today-b', amount: -1000, date: 20260711, acct: 'acc1', sortOrder: 2 });
    insertTxn(db, { id: 'today-hi', amount: -1000, date: 20260711, acct: 'acc1', sortOrder: 9 });
    // Complemento: mais recentes antes, com o mesmo desempate dentro do dia.
    insertTxn(db, { id: 'older-10-a', amount: -1000, date: 20260710, acct: 'acc1', sortOrder: 1 });
    insertTxn(db, { id: 'older-10-b', amount: -1000, date: 20260710, acct: 'acc1', sortOrder: 1 });
    insertTxn(db, { id: 'older-09', amount: -1000, date: 20260709, acct: 'acc1' });
    insertTxn(db, { id: 'older-08', amount: -1000, date: 20260708, acct: 'acc1' });
    // Não elegíveis: futuro, outro mês, apagada, pai de split e conta excluída.
    insertTxn(db, { id: 'future', amount: -1000, date: 20260712, acct: 'acc1' });
    insertTxn(db, { id: 'other-month', amount: -1000, date: 20260630, acct: 'acc1' });
    insertTxn(db, { id: 'tombstone', amount: -1000, date: 20260711, acct: 'acc1', tombstone: 1 });
    insertTxn(db, { id: 'parent', amount: -5000, date: 20260711, acct: 'acc1', isParent: 1 });
    insertTxn(db, { id: 'child', amount: -2000, date: 20260711, acct: 'acc1', isChild: 1 });
    insertTxn(db, { id: 'closed', amount: -1000, date: 20260711, acct: 'closed' });
    insertTxn(db, { id: 'deleted-account', amount: -1000, date: 20260711, acct: 'deleted' });
    db.close();

    const full = fetchTxns('2026-07');
    const today = '2026-07-11';
    const { fetchMonthTransactions } = require('../actual/insights.js');
    const { recentTransactions } = require('../web/dashboard-model.js');
    const recent = fetchMonthTransactions('2026-07', { recent: true, today });
    assert.deepEqual(recent.map(r => r.id), ['today-hi', 'today-b', 'closed', 'child', 'older-10-b']);
    assert.deepEqual(recent.map(r => r.id), recentTransactions(full, '2026-07', today).map(r => r.id),
      'paridade com o recorte do modelo sobre o mês completo');
  });
});

test('fetchMonthTransactions: recorte recente mantém todas as linhas de hoje sem complemento', () => {
  withTest(db => {
    const ids = Array.from({ length: 7 }, (_, i) => `today-${i}`);
    for (const id of ids) insertTxn(db, { id, amount: -1000, date: 20260711, acct: 'acc1', sortOrder: 1 });
    insertTxn(db, { id: 'yesterday', amount: -1000, date: 20260710, acct: 'acc1' });
    db.close();
    const { fetchMonthTransactions } = require('../actual/insights.js');
    const recent = fetchMonthTransactions('2026-07', { recent: true, today: '2026-07-11' });
    assert.deepEqual(recent.map(r => r.id), [...ids].sort().reverse());
    assert.equal(recent.length, 7, 'um dia cheio não é cortado em cinco');
  });
});

test('fetchMonthTransactions: expõe payeeId e accountId para filtros por ID exato', () => {
  withTest(db => {
    db.prepare('INSERT INTO payees VALUES (?,?)').run('pay1', 'Padaria');
    insertTxn(db, { id: 'tx1', amount: -5000, date: 20260610, acct: 'acc1', payeeId: 'pay1' });
    insertTxn(db, { id: 'tx2', amount: -100, date: 20260611, acct: 'acc2' });
    db.close();

    const r = fetchTxns('2026-06');
    assert.deepEqual([r.find(t => t.id === 'tx1').payeeId, r.find(t => t.id === 'tx1').accountId], ['pay1', 'acc1']);
    assert.equal(r.find(t => t.id === 'tx2').payeeId, null);
    assert.equal(r.find(t => t.id === 'tx2').accountId, 'acc2');
  });
});

test('rotas de escrita: o id de uma linha do holerite não existe no Actual e é recusado', () => {
  withTest(db => {
    insertTxn(db, { id: 'comum', amount: -1000, date: 20260610, acct: 'acc1' });
    db.close();
    const { payslipLines } = require('../actual/holerite-lancamentos.js');
    const { fetchEditLockCode } = require('../actual/insights.js');
    const [line] = payslipLines({
      month: '2026-06', today: '2026-06-30', payslips: [], pension: 0,
      fixed: { consignado: 0, total: 4000, consignadoPrincipal: 0, consignadoSemComposicao: 0 },
      destinations: { contribuicao: [], saude: [], outro: [], investment: [] },
    });
    // Categoria, notas, favorecido e tags consultam a mesma trava antes de gravar.
    assert.equal(fetchEditLockCode(line.id), 'missing');
  });
});
