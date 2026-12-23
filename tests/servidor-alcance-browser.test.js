'use strict';
// @ts-check
require('./_setup');

/**
 * Alcance do servidor (web/app.js, web/lib/cache.js, web/login.js): o aparelho
 * com rede e o servidor fora — Wi-Fi sem a VPN — tem que acender o aviso. Até
 * 01/10/2026 tudo decidia por `navigator.onLine`, que nesse caso diz `true`, e o
 * app mostrava o dado guardado sem aviso nenhum.
 *
 * O Playwright mantém `navigator.onLine === true` enquanto a rota de
 * `/api/health` é abortada ou pendurada: é exatamente o caso relatado.
 * Roda no Chromium e, se o binário existir, no WebKit (o app é usado no iPhone).
 * Ponta a ponta: o fetch abortado de verdade acende e apaga o aviso. Os tetos
 * (6 s, 5 s, 15 s), o 503, o Offline, as buscas e a tela de login estão em
 * servidor-alcance.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

const BANNER = '#offline-banner';

/** @param {import('node:test').TestContext} t */
async function startServer(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  return `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
}

/** @param {import('playwright').Page} page */
async function bannerText(page) {
  return page.evaluate(sel => {
    const el = document.querySelector(sel);
    return el && el.hasAttribute('data-visible') ? el.textContent : null;
  }, BANNER);
}

/**
 * Simula a volta ao PWA suspenso: o iOS dispara `visibilitychange` ao reabrir.
 * @param {import('playwright').Page} page
 */
async function reopen(page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

/**
 * @param {import('playwright').BrowserType} type
 * @param {import('node:test').TestContext} t
 */
async function launchOrSkip(type, t) {
  try {
    const browser = type === chromium
      ? await launchShared(type, chromiumLaunchOptions())
      : await launchShared(type, { headless: true });
    t.after(() => browser.close());
    return browser;
  } catch (e) {
    t.skip(`${type.name()} indisponível: ${/** @type {Error} */ (e).message.split('\n')[0]}`);
    return null;
  }
}

for (const type of [chromium, webkit]) {
  const nome = type.name();

  test(`ALCANCE (${nome}): rede ligada e servidor fora acende o aviso; a volta apaga`, async t => {
    const browser = await launchOrSkip(type, t);
    if (!browser) return;
    const base = await startServer(t);
    const page = await browser.newPage();
    // Servidor fora é o /api/* inteiro fora: uma resposta de dados prova o servidor.
    let fora = true;
    await page.route('**/api/**', route => (fora ? route.abort() : route.fallback()));

    await page.goto(`${base}/dashboard`);
    await page.waitForFunction(sel => document.querySelector(sel)?.hasAttribute('data-visible'),
      BANNER);
    assert.equal(await page.evaluate(() => navigator.onLine), true,
      'premissa: o aparelho tem rede');
    assert.match(String(await bannerText(page)), /^Sem conexão com o servidor/);
    assert.equal(await page.evaluate(() => serverReachable()), false);

    fora = false;
    await reopen(page);
    await page.waitForFunction(sel => !document.querySelector(sel)?.hasAttribute('data-visible'),
      BANNER);
    assert.equal(await page.evaluate(() => serverReachable()), true);
  });
}
