'use strict';
// @ts-check

// Conservative extraction of a payee from bank text that arrived without one.
// The same functions run at detection, presentation and application: a proposal
// only materializes while the anchor still yields the same text and name.

const { normalizeText, nativeText, nativeTextMatches, merchantToken, semanticHash, isTransferLike, ON_BUDGET } = require('./domain.js');
const { foldKeepSpaces } = require('../../lib/text.js');

const NON_MERCHANT_NOTES_PATTERNS = [
  /\b(remuneracao|remuneração|rendimento|aplicacao|aplicação|resgate|juros|iof|tarifa)\b/u,
  /\b(pix|ted|doc|transferencia|transferência)\b/u,
  /\b(saldo|pagamento de fatura|fatura)\b/u,
  /^db darf rfb$/u,
  /^(?:anuidade|seguro|recarga|saque)\b/u,
  /\b(?:d[eé]bito autom[aá]tico|pagamento (?:recebido|efetuado)|compra no (?:cr[eé]dito|d[eé]bito))\b/u,
];
const CPF_CNPJ_SEQUENCE = /(?<!\d)(?:\d{3}[\s.-]?\d{3}[\s.-]?\d{3}[\s-]?\d{2}|\d{2}[\s.-]?\d{3}[\s.-]?\d{3}[\s/-]?\d{4}[\s-]?\d{2})(?!\d)/gu;
const LONG_DIGITS = /(?<!\d)\d{5,}(?!\d)/gu;
const CPF_CNPJ_TEST = new RegExp(CPF_CNPJ_SEQUENCE.source, 'u');
const LONG_DIGITS_TEST = new RegExp(LONG_DIGITS.source, 'u');
const GENERIC_PREFIX = /^(?:(?:compra|pagamento|pgto|debito|débito|credito|crédito|cartao|cartão|saque|deposito|depósito|boleto)\b[\s:.-]*)+/iu;
const GENERIC_WHOLE = new Set([
  'pagamento', 'pgto', 'compra', 'debito', 'credito', 'cartao', 'boleto', 'conta',
  'fatura', 'saldo', 'valor', 'total', 'lancamento', 'nota', 'pix', 'ted', 'doc', 'transferencia',
  'pending', 'pendente', 'processando', 'agendado', 'cancelado', 'estorno', 'devolucao', 'reembolso', 'teste',
]);
const CONNECTORS = new Set(['de', 'da', 'do', 'das', 'dos']);

/** @param {unknown} value */
function isGenericPayeeName(value) {
  const words = normalizeText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const significant = words.filter(word => !CONNECTORS.has(word));
  return significant.length > 0 && significant.every(word => GENERIC_WHOLE.has(word));
}

/** @param {unknown} value */
function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

/** @param {Record<string, any>} row @param {string} field */
function payeeSignatureText(row, field) {
  return text(field === 'notes' ? row.bank_description ?? row.notes : row[field]);
}

/** @param {unknown} value */
function isDocumentOnlyImportedPayee(value) {
  const source = text(value).trim();
  const digits = source.replace(/\D/gu, '');
  return (digits.length === 11 || digits.length === 14) && /^[\d\s./-]+$/u.test(source);
}

/** @param {unknown} value */
function isGenericFinancialDescription(value) {
  const normalized = normalizeText(value);
  return !normalized || NON_MERCHANT_NOTES_PATTERNS.some(pattern => pattern.test(normalized));
}

/** @param {string} value */
function stripDocuments(value) {
  return value.replace(CPF_CNPJ_SEQUENCE, ' ').replace(LONG_DIGITS, ' ').replace(/\s+/gu, ' ').trim();
}

/** @param {unknown} value */
function cleanPayeeText(value) {
  return stripDocuments(text(value).normalize('NFKC'))
    .replace(/^.*\*/u, ' ')
    .replace(GENERIC_PREFIX, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Readable, conservative payee name from bank text. Returns null when what is
 * left is identity data, a bank operation or too little text to name a payee.
 * @param {unknown} value
 */
function readablePayeeName(value) {
  const working = cleanPayeeText(value);
  if (!working) return null;
  const words = working.split(' ').filter(Boolean).slice(0, 6);
  const letters = words.join('').replace(/[^\p{L}]/gu, '');
  if (letters.length < 3 || words.length === 0) return null;
  const key = normalizeText(words.join(' '));
  if (!key || isGenericPayeeName(key)) return null;
  const name = words.map((word, index) => {
    if (index > 0 && /^(?:de|da|do|das|dos|e)$/iu.test(word)) return word.toLowerCase();
    if (word === word.toLocaleUpperCase('pt-BR') || word === word.toLocaleLowerCase('pt-BR')) {
      return word.charAt(0).toLocaleUpperCase('pt-BR') + word.slice(1).toLocaleLowerCase('pt-BR');
    }
    return word;
  }).join(' ');
  return safePayeeName(name) ? name : null;
}

/** @param {string} value */
function hasControlCharacter(value) {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/**
 * A name a person may have edited: still readable, still not a document or a
 * bank operation. Newlines, URLs and e-mail are rejected.
 * @param {unknown} value
 * @returns {boolean}
 */
function safePayeeName(value) {
  if (typeof value !== 'string') return false;
  const name = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (name.length < 2 || name.length > 60 || hasControlCharacter(value)) return false;
  if (/@|https?:|www\./iu.test(name)) return false;
  if (CPF_CNPJ_TEST.test(name) || LONG_DIGITS_TEST.test(name)) return false;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\s.'&()/-]*$/u.test(name)) return false;
  const words = name.split(' ').filter(Boolean);
  if (words.length > 6) return false;
  const letters = name.replace(/[^\p{L}]/gu, '');
  if (letters.length < 3) return false;
  if (isGenericPayeeName(name)) return false;
  return true;
}

/** Equivalence used to reuse a payee: case, accents and punctuation do not
 * create a second identity. @param {unknown} value */
function payeeNameKey(value) {
  return foldKeepSpaces(normalizeText(value))
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** A payee that a suggestion may point at. Account transfer payees carry
 * `transfer_acct`; assigning one makes the SDK create the transfer counterpart,
 * so they are never reused as a merchant destination. @param {any} payee */
function isAssignablePayee(payee) {
  const transfer = payee?.transfer_acct;
  return Boolean(payee) && !payee.tombstone && Boolean(payee.name)
    && (transfer === null || transfer === undefined || transfer === '');
}

/**
 * Cleaned notes text and the readable name derived from it. The condition value
 * is a literal substring of the original notes: the rule must match the same
 * import natively, without trimming, collapsing spaces or applying NFKC.
 * @param {unknown} notes
 */
function cleanNotes(notes) {
  const source = text(notes);
  if (isGenericFinancialDescription(source)) return null;
  const withoutEnvelope = source.replace(/^.*\*/u, ' ').replace(GENERIC_PREFIX, '');
  const cleaned = withoutEnvelope.replace(CPF_CNPJ_SEQUENCE, ' ').replace(LONG_DIGITS, ' ');
  const name = readablePayeeName(cleaned);
  if (!name) return null;
  const trimmed = cleaned.trim();
  // Removing a document from the middle leaves text that is no longer
  // contiguous; the predicate then falls back to the raw span (document
  // included), which still matches natively and never widens the scope.
  const literal = trimmed && nativeText(source).includes(nativeText(trimmed)) ? trimmed : withoutEnvelope.trim();
  const value = nativeText(literal);
  if (!value) return null;
  const op = nativeText(source) === value ? 'is' : 'contains';
  if (op === 'is' ? nativeText(source) !== value : !nativeText(source).includes(value)) return null;
  return { value, name, op };
}

/** @param {Record<string, any>} row */
function bankChargeSignature(row) {
  if (!(row.amount < 0) || !row.account_id || (row.account_role && row.account_role !== 'corrente')) return null;
  const source = row.bank_description;
  const description = foldKeepSpaces(normalizeText(source));
  if (!['cobranca de juros', 'debito de iof', 'db darf rfb'].includes(description)) return null;
  const accountName = text(row.account_name).trim()
    .replace(/^conta(?:[ -]+corrente)?(?:\s*[-–—:|/]\s*|\s+|$)/iu, '')
    .replace(/(?:\s*[-–—:|/]\s*|\s+)conta(?:[ -]+corrente)?$/iu, '')
    .trim();
  const name = description === 'db darf rfb' ? 'Receita Federal' : accountName;
  if (!safePayeeName(name) || /^(?:corrente|banco)$/iu.test(name)) return null;
  return { field: 'notes', op: 'is', value: nativeText(source), extractor: 'bankCharge', name, accountId: row.account_id };
}

/** @param {Record<string, any>} row */
function isEmptyPayeeTransaction(row) {
  return row?.eligible === true && Number(row.offbudget) === 0 && !row.payee_id
    && !row.is_parent && !row.is_child && !isTransferLike(row);
}

/** @param {Record<string, any>} row @param {{field: string, op: string, value: string, accountId?: string}} signature */
function matchesPayeeText(row, { field, op, value, accountId }, includeBankText = false) {
  if (accountId && row.account_id !== accountId) return false;
  return nativeTextMatches(row[field], op, value)
    || (includeBankText && field === 'notes' && nativeTextMatches(row.bank_description, op, value));
}

/** @param {{field: string, op: string, value: string, accountId?: string}} signature */
function payeeConditions({ field, op, value, accountId }) {
  const conditions = [{ ...ON_BUDGET }, { field: 'payee', op: 'is', value: null }, { field, op, value }];
  if (accountId) conditions.push({ field: 'account', op: 'is', value: accountId });
  return conditions;
}

/**
 * The bank-text predicate and proposed name for a transaction without a payee.
 * @param {Record<string, any>} row
 * @returns {{field: string, op: string, value: string, extractor: string, name: string} | null}
 */
function extractPayeeSignature(row) {
  if (!row || isTransferLike(row)) return null;
  const imported = text(row.imported_payee);
  if (imported && !isGenericFinancialDescription(imported) && !isDocumentOnlyImportedPayee(imported)) {
    const source = imported.includes('*') ? imported.slice(imported.lastIndexOf('*') + 1) : imported;
    const name = readablePayeeName(source);
    if (!name) return null;
    // Actual compares text case-insensitively but preserves the literal as
    // written (whitespace, NFKC forms); the predicate must keep it so the rule
    // matches the import exactly.
    return { field: 'imported_payee', op: 'is', value: nativeText(imported), extractor: 'exact', name };
  }
  const notes = payeeSignatureText(row, 'notes');
  if (!notes) return null;
  // A document before the acquirer token identifies the payer, not a merchant:
  // a name derived from the suffix would invent an identity.
  const star = notes.lastIndexOf('*');
  const documentAt = notes.search(CPF_CNPJ_TEST);
  if (star >= 0 && documentAt >= 0 && documentAt < star) return null;
  const token = merchantToken(row, notes);
  if (token) {
    const name = readablePayeeName(token);
    if (!name) return null;
    const value = nativeText(token);
    if (!value || !nativeText(notes).includes(value)) return null;
    return { field: 'notes', op: 'contains', value, extractor: 'merchantToken', name };
  }
  const cleaned = cleanNotes(notes);
  if (!cleaned) return null;
  return { field: 'notes', op: cleaned.op, value: cleaned.value, extractor: 'normalizedNotes', name: cleaned.name };
}

/**
 * Recomputes the stored proposal from the anchor transaction. Returns null when
 * the anchor or the extracted value changed since the analysis.
 * @param {Record<string, any>} transaction
 * @param {{field: string, extractor: string, valueHash: string}} predicateRef
 */
function extractPayeeProposal(transaction, predicateRef) {
  if (!transaction || !predicateRef || !['notes', 'imported_payee'].includes(predicateRef.field)) return null;
  if (predicateRef.extractor === 'bankCharge') {
    const charge = bankChargeSignature(transaction);
    const valueHash = charge && semanticHash(charge.value);
    if (!charge || predicateRef.field !== charge.field || valueHash !== predicateRef.valueHash) return null;
    return { value: charge.value, name: charge.name, accountId: charge.accountId, valueHash };
  }
  const sourceText = payeeSignatureText(transaction, predicateRef.field);
  let value = null;
  let name = null;
  if (predicateRef.extractor === 'exact' && predicateRef.field === 'imported_payee') {
    value = nativeText(sourceText);
    const source = value.includes('*') ? value.slice(value.lastIndexOf('*') + 1) : value;
    name = readablePayeeName(source);
  } else if (predicateRef.extractor === 'merchantToken' && predicateRef.field === 'notes') {
    value = merchantToken(transaction, sourceText);
    name = value ? readablePayeeName(value) : null;
    value = value ? nativeText(value) : null;
    if (value && !nativeText(sourceText).includes(value)) value = null;
  } else if (predicateRef.extractor === 'normalizedNotes' && predicateRef.field === 'notes') {
    const cleaned = cleanNotes(sourceText);
    value = cleaned?.value || null;
    name = cleaned?.name || null;
  } else {
    return null;
  }
  if (!value || !name || semanticHash(value) !== predicateRef.valueHash) return null;
  return { value, name, valueHash: semanticHash(value) };
}

module.exports = {
  bankChargeSignature,
  isEmptyPayeeTransaction,
  matchesPayeeText,
  payeeConditions,
  extractPayeeSignature,
  extractPayeeProposal,
  payeeSignatureText,
  safePayeeName,
  payeeNameKey,
  isAssignablePayee,
  readablePayeeName,
  cleanPayeeText,
  isDocumentOnlyImportedPayee,
  isGenericFinancialDescription,
  isGenericPayeeName,
};
