'use strict';
// @ts-check

// One rule per destination. Rules that set the same thing under the same guards
// and read the same field merge into one whose alternatives sit in a single
// condition — Actual has no condition groups, so "on budget AND (A OR B)" only
// exists as one condition holding A and B. Measured against the SDK on
// 2026-09-26: `notes matches "a|b\\*c"` is accepted and matches ignoring case;
// `notes oneOf` is refused.
//   payee rule:    notes / imported_payee contains|matches → one `matches`
//                  imported_payee is|oneOf                  → one `oneOf`
//   category rule: payee is|oneOf                           → one `oneOf`

const {
  ruleCovers, safeToRetire, findRedundantRules, escapeRegex, literalAlternatives, keeperOrder, actionKey,
  isPlainAssignment, isAnd, isLearnedByActual,
} = require('./coverage.js');

/** @returns {'text'|'exact'|null} how a condition's alternatives merge */
function slotMode(rule, condition) {
  const stage = rule.stage ?? null;
  const sets = field => rule.actions.every(action => action.field === field);
  if (stage === 'pre' && sets('payee') && ['notes', 'imported_payee'].includes(condition.field)) {
    if (condition.op === 'contains') return 'text';
    if (condition.op === 'matches') return literalAlternatives(condition.value) ? 'text' : null;
    if (condition.field === 'imported_payee' && ['is', 'oneOf'].includes(condition.op)) return 'exact';
  }
  if (stage === null && sets('category') && condition.field === 'payee' && ['is', 'oneOf'].includes(condition.op)) return 'exact';
  return null;
}

/**
 * The one condition of a rule that holds its alternatives, and the key of the
 * rules it can merge with: same stage, actions, other conditions, field and mode.
 * @param {any} rule
 * @returns {{key: string, index: number, field: string, mode: 'text'|'exact', alternatives: string[]} | null}
 */
function alternativeSlot(rule) {
  if (!isPlainAssignment(rule) || !isAnd(rule) || isLearnedByActual(rule)) return null;
  const slots = rule.conditions.flatMap((condition, index) => {
    const mode = slotMode(rule, condition);
    return mode ? [{ index, mode }] : [];
  });
  if (slots.length !== 1) return null;
  const { index, mode } = slots[0];
  const condition = rule.conditions[index];
  const alternatives = mode === 'text'
    ? (condition.op === 'contains' ? [condition.value] : literalAlternatives(condition.value))
    : (Array.isArray(condition.value) ? condition.value : [condition.value]);
  if (!alternatives?.length || alternatives.some(value => typeof value !== 'string' || !value)) return null;
  const rest = rule.conditions.filter((_, position) => position !== index)
    .map(item => JSON.stringify([item.field, item.op, item.value ?? null])).sort();
  const key = JSON.stringify([rule.stage ?? null, rule.actions.map(actionKey).sort(), rest, condition.field, mode]);
  return { key, index, field: condition.field, mode, alternatives };
}

// Text alternatives compare as Actual does (lowercase); one that contains
// another adds nothing. Payee IDs compare exactly, and a deleted payee — when
// the live ones are known — matches nothing and goes, unless nothing is left.
function reduceAlternatives(slot, list, livePayeeIds) {
  const caseless = slot.field !== 'payee';
  const norm = value => (caseless ? value.toLowerCase() : value);
  const alive = value => !livePayeeIds || slot.field !== 'payee' || livePayeeIds.has(value);
  const candidates = list.some(alive) ? list.filter(alive) : list;
  const unique = [];
  const seen = new Set();
  for (const value of candidates) {
    if (seen.has(norm(value))) continue;
    seen.add(norm(value));
    unique.push(value);
  }
  if (slot.mode !== 'text') return unique;
  return unique.filter((value, index) => !unique.some((other, otherIndex) => otherIndex !== index
    && norm(value).includes(norm(other))));
}

function withAlternatives(rule, slot, alternatives) {
  const { field } = slot;
  const next = slot.mode === 'text'
    ? (alternatives.length === 1 ? { field, op: 'contains', value: alternatives[0] }
      : { field, op: 'matches', value: alternatives.map(escapeRegex).join('|') })
    : (alternatives.length === 1 ? { field, op: 'is', value: alternatives[0] } : { field, op: 'oneOf', value: alternatives });
  return { ...rule, conditions: rule.conditions.map((condition, index) => (index === slot.index ? next : condition)) };
}

/**
 * `keeper` with the alternatives of `others` (all of its group) added.
 * @param {any} keeper @param {any[]} others @param {Set<string>} [livePayeeIds]
 * @returns {{rule: any, changed: boolean}}
 */
function mergeInto(keeper, others, livePayeeIds) {
  const slot = alternativeSlot(keeper);
  if (!slot) throw new Error('mergeInto: keeper has no alternative slot');
  const all = [...slot.alternatives, ...others.flatMap(other => alternativeSlot(other)?.alternatives || [])];
  const reduced = reduceAlternatives(slot, all, livePayeeIds);
  const changed = JSON.stringify(reduced) !== JSON.stringify(slot.alternatives);
  return { rule: changed ? withAlternatives(keeper, slot, reduced) : keeper, changed };
}

/**
 * The rule of `rules` a new rule should merge into, if its group has one.
 * @param {any} rule @param {any[]} rules @param {(rule: any) => boolean} isManageable
 */
function mergeTarget(rule, rules, isManageable) {
  const key = alternativeSlot(rule)?.key;
  if (!key) return null;
  const members = (rules || []).filter(other => other !== rule && alternativeSlot(other)?.key === key);
  return members.sort(keeperOrder(isManageable))[0] || null;
}

/**
 * How the live rules become one rule per destination: for each rule that
 * stays, its new content (null when unchanged) and the rules that go — merged
 * into it, or already covered by it.
 * @param {any[]} rules @param {any[]} rows @param {(rule: any) => boolean} isManageable
 * @param {Set<string>} [livePayeeIds]
 * @returns {Array<{keeper: any, after: any|null, removes: Array<{rule: any, reason: 'merged'|'covered'}>}>}
 */
function findConsolidations(rules, rows, isManageable, livePayeeIds) {
  const redundant = findRedundantRules(rules, rows, isManageable);
  const retired = new Set(redundant.map(item => item.retired));
  const groups = new Map();
  for (const rule of rules || []) {
    if (retired.has(rule)) continue;
    const key = alternativeSlot(rule)?.key;
    if (key) groups.set(key, [...(groups.get(key) || []), rule]);
  }
  const plans = new Map();
  const absorbedBy = new Map();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const [keeper, ...others] = [...members].sort(keeperOrder(isManageable));
    const merged = [];
    for (const other of others) {
      const trial = mergeInto(keeper, [...merged, other], livePayeeIds).rule;
      if (ruleCovers(trial, other) && safeToRetire(trial, other, rules, rows)) merged.push(other);
    }
    if (!merged.length) continue;
    const { rule: after, changed } = mergeInto(keeper, merged, livePayeeIds);
    plans.set(keeper, { keeper, after: changed ? after : null, removes: merged.map(rule => ({ rule, reason: 'merged' })) });
    for (const rule of merged) absorbedBy.set(rule, keeper);
  }
  for (const { keeper, retired: rule } of redundant) {
    const target = absorbedBy.get(keeper) || keeper;
    if (!plans.has(target)) plans.set(target, { keeper: target, after: null, removes: [] });
    plans.get(target).removes.push({ rule, reason: 'covered' });
  }
  return [...plans.values()].sort((left, right) => String(left.keeper.id).localeCompare(String(right.keeper.id), 'en'));
}

module.exports = { alternativeSlot, mergeInto, mergeTarget, findConsolidations };
