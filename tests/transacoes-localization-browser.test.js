// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const { chromiumLaunchOptions } = require('./_web-harness');
const { createLocaleContext } = require('../lib/i18n');
const { createTransacoesLocalizationServer, description, payee } = require('./_transacoes-localization-server');
const { DESKTOP_VIEWPORT, IPHONE_VIEWPORT } = require('../tools/screenshots/viewports');

test('transactions preserve budget text and localize search, reviews and editing in both locales', async t => {
  const fixture = createTransacoesLocalizationServer();
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port;
  try {
    for (const [name, engine, viewport] of /** @type {Array<[string, import('playwright').BrowserType, import('playwright').ViewportSize]>} */ ([
      ['desktop', chromium, DESKTOP_VIEWPORT], ['mobile', webkit, IPHONE_VIEWPORT],
    ])) {
      if (name === 'mobile' && !fs.existsSync(engine.executablePath())) {
        await t.test('mobile', mobile => mobile.skip('WebKit não instalado — aceite mobile requer o binário.')); continue;
      }
      const browser = await engine.launch(name === 'desktop' ? chromiumLaunchOptions() : { headless: true });
      try {
        for (const locale of ['en', 'pt-BR']) await t.test(name + '/' + locale, async () => {
          fixture.state.locale = locale; fixture.state.notes = null; fixture.state.saves = [];
          fixture.state.fail = true; fixture.state.rejectEdit = false;
          const ctx = createLocaleContext(locale);
          const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
            isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
          try {
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.goto(base + '/transacoes');
            await page.locator('#trx-error').waitFor({ state: 'visible' });
            assert.ok((await page.locator('#trx-error').textContent()).includes(ctx.t('transacoes:http.dataFailed')));
            assert.equal(await page.evaluate(async () => {
              const w = /** @type {any} */ (window);
              return w._get('/api/transacoes?month=' + todayMonth());
            }), null, 'localized failures never enter the financial cache');
            fixture.state.fail = false;
            await page.locator('#trx-error [data-retry]').click();
            await page.locator('#trx-content').waitFor({ state: 'visible' });
            await page.locator('#trx-uncat .trx-review-hdr').waitFor();
            assert.equal(await page.title(), 'Actual+ — ' + ctx.t('navigation:pages.transacoes'));
            assert.equal(await page.locator('html').getAttribute('lang'), locale);
            assert.equal((await page.locator('.trx-charts-title').textContent()).trim(),
              ctx.t('transacoes:charts.title'));
            assert.equal(await page.locator('#trx-charts').getAttribute('aria-label'),
              ctx.t('transacoes:charts.label'));
            // No telefone a linha começa pelo favorecido; no desktop, pela descrição.
            const rowTitle = name === 'mobile' ? payee : description;
            assert.ok((await page.locator('#trx-list').textContent()).includes(rowTitle));
            await page.locator('#f-search').fill('PADARIA');
            await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length === 1);
            assert.ok((await page.locator('#trx-list').textContent()).includes(rowTitle));
            await page.locator('#f-search').fill('no matching fixture');
            await page.getByText(ctx.t('transacoes:emptyFilter'), { exact: true }).waitFor();
            await page.locator('#f-search').fill('');
            await page.locator('#trx-uncat .trx-review-hdr').click();
            assert.ok((await page.locator('#trx-uncat').textContent()).includes(ctx.t('transacoes:review.confidence', { level: ctx.t('transacoes:confidence.alta') })));
            await page.locator('#trx-uncat .trx-review-hdr').click();
            if (name === 'desktop') {
              fixture.state.rejectEdit = true;
              await page.locator('[data-desc-edit="edit"]').click();
              await page.locator('.txn-desc-input').fill('Rejected change');
              await page.locator('.txn-desc-input').press('Enter');
              await page.getByText(ctx.t('transacoes:edit.descriptionError', { detail: ctx.t('transacoes:http.split') }), { exact: true }).waitFor();
              assert.equal(fixture.state.notes, null);
              fixture.state.rejectEdit = false; fixture.state.saves = [];
              await page.locator('[data-desc-edit="edit"]').click();
              await page.locator('.txn-desc-input').fill('Edited <text> & {{unchanged}}');
              await page.locator('.txn-desc-input').press('Enter');
              await page.waitForFunction(() => document.querySelector('[data-desc-edit="edit"]')?.textContent.includes('Edited <text>'));
              assert.deepEqual(fixture.state.saves[0].body, { id: 'edit', notes: 'Edited <text> & {{unchanged}}' });
            }
            await page.evaluate(async () => { await document.fonts.ready; });
            await page.waitForTimeout(350);
            assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.deepEqual(errors, []);
            if (locale === 'en') await page.screenshot({ path: '/tmp/actualplus-i18n-transacoes-' + name + '.png' });
          } finally { await context.close(); }
        });
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => fixture.server.close(() => resolve(undefined))); }
});
