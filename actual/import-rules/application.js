'use strict';
// @ts-check

const crypto = require('node:crypto');
const { findBudgetDbPath } = require('../db.js');
const { semanticHash, validateManagedRule } = require('./domain.js');
const { projectRegularTemplate } = require('./store.js');
const { readHistorySnapshot, materializeStoredRule, snapshotRule, transactionHash, transactionProjection } = require('./snapshot.js');
const {
  extractPayeeProposal, payeeNameKey, safePayeeName, isAssignablePayee,
  isEmptyPayeeTransaction, matchesPayeeText, payeeConditions,
} = require('./payee-name.js');
const { evaluateCandidates, evaluateConsolidations } = require('./evaluate.js');
const { evaluatePayeeCandidates } = require('./evaluate-payee.js');
const { planRuleChanges, applyPlannedConditions } = require('./plan.js');
const {
  PENDING_PAYEE_PREFIX, createDestinationResolver, payeeDestinations, sameDestinations,
} = require('./destination.js');
const { mayMeet } = require('./coverage.js');
const {
  createVerifiedBudgetBackup,
  captureDatabaseFingerprint,
  assertBudgetIntegrity,
  captureProtectedState,
  createManifestWriter,
  readManifest,
} = require('./backup.js');

function codedError(code, message, details) {
  const error = /** @type {Error & {code: string, details?: unknown}} */ (new Error(message));
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function clone(value) {
  return structuredClone(value);
}

function id(value) {
  return value === null || value === undefined ? null : String(value);
}

const RULE_FIELD_TYPES = Object.freeze({
  account: 'id', category: 'id', payee: 'id', imported_payee: 'string', notes: 'string',
});

function ruleHash(rule) {
  const projected = clone(rule);
  delete projected.id;
  for (const key of ['conditions', 'actions']) {
    if (!Array.isArray(projected[key])) continue;
    projected[key] = projected[key].map(item => {
      if (!item || typeof item !== 'object' || Object.prototype.hasOwnProperty.call(item, 'type')) return item;
      const type = RULE_FIELD_TYPES[item.field];
      return type ? { ...item, type } : item;
    });
  }
  return fullHash(projected);
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue(value[key])]));
  }
  return value;
}

function fullHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalValue(value))).digest('hex');
}

function scheduleNextDate(schedule) {
  return schedule?.next_date ?? null;
}

function scheduleHash(schedule) {
  return fullHash(schedule);
}

const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function entityInventory(items, hashItem = fullHash) {
  return [...(items || [])].map(item => ({ id: id(item.id), hash: hashItem(item) }))
    .sort((left, right) => String(left.id).localeCompare(String(right.id), 'en'));
}

function inventoryIds(inventory) {
  return new Set((inventory || []).map(item => id(item.id)));
}

function currentEntityMap(items, code) {
  const result = new Map();
  for (const item of items || []) {
    const itemId = id(item?.id);
    if (!itemId || result.has(itemId)) throw codedError(code, `Entity inventory contains an invalid or duplicate ID: ${itemId}`);
    result.set(itemId, item);
  }
  return result;
}

function entityAllowances(manifest, inventoryName, prospective) {
  const operations = [...(manifest.operations || []).filter(operation => operation.state === 'applied'),
    ...(prospective ? [prospective] : [])];
  const creates = new Map();
  const updates = new Map();
  const deletes = new Set();
  for (const operation of operations) {
    if (!id(operation.id)) continue;
    if (inventoryName === 'rules') {
      if (operation.type === 'createRule') creates.set(id(operation.id), operation.intendedHash || operation.appliedHash);
      if (operation.type === 'updateRule') updates.set(id(operation.id), operation.intendedHash);
      if (operation.type === 'deleteRule') deletes.add(id(operation.id));
    } else if (inventoryName === 'payees' && operation.type === 'createPayee') {
      creates.set(id(operation.id), operation.appliedHash || operation.intendedHash);
    }
  }
  return { creates, updates, deletes };
}

function assertPriorEntity(inventoryName, prior, current, allowed, code, hashItem = ruleHash) {
  const itemId = id(prior.id);
  const item = current.get(itemId);
  if (allowed.deletes.has(itemId)) {
    if (item) throw codedError(code, `Deleted ${inventoryName} entity still exists: ${itemId}`);
    return;
  }
  if (allowed.updates.has(itemId)) {
    if (!item || hashItem(item) !== allowed.updates.get(itemId)) {
      throw codedError(code, `Edited ${inventoryName} entity diverged or disappeared: ${itemId}`);
    }
    return;
  }
  if (!item || fullHash(item) !== prior.hash) {
    throw codedError(code, `Pre-existing ${inventoryName} entity changed or disappeared: ${itemId}`);
  }
}

function assertEntityInventory(inventoryName, items, manifest, prospective = null, code = 'ENTITY_INVENTORY_CHANGED') {
  const preInventory = manifest.inventories?.[inventoryName];
  if (!Array.isArray(preInventory)) return;
  const current = currentEntityMap(items, code);
  const preIds = inventoryIds(preInventory);
  const allowed = entityAllowances(manifest, inventoryName, prospective);
  const hashItem = inventoryName === 'rules' ? ruleHash : fullHash;
  for (const prior of preInventory) assertPriorEntity(inventoryName, prior, current, allowed, code, hashItem);

  // Any other new entity is unexpected.
  const allowedCreates = allowed.creates;
  for (const [itemId, item] of current) {
    if (preIds.has(itemId)) continue;
    const expectedHash = allowedCreates.get(itemId);
    if (!expectedHash || hashItem(item) !== expectedHash) {
      throw codedError(code, `Unexpected or divergent new ${inventoryName} entity: ${itemId}`);
    }
    allowedCreates.delete(itemId);
  }
  if (allowedCreates.size) {
    throw codedError(code, `Expected new ${inventoryName} entity disappeared: ${[...allowedCreates.keys()].join(', ')}`);
  }
}

// After a rollback everything is as inventoried, except that a deleted rule
// comes back under a new ID (recreating with the old one leaves it invisible:
// Actual keeps the tombstone), so it is checked by content.
function assertEntityInventoryRestored(inventoryName, items, manifest) {
  const preInventory = manifest.inventories?.[inventoryName];
  if (!Array.isArray(preInventory)) return;
  const current = currentEntityMap(items, 'ROLLBACK_POSTCHECK_FAILED');
  if (current.size !== preInventory.length) {
    throw codedError('ROLLBACK_POSTCHECK_FAILED', `${inventoryName} inventory was not restored`);
  }
  const restored = new Map((inventoryName === 'rules' ? manifest.operations || [] : [])
    .filter(operation => operation.type === 'deleteRule' && operation.restoredId)
    .map(operation => [id(operation.id), operation]));
  for (const prior of preInventory) {
    const item = current.get(id(prior.id));
    if (item && fullHash(item) === prior.hash) continue;
    const operation = restored.get(id(prior.id));
    const recreated = operation && current.get(id(operation.restoredId));
    if (!item && recreated && ruleHash(recreated) === operation.contentHash) continue;
    throw codedError('ROLLBACK_POSTCHECK_FAILED', `Pre-existing ${inventoryName} entity was not restored: ${prior.id}`);
  }
}

function expectedProposalIdentity(proposal) {
  return {
    id: proposal.id, version: proposal.version, dependencyHash: proposal.dependencyHash, semanticKey: proposal.semanticKey,
  };
}

function loadApprovedProposals(proposalIds, store) {
  if (!Array.isArray(proposalIds) || !proposalIds.length || new Set(proposalIds).size !== proposalIds.length) {
    throw codedError('INVALID_PROPOSALS', 'proposalIds must contain unique proposal IDs');
  }
  return proposalIds.map(proposalId => {
    const proposal = store.getProposal(proposalId);
    if (!proposal) throw codedError('PROPOSAL_NOT_FOUND', `Unknown proposal: ${proposalId}`);
    const consolidation = proposal.origin === 'consolidation' && proposal.ruleTemplate?.type === 'consolidateRules';
    const detector = proposal.origin === 'detector' && proposal.ruleTemplate?.type !== 'managedRuleDrift';
    const payee = proposal.origin === 'payee' && proposal.kind === 'payee'
      && proposal.ruleTemplate?.type === 'payeeSuggestion';
    if (proposal.status !== 'approved' || !['pre', 'regular', 'payee'].includes(proposal.kind)
      || !(consolidation || detector || payee)) {
      throw codedError('PROPOSAL_NOT_APPLICABLE', `Proposal is not an approved rule proposal: ${proposalId}`);
    }
    return proposal;
  });
}

function anchoredTemplate(proposal) {
  if (proposal.kind !== 'regular') return proposal.ruleTemplate;
  try {
    return projectRegularTemplate(proposal.ruleTemplate, proposal.predicateRef).template;
  } catch {
    throw codedError('PROPOSAL_STALE', `REGULAR template is invalid: ${proposal.id}`);
  }
}

function materializeProposal(proposal, fresh) {
  let rule;
  let predicateRef = clone(proposal.predicateRef);
  if (proposal.kind === 'pre' || predicateRef?.transactionId) {
    const evidence = (proposal.evidence || []).find(item => item?.transactionId === predicateRef?.transactionId);
    if (!evidence?.transactionHash) {
      throw codedError('PROPOSAL_STALE', `Predicate evidence is unavailable: ${proposal.id}`);
    }
    predicateRef = { ...predicateRef, transactionHash: evidence.transactionHash };
    rule = materializeStoredRule(fresh, anchoredTemplate(proposal), predicateRef);
  } else {
    rule = clone(proposal.ruleTemplate);
  }
  const validation = validateManagedRule(rule);
  if (!validation.ok || validation.kind !== proposal.kind) {
    throw codedError('PROPOSAL_STALE', `Proposal cannot be safely materialized: ${proposal.id}`);
  }
  return { ...proposal, predicateRef, rule };
}

function assertApprovedDependencies(materialized, fresh) {
  const evaluated = evaluateCandidates(materialized, fresh);
  const bySemanticKey = new Map(evaluated.map(item => [item.semanticKey, item]));
  return materialized.map(proposal => {
    const current = bySemanticKey.get(proposal.semanticKey) || evaluated.find(item => ruleHash(item.ruleTemplate) === ruleHash(proposal.ruleTemplate));
    if (!current || current.dependencyHash !== proposal.dependencyHash || current.status !== 'new'
      || current.metrics?.hasBlockingConflict) {
      throw codedError('PROPOSAL_STALE', `Proposal dependencies changed: ${proposal.id}`);
    }
    return { ...proposal, currentEvaluation: current };
  });
}

function matchingEmptyTransactions(snapshot, signature) {
  return (snapshot?.transactions || []).filter(row =>
    isEmptyPayeeTransaction(row) && matchesPayeeText(row, signature, true));
}

function payeeEvidence(proposal) {
  const reference = proposal?.predicateRef;
  const evidence = (proposal?.evidence || []).find(item => item?.transactionId === reference?.transactionId);
  if (!evidence?.transactionHash) throw codedError('PROPOSAL_STALE', `Payee evidence is unavailable: ${proposal.id}`);
  return evidence.transactionHash;
}

/**
 * Revalidates one approved empty-payee suggestion against the fresh snapshot.
 * The destination is reused by equivalent name or created only after approval;
 * historical selection uses the same predicate on current notes and bank text.
 * @param {any} proposal @param {Record<string, any>} fresh @param {string|undefined} overrideName
 */
function materializePayeeSuggestion(proposal, fresh, overrideName) {
  const reference = proposal?.predicateRef;
  const template = proposal?.ruleTemplate || {};
  const anchor = (fresh?.transactions || []).find(row => row.id === reference?.transactionId);
  if (!anchor || anchor.eligible !== true) {
    throw codedError('PROPOSAL_STALE', `Payee anchor is no longer eligible: ${proposal.id}`);
  }
  const extracted = extractPayeeProposal(anchor, reference);
  if (!extracted) throw codedError('PROPOSAL_STALE', `Payee text changed: ${proposal.id}`);
  const signature = { field: template.field, op: template.op, value: extracted.value, accountId: extracted.accountId };
  const conditions = payeeConditions(signature);
  const name = overrideName === undefined ? extracted.name : String(overrideName).trim();
  if (!safePayeeName(name)) throw codedError('INVALID_PAYEE_NAME', `Payee name is not safe: ${proposal.id}`);
  const payees = (fresh?.payees || []).filter(isAssignablePayee);
  const assignedPayee = anchor.payee_id
    ? payees.find(payee => String(payee.id) === String(anchor.payee_id)) : null;
  // A re-run after this suggestion applied already finds its payee on the
  // anchor: that is the intended state, not a stale proposal.
  const alreadyAssigned = Boolean(assignedPayee) && (
    (template.targetPayeeId && String(assignedPayee.id) === String(template.targetPayeeId))
    || (!template.targetPayeeId && payeeNameKey(assignedPayee.name) === payeeNameKey(name)));
  if (anchor.payee_id && !alreadyAssigned) {
    throw codedError('PROPOSAL_STALE', `Payee anchor already has another payee: ${proposal.id}`);
  }
  if (!alreadyAssigned && transactionHash(anchor) !== payeeEvidence(proposal)) {
    throw codedError('PROPOSAL_STALE', `Payee anchor changed: ${proposal.id}`);
  }
  let targetId = template.targetPayeeId ? String(template.targetPayeeId) : null;
  if (targetId) {
    const target = payees.find(payee => String(payee.id) === targetId);
    if (!target || payeeNameKey(target.name) !== payeeNameKey(extracted.name)) {
      throw codedError('PROPOSAL_STALE', `Payee destination changed: ${proposal.id}`);
    }
    if (overrideName !== undefined && payeeNameKey(overrideName) !== payeeNameKey(target.name)) {
      throw codedError('INVALID_PAYEE_NAME', `An existing payee cannot be renamed by a suggestion: ${proposal.id}`);
    }
    return {
      proposal, name: target.name, nameKey: payeeNameKey(target.name), targetId,
      create: false, conditions, signature,
    };
  }
  const key = payeeNameKey(name);
  const matches = payees.filter(payee => payeeNameKey(payee.name) === key);
  if (matches.length > 1) throw codedError('PROPOSAL_STALE', `Payee name is ambiguous: ${proposal.id}`);
  const reused = matches[0] || null;
  return {
    proposal, name: reused?.name || name, nameKey: key, targetId: reused ? String(reused.id) : null,
    create: !reused, conditions, signature,
  };
}

/**
 * Re-evaluates one materialized suggestion against the fresh snapshot using the
 * same evaluator that created the proposal, with the destination that will
 * actually be used after a name edit. Coverage by the same destination is not a
 * conflict (the plan reuses that rule); a live rule that disputes the text with
 * another destination, off-budget exposure or an ambiguous target blocks before
 * any write.
 * @param {any} entry @param {Record<string, any>} fresh
 */
function assertPayeeStillApplicable(entry, fresh) {
  const template = entry.proposal.ruleTemplate || {};
  const [current] = evaluatePayeeCandidates([{
    kind: 'payee', origin: 'payee',
    ruleTemplate: {
      type: 'payeeSuggestion', field: template.field, op: template.op,
      targetPayeeId: entry.targetId, valueHash: template.valueHash,
    },
    predicateRef: entry.proposal.predicateRef,
    semanticKey: entry.proposal.semanticKey,
    signature: { ...entry.signature, name: entry.name },
  }], fresh);
  if (!current || current.status === 'conflict' || current.metrics?.hasBlockingConflict) {
    throw codedError('PROPOSAL_STALE', `Payee proposal conflicts with current rules: ${entry.proposal.id}`,
      current?.conflicts);
  }
  return current;
}

/**
 * One entry per suggestion, one create per normalized name, and a transaction
 * may only be claimed once. Different destinations for the same transaction are
 * a conflict, never a last-writer-wins.
 * @param {any[]} proposals @param {Record<string, any>} fresh @param {Record<string, string>} overrides
 */
function preparePayeeSuggestions(proposals, fresh, overrides = {}) {
  const entries = (proposals || []).map(proposal =>
    materializePayeeSuggestion(proposal, fresh, overrides[proposal.id]));
  for (const entry of entries) assertPayeeStillApplicable(entry, fresh);
  const creates = new Map();
  const owners = new Map();
  for (const entry of entries) {
    const transactions = matchingEmptyTransactions(fresh, entry.signature);
    entry.transactionIds = transactions.map(row => row.id);
    if (entry.create) {
      const current = creates.get(entry.nameKey) || { name: entry.name, nameKey: entry.nameKey, proposalIds: [] };
      current.proposalIds.push(entry.proposal.id);
      creates.set(entry.nameKey, current);
    }
    for (const transactionId of entry.transactionIds) {
      const owner = owners.get(transactionId);
      const destination = entry.targetId || entry.nameKey;
      if (owner && owner !== destination) {
        throw codedError('PAYEE_CONFLICT', `Two suggestions disagree about transaction ${transactionId}`);
      }
      owners.set(transactionId, destination);
    }
  }
  return { entries, creates: [...creates.values()] };
}

function payeeActionValue(entry, createdIds) {
  const targetId = entry.targetId || createdIds.get(entry.nameKey) || null;
  if (!targetId) throw codedError('PAYEE_CONFLICT', `Payee was not resolved: ${entry.proposal.id}`);
  return targetId;
}

function payeeRule(entry, createdIds) {
  return {
    stage: 'pre', conditionsOp: 'and', conditions: structuredClone(entry.conditions),
    actions: [{ field: 'payee', op: 'set', value: payeeActionValue(entry, createdIds) }],
  };
}

// Create, then edit, then delete: a rule never goes before the one that covers it exists.
async function executePlan(api, plan, rulesBefore, context) {
  await createRules(api, plan.creates, context.writer, context.manifest, context.markMutated);
  await updateRules(api, plan.updates, rulesBefore, context);
  await deleteRules(api, plan.deletes, rulesBefore, context);
}

// A consolidation is recomputed from the fresh snapshot: it applies only if the
// rules still consolidate exactly as the proposal said.
function assertApprovedConsolidations(consolidations, fresh) {
  if (!consolidations.length) return;
  const current = new Set(evaluateConsolidations(fresh).map(item => item.semanticKey));
  for (const proposal of consolidations) {
    if (!current.has(proposal.semanticKey)) {
      throw codedError('PROPOSAL_STALE', `Consolidation dependencies changed: ${proposal.id}`);
    }
  }
}

function assertProtectedState(before, after) {
  if (!before || !after || before.sha256 !== after.sha256
    || semanticHash(before.tableNames || []) !== semanticHash(after.tableNames || [])) {
    throw codedError('PROTECTED_STATE_CHANGED', 'Transactions or budget tables changed during rule application');
  }
}

// Applying a rule never touches a schedule: every schedule must come out as it
// went in, next_date included.
function assertSchedulesPreserved(before, after) {
  const beforeById = new Map((before || []).map(schedule => [id(schedule.id), schedule]));
  const afterById = new Map((after || []).map(schedule => [id(schedule.id), schedule]));
  if (beforeById.size !== afterById.size || [...beforeById.keys()].some(scheduleId => !afterById.has(scheduleId))) {
    throw codedError('SCHEDULE_CHANGED', 'Schedule inventory changed during rule application');
  }
  for (const [scheduleId, prior] of beforeById) {
    const current = afterById.get(scheduleId);
    if (scheduleNextDate(prior) !== scheduleNextDate(current)) {
      throw codedError('SCHEDULE_CHANGED', `Schedule next_date changed: ${scheduleId}`);
    }
    if (scheduleHash(prior) !== scheduleHash(current)) {
      throw codedError('SCHEDULE_CHANGED', `Unexpected schedule change: ${scheduleId}`);
    }
  }
}

async function persistOperation(writer, manifest, operation) {
  manifest.operations.push(operation);
  await writer.write(manifest);
  return operation;
}

// Payees are created only after approval and before the rule that points at
// them. A live payee with the same normalized name is reused, so re-running a
// suggestion can never duplicate it.
async function createPayees(api, creates, writer, manifest, markMutated) {
  const createdIds = new Map();
  for (const entry of creates) {
    const current = (await api.getPayees()).filter(isAssignablePayee);
    const matching = current.filter(payee => payeeNameKey(payee.name) === entry.nameKey);
    if (matching.length > 1) throw codedError('PAYEE_CONFLICT', `Payee name is ambiguous: ${entry.name}`);
    if (matching.length === 1) {
      createdIds.set(entry.nameKey, id(matching[0].id));
      continue;
    }
    const operation = await persistOperation(writer, manifest, {
      type: 'createPayee', proposalIds: clone(entry.proposalIds), id: null, name: entry.name,
      intendedHash: fullHash({ name: entry.name }), state: 'pending',
    });
    markMutated();
    const createdId = createdRuleId(await api.createPayee({ name: entry.name }));
    assertValidCreatedId(createdId, manifest.inventories?.payees || [], manifest.operations, operation);
    operation.id = createdId;
    const payee = (await api.getPayees()).find(item => id(item.id) === createdId);
    if (!payee || payeeNameKey(payee.name) !== entry.nameKey) {
      throw codedError('PAYEE_POSTCHECK_FAILED', `Created payee did not come back as requested: ${createdId}`);
    }
    operation.appliedHash = fullHash(payee);
    operation.state = 'applied';
    await validateWrite(api, manifest, operation);
    await writer.write(manifest);
    createdIds.set(entry.nameKey, createdId);
  }
  return createdIds;
}

// Historical empties are filled one by one, each with a pending manifest entry.
// A transaction that gained a payee after the plan is left alone.
async function fillHistoricalPayees(api, entries, createdIds, writer, manifest, markMutated, fresh) {
  const jobs = [];
  const claimed = new Map();
  for (const entry of entries) {
    const payeeId = payeeActionValue(entry, createdIds);
    const transactions = matchingEmptyTransactions(fresh, entry.signature);
    for (const transaction of transactions) {
      const existing = claimed.get(transaction.id);
      if (existing) {
        // Reusing the same destination for the same text is one assignment,
        // owned by every proposal that selected it, never a second write.
        if (existing.payeeId !== payeeId) throw codedError('PAYEE_CONFLICT', `Transaction claimed twice: ${transaction.id}`);
        if (!existing.proposalIds.includes(entry.proposal.id)) existing.proposalIds.push(entry.proposal.id);
        continue;
      }
      const job = {
        id: transaction.id, payeeId, proposalIds: [entry.proposal.id],
        beforeHash: transactionHash(transaction),
      };
      claimed.set(transaction.id, job);
      jobs.push(job);
    }
  }
  for (const job of jobs) {
    const operation = await persistOperation(writer, manifest, {
      type: 'updateTransaction', proposalIds: clone(job.proposalIds), id: job.id,
      beforePayee: null, afterPayee: job.payeeId, beforeHash: job.beforeHash, state: 'pending',
    });
    markMutated();
    await api.updateTransaction(job.id, { payee: job.payeeId });
    operation.state = 'applied';
    await writer.write(manifest);
  }
}

function transactionUpdates(manifest) {
  const updates = new Map();
  for (const operation of manifest.operations || []) {
    if (operation.type === 'updateTransaction' && operation.state === 'applied') {
      updates.set(id(operation.id), id(operation.afterPayee));
    }
  }
  return updates;
}

// A suggestion is the only approval allowed to change a transaction, and only
// its payee: every other projected value must come out exactly as it went in.
// `payee_name` is the payee's display name, derived from the same assignment.
function stripPayeeName(projection) {
  const rest = { ...projection };
  delete rest.payee_name;
  return rest;
}

function assertTransactionsOnlyPayeeUpdated(beforeSnapshot, afterSnapshot, manifest) {
  const updates = transactionUpdates(manifest);
  const before = new Map((beforeSnapshot?.transactions || []).map(row => [id(row.id), transactionProjection(row)]));
  const after = new Map((afterSnapshot?.transactions || []).map(row => [id(row.id), transactionProjection(row)]));
  if (before.size !== after.size) {
    throw codedError('PROTECTED_STATE_CHANGED', 'Transaction inventory changed during payee application');
  }
  for (const [transactionId, prior] of before) {
    const current = after.get(transactionId);
    if (!current) throw codedError('PROTECTED_STATE_CHANGED', `Transaction disappeared: ${transactionId}`);
    if (updates.has(transactionId)) {
      if (prior.payee_id !== null && prior.payee_id !== undefined) {
        throw codedError('PROTECTED_STATE_CHANGED', `Suggested transaction already had a payee: ${transactionId}`);
      }
      if (current.payee_id !== updates.get(transactionId)) {
        throw codedError('PROTECTED_STATE_CHANGED', `Suggested transaction kept the wrong payee: ${transactionId}`);
      }
      if (fullHash({ ...stripPayeeName(prior), payee_id: updates.get(transactionId) }) !== fullHash(stripPayeeName(current))) {
        throw codedError('PROTECTED_STATE_CHANGED', `Suggested transaction changed beyond its payee: ${transactionId}`);
      }
      continue;
    }
    if (fullHash(prior) !== fullHash(current)) {
      throw codedError('PROTECTED_STATE_CHANGED', `Untouched transaction changed: ${transactionId}`);
    }
  }
}

function recordTransactionAfterHashes(manifest, afterSnapshot) {
  const rows = new Map((afterSnapshot?.transactions || []).map(row => [id(row.id), row]));
  for (const operation of manifest.operations || []) {
    if (operation.type !== 'updateTransaction' || !rows.has(id(operation.id))) continue;
    operation.afterHash = transactionHash(rows.get(id(operation.id)));
  }
}

// Intentional payee updates are excluded from the table digest; the snapshot
// comparison above proves exactly which rows changed and how.
function assertProtectedStateExceptTransactions(before, after) {
  const strip = state => (state?.tables || [])
    .filter(table => String(table.name).toLowerCase() !== 'transactions')
    .map(table => [String(table.name), table.sha256]);
  if (!before || !after
    || semanticHash(before.tableNames || []) !== semanticHash(after.tableNames || [])
    || semanticHash(strip(before)) !== semanticHash(strip(after))) {
    throw codedError('PROTECTED_STATE_CHANGED', 'Budget tables changed during payee application');
  }
}

function createdRuleId(created) {
  if (typeof created === 'string') return created;
  return id(created?.id);
}

function assertValidCreatedId(createdId, preInventory, operations, operation) {
  if (!createdId || !ENTITY_ID_RE.test(createdId) || inventoryIds(preInventory).has(createdId)
    || operations.some(candidate => candidate !== operation && id(candidate.id) === createdId)) {
    throw codedError('INVALID_CREATED_ID', `Actual returned an unsafe created ID: ${createdId || '<missing>'}`);
  }
}

async function validateWrite(api, manifest, prospective) {
  const [rules, payees] = await Promise.all([api.getRules(), api.getPayees()]);
  assertEntityInventory('rules', rules, manifest, prospective);
  assertEntityInventory('payees', payees, manifest, prospective);
}

async function createRules(api, creates, writer, manifest, markMutated) {
  for (const entry of creates) {
    const operation = await persistOperation(writer, manifest, {
      type: 'createRule', proposalIds: clone(entry.proposalIds), id: null,
      intendedKind: entry.rule.stage === 'pre' ? 'pre' : 'regular',
      intendedHash: ruleHash(entry.rule), appliedHash: ruleHash(entry.rule), state: 'pending',
    });
    markMutated();
    const created = await api.createRule(clone(entry.rule));
    const createdId = createdRuleId(created);
    assertValidCreatedId(createdId, manifest.inventories?.rules || [], manifest.operations, operation);
    await validateWrite(api, manifest, { ...operation, id: createdId });
    operation.id = createdId;
    operation.state = 'applied';
    await writer.write(manifest);
  }
}

function rawRule(rulesBefore, ruleId) {
  const rule = (rulesBefore || []).find(item => id(item.id) === ruleId);
  if (!rule) throw codedError('PROPOSAL_STALE', `Planned rule is not in Actual: ${ruleId}`);
  return rule;
}

async function updateRules(api, updates, rulesBefore, { writer, manifest, managedIds, markMutated }) {
  for (const entry of updates) {
    const before = rawRule(rulesBefore, entry.id);
    const after = applyPlannedConditions(before, entry.after);
    const operation = await persistOperation(writer, manifest, {
      type: 'updateRule', proposalIds: clone(entry.proposalIds), id: entry.id, before: clone(before),
      beforeHash: fullHash(before), intendedHash: ruleHash(after), managed: managedIds.has(entry.id), state: 'pending',
    });
    markMutated();
    await api.updateRule(clone(after));
    await validateWrite(api, manifest, operation);
    operation.state = 'applied';
    await writer.write(manifest);
  }
}

// The whole rule goes into the manifest (0600, beside the full budget backup):
// a rollback recreates it from there.
async function deleteRules(api, deletes, rulesBefore, { writer, manifest, managedIds, markMutated }) {
  for (const entry of deletes) {
    const rule = rawRule(rulesBefore, entry.id);
    const operation = await persistOperation(writer, manifest, {
      type: 'deleteRule', proposalIds: clone(entry.proposalIds), id: entry.id, rule: clone(rule),
      beforeHash: fullHash(rule), contentHash: ruleHash(rule), managed: managedIds.has(entry.id), state: 'pending',
    });
    markMutated();
    await api.deleteRule(entry.id);
    await validateWrite(api, manifest, operation);
    operation.state = 'applied';
    await writer.write(manifest);
  }
}

// The inventory check proves edits and deletions landed as planned; a created
// rule must also be one the Automação manages.
async function assertAppliedEntities(api, manifest) {
  const [rules, payees] = await Promise.all([api.getRules(), api.getPayees()]);
  assertEntityInventory('rules', rules, manifest);
  assertEntityInventory('payees', payees, manifest);
  const current = new Map(rules.map(rule => [id(rule.id), rule]));
  for (const operation of manifest.operations) {
    if (operation.type === 'createPayee') {
      const payee = payees.find(item => id(item.id) === id(operation.id));
      if (!payee || fullHash(payee) !== operation.appliedHash) {
        throw codedError('PAYEE_POSTCHECK_FAILED', `Applied payee failed verification: ${operation.id}`);
      }
      continue;
    }
    if (operation.type !== 'createRule') continue;
    const rule = current.get(id(operation.id));
    const validation = validateManagedRule(rule);
    if (!rule || !validation.ok || !['pre', 'regular'].includes(validation.kind)
      || ruleHash(rule) !== operation.appliedHash) {
      throw codedError('RULE_POSTCHECK_FAILED', `Applied rule failed verification: ${operation.id}`);
    }
  }
}

// A create whose SDK call may or may not have landed: the only new rule that is
// not claimed by another operation and hashes as intended is the one it made.
async function reconcilePendingCreate(api, manifest, operation) {
  const preIds = inventoryIds(manifest.inventories?.rules || []);
  const claimedIds = new Set((manifest.operations || [])
    .filter(candidate => candidate !== operation && id(candidate.id))
    .map(candidate => id(candidate.id)));
  const current = await api.getRules();
  const newlyAppeared = current.filter(item => !preIds.has(id(item.id)) && !claimedIds.has(id(item.id)));
  if (newlyAppeared.length === 0) {
    operation.reconciliation = { result: 'not_created' };
    return null;
  }
  const matches = newlyAppeared.filter(item => ruleHash(item) === operation.intendedHash);
  if (newlyAppeared.length !== 1 || matches.length !== 1 || !ENTITY_ID_RE.test(id(matches[0].id) || '')) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', 'Pending createRule has ambiguous SDK state');
  }
  operation.id = id(matches[0].id);
  operation.reconciliation = { result: 'discovered', id: operation.id, hash: ruleHash(matches[0]) };
  return operation.id;
}

async function verifyAppliedCreate(api, manifest, operation) {
  const expectedHash = operation.intendedHash || operation.appliedHash;
  const createdId = id(operation.id);
  if (!createdId || !ENTITY_ID_RE.test(createdId)) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', 'Cannot verify applied createRule');
  }
  const preInventory = manifest.inventories?.rules;
  if (preInventory && inventoryIds(preInventory).has(createdId)) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', 'Applied createRule reused a prior ID');
  }
  const current = (await api.getRules()).filter(item => id(item.id) === createdId);
  if (current.length === 0) return null;
  if (current.length !== 1 || (expectedHash && ruleHash(current[0]) !== expectedHash)) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', 'Applied createRule diverged before rollback');
  }
  return createdId;
}

function copyReconciliationProgress(operation, journalOperation) {
  if (!journalOperation || journalOperation === operation) return;
  journalOperation.id = operation.id;
  journalOperation.reconciliation = clone(operation.reconciliation);
}

function copyRestoreProgress(operation, journalOperation) {
  if (journalOperation && journalOperation !== operation) journalOperation.restoredId = operation.restoredId;
}

async function undoCreate(api, manifest, operation) {
  const createdId = operation.state === 'pending'
    ? await reconcilePendingCreate(api, manifest, operation) : await verifyAppliedCreate(api, manifest, operation);
  if (createdId) await api.deleteRule(createdId);
}

// An edit is undone only from the content it wrote; if it never landed there
// is nothing to undo, and anything else is a later change we will not discard.
async function undoUpdate(api, operation) {
  const current = (await api.getRules()).find(rule => id(rule.id) === id(operation.id));
  if (!current) throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Edited rule disappeared: ${operation.id}`);
  if (ruleHash(current) === ruleHash(operation.before)) return;
  if (ruleHash(current) !== operation.intendedHash) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Edited rule diverged before rollback: ${operation.id}`);
  }
  await api.updateRule(clone(operation.before));
}

// A deleted rule comes back WITHOUT its old ID: createRule with it returns
// success and leaves the rule invisible (Actual keeps the tombstone).
async function undoDelete(api, operation) {
  const rules = await api.getRules();
  if (rules.some(rule => id(rule.id) === id(operation.id))) return;
  if (operation.restoredId && rules.some(rule => id(rule.id) === id(operation.restoredId) && ruleHash(rule) === operation.contentHash)) return;
  const rule = clone(operation.rule);
  delete rule.id;
  const restoredId = createdRuleId(await api.createRule(rule));
  const restored = (await api.getRules()).find(item => id(item.id) === restoredId);
  if (!restored || ruleHash(restored) !== operation.contentHash) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Deleted rule did not come back as it was: ${operation.id}`);
  }
  operation.restoredId = restoredId;
}

async function undoTransactionUpdate(api, operation, snapshot) {
  const transaction = (snapshot?.transactions || []).find(row => id(row.id) === id(operation.id));
  if (!transaction) throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Suggested transaction disappeared: ${operation.id}`);
  if (transaction.payee_id === null || transaction.payee_id === undefined) return;
  if (id(transaction.payee_id) !== id(operation.afterPayee)) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Suggested transaction changed before rollback: ${operation.id}`);
  }
  if (operation.afterHash && transactionHash(transaction) !== operation.afterHash) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Suggested transaction diverged before rollback: ${operation.id}`);
  }
  await api.updateTransaction(operation.id, { payee: null });
}

// A createPayee whose SDK call may or may not have landed: the only new payee
// not in the pre-application inventory and not claimed by another operation,
// with the requested name, is the one it made.
async function reconcilePendingPayee(api, manifest, operation) {
  const preIds = inventoryIds(manifest.inventories?.payees || []);
  const claimedIds = new Set((manifest.operations || [])
    .filter(candidate => candidate !== operation && id(candidate.id))
    .map(candidate => id(candidate.id)));
  const nameKey = payeeNameKey(operation.name);
  const current = (await api.getPayees()).filter(payee => !payee?.tombstone);
  const knownId = id(operation.id);
  if (knownId) {
    const known = current.find(payee => id(payee.id) === knownId);
    if (known && !preIds.has(knownId) && payeeNameKey(known.name) === nameKey) return knownId;
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', 'Pending createPayee has ambiguous SDK state');
  }
  const newlyAppeared = current.filter(payee => !preIds.has(id(payee.id)) && !claimedIds.has(id(payee.id)));
  if (newlyAppeared.length === 0) {
    operation.reconciliation = { result: 'not_created' };
    return null;
  }
  const matches = newlyAppeared.filter(payee => payeeNameKey(payee.name) === nameKey);
  if (newlyAppeared.length !== 1 || matches.length !== 1 || !ENTITY_ID_RE.test(id(matches[0].id) || '')) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', 'Pending createPayee has ambiguous SDK state');
  }
  operation.id = id(matches[0].id);
  operation.appliedHash = fullHash(matches[0]);
  operation.reconciliation = { result: 'discovered', id: operation.id, hash: operation.appliedHash };
  return operation.id;
}

// A payee exists only while a rule or transaction points at it. Rules and the
// transactions this application assigned were undone before this step; a later
// reference is a manual decision and blocks deletion.
async function undoCreatePayee(api, manifest, operation, snapshot, ownTransactionIds) {
  const createdId = operation.state === 'pending'
    ? await reconcilePendingPayee(api, manifest, operation) : id(operation.id);
  if (!createdId) return;
  const payees = await api.getPayees();
  const payee = payees.find(item => id(item.id) === createdId);
  if (!payee) return;
  if (operation.appliedHash && fullHash(payee) !== operation.appliedHash) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Created payee changed before rollback: ${createdId}`);
  }
  const rules = await api.getRules();
  const referenced = rules.some(rule => (rule.actions || []).some(action => id(action.value) === createdId));
  if (referenced) throw codedError('ROLLBACK_RECONCILIATION_FAILED', `Created payee is still referenced: ${createdId}`);
  const laterTransaction = (snapshot?.transactions || []).find(row =>
    id(row.payee_id) === createdId && !ownTransactionIds.has(id(row.id)));
  if (laterTransaction) {
    throw codedError('ROLLBACK_RECONCILIATION_FAILED',
      `Created payee is still referenced by a later transaction: ${laterTransaction.id}`);
  }
  await api.deletePayee(createdId);
}

async function rollbackLogical(api, manifest, writer = null, journal = manifest, snapshot = null) {
  const operations = manifest.operations || [];
  const ownTransactionIds = new Set(operations
    .filter(operation => operation.type === 'updateTransaction')
    .map(operation => id(operation.id)));
  for (let index = operations.length - 1; index >= 0; index--) {
    const operation = operations[index];
    if (!['pending', 'applied'].includes(operation.state)) continue;
    if (operation.type === 'createRule') {
      await undoCreate(api, manifest, operation);
      copyReconciliationProgress(operation, journal.operations?.[index]);
    } else if (operation.type === 'updateRule') {
      await undoUpdate(api, operation);
    } else if (operation.type === 'deleteRule') {
      await undoDelete(api, operation);
      copyRestoreProgress(operation, journal.operations?.[index]);
    } else if (operation.type === 'updateTransaction') {
      await undoTransactionUpdate(api, operation, snapshot);
    } else if (operation.type === 'createPayee') {
      await undoCreatePayee(api, manifest, operation, snapshot, ownTransactionIds);
    } else {
      continue;
    }
    if (journal.operations?.[index]) journal.operations[index].rollbackState = 'applied';
    if (writer) await writer.write(journal);
  }
  await api.sync();
}

function applicationDbPath(sdk) {
  return sdk?.dbPath || findBudgetDbPath();
}

function errorText(error) {
  const code = error instanceof Error ? /** @type {any} */ (error).code : null;
  return error instanceof Error ? `${code ? `${code}: ` : ''}${error.message}` : String(error);
}

function assertRepresentativeDatabase(backupPath, dbPath, captureFingerprint) {
  const backupFingerprint = captureFingerprint(backupPath);
  const activeFingerprint = captureFingerprint(dbPath);
  if (!backupFingerprint?.sha256 || backupFingerprint.sha256 !== activeFingerprint?.sha256) {
    throw codedError('ACTIVE_DATABASE_CHANGED', 'Active Actual database changed after the representative backup');
  }
  return activeFingerprint;
}

function requireActiveIntegrity(dbPath, checkIntegrity) {
  try {
    if (checkIntegrity(dbPath) !== 'ok') throw new Error('integrity_check did not return ok');
  } catch (error) {
    throw codedError('ACTIVE_DATABASE_INTEGRITY_FAILED', 'Active Actual database failed integrity_check', errorText(error));
  }
}

function prepareApprovedApplication(proposals, fresh, payeeNames) {
  const detectors = proposals.filter(proposal => proposal.origin === 'detector');
  const consolidations = proposals.filter(proposal => proposal.origin === 'consolidation');
  const payeeProposals = proposals.filter(proposal => proposal.kind === 'payee');
  const materializedDetectors = assertApprovedDependencies(
    detectors.map(proposal => materializeProposal(proposal, fresh)), fresh);
  assertApprovedConsolidations(consolidations, fresh);
  return { materializedDetectors, consolidations, payeePlan: preparePayeeSuggestions(payeeProposals, fresh, payeeNames) };
}

// The payee rule the effective plan would write, with a symbolic destination
// while the payee still has no ID.
function validationPayeeRule(entry) {
  return {
    stage: 'pre', conditionsOp: 'and', conditions: structuredClone(entry.conditions),
    actions: [{
      field: 'payee', op: 'set',
      value: entry.targetId || `${PENDING_PAYEE_PREFIX}${entry.nameKey}`,
    }],
  };
}

function effectivePlanRules(fresh, plan) {
  const rules = new Map();
  for (const rule of fresh?.rules || []) rules.set(`rule:${id(rule.id)}`, { rule, touched: false });
  for (const update of plan.updates) rules.set(`rule:${id(update.id)}`, { rule: update.after, touched: true });
  for (const removed of plan.deletes) rules.delete(`rule:${id(removed.id)}`);
  plan.creates.forEach((created, index) => rules.set(`create:${index}`, { rule: created.rule, touched: true }));
  return [...rules.values()];
}

// Validators run per proposal, so a PRE and an empty-payee suggestion can each
// pass alone while together they write two rules that claim the same imports
// for different payees. Compose the effective plan first, before any payee,
// rule or transaction write: a conflict blocks the whole batch.
function assertCombinedPlanConsistent(prepared, fresh) {
  const plan = planRuleChanges(fresh, prepared.consolidations, [
    ...prepared.materializedDetectors.map(proposal => ({ id: proposal.id, rule: proposal.rule })),
    ...prepared.payeePlan.entries.map(entry => ({ id: entry.proposal.id, rule: validationPayeeRule(entry) })),
  ]);
  const names = createDestinationResolver(fresh);
  const assignments = effectivePlanRules(fresh, plan)
    .map(item => ({ ...item, destinations: payeeDestinations(item.rule, names) }))
    .filter(item => item.destinations.length);
  const rows = fresh?.transactions || [];
  for (let leftIndex = 0; leftIndex < assignments.length; leftIndex++) {
    for (let rightIndex = leftIndex + 1; rightIndex < assignments.length; rightIndex++) {
      const left = assignments[leftIndex];
      const right = assignments[rightIndex];
      if (!left.touched && !right.touched) continue;
      if (sameDestinations(left.destinations, right.destinations)) continue;
      if (!mayMeet(left.rule, right.rule, rows)) continue;
      throw codedError('PAYEE_CONFLICT',
        `Combined plan assigns different payees to the same transactions: ${left.destinations.join(', ')} vs ${right.destinations.join(', ')}`,
        { destinations: [left.destinations, right.destinations] });
    }
  }
}

async function executeApprovedWrites({
  api, prepared, fresh, writer, manifest, rulesBefore, managedIds, markMutated,
  dbPath, captureState, checkIntegrity, readSnapshot, now,
}) {
  assertCombinedPlanConsistent(prepared, fresh);
  const createdPayees = await createPayees(api, prepared.payeePlan.creates, writer, manifest, markMutated);
  const plan = planRuleChanges(fresh, prepared.consolidations, [
    ...prepared.materializedDetectors.map(proposal => ({ id: proposal.id, rule: proposal.rule })),
    ...prepared.payeePlan.entries.map(entry => ({ id: entry.proposal.id, rule: payeeRule(entry, createdPayees) })),
  ]);
  await executePlan(api, plan, rulesBefore, { writer, manifest, managedIds, markMutated });
  await fillHistoricalPayees(api, prepared.payeePlan.entries, createdPayees, writer, manifest, markMutated, fresh);
  await api.sync();
  requireActiveIntegrity(dbPath, checkIntegrity);
  const afterSnapshot = await readSnapshot({ api, now: now() });
  recordTransactionAfterHashes(manifest, afterSnapshot);
  assertTransactionsOnlyPayeeUpdated(fresh, afterSnapshot, manifest);
  const protectedAfter = captureState(dbPath);
  const schedulesAfter = await api.getSchedules();
  if (transactionUpdates(manifest).size) assertProtectedStateExceptTransactions(manifest.protectedBefore, protectedAfter);
  else assertProtectedState(manifest.protectedBefore, protectedAfter);
  assertSchedulesPreserved(manifest.schedulesBefore, schedulesAfter);
  await assertAppliedEntities(api, manifest);
  return protectedAfter;
}

async function applyApprovedProposals(options) {
  const {
    proposalIds, store, sdk, payeeNames = {},
    backup = createVerifiedBudgetBackup,
    captureState = captureProtectedState,
    manifestWriter = createManifestWriter,
    readSnapshot = readHistorySnapshot,
    captureFingerprint = captureDatabaseFingerprint,
    checkIntegrity = assertBudgetIntegrity,
    now = () => new Date(),
  } = options || {};
  if (!store || !sdk?.stabilizeActualAPI || !sdk?.shutdown || !sdk?.loadActualAPIFromCache) {
    throw codedError('INVALID_APPLICATION', 'store and safe SDK lifecycle are required');
  }
  const proposals = loadApprovedProposals(proposalIds, store);
  const expectedProposals = proposals.map(expectedProposalIdentity);
  const application = store.createApplication({ proposalIds, status: 'running' });
  const dbPath = applicationDbPath(sdk);
  let writer = null;
  let manifest = null;
  let api = null;
  let mutated = false;

  try {
    await sdk.stabilizeActualAPI();
    await sdk.shutdown();
    const verifiedBackup = backup(dbPath, `pre-import-rules-${application.id}`);
    store.updateApplication(application.id, {
      backupPath: verifiedBackup.path, backupSha256: verifiedBackup.sha256,
    });
    writer = manifestWriter(verifiedBackup.path);
    api = await sdk.loadActualAPIFromCache();
    assertRepresentativeDatabase(verifiedBackup.path, dbPath, captureFingerprint);
    const fresh = await readSnapshot({ api, now: now() });
    const prepared = prepareApprovedApplication(proposals, fresh, payeeNames);
    const [rulesBefore, payeesBefore, schedulesBefore] = await Promise.all([
      api.getRules(), api.getPayees(), api.getSchedules(),
    ]);
    const protectedBefore = captureState(dbPath);
    manifest = /** @type {Record<string, any>} */ ({
      version: 1, kind: 'apply', applicationId: application.id, state: 'prepared',
      proposalIds: clone(proposalIds), backup: clone(verifiedBackup), protectedBefore,
      schedulesBefore, operations: [],
      inventories: {
        rules: entityInventory(rulesBefore || []),
        payees: entityInventory(payeesBefore || []),
        schedules: entityInventory(schedulesBefore || []),
      },
      createdAt: now().toISOString(),
    });
    await writer.write(manifest);
    store.updateApplication(application.id, { manifestPath: writer.path });

    // From here on, every SDK write has a pending manifest entry already on disk.
    const managedIds = new Set(store.listManagedRules().map(rule => rule.actualRuleId));
    const protectedAfter = await executeApprovedWrites({
      api, prepared, fresh, writer, manifest, rulesBefore, managedIds,
      markMutated: () => { mutated = true; }, dbPath, captureState, checkIntegrity, readSnapshot, now,
    });
    manifest.state = 'completed';
    manifest.protectedAfter = protectedAfter;
    manifest.completedAt = now().toISOString();
    await writer.write(manifest);
    const finalized = store.finalizeApplication(application.id, expectedProposals);
    await rebaseAfterApply(api, store, manifest);
    return finalized;
  } catch (error) {
    if (mutated && api && manifest && writer) {
      try {
        manifest.state = 'rolling_back';
        await writer.write(manifest);
        const rollbackSnapshot = await readSnapshot({ api, now: now() }).catch(() => null);
        await rollbackLogical(api, manifest, writer, manifest, rollbackSnapshot);
        requireActiveIntegrity(dbPath, checkIntegrity);
        await assertRollbackResult(api, manifest, () => readSnapshot({ api, now: now() }));
        if (transactionUpdates(manifest).size) assertProtectedStateExceptTransactions(manifest.protectedBefore, captureState(dbPath));
        else assertProtectedState(manifest.protectedBefore, captureState(dbPath));
        manifest.state = 'rolled_back';
        manifest.rollbackCompletedAt = now().toISOString();
        await writer.write(manifest);
        store.updateApplication(application.id, { status: 'rolled_back', error: errorText(error) });
      } catch (rollbackError) {
        store.updateApplication(application.id, {
          status: 'rollback_failed', error: `${errorText(error)}; rollback: ${errorText(rollbackError)}`,
        });
        error.rollbackError = rollbackError;
      }
    } else {
      store.updateApplication(application.id, { status: 'failed', error: errorText(error) });
    }
    throw error;
  }
}

// Rollback deletes the rules an application created. It refuses when anything
// the manifest inventoried changed since: undoing on top of a later edit would
// silently discard it.
function assertApplicationCompatible(manifest, rules, payees, schedules, snapshot) {
  assertEntityInventory('rules', rules, manifest, null, 'APPLICATION_DIVERGED');
  assertEntityInventory('payees', payees, manifest, null, 'APPLICATION_DIVERGED');
  for (const operation of manifest.operations || []) {
    if (operation.type !== 'updateTransaction' || operation.state !== 'applied') continue;
    const row = (snapshot?.transactions || []).find(item => id(item.id) === id(operation.id));
    if (!row || id(row.payee_id) !== id(operation.afterPayee)
      || (operation.afterHash && transactionHash(row) !== operation.afterHash)) {
      throw codedError('APPLICATION_DIVERGED', `Suggested transaction changed after application: ${operation.id}`);
    }
  }
  try {
    assertSchedulesPreserved(manifest.schedulesBefore || [], schedules);
  } catch (error) {
    throw codedError('APPLICATION_DIVERGED', 'Schedule inventory changed after application', errorText(error));
  }
}

function assertSourceManifest(source, manifest, { rollingBack = false } = {}) {
  const inventoryNames = ['rules', 'payees', 'schedules'];
  const validState = manifest?.state === 'completed'
    || (rollingBack && source.status === 'rollback_failed' && manifest?.state === 'rolling_back');
  if (!manifest || manifest.version !== 1 || manifest.kind !== 'apply' || !validState
    || manifest.applicationId !== source.id || !Array.isArray(manifest.operations)
    || !Array.isArray(manifest.proposalIds)
    || !manifest.inventories || inventoryNames.some(name => !Array.isArray(manifest.inventories[name]))
    || !Array.isArray(manifest.schedulesBefore)
    || fullHash(manifest.proposalIds) !== fullHash(source.proposalIds)) {
    throw codedError('INVALID_APPLICATION_MANIFEST', `Invalid source manifest: ${source.id}`);
  }
  for (const name of inventoryNames) {
    const seen = new Set();
    for (const entry of manifest.inventories[name]) {
      const entryId = id(entry?.id);
      if (!entry || Object.keys(entry).sort().join(',') !== 'hash,id' || !entryId || seen.has(entryId)
        || !/^[a-f0-9]{64}$/.test(entry.hash || '')) {
        throw codedError('INVALID_APPLICATION_MANIFEST', `Invalid ${name} inventory in manifest: ${source.id}`);
      }
      seen.add(entryId);
    }
  }
  for (const operation of manifest.operations) {
    assertRollbackOperation(source, operation, { allowPending: rollingBack });
  }
}

const HEX_HASH = /^[a-f0-9]{64}$/;

// The recovery branch only verifies a rollback_failed apply, never writes it.
// A journal entry may still be pending when the SDK mutated and rejected, so
// accept it here only with its full schema; the restored inventories and the
// exact protected state remain responsible for proving that recovery is safe.
function assertPendingOperation(source, operation) {
  const operationId = id(operation.id);
  const validId = operationId === null || ENTITY_ID_RE.test(operationId);
  const valid = {
    createRule: () => validId && HEX_HASH.test(operation.intendedHash || '')
      && operation.intendedHash === operation.appliedHash,
    updateRule: () => Boolean(operationId) && validId && HEX_HASH.test(operation.beforeHash || '')
      && HEX_HASH.test(operation.intendedHash || '')
      && operation.before && typeof operation.before === 'object' && id(operation.before.id) === operationId,
    deleteRule: () => Boolean(operationId) && validId && HEX_HASH.test(operation.beforeHash || '')
      && HEX_HASH.test(operation.contentHash || '')
      && operation.rule && typeof operation.rule === 'object' && id(operation.rule.id) === operationId,
    createPayee: () => validId && typeof operation.name === 'string' && operation.name.length > 0
      && HEX_HASH.test(operation.intendedHash || '')
      && (!operationId || HEX_HASH.test(operation.appliedHash || '')),
    updateTransaction: () => Boolean(operationId) && validId && HEX_HASH.test(operation.beforeHash || '')
      && operation.afterPayee !== undefined && operation.beforePayee === null,
  }[operation.type];
  if (!valid || !valid() || !Array.isArray(operation.proposalIds)) {
    throw codedError('INVALID_APPLICATION_MANIFEST', `Invalid pending rollback operation in manifest: ${source.id}`);
  }
}

function assertRollbackOperation(source, operation, { allowPending = false } = {}) {
  if (allowPending && operation?.state === 'pending') return assertPendingOperation(source, operation);
  if (!operation || operation.state !== 'applied' || !id(operation.id)) {
    throw codedError('INVALID_APPLICATION_MANIFEST', `Invalid rollback operation in manifest: ${source.id}`);
  }
  const valid = {
    createRule: () => HEX_HASH.test(operation.appliedHash || ''),
    updateRule: () => HEX_HASH.test(operation.intendedHash || '') && operation.before && typeof operation.before === 'object'
      && id(operation.before.id) === id(operation.id),
    deleteRule: () => HEX_HASH.test(operation.contentHash || '') && operation.rule && typeof operation.rule === 'object'
      && id(operation.rule.id) === id(operation.id),
    createPayee: () => HEX_HASH.test(operation.appliedHash || '') && typeof operation.name === 'string',
    updateTransaction: () => HEX_HASH.test(operation.beforeHash || '') && operation.afterPayee !== undefined
      && operation.beforePayee === null,
  }[operation.type];
  if (!valid || !valid()) {
    throw codedError('INVALID_APPLICATION_MANIFEST', `Invalid rule operation in manifest: ${source.id}`);
  }
}

function managedBaseline(rule) {
  const projected = snapshotRule(rule);
  return { semanticHash: semanticHash(projected), rule: projected };
}

// The Automação's own edits and deletions move the baseline of watched rules,
// or the next analysis would report them as changed in Actual.
async function rebaseAfterApply(api, store, manifest) {
  const touched = (manifest.operations || []).filter(operation => operation.managed && operation.state === 'applied');
  if (!touched.length) return;
  const rules = new Map((await api.getRules()).map(rule => [id(rule.id), rule]));
  store.rebaseManagedRules({
    updates: touched.filter(operation => operation.type === 'updateRule' && rules.has(id(operation.id)))
      .map(operation => ({ actualRuleId: id(operation.id), ...managedBaseline(rules.get(id(operation.id))) })),
    removals: touched.filter(operation => operation.type === 'deleteRule').map(operation => id(operation.id)),
  });
}

// Undone: an edited watched rule is watched as it was again; a deleted one is
// adopted again under the ID it came back with.
async function rebaseAfterRollback(api, store, manifest) {
  const touched = (manifest.operations || []).filter(operation => operation.managed);
  if (!touched.length) return;
  const rules = new Map((await api.getRules()).map(rule => [id(rule.id), rule]));
  const kindOf = rule => (rule.stage === 'pre' ? 'pre' : 'regular');
  store.rebaseManagedRules({
    updates: touched.filter(operation => operation.type === 'updateRule' && rules.has(id(operation.id)))
      .map(operation => ({ actualRuleId: id(operation.id), ...managedBaseline(rules.get(id(operation.id))) })),
  });
  store.adoptManagedRules(touched.filter(operation => operation.type === 'deleteRule' && rules.has(id(operation.restoredId)))
    .map(operation => {
      const { semanticHash: hash, rule } = managedBaseline(rules.get(id(operation.restoredId)));
      return { semanticKey: hash, actualRuleId: id(operation.restoredId), kind: kindOf(rule), semanticHash: hash, source: 'initial', rule };
    }));
}

async function assertRollbackResult(api, sourceManifest, readSnapshot = null) {
  const [rules, payees, schedules] = await Promise.all([api.getRules(), api.getPayees(), api.getSchedules()]);
  const rulesById = new Map(rules.map(rule => [id(rule.id), rule]));
  for (const operation of sourceManifest.operations || []) {
    if (operation.type === 'createRule' && ['pending', 'applied'].includes(operation.state)
      && operation.id && rulesById.has(id(operation.id))) {
      throw codedError('ROLLBACK_POSTCHECK_FAILED', `Created rule still exists: ${operation.id}`);
    }
  }
  if (readSnapshot && (sourceManifest.operations || []).some(operation => operation.type === 'updateTransaction')) {
    const snapshot = await readSnapshot({ api, now: new Date() });
    for (const operation of sourceManifest.operations || []) {
      if (operation.type !== 'updateTransaction' || operation.state !== 'applied') continue;
      const row = (snapshot?.transactions || []).find(item => id(item.id) === id(operation.id));
      if (!row || (row.payee_id !== null && row.payee_id !== undefined)
        || (operation.beforeHash && transactionHash(row) !== operation.beforeHash)) {
        throw codedError('ROLLBACK_POSTCHECK_FAILED', `Suggested transaction was not restored: ${operation.id}`);
      }
    }
  }
  assertEntityInventoryRestored('rules', rules, sourceManifest);
  assertEntityInventoryRestored('payees', payees, sourceManifest);
  assertEntityInventoryRestored('schedules', schedules, sourceManifest);
}

// A rollback_failed apply can only be settled when the manifest still carries
// the complete pre-apply protected state. Rule/payee/schedule hashes alone do
// not prove that no transaction was left behind: the SDK may have created
// transfer counterparts that never belonged to the original inventory. Without
// a transactions digest (old manifests), fail closed instead of inferring.
function assertFailedRollbackEvidence(sourceManifest) {
  const before = sourceManifest?.protectedBefore;
  const tables = Array.isArray(before?.tables) ? before.tables : [];
  const transactions = tables.find(table => String(table?.name).toLowerCase() === 'transactions');
  const tableNames = Array.isArray(before?.tableNames)
    ? before.tableNames.map(name => String(name).toLowerCase()) : [];
  const complete = typeof before?.sha256 === 'string' && HEX_HASH.test(before.sha256)
    && tableNames.includes('transactions')
    && transactions && HEX_HASH.test(transactions.sha256 || '')
    && Number.isInteger(transactions.rowCount) && transactions.rowCount >= 0;
  if (!complete) {
    throw codedError('ROLLBACK_EVIDENCE_MISSING',
      'Rollback evidence does not contain the pre-application transaction inventory; keeping rollback_failed');
  }
}

// The pre-apply protected state is the only complete inventory of the budget a
// rollback must restore. Settling requires an exact match, transactions
// included: leftover counterparts or any unknown change keep the application
// rollback_failed. This path never writes rules, payees or transactions.
async function settleFailedRollback({
  source, sourceManifest, store, sdk, captureState, checkIntegrity, readSnapshot,
  excludeTransactionIds = [],
}) {
  const dbPath = applicationDbPath(sdk);
  await sdk.stabilizeActualAPI();
  await sdk.shutdown();
  const api = await sdk.loadActualAPIFromCache();
  requireActiveIntegrity(dbPath, checkIntegrity);
  assertFailedRollbackEvidence(sourceManifest);
  const hasTransactionUpdates = transactionUpdates(sourceManifest).size > 0;
  await assertRollbackResult(api, sourceManifest,
    hasTransactionUpdates ? (options => readSnapshot({ api: options.api, now: options.now })) : null);
  const protectedAfter = excludeTransactionIds.length
    ? captureState(dbPath, { excludeTransactionIds }) : captureState(dbPath);
  if (!protectedAfter || protectedAfter.sha256 !== sourceManifest.protectedBefore.sha256
    || semanticHash(protectedAfter.tableNames || [])
      !== semanticHash(sourceManifest.protectedBefore.tableNames || [])) {
    throw codedError('ROLLBACK_POSTCHECK_FAILED',
      'Budget state does not match the pre-application inventory; keeping rollback_failed');
  }
  return store.updateApplication(source.id, { status: 'rolled_back', error: null });
}

async function rollbackApplication(options) {
  const {
    applicationId, store, sdk,
    backup = createVerifiedBudgetBackup,
    captureState = captureProtectedState,
    manifestWriter = createManifestWriter,
    loadManifest = readManifest,
    captureFingerprint = captureDatabaseFingerprint,
    checkIntegrity = assertBudgetIntegrity,
    readSnapshot = readHistorySnapshot,
    excludeTransactionIds = [],
    now = () => new Date(),
  } = options || {};
  if (!store || !sdk?.stabilizeActualAPI || !sdk?.shutdown || !sdk?.loadActualAPIFromCache) {
    throw codedError('INVALID_APPLICATION', 'store and safe SDK lifecycle are required');
  }
  const source = store.getApplication(applicationId);
  const rollingBack = source?.status === 'rollback_failed';
  if (!source?.manifestPath || (source.status !== 'completed' && !rollingBack)) {
    throw codedError('APPLICATION_NOT_ROLLBACKABLE', `Application cannot be rolled back: ${applicationId}`);
  }
  if (rollingBack) {
    const sourceManifest = loadManifest(source.manifestPath);
    assertSourceManifest(source, sourceManifest, { rollingBack: true });
    return settleFailedRollback({
      source, sourceManifest, store, sdk, captureState, checkIntegrity, readSnapshot,
      excludeTransactionIds,
    });
  }
  const rollback = store.createApplication({ proposalIds: source.proposalIds, status: 'running' });
  const dbPath = applicationDbPath(sdk);
  let writer = null;
  let audit = null;
  let mutated = false;
  try {
    await sdk.stabilizeActualAPI();
    await sdk.shutdown();
    const verifiedBackup = backup(dbPath, `pre-import-rules-rollback-${rollback.id}`);
    store.updateApplication(rollback.id, {
      backupPath: verifiedBackup.path, backupSha256: verifiedBackup.sha256,
    });
    writer = manifestWriter(verifiedBackup.path);
    const sourceManifest = loadManifest(source.manifestPath);
    assertSourceManifest(source, sourceManifest);
    const api = await sdk.loadActualAPIFromCache();
    assertRepresentativeDatabase(verifiedBackup.path, dbPath, captureFingerprint);
    const [rules, payees, schedules] = await Promise.all([api.getRules(), api.getPayees(), api.getSchedules()]);
    const hasTransactionUpdates = transactionUpdates(sourceManifest).size > 0;
    const hasPayeeCreates = (sourceManifest.operations || [])
      .some(operation => operation.type === 'createPayee' && ['pending', 'applied'].includes(operation.state));
    const beforeRollback = hasTransactionUpdates || hasPayeeCreates
      ? await readSnapshot({ api, now: now() }) : null;
    assertApplicationCompatible(sourceManifest, rules, payees, schedules, beforeRollback);
    const protectedBefore = captureState(dbPath);
    audit = /** @type {Record<string, any>} */ ({
      version: 1, kind: 'rollback', applicationId: rollback.id, sourceApplicationId: source.id,
      state: 'prepared', proposalIds: clone(source.proposalIds), backup: clone(verifiedBackup),
      protectedBefore, operations: clone(sourceManifest.operations || []), createdAt: now().toISOString(),
    });
    await writer.write(audit);
    store.updateApplication(rollback.id, { manifestPath: writer.path });
    mutated = true;
    await rollbackLogical(api, sourceManifest, writer, audit, beforeRollback);
    requireActiveIntegrity(dbPath, checkIntegrity);
    const protectedAfter = captureState(dbPath);
    if (transactionUpdates(sourceManifest).size) assertProtectedStateExceptTransactions(protectedBefore, protectedAfter);
    else assertProtectedState(protectedBefore, protectedAfter);
    await assertRollbackResult(api, sourceManifest,
      hasTransactionUpdates ? (options => readSnapshot({ api: options.api, now: options.now })) : null);
    audit.state = 'completed';
    audit.protectedAfter = protectedAfter;
    audit.completedAt = now().toISOString();
    await writer.write(audit);
    const finalized = store.finalizeRollback(source.id, rollback.id).rollback;
    await rebaseAfterRollback(api, store, sourceManifest);
    return finalized;
  } catch (error) {
    store.updateApplication(rollback.id, {
      status: mutated ? 'rollback_failed' : 'failed', error: errorText(error),
    });
    throw error;
  }
}

module.exports = {
  applyApprovedProposals,
  rollbackApplication,
  assertApprovedDependencies,
  assertProtectedState,
  assertSchedulesPreserved,
};
