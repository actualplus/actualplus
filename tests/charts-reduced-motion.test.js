'use strict';
require('./_setup');

// O canvas não obedece ao prefers-reduced-motion do CSS: quem pediu menos
// movimento no sistema não pode ver a animação de entrada dos gráficos.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions } = require('./_web-harness.js');

async function animacaoPadrao(reducedMotion) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ reducedMotion });
    await page.setContent('<body></body>');
    await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'chart.umd.min.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'web', 'charts.js') });
    return await page.evaluate(async () => {
      await /** @type {any} */ (window).Charts.ensureChartJs();
      return /** @type {any} */ (window).Chart.defaults.animation;
    });
  } finally {
    await browser.close();
  }
}

test('Chart.js sem animação com prefers-reduced-motion: reduce', async () => {
  assert.equal(await animacaoPadrao('reduce'), false);
});

test('Chart.js mantém a animação padrão sem a preferência', async () => {
  assert.notEqual(await animacaoPadrao('no-preference'), false);
});

test('Chart.js usa a URL versionada do precache', async t => {
  const { loadPage } = require('./_page-vm-harness.js');
  const page = loadPage(t, { scripts: [] });
  Object.assign(page.document, {
    head: page.document.createElement('head'),
    querySelector: selector => selector === 'meta[name="app-build"]' ? { content: '1.0.0-fixture' } : null,
  });
  page.run('web/charts.js');
  const ready = page.window.Charts.ensureChartJs();
  const script = page.document.head.querySelector('script');
  assert.equal(script.src, '/static/chart.umd.min.js?v=1.0.0-fixture');
  script.onload();
  await ready;
});
