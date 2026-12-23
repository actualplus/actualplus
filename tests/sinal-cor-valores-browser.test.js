'use strict';
// @ts-check
require('./_setup');

/**
 * Regra única de sinal e cor dos valores monetários, nas telas reais (servidor
 * falso + CSS): saída de agendamento com "−" e cor de despesa; Δ de Relatórios
 * sem "+"/"−" e com a legenda do sentido; excedido do Plano sem "+", com o
 * sentido em palavra.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { erroInterrompido } = require('./_rota-interrompida.js');

/** @param {import('node:test').TestContext} t */
async function open(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(chromium, { headless: true });
  let fechando = false;
  t.after(async () => {
    fechando = true;
    await Promise.all(browser.contexts().map(async context => {
      for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
      await context.close().catch(() => undefined);
    }));
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  return { browser, port: /** @type {any} */ (server.address()).port, fechando: () => fechando };
}

/** @param {any} browser @param {number} port @param {string} path */
async function visit(browser, port, path) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.clock.setFixedTime('2026-06-15T12:00:00');
  await page.goto(`http://127.0.0.1:${port}${path}`);
  return page;
}

test('Agendamentos: saída leva "−" e a cor de despesa; entrada leva "+" e a cor de receita', async t => {
  const { browser, port } = await open(t);
  const page = await visit(browser, port, '/agendamentos');
  await page.locator('.ag-amount').first().waitFor();
  const out = await page.locator('.ag-amount .val-out').first().innerText();
  assert.match(out.replace(/\s/g, ' '), /^[≈\s]*−R\$/);
  await page.getByRole('button', { name: /Entradas/ }).click();
  const income = await page.locator('.ag-amount .val-pos').first().innerText();
  assert.match(income, /^\+R\$/);
  await page.close();
});

test('Agendamentos: transferência/pagamento de fatura mantém o "−" e fica sem classe de cor', async t => {
  const { browser, port, fechando } = await open(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.clock.setFixedTime('2026-06-15T12:00:00');
  await page.route('**/api/agendamentos', async route => {
    try {
      const response = await route.fetch();
      const data = await response.json();
      for (const item of data.items) {
        if (item.direction === 'out') Object.assign(item, { inCost: false, outsideReason: 'transferencia-entre-contas' });
      }
      await route.fulfill({ response, json: data });
    } catch (erro) {
      if (fechando() && erroInterrompido(erro)) return;
      throw erro;
    }
  });
  await page.goto(`http://127.0.0.1:${port}/agendamentos`);
  await page.locator('.ag-amount').first().waitFor();
  assert.equal(await page.locator('.ag-amount .val-out').count(), 0, 'transferência não é despesa');
  const text = await page.locator('.ag-amount .prv').first().innerText();
  assert.match(text.replace(/\s/g, ' '), /^−R\$/);
  assert.equal(((await page.locator('.ag-amount .prv').first().getAttribute('class')) ?? '').trim(), 'prv');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.close();
});

test('Relatórios: Δ do orçado vs realizado sem "+"/"−", com a legenda do sentido', async t => {
  const { browser, port } = await open(t);
  const page = await visit(browser, port, '/relatorios');
  const cells = page.locator('.rpt-budget-table .dtable-row .num:last-child');
  await cells.first().waitFor();
  const texts = await cells.allInnerTexts();
  assert.ok(texts.length > 0);
  for (const text of texts) assert.doesNotMatch(text, /^[+−-]/, 'Δ é magnitude: ' + text);
  const note = await page.locator('.rpt-budget-table + .dtable-note').innerText();
  assert.match(note, /acima do orçado/);
  await page.close();
});

test('Plano: despesas excedidas sem "+"; o título diz o sentido', async t => {
  const { browser, port } = await open(t);
  const page = await visit(browser, port, '/plano');
  const total = page.locator('#exceeded-banner .collapse-banner-total');
  await total.waitFor();
  const text = (await total.innerText()).replace(/\s/g, ' ');
  assert.match(text, /^R\$ [\d.,]+$/);
  assert.match(await total.getAttribute('class') ?? '', /val-neg/);
  await page.close();
});
