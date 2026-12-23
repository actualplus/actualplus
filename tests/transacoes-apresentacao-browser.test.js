'use strict';
require('./_setup');

// Transações: uma parada de foco na categoria editável (o tooltip fica no botão,
// não no selo dentro dele) e totais da faixa de resumo na escala 18/15.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage } = require('./_transacoes-harness.js');

const BASE = {
  date: '2026-07-29', notes: '', payeeName: '', importedDescription: '', accountName: 'Conta B',
  currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa',
};

function payload() {
  return {
    transactions: [
      { ...BASE, id: 'a', amount: -2500, description: 'Padaria', categoryId: 'c1',
        categoryName: '🛒 Mercado de bairro com nome bem longo', editable: true },
      { ...BASE, id: 'b', amount: -9000, description: 'Pix', categoryId: null, categoryName: null, editable: true },
    ],
    reviewCounts: null,
  };
}

test('categoria editável: uma parada de foco, com o tooltip no próprio botão', async t => {
  const { browser, page } = await openTransactionsPage(payload(), { viewport: { width: 1920, height: 1080 } });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-cat-edit').length === 2);
  const cells = await page.evaluate(() => [...document.querySelectorAll('.txn-cat-edit')].map(button => ({
    inner: button.querySelectorAll('[data-tooltip]').length,
    innerTabbable: button.querySelectorAll('[tabindex]').length,
    own: button.hasAttribute('data-tooltip'),
  })));
  for (const cell of cells) {
    assert.equal(cell.inner, 0, 'selo dentro do botão não leva tooltip');
    assert.equal(cell.innerTabbable, 0, 'selo dentro do botão não é focável');
  }
  assert.equal(cells[0].own, true, 'o tooltip fica no botão');
});

for (const width of [360, 390, 1440]) {
  test(`faixa de resumo: .trx-total na escala do resumo e sem quebra de linha (${width}px)`, async t => {
    const { browser, page } = await openTransactionsPage(payload(), { viewport: { width, height: 900 } });
    t.after(() => browser.close());
    await page.waitForSelector('.trx-total');
    const medida = await page.evaluate(() => {
      const summary = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--type-value-summary'));
      const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const spans = [...document.querySelectorAll('.trx-total')];
      return { expected: summary * root, sizes: spans.map(el => parseFloat(getComputedStyle(el).fontSize)),
        heights: spans.map(el => el.getClientRects().length) };
    });
    assert.ok(medida.sizes.length > 0);
    for (const size of medida.sizes) assert.ok(Math.abs(size - medida.expected) < 0.6, `${size} != ${medida.expected}`);
    for (const rects of medida.heights) assert.equal(rects, 1, 'valor não quebra em duas linhas');
  });
}
