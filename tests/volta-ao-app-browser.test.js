'use strict';
require('./_setup');

/**
 * Volta ao app: o PWA sai da suspensão sem recarregar, e a tela visível seguia
 * com o dado de quando foi desenhada até alguém puxar para atualizar ou trocar
 * de página. Agora ela repete a atualização do gesto quando ficou escondida por
 * 60 s ou mais, e o aquecimento das outras páginas sai depois dela.
 *
 * WebKit (o app é usado no iPhone), página real do servidor falso de
 * tools/screenshots. A visibilidade e o relógio são simulados no próprio
 * documento: o Playwright não suspende a página. Sem o binário, o teste se
 * declara pulado.
 * Ponta a ponta: o Dashboard real refaz os seus pedidos. O limite de 60 s, a
 * troca rápida, o campo em edição e a ordem do aquecimento estão em
 * volta-ao-app.test.js.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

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

/**
 * `window.__ausencia(ms)` esconde a página, avança o relógio e mostra de novo,
 * na ordem em que o iOS dispara os eventos.
 */
function simulaSuspensao() {
  let avanço = 0;
  const agoraReal = Date.now.bind(Date);
  Date.now = () => agoraReal() + avanço;
  let estado = 'visible';
  Object.defineProperty(Document.prototype, 'visibilityState', {
    configurable: true, get() { return estado; },
  });
  Object.defineProperty(Document.prototype, 'hidden', {
    configurable: true, get() { return estado !== 'visible'; },
  });
  /** @param {number} ms */
  // @ts-ignore -- gancho só deste teste
  window.__ausencia = (ms) => {
    estado = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    avanço += ms;
    estado = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  };
}

/**
 * Abre o Dashboard e espera a abertura assentar (dados + aquecimento).
 * @returns {Promise<{page: import('playwright').Page, pedidos: string[]}|null>}
 */
async function abreDashboard(t) {
  if (!webkitAvailable) {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
  await page.addInitScript(simulaSuspensao);
  /** @type {string[]} */
  const pedidos = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith('/api/')) pedidos.push(pathname);
  });
  await page.goto(`${base}/dashboard`);
  await page.waitForSelector('.db-scroll .pull-indicator', { state: 'attached', timeout: 10_000 });
  await page.waitForTimeout(1500);
  await page.waitForLoadState('networkidle');
  pedidos.length = 0;
  return { page, pedidos };
}

/** @param {import('playwright').Page} page @param {number} ms */
async function ausencia(page, ms) {
  // @ts-ignore -- gancho de simulaSuspensao
  await page.evaluate((x) => window.__ausencia(x), ms);
  await page.waitForTimeout(600);
}

test('escondida por 60 s ou mais, a tela visível volta ao servidor sem gesto', async (t) => {
  const aberta = await abreDashboard(t);
  if (!aberta) return;
  await ausencia(aberta.page, 61_000);
  assert.ok(aberta.pedidos.includes('/api/dashboard'), `pedidos: ${aberta.pedidos.join(', ')}`);
  assert.ok(aberta.pedidos.includes('/api/seguranca'), `pedidos: ${aberta.pedidos.join(', ')}`);
});
