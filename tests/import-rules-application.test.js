'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ON_BUDGET, CATEGORY_EMPTY, semanticHash, semanticRule } = require('../actual/import-rules/domain.js');
const { transactionHash } = require('../actual/import-rules/snapshot.js');
const { evaluateCandidates, evaluateConsolidations } = require('../actual/import-rules/evaluate.js');
const {
  applyApprovedProposals,
  rollbackApplication,
} = require('../actual/import-rules/application.js');

function txn(overrides = {}) {
  return {
    id: 't1', date: 20260821, amount: -1000, account_id: 'a1', account_name: 'Conta',
    offbudget: 0, closed: 0, payee_id: 'p-old', payee_name: 'Antigo',
    imported_payee: 'DL*NOVO', notes: '', category_id: 'c-food', category_name: 'Comida',
    category_group: 'Saídas', is_income: 0, group_hidden: 0, category_hidden: 0,
    schedule_id: null, transferred_id: null, is_parent: 0, eligible: true,
    ...overrides,
  };
}

function snapshot({ rules = [], schedules = [], transactions = [txn()] } = {}) {
  return {
    readAt: '2026-08-21T12:00:00.000Z', transactions,
    payees: [{ id: 'p-old', name: 'Antigo', tombstone: false }, { id: 'p-new', name: 'Novo', tombstone: false }],
    categoryGroups: [{ id: 'g1', name: 'Saídas', hidden: false, tombstone: false, is_income: false, categories: [] }],
    categories: [{ id: 'c-food', name: 'Comida', hidden: false, tombstone: false, groupHidden: false, isIncome: false }],
    rules: structuredClone(rules), schedules: structuredClone(schedules),
  };
}

function preCandidate() {
  const rule = {
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: 'DL*NOVO' }],
    actions: [{ field: 'payee', op: 'set', value: 'p-new' }],
  };
  return {
    id: 'proposal-pre', kind: 'pre', origin: 'detector', status: 'approved', rule,
    ruleTemplate: { ...structuredClone(rule), conditions: [{ ...ON_BUDGET }, { field: 'imported_payee', op: 'is', value: null }] },
    predicateRef: { transactionId: 't1', field: 'imported_payee', extractor: 'exact', valueHash: semanticHash('DL*NOVO') },
    evidence: [{ transactionId: 't1', role: 'positive', transactionHash: transactionHash(txn()) }],
  };
}

function regularCandidate() {
  const rule = {
    stage: null, conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, { field: 'payee', op: 'is', value: 'p-old' }],
    actions: [{ field: 'category', op: 'set', value: 'c-food' }],
  };
  return {
    id: 'proposal-regular', kind: 'regular', origin: 'detector', status: 'approved', rule,
    ruleTemplate: structuredClone(rule),
    predicateRef: { transactionId: null, field: 'payee', extractor: 'literal', valueHash: semanticHash('p-old') },
    evidence: [],
  };
}

function legacyRegular() {
  return {
    id: 'rule-legacy', stage: null, conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: 'p-old' }],
    actions: [{ field: 'category', op: 'set', value: 'c-food' }],
  };
}

function approved(proposal, currentSnapshot) {
  return {
    version: 1, semanticKey: semanticHash(proposal.rule), ...proposal,
    dependencyHash: evaluateCandidates([proposal], currentSnapshot)[0].dependencyHash,
  };
}

const SDK_FIELD_TYPES = Object.freeze({
  account: 'id', category: 'id', payee: 'id', imported_payee: 'string', notes: 'string',
});

function sdkSerializedRule(rule) {
  const serialized = structuredClone(rule);
  serialized.conditions = serialized.conditions.map(condition => ({
    ...condition,
    type: condition.type ?? SDK_FIELD_TYPES[condition.field],
  }));
  serialized.actions = serialized.actions.map(action => ({
    ...action,
    type: action.type ?? SDK_FIELD_TYPES[action.field],
  }));
  return serialized;
}

function fakeStore(proposals) {
  let sequence = 0;
  const applications = new Map();
  const store = {
    managedRules: [],
    rebases: [],
    adoptions: [],
    listManagedRules() { return structuredClone(store.managedRules); },
    rebaseManagedRules(change) { store.rebases.push(structuredClone(change)); return 0; },
    adoptManagedRules(rules) { store.adoptions.push(structuredClone(rules)); return rules.length; },
    getProposal(id) { return proposals.find(item => item.id === id) || null; },
    createApplication(payload = {}) {
      if ([...applications.values()].some(item => ['pending', 'running', 'rolling_back', 'rollback_failed'].includes(item.status))) {
        throw new Error('Unresolved application operation active');
      }
      const value = { id: `application-${++sequence}`, status: payload.status || 'running', proposalIds: payload.proposalIds || [], ...payload };
      applications.set(value.id, value);
      return structuredClone(value);
    },
    finalizeApplication(id, expected) {
      if (store.beforeFinalizeApplication) store.beforeFinalizeApplication();
      if (store.failFinalizeApplication) throw new Error('store finalize failed');
      const application = applications.get(id);
      const selected = expected.map(item => proposals.find(proposal => proposal.id === item.id));
      if (application?.status !== 'running' || selected.some((proposal, index) => !proposal || proposal.status !== 'approved'
        || proposal.version !== expected[index].version || proposal.dependencyHash !== expected[index].dependencyHash
        || proposal.semanticKey !== expected[index].semanticKey)) throw new Error('proposal changed during finalization');
      for (const proposal of selected) proposal.status = 'applied';
      return store.updateApplication(id, { status: 'completed', error: null });
    },
    finalizeRollback(sourceId, rollbackId) {
      if (store.failFinalizeRollback) throw new Error('rollback finalize failed');
      const source = applications.get(sourceId);
      const rollback = applications.get(rollbackId);
      if (source?.status !== 'completed' || rollback?.status !== 'running') throw new Error('rollback state changed');
      store.updateApplication(sourceId, { status: 'rolled_back', error: null });
      return { source: store.getApplication(sourceId), rollback: store.updateApplication(rollbackId, { status: 'completed', error: null }) };
    },
    finalizeFailedApplicationRecovery(id, expected) {
      const application = applications.get(id);
      if (application?.status !== 'rollback_failed' || application.manifestPath !== expected.sourceManifestPath) {
        throw new Error('failed application changed during recovery');
      }
      return store.updateApplication(id, {
        status: 'rolled_back', error: null,
        backupPath: expected.backupPath, backupSha256: expected.backupSha256,
        manifestPath: expected.manifestPath,
      });
    },
    updateApplication(id, patch) {
      const value = { ...applications.get(id), ...patch };
      applications.set(id, value);
      return structuredClone(value);
    },
    getApplication(id) { const value = applications.get(id); return value ? structuredClone(value) : null; },
    applications,
  };
  return store;
}

function harness(t, { proposals, initialSnapshot, failCreateAt = 0, mutateThenThrowCreateAt = 0, duplicateMutateThenThrow = false, mutateThenThrowSchedule = false, returnedCreateId = undefined, loadFailure = false, snapshotFailure = false, mutateProtectedAfterSync = false, mutateScheduleAfterSync = false, scheduleResetsDate = false, collateralOnCreate = null, collateralAfterSync = null, fingerprintMismatch = false, sdkSerializedRules = false, sdkConditionTypeOverride = null, failDeleteAt = 0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-application-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const backupPath = path.join(dir, 'verified.bak');
  fs.writeFileSync(backupPath, 'verified');
  const writes = [];
  const rules = structuredClone(initialSnapshot.rules);
  const payees = structuredClone(initialSnapshot.payees);
  const schedules = structuredClone(initialSnapshot.schedules);
  // Raw transaction rows of the simulated budget, independent from the history
  // snapshot: tests can add/remove rows to model what the SDK left behind.
  const stateTransactions = structuredClone(initialSnapshot.transactions || []);
  let createCalls = 0;
  let deleteCalls = 0;
  let protectedVersion = 'same';
  let scheduleUpdates = 0;
  let syncCalls = 0;
  const api = {
    async getRules() {
      const result = sdkSerializedRules ? rules.map(sdkSerializedRule) : rules;
      if (sdkConditionTypeOverride && result[0]?.conditions?.length) {
        result[0].conditions[result[0].conditions.length - 1].type = sdkConditionTypeOverride;
      }
      return structuredClone(result);
    },
    async getPayees() { return structuredClone(payees); },
    async getSchedules() { return structuredClone(schedules); },
    async createRule(rule) {
      writes.push(`create:${rule.stage === 'pre' ? 'pre' : 'regular'}`);
      createCalls++;
      if (failCreateAt === createCalls) throw new Error('create failed');
      const created = { ...structuredClone(rule), id: `rule-${createCalls}` };
      rules.push(created);
      if (collateralOnCreate === 'rule' && rules.find(item => item.id === 'rule-existing')) {
        rules.find(item => item.id === 'rule-existing').options = { collateral: true };
      }
      if (collateralOnCreate === 'payee' && payees[0]) payees[0].name = 'Alterado colateralmente';
      if (duplicateMutateThenThrow && mutateThenThrowCreateAt === createCalls) rules.push({ ...structuredClone(rule), id: `rule-${createCalls}-duplicate` });
      if (mutateThenThrowCreateAt === createCalls) throw new Error('create mutated then failed');
      return returnedCreateId === undefined ? created : returnedCreateId === null ? {} : { ...created, id: returnedCreateId };
    },
    async updateRule(rule) {
      writes.push(`updateRule:${rule.id}`);
      const index = rules.findIndex(item => item.id === rule.id);
      rules[index] = structuredClone(rule);
      return rule;
    },
    async deleteRule(id) {
      writes.push(`deleteRule:${id}`);
      deleteCalls++;
      if (failDeleteAt === deleteCalls) throw new Error('delete failed');
      const index = rules.findIndex(item => item.id === id);
      if (index >= 0) rules.splice(index, 1);
    },
    async deletePayee(id) {
      writes.push(`deletePayee:${id}`);
      const index = payees.findIndex(item => item.id === id);
      if (index >= 0) payees.splice(index, 1);
    },
    async updateSchedule(id, patch, resetNextDate) {
      writes.push(`schedule:${id}:${patch.payee}:${resetNextDate}`);
      const schedule = schedules.find(item => item.id === id);
      schedule.payee = patch.payee;
      if (mutateThenThrowSchedule && scheduleUpdates === 0) {
        scheduleUpdates++;
        throw new Error('schedule mutated then failed');
      }
      scheduleUpdates++;
      if (scheduleResetsDate && scheduleUpdates === 1) schedule.next_date = '2099-01-01';
      if (scheduleResetsDate && scheduleUpdates > 1) schedule.next_date = '2026-09-10';
    },
    async sync() {
      writes.push('sync');
      syncCalls++;
      if (mutateProtectedAfterSync) protectedVersion = 'changed';
      if (mutateScheduleAfterSync && schedules[0]) schedules[0].tombstone = true;
      if (syncCalls === 1 && collateralAfterSync === 'rule' && rules.find(item => item.id === 'rule-existing')) {
        rules.find(item => item.id === 'rule-existing').tombstone = true;
      }
      if (syncCalls === 1 && collateralAfterSync === 'payee' && payees[0]) payees[0].tombstone = true;
    },
  };
  const store = fakeStore(proposals);
  const sdk = {
    dbPath: path.join(dir, 'db.sqlite'),
    async stabilizeActualAPI() { writes.push('stabilize'); return api; },
    async shutdown() { writes.push('shutdown'); },
    async loadActualAPIFromCache() {
      writes.push('reopen');
      if (loadFailure) throw new Error('load failed');
      return api;
    },
    async loadActualAPI() {
      writes.push('load');
      if (loadFailure) throw new Error('load failed');
      return api;
    },
  };
  const args = {
    proposalIds: proposals.map(item => item.id), store, sdk,
    backup: () => { writes.push('backup'); return { path: backupPath, size: 8, sha256: 'a'.repeat(64), integrity: 'ok' }; },
    captureFingerprint: targetPath => ({ sha256: fingerprintMismatch && targetPath === sdk.dbPath ? '2'.repeat(64) : '1'.repeat(64) }),
    checkIntegrity: () => 'ok',
    captureState: () => {
      const tables = [
        { name: 'budget', columns: ['id'], rowCount: 1, sha256: semanticHash(protectedVersion) },
        {
          name: 'transactions', columns: ['id', 'date', 'amount', 'description'],
          rowCount: stateTransactions.length,
          sha256: semanticHash([...stateTransactions]
            .sort((left, right) => String(left.id).localeCompare(String(right.id), 'en'))),
        },
      ];
      return { tableNames: ['budget', 'transactions'], tables, sha256: semanticHash(tables) };
    },
    readSnapshot: async () => {
      if (snapshotFailure) throw new Error('snapshot failed');
      return {
        ...structuredClone(initialSnapshot), rules: rules.map(rule => semanticRule(rule)),
        payees: payees.map(payee => ({ id: payee.id, name: payee.name, tombstone: Boolean(payee.tombstone) })),
        schedules: structuredClone(schedules),
      };
    },
  };
  return { args, store, sdk, api, rules, payees, schedules, stateTransactions, writes, backupPath };
}

test('falha de backup acontece antes de qualquer mutação SDK', async t => {
  // Fails if an SDK write can precede the verified physical backup.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  fixture.args.backup = () => { throw new Error('disk full'); };

  await assert.rejects(() => applyApprovedProposals(fixture.args), /disk full/);
  assert.deepEqual(fixture.writes, ['stabilize', 'shutdown']);
});

test('apply estabiliza, fecha, faz backup e reabre somente o cache antes de mutar', async t => {
  // Fails if loadActualAPI can download a different database after the representative backup.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  await applyApprovedProposals(fixture.args);
  assert.deepEqual(fixture.writes.slice(0, 4), ['stabilize', 'shutdown', 'backup', 'reopen']);
  assert.equal(fixture.writes.includes('load'), false);
  assert.ok(fixture.writes.indexOf('reopen') < fixture.writes.indexOf('create:pre'));
});

test('apply aceita a mesma regra quando getRules acrescenta os types derivados pelo SDK', async t => {
  // Catches literal hashing of createRule input against the normalized getRules result.
  const current = snapshot();
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, sdkSerializedRules: true });

  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.equal(proposal.status, 'applied');
  assert.equal(fixture.rules.length, 1);
  assert.equal(fixture.rules[0].id, 'rule-1');
});

test('reconciliação pendente reconhece e remove regra serializada pelo SDK', async t => {
  // Catches reuse of the unnormalized intended hash after createRule mutates and rejects.
  const current = snapshot();
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, {
    proposals: [proposal], initialSnapshot: current,
    sdkSerializedRules: true, mutateThenThrowCreateAt: 1,
  });

  await assert.rejects(() => applyApprovedProposals(fixture.args), /create mutated then failed/);

  assert.deepEqual(fixture.rules, []);
  assert.ok(fixture.writes.includes('deleteRule:rule-1'));
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
});

test('type presente e incompatível continua sendo divergência de inventário', async t => {
  // Catches a canonicalizer that discards every type instead of filling only absent SDK metadata.
  const current = snapshot();
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, {
    proposals: [proposal], initialSnapshot: current,
    sdkSerializedRules: true, sdkConditionTypeOverride: 'string',
  });

  await assert.rejects(
    () => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'ENTITY_INVENTORY_CHANGED',
  );
  assert.equal(fixture.store.getApplication('application-1').status, 'rollback_failed');
  assert.equal(fixture.rules.length, 1);
});

test('apply recusa reopen cujo fingerprint não corresponde ao backup sem mutação', async t => {
  // Fails if cache reopen may silently replace the database represented by the backup.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, fingerprintMismatch: true });
  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'ACTIVE_DATABASE_CHANGED');
  assert.equal(fixture.writes.some(write => write.startsWith('create:')), false);
  assert.equal(fixture.store.getApplication('application-1').status, 'failed');
});

test('dependência stale e diagnóstico de drift nunca são aplicados', async t => {
  // Fails if approval bypasses fresh dependency evaluation or drift diagnostics become executable.
  const current = snapshot();
  const stale = { ...approved(preCandidate(), current), dependencyHash: 'b'.repeat(64) };
  const fixture = harness(t, { proposals: [stale], initialSnapshot: current });
  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.writes.some(write => write.startsWith('create:')), false);

  const drift = { ...stale, id: 'proposal-drift', origin: 'drift', status: 'approved' };
  const second = harness(t, { proposals: [drift], initialSnapshot: current });
  await assert.rejects(() => applyApprovedProposals(second.args), error => /** @type {any} */ (error).code === 'PROPOSAL_NOT_APPLICABLE');
  assert.deepEqual(second.writes, []);
});

test('revalidação nunca aplica proposta que passou a estar coberta', async t => {
  // Fails if a matching legacy rule can coexist with an orphan approved proposal and produce a duplicate.
  const current = snapshot({ rules: [legacyRegular()] });
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });

  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.writes.some(write => write.startsWith('create:')), false);
  assert.deepEqual(fixture.rules, [legacyRegular()]);
});

test('cria somente regras PRE e REGULAR aprovadas e sincroniza', async t => {
  // Fails if either approved rule kind is skipped or materialized from stale raw text.
  const current = snapshot();
  const proposals = [approved(preCandidate(), current), approved(regularCandidate(), current)];
  const fixture = harness(t, { proposals, initialSnapshot: current });

  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.deepEqual(proposals.map(proposal => proposal.status), ['applied', 'applied']);
  assert.deepEqual(fixture.rules.map(rule => rule.stage), ['pre', null]);
  assert.equal(fixture.rules[0].conditions[1].value, 'DL*NOVO');
  assert.deepEqual(fixture.writes.filter(write => write.startsWith('create:')), ['create:pre', 'create:regular']);
  assert.equal(fs.readFileSync(result.manifestPath, 'utf8').includes('DL*NOVO'), false);
});

test('falha parcial exclui regras criadas em ordem inversa', async t => {
  // Fails if partial SDK mutation leaves earlier rules behind or rolls them back forward.
  // Three destinations: identical proposals would now become one rule.
  const current = snapshot();
  current.categories.push({ id: 'c-other', name: 'Outra', hidden: false, tombstone: false, groupHidden: false, isIncome: false });
  const otherCategory = regularCandidate();
  otherCategory.rule.actions[0].value = 'c-other';
  otherCategory.ruleTemplate.actions[0].value = 'c-other';
  const first = approved({ ...preCandidate(), id: 'proposal-1' }, current);
  const second = approved({ ...regularCandidate(), id: 'proposal-2' }, current);
  const third = approved({ ...otherCategory, id: 'proposal-3' }, current);
  const fixture = harness(t, { proposals: [first, second, third], initialSnapshot: current, failCreateAt: 3 });

  await assert.rejects(() => applyApprovedProposals(fixture.args), /create failed/);

  assert.deepEqual(fixture.writes.filter(write => write.startsWith('deleteRule:')), ['deleteRule:rule-2', 'deleteRule:rule-1']);
  assert.deepEqual(fixture.rules, []);
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
});

test('mudança em transação ou budget aciona rollback automático', async t => {
  // Fails if post-sync protected-state drift is accepted as a successful application.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, mutateProtectedAfterSync: true });

  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'PROTECTED_STATE_CHANGED');

  assert.ok(fixture.writes.includes('deleteRule:rule-1'));
  assert.deepEqual(fixture.rules, []);
  assert.equal(proposal.status, 'approved');
  assert.equal(fixture.store.getApplication('application-1').status, 'rollback_failed');
});

test('falha ao fechar propostas no store aciona rollback lógico', async t => {
  // Fails if sidecar finalization happens before post-checks or can fail after leaving SDK rules installed.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  fixture.store.failFinalizeApplication = true;

  await assert.rejects(() => applyApprovedProposals(fixture.args), /store finalize failed/);

  assert.deepEqual(fixture.rules, []);
  assert.ok(fixture.writes.includes('deleteRule:rule-1'));
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
  assert.equal(proposal.status, 'approved');
});

test('mudança de versão/dependência antes da finalização aciona rollback', async t => {
  // Fails if the application finalizes proposal IDs without approval-time identity.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  fixture.store.beforeFinalizeApplication = () => { proposal.version++; proposal.dependencyHash = '3'.repeat(64); };
  await assert.rejects(() => applyApprovedProposals(fixture.args), /proposal changed/i);
  assert.deepEqual(fixture.rules, []);
  assert.equal(proposal.status, 'approved');
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
});

test('createRule que muta e rejeita é reconciliado pelo inventário e revertido', async t => {
  // Fails if pending create operations are skipped after the SDK mutates before rejecting.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, mutateThenThrowCreateAt: 1 });
  await assert.rejects(() => applyApprovedProposals(fixture.args), /create mutated then failed/);
  assert.deepEqual(fixture.rules, []);
  assert.ok(fixture.writes.includes('deleteRule:rule-1'));
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
  const manifest = JSON.parse(fs.readFileSync(fixture.store.getApplication('application-1').manifestPath, 'utf8'));
  assert.equal(manifest.operations[0].reconciliation.result, 'discovered');
  assert.equal(manifest.operations[0].reconciliation.id, 'rule-1');
  assert.deepEqual(Object.keys(manifest.inventories).sort(), ['payees', 'rules', 'schedules']);
});

test('createRule pending com múltiplos matches fica rollback_failed sem apagar ambiguamente', async t => {
  // Fails if reconciliation guesses among multiple newly appeared rules.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, {
    proposals: [proposal], initialSnapshot: current, mutateThenThrowCreateAt: 1, duplicateMutateThenThrow: true,
  });
  await assert.rejects(() => applyApprovedProposals(fixture.args), /create mutated then failed/);
  assert.equal(fixture.rules.length, 2);
  assert.equal(fixture.writes.some(write => write.startsWith('deleteRule:')), false);
  assert.equal(fixture.store.getApplication('application-1').status, 'rollback_failed');
});

test('createRule que altera entidade pré-existente nunca conclui e preserva backup para recuperação', async t => {
  // Fails if create validation checks only the newly returned rule and ignores collateral edits.
  for (const collateralOnCreate of /** @type {const} */ (['rule', 'payee'])) {
    const existing = { ...regularCandidate().rule, id: 'rule-existing', options: { original: true }, _migrationKey: 'original' };
    const current = snapshot({ rules: [existing] });
    const proposal = approved(preCandidate(), current);
    const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, collateralOnCreate });
    await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'ENTITY_INVENTORY_CHANGED');
    assert.equal(fixture.rules.some(rule => rule.id === 'rule-1'), false, collateralOnCreate);
    assert.equal(fixture.store.getApplication('application-1').status, 'rollback_failed', collateralOnCreate);
    assert.equal(fixture.store.getApplication('application-1').backupPath, fixture.backupPath, collateralOnCreate);
  }
});

test('postcheck integral detecta alteração tardia de rule/payee pré-existente', async t => {
  // Fails if final postcheck validates only created rules after sync.
  for (const collateralAfterSync of /** @type {const} */ (['rule', 'payee'])) {
    const existing = { ...regularCandidate().rule, id: 'rule-existing', options: { original: true }, _migrationKey: 'original' };
    const current = snapshot({ rules: [existing] });
    const proposal = approved(preCandidate(), current);
    const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, collateralAfterSync });
    await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'ENTITY_INVENTORY_CHANGED');
    assert.equal(fixture.rules.some(rule => rule.id === 'rule-1'), false, collateralAfterSync);
    assert.equal(fixture.store.getApplication('application-1').status, 'rollback_failed', collateralAfterSync);
  }
});

test('conflito REGULAR de schedule permanece bloqueador e não executa updateSchedule', async t => {
  // A related schedule conflict is diagnostic/blocking, not an automatic write.
  // Formato do SDK: a categoria do agendamento está na ação da regra dele.
  const scheduleRule = {
    id: 'rule-schedule-1', stage: null, conditionsOp: 'and',
    conditions: [{ op: 'is', field: 'payee', value: 'p-old' }, { op: 'is', field: 'account', value: 'a-on' }],
    actions: [{ op: 'link-schedule', value: 'schedule-1' }, { op: 'set', field: 'category', value: 'c-travel' }],
  };
  const current = snapshot({
    rules: [scheduleRule],
    schedules: [{ id: 'schedule-1', rule: 'rule-schedule-1', payee: 'p-old', next_date: '2026-09-10', completed: false }],
  });
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, mutateThenThrowSchedule: true });
  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.schedules[0].payee, 'p-old');
  assert.equal(fixture.schedules[0].next_date, '2026-09-10');
  assert.equal(fixture.writes.some(write => write.startsWith('schedule:')), false);
});

test('ID retornado preexistente é rejeitado e nunca apagado', async t => {
  // Fails if a stale/spoofed create result can authorize deletion of a pre-existing rule.
  // Another destination: with the same one the proposal would join the existing rule.
  const existingRule = preCandidate().rule;
  existingRule.conditions[1].value = 'DL*OUTRO';
  existingRule.actions[0].value = 'p-old';
  const existing = { ...existingRule, id: 'rule-existing' };
  const current = snapshot({ rules: [existing] });
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, returnedCreateId: 'rule-existing' });
  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'INVALID_CREATED_ID');
  assert.ok(fixture.rules.some(rule => rule.id === 'rule-existing'));
  assert.equal(fixture.writes.includes('deleteRule:rule-existing'), false);
});

test('IDs criados ausentes, longos ou repetidos são rejeitados e só o efeito novo é revertido', async t => {
  // Fails if returned IDs are accepted without syntax, length, and per-operation uniqueness checks.
  for (const returnedCreateId of [null, `r${'x'.repeat(128)}`]) {
    const current = snapshot();
    const proposal = approved(preCandidate(), current);
    const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, returnedCreateId });
    await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'INVALID_CREATED_ID');
    assert.deepEqual(fixture.rules, []);
  }

  const current = snapshot();
  const proposals = [approved({ ...preCandidate(), id: 'proposal-1' }, current), approved({ ...regularCandidate(), id: 'proposal-2' }, current)];
  const fixture = harness(t, { proposals, initialSnapshot: current, returnedCreateId: 'rule-1' });
  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'INVALID_CREATED_ID');
  assert.deepEqual(fixture.rules, []);
  assert.deepEqual(fixture.writes.filter(write => write.startsWith('deleteRule:')), ['deleteRule:rule-2', 'deleteRule:rule-1']);
});

test('hash completo de regra bloqueia rollback manual após editar metadados antes ignorados', async t => {
  // Fails if rule audit strips any field other than the top-level server ID.
  const edits = /** @type {Array<{field: string, value: any}>} */ ([
    { field: 'type', value: 'changed' }, { field: 'options', value: { changed: true } },
    { field: 'tombstone', value: true }, { field: '_migrationKey', value: 'changed' },
  ]);
  for (const { field, value } of edits) {
    const current = snapshot();
    const proposal = approved(preCandidate(), current);
    const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
    const applied = await applyApprovedProposals(fixture.args);
    fixture.rules[0][field] = value;
    await assert.rejects(() => rollbackApplication({
      applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
      backup: () => ({ path: fixture.backupPath, size: 8, sha256: '2'.repeat(64), integrity: 'ok' }),
      captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
      checkIntegrity: fixture.args.checkIntegrity,
    }), error => /** @type {any} */ (error).code === 'APPLICATION_DIVERGED');
    assert.ok(fixture.rules.some(rule => rule.id === 'rule-1'), field);
  }
});

test('backup verificado é persistido antes de falhas de reload/snapshot; manifesto inexistente não é alegado', async t => {
  // Fails if recovery metadata is delayed until after reload or a successful manifest rename.
  for (const mode of ['load', 'snapshot', 'manifest']) {
    const current = snapshot();
    const proposal = approved(preCandidate(), current);
    const fixture = harness(t, {
      proposals: [proposal], initialSnapshot: current, loadFailure: mode === 'load', snapshotFailure: mode === 'snapshot',
    });
    if (mode === 'manifest') fixture.args.manifestWriter = () => ({ path: '/never-created.json', async write() { throw new Error('manifest failed'); } });
    await assert.rejects(() => applyApprovedProposals(fixture.args), new RegExp(`${mode} failed`));
    const application = fixture.store.getApplication('application-1');
    assert.equal(application.backupPath, fixture.backupPath, mode);
    assert.equal(application.backupSha256, 'a'.repeat(64), mode);
    assert.equal(application.manifestPath ?? null, null, mode);
  }
});

test('aplicação PRE preserva next_date porque não alinha schedules', async t => {
  // PRE has no defensible schedule relation, so no reset or schedule write is possible.
  const current = snapshot({ schedules: [{ id: 'schedule-1', name: 'Fixa', payee: 'p-old', categoryId: 'c-food', next_date: '2026-09-10' }] });
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, scheduleResetsDate: true });
  await applyApprovedProposals(fixture.args);
  assert.equal(fixture.schedules[0].payee, 'p-old');
  assert.equal(fixture.schedules[0].next_date, '2026-09-10');
  assert.equal(fixture.writes.some(write => write.startsWith('schedule:')), false);
});

test('auditoria de schedule cobre todos os campos, inclusive metadados', async t => {
  // Fails if schedule auditing reuses the rule hash that intentionally discards tombstone/options metadata.
  const current = snapshot({ schedules: [{ id: 'schedule-1', name: 'Fixa', payee: 'p-new', next_date: '2026-09-10', tombstone: false }] });
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, mutateScheduleAfterSync: true });

  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'SCHEDULE_CHANGED');
  assert.ok(fixture.writes.includes('deleteRule:rule-1'));
});

test('integrity_check após sync falho aciona rollback antes da finalização', async t => {
  // Fails if application completion does not require a healthy active SQLite database.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  let checks = 0;
  fixture.args.checkIntegrity = () => {
    checks++;
    if (checks === 1) throw new Error('integrity failed');
    return 'ok';
  };
  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'ACTIVE_DATABASE_INTEGRITY_FAILED');
  assert.equal(checks, 2);
  assert.deepEqual(fixture.rules, []);
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
});

test('rollback manual cria backup e recusa regra editada depois da aplicação', async t => {
  // Fails if a manual rollback can overwrite a later user edit.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  fixture.rules[0].actions[0].value = 'p-old';
  let rollbackBackups = 0;

  await assert.rejects(() => rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => { rollbackBackups++; return { path: fixture.backupPath, size: 8, sha256: 'c'.repeat(64), integrity: 'ok' }; },
    captureState: fixture.args.captureState,
    captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity,
  }), error => /** @type {any} */ (error).code === 'APPLICATION_DIVERGED');

  assert.equal(rollbackBackups, 1);
  assert.equal(fixture.writes.filter(write => write === 'deleteRule:rule-1').length, 0);
  const rollbackRecord = fixture.store.getApplication('application-2');
  assert.equal(rollbackRecord.backupPath, fixture.backupPath);
  assert.equal(rollbackRecord.backupSha256, 'c'.repeat(64));
  assert.equal(rollbackRecord.manifestPath ?? null, null);
});

test('rollback manual estabiliza e reabre somente o cache representado pelo backup', async t => {
  // Fails if manual rollback can mutate a post-download database different from its recovery backup.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  fixture.writes.length = 0;
  await rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => { fixture.writes.push('backup'); return { path: fixture.backupPath, size: 8, sha256: '6'.repeat(64), integrity: 'ok' }; },
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity,
  });
  assert.deepEqual(fixture.writes.slice(0, 4), ['stabilize', 'shutdown', 'backup', 'reopen']);
  assert.equal(fixture.writes.includes('load'), false);
  assert.ok(fixture.writes.indexOf('reopen') < fixture.writes.indexOf('deleteRule:rule-1'));
});

test('rollback manual recusa fingerprint divergente antes de qualquer write lógico', async t => {
  // Fails if manual rollback trusts a backup taken before a later silent download/reopen change.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: '7'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState,
    captureFingerprint: targetPath => ({ sha256: targetPath === fixture.sdk.dbPath ? '2'.repeat(64) : '1'.repeat(64) }),
    checkIntegrity: fixture.args.checkIntegrity,
  }), error => /** @type {any} */ (error).code === 'ACTIVE_DATABASE_CHANGED');
  assert.equal(fixture.writes.slice(before).some(write => /^(deleteRule|updateRule|deletePayee|schedule):/.test(write)), false);
  assert.equal(fixture.store.getApplication('application-2').status, 'failed');
});

test('rollback manual recusa qualquer divergência de metadata do schedule antes de writes', async t => {
  // Fails if preflight compares only payee/next_date and overwrites a later schedule edit.
  const edits = /** @type {Array<{field: string, value: any}>} */ ([
    { field: 'name', value: 'Editado depois' }, { field: 'categoryId', value: 'c-other' }, { field: 'tombstone', value: true },
  ]);
  for (const { field, value } of edits) {
    const current = snapshot({ schedules: [{ id: 'schedule-1', name: 'Fixa', payee: 'p-old', categoryId: 'c-food', next_date: '2026-09-10', tombstone: false }] });
    const proposal = approved(regularCandidate(), current);
    const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
    const applied = await applyApprovedProposals(fixture.args);
    fixture.schedules[0][field] = value;
    const before = fixture.writes.length;
    await assert.rejects(() => rollbackApplication({
      applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
      backup: () => ({ path: fixture.backupPath, size: 8, sha256: '8'.repeat(64), integrity: 'ok' }),
      captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
      checkIntegrity: fixture.args.checkIntegrity,
    }), error => /** @type {any} */ (error).code === 'APPLICATION_DIVERGED');
    assert.equal(fixture.writes.slice(before).some(write => /^(deleteRule|updateRule|deletePayee|schedule):/.test(write)), false, field);
  }
});

test('rollback manual exige integrity_check após sync antes de finalizar estados', async t => {
  // Fails if the rollback audit can complete while the active database fails integrity_check.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  await assert.rejects(() => rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: '9'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: () => { throw new Error('manual integrity failed'); },
  }), error => /** @type {any} */ (error).code === 'ACTIVE_DATABASE_INTEGRITY_FAILED');
  assert.equal(fixture.store.getApplication(applied.id).status, 'completed');
  assert.equal(fixture.store.getApplication('application-2').status, 'rollback_failed');
});

test('rollback_failed com undo concluído é reconciliado sem writes e desbloqueia', async t => {
  // Fails if a false rollback postcheck keeps every later application blocked,
  // or if unblocking writes rules/transactions instead of only verifying state.
  const current = snapshot();
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  manifest.state = 'rolling_back';
  for (const operation of manifest.operations) operation.rollbackState = 'applied';
  fs.writeFileSync(applied.manifestPath, JSON.stringify(manifest));
  fixture.store.updateApplication(applied.id, { status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED' });

  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({ ...fixture.args, applicationId: applied.id }),
    error => /** @type {any} */ (error).code === 'ROLLBACK_POSTCHECK_FAILED');
  assert.equal(fixture.store.getApplication(applied.id).status, 'rollback_failed');
  assert.equal(fixture.writes.slice(before).some(write => write.startsWith('deleteRule')), false);

  fixture.rules.splice(0);
  const settled = await rollbackApplication({ ...fixture.args, applicationId: applied.id });
  assert.equal(settled.status, 'rolled_back');
  assert.equal(fixture.store.getApplication(applied.id).status, 'rolled_back');
  assert.equal(fixture.store.getApplication(applied.id).error, null);
  assert.equal(fixture.writes.slice(before).some(write => /^(deleteRule|create)/.test(write)), false);
});

test('rollback_failed com createRule pending destrava quando a sobra já foi removida', async t => {
  // Regressão: o SDK grava a regra e rejeita; o delete do rollback também falha,
  // deixando a operação pending. Depois da remoção manual da sobra, a
  // re-verificação não pode recusar o manifesto só porque a operação não está
  // applied: o inventário completo deve provar que o orçamento voltou ao estado
  // pré-aplicação, sem nenhuma escrita.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, {
    proposals: [proposal], initialSnapshot: current,
    mutateThenThrowCreateAt: 1, failDeleteAt: 1,
  });

  await assert.rejects(() => applyApprovedProposals(fixture.args), /create mutated then failed/);
  const application = fixture.store.getApplication('application-1');
  assert.equal(application.status, 'rollback_failed');
  const manifest = JSON.parse(fs.readFileSync(application.manifestPath, 'utf8'));
  assert.equal(manifest.state, 'rolling_back');
  assert.equal(manifest.operations[0].type, 'createRule');
  assert.equal(manifest.operations[0].state, 'pending');
  assert.equal(fixture.rules.length, 1, 'a sobra ficou porque o delete do rollback falhou');

  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({ ...fixture.args, applicationId: application.id }),
    error => /** @type {any} */ (error).code === 'ROLLBACK_POSTCHECK_FAILED');
  assert.equal(fixture.store.getApplication(application.id).status, 'rollback_failed');
  assert.deepEqual(fixture.writes.slice(before), ['stabilize', 'shutdown', 'reopen']);

  fixture.rules.splice(0);
  const beforeSettle = fixture.writes.length;
  const settled = await rollbackApplication({ ...fixture.args, applicationId: application.id });

  assert.equal(settled.status, 'rolled_back');
  assert.equal(fixture.store.getApplication(application.id).status, 'rolled_back');
  assert.equal(fixture.store.getApplication(application.id).error, null);
  assert.deepEqual(fixture.writes.slice(beforeSettle), ['stabilize', 'shutdown', 'reopen']);
});

test('rollback_failed aceita updateRule e deleteRule pending com inventários restaurados', async t => {
  // Cobre os demais tipos de operação de regra: o SDK pode gravar e rejeitar em
  // updateRule/deleteRule, deixando-as pending. A recuperação só pode liberar
  // depois que as regras originais estão exatamente de volta.
  const originals = [
    notesRule('rule-a', 'loja a'), notesRule('rule-b', 'lojab'), notesRule('rule-c', 'loja c'),
  ];
  const current = snapshot({ rules: originals });
  const proposal = approvedConsolidation(current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  manifest.state = 'rolling_back';
  for (const operation of manifest.operations) {
    assert.ok(['updateRule', 'deleteRule'].includes(operation.type));
    operation.state = 'pending';
  }
  fs.writeFileSync(applied.manifestPath, JSON.stringify(manifest));
  fixture.store.updateApplication(applied.id, { status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED' });
  fixture.rules.splice(0, fixture.rules.length, ...structuredClone(originals));

  const before = fixture.writes.length;
  const settled = await rollbackApplication({ ...fixture.args, applicationId: applied.id });

  assert.equal(settled.status, 'rolled_back');
  assert.equal(fixture.store.getApplication(applied.id).status, 'rolled_back');
  assert.deepEqual(fixture.writes.slice(before), ['stabilize', 'shutdown', 'reopen']);
});

test('rollback_failed recusa operação pending estruturalmente inválida sem writes', async t => {
  // Tipo desconhecido, ID inválido, hash divergente ou campo obrigatório
  // ausente nunca podem ser aceitos só porque o estado do orçamento confere.
  const current = snapshot();
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  const base = { ...manifest.operations[0], state: 'pending' };
  manifest.state = 'rolling_back';
  fixture.store.updateApplication(applied.id, { status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED' });
  fixture.rules.splice(0);
  const patches = [
    { label: 'tipo desconhecido', operation: { ...base, type: 'createTag' } },
    { label: 'hash divergente', operation: { ...base, appliedHash: 'b'.repeat(64) } },
    { label: 'ID inválido', operation: { ...base, id: 'bad id' } },
    { label: 'createPayee sem nome', operation: { ...base, type: 'createPayee', name: undefined } },
    { label: 'updateRule sem before', operation: { ...base, type: 'updateRule', id: 'rule-original' } },
    { label: 'deleteRule sem rule', operation: { ...base, type: 'deleteRule', id: 'rule-original' } },
    {
      label: 'updateTransaction sem hash válido',
      operation: {
        ...base, type: 'updateTransaction', id: 't1', beforeHash: 'x', afterPayee: 'p-new', beforePayee: null,
      },
    },
  ];

  for (const { label, operation } of patches) {
    fs.writeFileSync(applied.manifestPath, JSON.stringify({ ...manifest, operations: [operation] }));
    const before = fixture.writes.length;
    await assert.rejects(() => rollbackApplication({ ...fixture.args, applicationId: applied.id }),
      error => /** @type {any} */ (error).code === 'INVALID_APPLICATION_MANIFEST', label);
    assert.equal(fixture.store.getApplication(applied.id).status, 'rollback_failed', label);
    assert.deepEqual(fixture.writes.slice(before), [], label);
  }
});

test('rollback manual completed continua exigindo operações applied', async t => {
  // A tolerância a pending vale só para re-verificar rollback_failed; rollback
  // normal de uma aplicação completed não pode aceitar journal incompleto.
  const current = snapshot();
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  manifest.operations[0].state = 'pending';
  fs.writeFileSync(applied.manifestPath, JSON.stringify(manifest));

  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({ ...fixture.args, applicationId: applied.id }),
    error => /** @type {any} */ (error).code === 'INVALID_APPLICATION_MANIFEST');
  assert.equal(fixture.store.getApplication(applied.id).status, 'completed');
  assert.equal(fixture.writes.slice(before).some(write => /^(deleteRule|updateRule|create)/.test(write)), false);
});

test('rollback_failed nunca é liberado enquanto houver contrapartidas novas no orçamento', async t => {
  // Regressão da aplicação de 14h55: as 6 regras originais voltaram, mas 6
  // contrapartidas criadas pelo SDK continuavam no orçamento. A conferência
  // antiga olhava só regras/payees/schedules (e ignorava a tabela de
  // transações), então liberava a fila com sobras. Deve recusar e preservar
  // rollback_failed sem escrever nada no orçamento.
  const originals = Array.from({ length: 6 }, (_, index) => ({
    id: `rule-original-${index + 1}`, stage: null, conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'is', value: `original-${index + 1}` }],
    actions: [{ field: 'notes', op: 'set', value: `original-${index + 1}` }],
  }));
  const current = snapshot({ rules: originals });
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  manifest.state = 'rolling_back';
  for (const operation of manifest.operations) operation.rollbackState = 'applied';
  fs.writeFileSync(applied.manifestPath, JSON.stringify(manifest));
  fixture.store.updateApplication(applied.id, { status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED' });

  // Undo lógico concluído: a regra criada saiu e as 6 originais estão de volta.
  fixture.rules.splice(originals.length);
  assert.deepEqual(fixture.rules.map(rule => rule.id), originals.map(rule => rule.id));
  // Mas as 6 contrapartidas de transferência continuam no orçamento.
  for (let index = 1; index <= 6; index++) {
    fixture.stateTransactions.push(txn({ id: `contrapartida-${index}`, notes: `Transferência ${index}` }));
  }

  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({ ...fixture.args, applicationId: applied.id }),
    error => /** @type {any} */ (error).code === 'ROLLBACK_POSTCHECK_FAILED');
  assert.equal(fixture.store.getApplication(applied.id).status, 'rollback_failed');
  assert.equal(fixture.store.getApplication(applied.id).error, 'ROLLBACK_POSTCHECK_FAILED');
  assert.deepEqual(fixture.writes.slice(before), ['stabilize', 'shutdown', 'reopen']);
});

test('rollback_failed só destrava quando o estado protegido confere exatamente, inclusive transações', async t => {
  // Contraparte do teste acima: com as 6 originais de volta e nenhuma sobra,
  // o caso limpo realmente comprovado continua sendo liberado sem writes.
  const originals = Array.from({ length: 6 }, (_, index) => ({
    id: `rule-original-${index + 1}`, stage: null, conditionsOp: 'and',
    conditions: [{ field: 'notes', op: 'is', value: `original-${index + 1}` }],
    actions: [{ field: 'notes', op: 'set', value: `original-${index + 1}` }],
  }));
  const current = snapshot({ rules: originals });
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  manifest.state = 'rolling_back';
  for (const operation of manifest.operations) operation.rollbackState = 'applied';
  fs.writeFileSync(applied.manifestPath, JSON.stringify(manifest));
  fixture.store.updateApplication(applied.id, { status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED' });
  fixture.rules.splice(originals.length);

  const before = fixture.writes.length;
  const settled = await rollbackApplication({ ...fixture.args, applicationId: applied.id });

  assert.equal(settled.status, 'rolled_back');
  assert.equal(fixture.store.getApplication(applied.id).status, 'rolled_back');
  assert.equal(fixture.store.getApplication(applied.id).error, null);
  assert.deepEqual(fixture.writes.slice(before), ['stabilize', 'shutdown', 'reopen']);
});

test('rollback_failed sem inventário de transações no manifesto falha fechado', async t => {
  // Manifesto antigo não oferece evidência suficiente para provar que não há
  // sobras: não se infere limpeza pelos hashes das regras, mantém bloqueado.
  const current = snapshot();
  const proposal = approved(regularCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  manifest.state = 'rolling_back';
  delete manifest.protectedBefore;
  fs.writeFileSync(applied.manifestPath, JSON.stringify(manifest));
  fixture.store.updateApplication(applied.id, { status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED' });
  fixture.rules.splice(0);

  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({ ...fixture.args, applicationId: applied.id }),
    error => /** @type {any} */ (error).code === 'ROLLBACK_EVIDENCE_MISSING');
  assert.equal(fixture.store.getApplication(applied.id).status, 'rollback_failed');
  assert.equal(fixture.writes.slice(before).some(write => /^(create|update|delete|schedule|sync|backup)/.test(write)), false);
});

test('rollback manual persiste backup antes de cada falha pré-manifesto e não alega caminho inexistente', async t => {
  // Fails if any source-load, SDK-reload, or manifest-write gap loses verified rollback recovery metadata.
  for (const mode of ['source', 'load', 'manifest']) {
    const current = snapshot();
    const proposal = approved(preCandidate(), current);
    const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
    const applied = await applyApprovedProposals(fixture.args);
    const originalLoad = fixture.sdk.loadActualAPIFromCache;
    if (mode === 'load') fixture.sdk.loadActualAPIFromCache = async () => { throw new Error('load failed'); };
    const options = {
      applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
      backup: () => ({ path: fixture.backupPath, size: 8, sha256: '5'.repeat(64), integrity: 'ok' }),
      captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
      checkIntegrity: fixture.args.checkIntegrity,
      ...(mode === 'source' ? { loadManifest: () => { throw new Error('source failed'); } } : {}),
      ...(mode === 'manifest' ? { manifestWriter: () => ({ path: '/never-created-rollback.json', async write() { throw new Error('manifest failed'); } }) } : {}),
    };
    await assert.rejects(() => rollbackApplication(options), new RegExp(`${mode} failed`));
    const rollback = fixture.store.getApplication('application-2');
    assert.equal(rollback.backupPath, fixture.backupPath, mode);
    assert.equal(rollback.backupSha256, '5'.repeat(64), mode);
    assert.equal(rollback.manifestPath ?? null, null, mode);
    fixture.sdk.loadActualAPIFromCache = originalLoad;
  }
});

test('rollback manual recusa manifesto que não pertence à aplicação fonte', async t => {
  // Fails if a stale or swapped manifest path can authorize mutations for another application.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const before = fixture.writes.length;

  await assert.rejects(() => rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: '1'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity,
    loadManifest: () => ({ version: 1, kind: 'apply', state: 'completed', applicationId: 'application-other', operations: [] }),
  }), error => /** @type {any} */ (error).code === 'INVALID_APPLICATION_MANIFEST');

  assert.equal(fixture.writes.slice(before).some(write => /^(deleteRule|updateRule|deletePayee|schedule):/.test(write)), false);
});

test('rollback manual recusa manifesto sem inventários completos de segurança', async t => {
  // Fails if deleting audit inventories can downgrade manual rollback to partial checks.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(applied.manifestPath, 'utf8'));
  delete manifest.inventories;
  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: 'a'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity, loadManifest: () => manifest,
  }), error => /** @type {any} */ (error).code === 'INVALID_APPLICATION_MANIFEST');
  assert.equal(fixture.writes.slice(before).some(write => /^(deleteRule|updateRule|deletePayee|schedule):/.test(write)), false);
});

test('rollback manual compatível desfaz a aplicação e registra auditoria própria', async t => {
  // Fails if manual rollback lacks its own recovery point or does not reverse the source manifest.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);

  const result = await rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: 'd'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity,
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(fixture.rules, []);
  assert.equal(fixture.store.getApplication(applied.id).status, 'rolled_back');
  assert.equal(fixture.store.getApplication(result.id).status, 'completed');
});

test('falha da finalização atômica do rollback não divide estados', async t => {
  // Fails if source and rollback records are updated separately after SDK reversal.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  fixture.store.failFinalizeRollback = true;
  await assert.rejects(() => rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: '4'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity,
  }), /rollback finalize failed/);
  assert.equal(fixture.store.getApplication(applied.id).status, 'completed');
  assert.equal(fixture.store.getApplication('application-2').status, 'rollback_failed');
});

test('manifesto intermediário do rollback manual conserva seu próprio envelope de auditoria', async t => {
  // Fails if rollback progress accidentally serializes the source apply manifest under the new rollback path.
  const current = snapshot();
  const proposal = approved(preCandidate(), current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  const applied = await applyApprovedProposals(fixture.args);
  fixture.api.sync = async () => { throw new Error('rollback sync failed'); };
  const writes = [];
  const manifestWriter = () => ({
    path: path.join(path.dirname(fixture.backupPath), 'rollback.json'),
    async write(value) { writes.push(structuredClone(value)); },
  });

  await assert.rejects(() => rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: 'e'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity, manifestWriter,
  }), /rollback sync failed/);

  assert.ok(writes.length >= 2);
  assert.equal(writes.every(manifest => manifest.kind === 'rollback'), true);
  assert.equal(writes.every(manifest => manifest.sourceApplicationId === applied.id), true);
});

function notesRule(id, text, payee = 'p-new') {
  return {
    id, stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field: 'notes', op: 'contains', value: text }],
    actions: [{ field: 'payee', op: 'set', value: payee }],
  };
}

function approvedConsolidation(current) {
  const [candidate] = evaluateConsolidations(current);
  return { ...candidate, id: 'proposal-consolidation', status: 'approved', version: 1 };
}

const contentOf = rule => {
  const copy = structuredClone(rule);
  delete copy.id;
  return copy;
};

test('consolidação junta as alternativas numa regra e apaga as outras; rollback devolve as três', async t => {
  // Falha se juntar deixar regra repetida, apagar antes de editar, ou o rollback não trouxer de volta
  // o conteúdo exato (a apagada volta com ID novo: com o antigo o Actual a deixaria invisível).
  const keeper = notesRule('rule-a', 'loja a');
  const sibling = notesRule('rule-b', 'lojab');
  const covered = notesRule('rule-c', 'loja a 12');
  const current = snapshot({ rules: [keeper, sibling, covered] });
  const proposal = approvedConsolidation(current);
  assert.deepEqual(proposal.ruleTemplate.removedRuleIds, ['rule-b', 'rule-c']);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  fixture.store.managedRules = [{ actualRuleId: 'rule-b' }, { actualRuleId: 'rule-a' }];

  const applied = await applyApprovedProposals(fixture.args);

  assert.deepEqual(fixture.writes.filter(write => /^(create|updateRule|deleteRule)/.test(write)),
    ['updateRule:rule-a', 'deleteRule:rule-b', 'deleteRule:rule-c']);
  assert.deepEqual(fixture.rules.map(rule => [rule.id, rule.conditions[1]]), [
    ['rule-a', { field: 'notes', op: 'matches', value: 'loja a|lojab' }],
  ]);
  assert.deepEqual(fixture.store.rebases.at(-1).removals, ['rule-b'], 'regra vigiada apagada sai da vigilância');
  assert.equal(fixture.store.rebases.at(-1).updates[0].actualRuleId, 'rule-a');

  const result = await rollbackApplication({
    applicationId: applied.id, store: fixture.store, sdk: fixture.sdk,
    backup: () => ({ path: fixture.backupPath, size: 8, sha256: 'd'.repeat(64), integrity: 'ok' }),
    captureState: fixture.args.captureState, captureFingerprint: fixture.args.captureFingerprint,
    checkIntegrity: fixture.args.checkIntegrity,
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(fixture.rules.find(rule => rule.id === 'rule-a'), keeper);
  const back = fixture.rules.filter(rule => rule.id !== 'rule-a');
  assert.deepEqual(back.map(contentOf).sort((l, r) => l.conditions[1].value.localeCompare(r.conditions[1].value)),
    [covered, sibling].map(contentOf).sort((l, r) => l.conditions[1].value.localeCompare(r.conditions[1].value)));
  assert.ok(back.every(rule => !['rule-b', 'rule-c'].includes(rule.id)), 'recriada com ID novo');
  assert.equal(fixture.store.adoptions.at(-1).length, 1, 'a vigiada apagada volta a ser vigiada com o ID novo');
});

test('proposta nova de destino que já tem regra acrescenta a alternativa, não cria outra', async t => {
  // Falha se a aplicação voltar a criar uma regra por proposta ("não criar regras repetidas").
  const existing = { ...preCandidate().rule, id: 'rule-existing' };
  existing.conditions[1] = { field: 'imported_payee', op: 'is', value: 'DL*VELHO' };
  const current = snapshot({ rules: [existing] });
  const proposal = approved(preCandidate(), current);
  const [evaluation] = evaluateCandidates([proposal], current);
  assert.ok(evaluation.conflicts.some(item => item.code === 'extends' && item.entityId === 'rule-existing' && !item.blocking));
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });

  await applyApprovedProposals(fixture.args);

  assert.equal(fixture.writes.some(write => write.startsWith('create:')), false);
  assert.deepEqual(fixture.rules.map(rule => [rule.id, rule.conditions[1]]), [
    ['rule-existing', { field: 'imported_payee', op: 'oneOf', value: ['DL*VELHO', 'DL*NOVO'] }],
  ]);
  assert.equal(proposal.status, 'applied');
});

test('duas propostas do mesmo destino no mesmo lote viram uma regra só', async t => {
  const current = snapshot({ transactions: [txn(), txn({ id: 't2', imported_payee: 'DL*OUTRO' })] });
  const second = preCandidate();
  second.rule.conditions[1].value = 'DL*OUTRO';
  second.predicateRef = { ...second.predicateRef, transactionId: 't2', valueHash: semanticHash('DL*OUTRO') };
  second.evidence = [{ transactionId: 't2', role: 'positive', transactionHash: transactionHash(current.transactions[1]) }];
  const proposals = [approved({ ...preCandidate(), id: 'proposal-1' }, current), approved({ ...second, id: 'proposal-2' }, current)];
  const fixture = harness(t, { proposals, initialSnapshot: current });

  await applyApprovedProposals(fixture.args);

  assert.equal(fixture.writes.filter(write => write.startsWith('create:')).length, 1);
  assert.deepEqual(fixture.rules[0].conditions[1], { field: 'imported_payee', op: 'oneOf', value: ['DL*NOVO', 'DL*OUTRO'] });
});

test('consolidação que não bate mais com as regras é recusada antes de qualquer escrita', async t => {
  const current = snapshot({ rules: [notesRule('rule-a', 'loja a'), notesRule('rule-b', 'lojab')] });
  const proposal = approvedConsolidation(current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current });
  fixture.rules[1].conditions[1].value = 'outra coisa';
  fixture.rules[1].actions[0].value = 'p-old';

  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.writes.some(write => /^(create|updateRule|deleteRule)/.test(write)), false);
});

test('falha no meio da consolidação desfaz a edição e recria o que já saiu', async t => {
  // Falha se uma consolidação interrompida deixar a regra que fica editada ou uma regra a menos.
  const rules = [notesRule('rule-a', 'loja a'), notesRule('rule-b', 'lojab'), notesRule('rule-c', 'loja c')];
  const current = snapshot({ rules });
  const proposal = approvedConsolidation(current);
  const fixture = harness(t, { proposals: [proposal], initialSnapshot: current, failDeleteAt: 2 });

  await assert.rejects(() => applyApprovedProposals(fixture.args), /delete failed/);

  assert.deepEqual(fixture.rules.find(rule => rule.id === 'rule-a'), rules[0]);
  assert.deepEqual(fixture.rules.map(contentOf).map(rule => rule.conditions[1].value).sort(), ['loja a', 'loja c', 'lojab']);
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
  assert.equal(proposal.status, 'approved');
});
