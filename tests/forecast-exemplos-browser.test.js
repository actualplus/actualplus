'use strict';
require('./_setup');

// Exemplos do painel vazio da Projeção no navegador.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast } = require('./_forecast-harness.js');

const panel = page => page.locator('#fc-scenario');
const example = (page, id) => panel(page).locator(`[data-cen-example="${id}"]`);
const examples = page => panel(page).locator('[data-cen-example]');
const tabs = page => panel(page).locator('[data-alt-select]');
const head = page => page.locator('.phead').first().innerText();
const value = (form, name) => form.locator(`[name="${name}"]`).inputValue();
const focused = page => page.evaluate(() => document.activeElement?.getAttribute('name'));

function withDebts(data) {
  data.debts = [
    { id: 'carro', name: 'Financiamento', balance: 800000, system: null, monthlyRate: null,
      remaining: null, scheduleId: null, payroll: false, offBudget: true },
    { id: 'pessoal', name: 'Empréstimo pessoal', balance: 123456, system: null, monthlyRate: null,
      remaining: null, scheduleId: null, payroll: false, offBudget: true },
  ];
  data.projecao.forEach((row, i) => Object.assign(row, { id: `s${i}`, kind: 'schedule' }));
}

async function open(t, viewport = { width: 1440, height: 900 }) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await renderForecast(page, { realCss: true, localize: true, mutate: withDebts });
  await page.locator('#fc-cen-open').click();
  return page;
}

test('EXEMPLOS: cada um abre preenchido, com foco no primeiro campo, sem aplicar nada', async t => {
  const page = await open(t);
  assert.equal(await examples(page).count(), 3);
  const before = await head(page);
  const expected = {
    spend: ['category', 'cat', { direction: '-1', value: '10', mode: 'percent' }],
    postpone: ['event', 'event', {}],
    payoff: ['debt', 'debt', { debt: 'pessoal', effect: 'payoff', amount: '1234,56', validUntil: '' }],
  };
  for (const [id, [type, first, fields]] of Object.entries(expected)) {
    await example(page, id).focus();
    await page.keyboard.press('Enter');
    const form = panel(page).locator(`form[data-cen-type="${type}"]`);
    assert.equal(await focused(page), first, id);
    for (const [name, text] of Object.entries(fields)) assert.equal(await value(form, name), text, id);
    assert.equal(await head(page), before, id);
    assert.equal(await tabs(page).count(), 0, id);
    await form.locator('[data-cen-cancel]').click();
    assert.equal(await panel(page).locator('form').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-cen-example')), id);
  }
});

test('EXEMPLOS: adiar propõe a mesma quantia 15 dias depois e lembra de quem recebe', async t => {
  const page = await open(t);
  await example(page, 'postpone').click();
  const form = panel(page).locator('form[data-cen-type="event"]');
  const chosen = await value(form, 'event');
  const [, due] = chosen.split('@');
  const later = new Date(Date.parse(`${due}T00:00:00Z`) + 15 * 86400000).toISOString().slice(0, 10);
  assert.equal(await value(form, 'date'), later);
  assert.match(await value(form, 'amount'), /^\d+,\d{2}$/);
  assert.match(await form.innerText(), /depende de quem recebe/);
});

test('EXEMPLOS: confirmar cria a alternativa A ajustada; excluir a mudança os traz de volta', async t => {
  const page = await open(t);
  await example(page, 'spend').click();
  const form = panel(page).locator('form[data-cen-type="category"]');
  await form.locator('[name="value"]').fill('25');
  await form.locator('button[type="submit"]').click();
  assert.deepEqual(await tabs(page).allInnerTexts(), ['A']);
  assert.match(await panel(page).locator('.fc-cen-list').innerText(), /25/);
  assert.equal(await examples(page).count(), 0);
  assert.doesNotMatch(await panel(page).innerText(), /parta de um exemplo/);

  // Uma segunda alternativa vazia não os traz de volta: a A ainda tem mudança.
  await panel(page).locator('[data-alt-new]').click();
  assert.equal(await examples(page).count(), 0);
  await panel(page).locator('[data-alt="a"]').click();
  await panel(page).locator('[data-cen-remove]').click();
  assert.equal(await examples(page).count(), 3);
});

test('EXEMPLOS: quitar aplica depois de informada a validade da cotação', async t => {
  const page = await open(t);
  await example(page, 'payoff').click();
  const form = panel(page).locator('form[data-cen-type="debt"]');
  assert.match(await form.innerText(), /informado pelo credor/);
  await form.locator('[name="validUntil"]').fill('2026-12-31');
  await form.locator('button[type="submit"]').click();
  assert.match(await panel(page).locator('.fc-cen-list').innerText(), /quitação por R\$\s?1\.234,56/);
});

test('EXEMPLOS: em 390 e 1440 não há rolagem lateral', async t => {
  for (const width of [390, 1440]) {
    const page = await open(t, { width, height: 900 });
    for (const id of ['spend', 'postpone', 'payoff']) {
      await example(page, id).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${id} ${width}`);
    }
  }
});
