'use strict';
// @ts-check

// This module is deliberately read-only. It evaluates in-memory materialized
// candidates, then returns the store-safe template/reference form only.

const {
  normalizeText,
  nativeText,
  isFreeText,
  isTransferLike,
  conditionMatches,
  ruleMatches,
  semanticHash,
  validateManagedRule,
  classifyConfidence,
} = require('./domain.js');
const { transactionHash, materializeStoredRule } = require('./snapshot.js');
const { ruleCovers, ruleMatchesRow } = require('./coverage.js');
const { mergeTarget, findConsolidations } = require('./consolidation.js');
const { scheduleCategoryIds } = require('../schedule-split.js');

const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 };

// Rules the Automação can manage are the ones it prefers to keep.
function isManageable(rule) {
  return validateManagedRule(rule).ok;
}

const METRIC_KEYS = new Set([
  'occurrences', 'recentOccurrences', 'onBudgetMatches', 'offBudgetExposure',
  'uncategorizedMatches', 'positiveCount', 'aiPositiveCount', 'contradictoryCount', 'scheduleMatches',
  'hasScheduleImpact', 'hasBlockingConflict', 'consistency', 'distribution',
]);

function id(value) {
  return value === null || value === undefined ? null : String(value);
}

function sortById(items) {
  return [...items].sort((left, right) => String(left?.id ?? '').localeCompare(String(right?.id ?? ''), 'en'));
}

function stableRule(rule) {
  if (!rule || typeof rule !== 'object') return rule;
  const copy = structuredClone(rule);
  delete copy.id;
  return copy;
}

function ruleHash(rule) {
  return semanticHash(stableRule(rule));
}

function action(rule) {
  return rule?.actions?.[0] || null;
}

function kindOf(rule) {
  const validation = validateManagedRule(rule);
  return validation.ok ? validation.kind : null;
}

function conditionsByField(rule) {
  const values = new Map();
  for (const condition of rule?.conditions || []) {
    if (condition.field === 'account' && condition.op === 'onBudget') continue;
    const list = values.get(condition.field) || [];
    list.push(condition);
    values.set(condition.field, list);
  }
  return values;
}

/** @returns {'yes'|'no'|'maybe'} whether one value can satisfy both conditions */
function valuesCanIntersect(left, right) {
  const verdict = matched => (matched ? 'yes' : 'no');
  if (left.op === 'is' && right.op === 'is') return verdict(isFreeText(left) ? nativeText(left.value) === nativeText(right.value) : left.value === right.value);
  if (left.op === 'is' && right.op === 'oneOf') return verdict(right.value.includes(left.value));
  if (left.op === 'oneOf' && right.op === 'is') return verdict(left.value.includes(right.value));
  if (left.op === 'oneOf' && right.op === 'oneOf') return verdict(left.value.some(value => right.value.includes(value)));
  if (left.op === 'contains' && right.op === 'is') return verdict(normalizeText(right.value).includes(normalizeText(left.value)));
  if (left.op === 'is' && right.op === 'contains') return verdict(normalizeText(left.value).includes(normalizeText(right.value)));
  if (left.op === 'contains' && right.op === 'contains') {
    const leftText = normalizeText(left.value);
    const rightText = normalizeText(right.value);
    if (leftText.includes(rightText) || rightText.includes(leftText)) return 'yes';
  }
  return 'maybe';
}

function fieldVerdict(leftConditions, rightConditions) {
  let result = 'yes';
  for (const leftCondition of leftConditions) {
    const verdicts = rightConditions.map(rightCondition => valuesCanIntersect(leftCondition, rightCondition));
    if (verdicts.includes('yes')) continue;
    if (!verdicts.includes('maybe')) return 'no';
    result = 'maybe';
  }
  return result;
}

// The onBudget guard is on every managed rule and says nothing about overlap.
// Conditions alone prove overlap only when every other condition of both rules
// sits on a shared field that one value can satisfy; anything less depends on
// what a transaction actually carries.
/** @returns {'disjoint'|'overlap'|'unknown'} */
function structuralIntersection(left, right) {
  const leftFields = conditionsByField(left);
  const rightFields = conditionsByField(right);
  let proven = leftFields.size === rightFields.size;
  for (const [field, leftConditions] of leftFields) {
    const rightConditions = rightFields.get(field);
    if (!rightConditions) { proven = false; continue; }
    const verdict = fieldVerdict(leftConditions, rightConditions);
    if (verdict === 'no') return 'disjoint';
    if (verdict === 'maybe') proven = false;
  }
  return proven ? 'overlap' : 'unknown';
}

// Without a structural proof, two rules collide only if some history row
// already satisfies both: a PRE on imported_payee and another on notes share
// no field, and treating them as colliding blocked every PRE against every
// managed PRE with a different target.
function rulesIntersect(candidate, existing, candidateMatches) {
  const kind = kindOf(candidate);
  if (kind !== kindOf(existing)) return false;
  const structural = structuralIntersection(candidate, existing);
  if (structural !== 'unknown') return structural === 'overlap';
  return candidateMatches.some(row => matchesHistoryRule(row, existing, kind));
}

// Actual's read-only snapshot deliberately uses explicit *_id names. The rule
// matcher speaks Actual rule field names, so adapt only at this boundary.
function simulationRow(row) {
  return {
    ...row,
    payee: row?.payee ?? row?.payee_id ?? null,
    category: row?.category ?? row?.category_id ?? null,
  };
}

function matchesRule(row, rule, options) {
  return ruleMatches(simulationRow(row), rule, options);
}

function targetExists(snapshot, kind, targetId) {
  if (kind === 'pre') return (snapshot?.payees || []).some(payee => id(payee.id) === id(targetId) && !payee.tombstone);
  return (snapshot?.categories || []).some(category => id(category.id) === id(targetId)
    && !category.tombstone && !category.hidden && !category.groupHidden && !category.group_hidden
    && !category.isIncome && !category.is_income);
}

function safeMetrics(candidateMetrics) {
  const metrics = {};
  for (const [key, value] of Object.entries(candidateMetrics || {})) {
    if (METRIC_KEYS.has(key)) metrics[key] = structuredClone(value);
  }
  return metrics;
}

// The anchor transaction comes first: a PRE proposal can only be materialized
// from the hash of the transaction its predicate was extracted from.
function compactEvidence(evidence, anchorId = null) {
  const result = [];
  const used = new Set();
  const ordered = [...evidence.filter(ref => ref?.transactionId === anchorId),
    ...evidence.filter(ref => ref?.transactionId !== anchorId)];
  for (const role of ['positive', 'contradictory']) {
    for (const ref of ordered) {
      if (ref?.role !== role || used.has(`${ref.transactionId}\u0000${role}`)) continue;
      result.push({ transactionId: ref.transactionId, role, transactionHash: ref.transactionHash });
      used.add(`${ref.transactionId}\u0000${role}`);
      if (result.filter(item => item.role === role).length === 3) break;
    }
  }
  return result;
}

function historyConditionApplies(condition, kind) {
  return !(kind === 'regular' && condition.field === 'category' && condition.op === 'is' && condition.value === null);
}

function matchesHistoryRule(row, rule, kind, options = {}) {
  const simulated = simulationRow(row);
  return rule.conditions.every(condition => !historyConditionApplies(condition, kind)
    || conditionMatches(simulated, condition, options));
}

function voteFor(kind, targetId, row) {
  const value = kind === 'pre' ? row.payee_id : row.category_id;
  if (!value) return null;
  return { row, role: value === targetId ? 'positive' : 'contradictory', value };
}

function dateMs(value) {
  const int = Number(value);
  if (Number.isSafeInteger(int) && int >= 10000101 && int <= 99991231) {
    return Date.UTC(Math.floor(int / 10000), Math.floor(int / 100) % 100 - 1, int % 100);
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : NaN;
}

function recentVoteCount(votes, snapshot) {
  const rowDates = votes.map(vote => dateMs(vote.row.date)).filter(Number.isFinite);
  if (!rowDates.length) return 0;
  const readAt = Date.parse(snapshot?.readAt || '');
  const reference = Number.isFinite(readAt) ? readAt : Math.max(...rowDates);
  const cutoff = new Date(reference);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  return votes.filter(vote => dateMs(vote.row.date) >= cutoff.getTime()).length;
}

function distribution(votes) {
  const counts = new Map();
  for (const vote of votes) counts.set(vote.value, (counts.get(vote.value) || 0) + 1);
  return [...counts].map(([targetId, count]) => ({ targetId, count }))
    .sort((left, right) => right.count - left.count || String(left.targetId).localeCompare(String(right.targetId), 'en'));
}

// The SDK schedule (`getSchedules`) carries no category: it lives in the
// `category set` actions of the schedule's own rule, which `getRules` returns —
// one per child when the rule splits the payment.
function scheduleCategoriesByRuleId(rules) {
  return new Map((rules || []).map(rule => [id(rule?.id), scheduleCategoryIds(rule?.actions || []).map(id)]));
}

function scheduleFields(schedule, categoriesByRuleId) {
  return {
    id: id(schedule?.id),
    payee: id(schedule?.payee),
    categories: categoriesByRuleId.get(id(schedule?.rule)) ?? [],
    nextDate: schedule?.next_date ?? null,
    completed: Boolean(schedule?.completed),
  };
}

function candidatePayee(rule) {
  return rule?.conditions?.find(condition => condition.field === 'payee' && condition.op === 'is')?.value ?? null;
}

function hasExecutableOptions(item) {
  return item?.hasOptions === true || (item?.options !== null && item?.options !== undefined
    && (typeof item.options !== 'object' || Array.isArray(item.options) || Object.keys(item.options).length > 0));
}

function ruleHasExecutableOptions(rule) {
  return [...(rule?.conditions || []), ...(rule?.actions || [])].some(hasExecutableOptions);
}

function legacyRegularBinding(rule) {
  if (!rule || (rule.stage ?? null) !== null || rule.conditionsOp !== 'and'
      || rule.conditions?.length !== 1 || rule.actions?.length !== 1) return null;
  const condition = rule.conditions[0];
  const targetAction = rule.actions[0];
  if (condition?.field !== 'payee' || condition.op !== 'is' || condition.value === null || condition.value === undefined
      || targetAction?.field !== 'category' || targetAction.op !== 'set'
      || targetAction.value === null || targetAction.value === undefined) return null;
  return { payeeId: id(condition.value), categoryId: id(targetAction.value), safe: !ruleHasExecutableOptions(rule) };
}

// A REGULAR only fills an empty category, so a schedule collides with it only
// when the schedule's rule sets a different one. A schedule without category
// gets exactly what the proposal intends; a completed one posts nothing. A PRE
// sets payees, and a schedule's payee says nothing about which imports it owns.
function evaluateSchedules(rule, kind, targetId, schedules, rules) {
  if (kind !== 'regular') return [];
  const impacts = [];
  const payee = candidatePayee(rule);
  const categoriesByRuleId = scheduleCategoriesByRuleId(rules);
  for (const schedule of sortById(schedules || [])) {
    const current = scheduleFields(schedule, categoriesByRuleId);
    if (!current.id || current.completed) continue;
    const other = current.categories.find(category => category !== id(targetId));
    if (current.payee === id(payee) && other !== undefined) {
      impacts.push({ id: current.id, currentPayee: current.payee, currentCategory: other, nextDate: current.nextDate });
    }
  }
  return impacts;
}

// A category the AI wrote without review is its guess, not a decision: while
// the transaction still carries it, the vote is the AI's. A rule sustained
// mostly by such votes would turn that guess into a permanent rule.
function aiPositiveCount(kind, positives, aiCategories) {
  if (kind !== 'regular') return 0;
  return positives.filter(vote => aiCategories.get(id(vote.row.id)) === id(vote.row.category_id)).length;
}

function capAiSustained(confidence, aiPositives, positives) {
  return confidence === 'high' && aiPositives * 2 > positives ? 'medium' : confidence;
}

function conflict(code, options = {}) {
  return {
    code,
    ...(options.entityId ? { entityId: options.entityId } : {}),
    ...(options.relatedEntityId ? { relatedEntityId: options.relatedEntityId } : {}),
    ...(options.count !== undefined ? { count: options.count } : {}),
    blocking: Boolean(options.blocking),
    ...(options.dependencyHash ? { dependencyHash: options.dependencyHash } : {}),
  };
}

function uniqueConflicts(conflicts) {
  const byKey = new Map();
  for (const item of conflicts) {
    const key = `${item.code}\u0000${item.entityId || ''}\u0000${item.relatedEntityId || ''}\u0000${item.blocking}`;
    if (!byKey.has(key)) byKey.set(key, item);
  }
  return [...byKey.values()].sort((left, right) => `${left.code}\u0000${left.entityId || ''}`.localeCompare(`${right.code}\u0000${right.entityId || ''}`, 'en'));
}

// How one existing rule relates to the candidate: null (unrelated), coverage
// of the same assignment, or a blocking overlap.
function classifyExistingRule(rule, kind, target, existing, protectedMatches) {
  if (ruleCovers(existing, rule)) return { code: 'managed_rule', covered: true };
  const legacyBinding = kind === 'regular' ? legacyRegularBinding(existing) : null;
  if (legacyBinding && legacyBinding.payeeId === id(candidatePayee(rule))) {
    const covered = legacyBinding.safe && legacyBinding.categoryId === id(target);
    return covered ? { code: 'managed_rule', covered: true } : { code: 'overlap', covered: false };
  }
  const existingValidation = validateManagedRule(existing);
  if (!existingValidation.ok || existingValidation.kind !== kind) return null;
  const sameField = action(existing)?.field === action(rule)?.field;
  if (ruleHasExecutableOptions(existing) && sameField && rulesIntersect(rule, existing, protectedMatches)) {
    return { code: 'overlap', covered: false };
  }
  if (ruleHash(rule) === ruleHash(existing)) return { code: 'managed_rule', covered: true };
  if (sameField && action(existing)?.value !== action(rule)?.value && rulesIntersect(rule, existing, protectedMatches)) {
    return { code: 'overlap', covered: false };
  }
  return null;
}

function existingRuleConflicts(rule, kind, target, rules, protectedMatches) {
  const conflicts = [];
  const overlappingRuleHashes = [];
  let coverage = null;
  for (const existing of sortById(rules)) {
    const relation = classifyExistingRule(rule, kind, target, existing, protectedMatches);
    if (!relation) continue;
    const existingHash = semanticHash(existing);
    if (relation.covered) coverage = 'covered';
    conflicts.push(conflict(relation.code, { entityId: id(existing.id), blocking: !relation.covered, dependencyHash: existingHash }));
    overlappingRuleHashes.push(existingHash);
  }
  return { coverage, conflicts, overlappingRuleHashes };
}

function evaluateCandidate(candidate, snapshot, aiCategories) {
  const rule = candidate?.rule;
  const validation = validateManagedRule(rule);
  const conflicts = [];
  if (!validation.ok) {
    conflicts.push(conflict('invalid_rule', { blocking: true, dependencyHash: semanticHash({ reason: validation.reason, rule }) }));
    return {
      kind: candidate?.kind, origin: candidate?.origin || 'detector', semanticKey: candidate?.semanticKey || semanticHash(rule),
      ruleTemplate: structuredClone(candidate?.ruleTemplate), predicateRef: structuredClone(candidate?.predicateRef),
      status: 'conflict', confidence: 'low', metrics: {
        ...safeMetrics(candidate?.metrics), hasBlockingConflict: true,
      }, conflicts, evidence: [], dependencyHash: semanticHash({ rule, conflicts }), evidenceSignature: semanticHash([]),
    };
  }

  const kind = validation.kind;
  const target = action(rule)?.value;
  const transactions = snapshot?.transactions || [];
  const protectedMatches = transactions.filter(row => row?.eligible === true && !isTransferLike(row) && matchesHistoryRule(row, rule, kind));
  const guardedOffBudget = transactions.filter(row => Number(row?.offbudget) !== 0 && !isTransferLike(row) && matchesRule(row, rule));
  const unguardedOffBudget = transactions.filter(row => Number(row?.offbudget) !== 0 && !isTransferLike(row)
    && matchesHistoryRule(row, rule, kind, { ignoreBudgetGuard: true }));
  const votes = protectedMatches.map(row => voteFor(kind, target, row)).filter(Boolean);
  const potentialImpactMatches = protectedMatches.length - votes.length;

  if (!targetExists(snapshot, kind, target)) {
    conflicts.push(conflict('target_missing', { entityId: id(target) || 'missing-target', blocking: true, dependencyHash: semanticHash({ kind, target }) }));
  }
  if (guardedOffBudget.length) {
    conflicts.push(conflict('off_budget', { count: guardedOffBudget.length, blocking: true, dependencyHash: semanticHash(guardedOffBudget.map(transactionHash)) }));
  }
  const existingRules = existingRuleConflicts(rule, kind, target, snapshot?.rules || [], protectedMatches);
  conflicts.push(...existingRules.conflicts);
  const { coverage, overlappingRuleHashes } = existingRules;
  // One rule per destination: a proposal whose group already has a rule adds
  // its alternative to that rule instead of creating another.
  const extendsRule = coverage ? null : mergeTarget(rule, snapshot?.rules || [], isManageable);
  if (extendsRule) {
    const extendsHash = semanticHash(extendsRule);
    conflicts.push(conflict('extends', { entityId: id(extendsRule.id), blocking: false, dependencyHash: extendsHash }));
    overlappingRuleHashes.push(extendsHash);
  }

  const impacts = evaluateSchedules(rule, kind, target, snapshot?.schedules || [], snapshot?.rules || []);
  for (const impact of impacts) {
    conflicts.push(conflict('schedule', {
      entityId: impact.id, relatedEntityId: impact.currentCategory, blocking: true,
      dependencyHash: semanticHash({ id: impact.id, payee: impact.currentPayee, category: impact.currentCategory, nextDate: impact.nextDate }),
    }));
  }

  const compactedConflicts = uniqueConflicts(conflicts);
  const evidence = compactEvidence(votes.map(vote => ({
    transactionId: vote.row.id, role: vote.role, transactionHash: transactionHash(vote.row),
  })), candidate.predicateRef?.transactionId);
  const positives = votes.filter(vote => vote.role === 'positive');
  const contradictory = votes.filter(vote => vote.role === 'contradictory');
  const aiPositives = aiPositiveCount(kind, positives, aiCategories);
  const metrics = {
    occurrences: votes.length,
    consistency: votes.length ? positives.length / votes.length : 0,
    recentOccurrences: recentVoteCount(votes, snapshot),
    onBudgetMatches: protectedMatches.length,
    offBudgetExposure: guardedOffBudget.length,
    ...(kind === 'regular' ? { uncategorizedMatches: potentialImpactMatches } : {}),
    positiveCount: positives.length,
    ...(aiPositives > 0 ? { aiPositiveCount: aiPositives } : {}),
    contradictoryCount: contradictory.length,
    scheduleMatches: impacts.length,
    hasScheduleImpact: impacts.length > 0,
    hasBlockingConflict: compactedConflicts.some(item => item.blocking),
    distribution: distribution(votes),
  };
  const blocking = metrics.hasBlockingConflict;
  const dependencyHash = semanticHash({
    rule, matchedTransactionHashes: protectedMatches.map(transactionHash).sort(), overlappingRuleHashes: overlappingRuleHashes.sort(),
    affectedScheduleHashes: impacts.map(impact => semanticHash({ id: impact.id, payee: impact.currentPayee, category: impact.currentCategory, nextDate: impact.nextDate })).sort(),
  });
  return {
    kind, origin: candidate.origin || 'detector', status: blocking ? 'conflict' : coverage ? 'obsolete' : 'new',
    confidence: capAiSustained(classifyConfidence({ ...metrics, conflicts: compactedConflicts.filter(item => item.blocking) }),
      aiPositives, positives.length),
    ruleTemplate: structuredClone(candidate.ruleTemplate), predicateRef: structuredClone(candidate.predicateRef),
    semanticKey: candidate.semanticKey || semanticHash(rule), metrics, conflicts: compactedConflicts,
    dependencyHash, evidenceSignature: semanticHash(evidence), evidence,
    ...(coverage ? { coverage } : {}),
    potentialImpactMatches,
    unguardedOffBudgetMatches: unguardedOffBudget.length,
  };
}

/**
 * Evaluates detector candidates without applying or persisting anything.
 * @param {Array<Record<string, any>>} candidates
 * @param {Record<string, any>} snapshot
 * @param {{aiCategories?: Map<string, string>}} [options] transaction ID → category the AI wrote without review
 * @returns {Array<any>}
 */
function evaluateCandidates(candidates, snapshot, { aiCategories = new Map() } = {}) {
  const list = [...(candidates || [])];
  const evaluated = list.map(candidate => evaluateCandidate(candidate, snapshot, aiCategories));
  absorbCoveredCandidates(list, evaluated);
  return evaluated.sort((left, right) => String(left.semanticKey || '').localeCompare(String(right.semanticKey || ''), 'en'));
}

// A new proposal another new proposal of at least the same confidence already
// covers would only create a repeated rule. Between two that cover each other
// the lower semantic key stays.
function absorbCoveredCandidates(candidates, evaluated) {
  evaluated.forEach((item, index) => {
    if (item.status !== 'new') return;
    const covered = candidates.some((candidate, otherIndex) => {
      const other = evaluated[otherIndex];
      if (otherIndex === index || other.status !== 'new'
        || CONFIDENCE_RANK[other.confidence] < CONFIDENCE_RANK[item.confidence]
        || !ruleCovers(candidate.rule, candidates[index].rule)) return false;
      return !ruleCovers(candidates[index].rule, candidate.rule) || other.semanticKey < item.semanticKey;
    });
    if (covered) {
      item.status = 'obsolete';
      item.coverage = 'covered';
    }
  });
}

// A PRE proposal whose predicate no longer re-extracts from its anchor cannot be
// reviewed or applied, so it must not keep counting as a new proposal.
function retireUnmaterializable(evaluated, snapshot) {
  for (const item of evaluated) {
    if (item.status !== 'new' || !item.predicateRef?.transactionId) continue;
    const anchor = item.evidence.find(ref => ref.transactionId === item.predicateRef?.transactionId);
    const rule = anchor && materializeStoredRule(snapshot, item.ruleTemplate,
      { ...item.predicateRef, transactionHash: anchor.transactionHash });
    if (!rule) item.status = 'obsolete';
  }
}

function consolidationKind(rule) {
  if (rule.actions.every(action => action.field === 'payee')) return 'pre';
  return rule.actions.every(action => action.field === 'category') ? 'regular' : null;
}

/**
 * One proposal per rule that stays when the live rules become one rule per
 * destination: it takes the alternatives of the rules merged into it, and
 * those — plus the ones it already covers — go. Store-safe: IDs and hashes
 * only; the alternatives are recomputed from the snapshot whenever shown or
 * applied.
 * @param {Record<string, any>} snapshot
 * @returns {Array<any>}
 */
function evaluateConsolidations(snapshot) {
  const rules = snapshot?.rules || [];
  const rows = snapshot?.transactions || [];
  const livePayeeIds = new Set((snapshot?.payees || []).filter(payee => !payee.tombstone).map(payee => String(payee.id)));
  return findConsolidations(rules, rows, isManageable, livePayeeIds).flatMap(plan => {
    const kind = consolidationKind(plan.keeper);
    if (!kind) return [];
    const removed = plan.removes.map(item => ({ id: id(item.rule.id), hash: semanticHash(item.rule) }))
      .sort((left, right) => left.id.localeCompare(right.id, 'en'));
    const ruleTemplate = {
      type: 'consolidateRules', keeperRuleId: id(plan.keeper.id), keeperHash: semanticHash(plan.keeper),
      afterHash: plan.after ? semanticHash(plan.after) : null,
      removedRuleIds: removed.map(item => item.id), removedHashes: removed.map(item => item.hash),
    };
    const reach = [plan.after || plan.keeper, ...plan.removes.map(item => item.rule)];
    const matches = rows.filter(row => row?.eligible === true && reach.some(rule => ruleMatchesRow(row, rule) === true)).length;
    const semanticKey = semanticHash({ namespace: 'actualplus:consolidation:v1', ...ruleTemplate });
    return [{
      kind, origin: 'consolidation', status: 'new', confidence: 'high', semanticKey, ruleTemplate,
      predicateRef: { transactionId: null, field: 'rule', extractor: 'literal', valueHash: ruleTemplate.keeperHash },
      metrics: {
        occurrences: matches, consistency: 1, recentOccurrences: 0, onBudgetMatches: matches, offBudgetExposure: 0,
        positiveCount: 0, contradictoryCount: 0, scheduleMatches: 0, hasScheduleImpact: false, hasBlockingConflict: false,
      },
      conflicts: [], evidence: [], dependencyHash: semanticKey, evidenceSignature: semanticHash([]),
    }];
  });
}

/**
 * The live rule with the adopted content, under its own ID or a new one. The
 * adopted hash includes the Actual ID, so the candidate borrows it to compare.
 * @param {{actualRuleId: string, semanticHash: string}} managed
 * @param {Array<any>} rules
 */
function sameContentRule(managed, rules) {
  const sameContent = rule => semanticHash({ ...rule, id: managed.actualRuleId }) === managed.semanticHash;
  return (rules || []).find(sameContent) || null;
}

// A deleted watched rule whose work a live rule does — recreated with the same
// content, or merged into a rule with alternatives — lost nothing. Proven from
// the stored shape; a shape whose text was not kept proves nothing.
function stillCovered(managed, rules) {
  if (sameContentRule(managed, rules)) return true;
  return Boolean(managed.rule) && (rules || []).some(rule => ruleCovers(rule, managed.rule));
}

/**
 * Finds manual edits to rules previously adopted by ActualPlus. A deleted rule
 * whose work a live rule still does is not drift.
 * @returns {Array<any>}
 */
function evaluateManagedRuleDrift(snapshot, managedRules) {
  const currentById = new Map((snapshot?.rules || []).map(rule => [id(rule.id), rule]));
  return sortById(managedRules || []).flatMap(managed => {
    const rule = currentById.get(id(managed.actualRuleId));
    if (rule && semanticHash(rule) === managed.semanticHash) return [];
    if (!rule && stillCovered(managed, snapshot?.rules)) return [];
    const validation = rule ? validateManagedRule(rule) : { ok: false };
    const structuralState = !rule ? 'missing' : validation.ok && validation.kind === managed.kind ? 'valid' : 'invalid';
    const currentHash = rule ? semanticHash(rule) : semanticHash({ type: 'managedRuleDrift', actualRuleId: managed.actualRuleId, structuralState });
    const conflicts = [conflict('drift', {
      entityId: id(managed.actualRuleId), blocking: true,
      dependencyHash: semanticHash({ expected: managed.semanticHash, actual: currentHash }),
    })];
    if (structuralState === 'invalid') conflicts.push(conflict('invalid_rule', { entityId: id(managed.actualRuleId), blocking: true, dependencyHash: currentHash }));
    const metrics = {
      occurrences: 0, consistency: 0, recentOccurrences: 0, onBudgetMatches: 0, offBudgetExposure: 0,
      positiveCount: 0, contradictoryCount: 0, scheduleMatches: 0, hasScheduleImpact: false, hasBlockingConflict: true,
    };
    const ruleTemplate = {
      type: 'managedRuleDrift', actualRuleId: id(managed.actualRuleId), managedKind: managed.kind,
      expectedSemanticHash: managed.semanticHash, currentSemanticHash: currentHash, structuralState,
    };
    const driftSemanticKey = semanticHash({
      namespace: 'actualplus:managed-rule-drift:v1', actualRuleId: ruleTemplate.actualRuleId,
      managedKind: ruleTemplate.managedKind, expectedSemanticHash: ruleTemplate.expectedSemanticHash,
      currentSemanticHash: ruleTemplate.currentSemanticHash,
    });
    return [{
      kind: managed.kind, origin: 'drift', status: 'conflict', confidence: 'low', semanticKey: driftSemanticKey,
      ruleTemplate, predicateRef: { transactionId: null, field: 'rule', extractor: 'literal', valueHash: currentHash },
      metrics, conflicts: uniqueConflicts(conflicts), evidence: [],
      dependencyHash: semanticHash({ managed: managed.semanticHash, actual: currentHash, structuralState }),
      evidenceSignature: semanticHash([]),
    }];
  });
}

module.exports = {
  evaluateCandidates, retireUnmaterializable, evaluateManagedRuleDrift, evaluateConsolidations, sameContentRule, matchesHistoryRule, isManageable,
  simulationRow, historyConditionApplies,
};
