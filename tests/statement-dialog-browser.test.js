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
    await loadWebScripts(page, ['lib/dialog.js', 'lib/statement-dialog.js']);
    await fn(page);
  } finally { await browser.close(); }
}

const VIEW = { title: 'Nada foi gravado', message: 'falhou <b>', lines: ['saldo 1234 ≠ 5678'], json: '{"a":1}' };

test('statementErrorHtml: linhas com .prv, JSON em .stmt-json-wrap e texto escapado', async () => {
  await withPage(async page => {
    await page.evaluate(view => {
      const w = /** @type {any} */ (window);
      document.body.insertAdjacentHTML('beforeend', '<div id="out">' + w.statementErrorHtml(view, 'Ver JSON') + '</div>');
    }, VIEW);
    assert.equal(await page.locator('#out .stmt-error li.prv').count(), 1);
    assert.equal(await page.locator('#out details.stmt-json-wrap summary').innerText(), 'Ver JSON');
    assert.equal(await page.locator('#out .stmt-json').textContent(), '{"a":1}');
    assert.equal(await page.locator('#out .stmt-error b').count(), 0, 'mensagem escapada');
  });
});

test('statementErrorHtml: sem linhas e sem JSON não gera lista nem detalhes', async () => {
  await withPage(async page => {
    const html = await page.evaluate(view => /** @type {any} */ (window).statementErrorHtml(view, 'x'),
      { ...VIEW, lines: [], json: null });
    assert.doesNotMatch(html, /<ul>|<details/);
  });
});

test('statementErrorHtml: modo privacidade esconde o JSON bruto', async () => {
  await withPage(async page => {
    await page.evaluate(view => {
      const w = /** @type {any} */ (window);
      document.body.insertAdjacentHTML('beforeend', '<div id="out">' + w.statementErrorHtml(view, 'Ver JSON') + '</div>');
      document.body.classList.add('privacy-mode');
    }, VIEW);
    assert.equal(await page.locator('#out .stmt-json-wrap').isVisible(), false);
  });
});

test('openStatementDialog: monta título, corpo e ações; Cancelar fecha e devolve o foco', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__wired = 0;
      w.openStatementDialog({
        title: 'Extrato <x>', subtitle: 'Conta', opener: document.getElementById('opener'),
        bodyHtml: '<p id="corpo">oi</p>',
        actions: [
          { key: 'read', label: 'Ler', primary: true },
          { key: 'confirm', label: 'Gravar', primary: true, hidden: true },
          { key: 'cancel', label: 'Cancelar' },
        ],
        wire: () => { w.__wired++; },
      });
    });
    const dlg = page.getByRole('dialog', { name: 'Extrato <x>' });
    assert.equal(await dlg.locator('.stmt-sub').innerText(), 'Conta');
    assert.equal(await dlg.locator('#corpo').count(), 1);
    assert.equal(await dlg.locator('[data-stmt="confirm"]').isHidden(), true);
    assert.equal(await dlg.locator('button.btn--ghost').innerText(), 'Cancelar');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__wired), 1);
    await dlg.locator('[data-stmt="cancel"]').click();
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'opener');
  });
});

test('openStatementDialog: Esc fecha, remove do DOM e devolve o foco ao abridor', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      /** @type {any} */ (window).openStatementDialog({
        title: 'T', opener: document.getElementById('opener'), bodyHtml: '', actions: [{ key: 'cancel', label: 'Cancelar' }],
      });
    });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'opener');
  });
});

test('openStatementDialog: actionAttr troca o atributo de dados dos botões', async () => {
  await withPage(async page => {
    await page.evaluate(() => {
      /** @type {any} */ (window).openStatementDialog({
        title: 'T', bodyHtml: '', actionAttr: 'data-fgts', actions: [{ key: 'cancel', label: 'Cancelar' }],
      });
    });
    assert.equal(await page.locator('dialog [data-fgts="cancel"]').count(), 1);
  });
});
