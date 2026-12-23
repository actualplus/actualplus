'use strict';
// @ts-check

// Ephemeral, authenticated presentation projection. Operational rules retain
// Actual IDs; this object is rebuilt from the fresh snapshot and never stored.

const {
  validateManagedRule, isTransferLike, nativeText, normalizeText, isFreeText, conditionMatcher,
} = require('./domain.js');
const { extractPayeeProposal, payeeSignatureText, isEmptyPayeeTransaction, matchesPayeeText } = require('./payee-name.js');
const { simulationRow, historyConditionApplies, isManageable } = require('./evaluate.js');
const { literalAlternatives } = require('./coverage.js');
const { findConsolidations, mergeInto } = require('./consolidation.js');
const { snapshotTransaction } = require('./snapshot.js');

const presentationContexts = new WeakMap();
const emptySnapshot = {};

function presentationContext(snapshot = emptySnapshot) {
  if (!snapshot || typeof snapshot !== 'object') snapshot = emptySnapshot;
  let context = presentationContexts.get(snapshot);
  if (!context) {
    context = {
      accounts: entityMap(snapshot.accounts),
      payees: entityMap(snapshot.payees),
      categories: entityMap(snapshot.categories),
      livePayeeIds: new Set((snapshot.payees || []).filter(payee => !payee.tombstone).map(payee => String(payee.id))),
      schedules: new Map((snapshot.schedules || []).map(schedule => [String(schedule?.id), normalizedName(schedule?.name)])),
      rules: new Map((snapshot.rules || []).slice().reverse().map(rule => [String(rule?.id), rule])),
      history: null,
      emptyPayeeRows: null,
      consolidationPlans: null,
    };
    presentationContexts.set(snapshot, context);
  }
  return context;
}

function normalizedName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name || null;
}

function entityMap(items) {
  return new Map((items || []).filter(item => !item?.tombstone && normalizedName(item?.name))
    .map(item => [String(item.id), normalizedName(item.name)]));
}

function resolvedValue(map, value, fallback) {
  const id = value === null || value === undefined ? null : String(value);
  const label = id && map.get(id);
  return label ? { valueId: id, label } : { label: fallback };
}

function projectedItem(item, { accounts, payees, categories }) {
  const base = { field: String(item?.field || ''), op: String(item?.op || '') };
  if (item?.field === 'account' && item?.op === 'onBudget') return { ...base, label: 'No orçamento' };
  if (item?.field === 'account' && item?.op === 'is') {
    return { ...base, ...resolvedValue(accounts, item.value, 'Conta indisponível') };
  }
  if (item?.field === 'category' && item?.op === 'is' && item?.value === null) return { ...base, label: 'Sem categoria' };
  const map = item?.field === 'payee' ? payees : item?.field === 'category' ? categories : null;
  const fallback = item?.field === 'payee' ? 'Favorecido indisponível' : 'Categoria indisponível';
  // `contains` matches text, never an ID; a stored shape keeps no text at all.
  if (item?.op === 'matches' && item?.value !== null && item?.value !== undefined) {
    const alternatives = literalAlternatives(item.value);
    return alternatives ? { ...base, labels: alternatives } : { ...base, label: String(item.value) };
  }
  if (item?.op === 'contains' || item?.field === 'notes' || item?.field === 'imported_payee') {
    if (item?.value === null || item?.value === undefined) return base;
    return Array.isArray(item.value) ? { ...base, labels: item.value.map(String) } : { ...base, label: String(item.value) };
  }
  if (map && Array.isArray(item?.value)) {
    const resolved = item.value.map(value => resolvedValue(map, value, fallback));
    const valueIds = resolved.flatMap(value => value.valueId ? [value.valueId] : []);
    return { ...base, ...(valueIds.length ? { valueIds } : {}), labels: resolved.map(value => value.label) };
  }
  if (map) return { ...base, ...resolvedValue(map, item?.value, fallback) };
  return { ...base, label: 'Valor indisponível' };
}

function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort((left, right) => left.localeCompare(right, 'pt-BR'));
}

function labelsFor(items, field) {
  return uniqueSorted(items.filter(item => item.field === field)
    .flatMap(item => item.labels || (item.label && item.label !== 'Sem categoria' ? [item.label] : [])));
}

function addHistoryIndex(index, value, position) {
  if (!index.has(value)) index.set(value, []);
  index.get(value).push(position);
}

function indexHistory(snapshot) {
  const rows = [];
  const byPayee = new Map();
  for (const transaction of snapshot?.transactions || []) {
    if (transaction?.eligible !== true || Number(transaction.offbudget) !== 0
      || transaction.closed || isTransferLike(transaction)) continue;
    const row = simulationRow(transaction);
    addHistoryIndex(byPayee, row.payee, rows.length);
    rows.push(row);
  }
  return { rows, byPayee, byText: new Map(), normalizedText: new Map() };
}

function textIndex(history, field) {
  if (!history.byText.has(field)) {
    const index = new Map();
    history.rows.forEach((row, position) => {
      const value = nativeText(row[field]);
      if (value) addHistoryIndex(index, value, position);
    });
    history.byText.set(field, index);
  }
  return history.byText.get(field);
}

function historyCandidates(history, rule, kind) {
  const { rows, byPayee } = history;
  const payee = kind === 'regular' && rule.conditions.find(item => item.field === 'payee'
    && (item.op === 'is' || item.op === 'oneOf'));
  if (payee?.op === 'is') return (byPayee.get(payee.value) || []).map(index => rows[index]);
  if (payee?.op === 'oneOf') {
    // Keep history order for names that compare equal under localeCompare.
    return [...new Set(payee.value)].flatMap(value => byPayee.get(value) || [])
      .sort((left, right) => left - right).map(index => rows[index]);
  }
  const text = rule.conditions.find(item => item.op === 'is' && isFreeText(item));
  if (!text) return rows;
  const positions = textIndex(history, text.field).get(nativeText(text.value)) || [];
  return positions.map(index => rows[index]);
}

function matchingAccountNames(context, snapshot, rule, kind) {
  const history = context.history ||= indexHistory(snapshot);
  // `contains` uses NFKC and whitespace normalization, unlike the `is` index.
  const normalized = history.normalizedText;
  const normalizeActual = value => {
    if (!normalized.has(value)) normalized.set(value, normalizeText(value));
    return normalized.get(value);
  };
  const matchers = rule.conditions.filter(condition => historyConditionApplies(condition, kind))
    .map(condition => conditionMatcher(condition, {}, normalizeActual));
  return uniqueSorted(historyCandidates(history, rule, kind)
    .filter(row => matchers.every(matches => matches(row)))
    .map(row => normalizedName(row.account_name)));
}

function buildRulePresentation(snapshot, rule) {
  const validation = validateManagedRule(rule);
  if (!validation.ok) return { conditions: [], actions: [], facets: { accounts: [], categories: [], payees: [] } };
  const context = presentationContext(snapshot);
  const { conditions, actions } = projectedRule(rule, context);
  const all = conditions.concat(actions);
  return {
    conditions,
    actions,
    facets: {
      accounts: matchingAccountNames(context, snapshot, rule, validation.kind),
      categories: labelsFor(all, 'category'),
      payees: labelsFor(all, 'payee'),
    },
  };
}

function projectedRule(rule, context) {
  if (!rule) return null;
  return {
    conditions: (rule.conditions || []).map(item => projectedItem(item, context)),
    actions: (rule.actions || []).map(item => projectedItem(item, context)),
  };
}

/**
 * What an adopted rule was (its stored shape) and, when an edit left it in a
 * shape the Automação follows, what it is now — names from the fresh snapshot.
 * @param {any} proposal drift proposal
 * @param {Record<string, any>} snapshot
 * @param {{rule: any} | null} managed the adopted rule, when still recorded
 */
function buildDriftPresentation(proposal, snapshot, managed) {
  const template = proposal?.ruleTemplate || {};
  const context = presentationContext(snapshot);
  const live = template.structuralState === 'valid'
    ? context.rules.get(String(template.actualRuleId)) : null;
  const before = projectedRule(managed?.rule, context);
  const current = projectedRule(live, context);
  const all = [before, current].flatMap(rule => rule ? rule.conditions.concat(rule.actions) : []);
  return {
    conditions: [],
    actions: [],
    facets: { accounts: [], categories: labelsFor(all, 'category'), payees: labelsFor(all, 'payee') },
    drift: { managedKind: template.managedKind, structuralState: template.structuralState, before, current },
  };
}

function facetsOf(rules) {
  const all = rules.flatMap(rule => (rule ? rule.conditions.concat(rule.actions) : []));
  return { accounts: [], categories: labelsFor(all, 'category'), payees: labelsFor(all, 'payee') };
}

// O plano de consolidações é o mesmo para todas as propostas do snapshot, e
// `findConsolidations` é quadrático. O contexto calcula o plano sob demanda.

/** @param {unknown} keeperRuleId @param {unknown[]} removedRuleIds */
function consolidationKey(keeperRuleId, removedRuleIds) {
  return String(keeperRuleId ?? '') + '\u0000'
    + [...(removedRuleIds || [])].map(String).sort().join(',');
}

/** @param {Record<string, any>} snapshot @returns {Map<string, any>} */
function consolidationPlans(snapshot) {
  const context = presentationContext(snapshot);
  if (context.consolidationPlans) return context.consolidationPlans;
  const plans = new Map();
  for (const plan of findConsolidations(snapshot?.rules || [], snapshot?.transactions || [], isManageable, context.livePayeeIds)) {
    plans.set(consolidationKey(plan.keeper.id, plan.removes.map(entry => entry.rule.id)), plan);
  }
  context.consolidationPlans = plans;
  return plans;
}

/**
 * A consolidation recomputed from the snapshot: the rule that stays (before and
 * after) and the ones that go. Null when the rules no longer consolidate so.
 * @param {Record<string, any>} snapshot @param {any} proposal
 */
function buildConsolidationPresentation(snapshot, proposal) {
  const template = proposal?.ruleTemplate || {};
  const plan = consolidationPlans(snapshot).get(consolidationKey(template.keeperRuleId, template.removedRuleIds));
  if (!plan) return null;
  const context = presentationContext(snapshot);
  const before = projectedRule(plan.keeper, context);
  const after = projectedRule(plan.after, context);
  const removed = plan.removes.map(entry => ({ reason: entry.reason, ...projectedRule(entry.rule, context) }));
  return {
    conditions: (after || before).conditions, actions: (after || before).actions,
    facets: facetsOf([after || before, ...removed]),
    consolidation: { before, after, removed },
  };
}

/**
 * The existing rule a new proposal joins, as it is and as it would become.
 * @param {Record<string, any>} snapshot @param {any} rule @param {any[]} conflicts
 */
function buildExtendsPresentation(snapshot, rule, conflicts) {
  const target = (conflicts || []).find(item => item?.code === 'extends');
  const context = presentationContext(snapshot);
  const existing = target && context.rules.get(String(target.entityId));
  if (!existing) return null;
  return {
    before: projectedRule(existing, context),
    after: projectedRule(mergeInto(existing, [rule], context.livePayeeIds).rule, context),
  };
}

// Conflicts carry entity IDs; the page shows names. Only schedules have one a
// person recognizes (rules in Actual are unnamed).
function buildConflictLabels(snapshot, conflicts) {
  const { schedules, categories } = presentationContext(snapshot);
  const labels = {};
  for (const item of conflicts || []) {
    if (item?.code !== 'schedule' || !item.entityId) continue;
    const name = schedules.get(String(item.entityId));
    if (name) labels[item.entityId] = name;
    const category = item.relatedEntityId && categories.get(String(item.relatedEntityId));
    if (category) labels[item.relatedEntityId] = category;
  }
  return labels;
}

/**
 * The empty-payee suggestion resolved from the anchor transaction: the future
 * rule, the historical impact and the name a person may edit before applying.
 * Null when the anchor or its text changed.
 * @param {Record<string, any>} snapshot @param {any} proposal
 */
function buildPayeePresentation(snapshot, proposal) {
  const reference = proposal?.predicateRef;
  const template = proposal?.ruleTemplate || {};
  const anchor = snapshotTransaction(snapshot, reference?.transactionId);
  const extracted = anchor && extractPayeeProposal(anchor, reference);
  if (!extracted) return null;
  const context = presentationContext(snapshot);
  const targetId = template.targetPayeeId ? String(template.targetPayeeId) : null;
  const targetName = targetId ? context.payees.get(targetId) : null;
  if (targetId && !targetName) return null;
  const name = targetName || extracted.name;
  const candidates = context.emptyPayeeRows ||= (snapshot?.transactions || []).filter(isEmptyPayeeTransaction);
  const signature = { field: template.field, op: template.op, value: extracted.value, accountId: extracted.accountId };
  const matched = candidates.filter(row => matchesPayeeText(row, signature, true));
  const conditions = [
    { field: 'account', op: 'onBudget', label: 'No orçamento' },
    { field: 'payee', op: 'is', value: null, label: 'Sem favorecido' },
    { field: template.field, op: template.op, label: extracted.value },
    ...(extracted.accountId ? [{ field: 'account', op: 'is', label: anchor.account_name, valueId: extracted.accountId }] : []),
  ];
  const actions = [{ field: 'payee', op: 'set', label: name, ...(targetId ? { valueId: targetId } : {}) }];
  return {
    conditions, actions,
    facets: {
      accounts: uniqueSorted(matched.map(row => normalizedName(row.account_name))),
      categories: uniqueSorted(matched.map(row => normalizedName(row.category_name))),
      payees: [name],
    },
    suggestion: {
      payeeName: extracted.name, targetPayeeId: targetId, existing: Boolean(targetName),
      count: matched.length, conditionLabel: extracted.value,
      description: payeeSignatureText(anchor, template.field),
    },
  };
}

module.exports = {
  buildRulePresentation, buildDriftPresentation, buildConsolidationPresentation, buildExtendsPresentation, buildConflictLabels,
  buildPayeePresentation,
};
