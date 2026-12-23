'use strict';
// @ts-check
// actual/identity.js — domínio puro. Extrai só document/documentType/
// taxNumber do objeto bruto que GET /identity devolve — o resto do payload
// (fullName, addresses, phoneNumbers, emails, relations, investorProfile,
// financialRelationships etc.) nunca é lido por este módulo, nunca é
// persistido nem logado. Escopo confirmado com o usuário: procurador/
// representante legal (financialRelationships.procurators) fica fora — ver
// "Decisões adiadas" no spec.
//
// Os literais abaixo (leitura de document/documentType/taxNumber do nível
// raiz) seguem a documentação de `GET /identity?itemId=` e os fixtures
// sintéticos.

const crypto = require('node:crypto');

/** @param {unknown} value @returns {string} */
function onlyDigits(value) {
  return typeof value === 'string' ? value.replace(/\D/g, '') : '';
}

/** @param {string} digits @returns {string} */
function documentTypeFallback(digits) {
  if (digits.length === 11) return 'CPF';
  if (digits.length === 14) return 'CNPJ';
  return 'DOCUMENTO';
}

/**
 * Lê SÓ document/documentType/taxNumber do objeto bruto da Pluggy. Devolve
 * 0–2 candidatos: o document (pessoa física ou o DNI regional) e, se
 * presente e diferente, o taxNumber (CNPJ da conta PJ).
 * @param {any} raw
 * @returns {Array<{digits: string, documentType: string}>}
 */
function extractCandidateDocuments(raw) {
  if (!raw || typeof raw !== 'object') return [];
  /** @type {Array<{digits: string, documentType: string}>} */
  const out = [];
  const doc = onlyDigits(raw.document);
  if (doc) {
    const documentType = typeof raw.documentType === 'string' && raw.documentType
      ? raw.documentType : documentTypeFallback(doc);
    out.push({ digits: doc, documentType });
  }
  const tax = onlyDigits(raw.taxNumber);
  if (tax && tax !== doc) out.push({ digits: tax, documentType: 'CNPJ' });
  return out;
}

/** @param {string} digits @returns {string} */
function maskDocument(digits) {
  const visible = digits.slice(-2);
  return '•'.repeat(Math.max(digits.length - 2, 0)) + visible;
}

/** Hash de mão única — identifica o candidato sem que o dígito real
 * precise sair do processo do daemon. @param {string} digits @returns {string} */
function candidateId(digits) {
  return crypto.createHash('sha256').update(digits).digest('hex').slice(0, 16);
}

/** "MeuPluggy" só aparece quando nenhuma instituição é conhecida.
 * @param {string[]} names @returns {string[]} */
function _namedInstitutions(names) {
  const named = names.filter(name => name !== 'MeuPluggy');
  return named.length ? named : names;
}

/**
 * Projeção pública (allowlist) para HTTP — mesmo papel de `publicLoan`/
 * `publicBill`: mesmo que `identityStore.read()` um dia devolva algo fora do
 * shape normal, esta função decide o que sai no ar. `digits` NUNCA atravessa
 * esta função para fora.
 * @param {IdentityDocument} document
 * @returns {Array<{id: string, documentType: string, masked: string, institutionNames: string[]}>}
 */
function buildIdentityCandidatesView(document) {
  const entries = Object.entries(document.candidates || {})
    .filter(([, c]) => !c.dismissed)
    .sort(([, a], [, b]) => (a.firstSeenAt || '').localeCompare(b.firstSeenAt || ''));
  return entries.map(([id, c]) => ({
    id, documentType: c.documentType, masked: maskDocument(c.digits),
    institutionNames: _namedInstitutions(c.institutionNames),
  }));
}

module.exports = {
  onlyDigits, extractCandidateDocuments, maskDocument, candidateId, buildIdentityCandidatesView,
};
