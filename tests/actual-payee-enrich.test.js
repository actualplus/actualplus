'use strict';
require('./_setup');

const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

// ─── extractPayeeCandidates ───────────────────────────────────────────────────

function setupCandidatesDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-payee-enrich-'));
  const dbPath = path.join(tmpDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, notes TEXT, description TEXT, category TEXT,
      acct TEXT, isParent INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      transferred_id TEXT
    );
    CREATE TABLE accounts (id TEXT, name TEXT);
  `);
  return { tmpDir, dbPath, db };
}

function withCandidatesTest(fn) {
  const { tmpDir, dbPath, db } = setupCandidatesDb();
  delete require.cache[require.resolve('../config/config.js')];
  const freshConfig = require('../config/config.js');
  const origAccounts     = freshConfig.actualBudget.accounts;
  const origDirectDbPath = freshConfig.actualBudget.directDbPath;
  freshConfig.actualBudget.directDbPath = dbPath;

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/payee-enrich.js')];
  const payeeEnrich = require('../actual/payee-enrich.js');

  try {
    return fn(payeeEnrich, db, freshConfig);
  } finally {
    db.close();
    freshConfig.actualBudget.accounts     = origAccounts;
    freshConfig.actualBudget.directDbPath = origDirectDbPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/payee-enrich.js')];
    delete require.cache[require.resolve('../config/config.js')];
  }
}

// YYYYMMDD de hoje/ontem, usado para gerar datas nas fixtures.
function todayInt() {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}
function yesterdayInt() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

test('extractPayeeCandidates: inclui só transação de hoje, sem payee, sem categoria, com notes, fora do ruído e fora do prefixo colado', () => {
  withCandidatesTest(({ extractPayeeCandidates }, db, freshConfig) => {
    db.prepare('INSERT INTO accounts VALUES (?,?)').run('acc1', 'Cartão Visa A');
    freshConfig.actualBudget.accounts = [{ id: 'acc1', name: 'Cartão Visa A' }];
    const today = todayInt();

    const insert = db.prepare(
      'INSERT INTO transactions (id, amount, date, notes, description, category, acct) VALUES (?,?,?,?,?,?,?)'
    );
    insert.run('t-candidato', -5000, today, 'CHURRASCARIA BETA', null, null, 'acc1');            // candidato real
    insert.run('t-com-payee', -3000, today, 'MERCADO EXEMPLO', 'payee-1', null, 'acc1');  // já tem payee → fora
    insert.run('t-categorizada', -4000, today, 'JA CATEGORIZADA', null, 'cat-1', 'acc1');  // já categorizada → fora
    insert.run('t-ruido',     -100,  today, 'SAQUE DINHEIRO ATM AG', null, null, 'acc1');  // ruído bancário → fora
    insert.run('t-prefixo',   -6100, today, 'DL*UberRides', null, null, 'acc1');           // Camada 1 já cobre → fora
    insert.run('t-sem-notes', -200,  today, '', null, null, 'acc1');                       // notes vazio → fora
    insert.run('t-ontem', -700, yesterdayInt(), 'COMPRA DE ONTEM', null, null, 'acc1');    // transação passada → fora

    const candidates = extractPayeeCandidates();
    assert.deepEqual(candidates.map(c => c.id), ['t-candidato']);
    assert.equal(candidates[0].account, 'Cartão Visa A');
    assert.equal(candidates[0].notes, 'CHURRASCARIA BETA');
  });
});

test('extractPayeeCandidates: nunca inclui transação de dia diferente de hoje (passada ou futura)', () => {
  withCandidatesTest(({ extractPayeeCandidates }, db, freshConfig) => {
    db.prepare('INSERT INTO accounts VALUES (?,?)').run('acc1', 'Cartão Visa A');
    freshConfig.actualBudget.accounts = [{ id: 'acc1', name: 'Cartão Visa A' }];

    db.prepare('INSERT INTO transactions (id, amount, date, notes, description, acct) VALUES (?,?,?,?,?,?)')
      .run('t-antigo', -5000, 20200101, 'MERCADO ANTIGO', null, 'acc1');

    const candidates = extractPayeeCandidates();
    assert.equal(candidates.length, 0);
  });
});

test('extractPayeeCandidates: transação tombstoned não aparece', () => {
  withCandidatesTest(({ extractPayeeCandidates }, db, freshConfig) => {
    db.prepare('INSERT INTO accounts VALUES (?,?)').run('acc1', 'Cartão Visa A');
    freshConfig.actualBudget.accounts = [{ id: 'acc1', name: 'Cartão Visa A' }];
    const today = todayInt();

    db.prepare('INSERT INTO transactions (id, amount, date, notes, description, acct, tombstone) VALUES (?,?,?,?,?,?,?)')
      .run('t-apagado', -5000, today, 'LOJA X', null, 'acc1', 1);

    const candidates = extractPayeeCandidates();
    assert.equal(candidates.length, 0);
  });
});

// ─── applyPayeeSuggestions ─────────────────────────────────────────────────────

function loadPayeeEnrichWithMockApi(mockApi) {
  const tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-payee-apply-'));
  const dataDir = path.join(tmpDir, 'actual-budget');
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.AB_DATA_DIR = dataDir;
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/payee-enrich.js')]; } catch {}
  const apiPath = require.resolve('@actual-app/api');
  const base = {
    init: async () => {}, downloadBudget: async () => {},
    shutdown: async () => {}, getBudgets: async () => [],
  };
  /** @type {any} */
  const cacheEntry = { exports: { ...base, ...mockApi } };
  require.cache[apiPath] = cacheEntry;
  const sdk         = require('../actual/sdk.js');
  const payeeEnrich = require('../actual/payee-enrich.js');
  return { sdk, payeeEnrich, apiPath, tmpDir };
}

function cleanupPayeeEnrich(apiPath, tmpDir) {
  try { delete require.cache[apiPath]; } catch {}
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/payee-enrich.js')]; } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

test('applyPayeeSuggestions: reusa payee existente (case-insensitive), sem createPayee', async () => {
  const updates = [];
  const created = [];
  let syncCalls = 0;
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees:        async () => [{ id: 'p1', name: 'Mercado Exemplo' }],
    createPayee:      async (p) => { created.push(p); return 'p-new'; },
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => { syncCalls++; },
  });
  sdk.configure({ dryRun: false });

  const res = await payeeEnrich.applyPayeeSuggestions([
    { id: 't1', payeeName: 'MERCADO EXEMPLO' },
  ]);

  assert.equal(res.applied.length, 1);
  assert.equal(res.skipped.length, 0);
  assert.equal(created.length, 0, 'não deve criar payee que já existe (case-insensitive)');
  assert.deepEqual(updates[0], { id: 't1', fields: { payee: 'p1' } });
  assert.equal(syncCalls, 1);
  cleanupPayeeEnrich(apiPath, tmpDir);
});

test('applyPayeeSuggestions: payee novo → createPayee seguido de updateTransaction', async () => {
  const created = [];
  const updates = [];
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees:        async () => [],
    createPayee:      async (p) => { created.push(p); return 'p-new'; },
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await payeeEnrich.applyPayeeSuggestions([
    { id: 't1', payeeName: 'Churrascaria Beta' },
  ]);

  assert.equal(res.applied.length, 1);
  assert.equal(created.length, 1);
  assert.equal(created[0].name, 'Churrascaria Beta');
  assert.deepEqual(updates[0], { id: 't1', fields: { payee: 'p-new' } });
  cleanupPayeeEnrich(apiPath, tmpDir);
});

test('applyPayeeSuggestions: pula item sem id ou payeeName vazio', async () => {
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees:        async () => [],
    createPayee:      async () => { throw new Error('não deveria criar'); },
    updateTransaction: async () => { throw new Error('não deveria gravar'); },
  });
  sdk.configure({ dryRun: false });

  const res = await payeeEnrich.applyPayeeSuggestions([
    { id: '',   payeeName: 'Loja' },
    { id: 't1', payeeName: '   ' },
    { id: 't2', payeeName: undefined },
  ]);

  assert.equal(res.applied.length, 0);
  assert.equal(res.skipped.length, 3);
  cleanupPayeeEnrich(apiPath, tmpDir);
});

test('applyPayeeSuggestions: dry-run não grava nem sincroniza, mas resolve applied', async () => {
  let writes = 0;
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees:        async () => [{ id: 'p1', name: 'Uber' }],
    createPayee:      async () => { writes++; },
    updateTransaction: async () => { writes++; },
    sync: async () => { writes++; },
  });
  sdk.configure({ dryRun: true });

  const res = await payeeEnrich.applyPayeeSuggestions([{ id: 't1', payeeName: 'Uber' }]);
  assert.equal(res.dryRun, true);
  assert.equal(res.applied.length, 1);
  assert.equal(res.applied[0].payeeId, 'p1');
  assert.equal(writes, 0, 'dry-run não deve gravar nada de fato');
  cleanupPayeeEnrich(apiPath, tmpDir);
});

test('applyPayeeSuggestions: erro ao gravar move item para skipped e não interrompe os demais', async () => {
  const updates = [];
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees:        async () => [],
    createPayee:      async (p) => (p.name === 'Falha' ? Promise.reject(new Error('boom')) : 'p-ok'),
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await payeeEnrich.applyPayeeSuggestions([
    { id: 't1', payeeName: 'Falha' },
    { id: 't2', payeeName: 'OK Loja' },
  ]);

  assert.equal(res.applied.length, 1);
  assert.equal(res.applied[0].id, 't2');
  assert.equal(res.skipped.length, 1);
  assert.ok(res.skipped[0].reason.includes('erro'));
  cleanupPayeeEnrich(apiPath, tmpDir);
});

test('applyPayeeSuggestions: lista vazia → no-op sem carregar SDK', async () => {
  let loaded = false;
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees: async () => { loaded = true; return []; },
  });
  sdk.configure({ dryRun: false });
  const res = await payeeEnrich.applyPayeeSuggestions([]);
  assert.equal(res.applied.length, 0);
  assert.equal(loaded, false, 'não deve tocar o SDK para lista vazia');
  cleanupPayeeEnrich(apiPath, tmpDir);
});

test('revisão recusa destino de transferência sem criar favorecido ou contrapartida', async t => {
  const writes = [];
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees: async () => [{ id: 'transfer', name: 'Poupança', transfer_acct: 'account' }],
    createPayee: async value => { writes.push(value); },
    updateTransaction: async (...args) => { writes.push(args); },
  });
  t.after(() => cleanupPayeeEnrich(apiPath, tmpDir));
  sdk.configure({ dryRun: false });
  const result = await payeeEnrich.applyPayeeSuggestions([{ id: 'tx', payeeName: 'POUPANCA' }]);
  assert.equal(result.skipped.length, 1);
  assert.deepEqual(writes, []);
});

test('revisão devolve gravação local quando o sync falha', async t => {
  const { sdk, payeeEnrich, apiPath, tmpDir } = loadPayeeEnrichWithMockApi({
    getPayees: async () => [{ id: 'store', name: 'Loja' }],
    updateTransaction: async () => {},
    sync: async () => { throw new Error('offline'); },
  });
  t.after(() => cleanupPayeeEnrich(apiPath, tmpDir));
  sdk.configure({ dryRun: false });
  const result = await payeeEnrich.applyPayeeSuggestions([{ id: 'tx', payeeName: 'Loja' }]);
  assert.equal(result.applied[0].id, 'tx');
  assert.equal(result.syncPending, true);
});
