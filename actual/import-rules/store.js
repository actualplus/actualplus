'use strict';
// @ts-check

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { semanticHash, validateManagedRule, ON_BUDGET, CATEGORY_EMPTY } = require('./domain.js');

const ACTIVE_PROPOSAL_STATUSES = ['new', 'approved', 'conflict'];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const PROPOSAL_STATUSES = new Set(['new', 'approved', 'applied', 'rejected', 'conflict', 'obsolete']);
const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 };
const CANDIDATE_STATUSES = new Set(['new', 'conflict', 'obsolete'].filter(status => PROPOSAL_STATUSES.has(status)));
const CANDIDATE_ORIGINS = new Set(['detector', 'drift', 'consolidation', 'payee']);
const ANALYSIS_SOURCES = new Set(['manual', 'daily', 'test', 'unknown']);
const MANAGED_RULE_SOURCES = new Set(['initial']);
const APPLICATION_STATUSES = new Set(['pending', 'running', 'completed', 'failed', 'rolling_back', 'rolled_back', 'rollback_failed']);
const COMPLETE_RUN_OUTCOMES = new Set(['completed', 'unchanged', 'failed']);
const TEXT_PREDICATE_FIELDS = new Set(['notes', 'imported_payee']);
const PRE_EXTRACTORS = new Set(['exact', 'merchantToken']);
const EVIDENCE_ROLES = new Set(['positive', 'contradictory']);
// Persistence contract v1: these are the only candidate metrics/conflict shapes
// that may reach SQLite. New aggregate fields require a schema-contract test.
const METRIC_COUNT_KEYS = new Set([
  'occurrences', 'recentOccurrences', 'onBudgetMatches', 'offBudgetExposure',
  'uncategorizedMatches', 'positiveCount', 'aiPositiveCount', 'contradictoryCount', 'scheduleMatches',
]);
const METRIC_BOOLEAN_KEYS = new Set(['hasScheduleImpact', 'hasBlockingConflict']);
const CONFLICT_CODES = new Set([
  'overlap', 'schedule', 'managed_rule', 'off_budget', 'invalid_rule', 'target_missing', 'drift', 'extends',
]);

// Esquema das tabelas do aprendizado de regras no banco único. A migração
// `db/migrations/007-auxiliares.js` cria as mesmas tabelas, copia o
// `import-rule-learning.sqlite` antigo e registra o histórico dele em
// `regras_migracoes`; este bloco só garante o esquema num banco de teste
// aberto explicitamente (`dbPath`).
const ESQUEMA = `
CREATE TABLE IF NOT EXISTS regras_analysis_jobs(
  id TEXT PRIMARY KEY, source TEXT NOT NULL, force INTEGER NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT,
  finished_at TEXT, error TEXT, rerun_requested INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS regras_one_open_analysis_job
  ON regras_analysis_jobs((1)) WHERE status IN ('pending','running');
CREATE TABLE IF NOT EXISTS regras_analysis_runs(
  id TEXT PRIMARY KEY, job_id TEXT, source TEXT NOT NULL, force INTEGER NOT NULL,
  status TEXT NOT NULL, snapshot_hash TEXT, transaction_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL, completed_at TEXT, error TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_proposals(
  id TEXT PRIMARY KEY, semantic_key TEXT NOT NULL UNIQUE, version INTEGER NOT NULL,
  kind TEXT NOT NULL, origin TEXT NOT NULL, status TEXT NOT NULL,
  confidence TEXT NOT NULL, rule_template_json TEXT NOT NULL,
  predicate_ref_json TEXT NOT NULL, metrics_json TEXT NOT NULL,
  conflicts_json TEXT NOT NULL, dependency_hash TEXT NOT NULL,
  evidence_signature TEXT NOT NULL, analysis_id TEXT NOT NULL,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  decided_at TEXT, decision_reason TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_proposal_evidence(
  proposal_id TEXT NOT NULL, transaction_id TEXT NOT NULL, role TEXT NOT NULL,
  transaction_hash TEXT NOT NULL,
  PRIMARY KEY(proposal_id, transaction_id, role)
) STRICT;
CREATE TABLE IF NOT EXISTS regras_managed_rules(
  semantic_key TEXT PRIMARY KEY, actual_rule_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL, semantic_hash TEXT NOT NULL, source TEXT NOT NULL,
  adopted_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, rule_json TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_applications(
  id TEXT PRIMARY KEY, status TEXT NOT NULL, proposal_ids_json TEXT NOT NULL,
  backup_path TEXT, backup_sha256 TEXT, manifest_path TEXT,
  started_at TEXT NOT NULL, completed_at TEXT, error TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_ai_categorizations(
  transaction_id TEXT PRIMARY KEY, category_id TEXT NOT NULL, applied_at TEXT NOT NULL
) STRICT;`;

function now() { return new Date().toISOString(); }
function json(value) { return JSON.stringify(value ?? {}); }
function parse(value) { return JSON.parse(value); }

function jobFromRow(row) {
  return row && {
    id: row.id, source: row.source, force: Boolean(row.force), status: row.status,
    createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at, error: row.error,
    rerunRequested: Boolean(row.rerun_requested),
  };
}

function runFromRow(row) {
  return row && {
    id: row.id, jobId: row.job_id, source: row.source, force: Boolean(row.force), status: row.status,
    snapshotHash: row.snapshot_hash, transactionCount: row.transaction_count,
    startedAt: row.started_at, completedAt: row.completed_at, error: row.error,
  };
}

// A rejection stands until the evidence gets STRONGER: a higher confidence
// class or ten more points of consistency. The target is part of the semantic
// key, so a new target is already a different proposal.
function strengthened(existing, confidence, metrics) {
  const previousMetrics = parse(existing.metrics_json);
  return CONFIDENCE_RANK[confidence] > CONFIDENCE_RANK[existing.confidence]
    || Number(metrics.consistency ?? 0) - Number(previousMetrics.consistency ?? 0) >= 0.10;
}

// Status of an already stored proposal after a new evaluation. User decisions
// and applications outlive re-evaluation, with two exits: a rejection reopens
// on stronger evidence, and an applied proposal becomes a drift conflict once
// the rule it created no longer covers it (deleted or edited in Actual).
function mergedState(existing, candidate, payload) {
  const appliedRuleGone = existing.status === 'applied' && candidate.coverage !== 'covered';
  if (appliedRuleGone) {
    return { status: 'conflict', conflicts: [...payload.conflicts, { code: 'drift', blocking: true }], resetDecision: true };
  }
  const becameObsolete = payload.status === 'obsolete' && existing.status !== 'applied';
  if (becameObsolete) return { status: 'obsolete', conflicts: payload.conflicts, resetDecision: true };
  if (existing.status === 'approved' || existing.status === 'applied') {
    return { status: existing.status, conflicts: payload.conflicts, resetDecision: false };
  }
  const reopened = existing.status === 'rejected' && strengthened(existing, payload.confidence, payload.metrics);
  const held = existing.status === 'rejected' && !reopened;
  return { status: held ? 'rejected' : payload.status, conflicts: payload.conflicts, resetDecision: reopened };
}

function isPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** @returns {never} */
function fail(label) { throw new Error(`Invalid ${label}`); }

function codedError(code, message, details) {
  const error = /** @type {Error & {code?: string, details?: unknown}} */ (new Error(message));
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function conflictingApplicationError(unresolved) {
  return codedError('APPLICATION_CONFLICT',
    `Unresolved application operation active: ${unresolved.id} (${unresolved.status})`,
    { applicationId: unresolved.id, applicationStatus: unresolved.status });
}

function onlyKeys(value, allowed, label) {
  if (!isPlainObject(value) || Object.keys(value).some(key => !allowed.has(key))) fail(label);
}

function projectId(value, label) {
  if (typeof value !== 'string' || !ID_RE.test(value)) fail(label);
  return value;
}

function projectIso(value, label) {
  if (typeof value !== 'string') fail(`${label} ISO timestamp`);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    fail(`${label} ISO timestamp`);
  }
  return value;
}

function projectHash(value, label) {
  if (typeof value !== 'string' || !SHA256_RE.test(value)) fail(`${label}: expected SHA-256`);
  return value;
}

function projectNullableHash(value, label) {
  return value === null ? null : projectHash(value, label);
}

function projectEnum(value, allowed, label) {
  if (!allowed.has(value)) fail(label);
  return value;
}

function projectBoolean(value, label, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(label);
  return value;
}

function projectNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) fail(label);
  return value;
}

function projectNullableText(value, label) {
  if (value === null || typeof value === 'string') return value;
  fail(label);
}

function projectMetrics(metrics) {
  if (!isPlainObject(metrics)) fail('candidate metrics');
  const allowed = new Set([...METRIC_COUNT_KEYS, ...METRIC_BOOLEAN_KEYS, 'consistency', 'distribution']);
  if (Object.keys(metrics).some(key => !allowed.has(key))) fail('candidate metrics');
  const projected = {};
  for (const [key, value] of Object.entries(metrics)) {
    if (METRIC_COUNT_KEYS.has(key)) {
      if (value !== null && (!Number.isSafeInteger(value) || value < 0)) fail('candidate metrics');
      projected[key] = value;
    } else if (key === 'consistency') {
      if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) fail('candidate metrics');
      projected[key] = value;
    } else if (METRIC_BOOLEAN_KEYS.has(key)) {
      if (value !== null && typeof value !== 'boolean') fail('candidate metrics');
      projected[key] = value;
    } else {
      if (!Array.isArray(value)) fail('candidate metrics');
      projected.distribution = value.map(item => {
        onlyKeys(item, new Set(['targetId', 'count']), 'candidate metrics distribution');
        if (!Number.isSafeInteger(item.count) || item.count < 0) fail('candidate metrics distribution');
        return { targetId: projectId(item.targetId, 'candidate metrics distribution target ID'), count: item.count };
      });
    }
  }
  return projected;
}

function projectConflicts(conflicts) {
  if (!Array.isArray(conflicts)) fail('candidate conflicts');
  const allowed = new Set(['code', 'entityId', 'relatedEntityId', 'count', 'blocking', 'dependencyHash']);
  return conflicts.map(conflict => {
    onlyKeys(conflict, allowed, 'candidate conflicts');
    if (!CONFLICT_CODES.has(conflict.code)) fail('candidate conflicts');
    const projected = { code: conflict.code };
    if (conflict.entityId !== undefined) projected.entityId = projectId(conflict.entityId, 'candidate conflict entity ID');
    if (conflict.relatedEntityId !== undefined) projected.relatedEntityId = projectId(conflict.relatedEntityId, 'candidate conflict related entity ID');
    if (conflict.count !== undefined) {
      if (!Number.isSafeInteger(conflict.count) || conflict.count < 0) fail('candidate conflicts');
      projected.count = conflict.count;
    }
    if (conflict.blocking !== undefined) {
      if (typeof conflict.blocking !== 'boolean') fail('candidate conflicts');
      projected.blocking = conflict.blocking;
    }
    if (conflict.dependencyHash !== undefined) projected.dependencyHash = projectHash(conflict.dependencyHash, 'candidate conflict dependency hash');
    return projected;
  });
}

function projectEvidence(evidence) {
  if (!Array.isArray(evidence)) fail('candidate evidence');
  return evidence.map(item => {
    onlyKeys(item, new Set(['transactionId', 'role', 'transactionHash']), 'candidate evidence');
    if (!EVIDENCE_ROLES.has(item.role)) fail('candidate evidence role');
    return {
      transactionId: projectId(item.transactionId, 'candidate evidence transaction ID'),
      role: item.role,
      transactionHash: projectHash(item.transactionHash, 'candidate evidence transaction hash'),
    };
  });
}

function projectPreTemplate(rule, reference) {
  // Evaluators may provide a privacy-safe stored template whose text values
  // are already null. Validate its shape with inert placeholders, then retain
  // nulls below; this never reintroduces source transaction text.
  const validationRule = structuredClone(rule);
  for (const condition of validationRule?.conditions || []) {
    if (TEXT_PREDICATE_FIELDS.has(condition.field) && condition.value === null) {
      condition.value = condition.op === 'oneOf' ? ['stored-predicate'] : 'stored-predicate';
    }
  }
  const validation = validateManagedRule(validationRule);
  if (!validation.ok || validation.kind !== 'pre') fail('PRE rule');
  if (!Array.isArray(rule.conditions) || !Array.isArray(rule.actions) || rule.actions.length !== 1) fail('PRE rule');
  let onBudget = 0;
  const conditions = [];
  for (const condition of rule.conditions) {
    onlyKeys(condition, new Set(['field', 'op', 'value']), 'PRE condition');
    if (condition.field === 'account') {
      if (condition.op !== 'onBudget' || condition.value !== '') fail('PRE condition');
      onBudget++;
      continue;
    }
    if (TEXT_PREDICATE_FIELDS.has(condition.field)) {
      conditions.push({ field: condition.field, op: condition.op, value: null });
      continue;
    }
    if (condition.field === 'payee' && ['is', 'oneOf'].includes(condition.op)) {
      const value = condition.op === 'oneOf'
        ? condition.value.map(item => projectId(item, 'PRE payee ID'))
        : projectId(condition.value, 'PRE payee ID');
      conditions.push({ field: 'payee', op: condition.op, value });
      continue;
    }
    fail('PRE condition');
  }
  if (onBudget !== 1 || !conditions.length) fail('PRE rule');
  const action = rule.actions[0];
  onlyKeys(action, new Set(['field', 'op', 'value']), 'PRE action');
  if (action.field !== 'payee' || action.op !== 'set') fail('PRE action');
  onlyKeys(reference, new Set(['transactionId', 'field', 'extractor', 'valueHash']), 'PRE predicate reference');
  if (!TEXT_PREDICATE_FIELDS.has(reference.field) || !PRE_EXTRACTORS.has(reference.extractor)
    || !conditions.some(condition => condition.field === reference.field)) fail('PRE predicate reference');
  const predicateRef = {
    transactionId: projectId(reference.transactionId, 'PRE predicate transaction ID'),
    field: reference.field,
    extractor: reference.extractor,
    valueHash: projectHash(reference.valueHash, 'PRE predicate value hash'),
  };
  return {
    template: {
      stage: 'pre', conditionsOp: 'and', conditions: [{ ...ON_BUDGET }, ...conditions],
      actions: [{ field: 'payee', op: 'set', value: projectId(action.value, 'PRE action payee ID') }],
    },
    predicateRef,
  };
}

function projectPayeeCondition(condition) {
  return { field: 'payee', op: 'is', value: projectId(condition.value, 'REGULAR payee ID') };
}

function projectPayeePredicate(condition, reference) {
  const payeeCondition = projectPayeeCondition(condition);
  if (reference !== undefined) {
    onlyKeys(reference, new Set(['transactionId', 'field', 'extractor', 'valueHash']), 'REGULAR predicate reference');
    if (reference.transactionId !== null || reference.field !== 'payee' || reference.extractor !== 'literal'
      || projectHash(reference.valueHash, 'REGULAR predicate value hash') !== semanticHash(payeeCondition.value)) fail('REGULAR predicate reference');
  }
  return {
    conditions: [payeeCondition],
    predicateRef: { transactionId: null, field: 'payee', extractor: 'literal', valueHash: semanticHash(payeeCondition.value) },
  };
}

// The description form always pairs the notes text (re-extracted from the
// anchor transaction) with the payee the evidence came from.
function projectDescriptionPredicate(payeeCondition, reference) {
  onlyKeys(reference ?? {}, new Set(['transactionId', 'field', 'extractor', 'valueHash']), 'REGULAR predicate reference');
  if (reference?.field !== 'notes' || reference.extractor !== 'exact') fail('REGULAR predicate reference');
  return {
    conditions: [projectPayeeCondition(payeeCondition), { field: 'notes', op: 'is', value: null }],
    predicateRef: {
      transactionId: projectId(reference.transactionId, 'REGULAR predicate transaction ID'),
      field: 'notes', extractor: 'exact', valueHash: projectHash(reference.valueHash, 'REGULAR predicate value hash'),
    },
  };
}

function isPayeeIs(condition) {
  return condition.field === 'payee' && condition.op === 'is';
}

function isNullNotesIs(condition) {
  return condition.field === 'notes' && condition.op === 'is' && condition.value === null;
}

function projectRegularPredicate(predicates, reference) {
  if (predicates.length === 1 && isPayeeIs(predicates[0])) return projectPayeePredicate(predicates[0], reference);
  if (predicates.length === 2) {
    const payeeCondition = predicates.find(isPayeeIs);
    if (payeeCondition && predicates.some(isNullNotesIs)) return projectDescriptionPredicate(payeeCondition, reference);
  }
  return fail('REGULAR condition');
}

function projectRegularTemplate(rule, reference) {
  const validation = validateManagedRule(rule);
  if (!validation.ok || validation.kind !== 'regular' || rule.actions.length !== 1) fail('REGULAR rule');
  const predicates = [];
  let onBudget = 0;
  let categoryEmpty = 0;
  for (const condition of rule.conditions) {
    onlyKeys(condition, new Set(['field', 'op', 'value']), 'REGULAR condition');
    if (condition.field === 'account' && condition.op === 'onBudget' && condition.value === '') onBudget++;
    else if (condition.field === 'category' && condition.op === 'is' && condition.value === null) categoryEmpty++;
    else predicates.push(condition);
  }
  const action = rule.actions[0];
  onlyKeys(action, new Set(['field', 'op', 'value']), 'REGULAR action');
  if (onBudget !== 1 || categoryEmpty !== 1 || action.field !== 'category' || action.op !== 'set') fail('REGULAR rule');
  const predicate = projectRegularPredicate(predicates, reference);
  return {
    template: {
      stage: null, conditionsOp: 'and', conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, ...predicate.conditions],
      actions: [{ field: 'category', op: 'set', value: projectId(action.value, 'REGULAR action category ID') }],
    },
    predicateRef: predicate.predicateRef,
  };
}

// Text a condition matches (bank text, notes, `contains`) never reaches SQLite:
// the shape keeps the field and operator with a null value.
function projectManagedCondition(condition) {
  const base = { field: condition.field, op: condition.op };
  if (condition.field === 'account') {
    return { ...base, value: condition.op === 'onBudget' ? '' : projectId(condition.value, 'managed rule account ID') };
  }
  if (condition.field === 'category') return { ...base, value: null };
  if (condition.field !== 'payee' || condition.op === 'contains' || condition.value === null) return { ...base, value: null };
  const value = condition.op === 'oneOf'
    ? condition.value.map(item => projectId(item, 'managed rule payee ID'))
    : projectId(condition.value, 'managed rule payee ID');
  return { ...base, value };
}

function projectManagedRuleShape(rule) {
  const validation = validateManagedRule(rule);
  if (!validation.ok) fail('managed rule shape');
  return {
    stage: validation.kind === 'pre' ? 'pre' : null, conditionsOp: 'and',
    conditions: rule.conditions.map(projectManagedCondition),
    actions: rule.actions.map(action => ({
      field: action.field, op: action.op, value: projectId(action.value, 'managed rule action ID'),
    })),
  };
}

function projectDriftTemplate(kind, rule, reference) {
  onlyKeys(rule, new Set(['type', 'actualRuleId', 'managedKind', 'expectedSemanticHash', 'currentSemanticHash', 'structuralState']), 'drift rule');
  if (rule.type !== 'managedRuleDrift') fail('drift rule');
  const managedKind = projectEnum(rule.managedKind, new Set(['pre', 'regular']), 'drift managed kind');
  if (managedKind !== kind) fail('drift managed kind');
  const template = {
    type: 'managedRuleDrift', actualRuleId: projectId(rule.actualRuleId, 'drift Actual rule ID'), managedKind,
    expectedSemanticHash: projectHash(rule.expectedSemanticHash, 'drift expected semantic hash'),
    currentSemanticHash: projectHash(rule.currentSemanticHash, 'drift current semantic hash'),
    structuralState: projectEnum(rule.structuralState, new Set(['valid', 'invalid', 'missing']), 'drift structural state'),
  };
  onlyKeys(reference, new Set(['transactionId', 'field', 'extractor', 'valueHash']), 'drift predicate reference');
  if (reference.transactionId !== null || reference.field !== 'rule' || reference.extractor !== 'literal'
    || projectHash(reference.valueHash, 'drift predicate value hash') !== template.currentSemanticHash) fail('drift predicate reference');
  return { template, predicateRef: { transactionId: null, field: 'rule', extractor: 'literal', valueHash: template.currentSemanticHash } };
}

// A consolidation is recomputed from the snapshot whenever shown or applied:
// only the IDs and hashes it depends on are kept, never the alternatives' text.
function projectConsolidationTemplate(rule, reference) {
  onlyKeys(rule, new Set(['type', 'keeperRuleId', 'keeperHash', 'afterHash', 'removedRuleIds', 'removedHashes']), 'consolidation rule');
  if (rule.type !== 'consolidateRules') fail('consolidation rule');
  if (!Array.isArray(rule.removedRuleIds) || !Array.isArray(rule.removedHashes)
    || !rule.removedRuleIds.length || rule.removedRuleIds.length !== rule.removedHashes.length) fail('consolidation removed rules');
  const template = {
    type: 'consolidateRules',
    keeperRuleId: projectId(rule.keeperRuleId, 'consolidation keeper ID'),
    keeperHash: projectHash(rule.keeperHash, 'consolidation keeper hash'),
    afterHash: rule.afterHash === null ? null : projectHash(rule.afterHash, 'consolidation after hash'),
    removedRuleIds: rule.removedRuleIds.map(item => projectId(item, 'consolidation removed ID')),
    removedHashes: rule.removedHashes.map(item => projectHash(item, 'consolidation removed hash')),
  };
  onlyKeys(reference, new Set(['transactionId', 'field', 'extractor', 'valueHash']), 'consolidation predicate reference');
  if (reference.transactionId !== null || reference.field !== 'rule' || reference.extractor !== 'literal'
    || projectHash(reference.valueHash, 'consolidation predicate value hash') !== template.keeperHash) fail('consolidation predicate reference');
  return { template, predicateRef: { transactionId: null, field: 'rule', extractor: 'literal', valueHash: template.keeperHash } };
}

function projectPayeeTemplate(rule, reference) {
  onlyKeys(rule, new Set(['type', 'field', 'op', 'targetPayeeId', 'valueHash']), 'payee suggestion rule');
  if (rule.type !== 'payeeSuggestion') fail('payee suggestion rule');
  if (!['notes', 'imported_payee'].includes(rule.field) || !['is', 'contains'].includes(rule.op)) fail('payee suggestion rule');
  const template = {
    type: 'payeeSuggestion', field: rule.field, op: rule.op,
    targetPayeeId: rule.targetPayeeId === null ? null : projectId(rule.targetPayeeId, 'payee suggestion target ID'),
    valueHash: projectHash(rule.valueHash, 'payee suggestion value hash'),
  };
  onlyKeys(reference, new Set(['transactionId', 'field', 'extractor', 'valueHash']), 'payee suggestion predicate reference');
  if (!['exact', 'merchantToken', 'normalizedNotes', 'bankCharge'].includes(reference.extractor)
    || (reference.extractor === 'bankCharge' && (template.field !== 'notes' || template.op !== 'is'))
    || reference.field !== template.field
    || projectHash(reference.valueHash, 'payee suggestion predicate value hash') !== template.valueHash) {
    fail('payee suggestion predicate reference');
  }
  return {
    template,
    predicateRef: {
      transactionId: projectId(reference.transactionId, 'payee suggestion transaction ID'),
      field: reference.field, extractor: reference.extractor, valueHash: template.valueHash,
    },
  };
}

function projectCandidateRule(kind, rule, reference, origin) {
  if (origin === 'drift') return projectDriftTemplate(kind, rule, reference);
  if (origin === 'consolidation') return projectConsolidationTemplate(rule, reference);
  if (origin === 'payee') return projectPayeeTemplate(rule, reference);
  if (kind === 'pre') return projectPreTemplate(rule, reference);
  if (kind === 'regular') return projectRegularTemplate(rule, reference);
  fail('candidate kind');
}

function proposalFromRow(row, evidence = []) {
  return {
    id: row.id, semanticKey: row.semantic_key, version: row.version, kind: row.kind, origin: row.origin,
    status: row.status, confidence: row.confidence, ruleTemplate: parse(row.rule_template_json),
    predicateRef: parse(row.predicate_ref_json), metrics: parse(row.metrics_json), conflicts: parse(row.conflicts_json),
    dependencyHash: row.dependency_hash, evidenceSignature: row.evidence_signature, analysisId: row.analysis_id,
    firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at, decidedAt: row.decided_at,
    decisionReason: row.decision_reason, evidence,
  };
}

function applicationFromRow(row) {
  return row && {
    id: row.id, status: row.status, proposalIds: parse(row.proposal_ids_json), backupPath: row.backup_path,
    backupSha256: row.backup_sha256, manifestPath: row.manifest_path, startedAt: row.started_at,
    completedAt: row.completed_at, error: row.error,
  };
}

function garantirEsquema(db) {
  db.exec(ESQUEMA);
}

function aiCategorizationMethods(db) {
  const upsert = db.prepare(`INSERT INTO regras_ai_categorizations(transaction_id, category_id, applied_at) VALUES (?, ?, ?)
    ON CONFLICT(transaction_id) DO UPDATE SET category_id = excluded.category_id, applied_at = excluded.applied_at`);
  const recordTx = db.transaction(items => {
    const rows = items.map(item => [
      projectId(item?.transactionId, 'AI categorization transaction ID'),
      projectId(item?.categoryId, 'AI categorization category ID'),
    ]);
    const appliedAt = now();
    for (const [transactionId, categoryId] of rows) upsert.run(transactionId, categoryId, appliedAt);
    return rows.length;
  });
  return {
    /** @param {Array<{transactionId: string, categoryId: string}>} items */
    recordAiCategorizations: items => recordTx.immediate(items),
    /** @returns {Map<string, string>} transaction ID → category the AI wrote */
    aiCategoriesByTransaction: () => new Map(db.prepare('SELECT transaction_id, category_id FROM regras_ai_categorizations').all()
      .map(row => [row.transaction_id, row.category_id])),
  };
}

function managedRuleMethods(db) {
  function adoptManagedRules(rules = []) {
    const insert = db.prepare(`INSERT INTO regras_managed_rules(semantic_key, actual_rule_id, kind, semantic_hash, source, adopted_at, last_seen_at, rule_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(semantic_key) DO UPDATE SET kind = excluded.kind, semantic_hash = excluded.semantic_hash,
      source = excluded.source, last_seen_at = excluded.last_seen_at, rule_json = excluded.rule_json`);
    const adopt = db.transaction(() => {
      if (!Array.isArray(rules)) fail('managed rules');
      for (const rule of rules) {
        const timestamp = now();
        onlyKeys(rule, new Set(['semanticKey', 'actualRuleId', 'kind', 'semanticHash', 'source', 'rule']), 'managed rule');
        insert.run(projectHash(rule.semanticKey, 'managed rule semantic key'), projectId(rule.actualRuleId, 'managed rule Actual ID'),
          projectEnum(rule.kind, new Set(['pre', 'regular']), 'managed rule kind'), projectHash(rule.semanticHash, 'managed rule semantic hash'),
          projectEnum(rule.source, MANAGED_RULE_SOURCES, 'managed rule source'), timestamp, timestamp,
          rule.rule === undefined ? null : JSON.stringify(projectManagedRuleShape(rule.rule)));
      }
      return rules.length;
    });
    return adopt();
  }

  // Rules adopted before the shape was stored get it from the live rule with
  // the same content; one already recorded is never overwritten.
  function recordManagedRuleShapes(items = []) {
    const update = db.prepare('UPDATE regras_managed_rules SET rule_json = ? WHERE actual_rule_id = ? AND rule_json IS NULL');
    const record = db.transaction(() => {
      if (!Array.isArray(items)) fail('managed rule shapes');
      let changed = 0;
      for (const item of items) {
        onlyKeys(item, new Set(['actualRuleId', 'rule']), 'managed rule shape');
        changed += update.run(JSON.stringify(projectManagedRuleShape(item.rule)),
          projectId(item.actualRuleId, 'managed rule Actual ID')).changes;
      }
      return changed;
    });
    return record.immediate();
  }

  function listManagedRules() {
    return db.prepare('SELECT * FROM regras_managed_rules ORDER BY adopted_at, semantic_key').all().map(row => ({
      semanticKey: row.semantic_key, actualRuleId: row.actual_rule_id, kind: row.kind, semanticHash: row.semantic_hash,
      source: row.source, adoptedAt: row.adopted_at, lastSeenAt: row.last_seen_at,
      rule: row.rule_json === null ? null : parse(row.rule_json),
    }));
  }

  // The Automação itself edited or deleted a watched rule: its baseline moves
  // along (a deletion drops it; a rollback may bring it back under a new ID),
  // or the next analysis would warn about its own change.
  function rebaseManagedRules({ updates = [], removals = [] } = {}) {
    const update = db.prepare(`UPDATE regras_managed_rules SET actual_rule_id = ?, semantic_hash = ?, rule_json = ?, last_seen_at = ?
      WHERE actual_rule_id = ?`);
    const remove = db.prepare('DELETE FROM regras_managed_rules WHERE actual_rule_id = ?');
    const rebase = db.transaction(() => {
      if (!Array.isArray(updates) || !Array.isArray(removals)) fail('managed rule rebase');
      let changed = 0;
      for (const item of updates) {
        onlyKeys(item, new Set(['actualRuleId', 'newActualRuleId', 'semanticHash', 'rule']), 'managed rule rebase');
        changed += update.run(projectId(item.newActualRuleId ?? item.actualRuleId, 'managed rule Actual ID'),
          projectHash(item.semanticHash, 'managed rule semantic hash'), JSON.stringify(projectManagedRuleShape(item.rule)),
          now(), projectId(item.actualRuleId, 'managed rule Actual ID')).changes;
      }
      for (const actualRuleId of removals) changed += remove.run(projectId(actualRuleId, 'managed rule Actual ID')).changes;
      return changed;
    });
    return rebase.immediate();
  }

  return { adoptManagedRules, recordManagedRuleShapes, listManagedRules, rebaseManagedRules };
}

function readNewProposalQueue(db, getStatus, listManagedRules) {
  const proposals = db.prepare(`SELECT * FROM regras_proposals WHERE status = 'new'
    ORDER BY CASE confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, last_seen_at DESC, id`).all()
    .map(row => ({ ...proposalFromRow(row), hasSamples: false }));
  const byId = new Map(proposals.map(proposal => [proposal.id, proposal]));
  const references = db.prepare(`SELECT e.proposal_id, e.transaction_id, e.role, e.transaction_hash
    FROM regras_proposal_evidence e JOIN regras_proposals p ON p.id = e.proposal_id AND p.status = 'new'
    ORDER BY e.proposal_id, e.role, e.transaction_id`).all();
  for (const ref of references) {
    const proposal = byId.get(ref.proposal_id);
    proposal.hasSamples = true;
    if (ref.transaction_id === proposal.predicateRef?.transactionId) {
      proposal.evidence.push({ transactionId: ref.transaction_id, role: ref.role, transactionHash: ref.transaction_hash });
    }
  }
  return {
    proposals, status: getStatus(),
    managedRules: proposals.some(proposal => proposal.origin === 'drift') ? listManagedRules() : [],
  };
}

function readProposalStatus(db, lastSuccessfulRun) {
  const proposalCounts = {};
  const proposalCountsByConfidence = {};
  const countRows = db.prepare('SELECT status, confidence, COUNT(*) AS count FROM regras_proposals GROUP BY status, confidence').all();
  for (const row of countRows) {
    proposalCounts[row.status] = (proposalCounts[row.status] || 0) + row.count;
    proposalCountsByConfidence[row.status] ||= {};
    proposalCountsByConfidence[row.status][row.confidence] = row.count;
  }
  return {
    job: jobFromRow(db.prepare('SELECT * FROM regras_analysis_jobs ORDER BY created_at DESC LIMIT 1').get()),
    lastRun: runFromRow(db.prepare('SELECT * FROM regras_analysis_runs ORDER BY started_at DESC LIMIT 1').get()),
    lastSuccessfulRun: lastSuccessfulRun(), proposalCounts, proposalCountsByConfidence,
  };
}

/** SQLite isolado de teste/script, com os mesmos pragmas da abertura da aplicação.
 * @param {string} dbPath */
function abrirBancoIsolado(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  // Sem limite, o WAL fica no maior tamanho que já teve mesmo após o checkpoint.
  db.pragma(`journal_size_limit = ${4 * 1024 * 1024}`);
  db.pragma('foreign_keys = ON');
  fs.chmodSync(dbPath, 0o600);
  return db;
}

/** Store do aprendizado de regras nas tabelas `regras_*` do banco único.
 * `dbPath` existe para testes e scripts que querem um SQLite isolado; sem ele,
 * usa a conexão do processo (`lib/db.js`). O banco antigo
 * (`import-rule-learning.sqlite`) é absorvido pela migração 007 e nunca é
 * aberto aqui.
 * @param {{dbPath?: string, db?: import('better-sqlite3').Database}} [options] */
function createProposalStore({ dbPath, db: conexao } = {}) {
  let db = conexao;
  let proprio = false;
  if (!db && dbPath) { db = abrirBancoIsolado(dbPath); proprio = true; }
  db ||= require('../../lib/db.js').getDb();

  garantirEsquema(db);
  const managedRules = managedRuleMethods(db);

  const getOpenJob = db.prepare("SELECT * FROM regras_analysis_jobs WHERE status IN ('pending', 'running') ORDER BY created_at LIMIT 1");
  const getProposalRow = db.prepare('SELECT * FROM regras_proposals WHERE id = ?');
  const getProposalByKey = db.prepare('SELECT * FROM regras_proposals WHERE semantic_key = ?');
  const replaceEvidence = db.transaction((proposalId, evidence) => {
    db.prepare('DELETE FROM regras_proposal_evidence WHERE proposal_id = ?').run(proposalId);
    const insert = db.prepare('INSERT INTO regras_proposal_evidence(proposal_id, transaction_id, role, transaction_hash) VALUES (?, ?, ?, ?)');
    for (const item of evidence) insert.run(proposalId, item.transactionId, item.role, item.transactionHash);
  });

  const enqueueAnalysisTx = db.transaction(({ source, force = false }) => {
    const requestedSource = projectEnum(source || 'unknown', ANALYSIS_SOURCES, 'analysis source');
    const requestedForce = projectBoolean(force, 'analysis force');
    const open = getOpenJob.get();
    if (open) {
      if (requestedSource === 'manual' && requestedForce) {
        if (open.status === 'pending') {
          db.prepare("UPDATE regras_analysis_jobs SET source = 'manual', force = 1, rerun_requested = 0, error = NULL WHERE id = ? AND status = 'pending'")
            .run(open.id);
        } else {
          db.prepare('UPDATE regras_analysis_jobs SET rerun_requested = 1 WHERE id = ? AND status = \'running\'').run(open.id);
        }
        return jobFromRow(db.prepare('SELECT * FROM regras_analysis_jobs WHERE id = ?').get(open.id));
      }
      return jobFromRow(open);
    }
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO regras_analysis_jobs(id, source, force, status, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, requestedSource, Number(requestedForce), 'pending', now());
    return jobFromRow(db.prepare('SELECT * FROM regras_analysis_jobs WHERE id = ?').get(id));
  });

  /** @param {{source?: string, force?: boolean}} options */
  function enqueueAnalysis(options = {}) {
    // The immediate lock makes the open-job read and insert one writer-critical section.
    return enqueueAnalysisTx.immediate(options);
  }

  const enqueueAnalysisInWindowTx = db.transaction((options, startIso, endIso) => {
    const source = projectEnum(options?.source || 'unknown', ANALYSIS_SOURCES, 'analysis source');
    const force = projectBoolean(options?.force ?? false, 'analysis force');
    const start = projectIso(startIso, 'analysis window start');
    const end = projectIso(endIso, 'analysis window end');
    if (start >= end) fail('analysis window');
    const alreadyQueued = db.prepare(`SELECT 1 FROM regras_analysis_jobs
      WHERE source = ? AND created_at >= ? AND created_at < ? LIMIT 1`).get(source, start, end);
    if (alreadyQueued || getOpenJob.get()) return null;
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO regras_analysis_jobs(id, source, force, status, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, source, Number(force), 'pending', now());
    return jobFromRow(db.prepare('SELECT * FROM regras_analysis_jobs WHERE id = ?').get(id));
  });

  /**
   * Atomically reserves one source-specific job per time window.  `null` means
   * an earlier job already consumed the window or any analysis is still open.
   */
  function enqueueAnalysisInWindow(options, startIso, endIso) {
    return enqueueAnalysisInWindowTx.immediate(options, startIso, endIso);
  }

  const claimAnalysisJob = db.transaction(() => {
    const row = db.prepare("SELECT * FROM regras_analysis_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 1").get();
    if (!row) return null;
    const startedAt = now();
    const changed = db.prepare("UPDATE regras_analysis_jobs SET status = 'running', started_at = ? WHERE id = ? AND status = 'pending'")
      .run(startedAt, row.id);
    if (!changed.changes) return null;
    return jobFromRow(db.prepare('SELECT * FROM regras_analysis_jobs WHERE id = ?').get(row.id));
  });

  const recoverInterruptedJobsTx = db.transaction(() => {
    const interruptedRuns = db.prepare("SELECT id FROM regras_analysis_runs WHERE status = 'running'").all();
    const completedAt = now();
    if (interruptedRuns.length) {
      db.prepare(`UPDATE regras_analysis_runs SET status = 'interrupted', completed_at = ?, error = ? WHERE status = 'running'`)
        .run(completedAt, 'Interrupted by daemon restart');
    }
    return db.prepare("UPDATE regras_analysis_jobs SET status = 'pending', started_at = NULL, finished_at = NULL, error = NULL WHERE status = 'running'").run().changes;
  });

  function recoverInterruptedJobs() {
    return recoverInterruptedJobsTx.immediate();
  }

  const failAnalysisJobTx = db.transaction((id, error) => {
    const projectedId = projectId(id, 'analysis job ID');
    if (typeof error !== 'string') fail('analysis job error');
    const row = db.prepare('SELECT * FROM regras_analysis_jobs WHERE id = ?').get(projectedId);
    if (!row) throw new Error(`Unknown analysis job: ${projectedId}`);
    if (row.status === 'failed' || row.status !== 'running') return jobFromRow(row);
    db.prepare("UPDATE regras_analysis_jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ? AND status = 'running'")
      .run(now(), error, projectedId);
    if (row.rerun_requested) {
      db.prepare('INSERT INTO regras_analysis_jobs(id, source, force, status, created_at) VALUES (?, ?, 1, \'pending\', ?)')
        .run(crypto.randomUUID(), 'manual', now());
    }
    return jobFromRow(db.prepare('SELECT * FROM regras_analysis_jobs WHERE id = ?').get(projectedId));
  });

  function failAnalysisJob(id, error) {
    return failAnalysisJobTx.immediate(id, error);
  }

  function hasAnalysisJobInWindow(source, startIso, endIso) {
    const projectedSource = projectEnum(source, ANALYSIS_SOURCES, 'analysis source');
    const start = projectIso(startIso, 'analysis window start');
    const end = projectIso(endIso, 'analysis window end');
    if (start >= end) fail('analysis window');
    return Boolean(db.prepare(`SELECT 1 FROM regras_analysis_jobs
      WHERE source = ? AND created_at >= ? AND created_at < ? LIMIT 1`).get(projectedSource, start, end));
  }

  function hasPendingAnalysisJob() {
    return Boolean(db.prepare("SELECT 1 FROM regras_analysis_jobs WHERE status = 'pending' LIMIT 1").get());
  }

  function beginRun(job, snapshotHash = null, transactionCount = 0) {
    const id = crypto.randomUUID();
    const startedAt = now();
    db.prepare(`INSERT INTO regras_analysis_runs(id, job_id, source, force, status, snapshot_hash, transaction_count, started_at)
      VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`)
      .run(id, job?.id === undefined ? null : projectId(job.id, 'analysis job ID'),
        projectEnum(job?.source || 'unknown', ANALYSIS_SOURCES, 'analysis source'), Number(projectBoolean(job?.force, 'analysis force')),
        projectNullableHash(snapshotHash, 'analysis snapshot hash'), projectNonNegativeInteger(transactionCount, 'analysis transaction count'), startedAt);
    return runFromRow(db.prepare('SELECT * FROM regras_analysis_runs WHERE id = ?').get(id));
  }

  /** @param {string} id @param {{status: string, error?: string | null}} options */
  function completeRun(id, { status, error = null }) {
    const runStatus = projectEnum(status, COMPLETE_RUN_OUTCOMES, 'analysis run outcome');
    const completedAt = now();
    const finish = db.transaction(() => {
      const run = db.prepare('SELECT * FROM regras_analysis_runs WHERE id = ?').get(id);
      if (!run) throw new Error(`Unknown analysis run: ${id}`);
      if (run.status !== 'running') return runFromRow(run);
      const transitioned = db.prepare("UPDATE regras_analysis_runs SET status = ?, completed_at = ?, error = ? WHERE id = ? AND status = 'running'")
        .run(runStatus, completedAt, error, id);
      if (!transitioned.changes) return runFromRow(db.prepare('SELECT * FROM regras_analysis_runs WHERE id = ?').get(id));
      if (run.job_id) {
        const job = db.prepare('SELECT * FROM regras_analysis_jobs WHERE id = ?').get(run.job_id);
        const jobStatus = runStatus === 'failed' ? 'failed' : 'completed';
        const closed = db.prepare("UPDATE regras_analysis_jobs SET status = ?, finished_at = ?, error = ? WHERE id = ? AND status = 'running'")
          .run(jobStatus, completedAt, error, run.job_id);
        if (closed.changes && job?.rerun_requested) {
          db.prepare('INSERT INTO regras_analysis_jobs(id, source, force, status, created_at) VALUES (?, ?, 1, \'pending\', ?)')
            .run(crypto.randomUUID(), 'manual', completedAt);
        }
      }
      return runFromRow(db.prepare('SELECT * FROM regras_analysis_runs WHERE id = ?').get(id));
    });
    return finish.immediate();
  }

  function lastSuccessfulRun() {
    return runFromRow(db.prepare("SELECT * FROM regras_analysis_runs WHERE status IN ('completed', 'unchanged') ORDER BY completed_at DESC LIMIT 1").get());
  }

  const mergeCandidates = db.transaction((analysisId, candidates = []) => {
    const projectedAnalysisId = projectId(analysisId, 'candidate analysis ID');
    const seen = new Set();
    let created = 0;
    let updated = 0;
    for (const candidate of candidates) {
      const rule = candidate.ruleTemplate || candidate.rule || {};
      const kind = candidate.kind;
      const origin = candidate.origin || 'detector';
      const { template, predicateRef } = projectCandidateRule(kind, rule, candidate.predicateRef, origin);
      const semanticKey = projectHash(candidate.semanticKey || semanticHash(candidate.rule || rule), 'candidate semantic key');
      const metrics = projectMetrics(candidate.metrics || {});
      const conflicts = projectConflicts(candidate.conflicts || []);
      const evidence = projectEvidence(candidate.evidence || []);
      const confidence = candidate.confidence || 'low';
      if (!['low', 'medium', 'high'].includes(confidence)) fail('candidate confidence');
      const payload = {
        semanticKey, kind, origin: projectEnum(origin, CANDIDATE_ORIGINS, 'candidate origin'),
        status: projectEnum(candidate.status || 'new', CANDIDATE_STATUSES, 'candidate status'), confidence, template, predicateRef, metrics, conflicts,
        dependencyHash: projectHash(candidate.dependencyHash || semanticHash({ template, predicateRef }), 'candidate dependency hash'),
        evidenceSignature: projectHash(candidate.evidenceSignature || semanticHash(evidence), 'candidate evidence signature'), evidence,
      };
      seen.add(semanticKey);
      const existing = getProposalByKey.get(semanticKey);
      const timestamp = now();
      if (!existing) {
        const proposalId = crypto.randomUUID();
        db.prepare(`INSERT INTO regras_proposals(id, semantic_key, version, kind, origin, status, confidence,
          rule_template_json, predicate_ref_json, metrics_json, conflicts_json, dependency_hash, evidence_signature,
          analysis_id, first_seen_at, last_seen_at)
          VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(proposalId, semanticKey, kind, payload.origin, payload.status, confidence,
            json(template), json(predicateRef), json(metrics), json(conflicts), payload.dependencyHash,
            payload.evidenceSignature, projectedAnalysisId, timestamp, timestamp);
        replaceEvidence(proposalId, evidence);
        created++;
        continue;
      }

      const { status, conflicts: storedConflicts, resetDecision } = mergedState(existing, candidate, payload);
      const hasChanged = existing.evidence_signature !== payload.evidenceSignature
        || existing.dependency_hash !== payload.dependencyHash
        || existing.confidence !== confidence
        || existing.rule_template_json !== json(template)
        || existing.predicate_ref_json !== json(predicateRef)
        || existing.metrics_json !== json(metrics)
        || existing.conflicts_json !== json(storedConflicts);
      db.prepare(`UPDATE regras_proposals SET version = ?, kind = ?, origin = ?, status = ?, confidence = ?,
        rule_template_json = ?, predicate_ref_json = ?, metrics_json = ?, conflicts_json = ?, dependency_hash = ?,
        evidence_signature = ?, analysis_id = ?, last_seen_at = ?, decided_at = ?, decision_reason = ? WHERE id = ?`)
        .run(existing.version + Number(hasChanged), kind, payload.origin, status, confidence, json(template), json(predicateRef),
          json(metrics), json(storedConflicts), payload.dependencyHash, payload.evidenceSignature, projectedAnalysisId, timestamp,
          resetDecision ? null : existing.decided_at,
          resetDecision ? null : existing.decision_reason, existing.id);
      replaceEvidence(existing.id, evidence);
      if (hasChanged) updated++;
    }

    const placeholders = seen.size ? [...seen].map(() => '?').join(', ') : "''";
    const obsolete = db.prepare(`UPDATE regras_proposals SET status = 'obsolete', last_seen_at = ?
      WHERE status IN (${ACTIVE_PROPOSAL_STATUSES.map(() => '?').join(', ')}) AND semantic_key NOT IN (${placeholders})`)
      .run(now(), ...ACTIVE_PROPOSAL_STATUSES, ...seen).changes;
    return { proposalsNew: created, proposalsUpdated: updated, proposalsObsolete: obsolete };
  });

  /** @param {{status?: string, kind?: string, confidence?: string, limit?: number, offset?: number}} options */
  function listProposals({ status, kind, confidence, limit = 100, offset = 0 } = {}) {
    const clauses = [];
    const params = [];
    for (const [column, value] of [['status', status], ['kind', kind], ['confidence', confidence]]) {
      if (!value) continue;
      clauses.push(`${column} = ?`);
      params.push(value);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM regras_proposals ${where} ORDER BY last_seen_at DESC, id LIMIT ? OFFSET ?`)
      .all(...params, Math.max(1, Math.min(Number(limit) || 100, 500)), Math.max(0, Number(offset) || 0))
      .map(row => proposalFromRow(row));
  }

  function getProposal(id) {
    const row = getProposalRow.get(id);
    if (!row) return null;
    const evidence = db.prepare('SELECT transaction_id, role, transaction_hash FROM regras_proposal_evidence WHERE proposal_id = ? ORDER BY role, transaction_id')
      .all(id).map(item => ({ transactionId: item.transaction_id, role: item.role, transactionHash: item.transaction_hash }));
    return proposalFromRow(row, evidence);
  }

  const readProposalForReview = db.transaction(getProposal);

  const readProposalQueue = db.transaction(() => readNewProposalQueue(db, getStatus, managedRules.listManagedRules));

  const setProposalDecisionsTx = db.transaction(({ proposalIds, status, reason = null, expectedStatuses }) => {
    if (!Array.isArray(proposalIds) || proposalIds.length === 0 || proposalIds.length > 500) fail('proposal decision IDs');
    const ids = proposalIds.map(id => projectId(id, 'proposal decision ID'));
    if (new Set(ids).size !== ids.length) fail('proposal decision IDs');
    const nextStatus = projectEnum(status, new Set(['approved', 'rejected']), 'proposal decision status');
    if (reason !== null && typeof reason !== 'string') fail('proposal decision reason');
    if (!Array.isArray(expectedStatuses) || expectedStatuses.length === 0) fail('proposal expected statuses');
    const expected = new Set(expectedStatuses.map(item => projectEnum(item, PROPOSAL_STATUSES, 'proposal expected status')));
    const proposals = ids.map(id => getProposal(id));
    if (proposals.some(proposal => !proposal)) throw codedError('PROPOSAL_NOT_FOUND', 'Proposal not found for decision');
    if (proposals.some(proposal => !expected.has(proposal.status))) {
      throw codedError('PROPOSAL_STALE', 'Proposal state changed before decision');
    }
    const decidedAt = now();
    const update = db.prepare('UPDATE regras_proposals SET status = ?, decided_at = ?, decision_reason = ? WHERE id = ?');
    for (const id of ids) update.run(nextStatus, decidedAt, reason, id);
    return ids.map(id => getProposal(id));
  });

  /**
   * Applies one human decision to a validated set atomically, so a stale ID
   * never leaves a prefix of the selected batch changed.
   */
  function setProposalDecisions(options) {
    return setProposalDecisionsTx.immediate(options);
  }

  // Approval performed by the apply endpoint is provisional: the external
  // Actual mutation still has to complete before the proposal can become
  // applied. Restore only the exact approved snapshot we created so a later
  // actor cannot be overwritten by compensation.
  const restoreProposalDecisionsTx = db.transaction(({ proposalIds, expectedProposals }) => {
    if (!Array.isArray(proposalIds) || proposalIds.length === 0 || proposalIds.length > 500) {
      fail('proposal restoration IDs');
    }
    const ids = proposalIds.map(proposalId => projectId(proposalId, 'proposal restoration ID'));
    if (new Set(ids).size !== ids.length) fail('proposal restoration IDs');
    if (!Array.isArray(expectedProposals) || expectedProposals.length !== ids.length) {
      throw codedError('PROPOSAL_STALE', 'Expected proposals are invalid for restoration');
    }
    const expectedById = new Map(expectedProposals.map(item => {
      onlyKeys(item, new Set(['id', 'version', 'dependencyHash', 'semanticKey', 'decidedAt']), 'expected proposal restoration');
      if (!Object.prototype.hasOwnProperty.call(item, 'decidedAt')) {
        throw codedError('PROPOSAL_STALE', 'Expected proposal restoration snapshot is missing decidedAt');
      }
      let decidedAt = null;
      if (item.decidedAt !== null) {
        try {
          decidedAt = projectIso(item.decidedAt, 'expected proposal restoration decidedAt');
        } catch {
          throw codedError('PROPOSAL_STALE', 'Expected proposal restoration decidedAt is invalid');
        }
      }
      return [projectId(item.id, 'expected proposal restoration ID'), { ...item, decidedAt }];
    }));
    if (expectedById.size !== ids.length || ids.some(proposalId => !expectedById.has(proposalId))) {
      throw codedError('PROPOSAL_STALE', 'Expected proposals changed for restoration');
    }
    const rows = ids.map(proposalId => {
      const expected = expectedById.get(proposalId);
      const row = getProposalRow.get(proposalId);
      if (!row || row.status !== 'approved' || row.version !== expected.version
        || row.dependency_hash !== projectHash(expected.dependencyHash, 'expected restoration dependency hash')
        || row.semantic_key !== projectHash(expected.semanticKey, 'expected restoration semantic key')
        || row.decided_at !== expected.decidedAt) {
        throw codedError('PROPOSAL_STALE', `Proposal changed before restoration: ${proposalId}`);
      }
      return row;
    });
    const update = db.prepare("UPDATE regras_proposals SET status = 'new', decided_at = NULL, decision_reason = NULL WHERE id = ? AND status = 'approved'");
    for (const row of rows) {
      if (update.run(row.id).changes !== 1) throw codedError('PROPOSAL_STALE', `Proposal changed during restoration: ${row.id}`);
    }
    return ids.map(proposalId => getProposal(proposalId));
  });

  function restoreProposalDecisions(options) {
    return restoreProposalDecisionsTx.immediate(options);
  }

  function projectProposalIds(proposalIds) {
    if (!Array.isArray(proposalIds)) fail('application proposal IDs');
    return proposalIds.map(proposalId => projectId(proposalId, 'application proposal IDs'));
  }

  // Paths, errors, and decision reasons are operational audit fields supplied by
  // trusted worker/application code, not candidate payloads. They intentionally
  // remain free text so backup/rollback diagnostics are preserved.
  const createApplicationTx = db.transaction(({ proposalIds = [], status = 'running', backupPath = null, backupSha256 = null, manifestPath = null } = {}) => {
    const projectedProposalIds = projectProposalIds(proposalIds);
    const projectedStatus = projectEnum(status, APPLICATION_STATUSES, 'application status');
    const projectedBackupSha256 = projectNullableHash(backupSha256, 'application backup SHA-256');
    const projectedBackupPath = projectNullableText(backupPath, 'application backup path');
    const projectedManifestPath = projectNullableText(manifestPath, 'application manifest path');
    const id = crypto.randomUUID();
    const startedAt = now();
    const unresolved = db.prepare("SELECT id, status FROM regras_applications WHERE status IN ('pending','running','rolling_back','rollback_failed') ORDER BY started_at LIMIT 1").get();
    if (unresolved) throw conflictingApplicationError(unresolved);
    db.prepare(`INSERT INTO regras_applications(id, status, proposal_ids_json, backup_path, backup_sha256, manifest_path, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, projectedStatus, json(projectedProposalIds), projectedBackupPath, projectedBackupSha256, projectedManifestPath, startedAt);
    return applicationFromRow(db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(id));
  });

  function createApplication(options = {}) {
    return createApplicationTx.immediate(options);
  }

  /** @param {string} id @param {{status?: string, backupPath?: string | null, backupSha256?: string | null, manifestPath?: string | null, error?: string | null}} options */
  function updateApplication(id, { status, backupPath, backupSha256, manifestPath, error } = {}) {
    const existing = db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(id);
    if (!existing) throw new Error(`Unknown application: ${id}`);
    const nextStatus = status === undefined ? existing.status : projectEnum(status, APPLICATION_STATUSES, 'application status');
    const nextBackupSha256 = backupSha256 === undefined ? existing.backup_sha256 : projectNullableHash(backupSha256, 'application backup SHA-256');
    const nextBackupPath = backupPath === undefined ? existing.backup_path : projectNullableText(backupPath, 'application backup path');
    const nextManifestPath = manifestPath === undefined ? existing.manifest_path : projectNullableText(manifestPath, 'application manifest path');
    const nextError = error === undefined ? existing.error : projectNullableText(error, 'application error');
    const completedAt = ['running', 'pending'].includes(nextStatus) ? existing.completed_at : now();
    db.prepare(`UPDATE regras_applications SET status = ?, backup_path = ?, backup_sha256 = ?, manifest_path = ?, completed_at = ?, error = ? WHERE id = ?`)
      .run(nextStatus, nextBackupPath, nextBackupSha256, nextManifestPath, completedAt, nextError, id);
    return applicationFromRow(db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(id));
  }

  /** Forgets backup and manifest paths whose files retention removed; the SHA-256 stays as audit. */
  function forgetApplicationFiles(id) {
    db.prepare('UPDATE regras_applications SET backup_path = NULL, manifest_path = NULL WHERE id = ?').run(projectId(id, 'application ID'));
    return applicationFromRow(db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(id));
  }

  function getApplication(id) {
    return applicationFromRow(db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(id));
  }

  /** @param {{limit?: number, offset?: number}} options */
  function listApplications({ limit = 100, offset = 0 } = {}) {
    return db.prepare('SELECT * FROM regras_applications ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?')
      .all(Math.max(1, Math.min(Number(limit) || 100, 500)), Math.max(0, Number(offset) || 0))
      .map(applicationFromRow);
  }

  const finalizeApplicationTx = db.transaction((applicationId, expectedProposals) => {
    const application = db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(projectId(applicationId, 'application ID'));
    if (!application) throw codedError('APPLICATION_CONFLICT', `Unknown application: ${applicationId}`);
    if (application.status !== 'running') throw codedError('APPLICATION_CONFLICT', `Application must be running: ${applicationId}`);
    if (!Array.isArray(expectedProposals) || !expectedProposals.length || expectedProposals.length > 500) {
      throw codedError('PROPOSAL_STALE', 'Expected proposals are invalid');
    }
    const expectedIds = expectedProposals.map(item => {
      onlyKeys(item, new Set(['id', 'version', 'dependencyHash', 'semanticKey']), 'expected proposal');
      return projectId(item.id, 'expected proposal ID');
    });
    if (new Set(expectedIds).size !== expectedIds.length || json(expectedIds) !== application.proposal_ids_json) {
      throw codedError('PROPOSAL_STALE', 'Expected proposals changed for application');
    }
    const rows = expectedProposals.map(expected => {
      const row = getProposalRow.get(expected.id);
      if (!row) throw codedError('PROPOSAL_STALE', `Unknown proposal: ${expected.id}`);
      if (row.status !== 'approved' || row.version !== expected.version
        || row.dependency_hash !== projectHash(expected.dependencyHash, 'expected dependency hash')
        || row.semantic_key !== projectHash(expected.semanticKey, 'expected semantic key')) {
        throw codedError('PROPOSAL_STALE', `Proposal version or dependency changed: ${expected.id}`);
      }
      return row;
    });
    const update = db.prepare("UPDATE regras_proposals SET status = 'applied' WHERE id = ? AND status = 'approved'");
    for (const row of rows) {
      if (update.run(row.id).changes !== 1) throw codedError('PROPOSAL_STALE', `Proposal changed during finalization: ${row.id}`);
    }
    db.prepare("UPDATE regras_applications SET status = 'completed', completed_at = ?, error = NULL WHERE id = ? AND status = 'running'")
      .run(now(), applicationId);
    return applicationFromRow(db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(applicationId));
  });

  function finalizeApplication(applicationId, expectedProposals) {
    return finalizeApplicationTx.immediate(applicationId, expectedProposals);
  }

  const finalizeRollbackTx = db.transaction((sourceApplicationId, rollbackApplicationId) => {
    if (sourceApplicationId === rollbackApplicationId) throw new Error('Rollback application must differ from source application');
    const source = db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(projectId(sourceApplicationId, 'source application ID'));
    const rollback = db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(projectId(rollbackApplicationId, 'rollback application ID'));
    if (!source || source.status !== 'completed') throw new Error(`Source application must be completed: ${sourceApplicationId}`);
    if (!rollback || rollback.status !== 'running') throw new Error(`Rollback application must be running: ${rollbackApplicationId}`);
    if (source.proposal_ids_json !== rollback.proposal_ids_json) {
      throw new Error('Rollback proposal selection does not match source application');
    }
    const completedAt = now();
    // Undoing an application is a decision against its rules. A proposal also
    // applied by another completed application still has a live rule.
    db.prepare(`UPDATE regras_proposals SET status = 'rejected', decided_at = ?, decision_reason = 'Aplicação revertida'
      WHERE status = 'applied' AND id IN (SELECT value FROM json_each(?))
      AND id NOT IN (SELECT j.value FROM regras_applications a, json_each(a.proposal_ids_json) j
        WHERE a.status = 'completed' AND a.id <> ?)`)
      .run(completedAt, source.proposal_ids_json, sourceApplicationId);
    db.prepare("UPDATE regras_applications SET status = 'rolled_back', completed_at = ?, error = NULL WHERE id = ?").run(completedAt, sourceApplicationId);
    db.prepare("UPDATE regras_applications SET status = 'completed', completed_at = ?, error = NULL WHERE id = ?").run(completedAt, rollbackApplicationId);
    return {
      source: applicationFromRow(db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(sourceApplicationId)),
      rollback: applicationFromRow(db.prepare('SELECT * FROM regras_applications WHERE id = ?').get(rollbackApplicationId)),
    };
  });

  function finalizeRollback(sourceApplicationId, rollbackApplicationId) {
    return finalizeRollbackTx.immediate(sourceApplicationId, rollbackApplicationId);
  }

  const getStatus = () => readProposalStatus(db, lastSuccessfulRun);

  return {
    dbPath, enqueueAnalysis, enqueueAnalysisInWindow, claimAnalysisJob, recoverInterruptedJobs, failAnalysisJob,
    hasAnalysisJobInWindow, hasPendingAnalysisJob,
    beginRun, completeRun, lastSuccessfulRun,
    mergeCandidates, listProposals, getProposal, readProposalForReview, readProposalQueue, setProposalDecisions, restoreProposalDecisions,
    createApplication, updateApplication, finalizeApplication, finalizeRollback,
    getApplication, listApplications, forgetApplicationFiles, getStatus, ...aiCategorizationMethods(db), ...managedRules,
    close: () => (proprio ? db.close() : undefined),
  };
}

module.exports = { createProposalStore, projectRegularTemplate };
