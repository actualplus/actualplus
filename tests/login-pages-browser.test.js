// @ts-check
'use strict';
require('./_setup');

/**
 * Telas de login e primeira senha com o HTML e os scripts reais servidos pelo
 * daemon: sonda de alcance com uma única requisição em andamento, região
 * dinâmica do aviso offline e envio da primeira senha que não se repete.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const config = require('../config/config');
const { startFrontendWithSecret } = require('./_initial-secret');

async function freePort() {
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  await new Promise(resolve => server.close(() => resolve(undefined)));
  return port;
}

test('login: sondagem única, rota leve e aviso offline em região dinâmica', async () => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_HOST = '127.0.0.1';
  process.env.FRONTEND_PORT = String(await freePort());
  config.reloadParameters();
  const { stop } = await startFrontendWithSecret();
  const browser = await launchShared(chromium);
  try {
    const page = await (await browser.newContext()).newPage();
    /** @type {string[]} */
    const probes = [];
    /** @type {Array<() => void>} */
    const pending = [];
    await page.route('**/api/ping', route => {
      probes.push('ping');
      pending.push(() => route.fulfill({ status: 200, body: '{"ok":true}' }));
    });
    await page.route('**/api/health', route => { probes.push('health'); return route.abort(); });
    await page.goto(`http://127.0.0.1:${config.frontend.port}/login`);
    await page.waitForFunction(() => document.readyState === 'complete');
    await page.evaluate(() => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('offline'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.deepEqual(probes, ['ping'], 'eventos durante a sondagem não abrem outra; só a rota leve é usada');
    const live = await page.locator('#offline-msg').getAttribute('role');
    assert.equal(live, 'status', 'o aviso offline é uma região dinâmica persistente');
    pending.splice(0).forEach(release => release());
    await page.waitForFunction(() => document.getElementById('offline-msg')?.hidden === true);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => true);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(probes.length, 2, 'terminada a sondagem, a próxima é permitida');
  } finally { await browser.close(); await stop(); }
});

test('primeira senha: envio válido bloqueia o botão enquanto salva', async () => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_HOST = '127.0.0.1';
  process.env.FRONTEND_PORT = String(await freePort());
  config.reloadParameters();
  const { stop, secret } = await startFrontendWithSecret();
  const browser = await launchShared(chromium);
  try {
    const page = await (await browser.newContext()).newPage();
    const base = `http://127.0.0.1:${config.frontend.port}`;
    await page.goto(`${base}/login`);
    await page.locator('#password').fill(secret);
    await page.locator('#login-form button[type=submit]').click();
    await page.waitForURL('**/primeira-senha');
    const posts = [];
    await page.route('**/primeira-senha', route => {
      if (route.request().method() !== 'POST') return route.continue();
      posts.push(1);
      return new Promise(() => {});
    });
    await page.locator('#password').fill('senha-sintetica-teste-123');
    await page.locator('#confirm').fill('senha-sintetica-teste-123');
    // Com o POST pendente, o Chromium não responde a consultas à página: o estado
    // do botão é lido dentro do próprio envio, depois do handler do formulário.
    /** @type {(state: unknown) => void} */
    let report = () => {};
    const submitted = new Promise(resolve => { report = resolve; });
    await page.exposeFunction('reportSubmit', (/** @type {unknown} */ state) => report(state));
    await page.evaluate(() => window.addEventListener('submit', () => {
      const button = /** @type {HTMLButtonElement} */ (
        document.querySelector('#first-password-form button[type=submit]'));
      /** @type {any} */ (window).reportSubmit(
        { disabled: button.disabled, busy: button.getAttribute('aria-busy') });
    }));
    await page.locator('#first-password-form button[type=submit]').click({ noWaitAfter: true });
    assert.deepEqual(await submitted, { disabled: true, busy: 'true' });
    while (posts.length === 0) await new Promise(resolve => setTimeout(resolve, 20));
    await page.keyboard.press('Enter');
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(posts.length, 1, 'Enter durante o salvamento não reenvia');
  } finally { await browser.close(); await stop(); }
});

test('primeira senha: validação do cliente recusada não bloqueia o botão', async () => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_HOST = '127.0.0.1';
  process.env.FRONTEND_PORT = String(await freePort());
  config.reloadParameters();
  const { stop, secret } = await startFrontendWithSecret();
  const browser = await launchShared(chromium);
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`http://127.0.0.1:${config.frontend.port}/login`);
    await page.locator('#password').fill(secret);
    await page.locator('#login-form button[type=submit]').click();
    await page.waitForURL('**/primeira-senha');
    await page.locator('#password').fill('curta');
    await page.locator('#first-password-form button[type=submit]').click();
    assert.equal(await page.locator('#first-password-form button[type=submit]').isDisabled(), false);
  } finally { await browser.close(); await stop(); }
});
