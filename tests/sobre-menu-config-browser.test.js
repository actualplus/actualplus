'use strict';
require('./_setup');

const { test } = require('node:test');
const { launchShared } = require('./_browser-pool.js');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadWebScripts, installSharedFormatters } = require('./_web-harness.js');

const SOBRE_HTML = fs.readFileSync(
  path.join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');
const APP_CSS = path.join(__dirname, '..', 'web', 'app.css');

// Configuração fica na sidebar e em Mais no mobile. O ⋯ do Sobre reúne
// apenas ações desta página, sem o antigo atalho de navegação.
async function menuItems(browser, largura) {
  const page = await browser.newPage({
    viewport: { width: largura, height: 852 }, hasTouch: true, isMobile: largura <= 480,
  });
  // Sem a meta viewport do app, o WebKit mobile desenha a 980px e nenhuma media query casa.
  await page.setContent('<head><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"></head>'
    + `<body>${SOBRE_HTML}</body>`);
  await page.addStyleTag({ path: APP_CSS });
  await page.evaluate(() => {
    /** @type {any} */ (window).initPullToRefresh = () => {};
    window.fetch = async () => /** @type {any} */ ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
  await installSharedFormatters(page);
  await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
  await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
  // Fora do shell do app o `app.css` deixa o scroller sem altura e o <html> recebe o
  // toque; o clique pelo DOM passa pelo mesmo handler do botão.
  await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('sb-more')).click());
  const config = page.locator('#sb-menu [role="menuitem"]', { hasText: 'Configuração' });
  const registros = page.locator('#sb-menu [data-menu="registros"]');
  const r = {
    config: await config.count(),
    detalhes: await page.locator('#sb-menu [data-menu="detalhes"]').isVisible(),
    registros: await registros.isVisible(),
  };
  await page.close();
  return r;
}

test('Sobre: o ⋯ mantém ações locais, sem atalho à Configuração', async (t) => {
  // O app é usado só pelo iPhone: WebKit, não Chromium (padrão do repo).
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  try {
    const iphone = await menuItems(browser, 393);
    assert.equal(iphone.config, 0, 'iPhone: o atalho foi removido do DOM');
    assert.equal(iphone.detalhes, true);
    assert.equal(iphone.registros, false, 'Registros continua só no desktop');

    assert.equal((await menuItems(browser, 768)).config, 0);
    assert.equal((await menuItems(browser, 769)).config, 0);

    const desktop = await menuItems(browser, 1920);
    assert.equal(desktop.config, 0);
    assert.equal(desktop.detalhes, true);
    assert.equal(desktop.registros, true);
  } finally {
    await browser.close();
  }
});
