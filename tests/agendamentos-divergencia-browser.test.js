'use strict';
// @ts-check
// Divergência de agendamento na UI: a ocorrência que o Actual saltou aparece
// atrasada com o selo, tooltip e as três ações, sem estourar a largura em
// nenhuma das réguas (360/390/412/440/1440). As capturas ficam em
// qa/agendamentos-divergencia/.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { buildAgendamentosFixture } = require('../tools/screenshots/agendamentos-fixture.js');
const { launchShared } = require('./_browser-pool.js');
const { DEMO_NOW, assertNoOverflow, semNbsp } = require('./_web-harness.js');

const WIDTHS = [360, 390, 412, 440, 1440];
const OUT = path.join(__dirname, '..', 'qa', 'agendamentos-divergencia');
const SCENARIOS = ['vazio', 'meio', 'cheio'];

/** @param {any} item @param {number} index */
function markDivergent(item, index) {
  item.nextDate = '2026-12-15';
  item.next = { date: '2026-06-01', dueDate: `2026-${String(9 + (index % 3)).padStart(2, '0')}-15`,
    status: 'overdue', daysLate: 12 + index, divergence: true };
  item.divergences = [{ date: '2026-06-01', dueDate: item.next.dueDate, status: 'overdue',
    daysLate: 12 + index, divergence: true }];
  return item;
}

/** @param {string} scenario */
function payloadFor(scenario) {
  const data = buildAgendamentosFixture();
  if (scenario === 'vazio') return data;
  const chosen = data.items.filter(item => item.direction === 'out').slice(0, 10);
  const count = scenario === 'meio' ? 1 : 3;
  for (const [index, item] of chosen.slice(0, count).entries()) markDivergent(item, index);
  return data;
}

/** @param {import('playwright').Browser} browser @param {number} port @param {number} width */
async function openPage(browser, port, width) {
  const mobile = width < 768;
  const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 },
    hasTouch: mobile, isMobile: mobile, timezoneId: 'America/Sao_Paulo' });
  const page = await context.newPage();
  await page.clock.setFixedTime(DEMO_NOW);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  return { context, page, errors };
}

test('Agendamentos: divergência em 360/390/412/440/1440', async t => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium);
  t.after(() => browser.close());

  for (const scenario of SCENARIOS) {
    const data = payloadFor(scenario);
    for (const width of WIDTHS) {
      const { context, page, errors } = await openPage(browser, port, width);
      await page.route('**/api/agendamentos', async route => route.fulfill({ json: data }));
      await page.goto(`http://127.0.0.1:${port}/agendamentos`, { waitUntil: 'domcontentloaded' });
      await page.locator('#ag-content').waitFor({ state: 'visible', timeout: 15000 });
      const badges = page.locator('.ag-row .sched-label--divergence');
      const divergentRows = page.locator('.ag-row').filter({ has: page.locator('.sched-label--divergence') });
      const expected = scenario === 'vazio' ? 0 : data.items.filter(item => item.divergences?.length).length;
      assert.equal(await divergentRows.count(), expected,
        `${scenario} ${width}px: uma linha marcada por ocorrência inferida`);
      if (scenario !== 'vazio') {
        const visible = page.locator('.ag-row .sched-label--divergence:visible');
        const tip = semNbsp(await visible.first().getAttribute('data-tooltip'));
        assert.match(tip, /Actual avançou este agendamento para .* sem pagamento registrado para/);
        if (width === 1440) {
          await visible.first().hover();
          const tooltip = page.locator('#js-tooltip');
          await tooltip.waitFor({ state: 'visible', timeout: 3000 });
          assert.match(semNbsp(await tooltip.innerText()), /sem pagamento registrado/);
        }
        const row = badges.first().locator('xpath=ancestor::details[contains(@class,"ag-row")]');
        const value = row.locator('.ag-amount .prv');
        assert.match(await value.getAttribute('class'), /val-out/, `${scenario} ${width}px: despesa usa val-out`);
        await page.mouse.move(0, 0);
      }
      await assertNoOverflow(page, { label: `agendamentos ${scenario} ${width}px` });
      assert.deepEqual(errors, [], `${scenario} ${width}px: sem erro de console`);
      if (scenario === 'vazio') await page.locator('.ag-group').first().scrollIntoViewIfNeeded();
      else await divergentRows.first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(OUT, `agendamentos-${scenario}-${width}.jpg`), type: 'jpeg', quality: 72 });
      await context.close();
    }
  }
});

test('Agendamentos: selo de divergência no filtro mensal mostra as duas datas', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium);
  t.after(() => browser.close());
  const data = buildAgendamentosFixture();
  const item = data.items.find(entry => entry.id === 'condominio');
  const occurrence = data.months.find(month => month.month === '2026-11')
    .occurrences.find(entry => entry.id === item.id);
  occurrence.status = 'overdue';
  occurrence.divergence = true;
  occurrence.daysLate = 5;
  item.nextDate = '2026-12-15';
  const expectedDate = `${occurrence.date.slice(8, 10)}/${occurrence.date.slice(5, 7)}`;
  const { context, page, errors } = await openPage(browser, port, 1440);
  await page.route('**/api/agendamentos', async route => route.fulfill({ json: data }));
  await page.goto(`http://127.0.0.1:${port}/agendamentos`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ag-content').waitFor({ state: 'visible' });
  await page.locator('[data-month="2026-11"]').click();
  const badge = page.locator('.ag-row .sched-label--divergence:visible').first();
  await badge.waitFor({ state: 'visible' });
  const tip = semNbsp(await badge.getAttribute('data-tooltip'));
  assert.equal(tip, `O Actual avançou este agendamento para 15/12 sem pagamento registrado para ${expectedDate}.`);
  assert.equal(await badge.getAttribute('aria-label'), await badge.getAttribute('data-tooltip'));
  assert.deepEqual(errors, []);
  await context.close();
});

test('Agendamentos: candidatos preservam sinal e moeda da conta', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium);
  t.after(() => browser.close());
  const data = payloadFor('meio');
  const { context, page, errors } = await openPage(browser, port, 390);
  await page.route('**/api/agendamentos', async route => route.fulfill({ json: data }));
  await page.route('**/api/schedule-payment-candidates**', async route => route.fulfill({ json: { ok: true, candidates: [
    { id: 'tx-usd', date: '2026-10-15', amount: -2500, payee: 'Conta USD', currency: 'USD' },
    { id: 'tx-brl', date: '2026-10-16', amount: 12345, payee: 'Estorno', currency: 'BRL' },
  ] } }));
  await page.goto(`http://127.0.0.1:${port}/agendamentos`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ag-content').waitFor({ state: 'visible' });
  const row = page.locator('.ag-row').filter({ has: page.locator('.sched-label--divergence') }).first();
  await row.locator('summary').click();
  await row.locator('[data-ag-div-link]').click();
  const dialog = page.locator('[role="alertdialog"]');
  await dialog.waitFor();
  const text = semNbsp(await dialog.innerText());
  assert.match(text, /−US\$ 25,00 · Conta USD/);
  assert.match(text, /\+R\$ 123,45 · Estorno/);
  await dialog.locator('button', { hasText: /Cancelar/ }).click();
  assert.deepEqual(errors.filter(message => !/favicon/.test(message)), []);
  await context.close();
});

test('Agendamentos: ficha da divergência oferece Vincular pagamento, Pular e Já paga', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium);
  t.after(() => browser.close());
  const data = payloadFor('meio');
  const { context, page, errors } = await openPage(browser, port, 390);
  await page.route('**/api/agendamentos', async route => route.fulfill({ json: data }));
  await page.goto(`http://127.0.0.1:${port}/agendamentos`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ag-content').waitFor({ state: 'visible' });
  const row = page.locator('.ag-row').filter({ has: page.locator('.sched-label--divergence') }).first();
  await row.locator('summary').click();
  const section = row.locator('.ag-divergence');
  await section.waitFor({ state: 'visible' });
  assert.equal(await section.locator('[data-ag-div-link]').count(), 1);
  assert.equal(await section.locator('[data-ag-div-paid]').count(), 1);
  assert.equal(await section.locator('[data-ag-skip]').count(), 1);
  await assertNoOverflow(page, { label: 'ficha de divergência 390px' });
  await section.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(OUT, 'agendamentos-ficha-390.jpg'), type: 'jpeg', quality: 72 });
  assert.deepEqual(errors.filter(message => !/favicon/.test(message)), []);
  await context.close();
});

test('Mais por teclado e diálogo de pagamento em USD a 390 e 1440 px', async t => {
  const out = process.env.ACTUALPLUS_SPA_SCREENSHOTS;
  if (out) fs.mkdirSync(out, { recursive: true });
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium);
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    const { context, page, errors } = await openPage(browser, port, width);
    await page.route('**/api/agendamentos', route => route.fulfill({ json: payloadFor('cheio') }));
    await page.route('**/api/schedule-payment-candidates?*', route => route.fulfill({
      json: { ok: true, candidates: [
        { id: 'usd', date: '2026-10-15', amount: -123456, payee: 'Pagamento em dólar', currency: 'USD' },
        { id: 'brl', date: '2026-10-16', amount: -68000, payee: 'Pagamento em reais', currency: 'BRL' },
      ] },
    }));
    await page.goto(`http://127.0.0.1:${port}/mais`);
    const link = page.locator('#page-content a[href="/agendamentos"]');
    await link.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL('**/agendamentos');
    const title = page.locator('#page-content h1');
    await title.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.activeElement?.matches('#page-content, #page-content h1'));
    assert.match(await title.innerText(), /Agendamentos/);
    await assertNoOverflow(page, { label: `navegação por teclado ${width}px` });
    if (out) await page.screenshot({ path: path.join(out, `teclado-${width}.png`), animations: 'disabled' });

    const row = page.locator('.ag-row').filter({ has: page.locator('.sched-label--divergence') }).first();
    await row.locator('summary').click();
    await row.locator('[data-ag-div-link]').click();
    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    const values = semNbsp(await dialog.innerText());
    assert.match(values, /US\$ 1[.,]234[.,]56/);
    assert.match(values, /R\$ 680,00/);
    assert.equal(await dialog.getByRole('radio').count(), 2);
    assert.equal(await dialog.getByRole('radio').first().isChecked(), true);
    await assertNoOverflow(page, { label: `diálogo de pagamento ${width}px` });
    if (out) await page.screenshot({ path: path.join(out, `pagamento-usd-${width}.png`), animations: 'disabled' });
    assert.deepEqual(errors.filter(message => !/favicon/.test(message)), []);
    await context.close();
  }
});
