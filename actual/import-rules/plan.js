'use strict';
// @ts-check

// What an approved batch does to Actual's rules, composed before anything is
// written: consolidations first, then every new rule either joins the group it
// belongs to (existing or created in this same batch) or is created. Pure —
// the application executes the result.

const { ruleCovers } = require('./coverage.js');
const { findConsolidations, mergeInto, mergeTarget } = require('./consolidation.js');
const { isManageable } = require('./evaluate.js');

function id(value) {
  return value === null || value === undefined ? null : String(value);
}

function planError(code, message) {
  const error = /** @type {Error & {code: string}} */ (new Error(message));
  error.code = code;
  return error;
}

function sameIds(left, right) {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

/**
 * @param {{rules: any[], transactions: any[], payees: any[]}} fresh snapshot read for this application
 * @param {any[]} consolidations approved consolidation proposals
 * @param {any[]} creations approved detector proposals, materialized (`rule` carries the text)
 * @returns {{
 *   creates: Array<{proposalIds: string[], rule: any}>,
 *   updates: Array<{id: string, proposalIds: string[], before: any, after: any}>,
 *   deletes: Array<{id: string, proposalIds: string[], rule: any}>,
 * }}
 */
function planRuleChanges(fresh, consolidations, creations) {
  const rules = fresh?.rules || [];
  const rows = fresh?.transactions || [];
  const livePayeeIds = new Set((fresh?.payees || []).filter(payee => !payee.tombstone).map(payee => String(payee.id)));
  const byId = new Map(rules.map(rule => [id(rule.id), rule]));
  const current = new Map(byId);
  const touchedBy = new Map();
  const deleted = new Map();
  const touch = (ruleId, proposalId) => touchedBy.set(ruleId, [...(touchedBy.get(ruleId) || []), proposalId]);

  const plans = consolidations.length ? findConsolidations(rules, rows, isManageable, livePayeeIds) : [];
  for (const proposal of consolidations) {
    const template = proposal.ruleTemplate || {};
    const plan = plans.find(item => id(item.keeper.id) === template.keeperRuleId
      && sameIds(item.removes.map(entry => id(entry.rule.id)), template.removedRuleIds || []));
    if (!plan) throw planError('PROPOSAL_STALE', `Consolidation no longer matches the rules: ${proposal.id}`);
    if (plan.after) {
      current.set(template.keeperRuleId, plan.after);
      touch(template.keeperRuleId, proposal.id);
    }
    for (const { rule } of plan.removes) {
      current.delete(id(rule.id));
      deleted.set(id(rule.id), [...(deleted.get(id(rule.id)) || []), proposal.id]);
    }
  }

  const created = [];
  for (const proposal of creations) {
    const live = [...current.values(), ...created.map(entry => entry.rule)];
    if (live.some(rule => ruleCovers(rule, proposal.rule))) continue;
    const target = mergeTarget(proposal.rule, live, isManageable);
    if (!target) {
      created.push({ proposalIds: [proposal.id], rule: proposal.rule });
      continue;
    }
    const merged = mergeInto(target, [proposal.rule], livePayeeIds).rule;
    const entry = created.find(item => item.rule === target);
    if (entry) {
      entry.rule = merged;
      entry.proposalIds.push(proposal.id);
    } else {
      current.set(id(target.id), merged);
      touch(id(target.id), proposal.id);
    }
  }

  const remaining = [...current.values(), ...created.map(entry => entry.rule)];
  for (const ruleId of deleted.keys()) {
    if (!remaining.some(rule => ruleCovers(rule, byId.get(ruleId)))) {
      throw planError('INVALID_PLAN', `A deleted rule would be left uncovered: ${ruleId}`);
    }
  }
  return {
    creates: created,
    updates: [...current].filter(([ruleId, rule]) => byId.get(ruleId) !== rule)
      .map(([ruleId, rule]) => ({ id: ruleId, proposalIds: touchedBy.get(ruleId) || [], before: byId.get(ruleId), after: rule })),
    deletes: [...deleted].map(([ruleId, proposalIds]) => ({ id: ruleId, proposalIds, rule: byId.get(ruleId) })),
  };
}

/**
 * The raw SDK rule with the conditions a planned update changed: everything
 * else — types, options, order — stays exactly as Actual returned it.
 * @param {any} raw @param {any} planned
 */
function applyPlannedConditions(raw, planned) {
  if (raw.conditions.length !== planned.conditions.length) throw planError('INVALID_PLAN', `Planned update reshaped rule ${raw.id}`);
  const key = item => JSON.stringify([item.field, item.op, item.value ?? null]);
  return {
    ...raw,
    conditions: raw.conditions.map((condition, index) => {
      const next = planned.conditions[index];
      return key(condition) === key(next) ? condition : { field: next.field, op: next.op, value: next.value };
    }),
  };
}

module.exports = { planRuleChanges, applyPlannedConditions };
