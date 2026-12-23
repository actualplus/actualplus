'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { handleImportRulesRequest } = require('../daemon/import-rules-http.js');

function response() {
  return {
    status: null, body: null, headers: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body = '') { this.body = body; },
  };
}

function request(method = 'GET') {
  const req = /** @type {any} */ (new EventEmitter());
  req.method = method;
  req.headers = {};
  return req;
}

function baseHelpers(overrides = {}) {
  const events = [];
  const store = /** @type {any} */ ({
    getStatus: () => ({ proposalCounts: { new: 2 } }),
    enqueueAnalysis: () => ({ id: 'job-1', status: 'pending' }),
    listProposals: () => [{
      id: 'proposal-1', status: 'new', kind: 'pre', confidence: 'high',
      metrics: { occurrences: 3 }, conflicts: [], ruleTemplate: { secret: 'never list' },
      predicateRef: { transactionId: 'tx-1' }, evidence: [{ transactionId: 'tx-1', transactionHash: 'hash' }],
    }],
    getProposal: id => id === 'proposal-1' ? {
      id, status: 'new', kind: 'pre', confidence: 'high', version: 1,
      semanticKey: 'key', dependencyHash: 'hash', ruleTemplate: { conditions: [] },
      predicateRef: { transactionId: 'tx-1' }, evidence: [{ transactionId: 'tx-1', role: 'positive', transactionHash: 'hash' }],
      metrics: {}, conflicts: [],
    } : null,
    setProposalDecisions: ({ proposalIds, status, reason }) => {
      events.push(['decisions', proposalIds, status, reason]);
      return proposalIds.map(id => store.getProposal(id));
    },
    restoreProposalDecisions: ({ proposalIds }) => {
      events.push(['restore', proposalIds]);
      return proposalIds.map(id => store.getProposal(id));
    },
    getApplication: id => id === 'application-1' ? {
      id, status: 'completed', proposalIds: ['proposal-1'], backupPath: '/private/backup.sqlite', manifestPath: '/private/manifest.json',
      error: 'Error at /private/application-manifest.json',
    } : null,
    listApplications: () => [{
      id: 'application-1', status: 'completed', proposalIds: ['proposal-1'], backupPath: '/private/backup.sqlite',
      backupSha256: 'a'.repeat(64), manifestPath: '/private/manifest.json', startedAt: '2026-08-21T10:00:00.000Z',
      completedAt: '2026-08-21T10:01:00.000Z', error: 'Error at /private/application-manifest.json',
    }],
  });
  return {
    events, store,
    authed: () => true,
    json: (res, status, body) => { res.status = status; res.body = JSON.stringify(body); },
    readJson: async () => ({}),
    getStore: () => store,
    enqueueManualAnalysis: () => { events.push(['enqueue']); return store.enqueueAnalysis(); },
    tickInProgress: () => false,
    tryAcquireSdk: () => () => events.push(['release']),
    sdk: { loadActualAPI: async () => ({}) },
    readHistorySnapshot: async () => ({ transactions: [] }),
    materializeProposalRule: () => ({ conditions: [{ field: 'notes', value: 'current-only' }] }),
    buildRulePresentation: () => ({
      conditions: [{ field: 'notes', op: 'contains', label: 'current-only' }], actions: [],
      facets: { accounts: ['Conta completa'], categories: [], payees: [] },
    }),
    resolveEvidenceSamples: () => ({ positive: [{ notes: 'current-only' }], contradictory: [] }),
    applyApprovedProposals: async ({ proposalIds }) => {
      events.push(['apply', proposalIds]);
      return { id: 'application-1', status: 'completed' };
    },
    rollbackApplication: async ({ applicationId }) => {
      events.push(['rollback', applicationId]);
      return { id: 'application-2', status: 'completed' };
    },
    ...overrides,
  };
}

async function call(path, method = 'GET', helpers = baseHelpers()) {
  const req = request(method);
  const res = /** @type {any} */ (response());
  const handled = await handleImportRulesRequest(req, res, new URL(path, 'http://test.local'), helpers);
  return { handled, res, helpers };
}

function body(res) { return JSON.parse(res.body); }

const DETAILS = '/api/import-rules/proposals/details?ids=';

/** O item de um único ID no lote de detalhes. */
function detailItem(res) { return body(res).details[0]; }

/** @param {{proposalCount?: number, applyApprovedProposals?: (...args: any[]) => Promise<any>}} options */
function statefulApplyHelpers({ proposalCount = 1, applyApprovedProposals } = {}) {
  const helpers = baseHelpers({ applyApprovedProposals });
  const proposals = Array.from({ length: proposalCount }, (_, index) => ({
    id: `proposal-${index + 1}`, status: 'new', kind: 'pre', confidence: 'high', version: 1,
    semanticKey: `key-${index + 1}`, dependencyHash: `hash-${index + 1}`, ruleTemplate: { conditions: [] },
    predicateRef: { transactionId: `tx-${index + 1}` }, evidence: [], metrics: {}, conflicts: [],
  }));
  helpers.store.getProposal = id => proposals.find(proposal => proposal.id === id) || null;
  helpers.store.setProposalDecisions = ({ proposalIds, status, reason }) => {
    helpers.events.push(['decisions', proposalIds, status, reason]);
    for (const id of proposalIds) proposals.find(proposal => proposal.id === id).status = status;
    return proposalIds.map(id => helpers.store.getProposal(id));
  };
  helpers.store.restoreProposalDecisions = ({ proposalIds }) => {
    helpers.events.push(['restore', proposalIds]);
    for (const id of proposalIds) proposals.find(proposal => proposal.id === id).status = 'new';
    return proposalIds.map(id => helpers.store.getProposal(id));
  };
  return { helpers, proposals };
}

test('retorna false fora do namespace e 404 dentro dele desconhecido', async () => {
  assert.equal((await call('/api/other')).handled, false);
  const unknown = await call('/api/import-rules/nope');
  assert.equal(unknown.handled, true);
  assert.equal(unknown.res.status, 404);
});

test('todas as rotas, inclusive desconhecidas, exigem sessão', async () => {
  for (const path of ['/api/import-rules/status', '/api/import-rules/nope', '/api/import-rules/apply']) {
    const result = await call(path, path.endsWith('apply') ? 'POST' : 'GET', baseHelpers({ authed: () => false }));
    assert.equal(result.res.status, 401, path);
  }
});

test('analyze enfileira análise manual e responde 202', async () => {
  const result = await call('/api/import-rules/analyze', 'POST');
  assert.equal(result.res.status, 202);
  assert.deepEqual(body(result.res), { ok: true, job: { id: 'job-1', status: 'pending' } });
  assert.deepEqual(result.helpers.events, [['enqueue']]);
});

test('status e aplicações projetam erros públicos sem caminhos internos', async () => {
  const helpers = baseHelpers();
  helpers.store.getStatus = () => ({
    job: { id: 'job-1', status: 'failed', error: 'ENOENT /private/jobs/import.sqlite' },
    lastRun: { id: 'run-1', status: 'failed', error: 'Error at /private/runs/raw.json' },
    lastSuccessfulRun: { id: 'run-0', status: 'completed', error: null },
    proposalCounts: { new: 1 }, proposalCountsByConfidence: { new: { low: 1 } },
  });
  const status = await call('/api/import-rules/status', 'GET', helpers);
  assert.equal(status.res.status, 200);
  const statusBody = body(status.res);
  assert.equal(JSON.stringify(statusBody).includes('/private/'), false);
  assert.deepEqual(statusBody.job.error, { code: 'ENOENT', message: 'Falha operacional (ENOENT).' });
  assert.deepEqual(statusBody.lastRun.error, { code: 'operation_failed', message: 'Falha operacional.' });
  assert.deepEqual(statusBody.proposalCountsByConfidence, { new: { low: 1 } });

  const application = await call('/api/import-rules/applications/application-1', 'GET', helpers);
  assert.equal(application.res.status, 200);
  assert.equal(JSON.stringify(body(application.res)).includes('/private/'), false);
  assert.deepEqual(body(application.res).application.error, { code: 'operation_failed', message: 'Falha operacional.' });
});

test('lista só metadados públicos e valida filtros e paginação estritamente', async () => {
  const helpers = baseHelpers();
  const result = await call('/api/import-rules/proposals?status=new&kind=pre&confidence=high&limit=20&offset=0', 'GET', helpers);
  assert.equal(result.res.status, 200);
  const proposal = body(result.res).proposals[0];
  assert.equal('ruleTemplate' in proposal, false);
  assert.equal('predicateRef' in proposal, false);
  assert.equal('evidence' in proposal, false);

  for (const query of ['?limit=0', '?limit=101', '?offset=-1', '?status=wat', '?extra=1']) {
    const invalid = await call(`/api/import-rules/proposals${query}`);
    assert.equal(invalid.res.status, 400, query);
  }
});

test('lista aplicações paginadas com projeção pública e indicador de manifesto', async () => {
  const helpers = baseHelpers();
  const calls = [];
  helpers.store.listApplications = options => {
    calls.push(options);
    return baseHelpers().store.listApplications();
  };
  const result = await call('/api/import-rules/applications?limit=20&offset=4', 'GET', helpers);
  assert.equal(result.res.status, 200);
  assert.deepEqual(calls, [{ limit: 20, offset: 4 }]);
  const payload = body(result.res);
  assert.equal(payload.applications[0].manifestAvailable, true);
  assert.equal('backupPath' in payload.applications[0], false);
  assert.equal('manifestPath' in payload.applications[0], false);
  assert.equal(JSON.stringify(payload).includes('/private/'), false);

  for (const query of ['?limit=0', '?limit=101', '?offset=-1', '?status=completed', '?extra=1']) {
    const invalid = await call(`/api/import-rules/applications${query}`);
    assert.equal(invalid.res.status, 400, query);
  }
});

test('detalhe materializa do snapshot fresco e entrega evidência atual autenticada', async () => {
  const result = await call(`${DETAILS}proposal-1`);
  assert.equal(result.res.status, 200);
  assert.deepEqual(detailItem(result.res).rule, { conditions: [{ field: 'notes', value: 'current-only' }] });
  assert.deepEqual(detailItem(result.res).evidence, { positive: [{ notes: 'current-only' }], contradictory: [] });
  assert.deepEqual(detailItem(result.res).presentation, {
    conditions: [{ field: 'notes', op: 'contains', label: 'current-only' }], actions: [],
    facets: { accounts: ['Conta completa'], categories: [], payees: [] },
  });
});

test('detalhe de drift responde 200 informativo em vez de 409 stale', async () => {
  const driftProposal = {
    id: 'proposal-drift', status: 'conflict', kind: 'pre', origin: 'drift', confidence: 'low', version: 1,
    semanticKey: 'drift-key', dependencyHash: 'dep-hash', analysisId: 'analysis-1',
    ruleTemplate: {
      type: 'managedRuleDrift', actualRuleId: 'rule-1', managedKind: 'pre',
      expectedSemanticHash: 'a'.repeat(64), currentSemanticHash: 'b'.repeat(64), structuralState: 'missing',
    },
    predicateRef: { transactionId: null, field: 'rule', extractor: 'literal', valueHash: 'b'.repeat(64) },
    evidence: [], metrics: {}, conflicts: [{ code: 'drift', entityId: 'rule-1', blocking: true, dependencyHash: 'dep' }],
  };
  const helpers = baseHelpers({
    materializeProposalRule: require('../actual/import-rules').materializeProposalRule,
    buildDriftPresentation: require('../actual/import-rules/presentation.js').buildDriftPresentation,
  });
  helpers.store.getProposal = id => id === 'proposal-drift' ? driftProposal : null;
  // A regra apagada só existe no formato guardado na adoção; os nomes vêm do snapshot.
  helpers.store.listManagedRules = () => [{
    actualRuleId: 'rule-1', kind: 'pre', rule: {
      stage: 'pre', conditionsOp: 'and', conditions: [
        { field: 'account', op: 'onBudget', value: '' },
        { field: 'imported_payee', op: 'contains', value: null },
        { field: 'payee', op: 'oneOf', value: ['payee-gone', 'payee-old'] },
      ], actions: [{ field: 'payee', op: 'set', value: 'payee-new' }],
    },
  }];
  helpers.readHistorySnapshot = async () => ({
    transactions: [], rules: [], categories: [],
    payees: [{ id: 'payee-old', name: 'Antigo' }, { id: 'payee-new', name: 'Novo' }],
  });

  const result = await call(`${DETAILS}proposal-drift`, 'GET', helpers);
  assert.equal(result.res.status, 200);
  const payload = detailItem(result.res);
  assert.equal(payload.ok, true, 'drift é conflito legítimo, não item velho');
  assert.equal(payload.rule, null);
  assert.equal(payload.proposal.id, 'proposal-drift');
  assert.equal(payload.presentation.drift.structuralState, 'missing');
  assert.deepEqual(payload.presentation.conditions, []);
  assert.deepEqual(payload.presentation.drift.before.conditions.slice(1), [
    { field: 'imported_payee', op: 'contains' },
    { field: 'payee', op: 'oneOf', valueIds: ['payee-old'], labels: ['Favorecido indisponível', 'Antigo'] },
  ]);
  assert.deepEqual(payload.presentation.drift.before.actions, [
    { field: 'payee', op: 'set', valueId: 'payee-new', label: 'Novo' },
  ]);
  assert.equal(payload.presentation.drift.current, null, 'regra apagada não tem versão atual');
  assert.deepEqual(payload.presentation.facets.payees, ['Antigo', 'Favorecido indisponível', 'Novo']);
  assert.deepEqual(payload.evidence, { positive: [], contradictory: [] });
});

test('detalhe REGULAR materializa template literal sem transação-âncora', async () => {
  // Catches the production regression where transactionId:null was treated as stale and returned 409.
  const rule = {
    stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' },
      { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'payee-regular' },
    ], actions: [{ field: 'category', op: 'set', value: 'category-food' }],
  };
  const proposal = {
    id: 'proposal-regular', status: 'new', kind: 'regular', origin: 'detector', confidence: 'high', version: 1,
    semanticKey: 'semantic-key', dependencyHash: 'dependency-hash', ruleTemplate: rule,
    predicateRef: {
      transactionId: null, field: 'payee', extractor: 'literal',
      valueHash: '920f31637275ac886fa2e5ae4ce9847d754bf7eff7131bc8fb7eda81e6516f6a',
    },
    evidence: [], metrics: { occurrences: 3 }, conflicts: [],
  };
  const snapshot = {
    payees: [{ id: 'payee-regular', name: 'Restaurante' }],
    categories: [{ id: 'category-food', name: 'Alimentação' }],
    transactions: [{
      id: 'tx-1', eligible: true, offbudget: 0, closed: 0, account_name: 'Conta',
      payee_id: 'payee-regular', category_id: null,
    }],
  };
  const helpers = baseHelpers({
    readHistorySnapshot: async () => snapshot,
    materializeProposalRule: require('../actual/import-rules').materializeProposalRule,
    buildRulePresentation: require('../actual/import-rules/presentation.js').buildRulePresentation,
    resolveEvidenceSamples: () => ({ positive: [], contradictory: [] }),
  });
  helpers.store.getProposal = id => id === proposal.id ? proposal : null;

  const result = await call(`${DETAILS}proposal-regular`, 'GET', helpers);
  const payload = detailItem(result.res);

  assert.equal(result.res.status, 200);
  assert.deepEqual(payload.rule, rule);
  assert.equal(payload.presentation.conditions[2].label, 'Restaurante');
  assert.equal(payload.presentation.actions[0].label, 'Alimentação');
  assert.deepEqual(payload.evidence, { positive: [], contradictory: [] });

  proposal.ruleTemplate = {
    ...rule,
    conditions: [...rule.conditions, { field: 'notes', op: 'contains', value: 'texto privado' }],
  };
  const invalid = await call(`${DETAILS}proposal-regular`, 'GET', helpers);
  assert.deepEqual(detailItem(invalid.res), { id: 'proposal-regular', ok: false, error: 'proposal_stale' });
});

test('detalhe resolve IDs reais em apresentação efêmera sem alterar regra operacional', async () => {
  const { buildRulePresentation } = require('../actual/import-rules/presentation.js');
  const rule = {
    stage: null, conditionsOp: 'and', conditions: [
      { field: 'account', op: 'onBudget', value: '' }, { field: 'category', op: 'is', value: null },
      { field: 'payee', op: 'is', value: 'p1' },
    ], actions: [{ field: 'category', op: 'set', value: 'c-food' }],
  };
  const snapshot = {
    payees: [{ id: 'p1', name: 'iFood' }], categories: [{ id: 'c-food', name: 'Restaurantes' }],
    transactions: [
      { id: 't1', eligible: true, offbudget: 0, account_name: 'Conta B', payee_id: 'p1', category_id: 'c-old' },
      { id: 't2', eligible: true, offbudget: 0, account_name: 'Itaú', payee_id: 'p1', category_id: 'c-old' },
      { id: 't3', eligible: false, offbudget: 1, account_name: 'Corretora', payee_id: 'p1', category_id: 'c-old' },
    ],
  };
  const result = await call(`${DETAILS}proposal-1`, 'GET', baseHelpers({
    readHistorySnapshot: async () => snapshot,
    materializeProposalRule: () => rule,
    buildRulePresentation,
  }));
  const payload = detailItem(result.res);
  assert.equal(payload.rule.conditions[2].value, 'p1');
  assert.equal(payload.rule.actions[0].value, 'c-food');
  assert.equal(payload.presentation.conditions[2].label, 'iFood');
  assert.equal(payload.presentation.actions[0].label, 'Restaurantes');
  assert.deepEqual(payload.presentation.facets.accounts, ['Conta B', 'Itaú']);
});

test('detalhes em lote leem o histórico uma vez e marcam item velho sem derrubar o resto', async () => {
  // Fails while each proposal detail rereads the whole history, or one stale proposal fails the batch.
  let reads = 0;
  const helpers = baseHelpers({
    readHistorySnapshot: async () => { reads++; return { transactions: [] }; },
    materializeProposalRule: (_snapshot, proposal) => (proposal.id === 'stale' ? null : { conditions: [] }),
  });
  const known = helpers.store.getProposal('proposal-1');
  helpers.store.getProposal = id => (['proposal-1', 'stale'].includes(id) ? { ...known, id } : null);
  const result = await call(`${DETAILS}proposal-1,stale,missing`, 'GET', helpers);
  assert.equal(result.res.status, 200);
  assert.equal(reads, 1);
  assert.deepEqual(body(result.res).details.map(item => [item.id, item.ok, item.error ?? null]), [
    ['proposal-1', true, null], ['stale', false, 'proposal_stale'], ['missing', false, 'not_found'],
  ]);
  const invalid = await call(`${DETAILS}`, 'GET');
  assert.equal(invalid.res.status, 400);
  const tooMany = await call(`${DETAILS}${Array.from({ length: 101 }, (_, i) => `p${i}`).join(',')}`, 'GET');
  assert.equal(tooMany.res.status, 400);
});

test('histórico lê o manifesto uma vez por aplicação', async () => {
  // Falha enquanto a reversibilidade e a contagem releem e desserializam o mesmo arquivo.
  const manifests = {
    '/m/apply.json': { kind: 'apply', operations: [] },
    '/m/rollback.json': { kind: 'rollback' },
  };
  let leituras = 0;
  const helpers = baseHelpers({
    readManifest: file => { leituras++; return manifests[file]; },
  });
  helpers.store.listApplications = () => [
    { id: 'apply', status: 'completed', proposalIds: [], manifestPath: '/m/apply.json' },
    { id: 'rollback', status: 'completed', proposalIds: [], manifestPath: '/m/rollback.json' },
  ];
  const result = await call('/api/import-rules/applications', 'GET', helpers);
  assert.equal(result.res.status, 200);
  assert.equal(leituras, 2);
});

test('histórico conta as regras criadas por tipo em vez de listar IDs', async () => {
  // Fails while the history can only show proposal UUIDs for what an application changed.
  const helpers = baseHelpers();
  helpers.store.listApplications = () => [{ id: 'app-1', status: 'completed', proposalIds: ['proposal-1', 'gone'] }];
  const result = await call('/api/import-rules/applications', 'GET', helpers);
  assert.deepEqual(body(result.res).applications[0].ruleCounts, {
    pre: 1, regular: 0, payee: 0, updated: 0, removed: 0, payeesCreated: 0, transactionsFilled: 0,
  });
});

test('histórico conta pelo manifesto o que a aplicação criou, editou e apagou', async () => {
  // Falha se juntar regras aparecer no histórico como "criou" (a aplicação edita e apaga).
  const operation = (type, extra = {}) => ({ type, state: 'applied', id: 'r', ...extra });
  const manifest = { kind: 'apply', operations: [
    operation('createRule', { intendedKind: 'pre' }), operation('updateRule'), operation('deleteRule'), operation('deleteRule'),
    operation('deleteRule', { state: 'pending' }),
  ] };
  const helpers = baseHelpers({ readManifest: () => manifest });
  helpers.store.listApplications = () => [{ id: 'app-1', status: 'completed', proposalIds: [], manifestPath: '/m/apply.json' }];
  const result = await call('/api/import-rules/applications', 'GET', helpers);
  assert.deepEqual(body(result.res).applications[0].ruleCounts, {
    pre: 1, regular: 0, payee: 0, updated: 1, removed: 2, payeesCreated: 0, transactionsFilled: 0,
  });
});

test('histórico conta favorecidos criados e transações preenchidas pelo manifesto', async () => {
  // Falha se o preenchimento histórico de favorecidos não aparecer no histórico.
  const operation = (type, extra = {}) => ({ type, state: 'applied', id: 'r', ...extra });
  const manifest = { kind: 'apply', operations: [
    operation('createPayee'), operation('createRule', { intendedKind: 'pre' }), operation('updateTransaction'),
  ] };
  const helpers = baseHelpers({ readManifest: () => manifest });
  helpers.store.listApplications = () => [{ id: 'app-1', status: 'completed', proposalIds: [], manifestPath: '/m/apply.json' }];
  const result = await call('/api/import-rules/applications', 'GET', helpers);
  assert.deepEqual(body(result.res).applications[0].ruleCounts, {
    pre: 1, regular: 0, payee: 0, updated: 0, removed: 0, payeesCreated: 1, transactionsFilled: 1,
  });
});

test('só uma aplicação concluída ou um rollback_failed em rolling_back é revertível', async () => {
  // Fails while a rollback record, also "completed", offers a rollback that can
  // only fail, or while a false rollback postcheck blocks every later apply.
  const manifests = {
    '/m/apply.json': { kind: 'apply', state: 'completed' },
    '/m/rolling.json': { kind: 'apply', state: 'rolling_back' },
    '/m/rollback.json': { kind: 'rollback' },
  };
  const helpers = baseHelpers({ readManifest: file => { if (!manifests[file]) throw new Error('ENOENT'); return manifests[file]; } });
  helpers.store.listApplications = () => [
    { id: 'apply', status: 'completed', proposalIds: [], manifestPath: '/m/apply.json' },
    { id: 'rollback', status: 'completed', proposalIds: [], manifestPath: '/m/rollback.json' },
    { id: 'pruned', status: 'completed', proposalIds: [], manifestPath: null },
    { id: 'missing', status: 'completed', proposalIds: [], manifestPath: '/m/gone.json' },
    { id: 'failed', status: 'failed', proposalIds: [], manifestPath: '/m/apply.json' },
    { id: 'failed-rolling', status: 'rollback_failed', proposalIds: [], manifestPath: '/m/rolling.json' },
    { id: 'failed-apply', status: 'rollback_failed', proposalIds: [], manifestPath: '/m/apply.json' },
  ];
  const result = await call('/api/import-rules/applications', 'GET', helpers);
  assert.deepEqual(body(result.res).applications.map(item => [item.id, item.rollbackable]), [
    ['apply', true], ['rollback', false], ['pruned', false], ['missing', false], ['failed', false],
    ['failed-rolling', true], ['failed-apply', false],
  ]);
});

test('detalhe nomeia o agendamento de um conflito, sem expor outros IDs', async () => {
  // Fails while a schedule conflict can only be shown by its ID.
  const helpers = baseHelpers({
    readHistorySnapshot: async () => ({ transactions: [], schedules: [{ id: 's-1', name: 'Aluguel' }], categories: [{ id: 'c-1', name: 'Moradia' }] }),
  });
  const known = helpers.store.getProposal('proposal-1');
  helpers.store.getProposal = id => (id === 'proposal-1' ? {
    ...known, conflicts: [{ code: 'schedule', entityId: 's-1', relatedEntityId: 'c-1', blocking: true }, { code: 'overlap', entityId: 'rule-9', blocking: true }],
  } : null);
  const result = await call(`${DETAILS}proposal-1`, 'GET', helpers);
  assert.deepEqual(detailItem(result.res).conflictLabels, { 's-1': 'Aluguel', 'c-1': 'Moradia' });
});

test('detalhe lê sob o gate, sempre o libera e falha com 500 se o snapshot falhar', async () => {
  const helpers = baseHelpers({ readHistorySnapshot: async () => { throw new Error('snapshot failed'); } });
  const failed = await call(`${DETAILS}proposal-1`, 'GET', helpers);
  assert.equal(failed.res.status, 500);
  assert.deepEqual(helpers.events.at(-1), ['release']);
});

test('detalhe sem snapshot anterior segue recusando durante tick ou lock com 409', async () => {
  const ticking = await call(`${DETAILS}proposal-1`, 'GET', baseHelpers({ tickInProgress: () => true }));
  assert.equal(ticking.res.status, 409);
  assert.equal(body(ticking.res).error, 'tick_in_progress');
  const locked = await call(`${DETAILS}proposal-1`, 'GET', baseHelpers({ tryAcquireSdk: () => null }));
  assert.equal(locked.res.status, 409);
  assert.equal(body(locked.res).error, 'sdk_busy');
});

test('detalhe durante tick ou lock serve o último snapshot lido fora deles, sem tocar o SDK', async () => {
  for (const busy of [{ tickInProgress: () => true }, { tryAcquireSdk: () => null }]) {
    let reads = 0;
    const readHistorySnapshot = async () => { reads += 1; return { transactions: [], marker: reads }; };
    const seen = [];
    const resolveEvidenceSamples = snapshot => { seen.push(snapshot.marker); return { positive: [], contradictory: [] }; };
    const idle = baseHelpers({ readHistorySnapshot, resolveEvidenceSamples });
    assert.equal((await call(`${DETAILS}proposal-1`, 'GET', idle)).res.status, 200);
    const loadActualAPI = async () => { throw new Error('SDK não pode ser tocado durante o tick'); };
    const busyHelpers = baseHelpers({ readHistorySnapshot, resolveEvidenceSamples, sdk: { loadActualAPI }, ...busy });
    const served = await call(`${DETAILS}proposal-1`, 'GET', busyHelpers);
    assert.equal(served.res.status, 200);
    assert.equal(detailItem(served.res).ok, true);
    assert.equal(reads, 1, 'durante o tick não há nova leitura');
    assert.deepEqual(seen, [1, 1]);
  }
});

test('aplicar e desfazer seguem recusados com 409 durante tick ou lock, mesmo com snapshot reserva', async () => {
  const readHistorySnapshot = async () => ({ transactions: [] });
  await call(`${DETAILS}proposal-1`, 'GET', baseHelpers({ readHistorySnapshot }));
  const requests = [
    { path: '/api/import-rules/apply', payload: { proposalIds: ['proposal-1'] } },
    { path: '/api/import-rules/applications/application-1/rollback', payload: { confirm: true } },
  ];
  const gates = [
    { busy: { tickInProgress: () => true }, error: 'tick_in_progress' },
    { busy: { tryAcquireSdk: () => null }, error: 'sdk_busy' },
  ];
  for (const { path, payload } of requests) {
    for (const { busy, error } of gates) {
      const helpers = baseHelpers({ readHistorySnapshot, readJson: async () => payload, ...busy });
      const result = await call(path, 'POST', helpers);
      assert.equal(result.res.status, 409, path);
      assert.equal(body(result.res).error, error, path);
      assert.deepEqual(helpers.events, [], 'nada foi aplicado nem revertido');
    }
  }
});

test('detalhe recarrega proposta depois de adquirir o gate', async () => {
  const helpers = baseHelpers();
  let current = {
    ...helpers.store.getProposal('proposal-1'), version: 1, status: 'new', evidence: [{ transactionId: 'tx-v1', role: 'positive', transactionHash: 'hash-v1' }],
  };
  helpers.store.getProposal = () => current;
  helpers.tryAcquireSdk = () => {
    current = { ...current, version: 2, status: 'conflict', evidence: [{ transactionId: 'tx-v2', role: 'contradictory', transactionHash: 'hash-v2' }] };
    return () => helpers.events.push(['release']);
  };
  helpers.resolveEvidenceSamples = (_snapshot, refs) => /** @type {any} */ ({ refs });
  const result = await call(`${DETAILS}proposal-1`, 'GET', helpers);
  assert.equal(result.res.status, 200);
  assert.equal(detailItem(result.res).proposal.version, 2);
  assert.equal(detailItem(result.res).proposal.status, 'conflict');
  assert.deepEqual(detailItem(result.res).evidence.refs, current.evidence);
});

test('reject exige IDs únicos e faz uma decisão por lote válido', async () => {
  const invalid = await call('/api/import-rules/reject', 'POST', baseHelpers({ readJson: async () => ({ proposalIds: [] }) }));
  assert.equal(invalid.res.status, 400);
  const helpers = baseHelpers({ readJson: async () => ({ proposalIds: ['proposal-1'], reason: 'not now' }) });
  const rejected = await call('/api/import-rules/reject', 'POST', helpers);
  assert.equal(rejected.res.status, 200);
  assert.deepEqual(helpers.events, [['decisions', ['proposal-1'], 'rejected', 'not now']]);
  const duplicated = await call('/api/import-rules/reject', 'POST', baseHelpers({ readJson: async () => ({ proposalIds: ['proposal-1', 'proposal-1'] }) }));
  assert.equal(duplicated.res.status, 400);
});

test('reject aceita seleção mista sem payeeNames e recusa o campo extra', async () => {
  // Falha se a rejeição de um favorecido com nome preenchido precisar carregar
  // payeeNames: o contrato aceita só proposalIds/reason.
  const ids = ['payee-1', 'regular-1'];
  const helpers = baseHelpers({ readJson: async () => ({ proposalIds: ids }) });
  helpers.store.getProposal = id => ids.includes(id)
    ? { id, status: 'new', kind: id.startsWith('payee') ? 'payee' : 'regular', version: 1, semanticKey: id, dependencyHash: id }
    : null;
  const rejected = await call('/api/import-rules/reject', 'POST', helpers);
  assert.equal(rejected.res.status, 200);
  assert.deepEqual(helpers.events, [['decisions', ids, 'rejected', null]]);

  const invalid = baseHelpers({
    readJson: async () => ({ proposalIds: ['payee-1'], payeeNames: { 'payee-1': 'Mercado Novo' } }),
  });
  const result = await call('/api/import-rules/reject', 'POST', invalid);
  assert.equal(result.res.status, 400);
  assert.deepEqual(body(result.res), { ok: false, error: 'invalid_request' });
  assert.deepEqual(invalid.events, []);
});

test('conflito pode ser dispensado pela rejeição, e adiar não existe', async () => {
  // Fails while a blocked proposal has no decision that takes it out of the Conflitos tab.
  let seen = null;
  const helpers = baseHelpers({ readJson: async () => ({ proposalIds: ['proposal-1'] }) });
  helpers.store.setProposalDecisions = ({ proposalIds, status, expectedStatuses }) => {
    seen = { status, expectedStatuses };
    return proposalIds.map(id => ({ id, status }));
  };
  const rejected = await call('/api/import-rules/reject', 'POST', helpers);
  assert.equal(rejected.res.status, 200);
  assert.deepEqual(seen, { status: 'rejected', expectedStatuses: ['new', 'conflict'] });

  const snooze = await call('/api/import-rules/snooze', 'POST', baseHelpers({ readJson: async () => ({ proposalIds: ['proposal-1'] }) }));
  assert.equal(snooze.res.status, 404);
});

test('reject não altera proposta fora da fila', async () => {
  const helpers = baseHelpers({ readJson: async () => ({ proposalIds: ['proposal-1'] }) });
  helpers.store.getProposal = id => id === 'proposal-1' ? { id, status: 'applied' } : null;
  helpers.store.setProposalDecisions = () => { const error = /** @type {any} */ (new Error('stale')); error.code = 'PROPOSAL_STALE'; throw error; };
  const result = await call('/api/import-rules/reject', 'POST', helpers);
  assert.equal(result.res.status, 409);
  assert.deepEqual(helpers.events, []);
});

test('apply valida IDs, aprova seleção integral e sempre libera o gate', async () => {
  const invalid = await call('/api/import-rules/apply', 'POST', baseHelpers({ readJson: async () => ({ proposalIds: [] }) }));
  assert.equal(invalid.res.status, 400);
  const helpers = baseHelpers({ readJson: async () => ({ proposalIds: ['proposal-1'] }) });
  const applied = await call('/api/import-rules/apply', 'POST', helpers);
  assert.equal(applied.res.status, 200);
  assert.deepEqual(helpers.events, [
    ['decisions', ['proposal-1'], 'approved', null],
    ['apply', ['proposal-1']],
    ['release'],
  ]);
});

test('apply devolve 409 durante tick, gate ocupado e proposta obsoleta', async () => {
  const payload = { readJson: async () => ({ proposalIds: ['proposal-1'] }) };
  assert.equal((await call('/api/import-rules/apply', 'POST', baseHelpers({ ...payload, tickInProgress: () => true }))).res.status, 409);
  assert.equal((await call('/api/import-rules/apply', 'POST', baseHelpers({ ...payload, tryAcquireSdk: () => null }))).res.status, 409);
  const stale = baseHelpers({ ...payload });
  stale.store.getProposal = id => id === 'proposal-1' ? { id, status: 'obsolete' } : null;
  assert.equal((await call('/api/import-rules/apply', 'POST', stale)).res.status, 409);
});

test('409 de APPLICATION_CONFLICT devolve código e id da aplicação que bloqueia', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = message => warnings.push(String(message));
  try {
    const helpers = baseHelpers({
      readJson: async () => ({ proposalIds: ['proposal-1'] }),
      applyApprovedProposals: async () => {
        const error = /** @type {any} */ (new Error('Unresolved application operation active'));
        error.code = 'APPLICATION_CONFLICT';
        error.details = { applicationId: 'app-pendente', applicationStatus: 'rollback_failed' };
        throw error;
      },
    });
    const result = await call('/api/import-rules/apply', 'POST', helpers);

    assert.equal(result.res.status, 409);
    assert.deepEqual(body(result.res), {
      ok: false, error: 'conflict', code: 'APPLICATION_CONFLICT',
      applicationId: 'app-pendente', applicationStatus: 'rollback_failed',
    });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /app-pendente/);
    assert.match(warnings[0], /rollback_failed/);
    assert.deepEqual(helpers.events.at(-1), ['release']);
  } finally {
    console.warn = originalWarn;
  }
});

test('apply libera gate quando aplicação falha e mapeia stale para 409', async () => {
  const helpers = baseHelpers({
    readJson: async () => ({ proposalIds: ['proposal-1'] }),
    applyApprovedProposals: async () => { const error = /** @type {any} */ (new Error('stale')); error.code = 'PROPOSAL_STALE'; throw error; },
  });
  const result = await call('/api/import-rules/apply', 'POST', helpers);
  assert.equal(result.res.status, 409);
  assert.deepEqual(helpers.events.at(-1), ['release']);
});

test('apply restaura todas as propostas novas quando o worker retorna stale', async () => {
  const { helpers, proposals } = statefulApplyHelpers({
    proposalCount: 2,
    applyApprovedProposals: async () => { const error = /** @type {any} */ (new Error('stale')); error.code = 'PROPOSAL_STALE'; throw error; },
  });
  helpers.readJson = async () => ({ proposalIds: proposals.map(proposal => proposal.id) });

  const result = await call('/api/import-rules/apply', 'POST', helpers);

  assert.equal(result.res.status, 409);
  assert.deepEqual(proposals.map(proposal => proposal.status), ['new', 'new']);
  assert.deepEqual(helpers.events, [
    ['decisions', ['proposal-1', 'proposal-2'], 'approved', null],
    ['restore', ['proposal-1', 'proposal-2']], ['release'],
  ]);
});

test('apply restaura propostas novas quando o worker retorna erro genérico', async () => {
  const { helpers, proposals } = statefulApplyHelpers({
    applyApprovedProposals: async () => { throw new Error('sdk unavailable'); },
  });
  helpers.readJson = async () => ({ proposalIds: ['proposal-1'] });

  const result = await call('/api/import-rules/apply', 'POST', helpers);

  assert.equal(result.res.status, 500);
  assert.equal(proposals[0].status, 'new');
  assert.deepEqual(helpers.events, [
    ['decisions', ['proposal-1'], 'approved', null], ['restore', ['proposal-1']], ['release'],
  ]);
});

test('apply mantém o estado aplicado no caminho de sucesso', async () => {
  const { helpers, proposals } = statefulApplyHelpers({
    applyApprovedProposals: async () => {
      helpers.events.push(['apply', ['proposal-1']]);
      proposals.forEach(proposal => { proposal.status = 'applied'; });
      return { id: 'application-1', status: 'completed' };
    },
  });
  helpers.readJson = async () => ({ proposalIds: ['proposal-1'] });

  const result = await call('/api/import-rules/apply', 'POST', helpers);

  assert.equal(result.res.status, 200);
  assert.equal(proposals[0].status, 'applied');
  assert.deepEqual(helpers.events, [
    ['decisions', ['proposal-1'], 'approved', null], ['apply', ['proposal-1']], ['release'],
  ]);
});

test('aplicação é consultável e rollback exige confirmação, gate e release', async () => {
  const detail = await call('/api/import-rules/applications/application-1');
  assert.equal(detail.res.status, 200);
  assert.equal('backupPath' in body(detail.res).application, false);
  assert.equal('manifestPath' in body(detail.res).application, false);
  assert.equal(body(detail.res).application.manifestAvailable, true);
  const missingConfirm = await call('/api/import-rules/applications/application-1/rollback', 'POST', baseHelpers({ readJson: async () => ({ confirm: false }) }));
  assert.equal(missingConfirm.res.status, 400);
  const helpers = baseHelpers({ readJson: async () => ({ confirm: true }) });
  const rollback = await call('/api/import-rules/applications/application-1/rollback', 'POST', helpers);
  assert.equal(rollback.res.status, 200);
  assert.deepEqual(helpers.events, [['rollback', 'application-1'], ['release']]);
});

test('rollback devolve 409 durante tick ou gate ocupado sem executar', async () => {
  const payload = { readJson: async () => ({ confirm: true }) };
  const ticking = await call('/api/import-rules/applications/application-1/rollback', 'POST', baseHelpers({ ...payload, tickInProgress: () => true }));
  assert.equal(ticking.res.status, 409);
  const locked = await call('/api/import-rules/applications/application-1/rollback', 'POST', baseHelpers({ ...payload, tryAcquireSdk: () => null }));
  assert.equal(locked.res.status, 409);
});

test('rollback libera gate quando a aplicação divergiu', async () => {
  const helpers = baseHelpers({
    readJson: async () => ({ confirm: true }),
    rollbackApplication: async () => { const error = /** @type {any} */ (new Error('diverged')); error.code = 'APPLICATION_DIVERGED'; throw error; },
  });
  const result = await call('/api/import-rules/applications/application-1/rollback', 'POST', helpers);
  assert.equal(result.res.status, 409);
  assert.deepEqual(helpers.events.at(-1), ['release']);
});

test('corpo malformado ou grande retorna 400 e método errado retorna 405', async () => {
  const bad = await call('/api/import-rules/analyze', 'POST', baseHelpers({ readJson: async () => { throw new Error('request body too large'); } }));
  assert.equal(bad.res.status, 400);
  const wrongMethod = await call('/api/import-rules/status', 'POST');
  assert.equal(wrongMethod.res.status, 405);
});

test('405 é restrito às rotas reconhecidas; segmentos extras são 404', async () => {
  const wrongMethod = await call(`${DETAILS}proposal-1`, 'POST');
  assert.equal(wrongMethod.res.status, 405);
  for (const path of ['/api/import-rules/proposals/proposal-1', '/api/import-rules/applications/application-1/extra']) {
    const unknown = await call(path, 'GET');
    assert.equal(unknown.res.status, 404, path);
  }
});

test('ID com escape inválido é rejeitado como entrada inválida', async () => {
  const result = await call('/api/import-rules/applications/%ZZ');
  assert.equal(result.res.status, 400);
});

function payeeProposal() {
  return {
    id: 'payee-1', status: 'new', kind: 'payee', origin: 'payee', confidence: 'low', version: 1,
    semanticKey: 'k'.repeat(64), dependencyHash: 'd'.repeat(64),
    ruleTemplate: { type: 'payeeSuggestion', field: 'notes', op: 'is', targetPayeeId: null, valueHash: 'v'.repeat(64) },
    predicateRef: { transactionId: 't1', field: 'notes', extractor: 'normalizedNotes', valueHash: 'v'.repeat(64) },
    evidence: [{ transactionId: 't1', role: 'positive', transactionHash: 'h'.repeat(64) }],
    metrics: { occurrences: 3 }, conflicts: [],
  };
}

test('detalhe de favorecido vazio expõe nome editável, impacto e amostras sem escrever', async () => {
  const proposal = payeeProposal();
  const helpers = baseHelpers({
    buildPayeePresentation: () => ({
      conditions: [{ field: 'payee', op: 'is', value: null, label: 'Sem favorecido' }],
      actions: [{ field: 'payee', op: 'set', label: 'Nota A' }],
      facets: { accounts: [], categories: [], payees: ['Nota A'] },
      suggestion: { payeeName: 'Nota A', existing: false, count: 3, targetPayeeId: null },
    }),
    resolveEvidenceSamples: () => ({ positive: [{ id: 't1', notes: 'NOTA-A' }], contradictory: [] }),
  });
  helpers.store.getProposal = id => id === proposal.id ? proposal : null;
  const result = await call(`${DETAILS}payee-1`, 'GET', helpers);
  assert.equal(result.res.status, 200);
  const item = detailItem(result.res);
  assert.equal(item.ok, true);
  assert.equal(item.presentation.suggestion.payeeName, 'Nota A');
  assert.equal(item.evidence.positive.length, 1);
  assert.equal(helpers.events.some(event => event[0] === 'apply'), false);
});

test('apply encaminha o nome editado e recusa nome inseguro antes de chamar a aplicação', async () => {
  /** @type {any} */ let received = null;
  const proposal = payeeProposal();
  const helpers = baseHelpers({
    applyApprovedProposals: async options => { received = options; return { id: 'application-1', status: 'completed' }; },
    readJson: async () => ({ proposalIds: [proposal.id], payeeNames: { [proposal.id]: 'Mercado da Praça' } }),
  });
  helpers.store.getProposal = id => id === proposal.id ? proposal : null;
  helpers.store.setProposalDecisions = ({ proposalIds }) => proposalIds.map(id => ({ ...proposal, id, status: 'approved' }));
  const result = await call('/api/import-rules/apply', 'POST', helpers);
  assert.equal(result.res.status, 200);
  assert.deepEqual(received?.payeeNames, { [proposal.id]: 'Mercado da Praça' });

  let applied = false;
  const invalid = baseHelpers({
    applyApprovedProposals: async () => { applied = true; },
    readJson: async () => ({ proposalIds: [proposal.id], payeeNames: { [proposal.id]: 'a\nb' } }),
  });
  invalid.store.getProposal = id => id === proposal.id ? proposal : null;
  const rejected = await call('/api/import-rules/apply', 'POST', invalid);
  assert.equal(rejected.res.status, 400);
  assert.equal(applied, false);
});

function countingSnapshotHelpers(overrides = {}) {
  const counter = { reads: 0 };
  const helpers = baseHelpers({
    readHistorySnapshot: async () => { counter.reads++; return { transactions: [] }; },
    ...overrides,
  });
  return { helpers, counter };
}

test('lotes de detalhes seguidos reaproveitam o snapshot em cache', async () => {
  // Falha enquanto cada lote da paginação relê pagantes, regras e histórico.
  const { helpers, counter } = countingSnapshotHelpers();
  await call(`${DETAILS}proposal-1`, 'GET', helpers);
  await call(`${DETAILS}proposal-1`, 'GET', helpers);
  assert.equal(counter.reads, 1);
});

test('snapshot em cache expira depois do TTL curto', async () => {
  const { helpers, counter } = countingSnapshotHelpers();
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    await call(`${DETAILS}proposal-1`, 'GET', helpers);
    clock += 60_000;
    await call(`${DETAILS}proposal-1`, 'GET', helpers);
  } finally { Date.now = realNow; }
  assert.equal(counter.reads, 2);
});

for (const { label, path, bodyOf } of /** @type {{label: string, path: string, bodyOf: object}[]} */ ([
  { label: 'analyze', path: '/api/import-rules/analyze', bodyOf: {} },
  { label: 'reject', path: '/api/import-rules/reject', bodyOf: { proposalIds: ['proposal-1'] } },
  { label: 'apply', path: '/api/import-rules/apply', bodyOf: { proposalIds: ['proposal-1'] } },
  { label: 'rollback', path: '/api/import-rules/applications/application-1/rollback', bodyOf: { confirm: true } },
])) {
  test(`${label} invalida o snapshot em cache dos detalhes`, async () => {
    const { helpers, counter } = countingSnapshotHelpers({ readJson: async () => bodyOf });
    helpers.store.getProposal = id => ({
      id, status: 'new', kind: 'pre', confidence: 'high', version: 1, semanticKey: 'k',
      dependencyHash: 'h', ruleTemplate: { conditions: [] }, predicateRef: { transactionId: 't' },
      evidence: [], metrics: {}, conflicts: [],
    });
    await call(`${DETAILS}proposal-1`, 'GET', helpers);
    const mutation = await call(path, 'POST', helpers);
    assert.equal(mutation.res.status < 400 || mutation.res.status === 202, true, label);
    await call(`${DETAILS}proposal-1`, 'GET', helpers);
    assert.equal(counter.reads, 2, label);
  });
}

test('falha ao ler o snapshot não deixa cache velho para o próximo lote', async () => {
  let attempts = 0;
  const helpers = baseHelpers({
    readHistorySnapshot: async () => { attempts++; if (attempts === 1) throw new Error('falhou'); return { transactions: [] }; },
  });
  assert.equal((await call(`${DETAILS}proposal-1`, 'GET', helpers)).res.status, 500);
  assert.equal((await call(`${DETAILS}proposal-1`, 'GET', helpers)).res.status, 200);
  assert.equal(attempts, 2);
});

const QUEUE = '/api/import-rules/proposals/queue';
const SAMPLES = '/api/import-rules/proposals/';

function queueFixture(count = 1) {
  const fixture = statefulApplyHelpers({ proposalCount: count });
  fixture.helpers.store.readProposalForReview = fixture.helpers.store.getProposal;
  fixture.helpers.store.readProposalQueue = () => ({
    proposals: fixture.proposals.map(row => ({ ...row, hasSamples: row.evidence.length > 0 })),
    status: { proposalCounts: { new: count } },
    managedRules: [],
  });
  return fixture;
}

test('fila completa projeta fora do gate, mantém baixa e pula materialização inválida', async () => {
  const { helpers, proposals } = queueFixture(304);
  proposals.forEach((row, i) => { row.confidence = ['high', 'medium', 'low'][Math.floor(i / 102)]; });
  proposals[0].evidence.push({ transactionId: 'tx-1', role: 'positive', transactionHash: 'hash' });
  helpers.materializeProposalRule = (_snapshot, row) => {
    assert.deepEqual(helpers.events.at(-1), ['release']);
    return row.id === proposals[1].id ? null : { conditions: [] };
  };
  helpers.resolveEvidenceSamples = () => { throw new Error('queue reads samples'); };
  helpers.store.getProposal = () => { throw new Error('queue reads individual proposal'); };
  const { res } = await call(QUEUE, 'GET', helpers);
  assert.equal(res.status, 200);
  const result = body(res);
  assert.ok(result.snapshotRevision);
  assert.equal(result.status.proposalCounts.new, 304);
  assert.deepEqual(result.skippedIds, [proposals[1].id]);
  assert.deepEqual(result.proposals.map(row => row.id), proposals.filter(row => row !== proposals[1]).map(row => row.id));
  assert.equal(result.proposals.at(-1).confidence, 'low');
  assert.equal(result.proposals[0].hasSamples, true);
  assert.equal(result.proposals[1].hasSamples, false);
  assert.ok(result.proposals.every(row => !('evidence' in row) && !('predicateRef' in row) && !('rule' in row)));
});

test('fila falha integralmente se a projeção falhar depois do primeiro cartão', async () => {
  const { helpers } = queueFixture(2);
  let projected = 0;
  helpers.buildRulePresentation = () => {
    if (++projected === 2) throw new Error('sensitive');
    return /** @type {any} */ ({});
  };
  const { res } = await call(QUEUE, 'GET', helpers);
  assert.equal(projected, 2);
  assert.equal(res.status, 500);
  assert.deepEqual(body(res), { ok: false, error: 'internal_error' });
});

test('rotas de fila e amostras exigem sessão e devolvem 409 com o SDK ocupado', async () => {
  for (const path of [QUEUE, SAMPLES + 'proposal-1/samples?version=1']) {
    const { helpers } = queueFixture();
    assert.equal((await call(path, 'GET', { ...helpers, authed: () => false })).res.status, 401);
    assert.equal((await call(path, 'POST', helpers)).res.status, 405);
    const { res } = await call(path, 'GET', { ...helpers, tryAcquireSdk: () => null });
    assert.equal(res.status, 409);
    assert.equal(body(res).error, 'sdk_busy');
  }
});

test('amostras validam id, versão e estado antes de publicar evidência', async () => {
  const { helpers, proposals } = queueFixture();
  const path = SAMPLES + 'proposal-1/samples';
  for (const invalid of [SAMPLES + '%2F/samples?version=1', path, path + '?version=0', path + '?version=1&version=2',
    path + '?version=9007199254740992', path + '?version=1&extra=1']) {
    assert.equal((await call(invalid, 'GET', helpers)).res.status, 400, invalid);
  }
  const absent = await call(SAMPLES + 'missing/samples?version=1', 'GET', helpers);
  assert.equal(absent.res.status, 404);
  assert.equal(body(absent.res).error, 'not_found');
  const outdated = await call(path + '?version=2', 'GET', helpers);
  assert.equal(outdated.res.status, 409);
  assert.equal(body(outdated.res).error, 'proposal_stale');
  proposals[0].status = 'approved';
  const decided = await call(path + '?version=1', 'GET', helpers);
  assert.equal(decided.res.status, 409);
  assert.equal(body(decided.res).error, 'proposal_stale');
});

test('amostras validam hashes, limitam cada grupo e usam a revisão após expiração', async t => {
  const { SNAPSHOT_TTL_MS } = require('../daemon/import-rules-snapshot-cache.js');
  const { resolveEvidenceSamples, transactionHash } = require('../actual/import-rules/snapshot.js');
  t.mock.method(Date, 'now', () => now);
  let now = 100_000;
  const { helpers, proposals } = queueFixture();
  const path = SAMPLES + 'proposal-1/samples?version=1';
  const rows = Array.from({ length: 6 }, (_, i) => ({ id: `tx-${i}`, eligible: i !== 5, notes: 'original' }));
  for (const role of ['positive', 'contradictory']) {
    proposals[0].evidence.push(...rows.map((row, i) => ({
      transactionId: row.id, role, transactionHash: i === 0 ? '0'.repeat(64) : transactionHash(row),
    })));
  }
  let transactions = rows;
  helpers.readHistorySnapshot = async () => ({ transactions });
  helpers.resolveEvidenceSamples = resolveEvidenceSamples;
  const queue = body((await call(QUEUE, 'GET', helpers)).res);
  const first = body((await call(path, 'GET', helpers)).res);
  assert.equal(first.id, proposals[0].id);
  assert.equal(first.version, 1);
  assert.equal(first.snapshotRevision, queue.snapshotRevision);
  for (const group of [first.evidence.positive, first.evidence.contradictory]) {
    assert.deepEqual(group.map(row => row.id), ['tx-1', 'tx-2', 'tx-3']);
  }

  now += SNAPSHOT_TTL_MS + 1;
  transactions = rows.map(row => ({ ...row, notes: 'changed' }));
  const next = body((await call(path, 'GET', helpers)).res);
  assert.equal(next.ok, true);
  assert.notEqual(next.snapshotRevision, first.snapshotRevision);
  assert.deepEqual(next.evidence, { positive: [], contradictory: [] });
});

test('resumos da loja preservam projeções, facetas e rótulos de todos os detalhes da fixture', async t => {
  const { mkdtempSync, rmdirSync, unlinkSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { createProposalStore, materializeProposalRule } = require('../actual/import-rules');
  const { ON_BUDGET, CATEGORY_EMPTY, semanticHash } = require('../actual/import-rules/domain.js');
  const { evaluateConsolidations } = require('../actual/import-rules/evaluate.js');
  const { transactionHash, resolveEvidenceSamples } = require('../actual/import-rules/snapshot.js');
  const dir = mkdtempSync(join(tmpdir(), 'import-rules-queue-'));
  const dbPath = join(dir, 'rules.sqlite');
  const store = createProposalStore({ dbPath });
  t.after(() => { store.close(); unlinkSync(dbPath); rmdirSync(dir); });

  const ruleFor = payeeId => ({
    stage: null, conditionsOp: 'and', conditions: [ON_BUDGET, CATEGORY_EMPTY, { field: 'payee', op: 'is', value: payeeId }],
    actions: [{ field: 'category', op: 'set', value: 'c1' }],
  });
  const rows = [
    { id: 't-pre', imported_payee: 'LOJA MODELO', payee_id: 'p1', account_name: 'Conta A' },
    { id: 't-regular', payee_id: 'p1', category_id: 'c1', account_name: 'Conta B' },
    { id: 't-payee', imported_payee: 'LOJA EXEMPLO', payee_id: null, account_name: 'Conta B' },
  ].map(row => ({ ...row, eligible: true, offbudget: 0 }));
  const snapshot = {
    transactions: rows,
    rules: [{ id: 'rule-1', ...ruleFor('p2') }, { id: 'rule-2', ...ruleFor('p3') }],
    payees: [{ id: 'p1', name: 'Loja Modelo' }, { id: 'p2', name: 'Loja A' }, { id: 'p3', name: 'Loja B' }],
    categories: [{ id: 'c1', name: 'Compras' }],
    schedules: [{ id: 's1', name: 'Assinatura' }],
  };
  const evidenceFor = row => [{ transactionId: row.id, role: 'positive', transactionHash: transactionHash(row) }];
  const pre = {
    kind: 'pre', confidence: 'high',
    rule: {
      stage: 'pre', conditionsOp: 'and', conditions: [ON_BUDGET, { field: 'imported_payee', op: 'is', value: 'LOJA MODELO' }],
      actions: [{ field: 'payee', op: 'set', value: 'p1' }],
    },
    predicateRef: { transactionId: 't-pre', field: 'imported_payee', extractor: 'exact', valueHash: semanticHash('LOJA MODELO') },
    evidence: evidenceFor(rows[0]),
  };
  const payeeHash = semanticHash('loja exemplo');
  const consolidations = evaluateConsolidations(snapshot);
  assert.equal(consolidations.length, 1);
  store.enqueueAnalysis({ source: 'test', force: true });
  const run = store.beginRun(store.claimAnalysisJob(), semanticHash('queue'), rows.length);
  store.mergeCandidates(run.id, [
    pre,
    { kind: 'regular', confidence: 'medium', rule: ruleFor('p1'), evidence: evidenceFor(rows[1]),
      conflicts: [{ code: 'schedule', entityId: 's1', relatedEntityId: 'c1', blocking: false, dependencyHash: semanticHash('s1') },
        { code: 'extends', entityId: 'rule-1', blocking: false, dependencyHash: semanticHash('rule-1') }] },
    { kind: 'payee', origin: 'payee', confidence: 'low',
      ruleTemplate: { type: 'payeeSuggestion', field: 'imported_payee', op: 'is', targetPayeeId: null, valueHash: payeeHash },
      predicateRef: { transactionId: 't-payee', field: 'imported_payee', extractor: 'exact', valueHash: payeeHash },
      evidence: evidenceFor(rows[2]) },
    ...consolidations,
  ]);
  const helpers = baseHelpers({
    getStore: () => store, readHistorySnapshot: async () => snapshot, materializeProposalRule, resolveEvidenceSamples,
    ...require('../actual/import-rules/presentation.js'),
  });
  const queue = body((await call(QUEUE, 'GET', helpers)).res);
  assert.deepEqual(queue.status.proposalCountsByConfidence.new, { high: 2, medium: 1, low: 1 });
  assert.deepEqual(queue.skippedIds, []);
  const ids = store.listProposals({ status: 'new' }).map(item => item.id);
  const { details } = body((await call(DETAILS + ids.join(','), 'GET', helpers)).res);
  assert.equal(queue.proposals.length, details.length);
  for (const detail of details) {
    assert.equal(detail.ok, true, detail.id);
    const summary = queue.proposals.find(item => item.id === detail.id);
    assert.deepEqual(summary.presentation, detail.presentation);
    assert.deepEqual(summary.conflictLabels, detail.conflictLabels);
    assert.equal(summary.hasSamples, detail.evidence.positive.length > 0);
    const result = body((await call(SAMPLES + detail.id + '/samples?version=' + summary.version, 'GET', helpers)).res);
    assert.deepEqual(result.evidence, detail.evidence);
    assert.equal(result.snapshotRevision, queue.snapshotRevision);
  }

  const preId = queue.proposals.find(item => item.kind === 'pre').id;
  const changed = { ...helpers, readHistorySnapshot: async () => ({
    ...snapshot, transactions: [{ ...rows[0], amount: 42 }, ...rows.slice(1)],
  }) };
  const stale = await call(SAMPLES + preId + '/samples?version=1', 'GET', changed);
  assert.equal(stale.res.status, 409);
  assert.equal(body(stale.res).error, 'proposal_stale');
  const next = body((await call(QUEUE, 'GET', changed)).res);
  assert.deepEqual(next.skippedIds, [preId]);
  assert.equal(next.status.proposalCounts.new, 4);
});

function persistedPreQueue(t, count) {
  const { mkdtempSync, rmdirSync, unlinkSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { createProposalStore, materializeProposalRule } = require('../actual/import-rules');
  const { ON_BUDGET, semanticHash } = require('../actual/import-rules/domain.js');
  const { transactionHash } = require('../actual/import-rules/snapshot.js');
  const dir = mkdtempSync(join(tmpdir(), 'import-rules-queue-'));
  const dbPath = join(dir, 'rules.sqlite');
  const store = createProposalStore({ dbPath });
  t.after(() => { store.close(); unlinkSync(dbPath); rmdirSync(dir); });
  const rows = Array.from({ length: count }, (_, i) => ({
    id: `tx-${i}`, imported_payee: `LOJA MODELO ${i}`, payee_id: 'p1',
    account_name: 'Conta A', eligible: true, offbudget: 0,
  }));
  const candidates = rows.map(row => ({
    kind: 'pre', confidence: 'high',
    rule: {
      stage: 'pre', conditionsOp: 'and',
      conditions: [ON_BUDGET, { field: 'imported_payee', op: 'is', value: row.imported_payee }],
      actions: [{ field: 'payee', op: 'set', value: 'p1' }],
    },
    predicateRef: { transactionId: row.id, field: 'imported_payee', extractor: 'exact', valueHash: semanticHash(row.imported_payee) },
    evidence: [{ transactionId: row.id, role: 'positive', transactionHash: transactionHash(row) }],
  }));
  const snapshot = { transactions: rows, payees: [{ id: 'p1', name: 'Loja Modelo' }] };
  const helpers = baseHelpers({
    getStore: () => store,
    readHistorySnapshot: async () => snapshot,
    materializeProposalRule,
    ...require('../actual/import-rules/presentation.js'),
    ...require('../daemon/sdk-gate.js'),
  });
  function write(job) {
    const run = store.beginRun(job, semanticHash('queue'), rows.length);
    const result = store.mergeCandidates(run.id, candidates);
    store.completeRun(run.id, { status: 'completed' });
    return result;
  }
  return { store, helpers, snapshot, write };
}

test('fila relê snapshot ainda no TTL quando o worker grava uma proposta com âncora nova', async t => {
  const { runPendingAnalysisJob } = require('../daemon/import-rules-worker.js');
  const { store, helpers, snapshot, write } = persistedPreQueue(t, 1);
  t.mock.method(Date, 'now', () => 100_000);
  let read = { ...snapshot, transactions: [] };
  helpers.readHistorySnapshot = async () => read;
  const before = body((await call(QUEUE, 'GET', helpers)).res);
  assert.ok(before.snapshotRevision);
  assert.deepEqual(before.proposals, []);
  read = snapshot;
  store.enqueueAnalysis({ source: 'daily' });
  const result = await runPendingAnalysisJob({
    store, loadApi: async () => ({}), pruneBackups: () => ({ files: 0 }),
    runAnalysis: async ({ job }) => ({ status: 'completed', ...write(job) }),
  });
  assert.deepEqual(result, { handled: true, status: 'completed' });
  const { res } = await call(QUEUE, 'GET', helpers);
  assert.equal(res.status, 200);
  const after = body(res);
  assert.deepEqual(after.skippedIds, []);
  assert.equal(after.proposals.length, 1);
  assert.deepEqual(after.proposals[0].presentation.facets.accounts, ['Conta A']);
  assert.notEqual(after.snapshotRevision, before.snapshotRevision);
});

test('fila devolve todas as 2.000 propostas do SQLite com projeção real', async t => {
  const { store, helpers, write } = persistedPreQueue(t, 2_000);
  store.enqueueAnalysis({ source: 'daily' });
  assert.equal(write(store.claimAnalysisJob()).proposalsNew, 2_000);
  const expected = store.readProposalQueue().proposals.map(row => row.id);

  const start = performance.now();
  const { res } = await call(QUEUE, 'GET', helpers);
  const elapsed = performance.now() - start;
  const bytes = Buffer.byteLength(res.body, 'utf8');
  t.diagnostic(`2.000 propostas: ${elapsed.toFixed(1)} ms, ${bytes} bytes UTF-8 (limites 2.000 ms e 2 MiB)`);
  assert.equal(res.status, 200);
  const queue = body(res);
  assert.deepEqual(queue.skippedIds, []);
  assert.equal(queue.status.proposalCounts.new, 2_000);
  assert.deepEqual(queue.proposals.map(row => row.id), expected);
  assert.ok(queue.proposals.every(row => row.hasSamples && row.presentation.facets.accounts[0] === 'Conta A'));
  assert.ok(elapsed < 2_000);
  assert.ok(bytes < 2 * 1024 * 1024);
});

test('desfazer aplicação cujos arquivos expiraram responde 409 com mensagem clara', async () => {
  // Falha se a rota devolver 500 ou um conflito sem explicação depois da retenção.
  const helpers = baseHelpers();
  helpers.store.getApplication = id => ({ id, status: 'completed', proposalIds: [], manifestPath: null });
  helpers.store.listApplications = () => [helpers.store.getApplication('app-1'), { id: 'app-2', status: 'failed', proposalIds: [], manifestPath: null }];

  const listed = await call('/api/import-rules/applications', 'GET', helpers);
  assert.deepEqual(body(listed.res).applications.map(item => [item.rollbackable, item.rollbackExpired]), [[false, true], [false, false]]);

  helpers.readJson = async () => ({ confirm: true });
  const { res } = await call('/api/import-rules/applications/app-1/rollback', 'POST', helpers);
  assert.equal(res.status, 409);
  assert.equal(body(res).code, 'ROLLBACK_EXPIRED');
  assert.match(body(res).message, /30 dias/);
  assert.equal(helpers.events.some(event => event[0] === 'rollback'), false);
});
