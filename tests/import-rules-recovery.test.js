'use strict';
require('./_setup');

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createProposalStore } = require('../actual/import-rules/store.js');
const { recoverFailedRollback, readBackupBudget, readSdkBudget } = require('../actual/import-rules/recovery.js');
const { transactionHash } = require('../actual/import-rules/snapshot.js');
const { captureProtectedState } = require('../actual/import-rules/backup.js');

const ORIGIN = 'acc-origem';
const DESTINATION = 'acc-destino';
const ACCOUNTS = [
  { id: ORIGIN, name: 'Conta', offbudget: 0, closed: 0, tombstone: 0 },
  { id: DESTINATION, name: 'Poupança', offbudget: 0, closed: 0, tombstone: 0 },
];
const PAYEES = [
  { id: 'payee-transfer-origin', name: 'Transferência: Conta', transfer_acct: ORIGIN, tombstone: 0 },
  { id: 'payee-transfer-destination', name: 'Transferência: Poupança', transfer_acct: DESTINATION, tombstone: 0 },
];

function sha(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function inventory(items) {
  return items.map(item => ({ id: item.id, hash: sha(canonical(item)) }));
}

/** @param {Record<string, any>} [overrides] @returns {Record<string, any>} */
function row(overrides = {}) {
  return {
    id: 'orig-1', date: 20260821, amount: -1000, account_id: ORIGIN,
    payee_id: null, notes: null, category_id: null, transferred_id: null,
    is_parent: 0, is_child: 0, cleared: 1, reconciled: 0, imported_payee: null,
    imported_id: null, schedule_id: null, ...overrides,
  };
}

function counterpartOf(original, index) {
  return row({
    id: `contrapartida-${index}`, date: original.date, amount: -original.amount,
    account_id: DESTINATION, payee_id: 'payee-transfer-origin',
    transferred_id: original.id, imported_payee: null, cleared: 0,
  });
}

function writeBackup(filePath, transactions) {
  const db = new Database(filePath);
  try {
    db.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER, closed INTEGER, tombstone INTEGER);
      CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, transfer_acct TEXT, tombstone INTEGER);
      CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER, hidden INTEGER, tombstone INTEGER);
      CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, hidden INTEGER, tombstone INTEGER);
      CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, acct TEXT, amount INTEGER,
        description TEXT, imported_description TEXT, notes TEXT, category TEXT, transferred_id TEXT,
        isParent INTEGER, isChild INTEGER, tombstone INTEGER, schedule TEXT, cleared INTEGER,
        reconciled INTEGER, financial_id TEXT, sort_order REAL);
      CREATE TABLE budget (id TEXT PRIMARY KEY);
      INSERT INTO budget(id) VALUES ('x');
    `);
    const insertAccount = db.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)');
    for (const item of ACCOUNTS) insertAccount.run(item.id, item.name, item.offbudget, item.closed, item.tombstone);
    const insertPayee = db.prepare('INSERT INTO payees VALUES (?, ?, ?, ?)');
    for (const item of PAYEES) insertPayee.run(item.id, item.name, item.transfer_acct, item.tombstone);
    const insert = db.prepare(`INSERT INTO transactions VALUES
      (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const item of transactions) {
      insert.run(item.id, item.date, item.account_id, item.amount, item.payee_id, item.imported_payee,
        item.notes, item.category_id, item.transferred_id, item.is_parent, item.is_child, item.tombstone ? 1 : 0,
        item.schedule_id, item.cleared, item.reconciled, item.imported_id, item.sort_order ?? null);
    }
  } finally {
    db.close();
  }
  return { path: filePath, sha256: crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex') };
}

function foreignRows(count) {
  return Array.from({ length: count }, (_, index) => row({
    id: `alheia-${index + 1}`, amount: -50 - index, date: 20260701 + index,
    account_id: index % 2 ? DESTINATION : ORIGIN, notes: `alheia ${index + 1}`,
  }));
}

function fixture(t, { originals = 6, rollbackAudit = false, foreign = 0, priorTombstones = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const originalRows = Array.from({ length: originals }, (_, index) => row({
    id: `orig-${index + 1}`, amount: -1000 - index,
  }));
  const counterpartRows = originalRows.map((original, index) => counterpartOf(original, index + 1));
  const others = foreignRows(foreign);
  const deadRows = Array.from({ length: priorTombstones }, (_, index) => row({
    id: `morta-${index + 1}`, amount: -7, tombstone: 1, notes: 'excluída antes',
  }));
  const state = { rows: [...structuredClone(originalRows), ...structuredClone(others), ...structuredClone(deadRows)] };
  const writes = [];
  const backupFile = path.join(dir, 'pre-application.sqlite');
  const backup = writeBackup(backupFile, state.rows);
  const backupRows = readBackupBudget(backupFile).transactions;

  const payees = structuredClone(PAYEES);
  const accounts = structuredClone(ACCOUNTS);
  const api = {
    async getAccounts() { return structuredClone(accounts); },
    async getPayees() { return structuredClone(payees); },
    async getCategoryGroups() { return []; },
    async getRules() { return []; },
    async getSchedules() { return []; },
    async getTransactions(accountId) {
      return state.rows.filter(item => item.account_id === accountId && !item.tombstone).map(item => ({
        id: item.id, date: isoDate(item.date), amount: item.amount, account: item.account_id,
        payee: item.payee_id, notes: item.notes, category: item.category_id,
        transfer_id: item.transferred_id, is_parent: Boolean(item.is_parent),
        is_child: Boolean(item.is_child), cleared: Boolean(item.cleared),
        reconciled: Boolean(item.reconciled), imported_payee: item.imported_payee,
        imported_id: item.imported_id, schedule: item.schedule_id,
      }));
    },
    async updateTransaction(transactionId, fields) {
      writes.push(`updateTransaction:${transactionId}:${JSON.stringify(fields)}`);
      const target = state.rows.find(item => item.id === transactionId);
      if (!target) throw new Error(`missing transaction ${transactionId}`);
      if (fields.payee === null) target.payee_id = null;
      if (fields.transfer_id === null) target.transferred_id = null;
    },
    async deleteTransaction(transactionId) {
      writes.push(`deleteTransaction:${transactionId}`);
      const target = state.rows.find(item => item.id === transactionId);
      if (!target) return;
      // O SDK real remove o par inteiro quando a contrapartida ainda aponta
      // para a original: é exatamente o dano que a recuperação deve evitar.
      // A exclusão é lógica (tombstone = 1), como no SDK.
      const linked = state.rows.find(item => item.id === target.transferred_id);
      if (linked) linked.tombstone = 1;
      target.tombstone = 1;
    },
    async sync() { writes.push('sync'); },
  };
  // O banco ativo reflete o estado do SDK a cada reabertura, como após o sync real.
  const writeActive = () => {
    fs.rmSync(sdk.dbPath, { force: true });
    writeBackup(sdk.dbPath, state.rows);
  };
  const sdk = {
    dbPath: path.join(dir, 'active.sqlite'),
    async stabilizeActualAPI() { writes.push('stabilize'); },
    async shutdown() { writes.push('shutdown'); },
    async loadActualAPIFromCache() { writes.push('reopen'); writeActive(); return api; },
  };
  const protectedBefore = captureProtectedState(backupFile);
  const captureState = (dbPath, captureOptions) => {
    writeActive();
    return captureProtectedState(dbPath, captureOptions);
  };
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => store.close());
  const application = store.createApplication({ proposalIds: [] });
  let audit = null;
  if (rollbackAudit) {
    store.updateApplication(application.id, { status: 'completed' });
    audit = store.createApplication({ proposalIds: [] });
    const auditPath = path.join(dir, 'rollback-audit.json');
    fs.writeFileSync(auditPath, JSON.stringify({
      version: 1, kind: 'rollback', applicationId: audit.id,
      sourceApplicationId: application.id, state: 'prepared', operations: [],
    }));
    store.updateApplication(audit.id, {
      status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED', manifestPath: auditPath,
    });
  }
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = {
    version: 1, kind: 'apply', applicationId: application.id, state: 'rolling_back',
    proposalIds: [], backup: { ...backup, size: 1, integrity: 'ok' },
    protectedBefore, schedulesBefore: [], inventories: { rules: [], payees: inventory(PAYEES), schedules: [] },
    operations: originalRows.map(original => ({
      type: 'updateTransaction', proposalIds: [], id: original.id, state: 'applied',
      beforePayee: null, afterPayee: 'payee-transfer-destination',
      beforeHash: transactionHash(backupRows.find(item => item.id === original.id)),
    })),
    createdAt: '2026-08-21T12:00:00.000Z',
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  store.updateApplication(application.id, {
    status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED',
    backupPath: backup.path, backupSha256: backup.sha256, manifestPath,
  });

  const options = {
    store, sdk,
    captureState,
    checkIntegrity: () => 'ok',
    readSnapshot: async ({ api: active }) => ({ transactions: (await readSdkBudget(active)).transactions }),
    now: () => new Date('2026-08-21T12:05:00.000Z'),
    backup: (_dbPath, tag) => { writes.push(`backup:${tag}`); return { path: path.join(dir, 'new.sqlite'), sha256: 'f'.repeat(64) }; },
  };
  state.rows.push(...counterpartRows);
  const activeRows = () => state.rows.filter(item => !item.tombstone);
  return {
    activeRows, others, deadRows,
    application, audit, manifest, manifestPath, backup, originalRows, counterpartRows, state, writes, store, sdk, options,
  };
}

function isoDate(value) {
  const text = String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

function onlyOpens(writes) {
  return writes.every(write => ['stabilize', 'shutdown', 'reopen'].includes(write));
}

test('simulação identifica as 6 contrapartidas e não escreve', async t => {
  const setup = fixture(t);
  const report = await recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk,
    ...setup.options,
  });

  assert.equal(report.applied, false);
  assert.equal(report.operations, 6);
  assert.equal(report.counterparts.length, 6);
  assert.deepEqual(report.counterparts.map(item => item.pair), setup.originalRows.map(item => item.id));
  assert.deepEqual(report.counterparts.map(item => item.account), Array(6).fill('Poupança'));
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rollback_failed');
  assert.deepEqual(setup.writes, ['stabilize', 'shutdown', 'reopen']);
  assert.equal(setup.activeRows().length, 12);
});

test('caso exato recupera as 6 contrapartidas e libera a fila', async t => {
  const setup = fixture(t);
  const report = await recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk, apply: true,
    ...setup.options,
  });

  assert.equal(report.applied, true);
  assert.deepEqual(report.deleted, setup.counterpartRows.map(item => item.id));
  assert.equal(report.application.status, 'rolled_back');
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rolled_back');
  assert.deepEqual(setup.activeRows(), setup.originalRows);
  assert.match(setup.writes[3], /^backup:pre-import-rules-recovery-/);
  assert.deepEqual(setup.writes.slice(4, 6), [
    `updateTransaction:contrapartida-1:${JSON.stringify({ payee: null, transfer_id: null })}`,
    'deleteTransaction:contrapartida-1',
  ]);
  assert.equal(setup.writes.filter(write => write.startsWith('updateTransaction:orig-')).length, 0);
  assert.equal(setup.writes.filter(write => write.startsWith('deleteTransaction:orig-')).length, 0);
  assert.equal(setup.store.createApplication({}).status, 'running');
});

test('excluir a contrapartida só é seguro depois de desfazer o vínculo', async t => {
  // Demonstra o perigo no mesmo modelo de SDK usado pela recuperação: apagar a
  // contrapartida ainda vinculada leva a original junto.
  const hazard = fixture(t);
  await hazard.sdk.stabilizeActualAPI();
  await hazard.sdk.shutdown();
  const api = await hazard.sdk.loadActualAPIFromCache();
  assert.equal(hazard.activeRows().some(item => item.id === 'orig-1'), true);
  await api.deleteTransaction('contrapartida-1');
  assert.equal(hazard.activeRows().some(item => item.id === 'orig-1'), false);

  // A recuperação desfaz o vínculo antes: a original continua idêntica.
  const setup = fixture(t);
  const originalsBefore = structuredClone(setup.originalRows);
  await recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk, apply: true,
    ...setup.options,
  });
  assert.deepEqual(setup.activeRows(), originalsBefore);
  assert.equal(setup.activeRows().length, 6);
});

test('recuperação também libera a auditoria de rollback que ficou rollback_failed', async t => {
  const setup = fixture(t, { rollbackAudit: true });
  assert.equal(setup.store.getApplication(setup.audit.id).status, 'rollback_failed');
  const report = await recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk, apply: true,
    ...setup.options,
  });

  assert.deepEqual(report.resolvedRollbacks, [setup.audit.id]);
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rolled_back');
  assert.equal(setup.store.getApplication(setup.audit.id).status, 'rolled_back');
  assert.equal(setup.store.createApplication({}).status, 'running');
});

test('contagem divergente recusa com zero escrita', async t => {
  const setup = fixture(t);
  setup.state.rows = setup.state.rows.filter(item => item.id !== 'contrapartida-6');
  await assertRefused(t, setup, 'RECOVERY_COUNTERPART_COUNT');
});

test('contrapartida editada recusa com zero escrita', async t => {
  const setup = fixture(t);
  setup.state.rows.find(item => item.id === 'contrapartida-3').notes = 'editada depois';
  await assertRefused(t, setup, 'RECOVERY_COUNTERPART_DIVERGED');
});

test('original divergente recusa com zero escrita', async t => {
  const setup = fixture(t);
  setup.state.rows.find(item => item.id === 'orig-2').notes = 'alterada depois';
  await assertRefused(t, setup, 'RECOVERY_TRANSACTION_DIVERGED');
});

test('diferença extra recusa com zero escrita', async t => {
  const setup = fixture(t);
  setup.state.rows.push(row({ id: 'sobra-estranha', account_id: DESTINATION }));
  await assertRefused(t, setup, 'RECOVERY_UNEXPECTED_TRANSACTION');
});

async function assertRefused(t, setup, code) {
  const before = setup.writes.length;
  await assert.rejects(() => recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk, apply: true,
    ...setup.options,
  }), error => /** @type {any} */ (error).code === code);
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rollback_failed');
  assert.equal(onlyOpens(setup.writes.slice(before)), true);
  assert.equal(setup.activeRows().some(item => item.id.startsWith('orig-')), true);
  assert.equal(setup.activeRows().filter(item => item.id.startsWith('contrapartida-')).length > 0
    || code === 'RECOVERY_COUNTERPART_COUNT', true);
}

function recover(setup, extra = {}) {
  return recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk, apply: true,
    ...setup.options, ...extra,
  });
}

function stillActive(setup, prefix) {
  return setup.activeRows().filter(item => item.id.startsWith(prefix)).map(item => item.id);
}

test('transações alheias, inclusive em outras contas, simulam e recuperam intactas', async t => {
  const setup = fixture(t, { foreign: 4 });
  const report = await recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk, ...setup.options,
  });
  assert.equal(report.applied, false);

  const applied = await recover(setup);
  assert.equal(applied.application.status, 'rolled_back');
  assert.deepEqual(stillActive(setup, 'alheia-'), setup.others.map(item => item.id));
  assert.deepEqual(stillActive(setup, 'contrapartida-'), []);
  assert.deepEqual(setup.activeRows().filter(item => !item.id.startsWith('alheia-')), setup.originalRows);
});

test('exclusão lógica das contrapartidas passa na liquidação e preserva tombstones prévios', async t => {
  const setup = fixture(t, { foreign: 2, priorTombstones: 2 });
  const applied = await recover(setup);
  assert.equal(applied.application.status, 'rolled_back');
  const dead = setup.state.rows.filter(item => item.tombstone).map(item => item.id).sort();
  assert.deepEqual(dead, ['contrapartida-1', 'contrapartida-2', 'contrapartida-3', 'contrapartida-4',
    'contrapartida-5', 'contrapartida-6', 'morta-1', 'morta-2']);
});

test('alheia alterada recusa antes de qualquer escrita', async t => {
  const setup = fixture(t, { foreign: 3 });
  setup.state.rows.find(item => item.id === 'alheia-2').amount = -999;
  await assertRefused(t, setup, 'RECOVERY_TRANSACTION_DIVERGED');
});

test('tombstone prévio alterado recusa antes de qualquer escrita', async t => {
  const setup = fixture(t, { priorTombstones: 1 });
  setup.state.rows.find(item => item.id === 'morta-1').tombstone = 0;
  await assertRefused(t, setup, 'RECOVERY_UNEXPECTED_TRANSACTION');
});

test('coluna fora da visão do SDK alterada recusa antes de qualquer escrita', async t => {
  const setup = fixture(t, { foreign: 1 });
  setup.state.rows.find(item => item.id === 'alheia-1').sort_order = 42;
  await assertRefused(t, setup, 'RECOVERY_STATE_DIFFERS');
});

test('contrapartida com ID presente no backup físico (tombstone) recusa', async t => {
  const setup = fixture(t, { priorTombstones: 1 });
  const revived = setup.state.rows.find(item => item.id === 'contrapartida-1');
  setup.state.rows = setup.state.rows.filter(item => item !== revived && item.id !== 'morta-1');
  setup.state.rows.push({ ...revived, id: 'morta-1' });
  await assert.rejects(() => recover(setup), error => /** @type {any} */ (error).code === 'RECOVERY_COUNTERPART_NOT_NEW');
  assert.equal(setup.writes.some(write => write.startsWith('deleteTransaction')), false);
});

test('exclusão sem efeito no banco falha na pós-verificação e mantém o bloqueio', async t => {
  const setup = fixture(t, { foreign: 2 });
  const { sdk } = setup;
  const reopen = sdk.loadActualAPIFromCache;
  sdk.loadActualAPIFromCache = async () => {
    const api = await reopen();
    api.deleteTransaction = async transactionId => { setup.writes.push(`deleteTransaction:${transactionId}`); };
    return api;
  };
  await assert.rejects(() => recover(setup), error => /** @type {any} */ (error).code?.startsWith('RECOVERY_'));
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rollback_failed');
});

test('contrapartida excluída que sobra em outra linha do banco recusa na pós-verificação', async t => {
  const setup = fixture(t, { foreign: 2 });
  const { sdk } = setup;
  const reopen = sdk.loadActualAPIFromCache;
  sdk.loadActualAPIFromCache = async () => {
    const api = await reopen();
    const remove = api.deleteTransaction;
    api.deleteTransaction = async transactionId => {
      await remove(transactionId);
      setup.state.rows.find(item => item.id === 'alheia-1').notes = 'efeito colateral';
    };
    return api;
  };
  await assert.rejects(() => recover(setup), error => /** @type {any} */ (error).code?.startsWith('RECOVERY_'));
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rollback_failed');
});

test('readBackupBudget lê o backup com o esquema físico real do Actual', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-schema-'));
  const backupPath = path.join(dir, 'db.sqlite');
  const db = new Database(backupPath);
  try {
    db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
    db.exec(`
      INSERT INTO accounts(id, name, offbudget, closed, tombstone) VALUES ('conta', 'Conta', 0, 0, 0);
      INSERT INTO transactions(id, acct, amount, date, financial_id, tombstone)
        VALUES ('t1', 'conta', -100, 20260701, 'importado-1', 0),
               ('t2', 'conta', -200, 20260702, NULL, 1);
    `);
  } finally {
    db.close();
  }
  const budget = readBackupBudget(backupPath);
  assert.equal(budget.transactions.length, 1);
  assert.equal(budget.transactions[0].imported_id, 'importado-1');
  assert.deepEqual(budget.physicalIds.sort(), ['t1', 't2']);
});

// Retomada: o processo caiu depois que as exclusões persistiram e antes da liquidação.
async function interruptAfterDeletes(t, options) {
  const setup = fixture(t, options);
  setup.options.readSnapshot = async () => { throw new Error('queda simulada antes da liquidação'); };
  await assert.rejects(() => recover(setup), /queda simulada/);
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rollback_failed');
  assert.deepEqual(stillActive(setup, 'contrapartida-'), []);
  assert.equal(setup.state.rows.filter(item => item.id.startsWith('contrapartida-') && item.tombstone === 1).length,
    setup.counterpartRows.length);
  setup.options.readSnapshot = async ({ api: active }) => ({ transactions: (await readSdkBudget(active)).transactions });
  setup.writes.length = 0;
  return setup;
}

function journalFile(setup) {
  return `${setup.backup.path}.recovery.manifest.json`;
}

test('retoma a recuperação interrompida depois das exclusões e libera a fila', async t => {
  const setup = await interruptAfterDeletes(t, { foreign: 3, priorTombstones: 1 });
  const applied = await recover(setup);
  assert.equal(applied.application.status, 'rolled_back');
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rolled_back');
  assert.equal(setup.writes.some(write => /^(updateTransaction|deleteTransaction)/.test(write)), false);
  assert.equal(JSON.parse(fs.readFileSync(journalFile(setup), 'utf8')).state, 'completed');
});

test('retomada só simulada não escreve nem altera a aplicação', async t => {
  const setup = await interruptAfterDeletes(t);
  const report = await recoverFailedRollback({
    applicationId: setup.application.id, store: setup.store, sdk: setup.sdk, ...setup.options,
  });
  assert.equal(report.applied, false);
  assert.equal(onlyOpens(setup.writes), true);
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rollback_failed');
});

test('retomada repetida após a conclusão não muda nada', async t => {
  const setup = await interruptAfterDeletes(t, { foreign: 2 });
  await recover(setup);
  const rows = structuredClone(setup.state.rows);
  setup.writes.length = 0;
  await assert.rejects(() => recover(setup), error => /** @type {any} */ (error).code === 'APPLICATION_NOT_RECOVERABLE');
  assert.deepEqual(setup.writes, []);
  assert.deepEqual(setup.state.rows, rows);
});

test('retomada interrompida de novo pode ser repetida', async t => {
  const setup = await interruptAfterDeletes(t);
  const good = setup.options.readSnapshot;
  setup.options.readSnapshot = async () => { throw new Error('segunda queda'); };
  await assert.rejects(() => recover(setup), /segunda queda/);
  setup.options.readSnapshot = good;
  const applied = await recover(setup);
  assert.equal(applied.application.status, 'rolled_back');
});

async function assertResumeRefused(t, mutate, code) {
  const setup = await interruptAfterDeletes(t, { foreign: 2 });
  mutate(setup);
  const rows = structuredClone(setup.state.rows);
  await assert.rejects(() => recover(setup), error => /** @type {any} */ (error).code === code);
  assert.equal(setup.store.getApplication(setup.application.id).status, 'rollback_failed');
  assert.equal(onlyOpens(setup.writes), true);
  assert.deepEqual(setup.state.rows, rows);
}

function editJournal(setup, edit) {
  const journal = JSON.parse(fs.readFileSync(journalFile(setup), 'utf8'));
  edit(journal);
  fs.writeFileSync(journalFile(setup), JSON.stringify(journal));
}

test('retomada sem diário recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => fs.rmSync(journalFile(setup)), 'RECOVERY_COUNTERPART_COUNT');
});

test('diário de outra aplicação recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => editJournal(setup, journal => { journal.sourceApplicationId = 'outra'; }),
    'RECOVERY_JOURNAL_INVALID');
});

test('diário com contrapartida a menos recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => editJournal(setup, journal => { journal.counterparts.pop(); }),
    'RECOVERY_JOURNAL_INVALID');
});

test('diário com ID que o banco não tem como excluído recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => editJournal(setup, journal => { journal.counterparts[0].id = 'alheia-1'; }),
    'RECOVERY_JOURNAL_DIVERGED');
});

test('diário com ID inexistente no banco recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => editJournal(setup, journal => { journal.counterparts[0].id = 'fantasma'; }),
    'RECOVERY_JOURNAL_DIVERGED');
});

test('retomada com contrapartida do diário ainda ativa recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => {
    setup.state.rows.find(item => item.id === 'contrapartida-1').tombstone = 0;
  }, 'RECOVERY_JOURNAL_DIVERGED');
});

test('retomada com transação alheia alterada recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => {
    setup.state.rows.find(item => item.id === 'alheia-1').amount = -999;
  }, 'RECOVERY_TRANSACTION_DIVERGED');
});

test('retomada com diferença física fora da visão do SDK recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => {
    setup.state.rows.find(item => item.id === 'alheia-1').sort_order = 42;
  }, 'RECOVERY_STATE_DIFFERS');
});

test('retomada com transação nova não explicada recusa sem escrever', async t => {
  await assertResumeRefused(t, setup => {
    setup.state.rows.push(row({ id: 'sobra-estranha', account_id: DESTINATION }));
  }, 'RECOVERY_UNEXPECTED_TRANSACTION');
});

test('retomada no esquema físico real do Actual', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-resume-schema-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  try {
    db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
    db.exec(`
      INSERT INTO accounts(id, name, offbudget, closed, tombstone) VALUES ('conta', 'Conta', 0, 0, 0);
      INSERT INTO transactions(id, acct, amount, date, tombstone, transferred_id, description)
        VALUES ('c1', 'conta', 100, 20260701, 1, NULL, NULL),
               ('c2', 'conta', 200, 20260702, 1, 'o2', NULL),
               ('c3', 'conta', 300, 20260703, 0, NULL, NULL);
    `);
  } finally {
    db.close();
  }
  const { counterpartStates } = require('../actual/import-rules/recovery.js');
  assert.deepEqual(counterpartStates(dbPath, ['c1', 'c2', 'c3', 'c4']),
    { c1: 'deleted', c2: 'linked', c3: 'active', c4: 'missing' });
});
