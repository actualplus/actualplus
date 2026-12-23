'use strict';
// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const { annualCost } = require('../actual/correcao-divida-resumo.js');

/** @param {number} pct */
const cdiTerms = pct => /** @type {any} */ ({
  tipo: 'indice', taxa: null, indice: { chave: 'cdi', percentualCdi: pct }, diaBase: 7, deflacao: false,
});

test('custo anual: 100% do CDI iguala o CDI; 200% compõe a taxa diária (~32,24%)', () => {
  assert.ok(Math.abs(/** @type {number} */ (annualCost(cdiTerms(100), { cdi: 0.15 })) - 0.15) < 1e-9);
  assert.ok(Math.abs(/** @type {number} */ (annualCost(cdiTerms(200), { cdi: 0.15 })) - 0.3224) < 5e-4);
});
