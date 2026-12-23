'use strict';
require('./_setup');

// Transações no navegador: o card único "Para revisar" que reúne conciliação de
// compras, sem categoria e favorecidos de hoje.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { mixedPayload, categoryReviewPayload, payeeReviewPayload, openTransactionsPage } = require('./_transacoes-harness.js');

const PROPOSAL = {
  orderId: 'ML-1', title: 'Fone', description: 'Fone', orderDate: '2026-10-03T21:15:00.000-03:00',
  status: 'unico', batchEligible: true, source: 'mercado-livre',
  slots: [{ slot: '0', expectedCents: 15990, candidates: [
    { transactionId: 't1', date: '2026-10-05', amountCents: 15990, label: 'ML', accountName: 'Conta B', suggested: true },
  ] }],
};

async function openPage(t, options = {}) {
  const session = await openTransactionsPage(mixedPayload(), options);
  t.after(() => session.browser.close());
  await session.page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
  return session;
}

const withMeli = { meliConnected: true, meliProposals: [PROPOSAL] };
const withCategory = { categoryReview: categoryReviewPayload() };
const withPayee = { payeeReview: payeeReviewPayload([{ id: 'p1', confidence: 'alta', payeeName: 'Padaria' }]) };

const card = page => page.locator('#trx-revisar');
const rowNames = page => page.locator('#trx-revisar .trx-rev-name').allInnerTexts();

describe('TRANSAÇÕES — card "Para revisar"', { concurrency: false }, () => {
  test('sem nenhuma pendência o card não é renderizado e não reserva altura', async t => {
    const { page } = await openPage(t);
    await page.waitForTimeout(150);
    assert.equal(await card(page).isHidden(), true);
    assert.equal(await card(page).evaluate(el => el.getBoundingClientRect().height), 0);
  });

  test('cada tipo é uma linha; o tipo que zera some e o total acompanha', async t => {
    const { page } = await openPage(t, { ...withMeli, ...withCategory, ...withPayee });
    await page.locator('#trx-payee .trx-rev').waitFor();
    assert.deepEqual(await rowNames(page), ['Compras do Mercado Livre', 'Sem categoria', 'Favorecidos de hoje']);
    assert.equal(await page.locator('#trx-revisar-title').textContent(), 'Para revisar');
    assert.equal(await page.locator('#trx-revisar-total').innerText(), '4');
    for (const header of await page.locator('#trx-revisar .trx-rev-hdr').all()) {
      assert.ok((await header.boundingBox()).height >= 44);
    }

    await page.evaluate(() => { document.getElementById('trx-payee').innerHTML = ''; });
    await page.waitForFunction(() => document.getElementById('trx-revisar-total').textContent === '3');
    assert.deepEqual(await rowNames(page), ['Compras do Mercado Livre', 'Sem categoria']);
    assert.equal(await card(page).isVisible(), true);
  });

  test('"N com sugestão" só aparece com N > 0 e nunca mostra "prontas para aplicar"', async t => {
    const none = categoryReviewPayload();
    none.suggestions = /** @type {any} */ ({});
    const { page } = await openPage(t, { categoryReview: none });
    await page.locator('#trx-uncat .trx-rev').waitFor();
    assert.equal(await page.locator('#trx-uncat .trx-rev-sub').innerText(), '');
    assert.equal(await page.locator('#trx-uncat .trx-rev-sub').isVisible(), false);
    assert.doesNotMatch(await card(page).innerText(), /prontas? para aplicar/);

    const some = await openPage(t, withCategory);
    await some.page.locator('#trx-uncat .trx-rev').waitFor();
    assert.match(await some.page.locator('#trx-uncat .trx-rev-sub').innerText(), /^\d+ com sugestão$/);
  });

  test('a linha de compras abre o painel lateral e devolve o foco', async t => {
    const { page } = await openPage(t, withMeli);
    const open = page.locator('#trx-meli-open');
    await open.waitFor();
    assert.match(await page.locator('#trx-meli').innerText(), /Compras do Mercado Livre[\s\S]*R\$\s159,90 em parcelas a conciliar/);
    await open.click();
    await page.locator('.meli-panel').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.meli-panel').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'trx-meli-open');
  });

  test('a linha de categoria expande no lugar, sem aplicar nada', async t => {
    const { page, posts } = await openPage(t, withCategory);
    const header = page.locator('#trx-uncat button.trx-review-hdr');
    await header.waitFor();
    assert.equal(await page.locator('#trx-review-category-body').isHidden(), true);
    await header.click();
    assert.equal(await header.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#trx-review-category-body').isVisible(), true);
    assert.equal(posts.length, 0);
  });

  test('carregando e erro são estados da linha, dentro do mesmo card', async t => {
    const error = await openPage(t, { categoryReviewSequence: [new Error('falha')] });
    await error.page.locator('#trx-uncat [role="alert"]').waitFor();
    assert.equal(await error.page.locator('#trx-revisar').locator('#trx-uncat').count(), 1);
    assert.match(await error.page.locator('#trx-uncat').innerText(), /Tentar de novo/);
    assert.equal(await error.page.locator('#trx-uncat .trx-rev-ico--bad').count(), 1);
  });
});
