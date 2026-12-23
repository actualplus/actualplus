'use strict';
require('./_setup');

// Estrutura comum do painel lateral (.side-panel): Pergunte e revisão das compras
// têm a mesma largura, véu, sombra e cabeçalho, e fecham do mesmo jeito.
const path = require('node:path');
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { mixedPayload, openTransactionsPage } = require('./_transacoes-harness');

const CONFIRM_SCRIPT = path.join(__dirname, '..', 'web', 'lib', 'confirm.js');
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

function purchase(orderId, overrides = {}) {
  return {
    orderId, title: 'Fone de ouvido Bluetooth', description: 'Fone de ouvido Bluetooth',
    orderDate: '2026-10-03T21:15:00.000-03:00', status: 'unico', batchEligible: true, source: 'mercado-livre',
    slots: [{ slot: '0', expectedCents: 15990, candidates: [{ transactionId: orderId + 't', date: '2026-10-05',
      amountCents: 15990, label: 'MERCADOLIVRE*COMPRA', accountName: 'Conta B', suggested: true }] }],
    ...overrides,
  };
}

/** Medidas que precisam ser idênticas entre os dois painéis. @param {import('playwright').Locator} panel */
function structure(panel) {
  return panel.evaluate(element => {
    const css = getComputedStyle(element);
    const veil = getComputedStyle(element, '::backdrop');
    const header = /** @type {HTMLElement} */ (element.querySelector('.side-panel-header'));
    const headerCss = getComputedStyle(header);
    const title = getComputedStyle(/** @type {Element} */ (header.querySelector('h2')));
    const closeBox = /** @type {HTMLElement} */ (element.querySelector('.side-panel-close')).getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      width: Math.round(box.width), heightRatio: Math.round(box.height / innerHeight * 100) / 100,
      shadow: css.boxShadow, background: css.backgroundColor, radius: css.borderTopLeftRadius,
      veil: veil.backgroundColor, veilBlur: veil.backdropFilter,
      headerPadding: headerCss.padding, titleSize: title.fontSize, titleWeight: title.fontWeight,
      close: [Math.round(closeBox.width), Math.round(closeBox.height)],
      grab: getComputedStyle(/** @type {Element} */ (element.querySelector('.side-panel-grab'))).display,
      overflowX: /** @type {HTMLElement} */ (element.querySelector('.meli-panel-body, .pergunte-messages')).scrollWidth
        <= /** @type {HTMLElement} */ (element.querySelector('.meli-panel-body, .pergunte-messages')).clientWidth,
    };
  });
}

/** Abre, fecha por Esc / botão / véu e confere o foco de volta no botão de abertura. */
async function exerciseClosing(page, opener, panel, closeButton) {
  for (const how of ['Escape', 'button', 'veil']) {
    await opener.click();
    assert.equal(await panel.evaluate(element => /** @type {HTMLDialogElement} */ (element).open), true, how);
    assert.equal(await panel.evaluate(element => element.tagName), 'DIALOG');
    if (how === 'Escape') await page.keyboard.press('Escape');
    if (how === 'button') await closeButton.click();
    if (how === 'veil') await page.mouse.click(5, 5);
    assert.equal(await page.locator('dialog[open]').count(), 0, `fecha por ${how}`);
    assert.equal(await opener.evaluate(element => element === document.activeElement), true, `foco volta (${how})`);
  }
}

describe('painel lateral padrão', { concurrency: false }, () => {
  for (const viewport of VIEWPORTS) {
    test(`@${viewport.width} Pergunte e revisão das compras têm a mesma estrutura e fecham igual`, async t => {
      const server = createFakeServer();
      await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
      t.after(() => server.close());
      const browser = await chromium.launch(chromiumLaunchOptions());
      t.after(() => browser.close());
      const ask = await browser.newPage({ viewport });
      await ask.route('**/api/pergunte/status', route => route.fulfill({ json: {
        ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
      await ask.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/dashboard`);
      const askOpen = ask.locator('#pergunte-open');
      await askOpen.click();
      const askPanel = ask.locator('#pergunte-panel');
      const askStructure = await structure(askPanel);
      await ask.keyboard.press('Escape');
      await exerciseClosing(ask, askOpen, askPanel, askPanel.locator('[data-close]'));

      const session = await openTransactionsPage(mixedPayload(), { viewport, meliConnected: true,
        meliProposals: [purchase('ML-1'), purchase('ML-2')] });
      t.after(() => session.browser.close());
      const { page } = session;
      const open = page.locator('#trx-meli-open');
      await open.waitFor();
      await open.click();
      const panel = page.locator('.meli-panel');
      const meliStructure = await structure(panel);
      assert.deepEqual(meliStructure, askStructure);
      if (viewport.width > 600) assert.equal(meliStructure.width, 440);
      assert.equal(meliStructure.overflowX, true);
      await page.keyboard.press('Escape');
      await exerciseClosing(page, open, panel, panel.locator('[data-meli-close]'));
    });
  }

  test('a confirmação de descarte aparece sobre o painel e o Esc dela não o fecha', async t => {
    const session = await openTransactionsPage(mixedPayload(), { meliConnected: true,
      meliProposals: [purchase('ML-1'), purchase('ML-2')] });
    t.after(() => session.browser.close());
    const { page } = session;
    await page.addScriptTag({ path: CONFIRM_SCRIPT });
    await page.locator('#trx-meli-open').click();
    await page.locator('[data-meli-dismiss="ML-1"]').click();
    const confirm = page.locator('.confirm-card');
    await confirm.waitFor();
    const onTop = await confirm.evaluate(card => {
      const rect = card.getBoundingClientRect();
      return card.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    assert.equal(onTop, true);
    await page.keyboard.press('Escape');
    assert.equal(await confirm.count(), 0);
    assert.equal(await page.locator('dialog.meli-panel[open]').count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'trx-meli-open');
  });
});
