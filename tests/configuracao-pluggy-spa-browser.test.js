'use strict';
const { writeParameters } = require('./_setup');

// Widget Pluggy depois de navegação SPA, contra o servidor real: a CSP que libera
// o SDK vem só no documento de /configuracao, então entrar nela precisa carregar
// o documento. O SDK do CDN é simulado.

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const crypto   = require('node:crypto');
const os       = require('node:os');
const path     = require('node:path');
const fs       = require('node:fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { comSegredos } = require('./_configuracao-harness.js');

process.env.ACTUALPLUS_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pluggy-spa-'));
const parametros = comSegredos();
parametros.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [] };
writeParameters(parametros);

const { startTestServer } = require('./_http-helpers.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const SDK = `window.PluggyConnect = class {
  constructor(options) { this.options = options; }
  init() { document.body.dataset.widgetAberto = this.options.connectToken; }
};`;
const SDK_SRI = 'sha384-' + crypto.createHash('sha384').update(SDK).digest('base64');
const CONFIGURACAO_JS = fs.readFileSync(path.join(__dirname, '..', 'web', 'configuracao.js'), 'utf8')
  .replace(/const PLUGGY_SDK_SRI = '[^']+';/, `const PLUGGY_SDK_SRI = '${SDK_SRI}';`);

/** @param {import('playwright').BrowserContext} context */
async function simular(context) {
  // Sem orçamento neste diretório: só a estrutura das páginas e a config vão ao servidor.
  await context.route(/\/api\/(?!page\/|config$)/, route => route.fulfill({ status: 503, json: { ok: false } }));
  await context.route('**/api/pluggy/connect-token',
    route => route.fulfill({ json: { ok: true, accessToken: 'tok-de-teste' } }));
  await context.route('**/static/configuracao.js*',
    route => route.fulfill({ body: CONFIGURACAO_JS, contentType: 'text/javascript' }));
  await context.route('https://cdn.pluggy.ai/**', route => route.fulfill({
    body: SDK, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
  }));
}

/** @param {import('playwright').Page} page */
async function abrirWidget(page) {
  await page.click('#cfg-tabs .viewtab:has-text("Conexões")');
  await page.click('[data-pluggy-connect]');
  await page.locator('body[data-widget-aberto="tok-de-teste"]').waitFor({ timeout: 5000 });
}

for (const serviceWorkers of /** @type {const} */ (['block', 'allow'])) {
test(`Configuração aberta pela navegação SPA carrega o SDK do widget (service worker: ${serviceWorkers})`, async t => {
  const { port, stop } = await startTestServer();
  /** @type {import('playwright').Browser | undefined} */
  let browser;
  t.after(async () => { await browser?.close(); await stop(); });
  browser = await launchShared(chromium, chromiumLaunchOptions());
  const base = `http://127.0.0.1:${port}`;
  const context = await browser.newContext({ serviceWorkers, viewport: { width: 1280, height: 900 } });
  await simular(context);
  const page = await context.newPage();
  await page.goto(`${base}/login`);
  await page.fill('input[name="password"]', 'testpass');
  await Promise.all([page.waitForURL(`${base}/`), page.click('button[type="submit"]')]);

  await page.goto(`${base}/sobre`);
  // Com o service worker no controle, o pedido do SDK passa por ele.
  if (serviceWorkers === 'allow') {
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 60000 });
    await page.reload();
  }
  await page.click('a.sb-item[href="/configuracao"]');
  await abrirWidget(page);

  // Documento já aberto na Configuração tem a política: Voltar não precisa recarregar.
  await page.goto(`${base}/configuracao`);
  await page.evaluate(() => { document.body.dataset.mesmoDocumento = 'sim'; });
  await page.click('a.sb-item[href="/sobre"]');
  await page.waitForURL(`${base}/sobre`);
  await page.goBack();
  await page.waitForURL(`${base}/configuracao`);
  await abrirWidget(page);
  assert.equal(await page.getAttribute('body', 'data-mesmo-documento'), 'sim');
});
}
