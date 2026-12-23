// @ts-check
'use strict';
require('./_setup');

// <select> do design system no WebKit: a regra CSS contra o markup real.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss } = require('./_web-harness.js');

test('T41 — select.cfg-input/.trx-select/.uncat-select pintam --surface2 no WebKit', async t => {
  // O defeito de P1 só aparece no motor do iPhone: no Chromium um <select> sem
  // `appearance` já herda o tema do sistema operacional Linux/CI, que por
  // acaso não é branco. Só o WebKit prova o conserto no motor que tem o bug.
  // Marcação isolada (não a SPA real) pelo mesmo motivo do teste WebKit de
  // plano-browser.test.js: cada select canônico vive atrás de uma aba/grupo
  // que só entra no DOM quando ativo, e o que este teste mede é a regra CSS
  // contra o markup real, não o roteamento da página.
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());

  await page.setContent(`
    <select class="trx-select sel"><option>a</option></select>
    <select class="uncat-select sel"><option>a</option></select>
    <select class="cfg-input sel"><option>a</option></select>
  `);
  await addAppCss(page);

  for (const sel of ['select.trx-select', 'select.uncat-select', 'select.cfg-input']) {
    const cor = await page.locator(sel).evaluate(el => getComputedStyle(el).backgroundColor);
    assert.equal(cor, 'rgb(22, 29, 46)',
      `${sel} pinta ${cor} no WebKit — esperado --surface2 rgb(22, 29, 46)`);
  }
});
