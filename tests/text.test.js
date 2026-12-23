'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fold, foldKeepSpaces } = require('../lib/text.js');

// Referências: as cópias que existiam antes da centralização, uma por família de
// comportamento. Cada chamador migrado deve devolver o mesmo que a sua cópia.
const legacy = {
  lower: text => String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(),
  lowerDiacritic: value => String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR'),
  upperCollapse: text => String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim(),
  trimLowerCollapse: text => text.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' '),
  payeeKey: value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ')
    .normalize('NFD').replace(/[̀-ͯ]/gu, '').toLocaleLowerCase('pt-BR'),
  noDots: text => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/\./g, '').toLowerCase(),
};

const CORPUS = [
  'Pão de Açúcar', 'CRÉDITO FATURA', '  Padaria   Pão  ', 'Ação & Cia. Ltda.', 'São João — nº 5',
  'ÀÉÎÕÜ çñ', 'Líquido a Receber (R$)', 'a.b.c', 'Ｌｏｊａ ＭＯＤＥＬＯ', 'tab\tnova\nlinha', '', 'sem acento 123',
];

test('foldKeepSpaces: sem acento e sem caixa, espaços e pontuação intactos', () => {
  assert.equal(foldKeepSpaces('  Pão  de Açúcar. '), '  pao  de acucar. ');
  assert.equal(foldKeepSpaces('Ação & Cia.'), 'acao & cia.');
});

test('fold: o mesmo, com espaços colapsados e sem as bordas', () => {
  assert.equal(fold('  Pão  de\tAçúcar\n'), 'pao de acucar');
  assert.equal(fold('Padaria  Pão'), fold('padaria pao'));
});

test('ausente vira vazio, número vira texto', () => {
  for (const fn of [fold, foldKeepSpaces]) {
    assert.equal(fn(null), '');
    assert.equal(fn(undefined), '');
    assert.equal(fn(12.5), '12.5');
  }
});

test('mantém o resultado das cópias antigas sobre o corpus', () => {
  for (const sample of CORPUS) {
    assert.equal(foldKeepSpaces(sample), legacy.lower(sample), `lower: ${sample}`);
    assert.equal(foldKeepSpaces(sample), legacy.lowerDiacritic(sample), `lowerDiacritic: ${sample}`);
    assert.equal(fold(sample).toUpperCase(), legacy.upperCollapse(sample), `upperCollapse: ${sample}`);
    assert.equal(fold(sample), legacy.trimLowerCollapse(sample), `trimLowerCollapse: ${sample}`);
    assert.equal(fold(String(sample).normalize('NFKC')), legacy.payeeKey(sample), `payeeKey: ${sample}`);
    assert.equal(foldKeepSpaces(sample).replace(/\./g, ''), legacy.noDots(sample), `noDots: ${sample}`);
  }
});

test('maiúscula de quem tokeniza em A-Z: fold + toUpperCase separa as mesmas palavras', () => {
  const old = text => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().split(/[^A-Z0-9]+/);
  for (const sample of CORPUS) assert.deepEqual(foldKeepSpaces(sample).toUpperCase().split(/[^A-Z0-9]+/), old(sample), sample);
});

test('chamadores migrados guardam o resultado de antes', () => {
  const { normalizarNome } = require('../actual/captura.js');
  const { payeeNameKey } = require('../actual/import-rules/payee-name.js');
  const { isCardPaymentNotes } = require('../actual/db.js');
  for (const sample of CORPUS) {
    assert.equal(normalizarNome(sample), legacy.trimLowerCollapse(sample), `captura: ${sample}`);
  }
  assert.equal(payeeNameKey('  PADARIA   Pão!! '), 'padaria pao');
  assert.equal(payeeNameKey('Ação & Cia. Ltda.'), 'acao cia ltda');
  assert.equal(isCardPaymentNotes('CRÉDITO FATURA'), true);
  assert.equal(isCardPaymentNotes('Pagamento de Fatura'), true);
  assert.equal(isCardPaymentNotes(null), false);
});
