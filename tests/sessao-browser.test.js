'use strict';
const { writeParameters } = require('./_setup');

// Logout de ponta a ponta contra o servidor real: o botão da página Sobre tem que
// apagar o cache offline dos dados e encerrar a sessão no servidor.

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');

const TMP = path.join(os.tmpdir(), `sessao-browser-test-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;
writeParameters();

const { startTestServer } = require('./_http-helpers.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

// Sem orçamento neste diretório: as rotas de dados das páginas só gerariam ruído
// de log. Sessão e diagnóstico continuam indo ao servidor real.
const DADOS = /\/api\/(?!diagnostics|sessions)/;

async function entrar(page, base) {
  await page.context().route(DADOS, route => route.fulfill({ status: 503, json: { ok: false } }));
  await page.goto(`${base}/login`);
  await page.fill('input[name="password"]', 'testpass');
  await Promise.all([page.waitForURL(`${base}/`), page.click('button[type="submit"]')]);
}

test('Sair deste aparelho: apaga o cache offline e a sessão deixa de valer', async (t) => {
  const { port, stop } = await startTestServer();
  // Registrado antes do launch: se ele falhar, o servidor fecha mesmo assim.
  /** @type {import('playwright').Browser | undefined} */
  let browser;
  t.after(async () => { await browser?.close(); await stop(); });
  browser = await launchShared(chromium, chromiumLaunchOptions());
  const base = `http://127.0.0.1:${port}`;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();

  await entrar(page, base);
  await page.goto(`${base}/sobre`);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('actualplus-cache', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('api-responses', { keyPath: 'url' });
    req.onsuccess = () => {
      const tx = req.result.transaction('api-responses', 'readwrite');
      tx.objectStore('api-responses').put({ url: '/api/contas', data: { saldo: 1 }, timestamp: 1 });
      tx.oncomplete = () => { req.result.close(); resolve(undefined); };
    };
    req.onerror = () => reject(req.error);
  }));

  await Promise.all([page.waitForURL(`${base}/login`), page.click('#sb-logout')]);

  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map(d => d.name));
  assert.equal(dbs.includes('actualplus-cache'), false, 'cache offline apagado');
  const cookies = await context.cookies(base);
  assert.equal(cookies.some(c => c.name === 'session' && c.value), false, 'cookie apagado');
  const api = await page.evaluate(async () => (await fetch('/api/diagnostics')).status);
  assert.equal(api, 401);
});

test('Encerrar todas as sessões pede confirmação e derruba os outros aparelhos', async (t) => {
  const { port, stop } = await startTestServer();
  // Registrado antes do launch: se ele falhar, o servidor fecha mesmo assim.
  /** @type {import('playwright').Browser | undefined} */
  let browser;
  t.after(async () => { await browser?.close(); await stop(); });
  browser = await launchShared(chromium, chromiumLaunchOptions());
  const base = `http://127.0.0.1:${port}`;
  const outro = await (await browser.newContext()).newPage();
  await entrar(outro, base);
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await entrar(page, base);
  await page.goto(`${base}/sobre`);

  // "Encerrar todas" é a ação de aparelho perdido: mora nos Detalhes técnicos.
  await page.click('#sb-more');
  await page.click('[data-menu="detalhes"]');
  await page.click('#sb-revoke-all');
  await page.getByRole('alertdialog').waitFor();
  await Promise.all([page.waitForURL(`${base}/login`), page.click('[data-confirm="ok"]')]);

  const status = await outro.evaluate(async () => (await fetch('/api/diagnostics')).status);
  assert.equal(status, 401, 'o outro aparelho também saiu');
});
