'use strict';
// @ts-check

const {
  ON_BUDGET,
  CATEGORY_EMPTY,
  MIN_CONCORDANT_TRANSACTIONS,
  isTransferLike,
  nativeText,
  semanticHash,
} = require('./domain.js');
const { isGenericFinancialDescription } = require('./detect-pre.js');

// Below this share of the payee's categorized rows the payee has no dominant
// category, and its fixed descriptions are the better key (same floor as the
// history-based suggestion).
const DOMINANT_SHARE = 0.6;

function isVisibleCategory(row) {
  return Boolean(row.category_id) && !row.category_hidden && !row.group_hidden
    && !row.is_income && !isTransferLike(row);
}

function dominantCategory(rows) {
  const counts = new Map();
  for (const row of rows.filter(isVisibleCategory)) counts.set(row.category_id, (counts.get(row.category_id) || 0) + 1);
  return [...counts].map(([targetId, count]) => ({ targetId, count }))
    .sort((left, right) => right.count - left.count || left.targetId.localeCompare(right.targetId, 'en'))[0];
}

function hasDominantCategory(rows) {
  const dominant = dominantCategory(rows);
  const categorized = rows.filter(isVisibleCategory).length;
  return Boolean(dominant) && dominant.count / categorized >= DOMINANT_SHARE;
}

function regularCandidate(predicates, category, predicateRef, templatePredicates = predicates) {
  const rule = {
    stage: null, conditionsOp: 'and',
    conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, ...predicates],
    actions: [{ field: 'category', op: 'set', value: category }],
  };
  return {
    kind: 'regular', origin: 'detector', rule,
    ruleTemplate: { ...structuredClone(rule), conditions: [{ ...ON_BUDGET }, { ...CATEGORY_EMPTY }, ...templatePredicates.map(item => ({ ...item }))] },
    predicateRef, semanticKey: semanticHash(rule),
  };
}

// A payee that mixes many categories (a generic "Mercado Pago") still has
// descriptions that mostly land in one category. Exact imported text only:
// generic financial descriptions (pix, fatura, rendimento) say nothing. The
// rule is scoped to the payee the evidence came from, so two payees that share
// a description never produce the same condition with different categories.
function descriptionCandidates(payeeId, rows) {
  if (hasDominantCategory(rows)) return [];
  const byDescription = new Map();
  for (const row of rows.filter(isVisibleCategory)) {
    const notes = String(row.notes ?? '');
    if (isGenericFinancialDescription(notes)) continue;
    const key = nativeText(notes);
    const group = byDescription.get(key) || [];
    group.push(row);
    byDescription.set(key, group);
  }
  const candidates = [];
  for (const group of byDescription.values()) {
    const dominant = dominantCategory(group);
    if (!dominant || dominant.count < MIN_CONCORDANT_TRANSACTIONS || !hasDominantCategory(group)) continue;
    // The stored template never carries the description: it is re-extracted
    // from the anchor transaction when the rule is materialized.
    const anchor = group.find(row => row.category_id === dominant.targetId);
    const notes = String(anchor.notes ?? '');
    const payeeCondition = { field: 'payee', op: 'is', value: payeeId };
    candidates.push(regularCandidate([payeeCondition, { field: 'notes', op: 'is', value: notes }], dominant.targetId,
      { transactionId: anchor.id, field: 'notes', extractor: 'exact', valueHash: semanticHash(notes) },
      [payeeCondition, { field: 'notes', op: 'is', value: null }]));
  }
  return candidates;
}

function candidateFor(payeeId, rows) {
  const dominant = dominantCategory(rows);
  if (!dominant || dominant.count < MIN_CONCORDANT_TRANSACTIONS) return null;
  return regularCandidate([{ field: 'payee', op: 'is', value: payeeId }], dominant.targetId,
    { transactionId: null, field: 'payee', extractor: 'literal', valueHash: semanticHash(payeeId) });
}

/**
 * Proposes filling an empty category with the payee's dominant visible
 * category or, when the payee has none, with the category of a fixed description. Metrics, conflicts and confidence belong to the evaluator.
 * @param {{transactions?: Array<Record<string, any>>}} snapshot
 */
function detectRegularCandidates(snapshot) {
  const byPayee = new Map();
  for (const row of snapshot?.transactions || []) {
    if (row?.eligible !== true || !row.payee_id || isTransferLike(row)) continue;
    if (row.category_id && !isVisibleCategory(row)) continue;
    const group = byPayee.get(row.payee_id) || [];
    group.push(row);
    byPayee.set(row.payee_id, group);
  }
  const candidates = [];
  for (const [payeeId, rows] of byPayee) {
    if (hasDominantCategory(rows)) {
      const byPayeeRule = candidateFor(payeeId, rows);
      if (byPayeeRule) candidates.push(byPayeeRule);
    } else {
      candidates.push(...descriptionCandidates(payeeId, rows));
    }
  }
  return candidates
    .sort((left, right) => left.semanticKey.localeCompare(right.semanticKey, 'en'));
}

module.exports = { detectRegularCandidates };
