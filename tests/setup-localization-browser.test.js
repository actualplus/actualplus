'use strict';
const setup = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const { startTestServer } = require('./_http-helpers.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const config = require('../config/config.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');

test('setup por HTTP real grava idioma e espelho apenas após sucesso em en/pt-BR e desktop/iPhone', async t => {
  const { port, stop } = await startTestServer();
  const base = `http://127.0.0.1:${port}`;
  const budgetName = 'Orçamento <img src=x onerror=alert(1)> & família';
  try {
    for (const [name, engine, viewport] of /** @type {Array<[string, import('playwright').BrowserType, import('playwright').ViewportSize]>} */ ([
      ['desktop', chromium, DESKTOP_VIEWPORT], ['mobile', webkit, IPHONE_VIEWPORT],
    ])) for (const [locale, chosenLocale] of [['en', 'en'], ['pt-BR', 'pt-BR'], ['en', 'pt-BR']]) {
      await t.test(name + '/' + locale + ' → ' + chosenLocale, async subtest => {
        let browser;
        try { browser = await engine.launch(name === 'desktop' ? chromiumLaunchOptions() : { headless: true }); }
        catch (error) {
          if (name === 'mobile' && /Executable doesn't exist/.test(error.message)) { subtest.skip('WebKit unavailable'); return; }
          throw error;
        }
        try {
          fs.rmSync(setup.parametersFile(), { force: true });
          require('./_documentos').tamper('installation', JSON.stringify({ version: 1, locale: 'pt-BR', firstAccess: true }));
          config.reloadParameters();
          const context = createLocaleContext(locale);
          const browserContext = await browser.newContext({ viewport, locale: locale === 'en' ? 'en-US' : 'pt-BR',
            isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
          const page = await browserContext.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          // Só configuração/autenticação passam pelo servidor real. O
          // precache e o aquecimento das demais páginas pertencem à matriz PWA.
          await page.route('**/api/**', async route => {
            const pathname = new URL(route.request().url()).pathname;
            if (['/api/setup/config', '/api/health', '/api/diagnostics'].includes(pathname)) await route.continue();
            else await route.fulfill({ json: { ok: true } });
          });
          await page.route('**/api/setup/test-connection', async route => {
            const body = route.request().postDataJSON();
            await route.fulfill({ json: body.budgetId ? { ok: true, catalog: {
              accounts: [{ id: 'a-savings', name: 'Economias' }, { id: 'a-investment', name: 'Investimentos' }],
              categories: [{ id: 'c-savings', name: 'Economias' }, { id: 'c-investment', name: 'Investimentos' }],
              groups: [],
            } } : { ok: true, budgets: [{ id: 'synthetic-budget', name: budgetName }] } });
          });
          await page.goto(base + '/login');
          await page.locator('#password').fill('testpass');
          await page.locator('button[type=submit]').click();
          await page.waitForURL('**/setup');
          await page.locator('#setup-content').waitFor({ state: 'visible' });
          assert.equal(await page.title(), 'Actual+ — ' + context.t('navigation:pages.setup'));
          assert.equal(await page.locator('html').getAttribute('lang'), locale);
          assert.equal(await page.evaluate(() => localStorage.getItem('actualplus.locale')), null);
          const language = page.getByRole('combobox', { name: context.t('language.label'), exact: true });
          assert.equal(await language.inputValue(), locale);
          assert.equal(await language.locator('option[value="en"]').isDisabled(), false, 'English is selectable after F6');
          assert.equal(await language.locator('option[value="pt-BR"]').isDisabled(), false, 'Portuguese is selectable');
          if (chosenLocale !== locale) await language.selectOption(chosenLocale);
          assert.equal(await page.locator('html').getAttribute('lang'), locale, 'choice stays in the draft until successful save');
          assert.equal(await page.evaluate(() => localStorage.getItem('actualplus.locale')), null);
          await page.locator('#setup-f-serverUrl').fill('https://actual.example.test');
          await page.locator('#setup-f-password').fill('synthetic-budget-password');
          await page.locator('#setup-test-btn').click();
          await page.locator('#setup-f-budgetId').selectOption('synthetic-budget');
          await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-next')).disabled);
          await page.locator('#setup-next').click();
          await page.locator('[data-account-id="a-savings"] select').selectOption('reserva');
          await page.locator('[data-account-id="a-investment"] select').selectOption('investimento');
          await page.locator('#setup-f-investimento').fill('Investimentos');
          await page.locator('#setup-f-reserva').fill('Economias');
          await page.locator('#setup-next').click();
          assert.equal(await page.locator('#setup-card img').count(), 0, 'nome do orçamento é texto escapado');
          assert.match(await page.locator('#setup-card').textContent(), /<img src=x/);
          await page.route('**/api/setup/config', async route => {
            if (route.request().method() === 'PUT') await route.fulfill({ status: 500, json: { ok: false, error: 'synthetic-save-failure' } });
            else await route.continue();
          });
          await page.locator('#setup-next').click();
          const dialog = page.getByRole('alertdialog');
          assert.equal(await dialog.locator('.cfg-diff li').count(), 6, 'resumo é DOM, sem HTML cru');
          assert.equal(await dialog.locator('.cfg-diff li').last().locator('.cfg-diff-para').textContent(),
            chosenLocale === 'en' ? 'English' : 'Português (Brasil)');
          assert.match(await dialog.textContent(), /<img src=x/);
          assert.equal(await dialog.locator('img').count(), 0);
          assert.equal(await dialog.getByRole('button', { name: context.t('actions.cancel'), exact: true }).count(), 1);
          await dialog.getByRole('button', { name: context.t('actions.save'), exact: true }).click();
          await page.locator('#toast').filter({ hasText: 'synthetic-save-failure' }).waitFor({ state: 'visible' });
          assert.equal(fs.existsSync(setup.parametersFile()), false);
          assert.equal(await page.evaluate(() => localStorage.getItem('actualplus.locale')), null);
          assert.equal(await page.evaluate(() => /** @type {any} */ (window).Locale.locale), locale);
          assert.equal(config.localization.firstAccess, true);
          await page.unroute('**/api/setup/config');
          await page.locator('#setup-next').click();
          await page.getByRole('alertdialog').getByRole('button', { name: context.t('actions.save'), exact: true }).click();
          await page.locator('#setup-open-dashboard').waitFor();
          assert.deepEqual(config.localization, { locale: chosenLocale, firstAccess: false });
          assert.equal(await page.evaluate(() => localStorage.getItem('actualplus.locale')), chosenLocale);
          assert.equal(await page.locator('html').getAttribute('lang'), chosenLocale);
          const saved = JSON.parse(fs.readFileSync(setup.parametersFile(), 'utf8'));
          assert.equal(saved.localization.locale, chosenLocale);
          assert.equal(saved.actual.budgetName, budgetName);
          assert.equal(saved.categorias.reserva, 'Economias');
          assert.equal(saved.contas[0].rotulo, 'Economias');
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          assert.deepEqual(errors, []);
        } finally { await browser.close(); }
      });
    }
  } finally { await stop(); }
});
