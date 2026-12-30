'use strict';
require('./_setup');

const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

// clearBudgetCache reads config.actualBudget.dataDir which is evaluated at config module load time.
// To redirect, we must set AB_DATA_DIR before the first require that triggers config loading.
// Use a self-executing function to set env before the require.
function loadSdkWithDataDir(dataDir) {
  const prev = process.env.AB_DATA_DIR;
  process.env.AB_DATA_DIR = dataDir;
  // Bust caches so config re-evaluates with the new env var
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/db.js')]; } catch {}
  try { delete require.cache[require.resolve('../lib/utils.js')]; } catch {}
  try { delete require.cache[require.resolve('../lib/state.js')]; } catch {}
  try { delete require.cache[require.resolve('../lib/gates.js')]; } catch {}
  try { delete require.cache[require.resolve('../lib/locks.js')]; } catch {}
  const sdk = require('../actual/sdk.js');
  process.env.AB_DATA_DIR = prev;
  return sdk;
}

// --- clearBudgetCache ---

test('clearBudgetCache: removes and recreates dataDir', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-cache-'));
  const dataDir = path.join(tmpDir, 'actual-budget');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'db.sqlite'), 'fake db');

  const { clearBudgetCache } = loadSdkWithDataDir(dataDir);

  clearBudgetCache();

  assert.ok(fs.existsSync(dataDir));
  assert.equal(fs.existsSync(path.join(dataDir, 'db.sqlite')), false);

  // Un-cache so other tests get the original config
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('clearBudgetCache: handles missing dir gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-cache-'));
  const dataDir = path.join(tmpDir, 'nonexistent');

  const { clearBudgetCache } = loadSdkWithDataDir(dataDir);

  clearBudgetCache(); // Should not throw

  // Un-cache so other tests get the original config
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- filterOnBudgetAccounts ---

test('filterOnBudgetAccounts: filters by Set of IDs', () => {
  const { filterOnBudgetAccounts } = require('../actual/sdk.js');
  const accounts = [
    { id: 'acc1', name: 'CC', balance: 100000 },
    { id: 'acc2', name: 'Inv', balance: 500000 },
    { id: 'acc3', name: 'Poup', balance: 200000 },
  ];
  const onBudget = filterOnBudgetAccounts(accounts, new Set(['acc1', 'acc3']));
  assert.equal(onBudget.length, 2);
  assert.equal(onBudget[0].name, 'CC');
  assert.equal(onBudget[1].name, 'Poup');
});

test('filterOnBudgetAccounts: returns empty when no matches', () => {
  const { filterOnBudgetAccounts } = require('../actual/sdk.js');
  const result = filterOnBudgetAccounts([], new Set(['acc1']));
  assert.equal(result.length, 0);
});

// --- fetchBalancesSplit ---
// Replica o split on/off-budget hoje feito ad-hoc em orchestration/pipeline.js
// (doAccountSnapshot) como uma função reusável em actual/sdk.js, usada tanto
// pelo daily budget do dashboard.

function setupSplitDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-split-test-'));
  const dbPath = path.join(tmpDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, acct TEXT,
      isParent INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0
    );
  `);
  return { tmpDir, dbPath, db };
}

function withSplitTest(fn) {
  const { tmpDir, dbPath, db } = setupSplitDb();
  // Outros testes deste arquivo removem '../config/config.js' do require
  // cache no cleanup — a referência `config` importada no topo do arquivo
  // pode já não ser o módulo que um `require('../actual')` fresco vai
  // enxergar. Sempre re-requerer config aqui garante que a mutação abaixo
  // seja vista pelo actual/sdk.js recém-carregado.
  delete require.cache[require.resolve('../config/config.js')];
  const freshConfig = require('../config/config.js');
  const origAccounts     = freshConfig.actualBudget.accounts;
  const origDirectDbPath = freshConfig.actualBudget.directDbPath;
  freshConfig.actualBudget.directDbPath = dbPath;

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/sdk.js')];
  delete require.cache[require.resolve('../actual/index.js')];
  const freshActual = require('../actual');

  try {
    return fn(freshActual, db, freshConfig);
  } finally {
    db.close();
    freshConfig.actualBudget.accounts     = origAccounts;
    freshConfig.actualBudget.directDbPath = origDirectDbPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/sdk.js')];
    delete require.cache[require.resolve('../actual/index.js')];
    delete require.cache[require.resolve('../config/config.js')];
  }
}

test('fetchBalancesSplit: separa saldos on-budget e off-budget', async () => {
  await withSplitTest(async ({ fetchBalancesSplit }, db, freshConfig) => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('a_cc', 'Conta Corrente', 0, 0, 0);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('a_inv', 'Investimentos', 1, 0, 0);
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?)').run('t1', 100000, 20260601, 'a_cc', 0, 0);
    db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?)').run('t2', 500000, 20260601, 'a_inv', 0, 0);
    freshConfig.actualBudget.accounts = [
      { id: 'a_cc',  name: 'Conta Corrente' },
      { id: 'a_inv', name: 'Investimentos' },
    ];

    const result = await fetchBalancesSplit();
    assert.deepEqual(Object.keys(result.onBudget),  ['a_cc']);
    assert.deepEqual(Object.keys(result.offBudget), ['a_inv']);
    assert.equal(result.onBudget.a_cc.balance,   100000);
    assert.equal(result.offBudget.a_inv.balance, 500000);
  });
});

test('fetchBalancesSplit: conta sem transações some do resultado (fetchBalances filtra por config.actualBudget.accounts)', async () => {
  await withSplitTest(async ({ fetchBalancesSplit }, db, freshConfig) => {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('a_cc', 'Conta Corrente', 0, 0, 0);
    freshConfig.actualBudget.accounts = [{ id: 'a_cc', name: 'Conta Corrente' }];

    const result = await fetchBalancesSplit();
    assert.equal(result.onBudget.a_cc.balance, 0);
    assert.deepEqual(result.offBudget, {});
  });
});

// --- refreshBudget ---

test('refreshBudget: chama downloadBudget uma vez quando não está em dry-run', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-refresh-'));
  const dataDir = path.join(tmpDir, 'actual-budget');
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.AB_DATA_DIR = dataDir;

  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}

  let downloadCalls = 0;
  const apiPath = require.resolve('@actual-app/api');
  const mockApi = {
    init: async () => {},
    downloadBudget: async () => { downloadCalls++; },
    shutdown: async () => {},
    getBudgets: async () => [],
  };
  /** @type {any} */
  const cacheEntry = { exports: mockApi };
  require.cache[apiPath] = cacheEntry;

  const sdk = require('../actual/sdk.js');
  sdk.configure({ dryRun: false });

  await sdk.loadActualAPI();
  downloadCalls = 0; // reset after init

  await sdk.refreshBudget();
  assert.equal(downloadCalls, 1, 'refreshBudget deve chamar downloadBudget exatamente 1 vez');

  try { delete require.cache[apiPath]; } catch {}
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('refreshBudget: no-op em dry-run', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-refresh-dry-'));
  const dataDir = path.join(tmpDir, 'actual-budget');
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.AB_DATA_DIR = dataDir;

  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}

  let downloadCalls = 0;
  const apiPath = require.resolve('@actual-app/api');
  const mockApi = {
    init: async () => {},
    downloadBudget: async () => { downloadCalls++; },
    shutdown: async () => {},
    getBudgets: async () => [],
  };
  /** @type {any} */
  const cacheEntry = { exports: mockApi };
  require.cache[apiPath] = cacheEntry;

  const sdk = require('../actual/sdk.js');
  sdk.configure({ dryRun: true });

  await sdk.loadActualAPI();
  downloadCalls = 0;

  await sdk.refreshBudget();
  assert.equal(downloadCalls, 0, 'refreshBudget não deve chamar downloadBudget em dry-run');

  try { delete require.cache[apiPath]; } catch {}
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- applyCategorizations ---

// Carrega o sdk com um mock de @actual-app/api e dataDir isolado.
function loadSdkWithMockApi(mockApi) {
  const parcelas = require('../actual/parcelas.js');
  const originalPlan = parcelas.fetchCategoryEditPlan;
  parcelas.fetchCategoryEditPlan = () => new Map(); // Ordinary writer tests isolate purchase resolution.
  const tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-apply-'));
  const dataDir = path.join(tmpDir, 'actual-budget');
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.AB_DATA_DIR = dataDir;
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  const apiPath = require.resolve('@actual-app/api');
  const base = {
    init: async () => {}, downloadBudget: async () => {},
    shutdown: async () => {}, getBudgets: async () => [],
  };
  /** @type {any} */
  const cacheEntry = { exports: { ...base, ...mockApi } };
  require.cache[apiPath] = cacheEntry;
  const sdk = require('../actual/sdk.js');
  manualPlanRestorers.set(tmpDir, () => { parcelas.fetchCategoryEditPlan = originalPlan; });
  return { sdk, apiPath, tmpDir };
}

const manualPlanRestorers = new Map();

function cleanupSdk(apiPath, tmpDir) {
  manualPlanRestorers.get(tmpDir)?.();
  manualPlanRestorers.delete(tmpDir);
  try { delete require.cache[apiPath]; } catch {}
  try { delete require.cache[require.resolve('../config/config.js')]; } catch {}
  try { delete require.cache[require.resolve('../actual/sdk.js')]; } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// Catálogo de categorias reutilizado pelos testes.
function mockCategoryGroups() {
  return [
    { name: 'Casa', is_income: false, hidden: false, categories: [
      { id: 'c1', name: 'Mercado', hidden: false },
      { id: 'c2', name: 'Aluguel', hidden: false },
    ] },
    { name: 'Receita', is_income: true, hidden: false, categories: [
      { id: 'i1', name: 'Salário', hidden: false },
    ] },
    { name: 'Oculto', is_income: false, hidden: true, categories: [
      { id: 'h1', name: 'Secreto', hidden: false },
    ] },
    { name: 'Dupla', is_income: false, hidden: false, categories: [
      { id: 'd1', name: 'Ambígua', hidden: false },
      { id: 'd2', name: 'Ambígua', hidden: false },
    ] },
  ];
}

test('applyCategorizations: aplica match exato de alta confiança e sincroniza', async () => {
  const updates = [];
  let syncCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => { syncCalls++; },
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.applyCategorizations([
    { id: 't1', categoryName: 'Mercado', confidence: 'alta', description: 'mercadinho' },
    { id: 't2', categoryName: 'mercado', confidence: 'alta', description: 'case-insensitive' },
  ]);

  assert.equal(res.applied.length, 2);
  assert.equal(res.skipped.length, 0);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0], { id: 't1', fields: { category: 'c1' } });
  assert.equal(syncCalls, 1, 'sync chamado uma vez quando houve escrita');
  cleanupSdk(apiPath, tmpDir);
});

test('applyCategorizations: pula confiança baixa, ambígua, inexistente e hidden; receita vale', async () => {
  const updates = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.applyCategorizations([
    { id: 't1', categoryName: 'Aluguel',     confidence: 'baixa' }, // abaixo do mínimo
    { id: 't2', categoryName: 'Ambígua',     confidence: 'alta'  }, // 2 ids → ambígua
    { id: 't3', categoryName: 'Inexistente', confidence: 'alta'  }, // não existe
    { id: 't4', categoryName: 'Salário',     confidence: 'alta'  }, // receita: crédito sem categoria
    { id: 't5', categoryName: 'Secreto',     confidence: 'alta'  }, // grupo hidden → excluído
  ]);

  assert.deepEqual(res.applied.map(a => a.id), ['t4']);
  assert.equal(res.skipped.length, 4);
  assert.deepEqual(updates.map(u => u.id), ['t4']);
  const reasons = res.skipped.map(s => s.reason);
  assert.ok(reasons.some(r => r.includes('confiança')));
  assert.ok(reasons.some(r => r.includes('ambígua')));
  assert.ok(reasons.filter(r => r.includes('inexistente')).length >= 2);
  cleanupSdk(apiPath, tmpDir);
});

test('applyCategorizations: minConfidence baixa permite aplicar confiança média', async () => {
  const updates = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.applyCategorizations(
    [{ id: 't1', categoryName: 'Aluguel', confidence: 'média' }],
    { minConfidence: 'baixa' },
  );
  assert.equal(res.applied.length, 1);
  assert.equal(updates[0].fields.category, 'c2');
  cleanupSdk(apiPath, tmpDir);
});

test('applyCategorizations: dry-run não grava nem sincroniza, mas resolve applied', async () => {
  let updateCalls = 0, syncCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async () => { updateCalls++; },
    sync: async () => { syncCalls++; },
  });
  sdk.configure({ dryRun: true });

  const res = await sdk.applyCategorizations([
    { id: 't1', categoryName: 'Mercado', confidence: 'alta' },
  ]);
  assert.equal(res.dryRun, true);
  assert.equal(res.applied.length, 1);
  assert.equal(res.applied[0].categoryId, 'c1');
  assert.equal(updateCalls, 0, 'updateTransaction não deve ser chamado em dry-run');
  assert.equal(syncCalls, 0, 'sync não deve ser chamado em dry-run');
  cleanupSdk(apiPath, tmpDir);
});

test('applyCategorizations: lista vazia → no-op sem carregar SDK', async () => {
  let loaded = false;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => { loaded = true; return mockCategoryGroups(); },
  });
  sdk.configure({ dryRun: false });
  const res = await sdk.applyCategorizations([]);
  assert.equal(res.applied.length, 0);
  assert.equal(res.skipped.length, 0);
  assert.equal(loaded, false, 'não deve tocar o SDK para lista vazia');
  cleanupSdk(apiPath, tmpDir);
});

test('applyCategorizations: erro ao gravar move item para skipped e não interrompe', async () => {
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async (id) => { if (id === 't1') throw new Error('boom'); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.applyCategorizations([
    { id: 't1', categoryName: 'Mercado', confidence: 'alta' },
    { id: 't2', categoryName: 'Aluguel', confidence: 'alta' },
  ]);
  assert.equal(res.applied.length, 1);
  assert.equal(res.applied[0].id, 't2');
  assert.equal(res.skipped.length, 1);
  assert.ok(res.skipped[0].reason.includes('erro'));
  assert.equal(res.skipped[0].erroGravacao, true,
    'falha de gravação é distinguível de pulo por confiança/categoria');
  cleanupSdk(apiPath, tmpDir);
});

// --- setTransactionCategories ---

test('setTransactionCategories: grava categoria válida e sincroniza', async () => {
  const updates = [];
  let syncCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => { syncCalls++; },
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.setTransactionCategories([{ id: 't1', categoryId: 'c1' }]);
  assert.equal(res.applied.length, 1);
  assert.equal(res.skipped.length, 0);
  assert.deepEqual(updates[0], { id: 't1', fields: { category: 'c1' } });
  assert.equal(syncCalls, 1);
  cleanupSdk(apiPath, tmpDir);
});

test('setTransactionCategories: pula categoryId inexistente/hidden e sem id; receita vale', async () => {
  const updates = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.setTransactionCategories([
    { id: 't1', categoryId: 'nope' }, // não existe
    { id: 't2', categoryId: 'i1' },   // receita: crédito sem categoria também é revisado
    { id: 't3', categoryId: 'h1' },   // hidden group
    { id: '',   categoryId: 'c1' },   // sem id
  ]);
  assert.deepEqual(res.applied.map(a => a.id), ['t2']);
  assert.equal(res.skipped.length, 3);
  assert.deepEqual(updates.map(u => u.id), ['t2']);
  cleanupSdk(apiPath, tmpDir);
});

test('setTransactionCategories: dry-run não grava nem sincroniza', async () => {
  let writes = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockCategoryGroups(),
    updateTransaction: async () => { writes++; },
    sync: async () => { writes++; },
  });
  sdk.configure({ dryRun: true });
  const res = await sdk.setTransactionCategories([{ id: 't1', categoryId: 'c1' }]);
  assert.equal(res.dryRun, true);
  assert.equal(res.applied.length, 1);
  assert.equal(writes, 0);
  cleanupSdk(apiPath, tmpDir);
});

// --- restructureCategories ---

// Grupos com id explícito (mockCategoryGroups() não seta id de grupo — só de
// categoria — porque applyCategorizations/setTransactionCategories nunca precisam).
function mockGroupsForRestructure() {
  return [
    { id: 'g-familia', name: 'Família', is_income: false, hidden: false, categories: [
      { id: 'c-presente', name: 'Presentes', hidden: false },
    ] },
    { id: 'g-pessoal', name: 'Pessoal', is_income: false, hidden: false, categories: [
      { id: 'c-seguro', name: 'Seguro Pessoal', hidden: false },
    ] },
    { id: 'g-dupla', name: 'Dupla', is_income: false, hidden: false, categories: [
      { id: 'c-amb1', name: 'Ambígua', hidden: false },
      { id: 'c-amb2', name: 'Ambígua', hidden: false },
    ] },
  ];
}

test('restructureCategories: move categoria pra grupo existente e sincroniza', async () => {
  const updates = [];
  let syncCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockGroupsForRestructure(),
    updateCategory: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => { syncCalls++; },
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.restructureCategories({
    moveCategories: [{ categoryName: 'Presentes', toGroupName: 'Pessoal' }],
  });

  assert.equal(res.moved.length, 1);
  assert.equal(res.skipped.length, 0);
  assert.deepEqual(updates[0], { id: 'c-presente', fields: { group_id: 'g-pessoal', name: 'Presentes' } });
  assert.equal(syncCalls, 1, 'sync chamado uma vez quando houve escrita real');
  cleanupSdk(apiPath, tmpDir);
});

// Regressão: o update-category interno do @actual-app/api chama .trim() em
// category.name incondicionalmente — omitir `name` num update parcial quebra
// com "Cannot read properties of undefined (reading 'trim')" (bug real pego em
// produção). updateCategory precisa SEMPRE incluir o nome atual da categoria.
test('restructureCategories: updateCategory sempre inclui name (bug real da lib com update parcial)', async () => {
  const updates = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockGroupsForRestructure(),
    updateCategory: async (id, fields) => {
      updates.push({ id, fields });
      if (fields.name === undefined) throw new TypeError("Cannot read properties of undefined (reading 'trim')");
    },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.restructureCategories({
    moveCategories: [{ categoryName: 'Seguro Pessoal', toGroupName: 'Família' }],
  });

  assert.equal(res.skipped.length, 0, 'não deve falhar — name precisa estar presente');
  assert.equal(updates[0].fields.name, 'Seguro Pessoal');
  cleanupSdk(apiPath, tmpDir);
});

test('restructureCategories: cria grupo novo e move categoria pra ele', async () => {
  const createdGroups = [];
  const updates = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockGroupsForRestructure(),
    createCategoryGroup: async (group) => { createdGroups.push(group); return 'g-compras'; },
    updateCategory: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.restructureCategories({
    newGroups: [{ name: '🛍️ Compras', isIncome: false }],
    moveCategories: [{ categoryName: 'Presentes', toGroupName: '🛍️ Compras' }],
  });

  assert.equal(res.createdGroups.length, 1);
  assert.equal(createdGroups[0].name, '🛍️ Compras');
  assert.equal(res.moved.length, 1);
  assert.deepEqual(updates[0], { id: 'c-presente', fields: { group_id: 'g-compras', name: 'Presentes' } });
  cleanupSdk(apiPath, tmpDir);
});

test('restructureCategories: grupo já existente não duplica, reporta em skipped', async () => {
  const createdGroups = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockGroupsForRestructure(),
    createCategoryGroup: async (group) => { createdGroups.push(group); return 'novo-id'; },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.restructureCategories({ newGroups: [{ name: 'Família' }] });

  assert.equal(createdGroups.length, 0, 'não deve chamar createCategoryGroup pra grupo existente');
  assert.equal(res.createdGroups.length, 0);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0].reason, 'grupo já existe');
  cleanupSdk(apiPath, tmpDir);
});

test('restructureCategories: categoria inexistente, ambígua e grupo de destino inexistente → skipped', async () => {
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockGroupsForRestructure(),
    updateCategory: async () => { throw new Error('não deveria gravar'); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.restructureCategories({
    moveCategories: [
      { categoryName: 'Fantasma', toGroupName: 'Pessoal' },
      { categoryName: 'Ambígua', toGroupName: 'Pessoal' },
      { categoryName: 'Presentes', toGroupName: 'Grupo Inexistente' },
    ],
  });

  assert.equal(res.moved.length, 0);
  assert.equal(res.skipped.length, 3);
  const reasons = res.skipped.map(s => s.reason);
  assert.ok(reasons.includes('categoria inexistente'));
  assert.ok(reasons.includes('categoria ambígua'));
  assert.ok(reasons.includes('grupo de destino inexistente'));
  cleanupSdk(apiPath, tmpDir);
});

test('restructureCategories: dry-run não cria nem move nada, mas resolve o resultado', async () => {
  let createCalls = 0, updateCalls = 0, syncCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockGroupsForRestructure(),
    createCategoryGroup: async () => { createCalls++; return 'x'; },
    updateCategory: async () => { updateCalls++; },
    sync: async () => { syncCalls++; },
  });
  sdk.configure({ dryRun: true });

  const res = await sdk.restructureCategories({
    newGroups: [{ name: '🛍️ Compras' }],
    moveCategories: [{ categoryName: 'Presentes', toGroupName: '🛍️ Compras' }],
  });

  assert.equal(res.dryRun, true);
  assert.equal(res.createdGroups.length, 1);
  assert.equal(res.moved.length, 1, 'dry-run ainda resolve o que faria (mesmo padrão de applyCategorizations)');
  assert.equal(createCalls, 0);
  assert.equal(updateCalls, 0);
  assert.equal(syncCalls, 0);
  cleanupSdk(apiPath, tmpDir);
});

test('restructureCategories: erro ao mover uma categoria não interrompe as demais', async () => {
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => mockGroupsForRestructure(),
    updateCategory: async (id) => { if (id === 'c-presente') throw new Error('boom'); },
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.restructureCategories({
    moveCategories: [
      { categoryName: 'Presentes', toGroupName: 'Pessoal' },
      { categoryName: 'Seguro Pessoal', toGroupName: 'Família' },
    ],
  });

  assert.equal(res.moved.length, 1);
  assert.equal(res.moved[0].categoryName, 'Seguro Pessoal');
  assert.equal(res.skipped.length, 1);
  assert.ok(res.skipped[0].reason.includes('erro'));
  cleanupSdk(apiPath, tmpDir);
});

test('restructureCategories: sem newGroups nem moveCategories → no-op sem carregar SDK', async () => {
  let loaded = false;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getCategoryGroups: async () => { loaded = true; return mockGroupsForRestructure(); },
  });
  sdk.configure({ dryRun: false });
  const res = await sdk.restructureCategories({});
  assert.equal(res.moved.length, 0);
  assert.equal(res.createdGroups.length, 0);
  assert.equal(loaded, false, 'não deve tocar o SDK quando não há nada a fazer');
  cleanupSdk(apiPath, tmpDir);
});

// --- loadActualAPI: recuperação de erros de init/download ---

test('loadActualAPI: cache corrompido ("unknown problem opening") limpa cache e retenta com sucesso', async () => {
  let downloadCalls = 0, initCalls = 0, shutdownCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    init: async () => { initCalls++; },
    downloadBudget: async () => {
      downloadCalls++;
      if (downloadCalls === 1) throw new Error('We had an unknown problem opening "Budget-Example-abc1234".');
    },
    shutdown: async () => { shutdownCalls++; },
  });

  await sdk.loadActualAPI();

  assert.equal(downloadCalls, 2, 'deve retentar o download uma vez após a limpeza de cache');
  assert.equal(initCalls, 2, 'deve reconectar/reinicializar antes do retry');
  assert.equal(shutdownCalls, 1, 'deve encerrar a sessão anterior antes de limpar o cache');
  cleanupSdk(apiPath, tmpDir);
});

test('loadActualAPI: out-of-sync continua limpando cache e retentando (regressão)', async () => {
  let downloadCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    downloadBudget: async () => {
      downloadCalls++;
      if (downloadCalls === 1) throw new Error('Budget out-of-sync with server');
    },
  });

  await sdk.loadActualAPI();

  assert.equal(downloadCalls, 2);
  cleanupSdk(apiPath, tmpDir);
});

test('loadActualAPI: erro não-recuperável propaga sem limpar cache nem retentar', async () => {
  let downloadCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    downloadBudget: async () => { downloadCalls++; throw new Error('network down'); },
  });

  await assert.rejects(() => sdk.loadActualAPI(), /network down/);
  assert.equal(downloadCalls, 1, 'não deve retentar erro não-reconhecido como recuperável');
  cleanupSdk(apiPath, tmpDir);
});

test('loadActualAPI: cache corrompido na segunda tentativa também propaga (sem loop)', async () => {
  let downloadCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    downloadBudget: async () => {
      downloadCalls++;
      throw new Error('We had an unknown problem opening "Budget-Example-abc1234".');
    },
  });

  await assert.rejects(() => sdk.loadActualAPI(), /unknown problem opening/);
  assert.equal(downloadCalls, 2, 'deve tentar exatamente uma vez após a limpeza, depois desistir');
  cleanupSdk(apiPath, tmpDir);
});

// ─── forgetResolvedBudget: reset da resolução de Sync ID ─────────────────────
// A troca Tracking → Envelope muda `actual.budgetName` em `/configuracao` e
// dispara `POST /api/download-budget` (forgetResolvedBudget + shutdown +
// clearBudgetCache + loadActualAPI) sem reiniciar o processo. Sem
// forgetResolvedBudget, `_resolvedSyncId` sobreviveria, `_resolveSyncId`
// retornaria cedo e o daemon re-baixaria o orçamento antigo em silêncio.
// clearBudgetCache NÃO limpa o sync ID de propósito: roda no caminho de
// recuperação out-of-sync, onde o catálogo local pode estar indisponível.
test('forgetResolvedBudget: re-resolução usa o novo budgetName (não fica preso no antigo)', async () => {
  const downloads = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    downloadBudget: async (syncId) => { downloads.push(syncId); },
    getBudgets: async () => [
      { name: 'Finanças', groupId: 'GID-OLD', id: 'local-old' },
      { name: 'Finanças Envelope 2027', groupId: 'GID-NEW', id: 'local-new' },
    ],
  });
  sdk.configure({ dryRun: false });

  const cfg = require('../config/config.js');
  const prev = { id: cfg.actualBudget.budgetId, name: cfg.actualBudget.budgetName };
  cfg.actualBudget.budgetId = '';
  cfg.actualBudget.budgetName = 'Finanças';

  try {
    await sdk.loadActualAPI();
    assert.deepEqual(downloads, ['GID-OLD']);

    // Simula o save de `/configuracao` (reloadParameters muta config in place)
    // seguido de POST /api/download-budget.
    cfg.actualBudget.budgetName = 'Finanças Envelope 2027';

    await sdk.shutdown();
    sdk.forgetResolvedBudget();
    sdk.clearBudgetCache();
    await sdk.loadActualAPI();

    assert.equal(downloads.at(-1), 'GID-NEW',
      'após forgetResolvedBudget o download deve seguir o budgetName novo');
  } finally {
    cfg.actualBudget.budgetId = prev.id;
    cfg.actualBudget.budgetName = prev.name;
    cleanupSdk(apiPath, tmpDir);
  }
});

// clearBudgetCache sozinho PRESERVA o sync ID resolvido — o caminho de
// recuperação out-of-sync depende disso (tests/sdk-reinit.test.js cobre o
// cenário completo com catálogo indisponível).
test('clearBudgetCache: preserva o sync ID resolvido por nome', async () => {
  const downloads = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    downloadBudget: async (syncId) => { downloads.push(syncId); },
    getBudgets: async () => [
      { name: 'Finanças', groupId: 'GID-OLD', id: 'local-old' },
    ],
  });
  sdk.configure({ dryRun: false });

  const cfg = require('../config/config.js');
  const prev = { id: cfg.actualBudget.budgetId, name: cfg.actualBudget.budgetName };
  cfg.actualBudget.budgetId = '';
  cfg.actualBudget.budgetName = 'Finanças';

  try {
    await sdk.loadActualAPI();
    await sdk.shutdown();
    sdk.clearBudgetCache();
    await sdk.loadActualAPI();
    assert.deepEqual(downloads, ['GID-OLD', 'GID-OLD']);
  } finally {
    cfg.actualBudget.budgetId = prev.id;
    cfg.actualBudget.budgetName = prev.name;
    cleanupSdk(apiPath, tmpDir);
  }
});

// A instrumentação da auditoria recebe uma FUNÇÃO de orçamento. Se ela fosse
// avaliada uma vez, o objeto do SDK ficaria preso ao orçamento da primeira
// carga e eventos de depois de uma troca (forgetResolvedBudget/reinit)
// continuariam indo para o orçamento antigo.
test('auditoria do razão: troca de orçamento vale já no próximo evento', async () => {
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getBudgets: async () => [{ name: 'Antigo', groupId: 'GID-ANTIGO', id: 'local-antigo' }],
    downloadBudget: async () => {},
    updateTransaction: async () => 'ok',
  });
  sdk.configure({ dryRun: false });

  const cfg = require('../config/config.js');
  const prev = { id: cfg.actualBudget.budgetId, name: cfg.actualBudget.budgetName };
  cfg.actualBudget.budgetId = '';
  cfg.actualBudget.budgetName = 'Antigo';

  try {
    const api = await sdk.loadActualAPI();
    await api.updateTransaction('tx-1', { category: 'cat-1' });

    cfg.actualBudget.budgetName = 'Novo';
    sdk.forgetResolvedBudget();
    await api.updateTransaction('tx-1', { category: 'cat-1' });

    const { eventosRazaoStore } = require('../actual/eventos-razao-store.js');
    assert.equal(eventosRazaoStore.listar({ orcamento: 'Antigo' }).eventos.length, 1,
      'primeiro evento usa a identidade da configuração, não o sync id resolvido');
    assert.equal(eventosRazaoStore.listar({ orcamento: 'Novo' }).eventos.length, 1,
      'evento posterior à troca usa o budgetName novo, sem reinstrumentar o SDK');
  } finally {
    cfg.actualBudget.budgetId = prev.id;
    cfg.actualBudget.budgetName = prev.name;
    cleanupSdk(apiPath, tmpDir);
  }
});

// ─── os DOIS ramos de fetchBalances significam a mesma coisa ─────────────────
//
// `getAccountBalance()` sem cutoff para em HOJE; o ramo SQLite soma o razão
// inteiro. A diferença é a compra parcelada, lançada com a data de cada
// vencimento. A folga da época descontava o que vencia depois do fim do mês,
// e um saldo que já parava em hoje devolvia a ela um
// débito que nunca esteve lá — R$ 610 de parcela viravam R$ 610 a mais para
// gastar. Achado pela revisão do PR #917.

test('fetchBalances (SDK): usa o saldo integral por padrão e aceita a data de fechamento', async () => {
  const tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-ledger-end-'));
  const dataDir = path.join(tmpDir, 'actual-budget');
  fs.mkdirSync(dataDir, { recursive: true });
  const origDataDir = process.env.AB_DATA_DIR;
  process.env.AB_DATA_DIR = dataDir;
  delete require.cache[require.resolve('../config/config.js')];
  delete require.cache[require.resolve('../actual/sdk.js')];
  const freshConfig = require('../config/config.js');
  const origAccounts = freshConfig.actualBudget.accounts;
  const origDirect   = freshConfig.actualBudget.directDbPath;
  freshConfig.actualBudget.directDbPath = null;
  freshConfig.actualBudget.accounts = [{ id: 'a_cc', name: 'Conta Corrente' }];

  /** @type {Array<Date|undefined>} */
  const cutoffs = [];
  const apiPath = require.resolve('@actual-app/api');
  const origApi = require.cache[apiPath];
  require.cache[apiPath] = /** @type {any} */ ({ exports: {
    init: async () => {}, downloadBudget: async () => {}, shutdown: async () => {},
    getBudgets: async () => [],
    // Espelha o SQL real do SDK: `... AND date <= cutoff`.
    getAccountBalance: async (_id, cutoff) => { cutoffs.push(cutoff); return 100000; },
  } });

  try {
    const sdk = require('../actual/sdk.js');
    sdk.configure({ dryRun: false });
    await sdk.fetchBalances();
    assert.equal(cutoffs.length, 1, 'uma leitura por conta configurada');
    const cutoff = cutoffs[0];
    assert.ok(cutoff instanceof Date, 'o cutoff é obrigatório — sem ele o SDK para em hoje');
    assert.ok(cutoff.getFullYear() >= 9999,
      'o cutoff precisa cobrir o razão inteiro, como o ramo SQLite; parar em hoje deixaria a '
      + 'parcela futura fora do saldo enquanto a folga diária a desconta');
    const through = new Date(2026, 11, 31);
    await sdk.fetchBalances(through);
    assert.deepEqual(cutoffs, [cutoff, through]);
  } finally {
    if (origApi) require.cache[apiPath] = origApi; else delete require.cache[apiPath];
    freshConfig.actualBudget.accounts     = origAccounts;
    freshConfig.actualBudget.directDbPath = origDirect;
    if (origDataDir === undefined) delete process.env.AB_DATA_DIR;
    else process.env.AB_DATA_DIR = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../config/config.js')];
    delete require.cache[require.resolve('../actual/sdk.js')];
  }
});

// --- setTransactionNotes ---

test('setTransactionNotes: sync que falha depois de gravar devolve syncPending em vez de lançar', async () => {
  const updates = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => { throw new Error('sem rede'); },
  });
  sdk.configure({ dryRun: false });

  const res = await sdk.setTransactionNotes('t1', 'Padaria');
  assert.deepEqual(updates, [{ id: 't1', fields: { notes: 'Padaria' } }]);
  assert.deepEqual(res, { dryRun: false, syncPending: true });
  cleanupSdk(apiPath, tmpDir);
});

test('setTransactionNotes: sync concluído devolve syncPending false; falha ao gravar continua lançando', async () => {
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    updateTransaction: async () => {},
    sync: async () => {},
  });
  sdk.configure({ dryRun: false });
  assert.deepEqual(await sdk.setTransactionNotes('t1', 'Padaria'), { dryRun: false, syncPending: false });
  cleanupSdk(apiPath, tmpDir);

  const failing = loadSdkWithMockApi({
    updateTransaction: async () => { throw new Error('boom'); },
    sync: async () => {},
  });
  failing.sdk.configure({ dryRun: false });
  await assert.rejects(failing.sdk.setTransactionNotes('t1', 'Padaria'), { message: 'boom' });
  cleanupSdk(failing.apiPath, failing.tmpDir);
});

// --- resolvePayee / setTransactionPayee (edição do favorecido na linha) ---

const MOCK_PAYEES = [
  { id: 'pay-padaria', name: 'Padaria Estrela' },
  { id: 'pay-cafe', name: 'Café São João' },
  { id: 'pay-transfer', name: 'Conta Investimento', transfer_acct: 'acc-inv' },
];

test('resolvePayee: ID existente é validado e devolve o nome canônico', async () => {
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({ getPayees: async () => MOCK_PAYEES });
  sdk.configure({ dryRun: false });
  assert.deepEqual(await sdk.resolvePayee({ payeeId: 'pay-padaria' }),
    { payeeId: 'pay-padaria', payeeName: 'Padaria Estrela', dryRun: false });
  cleanupSdk(apiPath, tmpDir);
});

test('resolvePayee: ID apagado/inexistente é invalidPayee', async () => {
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({ getPayees: async () => MOCK_PAYEES });
  sdk.configure({ dryRun: false });
  await assert.rejects(sdk.resolvePayee({ payeeId: 'pay-apagado' }), { code: 'invalidPayee' });
  cleanupSdk(apiPath, tmpDir);
});

test('resolvePayee: nome existente é reaproveitado sem diferenciar caixa nem acentos', async () => {
  let creates = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getPayees: async () => MOCK_PAYEES,
    createPayee: async () => { creates++; return 'pay-novo'; },
  });
  sdk.configure({ dryRun: false });
  assert.deepEqual(await sdk.resolvePayee({ payeeName: '  cafe sao joao  ' }),
    { payeeId: 'pay-cafe', payeeName: 'Café São João', dryRun: false });
  assert.equal(creates, 0, 'não pode duplicar o favorecido existente');
  cleanupSdk(apiPath, tmpDir);
});

test('resolvePayee: nome novo cria o favorecido e devolve o nome aparado', async () => {
  const created = [];
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getPayees: async () => MOCK_PAYEES,
    createPayee: async payee => { created.push(payee); return 'pay-novo'; },
  });
  sdk.configure({ dryRun: false });
  assert.deepEqual(await sdk.resolvePayee({ payeeName: '  Padaria   Nova  ' }),
    { payeeId: 'pay-novo', payeeName: 'Padaria Nova', dryRun: false });
  assert.deepEqual(created, [{ name: 'Padaria Nova' }]);
  cleanupSdk(apiPath, tmpDir);
});

test('resolvePayee: dry-run não cria favorecido', async () => {
  let creates = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getPayees: async () => MOCK_PAYEES,
    createPayee: async () => { creates++; return 'pay-novo'; },
  });
  sdk.configure({ dryRun: true });
  const res = await sdk.resolvePayee({ payeeName: 'Padaria Nova' });
  assert.deepEqual(res, { payeeId: '(novo)', payeeName: 'Padaria Nova', dryRun: true });
  assert.equal(creates, 0);
  cleanupSdk(apiPath, tmpDir);
});

test('resolvePayee: ID de favorecido de transferência é invalidPayee e não grava', async () => {
  // Atribuir um favorecido com transfer_acct faria o Actual criar a
  // contrapartida e alterar o saldo da conta de destino.
  const updates = [];
  let creates = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getPayees: async () => MOCK_PAYEES,
    createPayee: async () => { creates++; return 'pay-novo'; },
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
  });
  sdk.configure({ dryRun: false });
  await assert.rejects(sdk.resolvePayee({ payeeId: 'pay-transfer' }), { code: 'invalidPayee' });
  assert.deepEqual(updates, [], 'nenhuma transação pode ser escrita');
  assert.equal(creates, 0);
  cleanupSdk(apiPath, tmpDir);
});

test('resolvePayee: nome de favorecido de transferência é transferPayee e não duplica', async () => {
  const updates = [];
  let creates = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    getPayees: async () => MOCK_PAYEES,
    createPayee: async () => { creates++; return 'pay-novo'; },
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
  });
  sdk.configure({ dryRun: false });
  await assert.rejects(sdk.resolvePayee({ payeeName: '  conta investimento  ' }),
    { code: 'transferPayee' });
  assert.deepEqual(updates, [], 'nenhuma transação pode ser escrita');
  assert.equal(creates, 0, 'não pode criar um favorecido de comerciante com o mesmo nome');
  cleanupSdk(apiPath, tmpDir);
});

test('setTransactionPayee: grava o FK e sincroniza; falha do sync devolve syncPending', async () => {
  const updates = [];
  let syncCalls = 0;
  const { sdk, apiPath, tmpDir } = loadSdkWithMockApi({
    updateTransaction: async (id, fields) => { updates.push({ id, fields }); },
    sync: async () => { syncCalls++; },
  });
  sdk.configure({ dryRun: false });
  assert.deepEqual(await sdk.setTransactionPayee('t1', 'pay-cafe'), { dryRun: false, syncPending: false });
  assert.deepEqual(updates, [{ id: 't1', fields: { payee: 'pay-cafe' } }]);
  assert.equal(syncCalls, 1);
  cleanupSdk(apiPath, tmpDir);

  const offline = loadSdkWithMockApi({
    updateTransaction: async () => {},
    sync: async () => { throw new Error('sem rede'); },
  });
  offline.sdk.configure({ dryRun: false });
  assert.deepEqual(await offline.sdk.setTransactionPayee('t1', 'pay-cafe'), { dryRun: false, syncPending: true });
  cleanupSdk(offline.apiPath, offline.tmpDir);
});
