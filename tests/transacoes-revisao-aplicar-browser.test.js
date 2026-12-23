'use strict';
require('./_setup');

// Transações no navegador: aplicar revisões — POST, remount, resultado parcial e erro.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { semNbsp } = require('./_web-harness.js');
const { mixedPayload, createDeferred, categoryReviewPayload, payeeReviewPayload, openReviews, openTransactionsPage } = require('./_transacoes-harness.js');

describe('TRANSAÇÕES no navegador', { concurrency: false }, () => {
test('remount durante POST de favorecido invalida efeitos e preserva botão antigo pending', async t => {
  const deferred = createDeferred();
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    payeeReview: payeeReviewPayload([
      { id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' },
    ]),
    applyPayeeSequence: [deferred.promise],
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-payee .uncat-row').length === 1);
  await openReviews(page, '#trx-payee');
  const request = page.waitForRequest('**/api/apply-payee');
  await page.locator('#payee-apply').click();
  await request;
  await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    w.__oldApplyButton = document.querySelector('#payee-apply');
    w.Pages.transacoes.teardown();
    await w.Pages.transacoes.init(document.body);
  });
  deferred.resolve({ ok: true, applied: 1, skipped: 0 });
  await page.waitForFunction(() => /** @type {any} */ (window).__pendingSettled === 1);

  assert.equal(posts.length, 1);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__toasts.length), 0);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__transactionLoads), 2);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__oldApplyButton.disabled), true);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__oldApplyButton.classList.contains('waiting')), true);
});

test('resultado aplicado zero ainda reconcilia as duas revisões', async t => {
  const categoryAfterApply = createDeferred();
  const payeeAfterApply = createDeferred();
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    categoryReviewSequence: [
      categoryReviewPayload(),
      categoryAfterApply.promise,
    ],
    payeeReviewSequence: [
      payeeReviewPayload([{ id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' }]),
      payeeAfterApply.promise,
    ],
    applyCategoryResult: { ok: true, applied: 0, skipped: 1 },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() =>
    document.querySelectorAll('#trx-uncat .uncat-row').length === 2 &&
    document.querySelectorAll('#trx-payee .uncat-row').length === 1);
  await openReviews(page, '#trx-uncat');
  await page.locator('#uncat-apply').click();
  await page.waitForFunction(() =>
    /** @type {any} */ (window).__transactionLoads === 2 &&
    /** @type {any} */ (window).__fetchSettled.applyCategory === 1);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__pendingSettled), 0);

  categoryAfterApply.resolve({ transactions: [], categories: [], suggestions: {} });
  payeeAfterApply.resolve({ transactions: [], suggestions: {} });
  await page.waitForFunction(() => /** @type {any} */ (window).__pendingSettled === 1);
  assert.equal(await page.locator('#trx-uncat .uncat-row').count(), 0);
  assert.equal(await page.locator('#trx-payee .uncat-row').count(), 0);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fetchSettled.category), 2);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fetchSettled.payee), 2);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1)), {
    message: '0 categorias aplicadas; 1 ignorada.',
    type: 'warning',
  });
});

test('POST de categoria 401 redireciona para login sem toast', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload(),
    applyCategorySequence: [{ status: 401, body: { ok: false, error: 'unauthorized' } }],
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await openReviews(page, '#trx-uncat');
  await page.locator('#uncat-apply').click();
  await page.waitForURL('http://actual.test/login');
  assert.deepEqual(await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('__transactionToastLog') || '[]')), []);
});

test('favorecido só pré-preenche alta confiança e exige confirmação', async t => {
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    payeeReview: payeeReviewPayload([
      { id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' },
      { id: 'p2', confidence: 'média', payeeName: 'Nome incerto' },
    ]),
    confirmResults: [false],
  });
  t.after(() => browser.close());
  await openReviews(page, '#trx-payee');
  const inputs = page.locator('.uncat-payee-input');
  assert.equal(await inputs.nth(0).inputValue(), 'Padaria São Jorge');
  assert.equal(await inputs.nth(1).inputValue(), '');
  assert.match(await page.locator('#trx-payee').innerText(), /Favorecidos de hoje/);
  assert.match(await page.locator('#payee-apply').innerText(), /Aplicar 1 preenchimento/);
  assert.ok(await inputs.nth(0).getAttribute('aria-labelledby') ||
    await page.locator(`label[for="${await inputs.nth(0).getAttribute('id')}"]`).count() === 1);
  await page.locator('#payee-apply').click();
  assert.equal(posts.length, 0);
});

test('valores positivos nas revisões exibem um único sinal de mais', async t => {
  const categoryReview = categoryReviewPayload();
  categoryReview.transactions = [{ ...categoryReview.transactions[0], amount: 1000 }];
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    categoryReview,
    payeeReview: payeeReviewPayload([
      { id: 'p1', confidence: 'alta', payeeName: 'Empresa', amount: 2500 },
    ]),
  });
  t.after(() => browser.close());
  await page.waitForFunction(() =>
    document.querySelectorAll('#trx-uncat .uncat-val').length === 1 &&
    document.querySelectorAll('#trx-payee .uncat-val').length === 1);

  assert.equal(semNbsp(await page.locator('#trx-uncat .uncat-val').innerText()), '+R$ 10,00');
  assert.equal(semNbsp(await page.locator('#trx-payee .uncat-val').innerText()), '+R$ 25,00');
});

test('CTAs acompanham zero, singular e plural após edição', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload(),
    payeeReview: payeeReviewPayload([
      { id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' },
      { id: 'p2', confidence: 'média', payeeName: 'Nome incerto' },
    ]),
  });
  t.after(() => browser.close());
  await page.waitForFunction(() =>
    document.querySelectorAll('#trx-uncat .uncat-row').length === 2 &&
    document.querySelectorAll('#trx-payee .uncat-row').length === 2);
  await openReviews(page, '#trx-uncat', '#trx-payee');

  const selects = page.locator('.uncat-select');
  await selects.nth(1).selectOption('fun');
  assert.equal(await page.locator('#uncat-apply').innerText(), 'Aplicar 2 sugestões');
  await selects.nth(0).selectOption('');
  await selects.nth(1).selectOption('');
  assert.equal(await page.locator('#uncat-apply').innerText(), 'Aplicar 0 sugestões');
  assert.equal(await page.locator('#uncat-apply').isDisabled(), true);

  const inputs = page.locator('.uncat-payee-input');
  await inputs.nth(1).fill('Nome confirmado');
  assert.equal(await page.locator('#payee-apply').innerText(), 'Aplicar 2 preenchimentos');
  await inputs.nth(0).fill('');
  await inputs.nth(1).fill('');
  assert.equal(await page.locator('#payee-apply').innerText(), 'Aplicar 0 preenchimentos');
  assert.equal(await page.locator('#payee-apply').isDisabled(), true);
});

test('favorecido envia apenas preenchidos, reporta parcial e reconcilia', async t => {
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    payeeReviewSequence: [
      payeeReviewPayload([
        { id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' },
        { id: 'p2', confidence: 'média', payeeName: 'Nome incerto' },
      ]),
      { transactions: [], suggestions: {} },
    ],
    applyPayeeResult: { ok: true, applied: 1, skipped: 1 },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-payee .uncat-row').length === 2);
  await openReviews(page, '#trx-payee');
  await page.locator('#payee-apply').click();
  await page.waitForFunction(() =>
    /** @type {any} */ (window).__fetchSettled.applyPayee === 1 &&
    /** @type {any} */ (window).__fetchSettled.payee === 2 &&
    !document.querySelector('#trx-payee .uncat-row'));

  assert.equal(posts.length, 1);
  assert.equal(new URL(posts[0].url).pathname, '/api/apply-payee');
  assert.deepEqual(posts[0].body, {
    items: [{ id: 'p1', payeeName: 'Padaria São Jorge' }],
  });
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1)), {
    message: '1 favorecido aplicado; 1 ignorado.',
    type: 'warning',
  });
});

test('ok false de favorecido exibe erro e não reconcilia', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    payeeReview: payeeReviewPayload([
      { id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' },
    ]),
    applyPayeeResult: { ok: false, error: 'recusado' },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-payee .uncat-row').length === 1);
  await openReviews(page, '#trx-payee');
  await page.locator('#payee-apply').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__pendingSettled === 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1)), {
    message: 'Erro ao aplicar: Detalhe técnico: recusado',
    type: 'error',
  });
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__transactionLoads), 1);
});
});

test('favorecido confirma a gravação local e avisa quando o sync fica pendente', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    payeeReviewSequence: [
      payeeReviewPayload([{ id: 'p1', confidence: 'alta', payeeName: 'Padaria Exemplo' }]),
      { transactions: [], suggestions: {} },
    ],
    applyPayeeResult: { ok: true, applied: 1, skipped: 0, syncPending: true },
  });
  t.after(() => browser.close());
  await openReviews(page, '#trx-payee');
  await page.locator('#payee-apply').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__fetchSettled.payee === 2);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1)), {
    message: '1 favorecido aplicado. Sincronização pendente.',
    type: 'warning',
  });
});
