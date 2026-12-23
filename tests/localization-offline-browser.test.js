// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const { chromiumLaunchOptions } = require('./_web-harness');
const { createLocaleContext } = require('../lib/i18n');
const { createLocalizationOfflineServer } = require('./_localization-offline-server');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports');

async function ready(page, locale) {
  await page.waitForFunction(expected => /** @type {any} */ (window).Locale?.locale === expected, locale);
  await page.waitForFunction(() => typeof warmCache === 'function');
  assert.equal(await page.locator('html').getAttribute('lang'), locale);
  const ctx = createLocaleContext(locale);
  await page.waitForFunction(title => document.title === title, 'Actual+ — ' + ctx.t('navigation:pages.configuracao'));
  assert.equal(await page.title(), 'Actual+ — ' + ctx.t('navigation:pages.configuracao'));
  assert.equal(await page.locator('#page-content h2').textContent(), ctx.t('config:page.title'));
  assert.equal(await page.locator('a.sb-item[href="/configuracao"] .sb-label').textContent(), ctx.t('navigation:pages.configuracao'));
  assert.equal(await page.locator('#btn-privacy').getAttribute('title'), ctx.t('navigation:hideValues'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

async function offlineFlow(page, fixture, name) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(fixture.base + '/configuracao?month=2026-10#section');
  await ready(page, 'pt-BR');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    await warmCache({ force: true });
    await /** @type {any} */ (window)._put('/api/financial-fixture', { cents: 123456, ratio: 0.2, account: 'Conta <Banco> & Família' }, '"same-finances"');
    await (await caches.open('actualplus-nav')).put('/keep', new Response('synthetic push destination'));
    // Telas de autenticação não vêm do pré-cache: a última visita online fica para o offline.
    await fetch('/login');
    await fetch('/primeira-senha');
  });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.context().addCookies([{ name: 'synthetic-session', value: 'preserve', url: fixture.base }]);
  // Confirmação do servidor de fixtures, como o PUT real já coberto no setup.
  await page.evaluate(async () => {
    const confirmed = await (await fetch('/test/state', { method: 'POST', body: JSON.stringify({ locale: 'en' }) })).json();
    /** @type {any} */ (window).Locale.remember(confirmed.locale);
  });
  fixture.state.offline = true;
  await page.reload();
  await ready(page, 'en');
  assert.equal(await page.locator('html').getAttribute('data-cached-shell'), 'true');
  assert.equal(await page.locator('link[rel="manifest"]').getAttribute('href'), '/static/manifest.json?locale=en',
    'shell cacheado precisa anunciar o manifest do idioma re-renderizado');
  assert.equal(await page.evaluate(() => navigator.onLine), true, 'VPN unavailable is independent of browser connectivity');
  // Manifest dos dois idiomas no precache: sem servidor, o browser ainda lê o
  // idioma certo sem perder id/start_url/scope já instalados.
  const manifests = await page.evaluate(async () => ({
    en: await (await fetch('/static/manifest.json?locale=en')).json(),
    pt: await (await fetch('/static/manifest.json?locale=pt-BR')).json(),
  }));
  assert.equal(manifests.en.lang, 'en');
  assert.equal(manifests.pt.lang, 'pt-BR');
  assert.notEqual(manifests.en.description, manifests.pt.description);
  for (const manifest of [manifests.en, manifests.pt]) {
    assert.equal(manifest.id, '/');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
  }
  // Cache de autenticação: o shell de /login foi precacheado em pt-BR, mas o
  // espelho já está em en. Sem carregar os recursos de locale na tela de senha,
  // o formulário offline continuaria em português.
  await page.goto(fixture.base + '/login');
  await page.waitForFunction(() => /** @type {any} */ (window).Locale?.locale === 'en');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.title(), createLocaleContext('en').t('auth:login.title'));
  assert.equal(await page.locator('label[for="password"]').textContent(), createLocaleContext('en').t('auth:login.password'));
  assert.equal(await page.locator('link[rel="manifest"]').getAttribute('href'), '/static/manifest.json?locale=en');
  assert.equal(await page.locator('#pw-toggle').getAttribute('aria-label'), createLocaleContext('en').t('auth:showPassword'));
  await page.goto(fixture.base + '/primeira-senha');
  await page.waitForFunction(() => /** @type {any} */ (window).Locale?.locale === 'en');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.title(), createLocaleContext('en').t('auth:createPassword.title'));
  assert.equal(await page.locator('main.card h1').textContent(), createLocaleContext('en').t('auth:createPassword.heading'));
  assert.equal(await page.locator('link[rel="manifest"]').getAttribute('href'), '/static/manifest.json?locale=en');
  await page.goto(fixture.base + '/configuracao?month=2026-10#section');
  await ready(page, 'en');
  const financial = await page.evaluate(async () => (await /** @type {any} */ (window)._get('/api/financial-fixture')));
  assert.deepEqual(financial.data, { cents: 123456, ratio: 0.2, account: 'Conta <Banco> & Família' });
  assert.equal(financial.etag, '"same-finances"');
  assert.equal(await page.evaluate(async () => (await (await caches.open('actualplus-nav')).match('/keep')).text()), 'synthetic push destination');
  assert.equal((await page.context().cookies()).find(cookie => cookie.name === 'synthetic-session').value, 'preserve');
  await page.locator('#page-content a[href="/setup"]').click();
  await page.waitForURL('**/setup');
  assert.equal(await page.locator('#page-content h1').textContent(), createLocaleContext('en').t('navigation:pages.setup'));
  await page.locator('#page-content a[href="/configuracao"]').click();
  await ready(page, 'en');
  const neutralSetup = await page.evaluate(async () => (await /** @type {any} */ (window)._get('/api/page/setup')).data);
  await page.evaluate(async () => {
    await probeServer();
    await /** @type {any} */ (window)._put('/api/page/setup', { ok: true, html: '<h1>Configuração antiga</h1>', meta: { navKey: 'setup' } });
  });
  await page.waitForFunction(() => document.querySelector('#offline-banner')?.textContent.startsWith('No connection to the server'));
  assert.doesNotMatch(await page.locator('#offline-banner').textContent(), /Sem conexão|dados de/);
  await page.locator('#page-content a[href="/setup"]').click();
  const avisoOffline = page.locator('#page-offline-retry');
  await avisoOffline.waitFor({ state: 'visible' });
  assert.match(await avisoOffline.textContent(),
    new RegExp(createLocaleContext('en').t('common:offline.navigation', { page: createLocaleContext('en').t('navigation:pages.setup') })
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(await page.locator('#page-content').textContent(), /Configuração antiga/);
  await page.evaluate(async data => {
    await /** @type {any} */ (window)._put('/api/page/setup', data);
    await /** @type {any} */ (window)._navigate('configuracao', '/configuracao', true);
  }, neutralSetup);
  await ready(page, 'en');
  assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
  await page.screenshot({ path: '/tmp/actualplus-i18n-offline-' + name + '.png' });
  if (name === 'desktop') {
    await page.locator('#btn-sidebar-toggle').dispatchEvent('click');
    assert.equal(await page.locator('#btn-sidebar-toggle').getAttribute('title'), createLocaleContext('en').t('navigation:expandSidebar'));
  }
  await page.locator('#btn-privacy').click();
  assert.equal(await page.locator('#btn-privacy').getAttribute('title'), createLocaleContext('en').t('navigation:showValues'));
  await page.locator('#btn-privacy').click();
  // Outra instalação/aparelho confirmou pt-BR; o espelho antigo não prevalece.
  fixture.state.locale = 'pt-BR';
  fixture.state.diagnosticsDelay = 250;
  fixture.state.offline = false;
  await page.evaluate(() => history.replaceState(history.state, '', '/configuracao?month=2026-10#section'));
  await page.reload();
  await ready(page, 'pt-BR');
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('__actualplus_fresh_shell'));
  assert.equal(await page.evaluate(() => localStorage.getItem('actualplus.locale')), 'pt-BR');
  assert.equal(new URL(page.url()).searchParams.get('month'), '2026-10');
  assert.ok(fixture.requests.some(url => url.includes('__actualplus_fresh_shell=1')));
  assert.deepEqual(errors, []);
}

test('cached shell and neutral IndexedDB partials follow confirmed preference on desktop and iPhone WebKit', async t => {
  for (const [name, engine, viewport] of /** @type {Array<[string, import('playwright').BrowserType, import('playwright').ViewportSize]>} */ ([
    ['desktop', chromium, DESKTOP_VIEWPORT], ['mobile', webkit, IPHONE_VIEWPORT],
  ])) await t.test(name, async subtest => {
    const fixture = createLocalizationOfflineServer();
    await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const base = `http://127.0.0.1:${/** @type {any} */ (fixture.server.address()).port}`;
    let browser;
    try {
      try { browser = await engine.launch(name === 'desktop' ? chromiumLaunchOptions() : { headless: true }); }
      catch (error) {
        if (name === 'mobile' && /Executable doesn't exist/.test(error.message)) { subtest.skip('WebKit unavailable'); return; }
        throw error;
      }
      const context = await browser.newContext({ viewport, locale: 'pt-BR', isMobile: name === 'mobile', hasTouch: name === 'mobile' });
      await offlineFlow(await context.newPage(), { ...fixture, base }, name);
    } finally {
      if (browser) await browser.close();
      await new Promise(resolve => fixture.server.close(resolve));
    }
  });
});
