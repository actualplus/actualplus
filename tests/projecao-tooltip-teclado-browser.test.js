'use strict';
require('./_setup');

// Projeção por teclado: o conteúdo nasce oculto e só é revelado depois do
// render. Os alvos de tooltip dentro das tabelas roláveis precisam entrar na
// ordem de Tab depois do reveal, para o teclado alcançar a região rolável e
// abrir o tooltip — sem perder a exclusão de alvos sem caixa no helper.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const SCREENS = [
  { viewport: { width: 390, height: 844 }, mobile: true },
  { viewport: { width: 1440, height: 900 }, mobile: false },
];

/** @type {import('http').Server} */
let server;
let base = '';

before(async () => {
  server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  base = `http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (server.address()).port}`;
});

after(() => {
  server.closeAllConnections?.();
  server.close();
});

/**
 * Tab até o primeiro alvo de tooltip com foco adicionado dentro de uma região
 * `.tscroll` da Projeção e confirma que o foco abre o tooltip compartilhado.
 * @param {import('playwright').Page} page
 */
async function focarAlvoRolavelPorTab(page) {
  await page.evaluate(() => {
    const ativo = /** @type {HTMLElement|null} */ (document.activeElement);
    if (ativo && typeof ativo.blur === 'function') ativo.blur();
  });
  for (let i = 0; i < 500; i++) {
    await page.keyboard.press('Tab');
    const estado = await page.evaluate(() => {
      const el = /** @type {HTMLElement|null} */ (document.activeElement);
      if (!el || !el.closest('#fc-content')) return null;
      if (el.getAttribute('data-tooltip-tabindex-added') !== 'true') return null;
      const sc = el.closest('.tscroll');
      if (!sc) return null;
      const rect = el.getBoundingClientRect();
      return {
        marcado: el.getAttribute('data-tooltip-tabindex-added'),
        descrito: el.getAttribute('aria-describedby') || '',
        tooltip: el.getAttribute('data-tooltip') || '',
        visivelFoco: el.matches(':focus-visible'),
        largura: rect.width,
        altura: rect.height,
        rolavel: sc.scrollWidth > sc.clientWidth + 1,
      };
    });
    if (!estado) continue;
    await page.waitForFunction(() => {
      const tip = document.getElementById('js-tooltip');
      return !!tip && tip.classList.contains('visible');
    }, { timeout: 3000 });
    const tip = await page.evaluate(() => {
      const el = document.getElementById('js-tooltip');
      return { texto: (el?.textContent || '').trim(), visivel: !!el && el.classList.contains('visible') };
    });
    return { ...estado, tip };
  }
  return null;
}

for (const engine of [chromium, webkit]) {
  for (const screen of SCREENS) {
    test(`PROJEÇÃO ${engine.name()} ${screen.viewport.width}px: região rolável e tooltips acessíveis por teclado após reveal`, async t => {
      let browser;
      try {
        browser = await launchShared(engine,
          engine.name() === 'webkit' ? { headless: true } : chromiumLaunchOptions());
      } catch {
        t.skip(`${engine.name()} indisponível`);
        return;
      }
      const context = await browser.newContext({
        viewport: screen.viewport,
        colorScheme: 'dark',
        ...(screen.mobile
          ? { hasTouch: true, isMobile: true, ...(engine.name() === 'webkit' ? { userAgent: IPHONE_UA } : {}) }
          : {}),
      });
      t.after(() => context.close());
      const page = await context.newPage();
      try {
        await gotoQuiet(page, `${base}/forecast`, { timeout: 15000 }).catch(() => {});
        await page.waitForSelector('#fc-content', { state: 'visible', timeout: 8000 });
        await page.waitForFunction(() => !!document.getElementById('js-tooltip'));
        await page.waitForTimeout(300);

        const regioes = await page.evaluate(() => {
          /** @type {(el: Element) => boolean} */
          const tabulavel = el => {
            if (/** @type {any} */ (el).disabled) return false;
            if (el.getAttribute('tabindex') === '-1') return false;
            const focavel = el.matches('a[href],button,input,select,textarea,summary,[contenteditable="true"]')
              || (el.hasAttribute('tabindex') && /** @type {HTMLElement} */ (el).tabIndex >= 0);
            if (!focavel) return false;
            if (el.closest('[hidden], [aria-hidden="true"]')) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 1 && rect.height > 1;
          };
          return [...document.querySelectorAll('#fc-content .tscroll')].filter(sc => {
            const rect = sc.getBoundingClientRect();
            return rect.width > 1 && rect.height > 1;
          }).map(sc => ({
            overflow: sc.scrollWidth > sc.clientWidth + 1,
            regiaoFocavel: tabulavel(sc),
            conteudoFocavel: [...sc.querySelectorAll('*')].some(tabulavel),
            marcados: sc.querySelectorAll('[data-tooltip-tabindex-added="true"]').length,
          }));
        });
        assert.ok(regioes.length > 0, 'a Projeção tem regiões roláveis renderizadas');
        for (const [indice, regiao] of regioes.entries()) {
          if (!regiao.overflow) continue;
          assert.ok(regiao.regiaoFocavel || regiao.conteudoFocavel,
            `região rolável ${indice} sem acesso por teclado depois do reveal`);
        }
        assert.ok(regioes.some(regiao => regiao.marcados > 0),
          'os alvos de tooltip visíveis recebem foco na ordem de Tab depois do reveal');

        const alvo = await focarAlvoRolavelPorTab(page);
        assert.ok(alvo, 'Tab alcança um alvo de tooltip dentro de .tscroll na Projeção');
        assert.equal(alvo.marcado, 'true');
        assert.equal(alvo.visivelFoco, true, 'o foco chegou por teclado');
        assert.ok(alvo.largura > 1 && alvo.altura > 1, 'o alvo focado tem caixa visível');
        assert.match(alvo.descrito, /(^|\s)js-tooltip(\s|$)/, 'o alvo é descrito pelo tooltip');
        assert.equal(alvo.tip.visivel, true);
        assert.ok(alvo.tooltip.length > 0 && alvo.tip.texto.length > 0);

        const rolagem = await page.evaluate(async () => {
          const el = /** @type {HTMLElement|null} */ (document.activeElement);
          const sc = el?.closest('.tscroll');
          if (!sc) return null;
          if (sc.scrollWidth <= sc.clientWidth + 1) return { overflow: false };
          sc.scrollLeft = sc.scrollWidth;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))));
          return {
            overflow: true,
            voltar: sc.classList.contains('tscroll--back'),
            mais: sc.classList.contains('tscroll--more'),
            focoMantido: document.activeElement === el,
          };
        });
        if (rolagem?.overflow) {
          assert.equal(rolagem.voltar, true, 'rolar até o fim marca conteúdo escondido à esquerda');
          assert.equal(rolagem.mais, false, 'no fim não há conteúdo escondido à direita');
          assert.equal(rolagem.focoMantido, true, 'a rolagem não perde o foco do alvo');
        }
      } finally {
        await page.close();
      }
    });
  }
}
