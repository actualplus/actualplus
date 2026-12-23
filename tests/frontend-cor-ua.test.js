'use strict';
require('./_setup');

/**
 * Guardião F1 — cor default do UA (P8, P9).
 *
 * O app é dark-only, então nenhuma cor default do navegador pode pintar texto
 * visível. Três valores betrayam um elemento sem `color` autor:
 *
 *   rgb(0, 0, 0)     = buttontext (preto)  — P8: .cfg-add, `.btn` sem cor
 *   rgb(0, 0, 238)   = #0000EE link        — P9: <a> sem classe, link do Plano
 *   rgb(85, 26, 139) = #551A8B visited link
 *
 * Carrega as 8 páginas no chrome de produção (createFakeServer) e falha se
 * QUALQUER elemento com texto próprio computar uma dessas cores. É a asserção
 * que teria pegado os dois defeitos da revisão de 18/08, e pega qualquer
 * botão/link novo que nasça sem cor em qualquer página.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { readForEditor } = require('../config/config-editor.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');

const UA_COLORS = new Set([
  'rgb(0, 0, 0)',     // buttontext
  'rgb(0, 0, 238)',   // link
  'rgb(85, 26, 139)', // visited
]);

/** Roda no browser: elementos com texto próprio (text node direto) cuja cor
 * computada é uma cor default do UA. Invisíveis (sem client rect) são pulados.
 * @param {string[]} uaCores */
const SCAN_UA = (uaCores) => {
  const proibidas = new Set(uaCores);
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const own = [...el.childNodes]
      .filter(n => n.nodeType === Node.TEXT_NODE)
      .map(n => n.textContent.trim())
      .join('');
    if (!own) continue;
    if (!el.getClientRects().length) continue;
    const color = getComputedStyle(el).color;
    if (proibidas.has(color)) {
      const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean).join('.');
      bad.push(`${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} «${own.slice(0, 30)}» = ${color}`);
    }
  }
  return bad;
};

const PAGES = [
  'dashboard', 'contas', 'transacoes', 'plano',
  'relatorios', 'insights', 'forecast', 'configuracao', 'sobre',
];

test('nenhum texto visível usa cor default do UA nas 9 páginas', async (t) => {
  const server = createFakeServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  /** @type {Record<string, string[]>} */
  const falhas = {};

  for (const pageKey of PAGES) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    t.after(() => page.close());

    // A Configuração não vem do fake server: prover o payload real do editor
    // (o mesmo que a rota devolve) para o formulário — e o botão .cfg-add —
    // renderizarem.
    if (pageKey === 'configuracao') {
      const payload = readForEditor();
      const sources = {
        ok: true, available: true,
        accounts: [{ id: 'abc123', name: 'Test Account' }],
        categories: [], groups: [],
      };
      await page.route('**/api/config/sources', route => route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify(sources),
      }));
      // A rota real devolve { ok: true, ...readForEditor() }; sem o ok a
      // página lança e o formulário (e o .cfg-add) nunca renderiza.
      await page.route('**/api/config', route => route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, ...payload }),
      }));
    }

    try {
      await gotoQuiet(page, `http://127.0.0.1:${port}/${pageKey}`, { timeout: 10000 });
    } catch {
      // Polling contínuo (Sobre): gotoQuiet segue no prazo com o que houver.
    }
    // Garante que os dois elementos de risco da revisão estão no DOM antes da
    // varredura — sem isso o teste passaria em silêncio sobre eles.
    if (pageKey === 'configuracao') {
      await page.locator('[data-path="plano.fixedRatioMax"]').waitFor({ timeout: 10000 });
      const planBad = await page.evaluate(SCAN_UA, [...UA_COLORS]);
      if (planBad.length) falhas[pageKey + ' / Plano'] = planBad;
      await page.locator('#cfg-tabs [data-aba="contas"]').click();
      await page.locator('#cfg-contas').waitFor({ timeout: 10000 });
    }
    else if (pageKey === 'plano') await page.locator('.pl-quote-attr a').waitFor({ timeout: 10000 });

    const bad = await page.evaluate(SCAN_UA, [...UA_COLORS]);
    if (bad.length) falhas[pageKey] = bad;
  }

  const linhas = Object.entries(falhas)
    .flatMap(([pg, itens]) => [`[${pg}]`, ...itens.map(i => '  ' + i)]);
  assert.deepEqual(linhas, [],
    'texto visível com cor default do UA:\n' + linhas.join('\n'));
});
