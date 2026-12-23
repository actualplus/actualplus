'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { erroInterrompido } = require('./_rota-interrompida.js');

test('rota interrompida: reconhece o contexto descartado no fechamento', () => {
  assert.equal(erroInterrompido(new Error('route.fetch: Request context disposed.')), true);
});

test('rota interrompida: erro comum do teste não é engolido', () => {
  assert.equal(erroInterrompido(new TypeError('Cannot read properties of null (reading \'getBoundingClientRect\')')), false);
  assert.equal(erroInterrompido(new Error('resposta inesperada do servidor')), false);
});
