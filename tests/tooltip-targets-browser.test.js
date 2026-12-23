'use strict';
// @ts-check
require('./_setup');

// `prepareTooltipTargets` (web/app.js): alvo dentro de `aria-hidden="true"`
// não pode virar parada de Tab. O teste extrai o trecho REAL do app e o roda
// no navegador, com o mesmo contrato de `#js-tooltip` que a página usa.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const ROOT = path.join(__dirname, '..');

/** @param {string} startMark @param {string} endMark */
function appSlice(startMark, endMark) {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const start = appJs.indexOf(startMark);
  const end = appJs.indexOf(endMark, start + startMark.length);
  if (start < 0 || end < 0) throw new Error(`trecho de web/app.js não encontrado: ${startMark}`);
  return appJs.slice(start, end);
}

const PREPARE_SRC = appSlice('function prepareTooltipTargets(', '/** Posiciona o tooltip');
const COLLAPSIBLE_SRC = appSlice('function setCollapsibleOpen(', '/** Rótulo do "Expandir tudo"');

/** @param {import('playwright').Page} page */
async function instalarHelper(page) {
  await page.addScriptTag({ content: PREPARE_SRC + '\nwindow.prepareTooltipTargets = prepareTooltipTargets;' });
}

test('tooltip: alvo em ancestral aria-hidden não recebe foco; fora dele recebe', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div id="js-tooltip" role="tooltip"></div>
      <div aria-hidden="true">
        <span id="dentro" data-tooltip="oculto">a</span>
        <span id="dentro-antigo" data-tooltip="oculto" tabindex="0" data-tooltip-tabindex-added="true">b</span>
      </div>
      <div id="fora"><span id="visivel" data-tooltip="visível">c</span></div>
      <div aria-hidden="false"><span id="visivel-false" data-tooltip="visível">d</span></div>
    `);
    await instalarHelper(page);
    await page.evaluate(() => (/** @type {any} */ (window).prepareTooltipTargets(document)));

    const estado = await page.evaluate(() => {
      const ler = (/** @type {string} */ id) => {
        const el = /** @type {HTMLElement} */ (document.getElementById(id));
        return {
          tabindex: el.getAttribute('tabindex'),
          describedby: el.getAttribute('aria-describedby'),
          marcado: el.dataset.tooltipTabindexAdded || null,
        };
      };
      return {
        dentro: ler('dentro'),
        dentroAntigo: ler('dentro-antigo'),
        visivel: ler('visivel'),
        visivelFalse: ler('visivel-false'),
      };
    });

    assert.deepEqual(estado.dentro, { tabindex: null, describedby: null, marcado: null },
      'alvo dentro de aria-hidden fica fora da preparação');
    assert.deepEqual(estado.dentroAntigo, { tabindex: null, describedby: null, marcado: null },
      'tabindex nosso, de um prepare anterior, sai ao detectar o ancestral oculto');
    assert.deepEqual(estado.visivel, { tabindex: '0', describedby: 'js-tooltip', marcado: 'true' },
      'alvo fora de aria-hidden continua focável e descrito');
    assert.deepEqual(estado.visivelFalse, { tabindex: '0', describedby: 'js-tooltip', marcado: 'true' },
      'aria-hidden="false" não esconde nada');
    await page.close();
  } finally {
    await browser.close();
  }
});

test('tooltip: alvo sem caixa visível fica fora do Tab e volta quando aparece', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div id="js-tooltip" role="tooltip"></div>
      <div id="fora">
        <span id="visivel" data-tooltip="visível">c</span>
        <span id="sem-caixa" data-tooltip="sem categoria"><span style="display:none">sem categoria</span></span>
        <span id="oculto" data-tooltip="oculto" style="display:none">x</span>
        <span id="muda" data-tooltip="muda">y</span>
      </div>
    `);
    await instalarHelper(page);
    await page.evaluate(() => (/** @type {any} */ (window).prepareTooltipTargets(document)));
    const ler = id => page.evaluate(/** @param {string} id */ id => {
      const el = /** @type {HTMLElement} */ (document.getElementById(id));
      const r = el.getBoundingClientRect();
      return {
        tabindex: el.getAttribute('tabindex'),
        describedby: el.getAttribute('aria-describedby'),
        marcado: el.dataset.tooltipTabindexAdded || null,
        caixa: { width: r.width, height: r.height },
      };
    }, id);

    const semCaixa = await ler('sem-caixa');
    assert.ok(semCaixa.caixa.width <= 1, `alvo sem caixa visível: largura ${semCaixa.caixa.width}px`);
    assert.deepEqual({ ...semCaixa, caixa: undefined },
      { tabindex: null, describedby: null, marcado: null, caixa: undefined },
      'alvo sem caixa visível não entra na ordem de Tab nem recebe descrição do tooltip');
    const oculto = await ler('oculto');
    assert.deepEqual({ ...oculto, caixa: undefined },
      { tabindex: null, describedby: null, marcado: null, caixa: undefined },
      'alvo dentro de display:none fica fora da preparação');
    assert.deepEqual({ ...(await ler('visivel')), caixa: undefined },
      { tabindex: '0', describedby: 'js-tooltip', marcado: 'true', caixa: undefined },
      'alvo visível continua focável e descrito');

    await page.evaluate(() => { /** @type {HTMLElement} */ (document.getElementById('muda')).style.display = 'none'; });
    await page.evaluate(() => (/** @type {any} */ (window).prepareTooltipTargets(document)));
    const mudouOculto = await ler('muda');
    assert.deepEqual({ ...mudouOculto, caixa: undefined },
      { tabindex: null, describedby: null, marcado: null, caixa: undefined },
      'tabindex adicionado por nós sai quando o alvo perde a caixa visível');

    await page.evaluate(() => { /** @type {HTMLElement} */ (document.getElementById('muda')).style.display = ''; });
    await page.evaluate(() => (/** @type {any} */ (window).prepareTooltipTargets(document)));
    assert.deepEqual({ ...(await ler('muda')), caixa: undefined },
      { tabindex: '0', describedby: 'js-tooltip', marcado: 'true', caixa: undefined },
      'alvo que volta a ter caixa visível recupera o foco');
    await page.close();
  } finally {
    await browser.close();
  }
});

test('tooltip: abrir o colapsável prepara os alvos do painel e fechar limpa o foco', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div id="js-tooltip" role="tooltip"></div>
      <div id="grupo">
        <div id="hdr" role="button" aria-expanded="false" aria-controls="painel">H</div>
        <div id="painel" aria-hidden="true"><span id="alvo" data-tooltip="dica">x</span></div>
      </div>
    `);
    await instalarHelper(page);
    await page.addScriptTag({ content: COLLAPSIBLE_SRC + '\nwindow.setCollapsibleOpen = setCollapsibleOpen;' });

    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.setCollapsibleOpen(document.getElementById('hdr'), document.getElementById('grupo'), true);
    });
    assert.equal(await page.locator('#painel').getAttribute('aria-hidden'), 'false');
    assert.equal(await page.locator('#alvo').getAttribute('tabindex'), '0',
      'painel aberto: alvo de tooltip volta a ser focável');
    assert.equal(await page.locator('#alvo').getAttribute('aria-describedby'), 'js-tooltip');

    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.setCollapsibleOpen(document.getElementById('hdr'), document.getElementById('grupo'), false);
    });
    assert.equal(await page.locator('#painel').getAttribute('aria-hidden'), 'true');
    assert.equal(await page.locator('#alvo').getAttribute('tabindex'), null,
      'painel fechado: foco que nós adicionamos sai');
    await page.close();
  } finally {
    await browser.close();
  }
});
