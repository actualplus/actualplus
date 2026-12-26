'use strict';
require('./_setup');

// CPF/CNPJ que o Pix traz na descrição não aparece inteiro na tela.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Fmt = require('../lib/format-shared.js');

test('maskDocuments: CPF e CNPJ, com ou sem pontuação, mostram só os 2 últimos dígitos', () => {
  assert.equal(Fmt.maskDocuments('Pix 12345678900 ok'), 'Pix •••••••••00 ok');
  assert.equal(Fmt.maskDocuments('123.456.789-00'), '•••.•••.•••-00');
  assert.equal(Fmt.maskDocuments('12345678000100'), '••••••••••••00');
  assert.equal(Fmt.maskDocuments('12.345.678/0001-00 e 12345678900'),
    '••.•••.•••/••••-00 e •••••••••00');
});

test('maskDocuments: outras sequências e valores ausentes ficam como estão', () => {
  for (const text of ['Parcela 2/3', 'Pedido 1234567890', '123456789012', '123456789012345',
    'R$ 1.234,56', '']) {
    assert.equal(Fmt.maskDocuments(text), text);
  }
  assert.equal(Fmt.maskDocuments(null), null);
  assert.equal(Fmt.maskDocuments(undefined), undefined);
});
