'use strict';
// @ts-check

// Composition boundary for the supervised, read-only discovery pass. This
// module never calls a mutating Actual SDK method: it produces store proposals
// for later human-approved application only.

const { MIN_CONCORDANT_TRANSACTIONS, HIGH_CONFIDENCE_TRANSACTIONS, semanticHash, validateManagedRule } = require('./domain.js');
const { detectPreCandidates } = require('./detect-pre.js');
const { detectRegularCandidates } = require('./detect-regular.js');
const { detectPayeeCandidates } = require('./detect-payee.js');
const {
  evaluateCandidates, retireUnmaterializable, evaluateManagedRuleDrift, evaluateConsolidations, sameContentRule,
} = require('./evaluate.js');
const { evaluatePayeeCandidates } = require('./evaluate-payee.js');
const { readHistorySnapshot, snapshotFingerprint } = require('./snapshot.js');

function hasActualRuleId(rule) {
  return rule?.id !== null && rule?.id !== undefined && String(rule.id).length > 0;
}

/**
 * Establishes the baseline for rules that predate managed application. This
 * deliberately runs only before the first successful analysis: re-adopting a
 * current rule would turn a manual edit into the new baseline and conceal
 * drift, even when the original baseline contained no safe rules.
 *
 * @param {Record<string, any>} snapshot
 * @param {{adoptManagedRules: (rules: Array<any>) => number}} store
 * @param {boolean} [hasPriorSuccessfulRun]
 */
function adoptInitialManagedRules(snapshot, store, hasPriorSuccessfulRun = false) {
  if (hasPriorSuccessfulRun) return 0;
  const rules = (snapshot?.rules || []).flatMap(rule => {
    const validation = validateManagedRule(rule);
    if (!validation.ok || !hasActualRuleId(rule)) return [];
    const hash = semanticHash(rule);
    return [{
      semanticKey: hash,
      actualRuleId: String(rule.id),
      kind: validation.kind,
      semanticHash: hash,
      source: 'initial',
      rule,
    }];
  });
  return rules.length ? store.adoptManagedRules(rules) : 0;
}

/**
 * Stores the shape of adopted rules that predate it, from the live rule with
 * the same content. A rule already gone has nothing left to record.
 *
 * @param {Record<string, any>} snapshot
 * @param {{listManagedRules: () => Array<any>, recordManagedRuleShapes: (items: Array<any>) => number}} store
 */
function recordMissingManagedShapes(snapshot, store) {
  const items = store.listManagedRules().filter(managed => !managed.rule).flatMap(managed => {
    const rule = sameContentRule(managed, snapshot?.rules);
    return rule ? [{ actualRuleId: managed.actualRuleId, rule }] : [];
  });
  return items.length ? store.recordManagedRuleShapes(items) : 0;
}

/**
 * Reads one immutable Actual snapshot and persists only sanitized proposal
 * data. A failed evaluation does not merge candidates, so previously stored
 * proposals remain untouched.
 *
 * @param {{store: any, api: any, job: {source: string, force: boolean}, now?: Date}} options
 */
async function runImportRuleAnalysis({ store, api, job, now = new Date() }) {
  const snapshot = await readHistorySnapshot({ api, now });
  const snapshotHash = semanticHash({
    snapshot: snapshotFingerprint(snapshot),
    detectorPolicy: {
      minConcordantTransactions: MIN_CONCORDANT_TRANSACTIONS,
      highConfidenceTransactions: HIGH_CONFIDENCE_TRANSACTIONS,
    },
  });
  const previous = store.lastSuccessfulRun();
  const eligibleTransactionCount = snapshot.transactions.filter(transaction => transaction.eligible).length;
  const run = store.beginRun(job, snapshotHash, eligibleTransactionCount);
  try {
    if (!job.force && previous?.snapshotHash === snapshotHash) {
      store.completeRun(run.id, { status: 'unchanged' });
      return { status: 'unchanged', proposalsNew: 0 };
    }
    adoptInitialManagedRules(snapshot, store, Boolean(previous));
    recordMissingManagedShapes(snapshot, store);
    const candidates = [...detectPreCandidates(snapshot), ...detectRegularCandidates(snapshot)];
    const evaluated = evaluateCandidates(candidates, snapshot, { aiCategories: store.aiCategoriesByTransaction() });
    retireUnmaterializable(evaluated, snapshot);
    const payees = evaluatePayeeCandidates(detectPayeeCandidates(snapshot), snapshot);
    const drift = evaluateManagedRuleDrift(snapshot, store.listManagedRules());
    const consolidations = evaluateConsolidations(snapshot);
    const summary = store.mergeCandidates(run.id, [...evaluated, ...payees, ...drift, ...consolidations]);
    store.completeRun(run.id, { status: 'completed' });
    return { status: 'completed', ...summary };
  } catch (error) {
    store.completeRun(run.id, { status: 'failed', error: String(error?.message || error) });
    throw error;
  }
}

module.exports = { runImportRuleAnalysis, adoptInitialManagedRules };
