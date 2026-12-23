'use strict';
// @ts-check

// Whether one Actual rule already does everything another does, so the other
// can go — or never be created. Coverage is PROVEN from the conditions, never
// guessed from history: every condition of the keeper must follow from some
// condition of the rule it covers. Text compares the way Actual compares it
// (measured against the SDK on 2026-09-26): lowercase, whitespace as written —
// `contains "LojaRides"` matches "dl*lojarides", `is "Viagem Loja"` matches
// "viagem loja" but not "VIAGEM  LOJA".

const TEXT_FIELDS = new Set(['notes', 'imported_payee']);

// A category rule's guards say nothing a keeper must prove: a category on an
// off-budget account counts for nothing, and a rule that fills only an empty
// category differs from one that overwrites only where another rule set a
// different category first — which `safeToRetire` rules out.
function isCategoryGuard(rule, condition) {
  if ((rule?.stage ?? null) !== null || !(rule.actions || []).every(action => action?.field === 'category')) return false;
  if (condition.field === 'account' && condition.op === 'onBudget') return true;
  return condition.field === 'category' && condition.op === 'is' && condition.value === null;
}

function lower(value) {
  return String(value ?? '').toLowerCase();
}

const REGEX_META = /[.*+?^${}()|[\]\\]/;

/** @param {string} text */
function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The literal alternatives of a `matches` pattern written as escaped texts
 * joined by `|` — the only regex the Automação writes; null for any other.
 * @param {unknown} pattern
 */
function literalAlternatives(pattern) {
  if (typeof pattern !== 'string') return null;
  const parts = [];
  let current = '';
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === '\\') {
      const next = pattern[index + 1];
      if (next === undefined || !REGEX_META.test(next)) return null;
      current += next;
      index++;
    } else if (char === '|') {
      if (!current) return null;
      parts.push(current);
      current = '';
    } else if (REGEX_META.test(char)) {
      return null;
    } else {
      current += char;
    }
  }
  if (!current) return null;
  parts.push(current);
  return parts;
}

function isTextCondition(condition) {
  return TEXT_FIELDS.has(condition.field) || condition.op === 'contains' || condition.op === 'matches';
}

function sameValue(condition, left, right) {
  return isTextCondition(condition) ? lower(left) === lower(right) : String(left) === String(right);
}

function hasOptions(item) {
  return item?.hasOptions === true || (item?.options !== null && item?.options !== undefined
    && (typeof item.options !== 'object' || Array.isArray(item.options) || Object.keys(item.options).length > 0));
}

function values(condition) {
  return Array.isArray(condition.value) ? condition.value : [condition.value];
}

// "Contains one of these texts": `contains`, or `matches` with literal alternatives.
function containsAny(condition) {
  if (condition.op === 'contains') return [condition.value];
  return condition.op === 'matches' ? literalAlternatives(condition.value) : null;
}

// "Is one of these values": `is` and `oneOf`.
function exactlyOneOf(condition) {
  return ['is', 'oneOf'].includes(condition.op) ? values(condition) : null;
}

/**
 * Every transaction that satisfies `given` also satisfies `wanted`.
 * @param {any} given @param {any} wanted
 */
function conditionImplies(given, wanted) {
  if (!given || !wanted || given.field !== wanted.field || hasOptions(given) || hasOptions(wanted)) return false;
  if (wanted.op === 'onBudget') return given.op === 'onBudget';
  if (wanted.op === 'is' && wanted.value === null) return given.op === 'is' && given.value === null;
  if (given.value === null || given.value === undefined) return false;
  const givenAny = containsAny(given);
  const givenExact = exactlyOneOf(given);
  const offered = givenAny || givenExact;
  if (!offered || !offered.length) {
    return given.op === wanted.op && JSON.stringify(given.value) === JSON.stringify(wanted.value);
  }
  const wantedAny = containsAny(wanted);
  if (wantedAny) {
    if (!isTextCondition(given)) return false;
    return offered.every(item => wantedAny.some(needle => lower(item).includes(lower(needle))));
  }
  const wantedExact = exactlyOneOf(wanted);
  if (!wantedExact || !givenExact) {
    return given.op === wanted.op && JSON.stringify(given.value) === JSON.stringify(wanted.value);
  }
  return givenExact.every(item => wantedExact.some(option => sameValue(given, item, option)));
}

function isAnd(rule) {
  return rule?.conditionsOp === 'and' || (rule?.conditions || []).length <= 1;
}

function actionKey(action) {
  return JSON.stringify([action?.field ?? null, action?.op ?? null, action?.value ?? null]);
}

/**
 * The rule changes a transaction through plain `set` actions only: no schedule
 * link, no split or template options. Only those can be retired for another.
 * @param {any} rule
 */
function isPlainAssignment(rule) {
  const stage = rule?.stage ?? null;
  if (stage !== null && stage !== 'pre') return false;
  if (!Array.isArray(rule?.conditions) || !rule.conditions.length) return false;
  if (!Array.isArray(rule?.actions) || !rule.actions.length) return false;
  return [...rule.conditions, ...rule.actions].every(item => !hasOptions(item))
    && rule.actions.every(action => action?.op === 'set' && action.field);
}

/**
 * A category rule Actual keeps itself: when a transaction is categorized,
 * `updateCategoryRules` looks for exactly "payee is X → set category" and,
 * finding none, inserts one. Merging or deleting it would only make Actual
 * write it again, so it may keep other rules but never goes.
 * @param {any} rule
 */
function isLearnedByActual(rule) {
  const [condition] = rule?.conditions || [];
  const [action] = rule?.actions || [];
  return (rule?.stage ?? null) === null && rule.conditions.length === 1 && rule.actions.length === 1
    && condition?.field === 'payee' && ['is', 'isNot'].includes(condition.op)
    && action?.op === 'set' && action.field === 'category';
}

/** Same stage, same `set` actions with the same values. */
function sameAssignment(left, right) {
  if (!isPlainAssignment(left) || !isPlainAssignment(right)) return false;
  if ((left.stage ?? null) !== (right.stage ?? null) || left.actions.length !== right.actions.length) return false;
  const rightKeys = new Set(right.actions.map(actionKey));
  return left.actions.every(action => rightKeys.has(actionKey(action)));
}

// An "or" rule is its alternatives, each an "and" of one condition.
function alternatives(rule) {
  return isAnd(rule) ? [rule] : (rule.conditions || []).map(condition => ({ ...rule, conditionsOp: 'and', conditions: [condition] }));
}

function andCovers(keeper, other) {
  return keeper.conditions.every(wanted => isCategoryGuard(keeper, wanted)
    || other.conditions.some(given => conditionImplies(given, wanted)));
}

/**
 * `keeper` changes every transaction `other` changes, and the same way: every
 * alternative of `other` is covered by some alternative of `keeper`.
 * @param {any} keeper @param {any} other
 */
function ruleCovers(keeper, other) {
  if (!keeper || !other || keeper === other || !sameAssignment(keeper, other)) return false;
  const keeperParts = alternatives(keeper);
  return alternatives(other).every(otherPart => keeperParts.some(keeperPart => andCovers(keeperPart, otherPart)));
}

// Actual's `isapprox` on an amount: within 7.5% of the value, rounded.
function amountHolds(amount, op, value) {
  if (!Number.isFinite(amount)) return null;
  if (op === 'isbetween') {
    const [low, high] = [value?.num1, value?.num2].map(Number).sort((left, right) => left - right);
    return Number.isFinite(low) && Number.isFinite(high) ? amount >= low && amount <= high : null;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const threshold = Math.round(Math.abs(number) * 0.075);
  const verdicts = {
    is: amount === number, isapprox: amount >= number - threshold && amount <= number + threshold,
    gt: amount > number, gte: amount >= number, lt: amount < number, lte: amount <= number,
  };
  return op in verdicts ? verdicts[op] : null;
}

/**
 * @param {any} row
 * @param {any} condition
 * @param {{concrete?: boolean}} [options] `concrete` marks a real transaction: the empty-category guard is
 *   then judged against its category. History rows carry no category by construction, so there the guard holds.
 * @returns {boolean|null} null when the condition cannot be judged from a history row
 */
function conditionHolds(row, condition, options = {}) {
  const { field, op, value } = condition || {};
  if (hasOptions(condition)) return null;
  if (field === 'amount') return amountHolds(Number(row.amount), op, value);
  if (field === 'account') {
    if (op === 'onBudget') return Number(row.offbudget) === 0;
    if (op === 'is') return String(row.account_id) === String(value);
    return null;
  }
  if (field === 'category' && op === 'is' && value === null) {
    return options.concrete ? row.category_id === null || row.category_id === undefined : true;
  }
  const actual = field === 'payee' ? (op === 'contains' ? row.payee_name : row.payee_id)
    : field === 'category' ? row.category_id
      : TEXT_FIELDS.has(field) ? row[field] : undefined;
  if (actual === undefined) return null;
  if (field === 'payee' && op === 'is' && value === null) return actual === null;
  const text = isTextCondition(condition);
  const same = option => (text ? lower(actual) === lower(option) : String(actual) === String(option));
  if (op === 'is') return actual !== null && same(value);
  if (op === 'oneOf') return Array.isArray(value) && actual !== null && value.some(same);
  if (op === 'contains') return actual !== null && lower(actual).includes(lower(value));
  if (op === 'matches') {
    try {
      return actual !== null && new RegExp(lower(value)).test(lower(actual));
    } catch {
      return null;
    }
  }
  return null;
}

/** @param {{concrete?: boolean}} [options] same as `conditionHolds` @returns {boolean|null} */
function ruleMatchesRow(row, rule, options = {}) {
  const verdicts = (rule.conditions || []).map(condition => conditionHolds(row, condition, options));
  if (!isAnd(rule)) return verdicts.includes(true) ? true : verdicts.includes(null) ? null : false;
  if (verdicts.includes(false)) return false;
  return verdicts.includes(null) ? null : true;
}


// Two conditions on one field that no value satisfies together.
function provablyDisjoint(left, right) {
  if (left.field !== right.field || left.value === null || right.value === null) return false;
  const leftExact = exactlyOneOf(left);
  const rightExact = exactlyOneOf(right);
  if (leftExact && rightExact) {
    return !leftExact.some(item => rightExact.some(option => sameValue(left, item, option)));
  }
  const leftAny = containsAny(left);
  const rightAny = containsAny(right);
  if (leftAny && rightExact) return !rightExact.some(item => leftAny.some(needle => lower(item).includes(lower(needle))));
  if (rightAny && leftExact) return !leftExact.some(item => rightAny.some(needle => lower(item).includes(lower(needle))));
  return false;
}

// Whether some transaction could satisfy both rules. Disjoint only with proof
// from the conditions. Otherwise they meet when one text condition implies the
// other's on the same field ("rides" inside every "lojarides"), or when a
// history row matches both — or one the matcher cannot judge.
function mayMeet(left, right, rows) {
  if (!isAnd(left) || !isAnd(right)) {
    return alternatives(left).some(leftPart => alternatives(right).some(rightPart => mayMeet(leftPart, rightPart, rows)));
  }
  const rightConditions = right.conditions || [];
  for (const leftCondition of left.conditions || []) {
    if (rightConditions.some(rightCondition => provablyDisjoint(leftCondition, rightCondition))) return false;
  }
  const nested = (left.conditions || []).some(leftCondition => isTextCondition(leftCondition)
    && rightConditions.some(rightCondition => conditionImplies(leftCondition, rightCondition)
      || conditionImplies(rightCondition, leftCondition)));
  if (nested) return true;
  return rows.some(row => ruleMatchesRow(row, left) !== false && ruleMatchesRow(row, right) !== false);
}

/**
 * Retiring `retired` for `keeper` leaves every transaction as it was: no other
 * rule of the same stage sets one of the same fields to something else on a
 * transaction `retired` could match — Actual's last rule wins, so such a rule
 * could sit between the two.
 * @param {any} keeper @param {any} retired @param {any[]} rules @param {any[]} rows
 */
function safeToRetire(keeper, retired, rules, rows) {
  const fields = new Set(retired.actions.map(action => action.field));
  const mine = new Set(retired.actions.map(actionKey));
  return !(rules || []).some(other => {
    if (other === keeper || other === retired || String(other?.id) === String(retired.id)
      || String(other?.id) === String(keeper.id) || (other?.stage ?? null) !== (retired.stage ?? null)) return false;
    const clashes = (other.actions || []).some(action => fields.has(action?.field) && !mine.has(actionKey(action)));
    return clashes && mayMeet(retired, other, rows);
  });
}

// Among rules that cover each other, the one to keep: one Actual keeps itself
// (it never goes), then one the Automação can manage, then the one with fewer
// conditions, then the lowest ID.
function keeperOrder(isManageable) {
  return (left, right) => Number(isLearnedByActual(right)) - Number(isLearnedByActual(left))
    || Number(isManageable(right)) - Number(isManageable(left))
    || left.conditions.length - right.conditions.length
    || String(left.id).localeCompare(String(right.id), 'en');
}

/**
 * Rules another live rule already covers, each paired with the rule that
 * stays. Keepers are maximal: no rule strictly covers them.
 * @param {any[]} rules live Actual rules (snapshot shape)
 * @param {any[]} rows history transactions
 * @param {(rule: any) => boolean} isManageable
 * @returns {Array<{keeper: any, retired: any}>}
 */
function findRedundantRules(rules, rows, isManageable) {
  const plain = (rules || []).filter(isPlainAssignment).sort(keeperOrder(isManageable));
  const keepers = plain.filter((rule, index) => !plain.some((other, otherIndex) => {
    if (!ruleCovers(other, rule)) return false;
    return !ruleCovers(rule, other) || otherIndex < index;
  }));
  const keeperSet = new Set(keepers);
  const result = [];
  for (const retired of plain) {
    if (keeperSet.has(retired) || isLearnedByActual(retired)) continue;
    const keeper = keepers.find(candidate => ruleCovers(candidate, retired) && safeToRetire(candidate, retired, rules, rows));
    if (keeper) result.push({ keeper, retired });
  }
  return result;
}

module.exports = {
  conditionImplies, conditionHolds, ruleCovers, sameAssignment, isPlainAssignment, ruleMatchesRow, safeToRetire,
  findRedundantRules, mayMeet, escapeRegex, literalAlternatives, keeperOrder, actionKey, isAnd, isLearnedByActual,
};
