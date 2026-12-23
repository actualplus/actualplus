// @ts-check
'use strict';
const setup = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const config = require('../config/config.js');
const { startFrontendWithSecret } = require('./_initial-secret');
const { hashPassword } = require('../daemon/session.js');
const { writeCredentials } = require('../lib/frontend-credentials.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

async function reservePort() {
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  await new Promise(resolve => server.close(() => resolve(undefined)));
  return port;
}

/** @param {import('playwright').Page} page @param {string} locale @param {string} base */
async function authenticationFlow(page, locale, base, secret) {
  const context = createLocaleContext(locale);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/login?locked=1');
  assert.equal(await page.title(), context.t('auth:login.title'));
  assert.equal(await page.locator('html').getAttribute('lang'), locale);
  assert.equal(await page.getByRole('alert').textContent(), context.t('auth:login.locked'));
  assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
  await page.goto(base + '/login');
  await page.locator('#password').fill('wrong-synthetic-password');
  await page.getByRole('button', { name: context.t('auth:login.submit'), exact: true }).click();
  await page.waitForURL('**/login?error=1');
  assert.equal(await page.getByRole('alert').textContent(), context.t('auth:login.incorrect'));
  await page.locator('#password').fill(secret);
  await page.getByRole('button', { name: context.t('auth:showPassword'), exact: true }).click();
  assert.equal(await page.locator('#password').getAttribute('type'), 'text');
  assert.equal(await page.getByRole('button', { name: context.t('auth:hidePassword'), exact: true }).count(), 1);
  await page.getByRole('button', { name: context.t('auth:login.submit'), exact: true }).click();
  await page.waitForURL('**/primeira-senha');
  assert.equal(await page.title(), context.t('auth:createPassword.title'));
  assert.equal(await page.getByRole('heading', { name: context.t('auth:createPassword.heading') }).count(), 1);
  await page.locator('#password').fill('synthetic-new-password-123');
  await page.locator('#confirm').fill('synthetic-mismatch-password');
  await page.getByRole('button', { name: context.t('auth:createPassword.submit') }).click();
  await page.waitForFunction(message => document.querySelector('[role="alert"]')?.textContent === message, context.t('auth:createPassword.mismatch'));
  assert.equal(await page.getByRole('alert').textContent(), context.t('auth:createPassword.mismatch'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
  for (const selector of ['#password', '#confirm', 'button[type=submit]']) {
    assert.ok((await page.locator(selector).boundingBox()).height >= 44);
  }
  await page.locator('#password').fill('synthetic-new-password-123');
  await page.locator('#confirm').fill('synthetic-new-password-123');
  await page.getByRole('button', { name: context.t('auth:createPassword.submit') }).click();
  await page.waitForURL('**/setup');
  assert.equal(config.frontend.mustChangePassword, false);
  assert.equal(config.localization.locale, locale);
  await page.waitForFunction(() => typeof /** @type {any} */ (window).Locale !== 'undefined'
    && typeof /** @type {any} */ (window)._updateShell === 'function');
  await page.evaluate(() => {
    /** @type {any} */ (window)._updateShell({ title: 'Actual+ — Configuração', pageTitle: 'Configuração',
      syncTag: false, navKey: 'configuracao' });
  });
  assert.equal(await page.title(), 'Actual+ — ' + context.t('navigation:pages.configuracao'), 'cached Portuguese metadata uses the current locale');
  assert.deepEqual(errors, []);
}

test('localized authentication uses real HTTP on desktop and iPhone WebKit, including password validation and save', async t => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_HOST = '127.0.0.1';
  process.env.FRONTEND_PORT = String(await reservePort());
  config.reloadParameters();
  const { stop, secret } = await startFrontendWithSecret();
  const passwordHash = await hashPassword(secret);
  try {
    for (const [name, engine, viewport] of /** @type {Array<[string, import('playwright').BrowserType, import('playwright').ViewportSize]>} */ ([
      ['desktop', chromium, DESKTOP_VIEWPORT], ['mobile', webkit, IPHONE_VIEWPORT],
    ])) {
      for (const locale of ['en', 'pt-BR']) {
        await t.test(name + '/' + locale, async subtest => {
          let browser;
          try { browser = await /** @type {import('playwright').BrowserType} */ (engine).launch(name === 'desktop' ? chromiumLaunchOptions() : { headless: true }); }
          catch (error) {
            if (name === 'mobile' && /Executable doesn't exist/.test(error.message)) { subtest.skip('WebKit unavailable'); return; }
            throw error;
          }
          try {
            writeCredentials(config.CACHE_DIR, { passwordHash, mustChangePassword: true });
            setup.writeParameters({ localization: { locale } });
            const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
              isMobile: name === 'mobile', hasTouch: name === 'mobile' });
            await authenticationFlow(await context.newPage(), locale, `http://127.0.0.1:${config.frontend.port}`, secret);
          } finally { await browser.close(); }
        });
      }
    }
  } finally { await stop(); }
});
