'use strict';
// @ts-check

// Narrow HTTP boundary for the supervised rule-discovery subsystem. The browser
// supplies only opaque IDs; all rule shapes, evidence and mutations are loaded
// and revalidated server-side.

const { readCachedSnapshot, readLastValidSnapshot, invalidateSnapshotCache, snapshotRevision } = require('./import-rules-snapshot-cache.js');

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const QUEUE_PATH = '/api/import-rules/proposals/queue';
const SAMPLES_PATH = /^\/api\/import-rules\/proposals\/([^/]+)\/samples$/;
const MAX_BATCH = 100;
const MAX_LIMIT = 100;
const MAX_OFFSET = 10_000;
const PROPOSAL_STATUSES = new Set(['new', 'approved', 'applied', 'rejected', 'conflict', 'obsolete']);
const PROPOSAL_KINDS = new Set(['pre', 'regular', 'payee']);
const CONFIDENCES = new Set(['low', 'medium', 'high']);
const PAYEE_NAME_RE = /^[^<>@]{2,60}$/u;

/** @type {ReturnType<import('../actual/import-rules/store.js').createProposalStore> | null} */
let sharedStore = null;

function defaultStore() {
  if (!sharedStore) sharedStore = require('../actual/import-rules').createProposalStore();
  return sharedStore;
}

function defaultHelpers() {
  const rules = require('../actual/import-rules');
  return {
    getStore: defaultStore,
    enqueueManualAnalysis: () => require('./import-rules-worker.js').enqueueManualAnalysis(),
    tickInProgress: () => require('./daemon.js')._tickInProgress(),
    tryAcquireSdk: require('./sdk-gate.js').tryAcquireSdk,
    sdk: require('../actual'),
    readHistorySnapshot: require('../actual/import-rules/snapshot.js').readHistorySnapshot,
    materializeProposalRule: rules.materializeProposalRule,
    resolveEvidenceSamples: require('../actual/import-rules/snapshot.js').resolveEvidenceSamples,
    buildRulePresentation: require('../actual/import-rules/presentation.js').buildRulePresentation,
    buildDriftPresentation: require('../actual/import-rules/presentation.js').buildDriftPresentation,
    buildConsolidationPresentation: require('../actual/import-rules/presentation.js').buildConsolidationPresentation,
    buildExtendsPresentation: require('../actual/import-rules/presentation.js').buildExtendsPresentation,
    buildConflictLabels: require('../actual/import-rules/presentation.js').buildConflictLabels,
    buildPayeePresentation: require('../actual/import-rules/presentation.js').buildPayeePresentation,
    applyApprovedProposals: rules.applyApprovedProposals,
    rollbackApplication: rules.rollbackApplication,
    readManifest: require('../actual/import-rules/backup.js').readManifest,
  };
}

function apiError(code, error, details) {
  const result = /** @type {Error & {code?: string, details?: unknown}} */ (new Error(error));
  result.code = code;
  if (details !== undefined) result.details = details;
  return result;
}

function sendError(helpers, res, status, error, details) {
  const body = { ok: false, error };
  if (details !== undefined) body.details = details;
  helpers.json(res, status, body);
}

function parseId(value, field) {
  if (typeof value !== 'string' || !ID_RE.test(value)) throw apiError('INVALID_INPUT', `${field} inválido`);
  return value;
}

function parsePathId(value, field) {
  try {
    return parseId(decodeURIComponent(value), field);
  } catch (error) {
    if (error?.code === 'INVALID_INPUT') throw error;
    throw apiError('INVALID_INPUT', `${field} inválido`);
  }
}

function parseIdArray(value, field) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_BATCH) {
    throw apiError('INVALID_INPUT', `${field} deve conter entre 1 e ${MAX_BATCH} IDs`);
  }
  const ids = value.map(item => parseId(item, field));
  if (new Set(ids).size !== ids.length) throw apiError('INVALID_INPUT', `${field} deve conter IDs únicos`);
  return ids;
}

function parseBodyObject(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw apiError('INVALID_INPUT', 'JSON deve ser um objeto');
  return value;
}

async function readBody(helpers, req, res) {
  try {
    const readJson = helpers.readJsonStrict || helpers.readJson;
    return parseBodyObject(await readJson(req));
  } catch (error) {
    if (error?.code === 'INVALID_INPUT') throw error;
    sendError(helpers, res, 400, 'invalid_request');
    return null;
  }
}

function querySingle(url, name) {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) throw apiError('INVALID_INPUT', `Parâmetro repetido: ${name}`);
  return values[0] ?? null;
}

function parseListOptions(url) {
  const allowed = new Set(['status', 'kind', 'confidence', 'limit', 'offset']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) throw apiError('INVALID_INPUT', `Parâmetro desconhecido: ${key}`);
  }
  const enumParam = (name, values) => {
    const value = querySingle(url, name);
    if (value === null) return undefined;
    if (!values.has(value)) throw apiError('INVALID_INPUT', `${name} inválido`);
    return value;
  };
  const integerParam = (name, fallback, min, max) => {
    const raw = querySingle(url, name);
    if (raw === null) return fallback;
    if (!/^\d+$/.test(raw)) throw apiError('INVALID_INPUT', `${name} inválido`);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw apiError('INVALID_INPUT', `${name} fora do limite`);
    return value;
  };
  return {
    status: enumParam('status', PROPOSAL_STATUSES),
    kind: enumParam('kind', PROPOSAL_KINDS),
    confidence: enumParam('confidence', CONFIDENCES),
    limit: integerParam('limit', 50, 1, MAX_LIMIT),
    offset: integerParam('offset', 0, 0, MAX_OFFSET),
  };
}

function parseApplicationListOptions(url) {
  const allowed = new Set(['limit', 'offset']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) throw apiError('INVALID_INPUT', `Parâmetro desconhecido: ${key}`);
  }
  const integerParam = (name, fallback, min, max) => {
    const raw = querySingle(url, name);
    if (raw === null) return fallback;
    if (!/^\d+$/.test(raw)) throw apiError('INVALID_INPUT', `${name} inválido`);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw apiError('INVALID_INPUT', `${name} fora do limite`);
    return value;
  };
  return {
    limit: integerParam('limit', 50, 1, MAX_LIMIT),
    offset: integerParam('offset', 0, 0, MAX_OFFSET),
  };
}

function publicProposal(proposal) {
  return {
    id: proposal.id,
    semanticKey: proposal.semanticKey,
    version: proposal.version,
    kind: proposal.kind,
    origin: proposal.origin,
    status: proposal.status,
    confidence: proposal.confidence,
    metrics: proposal.metrics,
    conflicts: proposal.conflicts,
    firstSeenAt: proposal.firstSeenAt,
    lastSeenAt: proposal.lastSeenAt,
    decidedAt: proposal.decidedAt,
    decisionReason: proposal.decisionReason,
  };
}

function detailedProposal(proposal) {
  return {
    ...publicProposal(proposal),
    dependencyHash: proposal.dependencyHash,
    analysisId: proposal.analysisId,
  };
}

function publicError(error) {
  if (!error) return null;
  const code = /^([A-Z][A-Z0-9_]{1,63})(?:\b|:|\s)/.exec(String(error))?.[1];
  return code
    ? { code, message: `Falha operacional (${code}).` }
    : { code: 'operation_failed', message: 'Falha operacional.' };
}

function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id, source: job.source, force: job.force, status: job.status,
    createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
    rerunRequested: job.rerunRequested, error: publicError(job.error),
  };
}

function publicRun(run) {
  if (!run) return null;
  return {
    id: run.id, jobId: run.jobId, source: run.source, force: run.force, status: run.status,
    snapshotHash: run.snapshotHash, transactionCount: run.transactionCount,
    startedAt: run.startedAt, completedAt: run.completedAt, error: publicError(run.error),
  };
}

function publicStatus(status) {
  return {
    job: publicJob(status.job),
    lastRun: publicRun(status.lastRun),
    lastSuccessfulRun: publicRun(status.lastSuccessfulRun),
    proposalCounts: status.proposalCounts,
    proposalCountsByConfidence: status.proposalCountsByConfidence,
  };
}

// Uma leitura por aplicação: a reversibilidade e a contagem usam o mesmo manifesto.
function readApplicationManifest(application, readManifest) {
  if (!application.manifestPath) return null;
  try {
    return readManifest(application.manifestPath);
  } catch {
    return null;
  }
}

// What an application did to the rules, so the history names what changed
// instead of listing proposal IDs: rules created by kind, edited and deleted —
// from the apply manifest, which records every write. Without it, from the
// proposals.
function ruleCounts(application, store, manifest) {
  const counts = { pre: 0, regular: 0, payee: 0, updated: 0, removed: 0, payeesCreated: 0, transactionsFilled: 0 };
  if (manifest?.kind === 'apply' && Array.isArray(manifest.operations)) {
    for (const operation of manifest.operations) {
      if (operation?.state !== 'applied') continue;
      if (operation.type === 'createRule') counts[operation.intendedKind === 'pre' ? 'pre' : 'regular']++;
      if (operation.type === 'updateRule') counts.updated++;
      if (operation.type === 'deleteRule') counts.removed++;
      if (operation.type === 'createPayee') counts.payeesCreated++;
      if (operation.type === 'updateTransaction') counts.transactionsFilled++;
    }
    return counts;
  }
  for (const proposalId of application.proposalIds || []) {
    const proposal = store.getProposal(proposalId);
    if (proposal?.origin === 'consolidation') {
      counts.removed += proposal.ruleTemplate?.removedRuleIds?.length || 0;
      if (proposal.ruleTemplate?.afterHash) counts.updated++;
    } else if (proposal?.kind === 'payee') {
      counts.payee++;
      counts.transactionsFilled += proposal.potentialImpactMatches || 0;
    } else if (proposal?.kind in counts) {
      counts[proposal.kind]++;
    }
  }
  return counts;
}

// A completed APPLY can be undone; a rollback_failed APPLY that stopped in
// `rolling_back` can be re-verified and settled by the same button, so a false
// postcheck does not block every later application. A rollback record is also
// "completed", but its manifest describes the undo itself and is not undoable.
function isRollbackable(application, manifest) {
  if (!application.manifestPath) return false;
  if (application.status === 'completed') return manifest?.kind === 'apply';
  return application.status === 'rollback_failed'
    && manifest?.state === 'rolling_back';
}

// A completed application only loses its manifest when backup retention removed it.
function isRollbackExpired(application) {
  return application?.status === 'completed' && !application.manifestPath;
}

async function handleRollback(helpers, req, res, store, rawId) {
  const body = await readBody(helpers, req, res);
  if (!body) return;
  if (Object.keys(body).length !== 1 || body.confirm !== true) throw apiError('INVALID_INPUT', 'confirm:true é obrigatório');
  const applicationId = parsePathId(rawId, 'applicationId');
  await withMutationGate(helpers, res, async () => {
    if (isRollbackExpired(store.getApplication(applicationId))) {
      helpers.json(res, 409, {
        ok: false, error: 'conflict', code: 'ROLLBACK_EXPIRED',
        message: 'Não dá mais para reverter: o backup é guardado por 30 dias.',
      });
      return;
    }
    const application = await helpers.rollbackApplication({ applicationId, store, sdk: helpers.sdk });
    helpers.json(res, 200, { ok: true, application: publicApplication(application, store, helpers.readManifest) });
  });
}

function publicApplication(application, store, readManifest) {
  const manifest = readApplicationManifest(application, readManifest);
  return {
    id: application.id,
    status: application.status,
    rollbackable: isRollbackable(application, manifest),
    rollbackExpired: isRollbackExpired(application),
    proposalIds: application.proposalIds,
    ruleCounts: ruleCounts(application, store, manifest),
    backupSha256: application.backupSha256,
    startedAt: application.startedAt,
    completedAt: application.completedAt,
    error: publicError(application.error),
    manifestAvailable: Boolean(application.manifestPath),
  };
}

function isConflict(error) {
  return new Set([
    'PROPOSAL_STALE', 'PROPOSAL_NOT_FOUND', 'PROPOSAL_NOT_APPLICABLE',
    'APPLICATION_DIVERGED', 'APPLICATION_NOT_ROLLBACKABLE',
    'ENTITY_INVENTORY_CHANGED', 'APPLICATION_CONFLICT',
  ]).has(error?.code);
}

function requireApplicableProposals(store, proposalIds) {
  const proposals = proposalIds.map(id => store.getProposal(id));
  if (proposals.some(proposal => !proposal)) throw apiError('PROPOSAL_NOT_FOUND', 'Proposta não encontrada');
  if (proposals.some(proposal => !['new', 'approved'].includes(proposal.status))) {
    throw apiError('PROPOSAL_STALE', 'Uma ou mais propostas não estão mais disponíveis para aplicação');
  }
  return proposals;
}

async function withWriteGate(helpers, res, operation) {
  if (helpers.tickInProgress()) {
    sendError(helpers, res, 409, 'tick_in_progress');
    return;
  }
  const release = helpers.tryAcquireSdk();
  if (!release) {
    sendError(helpers, res, 409, 'sdk_busy');
    return;
  }
  try {
    return await operation();
  } finally {
    release();
  }
}

/** Gate de escrita que descarta o snapshot em cache, tenha a operação dado certo ou não. */
async function withMutationGate(helpers, res, operation) {
  try {
    await withWriteGate(helpers, res, operation);
  } finally {
    invalidateSnapshotCache();
  }
}

function sendDetails(helpers, res, store, snapshot, ids) {
  helpers.json(res, 200, { ok: true, details: ids.map(id => proposalDetail(helpers, store, snapshot, id)) });
}

/**
 * Detalhes só leem, mas o SDK e o banco não toleram leitura concorrente com o
 * tick ou outro dono do SDK (init, download, shutdown, limpeza do cache). Com o
 * gate livre lê um snapshot novo; ocupado, serve o último lido com o gate livre
 * e, sem ele, recusa com o mesmo 409 das escritas.
 */
async function handleDetails(helpers, res, store, ids) {
  const busyError = helpers.tickInProgress() ? 'tick_in_progress' : null;
  const release = busyError ? null : helpers.tryAcquireSdk();
  if (!release) {
    const stale = readLastValidSnapshot(helpers.readHistorySnapshot);
    if (!stale) { sendError(helpers, res, 409, busyError || 'sdk_busy'); return; }
    sendDetails(helpers, res, store, stale, ids);
    return;
  }
  try {
    const api = await helpers.sdk.loadActualAPI();
    const snapshot = await readCachedSnapshot(helpers.readHistorySnapshot, { api });
    sendDetails(helpers, res, store, snapshot, ids);
  } finally {
    release();
  }
}

function parseDetailIds(url) {
  for (const key of url.searchParams.keys()) {
    if (key !== 'ids') throw apiError('INVALID_INPUT', `Parâmetro desconhecido: ${key}`);
  }
  const raw = querySingle(url, 'ids');
  return parseIdArray(raw === null ? [] : raw.split(','), 'ids');
}

function supportsSamples(proposal) {
  return proposal.origin !== 'drift' && proposal.origin !== 'consolidation';
}

function proposalEvidence(helpers, snapshot, proposal) {
  return supportsSamples(proposal) ? helpers.resolveEvidenceSamples(snapshot, proposal.evidence)
    : { positive: [], contradictory: [] };
}

function projectProposal(helpers, snapshot, proposal, findManaged) {
  const conflictLabels = helpers.buildConflictLabels(snapshot, proposal.conflicts);
  let rule = null;
  let presentation;
  if (proposal.origin === 'payee') {
    presentation = helpers.buildPayeePresentation(snapshot, proposal);
  } else if (proposal.origin === 'drift') {
    const managed = findManaged(proposal.ruleTemplate?.actualRuleId);
    presentation = helpers.buildDriftPresentation(proposal, snapshot, managed);
  } else if (proposal.origin === 'consolidation') {
    presentation = helpers.buildConsolidationPresentation(snapshot, proposal);
  } else {
    rule = helpers.materializeProposalRule(snapshot, proposal);
    if (!rule) return null;
    presentation = helpers.buildRulePresentation(snapshot, rule);
    const joins = (proposal.conflicts || []).some(item => item?.code === 'extends')
      ? helpers.buildExtendsPresentation(snapshot, rule, proposal.conflicts) : null;
    if (joins) presentation = { ...presentation, extends: joins };
  }
  return presentation ? { rule, presentation, conflictLabels } : null;
}

// One stale proposal is reported per item so it never hides the rest.
function proposalDetail(helpers, store, snapshot, id) {
  const proposal = store.getProposal(id);
  if (!proposal) return { id, ok: false, error: 'not_found' };
  const result = projectProposal(helpers, snapshot, proposal,
    actualRuleId => store.listManagedRules().find(rule => rule.actualRuleId === actualRuleId) || null);
  if (!result) return { id, ok: false, error: 'proposal_stale' };
  return {
    id, ok: true, proposal: detailedProposal(proposal), ...result,
    evidence: proposalEvidence(helpers, snapshot, proposal),
  };
}

function captureProposalRead(helpers, res, readStore) {
  return withWriteGate(helpers, res, async () => {
    const api = await helpers.sdk.loadActualAPI();
    const snapshot = await readCachedSnapshot(helpers.readHistorySnapshot, { api });
    return { snapshot, revision: snapshotRevision(snapshot), data: readStore() };
  });
}

// A fila devolve todas as propostas novas, sem paginação. O volume de
// referência é 2.000 propostas, com orçamento de 2 s e 2 MiB na fixture da rota.
async function handleQueue(helpers, res, store) {
  const captured = await captureProposalRead(helpers, res, () => store.readProposalQueue());
  if (!captured) return;
  const { snapshot, revision, data } = captured;
  const managed = new Map(data.managedRules.map(rule => [rule.actualRuleId, rule]));
  const proposals = [];
  const skippedIds = [];
  for (const proposal of data.proposals) {
    const result = projectProposal(helpers, snapshot, proposal, id => managed.get(id) || null);
    if (!result) {
      skippedIds.push(proposal.id);
      continue;
    }
    proposals.push({
      ...publicProposal(proposal), presentation: result.presentation, conflictLabels: result.conflictLabels,
      hasSamples: supportsSamples(proposal) && proposal.hasSamples,
    });
  }
  helpers.json(res, 200, { ok: true, snapshotRevision: revision, status: publicStatus(data.status), proposals, skippedIds });
}

function parseSampleVersion(url) {
  for (const key of url.searchParams.keys()) {
    if (key !== 'version') throw apiError('INVALID_INPUT', `Parâmetro desconhecido: ${key}`);
  }
  const raw = querySingle(url, 'version');
  const version = Number(raw);
  if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(version) || version < 1) {
    throw apiError('INVALID_INPUT', 'version inválida');
  }
  return version;
}

function canReviewSamples(helpers, snapshot, proposal, version) {
  if (proposal.version !== version || proposal.status !== 'new') return false;
  switch (proposal.origin) {
    case 'drift': return true;
    case 'consolidation': return Boolean(helpers.buildConsolidationPresentation(snapshot, proposal));
    case 'payee': return Boolean(helpers.buildPayeePresentation(snapshot, proposal));
    default: return Boolean(helpers.materializeProposalRule(snapshot, proposal));
  }
}

async function handleSamples(helpers, res, store, id, version) {
  const captured = await captureProposalRead(helpers, res, () => store.readProposalForReview(id));
  if (!captured) return;
  const { snapshot, revision, data: proposal } = captured;
  if (!proposal) {
    sendError(helpers, res, 404, 'not_found');
    return;
  }
  if (!canReviewSamples(helpers, snapshot, proposal, version)) {
    sendError(helpers, res, 409, 'proposal_stale');
    return;
  }
  helpers.json(res, 200, { ok: true, id, version, snapshotRevision: revision, evidence: proposalEvidence(helpers, snapshot, proposal) });
}

function hasControlCharacter(value) {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function parsePayeeNames(value) {
  if (value === undefined) return {};
  if (!value || Array.isArray(value) || typeof value !== 'object') throw apiError('INVALID_INPUT', 'payeeNames inválido');
  const result = {};
  for (const [proposalId, name] of Object.entries(value)) {
    parseId(proposalId, 'payeeNames');
    if (typeof name !== 'string' || !PAYEE_NAME_RE.test(name.trim()) || hasControlCharacter(name)) {
      throw apiError('INVALID_INPUT', 'payeeNames inválido');
    }
    result[proposalId] = name.trim();
  }
  if (Object.keys(result).length > MAX_BATCH) throw apiError('INVALID_INPUT', 'payeeNames inválido');
  return result;
}

async function handleReject(helpers, req, res, store) {
  const body = await readBody(helpers, req, res);
  if (!body) return;
  if (Object.keys(body).some(key => key !== 'proposalIds' && key !== 'reason')) throw apiError('INVALID_INPUT', 'body inválido');
  const proposalIds = parseIdArray(body.proposalIds, 'proposalIds');
  const reason = body.reason === undefined ? null : body.reason;
  if (reason !== null && (typeof reason !== 'string' || reason.length > 500)) throw apiError('INVALID_INPUT', 'reason inválido');
  // Rejecting is the one decision that needs no applicable rule, so it is also
  // how a conflict leaves the queue.
  const proposals = store.setProposalDecisions({
    proposalIds, status: 'rejected', reason, expectedStatuses: ['new', 'conflict'],
  });
  invalidateSnapshotCache();
  helpers.json(res, 200, { ok: true, proposals: proposals.map(publicProposal) });
}

async function handleApply(helpers, req, res, store) {
  const body = await readBody(helpers, req, res);
  if (!body) return;
  if (Object.keys(body).some(key => key !== 'proposalIds' && key !== 'payeeNames')) throw apiError('INVALID_INPUT', 'body inválido');
  const proposalIds = parseIdArray(body.proposalIds, 'proposalIds');
  const payeeNames = parsePayeeNames(body.payeeNames);
  await withMutationGate(helpers, res, async () => {
    const proposals = requireApplicableProposals(store, proposalIds);
    const newProposalIds = proposals.filter(proposal => proposal.status === 'new').map(proposal => proposal.id);
    let approvedProposals = [];
    if (newProposalIds.length) {
      approvedProposals = store.setProposalDecisions({
        proposalIds: newProposalIds, status: 'approved', reason: null, expectedStatuses: ['new'],
      });
    }
    let application;
    try {
      application = await helpers.applyApprovedProposals({ proposalIds, store, sdk: helpers.sdk, payeeNames });
    } catch (error) {
      if (newProposalIds.length) {
        const expectedProposals = (approvedProposals.length ? approvedProposals : proposals.filter(proposal => newProposalIds.includes(proposal.id)))
          .map(proposal => ({
            id: proposal.id, version: proposal.version, dependencyHash: proposal.dependencyHash,
            semanticKey: proposal.semanticKey, decidedAt: proposal.decidedAt,
          }));
        // This conditional store primitive is deliberately all-or-nothing:
        // a concurrent status/version change is never overwritten by cleanup.
        store.restoreProposalDecisions({ proposalIds: newProposalIds, expectedProposals });
      }
      throw error;
    }
    helpers.json(res, 200, { ok: true, application: publicApplication(application, store, helpers.readManifest) });
  });
}

/**
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {URL} url
 * @param {any} injected
 * @returns {Promise<boolean>}
 */
async function handleImportRulesRequest(req, res, url, injected = null) {
  if (!(url.pathname === '/api/import-rules' || url.pathname.startsWith('/api/import-rules/'))) return false;
  const helpers = { ...defaultHelpers(), ...injected };
  if (typeof helpers.authed !== 'function' || typeof helpers.json !== 'function' || typeof helpers.readJson !== 'function') {
    throw new Error('HTTP auth and JSON helpers are required');
  }
  if (!helpers.authed(req, res)) {
    sendError(helpers, res, 401, 'unauthorized');
    return true;
  }

  const method = req.method || 'GET';
  const path = url.pathname;
  const samplesMatch = SAMPLES_PATH.exec(path);
  try {
    const store = helpers.getStore();
    if (method === 'GET' && path === '/api/import-rules/status') {
      helpers.json(res, 200, { ok: true, ...publicStatus(store.getStatus()) });
      return true;
    }

    if (method === 'POST' && path === '/api/import-rules/analyze') {
      const body = await readBody(helpers, req, res);
      if (!body) return true;
      if (Object.keys(body).length) throw apiError('INVALID_INPUT', 'analyze não aceita parâmetros');
      const job = helpers.enqueueManualAnalysis();
      invalidateSnapshotCache();
      helpers.json(res, 202, { ok: true, job });
      return true;
    }

    if (method === 'GET' && path === '/api/import-rules/proposals') {
      const options = parseListOptions(url);
      helpers.json(res, 200, { ok: true, proposals: store.listProposals(options).map(publicProposal), ...options });
      return true;
    }

    if (method === 'GET' && path === '/api/import-rules/applications') {
      const options = parseApplicationListOptions(url);
      const applications = store.listApplications(options)
        .map(application => publicApplication(application, store, helpers.readManifest));
      helpers.json(res, 200, { ok: true, applications, ...options });
      return true;
    }

    if (method === 'GET' && path === '/api/import-rules/proposals/details') {
      await handleDetails(helpers, res, store, parseDetailIds(url));
      return true;
    }

    if (method === 'GET' && path === QUEUE_PATH) {
      if (url.searchParams.size) throw apiError('INVALID_INPUT', 'queue não aceita parâmetros');
      await handleQueue(helpers, res, store);
      return true;
    }

    if (method === 'GET' && samplesMatch) {
      await handleSamples(helpers, res, store, parsePathId(samplesMatch[1], 'proposalId'), parseSampleVersion(url));
      return true;
    }

    if (path === '/api/import-rules/reject' && method === 'POST') {
      await handleReject(helpers, req, res, store);
      return true;
    }

    if (path === '/api/import-rules/apply' && method === 'POST') {
      await handleApply(helpers, req, res, store);
      return true;
    }

    const rollbackMatch = /^\/api\/import-rules\/applications\/([^/]+)\/rollback$/.exec(path);
    if (method === 'POST' && rollbackMatch) {
      await handleRollback(helpers, req, res, store, rollbackMatch[1]);
      return true;
    }

    const applicationMatch = /^\/api\/import-rules\/applications\/([^/]+)$/.exec(path);
    if (method === 'GET' && applicationMatch) {
      const application = store.getApplication(parsePathId(applicationMatch[1], 'applicationId'));
      if (!application) { sendError(helpers, res, 404, 'not_found'); return true; }
      helpers.json(res, 200, { ok: true, application: publicApplication(application, store, helpers.readManifest) });
      return true;
    }

    const recognizedPath = [
      '/api/import-rules/status', '/api/import-rules/analyze', '/api/import-rules/proposals',
      '/api/import-rules/apply', '/api/import-rules/reject', '/api/import-rules/applications',
      '/api/import-rules/proposals/details', QUEUE_PATH,
    ].includes(path) || samplesMatch || /^\/api\/import-rules\/applications\/[^/]+(?:\/rollback)?$/.test(path);
    if (recognizedPath) {
      sendError(helpers, res, 405, 'method_not_allowed');
      return true;
    }
    sendError(helpers, res, 404, 'not_found');
    return true;
  } catch (error) {
    if (error?.code === 'INVALID_INPUT') sendError(helpers, res, 400, 'invalid_request');
    else if (error?.code === 'APPLICATION_CONFLICT') {
      const details = error.details || {};
      const applicationId = typeof details.applicationId === 'string' ? details.applicationId : null;
      console.warn(`⚠️  Automação: aplicação ${applicationId || 'desconhecida'}`
        + ` (${details.applicationStatus || 'desconhecido'}) bloqueia uma nova aplicação.`);
      helpers.json(res, 409, {
        ok: false, error: 'conflict', code: 'APPLICATION_CONFLICT',
        applicationId, applicationStatus: details.applicationStatus || null,
      });
    } else if (isConflict(error)) sendError(helpers, res, 409, 'conflict');
    else sendError(helpers, res, 500, 'internal_error');
    return true;
  }
}

/** Status público da fila, para o sino de alertas ler sem passar pelo HTTP. */
function readImportRulesStatus() {
  return publicStatus(defaultStore().getStatus());
}

module.exports = { handleImportRulesRequest, readImportRulesStatus };
