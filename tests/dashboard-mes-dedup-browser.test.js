'use strict';
require('./_setup');

// Redesenho do /api/mes: o mesmo payload (mês + dados + prontidão do Chart.js)
// não pode chamar MesView.render duas vezes; mudança efetiva, Chart.js tardio
// e navegação rápida continuam desenhando o estado certo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const MES = '2026-07';
const HOJE = '2026-07-11';

/**
 * @param {import('node:test').TestContext} t
 * @param {{holdChart?: boolean, mesResponder?: (month: string, route: any) => any}} [opts]
 */
async function abrir(t, { holdChart = false, mesResponder } = {}) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Sao_Paulo' });
  await page.addInitScript(() => {
    let mes;
    Object.defineProperty(window, 'MesView', {
      configurable: true,
      get() { return mes; },
      set(v) {
        mes = v;
        const orig = v.render;
        v.render = function (hosts, data, opts) {
          /** @type {any} */ (window).__mesRenders = /** @type {any} */ (window).__mesRenders || [];
          /** @type {any} */ (window).__mesRenders.push({ data, opts });
          return orig.call(this, hosts, data, opts);
        };
      },
    });
  });
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true, currentMonth: MES,
  }));
  payload.today = HOJE;
  await page.route('**/api/dashboard?*', route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    route.fulfill({ json: { ...payload, isCurrentMonth: month === MES,
      ...(month === MES ? {} : { upcoming: [], todaySchedules: [], overdueSchedules: [], dailyBudget: null, salary: null }) } });
  });
  let mesBody = () => ({ ok: true, currentMonth: MES, ...fixtures.relatorios, marker: MES });
  const heldChart = [];
  if (holdChart) {
    await page.route('**/static/chart.umd.min.js*', route => { heldChart.push(route); });
  }
  await page.route('**/api/mes?*', route => {
    const month = /** @type {string} */ (new URL(route.request().url()).searchParams.get('month'));
    if (mesResponder) {
      const out = mesResponder(month, route);
      if (out === 'hold') return;
      if (out) return route.fulfill(out);
    }
    const body = month === MES ? mesBody() : { ok: true, currentMonth: MES, ...fixtures.relatorios, marker: month };
    return route.fulfill({ json: body });
  });
  await page.route('**/api/transacoes?*', route => route.fulfill({
    json: { ok: true, currentMonth: MES, today: HOJE, transactions: [] },
  }));
  await page.route('**/api/seguranca', route => route.fulfill({
    json: { ok: true, currentMonth: MES, reserve: fixtures.horizonte.reserve, oneMonthAhead: fixtures.horizonte.oneMonthAhead },
  }));
  await page.clock.setFixedTime(`${HOJE}T12:00:00`);
  await page.goto(`http://127.0.0.1:${port}/dashboard`, { waitUntil: 'domcontentloaded' });
  return { page, heldChart, setMesBody: fn => { mesBody = fn; } };
}

const renders = page => page.evaluate(() => /** @type {any} */ (window).__mesRenders || []);

test('mesmo payload de /api/mes não redesenha duas vezes com os gráficos prontos', async t => {
  const { page } = await abrir(t);
  await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'attached' });
  await page.waitForTimeout(100);
  assert.equal((await renders(page)).length, 1, 'primeiro desenho único');
  await page.evaluate(() => /** @type {any} */ (window).refreshVisiblePage());
  await page.waitForTimeout(150);
  const depois = await renders(page);
  assert.equal(depois.length, 2, `refresh com o mesmo payload redesenha uma vez só (${depois.length})`);
});

test('revalidação de /api/mes com mudança efetiva redesenha o payload novo', async t => {
  const { page, setMesBody } = await abrir(t);
  await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'attached' });
  await page.waitForTimeout(100);
  const v1 = fixtures.relatorios.expenseFlow.totals.income;
  setMesBody(() => ({ ok: true, currentMonth: MES, ...fixtures.relatorios, marker: 'v2',
    expenseFlow: { ...fixtures.relatorios.expenseFlow, totals: { ...fixtures.relatorios.expenseFlow.totals, income: v1 + 1000 } } }));
  await page.evaluate(() => /** @type {any} */ (window).refreshVisiblePage());
  await page.waitForFunction(() => {
    const list = /** @type {any} */ (window).__mesRenders || [];
    return list.some(item => item.data.marker === 'v2');
  });
  const list = await renders(page);
  const ultimo = list.at(-1);
  assert.equal(ultimo.data.marker, 'v2');
  assert.equal(ultimo.data.expenseFlow.totals.income, v1 + 1000);
  assert.ok(await page.locator('#dash-mes-destino .dash-dest-card').isVisible());
});

test('Chart.js tardio: revela sem gráfico e desenha uma vez quando a biblioteca chega', async t => {
  const control = { segurar: true };
  const { page, heldChart } = await abrir(t, { holdChart: true });
  await page.locator('#dash-content').waitFor({ state: 'visible' });
  assert.equal((await renders(page)).length, 0, 'sem Chart.js ainda não desenhou');
  assert.equal(await page.locator('#dash-mes-timeline').isHidden(), true);
  await heldChart[0].fulfill({
    path: require.resolve('../vendor/chart.umd.min.js'), contentType: 'text/javascript',
  });
  await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'visible' });
  await page.waitForFunction(() => (/** @type {any} */ (window).__mesRenders || []).length === 1);
  const list = await renders(page);
  assert.equal(list.length, 1, 'um único desenho após a chegada do Chart.js');
  assert.equal(await page.evaluate(() => typeof /** @type {any} */ (window).Chart), 'function');
  void control;
});

test('navegação rápida: resposta atrasada de outro mês não sobrescreve o mês atual', async t => {
  /** @type {any} */ let heldJune = null;
  const { page } = await abrir(t, {
    mesResponder: (month, route) => {
      if (month === '2026-06') { heldJune = route; return 'hold'; }
      return null;
    },
  });
  await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'attached' });
  await page.locator('#dash-btn-prev').click();
  await page.waitForFunction(() => /junho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.waitForFunction(() => true);
  while (!heldJune) await page.waitForTimeout(20);
  await page.locator('#dash-btn-next').click();
  await page.waitForFunction(() => /julho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'attached' });
  await heldJune.fulfill({ json: { ok: true, currentMonth: MES, ...fixtures.relatorios, marker: '2026-06' } });
  await page.waitForTimeout(150);
  const list = await renders(page);
  assert.ok(list.length >= 1);
  assert.equal(list.at(-1).data.marker, MES, 'o desenho final é do mês atual, não do atrasado');
  assert.equal(await page.locator('#dash-mes-timeline').isVisible(), true);
});
