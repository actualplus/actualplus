'use strict';
// @ts-check
require('./_setup');

/**
 * Recusa de sessão no navegador real (Chromium e WebKit): boot, cliente HTTP
 * autenticado e recarga usam a mesma limpeza financeira, com dados sintéticos.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const ROOT = path.join(__dirname, '..');

/** @param {http.ServerResponse} res @param {number} status @param {any} body */
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** @param {http.ServerResponse} res @param {string} file */
function staticFile(res, file) {
  const full = path.join(ROOT, file);
  const type = file.endsWith('.css') ? 'text/css' : 'text/javascript';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(full, 'utf8'));
}

const APP_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<script src="/static/boot.js"></script></head><body><div id="app"></div>
<script>window.serverReachable=function(){return true;};window.noteServerResponse=function(){};
window.probeServer=function(){return Promise.resolve('online');};</script>
<script src="/static/lib/cache.js"></script>
<script src="/static/lib/http.js"></script></body></html>`;

/** @param {import('node:test').TestContext} t */
async function startServer(t) {
  const state = { bootstrap: 200, api: 200, login: 302, cacheDelay: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/api/bootstrap' || url.pathname === '/api/diagnostics') {
      if (state.bootstrap === 401) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, {
        version: '', build: '', sarcasmo: 'desativado',
        localization: { locale: 'pt-BR', firstAccess: false, ...(url.pathname === '/api/diagnostics' ? { ok: true } : {}) },
      });
    }
    if (url.pathname === '/api/contas') {
      if (state.api === 401) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, { ok: true, saldo: 99 });
    }
    if (url.pathname === '/login' && req.method === 'POST') {
      return json(res, state.login, { ok: false, error: 'badCredentials' });
    }
    if (url.pathname === '/static/boot.js' || url.pathname === '/static/lib/cache.js'
        || url.pathname === '/static/lib/http.js') {
      const file = url.pathname.replace(/^\/static\//, 'web/');
      if (url.pathname === '/static/lib/cache.js' && state.cacheDelay) {
        setTimeout(() => staticFile(res, file), state.cacheDelay);
      } else staticFile(res, file);
      return;
    }
    if (url.pathname === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><div id="login-ok">login</div></body></html>');
      return;
    }
    if (url.pathname === '/seed') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><div id="seed">seed</div></body></html>');
      return;
    }
    if (url.pathname === '/app' || url.pathname === '/dashboard') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(APP_HTML);
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`, state };
}

/** @param {import('playwright').Page} page */
async function semear(page) {
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('actualplus-cache', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('api-responses', { keyPath: 'url' });
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('api-responses', 'readwrite');
        tx.objectStore('api-responses').put({ url: '/api/contas', data: { ok: true, saldo: 42 }, timestamp: 1 });
        tx.oncomplete = () => { db.close(); resolve(undefined); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    localStorage.setItem('actualplus-last-sync', '123');
  });
}

/** @param {import('playwright').Page} page */
async function estadoLocal(page) {
  return page.evaluate(async () => ({
    dbs: (await indexedDB.databases()).map(d => d.name),
    lastSync: localStorage.getItem('actualplus-last-sync'),
    logout: localStorage.getItem('actualplus-cache-logout') || '',
  }));
}

/** @param {import('playwright').BrowserType} type @param {import('node:test').TestContext} t */
async function launchOrSkip(type, t) {
  try {
    const browser = type === chromium
      ? await launchShared(type, chromiumLaunchOptions())
      : await launchShared(type, { headless: true });
    t.after(() => browser.close());
    return browser;
  } catch (e) {
    t.skip(`${type.name()} indisponível: ${/** @type {Error} */ (e).message.split('\n')[0]}`);
    return null;
  }
}

for (const type of [chromium, webkit]) {
  const nome = type.name();

  test(`SESSÃO (${nome}): boot 401 limpa dados locais, redireciona e recarga já vem sem cache antigo`, async t => {
    const browser = await launchOrSkip(type, t);
    if (!browser) return;
    const { base, state } = await startServer(t);
    const page = await browser.newPage();
    await page.goto(`${base}/seed`);
    await semear(page);
    state.bootstrap = 401;
    state.cacheDelay = 150; // boot recebe 401 antes de cache.js carregar

    await page.goto(`${base}/dashboard`);
    await page.waitForURL(`${base}/login`, { timeout: 10000 });
    const local = await estadoLocal(page);
    assert.equal(local.dbs.includes('actualplus-cache'), false, 'IndexedDB financeiro apagado');
    assert.equal(local.lastSync, null, 'carimbo offline removido');
    assert.match(local.logout, /^done:/, 'limpeza confirmada');
    assert.equal(await page.locator('#login-ok').count(), 1);

    // Sessão nova / recarga: o dado antigo não reaparece do cache.
    state.bootstrap = 200;
    state.api = 200;
    state.cacheDelay = 0;
    await page.goto(`${base}/app`);
    const resultado = await page.evaluate(() => /** @type {any} */ (window).cachedFetch('/api/contas').then((/** @type {any} */ r) => ({
      fromCache: r.fromCache, saldo: r.data && r.data.saldo,
    })));
    assert.deepEqual(resultado, { fromCache: false, saldo: 99 });
  });

  test(`SESSÃO (${nome}): apiFetch 401 aguarda limpeza, redireciona e não confunde login de formulário`, async t => {
    const browser = await launchOrSkip(type, t);
    if (!browser) return;
    const { base, state } = await startServer(t);
    const page = await browser.newPage();
    await page.goto(`${base}/app`);
    await semear(page);

    // 401 esperado no envio do formulário de login não derruba a sessão do app.
    state.login = 401;
    const form = await page.evaluate(() => /** @type {any} */ (window).apiFetch('/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"x"}',
    }).then((/** @type {any} */ r) => ({ status: r && r.status })));
    assert.deepEqual(form, { status: 401 });
    assert.equal(new URL(page.url()).pathname, '/app');
    assert.equal((await estadoLocal(page)).dbs.includes('actualplus-cache'), true);

    state.api = 401;
    await page.evaluate(() => { /** @type {any} */ (window).apiFetch('/api/contas').catch(() => {}); });
    await page.waitForURL(`${base}/login`, { timeout: 10000 });
    const local = await estadoLocal(page);
    assert.equal(local.dbs.includes('actualplus-cache'), false, 'IndexedDB financeiro apagado');
    assert.equal(local.lastSync, null);

    state.api = 200;
    await page.goto(`${base}/app`);
    const resultado = await page.evaluate(() => /** @type {any} */ (window).cachedFetch('/api/contas').then((/** @type {any} */ r) => ({
      fromCache: r.fromCache, saldo: r.data && r.data.saldo,
    })));
    assert.deepEqual(resultado, { fromCache: false, saldo: 99 });
  });
}
