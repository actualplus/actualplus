'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(candidate => fs.existsSync(candidate));
  return system ? { headless: true, executablePath: system } : { headless: true };
}

/**
 * Semeia o destino pendente do jeito que o service worker o grava, carrega o
 * app e devolve onde ele parou. Não registra SW de verdade: o contrato entre as
 * duas pontas é o conteúdo do cache, e é ele que está sendo verificado.
 */
async function abrirCom(page, base, pending) {
  await page.goto(`${base}/dashboard`);
  await page.evaluate(async entry => {
    const cache = await caches.open('actualplus-nav');
    if (entry) {
      await cache.put('/__pending-nav', new Response(JSON.stringify(entry)));
    } else {
      await cache.delete('/__pending-nav');
    }
  }, pending);
  await page.goto(`${base}/dashboard`);
  // O consumo é assíncrono (Cache Storage); a navegação vem logo depois.
  await page.waitForTimeout(600);
  return {
    pathname: new URL(page.url()).pathname,
    aindaPendente: await page.evaluate(async () => {
      const cache = await caches.open('actualplus-nav');
      return Boolean(await cache.match('/__pending-nav'));
    }),
  };
}

// O iOS ignora a URL de `clients.openWindow()` com o PWA encerrado e abre no
// `start_url` — WebKit 263687. Nosso start_url é /dashboard, e era ali que o
// toque numa notificação de transação parava. O service worker não consegue
// dirigir a janela que o sistema abriu; a página é quem lê o destino.
// Ponta a ponta: Cache Storage e navegação reais. Validade, consumo, destino
// fora do app e a mensagem do service worker estão em pwa-pending-nav.test.js.
test('PWA: destino pendente de notificação leva a página para a rota certa', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();

  const r = await abrirCom(page, base, { path: '/transacoes', at: Date.now() });
  assert.equal(r.pathname, '/transacoes',
    'sem isto o toque na notificação de transação para no /dashboard do start_url');
  assert.equal(r.aindaPendente, false, 'o destino é de uso único');
});
