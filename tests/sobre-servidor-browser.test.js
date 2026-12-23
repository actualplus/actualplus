'use strict';
require('./_setup');

const { test } = require('node:test');
const { launchShared } = require('./_browser-pool.js');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadWebScripts, installSharedFormatters } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

const SOBRE_HTML = fs.readFileSync(
  path.join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');
const APP_CSS = path.join(__dirname, '..', 'web', 'app.css');

// Com o Actual+ no cloud e o Actual Budget no local, o Sobre diz qual máquina
// atendeu, quanto este aparelho leva até ela e quanto ela leva até o Actual.
test('Sobre: servidor, resposta deste aparelho e tempo até o Actual no iPhone', async (t) => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  try {
    const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
    await page.setContent('<head><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"></head>'
      + `<body>${SOBRE_HTML}</body>`);
    await page.addStyleTag({ path: APP_CSS });
    await page.evaluate(() => {
      const DIAG = {
        ok: true, version: '1.0.0', uptime: 60, host: 'cloud',
        abServerUrl: 'https://actual.example.com',
        actualProbe: { ok: true, ms: 912, at: new Date().toISOString() },
        syncWindows: [7, 13, 19, 22],
      };
      /** @type {any} */ (window).initPullToRefresh = () => {};
      window.fetch = async (url) => {
        const u = String(url);
        await new Promise(r => setTimeout(r, 5));
        return /** @type {any} */ ({
          ok: true, status: 200,
          json: async () => (u === '/api/diagnostics' ? DIAG : { ok: true }),
          text: async () => '{"ok":true}',
        });
      };
    });
    await installSharedFormatters(page);
    await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
    await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
    // A latência é medida ao abrir os Detalhes técnicos.
    await page.click('#sb-more');
    await page.click('[data-menu="detalhes"]');
    await page.waitForFunction(() => (document.getElementById('sb-rtt')?.textContent || '—') !== '—');

    assert.equal(await page.locator('#sb-host').textContent(), 'cloud');
    assert.match(await page.locator('#sb-rtt').textContent() || '', /^\d+ ms$/);
    assert.match(await page.locator('#sb-server').textContent() || '', /^912 ms às \d\d:\d\d$/);
    assert.equal(await page.locator('#sb-actual-host').textContent(), 'actual.example.com');
    // O rótulo não pode quebrar em duas linhas por falta de espaço (a 390px ele
    // ficou espremido quando o valor levava o endereço inteiro).
    const rotulo = page.locator('.sobre-row:has(#sb-server) .sobre-label');
    const alt = await rotulo.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
    assert.ok(alt < 1.5, `rótulo "Conexão Actual" quebrou em ${alt.toFixed(1)} linhas`);
    const vaza = await page.evaluate(() =>
      [...document.querySelectorAll('#sb-home .sobre-row')].some(el => el.scrollWidth > el.clientWidth + 1));
    assert.equal(vaza, false, 'alguma linha do cartão transborda a 390px');
    await page.close();
  } finally {
    await browser.close();
  }
});
