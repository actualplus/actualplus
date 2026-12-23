'use strict';
// @ts-check

// Empty payees are invisible to both detectors because a rule needs a
// destination. This detector groups eligible history without a payee by the bank
// text it carries, and proposes one conservative destination per group.

const {
  MIN_CONCORDANT_TRANSACTIONS, normalizeText, semanticHash, sortByDateThenId,
} = require('./domain.js');
const {
  extractPayeeSignature, payeeNameKey, isAssignablePayee, payeeSignatureText,
  isGenericFinancialDescription, isGenericPayeeName, bankChargeSignature, isEmptyPayeeTransaction,
} = require('./payee-name.js');

/** @typedef {{transactions?: Array<Record<string, any>>, payees?: Array<Record<string, any>>, creditCardIds?: string[]}} PayeeSnapshot */

function livePayees(snapshot) {
  return (snapshot?.payees || []).filter(isAssignablePayee);
}

function candidateFor(signature, rows, targetPayeeId) {
  const anchor = sortByDateThenId(rows)[0];
  const scope = signature.accountId ? { accountId: signature.accountId } : {};
  const valueHash = semanticHash(signature.value);
  return {
    kind: 'payee',
    origin: 'payee',
    ruleTemplate: {
      type: 'payeeSuggestion', field: signature.field, op: signature.op,
      targetPayeeId, valueHash,
    },
    predicateRef: {
      transactionId: anchor.id, field: signature.field, extractor: signature.extractor, valueHash,
    },
    semanticKey: semanticHash({
      namespace: 'actualplus:payee-suggestion:v1', field: signature.field,
      op: signature.op, valueHash, nameKey: payeeNameKey(signature.name), ...scope,
    }),
    // Ephemeral: the evaluator and presentation use it; the store never does.
    signature: { field: signature.field, op: signature.op, value: signature.value, name: signature.name, ...scope },
  };
}

function isCardChargeOrInstallment(text) {
  return /\b(?:multas?|encargos?|mensalidades?|rotativo|avalia[cç][aã]o emergencial)\b|\bparc(?:ela)?[.\s-]*\d/u
    .test(normalizeText(text));
}

function isClearSingleOccurrence(group, creditCardIds) {
  const [row] = group.rows;
  if (!(row.amount < 0) || !creditCardIds?.includes(row.account_id)
    || isGenericFinancialDescription(row.bank_description) || isCardChargeOrInstallment(row.bank_description)) return false;
  const source = payeeSignatureText(row, group.signature.field).normalize('NFKC');
  return !isGenericFinancialDescription(source) && !isGenericPayeeName(source)
    && !isCardChargeOrInstallment(source) && !/\d{1,2}\s*\/\s*\d{1,2}|\b\d+\s+de\s+\d+\b|\d{3,}/iu.test(source);
}

/**
 * Groups every eligible, on-budget transaction without a payee by the
 * conservative signature its text yields. A single occurrence can be a clear
 * card purchase or a recognized bank charge scoped to its account. Multiple
 * live payees with the same name make the group ambiguous.
 * @param {PayeeSnapshot} snapshot
 */
function analyzePayeeGroups(snapshot) {
  const groups = new Map();
  for (const row of snapshot?.transactions || []) {
    if (!isEmptyPayeeTransaction(row)) continue;
    const charge = !snapshot?.creditCardIds?.includes(row.account_id) && bankChargeSignature(row);
    const signature = charge || extractPayeeSignature(row);
    if (!signature) continue;
    const key = `${signature.field}\u0000${signature.op}\u0000${signature.value}\u0000${charge ? charge.accountId : ''}`;
    const group = groups.get(key) || { signature, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const payees = livePayees(snapshot);
  const candidates = [];
  const ambiguous = [];
  for (const group of [...groups.values()].sort((left, right) =>
    `${left.signature.field}\u0000${left.signature.value}`.localeCompare(`${right.signature.field}\u0000${right.signature.value}`, 'en'))) {
    if (!group.signature.accountId && group.rows.length < MIN_CONCORDANT_TRANSACTIONS && !isClearSingleOccurrence(group, snapshot?.creditCardIds)) continue;
    const key = payeeNameKey(group.signature.name);
    const matches = payees.filter(payee => payeeNameKey(payee.name) === key && key);
    if (matches.length > 1) {
      ambiguous.push({
        field: group.signature.field, op: group.signature.op,
        valueHash: semanticHash(group.signature.value), count: group.rows.length, reason: 'homonimo',
      });
      continue;
    }
    candidates.push(candidateFor(group.signature, group.rows, matches[0]?.id || null));
  }
  return { candidates, ambiguous };
}

/** @param {PayeeSnapshot} snapshot */
function detectPayeeCandidates(snapshot) {
  return analyzePayeeGroups(snapshot).candidates;
}

module.exports = { detectPayeeCandidates, analyzePayeeGroups };
