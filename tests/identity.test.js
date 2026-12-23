'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const {
  extractCandidateDocuments, maskDocument, buildIdentityCandidatesView, candidateId,
} = require('../actual/identity.js');

// ─── extractCandidateDocuments ──────────────────────────────────────────────

test('só document presente vira 1 candidato com o documentType da API', () => {
  const out = extractCandidateDocuments({ document: '222.222.222-22', documentType: 'CPF', taxNumber: null });
  assert.deepEqual(out, [{ digits: '22222222222', documentType: 'CPF' }]);
});

test('só taxNumber presente vira 1 candidato CNPJ', () => {
  const out = extractCandidateDocuments({ document: null, documentType: null, taxNumber: '11.111.111/0001-11' });
  assert.deepEqual(out, [{ digits: '11111111000111', documentType: 'CNPJ' }]);
});

test('document e taxNumber presentes e DIFERENTES viram 2 candidatos', () => {
  const out = extractCandidateDocuments({
    document: '222.222.222-22', documentType: 'CPF', taxNumber: '11.111.111/0001-11',
  });
  assert.deepEqual(out, [
    { digits: '22222222222', documentType: 'CPF' },
    { digits: '11111111000111', documentType: 'CNPJ' },
  ]);
});

test('document e taxNumber presentes e IGUAIS viram 1 candidato só (sem duplicar)', () => {
  const out = extractCandidateDocuments({
    document: '11.111.111/0001-11', documentType: 'CNPJ', taxNumber: '11.111.111/0001-11',
  });
  assert.equal(out.length, 1);
});

test('nenhum dos dois presente vira lista vazia', () => {
  assert.deepEqual(extractCandidateDocuments({ document: null, documentType: null, taxNumber: null }), []);
  assert.deepEqual(extractCandidateDocuments({}), []);
  assert.deepEqual(extractCandidateDocuments(null), []);
});

test('documentType ausente cai no fallback por tamanho do dígito', () => {
  const cpf = extractCandidateDocuments({ document: '22222222222', documentType: null, taxNumber: null });
  assert.equal(cpf[0].documentType, 'CPF');
  const cnpj = extractCandidateDocuments({ document: '11111111000111', documentType: null, taxNumber: null });
  assert.equal(cnpj[0].documentType, 'CNPJ');
  const outro = extractCandidateDocuments({ document: '123', documentType: null, taxNumber: null });
  assert.equal(outro[0].documentType, 'DOCUMENTO');
});

test('pontuação é normalizada — só dígitos sobrevivem', () => {
  const out = extractCandidateDocuments({ document: '222.222.222-22', documentType: 'CPF', taxNumber: null });
  assert.equal(out[0].digits, '22222222222');
});

// ─── maskDocument ────────────────────────────────────────────────────────────

test('maskDocument: CPF (11 dígitos) mostra só os 2 últimos', () => {
  assert.equal(maskDocument('22222222222'), '•••••••••22');
});

test('maskDocument: CNPJ (14 dígitos) mostra só os 2 últimos', () => {
  assert.equal(maskDocument('11111111000111'), '••••••••••••11');
});

// ─── candidateId ─────────────────────────────────────────────────────────────

test('candidateId é determinístico e não contém os dígitos', () => {
  const id = candidateId('22222222222');
  assert.equal(id.length, 16);
  assert.equal(id.includes('22222222222'), false);
  assert.equal(candidateId('22222222222'), id);
});

test('candidateId muda com o documento', () => {
  assert.notEqual(candidateId('22222222222'), candidateId('11111111000111'));
});

// ─── buildIdentityCandidatesView ────────────────────────────────────────────

/** @param {Record<string, IdentityCandidate>} candidates @returns {IdentityDocument} */
function doc(candidates) {
  return { schemaVersion: 1, candidates, items: {} };
}

test('view projeta id/documentType/masked/institutionNames, nunca digits', () => {
  const id = candidateId('22222222222');
  const view = buildIdentityCandidatesView(doc({
    [id]: {
      digits: '22222222222', documentType: 'CPF',
      institutionNames: ['Caixa Econômica Federal'], itemIds: ['item-1'],
      firstSeenAt: '2026-08-25T00:00:00.000Z', lastSeenAt: '2026-08-25T00:00:00.000Z',
      dismissed: false, dismissedAt: null,
    },
  }));
  assert.deepEqual(view, [{
    id, documentType: 'CPF', masked: '•••••••••22', institutionNames: ['Caixa Econômica Federal'],
  }]);
});

test('candidato dismissed nunca aparece na view', () => {
  const id = candidateId('22222222222');
  const view = buildIdentityCandidatesView(doc({
    [id]: {
      digits: '22222222222', documentType: 'CPF', institutionNames: ['CEF'], itemIds: ['item-1'],
      firstSeenAt: '2026-08-25T00:00:00.000Z', lastSeenAt: '2026-08-25T00:00:00.000Z',
      dismissed: true, dismissedAt: '2026-08-25T01:00:00.000Z',
    },
  }));
  assert.deepEqual(view, []);
});

test('vários candidatos, ordem estável por primeira aparição', () => {
  const idA = candidateId('22222222222');
  const idB = candidateId('11111111000111');
  const view = buildIdentityCandidatesView(doc({
    [idB]: {
      digits: '11111111000111', documentType: 'CNPJ', institutionNames: ['Mercado Pago'], itemIds: ['item-2'],
      firstSeenAt: '2026-08-25T00:00:00.000Z', lastSeenAt: '2026-08-25T00:00:00.000Z', dismissed: false, dismissedAt: null,
    },
    [idA]: {
      digits: '22222222222', documentType: 'CPF', institutionNames: ['CEF'], itemIds: ['item-1'],
      firstSeenAt: '2026-08-24T00:00:00.000Z', lastSeenAt: '2026-08-25T00:00:00.000Z', dismissed: false, dismissedAt: null,
    },
  }));
  assert.deepEqual(view.map(c => c.id), [idA, idB]);
});
