'use strict';
// @ts-check
/* global window, document */
/**
 * _robustez.js — infraestrutura da varredura de falhas: abre uma página sobre o
 * servidor falso, injeta a perturbação em `/api/*` e fotografa a tela.
 */
const server = require('./_ui-sweep-server.js');

/** Rotas que o documento usa para existir: sem elas não há página a perturbar. */
const SHELL = /^\/api\/(page\/|bootstrap|telemetry|health)/;
const ERROR_WORDS = /não foi possível|não foi concluíd|erro\b|falh|indisponíve|sem conex|sem resposta|tente|tentar|incomplet|parcial|offline|não respond/i;
const RETRY_WORDS = /tentar|de novo|novamente|atualizar|recarregar/i;

/** Contadores instalados antes dos scripts da página: ouvintes e timers vivos. */
function installProbes() {
  const w = /** @type {any} */ (window);
  const listeners = [window, document].map(target => {
    const live = new Map();
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = (/** @type {string} */ type, /** @type {any} */ fn, /** @type {any} */ o) => {
      if (fn && !(o && o.once)) live.set(fn, (live.get(fn) || new Set()).add(type));
      add(type, fn, o);
    };
    target.removeEventListener = (/** @type {string} */ type, /** @type {any} */ fn, /** @type {any} */ o) => {
      live.get(fn)?.delete(type);
      remove(type, fn, o);
    };
    return live;
  });
  const intervals = new Set();
  const start = w.setInterval.bind(w);
  const stop = w.clearInterval.bind(w);
  w.setInterval = (/** @type {any[]} */ ...args) => { const id = start(...args); intervals.add(id); return id; };
  w.clearInterval = (/** @type {any} */ id) => { intervals.delete(id); stop(id); };
  w.__alive = () => ({
    listeners: listeners.reduce((sum, live) => sum + [...live.values()].reduce((n, set) => n + set.size, 0), 0),
    intervals: intervals.size,
  });
  // Toda mensagem exibida, mesmo a que já saiu da tela.
  w.__toasts = [];
  document.addEventListener('DOMContentLoaded', () => {
    const toast = document.getElementById('toast');
    if (!toast) return;
    new MutationObserver(() => {
      const text = toast.textContent || '';
      if (text && w.__toasts.at(-1)?.text !== text) w.__toasts.push({ text, type: toast.className });
    }).observe(toast, { childList: true, attributes: true, characterData: true, subtree: true });
  });
}

/** O que está à vista na página: linhas de texto, carregadores e controles. */
function readScreen() {
  const seen = (/** @type {Element} */ el) => el.getClientRects().length > 0
    && getComputedStyle(el).visibility === 'visible' && !el.closest('.sr-only, [hidden]');
  const root = /** @type {HTMLElement} */ (document.getElementById('page-content') || document.body);
  const around = [root, ...document.querySelectorAll('#page-offline-retry, #offline-banner, dialog[open]')];
  const lines = around.filter(seen)
    .flatMap(el => /** @type {HTMLElement} */ (el).innerText.split('\n'))
    .map(line => line.trim()).filter(Boolean);
  const loading = [...root.querySelectorAll('.skel, [class*="-loading"], [aria-busy="true"], .waiting')]
    .filter(seen).map(el => el.id || el.parentElement?.id || String(el.className));
  const actions = [...root.querySelectorAll('button, a'), ...document.querySelectorAll('#page-offline-retry button')]
    .filter(seen).map(el => (el.textContent || el.getAttribute('aria-label') || '').trim());
  return { lines, loading, actions, path: location.pathname };
}

/**
 * Página aberta com as perturbações de `plan`: `plan.act(path, method, url)`
 * devolve `null` (segue), `500`, `401`, `'invalid'`, `'incomplete'`, `'hang'`,
 * `'stall'` (cabeçalhos chegam, corpo não termina), `'hold'` (fica em `plan.held` até `release`) ou uma função que reescreve o JSON.
 */
async function openSweep(browser, origin, { noChart = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 }, locale: 'pt-BR', reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  await context.addInitScript(installProbes);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: server.now });
  const state = {
    page, context, origin,
    plan: { act: (/** @type {string} */ _p, /** @type {string} */ _m, /** @type {URL} */ _u) => /** @type {any} */ (null) },
    held: /** @type {{path: string, url: URL, go: (action?: any) => Promise<void>}[]} */ ([]),
    log: /** @type {{method: string, url: string, path: string}[]} */ ([]),
    errors: /** @type {string[]} */ ([]),
    inflight: 0,
    last: Date.now(),
  };
  page.on('pageerror', error => {
    if (!/ResizeObserver loop|access control checks/.test(error.message)) state.errors.push(error.message);
  });
  if (noChart) await page.route(/chart(\.umd)?(\.min)?\.js/i, route => route.abort());
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const path = url.pathname;
    if (path !== '/api/telemetry') state.log.push({ method, url: path + url.search, path });
    state.inflight++;
    const done = () => { state.inflight--; state.last = Date.now(); };
    const answer = async (/** @type {any} */ action) => {
      try {
        if (action === 500 || action === 401) {
          await route.fulfill({ status: action, contentType: 'application/json', body: '{"ok":false}' });
        } else if (action === 'invalid') {
          await route.fulfill({ status: 200, contentType: 'application/json', body: '<html>502' });
        } else if (action === 'incomplete' || typeof action === 'function') {
          const response = await route.fetch();
          const body = await response.json();
          const next = action === 'incomplete'
            ? { ...body, incomplete: true, incompleteBlocks: ['robustez'] } : action(body);
          await route.fulfill({ response, json: next });
        } else if (action === 'stall') {
          await route.continue({ headers: { ...route.request().headers(), 'x-sweep-stall': '1' } });
        } else {
          await route.continue();
        }
      } catch { /* a página desistiu do pedido ou já fechou */ }
      done();
    };
    // O que o documento precisa para existir nunca é perturbado.
    const action = SHELL.test(path) ? null : state.plan.act(path, method, url);
    if (action === 'hang') { done(); return; }
    if (action === 'hold') {
      done();
      state.held.push({ path, url, go: async then => { state.inflight++; await answer(then ?? null); } });
      return;
    }
    await answer(action);
  });
  return state;
}

/** Rede quieta e DOM desenhado. @param {Awaited<ReturnType<typeof openSweep>>} s */
async function settle(s, quiet = 60, limit = 2500) {
  const deadline = Date.now() + limit;
  s.last = Date.now();
  while (Date.now() < deadline && (s.inflight > 0 || Date.now() - s.last < quiet)) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** Salta o relógio da página, para vencer prazos, repetições e polling.
 * Salto (e não `runFor`) para não simular cada quadro do intervalo. */
async function elapse(s, ms) {
  for (let i = 0; i < 5; i++) {
    await s.page.clock.fastForward(Math.ceil(ms / 5)).catch(() => {});
    await settle(s, 30, 400);
  }
}

async function load(s, key) {
  await s.page.goto(s.origin + '/' + key, { waitUntil: 'load' }).catch(() => {});
  // Sem o aquecimento das outras telas: ~40 pedidos que não são desta página.
  await s.page.evaluate('typeof _warmedAt === "number" && (_warmedAt = Date.now())').catch(() => {});
  await settle(s);
  await s.page.clock.fastForward(1500).catch(() => {});
  await settle(s);
}

const screen = s => s.page.evaluate(readScreen);

/** Cópias de `/api/` guardadas no aparelho, por URL. */
function cached(s) {
  return s.page.evaluate(() => new Promise(resolve => {
    const open = indexedDB.open('actualplus-cache');
    open.onerror = () => resolve({});
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('api-responses')) { db.close(); resolve({}); return; }
      const all = db.transaction('api-responses').objectStore('api-responses').getAll();
      all.onsuccess = () => {
        db.close();
        resolve(Object.fromEntries(all.result.map(r => [r.url, JSON.stringify(r.data)])));
      };
    };
  }));
}

module.exports = { server, SHELL, ERROR_WORDS, RETRY_WORDS, openSweep, settle, elapse, load, screen, cached };
