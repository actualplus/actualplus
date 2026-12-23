'use strict';
// @ts-check
require('./_setup');

/**
 * Charts.money é o formatador ÚNICO de dinheiro desenhado em <canvas>.
 * Antes, cada callback de tooltip reescrevia a formatação à mão — 13 cópias em
 * relatorios.js/forecast.js — e sem `maximumFractionDigits` (default 3) a linha
 * de "média recorrente" imprimia 3 casas decimais onde o resto do app imprime 2.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');

async function openCharts() {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  await page.setContent('<body></body>');
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'charts.js') });
  return { browser, page };
}

test('Charts.money: reais → mesma string que o DOM imprime para o mesmo valor', async t => {
  const { browser, page } = await openCharts();
  t.after(() => browser.close());

  const results = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    return [0, 123.45, -123.45, 1000, 4833.333333, -4833.333333].map(reais => ({
      reais,
      canvas: w.Charts.money(reais),
      dom: w.Fmt.fmtSigned(Math.round(reais * 100)),
      canvasPlus: w.Charts.money(reais, { plus: true }),
      domPlus: w.Fmt.fmtSigned(Math.round(reais * 100), { plus: true }),
    }));
  });

  for (const row of results) {
    assert.equal(row.canvas, row.dom, `canvas divergiu do DOM em ${row.reais}`);
    assert.equal(row.canvasPlus, row.domPlus, `canvas (plus) divergiu do DOM em ${row.reais}`);
  }
  // O caso que motivou o conserto: média com dízima.
  assert.equal(semNbsp(results.find(r => r.reais === 4833.333333).canvas), 'R$ 4.833,33');
});

test('Charts.money: respeita o modo privacidade (canvas fica fora da máscara do DOM)', async t => {
  const { browser, page } = await openCharts();
  t.after(() => browser.close());

  const masked = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    document.body.classList.add('privacy-mode');
    return w.Charts.money(1234.56);
  });
  assert.ok(!/\d/.test(masked), `modo privacidade deixou dígitos visíveis: ${masked}`);
});

test('nenhuma página reimplementa formatação de dinheiro para o canvas', () => {
  // A lei "página não formata": o único lugar que compõe "R$" com
  // toLocaleString é lib/format-shared.js (e o fallback de web/charts.js).
  for (const file of ['relatorios.js', 'forecast.js', 'plano.js', 'dashboard.js',
                      'contas.js', 'transacoes.js']) {
    const source = fs.readFileSync(path.join(ROOT, 'web', file), 'utf8');
    assert.ok(!/R\$\s*'\s*\+.*toLocaleString|toLocaleString\('pt-BR',\s*\{\s*minimumFractionDigits:\s*2\s*\}\)/.test(source),
      `${file} voltou a formatar dinheiro à mão — use Charts.money (canvas) ou fmtBRL/fmtSigned (DOM)`);
  }
});
