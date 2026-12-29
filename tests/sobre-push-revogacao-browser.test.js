'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, loadWebScripts, installSharedFormatters } = require('./_web-harness.js');

const SOBRE_HTML = fs.readFileSync(path.join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');
const APP_CSS = path.join(__dirname, '..', 'web', 'app.css');
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const ENDPOINT = 'https://web.push.apple.com/este-aparelho';

/**
 * @param {import('playwright').Browser} browser
 * @param {{width?: number, test?: object, revoke?: object[]}} [env]
 */
async function mount(browser, env = {}) {
  const page = await browser.newPage({ userAgent: IPHONE_UA, viewport: { width: env.width || 390, height: 844 } });
  await page.setContent(`<body>${SOBRE_HTML}</body>`);
  await page.addStyleTag({ path: APP_CSS });
  await page.evaluate(({ e, endpoint }) => {
    const w = /** @type {any} */ (window);
    w.__calls = [];
    w.PushManager = function () {};
    w.Notification = { permission: 'granted' };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      ready: Promise.resolve({ pushManager: { getSubscription: async () => ({ endpoint }) } }),
      addEventListener: () => {},
    } });
    w.initPullToRefresh = () => {};
    w.confirmDialog = async () => true;
    w.clearLocalData = async () => { w.__cleared = true; };
    window.fetch = async (url, opts) => {
      w.__calls.push({ url: String(url), body: opts?.body ?? null });
      let body = { ok: true };
      if (String(url).startsWith('/api/push/config')) body = { ok: true, enabled: true, subscribed: true };
      if (String(url) === '/api/push/test') body = e.test || { ok: true, sent: 1, failed: 0 };
      if (String(url) === '/api/sessions/revoke-all') body = e.revoke.shift();
      return /** @type {any} */ ({ ok: true, status: 200, json: async () => body, text: async () => '' });
    };
  }, { e: env, endpoint: ENDPOINT });
  await installSharedFormatters(page);
  await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
  await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
  await page.waitForFunction(() => document.getElementById('sb-push').textContent !== '—');
  return page;
}

/** Clique pelo DOM: fora do shell o scroller não tem altura. */
const click = (page, id) => page.evaluate(i => /** @type {HTMLElement} */ (document.getElementById(i)).click(), id);
const focused = page => page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).dataset.menu ?? null);

test('Sobre: teste de push, revogação parcial e teclado do menu', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    for (const { sent, label } of [{ sent: 1, label: 'Enviado!' }, { sent: 0, label: 'Não enviou' }]) {
      await t.test(`teste de push manda o endpoint deste aparelho e mostra "${label}"`, async () => {
        const page = await mount(browser, { test: { ok: true, sent, failed: 1 - sent } });
        await click(page, 'sb-push-test');
        await page.waitForFunction(l => document.getElementById('sb-push-test').textContent === l, label);

        const call = await page.evaluate(() => /** @type {any} */ (window).__calls.find(c => c.url === '/api/push/test'));
        assert.deepEqual(JSON.parse(call.body), { endpoint: ENDPOINT });
        await page.close();
      });
    }

    await t.test('revogação parcial: avisa, fica na tela e a nova tentativa chama de novo', async () => {
      const partial = { ok: true, pushCleared: false };
      const page = await mount(browser, { revoke: [partial, partial] });
      await click(page, 'sb-revoke-all');
      await page.waitForFunction(() => !document.getElementById('sb-revoke-status').hidden);

      const seen = await page.evaluate(() => ({
        text: document.getElementById('sb-revoke-status').textContent,
        button: document.getElementById('sb-revoke-all').textContent,
        cleared: Boolean(/** @type {any} */ (window).__cleared),
      }));
      assert.match(seen.text, /não foi possível desativar as notificações push/i);
      assert.equal(seen.button, 'Tentar de novo');
      assert.equal(seen.cleared, false, 'a sessão segue neste aparelho para repetir');

      await click(page, 'sb-revoke-all');
      await page.waitForFunction(() => /** @type {any} */ (window).__calls
        .filter(c => c.url === '/api/sessions/revoke-all').length === 2);
      await page.close();
    });

    await t.test('menu ⋯: setas movem o foco e dão a volta', async () => {
      const page = await mount(browser, { width: 1440 });
      await click(page, 'sb-more');
      assert.equal(await focused(page), 'detalhes');
      for (const [key, expected] of [['ArrowDown', 'registros'], ['ArrowDown', 'detalhes'], ['ArrowUp', 'registros']]) {
        await page.keyboard.press(key);
        assert.equal(await focused(page), expected, key);
      }
      await page.close();
    });

    await t.test('menu ⋯ no celular: item oculto não entra na volta', async () => {
      const page = await mount(browser);
      await click(page, 'sb-more');
      await page.keyboard.press('ArrowDown');
      assert.equal(await focused(page), 'detalhes');
      await page.close();
    });

    await t.test('menu ⋯ fecha ao sair com Tab e as setas não puxam o foco de fora', async () => {
      const page = await mount(browser, { width: 1440 });
      await click(page, 'sb-more');
      assert.equal(await focused(page), 'detalhes');
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-menu') === 'registros');
      assert.equal(await page.locator('#sb-menu').isVisible(), true, 'Tab dentro do menu o mantém aberto');
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => document.getElementById('sb-menu').hidden);
      assert.equal(await page.locator('#sb-menu').isVisible(), false, 'Tab fechou o menu ao sair');
      assert.equal(await focused(page), null, 'o foco saiu do menu');
      await page.keyboard.press('ArrowDown');
      assert.equal(await focused(page), null, 'seta fora do menu não puxa o foco de volta');

      await click(page, 'sb-more');
      assert.equal(await focused(page), 'detalhes');
      await page.keyboard.press('Shift+Tab');
      await page.waitForFunction(() => document.getElementById('sb-menu').hidden);
      assert.equal(await page.locator('#sb-menu').isVisible(), false, 'Shift+Tab fechou o menu');
      assert.equal(await focused(page), null, 'o foco não ficou em item escondido');
      await page.close();
    });
  } finally {
    await browser.close();
  }
});
