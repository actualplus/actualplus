'use strict';
require('./_setup');

// Mesmo payload, mesmos totais: o que a Projeção desenha no navegador é o que
// `porBase` devolve no Node, nas duas bases.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast, toggle } = require('./_forecast-harness.js');
const Totais = require('../web/forecast-totais-model.js');

/** @param {import('playwright').Page} page */
const naTela = page => page.evaluate(() => {
  const w = /** @type {any} */ (window);
  // Os gráficos plotam em reais; o modelo conta em centavos.
  const serie = (id, ds) => w.Chart.getChart(id).data.datasets[ds].data
    .map(v => (v == null ? null : Math.round(v * 100)));
  return { acumulado: serie('fc-canvas-acum', 0), receita: serie('fc-canvas-rd', 0),
    despesa: serie('fc-canvas-rd', 1) };
});

test('PROJEÇÃO: navegador e Node chegam aos mesmos totais por base', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);
  const data = await page.evaluate(() => /** @type {any} */ (window).__fcPayload);

  for (const off of [[], ['cinema']]) {
    for (const id of off) await toggle(page, id);
    const node = Totais.porBase(data, off);
    const browserTotais = await page.evaluate(
      ids => /** @type {any} */ (window).ForecastTotaisModel.porBase(
        /** @type {any} */ (window).__fcPayload, ids), off);
    assert.deepEqual(browserTotais, JSON.parse(JSON.stringify(node)));

    for (const base of ['proj', 'orc']) {
      await page.locator(`#fc-base .viewtab[data-base="${base}"]`).evaluate(
        el => /** @type {HTMLElement} */ (el).click());
      const esperado = node[base];
      assert.deepEqual(await naTela(page), {
        acumulado: esperado.cumulative,
        receita: esperado.months.map(m => m.receita),
        despesa: esperado.months.map(m => m.despesa),
      }, `${base} com ${off.length} desligada(s)`);
    }
  }
});
