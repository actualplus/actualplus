'use strict';
// @ts-check
require('./_setup');

/**
 * Tela de login com o HTML, o CSS e o script reais (D7 da revisão visual de
 * 26/09/2026): o controle Mostrar/Ocultar senha preserva valor e foco, anuncia
 * ação e estado, e o envio nunca sai com o campo aberto.
 *
 * **O mobile roda em WebKit, não Chromium** (o app é usado só pelo iPhone; ver
 * CLAUDE.md). Sem o binário, o caso se declara pulado em vez de falhar.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, addAppCss } = require('./_web-harness.js');
const { ICON_SPRITE } = require('../daemon/chrome.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

const WEB = path.join(__dirname, '..', 'web');
const { localizeTemplate } = require('../lib/localized-template.js');
const { createLocaleContext } = require('../lib/i18n.js');

/** @param {import('playwright').Page} page */
async function renderLogin(page) {
  const html = localizeTemplate(fs.readFileSync(path.join(WEB, 'login.html'), 'utf8'), createLocaleContext('pt-BR'))
    .replace('<!--ICON_SPRITE-->', ICON_SPRITE)
    .replace('<!--IOS_SPLASH-->', '')
    .replace(/<link[^>]*rel="(?:stylesheet|preload|manifest|icon|apple-touch-icon)"[^>]*>/g, '')
    .replace(/<script[^>]*><\/script>/, '');
  await page.route('http://login.test/**', route => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p id="posted">ok</p>' });
    }
    return route.fulfill({ status: 200, contentType: 'text/html', body: html });
  });
  await page.goto('http://login.test/login');
  await addAppCss(page);
  await page.addStyleTag({ path: path.join(WEB, 'login.css') });
  await page.addScriptTag({ path: path.join(WEB, 'login.js') });
}

/** @param {import('playwright').Page} page */
async function assertToggle(page) {
  const field = page.locator('#password');
  const toggle = page.locator('#pw-toggle');
  assert.equal(await toggle.isVisible(), true, 'o script acende o controle');
  assert.equal(await field.getAttribute('type'), 'password', 'oculta por padrão');
  assert.equal(await toggle.getAttribute('aria-label'), 'Mostrar senha');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await field.getAttribute('autocomplete'), 'current-password');

  await field.fill('segredo 123');
  await field.focus();
  await toggle.click();
  assert.equal(await field.getAttribute('type'), 'text');
  assert.equal(await field.inputValue(), 'segredo 123', 'o valor sobrevive à troca');
  assert.equal(await toggle.getAttribute('aria-label'), 'Ocultar senha');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'password',
    'com o ponteiro, o foco fica no campo');

  // O controle cabe no campo: nem vaza da caixa nem cobre o texto digitado.
  const box = await field.boundingBox();
  const btn = await toggle.boundingBox();
  assert.ok(box && btn && btn.x >= box.x && btn.x + btn.width <= box.x + box.width + 0.5,
    `botão fora do campo: ${JSON.stringify({ box, btn })}`);

  // Enter envia, e o campo sai fechado — gerenciador de senha não vê texto aberto.
  const closedOnSubmit = page.evaluate(() => new Promise(resolve => {
    document.getElementById('login-form')?.addEventListener('submit', () => {
      queueMicrotask(() => resolve(/** @type {HTMLInputElement} */ (document.getElementById('password')).type));
    });
  }));
  await Promise.all([page.waitForURL('http://login.test/login'), field.press('Enter')]);
  assert.equal(await closedOnSubmit, 'password');
}

test('LOGIN: Mostrar/Ocultar senha no Chromium desktop', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await renderLogin(page);

  // Teclado: Tab do campo chega ao botão, Espaço alterna e o foco fica nele.
  await page.locator('#password').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'pw-toggle');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#password').getAttribute('type'), 'text');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'pw-toggle');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#password').getAttribute('type'), 'password');

  await assertToggle(page);
});

test('LOGIN: Mostrar/Ocultar senha no WebKit (iPhone 14)', async t => {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
  await renderLogin(page);
  const fontSize = await page.locator('#password').evaluate(el => getComputedStyle(el).fontSize);
  assert.equal(fontSize, '16px', 'abaixo de 16px o Safari dá zoom no foco');
  await assertToggle(page);
});
