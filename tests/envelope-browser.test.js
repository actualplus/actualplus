'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

test('browser: Forecast mantém contrato visual em Tracking e Envelope', async t => {
  const server = createFakeServer();
  await new Promise(resolve => /** @type {any} */ (server).listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;
  const base = `http://127.0.0.1:${port}`;
  const envelopeResponse = await fetch(`${base}/api/forecast?mode=envelope`);
  assert.equal(envelopeResponse.status, 200);
  const envelopePayload = await envelopeResponse.json();
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const mode of ['tracking', 'envelope']) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    if (mode === 'envelope') {
      await page.route('**/api/forecast*', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(envelopePayload),
      }));
    }
    await page.goto(`${base}/forecast`, { waitUntil: 'domcontentloaded' });
    await page.locator('#fc-content').waitFor({ state: 'visible', timeout: 15000 });
    const body = await page.locator('body').innerText();
    assert.doesNotMatch(body, /NaN|undefined/);
    if (mode === 'envelope') {
      assert.equal(await page.locator('#fc-mode-badge').textContent(), 'Envelope');
      assert.equal(await page.locator('#fc-base').isHidden(), true);
      assert.match(await page.locator('#fc-grade').innerText(), /Envelope mês a mês/i);
      assert.match(await page.locator('#fc-grade').innerText(), /A orçar/i);
      assert.match(await page.locator('#fc-grade').innerText(), /capacidade numérica é verificável apenas no mês em andamento/i);
      assert.match(await page.locator('#fc-grade').innerText(), /Plano Tracking preservado, mas inativo/i);
      assert.match(await page.locator('#fc-diverg').innerText(), /Capacidade|Gap/i);
      const fundedCells = page.locator('#fc-grade .grade-row--funded .grade-td');
      assert.notEqual((await fundedCells.nth(0).innerText()).trim(), '—');
      assert.equal((await fundedCells.nth(1).innerText()).trim(), '—');
      assert.match(await fundedCells.nth(1).getAttribute('data-tooltip'), /definida mês a mês/i);
    } else {
      assert.equal(await page.locator('#fc-mode-badge').isHidden(), true);
      // A referência de Tracking (Não alocado na outra base) mora no tooltip do
      // Não alocado, em bloco próprio: período e valor na composição; a
      // referência separada por linha em branco.
      const naoAlocadoTip = (await page.locator('#fc-grade .grade-row--total .grade-td').first()
        .getAttribute('data-tooltip')).replace(/\u00a0/g, ' ');
      const [composicao, referencia] = naoAlocadoTip.split('\n\n');
      assert.match(composicao, /^não alocado em .+\nvalor: [−+]?R\$ [\d.,]+$/);
      assert.match(referencia, /^(orçado|projetado): [−+]?R\$ [\d.,]+$/);
    }
    await page.close();
  }
});
