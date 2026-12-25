'use strict';
// @ts-check
require('./_setup');

/**
 * Agendamentos: filtro da lista por pilar e resumo de custo recolhido no celular, no
 * shell real (servidor falso + CSS) em WebKit, sobre a fixture do módulo real.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { assertNoOverflow } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { buildAgendamentosFixture } = require('../tools/screenshots/agendamentos-fixture.js');
const { abrirResumo } = require('./_agendamentos-resumo.js');

const DESKTOP = { width: 1440, height: 900 };

/** "R$ 13.036,78" → 1303678 @param {string} text */
const cents = text => Number(text.replace(/[^\d,]/g, '').replace(',', ''));

/** @param {import('node:test').TestContext} t @param {{width: number, height: number}} viewport
 * @param {() => any} [payload] */
async function open(t, viewport, payload = buildAgendamentosFixture) {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit)');
    return null;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(webkit, { headless: true });
  const mobile = viewport.width < 768;
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile,
    serviceWorkers: 'block' });
  t.after(async () => {
    await context.close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  const page = await context.newPage();
  await page.route('**/api/agendamentos', route => route.fulfill({ json: payload() }));
  /** @type {string[]} */ const errors = [];
  // Recarregar cancela as pré-cargas em andamento; o WebKit as reporta como erro de página.
  page.on('pageerror', error => {
    if (error.message.includes('/api/') && error.message.endsWith(' due to access control checks.')) return;
    errors.push(error.message);
  });
  const { port } = /** @type {any} */ (server.address());
  await page.goto(`http://127.0.0.1:${port}/agendamentos`);
  await page.locator('#ag-content').waitFor({ state: 'visible' });
  return { page, errors };
}

/** @param {import('playwright').Page} page */
const rendered = async page => (await page.locator('.ag-row')
  .evaluateAll(rows => rows.map(r => r.getAttribute('data-id')))).sort();

/** @param {import('playwright').Locator} locator */
const focused = locator => locator.evaluate(el => el === document.activeElement);

for (const viewport of [IPHONE_VIEWPORT, DESKTOP]) {
  test(`agendamentos (${viewport.width}): filtrar por pilar, trocar, combinar e limpar`, async t => {
    const data = buildAgendamentosFixture();
    let gone = false;
    const env = await open(t, viewport, () => {
      if (!gone) return data;
      const { savings: _savings, ...byPillar } = data.byPillar;
      return { ...data, byPillar, items: data.items.filter(i => i.pillar !== 'savings') };
    });
    if (!env) return;
    const { page, errors } = env;
    await abrirResumo(page);
    const row = key => page.locator(`[data-pillar="${key}"]`);
    const clear = page.locator('#ag-pillar-clear');
    const filter = key => page.locator(`#ag-filter [data-filter="${key}"]`);
    const outIds = pillar => data.items
      .filter(i => i.direction === 'out' && (!pillar || i.pillar === pillar))
      .map(i => i.id).sort();
    const head = await page.locator('#ag-head').innerText();
    const summary = await page.locator('#ag-cost').innerText();

    for (const key of Object.keys(data.byPillar)) {
      await row(key).click();
      assert.equal(await row(key).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('[data-pillar][aria-pressed="true"]').count(), 1);
      assert.deepEqual(await rendered(page), outIds(key), key);
      const sums = await page.locator('.ag-hd-sum b').allInnerTexts();
      assert.equal(sums.reduce((total, text) => total + cents(text), 0), data.byPillar[key].total,
        `os grupos somam a linha de ${key}`);
      assert.equal(await filter('out').locator('b').innerText(), String(outIds(key).length));
      assert.equal(await filter('in').locator('b').innerText(), '0');
    }
    assert.equal(await page.locator('#ag-head').innerText(), head, 'cabeçalho não muda');
    assert.equal(await page.locator('#ag-cost').innerText(), summary, 'resumo e meses não mudam');

    await row('fixed').click();
    await row('fixed').click();
    assert.equal(await row('fixed').getAttribute('aria-pressed'), 'false');
    assert.equal(await clear.isVisible(), false);
    assert.deepEqual(await rendered(page), outIds(null));

    await filter('in').click();
    await row('guiltFree').click();
    assert.equal(await filter('out').getAttribute('aria-pressed'), 'true', 'passa para Saídas');
    assert.match(await clear.innerText(), /Gasto livre/);
    assert.equal(await clear.getAttribute('aria-label'), 'Limpar o filtro do pilar Gasto livre');
    await filter('in').click();
    assert.equal(await clear.isVisible(), false, 'Entradas limpa o pilar');
    assert.equal(await page.locator('[data-pillar][aria-pressed="true"]').count(), 0);
    await filter('all').click();
    await row('fixed').click();
    assert.equal(await filter('all').getAttribute('aria-pressed'), 'true');

    const july = data.months.find(m => m.month === '2026-07');
    const inJuly = new Set(july.occurrences.map(o => o.id));
    await page.locator('[data-month="2026-07"]').click();
    assert.deepEqual(await rendered(page), outIds('fixed').filter(id => inJuly.has(id)));
    assert.equal(await page.locator('#ag-month-clear').isVisible(), true);
    assert.equal(await clear.isVisible(), true);
    await clear.click();
    assert.equal(await page.locator('#ag-month-clear').isVisible(), true, 'o mês continua');
    assert.equal(await focused(row('fixed')), true, 'foco volta à linha do pilar');
    await page.locator('#ag-month-clear').click();

    await row('savings').focus();
    await page.keyboard.press('Enter');
    assert.equal(await row('savings').getAttribute('aria-pressed'), 'true');
    assert.equal(await focused(row('savings')), true);
    await page.keyboard.press('Space');
    assert.equal(await row('savings').getAttribute('aria-pressed'), 'false');
    assert.equal(await focused(row('savings')), true);

    await row('savings').click();
    gone = true;
    await page.evaluate(() => /** @type {any} */ (window).refreshVisiblePage());
    await row('savings').waitFor({ state: 'detached' });
    assert.equal(await clear.isVisible(), false, 'pilar que sumiu volta a mostrar todos');
    assert.equal(await page.locator('.ag-row').count(),
      data.items.filter(i => i.pillar !== 'savings').length);

    await row('fixed').click();
    await page.locator('a[href="/mercado"]').first()
      .evaluate(el => /** @type {HTMLElement} */ (el).click());
    await page.locator('#mkt-content').waitFor({ state: 'visible' });
    await page.locator('a[href="/agendamentos"]').first()
      .evaluate(el => /** @type {HTMLElement} */ (el).click());
    await page.locator('#ag-content').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-pillar][aria-pressed="true"]').count(), 0);
    assert.equal(await clear.isVisible(), false);
    await assertNoOverflow(page, { label: `pilar ${viewport.width}` });
    assert.deepEqual(errors, [], 'erros da página');
  });
}

test('agendamentos (390): resumo recolhido, lembrado, e sempre aberto no computador', async t => {
  const env = await open(t, IPHONE_VIEWPORT);
  if (!env) return;
  const { page, errors } = env;
  const toggle = page.locator('.ag-cost-toggle');
  const blocks = page.locator('#ag-cost .ag-cost > div');
  const month = page.locator('[data-month="2026-07"]');
  const visibleBlocks = async () => (await blocks.evaluateAll(list =>
    list.filter(el => el.getClientRects().length > 0).length));

  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.ok((await toggle.boundingBox()).height >= 44);
  assert.equal(await visibleBlocks(), 0, 'recolhido fica fora da ordem do teclado');
  assert.equal(await page.locator('#ag-cost .ag-bar:visible').count(), 1);
  assert.match(await page.locator('.ag-shares').innerText(), /^Fixos \d+% · Gasto livre \d+%/);
  const top = await page.locator('.ag-group').first().evaluate(el => el.getBoundingClientRect().top);
  assert.ok(top < 500, `a lista começa a ${top}px`);

  await toggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await focused(toggle), true);
  assert.equal(await visibleBlocks(), 3);
  assert.equal(await page.locator('#ag-cost .ag-bar:visible').count(), 1, 'sem repetir a barra');
  assert.ok((await page.locator('[data-pillar="savings"]').boundingBox()).height >= 44);
  // O fade de entrada muda o contraste medido: o axe só roda com a página em repouso.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter(a => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)))
    .map(a => a.finished.catch(() => undefined))));
  const axe = await new AxeBuilder({ page }).include('#ag-cost')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  assert.deepEqual(axe.violations.map(v => `${v.id}: ${v.nodes[0]?.target}`), [], 'axe');

  await page.reload();
  await page.locator('#ag-content').waitFor({ state: 'visible' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'reencontra aberto');
  await month.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'o mês não fecha o detalhe');
  await toggle.click();
  assert.equal(await visibleBlocks(), 0);
  assert.equal(await page.locator('#ag-section-title').textContent(), 'Agendamentos em julho');
  assert.equal(await page.locator('#ag-month-clear').isVisible(), true);

  await page.setViewportSize(DESKTOP);
  assert.equal(await toggle.isVisible(), false);
  assert.equal(await visibleBlocks(), 3, 'no computador abre mesmo com "recolhido" salvo');
  assert.equal(await page.locator('#ag-cost .ag-bar:visible').count(), 1);
  await page.reload();
  await page.locator('#ag-content').waitFor({ state: 'visible' });
  assert.equal(await visibleBlocks(), 3);
  assert.deepEqual(errors, [], 'erros da página');
});

test('agendamentos (390): pilar fica visível com o resumo recolhido', async t => {
  const env = await open(t, IPHONE_VIEWPORT);
  if (!env) return;
  const { page, errors } = env;
  await abrirResumo(page);
  await page.locator('[data-pillar="fixed"]').click();
  await page.locator('.ag-cost-toggle').click();
  const clear = page.locator('#ag-pillar-clear');
  assert.equal(await clear.isVisible(), true);
  assert.ok((await clear.boundingBox()).height >= 44);
  await clear.click();
  assert.equal(await clear.isVisible(), false);
  assert.equal(await focused(page.locator('.ag-cost-toggle')), true);
  assert.deepEqual(errors, [], 'erros da página');
});
