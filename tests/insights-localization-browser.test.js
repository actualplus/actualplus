// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const {
  ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters,
  installDomStubs, loadWebScripts, assertNoOverflow,
} = require('./_web-harness.js');
const { buildWeekendFixture } = require('../tools/screenshots/weekend-fixture.js');
const { buildMoneyCostFixture } = require('../tools/screenshots/money-cost-fixture.js');
const { buildRecurringFixture } = require('../tools/screenshots/recurring-fixture.js');
const { buildOutliersFixture } = require('../tools/screenshots/outliers-fixture.js');
const { buildSpendFreeFixture } = require('../tools/screenshots/spend-free-fixture.js');
const { buildDebtReserveFixture } = require('../tools/screenshots/debt-reserve-fixture.js');

const NOW = new Date('2026-06-12T14:00:00');

/** @param {import('playwright').Page} page @param {'en'|'pt-BR'} locale @param {string} [failUrl] */
async function renderInsights(page, locale, failUrl) {
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'insights.html'), 'utf8');
  const { createLocaleContext } = require('../lib/i18n.js');
  const { localizeTemplate } = require('../lib/localized-template.js');
  await page.setContent(`<main id="root">${localizeTemplate(partial, createLocaleContext(locale))}</main>`);
  await addAppCss(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
  await installLocale(page, locale);
  await installSharedFormatters(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    for (const name of ['monthLabel', 'fmtDayMonth', 'fmtDateFull', 'fmtDateTime', 'fmtPercent',
      'fmtPoints', 'fmtMultiple', 'fmtBRL']) {
      w[name] = w.Locale.fmt[name];
    }
    w.Fmt = w.Locale.fmt;
  });
  await installDomStubs(page);
  await loadWebScripts(page, ['charts.js']);
  await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'chart.umd.min.js') });
  const payloads = {
    '/api/insights/finais-de-semana': buildWeekendFixture(NOW),
    '/api/insights/custo-do-dinheiro': buildMoneyCostFixture(NOW),
    '/api/insights/recorrencias': buildRecurringFixture(NOW),
    '/api/insights/fora-do-padrao': buildOutliersFixture(NOW),
    '/api/insights/dias-sem-gasto': buildSpendFreeFixture(NOW),
    '/api/insights/divida-ou-reserva': buildDebtReserveFixture(NOW),
  };
  await page.evaluate(({ data, fail }) => {
    /** @type {any} */ (window).cachedFetch = async url => {
      if (String(url) === fail) throw new Error('offline');
      return { data: data[String(url)], ok: true };
    };
  }, { data: payloads, fail: failUrl });
  await loadWebScripts(page, ['insights-model.js']);
  await loadWebScripts(page, ['insights.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.insights.init(document.getElementById('root')));
  await page.locator('#ins-content').waitFor({ state: 'visible', timeout: 15000 });
  if (failUrl) await page.locator('[data-card-retry]').first().waitFor({ timeout: 15000 });
  else await page.locator('#ins-custo-dinheiro .kv-row').first().waitFor({ timeout: 15000 });
}

test('INSIGHTS: inglês traduz cartões, tabelas, método e escada, sem perder valores', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await renderInsights(page, 'en');
  assert.equal((await page.locator('#ins-head .phead-month').innerText()).trim(), 'Insights');
  assert.match(await page.locator('#ins-finais-semana').innerText(), /Guilt-free spending on weekends/i);
  assert.equal(await page.locator('#ins-finais-semana').getAttribute('aria-label'), 'Guilt-free spending on weekends');
  assert.match(await page.locator('#weekend-canvas').getAttribute('aria-label') ?? '', /Guilt-free spending from Friday to Sunday/);
  assert.match(await page.locator('#ins-finais-semana').innerText(), /Complete weekend/i);
  assert.match(await page.locator('#ins-finais-semana').innerText(), /Guilt-free spending/i);
  assert.match(await page.locator('#ins-custo-dinheiro').innerText(), /Cost of money · 12 months/i);
  assert.match(await page.locator('#ins-custo-dinheiro').innerText(), /Overdraft and late-payment interest/i);
  assert.match(await page.locator('#ins-custo-dinheiro').innerText(), /How it is calculated/i);
  assert.match(await page.locator('#ins-divida-reserva').innerText(), /Debt or Emergency fund · payoff order/i);
  assert.match(await page.locator('#ins-divida-reserva').innerText(), /Revolving credit/i);
  assert.match(await page.locator('#ins-divida-reserva').innerText(), /Simulate an extra amount/i);
  assert.match(await page.locator('#ins-recorrencias').innerText(), /Recurring payments/i);
  assert.match(await page.locator('#ins-fora-do-padrao').innerText(), /Atypical purchases · 30 days/i);
  assert.match(await page.locator('#ins-dias-sem-gasto').innerText(), /Days without guilt-free spending/i);
  assert.equal(await page.locator('#ins-custo-dinheiro .ins-table caption').first().textContent(),
    'Cost of money entries in Jun/26');
  assert.match(await page.locator('#ins-custo-dinheiro .ins-table thead').first().textContent() ?? '',
    /DateDescriptionValue/);
  assert.doesNotMatch(await page.locator('#ins-content').innerText(),
    /Gasto livre nos finais de semana|Custo do dinheiro|Dívida ou Reserva|Como é calculado|Tentar novamente/);
  assert.doesNotMatch(await page.locator('#ins-content').innerText(), /\{\{/);
  await assertNoOverflow(page, { label: 'Insights en desktop' });
});

test('INSIGHTS: pt-BR mantém os rótulos de hoje', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderInsights(page, 'pt-BR');
  assert.match(await page.locator('#ins-finais-semana').innerText(), /Gasto livre nos finais de semana/i);
  assert.match(await page.locator('#ins-custo-dinheiro').innerText(), /Custo do dinheiro · 12 meses/i);
  assert.match(await page.locator('#ins-divida-reserva').innerText(), /Dívida ou Reserva · ordem de destino/i);
  assert.match(await page.locator('#ins-custo-dinheiro').innerText(), /Como é calculado/i);
  assert.doesNotMatch(await page.locator('#ins-content').innerText(), /\{\{/);
  await assertNoOverflow(page, { label: 'Insights pt-BR iPhone' });
});

test('INSIGHTS: erro de um card em inglês no iPhone mostra a mensagem localizada e não vaza crase', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderInsights(page, 'en', '/api/insights/custo-do-dinheiro');
  const card = page.locator('#ins-custo-dinheiro');
  assert.match(await card.innerText(), /Could not load the cost of money\./);
  assert.match(await card.innerText(), /Try again/);
  assert.doesNotMatch(await card.innerText(), /Não foi possível|Tentar novamente/);
  await assertNoOverflow(page, { label: 'Insights en iPhone erro' });
});

test('INSIGHTS: inglês no WebKit do iPhone cabe e mantém os rótulos', async t => {
  try { await (await webkit.launch({ headless: true })).close(); }
  catch { t.skip('WebKit indisponível'); return; }
  const browser = await webkit.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await renderInsights(page, 'en');
  assert.match(await page.locator('#ins-finais-semana').innerText(), /Guilt-free spending on weekends/i);
  await assertNoOverflow(page, { label: 'Insights en WebKit iPhone' });
});
