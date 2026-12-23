'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');

const { dolarPtax } = require('../actual/indicadores.js');

const doc = (dolar) => /** @type {any} */ ({ series: dolar === undefined ? {} : { dolar } });
const SERIE = {
  value: 5.4321, refDate: '2026-11-09', available: true,
  history: [
    { refDate: '2026-09-30', value: 5.1 },
    { refDate: '2026-10-30', value: 5.3 },
    { refDate: '2026-11-09', value: 5.4321 },
  ],
};

test('dolarPtax: mês corrente usa a última leitura da série dolar', () => {
  assert.deepEqual(dolarPtax({ today: '2026-11-10', document: doc(SERIE) }), { value: 5.4321, refDate: '2026-11-09' });
  assert.deepEqual(dolarPtax({ month: '2026-11', today: '2026-11-10', document: doc(SERIE) }), { value: 5.4321, refDate: '2026-11-09' });
});

test('dolarPtax: mês fechado usa a PTAX do último dia útil do mês', () => {
  assert.deepEqual(dolarPtax({ month: '2026-10', today: '2026-11-10', document: doc(SERIE) }), { value: 5.3, refDate: '2026-10-30' });
  assert.deepEqual(dolarPtax({ month: '2026-09', today: '2026-11-10', document: doc(SERIE) }), { value: 5.1, refDate: '2026-09-30' });
});

test('dolarPtax: sem série, indisponível, inválida ou mês sem ponto → null', () => {
  assert.equal(dolarPtax({ document: doc(undefined) }), null);
  assert.equal(dolarPtax({ document: doc({ ...SERIE, available: false }) }), null);
  assert.equal(dolarPtax({ document: doc({ ...SERIE, value: NaN }) }), null);
  assert.equal(dolarPtax({ document: doc({ ...SERIE, value: 0 }) }), null);
  assert.equal(dolarPtax({ month: '2026-01', today: '2026-11-10', document: doc(SERIE) }), null);
});
