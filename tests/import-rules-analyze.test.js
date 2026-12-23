'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const { createProposalStore } = require('../actual/import-rules/store.js');
const { ON_BUDGET, CATEGORY_EMPTY, semanticHash } = require('../actual/import-rules/domain.js');

function manualJob(force = false) {
  return { source: 'manual', force };
}

function safePreRule() {
  return {
    id: 'rule-pre', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: 'DL*UBER' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-uber' }],
  };
}

function safeRegularRule(category = 'c-transport') {
  return {
    id: 'rule-regular', stage: null, conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, { field: 'payee', op: 'is', value: 'p-uber' }],
    actions: [{ field: 'category', op: 'set', value: category }],
  };
}

function legacyLowEvidenceCandidate() {
  const rule = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: 'OLD*SHOP' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-old' }],
  };
  return {
    kind: 'pre', origin: 'detector', rule,
    predicateRef: {
      transactionId: 'old-1', field: 'imported_payee', extractor: 'exact', valueHash: semanticHash('OLD*SHOP'),
    },
    metrics: { occurrences: 4, consistency: 1, recentOccurrences: 4 },
    conflicts: [], dependencyHash: semanticHash({ rule, source: 'old-policy' }),
    evidenceSignature: semanticHash('old-evidence'),
    evidence: [{ transactionId: 'old-1', role: 'positive', transactionHash: semanticHash('old-transaction') }],
  };
}

function createFixture(t, { rules = [], withMixedPayee = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-analyze-'));
  const dbPath = path.join(dir, 'actual.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER, closed INTEGER, tombstone INTEGER);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER, hidden INTEGER);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, hidden INTEGER);
    CREATE TABLE transactions (
      id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT, description TEXT,
      imported_description TEXT, notes TEXT, category TEXT, schedule TEXT,
      transferred_id TEXT, isParent INTEGER, isChild INTEGER, tombstone INTEGER, raw_synced_data TEXT
    );
  `);
  db.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)').run('a-on', 'Conta', 0, 0, 0);
  db.prepare('INSERT INTO payees VALUES (?, ?)').run('p-uber', 'Uber');
  db.prepare('INSERT INTO category_groups VALUES (?, ?, ?, ?)').run('g-out', 'Saídas', 0, 0);
  db.prepare('INSERT INTO categories VALUES (?, ?, ?, ?)').run('c-transport', 'Transporte', 'g-out', 0);
  db.prepare('INSERT INTO categories VALUES (?, ?, ?, ?)').run('c-other', 'Outro', 'g-out', 0);
  const insert = db.prepare(`INSERT INTO transactions
    VALUES (@id, @date, -1000, 'a-on', 'p-uber', 'DL*UBER', '', @category, NULL, NULL, 0, 0, 0, NULL)`);
  insert.run({ id: 't-1', date: 20260821, category: 'c-transport' });
  insert.run({ id: 't-2', date: 20260820, category: 'c-transport' });
  insert.run({ id: 't-3', date: 20260819, category: null });
  insert.run({ id: 't-4', date: 20260818, category: 'c-transport' });
  insert.run({ id: 't-5', date: 20260817, category: 'c-transport' });
  insert.run({ id: 't-6', date: 20260816, category: 'c-transport' });
  if (withMixedPayee) {
    db.prepare('INSERT INTO payees VALUES (?, ?)').run('p-generic', 'Marketplace Teste');
    const mixed = db.prepare(`INSERT INTO transactions
      VALUES (@id, @date, -2000, 'a-on', 'p-generic', 'MKTPLACE', @notes, @category, NULL, NULL, 0, 0, 0, NULL)`);
    mixed.run({ id: 'm-1', date: 20260815, notes: 'Venda de Moeda Teste', category: 'c-other' });
    mixed.run({ id: 'm-2', date: 20260814, notes: 'Venda de Moeda Teste', category: 'c-other' });
    mixed.run({ id: 'm-3', date: 20260813, notes: 'Compra A', category: 'c-transport' });
    mixed.run({ id: 'm-4', date: 20260812, notes: 'Compra B', category: 'c-transport' });
  }
  db.close();

  const priorPath = config.actualBudget.directDbPath;
  config.actualBudget.directDbPath = dbPath;
  for (const modulePath of ['../actual/db.js', '../actual/import-rules/snapshot.js', '../actual/import-rules/analyze.js']) {
    try { delete require.cache[require.resolve(modulePath)]; } catch { /* module is intentionally absent in red state */ }
  }
  const liveRules = rules;
  const writes = [];
  const api = {
    async getPayees() {
      return [{ id: 'p-uber', name: 'Uber', tombstone: false },
        ...(withMixedPayee ? [{ id: 'p-generic', name: 'Marketplace Teste', tombstone: false }] : [])];
    },
    async getCategoryGroups() {
      return [{ id: 'g-out', name: 'Saídas', is_income: false, hidden: false, tombstone: false, categories: [
        { id: 'c-transport', name: 'Transporte', hidden: false, tombstone: false },
        { id: 'c-other', name: 'Outro', hidden: false, tombstone: false },
      ] }];
    },
    async getRules() { return liveRules; },
    async getSchedules() { return []; },
    async createRule() { writes.push('createRule'); },
    async updateRule() { writes.push('updateRule'); },
    async deleteRule() { writes.push('deleteRule'); },
  };
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => {
    store.close();
    config.actualBudget.directDbPath = priorPath;
    for (const modulePath of ['../actual/db.js', '../actual/import-rules/snapshot.js', '../actual/import-rules/analyze.js']) {
      try { delete require.cache[require.resolve(modulePath)]; } catch { /* no generated module during red state */ }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, api, liveRules, writes, analysis: require('../actual/import-rules/analyze.js') };
}

test('regra de categoria por descrição persiste sem o texto e materializa da transação âncora', async t => {
  // This would fail if the description predicate were rejected by the store or kept its text in the template.
  const { store, api, analysis } = createFixture(t, { withMixedPayee: true });
  const now = new Date('2026-08-21T12:00:00Z');
  const { readHistorySnapshot } = require('../actual/import-rules/snapshot.js');
  const { materializeProposalRule } = require('../actual/import-rules/index.js');

  const result = await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });

  assert.equal(result.status, 'completed');
  const listed = store.listProposals().find(item => item.predicateRef.field === 'notes');
  assert.ok(listed, 'description proposal must be stored');
  const proposal = store.getProposal(listed.id);
  assert.equal(proposal.kind, 'regular');
  assert.deepEqual(proposal.ruleTemplate.conditions.slice(2),
    [{ field: 'payee', op: 'is', value: 'p-generic' }, { field: 'notes', op: 'is', value: null }]);
  assert.equal(JSON.stringify(proposal.ruleTemplate).includes('Venda de Moeda Teste'), false);
  assert.equal(JSON.stringify(proposal.predicateRef).includes('Venda de Moeda Teste'), false);
  assert.match(proposal.predicateRef.transactionId, /^m-[12]$/);
  const snapshot = await readHistorySnapshot({ api, now });
  const rule = materializeProposalRule(snapshot, proposal);
  assert.equal(rule.conditions.length, 4);
  assert.deepEqual(rule.conditions.slice(2),
    [{ field: 'payee', op: 'is', value: 'p-generic' }, { field: 'notes', op: 'is', value: 'Venda de Moeda Teste' }]);
  assert.deepEqual(rule.actions, [{ field: 'category', op: 'set', value: 'c-other' }]);
});

test('análise idêntica termina sem novidades na segunda execução', async t => {
  const { store, api, analysis } = createFixture(t);
  const now = new Date('2026-08-21T12:00:00Z');

  const first = await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });
  const second = await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });

  assert.equal(first.status, 'completed');
  assert.ok(first.proposalsNew > 0);
  assert.equal(second.status, 'unchanged');
  assert.equal(second.proposalsNew, 0);
});

test('mudança da política invalida fingerprint antigo e aposenta proposta abaixo do piso', async t => {
  // This would fail if unchanged financial data skipped detectors after the evidence policy changed.
  const { store, api, analysis } = createFixture(t);
  const now = new Date('2026-08-21T12:00:00Z');
  const { readHistorySnapshot, snapshotFingerprint } = require('../actual/import-rules/snapshot.js');
  const snapshot = await readHistorySnapshot({ api, now });
  const oldRun = store.beginRun(manualJob(), snapshotFingerprint(snapshot), snapshot.transactions.length);
  store.mergeCandidates(oldRun.id, [legacyLowEvidenceCandidate()]);
  store.completeRun(oldRun.id, { status: 'completed' });
  const oldProposal = store.listProposals()[0];

  const result = await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });

  assert.equal(result.status, 'completed');
  assert.equal(store.getProposal(oldProposal.id).status, 'obsolete');
});

test('não adota regra segura acrescentada depois de uma baseline inicial vazia', async t => {
  const { store, api, liveRules, analysis } = createFixture(t);
  const now = new Date('2026-08-21T12:00:00Z');

  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });
  assert.deepEqual(store.listManagedRules(), []);

  liveRules.push(safePreRule());
  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(true), now });

  assert.deepEqual(store.listManagedRules(), []);
});

test('adota somente regras seguras iniciais e registra drift sem mutar o SDK', async t => {
  const legacy = {
    id: 'legacy', stage: 'pre', conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'is', value: 'DL*UBER' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-uber' }],
  };
  const { store, api, liveRules, writes, analysis } = createFixture(t, {
    rules: [safePreRule(), safeRegularRule(), legacy],
  });
  const now = new Date('2026-08-21T12:00:00Z');

  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });
  assert.deepEqual(store.listManagedRules().map(rule => rule.actualRuleId).sort(), ['rule-pre', 'rule-regular']);

  liveRules[1] = safeRegularRule('c-other');
  const result = await analysis.runImportRuleAnalysis({ store, api, job: manualJob(true), now });

  assert.equal(result.status, 'completed');
  assert.ok(store.listProposals().some(proposal => proposal.origin === 'drift' && proposal.status === 'conflict'));
  assert.deepEqual(writes, []);
});

test('adoção guarda o formato da regra sem o texto do banco, e a regra apagada continua descrita', async t => {
  // Falha se a regra adotada for guardada só como ID + hash (a apagada ficaria sem nome) ou com texto importado.
  const { store, api, liveRules, analysis } = createFixture(t, { rules: [safePreRule(), safeRegularRule()] });
  const now = new Date('2026-08-21T12:00:00Z');

  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });
  const adopted = store.listManagedRules().find(rule => rule.actualRuleId === 'rule-pre');
  assert.deepEqual(adopted.rule, {
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: null }],
    actions: [{ field: 'payee', op: 'set', value: 'p-uber' }],
  });
  assert.equal(fs.readFileSync(store.dbPath).includes(Buffer.from('DL*UBER')), false);

  liveRules.splice(0, 1);
  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(true), now });
  const drift = store.listProposals().find(proposal => proposal.origin === 'drift');
  assert.equal(drift.ruleTemplate.structuralState, 'missing');
  assert.deepEqual(store.listManagedRules().find(rule => rule.actualRuleId === 'rule-pre').rule, adopted.rule);
});

test('regra adotada antes do formato guardado ganha o formato da regra viva de mesmo conteúdo', async t => {
  // Falha se as regras adotadas antes da coluna nunca ganharem formato, ou se a de conteúdo editado ganhar.
  const { store, api, liveRules, analysis } = createFixture(t, { rules: [safePreRule(), safeRegularRule()] });
  const now = new Date('2026-08-21T12:00:00Z');
  store.adoptManagedRules([safePreRule(), safeRegularRule()].map(rule => ({
    semanticKey: semanticHash(rule), actualRuleId: rule.id, kind: rule.stage === 'pre' ? 'pre' : 'regular',
    semanticHash: semanticHash(rule), source: 'initial',
  })));
  const priorRun = store.beginRun(manualJob(), semanticHash('old-snapshot'), 0);
  store.completeRun(priorRun.id, { status: 'completed' });
  liveRules[1] = safeRegularRule('c-other');

  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(true), now });

  const byId = new Map(store.listManagedRules().map(rule => [rule.actualRuleId, rule.rule]));
  assert.equal(byId.get('rule-pre').actions[0].value, 'p-uber');
  assert.equal(byId.get('rule-regular'), null, 'regra editada não tem o conteúdo adotado para registrar');
});

test('análise lê do sidecar as categorias gravadas pela IA', async t => {
  // Fails if the analysis evaluates without the AI origin the pipeline recorded.
  const { store, api, analysis } = createFixture(t);
  const now = new Date('2026-08-21T12:00:00Z');
  const regular = () => store.listProposals({ kind: 'regular' })[0];

  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(), now });
  assert.equal(regular().confidence, 'high');

  store.recordAiCategorizations(['t-1', 't-2', 't-4'].map(transactionId => ({ transactionId, categoryId: 'c-transport' })));
  await analysis.runImportRuleAnalysis({ store, api, job: manualJob(true), now });
  assert.equal(regular().confidence, 'medium');
  assert.equal(regular().metrics.aiPositiveCount, 3);
});
