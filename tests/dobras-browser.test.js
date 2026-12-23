'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, ROOT } = require('./_web-harness.js');

const BLOCOS = `
  <div id="host">
    <details id="d1" data-dobra="t.padrao-fechado" data-dobra-padrao="fechado" open><summary>A</summary>x</details>
    <details id="d2" data-dobra="t.padrao-aberto" data-dobra-padrao="aberto"><summary>B</summary>x</details>
    <details id="d3" data-dobra="t.html"><summary>C</summary>x</details>
    <div id="sec" data-dobra-container>
      <button id="btn" type="button" data-dobra="t.botao" data-dobra-padrao="fechado" data-dobra-hidden
        aria-expanded="true" aria-controls="painel">Botão</button>
      <div id="painel">conteúdo</div>
    </div>
  </div>`;

async function abrir(t, { storage = true } = {}) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('about:blank');
  await page.route('http://dobras.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('http://dobras.test/');
  if (!storage) {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new Error('bloqueado'); } });
    });
    await page.reload();
  }
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'dobras.js') });
  await page.evaluate(html => {
    document.body.innerHTML = html;
    // O observador roda em microtask; devolve depois dele.
  }, BLOCOS);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  return page;
}

const estado = (page, id) => page.evaluate(sel => {
  const el = document.querySelector(sel);
  return el instanceof HTMLDetailsElement ? el.open : el.getAttribute('aria-expanded') === 'true';
}, id);

test('padrão inicial: data-dobra-padrao vence o HTML e, sem atributo, vale o HTML', async t => {
  const page = await abrir(t);
  assert.equal(await estado(page, '#d1'), false);
  assert.equal(await estado(page, '#d2'), true);
  assert.equal(await estado(page, '#d3'), false);
  assert.equal(await estado(page, '#btn'), false);
  assert.equal(await page.evaluate(() => document.getElementById('painel').hidden), true);
  assert.equal(await page.evaluate(() => localStorage.getItem('actualplus.dobras')), null,
    'aplicar o padrão não grava escolha');
});

test('escolha do usuário em details é gravada e sobrevive a re-render e recarga', async t => {
  const page = await abrir(t);
  await page.locator('#d1 > summary').click();
  await page.locator('#d2 > summary').click();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('actualplus.dobras'))),
    { 't.padrao-fechado': true, 't.padrao-aberto': false });

  await page.evaluate(html => { document.getElementById('host').outerHTML = html; }, BLOCOS);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  assert.equal(await estado(page, '#d1'), true);
  assert.equal(await estado(page, '#d2'), false);

  await page.reload();
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'dobras.js') });
  await page.evaluate(html => { document.body.innerHTML = html; }, BLOCOS);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  assert.equal(await estado(page, '#d1'), true);
});

test('botão com aria-expanded: clique grava, container e painel acompanham, re-render restaura', async t => {
  const page = await abrir(t);
  await page.evaluate(() => {
    // Delegação da página: alterna aria-expanded como `initCollapsibles` faz.
    document.getElementById('host').addEventListener('click', e => {
      const b = /** @type {Element} */ (e.target).closest('button');
      if (b) b.setAttribute('aria-expanded', String(b.getAttribute('aria-expanded') !== 'true'));
    });
  });
  await page.locator('#btn').click();
  assert.equal(await estado(page, '#btn'), true);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('actualplus.dobras'))), { 't.botao': true });

  await page.evaluate(html => { document.getElementById('host').outerHTML = html; }, BLOCOS);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  assert.equal(await estado(page, '#btn'), true);
  assert.equal(await page.evaluate(() => document.getElementById('sec').classList.contains('open')), true);
  assert.equal(await page.evaluate(() => document.getElementById('painel').hidden), false);
  assert.equal(await page.evaluate(() => document.getElementById('painel').getAttribute('aria-hidden')), 'false');
});

test('botão com aria-expanded: mudar o painel refaz os alvos de tooltip', async t => {
  const page = await abrir(t);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__preparados = [];
    w.prepareTooltipTargets = panel => w.__preparados.push(panel && panel.id);
  });

  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.Dobras.forceOpen(document.getElementById('btn'));
  });
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__preparados), ['painel'],
    'abrir pelo Dobras prepara o conteúdo que saiu de aria-hidden');
  assert.equal(await page.evaluate(() => document.getElementById('painel').getAttribute('aria-hidden')), 'false');

  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    document.getElementById('btn').removeAttribute('data-dobra-forcada');
    w.Dobras.set('t.botao', false);
    w.__preparados.length = 0;
    w.Dobras.restore(document.getElementById('host'));
  });
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__preparados), ['painel'],
    'fechar pelo Dobras também refaz o estado dos alvos');
  assert.equal(await page.evaluate(() => document.getElementById('painel').getAttribute('aria-hidden')), 'true');
});

test('storage indisponível: a escolha vale na sessão e nada quebra', async t => {
  const page = await abrir(t, { storage: false });
  const erros = [];
  page.on('pageerror', e => erros.push(e.message));
  assert.equal(await estado(page, '#d1'), false);
  await page.locator('#d1 > summary').click();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  await page.evaluate(html => { document.getElementById('host').outerHTML = html; }, BLOCOS);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  assert.equal(await estado(page, '#d1'), true, 'a sessão lembra mesmo sem storage');
  assert.deepEqual(erros, []);
});

test('abertura forçada vale mais que a escolha salva e não é gravada como escolha', async t => {
  const page = await abrir(t);
  await page.evaluate(() => /** @type {any} */ (window).Dobras.set('t.forcada', false));
  const forcada = '<details id="f1" data-dobra="t.forcada" data-dobra-padrao="fechado" data-dobra-forcada open><summary>F</summary>x</details>';

  // Caso 1: o markup já nasce forçado (erro de validação) e o observador não o fecha.
  await page.evaluate(html => { document.getElementById('host').insertAdjacentHTML('beforeend', html); }, forcada);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await estado(page, '#f1'), true, 'erro de validação precisa ficar visível');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).Dobras.get('t.forcada')), false, 'a abertura não vira escolha');

  // Caso 2: abertura síncrona logo após inserir o nó (navegação até o campo) sobrevive ao observador.
  await page.evaluate(() => {
    document.getElementById('f1').remove();
    document.getElementById('host').insertAdjacentHTML('beforeend',
      '<details id="f2" data-dobra="t.forcada" data-dobra-padrao="fechado"><summary>F</summary>x</details>');
    /** @type {any} */ (window).Dobras.forceOpen(document.getElementById('f2'));
  });
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await estado(page, '#f2'), true, 'o observador não fecha o destino da navegação');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).Dobras.get('t.forcada')), false, 'a abertura não vira escolha');

  // A ação seguinte do usuário volta a ser gravada.
  await page.locator('#f2 > summary').click();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await estado(page, '#f2'), false);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).Dobras.get('t.forcada')), false);
  await page.locator('#f2 > summary').click();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).Dobras.get('t.forcada')), true, 'escolha do usuário é gravada');
});
