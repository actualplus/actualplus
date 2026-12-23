'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateInput } = require('../integrations/llm/tool-schema.js');

const SCHEMA = {
  type: 'object',
  properties: {
    termo: { type: 'string' },
    limite: { type: 'integer' },
    tipo: { type: 'string', enum: ['gasto', 'receita'] },
    contas: { type: 'array', items: { type: 'string' } },
  },
  required: ['termo'],
  additionalProperties: false,
};

test('entrada válida passa', () => {
  assert.equal(validateInput(SCHEMA, { termo: 'x', limite: 3, tipo: 'gasto', contas: ['a'] }), null);
});

test('campo obrigatório ausente', () => {
  assert.match(String(validateInput(SCHEMA, {})), /termo.*obrigat/);
});

test('tipo errado cita o caminho', () => {
  assert.match(String(validateInput(SCHEMA, { termo: 5 })), /termo.*string/);
  assert.match(String(validateInput(SCHEMA, { termo: 'x', limite: 1.5 })), /limite.*integer/);
});

test('valor fora do enum', () => {
  assert.match(String(validateInput(SCHEMA, { termo: 'x', tipo: 'outro' })), /tipo.*gasto/);
});

test('item de array inválido', () => {
  assert.match(String(validateInput(SCHEMA, { termo: 'x', contas: ['a', 2] })), /contas\[1\]/);
});

test('propriedade extra com additionalProperties false', () => {
  assert.match(String(validateInput(SCHEMA, { termo: 'x', extra: 1 })), /extra/);
});

test('entrada que não é objeto (null, array)', () => {
  assert.match(String(validateInput(SCHEMA, null)), /object/);
  assert.match(String(validateInput(SCHEMA, [])), /object/);
});

test('limites numéricos e de texto', () => {
  const s = { type: 'object', properties: { n: { type: 'number', minimum: 1, maximum: 5 }, s: { type: 'string', maxLength: 2 } } };
  assert.match(String(validateInput(s, { n: 0 })), /n.*>= 1/);
  assert.match(String(validateInput(s, { n: 6 })), /n.*<= 5/);
  assert.match(String(validateInput(s, { s: 'abc' })), /s.*2/);
  assert.equal(validateInput(s, { n: 3, s: 'ab' }), null);
});

test('sem schema, qualquer objeto passa', () => {
  assert.equal(validateInput(undefined, { a: 1 }), null);
});

test('campo obrigatório herdado do Object.prototype não conta como presente', () => {
  const s = { type: 'object', properties: {}, required: ['constructor'] };
  assert.match(String(validateInput(s, {})), /constructor.*obrigat/);
});

test('propriedade herdada do Object.prototype é extra quando não prevista', () => {
  const s = { type: 'object', properties: {}, additionalProperties: false };
  assert.match(String(validateInput(s, { toString: 123 })), /toString.*não prevista/);
  assert.match(String(validateInput(s, JSON.parse('{"__proto__": 1}'))), /__proto__.*não prevista/);
});
