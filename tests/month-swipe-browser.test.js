'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions } = require('./_web-harness.js');

/** Carrega a implementação real do gesto sem inicializar o shell inteiro. */
async function installMonthSwipe(page) {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const start = appJs.indexOf('function initMonthSwipe(');
  const end = appJs.indexOf('// ─── TAB BAR', start);
  assert.ok(start >= 0 && end > start, 'bloco de swipe mensal não encontrado em web/app.js');
  await page.evaluate(source => {
    // eslint-disable-next-line no-eval
    (0, eval)(source + '\nwindow.initMonthSwipe = initMonthSwipe;');
  }, appJs.slice(start, end));
}

test('pinça não cancela zoom nem dispara atualização ou troca de mês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true });
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const source = appJs.slice(appJs.indexOf('function initPullToRefresh('), appJs.indexOf('// ─── TAB BAR'));
  for (const initialFingers of [1, 2]) {
    await page.setContent('<div id="scroll"><div class="db-inner">Conteúdo</div></div>');
    const result = await page.evaluate(({ source, initialFingers }) => {
      // eslint-disable-next-line no-eval
      (0, eval)(source);
      const scroller = document.getElementById('scroll');
      let changes = 0;
      window.initPullToRefresh(scroller, async () => { changes++; });
      window.initMonthSwipe(scroller, () => { changes++; }, () => { changes++; });
      function dispatch(type, fingers, x, y) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const points = Array.from({ length: fingers }, (_, i) => ({ clientX: x + i * 50, clientY: y }));
        Object.defineProperty(event, 'touches', { value: points });
        Object.defineProperty(event, 'changedTouches', { value: [{ clientX: x, clientY: y }] });
        scroller.dispatchEvent(event);
        return event.defaultPrevented;
      }
      dispatch('touchstart', initialFingers, 100, 100);
      if (initialFingers === 1) {
        dispatch('touchmove', 1, 100, 200);
        dispatch('touchstart', 2, 100, 200);
      }
      const blocked = dispatch('touchmove', 2, 220, 300);
      dispatch('touchend', 1, 220, 300);
      dispatch('touchmove', 1, 240, 320);
      dispatch('touchend', 0, 240, 320);
      return { blocked, changes, transform: scroller.querySelector('div').style.transform };
    }, { source, initialFingers });
    assert.deepEqual(result, { blocked: false, changes: 0, transform: '' });
  }
});

/** Dispara o mesmo fluxo de eventos touch que o gesto real entrega ao handler. */
async function swipe(page, selector, fromX, toX) {
  return page.locator(selector).evaluate((target, points) => {
    function touchEvent(type, x) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const touch = { clientX: x, clientY: 100 };
      Object.defineProperty(event, 'touches', {
        value: type === 'touchend' ? [] : [touch],
      });
      Object.defineProperty(event, 'changedTouches', { value: [touch] });
      return event;
    }

    target.dispatchEvent(touchEvent('touchstart', points.fromX));
    const move = touchEvent('touchmove', points.toX);
    target.dispatchEvent(move);
    target.dispatchEvent(touchEvent('touchend', points.toX));
    return move.defaultPrevented;
  }, { fromX, toX });
}

test('swipe iniciado numa .tscroll fica com a tabela e não troca o mês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true });
  await page.setContent(`
    <div id="page-scroll">
      <div class="tscroll"><div id="table-content">conteúdo da tabela</div></div>
    </div>`);
  await installMonthSwipe(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__monthMoves = [];
    window.initMonthSwipe(
      document.getElementById('page-scroll'),
      () => w.__monthMoves.push('prev'),
      () => w.__monthMoves.push('next'),
    );
  });

  const defaultPrevented = await swipe(page, '#table-content', 180, 80);
  const monthMoves = await page.evaluate(() => (/** @type {any} */ (window)).__monthMoves);

  assert.equal(defaultPrevented, false,
    'o swipe mensal cancelou a rolagem horizontal nativa da tabela');
  assert.deepEqual(monthMoves, [],
    'o gesto da tabela foi interpretado como troca de mês');
});

// O carrossel de "Este mês" foi removido em 2026-09-12: sem faixa horizontal,
// o `initMonthSwipe` isenta só `.tscroll` (tabelas largas) e todo o resto
// troca o mês — não há mais exceção de `.mes-views`.

test('swipe fora de .tscroll continua trocando o mês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true });
  await page.setContent('<div id="page-scroll"><div id="page-content">conteúdo da página</div></div>');
  await installMonthSwipe(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__monthMoves = [];
    window.initMonthSwipe(
      document.getElementById('page-scroll'),
      () => w.__monthMoves.push('prev'),
      () => w.__monthMoves.push('next'),
    );
  });

  const defaultPrevented = await swipe(page, '#page-content', 180, 80);
  const monthMoves = await page.evaluate(() => (/** @type {any} */ (window)).__monthMoves);

  assert.equal(defaultPrevented, true,
    'o swipe mensal deixou de proteger o gesto horizontal da página');
  assert.deepEqual(monthMoves, ['next']);
});
