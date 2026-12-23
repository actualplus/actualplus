'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, loadWebScripts } = require('./_web-harness.js');

/** @param {(page: import('playwright').Page) => Promise<void>} fn */
async function withPage(fn) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage();
    await page.setContent('<main><button id="opener" type="button">Abrir</button></main>');
    await addAppCss(page);
    await loadWebScripts(page, ['lib/confirm.js', 'lib/dialog.js']);
    await fn(page);
  } finally { await browser.close(); }
}

/** Abre um diálogo de 200x100 no centro, com um botão e um campo. @param {string} optsSource */
async function abrir(page, optsSource = '{}') {
  await page.evaluate(source => {
    const w = /** @type {any} */ (window);
    const dlg = document.createElement('dialog');
    dlg.id = 'dlg';
    dlg.style.cssText = 'width:200px;height:100px;padding:0';
    dlg.innerHTML = '<button type="button" id="primeiro">um</button><input id="campo">';
    document.body.appendChild(dlg);
    w.__fechou = 0;
    const extra = new Function('return (' + source + ')')();
    const binding = w.bindDialog(dlg, {
      opener: document.getElementById('opener'),
      onClose: () => { w.__fechou++; },
      ...extra,
    });
    w.__binding = binding;
    binding.show();
  }, optsSource);
}

/** O evento `close` chega depois de `open` sumir: espera o foco em vez de ler na hora. */
const focoNoAbridor = (/** @type {import('playwright').Page} */ page) =>
  page.waitForFunction(() => document.activeElement?.id === 'opener', null, { timeout: 2000 }).then(() => true, () => false);

test('bindDialog: Esc fecha, devolve o foco ao abridor e chama onClose uma vez', async () => {
  await withPage(async page => {
    await abrir(page);
    assert.equal(await page.locator('#dlg[open]').count(), 1);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#dlg[open]'));
    assert.equal(await focoNoAbridor(page), true);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fechou), 1);
  });
});

test('bindDialog: clique fora fecha só com closeOnBackdrop e devolve o foco ao abridor', async () => {
  await withPage(async page => {
    await abrir(page, '{ closeOnBackdrop: true }');
    await page.mouse.click(2, 2);
    await page.waitForFunction(() => !document.querySelector('#dlg[open]'));
    assert.equal(await focoNoAbridor(page), true);
  });
  await withPage(async page => {
    await abrir(page);
    await page.mouse.click(2, 2);
    assert.equal(await page.locator('#dlg[open]').count(), 1, 'sem closeOnBackdrop o clique fora não fecha');
  });
});

test('bindDialog: clique dentro da caixa não fecha', async () => {
  await withPage(async page => {
    await abrir(page, '{ closeOnBackdrop: true }');
    await page.locator('#campo').click();
    assert.equal(await page.locator('#dlg[open]').count(), 1);
  });
});

test('bindDialog: initialFocus recebe o foco ao abrir', async () => {
  await withPage(async page => {
    await abrir(page, "{ initialFocus: '#campo' }");
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'campo');
  });
});

test('bindDialog: close() limpa na hora, uma única vez, e refocus:false não mexe no foco', async () => {
  await withPage(async page => {
    await abrir(page);
    const fechou = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__binding.close({ refocus: false });
      return { n: w.__fechou, foco: document.activeElement?.id };
    });
    assert.equal(fechou.n, 1, 'onClose roda sem esperar o evento close');
    assert.notEqual(fechou.foco, 'opener');
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fechou), 1, 'o evento close não repete');
  });
});

test('bindDialog: o Esc de uma confirmação aberta dentro do diálogo não fecha o diálogo', async () => {
  await withPage(async page => {
    await abrir(page);
    await page.evaluate(() => { /** @type {any} */ (window).confirmDialog({ title: 'Certeza?' }); });
    await page.locator('.confirm-card').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.confirm-card').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#dlg[open]').count(), 1, 'o diálogo continua aberto');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#dlg[open]'));
    assert.equal(await focoNoAbridor(page), true);
  });
});
