'use strict';
const setup = require('./_setup');

/**
 * A página do assistente servida pelo daemon de verdade: sobe só com os scripts
 * dela e não pré-carrega as outras telas antes de o app principal abrir.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { startTestServer } = require('./_http-helpers.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const config = require('../config/config.js');

test('assistente standalone abre sem erro e sem pré-carregar as outras telas', async () => {
  const { port, stop } = await startTestServer();
  const browser = await chromium.launch(chromiumLaunchOptions());
  try {
    fs.rmSync(setup.parametersFile(), { force: true });
    config.reloadParameters();
    const page = await browser.newPage();
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.context().on('request', request => requests.push(new URL(request.url()).pathname));
    await page.goto(`http://127.0.0.1:${port}/login`);
    await page.locator('#password').fill('testpass');
    await page.locator('button[type=submit]').click();
    await page.waitForURL('**/setup');
    await page.locator('#setup-content').waitFor({ state: 'visible' });
    // O aquecimento do router saía 1 s depois do init.
    await page.waitForTimeout(2000);

    assert.deepEqual(errors, []);
    assert.deepEqual(requests.filter(path => path.startsWith('/api/page/')), []);
    assert.equal(requests.includes('/api/config'), false);
    assert.equal(requests.includes('/static/dashboard.js'), false);
    assert.equal(requests.includes('/sw.js'), false, 'o precache das telas espera o app principal');
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
  } finally {
    await browser.close();
    await stop();
  }
});
