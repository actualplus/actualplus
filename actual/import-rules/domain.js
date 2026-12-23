'use strict';
// @ts-check
const crypto = require('node:crypto');

const ON_BUDGET = Object.freeze({ field: 'account', op: 'onBudget', value: '' });
const CATEGORY_EMPTY = Object.freeze({ field: 'category', op: 'is', value: null });
const MIN_CONCORDANT_TRANSACTIONS = 2;
const HIGH_CONFIDENCE_TRANSACTIONS = 5;
const META_KEYS = new Set(['type', 'options', 'tombstone', '_migrationKey']);

const CONDITION_OPERATORS = new Map([
  ['account', new Set(['onBudget', 'is'])],
  ['category', new Set(['is'])],
  ['notes', new Set(['is', 'oneOf', 'contains', 'matches'])],
  ['payee', new Set(['is', 'oneOf', 'contains'])],
  ['imported_payee', new Set(['is', 'oneOf', 'contains', 'matches'])],
]);
const ACTION_OPERATORS = new Map([
  ['payee', new Set(['set'])],
  ['category', new Set(['set'])],
]);

function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

// Actual compares text case-insensitively but keeps the text as written: it
// does not trim, collapse internal whitespace or apply NFKC (`is "loja modelo"`
// does not match `LOJA  MODELO`, and `is "loja"` does not match `ＬＯＪＡ`).
// Grouping and name keys still use normalizeText; predicates and their scope
// use this literal.
function nativeText(value) {
  return String(value ?? '').toLocaleLowerCase('pt-BR');
}

// Free-text fields compare the way Actual does; ids, accounts and null checks stay exact.
function isFreeText(condition) {
  return (condition.field === 'notes' || condition.field === 'imported_payee') && typeof condition.value === 'string';
}

function nativeTextMatches(actual, op, value) {
  const left = nativeText(actual);
  const right = nativeText(value);
  if (!left || !right) return false;
  return op === 'is' ? left === right : left.includes(right);
}

// Transfers never teach a payee or a category: native ones carry a counterpart,
// and hand-made ones say so in the payee or category name.
function isTransferLike(row) {
  if (row?.transferred_id !== null && row?.transferred_id !== undefined && row.transferred_id !== '') return true;
  const description = normalizeText([row?.payee_name, row?.category_name, row?.category_group].filter(Boolean).join(' '));
  return /\btransfer(?:encia|ência)?s?\b/u.test(description);
}

function sortByDateThenId(rows) {
  return [...rows].sort((left, right) => Number(left.date || 0) - Number(right.date || 0)
    || String(left.id).localeCompare(String(right.id), 'en'));
}

// The merchant inside a bank description: the text after the last `*` when it
// has at least four letters or digits, else the span where the row's own payee
// name appears. The returned text equals the source span case-insensitively,
// with whitespace preserved, so a `contains` rule built from it matches the
// same import natively. Detection and materialization MUST share
// this function: a PRE whose stored predicate no longer re-extracts cannot be
// applied.
function merchantToken(row, value) {
  const source = String(value ?? '');
  const finalStar = source.lastIndexOf('*');
  if (finalStar >= 0) {
    const suffix = nativeText(source.slice(finalStar + 1)).trim();
    if ((suffix.match(/[\p{L}\p{N}]/gu) || []).length >= 4) return suffix;
  }
  const canonicalPayee = String(row?.payee_name ?? '').trim();
  const wanted = nativeText(canonicalPayee);
  if (!wanted) return null;
  // The canonical name is returned only when the source contains the exact
  // literal (case-insensitive, whitespace preserved); the stored casing is
  // kept so grouping stays stable and Actual still matches case-insensitively.
  return nativeText(source).includes(wanted) ? canonicalPayee : null;
}

function semanticRule(value) {
  if (Array.isArray(value)) return value.map(semanticRule);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).filter(key => !META_KEYS.has(key)).sort()
      .map(key => [key, semanticRule(value[key])]));
  }
  return value;
}

function semanticHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(semanticRule(value)) ?? 'null').digest('hex');
}

function semanticKey(rule) {
  return semanticHash(rule);
}

function sameCondition(condition, expected) {
  return condition && condition.field === expected.field && condition.op === expected.op && condition.value === expected.value;
}

function validateCondition(condition) {
  if (!condition || typeof condition !== 'object') return 'condition must be an object';
  const operators = CONDITION_OPERATORS.get(condition.field);
  if (!operators || !operators.has(condition.op)) return 'unsupported condition field or operation';
  if (condition.field === 'account' && condition.op === 'onBudget' && condition.value !== '') {
    return 'onBudget condition must use an empty value';
  }
  if (condition.field === 'account' && condition.op === 'is'
    && (typeof condition.value !== 'string' || !condition.value.trim())) return 'account condition must use an account ID';
  if (condition.field === 'category' && condition.value !== null) return 'category condition must be is null';
  if (condition.op === 'oneOf' && !Array.isArray(condition.value)) return 'oneOf condition must use an array value';
  if (['contains', 'matches'].includes(condition.op) && typeof condition.value !== 'string') return `${condition.op} condition must use a string value`;
  return null;
}

function validateAction(action) {
  if (!action || typeof action !== 'object') return 'action must be an object';
  const operators = ACTION_OPERATORS.get(action.field);
  if (!operators || !operators.has(action.op)) return 'unsupported action field or operation';
  if (typeof action.value !== 'string' || !action.value) return 'action value must be a non-empty string';
  return null;
}

function validateManagedRule(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return { ok: false, reason: 'rule must be an object' };
  const kind = rule.stage === 'pre' ? 'pre' : rule.stage === null ? 'regular' : null;
  if (!kind) return { ok: false, reason: 'stage must be pre or null' };
  if (rule.conditionsOp !== 'and') return { ok: false, reason: 'conditionsOp must be and' };
  if (!Array.isArray(rule.conditions) || !rule.conditions.length) return { ok: false, reason: 'rule must have conditions' };
  if (!Array.isArray(rule.actions) || !rule.actions.length) return { ok: false, reason: 'rule must have actions' };
  if (rule.actions.length !== 1) return { ok: false, reason: 'rule must have exactly one action' };

  for (const condition of rule.conditions) {
    const reason = validateCondition(condition);
    if (reason) return { ok: false, reason };
  }
  for (const action of rule.actions) {
    const reason = validateAction(action);
    if (reason) return { ok: false, reason };
  }
  if (!rule.conditions.some(condition => sameCondition(condition, ON_BUDGET))) {
    return { ok: false, reason: 'rule must contain onBudget' };
  }
  if (kind === 'regular' && !rule.conditions.some(condition => sameCondition(condition, CATEGORY_EMPTY))) {
    return { ok: false, reason: 'regular rule must contain category is null' };
  }
  const requiredActionField = kind === 'pre' ? 'payee' : 'category';
  if (rule.actions.some(action => action.field !== requiredActionField)) {
    return { ok: false, reason: `${kind} rule may only set ${requiredActionField}` };
  }
  return { ok: true, kind };
}

function conditionMatches(row, condition, options = {}) {
  const reason = validateCondition(condition);
  if (reason) throw new Error(`Unsupported condition: ${reason}`);
  return conditionMatcher(condition, options)(row);
}

function matchesPattern(pattern, actual) {
  try {
    return pattern.test(String(actual ?? '').toLowerCase());
  } catch {
    return false;
  }
}

// A validated condition can be prepared once when matching many rows.
function conditionMatcher(condition, options = {}, normalizeActual = normalizeText) {
  const { field, op, value } = condition;
  if (field === 'account' && op === 'onBudget') return row => options.ignoreBudgetGuard || !row.offbudget;
  if (field === 'account') return row => row.account_id === value;
  if (op === 'is' && isFreeText(condition)) {
    const expected = nativeText(value);
    return row => Boolean(expected) && nativeText(row[field]) === expected;
  }
  if (op === 'is') return row => row[field] === value;
  if (op === 'oneOf') return row => value.includes(row[field]);
  // Actual lowercases both sides of a `matches` and runs the pattern as written.
  if (op === 'matches') {
    try {
      const pattern = new RegExp(String(value).toLowerCase());
      return row => matchesPattern(pattern, row[field]);
    } catch {
      return () => false;
    }
  }
  const expected = normalizeText(value);
  return row => normalizeActual(row[field]).includes(expected);
}

function ruleMatches(row, rule, options = {}) {
  const validation = validateManagedRule(rule);
  if (!validation.ok) throw new Error(`Invalid managed rule: ${validation.reason}`);
  return rule.conditions.every(condition => conditionMatches(row, condition, options));
}

function classifyConfidence(metrics) {
  const occurrences = Number(metrics?.occurrences ?? 0);
  const consistency = Number(metrics?.consistency ?? 0);
  const recentOccurrences = Number(metrics?.recentOccurrences ?? 0);
  const conflicts = metrics?.conflicts;
  // Two to four concordant occurrences are useful evidence, never strong
  // evidence: 100% consistency alone does not promote them out of low.
  if (occurrences < HIGH_CONFIDENCE_TRANSACTIONS) return 'low';
  if (occurrences >= 3 && consistency >= 0.9 && recentOccurrences >= 1 && Array.isArray(conflicts) && conflicts.length === 0) return 'high';
  if (occurrences >= 2 && consistency >= 0.7) return 'medium';
  return 'low';
}

module.exports = {
  ON_BUDGET,
  CATEGORY_EMPTY,
  MIN_CONCORDANT_TRANSACTIONS,
  HIGH_CONFIDENCE_TRANSACTIONS,
  normalizeText,
  nativeText,
  nativeTextMatches,
  isFreeText,
  isTransferLike,
  sortByDateThenId,
  merchantToken,
  semanticRule,
  semanticHash,
  semanticKey,
  validateManagedRule,
  conditionMatches,
  conditionMatcher,
  ruleMatches,
  classifyConfidence,
};
