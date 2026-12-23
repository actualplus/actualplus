'use strict';
// @ts-check

// Small daemon-facing façade. Stored PRE predicates become materializable only
// when an evidence hash is joined into a short-lived in-memory reference;
// REGULAR predicates are already safe IDs and are verified against their hash.

const { createProposalStore, projectRegularTemplate } = require('./store.js');
const { materializeStoredRule } = require('./snapshot.js');
const { runImportRuleAnalysis, adoptInitialManagedRules } = require('./analyze.js');
const { applyApprovedProposals, rollbackApplication } = require('./application.js');
const { createVerifiedBudgetBackup, captureProtectedState, createManifestWriter } = require('./backup.js');

function projectedRegularTemplate(proposal) {
  try {
    return projectRegularTemplate(proposal.ruleTemplate, proposal.predicateRef);
  } catch {
    return null;
  }
}

function materializeProposalRule(snapshot, proposal) {
  let ruleTemplate = proposal?.ruleTemplate;
  if (proposal?.kind === 'regular') {
    const projection = projectedRegularTemplate(proposal);
    if (!projection) return null;
    if (projection.predicateRef.transactionId === null) return projection.template;
    ruleTemplate = projection.template;
  } else if (proposal?.kind !== 'pre') return null;
  const predicateRef = proposal.predicateRef;
  const evidence = (proposal.evidence || []).find(item => item?.transactionId === predicateRef?.transactionId);
  if (!predicateRef || !evidence?.transactionHash) return null;
  return materializeStoredRule(snapshot, ruleTemplate, {
    ...predicateRef,
    transactionHash: evidence.transactionHash,
  });
}

/**
 * Records which transactions the AI categorized without review, so a category
 * rule cannot reach high confidence on the AI's own guesses. A dry-run wrote
 * nothing and records nothing.
 *
 * @param {{applied: Array<{id: string, categoryId: string}>, dryRun: boolean}} result from `applyCategorizations`
 * @param {{dbPath?: string}} [options]
 * @returns {number} transactions recorded
 */
function recordAiCategorizations(result, { dbPath } = {}) {
  if (result.dryRun || result.applied.length === 0) return 0;
  const store = createProposalStore({ dbPath });
  try {
    return store.recordAiCategorizations(result.applied.map(item => ({ transactionId: item.id, categoryId: item.categoryId })));
  } finally {
    store.close();
  }
}

module.exports = {
  createProposalStore,
  recordAiCategorizations,
  runImportRuleAnalysis,
  adoptInitialManagedRules,
  materializeProposalRule,
  applyApprovedProposals,
  rollbackApplication,
  createVerifiedBudgetBackup,
  captureProtectedState,
  createManifestWriter,
};
