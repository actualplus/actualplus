'use strict';
require('./_setup');

/**
 * Microlayout do telefone, medido no motor do iPhone (fase 2 da revisão de
 * design): tag de linha que não quebra, valor do calendário numa linha,
 * rótulo da barra do Destino que degrada em vez de empilhar, tiles do Mercado,
 * estatísticas da Automação em 2×2, eixo do Plano sem giro e alvos de toque de
 * 44px. Páginas reais do fake server de tools/screenshots (fixtures cruas).
 *
 * WebKit, não Chromium: o app é usado só pelo iPhone, e a quebra de linha
 * depende da métrica da fonte no motor. Sem o binário do WebKit o teste se
 * declara pulado — CI sem WebKit não fica vermelha (mesmo padrão de
 * tests/plano-browser.test.js). O Destino no desktop roda em Chromium.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

const PHONE = { viewport: IPHONE_VIEWPORT, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const TOUCH_MIN = 44;

let server;
let base;
let webkitAvailable = true;

before(async () => {
  server = createFakeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    webkitAvailable = false;
  }
});

after(() => { server.close(); });

/** Abre `route` no telefone e espera o conteúdo da página. */
async function openPhone(t, route, ready) {
  if (!webkitAvailable) {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ ...PHONE, colorScheme: 'dark' })).newPage();
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  await gotoQuiet(page, `${base}${route}`, { timeout: 25000 }).catch(() => {});
  await page.waitForSelector(ready, { state: 'visible', timeout: 12000 });
  await page.waitForTimeout(500);
  return page;
}

/** Roda NO BROWSER: elementos que renderizam em mais de uma linha. */
function multiLine(selector) {
  return [...document.querySelectorAll(selector)].filter((el) => {
    const box = el.getBoundingClientRect();
    if (box.width === 0) return false;
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.4;
    return box.height > lineHeight * 1.5;
  }).map((el) => `${el.className} «${el.textContent.trim()}» ${Math.round(el.getBoundingClientRect().height)}px`);
}

/** Roda NO BROWSER: alvos visíveis abaixo de `min` px de altura. */
function shortTargets([selector, min]) {
  return [...document.querySelectorAll(selector)].filter((el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height < min - 0.5;
  }).map((el) => `${el.className || el.tagName} «${el.textContent.trim().slice(0, 30)}» ${Math.round(el.getBoundingClientRect().height)}px`);
}

/** Roda NO BROWSER: a rosca e a legenda do Destino cabem no card — uma linha
 *  por fatia, valor e percentual sem vazar e nada rolando na horizontal. */
function destinoFit() {
  const card = document.querySelector('#dash-mes-destino');
  const canvas = document.querySelector('.destino-canvas');
  const rows = [...document.querySelectorAll('.destino-leg')].map((el) => /** @type {HTMLElement} */ (el));
  const chart = canvas && /** @type {any} */ (window).Chart?.getChart(canvas);
  const wrap = /** @type {HTMLElement|null} */ (document.querySelector('.destino-donut-wrap'));
  return {
    segments: chart ? chart.data.labels.length : 0,
    horizontalOverflow: !!card && card.scrollWidth > card.clientWidth + 1,
    donutWidth: wrap ? Math.round(wrap.getBoundingClientRect().width) : 0,
    cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
    rows: rows.map((row) => {
      const lbl = /** @type {HTMLElement|null} */ (row.querySelector('.destino-leg-lbl'));
      const val = /** @type {HTMLElement|null} */ (row.querySelector('.destino-leg-value'));
      const pct = /** @type {HTMLElement|null} */ (row.querySelector('.destino-leg-pct'));
      return {
        idx: row.dataset.idx,
        text: lbl ? lbl.textContent.trim() : '',
        visible: row.getBoundingClientRect().width > 0,
        overflows: row.scrollWidth > row.clientWidth + 1,
        valOverflows: !!val && val.scrollWidth > val.clientWidth + 1,
        pct: pct ? pct.textContent.trim() : '',
      };
    }),
  };
}

/** Espera a rosca do Destino montar (Chart.js) antes de medir. */
async function destinoSettled(page) {
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.destino-canvas');
    const chart = canvas && /** @type {any} */ (window).Chart?.getChart(canvas);
    return !!(chart && chart.data.labels.length && document.querySelectorAll('.destino-leg').length);
  }, null, { timeout: 8000 }).catch(() => {});
  return page.evaluate(destinoFit);
}

function assertDestinoFit(fit, label) {
  assert.ok(fit.segments > 0, `${label}: a rosca do Destino precisa de fatias`);
  assert.equal(fit.rows.filter((row) => row.visible).length, fit.segments,
    `${label}: a legenda lista exatamente uma linha por fatia da rosca`);
  assert.equal(fit.horizontalOverflow, false, `${label}: o card do Destino passou a rolar na horizontal`);
  assert.ok(fit.donutWidth > 0 && fit.donutWidth <= fit.cardWidth,
    `${label}: a rosca (${fit.donutWidth}px) não cabe no card (${fit.cardWidth}px)`);
  for (const row of fit.rows) {
    assert.equal(row.overflows, false, `${label}: linha ${row.idx} («${row.text}») vaza na horizontal`);
    assert.equal(row.valOverflows, false, `${label}: valor da linha ${row.idx} («${row.text}») vaza na horizontal`);
    assert.ok(row.text.length > 0, `${label}: linha ${row.idx} ficou sem o nome do grupo/pilar`);
    assert.match(row.pct, /^\d+([.,]\d)?%$/, `${label}: linha ${row.idx} («${row.text}») perdeu o percentual`);
  }
}

test('telefone · Dashboard: Destino, calendário, tag da Agenda e links de card', async (t) => {
  const page = await openPhone(t, '/dashboard', '#dash-content');
  if (!page) return;
  assertDestinoFit(await destinoSettled(page), 'Dashboard 390px');

  assert.deepEqual(await page.evaluate(multiLine, '.rcal-v'), [],
    'valor do calendário quebrou em duas linhas ("−2,9 / mil")');
  const legendRows = await page.evaluate(() => {
    const tops = [...document.querySelectorAll('.rcal-legend .tl-leg')].map((leg) => Math.round(leg.getBoundingClientRect().top));
    return new Set(tops).size;
  });
  assert.equal(legendRows, 1, 'a legenda do Calendário é um bloco numa linha só — "Agendado" não desce sozinho');

  assert.deepEqual(await page.evaluate(multiLine, '.sched-label'), [], 'tag da Agenda quebrou linha');
  // O selo "pendente" (estado padrão das seções) fica só para leitores de tela
  // no card compacto; os selos visíveis continuam ao lado do nome.
  const tagBesideName = await page.evaluate(() => [...document.querySelectorAll('.sched-name > .sched-label')]
    .filter(tag => tag.getBoundingClientRect().width > 2)
    .every((tag) => {
      const name = /** @type {HTMLElement} */ (tag.parentElement.querySelector('.sched-name-text'));
      return tag.getBoundingClientRect().left >= name.getBoundingClientRect().right - 1;
    }));
  assert.ok(tagBesideName, 'tag da Agenda desceu para baixo do nome em vez de ficar ao lado');

  assert.deepEqual(await page.evaluate(shortTargets, ['.dash-safety-link, .upc-link', TOUCH_MIN]), [],
    `link de card precisa de ${TOUCH_MIN}px no telefone`);
  // Linhas de grupo do Destino: 40px (sem linha separadora entre elas).
  assert.deepEqual(await page.evaluate(shortTargets, ['.destino-leg', 40]), [],
    'linha de grupo do Destino precisa de 40px no telefone');
});

test('telefone · Transações: "maior despesa" em uma linha, em caixa normal', async (t) => {
  const page = await openPhone(t, '/transacoes', '#trx-content');
  if (!page) return;
  const tag = page.locator('.txn-largest');
  assert.equal(await tag.count(), 1, 'a fixture precisa marcar a maior despesa');
  assert.deepEqual(await page.evaluate(multiLine, '.txn-largest'), [], '"maior despesa" quebrou em duas linhas');
  assert.equal(await tag.evaluate((el) => getComputedStyle(el).textTransform), 'none',
    'a tag vai em caixa normal, como pago/pendente/futura');
});

test('telefone · Mercado: valor, unidade e delta sem quebra; delta em linha própria', async (t) => {
  const page = await openPhone(t, '/mercado', '#mkt-content');
  if (!page) return;
  assert.deepEqual(await page.evaluate(multiLine, '.mkt-val, .mkt-dt'), [],
    'valor+unidade ou delta quebrou ("no / mês", "▼0,5 / p.p.")');
  const deltaBelow = await page.evaluate(() => [...document.querySelectorAll('.mkt-vrow')].every((row) => {
    const value = row.querySelector('.mkt-val');
    const delta = row.querySelector('.mkt-dt');
    return !delta || delta.getBoundingClientRect().top >= value.getBoundingClientRect().bottom - 1;
  }));
  assert.ok(deltaBelow, 'no telefone o delta fica na linha abaixo do valor, em todo tile');
});

test('telefone · Automação: estatísticas em 2×2 e "Ver amostras" com 44px', async (t) => {
  const page = await openPhone(t, '/automacao', '#ir-content');
  if (!page) return;
  const columns = await page.locator('.ir-evidence-metrics').first()
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.equal(columns, 2, 'as quatro estatísticas da proposta ficam em 2×2, não empilhadas');
  assert.deepEqual(await page.evaluate(shortTargets, ['.ir-evidence summary', TOUCH_MIN]), []);
});

test('telefone · Contas: cabeçalho colapsável de Dívidas/Investimentos com 44px', async (t) => {
  const page = await openPhone(t, '/contas', '#cnt-content');
  if (!page) return;
  assert.ok(await page.locator('.acct-sec-hd').count() > 0, 'a fixture precisa das seções colapsáveis');
  assert.deepEqual(await page.evaluate(shortTargets, ['.acct-sec-hd', TOUCH_MIN]), []);
});

test('telefone · Plano: rótulos da Evolução do plano sem giro', async (t) => {
  const page = await openPhone(t, '/plano', '#pl-content');
  if (!page) return;
  await page.waitForFunction(() => {
    const canvas = document.getElementById('b4h-canvas');
    return canvas && /** @type {any} */ (window).Chart && /** @type {any} */ (window).Chart.getChart(canvas);
  }, null, { timeout: 8000 });
  const axis = await page.evaluate(() => {
    const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('b4h-canvas'));
    return { rotation: chart.scales.x.labelRotation, first: chart.scales.x.ticks[0].label };
  });
  assert.equal(axis.rotation, 0, 'o eixo x da Evolução girou os rótulos');
  assert.ok(Array.isArray(axis.first), `a primeira barra leva o ano numa segunda linha: ${JSON.stringify(axis.first)}`);
});

test('desktop · Destino: rosca e legenda cabem no card, uma linha por fatia', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
    await gotoQuiet(page, `${base}/dashboard`, { timeout: 25000 }).catch(() => {});
    await page.waitForSelector('.destino-canvas', { state: 'visible', timeout: 12000 });
    await page.waitForTimeout(300);
    assertDestinoFit(await destinoSettled(page), 'Dashboard 1920px');

    // A rosca acompanha a largura do card: estreitando a janela, a legenda
    // continua com uma linha por fatia e sem vazar.
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.waitForTimeout(300);
    assertDestinoFit(await destinoSettled(page), 'Dashboard 1024px');
  } finally { await browser.close(); }
});
