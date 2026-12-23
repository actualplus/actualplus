'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ON_BUDGET, semanticHash } = require('../actual/import-rules/domain.js');
const { resolveEvidenceSamples, transactionHash } = require('../actual/import-rules/snapshot.js');
const { buildPayeePresentation } = require('../actual/import-rules/presentation.js');
const { applyApprovedProposals, rollbackApplication } = require('../actual/import-rules/application.js');
const { detectPayeeCandidates } = require('../actual/import-rules/detect-payee.js');
const { detectPreCandidates } = require('../actual/import-rules/detect-pre.js');
const { evaluateCandidates, simulationRow } = require('../actual/import-rules/evaluate.js');
const { evaluatePayeeCandidates } = require('../actual/import-rules/evaluate-payee.js');
const {
  PENDING_PAYEE_PREFIX, createDestinationResolver, payeeDestinations,
} = require('../actual/import-rules/destination.js');
const { ruleMatchesRow } = require('../actual/import-rules/coverage.js');

function txn(id, overrides = {}) {
  return {
    id, date: 20190110, amount: -1200, account_id: 'a1', account_name: 'Conta',
    offbudget: 0, closed: 0, payee_id: null, payee_name: null,
    imported_payee: '', notes: 'NOTA-A', bank_description: null, category_id: 'c-food', category_name: 'Mercado',
    category_group: 'Saídas', is_income: 0, group_hidden: 0, category_hidden: 0,
    schedule_id: null, transferred_id: null, is_parent: 0, is_child: 0, eligible: true,
    ...overrides,
  };
}

function initialTransactions() {
  return [1, 2, 3, 4, 5].map(n => txn(`t${n}`));
}

function suggestion(transactions, { targetPayeeId = null, status = 'approved' } = {}) {
  const valueHash = semanticHash('nota-a');
  return {
    id: 'proposal-payee', kind: 'payee', origin: 'payee', status, version: 1,
    ruleTemplate: { type: 'payeeSuggestion', field: 'notes', op: 'is', targetPayeeId, valueHash },
    predicateRef: { transactionId: 't1', field: 'notes', extractor: 'normalizedNotes', valueHash },
    semanticKey: semanticHash({ namespace: 'actualplus:payee-suggestion:v1', field: 'notes', op: 'is', valueHash, nameKey: 'nota a' }),
    dependencyHash: 'a'.repeat(64), evidenceSignature: 'b'.repeat(64),
    evidence: transactions.map(row => ({ transactionId: row.id, role: 'positive', transactionHash: transactionHash(row) })),
  };
}

function snapshotOf(transactions, payees, rules, schedules = []) {
  return {
    readAt: '2026-11-04T12:00:00.000Z',
    transactions: structuredClone(transactions),
    payees: payees.map(payee => ({
      id: payee.id, name: payee.name, tombstone: Boolean(payee.tombstone),
      transfer_acct: payee.transfer_acct ?? null,
    })),
    categoryGroups: [{ id: 'g1', name: 'Saídas', hidden: false, tombstone: false, is_income: false, categories: [] }],
    categories: [{ id: 'c-food', name: 'Mercado', hidden: false, tombstone: false, groupHidden: false, isIncome: false }],
    rules: structuredClone(rules), schedules: structuredClone(schedules),
  };
}

function liveRule(targetId, { field = 'notes', op = 'is', value = 'nota-a' } = {}) {
  return {
    id: 'live-rule', stage: 'pre', conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { field, op, value }],
    actions: [{ field: 'payee', op: 'set', value: targetId }],
  };
}

function fakeStore(proposals) {
  let sequence = 0;
  const applications = new Map();
  return {
    proposals, applications,
    listManagedRules() { return []; },
    rebaseManagedRules() { return 0; },
    adoptManagedRules() { return 0; },
    getProposal(id) { return proposals.find(item => item.id === id) || null; },
    createApplication(payload = {}) {
      if ([...applications.values()].some(item => ['pending', 'running', 'rolling_back', 'rollback_failed'].includes(item.status))) {
        throw new Error('Unresolved application operation active');
      }
      const value = { id: `application-${++sequence}`, status: payload.status || 'running', proposalIds: payload.proposalIds || [], ...payload };
      applications.set(value.id, value);
      return structuredClone(value);
    },
    updateApplication(id, patch) {
      const value = { ...applications.get(id), ...patch };
      applications.set(id, value);
      return structuredClone(value);
    },
    getApplication(id) { const value = applications.get(id); return value ? structuredClone(value) : null; },
    finalizeApplication(id, expected) {
      const application = applications.get(id);
      const selected = expected.map(item => proposals.find(proposal => proposal.id === item.id));
      if (application?.status !== 'running' || selected.some((proposal, index) => !proposal || proposal.status !== 'approved'
        || proposal.version !== expected[index].version || proposal.dependencyHash !== expected[index].dependencyHash
        || proposal.semanticKey !== expected[index].semanticKey)) throw new Error('proposal changed during finalization');
      for (const proposal of selected) proposal.status = 'applied';
      return this.updateApplication(id, { status: 'completed', error: null });
    },
    finalizeRollback(sourceId, rollbackId) {
      this.updateApplication(sourceId, { status: 'rolled_back', error: null });
      return { source: this.getApplication(sourceId), rollback: this.updateApplication(rollbackId, { status: 'completed', error: null }) };
    },
  };
}

function harness(t, { proposals, transactions = initialTransactions(), payees = [], rules: initialRules = [], failUpdateAt = 0, failCreatePayee = false, reason = null }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-payee-application-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const backupPath = path.join(dir, 'verified.bak');
  fs.writeFileSync(backupPath, 'verified');
  const rules = structuredClone(initialRules);
  const currentPayees = structuredClone(payees);
  const schedules = [];
  const writes = [];
  let updateCalls = 0;
  let ruleSequence = 0;
  const api = {
    async getRules() { return structuredClone(rules); },
    async getPayees() { return structuredClone(currentPayees); },
    async getSchedules() { return structuredClone(schedules); },
    async createRule(rule) {
      writes.push('createRule');
      const created = { ...structuredClone(rule), id: `rule-${++ruleSequence}` };
      rules.push(created);
      return { id: created.id };
    },
    async updateRule(rule) {
      writes.push('updateRule');
      const index = rules.findIndex(item => item.id === rule.id);
      rules[index] = structuredClone(rule);
      return rule;
    },
    async deleteRule(id) {
      writes.push('deleteRule');
      const index = rules.findIndex(item => item.id === id);
      if (index >= 0) rules.splice(index, 1);
    },
    async createPayee(payee) {
      writes.push('createPayee');
      // O SDK cria um favorecido comum mesmo quando existe um favorecido de
      // transferência da conta com o mesmo nome; só nomes comuns são reusados.
      const existing = currentPayees.find(item => !item.transfer_acct
        && item.name.trim().toLowerCase() === payee.name.trim().toLowerCase());
      if (existing) return existing.id;
      const created = { id: `payee-${currentPayees.length + 1}`, name: payee.name };
      currentPayees.push(created);
      if (failCreatePayee) throw new Error(reason || 'createPayee failed after write');
      return created.id;
    },
    async deletePayee(id) {
      writes.push('deletePayee');
      const index = currentPayees.findIndex(item => item.id === id);
      if (index >= 0) currentPayees.splice(index, 1);
    },
    async updateTransaction(id, patch) {
      writes.push(`updateTransaction:${id}`);
      updateCalls++;
      if (failUpdateAt === updateCalls) throw new Error(reason || 'update failed');
      const transaction = transactions.find(item => item.id === id);
      if (!transaction) throw new Error('missing transaction');
      if (patch.payee !== undefined) {
        transaction.payee_id = patch.payee;
        transaction.payee_name = currentPayees.find(payee => payee.id === patch.payee)?.name || null;
      }
    },
    async sync() { writes.push('sync'); },
  };
  const store = fakeStore(proposals);
  const sdk = {
    dbPath: path.join(dir, 'db.sqlite'),
    async stabilizeActualAPI() { return api; },
    async shutdown() {},
    async loadActualAPIFromCache() { return api; },
  };
  const args = {
    proposalIds: proposals.map(item => item.id), store, sdk,
    backup: () => ({ path: backupPath, size: 8, sha256: 'a'.repeat(64), integrity: 'ok' }),
    captureFingerprint: () => ({ sha256: '1'.repeat(64) }),
    checkIntegrity: () => 'ok',
    captureState: () => {
      const tables = [
        { name: 'budget', columns: ['id'], rowCount: 1, sha256: semanticHash('stable') },
        {
          name: 'transactions', columns: ['id', 'date', 'amount', 'description'],
          rowCount: transactions.length,
          sha256: semanticHash([...transactions]
            .sort((left, right) => String(left.id).localeCompare(String(right.id), 'en'))),
        },
      ];
      return { tableNames: ['budget', 'transactions'], tables, sha256: semanticHash(tables) };
    },
    readSnapshot: async () => snapshotOf(transactions, currentPayees, rules, schedules),
  };
  return { args, store, api, transactions, currentPayees, rules, writes };
}

function approveAll(store) {
  for (const proposal of store.proposals) proposal.status = 'approved';
}

test('aprovação cria a regra da descrição bancária e preenche o histórico com nota editada', async t => {
  const description = 'PAPELARIA MODELO';
  const transaction = txn('t1', { bank_description: description, notes: 'Papel para atividade' });
  const excluded = [
    txn('parent', { bank_description: description, is_parent: 1 }),
    txn('child', { bank_description: description, is_child: 1 }),
    txn('transfer', { bank_description: description, transferred_id: 'other' }),
    txn('offbudget', { bank_description: description, offbudget: 1 }),
  ];
  const transactions = [transaction, ...excluded];
  const snapshot = { ...snapshotOf(transactions, [], []), creditCardIds: [transaction.account_id] };
  const [evaluated] = evaluatePayeeCandidates(detectPayeeCandidates(snapshot), snapshot);
  const proposal = { ...evaluated, id: 'proposal-payee', version: 1, status: 'approved' };
  const fixture = harness(t, { proposals: [proposal], transactions });

  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.equal(fixture.currentPayees[0].name, 'Papelaria Modelo');
  assert.equal(ruleMatchesRow(txn('future', { notes: description }), fixture.rules[0]), true);
  assert.equal(transaction.payee_id, fixture.currentPayees[0].id);
  assert.ok(excluded.every(row => row.payee_id === null));
  assert.equal(fixture.transactions[0].notes, 'Papel para atividade');
});

test('regra viva sobre a nota editada conflita com o preenchimento pela descrição bancária', async t => {
  const transaction = txn('t1', { bank_description: 'PAPELARIA MODELO', notes: 'presente escolar' });
  const transactions = [transaction];
  const payees = [{ id: 'p-outro', name: 'Outro' }];
  const snapshot = { ...snapshotOf(transactions, payees, []), creditCardIds: ['a1'] };
  const candidates = detectPayeeCandidates(snapshot);
  const [evaluated] = evaluatePayeeCandidates(candidates, snapshot);
  assert.equal(evaluated.status, 'new');
  const proposal = { ...evaluated, id: 'proposal-payee', version: 1, status: 'approved' };
  const rules = [liveRule('p-outro', { op: 'contains', value: 'presente' })];
  const fixture = harness(t, { proposals: [proposal], transactions, payees, rules });

  await assert.rejects(() => applyApprovedProposals(fixture.args), error => {
    const failure = /** @type {any} */ (error);
    return failure.code === 'PROPOSAL_STALE' && failure.details?.some(item =>
      item.code === 'overlap' && item.entityId === 'live-rule' && item.blocking);
  });
  assert.deepEqual(fixture.writes, []);
  assert.equal(transaction.payee_id, null);

  const [conflict] = evaluatePayeeCandidates(candidates, { ...snapshot, rules });
  assert.equal(conflict.status, 'conflict');
  assert.ok(conflict.conflicts.some(item => item.code === 'overlap' && item.entityId === 'live-rule' && item.blocking));
});

test('cobranças bancárias exigem aprovação e geram regras restritas à conta de origem', async t => {
  const { ruleMatches } = require('../actual/import-rules/domain.js');
  const transactions = [
    txn('juros-a', { bank_description: 'COBRANCA DE JUROS', account_name: 'Banco Modelo - Conta Corrente' }),
    txn('juros-b', { bank_description: 'COBRANCA DE JUROS', account_id: 'a2', account_name: 'Conta Corrente - Banco Exemplo' }),
    txn('iof', { bank_description: 'DEBITO DE IOF', account_name: 'Banco Modelo - Conta Corrente' }),
    txn('darf', { bank_description: 'DB DARF RFB', account_name: 'Banco Modelo - Conta Corrente' }),
  ];
  const payees = [{ id: 'p-modelo', name: 'Banco Modelo' }, { id: 'p-prefixo', name: 'Banco Exemplo Investimentos' }];
  const snapshot = snapshotOf(transactions, payees, []);
  const evaluated = evaluatePayeeCandidates(detectPayeeCandidates(snapshot), snapshot);
  assert.equal(evaluated.length, 4);
  assert.ok(evaluated.every(proposal => proposal.status === 'new' && proposal.confidence === 'low'));
  const proposals = evaluated.map((proposal, i) => ({ ...proposal, id: `charge-${i}`, version: 1 }));
  const fixture = harness(t, { proposals, transactions, payees });

  await assert.rejects(() => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'PROPOSAL_NOT_APPLICABLE');
  assert.deepEqual(fixture.writes, []);

  approveAll(fixture.store);
  assert.equal((await applyApprovedProposals(fixture.args)).status, 'completed');
  assert.deepEqual(transactions.map(row => row.payee_name),
    ['Banco Modelo', 'Banco Exemplo', 'Banco Modelo', 'Receita Federal']);
  assert.equal(transactions[0].payee_id, 'p-modelo');
  assert.equal(fixture.writes.filter(write => write === 'createPayee').length, 2);
  for (const row of transactions) {
    const imported = txn('future', { account_id: row.account_id, notes: row.bank_description });
    const matching = fixture.rules.filter(rule => ruleMatchesRow(imported, rule));
    assert.deepEqual(matching.map(rule => rule.actions[0].value), [row.payee_id]);
    const otherAccount = { ...imported, account_id: 'another-account' };
    assert.equal(ruleMatchesRow(otherAccount, matching[0]), false);
    assert.equal(ruleMatches(simulationRow(imported), matching[0]), true);
    assert.equal(ruleMatches(simulationRow(otherAccount), matching[0], { ignoreBudgetGuard: true }), false);
  }
});

test('aplica sugestão criando favorecido, regra com guarda de vazio e preenchendo só vazios históricos', async t => {
  // Falha se a aplicação sobrescrever categoria/nota, ignorar a guarda de vazio ou não preencher o histórico.
  const transactions = initialTransactions();
  transactions[0].category_id = 'c-other';
  transactions[0].category_name = 'Outra';
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions });

  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.equal(proposal.status, 'applied');
  assert.equal(fixture.currentPayees.length, 1);
  assert.equal(fixture.currentPayees[0].name, 'Nota A');
  assert.equal(fixture.rules.length, 1);
  assert.deepEqual(fixture.rules[0].conditions, [
    { field: 'account', op: 'onBudget', value: '' },
    { field: 'payee', op: 'is', value: null },
    { field: 'notes', op: 'is', value: 'nota-a' },
  ]);
  assert.equal(fixture.rules[0].actions[0].value, fixture.currentPayees[0].id);
  for (const transaction of fixture.transactions) {
    assert.equal(transaction.payee_id, fixture.currentPayees[0].id);
    assert.equal(transaction.category_id, transaction.id === 't1' ? 'c-other' : 'c-food');
    assert.equal(transaction.notes, 'NOTA-A');
    assert.equal(transaction.amount, -1200);
  }
  assert.equal(fixture.writes.filter(item => item === 'createPayee').length, 1);
  assert.equal(fixture.writes.filter(item => item === 'createRule').length, 1);
});

test('não sobrescreve favorecido já preenchido nem transação fora do escopo', async t => {
  // Falha se a regra ou a aplicação histórica tocar uma linha com favorecido.
  const transactions = initialTransactions();
  transactions.push(txn('filled', { notes: 'NOTA-A', payee_id: 'p-old', payee_name: 'Antigo' }));
  const payees = [{ id: 'p-old', name: 'Antigo' }];
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions, payees });

  await applyApprovedProposals(fixture.args);

  assert.equal(fixture.transactions.find(item => item.id === 'filled').payee_id, 'p-old');
  assert.equal(fixture.transactions.find(item => item.id === 'filled').payee_name, 'Antigo');
  assert.equal(fixture.writes.includes('updateTransaction:filled'), false);
});

test('favorecido de transferência da conta não é reutilizado na aplicação', async t => {
  // Falha se o destino reusar o favorecido de transferência da própria conta:
  // o SDK cria a contrapartida da transferência em vez de só preencher o texto,
  // muda o inventário de transações e derruba a aplicação no rollback.
  const transactions = initialTransactions().map(row => ({ ...row, notes: 'CONTA CORRENTE' }));
  const valueHash = semanticHash('conta corrente');
  const proposal = {
    ...suggestion(transactions), id: 'proposal-transfer', status: 'approved',
    ruleTemplate: { type: 'payeeSuggestion', field: 'notes', op: 'is', targetPayeeId: null, valueHash },
    predicateRef: { transactionId: 't1', field: 'notes', extractor: 'normalizedNotes', valueHash },
    semanticKey: semanticHash({
      namespace: 'actualplus:payee-suggestion:v1', field: 'notes', op: 'is', valueHash, nameKey: 'conta corrente',
    }),
    evidence: transactions.map(row => ({ transactionId: row.id, role: 'positive', transactionHash: transactionHash(row) })),
  };
  const fixture = harness(t, {
    proposals: [proposal], transactions,
    payees: [{ id: 'p-transfer', name: 'Conta Corrente', transfer_acct: 'a1' }],
  });

  await applyApprovedProposals(fixture.args);

  const created = fixture.currentPayees.find(payee => payee.id !== 'p-transfer');
  assert.ok(created, 'deve criar favorecido comum em vez de reusar o de transferência');
  assert.equal(fixture.rules.length, 1);
  assert.equal(fixture.rules[0].actions[0].value, created.id);
  assert.notEqual(fixture.rules[0].actions[0].value, 'p-transfer');
  for (const transaction of fixture.transactions) assert.equal(transaction.payee_id, created.id);
});

test('rollback_failed de sugestão só destrava depois de conferir as transações restauradas', async t => {
  // Falha se a reconciliação liberar a fila com payee ainda gravado, ou se ela
  // tocar transações em vez de apenas conferir o estado do orçamento.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions });
  const application = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(application.manifestPath, 'utf8'));
  manifest.state = 'rolling_back';
  for (const operation of manifest.operations) operation.rollbackState = 'applied';
  fs.writeFileSync(application.manifestPath, JSON.stringify(manifest));
  fixture.store.updateApplication(application.id, {
    status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED',
  });

  const before = fixture.writes.length;
  await assert.rejects(() => rollbackApplication({ ...fixture.args, applicationId: application.id }),
    error => /** @type {any} */ (error).code === 'ROLLBACK_POSTCHECK_FAILED');
  assert.equal(fixture.store.getApplication(application.id).status, 'rollback_failed');

  for (const transaction of fixture.transactions) {
    transaction.payee_id = null;
    transaction.payee_name = null;
  }
  fixture.rules.splice(0);
  fixture.currentPayees.splice(0);
  const settled = await rollbackApplication({ ...fixture.args, applicationId: application.id });
  assert.equal(settled.status, 'rolled_back');
  assert.equal(fixture.store.getApplication(application.id).status, 'rolled_back');
  assert.equal(fixture.writes.slice(before).some(write => write.startsWith('updateTransaction')), false);
});

test('rollback_failed aceita createPayee e updateTransaction pending com orçamento restaurado', async t => {
  // Falha se a re-verificação recusar journals pending de favorecido/transação
  // depois que o estado protegido voltou exatamente ao pré-aplicação.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions });
  const application = await applyApprovedProposals(fixture.args);
  const manifest = JSON.parse(fs.readFileSync(application.manifestPath, 'utf8'));
  manifest.state = 'rolling_back';
  for (const operation of manifest.operations) {
    if (['createPayee', 'updateTransaction'].includes(operation.type)) operation.state = 'pending';
  }
  fs.writeFileSync(application.manifestPath, JSON.stringify(manifest));
  fixture.store.updateApplication(application.id, {
    status: 'rollback_failed', error: 'ROLLBACK_POSTCHECK_FAILED',
  });
  fixture.rules.splice(0);
  fixture.currentPayees.splice(0);
  for (const transaction of fixture.transactions) {
    transaction.payee_id = null;
    transaction.payee_name = null;
  }

  const before = fixture.writes.length;
  const settled = await rollbackApplication({ ...fixture.args, applicationId: application.id });

  assert.equal(settled.status, 'rolled_back');
  assert.equal(fixture.store.getApplication(application.id).status, 'rolled_back');
  assert.equal(fixture.writes.slice(before).some(write => /^(updateTransaction|deletePayee|create)/.test(write)), false);
});

test('reutiliza favorecido equivalente e é idempotente ao reexecutar sem duplicar payee ou regra', async t => {
  // Falha se uma segunda execução criar outro favorecido/regra ou tocar transações já preenchidas.
  const transactions = initialTransactions();
  const payees = [{ id: 'p-nota', name: 'NOTA A' }];
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions, payees });

  await applyApprovedProposals(fixture.args);
  approveAll(fixture.store);
  await applyApprovedProposals({ ...fixture.args, proposalIds: [proposal.id] });

  assert.equal(fixture.currentPayees.length, 1);
  assert.equal(fixture.rules.length, 1);
  assert.equal(fixture.currentPayees[0].id, 'p-nota');
  assert.equal(fixture.writes.filter(item => item === 'createPayee').length, 0);
  assert.equal(fixture.writes.filter(item => item === 'createRule').length, 1);
});

test('nome editado é usado com validação de servidor e nome inseguro é recusado antes de escrever', async t => {
  // Falha se o nome editado não chegar à criação ou se CPF/ruído puder virar favorecido.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions });

  await applyApprovedProposals({ ...fixture.args, payeeNames: { [proposal.id]: 'Mercado da Praça' } });
  assert.equal(fixture.currentPayees[0].name, 'Mercado da Praça');
  assert.equal(fixture.rules[0].actions[0].value, fixture.currentPayees[0].id);

  const secondTransactions = initialTransactions();
  const second = suggestion(secondTransactions);
  const secondFixture = harness(t, { proposals: [second], transactions: secondTransactions });
  const writesBefore = secondFixture.writes.length;
  await assert.rejects(() => applyApprovedProposals({ ...secondFixture.args, payeeNames: { [second.id]: '123.456.789-01' } }),
    error => /** @type {any} */ (error).code === 'INVALID_PAYEE_NAME');
  assert.equal(secondFixture.writes.length, writesBefore);
  assert.equal(secondFixture.currentPayees.length, 0);
  assert.equal(secondFixture.rules.length, 0);
});

test('falha no meio do preenchimento reverte tudo: payee, regra e transações', async t => {
  // Falha se uma falha deixar transações parcialmente atualizadas ou favorecido/regra órfãos.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions, failUpdateAt: 3 });

  await assert.rejects(() => applyApprovedProposals(fixture.args), /update failed/);

  assert.equal(fixture.currentPayees.length, 0);
  assert.equal(fixture.rules.length, 0);
  for (const transaction of fixture.transactions) {
    assert.equal(transaction.payee_id, null);
    assert.equal(transaction.payee_name, null);
  }
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
});

test('âncora que ganhou favorecido depois da aprovação é recusada sem escrita', async t => {
  // Falha se a aplicação confiar na proposta armazenada em vez de revalidar o snapshot.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  transactions[0].payee_id = 'p-manual';
  transactions[0].payee_name = 'Manual';
  proposal.evidence = transactions.map(row => ({ transactionId: row.id, role: 'positive', transactionHash: transactionHash(row) }));
  const fixture = harness(t, { proposals: [proposal], transactions });

  await assert.rejects(() => applyApprovedProposals(fixture.args), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.currentPayees.length, 0);
  assert.equal(fixture.rules.length, 0);
});

test('rollback manual devolve favorecido, regra e todas as transações', async t => {
  // Falha se o rollback deixar payee/regra ou não restaurar o favorecido anterior (vazio).
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions });
  const application = await applyApprovedProposals(fixture.args);

  await rollbackApplication({
    ...fixture.args, applicationId: application.id,
    readSnapshot: fixture.args.readSnapshot,
  });

  assert.equal(fixture.currentPayees.length, 0);
  assert.equal(fixture.rules.length, 0);
  for (const transaction of fixture.transactions) {
    assert.equal(transaction.payee_id, null);
    assert.equal(transaction.payee_name, null);
  }
  assert.equal(fixture.store.getApplication(application.id).status, 'rolled_back');
});

test('regra para outro favorecido criada depois da análise bloqueia o apply sem qualquer mutação', async t => {
  // Falha se a aplicação de favorecido só revalidar a âncora e ignorar regras vivas
  // que passaram a disputar o mesmo texto com outro destino.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, {
    proposals: [proposal], transactions,
    payees: [{ id: 'p-outra', name: 'Outra' }], rules: [liveRule('p-outra')],
  });

  await assert.rejects(() => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');

  assert.equal(fixture.writes.length, 0);
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-outra']);
  assert.equal(fixture.rules.length, 1);
  assert.equal(fixture.rules[0].id, 'live-rule');
  for (const transaction of fixture.transactions) {
    assert.equal(transaction.payee_id, null);
    assert.equal(transaction.payee_name, null);
  }
  assert.equal(fixture.store.getApplication('application-1').status, 'failed');
});

test('destino editado que colide com regra viva bloqueia antes de escrever', async t => {
  // Falha se o nome editado contornar a reavaliação contra a regra que já
  // apontava para outro favorecido para o mesmo texto bancário.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, {
    proposals: [proposal], transactions,
    payees: [{ id: 'p-nota', name: 'NOTA A' }], rules: [liveRule('p-nota')],
  });

  await assert.rejects(() => applyApprovedProposals({
    ...fixture.args, payeeNames: { [proposal.id]: 'Mercado Novo' },
  }), error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');

  assert.equal(fixture.writes.length, 0);
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-nota']);
  assert.equal(fixture.rules.length, 1);
  for (const transaction of fixture.transactions) assert.equal(transaction.payee_id, null);
});

test('destino equivalente coberto por regra viva não vira falso conflito nem duplica entidades', async t => {
  // Falha se a cobertura pela mesma regra/destino for tratada como bloqueio ou
  // se a reaplicação criar um segundo favorecido/regra.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, {
    proposals: [proposal], transactions,
    payees: [{ id: 'p-nota', name: 'NOTA A' }], rules: [liveRule('p-nota')],
  });

  const result = await applyApprovedProposals({
    ...fixture.args, payeeNames: { [proposal.id]: 'nota-a' },
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-nota']);
  assert.equal(fixture.rules.length, 1);
  assert.equal(fixture.writes.includes('createPayee'), false);
  assert.equal(fixture.writes.includes('createRule'), false);
  for (const transaction of fixture.transactions) assert.equal(transaction.payee_id, 'p-nota');
});

test('propostas selecionadas com o mesmo texto e destinos distintos conflitam antes de escrever', async t => {
  // Falha se duas sugestões do mesmo lote disputarem as mesmas transações com
  // destinos diferentes e a última sobrescrever a primeira.
  const transactions = initialTransactions();
  const first = { ...suggestion(transactions), id: 'proposal-payee-1' };
  const second = { ...suggestion(transactions), id: 'proposal-payee-2' };
  const fixture = harness(t, { proposals: [first, second], transactions });

  await assert.rejects(() => applyApprovedProposals({
    ...fixture.args,
    payeeNames: { [first.id]: 'Mercado Um', [second.id]: 'Mercado Dois' },
  }), error => /** @type {any} */ (error).code === 'PAYEE_CONFLICT');

  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.currentPayees.length, 0);
  assert.equal(fixture.rules.length, 0);
  for (const transaction of fixture.transactions) assert.equal(transaction.payee_id, null);
});

test('propostas selecionadas com o mesmo destino compartilham favorecido sem conflito', async t => {
  // Falha se a reutilização do mesmo destino entre propostas for marcada como conflito.
  const transactions = initialTransactions();
  const first = { ...suggestion(transactions), id: 'proposal-payee-1' };
  const second = { ...suggestion(transactions), id: 'proposal-payee-2' };
  const fixture = harness(t, { proposals: [first, second], transactions });

  const result = await applyApprovedProposals({
    ...fixture.args,
    payeeNames: { [first.id]: 'Mercado Um', [second.id]: 'mercado um' },
  });

  assert.equal(result.status, 'completed');
  assert.equal(fixture.currentPayees.length, 1);
  assert.equal(fixture.rules.length, 1);
  for (const transaction of fixture.transactions) assert.equal(transaction.payee_id, fixture.currentPayees[0].id);
});

test('falha do createPayee depois de gravar reconcilia e remove o favorecido órfão', async t => {
  // Falha se o rollback desistir quando a API grava o favorecido e rejeita sem
  // devolver o ID, deixando entidade órfã e aplicação em rollback_failed.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, {
    proposals: [proposal], transactions, failCreatePayee: true,
    reason: 'createPayee failed after write',
  });

  await assert.rejects(() => applyApprovedProposals(fixture.args), /createPayee failed after write/);

  assert.equal(fixture.currentPayees.length, 0);
  assert.equal(fixture.rules.length, 0);
  for (const transaction of fixture.transactions) assert.equal(transaction.payee_id, null);
  assert.equal(fixture.writes.includes('deletePayee'), true);
  assert.equal(fixture.store.getApplication('application-1').status, 'rolled_back');
});

test('rollback recusa apagar favorecido criado que ganhou transação posterior', async t => {
  // Falha se o rollback apagar o favorecido mesmo com uma transação que passou
  // a referenciá-lo depois da aplicação, deixando referência órfã.
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  const fixture = harness(t, { proposals: [proposal], transactions });
  const application = await applyApprovedProposals(fixture.args);
  const created = fixture.currentPayees[0];
  fixture.transactions.push(txn('later', { notes: 'OUTRA', payee_id: created.id, payee_name: created.name }));

  await assert.rejects(() => rollbackApplication({
    ...fixture.args, applicationId: application.id,
    readSnapshot: fixture.args.readSnapshot,
  }), error => /** @type {any} */ (error).code === 'ROLLBACK_RECONCILIATION_FAILED');

  assert.equal(fixture.currentPayees.some(payee => payee.id === created.id), true);
  assert.equal(fixture.transactions.find(row => row.id === 'later').payee_id, created.id);
  assert.equal(fixture.rules.length, 0);
  assert.equal(fixture.store.getApplication('application-2').status, 'rollback_failed');
});

test('regra exata preserva espaços internos e preenche só importados nativamente idênticos', async t => {
  // Falha se a aplicação gravar "loja modelo" e preencher também "LOJA MODELO"
  // quando a regra nativa só casa "LOJA  MODELO".
  const exact = [1, 2, 3, 4, 5].map(n => txn(`t${n}`, { notes: '', imported_payee: 'LOJA  MODELO' }));
  const variant = [1, 2].map(n => txn(`v${n}`, { notes: '', imported_payee: 'LOJA MODELO' }));
  const transactions = [...exact, ...variant];
  const [detected] = detectPayeeCandidates(snapshotOf(exact, [], []));
  const proposal = {
    ...detected, id: 'proposal-payee', status: 'approved', version: 1,
    dependencyHash: 'a'.repeat(64), evidenceSignature: 'b'.repeat(64),
    evidence: exact.map(row => ({ transactionId: row.id, role: 'positive', transactionHash: transactionHash(row) })),
  };
  const fixture = harness(t, { proposals: [proposal], transactions });

  await applyApprovedProposals(fixture.args);

  assert.equal(fixture.rules.length, 1);
  assert.equal(fixture.rules[0].conditions[2].value, 'loja  modelo');
  for (const transaction of fixture.transactions) {
    assert.equal(transaction.payee_id, transaction.id.startsWith('v') ? null : fixture.currentPayees[0].id);
  }
  assert.equal(ruleMatchesRow(txn('new-exact', { notes: '', imported_payee: 'LOJA  MODELO' }), fixture.rules[0]), true,
    'nova importação idêntica precisa casar a mesma regra');
  assert.equal(ruleMatchesRow(txn('new-variant', { notes: '', imported_payee: 'LOJA MODELO' }), fixture.rules[0]), false,
    'variante de espaço não pode ser capturada pela regra exata');
});

test('proposta persistida com hash do texto normalizado antigo fica stale sem escrita', async t => {
  // Falha se a proposta antiga, cujo hash foi calculado com espaços colapsados,
  // ainda materializar uma regra que não casa a importação original.
  const transactions = [1, 2, 3].map(n => txn(`t${n}`, { notes: 'COMPRA LOJA  MODELO 12345' }));
  const oldValue = 'loja modelo';
  const proposal = {
    id: 'proposal-old', kind: 'payee', origin: 'payee', status: 'approved', version: 1,
    ruleTemplate: { type: 'payeeSuggestion', field: 'notes', op: 'contains', targetPayeeId: null, valueHash: semanticHash(oldValue) },
    predicateRef: { transactionId: 't1', field: 'notes', extractor: 'normalizedNotes', valueHash: semanticHash(oldValue) },
    semanticKey: 'c'.repeat(64), dependencyHash: 'a'.repeat(64), evidenceSignature: 'b'.repeat(64),
    evidence: transactions.map(row => ({ transactionId: row.id, role: 'positive', transactionHash: transactionHash(row) })),
  };
  const fixture = harness(t, { proposals: [proposal], transactions });

  await assert.rejects(() => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.currentPayees.length, 0);
  assert.equal(fixture.rules.length, 0);
  assert.equal(fixture.transactions.every(row => !row.payee_id), true);
});

test('notas com espaço repetido aplicam o literal e nova importação casa o mesmo escopo', async t => {
  // Falha se a regra gravada normalizar o espaço: a nova importação idêntica não
  // casaria, e a variante não pode entrar no alcance além do preview.
  const exact = [1, 2, 3].map(n => txn(`n${n}`, { notes: 'COMPRA LOJA  MODELO 12345' }));
  const variant = [1, 2].map(n => txn(`v${n}`, { notes: 'COMPRA LOJA MODELO 99999' }));
  const transactions = [...exact, ...variant];
  const before = snapshotOf(transactions, [], []);
  const [detected] = detectPayeeCandidates(snapshotOf(exact, [], []));
  const [preview] = evaluatePayeeCandidates([detected], before);
  const proposal = {
    ...detected, id: 'proposal-notes', status: 'approved', version: 1,
    dependencyHash: 'a'.repeat(64), evidenceSignature: 'b'.repeat(64),
    evidence: preview.evidence,
  };
  const fixture = harness(t, { proposals: [proposal], transactions });

  assert.equal(preview.metrics.occurrences, 3, 'preview limitado às notas com espaço duplo');
  await applyApprovedProposals(fixture.args);

  assert.equal(fixture.rules.length, 1);
  assert.deepEqual(fixture.rules[0].conditions[2], { field: 'notes', op: 'contains', value: 'loja  modelo' });
  const applied = fixture.transactions.filter(row => row.payee_id).map(row => row.id).sort();
  assert.deepEqual(applied, preview.evidence.map(item => item.transactionId).sort(),
    'o alcance aplicado precisa ser exatamente o do preview');
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('v')).every(row => !row.payee_id), true);

  const rule = fixture.rules[0];
  assert.equal(ruleMatchesRow(txn('new-exact', { notes: 'COMPRA LOJA  MODELO 77777' }), rule), true);
  assert.equal(ruleMatchesRow(txn('new-variant', { notes: 'COMPRA LOJA MODELO 77777' }), rule), false);

  // Duas novas linhas com o mesmo literal reencontram a regra: a reanálise
  // marca a sugestão como coberta, sem reabrir nem duplicar proposta.
  fixture.transactions.push(txn('later-1', { notes: 'COMPRA LOJA  MODELO 11111' }));
  fixture.transactions.push(txn('later-2', { notes: 'COMPRA LOJA  MODELO 22222' }));
  const fresh = () => snapshotOf(fixture.transactions, fixture.currentPayees, fixture.rules);
  const again = () => {
    const candidates = detectPayeeCandidates(fresh());
    const evaluated = new Map(evaluatePayeeCandidates(candidates, fresh()).map(item => [item.semanticKey, item]));
    return candidates.map(candidate => ({
      value: candidate.signature.value,
      status: evaluated.get(candidate.semanticKey)?.status,
      dependencyHash: evaluated.get(candidate.semanticKey)?.dependencyHash,
    }));
  };
  const first = again();
  const second = again();
  assert.deepEqual(first.map(item => [item.status, item.dependencyHash]), second.map(item => [item.status, item.dependencyHash]));
  const covered = first.filter(item => item.value === 'loja  modelo');
  assert.equal(covered.length, 1);
  assert.equal(covered[0].status, 'obsolete', 'a regra viva cobre a sugestão reanalisada');
  assert.equal(first.filter(item => item.value === 'loja modelo').every(item => item.status === 'new'), true,
    'a variante de espaço continua separada, sem ser absorvida pela regra');
});

function persisted(evaluated, id) {
  return { ...structuredClone(evaluated), id, status: 'approved', version: 1 };
}

test('prévia de favorecido é somente leitura e a aprovação preenche apenas o histórico elegível', async t => {
  const notes = 'PAPELARIA MODELO';
  const transactions = [
    txn('old-1', { notes, bank_description: notes }),
    txn('old-2', { notes, bank_description: notes, date: 20201110 }),
    txn('parent', { notes, is_parent: 1 }),
    txn('child', { notes, is_child: 1 }),
    txn('transfer', { notes, transferred_id: 'counterpart' }),
    txn('outside', { notes: 'COMPRA EXTERNA', offbudget: 1, eligible: false }),
    txn('other', { notes: 'PADARIA MODELO' }),
  ];
  const payees = [{ id: 'p-paper', name: 'Papelaria Modelo' }];
  const snapshot = { ...snapshotOf(transactions, payees, []), creditCardIds: ['a1'] };
  const evaluations = evaluatePayeeCandidates(detectPayeeCandidates(snapshot), snapshot);
  const [selected, other] = ['Papelaria Modelo', 'Padaria Modelo'].map((name, index) => ({
    ...persisted(evaluations.find(item => item.payeeName === name), `proposal-${index}`), status: 'new',
  }));
  const fixture = harness(t, { proposals: [selected, other], transactions, payees });
  const presentation = buildPayeePresentation(snapshot, selected);
  assert.equal(presentation.suggestion.count, 2);
  assert.equal(presentation.actions[0].label, 'Papelaria Modelo');
  assert.deepEqual(resolveEvidenceSamples(snapshot, selected.evidence).positive
    .map(row => [row.id, row.notes, row.payee]), [
    ['old-1', notes, null],
    ['old-2', notes, null],
  ]);
  await assert.rejects(() => applyApprovedProposals({ ...fixture.args, proposalIds: [selected.id] }),
    { code: 'PROPOSAL_NOT_APPLICABLE' });
  assert.deepEqual(fixture.writes, []);
  assert.equal(fixture.store.applications.size, 0);
  assert.deepEqual(fixture.transactions, snapshot.transactions);

  selected.status = 'approved';
  await assert.rejects(() => applyApprovedProposals(fixture.args), { code: 'PROPOSAL_NOT_APPLICABLE' });
  assert.deepEqual(fixture.writes, []);
  const application = await applyApprovedProposals({ ...fixture.args, proposalIds: [selected.id] });
  assert.equal(application.status, 'completed');
  assert.equal(other.status, 'new');
  assert.deepEqual(fixture.rules.map(rule => [rule.stage, rule.actions[0].value]), [['pre', 'p-paper']]);
  assert.deepEqual(fixture.transactions.map(row => [row.id, row.payee_id]), [
    ['old-1', 'p-paper'], ['old-2', 'p-paper'], ['parent', null], ['child', null],
    ['transfer', null], ['outside', null], ['other', null],
  ]);
  const manifest = JSON.parse(fs.readFileSync(application.manifestPath, 'utf8'));
  assert.deepEqual(manifest.operations.filter(operation => operation.type === 'updateTransaction')
    .map(operation => [operation.id, operation.beforePayee, operation.afterPayee, operation.proposalIds]), [
    ['old-1', null, 'p-paper', [selected.id]],
    ['old-2', null, 'p-paper', [selected.id]],
  ]);
});

test('correspondência fora do orçamento bloqueia a proposta aprovada antes de gravar', async t => {
  const transactions = initialTransactions();
  const proposal = suggestion(transactions);
  transactions.push(txn('outside', { offbudget: 1, eligible: false }));
  const fixture = harness(t, { proposals: [proposal], transactions });

  await assert.rejects(() => applyApprovedProposals(fixture.args), error => {
    const failure = /** @type {any} */ (error);
    return failure.code === 'PROPOSAL_STALE' && failure.details?.some(item => item.code === 'off_budget');
  });
  assert.deepEqual(fixture.writes, []);
});

test('evidência persistida mantém a âncora mesmo quando o snapshot chega do mais recente ao mais antigo', async t => {
  // Falha se as três primeiras ocorrências da ordem do snapshot excluírem a
  // âncora antiga de predicateRef e o apply ficar stale sem mudança real.
  const oldRows = [1, 2, 3].map(n => txn(`old-${n}`, {
    date: 20190110 + n, notes: 'COMPRA MERCADO CENTRAL 123456',
  }));
  const newRows = [1, 2, 3, 4, 5].map(n => txn(`new-${n}`, {
    date: 20260110 + n, notes: 'COMPRA MERCADO CENTRAL 999999',
  }));
  const transactions = [...newRows, ...oldRows];
  const before = snapshotOf(transactions, [], []);
  const [detected] = detectPayeeCandidates(before);
  assert.equal(detected.predicateRef.transactionId, 'old-1');
  assert.equal(detected.signature.op, 'contains');

  const [evaluated] = evaluatePayeeCandidates([detected], before);
  assert.equal(evaluated.status, 'new');
  assert.equal(evaluated.evidence.length, 3);
  assert.ok(evaluated.evidence.some(item => item.transactionId === 'old-1'),
    'a evidência precisa carregar o hash real da âncora');
  assert.deepEqual(evaluatePayeeCandidates([detected], before)[0].evidence, evaluated.evidence,
    'a amostra continua determinística');

  const proposal = persisted(evaluated, 'proposal-anchor');
  const fixture = harness(t, { proposals: [proposal], transactions });
  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.equal(fixture.currentPayees.length, 1);
  for (const transaction of fixture.transactions) {
    assert.equal(transaction.payee_id, fixture.currentPayees[0].id);
  }
});

test('âncora alterada em campo não textual fica stale sem escrita', async t => {
  // Falha se a evidência for inventada com o hash atual da âncora depois de
  // uma alteração real no histórico.
  const oldRows = [1, 2, 3].map(n => txn(`old-${n}`, {
    date: 20190110 + n, notes: 'COMPRA MERCADO CENTRAL 123456',
  }));
  const newRows = [1, 2, 3, 4, 5].map(n => txn(`new-${n}`, {
    date: 20260110 + n, notes: 'COMPRA MERCADO CENTRAL 999999',
  }));
  const transactions = [...newRows, ...oldRows];
  const before = snapshotOf(transactions, [], []);
  const [evaluated] = evaluatePayeeCandidates(detectPayeeCandidates(before), before);
  const proposal = persisted(evaluated, 'proposal-changed-anchor');
  const fixture = harness(t, { proposals: [proposal], transactions });
  fixture.transactions.find(row => row.id === 'old-1').amount = -9999;

  await assert.rejects(() => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.currentPayees.length, 0);
  assert.equal(fixture.rules.length, 0);
});

test('amostra menor que três preserva a âncora e aplica o histórico', async t => {
  // Falha se a garantia da âncora depender de existirem três ocorrências.
  const transactions = [
    txn('b-new', { date: 20260112, imported_payee: 'DL*PADARIA CENTRAL', notes: '' }),
    txn('a-old', { date: 20190110, imported_payee: 'DL*PADARIA CENTRAL', notes: '' }),
  ];
  const before = snapshotOf(transactions, [], []);
  const [detected] = detectPayeeCandidates(before);
  assert.equal(detected.predicateRef.transactionId, 'a-old');
  const [evaluated] = evaluatePayeeCandidates([detected], before);
  assert.equal(evaluated.evidence.length, 2);
  assert.deepEqual(evaluated.evidence.map(item => item.transactionId).sort(), ['a-old', 'b-new']);

  const proposal = persisted(evaluated, 'proposal-two-samples');
  const fixture = harness(t, { proposals: [proposal], transactions });
  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.equal(fixture.currentPayees.length, 1);
  for (const transaction of fixture.transactions) {
    assert.equal(transaction.payee_id, fixture.currentPayees[0].id);
  }
});

function combinedScenario(payeeText = 'DL*LOJA MODELO') {
  const filled = [1, 2, 3, 4, 5].map(n => txn(`filled-${n}`, {
    date: 20260110 + n, imported_payee: 'DL*LOJA MODELO', notes: '',
    payee_id: 'p-super', payee_name: 'Supermercado',
  }));
  const empty = [1, 2, 3, 4, 5].map(n => txn(`empty-${n}`, {
    date: 20260210 + n, imported_payee: payeeText, notes: '',
  }));
  const transactions = [...filled, ...empty];
  const payees = [{ id: 'p-super', name: 'Supermercado' }];
  const before = snapshotOf(transactions, payees, []);
  const [preDetected] = detectPreCandidates(before);
  const [preEvaluated] = evaluateCandidates([preDetected], before);
  const [payeeDetected] = detectPayeeCandidates(before);
  const [payeeEvaluated] = evaluatePayeeCandidates([payeeDetected], before);
  assert.equal(preEvaluated.status, 'new');
  assert.equal(payeeEvaluated.status, 'new');
  return {
    transactions, payees,
    pre: persisted(preEvaluated, 'proposal-pre'),
    payee: persisted(payeeEvaluated, 'proposal-payee'),
  };
}

test('lote com PRE e sugestão disputando o mesmo texto bloqueia com zero escritas', async t => {
  // Falha se o PRE para Supermercado e a sugestão Loja Modelo forem validados
  // separadamente, criando duas regras conflitantes e preenchendo o histórico
  // com o destino errado.
  const scenario = combinedScenario();
  const fixture = harness(t, {
    proposals: [scenario.pre, scenario.payee],
    transactions: scenario.transactions, payees: scenario.payees,
  });

  await assert.rejects(() => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'PAYEE_CONFLICT');

  assert.equal(fixture.writes.length, 0);
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-super']);
  assert.equal(fixture.rules.length, 0);
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('filled')).every(row => row.payee_id === 'p-super'), true);
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('empty')).every(row => row.payee_id === null), true);
  assert.equal(fixture.store.getApplication('application-1').status, 'failed');
});

test('a inversão da ordem de seleção não muda o bloqueio do plano combinado', async t => {
  // Falha se o conflito depender de a sugestão de favorecido ser avaliada antes
  // ou depois do PRE selecionado.
  for (const order of [['pre', 'payee'], ['payee', 'pre']]) {
    const scenario = combinedScenario();
    const proposals = order.map(key => scenario[key]);
    const fixture = harness(t, {
      proposals, transactions: scenario.transactions, payees: scenario.payees,
    });
    await assert.rejects(() => applyApprovedProposals(fixture.args),
      error => /** @type {any} */ (error).code === 'PAYEE_CONFLICT');
    assert.equal(fixture.writes.length, 0, `ordem ${order.join('→')} não pode escrever`);
    assert.equal(fixture.transactions.every(row => row.id.startsWith('filled') || row.payee_id === null), true);
  }
});

test('nome editado para o mesmo destino do PRE é idempotente e não vira falso conflito', async t => {
  // Falha se destinos equivalentes depois da edição forem comparados por texto
  // bruto e bloquearem um lote que grava o mesmo favorecido.
  const scenario = combinedScenario();
  const fixture = harness(t, {
    proposals: [scenario.pre, scenario.payee],
    transactions: scenario.transactions, payees: scenario.payees,
  });

  const result = await applyApprovedProposals({
    ...fixture.args, payeeNames: { [scenario.payee.id]: 'supermercado' },
  });

  assert.equal(result.status, 'completed');
  assert.equal(fixture.writes.includes('createPayee'), false);
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-super']);
  for (const transaction of fixture.transactions) assert.equal(transaction.payee_id, 'p-super');
});

test('nome editado para destino divergente bloqueia antes de criar favorecido', async t => {
  // Falha se a edição de nome contornar a validação do plano combinado e criar
  // um favorecido que entrará em conflito com o PRE selecionado.
  const scenario = combinedScenario();
  const fixture = harness(t, {
    proposals: [scenario.pre, scenario.payee],
    transactions: scenario.transactions, payees: scenario.payees,
  });

  await assert.rejects(() => applyApprovedProposals({
    ...fixture.args, payeeNames: { [scenario.payee.id]: 'Loja Nova' },
  }), error => /** @type {any} */ (error).code === 'PAYEE_CONFLICT');

  assert.equal(fixture.writes.length, 0);
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-super']);
  assert.equal(fixture.rules.length, 0);
});

test('PRE e sugestão com textos disjuntos não sofrem falso bloqueio', async t => {
  // Falha se a validação combinada comparar apenas o tipo de destino e bloquear
  // regras que nunca alcançam a mesma transação.
  const scenario = combinedScenario('DL*PADARIA CENTRAL');
  const fixture = harness(t, {
    proposals: [scenario.pre, scenario.payee],
    transactions: scenario.transactions, payees: scenario.payees,
  });

  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.deepEqual(fixture.currentPayees.map(payee => payee.name).sort(), ['Padaria Central', 'Supermercado']);
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('filled')).every(row => row.payee_id === 'p-super'), true);
  const created = fixture.currentPayees.find(payee => payee.name === 'Padaria Central');
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('empty')).every(row => row.payee_id === created.id), true);
});

function emptyIdentityRows() {
  return [1, 2, 3, 4].map(n => txn(`empty-${n}`, {
    date: 20260310 + n, imported_payee: 'DL*LOJA MODELO', notes: '',
  }));
}

function identityScenario({ otherId = 'p-other', otherName = 'LOJA MODELO' } = {}) {
  // Analysis sees one payee only; the homonym appears before the application.
  const empty = emptyIdentityRows();
  const initialPayees = [{ id: 'p-target', name: 'Loja Modelo' }];
  const before = snapshotOf(empty, initialPayees, []);
  const [detected] = detectPayeeCandidates(before);
  const [suggested] = evaluatePayeeCandidates([detected], before);
  assert.equal(suggested.targetPayeeId, 'p-target');

  const filled = [1, 2, 3, 4].map(n => txn(`filled-${n}`, {
    date: 20260210 + n, imported_payee: 'DL*LOJA MODELO', notes: '',
    payee_id: otherId, payee_name: otherName,
  }));
  const transactions = [...filled, ...empty];
  const payees = [...initialPayees, { id: otherId, name: otherName }];
  const after = snapshotOf(transactions, payees, []);
  const [preDetected] = detectPreCandidates(after);
  const [preEvaluated] = evaluateCandidates([preDetected], after);
  assert.equal(preEvaluated.status, 'new');
  assert.equal(preEvaluated.ruleTemplate.actions[0].value, otherId);
  return {
    transactions, payees,
    payee: persisted(suggested, 'proposal-identity-payee'),
    pre: persisted(preEvaluated, 'proposal-identity-pre'),
  };
}

test('homônimo adicionado depois da análise não apaga a identidade do destino da sugestão', async t => {
  // Falha se IDs distintos com o mesmo nome virarem o mesmo destino: a sugestão
  // de p-target e o PRE de p-other passariam e gravariam duas regras sobrepostas.
  for (const order of [['payee', 'pre'], ['pre', 'payee']]) {
    const scenario = identityScenario();
    const fixture = harness(t, {
      proposals: order.map(key => scenario[key]),
      transactions: scenario.transactions, payees: scenario.payees,
    });

    await assert.rejects(() => applyApprovedProposals(fixture.args),
      error => /** @type {any} */ (error).code === 'PAYEE_CONFLICT',
      `ordem ${order.join('→')} precisa bloquear`);

    assert.equal(fixture.writes.length, 0, `ordem ${order.join('→')} não pode escrever`);
    assert.equal(fixture.writes.filter(item => ['createPayee', 'createRule'].includes(item)).length, 0);
    assert.equal(fixture.writes.some(item => item.startsWith('updateTransaction')), false);
    assert.deepEqual(fixture.currentPayees.map(payee => payee.id).sort(), ['p-other', 'p-target']);
    assert.equal(fixture.rules.length, 0);
    assert.equal(fixture.transactions.filter(row => row.id.startsWith('filled'))
      .every(row => row.payee_id === 'p-other'), true);
    assert.equal(fixture.transactions.filter(row => row.id.startsWith('empty'))
      .every(row => row.payee_id === null), true);
    assert.equal(fixture.store.getApplication('application-1').status, 'failed');
  }
});

test('homônimos com nome exatamente igual continuam sendo destinos distintos', async t => {
  // Falha se a comparação depender do texto e não do ID do favorecido existente.
  const scenario = identityScenario({ otherName: 'Loja Modelo' });
  const fixture = harness(t, {
    proposals: [scenario.payee, scenario.pre],
    transactions: scenario.transactions, payees: scenario.payees,
  });

  await assert.rejects(() => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'PAYEE_CONFLICT');
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.rules.length, 0);
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('empty'))
    .every(row => row.payee_id === null), true);
});

test('nome ambíguo no snapshot fresco bloqueia a sugestão antes de qualquer escrita', async t => {
  // Falha se a resolução textual escolher arbitrariamente o primeiro homônimo
  // quando a proposta não guardou um ID de destino.
  const empty = emptyIdentityRows();
  const before = snapshotOf(empty, [], []);
  const [detected] = detectPayeeCandidates(before);
  const [evaluated] = evaluatePayeeCandidates([detected], before);
  assert.equal(evaluated.targetPayeeId, null);
  const proposal = persisted(evaluated, 'proposal-ambiguous-target');
  const payees = [{ id: 'p-a', name: 'Loja Modelo' }, { id: 'p-b', name: 'LOJA MODELO' }];
  const fixture = harness(t, { proposals: [proposal], transactions: empty, payees });

  await assert.rejects(() => applyApprovedProposals(fixture.args),
    error => /** @type {any} */ (error).code === 'PROPOSAL_STALE');
  assert.equal(fixture.writes.length, 0);
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-a', 'p-b']);
  assert.equal(fixture.rules.length, 0);
  assert.equal(fixture.transactions.every(row => row.payee_id === null), true);
});

test('sugestão e PRE para o mesmo ID não são falso conflito', async t => {
  // Falha se a identidade por ID for perdida ou se a resolução textual única
  // transformar o mesmo favorecido em destinos diferentes.
  const empty = emptyIdentityRows();
  const payees = [{ id: 'p-target', name: 'Loja Modelo' }];
  const before = snapshotOf(empty, payees, []);
  const [detected] = detectPayeeCandidates(before);
  const [suggested] = evaluatePayeeCandidates([detected], before);
  const filled = [1, 2, 3, 4].map(n => txn(`filled-${n}`, {
    date: 20260210 + n, imported_payee: 'DL*LOJA MODELO', notes: '',
    payee_id: 'p-target', payee_name: 'Loja Modelo',
  }));
  const transactions = [...filled, ...empty];
  const after = snapshotOf(transactions, payees, []);
  const [preDetected] = detectPreCandidates(after);
  const [preEvaluated] = evaluateCandidates([preDetected], after);
  const fixture = harness(t, {
    proposals: [persisted(suggested, 'proposal-same-target-payee'), persisted(preEvaluated, 'proposal-same-target-pre')],
    transactions, payees,
  });

  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.equal(fixture.writes.includes('createPayee'), false);
  assert.deepEqual(fixture.currentPayees.map(payee => payee.id), ['p-target']);
  assert.equal(fixture.transactions.every(row => row.payee_id === 'p-target'), true);
});

test('sugestão e PRE com textos disjuntos mantêm destinos existentes independentes', async t => {
  // Falha se a identidade por ID introduzir bloqueio entre planos que nunca
  // alcançam a mesma transação.
  const empty = emptyIdentityRows();
  const payees = [{ id: 'p-target', name: 'Loja Modelo' }, { id: 'p-super', name: 'Supermercado' }];
  const before = snapshotOf(empty, payees, []);
  const [detected] = detectPayeeCandidates(before);
  const [suggested] = evaluatePayeeCandidates([detected], before);
  const filled = [1, 2, 3, 4].map(n => txn(`filled-${n}`, {
    date: 20260210 + n, imported_payee: 'DL*PADARIA CENTRAL', notes: '',
    payee_id: 'p-super', payee_name: 'Supermercado',
  }));
  const transactions = [...filled, ...empty];
  const after = snapshotOf(transactions, payees, []);
  const [preDetected] = detectPreCandidates(after);
  const [preEvaluated] = evaluateCandidates([preDetected], after);
  const fixture = harness(t, {
    proposals: [persisted(suggested, 'proposal-disjoint-payee'), persisted(preEvaluated, 'proposal-disjoint-pre')],
    transactions, payees,
  });

  const result = await applyApprovedProposals(fixture.args);

  assert.equal(result.status, 'completed');
  assert.equal(fixture.writes.includes('createPayee'), false);
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('filled'))
    .every(row => row.payee_id === 'p-super'), true);
  assert.equal(fixture.transactions.filter(row => row.id.startsWith('empty'))
    .every(row => row.payee_id === 'p-target'), true);
});

test('identidade textual só resolve para ID quando há um único favorecido com o nome', () => {
  // Falha se o texto virar destino por conta própria ou escolher um homônimo:
  // IDs existentes permanecem distintos e a criação simbólica continua igual
  // ao nome novo que create/reuse gravaria.
  const unique = createDestinationResolver(snapshotOf([], [{ id: 'p-a', name: 'Loja Modelo' }], []));
  assert.equal(unique.destination({ field: 'payee_name', value: 'LOJA MODELO' }), 'id:p-a');
  assert.equal(unique.destination({ field: 'payee', value: 'p-a' }), 'id:p-a');
  assert.deepEqual(payeeDestinations({ actions: [{ field: 'payee_name', value: 'loja modelo' }] }, unique), ['id:p-a']);

  const ambiguous = createDestinationResolver(snapshotOf([], [
    { id: 'p-a', name: 'Loja Modelo' }, { id: 'p-b', name: 'LOJA MODELO' },
  ], []));
  const text = ambiguous.destination({ field: 'payee_name', value: 'Loja Modelo' });
  assert.equal(text.startsWith('ambiguous:'), true);
  assert.notEqual(text, ambiguous.destination({ field: 'payee', value: 'p-a' }));
  assert.notEqual(text, ambiguous.destination({ field: 'payee', value: 'p-b' }));
  assert.deepEqual(payeeDestinations({
    actions: [{ field: 'payee', value: 'p-a' }, { field: 'payee', value: 'p-b' }],
  }, ambiguous), ['id:p-a', 'id:p-b']);

  const fresh = createDestinationResolver(snapshotOf([], [], []));
  assert.equal(fresh.destination({ field: 'payee_name', value: 'Loja Modelo' }), 'name:loja modelo');
  assert.equal(fresh.destination({ field: 'payee', value: `${PENDING_PAYEE_PREFIX}loja modelo` }), 'name:loja modelo');
});


