'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateParameters, defaultFor } = require('../config/config-schema.js');
const { baseParameters } = require('./_setup');

const PATHS = ['plano.extraordinarioReservaPct', 'plano.extraordinarioInvestimentoPct', 'plano.extraordinarioGastoLivrePct'];

test('divisão da renda extraordinária: padrão 50/30/20', () => {
  assert.deepEqual(PATHS.map(defaultFor), [0.5, 0.3, 0.2]);
});

test('divisão da renda extraordinária: precisa somar 100%', () => {
  const p = baseParameters();
  p.plano.extraordinarioReservaPct = 0.6;
  p.plano.extraordinarioInvestimentoPct = 0.3;
  p.plano.extraordinarioGastoLivrePct = 0.2;
  const erros = validateParameters(p);
  assert.ok(erros.some(e => e.code === 'config.validation.extraordinarySplitTotal'), JSON.stringify(erros));
});

test('divisão da renda extraordinária: 33/33/34 fecha em 100% sem erro de ponto flutuante', () => {
  const p = baseParameters();
  p.plano.extraordinarioReservaPct = 0.33;
  p.plano.extraordinarioInvestimentoPct = 0.33;
  p.plano.extraordinarioGastoLivrePct = 0.34;
  assert.equal(validateParameters(p).some(e => e.code === 'config.validation.extraordinarySplitTotal'), false);
});
