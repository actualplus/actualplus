'use strict';
// @ts-check

const {
  ON_BUDGET,
  MIN_CONCORDANT_TRANSACTIONS,
  isTransferLike,
  sortByDateThenId,
  merchantToken,
  normalizeText,
  semanticHash,
} = require('./domain.js');

const NON_MERCHANT_NOTES_PATTERNS = [
  /\b(remuneracao|remuneração|rendimento|aplicacao|aplicação|resgate|juros|iof|tarifa)\b/u,
  /\b(pix|ted|doc|transferencia|transferência)\b/u,
  /\b(saldo|pagamento de fatura|fatura)\b/u,
];
const CPF_CNPJ_SEQUENCE = /(?<!\d)(?:\d{3}[\s.-]?\d{3}[\s.-]?\d{3}[\s-]?\d{2}|\d{2}[\s.-]?\d{3}[\s.-]?\d{3}[\s/-]?\d{4}[\s-]?\d{2})(?!\d)/u;

function isDocumentOnlyImportedPayee(value) {
  const source = String(value ?? '').trim();
  const digits = source.replace(/\D/gu, '');
  return (digits.length === 11 || digits.length === 14) && /^[\d\s./-]+$/u.test(source);
}

function isGenericFinancialDescription(value) {
  const normalized = normalizeText(value);
  return !normalized || NON_MERCHANT_NOTES_PATTERNS.some(pattern => pattern.test(normalized));
}

function dominantPayee(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(row.payee_id, (counts.get(row.payee_id) || 0) + 1);
  return [...counts].map(([targetId, count]) => ({ targetId, count }))
    .sort((left, right) => right.count - left.count || left.targetId.localeCompare(right.targetId, 'en'))[0];
}

// Bank sync already names the payee after imported_payee. When every matched
// import carries the target's own name, the rule would change no future import.
function importsAlreadyNameTarget(rows, targetName) {
  const target = normalizeText(targetName);
  return Boolean(target) && rows.every(row => normalizeText(row.imported_payee) === target);
}

function candidateFor(group) {
  const { field, op, value, extractor } = group;
  const rows = sortByDateThenId(group.rows);
  const dominant = dominantPayee(rows);
  if (!dominant?.targetId || dominant.count < MIN_CONCORDANT_TRANSACTIONS) return null;
  const targetName = rows.find(row => row.payee_id === dominant.targetId)?.payee_name;
  if (importsAlreadyNameTarget(rows, targetName)) return null;
  const action = { field: 'payee', op: 'set', value: dominant.targetId };
  const rule = { stage: 'pre', conditionsOp: 'and', conditions: [{ ...ON_BUDGET }, { field, op, value }], actions: [action] };
  return {
    kind: 'pre', origin: 'detector', rule,
    // The stored template never carries transaction text: the predicate is
    // re-extracted from the anchor transaction when the rule is materialized.
    ruleTemplate: { ...structuredClone(rule), conditions: [{ ...ON_BUDGET }, { field, op, value: null }] },
    predicateRef: { transactionId: rows[0].id, field, extractor, valueHash: semanticHash(value) },
    semanticKey: semanticHash(rule),
  };
}

function signatureOf(row) {
  const imported = String(row.imported_payee ?? '');
  if (imported && !isGenericFinancialDescription(imported) && !isDocumentOnlyImportedPayee(imported)) {
    return { field: 'imported_payee', op: 'is', value: imported, extractor: 'exact' };
  }
  const notes = String(row.notes ?? '');
  if (isGenericFinancialDescription(notes)) return null;
  const token = merchantToken(row, notes);
  if (!token || (CPF_CNPJ_SEQUENCE.test(notes) && !String(row.payee_name ?? '').trim())) return null;
  return { field: 'notes', op: 'contains', value: token, extractor: 'merchantToken' };
}

/**
 * Proposes payee normalization for recurring import signatures. Metrics,
 * conflicts and confidence belong to the evaluator.
 * @param {{transactions?: Array<Record<string, any>>}} snapshot
 */
function detectPreCandidates(snapshot) {
  const groups = new Map();
  for (const row of snapshot?.transactions || []) {
    if (row?.eligible !== true || isTransferLike(row) || !row.payee_id) continue;
    const signature = signatureOf(row);
    if (!signature) continue;
    const key = `${signature.field}\u0000${signature.op}\u0000${signature.value}`;
    const group = groups.get(key) || { ...signature, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map(candidateFor).filter(Boolean)
    .sort((left, right) => left.semanticKey.localeCompare(right.semanticKey, 'en'));
}

module.exports = { detectPreCandidates, isGenericFinancialDescription };
