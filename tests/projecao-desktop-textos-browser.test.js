'use strict';
require('./_setup');

// PROJEÇÃO: verbo conforme o ponteiro, primeiro ponto do patrimônio nomeado,
// Total das parcelas sem paginação numa janela de 12 meses e eixo sem inclinar.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast } = require('./_forecast-harness.js');

async function abrir(t, contexto, opts) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage(contexto);
  await renderForecast(page, { realCss: true, localize: true, ...opts });
  return page;
}

/** @type {[string, any, RegExp][]} */
const PONTEIROS = [
  ['ponteiro fino', { viewport: { width: 1440, height: 900 } }, /^Clique em uma categoria/m],
  ['toque', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, /^Toque em uma categoria/m],
];
for (const [nome, contexto, verbo] of PONTEIROS) {
  test(`PROJEÇÃO: a nota da grade fala a língua do ponteiro (${nome})`, async t => {
    const page = await abrir(t, contexto);
    const texto = await page.evaluate(() => document.getElementById('root').textContent);
    assert.match(texto.replace(/(Clique|Toque) em uma/, '\n$1 em uma'), verbo);
  });
}

test('PROJEÇÃO: 8 meses de parcelas cabem numa página e o total diz que é geral', async t => {
  const page = await abrir(t, { viewport: { width: 1440, height: 900 } },
    { parcelas: { months: 8, perMonth: 2 } });
  const card = page.locator('#fc-installments');
  assert.equal(await card.locator('[data-inst-index]').count(), 8);
  assert.equal(await card.locator('.ins-pagination').count(), 0);
  assert.match(await card.locator('.dtable-row--total').innerText(), /^\s*Total geral/);
});
