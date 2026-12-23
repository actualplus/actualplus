'use strict';
// @ts-check
require('./_setup');

/**
 * Área até o zero (`Charts.originFill`, web/charts.js): só quando o eixo y
 * inclui o zero. Com a base truncada a área exagera a variação (T8 da revisão
 * de design de 09/2026); quando a série cruza o zero, a área é a informação.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { realCharts } = require('./_charts-real.js');

const { originFill } = realCharts();

test('originFill: série toda positiva longe do zero fica sem área', () => {
  assert.equal(originFill([874000, 881000, 888000], 'a', 'b'), false);
});

test('originFill: série toda negativa também fica sem área', () => {
  assert.equal(originFill([-5000, -3000], 'a', 'b'), false);
});

test('originFill: série que cruza ou toca o zero mantém a área acima/abaixo', () => {
  const fill = { target: 'origin', above: 'a', below: 'b' };
  assert.deepEqual({ ...originFill([-200, 300], 'a', 'b') }, fill);
  assert.deepEqual({ ...originFill([0, 500], 'a', 'b') }, fill, 'tocar o zero põe o zero no eixo');
});

test('originFill: nulos (mês sem dado) não contam; série vazia fica sem área', () => {
  assert.equal(originFill([null, 1000, undefined, 2000], 'a', 'b'), false);
  assert.equal(originFill([null, null], 'a', 'b'), false);
  assert.ok(originFill([null, -10, 20], 'a', 'b'));
});
