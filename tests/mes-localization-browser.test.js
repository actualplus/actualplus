// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const { chromiumLaunchOptions } = require('./_web-harness');
const { createMesLocalizationServer, externalGroup } = require('./_mes-localization-server');
const { DESKTOP_VIEWPORT, IPHONE_VIEWPORT } = require('../tools/screenshots/viewports');
const { prevMonth } = require('../lib/format-shared');

// O seletor de mês só mostra o ano corrente: servidor e página usam a mesma data fixa.
// Só o relógio do navegador é fixado; o servidor recebe a data pelo fixture, sem
// mexer em `Date.now` do processo (o clock do Playwright usa esse valor como origem).
const HOJE = new Date(2026, 11, 30, 12);
const HOJE_ISO = '2026-12-30';
const MES = '2026-12';

test('Mês localizes destination, chart callbacks and calendar on desktop/iPhone, including closed month and offline facts', async t => {
  const fixture = createMesLocalizationServer({ now: HOJE_ISO });
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const base = 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (fixture.server.address()).port;
  try {
    for (const [name, engine, viewport] of /** @type {Array<[string, import('playwright').BrowserType, import('playwright').ViewportSize]>} */ ([
      ['desktop', chromium, DESKTOP_VIEWPORT], ['mobile', webkit, IPHONE_VIEWPORT],
    ])) {
      if (name === 'mobile' && !fs.existsSync(engine.executablePath())) {
        await t.test('mobile', mobile => mobile.skip('WebKit não instalado — aceite mobile requer o binário.'));
        continue;
      }
      const browser = await engine.launch(name === 'desktop' ? chromiumLaunchOptions() : { headless: true });
      try {
        for (const locale of ['en', 'pt-BR']) await t.test(name + '/' + locale, async () => {
          fixture.state.locale = locale; fixture.mesState.empty = false; fixture.mesState.fail = false;
          const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
            isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block' });
          await context.clock.setFixedTime(HOJE);
          try {
            const page = await context.newPage(); page.setDefaultTimeout(10000);
            const errors = []; let offline = false;
            page.on('pageerror', error => {
              if (offline && error.message.includes(new URL(base).host + '/api/')
                && error.message.endsWith(' due to access control checks.')) return;
              errors.push(error.message);
            });
            await page.goto(base + '/dashboard');
            const dest = page.locator('#dash-mes-destino');
            const flow = page.locator('#dash-mes-timeline');
            const calendar = page.locator('#dash-mes-calendario');
            await dest.locator('.destino-seg').first().waitFor();
            // Telefone: Despesas, Fluxo e Calendário são abas do card integrado.
            const abaFluxo = page.locator('#dash-hub-tabs [data-hub-view="flow"]');
            if (await abaFluxo.isVisible()) await abaFluxo.click();
            await flow.locator('#tl-canvas').waitFor();
            assert.equal(await page.title(), 'Actual+ — Dashboard');
            assert.equal(await page.locator('html').getAttribute('lang'), locale);
            assert.ok((await dest.textContent()).includes(locale === 'en' ? 'Spending by group' : 'Despesas por grupo'));
            assert.ok((await dest.textContent()).includes(externalGroup));
            assert.ok((await page.locator('#dash-mes-resumo').textContent()).includes(locale === 'en' ? 'Result with payslip so far' : 'Resultado com o holerite até agora'));
            assert.ok((await dest.textContent()).includes(locale === 'en' ? 'Net investments' : 'Investimentos líquidos'));
            assert.equal(await dest.locator('.destino-details, details').count(), 0, 'sem expansor "Além das despesas"');
            assert.ok((await calendar.textContent()).includes(locale === 'en' ? 'Calendar' : 'Calendário'));
            assert.ok((await calendar.locator('.rcal-c[data-tooltip]').nth(12).getAttribute('data-tooltip')).includes(locale === 'en' ? 'Our Lady of Aparecida' : 'Nossa Sr.ª Aparecida'));
            const callbacks = await page.evaluate(() => {
              const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('tl-canvas'));
              return { title: chart.options.plugins.tooltip.callbacks.title([{ dataIndex: 0 }]),
                lines: chart.options.plugins.tooltip.callbacks.label({ dataIndex: 0 }),
                actual: chart.data.datasets[0].data[0] };
            });
            assert.equal(callbacks.title, locale === 'en' ? 'Day 1 · actual + scheduled' : 'Dia 1 · realizado + agendado');
            // Dia 1 é híbrido: o saldo REALIZADO não soma os R$ 600,00 agendados do mesmo dia.
            assert.equal(callbacks.actual, -834.56);
            assert.ok((await flow.locator('.tl-legend').textContent()).includes(locale === 'en' ? 'Daily result' : 'Resultado do dia'));
            assert.ok(callbacks.lines.some(line => line.includes(locale === 'en' ? 'Daily cash flow' : 'Caixa do dia')));
            assert.ok(callbacks.lines.some(line => line.includes(locale === 'en' ? 'Actual expense credit' : 'Abatimento realizado')));
            // Cada linha da legenda é um link para as Transações; o texto externo sai escapado.
            const hrefs = await dest.locator('a.destino-seg').evaluateAll(links => links.map(link => link.getAttribute('href')));
            assert.ok(hrefs.length > 0 && hrefs.every(href => href.startsWith('/transacoes')));
            assert.equal(await dest.locator('#destino-drill').count(), 0);
            assert.equal(await dest.locator('img').count(), 0);
            assert.equal(await dest.locator('[data-view], .chip-tog').count(), 0, 'não há corte por pilar no Dashboard');
            assert.equal(await flow.locator('.tl-fcast-toggle, .popover').count(), 0);
            await documentReady(page);
            assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.deepEqual(errors, []);
            if (locale === 'en') {
              await page.locator('#db-scroll').evaluate(el => { el.scrollTop = 0; });
              await page.screenshot({ path: '/tmp/actualplus-i18n-mes-' + name + '.png', fullPage: true });
              await flow.screenshot({ path: '/tmp/conciliacao-fluxo-' + name + '.png' });
              await (name === 'mobile' ? page.locator('#dash-hub-tabs [data-hub-view="calendar"]') : flow.locator('.flow-tab').nth(1)).click();
              await page.locator('#dash-mes-calendario').screenshot({ path: '/tmp/conciliacao-calendario-' + name + '.png' });
              await (name === 'mobile' ? page.locator('#dash-hub-tabs [data-hub-view="flow"]') : calendar.locator('.flow-tab').first()).click();
            }
            await page.locator('#dash-nav-mount .month-label').click();
            await page.locator('.mp-cell[data-month="' + prevMonth(MES) + '"]').click();
            await page.waitForFunction(() => document.querySelector('#dash-content')?.getAttribute('data-scope') === 'past');
            await page.locator('#dash-mes-resumo .destino-hd').waitFor();
            assert.ok((await page.locator('#dash-mes-resumo').textContent()).includes(locale === 'en' ? 'Surplus with payslip' : 'Superávit com o holerite'));
            await page.locator('#dash-nav-mount .month-label').click();
            await page.locator('.mp-cell[data-month="' + MES + '"]').click();
            await flow.locator('.tl-title').waitFor({ state: 'attached' });
            // O mesmo payload alimenta Fluxo e rosca; esperar a legenda evita
            // ler o card entre a revelação e o desenho do destino.
            await dest.locator('.destino-seg').first().waitFor({ state: 'attached' });
            offline = true; await context.setOffline(true);
            const cached = await page.evaluate(async () => (await cachedFetch(`/api/mes?month=${todayMonth()}`)).data);
            assert.ok(cached?.ok);
            assert.equal(cached.expenseFlow.spending[1].groupKind, 'other');
            assert.ok((await dest.textContent()).includes(locale === 'en' ? 'Other' : 'Outros'));
            // Offline, a legenda do cache ainda é uma lista de links para as Transações.
            assert.ok(await dest.locator('a.destino-seg').count() > 0);
            await context.setOffline(false);
            fixture.mesState.empty = true;
            await page.reload();
            await page.locator('#dash-content').waitFor({ state: 'visible' });
            assert.equal(await dest.isHidden(), true);
            await documentReady(page);
            offline = false;
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
        });
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => fixture.server.close(() => resolve(undefined))); }
});
async function documentReady(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    // O `.phead.reveal` anima opacity por 320 ms e o axe lê a cor composta
    // naquele instante: no WebKit lento do CI ele pegava o fade no meio e
    // acusava `month-label` e `body` com fg ≈ bg. Mede o repouso, com teto
    // para uma animação infinita não segurar o teste.
    await Promise.race([
      Promise.all(document.getAnimations()
        .filter(a => Number.isFinite(Number(a.effect && a.effect.getComputedTiming().endTime)))
        .map(a => a.finished.catch(() => undefined))),
      new Promise(resolve => setTimeout(resolve, 2000)),
    ]);
  });
}
