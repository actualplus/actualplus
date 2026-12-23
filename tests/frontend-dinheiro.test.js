'use strict';
require('./_setup');

/**
 * Guardião F3 — dinheiro que quebra e dinheiro que corta (P4, P3, P5).
 *
 * Três defeitos, um assunto: número não pode ser mutilado.
 *   - P4: "R$ 24,4" quebrava de linha entre o símbolo e o valor (espaço comum
 *     no formatador) — F3.1 trocou o separador default por NBSP.
 *   - P3: ".alloc-item-bgt" cortava "orç. R$ 24,4 mil" em "orç. R$ 24,4 …",
 *     plausível e errado por 1000× — F3.2 deu piso de 104px à coluna e tirou
 *     a ellipsis do valor.
 *   - P5: o selo de cheque especial ("299,69% do limite") sumia dentro do
 *     mesmo span truncável do nome da conta — F3.3 separou nome (trunca) de
 *     selo (flex: none, nunca trunca).
 *
 * Este teste varre as 8 páginas em 390px e 1280px e falha se: (a) algum
 * trecho "R$…"/"US$…" ocupa mais de uma linha (Range API,
 * getClientRects().length > 1 — pega quebra de linha, não só NBSP ausente);
 * (b) algum elemento cujo texto casa dinheiro tem scrollWidth > clientWidth
 * (pega corte por overflow:hidden, como o .alloc-item-bgt de P3).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { readForEditor } = require('../config/config-editor.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');

const PAGES = [
  'dashboard', 'contas', 'transacoes', 'plano',
  'relatorios', 'forecast', 'configuracao', 'sobre',
];
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
];

/** Roda no browser: para cada trecho "R$…"/"US$…" num nó de texto, mede se a
 * Range dele ocupa mais de uma linha (quebra) e se o elemento que o contém
 * transborda (corte por overflow:hidden). Ambos são mutilação de número.
 * @returns {string[]} */
const SCAN_MONEY = () => {
  const MONEY_RE = /[−+-]?(?:R\$|US\$)[\s ]*[\d.,]+(?:[\s ]*(?:mil|mi|bi))?/g;
  const bad = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seenOverflow = new Set();
  /** @type {Text | null} */
  let node;
  // eslint-disable-next-line no-cond-assign
  while ((node = /** @type {any} */ (walker.nextNode()))) {
    const text = node.textContent || '';
    if (!/[Rr$]/.test(text)) continue;
    // .sr-only é clip:1px por padrão de a11y — largura 1px é o desenho, não
    // corte visível. Texto invisível também não tem "linha" que quebrar.
    if (node.parentElement && node.parentElement.closest('.sr-only')) continue;
    MONEY_RE.lastIndex = 0;
    let m;
    // eslint-disable-next-line no-cond-assign
    while ((m = MONEY_RE.exec(text))) {
      const trecho = m[0];
      const range = document.createRange();
      range.setStart(node, m.index);
      range.setEnd(node, m.index + trecho.length);
      const rects = range.getClientRects();
      const el = node.parentElement;
      const cls = el ? (el.getAttribute('class') || '').trim().split(/\s+/).join('.') : '?';
      if (rects.length > 1) {
        bad.push(`quebra de linha: "${trecho}" em .${cls} (${rects.length} linhas)`);
      }
      if (el && !seenOverflow.has(el)) {
        seenOverflow.add(el);
        const cs = getComputedStyle(el);
        if (cs.overflow !== 'visible' || cs.overflowX !== 'visible') {
          if (el.scrollWidth > el.clientWidth + 1) {
            bad.push(`corte por overflow: "${trecho}" em .${cls} `
              + `(scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth})`);
          }
        }
      }
    }
  }
  return bad;
};

test('nenhum trecho de dinheiro quebra de linha ou corta por overflow, nas 8 páginas × 390/1280px', async t => {
  const server = createFakeServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  /** @type {Record<string, string[]>} */
  const falhas = {};

  for (const viewport of VIEWPORTS) {
    for (const pageKey of PAGES) {
      const page = await browser.newPage({ viewport });
      t.after(() => page.close());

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
      if (pageKey === 'configuracao') {
        await page.locator('[data-path="plano.fixedRatioMax"]').waitFor({ timeout: 10000 });
        const planBad = await page.evaluate(SCAN_MONEY);
        if (planBad.length) falhas[`${pageKey} @ ${viewport.width}px` + ' / Plano'] = planBad;
        await page.locator('#cfg-tabs [data-aba="contas"]').click();
        await page.locator('#cfg-contas').waitFor({ timeout: 10000 });
      }

      const bad = await page.evaluate(SCAN_MONEY);
      if (bad.length) falhas[`${pageKey} @ ${viewport.width}px`] = bad;
    }
  }

  const linhas = Object.entries(falhas)
    .flatMap(([pg, itens]) => [`[${pg}]`, ...itens.map(i => '  ' + i)]);
  assert.deepEqual(linhas, [],
    'dinheiro mutilado (quebra de linha ou corte por overflow):\n' + linhas.join('\n'));
});
