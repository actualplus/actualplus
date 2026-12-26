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
const { createLocalizationSharedServer } = require('./_localization-shared-server');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports');

async function axe(page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  assert.deepEqual(result.violations, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

async function monthFlow(page, ctx) {
  const label = page.locator('#shared-nav-mount .month-label');
  await label.click();
  const dialog = page.getByRole('dialog', { name: ctx.t('monthPicker.selectRange'), exact: true });
  await page.waitForFunction(() => !!document.querySelector('#mp-range-de')?.getAttribute('min'));
  const box = await dialog.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width + 1);
  await axe(page);
  await dialog.getByRole('button', { name: ctx.t('actions.apply'), exact: true }).click();
  assert.equal(await page.locator('#mp-range-err').textContent(), ctx.t('monthPicker.errors.ausente'));
  await page.locator('#mp-range-de').fill('2026-04-02');
  await page.locator('#mp-range-ate').fill('2026-03-31');
  await dialog.getByRole('button', { name: ctx.t('actions.apply'), exact: true }).click();
  assert.equal(await page.locator('#mp-range-err').textContent(), ctx.t('monthPicker.errors.ordem'));
  await page.locator('#mp-range-de').fill('2026-01-01');
  await page.locator('#mp-range-ate').fill('2026-04-03');
  await dialog.getByRole('button', { name: ctx.t('actions.apply'), exact: true }).click();
  assert.equal(await page.locator('#mp-range-err').textContent(), ctx.t('monthPicker.errors.janela', { value: 92 }));
  await page.locator('#mp-range-de').fill('2026-03-31');
  await page.locator('#mp-range-ate').fill('2026-04-02');
  await dialog.getByRole('button', { name: ctx.t('actions.apply'), exact: true }).click();
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).sharedRange), { de: '2026-03-31', ate: '2026-04-02' });
  assert.equal(await dialog.count(), 0);
  await label.click();
  await dialog.getByRole('button', { name: ctx.t('actions.clear'), exact: true }).click();
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).sharedRange), null);
  const previous = page.getByRole('button', { name: ctx.t('monthPicker.previousMonth'), exact: true });
  if (await previous.isVisible()) await previous.click();
  else { await label.click(); await page.locator('.mp-cell[data-month="2026-08"]').click(); }
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).sharedMonth), '2026-08');
  await page.getByRole('button', { name: ctx.t('period.today'), exact: true }).click();
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).sharedMonth), '2026-10');
  assert.equal(await page.locator('#shared-btn-next').isDisabled(), true);
}

async function sharedFlow(page, fixture, locale, name, base) {
  const ctx = createLocaleContext(locale);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: new Date('2026-10-11T14:00:00Z') });
  await page.goto(base + '/setup');
  await page.waitForFunction(() => !!/** @type {any} */ (window).sharedLoader);
  await page.evaluate(async () => { await document.fonts.ready; fitMoney(document); });
  assert.equal(await page.title(), 'Actual+ — ' + ctx.t('navigation:pages.setup'));
  assert.equal(await page.locator('html').getAttribute('lang'), locale);
  assert.equal(await page.locator('#shared-rows .txn-desc-text').textContent(), ctx.t('transaction.transfer'));
  assert.equal(await page.locator('#shared-rows .txn-acct').getAttribute('aria-label'), ctx.t('account.label', { name: 'Conta <Banco> & Família' }));
  assert.equal(await page.locator('#shared-rows .txn-transfer .ico-txt').textContent(), ctx.t('transaction.to', { name: 'Outra <Conta> & Família' }));
  assert.equal(await page.locator('#shared-money').textContent(), locale === 'en' ? '−R$\u00a011.9\u00a0M' : '−R$\u00a011,9\u00a0mi');
  const amounts = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    return [0, 0.01, -0.01, 1234.56, -1234.56, 4833.333333].map(value => ({
      dom: fmtSigned(Math.round(value * 100)), canvas: w.Charts.money(value),
      tick: w.Charts.brlTick()(value), compact: w.Locale.fmt.formatBRLCompact(value),
    }));
  });
  for (const amount of amounts) { assert.equal(amount.dom, amount.canvas); assert.equal(amount.tick,
    // Eixo: o zero sai sem centavos.
    amount.compact.replace(/^(R\$\s0)[.,]00$/, '$1')); }
  await monthFlow(page, ctx);
  await page.locator('#shared-expand').click();
  assert.equal(await page.locator('#shared-expand').textContent(), ctx.t('actions.collapseAll'));
  await page.locator('.shared-toggle').click();
  assert.equal(await page.locator('#shared-expand').textContent(), ctx.t('actions.expandAll'));
  await page.locator('#shared-failure').click();
  await page.waitForFunction(() => !!document.querySelector('#shared-error [data-retry]'));
  assert.equal(await page.locator('#shared-error [data-retry]').textContent(), ctx.t('actions.retry'));
  assert.equal(await page.locator('#shared-error').textContent(), ctx.t('states.loadErrorDetail', { detail: 'provider <detail> & value' }) + ' ' + ctx.t('actions.retry'));
  assert.equal(await page.locator('#shared-error detail').count(), 0, 'technical detail is escaped once');
  await axe(page);
  if (locale === 'en') await page.screenshot({ path: '/tmp/actualplus-i18n-shared-' + name + '.png' });
  await page.evaluate(() => { const el = /** @type {HTMLElement} */ (document.querySelector('#shared-money')); el.style.width = '300px'; fitMoney(document); });
  assert.equal(await page.locator('#shared-money').getAttribute('title'), null);
  assert.equal(await page.locator('#shared-money').textContent(), locale === 'en' ? '−R$\u00a011,900,000.00' : '−R$\u00a011.900.000,00');
  await page.locator('#btn-privacy').click();
  await page.waitForFunction(() => !/\d/.test(document.querySelector('#shared-money').textContent));
  assert.equal(await page.evaluate(() => /\d/.test(/** @type {any} */ (window).Charts.money(1234.56))), false);
  await page.locator('#btn-privacy').click();
  fixture.state.offline = true;
  await page.evaluate(async () => { await probeServer(); });
  await page.locator('#shared-error [data-retry]').click();
  await page.waitForFunction(() => document.querySelector('#shared-error')?.textContent.includes(/** @type {any} */ (window).Locale.t('offline.noCache')));
  assert.match(await page.locator('#shared-error').textContent(), new RegExp(ctx.t('offline.heading')));
  assert.deepEqual(errors, []);
}

test('shared financial presentation and month/range/error/offline controls work in both locales on desktop and WebKit iPhone', async t => {
  const fixture = createLocalizationSharedServer();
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
        for (const locale of ['en', 'pt-BR']) {
          await t.test(name + '/' + locale, async () => {
            fixture.state.locale = locale; fixture.state.offline = false;
            const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
              isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
            try { await sharedFlow(await context.newPage(), fixture, locale, name, base); }
            finally { await context.close(); }
          });
        }
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => fixture.server.close(() => resolve(undefined))); }
});
