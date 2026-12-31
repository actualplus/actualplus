// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness');
const { createMesLocalizationServer } = require('./_mes-localization-server');

// Data fixa em um mês de 5 semanas: o calendário oculto divide a célula com o
// Fluxo, e um mês de 6 semanas eleva a linha além da altura aprovada.
const HOJE = new Date(2026, 11, 30, 12);
const HOJE_ISO = '2026-12-30';

test('Destino: a fatia navega para as Transações; resize, zero e reembolso preservam o ciclo do gráfico', async () => {
  const fixture = createMesLocalizationServer({ now: HOJE_ISO });
  fixture.state.locale = 'pt-BR';
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await chromium.launch(chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    await page.clock.setFixedTime(HOJE);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port + '/dashboard');
    const card = page.locator('#dash-mes-destino');
    await card.locator('.destino-canvas').waitFor();
    await page.evaluate(() => /** @type {any} */ (window).Chart.getChart(document.querySelector('.destino-canvas')).stop());
    // Use the actual rendered arc as the hit target, not the legend's handler.
    const point = await page.evaluate(() => {
      const chart = /** @type {any} */ (window).Chart.getChart(document.querySelector('.destino-canvas'));
      chart.update('none');
      // A fatia do grupo real (as "Despesas descontadas no holerite" não têm categoria do Actual).
      const idx = Math.max(0, chart.data.labels.findIndex(label => label !== 'Despesas descontadas no holerite'));
      const arc = chart.getDatasetMeta(0).data[idx];
      const angle = (arc.startAngle + arc.endAngle) / 2;
      const radius = (arc.innerRadius + arc.outerRadius) / 2;
      const box = chart.canvas.getBoundingClientRect();
      return { x: box.left + arc.x + Math.cos(angle) * radius, y: box.top + arc.y + Math.sin(angle) * radius };
    });
    // A fatia leva às Transações, como a linha da legenda; o cartão não ganha drill.
    await page.route(/\/transacoes(\?|$)/, route => (route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: '<title>t</title>' }) : route.fallback()));
    const target = await page.evaluate(() => {
      const chart = /** @type {any} */ (window).Chart.getChart(document.querySelector('.destino-canvas'));
      const idx = Math.max(0, chart.data.labels.findIndex(label => label !== 'Despesas descontadas no holerite'));
      return document.querySelectorAll('.destino-leg')[idx].getAttribute('href');
    });
    assert.match(target, /^\/transacoes/);
    await Promise.all([page.waitForURL(/\/transacoes/), page.mouse.click(point.x, point.y)]);
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, target);
    await page.goBack();
    await card.locator('.destino-canvas').waitFor();
    assert.equal(await card.locator('#destino-drill, .destino-expand, .destino-more, details').count(), 0);
    const count = await page.evaluate(() => Object.keys(/** @type {any} */ (window).Chart.instances).length);
    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => Object.keys(/** @type {any} */ (window).Chart.instances).length), count);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await card.locator('.destino-leg-lbl').first().isVisible(), true);
    }
    for (const amount of [0, -100]) {
      await page.evaluate(value => {
        const flow = { income: [{ value: 0 }], spending: [{ group: 'Ajuste', value }], category: [],
          buckets: {}, totals: { income: 0, expense: value } };
        /** @type {any} */ (window).MesView.render({ destino: document.querySelector('#dash-mes-destino') }, { expenseFlow: flow });
      }, amount);
      // Sem despesa positiva não há rosca: o cartão diz isso e o reembolso fica na nota.
      assert.equal(await card.locator('.destino-canvas').count(), 0);
      assert.match(await card.locator('.dash-dest-pane--groups .destino-none').textContent(), /Sem despesas/);
      if (amount < 0) assert.match(await card.textContent(), /Ajuste/);
    }
    await page.evaluate(() => /** @type {any} */ (window).MesView.render({ destino: document.querySelector('#dash-mes-destino') }, {}));
    assert.equal(await card.locator('.destino-canvas').count(), 0);
    assert.equal(await card.locator('.destino-canvas').count(), 0);
    await page.evaluate(() => /** @type {any} */ (window).MesView.destroy());
    assert.equal(await page.evaluate(() => Object.keys(/** @type {any} */ (window).Chart.instances).length), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => fixture.server.close(() => resolve(undefined)));
  }
});

async function arcPoint(page, index = 0) {
  await page.locator('.destino-canvas').scrollIntoViewIfNeeded();
  return page.evaluate(i => {
    const chart = /** @type {any} */ (window).Chart.getChart(document.querySelector('.destino-canvas'));
    chart.update('none');
    const arc = chart.getDatasetMeta(0).data[i];
    const angle = (arc.startAngle + arc.endAngle) / 2;
    const radius = (arc.innerRadius + arc.outerRadius) / 2;
    const box = chart.canvas.getBoundingClientRect();
    return { x: box.left + arc.x + Math.cos(angle) * radius, y: box.top + arc.y + Math.sin(angle) * radius };
  }, index);
}

/** Redesenha o Destino (a rosca antiga é destruída e a legenda nova a substitui). */
function rerender(page) {
  return page.evaluate(() => {
    const flow = { income: [{ value: 1000 }], spending: [{ group: 'A', value: 600 }, { group: 'B', value: 400 }],
      category: [{ group: 'A', category: 'a1', value: 600 }, { group: 'B', category: 'b1', value: 400 }],
      buckets: {}, totals: { income: 1000, expense: 1000 } };
    /** @type {any} */ (window).MesView.render({ destino: document.querySelector('#dash-mes-destino') }, { expenseFlow: flow });
  });
}

async function expectHighlight(page, index) {
  await page.waitForFunction(expected => {
    const chart = /** @type {any} */ (window).Chart.getChart(document.querySelector('.destino-canvas'));
    const active = chart.getActiveElements().map(item => item.index);
    const rows = Array.from(document.querySelectorAll('.destino-leg.is-highlighted')).map(row => Number(row.getAttribute('data-idx')));
    return JSON.stringify(active) === JSON.stringify(expected) && JSON.stringify(rows) === JSON.stringify(expected)
      && (expected.length > 0 || chart.tooltip.getActiveElements().length === 0);
  }, index < 0 ? [] : [index]);
}

test('Destino: hover bidirecional, foco, saída e cleanup sincronizam fatia e legenda', async () => {
  const fixture = createMesLocalizationServer({ now: HOJE_ISO });
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await chromium.launch(chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await page.clock.setFixedTime(HOJE);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port;
    await page.goto(base + '/dashboard');
    const row = page.locator('.destino-leg').first();
    await row.waitFor();
    for (const round of [1, 2]) {
      if (round === 2) await rerender(page);
      await expectHighlight(page, -1);
      const point = await arcPoint(page);
      await page.mouse.move(point.x, point.y);
      await expectHighlight(page, 0);
      // Transição direta fatia -> outra linha: o mouseout do canvas não pode
      // apagar o realce que o pointerenter da legenda acabou de aplicar.
      await page.locator('.destino-leg').nth(1).hover();
      await expectHighlight(page, 1);
      await page.mouse.move(0, 0);
      await expectHighlight(page, -1);
      await row.hover();
      await expectHighlight(page, 0);
      await page.mouse.move(0, 0);
      await expectHighlight(page, -1);
      await row.focus();
      await expectHighlight(page, 0);
      await page.keyboard.press('Tab');
      await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
      await expectHighlight(page, -1);
    }
    await row.hover();
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.oldDestination = { chart: w.Chart.getChart(document.querySelector('.destino-canvas')), row: document.querySelector('.destino-leg') };
    });
    await rerender(page);
    // O ponteiro ainda estava sobre a primeira linha; sair dela prova que o
    // redesenho não deixou realce preso (hover sob o ponteiro é estado vivo).
    await page.mouse.move(0, 0);
    await expectHighlight(page, -1);
    assert.equal(await page.evaluate(() => {
      const old = /** @type {any} */ (window).oldDestination;
      old.row.dispatchEvent(new Event('pointerenter'));
      return old.chart.canvas === null && old.chart.getActiveElements().length === 0 && !old.row.classList.contains('is-highlighted');
    }), true);
    await row.focus();
    await page.evaluate(() => /** @type {any} */ (window).MesView.destroy());
    assert.equal(await page.locator('.destino-leg.is-highlighted').count(), 0);
    assert.deepEqual(errors, []);
    // Toque na legenda navega; o foco criado pelo toque não fixa realce
    // (o realce por foco é só para teclado).
    const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 },
      hasTouch: true, isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await touchContext.clock.setFixedTime(HOJE);
    const touchPage = await touchContext.newPage();
    const touchErrors = [];
    touchPage.on('pageerror', error => touchErrors.push(error.message));
    await touchPage.route(/\/transacoes(\?|$)/, route => (route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: '<title>t</title>' }) : route.fallback()));
    await touchPage.goto(base + '/dashboard');
    const touchRow = touchPage.locator('.destino-leg').first();
    await touchRow.waitFor();
    await Promise.all([touchPage.waitForURL(/\/transacoes/), touchRow.tap()]);
    assert.deepEqual(touchErrors, []);
    await touchContext.close();
  } finally {
    await browser.close();
    await new Promise(resolve => fixture.server.close(() => resolve(undefined)));
  }
});

test('Destino: a linha Despesas/Fluxo mantém ~405px com 1, 4 e 10 grupos, antes e depois de interagir', async () => {
  const fixture = createMesLocalizationServer({ now: HOJE_ISO });
  fixture.state.locale = 'pt-BR';
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await chromium.launch(chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await page.clock.setFixedTime(HOJE);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port + '/dashboard');
    await page.locator('.destino-canvas').waitFor();
    const heights = () => page.evaluate(() => ({
      destino: Math.round(document.getElementById('dash-mes-destino').getBoundingClientRect().height),
      fluxo: Math.round(document.getElementById('dash-mes-timeline').getBoundingClientRect().height),
    }));
    for (const count of [1, 4, 10]) {
      await page.evaluate(n => {
        const spending = Array.from({ length: n }, (_, i) => ({ group: 'Grupo ' + (i + 1), groupId: 'g' + (i + 1), value: (n + 2 - i) * 100000 }));
        const flow = { income: [{ value: 9000000 }], spending, category: [], buckets: {},
          totals: { income: 9000000, expense: spending.reduce((sum, row) => sum + row.value, 0) } };
        /** @type {any} */ (window).MesView._renderers.renderDestino(flow);
      }, count);
      assert.equal(await page.locator('.destino-expand, .destino-more, #destino-drill, #dash-mes-destino details').count(), 0,
        'sem expansor, drill nem <details>');
      assert.ok(await page.locator('.destino-leg').count() <= 6, 'no máximo 5 grupos + Outros');
      const before = await heights();
      assert.ok(Math.abs(before.destino - 405) <= 2 && before.destino === before.fluxo, JSON.stringify(before));
      const legs = page.locator('.destino-leg');
      for (let i = 0; i < await legs.count(); i++) { await legs.nth(i).hover(); await legs.nth(i).focus(); }
      await page.mouse.move(0, 0);
      assert.deepEqual(await heights(), before);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => fixture.server.close(() => resolve(undefined)));
  }
});
