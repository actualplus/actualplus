'use strict';
require('./_setup');

// A visão do ano da Projeção no DOM: o seletor, a URL, os números do servidor e o layout.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');
const { renderForecast, snapshot } = require('./_forecast-harness.js');
const { anoPayload } = require('./_forecast-ano-fixture.js');

/** Página num endereço de verdade: a escolha da visão mora na URL.
 * @param {import('playwright').Browser} browser
 * @param {{search?: string, width?: number}} [o] */
async function openPage(browser, { search = '', width = 1440 } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  await page.route('http://projecao.test/**', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }));
  await page.goto('http://projecao.test/forecast' + search);
  return page;
}

const PRIVACY = require('node:path').join(__dirname, '..', 'web', 'privacy.js');

const text = async (page, selector) => semNbsp(await page.locator(selector).innerText());

test('ANO: a visão padrão não muda e só oferece o ano do servidor', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const plain = await openPage(browser);
  await renderForecast(plain, { realCss: true, localize: true });
  const before = await snapshot(plain);
  assert.equal(await plain.locator('#fc-view').isVisible(), false);

  const page = await openPage(browser);
  await renderForecast(page, { realCss: true, localize: true, ano: anoPayload() });
  assert.deepEqual(await snapshot(page), before);
  assert.equal(await text(page, '#fc-view'), 'Próximos 12 meses\nAno 2027');
  assert.equal(await page.locator('#fc-ano').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__fcUrls),
    ['/api/forecast']);
});

test('ANO: o seletor troca de visão, grava na URL e volta', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await openPage(browser);
  await renderForecast(page, { realCss: true, localize: true, ano: anoPayload() });

  await page.locator('#fc-view [data-view="ano"]').click();
  await page.locator('#fc-ano').waitFor({ state: 'visible' });
  assert.equal(new URL(page.url()).search, '?visao=ano');
  assert.equal(await page.locator('#fc-content').isVisible(), false);
  assert.equal(await page.locator('#fc-view [data-view="ano"]').getAttribute('aria-pressed'),
    'true');

  await page.getByRole('button', { name: 'Ver os próximos meses' }).click();
  await page.locator('#fc-content').waitFor({ state: 'visible' });
  assert.equal(new URL(page.url()).search, '');
  assert.equal(await page.locator('#fc-ano').isVisible(), false);
});

test('ANO: aberta por link, mostra os números do servidor e os atalhos', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await openPage(browser, { search: '?visao=ano' });
  await renderForecast(page, { realCss: true, localize: true, ano: anoPayload() });
  assert.equal(await text(page, '.phead-val >> visible=true'), 'R$ 36.000,00');
  assert.equal(await text(page, '[data-card="receita"] .fc-ano-value'), 'R$ 120.000,00');
  assert.equal(await page.locator('.fc-ano-table .dtable-row').count(), 6);
  assert.equal(await page.getByRole('link', { name: 'Ver os meses fechados' }).count(), 0);
  assert.equal((await page.locator('#fc-ano .rpt-legend').innerText()).includes('Realizado'),
    false);

  const mid = await openPage(browser, { search: '?visao=ano' });
  await renderForecast(mid, { realCss: true, localize: true,
    ano: anoPayload({ fechados: 3, emCurso: 1 }) });
  assert.equal(await mid.getByRole('link', { name: 'Ver os meses fechados' })
    .getAttribute('href'), '/relatorios#rel-grade');
  assert.match(await text(mid, '#fc-ano .rpt-legend'), /Realizado/);
});

for (const startOn of [false, true]) {
  test(`ANO: privacidade esconde e devolve o valor no canvas (abre ${startOn ? 'oculto' : 'à mostra'})`,
    async t => {
      const browser = await launchShared(chromium, chromiumLaunchOptions());
      t.after(() => browser.close());
      const page = await openPage(browser, { search: '?visao=ano' });
      await page.evaluate(on => localStorage.setItem('actualplus-privacy', on ? '1' : '0'), startOn);
      await page.evaluate(() => {
        const w = /** @type {any} */ (window);
        const draw = CanvasRenderingContext2D.prototype.fillText;
        w.__drawn = [];
        w.__clipped = [];
        CanvasRenderingContext2D.prototype.fillText = function (value, x, y, maxWidth) {
          w.__drawn.push(String(value));
          // Rótulo do fim da linha: a largura limitada ao canvas vale em qualquer fonte.
          if (this.textAlign === 'left' && String(value).includes('R$')
            && !(x + Number(maxWidth) <= this.canvas.clientWidth + 1)) {
            w.__clipped.push(String(value));
          }
          return draw.call(this, value, x, y, maxWidth);
        };
      });
      await renderForecast(page, { realCss: true, localize: true, ano: anoPayload() });
      await page.addScriptTag({ path: PRIVACY });
      await page.waitForFunction(
        () => /** @type {any} */ (window).Chart.getChart('fc-ano-canvas')?.$yearEndLabels);
      const toggle = (/** @type {boolean} */ on) => page.evaluate(value => {
        const w = /** @type {any} */ (window);
        w.__drawn = [];
        w.__clipped = [];
        w.Privacy.setEnabled(value);
        const chart = w.Chart.getChart('fc-ano-canvas');
        chart.draw();
        return {
          drawn: /** @type {string[]} */ (w.__drawn),
          clipped: /** @type {string[]} */ (w.__clipped),
          ends: chart.$yearEndLabels.map((/** @type {{text: string}} */ end) => end.text),
          right: chart.chartArea.right,
          dom: /** @type {HTMLElement} */ (document.getElementById('fc-ano')).textContent ?? '',
        };
      }, on);
      const hidden = await toggle(true);
      const shown = await toggle(false);
      const again = await toggle(true);
      for (const state of [hidden, again]) {
        assert.deepEqual(state.drawn.filter(v => v.includes('R$') && /\d/.test(v)), []);
        assert.equal(state.ends.length, 2);
        for (const end of state.ends) assert.match(end, /^[^\d]*•[^\d]*$/);
        assert.doesNotMatch(semNbsp(state.dom), /R\$ ?\d/);
      }
      for (const end of shown.ends) {
        assert.match(end, /\d/);
        assert.ok(shown.drawn.includes(end));
      }
      assert.match(semNbsp(shown.dom), /R\$ ?\d/);
      assert.equal(hidden.right, shown.right);
      for (const state of [hidden, shown, again]) assert.deepEqual(state.clipped, []);
    });
}

test('ANO: a coluna acima do orçado usa o tom de alerta do card de despesa', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await openPage(browser, { search: '?visao=ano' });
  await renderForecast(page, { realCss: true, localize: true, ano: anoPayload() });
  const color = (/** @type {string} */ selector) => page.locator(selector).first()
    .evaluate(node => getComputedStyle(node).color);
  const alert = await color('[data-card="despesa"] .fc-ano-note.val-neg');
  assert.equal(await color('.fc-ano-table .dtable-row .fc-ano-over'), alert);
  assert.equal(await page.locator('.fc-ano-over').count(), 6);
  assert.notEqual(await color('.fc-ano-table .dtable-row .num:not(.fc-ano-over)'), alert);
});

test('ANO: a releitura em segundo plano mantém o foco', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await openPage(browser, { search: '?visao=ano' });
  await renderForecast(page, { realCss: true, localize: true, ano: anoPayload() });
  await page.locator('[data-keep="ano-window"]').focus();
  await page.evaluate(() => /** @type {any} */ (window).ForecastAno.load());
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-keep')),
    'ano-window');
});

for (const width of [360, 390, 481, 768, 1024, 1440]) {
  test(`ANO: sem rolagem lateral, número cortado ou rótulo sobreposto em ${width}px`,
    async t => {
      const browser = await launchShared(chromium, chromiumLaunchOptions());
      t.after(() => browser.close());
      const page = await openPage(browser, { search: '?visao=ano', width });
      const ano = anoPayload({ fechados: 3, emCurso: 1 });
      // Linhas finais iguais: o pior caso para os dois rótulos.
      ano.meses[11].orcado.resultadoAcumulado = ano.meses[11].projetado.resultadoAcumulado;
      await renderForecast(page, { realCss: true, localize: true, ano });
      await page.waitForFunction(
        () => /** @type {any} */ (window).Chart.getChart('fc-ano-canvas')?.$yearEndLabels);
      const found = await page.evaluate(() => {
        const w = /** @type {any} */ (window);
        const [first, second] = w.Chart.getChart('fc-ano-canvas').$yearEndLabels;
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          clipped: [...document.querySelectorAll('#fc-ano .num, #fc-ano .phead-val')]
            .filter(e => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1)
            .map(e => e.textContent),
          gap: second.y - first.y,
          headHeight: /** @type {HTMLElement} */ (
            document.querySelector('.fc-ano-head .phead-val')).offsetHeight,
          columns: [...document.querySelectorAll('.fc-ano-table .dtable-hd > *')]
            .filter(e => e.checkVisibility()).length,
        };
      });
      assert.equal(found.overflow <= 0, true);
      assert.ok(found.headHeight < 45, `resultado quebrou em linhas: ${found.headHeight}px`);
      assert.deepEqual(found.clipped, []);
      assert.ok(found.gap >= 14);
      assert.equal(found.columns, width <= 480 ? 4 : 6);
    });
}

test('ANO: releitura atrasada dos 12 meses não reaparece sobre a visão do ano', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await openPage(browser);
  await renderForecast(page, { realCss: true, localize: true, ano: anoPayload() });
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    const fetchNow = w.cachedFetch;
    w.cachedFetch = async (url, options) => {
      if (url === '/api/forecast') w.__late = () => options.onUpdate(w.__fcPayload);
      return fetchNow(url);
    };
    return w.ForecastAno.load();
  });
  await page.locator('#fc-view [data-view="ano"]').click();
  await page.locator('#fc-ano').waitFor({ state: 'visible' });
  await page.evaluate(() => /** @type {any} */ (window).__late());
  assert.equal(await page.locator('#fc-content').isVisible(), false);
});
