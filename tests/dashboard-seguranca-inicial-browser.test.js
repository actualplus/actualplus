'use strict';
require('./_setup');

// Primeiro fetch de Segurança: carregamento visível, falha recuperável no
// desktop e no celular, retry que falha sem deixar o botão inerte e seletor
// Mês | Segurança preservado (foco e seleção) quando o painel atualiza.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');

const MES = '2026-07';
const HOJE = '2026-07-11';

function sucesso() {
  return { ok: true, currentMonth: MES, reserve: fixtures.horizonte.reserve,
    oneMonthAhead: { ...fixtures.horizonte.oneMonthAhead, currentMonth: MES, currentMonthLabel: undefined } };
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{width:number,height:number}} viewport
 * @param {(call:number) => 'hold'|'abort'|{json:any}|{status:number,contentType:string,body:string}} responder
 */
async function abrir(t, viewport, responder) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, timezoneId: 'America/Sao_Paulo' });
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: true, currentMonth: MES,
  }));
  payload.today = HOJE;
  await page.route('**/api/dashboard?*', route => route.fulfill({ json: payload }));
  await page.route('**/api/mes?*', route => route.fulfill({
    json: { ok: true, currentMonth: MES, ...fixtures.relatorios },
  }));
  await page.route('**/api/transacoes?*', route => route.fulfill({
    json: { ok: true, currentMonth: MES, today: HOJE, transactions: [] },
  }));
  const calls = { n: 0, seguras: [] };
  await page.route('**/api/seguranca', async route => {
    const call = ++calls.n;
    const out = responder(call);
    if (out === 'hold') { calls.seguras.push(route); return; }
    if (out === 'abort') { await route.abort('failed'); return; }
    await route.fulfill(out);
  });
  await page.clock.setFixedTime(`${HOJE}T12:00:00`);
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-content').waitFor({ state: 'visible' });
  return { page, calls };
}

for (const viewport of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'celular', width: 390, height: 844 },
]) {
  test(`Segurança: carregamento no primeiro fetch, falha recuperável e retry (${viewport.name})`, async t => {
    /** @type {'hold'|'abort'|'500'|'ok'} */ let fase = 'hold';
    const { page, calls } = await abrir(t, viewport, () => {
      if (fase === 'hold') return 'hold';
      if (fase === 'abort') return 'abort';
      if (fase === '500') return { status: 500, contentType: 'application/json', body: '{"ok":false}' };
      return { json: sucesso() };
    });
    const mobile = viewport.width < 760;
    const stateLoading = mobile
      ? page.locator('#dash-mes-resumo .dash-sum-safety-state[data-safety-state="loading"]')
      : page.locator('#dash-horizonte [data-safety-state="loading"]');
    if (mobile) {
      // O seletor aparece já no carregamento para a aba Segurança mostrar o estado.
      await page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]').click();
    }
    await stateLoading.waitFor({ state: 'visible' });
    assert.match(await stateLoading.innerText(), /Carregando Segurança/);
    assert.equal(await page.locator('#dash-horizonte [data-safety-state="loading"]').isVisible(), !mobile);

    fase = 'abort';
    await calls.seguras[0].abort('failed');
    const stateError = mobile
      ? page.locator('#dash-mes-resumo .dash-sum-safety-state[data-safety-state="error"]')
      : page.locator('#dash-horizonte [data-safety-state="error"]');
    await stateError.waitFor({ state: 'visible' });
    assert.match(semNbsp(await stateError.innerText()), /Não foi possível carregar a Segurança\./);
    let retry = stateError.locator('[data-retry]');
    await retry.waitFor({ state: 'visible' });
    assert.match(semNbsp(await retry.innerText()), /Tentar novamente/);

    // Retry que falha por rede e por HTTP 500 remonta o botão funcional.
    const primeiro = await retry.elementHandle();
    await retry.click();
    await page.waitForFunction(el => el && !el.isConnected, primeiro);
    await retry.waitFor({ state: 'visible' });
    assert.match(semNbsp(await stateError.innerText()), /Não foi possível carregar a Segurança\./);
    fase = '500';
    const segundo = await retry.elementHandle();
    await retry.click();
    await page.waitForFunction(el => el && !el.isConnected, segundo);
    await retry.waitFor({ state: 'visible' });
    assert.match(semNbsp(await stateError.innerText()), /Não foi possível carregar a Segurança\./);
    assert.ok(calls.n >= 3, `leituras: ${calls.n}`);

    fase = 'ok';
    await retry.click();
    const data = mobile ? page.locator('#dash-mes-resumo .dash-sum-safety') : page.locator('#dash-horizonte .dash-safety-card');
    await data.waitFor({ state: 'visible' });
    assert.match(semNbsp(await data.innerText()), /R\$/);
    assert.equal(await page.locator('[data-safety-state="error"]').count(), 0);
    assert.equal(await data.locator('[data-retry]').count(), 0);
    assert.ok(calls.n >= 4, `leituras: ${calls.n}`);
    assert.deepEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  });
}

test('Segurança no celular: foco e aba escolhida sobrevivem à chegada da resposta', async t => {
  const { page, calls } = await abrir(t, { width: 390, height: 844 }, (call) => {
    if (call === 1) return 'hold';
    return { json: sucesso() };
  });
  const tab = page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]');
  await tab.waitFor({ state: 'visible' });
  await tab.click();
  await tab.focus();
  const antes = await tab.elementHandle();
  assert.equal(await tab.getAttribute('aria-pressed'), 'true');
  await calls.seguras[0].fulfill({ json: sucesso() });
  await page.locator('#dash-mes-resumo .dash-sum-safety').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-tab').count(), 2, 'os botões não são recriados');
  assert.equal(await page.evaluate(el => el === document.activeElement && el.isConnected, antes), true,
    'o foco permanece no botão Segurança');
  const depois = page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]');
  assert.equal(await depois.getAttribute('aria-pressed'), 'true', 'a aba escolhida continua selecionada');
  assert.equal(await page.locator('#dash-mes-resumo .dash-summary').getAttribute('data-sum-view'), 'safety');
});

test('primeiro download: Dashboard aguarda, atualiza sozinho e exibe falha real de leitura', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  let preparing = true;
  const budgetCalls = [];
  await page.route('**/api/dashboard/preparacao', route => route.fulfill({ json: { ok: true, preparing } }));
  await page.route('**/api/dashboard?*', route => {
    budgetCalls.push(route.request().url());
    return route.fulfill({ status: 500, json: { ok: false, code: 'dataFailed' } });
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  await page.goto(`http://127.0.0.1:${port}/dashboard`);
  await page.locator('#dash-preparing').waitFor();
  assert.equal(await page.locator('#dash-error').isHidden(), true);
  assert.equal(budgetCalls.length, 0);
  preparing = false;
  await page.locator('#dash-error').waitFor();
  assert.equal(await page.locator('#dash-preparing').isHidden(), true);
  assert.ok(budgetCalls.length);
});
