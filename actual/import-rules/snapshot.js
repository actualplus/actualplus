'use strict';
// @ts-check

// Read-only boundary for import-rule discovery. Raw transaction text remains in
// this in-memory snapshot; the private store persists only IDs and hashes.

const crypto = require('node:crypto');
const config = require('../../config/config.js');
const { withDb } = require('../db.js');
const { descriptionOf } = require('../../pluggy/payload.js');
const { merchantToken, semanticHash, semanticRule } = require('./domain.js');

const HISTORY_QUERY = `
  SELECT t.id, t.date, t.amount, t.acct AS account_id,
         a.name AS account_name, a.offbudget, a.closed,
         t.description AS payee_id, p.name AS payee_name,
         t.imported_description AS imported_payee, t.notes, t.raw_synced_data,
         t.category AS category_id, c.name AS category_name,
         g.name AS category_group, g.is_income, g.hidden AS group_hidden,
         c.hidden AS category_hidden, t.schedule AS schedule_id,
         t.transferred_id, t.isParent AS is_parent, t.isChild AS is_child
  FROM transactions t
  JOIN accounts a ON a.id = t.acct
  LEFT JOIN payees p ON p.id = t.description
  LEFT JOIN categories c ON c.id = t.category
  LEFT JOIN category_groups g ON g.id = c.cat_group
  WHERE t.tombstone = 0 AND a.tombstone = 0
`;

const TEXT_FIELDS = new Set(['notes', 'imported_payee']);
const EVIDENCE_ROLES = new Set(['positive', 'contradictory']);
const SHA256_RE = /^[a-f0-9]{64}$/;

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue(value[key])]));
  }
  return value;
}

function stableHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalValue(value))).digest('hex');
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function isNativeTransfer(row) {
  return row.transferred_id !== null && row.transferred_id !== undefined && row.transferred_id !== '';
}

function isLiveOnBudget(row) {
  return Number(row.offbudget) === 0 && !row.closed;
}

function transactionProjection(transaction) {
  return {
    id: transaction.id,
    date: transaction.date,
    amount: transaction.amount,
    account_id: transaction.account_id,
    account_name: transaction.account_name,
    offbudget: transaction.offbudget,
    closed: transaction.closed,
    payee_id: transaction.payee_id,
    payee_name: transaction.payee_name,
    imported_payee: transaction.imported_payee,
    notes: transaction.notes,
    category_id: transaction.category_id,
    category_name: transaction.category_name,
    category_group: transaction.category_group,
    is_income: transaction.is_income,
    group_hidden: transaction.group_hidden,
    category_hidden: transaction.category_hidden,
    schedule_id: transaction.schedule_id,
    transferred_id: transaction.transferred_id,
    is_parent: transaction.is_parent,
    eligible: transaction.eligible === true,
  };
}

function transactionHash(transaction) {
  return stableHash(transactionProjection(transaction));
}

function sortById(items) {
  return [...(items || [])].sort((left, right) => {
    const leftKey = `${left?.id ?? ''}\u0000${stableHash(left)}`;
    const rightKey = `${right?.id ?? ''}\u0000${stableHash(right)}`;
    return leftKey.localeCompare(rightKey, 'en');
  });
}

function snapshotRule(rule) {
  const projected = semanticRule(rule);
  for (const key of ['conditions', 'actions']) {
    for (let index = 0; index < (projected?.[key] || []).length; index++) {
      const options = rule?.[key]?.[index]?.options;
      if (options !== null && options !== undefined
          && (typeof options !== 'object' || Array.isArray(options) || Object.keys(options).length > 0)) {
        projected[key][index].hasOptions = true;
      }
    }
  }
  return projected;
}

function snapshotFingerprint(snapshot) {
  return stableHash({
    creditCardIds: [...(snapshot?.creditCardIds || [])].sort(),
    transactions: sortById(snapshot?.transactions || []).map(row => ({
      ...transactionProjection(row), bank_description: row.bank_description, account_role: row.account_role,
    })),
    payees: sortById(snapshot?.payees || []),
    categoryGroups: sortById(snapshot?.categoryGroups || []).map(group => ({
      ...group,
      categories: sortById(group.categories || []),
    })),
    categories: sortById(snapshot?.categories || []),
    rules: sortById(snapshot?.rules || []),
    schedules: sortById(snapshot?.schedules || []),
  });
}

function categoryMetadata(groups) {
  const categoryById = new Map();
  const categoryGroups = (groups || []).map(group => {
    const categories = (group.categories || []).map(category => {
      const projected = {
        id: category.id,
        name: category.name,
        hidden: Boolean(category.hidden),
        tombstone: Boolean(category.tombstone),
        groupId: group.id,
        groupName: group.name,
        groupHidden: Boolean(group.hidden),
        isIncome: Boolean(group.is_income),
      };
      categoryById.set(projected.id, projected);
      return projected;
    });
    return {
      id: group.id,
      name: group.name,
      hidden: Boolean(group.hidden),
      tombstone: Boolean(group.tombstone),
      is_income: Boolean(group.is_income),
      categories,
    };
  });
  return { categoryGroups, categories: [...categoryById.values()], categoryById };
}

function applyCategoryMetadata(row, categoryById) {
  const metadata = categoryById.get(row.category_id);
  if (!metadata) return row;
  return {
    ...row,
    category_name: metadata.name,
    category_group: metadata.groupName,
    is_income: metadata.isIncome ? 1 : 0,
    group_hidden: metadata.groupHidden ? 1 : 0,
    category_hidden: metadata.hidden ? 1 : 0,
  };
}

/**
 * Reads the full current Actual history and associated read-only SDK metadata.
 * @param {{api: {getPayees: () => Promise<Array>, getCategoryGroups: () => Promise<Array>, getRules: () => Promise<Array>, getSchedules: () => Promise<Array>}, now?: Date}} options
 */
async function readHistorySnapshot({ api, now = new Date() }) {
  if (!api) throw new Error('Actual API is required for history snapshot');
  const [payees, groups, rules, schedules] = await Promise.all([
    api.getPayees(), api.getCategoryGroups(), api.getRules(), api.getSchedules(),
  ]);
  const metadata = categoryMetadata(groups);
  const accountRoles = new Map((config.actualBudget.contas || []).map(conta => [conta.id, conta.papel]));
  const { accounts, history } = withDb(db => ({
    accounts: db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0').all(),
    history: db.prepare(HISTORY_QUERY).all(),
  }));
  const transactions = history.map(({ raw_synced_data, ...row }) => {
    const enriched = applyCategoryMetadata(row, metadata.categoryById);
    return {
      ...enriched,
      ...(accountRoles.has(row.account_id) ? { account_role: accountRoles.get(row.account_id) } : {}),
      bank_description: descriptionOf(raw_synced_data, { original: true }),
      // A rule acts on the imported transaction, never on a split line: a
      // split child is not evidence of what an import gets.
      eligible: isLiveOnBudget(enriched) && !enriched.is_parent && !enriched.is_child && !isNativeTransfer(enriched),
    };
  }).sort((left, right) => left.date - right.date || String(left.id).localeCompare(String(right.id), 'en'));
  const snapshot = {
    readAt: now.toISOString(),
    creditCardIds: (config.actualBudget.contas || []).filter(conta => conta.papel === 'cartao').map(conta => conta.id),
    accounts,
    transactions,
    payees: (payees || []).map(payee => ({
      id: payee.id, name: payee.name, tombstone: Boolean(payee.tombstone),
      // Favorecidos de transferência (conta) têm o nome emprestado da conta;
      // guardar a origem permite excluí-los dos destinos de sugestão.
      transfer_acct: payee.transfer_acct ?? null,
    })),
    categoryGroups: metadata.categoryGroups,
    categories: metadata.categories,
    rules: (rules || []).map(snapshotRule),
    schedules: (schedules || []).map(schedule => structuredClone(schedule)),
  };
  return deepFreeze(snapshot);
}

function extractedValue(transaction, predicateRef) {
  if (!predicateRef || !TEXT_FIELDS.has(predicateRef.field)) return null;
  const source = transaction[predicateRef.field];
  if (predicateRef.extractor === 'exact') return String(source ?? '');
  if (predicateRef.extractor === 'merchantToken') return merchantToken(transaction, source);
  return null;
}

/**
 * Reconstructs a stored PRE predicate only when its current source is intact.
 *
 * Task 2 persists predicateRef without transactionHash. Before calling this
 * function, application/orchestration code must enrich that in-memory object
 * with the hash from its matching proposal_evidence record. A missing, malformed,
 * or changed hash makes the proposal obsolete and therefore cannot materialize.
 */
function materializeStoredRule(snapshot, ruleTemplate, predicateRef) {
  const transaction = snapshotTransaction(snapshot, predicateRef?.transactionId);
  if (!transaction || !transaction.eligible) return null;
  if (!SHA256_RE.test(predicateRef?.transactionHash) || predicateRef.transactionHash !== transactionHash(transaction)) return null;
  const value = extractedValue(transaction, predicateRef);
  if (!value || semanticHash(value) !== predicateRef?.valueHash) return null;
  const materialized = structuredClone(ruleTemplate);
  const target = materialized?.conditions?.find(condition => condition.field === predicateRef.field && condition.value === null);
  if (!target) return null;
  target.value = value;
  return materialized;
}

function evidenceSample(transaction) {
  return {
    id: transaction.id,
    date: transaction.date,
    account: transaction.account_name,
    amount: transaction.amount,
    payee: transaction.payee_name,
    category: transaction.category_name || null,
    importedPayee: transaction.imported_payee,
    notes: transaction.notes,
  };
}

const transactionsBySnapshot = new WeakMap();

function snapshotTransaction(snapshot, id) {
  if (!snapshot?.transactions) return undefined;
  let byId = transactionsBySnapshot.get(snapshot);
  if (!byId) {
    byId = new Map();
    for (const row of snapshot.transactions) {
      if (!byId.has(row.id)) byId.set(row.id, row);
    }
    transactionsBySnapshot.set(snapshot, byId);
  }
  return byId.get(id);
}

function resolveEvidenceSamples(snapshot, refs) {
  const result = { positive: [], contradictory: [] };
  for (const ref of refs || []) {
    if (!EVIDENCE_ROLES.has(ref?.role) || result[ref.role].length >= 3) continue;
    const transaction = snapshotTransaction(snapshot, ref.transactionId);
    if (!transaction || !transaction.eligible || transactionHash(transaction) !== ref.transactionHash) continue;
    result[ref.role].push(evidenceSample(transaction));
  }
  return result;
}

module.exports = {
  snapshotTransaction,
  readHistorySnapshot,
  snapshotRule,
  snapshotFingerprint,
  transactionHash,
  transactionProjection,
  materializeStoredRule,
  resolveEvidenceSamples,
};
