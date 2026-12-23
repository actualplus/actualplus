'use strict';
require('./_setup');

// Virada de mês com o navegador e o servidor em meses diferentes, nos dois
// sentidos: o Dashboard segue a referência do servidor na entrada, no regime
// dos gráficos, em Segurança, em Últimas transações e no aquecimento de cache,
// sem perder a navegação explícita para passado/futuro.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { nextMonth } = require('../lib/format-shared.js');

/**
 * Servidor sintético com mês corrente diferente do relógio do navegador.
 * @param {import('node:test').TestContext} t
 * @param {{serverMonth: string, serverToday: string, browserNow: string, search?: string}} o
 */
async function abrirCenario(t, o) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Sao_Paulo' });
  /** @type {Array<{kind: string, url: string}>} */
  const requests = [];
  page.on('request', r => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/')) requests.push({ kind: url.pathname, url: r.url() });
  });
  await page.route('**/api/dashboard?*', route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    if (month > o.serverMonth) {
      return route.fulfill({ json: { ok: true, regime: 'future', currentMonth: o.serverMonth,
        today: o.serverToday, scheduled: { income: 0, expense: 0, technical: 0, net: 0 }, upcoming: [] } });
    }
    const current = month === o.serverMonth;
    const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
      isCurrentMonth: current, currentMonth: o.serverMonth,
    }));
    payload.currentMonth = o.serverMonth;
    payload.today = o.serverToday;
    payload.spending.month = month;
    if (!current) {
      payload.upcoming = []; payload.todaySchedules = []; payload.overdueSchedules = [];
      payload.salary = null; payload.dailyBudget = null;
    }
    return route.fulfill({ json: payload });
  });
  await page.route('**/api/mes?*', route => route.fulfill({
    json: { ok: true, currentMonth: o.serverMonth, ...fixtures.relatorios },
  }));
  await page.route('**/api/transacoes?*', route => route.fulfill({
    json: { ok: true, currentMonth: o.serverMonth, today: o.serverToday,
      transactions: [{ id: 'srv-today', date: o.serverToday, description: 'Do dia do servidor',
        amount: -1234, currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' }] },
  }));
  await page.route('**/api/seguranca', route => route.fulfill({
    json: { ok: true, currentMonth: o.serverMonth, reserve: fixtures.horizonte.reserve,
      oneMonthAhead: { ...fixtures.horizonte.oneMonthAhead, currentMonth: o.serverMonth, currentMonthLabel: undefined } },
  }));
  await page.route('**/api/month-range', route => route.fulfill({
    json: { ok: true, min: '2026-01', max: o.serverMonth,
      maxByPage: { transacoes: nextMonth(o.serverMonth), dashboard: nextMonth(o.serverMonth), plano: o.serverMonth } },
  }));
  await page.clock.setFixedTime(o.browserNow);
  await page.goto(`http://127.0.0.1:${port}/dashboard${o.search || ''}`);
  return { page, requests };
}

for (const scenario of [
  { name: 'navegador em julho, servidor em agosto', browserNow: '2026-07-15T12:00:00', serverMonth: '2026-08', serverToday: '2026-08-03', monthRe: /agosto/i, prevRe: /julho/i },
  { name: 'navegador em agosto, servidor em julho', browserNow: '2026-08-03T12:00:00', serverMonth: '2026-07', serverToday: '2026-07-31', monthRe: /julho/i, prevRe: /junho/i },
]) {
  test(`virada de mês: ${scenario.name}`, async t => {
    const { page, requests } = await abrirCenario(t, scenario);
    await page.locator('#dash-content[data-scope="current"]').waitFor();
    await page.waitForFunction(re => re.test(
      document.querySelector('#dash-nav-mount .month-label')?.textContent || ''), scenario.monthRe);
    await page.locator('.dash-safety-card').waitFor();
    assert.match(await page.locator('#dash-today').innerText(), /Do dia do servidor/,
      'Últimas transações usa o recorte e a data do servidor');
    assert.match(await page.locator('#dash-today h2').innerText(), /^Últimas transações/i,
      'o mês corrente é o do servidor, não o do relógio do navegador');
    await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'attached' });
    assert.ok(requests.some(r => r.kind === '/api/transacoes' && r.url.includes(`month=${scenario.serverMonth}&recent=1`)),
      'o recorte recente é pedido para o mês ativo do servidor');
    assert.ok(requests.some(r => r.kind === '/api/mes' && r.url.includes(`month=${scenario.serverMonth}`)),
      'os gráficos carregam o mês ativo do servidor');
    assert.ok(requests.some(r => r.kind === '/api/seguranca'), 'o recorte de Segurança é buscado no mês ativo');

    // Deixa o aquecimento inicial terminar antes de medir a navegação.
    await page.waitForTimeout(1250);
    // Navegação explícita para passado e futuro continua sob controle do usuário
    // e não refaz o recorte de Segurança.
    const safetyBefore = requests.filter(r => r.kind === '/api/seguranca').length;
    await page.locator('#dash-btn-prev').click();
    await page.locator('#dash-content[data-scope="past"]').waitFor();
    await page.waitForFunction(re => re.test(
      document.querySelector('#dash-nav-mount .month-label')?.textContent || ''), scenario.prevRe);
    assert.equal(await page.locator('#dash-horizonte').isVisible(), false, 'mês passado oculta Segurança');
    assert.match(await page.locator('#dash-today h2').innerText(), /^Lançamentos de/i);
    await page.locator('#dash-btn-next').click();
    await page.locator('#dash-content[data-scope="current"]').waitFor();
    await page.locator('#dash-btn-next').click();
    await page.locator('#dash-content[data-scope="future"]').waitFor();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#dash-horizonte').isVisible(), false, 'mês futuro oculta Segurança');
    assert.equal(requests.filter(r => r.kind === '/api/seguranca').length, safetyBefore,
      'navegar por passado/futuro não rebusca o recorte');
    assert.deepEqual(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  });
}

test('virada de mês: abrir direto num mês passado explícito não busca Segurança nem aquece o recorte', async t => {
  const { page, requests } = await abrirCenario(t, {
    browserNow: '2026-07-15T12:00:00', serverMonth: '2026-08', serverToday: '2026-08-03',
    search: '?mes=2026-06',
  });
  await page.locator('#dash-content[data-scope="past"]').waitFor();
  await page.waitForFunction(() => /junho/i.test(document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.waitForTimeout(1250); // deixa o aquecimento de cache (1 s) rodar
  assert.equal(requests.filter(r => r.kind === '/api/seguranca').length, 0,
    'mês passado explícito não pede o recorte, nem no aquecimento');
  assert.equal(await page.locator('#dash-horizonte').isVisible(), false);
  assert.ok(requests.some(r => r.url.includes('/api/dashboard?month=2026-06')));
});

test('virada de mês: aquecimento de cache usa o mês em andamento do servidor', async t => {
  const { page, requests } = await abrirCenario(t, {
    browserNow: '2026-07-15T12:00:00', serverMonth: '2026-08', serverToday: '2026-08-03',
  });
  await page.locator('#dash-content[data-scope="current"]').waitFor();
  await page.locator('.dash-safety-card').waitFor();
  await page.evaluate(() => /** @type {any} */ (window).Pages.dashboard.prefetch());
  await page.waitForTimeout(100);
  const urls = requests.map(r => r.url);
  assert.ok(urls.some(u => u.includes('/api/dashboard?month=2026-08')), 'mês ativo do servidor aquecido');
  assert.ok(urls.some(u => u.includes('/api/dashboard?month=2026-07')), 'mês anterior ao ativo aquecido');
  assert.ok(urls.some(u => u.includes('/api/dashboard?month=2026-09')), 'mês seguinte dentro do teto aquecido');
});
