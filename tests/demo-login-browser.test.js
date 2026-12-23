// @ts-check
'use strict';
// Login do modo demonstração: o bloco com a senha fixa aparece acima do campo,
// o botão "Preencher" só copia a senha (não envia) e o layout segue sem
// estouro em desktop e no iPhone WebKit. Fora do demo o bloco não existe — o
// teste HTTP de `demo-modo.test.js` cobre esse caso.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const AxeBuilder = require('@axe-core/playwright').default;
const { chromium, webkit } = require('playwright');

process.env.ACTUALPLUS_DEMO = '1';

const { startTestServer } = require('./_http-helpers.js');
const { DEMO_PASSWORD } = require('../lib/demo.js');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');

test('login do demo: senha em destaque e botão que preenche o campo', async t => {
  const server = await startTestServer();
  const base = `http://127.0.0.1:${server.port}`;
  try {
    for (const [name, engine, viewport] of /** @type {Array<[string, import('playwright').BrowserType, import('playwright').ViewportSize]>} */ ([
      ['desktop', chromium, DESKTOP_VIEWPORT],
      ['mobile', webkit, IPHONE_VIEWPORT],
    ])) {
      await t.test(name, async subtest => {
        let browser;
        try {
          browser = await launchShared(engine, engine === webkit ? { headless: true } : chromiumLaunchOptions());
        } catch (error) {
          if (name !== 'mobile') throw error;
          subtest.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
          return;
        }
        try {
          const context = await browser.newContext({
            viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile',
          });
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(base + '/login');

          const bloco = page.locator('.demo-access');
          assert.equal(await bloco.count(), 1);
          assert.equal(await page.locator('.demo-access-password').textContent(), DEMO_PASSWORD);
          const preencher = page.getByRole('button', { name: 'Preencher', exact: true });
          assert.equal(await preencher.count(), 1);
          assert.ok(((await preencher.boundingBox())?.height || 0) >= 44, 'alvo de toque do botão abaixo de 44px');

          const blocoBox = await bloco.boundingBox();
          const campoBox = await page.locator('#password').boundingBox();
          assert.ok(blocoBox && campoBox && blocoBox.y < campoBox.y, 'bloco da senha precisa ficar acima do campo');

          assert.equal(await page.locator('#password').inputValue(), '');
          await preencher.click();
          assert.equal(await page.locator('#password').inputValue(), DEMO_PASSWORD);
          assert.equal(new URL(page.url()).pathname, '/login', 'preencher não pode enviar o formulário');
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

          const a11y = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
          assert.deepEqual(a11y.violations, []);
          assert.deepEqual(errors, []);
        } finally { await browser.close(); }
      });
    }
  } finally { await server.stop(); }
});
