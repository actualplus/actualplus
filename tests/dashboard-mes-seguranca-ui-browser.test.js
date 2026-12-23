'use strict';
require('./_setup');

// UI do Dashboard com dados sintéticos coerentes no começo, meio e fim do mês
// (360, 390, 412, 440 e 1440): sem overflow, escala monetária e tooltips
// preservados, falha inicial da Segurança com recuperação e foco por teclado.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const F = require('./_dashboard-aprovado-fixtures.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');

const MES = '2026-07';
const OUT = path.join(__dirname, '..', 'qa', 'dashboard-mes-seguranca');
const VIEWPORTS = [
  { width: 360, height: 844 },
  { width: 390, height: 844 },
  { width: 412, height: 844 },
  { width: 440, height: 844 },
  { width: 1440, height: 900 },
];
const CENARIOS = [
  { nome: 'inicio', dia: 1, groups: 0, txns: 0, events: 'none' },
  { nome: 'meio', dia: 15, groups: 3, txns: 3, events: 'some' },
  { nome: 'fim', dia: 29, groups: 11, txns: 30, events: 'many' },
];

function iso(dia) {
  return `${MES}-${String(dia).padStart(2, '0')}`;
}

/** @param {import('node:test').TestContext} t */
async function abrir(t, { width, height, cenario, falharSeguranca = false, capturar = false }) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, timezoneId: 'America/Sao_Paulo' });
  const errors = /** @type {string[]} */ ([]);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const hoje = iso(cenario.dia);
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true, currentMonth: MES,
  }));
  payload.currentMonth = MES;
  payload.today = hoje;
  payload.overdueSchedules = cenario.dia > 1
    ? [{ id: 'atrasado', name: 'Conta atrasada', date: iso(cenario.dia - 1), amount: -12000, daysLate: 1 }]
    : [];
  payload.todaySchedules = [];
  payload.upcoming = cenario.dia < 31
    ? [{ id: 'prox', name: 'Agendamento do mês', date: iso(Math.min(31, cenario.dia + 2)), amount: -9000 }]
    : [];
  payload.salary = { id: 'salario', date: iso(Math.min(31, cenario.dia + 1)) };
  await page.route('**/api/dashboard?*', route => route.fulfill({ json: payload }));
  await page.route('**/api/mes?*', route => {
    const timeline = F.buildTimeline({ month: MES, days: 31, today: cenario.dia,
      events: cenario.events, hybrid: true });
    const expenseFlow = F.buildExpenseFlow(cenario.groups, { refund: cenario.groups === 11 });
    route.fulfill({ json: { ok: true, currentMonth: MES, timeline, expenseFlow } });
  });
  await page.route('**/api/transacoes?*', route => route.fulfill({
    json: { ok: true, currentMonth: MES, today: hoje,
      transactions: F.buildTransactions(MES, cenario.txns, { todayOnly: hoje }) },
  }));
  let segurancaLeituras = 0;
  await page.route('**/api/seguranca', route => {
    segurancaLeituras++;
    if (falharSeguranca && segurancaLeituras === 1) {
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false}' });
    }
    return route.fulfill({ json: { ok: true, currentMonth: MES, reserve: fixtures.horizonte.reserve,
      oneMonthAhead: { ...fixtures.horizonte.oneMonthAhead, currentMonth: MES, currentMonthLabel: undefined } } });
  });
  await page.clock.setFixedTime(`${hoje}T12:00:00`);
  await page.goto(`http://127.0.0.1:${port}/dashboard`, { waitUntil: 'domcontentloaded' });
  await page.locator('#dash-content').waitFor({ state: 'visible' });
  await page.locator('#dash-mes-timeline canvas').waitFor({ state: 'attached' });
  if (capturar) {
    fs.mkdirSync(OUT, { recursive: true });
    await page.screenshot({ path: path.join(OUT, `dashboard-${cenario.nome}-${width}.jpg`),
      type: 'jpeg', quality: 72, fullPage: true });
  }
  return { page, errors };
}

for (const cenario of CENARIOS) {
  test(`UI Segurança: ${cenario.nome} do mês em 360–1440 sem overflow, escala e tooltips`, async t => {
    for (const { width, height } of VIEWPORTS) {
      const capturar = cenario.nome === 'meio' && (width === 390 || width === 1440);
      const { page, errors } = await abrir(t, { width, height, cenario, capturar });
      const mobile = width < 760;
      if (mobile) {
        const tab = page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]');
        await tab.click();
        await page.locator('#dash-mes-resumo .dash-sum-safety').waitFor({ state: 'visible' });
      } else {
        await page.locator('#dash-horizonte .dash-safety-card').waitFor({ state: 'visible' });
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, `${cenario.nome} ${width}px: overflow horizontal ${overflow}px`);
      const card = mobile ? page.locator('#dash-mes-resumo .dash-sum-safety') : page.locator('#dash-horizonte .dash-safety-card');
      const texto = semNbsp(await card.innerText());
      assert.match(texto, /Reserva/);
      assert.match(texto, /Mês à frente/);
      assert.match(texto, /R\$/);
      // Tooltips existentes preservados (info das métricas e valores).
      const tips = await card.locator('[data-tooltip]').evaluateAll(els =>
        els.map(el => el.getAttribute('data-tooltip') || ''));
      assert.ok(tips.some(tip => /guardado para imprevistos/i.test(semNbsp(tip))), `${width}px: tooltip da Reserva`);
      assert.ok(tips.some(tip => /dinheiro que havia no começo do mês/i.test(semNbsp(tip))), `${width}px: tooltip do Mês à frente`);
      if (!mobile) {
        const fontes = await page.evaluate(() => ['.destino-hd-val', '.dash-safety-value', '.dash-safety-amount']
          .map(sel => {
            const el = /** @type {Element|null} */ (document.querySelector(sel));
            if (!el) return null;
            const cs = getComputedStyle(el);
            return `${cs.fontSize}/${cs.fontWeight}`;
          }));
        assert.equal(new Set(fontes.filter(Boolean)).size, 1, `${width}px: escala dos valores do mês preservada (${fontes})`);
      }
      const txEsperadas = cenario.txns;
      const hojeRows = await page.locator('#dash-today .dash-today-row').count();
      assert.equal(hojeRows, txEsperadas, `${cenario.nome} ${width}px: lançamentos de hoje coerentes com o dia ${cenario.dia}`);
      assert.deepEqual(errors, [], `${cenario.nome} ${width}px: sem erros de console`);
      await page.close();
    }
  });
}

test('UI Segurança: falha inicial e recuperação em 390 e 1440, com teclado e capturas', async t => {
  const cenario = CENARIOS[1];
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const { page, errors } = await abrir(t, { ...viewport, cenario, falharSeguranca: true });
    const mobile = viewport.width < 760;
    if (mobile) {
      await page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]').click();
    }
    const state = mobile
      ? page.locator('#dash-mes-resumo .dash-sum-safety-state[data-safety-state="error"]')
      : page.locator('#dash-horizonte [data-safety-state="error"]');
    await state.waitFor({ state: 'visible' });
    assert.match(semNbsp(await state.innerText()), /Não foi possível carregar a Segurança\./);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    fs.mkdirSync(OUT, { recursive: true });
    await page.screenshot({ path: path.join(OUT, `seguranca-falha-${viewport.width}.jpg`),
      type: 'jpeg', quality: 72, fullPage: true });
    // Recuperação acionada pelo teclado.
    const retry = state.locator('[data-retry]');
    await retry.focus();
    await page.keyboard.press('Enter');
    const ok = mobile
      ? page.locator('#dash-mes-resumo .dash-sum-safety')
      : page.locator('#dash-horizonte .dash-safety-card');
    await ok.waitFor({ state: 'visible' });
    assert.match(semNbsp(await ok.innerText()), /R\$/);
    assert.equal(await page.locator('[data-safety-state="error"]').count(), 0);
    await page.screenshot({ path: path.join(OUT, `seguranca-recuperada-${viewport.width}.jpg`),
      type: 'jpeg', quality: 72, fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    assert.deepEqual(errors.filter(e => !/Failed to load resource/.test(e)), []);
    await page.close();
  }
});

test('UI Segurança 390: seletor Mês | Segurança acionável por teclado', async t => {
  const { page, errors } = await abrir(t, { width: 390, height: 844, cenario: CENARIOS[1] });
  await page.locator('#dash-mes-resumo .dash-sum-tab').first().waitFor({ state: 'visible' });
  // Tab até o seletor e alterna com Espaço.
  let achou = false;
  for (let i = 0; i < 80 && !achou; i++) {
    await page.keyboard.press('Tab');
    achou = await page.evaluate(() => document.activeElement?.classList.contains('dash-sum-tab') || false);
  }
  assert.equal(achou, true, 'a tabulação alcança o seletor Mês | Segurança');
  const safety = page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]');
  if (await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).dataset.sumView !== 'safety')) {
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('#dash-mes-resumo .dash-summary')?.getAttribute('data-sum-view') === 'safety');
  assert.equal(await safety.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('dash-sum-tab') || false), true,
    'o foco permanece no seletor');
  assert.deepEqual(errors, []);
});
