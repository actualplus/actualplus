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
const { createContasLocalizationServer, accountName } = require('./_contas-localization-server');
const { DESKTOP_VIEWPORT, IPHONE_VIEWPORT } = require('../tools/screenshots/viewports');

// O seletor de mês só mostra o ano corrente: servidor e página usam a mesma data fixa.
// Só o relógio do navegador é fixado; o servidor recebe a data pelo fixture, sem
// mexer em `Date.now` do processo (o clock do Playwright usa esse valor como origem).
const HOJE = new Date(2026, 11, 30, 12);
const HOJE_ISO = '2026-12-30';

test('accounts localize financial panels, actions and errors on desktop and iPhone without changing facts', async t => {
  const fixture = createContasLocalizationServer({ now: HOJE_ISO });
  const original = structuredClone(fixture.state.payload);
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
          fixture.state.locale = locale; fixture.state.fail = true; fixture.state.reject = false;
          fixture.state.payload = structuredClone(original); fixture.state.saves = [];
          const ctx = createLocaleContext(locale);
          const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
            isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
          await context.clock.setFixedTime(HOJE);
          try {
            const page = await context.newPage();
            const errors = []; let testingOffline = false;
            // WebKit reports deliberately blocked offline fetches as pageerror diagnostics.
            page.on('pageerror', error => {
              if (testingOffline && error.message.includes(new URL(base).host + '/api/')
                && error.message.endsWith(' due to access control checks.')) return;
              errors.push(error.message);
            });
            await page.goto(base + '/contas');
            await page.locator('#cnt-error').waitFor({ state: 'visible' });
            assert.ok((await page.locator('#cnt-error').textContent()).includes(ctx.t('contas:http.dataFailed')));
            assert.equal(await page.evaluate(async () => /** @type {any} */ (window)._get('/api/contas?month=' + todayMonth())), null);
            fixture.state.fail = false;
            await page.locator('#cnt-error [data-retry]').click();
            await page.locator('#cnt-content').waitFor({ state: 'visible' });
            assert.equal(await page.title(), 'Actual+ — ' + ctx.t('navigation:pages.contas'));
            assert.equal(await page.locator('html').getAttribute('lang'), locale);
            assert.equal(await page.locator('#cnt-accounts .acct-name').first().textContent(), accountName);
            assert.equal(await page.locator('[data-account-id="a1"] .acct-v').getAttribute('data-tooltip'),
              ctx.t('contas:balanceAsOf', { date: ctx.fmt.fmtDateFull('2026-08-10') }));
            const toggle = page.locator('[data-account-id="a1"] .acct-toggle');
            assert.equal(await toggle.getAttribute('aria-label'), ctx.t('contas:details', { name: accountName }));
            await toggle.click();
            await page.getByText(ctx.t('contas:limits.conditions'), { exact: true }).waitFor();
            assert.ok((await page.locator('#cnt-accounts').textContent()).includes(ctx.t('contas:limits.stale')));
            assert.ok((await page.locator('#cnt-accounts').textContent()).includes('25%'));
            assert.ok((await page.locator('#cnt-accounts').textContent()).includes(ctx.fmt.fmtUSD(125000)));
            await page.locator('[data-view="all"]').click();
            await page.locator('#cnt-accounts .sec-expand-all').click();
            const star = page.locator('[data-fav-id="a1"]');
            fixture.state.reject = true;
            await star.click();
            await page.getByText(ctx.t('contas:favorites.failed', { detail: ctx.t('contas:http.syncBusy') }), { exact: true }).waitFor();
            assert.equal(await star.getAttribute('aria-pressed'), 'true');
            assert.deepEqual(fixture.state.payload.favorites, ['a1', 'a5']);
            fixture.state.reject = false;
            await star.click();
            await page.waitForFunction(() => document.querySelector('[data-fav-id="a1"]')?.getAttribute('aria-pressed') === 'false');
            assert.equal(await star.getAttribute('aria-label'), ctx.t('contas:favorites.add', { name: accountName }));
            for (const section of ['#cnt-debts', '#cnt-investments']) {
              const button = page.locator(section + ' .acct-sec-hd');
              if (await button.getAttribute('aria-expanded') === 'false') await button.click();
            }
            fixture.state.reject = true;
            await page.locator('[data-debt-confirm]').click();
            await page.getByText(ctx.t('contas:links.saveFailed', { detail: ctx.t('contas:http.syncBusy') }), { exact: true }).waitFor();
            await page.locator('[data-invest-link][data-action="unlink"]').first().click();
            await page.getByText(ctx.t('contas:links.removeFailed', { detail: ctx.t('contas:http.syncBusy') }), { exact: true }).waitFor();
            const text = await page.locator('#cnt-content').textContent();
            for (const key of ['debt.balance', 'debt.annualCost', 'debt.fixedPercent', 'investments.beta']) {
              if (key !== 'debt.annualCost') assert.ok(text.includes(ctx.t('contas:' + key)), key);
            }
            if (locale === 'en') assert.doesNotMatch(text, /Dados desatualizados|Fatura em aberto|patrimônio total|Não conciliada/);
            await page.locator('.acct-debt-cost').first().locator('summary').click();
            assert.ok((await page.locator('.acct-debt-cost').first().textContent()).includes(ctx.t('contas:debt.correctionIndex', { name: 'INPC' })));
            await page.locator('#cnt-attention .acct-attn-hdr').click();
            await page.locator('[data-goto-account="a4"]').click();
            assert.equal(await page.locator('[data-account-id="a4"] .acct-toggle').getAttribute('aria-expanded'), 'true');
            // O detalhe literal do artefato fica no tooltip do ícone; a faixa
            // mostra só o resumo curto e não injeta o texto externo como HTML.
            assert.ok((await page.locator('[data-account-id="a4"] .acct-import-flag')
              .getAttribute('data-tooltip')).includes('<original> & {{external}}'));
            assert.ok(!(await page.locator('#cnt-attention').innerHTML()).includes('<original>'));
            await page.evaluate(async () => { await document.fonts.ready; });
            await page.waitForTimeout(350);
            assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.deepEqual(errors, []);
            if (locale === 'en') await page.screenshot({ path: '/tmp/actualplus-i18n-contas-' + name + '.png', fullPage: true });
            if (locale === 'en') {
              for (const [section, label] of [['#cnt-debts', 'debts'], ['#cnt-investments', 'investments']]) {
                await page.locator(section).scrollIntoViewIfNeeded();
                await page.screenshot({ path: '/tmp/actualplus-i18n-contas-' + name + '-' + label + '.png' });
              }
            }
            await page.locator('#cnt-nav-mount .month-label').click();
            await page.locator('.mp-cell[data-month="' + ctx.fmt.prevMonth(original.month) + '"]').click();
            await page.getByText(ctx.t('contas:historicalLimits').trim(), { exact: false }).waitFor();
            assert.equal(await page.locator('.acct-limit').count(), 0);
            assert.equal(await page.locator('#cnt-debts section').count(), 0);
            assert.equal(await page.locator('#cnt-investments section').count(), 0);
            // The same financial record renders offline, with the captured locale.
            testingOffline = true;
            await page.context().setOffline(true);
            const labelBefore = await page.locator('#cnt-accounts .sec-expand-all').textContent();
            await page.locator('#cnt-accounts .sec-expand-all').click();
            assert.equal(await page.locator('#cnt-accounts .sec-expand-all').textContent(),
              ctx.t(labelBefore === ctx.t('actions.expandAll') ? 'actions.collapseAll' : 'actions.expandAll'));
            const cached = await page.evaluate(async () => (await cachedFetch(`/api/contas?month=${todayMonth()}`)).data);
            assert.ok(cached?.ok);
            assert.equal(cached.accounts.onBudget[0].name, accountName);
            assert.equal(cached.revolving.a4.amount, original.revolving.a4.amount);
            await page.context().setOffline(false);
            fixture.state.payload.accounts = { onBudget: [], offBudget: [] };
            fixture.state.payload.favorites = [];
            await page.reload();
            await page.getByText(ctx.t('contas:emptyAccounts'), { exact: true }).waitFor();
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
        });
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => fixture.server.close(() => resolve(undefined))); }
});
