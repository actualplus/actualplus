'use strict';
require('./_setup');

// Transações no navegador: paginação da lista do mês (50 por página).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage } = require('./_transacoes-harness.js');

const TOTAL = 120;

function manyPayload() {
  return {
    transactions: Array.from({ length: TOTAL }, (_, i) => ({
      id: `t${i}`,
      // 3 por dia: a página 1 termina no meio de um dia (50 = 16 dias + 2 linhas).
      date: `2026-07-${String(28 - Math.floor(i / 3)).padStart(2, '0')}`,
      amount: -1000 - i, description: `Compra ${String(i).padStart(3, '0')}`,
      editable: true, notes: `Compra ${String(i).padStart(3, '0')}`, payeeName: i % 2 ? 'Loja' : 'Mercado', importedDescription: '',
      categoryName: 'Alimentação', accountName: 'Conta B', currency: 'BRL',
      offBudget: false, transferAccount: null, flowKind: 'despesa',
    })),
  };
}

async function open(t, viewport = { width: 1440, height: 900 }) {
  const { browser, page } = await openTransactionsPage(manyPayload(), { viewport });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
  return page;
}

const status = page => page.locator('.trx-pagination .ins-page-status').innerText();

test('TRANSAÇÕES: lista em páginas de 50 com "x–y de total" e Anterior/Próxima', async t => {
  const page = await open(t);
  assert.equal(await page.locator('.txn-row').count(), 50);
  assert.equal(await status(page), '1–50 de 120');
  assert.equal(await page.locator('[data-trx-page="-1"]').isDisabled(), true);

  await page.locator('[data-trx-page="1"]').click();
  assert.equal(await status(page), '51–100 de 120');
  assert.equal(await page.locator('.txn-row').first().innerText().then(x => x.includes('Compra 050')), true);
  await page.locator('[data-trx-page="1"]').click();
  assert.equal(await page.locator('.txn-row').count(), 20);
  assert.equal(await status(page), '101–120 de 120');
  assert.equal(await page.locator('[data-trx-page="1"]').isDisabled(), true);
  assert.equal(await page.locator('[data-trx-page="1"]').getAttribute('aria-controls'), 'trx-list');
  assert.equal(await page.locator('.trx-pagination .ins-page-status').getAttribute('role'), 'status');
});

test('TRANSAÇÕES: o dia partido repete o cabeçalho no topo da página seguinte', async t => {
  const page = await open(t);
  const lastDay = await page.locator('.trx-day-lbl').last().innerText();
  await page.locator('[data-trx-page="1"]').click();
  assert.equal(await page.locator('.trx-day-lbl').first().innerText(), lastDay);
});

test('TRANSAÇÕES: busca e filtro voltam à página 1 e a contagem do filtro some com 1 página', async t => {
  const page = await open(t);
  await page.locator('[data-trx-page="1"]').click();
  await page.locator('#f-search').fill('Compra 0');
  assert.equal(await status(page), '1–50 de 100');
  await page.locator('[data-trx-page="1"]').click();
  await page.locator('#f-search').fill('Compra 119');
  assert.equal(await page.locator('.trx-pagination').count(), 0);
  assert.equal(await page.locator('.txn-row').count(), 1);
});

test('TRANSAÇÕES: editar a descrição de uma linha mantém a página aberta', async t => {
  const page = await open(t);
  await page.route('**/api/transaction-notes', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, notes: route.request().postDataJSON().notes }),
  }));
  await page.locator('[data-trx-page="1"]').click();
  await page.locator('.txn-row', { hasText: 'Compra 060' }).locator('button.txn-desc-edit').click();
  await page.locator('input.txn-desc-input').fill('Editada');
  await page.locator('input.txn-desc-input').press('Enter');
  await page.locator('.txn-row', { hasText: 'Editada' }).waitFor();
  assert.equal(await status(page), '51–100 de 120');
});

test('TRANSAÇÕES: o foco fica num botão da paginação após trocar de página', async t => {
  const page = await open(t);
  await page.locator('[data-trx-page="1"]').click();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-trx-page')), '1');
  await page.locator('[data-trx-page="1"]').click();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-trx-page')), '-1',
    'última página desabilita Próxima: o foco vai para Anterior');
});

for (const width of [320, 390]) {
  test(`TRANSAÇÕES ${width}px: a paginação cabe sem rolagem horizontal`, async t => {
    const page = await open(t, { width, height: 800 });
    const overflow = await page.evaluate(() => {
      const bar = document.querySelector('.trx-pagination').getBoundingClientRect();
      const list = document.getElementById('trx-list').getBoundingClientRect();
      return { right: bar.right <= list.right + 0.5, left: bar.left >= list.left - 0.5,
        doc: document.documentElement.scrollWidth <= window.innerWidth };
    });
    assert.deepEqual(overflow, { right: true, left: true, doc: true });
    const heights = await page.locator('.trx-pagination button').evaluateAll(
      els => els.map(el => el.getBoundingClientRect().height));
    assert.ok(heights.every(h => h >= 44), `alvo de toque: ${heights}`);
  });
}
