// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;
const { chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness');
const { createPlanoLocalizationServer, externalName } = require('./_plano-localization-server');
const { DESKTOP_VIEWPORT, IPHONE_VIEWPORT } = require('../tools/screenshots/viewports');
const { prevMonth } = require('../lib/format-shared');

// Meio do mês: em janeiro o mês anterior cai em outro ano no seletor, e no último dia do mês o
// corrente já mostra 100%. Só o relógio do navegador é fixado; o servidor recebe a data pelo
// fixture, sem mexer em `Date.now` do processo (o clock do Playwright usa esse valor como origem).
const HOJE = new Date(2026, 11, 15, 12);
const HOJE_ISO = '2026-12-15';
const MES = '2026-12';

test('Plano localizes composition, rules, alerts, categories and history in both languages on desktop/iPhone', async t => {
  const fixture = createPlanoLocalizationServer({ now: HOJE_ISO });
  const initialPayload = structuredClone(fixture.planoState.payload);
  const initialHistory = structuredClone(fixture.state.horizonte.big4);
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
          fixture.state.locale = locale; fixture.planoState.fail = false; fixture.planoState.empty = false; fixture.planoState.envelope = false; fixture.planoState.legacy = false;
          fixture.planoState.payload = structuredClone(initialPayload); fixture.state.horizonte.big4 = structuredClone(initialHistory);
          const context = await browser.newContext({ viewport, locale: locale === 'en' ? 'pt-BR' : 'en-US',
            isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block', reducedMotion: 'reduce' });
          await context.clock.setFixedTime(HOJE);
          try {
            const page = await context.newPage(); page.setDefaultTimeout(10000);
            const errors = [];
            page.on('pageerror', error => {
              // O bloco offline derruba várias requisições da mesma origem. O
              // navegador pode entregar esses erros depois de voltar online,
              // então filtrar por uma flag de estado deixaria escapar um erro
              // atrasado. Erros de controle de acesso da própria fixture só
              // acontecem nesse bloco.
              if (error.message.includes(new URL(base).host + '/api/')
                && error.message.endsWith(' due to access control checks.')) return;
              errors.push(error.message);
            });
            fixture.planoState.fail = true;
            await page.goto(base + '/plano');
            await page.locator('#pl-error button').waitFor();
            assert.ok((await page.locator('#pl-error').textContent()).includes(locale === 'en' ? 'Could not load plan data.' : 'Não foi possível carregar os dados do plano.'));
            fixture.planoState.fail = false;
            await page.locator('#pl-error button').click();
            await page.locator('#pl-content').waitFor({ state: 'visible' });
            assert.equal(await page.locator('html').getAttribute('lang'), locale);
            assert.equal(await page.title(), 'Actual+ — ' + (locale === 'en' ? 'Conscious Spending Plan' : 'Plano Consciente'));
            assert.ok((await page.locator('#pl-big4').textContent()).includes(locale === 'en' ? 'Money in and uses this month' : 'Entradas e usos do mês'));
            assert.ok((await page.locator('#pl-head').textContent()).includes(locale === 'en' ? 'base income' : 'receita-base'));
            assert.ok((await page.locator('#pl-quote-el').textContent()).includes(locale === 'en' ? 'Getting rich' : 'Ficar rico'));
            const group = page.locator('.cat-group').first();
            assert.ok((await group.textContent()).includes(externalName));
            await group.locator('.cat-hdr').click();
            await group.locator('.cat-row--toggle').first().click();
            assert.equal(await group.locator('.cat-hdr').getAttribute('aria-expanded'), 'true');
            assert.ok((await group.textContent()).includes('Favorecido <original> & {{keep}}'));
            assert.equal(await page.locator('#pl-content img').count(), 0);
            await page.locator('#exceeded-banner .collapse-banner-hdr').click();
            assert.ok((await page.locator('#pl-alerts').textContent()).includes(locale === 'en' ? 'Over budget' : 'Acima do orçado'));
            await page.waitForFunction(() => !!/** @type {any} */ (window).Chart.getChart(document.getElementById('b4h-canvas')));
            const chart = await page.evaluate(() => {
              const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('b4h-canvas'));
              return { label: chart.data.datasets[0].label, labels: chart.data.labels,
                tip: chart.options.plugins.tooltip.callbacks.label({ dataIndex: 0, datasetIndex: 0, dataset: chart.data.datasets[0], raw: chart.data.datasets[0].data[0] }) };
            });
            assert.equal(chart.label, locale === 'en' ? 'Fixed costs' : 'Fixos');
            assert.ok(chart.tip.includes(locale === 'en' ? 'cap' : 'teto'));
            await page.evaluate(() => document.fonts.ready);
            await page.waitForFunction(() => {
              const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('b4h-canvas'));
              return !chart || !/** @type {any} */ (window).Chart.animator.has(chart);
            });
            assert.deepEqual((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations, []);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await assertNoOverflow(page);
            assert.deepEqual(errors, []);
            if (locale === 'en') {
              await page.locator('#db-scroll').evaluate(el => { el.scrollTop = 0; });
              await page.screenshot({ path: '/tmp/actualplus-i18n-plano-' + name + '.png', fullPage: true });
            }
            // "Ver cálculo" é escolha do aparelho (`data-dobra`): aberto, continua aberto na
            // troca de mês.
            await page.locator('.pl-base-toggle').click();
            assert.equal(await page.locator('.pl-base-toggle').getAttribute('aria-expanded'), 'true');
            // Civil-month navigation changes judgement, rather than financial data.
            await page.locator('#pl-nav-mount .month-label').click();
            await page.locator('.mp-cell[data-month="' + prevMonth(MES) + '"]').click();
            await page.waitForFunction(() => /100%/.test(document.querySelector('.pl-month-progress')?.textContent || ''));
            assert.equal(await page.locator('.pl-base-toggle').getAttribute('aria-expanded'), 'true',
              'trocar de mês mantém a escolha do aparelho para o cálculo da base');
            assert.equal(await page.locator('#pl-base-body').isVisible(), true);
            assert.ok((await page.locator('#pl-head').textContent()).includes(locale === 'en' ? 'spent in the month' : 'gasto no mês'));
            assert.ok(!(await page.locator('#pl-head').textContent()).includes(locale === 'en' ? 'through today' : 'até hoje'));
            await page.locator('#pl-nav-mount .month-label').click();
            await page.locator('.mp-cell[data-month="' + MES + '"]').click();
            await page.waitForFunction(() => !/100%/.test(document.querySelector('.pl-month-progress')?.textContent || '100%'));
            await context.setOffline(true);
            const cache = await page.evaluate(async () => (await cachedFetch(`/api/plano?month=${todayMonth()}`)).data);
            assert.ok(cache?.ok);
            assert.equal(cache.quote.key, 'housel.gettingAndStayingRich');
            assert.equal('text' in cache.quote ? cache.quote.text : undefined, undefined);
            assert.equal(cache.pillars.fixed.amount, initialPayload.pillars.fixed.amount);
            await page.locator('#configuration-banner .collapse-banner-hdr').click();
            assert.ok((await page.locator('#configuration-body').textContent()).includes(locale === 'en' ? 'Configured names' : 'Nomes configurados'));
            await context.setOffline(false);
            fixture.planoState.legacy = true;
            await page.reload();
            await page.waitForFunction(english => document.querySelector('.pl-quote-text')?.textContent.includes(english ? 'hardest financial skill' : 'habilidade financeira mais difícil'), locale === 'en');
            fixture.planoState.envelope = true;
            await page.reload();
            await page.waitForFunction(english => document.querySelector('#pl-head')?.textContent.includes(english ? 'monthly capacity' : 'capacidade no mês'), locale === 'en');
            await page.locator('.cat-hdr').first().click();
            const state = page.locator('.cat-group').first().locator('.c-name .sr-only').first();
            assert.equal(await state.textContent(), locale === 'en' ? ', Negative envelope' : ', Envelope negativo');
            fixture.planoState.envelope = false; fixture.planoState.legacy = false;
            fixture.planoState.payload.allocation.parcels.savings = -50000;
            fixture.planoState.payload.pillars.savings.amount = -50000;
            await page.reload();
            await page.locator('.pl-composition-note--warn').waitFor();
            assert.ok((await page.locator('.pl-composition-note--warn').textContent()).includes(locale === 'en' ? 'withdrawn funded the month' : 'resgatados financiaram o mês'));
            assert.equal(await page.locator('.pl-composition-note--warn .prv').count(), 3);
            fixture.planoState.payload.allocation.incomeBasis = 100000;
            await page.reload();
            await page.locator('.pl-composition-note--deficit').waitFor();
            assert.ok((await page.locator('.pl-composition-note--deficit').textContent()).includes(locale === 'en' ? 'exceed base income' : 'passam da receita-base'));
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await assertNoOverflow(page);
            fixture.planoState.empty = true; fixture.state.horizonte.big4 = null;
            await page.reload();
            await page.locator('.pl-composition-unavailable').waitFor();
            assert.ok((await page.locator('.pl-composition-unavailable').textContent()).includes(locale === 'en' ? 'No base income' : 'Sem receita-base'));
            await page.waitForFunction(english => document.querySelector('#pl-b4h-summary')?.textContent.includes(english ? 'Not enough history' : 'Sem histórico'), locale === 'en');
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
        });
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => fixture.server.close(() => resolve(undefined))); }
});
