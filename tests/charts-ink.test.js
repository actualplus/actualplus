'use strict';
// @ts-check
require('./_setup');

/**
 * Tinta sobre marca (web/charts.js): contraste WCAG, mistura com alpha e a
 * escolha da tinta de texto por contraste. Funções puras — carregadas do módulo
 * real num contexto de VM, sem DOM.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/** @type {any} */
const ctx = { window: {}, document: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'charts.js'), 'utf8'), ctx);
const Charts = ctx.window.Charts;

const BG = '#0f1420';
const TEXT = '#dde6f2';
const MUTED = '#899fbe';
const SURFACE2 = '#161d2e';

test('contrast: extremos e simetria', () => {
  assert.equal(Charts.contrast('#ffffff', '#000000'), 21);
  assert.equal(Charts.contrast('#6f8bfa', '#6f8bfa'), 1);
  assert.equal(Charts.contrast('#ffffff', '#5b8bf7'), Charts.contrast('#5b8bf7', '#ffffff'));
});

test('blend: alpha 1 é a cor, alpha 0 é a base, e o meio mistura por canal', () => {
  assert.equal(Charts.blend('#4ade80', 1, SURFACE2), '#4ade80');
  assert.equal(Charts.blend('#4ade80', 0, SURFACE2), SURFACE2);
  assert.equal(Charts.blend('#ffffff', 0.5, '#000000'), '#808080');
  assert.equal(Charts.blend('#000000', 0.95, '#101010'), '#010101', 'canal < 16 mantém dois dígitos');
});

test('inkOn: primeira candidata que passa AA, na ordem de preferência', () => {
  assert.equal(Charts.inkOn('#5b8bf7', ['#ffffff', BG]), BG, 'branco sobre --seg-fixos dá 3,24:1');
  assert.equal(Charts.inkOn('#3d567f', ['#ffffff', BG]), '#ffffff', 'sobre --seg-free o branco passa');
  assert.equal(Charts.inkOn(SURFACE2, [MUTED, TEXT]), MUTED, 'passando, a preferência vence o maior contraste');
});

test('inkOn: nenhuma passa → a de maior contraste', () => {
  assert.equal(Charts.inkOn('#808080', ['#909090', '#707070', '#ffffff']), '#ffffff');
});

test('legibleTint: tinta que já deixa o texto legível não muda', () => {
  const t = Charts.legibleTint('#4ade80', 0.2, SURFACE2, [[MUTED, TEXT, BG]]);
  assert.equal(t.alpha, 0.2);
  assert.equal(t.bg, Charts.blend('#4ade80', 0.2, SURFACE2));
  assert.ok(Charts.contrast(t.bg, t.inks[0]) >= 4.5);
});

test('legibleTint: verde cheio troca para tinta escura', () => {
  const t = Charts.legibleTint('#4ade80', 0.7, SURFACE2, [[MUTED, TEXT, BG]]);
  assert.equal(t.alpha, 0.7);
  assert.equal(t.inks[0], BG);
});

test('legibleTint: na faixa do meio nenhuma tinta passa e a célula clareia', () => {
  const pedido = 0.5;
  const semAjuste = Charts.blend('#4ade80', pedido, SURFACE2);
  assert.ok(Charts.contrast(semAjuste, TEXT) < 4.5 && Charts.contrast(semAjuste, BG) < 4.5,
    'premissa: verde a 50% reprova o texto claro e o escuro');
  const t = Charts.legibleTint('#4ade80', pedido, SURFACE2, [[TEXT, BG]]);
  assert.ok(t.alpha < pedido && t.alpha > 0);
  assert.ok(Charts.contrast(t.bg, t.inks[0]) >= 4.5);
});

test('legibleTint: todo texto da célula passa, não só o primeiro', () => {
  for (let a = 0.1; a <= 0.7; a += 0.05) {
    for (const color of ['#4ade80', '#f87171']) {
      const t = Charts.legibleTint(color, a, SURFACE2, [[MUTED, TEXT, BG], [TEXT, BG]]);
      t.inks.forEach(ink => assert.ok(Charts.contrast(t.bg, ink) >= 4.5, `${color} @ ${a.toFixed(2)}`));
    }
  }
});
