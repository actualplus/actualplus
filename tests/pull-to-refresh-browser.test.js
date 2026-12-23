'use strict';
require('./_setup');

/**
 * Puxar para atualizar segue o TOQUE, não a largura: o iPad Pro passa do degrau
 * de 768px do telefone e recebia o gesto — o conteúdo descia e a página
 * recarregava — sem o indicador, que só existia no CSS do telefone. Página real
 * do fake server de tools/screenshots, gesto pelos mesmos eventos touch que o
 * handler recebe.
 *
 * Toda página do app tem o gesto: a lista sai de `PAGES` (daemon/chrome.js), não
 * de uma cópia aqui — Insights, Mercado, Sobre, Configuração, Automação e Mais
 * ficaram sem ele enquanto só as páginas de mês o ligavam.
 *
 * WebKit, não Chromium (o iPad roda Safari). Sem o binário o teste se declara
 * pulado — mesmo padrão de tests/design-telefone-browser.test.js.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { PAGES } = require('../daemon/chrome.js');
const {
  IPHONE_VIEWPORT, IPAD_PRO_11_VIEWPORT, IPAD_PRO_13_VIEWPORT,
} = require('../tools/screenshots/viewports.js');

let server;
let base;
let webkitAvailable = true;

before(async () => {
  server = createFakeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    webkitAvailable = false;
  }
});

after(() => { server.close(); });

/** Páginas com casca do app; `bare` (primeiro acesso) não tem scroller nem gesto. */
const APP_PAGES = Object.keys(PAGES).filter((key) => !PAGES[key].bare);

/** Abre a página e devolve-a pronta, ou null quando o WebKit falta. */
async function openPage(t, path, contextOptions) {
  if (!webkitAvailable) {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(contextOptions);
  await page.goto(`${base}/${path}`);
  await page.waitForSelector('.db-scroll .pull-indicator', { state: 'attached', timeout: 10_000 });
  return page;
}

/** Puxa 160px a partir do topo e solta; mede o indicador enquanto atualiza. */
function pullAndMeasure(page) {
  return page.locator('.db-scroll').evaluate((scroller) => {
    function touch(type, y) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const point = { clientX: 200, clientY: y };
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] });
      Object.defineProperty(event, 'changedTouches', { value: [point] });
      scroller.dispatchEvent(event);
    }
    touch('touchstart', 200);
    touch('touchmove', 280);
    touch('touchmove', 360);
    touch('touchend', 360);
    const indicator = /** @type {HTMLElement} */ (scroller.querySelector('.pull-indicator'));
    const box = indicator.getBoundingClientRect();
    const frame = scroller.getBoundingClientRect();
    return {
      display: getComputedStyle(indicator).display,
      opacity: indicator.style.opacity,
      refreshing: indicator.classList.contains('refreshing'),
      insideScroller: box.width > 0 && box.top >= frame.top && box.bottom <= frame.bottom,
    };
  });
}

for (const [name, viewport] of [
  ['iPad Pro 11"', IPAD_PRO_11_VIEWPORT],
  ['iPad Pro 13"', IPAD_PRO_13_VIEWPORT],
  ['iPad Pro 13" deitado', { width: IPAD_PRO_13_VIEWPORT.height, height: IPAD_PRO_13_VIEWPORT.width }],
  ['iPhone 14', IPHONE_VIEWPORT],
]) {
  test(`puxar para atualizar mostra o indicador girando — ${name}`, async (t) => {
    const page = await openPage(t, 'dashboard', { viewport, hasTouch: true });
    if (!page) return;
    const seen = await pullAndMeasure(page);
    assert.deepEqual(seen, { display: 'flex', opacity: '1', refreshing: true, insideScroller: true });
  });
}

for (const [name, viewport] of [
  ['iPad Pro 11"', IPAD_PRO_11_VIEWPORT],
  ['iPad Pro 13" deitado', { width: IPAD_PRO_13_VIEWPORT.height, height: IPAD_PRO_13_VIEWPORT.width }],
  ['iPhone 14', IPHONE_VIEWPORT],
]) {
  for (const key of APP_PAGES) {
    test(`/${key} recarrega ao puxar — ${name}`, async (t) => {
      const page = await openPage(t, key, { viewport, hasTouch: true });
      if (!page) return;
      const requests = [];
      page.on('request', (request) => {
        if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url());
      });
      const seen = await pullAndMeasure(page);
      assert.deepEqual(seen, { display: 'flex', opacity: '1', refreshing: true, insideScroller: true });
      // O gesto termina: a promessa da página resolve e o indicador para de girar.
      await page.waitForSelector('.db-scroll .pull-indicator:not(.refreshing)', { state: 'attached' });
      assert.ok(requests.length > 0, `/${key}: puxar não buscou nada no servidor`);
    });
  }
}

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/18.0 Safari/605.1.15';

// iPad que se anuncia como Mac e cuja mídia não declara toque (`any-pointer`
// só "fine", como com teclado/trackpad): o gesto chega pelos eventos touch e o
// indicador não pode depender de media query para existir.
for (const [name, viewport] of [
  ['1024 deitado', { width: 1024, height: 768 }],
  ['1180 deitado', { width: 1180, height: 820 }],
  ['1366 deitado', { width: 1366, height: 1024 }],
  ['834 em pé', { width: 834, height: 1194 }],
]) {
  for (const key of ['dashboard', 'agendamentos', 'forecast']) {
    test(`/${key} mostra o indicador sem any-pointer: coarse — Mac UA ${name}`, async (t) => {
      const page = await openPage(t, key, { viewport, userAgent: MAC_UA });
      if (!page) return;
      const seen = await pullAndMeasure(page);
      assert.deepEqual(seen, { display: 'flex', opacity: '1', refreshing: true, insideScroller: true });
    });
  }
}

for (const [name, width] of [['360', 360], ['390', 390], ['412', 412], ['440', 440]]) {
  test(`telefone ${name} mostra o indicador girando`, async (t) => {
    const page = await openPage(t, 'dashboard', {
      viewport: { width, height: 844 }, hasTouch: true, isMobile: true,
    });
    if (!page) return;
    const seen = await pullAndMeasure(page);
    assert.deepEqual(seen, { display: 'flex', opacity: '1', refreshing: true, insideScroller: true });
  });
}

test('desktop com mouse não mostra o indicador nem puxa sozinho', async (t) => {
  const page = await openPage(t, 'dashboard', { viewport: { width: 1440, height: 900 } });
  if (!page) return;
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -300);
  const seen = await page.locator('.db-scroll .pull-indicator').evaluate((el) => ({
    opacity: getComputedStyle(el).opacity,
    refreshing: el.classList.contains('refreshing'),
    ariaHidden: el.getAttribute('aria-hidden'),
  }));
  assert.deepEqual(seen, { opacity: '0', refreshing: false, ariaHidden: 'true' });
});
