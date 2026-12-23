'use strict';
require('./_setup');

// Transações no navegador: revisões de categoria e favorecido — estados, revalidação
// e confirmação.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { semNbsp } = require('./_web-harness.js');
const { mixedPayload, createDeferred, expectText, categoryReviewPayload, payeeReviewPayload, openReviews, openTransactionsPage } = require('./_transacoes-harness.js');

describe('TRANSAÇÕES no navegador', { concurrency: false }, () => {
test('D1 — revisões nascem recolhidas: busca e extrato sobem, abrir é uma ação', async t => {
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    viewport: { width: 1920, height: 1080 },
    categoryReview: categoryReviewPayload(),
    payeeReview: payeeReviewPayload([{ id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' }]),
  });
  t.after(() => browser.close());
  await page.waitForFunction(() =>
    document.querySelectorAll('#trx-uncat .uncat-row').length === 2 &&
    document.querySelectorAll('#trx-payee .uncat-row').length === 1);

  const headers = page.locator('button.trx-review-hdr');
  assert.equal(await headers.count(), 2);
  for (const header of await headers.all()) {
    assert.equal(await header.getAttribute('aria-expanded'), 'false');
  }
  // A faixa recolhida ainda diz o que espera: quantas e quantas já têm sugestão.
  assert.match(await page.locator('#trx-uncat').innerText(), /Sem categoria\s+2/);
  assert.match(await page.locator('#trx-uncat').innerText(), /1 com sugestão/);
  assert.match(await page.locator('#trx-payee').innerText(), /Favorecidos de hoje\s+1/);

  // As duas faixas juntas custam menos que uma linha de revisão aberta custava.
  const geo = await page.evaluate(() => ({
    reviews: document.querySelector('#trx-uncat').getBoundingClientRect().top,
    search: document.querySelector('#f-search').getBoundingClientRect().top,
    list: document.querySelector('#trx-list').getBoundingClientRect().top,
  }));
  assert.ok(geo.search - geo.reviews < 150, JSON.stringify(geo));
  // Até o topo do extrato, não até a primeira linha: os rótulos das colunas
  // moram dentro dele e não são custo das faixas de revisão.
  // O painel de gráficos recolhido (44px + 12px de margem) mora entre os filtros e o extrato.
  assert.ok(geo.list - geo.reviews < 227 + 56 + 8, JSON.stringify(geo));

  await openReviews(page, '#trx-uncat');
  assert.equal(await page.locator('#trx-review-category-body').isVisible(), true);
  await page.locator('#trx-uncat .uncat-select').nth(1).selectOption('fun');
  assert.match(await page.locator('#trx-uncat .trx-review-ready').innerText(), /2 com sugestão/);

  // Recolher pelo teclado não aplica nada e não perde a escolha feita.
  const header = page.locator('#trx-uncat button.trx-review-hdr');
  await header.focus();
  await page.keyboard.press('Enter');
  assert.equal(await header.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#trx-review-category-body').isHidden(), true);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('trx-review-hdr')), true);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#trx-uncat .uncat-select').nth(1).inputValue(), 'fun');
  assert.equal(posts.length, 0);
});

test('resposta de revisão do mês atual não reaparece depois da navegação', async t => {
  const deferred = createDeferred();
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    reviewResponse: deferred.promise,
  });
  t.after(() => browser.close());
  await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('prev'));
  deferred.resolve(categoryReviewPayload());
  await page.waitForFunction(() => /** @type {any} */ (window).__fetchSettled.category === 1);
  assert.equal(await page.locator('#trx-uncat').innerText(), '');
});

test('sem pendência a faixa de revisão nunca aparece e as sugestões nem são pedidas', async t => {
  const { browser, page } = await openTransactionsPage({
    ...mixedPayload(), reviewCounts: { category: 0, payee: 0 },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('.txn-row').length > 0);
  // O "Carregando…" e a ida ao servidor moram no mesmo ramo: sem pedido, a faixa
  // não foi montada — era o que piscava e sumia em toda abertura.
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__fetchSettled),
    { category: 0, payee: 0, applyCategory: 0, applyPayee: 0 });
  assert.equal(await page.locator('#trx-uncat').innerHTML(), '');
  assert.equal(await page.locator('#trx-payee').innerHTML(), '');
});

test('mês corrente do servidor decide as revisões, não o relógio do navegador', async t => {
  const julho = { ...mixedPayload(), currentMonth: '2026-06', reviewCounts: null };
  const junho = { ...mixedPayload(), currentMonth: '2026-06', reviewCounts: { category: 2, payee: 0 } };
  const { browser, page } = await openTransactionsPage(julho, {
    currentMonth: '2026-07', payloads: { '2026-07': julho, '2026-06': junho },
    categoryReview: categoryReviewPayload(),
  });
  t.after(() => browser.close());
  assert.equal(await page.locator('#trx-uncat').innerHTML(), '', 'julho do navegador não herda a revisão de junho');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fetchSettled.category), 0);

  await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-06'));
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
});

test('com pendência a faixa nasce com o número enquanto as sugestões chegam', async t => {
  const deferred = createDeferred();
  const { browser, page } = await openTransactionsPage({
    ...mixedPayload(), reviewCounts: { category: 2, payee: 0 },
  }, { reviewResponse: deferred.promise });
  t.after(() => browser.close());
  await expectText(page.locator('#trx-uncat'), /Sem categoria\s+2[\s\S]*Carregando sugestões/);
  assert.equal(await page.locator('#trx-payee').innerHTML(), '', 'favorecidos sem pendência: nada');
  deferred.resolve(categoryReviewPayload());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fetchSettled.payee), 0);
});

test('revalidação com as mesmas pendências não reabre o "Carregando…"', async t => {
  const contagem = { category: 2, payee: 0 };
  const { browser, page } = await openTransactionsPage({ ...mixedPayload(), reviewCounts: contagem }, {
    categoryReview: categoryReviewPayload(),
    deferTransactionUpdate: true,
    transactionUpdatePayload: {
      ...mixedPayload(), reviewCounts: { ...contagem },
      transactions: mixedPayload().transactions.slice(1),
    },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__reviewBusy = 0;
    new MutationObserver(() => {
      if (document.querySelector('#trx-uncat [aria-busy="true"]')) w.__reviewBusy++;
    }).observe(document.getElementById('trx-uncat'), { childList: true, subtree: true });
    w.__resolveTransactionUpdate();
  });
  await page.waitForFunction(() => /** @type {any} */ (window).__transactionUpdates === 1);
  await page.waitForTimeout(100);
  const estado = await page.evaluate(() => ({
    busy: /** @type {any} */ (window).__reviewBusy,
    pedidos: /** @type {any} */ (window).__fetchSettled.category,
    linhas: document.querySelectorAll('#trx-uncat .uncat-row').length,
  }));
  assert.deepEqual(estado, { busy: 0, pedidos: 1, linhas: 2 });
});

test('revalidação com outras pendências refaz a revisão', async t => {
  const { browser, page } = await openTransactionsPage({
    ...mixedPayload(), reviewCounts: { category: 2, payee: 0 },
  }, {
    categoryReview: categoryReviewPayload(),
    deferTransactionUpdate: true,
    transactionUpdatePayload: { ...mixedPayload(), reviewCounts: { category: 3, payee: 0 } },
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await page.evaluate(() => /** @type {any} */ (window).__resolveTransactionUpdate());
  await page.waitForFunction(() => /** @type {any} */ (window).__fetchSettled.category === 2);
});

test('erro de revisão fica visível e retry recupera o card', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    categoryReviewSequence: [new Error('rede indisponível'), categoryReviewPayload()],
  });
  t.after(() => browser.close());
  await expectText(page.locator('#trx-uncat'), /Não foi possível carregar/);
  await page.locator('#trx-uncat button', { hasText: 'Tentar de novo' }).click();
  await page.waitForFunction(() =>
    /** @type {any} */ (window).__fetchSettled.category === 2 &&
    document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await openReviews(page, '#trx-uncat');
  assert.match(await page.locator('#trx-uncat').innerText(), /Conta B/);
  assert.match(semNbsp(await page.locator('#trx-uncat').innerText()), /R\$ 10,00/);
  assert.equal(await page.locator('#trx-uncat .uncat-select').count(), 2);
});

test('F5 — o valor do cartão de revisão tem a mesma cor e o mesmo tamanho da lista, para o mesmo sinal', async t => {
  // P11 (revisão 18/08/2026): .uncat-desc/.uncat-val não declaravam
  // font-size (herdavam --type-body do corpo, contra os 13px da lista
  // logo abaixo) e .uncat-val não vestia val-neg/val-pos — o sinal negativo
  // ficava --text puro, indistinguível de uma entrada.
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload(),
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await openReviews(page, '#trx-uncat');

  // "expense" (mixedPayload) e "u1" (categoryReviewPayload) são os dois
  // negativos — mesmo sinal, comparação direta.
  const listaVal = page.locator('.txn-row .txn-val.val-out').first();
  const cardVal = page.locator('#trx-uncat .uncat-val.val-out').first();
  await listaVal.waitFor();
  await cardVal.waitFor();

  const [lista, card] = await Promise.all([
    listaVal.evaluate(el => {
      const cs = getComputedStyle(el);
      return { color: cs.color, fontSize: cs.fontSize, fontWeight: cs.fontWeight };
    }),
    cardVal.evaluate(el => {
      const cs = getComputedStyle(el);
      return { color: cs.color, fontSize: cs.fontSize, fontWeight: cs.fontWeight };
    }),
  ]);
  assert.deepEqual(card, lista,
    `valor do cartão (${JSON.stringify(card)}) diverge do valor da lista (${JSON.stringify(lista)})`);
});

test('categoria homônima de alta confiança exige escolha explícita', async t => {
  const review = categoryReviewPayload();
  review.transactions = [review.transactions[0]];
  review.categories = [
    { id: 'food-home', name: 'Alimentação', group: 'Casa' },
    { id: 'food-work', name: 'Alimentação', group: 'Trabalho' },
  ];
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    categoryReview: review,
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 1);
  await openReviews(page, '#trx-uncat');

  const select = page.locator('#trx-uncat .uncat-select');
  assert.equal(await select.inputValue(), '');
  assert.equal(await select.locator('option', { hasText: 'Alimentação' }).count(), 2);
  // Homônima: o `<select>` NÃO é pré-selecionado, então a sugestão acrescenta e
  // sai por extenso. "IA: Alimentação (media)" interpolava a chave crua do enum
  // — nome de campo de máquina virando texto de tela (F6 da revisão de design).
  assert.match(await page.locator('#trx-uncat .uncat-hint').innerText(),
    /Sugestão: Alimentação · confiança alta/);
  assert.equal(await page.locator('#uncat-apply').isDisabled(), true);

  await select.selectOption('food-work');
  assert.equal(await page.locator('#uncat-apply').isDisabled(), false);
});

test('rejeição de revisão stale não substitui o mês navegado por erro', async t => {
  const deferred = createDeferred();
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    reviewResponse: deferred.promise,
  });
  t.after(() => browser.close());
  await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('prev'));
  deferred.reject(new Error('rede indisponível'));
  await page.waitForFunction(() => /** @type {any} */ (window).__fetchSettled.category === 1);
  assert.equal(await page.locator('#trx-uncat').innerText(), '');
  assert.doesNotMatch(await page.locator('body').innerText(), /Não foi possível carregar\./);
});

test('teardown invalida revisão pendente sem alterar o DOM antigo', async t => {
  const deferred = createDeferred();
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    reviewResponse: deferred.promise,
  });
  t.after(() => browser.close());
  await page.evaluate(() => /** @type {any} */ (window).Pages.transacoes.teardown());
  deferred.resolve(categoryReviewPayload());
  await page.waitForFunction(() => /** @type {any} */ (window).__fetchSettled.category === 1);
  assert.equal(await page.locator('#trx-uncat .uncat-row').count(), 0);
  assert.doesNotMatch(await page.locator('#trx-uncat').innerText(), /Padaria/);
});

test('revisões de categoria e favorecido concluem com gerações independentes', async t => {
  const deferred = createDeferred();
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    reviewResponse: deferred.promise,
    payeeReview: payeeReviewPayload([
      { id: 'p1', confidence: 'alta', payeeName: 'Padaria São Jorge' },
      { id: 'p2', confidence: 'média', payeeName: 'Nome incerto' },
    ]),
  });
  t.after(() => browser.close());
  await page.waitForFunction(() =>
    /** @type {any} */ (window).__fetchSettled.payee === 1 &&
    document.querySelectorAll('#trx-payee .uncat-row').length === 2);
  assert.equal(await page.locator('#trx-payee .uncat-payee-input').count(), 2);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fetchSettled.category), 0);

  deferred.resolve(categoryReviewPayload());
  await page.waitForFunction(() =>
    /** @type {any} */ (window).__fetchSettled.category === 1 &&
    document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  assert.equal(await page.locator('#trx-uncat .uncat-select').count(), 2);
});

test('aplicação exige confirmação e reporta resultado parcial', async t => {
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload({
      high: { confidence: 'alta' },
      medium: { confidence: 'média' },
    }),
    confirmResults: [false, true],
    applyCategoryResult: { ok: true, applied: 1, skipped: 1 },
  });
  t.after(() => browser.close());
  await openReviews(page, '#trx-uncat');
  await expectText(page.locator('#uncat-apply'), /Aplicar 1 sugestão/);
  await page.locator('#uncat-apply').click();
  assert.equal(posts.length, 0);
  await page.locator('#uncat-apply').click();
  // Esperar o TOAST antes de contar os posts: `click()` resolve quando o evento
  // foi despachado, não quando o POST que ele dispara chegou ao servidor de
  // teste. Contar aqui é uma corrida — verde na máquina ociosa, vermelha sob a
  // carga da suíte completa (1 falha em 7 rodadas). O toast só existe depois da
  // resposta, então esperá-lo é a barreira certa.
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
  assert.equal(posts.length, 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts.at(-1)), {
    message: '1 categoria aplicada; 1 ignorada.',
    type: 'warning',
  });
  assert.equal(new URL(posts[0].url).pathname, '/api/apply-categorization');
  assert.deepEqual(posts[0].body, {
    items: [{ id: 'u1', categoryId: 'food' }],
  });
});

test('lock lógico limita cliques concorrentes a uma confirmação e um POST', async t => {
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload(),
    deferConfirm: true,
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  const response = page.waitForResponse('**/api/apply-categorization');
  await page.evaluate(() => {
    const button = document.querySelector('#uncat-apply');
    if (button instanceof HTMLButtonElement) {
      button.click();
      button.click();
    }
  });
  await page.waitForFunction(() => /** @type {any} */ (window).__confirmResolvers.length >= 1);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__confirmResolvers.length), 1);
  await page.evaluate(() => /** @type {any} */ (window).__resolveConfirm(true));
  await response;
  await page.waitForFunction(() => /** @type {any} */ (window).__pendingSettled === 1);
  assert.equal(posts.length, 1);
});

test('refresh durante confirmação mantém lock e impede POST stale', async t => {
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload(),
    deferConfirm: true,
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await page.evaluate(() => {
    const button = document.querySelector('#uncat-apply');
    if (button instanceof HTMLButtonElement) button.click();
  });
  await page.waitForFunction(() => /** @type {any} */ (window).__confirmResolvers.length === 1);

  await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('today'));
  await page.waitForFunction(() =>
    /** @type {any} */ (window).__transactionLoads === 2 &&
    document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  assert.equal(await page.locator('#uncat-apply').isDisabled(), true);
  await page.evaluate(() => {
    const button = document.querySelector('#uncat-apply');
    if (button instanceof HTMLButtonElement) button.click();
  });
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__confirmResolvers.length), 1);

  await page.evaluate(() => /** @type {any} */ (window).__resolveConfirm(true));
  await page.waitForFunction(() => {
    const button = document.querySelector('#uncat-apply');
    return /** @type {any} */ (window).__confirmSettled === 1 &&
      button instanceof HTMLButtonElement && !button.disabled;
  });
  assert.equal(posts.length, 0);
});

test('revalidação SWR durante confirmação invalida itens do render antigo', async t => {
  const review = categoryReviewPayload();
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    categoryReviewSequence: [review, review],
    deferConfirm: true,
    deferTransactionUpdate: true,
    transactionUpdatePayload: mixedPayload(),
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await page.evaluate(() => {
    const button = document.querySelector('#uncat-apply');
    if (button instanceof HTMLButtonElement) button.click();
  });
  await page.waitForFunction(() => /** @type {any} */ (window).__confirmResolvers.length === 1);

  await page.evaluate(() => /** @type {any} */ (window).__resolveTransactionUpdate());
  await page.waitForFunction(() =>
    /** @type {any} */ (window).__transactionUpdates === 1 &&
    /** @type {any} */ (window).__fetchSettled.category === 2 &&
    document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  assert.equal(await page.locator('#uncat-apply').isDisabled(), true);

  await page.evaluate(() => /** @type {any} */ (window).__resolveConfirm(true));
  await page.waitForFunction(() => {
    const button = document.querySelector('#uncat-apply');
    return /** @type {any} */ (window).__confirmSettled === 1 &&
      button instanceof HTMLButtonElement && !button.disabled;
  });
  assert.equal(posts.length, 0);
});

test('revalidação SWR inválida preserva lista funcional e confirmação pendente', async t => {
  const pageErrors = [];
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload(),
    deferConfirm: true,
    deferTransactionUpdate: true,
    transactionUpdatePayload: { ok: true, transactions: null },
  });
  t.after(() => browser.close());
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await openReviews(page, '#trx-uncat');
  await page.locator('#uncat-apply').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__confirmResolvers.length === 1);

  await page.evaluate(async () => {
    /** @type {any} */ (window).__resolveTransactionUpdate();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__transactionUpdates), 1);

  await page.locator('#f-search').fill('Compra');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('.txn-row').count(), 1);
  assert.match(await page.locator('.txn-row').innerText(), /Compra/);
  assert.deepEqual(pageErrors, []);
  assert.equal(await page.locator('#uncat-apply').isDisabled(), true);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__confirmResolvers.length), 1);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__fetchSettled.category), 1);

  const request = page.waitForRequest('**/api/apply-categorization', { timeout: 2000 });
  await page.evaluate(() => /** @type {any} */ (window).__resolveConfirm(true));
  await request;
  await page.waitForFunction(() => /** @type {any} */ (window).__pendingSettled === 1);

  assert.equal(posts.length, 1);
  assert.equal(new URL(posts[0].url).pathname, '/api/apply-categorization');
  assert.deepEqual(posts[0].body, {
    items: [{ id: 'u1', categoryId: 'food' }],
  });
  assert.deepEqual(pageErrors, []);
});

test('navegação durante POST descarta toast, reload e restauração do botão antigo', async t => {
  const deferred = createDeferred();
  const { browser, page, posts } = await openTransactionsPage(mixedPayload(), {
    categoryReview: categoryReviewPayload(),
    applyCategorySequence: [deferred.promise],
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-row').length === 2);
  await openReviews(page, '#trx-uncat');
  const request = page.waitForRequest('**/api/apply-categorization');
  await page.locator('#uncat-apply').click();
  await request;
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__oldApplyButton = document.querySelector('#uncat-apply');
    w.__trxNavigate('prev');
  });
  deferred.resolve({ ok: true, applied: 1, skipped: 0 });
  await page.waitForFunction(() => /** @type {any} */ (window).__pendingSettled === 1);

  assert.equal(posts.length, 1);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__toasts.length), 0);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__transactionLoads), 2);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__oldApplyButton.disabled), true);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__oldApplyButton.classList.contains('waiting')), true);
});

});
