'use strict';
// @ts-check
require('./_setup');

// PROJEÇÃO no desktop: eixo monetário com as mesmas casas e rótulos fora da linha.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { realCharts } = require('./_charts-real.js');
const Fmt = require('../lib/format-shared.js');

const semNbsp = (/** @type {string} */ s) => s.replace(/\u00a0/g, ' ');

test('formatBRLCompact: `decimals` fixa as casas; sem ele o formato não muda', () => {
  assert.equal(semNbsp(Fmt.formatBRLCompact(2100000, { decimals: 2 })), 'R$ 2,10 mi');
  assert.equal(semNbsp(Fmt.formatBRLCompact(2100000)), 'R$ 2,1 mi');
});

/** @param {number[]} values */
function eixo(values) {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  /** @type {any} */
  const ctx = { window: { Fmt }, document: { body: { classList: { contains: () => false } } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'charts.js'), 'utf8'), ctx);
  const tick = ctx.window.Charts.brlTick();
  const ticks = values.map(value => ({ value }));
  return values.map((value, index) => semNbsp(tick(value, index, ticks)));
}

test('eixo: marcas da mesma escala saem com as mesmas casas', () => {
  assert.deepEqual(eixo([2100000, 2120000, 2200000]), ['R$ 2,10 mi', 'R$ 2,12 mi', 'R$ 2,20 mi']);
  assert.deepEqual(eixo([-9500, 0, 9500, 10000]), ['−R$ 9,5 mil', 'R$ 0', 'R$ 9,5 mil', 'R$ 10,0 mil']);
  assert.deepEqual(eixo([500000, 1000000, 1500000]), ['R$ 500 mil', 'R$ 1,0 mi', 'R$ 1,5 mi']);
  assert.deepEqual(eixo([1000000, 2000000]), ['R$ 1 mi', 'R$ 2 mi']);
});

const Charts = realCharts();
const cruza = (/** @type {any} */ box, /** @type {any[]} */ line) => {
  const spot = Charts.clearSpot([{ box, livre: false }, { box: { left: -9, right: -8, top: -9, bottom: -8 }, livre: true }], [line]);
  return spot.livre;
};

test('clearSpot: linha que atravessa a caixa sem vértice dentro dela conta como colisão', () => {
  const box = { left: 10, right: 50, top: 10, bottom: 30 };
  assert.equal(cruza(box, [{ x: 0, y: 0 }, { x: 60, y: 40 }]), true);
  assert.equal(cruza(box, [{ x: 0, y: 50 }, { x: 60, y: 60 }]), false);
  assert.equal(cruza(box, [{ x: 0, y: 20 }, null, { x: 60, y: 20 }]), false, 'ponto ausente não liga');
});

test('clearSpot: sem posição livre, devolve a menos cruzada', () => {
  const spots = [
    { id: 'duas', box: { left: 0, right: 30, top: 0, bottom: 10 } },
    { id: 'uma', box: { left: 40, right: 50, top: 0, bottom: 10 } },
  ];
  const linha = [{ x: 0, y: 5 }, { x: 20, y: 5 }, { x: 45, y: 5 }];
  assert.equal(Charts.clearSpot(spots, [linha.slice(0, 2), linha]).id, 'uma');
});

/** Desenha o rótulo do último ponto sobre uma série em pixels. @param {number[]} ys */
function rotuloFinal(ys) {
  /** @type {number[]} */
  const at = [];
  const chart = {
    height: 300,
    chartArea: { top: 0, bottom: 280 },
    scales: {
      x: { getPixelForValue: (/** @type {number} */ i) => i * 40 },
      y: { getPixelForValue: (/** @type {number} */ v) => v },
    },
    ctx: {
      save() {}, restore() {}, measureText: () => ({ width: 80 }),
      fillText(/** @type {string} */ _t, /** @type {number} */ _x, /** @type {number} */ y) { at.push(y); },
    },
  };
  Charts.endLabelPlugin({ data: ys, fmt: String, color: '#fff' }).afterDatasetsDraw(chart);
  return { y: at[0], box: /** @type {any} */ (chart).$endLabelBox };
}

test('rótulo do último ponto sai de cima de uma linha que desce até ele', () => {
  const { y, box } = rotuloFinal([20, 60, 100, 140]);
  assert.ok(y > 140, `linha de base ${y} deveria ficar abaixo do ponto`);
  assert.ok(box.top > 140);
});

test('rótulo do último ponto fica acima quando a linha sobe até ele', () => {
  assert.equal(rotuloFinal([260, 220, 180, 140]).y, 132);
});
