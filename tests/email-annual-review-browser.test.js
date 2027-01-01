'use strict';
require('./_setup');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { annualReviewFixture } = require('./_annual-review-fixture.js');
const { buildAnnualReviewDocument } = require('../email/annual-review.js');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { baseParameters, writeParameters } = require('./_setup');
const { readForEditor } = require('../config/config-editor.js');

const OUT = process.env.ANNUAL_REVIEW_QA_OUT;
const NOW = new Date('2027-01-06T10:00:00-03:00');
const STAMP = '2027-01-06T12:45:00.000Z';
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
      Object.assign(params.email, {
        smtpHost: 'smtp.example.test', smtpUser: 'teste@example.test',
        smtpPass: 'senha-ficticia', to: 'destino@example.test',
      });
      params.notify.annual = 'email';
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
      const resends = [];
      await page.route('**/api/email-resend', route => {
        const request = route.request();
        resends.push({ method: request.method(), body: request.postDataJSON() });
        return route.fulfill({ json: { ok: true, queued: true } });
      });

      await gotoQuiet(page, base + '/configuracao');
      await page.getByRole('button', { name: 'Avisos', exact: true }).click();
      const annual = page.locator('[data-channel-path="notify.annual"]');
      assert.equal(await annual.isChecked(), true);
      assert.equal(await page.locator('[data-send-annual]').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (OUT) await page.locator('.cfg-mx').screenshot({ path: path.join(OUT, `configuracao-${scenario}-${width}.png`) });
      await annual.uncheck();
      assert.equal(await page.locator('#cfg-save').isEnabled(), true);
      assert.equal(await annual.isChecked(), false);
      await annual.check();
      assert.equal(await annual.isChecked(), true);
      assert.deepEqual(resends, []);

      await gotoQuiet(page, base + '/sobre');
      await page.locator('#sb-state:not([hidden])').waitFor();
      const stamp = page.locator('#sb-annual');
      assert.equal((await stamp.innerText()) === '—', !filled);
      if (filled) assert.equal(await stamp.getAttribute('data-tooltip'), '09:45');
      assert.equal(await page.locator('#sb-resend-email option[value="annual"]').textContent(), 'Revisão anual');
      await page.locator('#sb-resend-email').selectOption('annual');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (OUT) await page.locator('#sb-emails').screenshot({ path: path.join(OUT, `sobre-${scenario}-${width}.png`) });
      await page.getByRole('button', { name: 'Reenviar', exact: true }).click();
      await page.getByText('Reenviando Revisão anual…', { exact: true }).waitFor();
      assert.deepEqual(resends, [{ method: 'POST', body: { email: 'annual' } }]);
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

for (const engine of [chromium, webkit]) {
  test(`e-mail da Revisão anual · ${engine.name()} · 390 e 1440 px`, async t => {
    const browser = await launchShared(engine, engine === chromium ? chromiumLaunchOptions() : { headless: true });
    t.after(() => browser.close());
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      for (const empty of [false, true]) {
        const scenario = empty ? 'vazio' : 'cheio';
        const { html } = buildAnnualReviewDocument(annualReviewFixture({ empty, workTrips: true }));
        await page.setContent(html);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, scenario);
        if (empty) {
          assert.equal(await page.getByText('Ainda não há lançamentos no período.', { exact: true }).isVisible(), true);
        } else {
          const monthly = page.getByRole('columnheader', { name: 'Caixa', exact: true }).locator('xpath=ancestor::table[1]');
          assert.equal(await monthly.getByRole('columnheader').count(), 5);
          assert.equal(await monthly.getByRole('row').count(), 13);
          assert.equal(await monthly.evaluate(table => [...table.querySelectorAll('th, td')].every(cell => {
            const { left, right } = cell.getBoundingClientRect();
            return left >= 0 && right <= innerWidth && cell.scrollWidth <= cell.clientWidth + 1;
          })), true, 'Todas as colunas mensais cabem na tela');
          for (const month of ['Jan/2024', 'Dez/2024']) {
            assert.equal(await page.getByRole('cell', { name: month, exact: true }).isVisible(), true);
          }
          assert.equal(await page.getByText('Leitura do ano', { exact: true }).isVisible(), true);
        }
        if (OUT) await page.screenshot({ path: path.join(OUT, `email-${engine.name()}-${scenario}-${width}.png`), fullPage: true });
      }
      await page.close();
    }
  });
}
