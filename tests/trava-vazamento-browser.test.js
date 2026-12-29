'use strict';
// @ts-check
require('./_setup');

// Trava: em toda página registrada, texto de fora não vira elemento nem atributo, e no modo
// privacidade nenhum valor aparece. Página ou campo novo entra sozinho.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');
const { PAGES } = require('../daemon/chrome.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { deformar, MARCA } = require('./_marcadores.js');

/** Valor que nenhuma fixture tem: visível no modo privacidade, escapou da máscara. */
const VALOR = 98765432.1;
const RASTRO = /98[.,]765[.,]432|98[.,]8\s?(mi|M)\b/;
const DINHEIRO = /(amount|value|balance|saldo|spent|budgeted|valor|principal|divida|debt)$|^total$/i;

/** @param {any} value @returns {any} */
function valorizar(value, key = '') {
  if (typeof value === 'number') return DINHEIRO.test(key) && Math.abs(value) >= 100 ? Math.sign(value) * VALOR : value;
  if (Array.isArray(value)) return value.map(item => valorizar(item, key));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, valorizar(v, k)]));
}

/** @param {import('node:test').TestContext} t */
async function servidorMarcado(t) {
  const server = createFakeServer();
  const original = /** @type {import('node:http').RequestListener} */ (server.listeners('request')[0]);
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    const url = req.url ?? '/';
    // Catálogo de textos e casca da página são do produto, não dado de fora.
    if (url.startsWith('/api/') && !/^\/api\/(page\/|bootstrap)/.test(url)) {
      const end = res.end.bind(res);
      const writeHead = res.writeHead.bind(res);
      let head = /** @type {any[]} */ ([200]);
      res.writeHead = /** @type {any} */ ((/** @type {any[]} */ ...args) => { head = args; return res; });
      res.end = /** @type {any} */ ((/** @type {any} */ chunk) => {
        const headers = head.at(-1);
        if (headers && typeof headers === 'object') delete headers['Content-Length'];
        res.removeHeader('content-length');
        writeHead(.../** @type {[number]} */ (head));
        const json = chunk && String(chunk).startsWith('{');
        return end(json ? JSON.stringify(valorizar(deformar(JSON.parse(String(chunk))))) : chunk);
      });
    }
    original(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
}

/** O que a pessoa lê ou o leitor de tela anuncia, fora de campo de edição. */
function exposto() {
  const nomes = ['title', 'aria-label', 'aria-description', 'alt', 'data-tooltip'];
  const partes = [/** @type {HTMLElement} */ (document.body).innerText];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('[data-privacy-ignore]')) continue;
    for (const nome of nomes) partes.push(el.getAttribute(nome) ?? '');
  }
  return partes.join('\n');
}

/** Página que redireciona sozinha destrói o contexto no meio: lê de novo depois.
 * @template T @param {import('playwright').Page} page @param {() => T} ler @returns {Promise<T>} */
async function estavel(page, ler) {
  try { return /** @type {T} */ (await page.evaluate(ler)); }
  catch {
    await page.waitForLoadState('load');
    await page.waitForTimeout(500);
    return /** @type {T} */ (await page.evaluate(ler));
  }
}

test('toda página: marcador de fora não vira HTML e o modo privacidade esconde os valores', async t => {
  const origin = await servidorMarcado(t);
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await context.addInitScript(() => localStorage.setItem('actualplus-privacy', '1'));
  const falhas = [];
  let marcadas = 0;
  for (const key of Object.keys(PAGES)) {
    const page = await context.newPage();
    await gotoQuiet(page, `${origin}/${key}`);
    const injetado = await estavel(page, () => [...document.querySelectorAll('x-zz, [zz-inj]')]
      .map(el => el.parentElement?.outerHTML.slice(0, 160)));
    if (injetado.length) falhas.push(`${key}: HTML de fora: ${injetado[0]}`);
    const texto = await estavel(page, exposto);
    if (texto.includes(MARCA.slice(3))) marcadas++;
    const vazado = texto.split('\n').find(linha => RASTRO.test(linha));
    if (vazado) falhas.push(`${key}: valor sem máscara: ${vazado.slice(0, 120)}`);
    await page.close();
  }
  assert.ok(marcadas >= 8, `marcador chegou a poucas páginas: ${marcadas}`);
  assert.deepEqual(falhas, []);
});
