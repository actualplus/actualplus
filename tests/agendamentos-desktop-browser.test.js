'use strict';
// @ts-check
require('./_setup');

/**
 * Página Agendamentos no computador sem colunas nem painéis repetidos: nas
 * mensais uma coluna de valor, a ficha sem os números da linha, página maior,
 * cabeçalho dos pagamentos inteiro, conversão para mês no tooltip, gráfico com
 * escala e o subtítulo que explica a diferença para a aba. Servidor falso +
 * fixture real, WebKit em 1440 e 390. `SHOTS_DIR` grava as capturas.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { assertNoOverflow } = require('./_web-harness.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { erroInterrompido } = require('./_rota-interrompida.js');
const { abrirResumo } = require('./_agendamentos-resumo.js');

/** @typedef {{label: string, viewport: {width: number, height: number}, mobile: boolean}} Screen */
/** @type {Screen} */
const DESKTOP = { label: '1440', viewport: DESKTOP_VIEWPORT, mobile: false };
/** @type {Screen} */
const PHONE = { label: '390', viewport: IPHONE_VIEWPORT, mobile: true };
const nbsp = (/** @type {string} */ text) => text.replace(/\u00a0/g, ' ');

/** @param {import('node:test').TestContext} t @param {Screen} screen
 * @param {((data: any) => any)|null} [reshape] */
async function open(t, screen, reshape = null) {
  try { await (await launchShared(webkit, { headless: true })).close(); } catch {
    t.skip('WebKit indisponível');
    return null;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(webkit, { headless: true });
  const context = await browser.newContext({ viewport: screen.viewport,
    hasTouch: screen.mobile, isMobile: screen.mobile });
  const page = await context.newPage();
  let fechando = false;
  t.after(async () => {
    fechando = true;
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  if (reshape) {
    await page.route('**/api/agendamentos', async route => {
      try {
        const response = await route.fetch();
        await route.fulfill({ response, json: reshape(await response.json()) });
      } catch (erro) {
        if (fechando && erroInterrompido(erro)) return;
        throw erro;
      }
    });
  }
  const { port } = /** @type {any} */ (server.address());
  await page.goto(`http://127.0.0.1:${port}/agendamentos`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ag-content').waitFor({ state: 'visible', timeout: 15000 });
  await abrirResumo(page);
  return page;
}

/** @param {import('playwright').Page} page @param {string} name
 * @param {import('playwright').Locator} [target] */
async function shot(page, name, target) {
  if (!process.env.SHOTS_DIR) return;
  const file = path.join(process.env.SHOTS_DIR, `${name}.png`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  if (target) await target.screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: true });
}

/** @param {import('playwright').Page} page */
const monthlyGroup = page => page.locator('.ag-group').filter({ has: page.locator('#ag-tab-monthly') });
/** @param {import('playwright').Locator} group */
const perMonthCells = group => group.locator('.ag-pm-col')
  .evaluateAll(cells => cells.filter(c => getComputedStyle(c).display !== 'none').length);

test('1440: mensais têm uma coluna de valor; o motivo de ficar fora continua na linha', async t => {
  const page = await open(t, DESKTOP);
  if (!page) return;
  const group = monthlyGroup(page);
  assert.equal(await perMonthCells(group), 0, 'sem a coluna Por mês nas mensais');
  const ending = group.locator('.ag-row[data-id="geladeira"] .ag-name-main .ag-tag').first();
  assert.match(await ending.innerText(), /termina em/);
  assert.match(await ending.getAttribute('data-tooltip') || '', /Termina neste mês/);
  assert.ok(await perMonthCells(page.locator('.ag-group').filter({ has: page.locator('#ag-tab-weekly') })) > 0,
    'fora das mensais o valor difere do "por mês" e a coluna continua');
});

test('1440: mensal dividido, com "por mês" diferente do valor, mantém as duas colunas', async t => {
  const page = await open(t, DESKTOP, data => ({ ...data, items: data.items.map(
    (/** @type {any} */ i) => (i.id === 'aluguel' ? { ...i, perMonth: i.amount - 1000 } : i)) }));
  if (!page) return;
  assert.ok(await perMonthCells(monthlyGroup(page)) > 0);
});

for (const screen of [DESKTOP, PHONE]) {
  test(`${screen.label}: a ficha não repete o valor nem o "por mês" da linha`, async t => {
    const page = await open(t, screen);
    if (!page) return;
    const row = page.locator('.ag-row[data-id="condominio"]');
    await row.locator('summary').click();
    const ficha = row.locator('.ag-ficha');
    await ficha.waitFor({ state: 'visible' });
    const text = await ficha.innerText();
    assert.doesNotMatch(text, /^(Valor|Por mês)$/m);
    assert.match(await ficha.locator('.kv-row').first().innerText(), /Pilar\s+Fixos/);
    await shot(page, `ficha-${screen.label}`, row);
  });

  test(`${screen.label}: cabeçalho dos pagamentos vinculados inteiro`, async t => {
    // Todas as mensais contam no mês: o grupo fica com uma coluna de valor só.
    const page = await open(t, screen, data => ({ ...data, items: data.items.filter(
      (/** @type {any} */ i) => i.recurrence.kind !== 'monthly' || i.countsMonthly) }));
    if (!page) return;
    const row = page.locator('.ag-row[data-id="condominio"]');
    await row.locator('summary').click();
    const headers = row.locator('.ag-pay .dtable-hd > span');
    await headers.first().waitFor({ state: 'visible' });
    const clipped = await headers.evaluateAll(cells => cells
      .filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.textContent));
    assert.deepEqual(clipped, []);
    const first = await headers.first().boundingBox();
    assert.ok(first && first.width >= 72, `coluna Data com ${first?.width}px`);
    await assertNoOverflow(page, { label: `ficha ${screen.label}` });
  });
}

/** @param {number} extras */
const longMonthly = extras => (/** @type {any} */ data) => {
  const base = data.items.find((/** @type {any} */ i) => i.id === 'aluguel');
  const more = Array.from({ length: extras },
    (_, n) => ({ ...base, id: `extra-${n}`, name: `Extra ${n}` }));
  return { ...data, items: [...data.items, ...more] };
};

test('1440: 37 itens cabem numa página; no celular continuam 20 por página', async t => {
  const count = (/** @type {import('playwright').Page} */ page) =>
    monthlyGroup(page).locator('.pill').first().innerText().then(Number);
  const probe = await open(t, DESKTOP);
  if (!probe) return;
  const extras = 37 - await count(probe);
  for (const screen of [DESKTOP, PHONE]) {
    const page = await open(t, screen, longMonthly(extras));
    if (!page) return;
    const group = monthlyGroup(page);
    assert.equal(await count(page), 37);
    assert.equal(await group.locator('.ag-row').count(), screen.mobile ? 20 : 37);
    assert.equal(await group.locator('.ag-pagination').count(), screen.mobile ? 1 : 0);
  }
});

test('1440: estreitar e alargar a janela refaz a paginação', async t => {
  const page = await open(t, DESKTOP, longMonthly(30));
  if (!page) return;
  const group = monthlyGroup(page);
  assert.equal(await group.locator('.ag-pagination').count(), 0);
  await page.setViewportSize(IPHONE_VIEWPORT);
  await group.locator('.ag-pagination').waitFor();
  assert.equal(await group.locator('.ag-row').count(), 20);
  await page.setViewportSize(DESKTOP_VIEWPORT);
  await group.locator('.ag-pagination').waitFor({ state: 'detached' });
});

test('1440: a conversão para mês fica no tooltip, não na tela', async t => {
  const page = await open(t, DESKTOP);
  if (!page) return;
  const visible = await page.locator('#ag-content').innerText();
  assert.doesNotMatch(visible, /[×÷]/);
  for (const selector of ['#ag-cost .ag-cost > div:nth-child(2) [data-tooltip*="÷"]',
    '#ag-groups .ag-hd-sum[data-tooltip*="÷"]']) {
    const target = page.locator(selector).first();
    await target.hover();
    assert.match(await page.locator('#js-tooltip').innerText(), /÷/);
    assert.equal(await target.getAttribute('tabindex'), '0', 'alcançável pelo teclado');
    await page.mouse.move(0, 0);
  }
});

test('1440: gráfico dos 12 meses tem escala e mostra o valor ao passar o mouse', async t => {
  const page = await open(t, DESKTOP);
  if (!page) return;
  await page.locator('[data-month="2026-08"]').hover();
  await page.locator('#js-tooltip').waitFor({ state: 'visible' });
  assert.match(nbsp(await page.locator('#js-tooltip').innerText()), /Total do mês: R\$ [\d.]+,\d{2}/);
  await page.mouse.move(0, 0);
  const axis = page.locator('.ag-spark-axis');
  assert.equal(await axis.count(), 1, 'o gráfico tem escala');
  assert.match(nbsp(await axis.innerText()), /^R\$ [\d.,]+( mil)?\s+0$/);
  const bars = await page.locator('.ag-month-track').first().boundingBox();
  const scale = await axis.boundingBox();
  assert.ok(bars && scale && Math.abs(bars.y - scale.y) <= 1
    && Math.abs(bars.height - scale.height) <= 1, 'a escala acompanha a altura das barras');
  await page.locator('[data-month="2026-08"]').hover();
  await shot(page, 'grafico-tooltip-1440', page.locator('#ag-cost'));
});

test('1440 sem valor agendado nos 12 meses: gráfico sem escala inventada', async t => {
  const page = await open(t, DESKTOP, data => ({ ...data,
    months: data.months.map((/** @type {any} */ m) => ({ ...m, total: 0, paid: 0, pending: 0 })) }));
  if (!page) return;
  assert.equal(await page.locator('.ag-spark-axis').count(), 0);
});

for (const screen of [DESKTOP, PHONE]) {
  test(`${screen.label}: o subtítulo explica a diferença para a aba Saídas`, async t => {
    const page = await open(t, screen);
    if (!page) return;
    const context = await page.locator('#ag-head .phead-ctx').innerText();
    assert.match(context, /33 agendamentos ativos/);
    assert.match(context, /fora dessa conta: 1 de uma vez, 1 que termina no mês e 1 que não mexe no caixa/);
    assert.match(await page.locator('#ag-filter [data-filter="out"]').innerText(), /36/);
    await assertNoOverflow(page, { label: `subtítulo ${screen.label}` });
    await shot(page, `pagina-${screen.label}`);
  });
}

test('1024: cheio sem rolagem lateral e mensais com uma coluna de valor', async t => {
  const page = await open(t, { label: '1024', viewport: { width: 1024, height: 768 }, mobile: false });
  if (!page) return;
  assert.equal(await perMonthCells(monthlyGroup(page)), 0);
  await assertNoOverflow(page, { label: 'agendamentos 1024' });
  await shot(page, 'pagina-1024');
});
