'use strict';
// @ts-check
require('./_setup');

// No iPhone, abrir o teclado de um campo dentro do painel do Pergunte deslocava
// o documento (o shell é `overflow: hidden` e só a `.db-scroll` rola) e a
// topbar subia junto, sumindo até reabrir o app. O shell agora zera qualquer
// rolagem do documento ao fechar o teclado, ao sair de um campo editável e ao
// fechar um <dialog> — sem tocar na `.db-scroll`, que guarda a posição de
// leitura. Em tela de toque o campo também não recebe foco automático.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');

const TELAS = [
  { nome: 'iPhone', width: 390, height: 844, toque: true },
  { nome: 'desktop', width: 1440, height: 900, toque: false },
];

/** @param {import('playwright').Page} page */
function mockStatus(page) {
  return page.route('**/api/pergunte/status', route => route.fulfill({ json: {
    ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
}

/**
 * A rolagem espúria do iOS não é reproduzível no Chromium: o documento não tem
 * overflow e `window.scrollTo` é limitado a zero. A simulação dá overflow ao
 * `.db-main` (que no WebKit é rolável por `scrollIntoView`/foco mesmo com
 * `overflow: hidden`) com um marcador absoluto fora da tela — que não mexe no
 * layout — para a topbar sair de `top: 0` como no aparelho.
 * @param {import('playwright').Page} page
 */
function simularRolagemEspuria(page) {
  return page.evaluate(() => {
    const main = /** @type {HTMLElement} */ (document.querySelector('.db-main'));
    if (!main.querySelector('[data-sim-scroll]')) {
      main.style.position = 'relative';
      const filler = document.createElement('div');
      filler.dataset.simScroll = '';
      Object.assign(filler.style, { position: 'absolute', top: '100%', left: '0', width: '1px', height: '1200px' });
      main.append(filler);
    }
    window.scrollTo(0, 300);
    main.scrollTop = 300;
  });
}

/** @param {import('playwright').Page} page */
function medir(page) {
  return page.evaluate(() => ({
    scrollY: window.scrollY,
    docTop: document.scrollingElement ? document.scrollingElement.scrollTop : 0,
    bodyTop: document.body.scrollTop,
    mainTop: /** @type {HTMLElement} */ (document.querySelector('.db-main')).scrollTop,
    topbar: document.querySelector('.db-topbar').getBoundingClientRect().top,
    lista: /** @type {HTMLElement} */ (document.querySelector('.db-scroll')).scrollTop,
    foco: document.activeElement && /** @type {HTMLElement} */ (document.activeElement).id,
  }));
}

test('Pergunte: fechar o teclado/painel devolve a topbar ao topo e preserva a rolagem da lista', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const { nome, width, height, toque } of TELAS) {
    const context = await browser.newContext({ viewport: { width, height }, ...(toque ? { hasTouch: true, isMobile: true } : {}) });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await mockStatus(page);
    await page.goto(`${base}/dashboard`);

    const launcher = page.locator('#pergunte-open');
    const panel = page.locator('#pergunte-panel');
    const question = page.locator('#pergunte-question');
    await launcher.click();
    assert.equal(await panel.isVisible(), true, `painel aberto @${nome}`);
    if (toque) assert.equal(await launcher.evaluate(el => !!el.closest('.db-topbar')), true, `botão na topbar @${nome}`);

    // Tela de toque: o teclado só abre no toque do campo, nunca ao abrir o painel.
    if (toque) assert.equal(await question.evaluate(el => el === document.activeElement), false, `foco automático ao abrir @${nome}`);
    else assert.equal(await question.evaluate(el => el === document.activeElement), true, `mouse mantém o foco ao abrir @${nome}`);

    await page.locator('#pergunte-consent').check();
    if (toque) assert.equal(await question.evaluate(el => el === document.activeElement), false, `foco automático ao aceitar @${nome}`);
    else assert.equal(await question.evaluate(el => el === document.activeElement), true, `mouse mantém o foco ao aceitar @${nome}`);

    // Posição de leitura que não pode ser perdida por nenhum reset.
    await page.screenshot({ path: `/tmp/pergunte-teclado-aberto-${width}.png` });
    await page.evaluate(() => { /** @type {HTMLElement} */ (document.querySelector('.db-scroll')).scrollTop = 120; });
    assert.ok((await medir(page)).lista > 0, `lista rolada @${nome}`);

    // 1) focusout de campo editável (teclado fechando) devolve a topbar.
    await simularRolagemEspuria(page);
    assert.ok((await medir(page)).topbar < 0, `topbar saiu do topo na simulação @${nome}`);
    await question.focus();
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    const aposBlur = await medir(page);
    assert.equal(aposBlur.topbar, 0, `topbar no topo após o focusout @${nome}`);
    assert.equal(aposBlur.scrollY, 0, `documento no topo após o focusout @${nome}`);
    assert.equal(aposBlur.mainTop, 0, `.db-main no topo após o focusout @${nome}`);
    assert.equal(aposBlur.lista, 120, `rolagem da lista preservada após o focusout @${nome}`);

    // 2) Fechar o painel também devolve a topbar e devolve o foco ao botão.
    await simularRolagemEspuria(page);
    await panel.locator('[data-close]').click();
    assert.equal(await panel.isVisible(), false, `painel fechado @${nome}`);
    // O evento `close` do <dialog> é despachado numa tarefa depois do clique:
    // espera a topbar voltar ao topo em vez de um atraso fixo (sob carga o
    // evento chega depois de 100 ms). Se nunca voltar, o `medir` abaixo falha
    // com a medida real.
    await page.waitForFunction(() => document.querySelector('.db-topbar').getBoundingClientRect().top === 0,
      undefined, { timeout: 5000 }).catch(() => undefined);
    const aposFechar = await medir(page);
    assert.equal(aposFechar.topbar, 0, `topbar no topo após fechar o painel @${nome}`);
    assert.equal(aposFechar.scrollY, 0, `documento no topo após fechar o painel @${nome}`);
    assert.equal(aposFechar.mainTop, 0, `.db-main no topo após fechar o painel @${nome}`);
    assert.equal(aposFechar.lista, 120, `rolagem da lista preservada após fechar @${nome}`);
    assert.equal(aposFechar.foco, 'pergunte-open', `foco de volta ao botão @${nome}`);
    // A captura do painel fechado volta ao topo da lista, com a topbar visível.
    await page.evaluate(() => { /** @type {HTMLElement} */ (document.querySelector('.db-scroll')).scrollTop = 0; });
    await page.screenshot({ path: `/tmp/pergunte-teclado-fechado-${width}.png` });

    // 3) viewport visual voltando à altura cheia sem campo em foco (teclado fechou).
    await launcher.click();
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      /** @type {HTMLElement} */ (document.querySelector('.db-scroll')).scrollTop = 120;
    });
    await simularRolagemEspuria(page);
    await page.evaluate(() => { window.visualViewport?.dispatchEvent(new Event('resize')); });
    const aposViewport = await medir(page);
    assert.equal(aposViewport.topbar, 0, `topbar no topo após o teclado fechar @${nome}`);
    assert.equal(aposViewport.mainTop, 0, `.db-main no topo após o teclado fechar @${nome}`);
    assert.equal(aposViewport.lista, 120, `rolagem da lista preservada após o teclado @${nome}`);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, [], `sem erros de página @${nome}`);
    await context.close();
  }
});
