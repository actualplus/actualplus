'use strict';
// @ts-check
require('./_setup');

/**
 * O rótulo do último ponto (`endLabelPlugin`) é desenhado ACIMA da linha quando
 * o valor é positivo. Com o último ponto no topo da escala ele saía do canvas:
 * a Projeção de patrimônio cortava "R$ 995 mil" pela metade no iPhone.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { realCharts } = require('./_charts-real.js');

/** @param {number} pixelY @param {number} value */
function drawEndLabel(pixelY, value) {
  const Charts = realCharts();
  /** @type {number[]} */
  const drawnAt = [];
  const chart = {
    height: 300,
    chartArea: { top: 0, bottom: 280 },
    scales: {
      x: { getPixelForValue: () => 200 },
      y: { getPixelForValue: () => pixelY },
    },
    ctx: {
      save() {}, restore() {}, measureText: () => ({ width: 60 }),
      /** @param {string} _t @param {number} _x @param {number} y */
      fillText(_t, _x, y) { drawnAt.push(y); },
    },
  };
  Charts.endLabelPlugin({ data: [1, value], fmt: String, color: '#fff' }).afterDatasetsDraw(chart);
  return drawnAt;
}

test('endLabelPlugin: valor positivo no topo do canvas não sai pela borda de cima', () => {
  const [y] = drawEndLabel(0, 995000);
  assert.ok(y >= 14, `linha de base em ${y}px corta o texto de 14px`);
});

test('endLabelPlugin: com espaço sobrando, o rótulo fica 8px acima do ponto', () => {
  assert.deepEqual(drawEndLabel(100, 995000), [92]);
});

test('endLabelPlugin: valor negativo segue abaixo do ponto', () => {
  assert.deepEqual(drawEndLabel(100, -5000), [114]);
});
