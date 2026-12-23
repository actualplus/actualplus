// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const config = require('../config/config');
const { startFrontendWithSecret } = require('./_initial-secret');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');

async function freePort() {
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  await new Promise(resolve => server.close(() => resolve(undefined)));
  return port;
}

test('criação de senha: desktop e WebKit mobile exibem formulário e concluem troca', async t => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_HOST = '127.0.0.1';
  process.env.FRONTEND_PORT = String(await freePort());
  config.reloadParameters();
  const { stop, secret } = await startFrontendWithSecret();
  try {
    for (const [name, engine, viewport] of [
      ['desktop', chromium, DESKTOP_VIEWPORT],
      ['mobile', webkit, IPHONE_VIEWPORT],
    ]) {
      await t.test(String(name), async subtest => {
        let browser;
        try { browser = await launchShared(/** @type {import('playwright').BrowserType} */ (engine)); }
        catch (error) { if (name !== 'mobile') throw error; subtest.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)'); return; }
        try {
          const context = await browser.newContext({ viewport: /** @type {any} */ (viewport), isMobile: name === 'mobile', hasTouch: name === 'mobile' });
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(`http://127.0.0.1:${config.frontend.port}/login`);
          await page.locator('#password').fill(secret);
          await page.getByRole('button', { name: 'Entrar', exact: true }).click();
          await page.waitForURL('**/primeira-senha');
          assert.equal(await page.title(), 'Actual+ — Criar senha');
          assert.equal(await page.getByRole('heading', { name: 'Crie sua senha' }).count(), 1);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          for (const selector of ['#password', '#confirm', 'button[type=submit]']) {
            assert.ok((await page.locator(selector).boundingBox()).height >= 44);
          }
          if (name === 'mobile') {
            await page.locator('#password').fill('senha-sintetica-teste-123');
            await page.locator('#confirm').fill('outra-senha-sintetica');
            await page.getByRole('button', { name: 'Salvar senha e continuar' }).click();
            await page.getByRole('alert').filter({ hasText: 'As senhas não coincidem' }).waitFor();
            await page.locator('#password').fill('senha-sintetica-teste-123');
            await page.locator('#confirm').fill('senha-sintetica-teste-123');
            await page.getByRole('button', { name: 'Salvar senha e continuar' }).click();
            await page.waitForURL('**/setup');
            assert.equal(config.frontend.mustChangePassword, false);
          }
          assert.deepEqual(errors, []);
        } finally { await browser.close(); }
      });
    }
  } finally { await stop(); }
});
