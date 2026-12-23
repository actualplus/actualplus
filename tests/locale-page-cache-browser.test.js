// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const ROOT = path.join(__dirname, '..');

test('cached More template relocalizes legacy data-locale nodes', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<!doctype html><html lang="pt-BR"><body></body></html>');
  await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'i18next.min.js') });
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'i18n-shared.js') });
  await page.addScriptTag({ content: require('../lib/i18n.js').browserResources() });
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
  await page.evaluate(() => { /** @type {any} */ (window).ActualConfirmedLocale = 'en'; });
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'locale.js') });

  const template = `<nav class="mais-nav" aria-label="Outras áreas do Actual+">
    <h2 class="sec-title" data-locale-text="navigation:sections.daily">Dia a dia</h2>
    <a href="/agendamentos" class="mais-link"><span class="mais-lbl" data-locale-text="navigation:pages.agendamentos">Agendamentos</span>
    <span class="mais-sub" data-locale-text="navigation:descriptions.agendamentos">Tudo o que está agendado no Actual</span></a>
  </nav>`;
  const html = await page.evaluate(value => /** @type {any} */ (window).Locale.pageHtml({ template: value, locale: 'pt-BR' }), template);
  assert.match(html, />Schedules</);
  assert.match(html, />Everything scheduled in Actual and its monthly cost</);
  assert.doesNotMatch(html, />Agendamentos<|Tudo o que está agendado/);
});
