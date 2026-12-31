'use strict';
require('./_setup');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { baseParameters, writeParameters } = require('./_setup');
const { readForEditor } = require('../config/config-editor.js');

const OUT = process.env.ANNUAL_REVIEW_QA_OUT;
const NOW = new Date('2027-01-06T10:00:00-03:00');
const STAMP = '2027-01-06T01:01:00.000Z';
let server;
let base;

before(async () => {
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  server = createFakeServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  base = `http://127.0.0.1:${address.port}`;
});
after(() => server?.close());

for (const width of [390, 1440]) {
  for (const filled of [true, false]) {
    const scenario = filled ? 'cheio' : 'vazio';
    test(`Revisão anual nas Configurações e em Sobre · ${scenario} · ${width}px`, async t => {
      const browser = await launchShared(chromium, chromiumLaunchOptions());
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, locale: 'pt-BR', colorScheme: 'dark' });
      await page.clock.install({ time: NOW });

      const params = baseParameters();
      if (filled) Object.assign(params.email, {
        smtpHost: 'smtp.example.test', smtpUser: 'teste@example.test',
        smtpPass: 'senha-ficticia', to: 'destino@example.test',
      });
      params.notify.annual = filled ? 'email' : 'off';
      writeParameters(params);
      await page.route('**/api/config', route => route.fulfill({ json: {
        ok: true, ...readForEditor(), financialProfiles: {}, pendingAccounts: [], consentHealth: [], nextSteps: null,
      } }));
      await page.route('**/api/config/sources', route => route.fulfill({ json: {
        ok: true, available: filled, accounts: [], groups: [], categories: [],
      } }));
      await page.route('**/api/config/llm-models', route => route.fulfill({ json: { available: false, models: [] } }));
      await page.route('**/api/diagnostics', async route => {
        const response = await route.fetch();
        const diag = await response.json();
        const stamps = Object.fromEntries(Object.keys(diag).filter(key => key.startsWith('last'))
          .map(key => [key, filled ? diag[key] : null]));
        await route.fulfill({ json: { ...diag, ...stamps, lastAnnualReviewEmail: filled ? STAMP : null } });
      });
      await page.route('**/api/email-resend', route => route.fulfill({ json: { ok: true, queued: true } }));

      await gotoQuiet(page, base + '/configuracao');
      await page.getByRole('button', { name: 'Avisos', exact: true }).click();
      const annual = page.locator('[data-channel-path="notify.annual"]');
      assert.equal(await annual.isChecked(), filled);
      const manual = page.getByRole('button', { name: 'Enviar Revisão anual', exact: true });
      assert.equal(await manual.isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (OUT) await manual.locator('xpath=ancestor::section').screenshot({ path: path.join(OUT, `configuracao-${scenario}-${width}.png`) });
      await annual.setChecked(!filled);
      assert.equal(await page.locator('#cfg-save').isEnabled(), true);
      await annual.setChecked(filled);
      if (filled) {
        const sent = page.waitForRequest(request => request.url().endsWith('/api/email-resend'));
        await manual.click();
        assert.deepEqual((await sent).postDataJSON(), { email: 'annual' });
      }

      await gotoQuiet(page, base + '/sobre');
      await page.locator('#sb-state:not([hidden])').waitFor();
      const stamp = page.locator('#sb-annual');
      assert.equal((await stamp.innerText()) === '—', !filled);
      assert.equal(await page.locator('#sb-resend-email option[value="annual"]').textContent(), 'Revisão anual');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (OUT) await page.locator('#sb-emails').screenshot({ path: path.join(OUT, `sobre-${scenario}-${width}.png`) });
    });
  }
}

test('o link do relatório abre o histórico encerrado em dezembro do ano do e-mail', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install({ time: NOW });
  const yearRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/relatorios/historico');
  await gotoQuiet(page, base + '/relatorios?month=2025-12#rel-grade');
  assert.equal(new URL((await yearRequest).url()).searchParams.get('month'), '2025-12');
});
