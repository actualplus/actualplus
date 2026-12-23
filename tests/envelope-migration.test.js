'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  PREPARE_CONFIRMATION,
  SWITCH_CONFIRMATION,
  FINALIZE_CONFIRMATION,
  APPLY_CONFIRMATION,
  PRODUCTION_APPLY_CONFIRMATION,
  captureFinancialSnapshot,
  scaffoldPlan,
  validatePlan,
  prepareWorkspace,
  verifyStage,
  hydrateCheckpointBaseline,
  templatePriority,
  applyApprovedPlan,
  finalizeEnvelopeOpening,
  applyPlanToConfiguredBudget,
  exportPackage,
  prepareNamedImportArchive,
  importCopy,
  switchLoadedCopyToEnvelope,
  openingResetTargets,
  sdkSnapshotFromBudgetMonth,
} = require('../scripts/envelope-migration.js');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-envelope-migration-'));
  const dbPath = path.join(dir, 'source.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
    INSERT INTO preferences VALUES ('budgetType', 'tracking');
    CREATE TABLE category_groups (
      id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, sort_order REAL DEFAULT 0
    );
    INSERT INTO category_groups VALUES ('g-exp', 'Alimentação', 0, 0, 1);
    INSERT INTO category_groups VALUES ('g-debt', 'Dívidas', 0, 0, 2);
    INSERT INTO category_groups VALUES ('g-inc', 'Receitas', 1, 0, 3);
    CREATE TABLE categories (
      id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0,
      sort_order REAL DEFAULT 0
    );
    INSERT INTO categories VALUES ('cat-market', 'Mercado', 'g-exp', 0, 1);
    INSERT INTO categories VALUES ('cat-rest', 'Restaurante', 'g-exp', 0, 2);
    INSERT INTO categories VALUES ('cat-income', 'Salário', 'g-inc', 0, 3);
    CREATE TABLE notes (id TEXT PRIMARY KEY, note TEXT);
    INSERT INTO notes VALUES ('cat-market', '#template-1 1000');
    INSERT INTO notes VALUES ('cat-rest', '#template-40 200\n#template remainder');
    INSERT INTO notes VALUES ('cat-income', '#template schedule Salário');
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order REAL DEFAULT 0
    );
    INSERT INTO accounts VALUES ('a-cash', 'Conta', 0, 0, 0, 1);
    INSERT INTO accounts VALUES ('a-card', 'Cartão', 0, 0, 0, 2);
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY, acct TEXT, amount INTEGER, category TEXT, date INTEGER,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0
    );
    INSERT INTO transactions VALUES ('t-cash', 'a-cash', 100000, 'cat-income', 20260810, 0, 0);
    INSERT INTO transactions VALUES ('t-card', 'a-card', -50000, 'cat-rest', 20260815, 0, 0);
    CREATE TABLE reflect_budgets (id TEXT PRIMARY KEY, category TEXT, month INTEGER, amount INTEGER);
    INSERT INTO reflect_budgets VALUES ('r1', 'cat-market', 202608, 100000);
    CREATE TABLE zero_budgets (id TEXT PRIMARY KEY, category TEXT, month INTEGER, amount INTEGER);
  `);
  db.close();
  return { dir, dbPath };
}

function approvePlan(plan) {
  plan.approvals.financialModel = true;
  for (const debt of plan.decisions.debts) {
    debt.strategy = 'carrying-debt';
    debt.categoryName = 'Dívida Cartão';
    debt.rollover = true;
    debt.approved = true;
  }
  for (const item of plan.decisions.templatePriorities) {
    item.approvedPriority = item.observedPriority;
  }
  for (const item of plan.decisions.dailyPool) item.approved = true;
  return plan;
}

test('scaffold não contém segredos e bloqueia decisões financeiras não aprovadas', t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = scaffoldPlan(dbPath);

  assert.equal(plan.source.expectedMode, 'tracking');
  assert.equal(plan.decisions.debts.length, 1);
  assert.equal(plan.decisions.debts[0].accountName, 'Cartão');
  assert.deepEqual(plan.decisions.templatePriorities.map(item => [item.categoryName, item.observedPriority]),
    [['Mercado', 1], ['Restaurante', 40]]);
  assert.deepEqual(plan.decisions.dailyPool.map(item => item.categoryName), ['Restaurante']);
  assert.equal(JSON.stringify(plan).includes('test-password'), false);

  const validation = validatePlan(plan, dbPath);
  assert.equal(validation.ok, false);
  assert.ok(validation.blockers.includes('financial_model_not_approved'));
  assert.ok(validation.blockers.some(item => item.startsWith('debt_strategy_unresolved:')));
  assert.ok(validation.blockers.some(item => item.startsWith('template_priority_not_approved:')));
  assert.ok(validation.blockers.includes('daily_pool_not_approved'));
});

test('plano valida abertura consecutiva e reset calcula orçamento que zera saldos', t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  plan.decisions.opening = {
    approved: true,
    resetMonth: '2026-08',
    startMonth: '2026-09',
    allocations: [
      { categoryName: 'Dívida Cartão', amount: -50000, approved: true },
      { categoryId: 'cat-market', categoryName: 'Mercado', amount: 100000, approved: true },
    ],
  };
  assert.deepEqual(validatePlan(plan, dbPath).blockers, []);

  const month = {
    toBudget: 0,
    categoryGroups: [{ is_income: false, categories: [
      { id: 'one', name: 'Um', budgeted: 100, balance: 25, spent: -75 },
      { id: 'two', name: 'Dois', budgeted: 10, balance: -5, spent: -15 },
      { id: 'zero', name: 'Zero', budgeted: 0, balance: 0, spent: 0 },
    ] }],
  };
  assert.deepEqual(openingResetTargets(month).map(item => [item.categoryId, item.amount]), [
    ['one', 75], ['two', 15],
  ]);
  assert.deepEqual(sdkSnapshotFromBudgetMonth(month, '2026-08').categories
    .map(item => [item.id, item.balance]), [['one', 25], ['two', -5], ['zero', 0]]);

  plan.decisions.opening.startMonth = '2026-10';
  assert.ok(validatePlan(plan, dbPath).blockers.includes('opening_months_not_consecutive'));
  plan.decisions.opening.startMonth = '2026-09';
  plan.decisions.opening.allocations[1].amount = -1;
  assert.ok(validatePlan(plan, dbPath).blockers
    .some(item => item.startsWith('negative_opening_allocation_not_debt:')));
});

test('prepare é dry-run por padrão e cria cópia consistente somente com confirmação', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  const workspace = path.join(dir, 'homologacao');

  const dryRun = await prepareWorkspace({ plan, sourceDb: dbPath, workspace });
  assert.equal(dryRun.passed, true);
  assert.equal(dryRun.applied, false);
  assert.equal(fs.existsSync(workspace), false);

  const missingConfirmation = await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true,
  });
  assert.equal(missingConfirmation.passed, false);
  assert.ok(missingConfirmation.blockers.includes('confirmation_token_missing'));
  assert.equal(fs.existsSync(workspace), false);

  const applied = await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  assert.equal(applied.passed, true);
  assert.equal(applied.applied, true);
  assert.equal(fs.statSync(path.join(workspace, 'plan.json')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(workspace, 'checkpoint.json')).mode & 0o777, 0o600);
  assert.equal(captureFinancialSnapshot(dbPath).mode, 'tracking');
  assert.equal(captureFinancialSnapshot(path.join(workspace, 'db.sqlite')).mode, 'tracking');
});

test('export-package gera ZIP importável restrito e recusa origem divergente', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  const archive = Buffer.from('PK\x03\x04db.sqlite\0metadata.json\0actual-export');
  const balances = new Map([['a-cash', 100000], ['a-card', -50000]]);
  const api = {
    getPreferences: async () => ({ budgetType: 'tracking' }),
    getAccounts: async () => [
      { id: 'a-card', offbudget: false, closed: false },
      { id: 'a-cash', offbudget: false, closed: false },
    ],
    getAccountBalance: async (id, cutoff) => {
      assert.ok(cutoff instanceof Date);
      assert.equal(cutoff.getFullYear(), 9999);
      return balances.get(id);
    },
    exportBudget: async () => new Uint8Array(archive),
  };
  const out = path.join(dir, 'orcamento-envelope-base.actual.zip');

  const report = await exportPackage({ plan, sourceDb: dbPath, out, api });
  assert.equal(report.passed, true);
  assert.equal(report.stage, 'export-package');
  assert.equal(report.sourceMode, 'tracking');
  assert.equal(report.sha256.length, 64);
  assert.deepEqual(fs.readFileSync(out), archive);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.equal(captureFinancialSnapshot(dbPath).mode, 'tracking');

  await assert.rejects(() => exportPackage({ plan, sourceDb: dbPath,
    out: path.join(dir, 'divergente.zip'),
    api: { ...api, getAccountBalance: async () => 0 },
  }), /não corresponde ao banco de origem/);
  assert.equal(fs.existsSync(path.join(dir, 'divergente.zip')), false);
  await assert.rejects(() => exportPackage({ plan, sourceDb: dbPath,
    out: path.join(dir, 'envelope.zip'),
    api: { ...api, getPreferences: async () => ({ budgetType: 'envelope' }) },
  }), /não está em Tracking/);
});

test('import-copy remove identidade da origem, renomeia e exige Sync ID distinto', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  const zip = new AdmZip();
  zip.addFile('db.sqlite', Buffer.from('sqlite-fixture'));
  zip.addFile('metadata.json', Buffer.from(JSON.stringify({
    id: 'source-local', budgetName: 'Finanças', groupId: 'source-group',
    cloudFileId: 'source-cloud', lastUploaded: '2026-08-30',
  })));
  const packageFile = path.join(dir, 'source.actual.zip');
  fs.writeFileSync(packageFile, zip.toBuffer());

  const prepared = prepareNamedImportArchive(fs.readFileSync(packageFile), 'Finanças Envelope Homologação');
  assert.equal(prepared.metadata.budgetName, 'Finanças Envelope Homologação');
  assert.equal(prepared.metadata.groupId, undefined);
  assert.equal(prepared.metadata.cloudFileId, undefined);
  assert.notEqual(prepared.metadata.id, 'source-local');

  const balances = new Map([['a-cash', 100000], ['a-card', -50000]]);
  let imported = false;
  let published = false;
  let localGroupId = 'stale-copy-group';
  const api = {
    getPreferences: async () => ({ budgetType: 'tracking' }),
    getAccounts: async () => [
      { id: 'a-card', offbudget: false, closed: false },
      { id: 'a-cash', offbudget: false, closed: false },
    ],
    getAccountBalance: async id => balances.get(id),
    getBudgets: async () => [
      { name: 'Finanças', groupId: 'source-group', state: 'remote' },
      ...(imported ? [{ id: 'copy-local', name: 'Finanças Envelope Homologação',
        groupId: localGroupId }] : []),
      ...(published ? [{ name: 'Finanças Envelope Homologação', groupId: 'new-copy-group',
        state: 'remote' }] : []),
    ],
    importBudget: async buffer => {
      const importedZip = new AdmZip(Buffer.from(buffer));
      const metadata = JSON.parse(importedZip.readAsText('metadata.json'));
      assert.equal(metadata.budgetName, 'Finanças Envelope Homologação');
      assert.equal(metadata.groupId, undefined);
      imported = true;
      return { id: 'copy-local' };
    },
    sync: async () => null,
    loadBudget: async id => assert.equal(id, 'copy-local'),
    internal: {
      send: async (method, fields) => {
        if (method === 'close-budget') return null;
        if (method === 'save-prefs') {
          assert.equal(fields.groupId, null);
          assert.equal(fields.cloudFileId, null);
          localGroupId = null;
          return 'ok';
        }
        assert.equal(method, 'upload-budget');
        assert.equal(fields.id, 'copy-local');
        published = true;
        return {};
      },
    },
  };
  const report = await importCopy({
    plan, sourceDb: dbPath, packageFile, budgetName: 'Finanças Envelope Homologação',
    sourceBudgetName: 'Finanças', api,
  });
  assert.equal(report.passed, true);
  assert.equal(report.sourceGroupId, 'source-group');
  assert.equal(report.copyGroupId, 'new-copy-group');
  assert.equal(report.distinctSyncId, true);
  assert.equal(report.remote, true);
});

test('verify cobre troca vazia, financiamento, negativos inesperados e rollback', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  const workspace = path.join(dir, 'homologacao');
  await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  const copyPath = path.join(workspace, 'db.sqlite');
  const checkpoint = JSON.parse(fs.readFileSync(path.join(workspace, 'checkpoint.json'), 'utf8'));

  const envelope = new Database(copyPath);
  envelope.prepare("UPDATE preferences SET value='envelope' WHERE id='budgetType'").run();
  envelope.exec("INSERT INTO categories VALUES ('cat-debt', 'Dívida Cartão', 'g-debt', 0, 1)");
  envelope.close();

  const switched = verifyStage({ plan, checkpoint, dbPath: copyPath, stage: 'switched' });
  assert.equal(switched.passed, true);
  assert.equal(switched.budget.envelopeRows, 0);

  const noSnapshot = verifyStage({ plan, checkpoint, dbPath: copyPath, stage: 'funded' });
  assert.equal(noSnapshot.passed, false);
  assert.ok(noSnapshot.blockers.includes('envelope_budget_rows_missing'));
  assert.ok(noSnapshot.blockers.includes('sdk_snapshot_required'));

  const fundedDb = new Database(copyPath);
  fundedDb.exec("INSERT INTO zero_budgets VALUES ('z1', 'cat-market', 202608, 100000)");
  fundedDb.close();
  const sdkSnapshot = {
    mode: 'envelope', available: true, toBudget: 0,
    categories: [
      { id: 'cat-market', balance: 80000 },
      { id: 'cat-rest', balance: 20000 },
      { id: 'cat-debt', balance: -50000 },
    ],
  };
  const funded = verifyStage({ plan, checkpoint, dbPath: copyPath, stage: 'funded', sdkSnapshot });
  assert.equal(funded.passed, true);

  const unexpected = verifyStage({
    plan, checkpoint, dbPath: copyPath, stage: 'funded',
    sdkSnapshot: { ...sdkSnapshot, categories: [...sdkSnapshot.categories,
      { id: 'cat-unplanned', balance: -1 }] },
  });
  assert.equal(unexpected.passed, false);
  assert.ok(unexpected.blockers.includes('unexpected_negative_envelope:cat-unplanned'));

  const rolledBack = new Database(copyPath);
  rolledBack.prepare("UPDATE preferences SET value='tracking' WHERE id='budgetType'").run();
  rolledBack.close();
  const rollback = verifyStage({ plan, checkpoint, dbPath: copyPath, stage: 'rollback' });
  assert.equal(rollback.passed, true);
});

test('verify aceita somente a mudança off-budget aprovada no plano', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  plan.decisions.debts[0].strategy = 'move-off-budget';
  plan.decisions.debts[0].categoryName = '';
  plan.decisions.debts[0].rollover = false;
  const workspace = path.join(dir, 'homologacao');
  await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  const copyPath = path.join(workspace, 'db.sqlite');
  const checkpoint = JSON.parse(fs.readFileSync(path.join(workspace, 'checkpoint.json'), 'utf8'));
  const copy = new Database(copyPath);
  copy.prepare("UPDATE preferences SET value='envelope' WHERE id='budgetType'").run();
  copy.prepare("UPDATE accounts SET offbudget=1 WHERE id='a-card'").run();
  copy.close();

  const approved = verifyStage({ plan, checkpoint, dbPath: copyPath, stage: 'switched' });
  assert.equal(approved.passed, true);
  const legacyCheckpoint = structuredClone(checkpoint);
  delete legacyCheckpoint.baseline.accounts.states;
  delete legacyCheckpoint.baseline.accounts.balancesSha256;
  const hydrated = hydrateCheckpointBaseline(legacyCheckpoint, dbPath);
  assert.equal(Array.isArray(hydrated.baseline.accounts.states), true);
  assert.equal(verifyStage({ plan, checkpoint: hydrated, dbPath: copyPath, stage: 'switched' }).passed, true);

  const unexpectedDb = new Database(copyPath);
  unexpectedDb.prepare("UPDATE accounts SET offbudget=1 WHERE id='a-cash'").run();
  unexpectedDb.close();
  const unexpected = verifyStage({ plan, checkpoint, dbPath: copyPath, stage: 'switched' });
  assert.equal(unexpected.passed, false);
  assert.ok(unexpected.blockers.includes('accountBalancesUnchanged'));
});

test('switch-copy usa mutações sincronizadas, move somente conta aprovada e passa o gate switched', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  plan.decisions.debts[0].strategy = 'move-off-budget';
  plan.decisions.debts[0].categoryName = '';
  plan.decisions.debts[0].rollover = false;
  const workspace = path.join(dir, 'homologacao');
  await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  const copyPath = path.join(workspace, 'db.sqlite');
  const checkpoint = JSON.parse(fs.readFileSync(path.join(workspace, 'checkpoint.json'), 'utf8'));
  const balances = new Map([['a-cash', 100000], ['a-card', -50000]]);
  const api = {
    getAccounts: async () => {
      const db = new Database(copyPath, { readonly: true });
      try { return db.prepare('SELECT id,offbudget,closed FROM accounts WHERE tombstone=0').all(); }
      finally { db.close(); }
    },
    getAccountBalance: async id => balances.get(id),
    updateAccount: async (id, fields) => {
      const db = new Database(copyPath);
      try { db.prepare('UPDATE accounts SET offbudget=? WHERE id=?').run(fields.offbudget ? 1 : 0, id); }
      finally { db.close(); }
    },
    sync: async () => null,
    getPreferences: async () => {
      const db = new Database(copyPath, { readonly: true });
      try { return { budgetType: db.prepare("SELECT value FROM preferences WHERE id='budgetType'").pluck().get() }; }
      finally { db.close(); }
    },
    internal: {
      send: async (method, fields) => {
        assert.equal(method, 'preferences/save');
        const db = new Database(copyPath);
        try { db.prepare('UPDATE preferences SET value=? WHERE id=?').run(fields.value, fields.id); }
        finally { db.close(); }
      },
    },
  };

  await assert.rejects(() => switchLoadedCopyToEnvelope({
    plan, checkpoint, dbPath: copyPath, api, sourceGroupId: 'source', copyGroupId: 'copy', confirmation: '',
  }), /confirmação exigida/);
  const report = await switchLoadedCopyToEnvelope({
    plan, checkpoint, dbPath: copyPath, api, sourceGroupId: 'source', copyGroupId: 'copy',
    confirmation: SWITCH_CONFIRMATION,
  });
  assert.equal(report.passed, true);
  assert.equal(report.budget.mode, 'envelope');
  assert.equal(report.checks.accountScopesApproved, true);
  assert.deepEqual(report.operations.map(operation => operation.type),
    ['moveAccountOffBudget', 'switchBudgetMode']);
});

test('verify falha fechado quando transação, saldo ou Tracking diverge', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  const workspace = path.join(dir, 'homologacao');
  await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  const copyPath = path.join(workspace, 'db.sqlite');
  const checkpoint = JSON.parse(fs.readFileSync(path.join(workspace, 'checkpoint.json'), 'utf8'));
  const changed = new Database(copyPath);
  changed.prepare("UPDATE preferences SET value='envelope' WHERE id='budgetType'").run();
  changed.prepare("UPDATE transactions SET amount=amount-1 WHERE id='t-card'").run();
  changed.prepare("UPDATE reflect_budgets SET amount=amount+1 WHERE id='r1'").run();
  changed.close();

  const result = verifyStage({ plan, checkpoint, dbPath: copyPath, stage: 'switched' });
  assert.equal(result.passed, false);
  assert.ok(result.blockers.includes('transactionsUnchanged'));
  assert.ok(result.blockers.includes('accountBalancesUnchanged'));
  assert.ok(result.blockers.includes('trackingBudgetPreserved'));
});

test('applyApprovedPlan usa apenas APIs suportadas para dívida, prioridades, funding e pool', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  plan.decisions.debts[0].allowedTransactionIds = ['t-card'];
  plan.decisions.initialFunding = [
    { categoryId: 'cat-market', categoryName: 'Mercado', amount: 100000, approved: true },
  ];
  const notes = new Map([
    ['cat-market', '#template-1 1000'],
    ['cat-rest', 'comentário\n  #template-40 200\n#template remainder'],
  ]);
  const operations = [];
  const categories = [
    { id: 'cat-market', name: 'Mercado', group_id: 'g-exp' },
    { id: 'cat-rest', name: 'Restaurante', group_id: 'g-exp' },
  ];
  const api = {
    getCategoryGroups: async options => {
      assert.equal(options, undefined);
      return [{ id: 'g-exp', name: 'Alimentação' }, { id: 'g-debt', name: 'Dívidas' }];
    },
    getCategories: async options => {
      assert.equal(options, undefined);
      return categories;
    },
    createCategoryGroup: async group => { operations.push(['createGroup', group]); return 'g-new'; },
    createCategory: async category => { operations.push(['createCategory', category]); return 'cat-debt'; },
    setBudgetCarryover: async (...args) => operations.push(['carryover', ...args]),
    updateTransaction: async (...args) => operations.push(['transaction', ...args]),
    getNote: async id => ({ id, note: notes.get(id) || '' }),
    updateNote: async () => { throw new Error('a nota nunca é reescrita'); },
    getBudgetMonth: async () => ({ toBudget: 100000, categoryGroups: [
      { categories: [{ id: 'cat-market', budgeted: 0 }, { id: 'cat-rest', budgeted: 0 }] },
    ] }),
    batchBudgetUpdates: async fn => fn(),
    setBudgetAmount: async (...args) => operations.push(['funding', ...args]),
    sync: async () => operations.push(['sync']),
  };
  let pool = null;

  const result = await applyApprovedPlan({
    plan, month: '2026-09', api, updateDailyPool: async value => { pool = value; },
  });

  assert.equal(notes.get('cat-market'), '#template-1 1000');
  assert.equal(notes.get('cat-rest'), 'comentário\n  #template-40 200\n#template remainder');
  assert.equal(result.operations.some(item => item.type === 'setTemplatePriority'), false);
  assert.ok(operations.some(item => item[0] === 'createCategory'));
  assert.ok(operations.some(item => item[0] === 'carryover' && item[1] === '2026-09'));
  assert.ok(operations.some(item => item[0] === 'transaction' && item[1] === 't-card'));
  assert.ok(operations.some(item => item[0] === 'funding' && item[3] === 100000));
  assert.deepEqual(pool, [{ id: 'cat-rest', rotulo: 'Restaurante' }]);
  assert.ok(result.operations.some(item => item.type === 'setDailyPool'));
});

test('templatePriority lê a prioridade que o Actual vai usar', () => {
  assert.deepEqual(templatePriority('#template-70 up to 500'),
    { lines: 1, priority: 70, problem: null });
  assert.deepEqual(templatePriority('#template-0 100'), { lines: 1, priority: 0, problem: null });
  assert.deepEqual(templatePriority('x\n  #template-8 schedule Conta\n#template-8 schedule Outra'),
    { lines: 2, priority: 8, problem: null });
  assert.equal(templatePriority('#template 10').problem, 'implicit');
  assert.equal(templatePriority('#template-3 10\n#template-5 20').problem, 'inconsistent');
  assert.deepEqual(templatePriority('#template remainder 2'), { lines: 0, priority: null, problem: null });
  assert.deepEqual(templatePriority('#template-12 10\n#template remainder'),
    { lines: 1, priority: 12, problem: null });
  assert.equal(templatePriority('texto sobre #template no meio').lines, 0);
});

test('plano bloqueia prioridade implícita, inconsistente ou divergente da nota', t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath));
  assert.deepEqual(validatePlan(plan, dbPath).blockers, []);

  const db = new Database(dbPath);
  const setNote = (id, note) => db.prepare('UPDATE notes SET note=? WHERE id=?').run(note, id);
  setNote('cat-market', '#template 1000');
  assert.ok(validatePlan(plan, dbPath).blockers.includes('template_priority_implicit:cat-market'));
  setNote('cat-market', '#template-1 1000\n#template-2 schedule Conta');
  assert.ok(validatePlan(plan, dbPath).blockers.includes('template_priority_inconsistent:cat-market'));
  setNote('cat-market', '#template-2 1000');
  assert.ok(validatePlan(plan, dbPath).blockers.includes('template_priority_mismatch:cat-market'));
  setNote('cat-market', '#template remainder');
  assert.ok(validatePlan(plan, dbPath).blockers.includes('template_priority_mismatch:cat-market'));
  setNote('cat-market', '#template-70 1000');
  plan.decisions.templatePriorities[0].approvedPriority = 70;
  assert.deepEqual(validatePlan(plan, dbPath).blockers, []);
  db.close();

  plan.decisions.templatePriorities[0].approvedPriority = -1;
  assert.ok(validatePlan(plan, dbPath).blockers.includes('template_priority_not_approved:cat-market'));
});

test('applyApprovedPlan recusa nota divergente e funding acima do To Budget antes de escrever', async () => {
  let writes = 0;
  let note = '#template 10';
  const plan = {
    decisions: {
      debts: [{
        accountId: 'card', strategy: 'carrying-debt', categoryGroupName: 'Dívidas',
        categoryName: 'Dívida Cartão', allowedTransactionIds: ['txn'],
      }],
      templatePriorities: [{ categoryId: 'cat', approvedPriority: 1 }], dailyPool: [],
      initialFunding: [{ categoryId: 'cat', amount: 101, approved: true }],
    },
    policy: { requireZeroToBudget: true },
  };
  const api = {
    getCategoryGroups: async options => {
      assert.equal(options, undefined);
      return [];
    },
    getCategories: async options => {
      assert.equal(options, undefined);
      return [{ id: 'cat', name: 'Categoria' }];
    },
    getBudgetMonth: async () => ({ toBudget: 100, categoryGroups: [{ categories: [{ id: 'cat', budgeted: 0 }] }] }),
    createCategoryGroup: async () => { writes++; return 'group'; },
    createCategory: async () => { writes++; return 'debt'; },
    setBudgetCarryover: async () => { writes++; },
    updateTransaction: async () => { writes++; },
    getNote: async () => ({ note }),
    updateNote: async () => { writes++; },
    batchBudgetUpdates: async fn => fn(),
    setBudgetAmount: async () => { writes++; },
    sync: async () => { writes++; },
  };
  await assert.rejects(() => applyApprovedPlan({ plan, month: '2026-09', api }),
    /template_priority_implicit:cat/);
  note = '#template-2 10';
  await assert.rejects(() => applyApprovedPlan({ plan, month: '2026-09', api }),
    /template_priority_mismatch:cat/);
  note = '#template-1 10';
  await assert.rejects(() => applyApprovedPlan({ plan, month: '2026-09', api }), /excede To Budget/);
  assert.equal(writes, 0);
});

function openingPlan(dbPath, allocationAmount) {
  const plan = approvePlan(scaffoldPlan(dbPath));
  plan.decisions.opening = {
    approved: true,
    resetMonth: '2026-08',
    startMonth: '2026-09',
    allocations: [
      { categoryId: 'cat-market', categoryName: 'Mercado', amount: allocationAmount, approved: true },
    ],
  };
  return plan;
}

// API do SDK fingida com estado por mês de orçamento consistente: setBudgetAmount
// move `budgeted`, `balance` e `toBudget` do mesmo delta, como o Actual faz.
function finalizeApi(copyPath, budgetMonths) {
  const carryovers = [];
  const created = [];
  const readonly = () => new Database(copyPath, { readonly: true });
  return {
    carryovers,
    created,
    getAccounts: async () => {
      const db = readonly();
      try { return db.prepare('SELECT id,offbudget,closed FROM accounts WHERE tombstone=0').all(); }
      finally { db.close(); }
    },
    getAccountBalance: async id => {
      const db = readonly();
      try {
        return db.prepare(
          'SELECT COALESCE(SUM(amount),0) v FROM transactions '
          + 'WHERE acct=? AND tombstone=0 AND (isParent IS NULL OR isParent=0)',
        ).pluck().get(id);
      } finally { db.close(); }
    },
    getPreferences: async () => {
      const db = readonly();
      try { return { budgetType: db.prepare("SELECT value FROM preferences WHERE id='budgetType'").pluck().get() }; }
      finally { db.close(); }
    },
    updateAccount: async (id, fields) => {
      const db = new Database(copyPath);
      try { db.prepare('UPDATE accounts SET offbudget=? WHERE id=?').run(fields.offbudget ? 1 : 0, id); }
      finally { db.close(); }
    },
    sync: async () => null,
    getCategoryGroups: async () => [{ id: 'g-debt', name: 'Dívidas' }, { id: 'g-exp', name: 'Alimentação' }],
    getCategories: async () => [
      { id: 'cat-market', name: 'Mercado', group_id: 'g-exp' },
      { id: 'cat-rest', name: 'Restaurante', group_id: 'g-exp' },
    ],
    createCategoryGroup: async group => { created.push(['group', group.name]); return 'g-made'; },
    createCategory: async category => { created.push(['category', category.name]); return 'cat-debt'; },
    setBudgetCarryover: async (month, categoryId, value) => { carryovers.push([month, categoryId, value]); },
    getBudgetMonth: async month => structuredClone(budgetMonths[month]),
    batchBudgetUpdates: async fn => fn(),
    setBudgetAmount: async (month, categoryId, amount) => {
      for (const group of budgetMonths[month].categoryGroups) {
        for (const category of group.categories) {
          if (category.id !== categoryId) continue;
          const delta = amount - Number(category.budgeted || 0);
          category.budgeted = amount;
          category.balance = Number(category.balance || 0) + delta;
          budgetMonths[month].toBudget = Number(budgetMonths[month].toBudget || 0) - delta;
        }
      }
    },
  };
}

test('finalize-opening: recusa antes de escrever quando um gate de segurança falha', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = openingPlan(dbPath, 50000);
  const workspace = path.join(dir, 'homologacao');
  await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  const copyPath = path.join(workspace, 'db.sqlite');
  const checkpoint = JSON.parse(fs.readFileSync(path.join(workspace, 'checkpoint.json'), 'utf8'));
  const base = {
    plan, checkpoint, dbPath: copyPath, api: {},
    sourceGroupId: 'grp-src', copyGroupId: 'grp-copy', confirmation: FINALIZE_CONFIRMATION,
  };

  await assert.rejects(() => finalizeEnvelopeOpening({ ...base, confirmation: 'wrong' }),
    /confirmação exigida: FINALIZE_ENVELOPE_OPENING/);
  await assert.rejects(() => finalizeEnvelopeOpening({ ...base, copyGroupId: 'grp-src' }),
    /Sync ID da cópia ausente ou igual/);
  await assert.rejects(() => finalizeEnvelopeOpening({ ...base, copyGroupId: '' }),
    /Sync ID da cópia ausente ou igual/);
  await assert.rejects(() => finalizeEnvelopeOpening({ ...base, checkpoint: { ...checkpoint, planSha256: 'deadbeef' } }),
    /checkpoint não corresponde ao plano/);
  await assert.rejects(() => finalizeEnvelopeOpening({ ...base, dbPath }),
    /só pode ser executada em uma cópia/);
});

test('prepare confere a soma da abertura e reporta os dois totais', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // contas on-budget somam 50000 até 2026-08; a parcela de setembro fica fora
  const db = new Database(dbPath);
  db.exec("INSERT INTO transactions VALUES ('t-future', 'a-card', -7000, 'cat-rest', 20260915, 0, 0)");
  db.close();

  const right = await prepareWorkspace({ plan: openingPlan(dbPath, 50000), sourceDb: dbPath,
    workspace: path.join(dir, 'ok') });
  assert.equal(right.passed, true);
  assert.deepEqual(right.opening, { allocatedTotal: 50000, expectedTotal: 50000 });

  const wrong = await prepareWorkspace({ plan: openingPlan(dbPath, 40000), sourceDb: dbPath,
    workspace: path.join(dir, 'errado'), apply: true, confirmation: PREPARE_CONFIRMATION });
  assert.equal(wrong.passed, false);
  assert.ok(wrong.blockers.includes('opening_total_mismatch:40000:50000'));
  assert.deepEqual(wrong.opening, { allocatedTotal: 40000, expectedTotal: 50000 });
  assert.equal(fs.existsSync(path.join(dir, 'errado')), false);

  const moved = openingPlan(dbPath, 100000);
  moved.decisions.debts[0].strategy = 'move-off-budget';
  moved.decisions.debts[0].rollover = false;
  assert.deepEqual(validatePlan(moved, dbPath).opening, { allocatedTotal: 100000, expectedTotal: 100000 });
});

test('finalize-opening: aborta se a cópia não fecha com a abertura no corte', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = openingPlan(dbPath, 50000);
  const workspace = path.join(dir, 'homologacao');
  await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  const copyPath = path.join(workspace, 'db.sqlite');
  const checkpoint = JSON.parse(fs.readFileSync(path.join(workspace, 'checkpoint.json'), 'utf8'));
  // A cópia ganhou um lançamento que a origem não tem: a soma do plano, conferida
  // na origem, não fecha mais com a cópia.
  const copy = new Database(copyPath);
  copy.prepare("UPDATE preferences SET value='envelope' WHERE id='budgetType'").run();
  copy.exec("INSERT INTO transactions VALUES ('t-extra', 'a-cash', 10000, 'cat-income', 20260820, 0, 0)");
  copy.close();

  const recorded = [];
  await assert.rejects(() => finalizeEnvelopeOpening({
    plan, checkpoint, dbPath: copyPath, api: finalizeApi(copyPath, {}),
    sourceGroupId: 'grp-src', copyGroupId: 'grp-copy', confirmation: FINALIZE_CONFIRMATION,
    recordEnvelopeStart: async month => { recorded.push(month); },
  }), /abertura soma 50000, mas as contas on-budget somam 60000/);
  assert.deepEqual(recorded, [], 'abertura que falhou não grava fronteira');
});

test('finalize-opening: zera o mês de corte, aplica a abertura exata e passa no gate funded', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = openingPlan(dbPath, 50000);
  const workspace = path.join(dir, 'homologacao');
  await prepareWorkspace({
    plan, sourceDb: dbPath, workspace, apply: true, confirmation: PREPARE_CONFIRMATION,
  });
  const copyPath = path.join(workspace, 'db.sqlite');
  const checkpoint = JSON.parse(fs.readFileSync(path.join(workspace, 'checkpoint.json'), 'utf8'));

  // Simula switch-copy + apply-plan já concluídos: cópia em Envelope, com um
  // envelope já lançado (zero_budgets não-vazio é pré-condição do gate funded).
  const copy = new Database(copyPath);
  copy.prepare("UPDATE preferences SET value='envelope' WHERE id='budgetType'").run();
  copy.exec("INSERT INTO zero_budgets VALUES ('z-market', 'cat-market', 202609, 0)");
  copy.close();

  const budgetMonths = {
    '2026-08': { toBudget: 0, categoryGroups: [{ is_income: false, categories: [
      { id: 'cat-market', name: 'Mercado', budgeted: 30000, balance: 10000, spent: -20000 },
      { id: 'cat-rest', name: 'Restaurante', budgeted: 0, balance: 0, spent: 0 },
    ] }] },
    '2026-09': { toBudget: 50000, categoryGroups: [{ is_income: false, categories: [
      { id: 'cat-market', name: 'Mercado', budgeted: 0, balance: 0, spent: 0 },
      { id: 'cat-rest', name: 'Restaurante', budgeted: 0, balance: 0, spent: 0 },
    ] }] },
  };
  const api = finalizeApi(copyPath, budgetMonths);
  const recorded = [];

  const report = await finalizeEnvelopeOpening({
    plan, checkpoint, dbPath: copyPath, api,
    sourceGroupId: 'grp-src', copyGroupId: 'grp-copy', confirmation: FINALIZE_CONFIRMATION,
    recordEnvelopeStart: async month => { recorded.push(month); return month; },
  });

  assert.equal(report.passed, true);
  assert.equal(report.blockers.length, 0);
  assert.equal(report.openingTotal, 50000);
  assert.equal(report.resetCategories, 1);
  assert.deepEqual(report.allocations.map(item => [item.categoryId, item.amount, item.balance]),
    [['cat-market', 50000, 50000]]);
  assert.equal(budgetMonths['2026-08'].categoryGroups[0].categories[0].balance, 0);
  assert.equal(budgetMonths['2026-09'].toBudget, 0);
  assert.ok(api.carryovers.some(([month, categoryId]) => month === '2026-09' && categoryId === 'cat-debt'));
  assert.deepEqual(report.invariants,
    { transactionsUnchanged: true, accountBalancesUnchanged: true, trackingBudgetPreserved: true });
  assert.deepEqual(recorded, ['2026-09'], 'a fronteira é o mês de abertura, gravada uma vez');
  assert.equal(report.envelopeStart, '2026-09');
});

test('applyPlanToConfiguredBudget: escrita em produção exige token forte e as duas aprovações', async t => {
  const { dir, dbPath } = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = approvePlan(scaffoldPlan(dbPath)); // plan.source.dbPath === dbPath ⇒ produção
  const base = { plan, checkpoint: {}, dbPath, workspace: dir, month: '2026-09', api: {} };

  await assert.rejects(() => applyPlanToConfiguredBudget({ ...base, confirmation: APPLY_CONFIRMATION }),
    /confirmação exigida: APPLY_ENVELOPE_PLAN_TO_PRODUCTION/);
  await assert.rejects(() => applyPlanToConfiguredBudget({ ...base, confirmation: PRODUCTION_APPLY_CONFIRMATION }),
    /aprovação da homologação ausente/);
  plan.approvals.homologation = true;
  await assert.rejects(() => applyPlanToConfiguredBudget({ ...base, confirmation: PRODUCTION_APPLY_CONFIRMATION }),
    /aprovação de produção ausente/);

  // Fora de produção (destino ≠ origem) o token fraco passa do portão — falha
  // depois, no confronto com o checkpoint.
  const copyPath = path.join(dir, 'copy.sqlite');
  fs.copyFileSync(dbPath, copyPath);
  await assert.rejects(() => applyPlanToConfiguredBudget({
    ...base, dbPath: copyPath, confirmation: APPLY_CONFIRMATION,
  }), /checkpoint não corresponde ao plano/);
});
