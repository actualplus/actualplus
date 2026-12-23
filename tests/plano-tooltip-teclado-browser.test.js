'use strict';
require('./_setup');

// Plano por teclado: o conteúdo nasce oculto e só é revelado depois do render.
// Os alvos de tooltip sem foco nativo precisam entrar na ordem de Tab na
// primeira abertura e continuar alcançáveis depois da troca de mês, abrindo o
// tooltip ao receber foco — sem voltar a focar alvos recortados de 1 px.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

/**
 * Tab até o alvo sem foco nativo (preparado por prepareTooltipTargets) e
 * confirma que o foco abre o tooltip compartilhado.
 * @param {import('playwright').Page} page
 */
async function focarPillPorTab(page) {
  await page.evaluate(() => {
    const ativo = /** @type {HTMLElement|null} */ (document.activeElement);
    if (ativo && typeof ativo.blur === 'function') ativo.blur();
  });
  for (let i = 0; i < 240; i++) {
    await page.keyboard.press('Tab');
    const estado = await page.evaluate(() => {
      const el = /** @type {HTMLElement|null} */ (document.activeElement);
      if (!el || !el.closest('#pl-content')) return null;
      if (!el.classList.contains('pl-month-progress')) return null;
      const rect = el.getBoundingClientRect();
      return {
        tooltip: el.getAttribute('data-tooltip') || '',
        marcado: el.getAttribute('data-tooltip-tabindex-added'),
        descrito: el.getAttribute('aria-describedby') || '',
        largura: rect.width,
        altura: rect.height,
      };
    });
    if (!estado) continue;
    await page.waitForFunction(() => {
      const tip = document.getElementById('js-tooltip');
      return !!tip && tip.classList.contains('visible');
    });
    const tip = await page.evaluate(() => {
      const el = document.getElementById('js-tooltip');
      return { texto: el?.textContent || '', visivel: !!el && el.classList.contains('visible') };
    });
    return { ...estado, tip };
  }
  return null;
}

for (const engine of [chromium, webkit]) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    test(`PLANO ${engine.name()} ${viewport.width}px: tooltip focável por Tab na primeira abertura e na troca de mês`, async t => {
      const server = createFakeServer();
      await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
      t.after(() => server.close());
      const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
      const browser = await launchShared(engine, engine.name() === 'webkit' ? { headless: true } : chromiumLaunchOptions());
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport });
      await page.clock.setFixedTime('2026-06-12T12:00:00');
      await page.goto(`${base}/plano`);
      await page.locator('#pl-content').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !!document.getElementById('js-tooltip'));

      const primeira = await focarPillPorTab(page);
      assert.ok(primeira, 'Tab alcança o alvo de tooltip na primeira abertura do Plano');
      assert.equal(primeira.marcado, 'true', 'o foco foi adicionado ao alvo sem foco nativo');
      assert.match(primeira.descrito, /(^|\s)js-tooltip(\s|$)/, 'o alvo é descrito pelo tooltip');
      assert.ok(primeira.largura > 1 && primeira.altura > 1, 'o alvo focado tem caixa visível');
      assert.equal(primeira.tip.visivel, true);
      assert.ok(primeira.tooltip.length > 0);
      assert.match(primeira.tip.texto, new RegExp(primeira.tooltip.split('\n')[0].slice(0, 16).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

      await page.locator('#pl-nav-mount .month-label').focus();
      await page.keyboard.press('Enter');
      const maio = page.locator('.mp-cell[data-month="2026-05"]');
      await maio.waitFor({ state: 'visible' });
      await maio.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => /maio/i.test(
        document.querySelector('#pl-nav-mount .month-label')?.textContent || ''));
      await page.locator('#pl-content').waitFor({ state: 'visible' });

      const depois = await focarPillPorTab(page);
      assert.ok(depois, 'Tab alcança o alvo de tooltip depois da troca de mês no Plano');
      assert.equal(depois.marcado, 'true');
      assert.ok(depois.largura > 1 && depois.altura > 1);
      assert.equal(depois.tip.visivel, true);
      assert.ok(depois.tooltip.length > 0);
      assert.match(depois.tip.texto, new RegExp(depois.tooltip.split('\n')[0].slice(0, 16).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      await page.close();
    });
  }
}
