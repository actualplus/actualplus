'use strict';
// @ts-check

const { createHmac, randomBytes } = require('node:crypto');
const dbAccess = require('./db.js');
const sdk = require('./sdk.js');
const { runReadOnlyDomain } = require('../lib/escopo-leitura.js');
const { nomeTruncado } = require('./captura.js');
const { cleanPayeeText, isAssignablePayee, payeeNameKey } = require('./import-rules/payee-name.js');

/** @typedef {{id: string, name: string, transfer_acct?: string, tombstone?: number}} Payee */
/** @typedef {Payee & {transactionCount: number, ruleCount: number}} PayeeUsage */

const previewSecret = randomBytes(32);
const compact = key => key.replaceAll(' ', '');
const restaurant = /^rest(?:aurante)? (?:de |da |do |das |dos )?/u;

function nameKeys(name) {
  const original = payeeNameKey(name);
  const cleaned = payeeNameKey(cleanPayeeText(name)).replace(restaurant, 'restaurante ');
  return { original, cleaned, merchant: cleaned.replace(restaurant, '') };
}

function matchReason(a, b) {
  if (a.original && compact(a.original) === compact(b.original)) return 'mesmo-nome';
  if (a.merchant && compact(a.merchant) === compact(b.merchant)) return 'mesmo-nome';
  if (nomeTruncado(a.original, b.original) || nomeTruncado(a.cleaned, b.cleaned)
      || nomeTruncado(compact(a.cleaned), compact(b.cleaned))) return 'prefixo';
  return null;
}

/** @param {Payee[]} payees @param {number} limit */
function similarPayees(payees, limit = 5) {
  const keyed = payees.filter(isAssignablePayee).map(payee => ({ payee, keys: nameKeys(payee.name) }));
  /** @type {Map<string, Array<{id: string, name: string, reason: string}>>} */
  const result = new Map();
  const link = (from, to, reason) => {
    const list = result.get(from.id) || [];
    if (list.length < limit) list.push({ id: to.id, name: to.name, reason });
    result.set(from.id, list);
  };
  for (let i = 0; i < keyed.length; i++) {
    for (let j = i + 1; j < keyed.length; j++) {
      const [a, b] = [keyed[i], keyed[j]];
      if (a.payee.id === b.payee.id) continue;
      const reason = matchReason(a.keys, b.keys);
      if (!reason) continue;
      link(a.payee, b.payee, reason);
      link(b.payee, a.payee, reason);
    }
  }
  return result;
}

function connectedIds(links, visited, seed) {
  const ids = [seed];
  visited.add(seed);
  for (const id of ids) {
    for (const neighbor of links.get(id)) {
      if (visited.has(neighbor.id)) continue;
      visited.add(neighbor.id);
      ids.push(neighbor.id);
    }
  }
  return ids;
}

// Um prefixo compartilhado pode apontar para estabelecimentos distintos.
function compatibleGroup(ids, links) {
  const direct = new Map(ids.map(id => [id, new Map(links.get(id).map(link => [link.id, link.reason]))]));
  return ids.every(a => ids.every(b => a === b || direct.get(a).has(b)
    || ids.some(c => direct.get(a).get(c) === 'mesmo-nome' && direct.get(c).has(b)
      || direct.get(b).get(c) === 'mesmo-nome' && direct.get(c).has(a))));
}

/** @param {PayeeUsage[]} usage */
function groupDuplicatePayees(usage) {
  const links = similarPayees(usage, Infinity);
  const byId = new Map(usage.map(({ id, name, transactionCount, ruleCount }) =>
    [id, { id, name, transactionCount, ruleCount }]));
  const visited = new Set();
  const groups = [];
  for (const id of links.keys()) {
    if (visited.has(id)) continue;
    const ids = connectedIds(links, visited, id);
    if (!compatibleGroup(ids, links)) continue;
    const payees = ids.map(member => byId.get(member)).sort((a, b) =>
      b.transactionCount - a.transactionCount || a.id.localeCompare(b.id));
    const reasons = [...new Set(ids.flatMap(member => links.get(member).map(link => link.reason)))].sort();
    const keepReason = payees[0].transactionCount === payees[1].transactionCount
      ? 'empate-em-lancamentos' : 'mais-lancamentos';
    groups.push({ payees, keepId: payees[0].id, keepReason, reasons });
  }
  return groups.sort((a, b) => a.keepId.localeCompare(b.keepId));
}

function countRules(db, mappings) {
  const counts = new Map();
  const rules = db.prepare('SELECT conditions, actions FROM rules WHERE tombstone = 0').all();
  for (const rule of rules) {
    const references = new Set();
    for (const part of [...JSON.parse(rule.conditions ?? '[]'), ...JSON.parse(rule.actions ?? '[]')]) {
      if (!['description', 'payee'].includes(part.field)) continue;
      if (!['is', 'isNot', 'oneOf', 'notOneOf', 'set'].includes(part.op)) continue;
      for (const id of Array.isArray(part.value) ? part.value : [part.value]) {
        if (typeof id === 'string') references.add(mappings.get(id) ?? id);
      }
    }
    for (const id of references) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** @returns {PayeeUsage[]} */
function readPayeeUsage(db) {
  const mappings = new Map(db.prepare('SELECT id, targetId FROM payee_mapping').all().map(row => [row.id, row.targetId]));
  const rules = countRules(db, mappings);
  const transactions = new Map(db.prepare(`
    SELECT COALESCE(pm.targetId, t.description) AS id,
      COUNT(DISTINCT COALESCE(NULLIF(t.parent_id, ''), t.id)) AS count
    FROM transactions t LEFT JOIN payee_mapping pm ON pm.id = t.description
    WHERE t.tombstone = 0 AND t.description IS NOT NULL
    GROUP BY COALESCE(pm.targetId, t.description)
  `).all().map(row => [row.id, row.count]));
  return db.prepare('SELECT id, name, transfer_acct, tombstone FROM payees WHERE tombstone = 0').all()
    .filter(isAssignablePayee).map(payee => ({ ...payee,
      transactionCount: transactions.get(payee.id) ?? 0, ruleCount: rules.get(payee.id) ?? 0 }));
}

function fetchPayeeDuplicates() {
  const usage = runReadOnlyDomain(() => dbAccess.withDb(db => db.transaction(() => readPayeeUsage(db))()));
  return { groups: groupDuplicatePayees(usage) };
}

const idValid = value => typeof value === 'string' && value.length <= 128 && value.trim() === value && value !== '';
const requestError = code => Object.assign(new Error(code), { payeeMergeCode: code });

function validateMerge(input) {
  if (!input || !idValid(input.targetId) || !Array.isArray(input.mergeIds)
      || !input.mergeIds.length || !input.mergeIds.every(idValid)
      || new Set([input.targetId, ...input.mergeIds]).size !== input.mergeIds.length + 1
      || Object.keys(input).some(key => !['targetId', 'mergeIds', 'dryRun', 'preview'].includes(key))
      || (input.dryRun !== undefined && typeof input.dryRun !== 'boolean')) {
    throw requestError('invalid_request');
  }
  if (input.dryRun === false && (typeof input.preview !== 'string' || !/^[a-f0-9]{64}$/u.test(input.preview))) {
    throw requestError('preview_required');
  }
}

function readMergePreview(targetId, mergeIds) {
  const selected = [targetId, ...mergeIds];
  const group = fetchPayeeDuplicates().groups.find(item =>
    selected.every(id => item.payees.some(payee => payee.id === id)));
  if (!group) throw requestError('duplicate_group_changed');
  const payees = selected.map(id => group.payees.find(payee => payee.id === id));
  const preview = createHmac('sha256', previewSecret).update(JSON.stringify(payees)).digest('hex');
  return { targetId, mergeIds, payees, preview, dryRun: true };
}

/** Chamado com o gate do SDK adquirido para confirmação. */
async function mergeDuplicatePayees(input) {
  validateMerge(input);
  const { targetId } = input;
  const mergeIds = [...input.mergeIds].sort();
  const result = readMergePreview(targetId, mergeIds);
  if (input.dryRun !== false) return result;
  if (input.preview !== result.preview) throw requestError('preview_changed');
  if (sdk.getDryRun()) return result;

  const api = await sdk.loadActualAPI();
  const live = new Map((await api.getPayees()).filter(payee => isAssignablePayee(payee)
    && payee.transfer_acct == null).map(payee => [payee.id, payee.name]));
  if (result.payees.some(payee => live.get(payee.id) !== payee.name)) throw requestError('duplicate_group_changed');
  if (input.preview !== readMergePreview(targetId, mergeIds).preview) throw requestError('preview_changed');
  await api.mergePayees(targetId, mergeIds);
  let syncPending = false;
  try { await api.sync(); } catch { syncPending = true; }
  return { ...result, dryRun: false, syncPending };
}

module.exports = { similarPayees, groupDuplicatePayees, readPayeeUsage, fetchPayeeDuplicates, mergeDuplicatePayees };
