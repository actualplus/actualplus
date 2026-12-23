'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

// Regressão da troca de gatilho da autotransferência. O gatilho deixou de ser "CPF do
// titular no imported_payee" e passou a ser a categoria do raw_synced_data.
// A troca só é segura se os dois predicados selecionarem EXATAMENTE o mesmo
// conjunto — este teste roda os dois sobre uma matriz sintética de casos
// positivos, negativos e limítrofes. Ver
// tests/fixtures/README-self-transfer-equivalence.md.

const FIXTURE = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'self-transfer-equivalence.json'), 'utf8')
);

const { isSelfTransferPayload } = require('../pluggy/payload.js');

// O gatilho antigo, preservado só como termo de comparação: "os dígitos do
// imported_payee contêm um documento próprio?".
function oldTrigger(importedPayee, docs) {
  const digits = String(importedPayee || '').replace(/\D/g, '');
  return Boolean(digits) && docs.some(doc => digits.includes(doc));
}

// Reconstrói um imported_payee sintético a partir do único bit preservado: o
// predicado antigo só olha "os dígitos contêm o documento?", nada mais no texto
// importa, então isto é fiel ao que ele via na linha real.
function fakeImportedPayee(cpfBit) {
  return cpfBit === 1 ? `PIX ENVIADO ${FIXTURE.doc || '11111111111'} PESSOA EXEMPLO` : 'PIX ENVIADO PAGAMENTO COMUM';
}

function rawFromCategory(category) {
  return category == null ? null : JSON.stringify({ category });
}

test('gatilho novo (categoria) seleciona o MESMO conjunto que o antigo (CPF), linha a linha', () => {
  const docs = [FIXTURE.doc || '11111111111'];
  let both = 0;
  const divergences = [];
  for (let i = 0; i < FIXTURE.rows.length; i++) {
    const [cpfBit, category] = FIXTURE.rows[i];
    const antigo = oldTrigger(fakeImportedPayee(cpfBit), docs);
    const novo = isSelfTransferPayload(rawFromCategory(category));
    if (antigo !== novo) divergences.push({ i, category, antigo, novo });
    if (antigo && novo) both++;
  }

  assert.deepEqual(divergences, [],
    'toda divergência entre os dois gatilhos é dinheiro que muda de tratamento em silêncio');
  assert.equal(both, FIXTURE.selfTransferCount,
    `os dois gatilhos concordam em ${FIXTURE.selfTransferCount} autotransferências`);
});

test('a fixture tem as armadilhas que a equivalência precisa exercer', () => {
  const cats = FIXTURE.rows.map(r => r[1]);
  assert.ok(cats.includes('Same person transfer'), 'o caso positivo');
  assert.ok(cats.includes('Same person transfer - CASH'),
    'o saque em ATM — mesma pessoa, mas não par entre contas; não pode contar como equivalência');
  assert.ok(cats.some(c => c && c !== 'Same person transfer' && !c.startsWith('Same person transfer')),
    'ruído de categorias comuns');
  assert.ok(FIXTURE.rows.some(r => r[1] == null), 'transação sem categoria no payload');
});

test('mutação: se o gatilho novo aceitasse "- CASH", a equivalência quebraria', () => {
  // Guarda de que a fixture DE FATO contém CASH sem CPF — senão o teste de
  // equivalência passaria verde mesmo com a igualdade trocada por startsWith.
  const cashSemCpf = FIXTURE.rows.filter(([cpf, cat]) => cat === 'Same person transfer - CASH' && cpf === 0);
  assert.ok(cashSemCpf.length > 0,
    'sem uma linha CASH sem CPF, trocar === por startsWith não derrubaria nada');
});
