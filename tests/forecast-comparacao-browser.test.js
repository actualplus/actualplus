'use strict';
require('./_setup');

// Card "Comparação" da Projeção no navegador.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast, toggle } = require('./_forecast-harness.js');

const card = page => page.locator('#fc-compare');
const panel = page => page.locator('#fc-scenario');
const cashCells = page => card(page).locator('.fc-cmp-row--cash .fc-cmp-value').allInnerTexts();
const headers = page => card(page).locator('.fc-cmp-table:not(.fc-cmp-monthly) thead th').allTextContents();

async function open(t, opts = {}, viewport = { width: 1440, height: 900 }) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await renderForecast(page, { realCss: true, localize: true, ...opts });
  return page;
}

async function addPurchase(page, total) {
  if (await panel(page).isHidden()) await page.locator('#fc-cen-open').click();
  await panel(page).locator('[data-cen-form="extra"]').click();
  const form = panel(page).locator('form[data-cen-type="extra"]');
  await form.locator('[name="name"]').fill('Compra');
  await form.locator('[name="total"]').fill(total);
  await form.locator('[name="date"]').fill('2026-07-15');
  await form.locator('button[type="submit"]').click();
}

async function rename(page, name) {
  await panel(page).locator('[data-alt-rename]').click();
  await panel(page).locator('[name="altName"]').fill(name);
  await panel(page).locator('[name="altName"]').press('Enter');
}

test('COMPARAÇÃO: sem mudança não há card; com o painel aberto, só o convite', async t => {
  const page = await open(t);
  assert.equal(await card(page).isHidden(), true);
  await page.locator('#fc-cen-open').click();
  assert.match(await card(page).innerText(), /aparece aqui depois da primeira mudança/);
  assert.equal(await card(page).locator('table, canvas').count(), 0);
});

test('COMPARAÇÃO: criar, renomear, excluir e trocar a base atualizam o card', async t => {
  const page = await open(t);
  await addPurchase(page, '100');
  assert.deepEqual(await headers(page), ['Situação atual', 'AAlternativa A']);
  const [current, a] = await cashCells(page);
  assert.notEqual(current, a);
  assert.match(await card(page).locator('h2').textContent(), /base Projetado/);

  await panel(page).locator('[data-alt-new]').click();
  await addPurchase(page, '200');
  assert.equal((await cashCells(page)).length, 3);

  const hostile = '<img src=x onerror="window.__x=1">';
  await rename(page, hostile);
  assert.equal((await headers(page))[2], 'B' + hostile);
  assert.equal(await card(page).locator('img').count(), 0);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__x), undefined);

  await panel(page).locator('[data-alt-remove]').click();
  assert.equal((await cashCells(page)).length, 2);

  await page.locator('#fc-base [data-base="orc"]').click();
  assert.match(await card(page).locator('h2').textContent(), /base Orçado/);
  assert.notDeepEqual(await cashCells(page), [current, a]);
});

test('COMPARAÇÃO: categoria desligada recalcula todas as colunas', async t => {
  const page = await open(t);
  await addPurchase(page, '100');
  const before = await cashCells(page);
  await toggle(page, 'cinema');
  const after = await cashCells(page);
  assert.notEqual(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
});

test('COMPARAÇÃO: tabela com cabeçalhos, gráfico com descrição em texto', async t => {
  const page = await open(t);
  await addPurchase(page, '100');
  assert.equal(await card(page).getByRole('rowheader').count(), 8);
  assert.equal(await card(page).getByRole('columnheader').count() >= 2, true);
  const canvas = card(page).locator('canvas');
  assert.equal(await canvas.getAttribute('role'), 'img');
  assert.match(await card(page).locator('#fc-cmp-summary').textContent(), /Situação atual: /);
});

test('COMPARAÇÃO: no celular, blocos com os demais indicadores recolhidos', async t => {
  const page = await open(t, {}, { width: 390, height: 900 });
  await addPurchase(page, '100');
  const more = card(page).locator('[data-cmp="more"]');
  const income = card(page).locator('.fc-cmp-row--income');
  assert.equal(await income.isVisible(), false);
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  await more.click();
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  assert.equal(await income.isVisible(), true);
  await more.click();
});

test('COMPARAÇÃO: três alternativas com nomes longos não criam rolagem lateral', async t => {
  for (const width of [360, 390, 412, 440, 1440]) {
    const page = await open(t, { mutate: data => {
      data.kpis.saldoBase = data.kpis.saldo12m = 98765432;
      data.cumulative = data.cumulative.map(() => 98765432);
    } }, { width, height: 900 });
    await addPurchase(page, '987654,32');
    for (let i = 0; i < 2; i++) await panel(page).locator('[data-alt-duplicate]').click();
    await rename(page, 'Trocar o carro e reformar a cozinha toda');
    const more = card(page).locator('[data-cmp="more"]');
    if (await more.isVisible()) await more.click();
    await card(page).locator('[data-cmp="months"]').click();
    const sizes = await card(page).evaluate(el => ({ inner: el.clientWidth, content: el.scrollWidth,
      doc: document.documentElement.scrollWidth, view: window.innerWidth,
      wide: [...el.querySelectorAll('td, th')].filter(c => c.scrollWidth > c.clientWidth + 1
        && !c.closest('thead')).map(c => c.textContent) }));
    assert.ok(sizes.content <= sizes.inner, `${width}px: card ${sizes.content} > ${sizes.inner}`);
    assert.ok(sizes.doc <= sizes.view, `${width}px: página ${sizes.doc} > ${sizes.view}`);
    assert.deepEqual(sizes.wide, [], `${width}px: célula estourada`);
    if (process.env.CAPTURE_DIR) {
      await card(page).screenshot({ path: `${process.env.CAPTURE_DIR}/cheio-${width}.png` });
    }
    if (await more.isVisible()) await more.click();
  }
});

/** Cartão sem ciclo de fatura na leitura por conta. */
const UNDATED = { banco: { balance: 500000, limite: 0 }, mutate: data => {
  data.accountCash.accounts.push(
    { id: 'cartao', name: 'Cartão sem data', tipo: 'cartao', balance: 0, limite: null });
  data.accountCash.cardCycles = [];
} };

test('COMPARAÇÃO: compra em cartão sem data é parcial na tabela e no celular', async t => {
  for (const width of [1440, 390]) {
    const page = await open(t, UNDATED, { width, height: 900 });
    await page.locator('#fc-cen-open').click();
    await panel(page).locator('[data-cen-form="extra"]').click();
    await panel(page).locator('form [name="account"]').selectOption('cartao');
    await panel(page).locator('form [name="name"]').fill('Compra');
    await panel(page).locator('form [name="total"]').fill('6000');
    await panel(page).locator('form [name="date"]').fill('2026-07-15');
    await panel(page).locator('form button[type="submit"]').click();
    for (const row of ['lowest', 'credit']) {
      const cells = card(page).locator(`.fc-cmp-row--${row} td[role="cell"]`);
      const note = cells.getByText('parcial: há cartão sem data de fatura');
      assert.equal(await note.count(), 1, `${row} em ${width}px`);
      assert.equal(await cells.nth(1).getByText('parcial:').isVisible(), true);
    }
  }
});

test('COMPARAÇÃO: o tooltip do gráfico diz o nome de cada linha, como texto', async t => {
  const page = await open(t);
  await addPurchase(page, '100');
  const hostile = '<b>Carro</b>';
  await rename(page, hostile);
  const lines = await card(page).locator('canvas').evaluate(canvas => {
    const chart = /** @type {any} */ (window).Chart.getChart(canvas);
    chart.tooltip.setActiveElements(chart.data.datasets.map((_, datasetIndex) =>
      ({ datasetIndex, index: 0 })), { x: 0, y: 0 });
    chart.update();
    return chart.tooltip.body.flatMap(item => item.lines);
  });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Situação atual: .*R\$/);
  assert.ok(lines[1].startsWith(`${hostile}: `), lines[1]);
});

const toggleMonths = page => card(page).locator('[data-cmp="months"]');
const monthly = page => card(page).locator('.fc-cmp-monthly');

test('COMPARAÇÃO: o caixa mês a mês abre, segue aberto e fecha pelo teclado', async t => {
  const page = await open(t);
  await addPurchase(page, '100');
  const button = toggleMonths(page);
  assert.equal(await monthly(page).isVisible(), false);
  assert.equal(await button.getAttribute('aria-expanded'), 'false');
  await button.focus();
  await page.keyboard.press('Enter');
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  assert.equal(await monthly(page).isVisible(), true);
  assert.deepEqual(await monthly(page).getByRole('columnheader').allTextContents(),
    ['Mês', 'Situação atual', 'AAlternativa A']);
  const months = await monthly(page).getByRole('rowheader').count();
  assert.ok(months > 1);
  const lastRow = () => monthly(page).locator('tbody tr').last().locator('.fc-cmp-value').allInnerTexts();
  assert.deepEqual(await lastRow(), await cashCells(page));

  await page.locator('#fc-base [data-base="orc"]').click();
  assert.equal(await monthly(page).isVisible(), true);
  assert.deepEqual(await lastRow(), await cashCells(page));
  await panel(page).locator('[data-alt-new]').click();
  await addPurchase(page, '200');
  await panel(page).locator('[data-alt-select]').first().click();
  assert.equal(await monthly(page).isVisible(), true);
  assert.equal(await toggleMonths(page).getAttribute('aria-expanded'), 'true');

  await toggleMonths(page).focus();
  await page.keyboard.press('Space');
  assert.equal(await monthly(page).isVisible(), false);
});
