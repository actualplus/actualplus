'use strict';
// Página /holerite: navegação de mês padrão (month-nav, picker, teclado e swipe) restrita às
// competências que têm holerite. O componente é o real de web/app.js; só o gesto é sintético.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs, installMonthNav, loadWebScripts } = require('./_web-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

const entry = (month, type = 'mensal', net = 1000000) =>
  ({ month, type, parcel: null, net, savings: { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 } });

/** Outubro, julho e junho: agosto e setembro não têm holerite. */
const GAPPED = () => ({ ok: true, latest: null, history: [entry('2026-10', 'mensal', 1248000), entry('2026-10', 'plr', 500000), entry('2026-07'), entry('2026-06')] });
const SINGLE = () => ({ ok: true, latest: null, history: [entry('2026-10')] });
/** Agosto e outubro têm Mensal e PLR; setembro não tem holerite. */
const GAPPED_TYPES = () => ({ ok: true, latest: null, history: [entry('2026-10'), entry('2026-10', 'plr'), entry('2026-08'), entry('2026-08', 'plr'), entry('2026-06')] });

async function mount(page, data, remembered = null) {
  const content = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'), createLocaleContext('pt-BR'));
  await page.setContent(content);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, 'pt-BR');
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(({ payload, rememberedMonth }) => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async () => ({ data: payload, fromCache: false });
    w.__viewMonth = null;
    w.getViewMonth = () => rememberedMonth;
    w.setViewMonth = month => { w.__viewMonth = month; };
  }, { payload: data, rememberedMonth: remembered });
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

async function newPage(t, options = {}) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  return browser.newPage(options);
}

const label = page => page.locator('#hol-head .month-label');
const labelText = async page => (await label(page).innerText()).replace(/ /g, ' ').trim();

/** Mesmo fluxo de eventos touch do gesto real, a partir de `selector`. */
function swipe(page, selector, fromX, toX) {
  return page.locator(selector).evaluate((target, points) => {
    const fire = (type, x) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const touch = { clientX: x, clientY: 100 };
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [touch] });
      Object.defineProperty(event, 'changedTouches', { value: [touch] });
      target.dispatchEvent(event);
    };
    fire('touchstart', points.fromX);
    fire('touchmove', points.toX);
    fire('touchend', points.toX);
  }, { fromX, toX });
}

test('HOLERITE navegação: usa o month-nav padrão, e as setas pulam as competências sem holerite', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED());
  assert.equal(await page.locator('#hol-nav-mount.month-group > #hol-btn-prev').count(), 1);
  assert.equal(await page.locator('[data-competence], [data-hol-picker]').count(), 0, 'a navegação própria saiu');
  assert.equal(await labelText(page), 'Outubro 2026');
  assert.equal(await page.locator('#hol-btn-next').isDisabled(), true);
  assert.equal(await page.locator('#hol-btn-today').count(), 0, 'Hoje não leva a competência sem holerite');
  await page.locator('#hol-btn-prev').click();
  assert.equal(await labelText(page), 'Julho 2026', 'pula agosto e setembro');
  await page.locator('#hol-btn-prev').click();
  assert.equal(await labelText(page), 'Junho 2026');
  assert.equal(await page.locator('#hol-btn-prev').isDisabled(), true, 'a mais antiga é o limite');
  await page.locator('#hol-btn-next').click();
  assert.equal(await labelText(page), 'Julho 2026');
  await page.locator('#hol-btn-next').click();
  assert.equal(await labelText(page), 'Outubro 2026');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__viewMonth), '2026-10', 'a competência exibida vira o mês lembrado');
});

test('HOLERITE mês lembrado: abre na competência do mês lembrado', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED(), '2026-07');
  assert.equal(await labelText(page), 'Julho 2026');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__viewMonth), '2026-07');
});

test('HOLERITE mês lembrado: mês sem holerite abre na competência anterior mais próxima, com o tipo padrão', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED_TYPES(), '2026-09');
  assert.equal(await labelText(page), 'Agosto 2026', 'setembro não tem holerite');
  assert.equal(await page.locator('[data-head-type="mensal"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__viewMonth), '2026-08');
});

test('HOLERITE mês lembrado: mês anterior a todas as competências abre na mais antiga', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED(), '2025-12');
  assert.equal(await labelText(page), 'Junho 2026');
});

test('HOLERITE mês lembrado: sem mês lembrado abre na competência mais recente', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED(), null);
  assert.equal(await labelText(page), 'Outubro 2026');
});

test('HOLERITE mês lembrado: trocar a competência atualiza o mês lembrado das outras páginas', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED(), '2026-10');
  await page.locator('#hol-btn-prev').click();
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__viewMonth), '2026-07');
  await page.locator('#hol-btn-prev').click();
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__viewMonth), '2026-06');
});

const focusedId = page => page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.className));

test('HOLERITE navegação: ao chegar ao extremo pela seta, o teclado segue no rótulo do mês', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED());
  await page.locator('#hol-btn-prev').focus();
  await page.keyboard.press('Enter');
  assert.equal(await focusedId(page), 'hol-btn-prev', 'fora do extremo, o foco fica na seta');
  await page.keyboard.press('Enter');
  assert.equal(await labelText(page), 'Junho 2026');
  assert.equal(await page.locator('#hol-btn-prev').isDisabled(), true);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('month-label')), true, 'extremo antigo: foco no rótulo');
  await page.locator('#hol-btn-next').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  assert.equal(await labelText(page), 'Outubro 2026');
  assert.equal(await page.locator('#hol-btn-next').isDisabled(), true);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('month-label')), true, 'extremo recente: foco no rótulo');
});

test('HOLERITE navegação: o picker padrão só habilita as competências com holerite', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED());
  await label(page).click();
  const enabled = await page.locator('.mp-cell:not([disabled])').evaluateAll(cells => cells.map(c => c.dataset.month));
  assert.deepEqual(enabled, ['2026-06', '2026-07', '2026-10']);
  assert.equal(await page.locator('.mp-year-btn').first().isDisabled(), true, 'só há 2026');
  await page.locator('.mp-cell[data-month="2026-08"]').click({ force: true });
  assert.equal(await labelText(page), 'Outubro 2026', 'mês sem holerite não seleciona');
  await page.locator('.mp-cell[data-month="2026-07"]').click();
  assert.equal(await labelText(page), 'Julho 2026');
  assert.equal(await page.locator('.month-picker').count(), 0);
});

test('HOLERITE navegação: abas de tipo e selo ficam ao lado do componente e a troca de mês zera o tipo', async t => {
  const page = await newPage(t);
  await mount(page, GAPPED());
  assert.deepEqual(await page.locator('#hol-actions [data-head-type]').allInnerTexts(), ['Mensal', 'PLR / bônus']);
  await page.locator('[data-head-type="plr"]').click();
  assert.equal(await page.locator('[data-head-type="plr"]').getAttribute('aria-pressed'), 'true');
  await page.locator('#hol-btn-prev').click();
  await page.locator('#hol-btn-next').click();
  assert.equal(await page.locator('[data-head-type="mensal"]').getAttribute('aria-pressed'), 'true');
});

test('HOLERITE swipe: esquerda vai à mais recente, direita à mais antiga, e o extremo não faz nada', async t => {
  const page = await newPage(t, { hasTouch: true, viewport: { width: 390, height: 844 } });
  await mount(page, GAPPED());
  await swipe(page, '#hol-scroll', 250, 100);
  assert.equal(await labelText(page), 'Outubro 2026', 'já é a mais recente');
  await swipe(page, '#hol-scroll', 100, 250);
  assert.equal(await labelText(page), 'Julho 2026', 'direita: competência mais antiga, pulando as ausentes');
  await swipe(page, '#hol-scroll', 100, 250);
  assert.equal(await labelText(page), 'Junho 2026');
  await swipe(page, '#hol-scroll', 100, 250);
  assert.equal(await labelText(page), 'Junho 2026', 'já é a mais antiga');
  await swipe(page, '#hol-scroll', 250, 100);
  assert.equal(await labelText(page), 'Julho 2026', 'esquerda: competência mais recente');
  await swipe(page, '#hol-scroll', 250, 120);
  assert.equal(await labelText(page), 'Outubro 2026');
});

test('HOLERITE swipe: gesto dentro de tabela de rolagem horizontal não troca a competência', async t => {
  const page = await newPage(t, { hasTouch: true, viewport: { width: 390, height: 844 } });
  await mount(page, GAPPED());
  await page.evaluate(() => {
    const table = document.createElement('div');
    table.className = 'tscroll';
    table.id = 'tabela-larga';
    table.textContent = 'tabela';
    document.getElementById('hol-content')?.append(table);
  });
  await swipe(page, '#tabela-larga', 100, 250);
  assert.equal(await labelText(page), 'Outubro 2026');
});

test('HOLERITE navegação: com um único holerite as setas ficam desabilitadas e o gesto não faz nada', async t => {
  const page = await newPage(t, { hasTouch: true, viewport: { width: 390, height: 844 } });
  await mount(page, SINGLE());
  assert.equal(await page.locator('#hol-btn-prev').isDisabled(), true);
  assert.equal(await page.locator('#hol-btn-next').isDisabled(), true);
  await swipe(page, '#hol-scroll', 100, 250);
  await swipe(page, '#hol-scroll', 250, 100);
  assert.equal(await labelText(page), 'Outubro 2026');
});
