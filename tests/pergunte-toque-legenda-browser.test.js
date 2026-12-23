'use strict';
// @ts-check
require('./_setup');

// Em tela de toque o Pergunte vira ícone da topbar (sem botão fixo sobre o conteúdo); com mouse segue flutuante.
// E a legenda das despesas não corta o nome da categoria (a barra cede antes).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');

const TOQUE = [
  { nome: 'iPhone', width: 390, height: 844 },
  { nome: 'iPad retrato', width: 834, height: 1210 },
  { nome: 'iPad paisagem', width: 1210, height: 834 },
];
const LEGENDA = [[1210, 834], [1024, 768], [834, 1210], [390, 844], [1280, 800], [1440, 900], [1920, 1080]];

/** @param {import('playwright').Page} page */
function mockStatus(page) {
  return page.route('**/api/pergunte/status', route => route.fulfill({ json: {
    ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
}

/** @param {import('node:test').TestContext} t */
async function ambiente(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  return { browser, base: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}` };
}

test('Pergunte: em tela de toque vive na topbar ao lado do sino; com mouse continua flutuante', async t => {
  const { browser, base } = await ambiente(t);
  for (const { nome, width, height } of TOQUE) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await mockStatus(page);
    await page.goto(`${base}/dashboard`);
    const botao = page.locator('#pergunte-open');
    await botao.waitFor();
    assert.equal(await botao.evaluate(el => !!el.closest('.db-topbar .tb-right')), true, `na topbar @${nome}`);
    assert.equal(await page.locator('.pergunte-fab').count(), 0, `sem botão flutuante @${nome}`);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('body *')]
      .some(el => el.id === 'pergunte-open' && getComputedStyle(el).position === 'fixed')), false);
    assert.equal(await botao.getAttribute('aria-label'), 'Pergunte');
    const ids = await page.evaluate(() => [...document.querySelectorAll('.tb-right > *')].map(el => el.id || el.firstElementChild?.id));
    assert.ok(ids.indexOf('pergunte-open') === ids.indexOf('alerts-anchor') + 1, `ao lado do sino @${nome}: ${ids}`);
    for (const id of ['btn-alerts', 'pergunte-open', 'btn-privacy', 'btn-update']) {
      const box = /** @type {any} */ (await page.locator('#' + id).boundingBox());
      assert.ok(box && box.x >= 0 && box.x + box.width <= width, `${id} dentro da tela @${nome}`);
    }
    await botao.click();
    assert.equal(await page.locator('#pergunte-panel').evaluate(el => /** @type {HTMLDialogElement} */ (el).open), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#pergunte-panel').evaluate(el => /** @type {HTMLDialogElement} */ (el).open), false);
    await context.close();
  }
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await mockStatus(desktop);
  await desktop.goto(`${base}/dashboard`);
  await desktop.locator('.pergunte-fab#pergunte-open').waitFor();
  assert.equal(await desktop.locator('.db-topbar #pergunte-open').count(), 0);
});

test('Pergunte na topbar cabe em 360px sem empurrar sino, olho e atualizar', async t => {
  const { browser, base } = await ambiente(t);
  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await mockStatus(page);
  await page.goto(`${base}/dashboard`);
  await page.locator('#pergunte-open').waitFor();
  const caixas = await page.evaluate(() => ['btn-alerts', 'pergunte-open', 'btn-privacy', 'btn-update'].map(id => {
    const r = /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect();
    return { id, x: r.x, right: r.right, w: r.width, h: r.height };
  }));
  caixas.forEach((c, i) => {
    assert.ok(c.x >= 0 && c.right <= 360, `${c.id} fora da tela: ${JSON.stringify(c)}`);
    assert.ok(c.w >= 32 && c.h >= 32, `${c.id} pequeno`);
    if (i) assert.ok(c.x >= caixas[i - 1].right - 0.5, `${c.id} sobrepõe ${caixas[i - 1].id}`);
  });
});

test('legenda das despesas: o nome da categoria não é cortado', async t => {
  const { browser, base } = await ambiente(t);
  for (const [width, height] of LEGENDA) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard`);
    const nome = page.locator('.destino-leg-lbl', { hasText: 'Alimentação fora' }).first();
    await nome.waitFor();
    const m = await nome.evaluate(el => ({ s: el.scrollWidth, c: el.clientWidth }));
    assert.ok(m.s <= m.c, `nome cortado @${width}x${height}: ${m.s} > ${m.c}`);
    // Regra real da barra: ou tem largura legível (≥23px), ou some inteira —
    // trilha sem fundo e preenchimento colorido com `display: none`, sem fiapo.
    const barras = await page.evaluate(() => [...document.querySelectorAll('.destino-leg')].map(leg => {
      const trilha = /** @type {HTMLElement} */ (leg.querySelector('.destino-leg-track'));
      const preenchimento = /** @type {HTMLElement} */ (leg.querySelector('.destino-leg-fill'));
      return { largura: trilha.getBoundingClientRect().width,
        fundo: getComputedStyle(trilha, '::before').display,
        preenchimento: getComputedStyle(preenchimento).display };
    }));
    for (const [i, b] of barras.entries()) {
      assert.ok(b.largura >= 23 || (b.fundo === 'none' && b.preenchimento === 'none'),
        `barra ${i} com ${b.largura.toFixed(1)}px e fiapo visível @${width}x${height}` +
        ` (fundo ${b.fundo}, preenchimento ${b.preenchimento})`);
    }
    await context.close();
  }
});

test('rosca das despesas: o total central cabe dentro do furo e a legenda não corta o nome', async t => {
  const { browser, base } = await ambiente(t);
  for (const [width, height] of [[360, 780], [390, 844], [834, 1210],
    [1024, 768], [1210, 834], [1280, 800], [1440, 900], [1920, 1080]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width === 1210 });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard`);
    await page.locator('.destino-donut-center b').first().waitFor();
    const m = await page.evaluate(() => {
      const wrap = /** @type {HTMLElement} */ (document.querySelector('.destino-donut-wrap'));
      const w = wrap.getBoundingClientRect();
      const cx = w.x + w.width / 2, cy = w.y + w.height / 2;
      const furo = w.width * 0.76 * 0.89 / 2;
      const raio = (/** @type {Element} */ el) => {
        const r = range(el);
        return Math.max(...[[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]]
          .map(([x, y]) => Math.hypot(x - cx, y - cy)));
      };
      /** @param {Element} el */
      const range = el => { const g = document.createRange(); g.selectNodeContents(el); return g.getBoundingClientRect(); };
      const itens = ['.destino-donut-center span', '.destino-donut-center b'].map(q => {
        const el = /** @type {Element} */ (document.querySelector(q));
        return { q, raio: raio(el), fonte: parseFloat(getComputedStyle(el).fontSize) };
      });
      const cortados = [...document.querySelectorAll('.destino-leg-lbl')].filter(e => e.scrollWidth > e.clientWidth).length;
      return { furo, itens, cortados };
    });
    for (const i of m.itens) assert.ok(i.raio <= m.furo, `${i.q} vaza do furo @${width}: ${i.raio} > ${m.furo}`);
    assert.ok(m.itens[1].fonte >= 18, `total abaixo do nível 2 @${width}: ${m.itens[1].fonte}`);
    assert.equal(m.cortados, 0, `nome cortado @${width}`);
    await context.close();
  }
});
