'use strict';
// Marcos de eixo da barra de composição: só aparecem quando se afastam da ponta.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compositionView, COMPOSITION_MARKER_MIN_PCT } = require('../web/plano-model.js');

const INCOME = 8309512;

/** Payload mínimo: `fixed` carrega o uso líquido; `savings` negativo é resgate. */
function data(parcels) {
  return {
    allocation: { incomeBasis: INCOME, parcels },
    classification: { enabled: { guiltFree: true } },
  };
}

const pct = value => Math.round(INCOME * value / 100);

test('marcos: limiar de 3% é constante nomeada', () => {
  assert.equal(COMPOSITION_MARKER_MIN_PCT, 3);
});

test('marcos: resgate irrisório não mostra marco algum', () => {
  const view = compositionView(data({ fixed: pct(50), savings: -548 }));
  assert.equal(view.mode, 'reconciled');
  assert.ok(view.zeroPct < 3);
  assert.equal(view.showZeroMarker, false);
  assert.equal(view.showIncomeMarker, false);
});

test('marcos: resgate grande mostra só o marco do zero', () => {
  const view = compositionView(data({ fixed: pct(50), savings: -pct(18) }));
  assert.equal(view.showZeroMarker, true);
  assert.equal(view.showIncomeMarker, false);
});

test('marcos: déficit mostra só o marco da receita-base', () => {
  const view = compositionView(data({ fixed: pct(112) }));
  assert.equal(view.mode, 'reconciled');
  assert.equal(view.showZeroMarker, false);
  assert.equal(view.showIncomeMarker, true);
});

test('marcos: sem resgate nem déficit não mostra marco', () => {
  const view = compositionView(data({ fixed: pct(60) }));
  assert.equal(view.mode, 'simple');
  assert.equal(view.showZeroMarker, false);
  assert.equal(view.showIncomeMarker, false);
});

test('marcos: déficit irrisório esconde a receita-base, 3% de resgate mostra o zero', () => {
  const tiny = compositionView(data({ fixed: pct(100.5) }));
  assert.equal(tiny.showIncomeMarker, false);
  const edge = compositionView(data({ fixed: pct(50), savings: -pct(3.2) }));
  assert.equal(edge.showZeroMarker, true);
});

test('marcos: âncora do rótulo segue a posição na faixa', () => {
  const rescue = compositionView(data({ fixed: pct(50), savings: -pct(18) }));
  assert.equal(rescue.zeroAlign, 'start');
  const deficit = compositionView(data({ fixed: pct(112) }));
  assert.equal(deficit.incomeAlign, 'end');
  const both = compositionView(data({ fixed: pct(150), savings: -pct(150) }));
  assert.equal(both.zeroAlign, 'center');
});
