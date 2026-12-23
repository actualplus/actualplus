'use strict';
require('./_setup');

/**
 * Guardião — o popover do seletor de mês (`.month-picker`) não sai da viewport.
 *
 * `.month-picker` era centrado no `.month-group` (`left: 50%` +
 * `translateX(-50%)`). Sem a sidebar empurrando o grupo para a direita, numa
 * tela de 390px o `.month-group` tem só ~110px e fica colado no gutter de
 * 14px; um popover de 216px centrado nele nascia em x=-39 — 39px fora da
 * borda esquerda, e `.db-scroll` (`overflow-x: hidden`) não deixa rolar até
 * lá, então a primeira coluna de meses (Jan/Mai/Set) some. Mesmo defeito, e
 * mesma correção, do popover do "Fluxo do mês" (F4 em relatorios-browser).
 * Fix: ancorar à esquerda (`left: 0`) e limitar a largura à viewport.
 *
 * Mede o `.month-picker` REAL, montado por `mountMonthNav`, contra a viewport
 * real — em 390 e 768, as duas larguras onde o grupo fica à esquerda.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');

// Páginas com month-nav no cabeçalho.
const PAGES = [
  ['/relatorios', '#rel-content'],
  ['/dashboard', '#dash-content'],
  ['/plano', '#pl-content'],
  // Transações é a única com o rodapé de intervalo (opt-in): o popover cresce
  // com dois campos de data, e é justamente onde ele tem mais chance de vazar.
  ['/transacoes', '#trx-content'],
];
const WIDTHS = [390, 768];

test('seletor de mês fica dentro da viewport em 390px e 768px', async (t) => {
  const server = createFakeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  /** @type {string[]} */
  const offenders = [];

  for (const width of WIDTHS) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      colorScheme: 'dark',
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await page.clock.install({ time: new Date('2026-06-12T14:00:00') });

    for (const [route, ready] of PAGES) {
      try {
        await gotoQuiet(page, `http://127.0.0.1:${port}${route}`, { timeout: 20000 });
      } catch { /* polling: o load já ocorreu */ }
      await page.waitForSelector(ready, { state: 'visible', timeout: 12000 });
      const label = page.locator('.month-label').first();
      await label.waitFor({ state: 'visible', timeout: 8000 });
      await label.click();
      await page.waitForSelector('.month-picker', { state: 'visible', timeout: 5000 });
      await page.waitForTimeout(150);

      const box = await page.evaluate(() => {
        const el = document.querySelector('.month-picker');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth };
      });
      assert.ok(box, `${route} @ ${width}px: .month-picker não montou`);
      if (box.left < 0 || box.right > box.vw) {
        offenders.push(`${route} @ ${width}px: picker de ${box.left}px a ${box.right}px (viewport 0–${box.vw})`);
      }
      // fecha o picker antes da próxima página (Esc)
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(100);
    }
    await context.close();
  }

  assert.deepEqual(offenders, [],
    'seletor de mês sangrando para fora da viewport:\n' + offenders.join('\n'));
});
