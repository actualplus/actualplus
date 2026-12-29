// @ts-check
'use strict';
require('./_setup');
const { abrirResumo } = require('./_agendamentos-resumo.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const { chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness');
const { createAgendamentosLocalizationServer, externalName } = require('./_agendamentos-localization-server');
const { DESKTOP_VIEWPORT, IPHONE_VIEWPORT } = require('../tools/screenshots/viewports');

test('Agendamentos localizes full page, recurrence/details, filters, civil months and offline data on desktop/iPhone', async t => {
  const fixture = createAgendamentosLocalizationServer();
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
          fixture.state.locale = locale; fixture.schedulesState.fail = false; fixture.schedulesState.empty = false; fixture.schedulesState.emptyMonth = false;
          const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
            isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
          try {
            const page = await context.newPage(); page.setDefaultTimeout(10000);
            const errors = []; let offline = false;
            page.on('pageerror', error => {
              if (offline && error.message.includes(new URL(base).host + '/api/') && error.message.endsWith(' due to access control checks.')) return;
              errors.push(error.message);
            });
            await page.goto(base + '/agendamentos');
            await page.locator('#ag-content').waitFor({ state: 'visible' });
            assert.equal(await page.title(), 'Actual+ — ' + (locale === 'en' ? 'Schedules' : 'Agendamentos'));
            assert.equal(await page.locator('html').getAttribute('lang'), locale);
            assert.ok((await page.locator('#ag-head h1').textContent()).includes(locale === 'en' ? 'Schedules' : 'Agendamentos'));
            assert.ok((await page.locator('#ag-head').textContent()).includes(locale === 'en' ? 'monthly scheduled cost' : 'custo mensal agendado'));
            assert.equal(await page.locator('#ag-head .phead-ctx b').count(), 1);
            assert.equal(await page.locator('#ag-head .phead-ctx b').textContent(), '33');
            assert.doesNotMatch(await page.locator('#ag-content').textContent(), /\\uE00[01]|[\uE000\uE001]/);
            await abrirResumo(page);
            const detail = page.locator('.ag-row[data-id="condominio"]');
            await detail.locator('summary').click();
            assert.ok((await detail.textContent()).includes(externalName));
            assert.ok((await detail.textContent()).includes(locale === 'en' ? 'Next dates' : 'Próximas datas'));
            assert.ok((await detail.textContent()).includes(locale === 'en' ? 'business day' : 'dia útil'));
            assert.ok((await detail.locator('.ag-callout').textContent()).includes(locale === 'en' ? 'last 3 payments' : '3 últimos pagamentos'));
            assert.equal(await detail.locator('img').count(), 0);
            const usd = page.locator('.ag-row[data-id="usd-synthetic"]'); await usd.locator('summary').click();
            assert.ok((await usd.locator('summary .ag-amount .prv').textContent()).includes('US$'));
            assert.ok((await usd.locator('.ag-pay').textContent()).includes('US$'));
            assert.ok((await usd.textContent()).includes(locale === 'en' ? 'USD account' : 'conta em dólar'));
            assert.ok((await page.locator('#ag-cost .ag-note').allTextContents()).some(note => note.includes('US$')));
            await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => setTimeout(resolve, 450)); });
            assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()).violations, []);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await assertNoOverflow(page);
            await page.locator('[data-month="2026-11"]').click();
            assert.equal(await page.locator('#ag-section-title').textContent(), locale === 'en' ? 'Schedules in November' : 'Agendamentos em novembro');
            assert.equal(await page.locator('[data-month="2026-11"]').getAttribute('aria-pressed'), 'true');
            assert.equal(await page.locator('[data-month="2026-11"]').evaluate(el => el === document.activeElement), true);
            await page.locator('#ag-filter [data-filter="in"]').click();
            assert.ok((await page.locator('#ag-groups').textContent()).includes('13º salário'));
            assert.equal(await page.locator('.ag-done').count(), 0);
            await page.locator('[data-month="2026-11"]').press('Space');
            assert.equal(await page.locator('#ag-section-title').textContent(), locale === 'en' ? 'Schedules' : 'Agendamentos');
            await page.locator('#ag-filter [data-filter="all"]').click();
            assert.ok((await page.locator('#ag-groups').textContent()).includes(locale === 'en' ? 'Completed' : 'Concluídos'));
            await page.locator('#ag-filter [data-filter="out"]').click();
            await page.locator('#btn-privacy').click();
            await page.waitForFunction(() => [...document.querySelectorAll('.ag-month')].every(b => !/R\$|US\$/.test(b.getAttribute('aria-label'))));
            const maskedLabel = await page.locator('[data-month="2026-11"]').getAttribute('aria-label');
            assert.ok(maskedLabel.includes(locale === 'en' ? 'Hidden value' : 'Valor oculto'), maskedLabel);
            if (locale === 'en') assert.doesNotMatch(maskedLabel, /Valor oculto/);
            await page.locator('[data-month="2026-11"]').click();
            await page.waitForFunction(() => [...document.querySelectorAll('.ag-spark-cap .prv')].every(el => !/\d/.test(el.textContent)));
            await page.locator('#btn-privacy').click();
            assert.match(await page.locator('[data-month="2026-11"]').getAttribute('aria-label'), /R\$/);
            await page.locator('#ag-month-clear').click();
            offline = true; await context.setOffline(true);
            const cached = await page.evaluate(async () => (await cachedFetch('/api/agendamentos')).data);
            assert.ok(cached?.ok);
            assert.equal(cached.items.find(i => i.id === 'condominio').name, externalName);
            assert.equal(cached.monthlyCost, fixture.schedulesState.payload.monthlyCost);
            await page.locator('#ag-filter [data-filter="in"]').click();
            assert.ok((await page.locator('#ag-groups').textContent()).includes('Salário'));
            await context.setOffline(false);
            fixture.schedulesState.emptyMonth = true; await page.reload();
            await abrirResumo(page);
            await page.locator('[data-month="2026-11"]').click();
            await page.waitForFunction(english => document.querySelector('#ag-groups')?.textContent.includes(english ? 'No scheduled outflows in November.' : 'Nenhuma saída agendada em novembro.'), locale === 'en');
            offline = false;
            fixture.schedulesState.empty = true; await page.reload();
            await page.waitForFunction(english => document.querySelector('#ag-groups')?.textContent.includes(english ? 'No active schedules in Actual.' : 'Nenhum agendamento ativo no Actual.'), locale === 'en');
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
          const errorContext = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
          try {
            fixture.schedulesState.fail = true;
            const page = await errorContext.newPage();
            await page.goto(base + '/agendamentos'); await page.locator('#ag-error button').waitFor();
            assert.ok((await page.locator('#ag-error').textContent()).includes(locale === 'en' ? 'Could not load schedules.' : 'Não foi possível carregar os agendamentos.'));
            fixture.schedulesState.fail = false; fixture.schedulesState.empty = false; fixture.schedulesState.emptyMonth = false;
            await page.locator('#ag-error button').click(); await page.locator('#ag-content').waitFor({ state: 'visible' });
            if (locale === 'en') await page.screenshot({ path: '/tmp/actualplus-i18n-agendamentos-' + name + '.png', fullPage: true });
          } finally { await errorContext.close(); }
        });
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => fixture.server.close(() => resolve(undefined))); }
});
