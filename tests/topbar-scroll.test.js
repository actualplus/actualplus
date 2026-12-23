'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, installTopbarScroll } = require('./_web-harness.js');

// Shell mínimo: topbar (marca + botão + título) e o único scroller da página,
// com 1200px de conteúdo dentro de 200px de viewport.
const SHELL = `
  <style>
    .db-topbar { display: flex; gap: 8px; align-items: center; height: 44px; }
    #page-content { position: relative; }
    .alerts-scrim, .alerts-panel { display: none; }
    .is-open .alerts-panel { display: block; position: absolute; top: 44px; right: 0; z-index: 70; background: #222; }
    .alerts-anchor { position: relative; }
    .db-topbar { position: relative; z-index: 60; }
    .db-scroll { height: 200px; overflow: auto; }
    .db-scroll > .filler { height: 1200px; }
  </style>
  <div class="db-topbar">
    <a href="/sobre" class="tb-brand" aria-label="Sobre"><img src="" alt="" width="10" height="10"></a>
    <h1 class="db-page-title">Contas</h1>
    <div class="tb-right">
      <div class="alerts-anchor" id="alerts-anchor">
        <button type="button" id="btn-alerts" aria-label="Alertas">sino</button>
        <div class="alerts-scrim" id="alerts-scrim"></div>
        <section class="alerts-panel" id="alerts-panel"><h2 class="al-title">Alertas</h2><p class="al-empty">Nada pendente</p></section>
      </div>
      <button type="button" id="btn-privacy" aria-label="Ocultar valores">olho</button>
      <button type="button" id="btn-update" aria-label="Dados do orçamento">orçamento</button>
    </div>
  </div>
  <div id="page-content">
    <div class="db-scroll" id="db-scroll"><div class="filler"></div></div>
  </div>`;

// Espia Element.prototype.scrollTo e aplica o deslocamento de imediato, para as
// asserções não dependerem da animação de `behavior: smooth` do Chromium.
async function installScrollSpy(page) {
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__scrollToCalls = [];
    Element.prototype.scrollTo = function (opt) {
      w.__scrollToCalls.push(opt);
      this.scrollTop = (opt && typeof opt === 'object' ? opt.top : arguments[1]) || 0;
    };
  });
}

async function newShellPage(browser, opts) {
  const page = await browser.newPage();
  if (opts && opts.reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setContent(opts && opts.markup ? opts.markup : SHELL);
  await installScrollSpy(page);
  return page;
}

test('toque no título da topbar rola o scroller ao topo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await newShellPage(browser);
  await installTopbarScroll(page);

  await page.evaluate(() => { document.getElementById('db-scroll').scrollTop = 400; });
  await page.locator('.db-page-title').click();

  const state = await page.evaluate(() => ({
    scrollTop: document.getElementById('db-scroll').scrollTop,
    calls: (/** @type {any} */ (window)).__scrollToCalls,
  }));
  assert.equal(state.scrollTop, 0);
  assert.deepEqual(state.calls, [{ top: 0, behavior: 'smooth' }]);
});

test('toque num botão da topbar executa o botão e não rola', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await newShellPage(browser);
  await installTopbarScroll(page);

  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__btn = 0;
    document.getElementById('btn-privacy').addEventListener('click', () => { w.__btn++; });
    document.getElementById('db-scroll').scrollTop = 400;
  });
  await page.locator('#btn-privacy').click();

  const state = await page.evaluate(() => ({
    btn: (/** @type {any} */ (window)).__btn,
    scrollTop: document.getElementById('db-scroll').scrollTop,
    calls: (/** @type {any} */ (window)).__scrollToCalls.length,
  }));
  assert.equal(state.btn, 1, 'o handler do botão não rodou');
  assert.equal(state.scrollTop, 400, 'o toque no botão foi sequestrado pelo scroll-to-top');
  assert.equal(state.calls, 0);
});

test('toque dentro do painel do sino (título, estado vazio) não rola a página', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await newShellPage(browser);
  await installTopbarScroll(page);

  await page.evaluate(() => { document.getElementById('db-scroll').scrollTop = 400; });
  await page.evaluate(() => document.getElementById('alerts-anchor').classList.add('is-open'));
  await page.locator('.al-title').click();
  await page.locator('.al-empty').click();

  const state = await page.evaluate(() => ({
    scrollTop: document.getElementById('db-scroll').scrollTop,
    calls: (/** @type {any} */ (window)).__scrollToCalls.length,
  }));
  assert.equal(state.scrollTop, 400, 'o toque no painel do sino virou scroll-to-top');
  assert.equal(state.calls, 0);
});

test('toque na topbar com a página já no topo é inerte', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await newShellPage(browser);
  await installTopbarScroll(page);

  await page.evaluate(() => { document.getElementById('db-scroll').scrollTop = 0; });
  await page.locator('.db-page-title').click();

  const calls = await page.evaluate(() => (/** @type {any} */ (window)).__scrollToCalls.length);
  assert.equal(calls, 0);
});

test('prefers-reduced-motion troca behavior de smooth para auto', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await newShellPage(browser, { reducedMotion: true });
  await installTopbarScroll(page);

  await page.evaluate(() => { document.getElementById('db-scroll').scrollTop = 400; });
  await page.locator('.db-page-title').click();

  const calls = await page.evaluate(() => (/** @type {any} */ (window)).__scrollToCalls);
  assert.deepEqual(calls, [{ top: 0, behavior: 'auto' }]);
});

test('sobrevive à troca de página: rola o scroller NOVO', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await newShellPage(browser);
  await installTopbarScroll(page);

  // O router reescreve #page-content; a topbar persiste. O scroller novo usa
  // id="fc-scroll" (Projeção) para provar que o seletor é por classe.
  await page.evaluate(() => {
    document.getElementById('page-content').innerHTML =
      '<div class="db-scroll" id="fc-scroll"><div class="filler"></div></div>';
    document.getElementById('fc-scroll').scrollTop = 400;
  });
  await page.locator('.db-page-title').click();

  const scrollTop = await page.evaluate(() => document.getElementById('fc-scroll').scrollTop);
  assert.equal(scrollTop, 0);
});

test('página sem topbar (standalone): o init não lança', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await newShellPage(browser, {
    markup: '<div id="page-content"><div class="db-scroll"><div style="height:1200px"></div></div></div>',
  });
  await installTopbarScroll(page);
  assert.ok(true);
});
