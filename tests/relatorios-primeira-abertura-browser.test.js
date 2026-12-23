'use strict';
require('./_setup');

// Primeira abertura de Relatórios no Chromium: os gráficos já nascem
// dimensionados (não só depois de trocar de mês) e a chave do histórico é o
// último mês fechado, a mesma do mês em andamento e do anterior.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

test('Relatórios abre com os gráficos dimensionados e uma chave canônica', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install({ time: new Date('2026-08-01T12:00:00-03:00') });
  // O defeito não é o tamanho depois do revelar (o ResizeObserver do Chart.js
  // pode acertá-lo); é o gráfico ter sido CONSTRUÍDO com o contêiner oculto.
  // Regista a visibilidade no instante em que o Chart.js pega o contexto.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = /** @type {any} */ (function (...args) {
      if (this.id) {
        const w = /** @type {any} */ (window);
        w.__ctxVisibility = w.__ctxVisibility || {};
        w.__ctxVisibility[this.id] = !document.getElementById('rel-content')?.hidden;
      }
      return original.apply(this, args);
    });
  });

  /** @type {string[]} */
  const months = [];
  /** @type {string[]} */
  const browserErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') browserErrors.push(msg.text()); });
  page.on('pageerror', error => browserErrors.push(error.message));
  await page.route('**/api/relatorios/historico*', async route => {
    months.push(new URL(route.request().url()).searchParams.get('month') || '');
    await route.continue();
  });

  await page.goto(`http://127.0.0.1:${port}/relatorios`);
  await page.locator('#rel-content').waitFor({ state: 'visible' });
  await page.locator('#nw-canvas').waitFor({ state: 'visible' });

  const sizes = await page.evaluate(() => {
    const read = id => {
      const canvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById(id));
      return canvas ? {
        width: canvas.width, height: canvas.height,
        clientWidth: canvas.clientWidth, clientHeight: canvas.clientHeight,
      } : null;
    };
    return { sa: read('sa-canvas'), nw: read('nw-canvas') };
  });
  assert.ok(sizes.sa && sizes.sa.width > 0 && sizes.sa.height > 0,
    `sa-canvas 0×0 na primeira abertura: ${JSON.stringify(sizes)}`);
  assert.ok(sizes.nw && sizes.nw.width > 0 && sizes.nw.height > 0,
    `nw-canvas 0×0 na primeira abertura: ${JSON.stringify(sizes)}`);

  const visibility = await page.evaluate(() => /** @type {any} */ (window).__ctxVisibility || {});
  assert.equal(visibility['sa-canvas'], true,
    `Caixa no fechamento construído com o conteúdo oculto: ${JSON.stringify(visibility)}`);
  assert.equal(visibility['nw-canvas'], true,
    `Patrimônio construído com o conteúdo oculto: ${JSON.stringify(visibility)}`);

  // Ago/26 é o mês em andamento; a página só mostra meses fechados, então o
  // pedido tem de sair já com Jul/26. O aquecimento de cache pede o mês atual e
  // o anterior, e os dois caem na mesma URL.
  assert.equal(months[0], '2026-07', 'primeira abertura pede o último mês fechado');
  await page.waitForTimeout(1800);
  assert.ok(months.length > 0);
  assert.ok(months.every(month => month === '2026-07'), JSON.stringify(months));
  assert.deepEqual(browserErrors, []);
});
