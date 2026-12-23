'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, loadWebScripts } = require('./_web-harness.js');

async function withPage(fn) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage();
    await page.setContent('<main></main>');
    await addAppCss(page);
    await loadWebScripts(page, ['lib/confirm.js']);
    await fn(page);
  } finally { await browser.close(); }
}

test('confirmDialog mantém string como texto escapado', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      /** @type {any} */ (window).__resolved = null;
      w.confirmDialog({ title: 'Teste', body: '<b>seguro</b>' })
        .then(value => { /** @type {any} */ (window).__resolved = value; });
    });
    assert.equal(await page.locator('.confirm-body b').count(), 0);
    assert.equal(await page.locator('.confirm-body').innerText(), '<b>seguro</b>');
    await page.locator('[data-confirm="cancel"]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__resolved === false);
  });
});

test('confirmação perigosa contém o foco, descreve a ação e devolve foco ao cancelar', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const trigger = document.createElement('button');
      trigger.id = 'trigger';
      trigger.textContent = 'Reverter aplicação';
      document.querySelector('main').appendChild(trigger);
      trigger.focus();
      const w = /** @type {any} */ (window);
      w.confirmDialog({ title: 'Reverter?', body: 'Restaura as alterações desta aplicação.', danger: true });
    });
    const focused = () => page.evaluate(() => document.activeElement.getAttribute('data-confirm'));
    assert.equal(await focused(), 'cancel');
    const description = await page.locator('[role="alertdialog"]').getAttribute('aria-describedby');
    assert.equal(await page.locator('#' + description).innerText(), 'Restaura as alterações desta aplicação.');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(), 'ok');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'cancel');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'ok');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.overlay').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'trigger');
  });
});

test('confirmDialog aceita lista DOM explícita e preserva semântica', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const list = document.createElement('ul');
      list.className = 'cfg-diff';
      const item = document.createElement('li');
      item.textContent = 'Nome anterior → Nome novo';
      list.appendChild(item);
      /** @type {any} */ (window).__resolved = null;
      w.confirmDialog({ title: 'Salvar?', body: list })
        .then(value => { /** @type {any} */ (window).__resolved = value; });
    });
    assert.equal(await page.locator('.confirm-body > ul.cfg-diff > li').count(), 1);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => /** @type {any} */ (window).__resolved === false);
  });
});
