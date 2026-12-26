'use strict';
require('./_setup');

// Transações no desktop: o que está filtrado e o que cada controle faz fica à vista.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage, openReviews, categoryReviewPayload } = require('./_transacoes-harness.js');

const BASE = {
  date: '2026-07-10', notes: '', payeeName: '', importedDescription: '', accountName: 'Conta B',
  currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa', editable: true,
  categoryId: 'c1', categoryName: 'Alimentação', tags: [],
};
const tx = (id, extra) => ({ ...BASE, id, amount: -1000, description: `Compra ${id}`, ...extra });

function payload() {
  return { transactions: [
    tx('a', { payeeName: '' , amount: -9000 }),
    tx('b', { payeeName: 'Padaria Central', amount: -2000 }),
    tx('off', { offBudget: true, flowKind: 'fora', accountName: 'Corretora' }),
    tx('paid', { linkedScheduleId: 's1', scheduleName: 'Aluguel' }),
  ], reviewCounts: null };
}

const open = async (t, options = {}, data = payload()) => {
  const opened = await openTransactionsPage(data, { fixedNow: '2026-07-20T12:00:00', ...options });
  t.after(() => opened.browser.close());
  await opened.page.waitForSelector('.txn-row');
  return opened.page;
};
const text = async locator => (await locator.innerText()).replace(/\s+/g, ' ');
const height = locator => locator.evaluate(el => el.getBoundingClientRect().height);

describe('TRANSAÇÕES: clareza no desktop', { concurrency: false }, () => {
  test('o escopo avisa quantas transações esconde e mostra todas num clique', async t => {
    const page = await open(t);
    const count = page.locator('#f-count');
    assert.match(await text(count), /^3 de 4 transações · 1 fora do orçamento oculta/);
    await count.locator('[data-show-scope]').click();
    assert.equal(await page.locator('#f-scope').inputValue(), 'all');
    assert.match(await text(count), /^4 transações/);
    assert.doesNotMatch(await text(count), /ocult/);
    await page.selectOption('#f-scope', 'off');
    assert.match(await text(count), /3 no orçamento ocultas/);
  });

  test('o escopo só conta o que ele mesmo esconde, sob os demais filtros', async t => {
    const page = await open(t);
    await page.fill('#f-search', 'Compra a');
    await page.waitForFunction(() => document.getElementById('f-count').textContent.startsWith('1 de 4'));
    assert.doesNotMatch(await text(page.locator('#f-count')), /ocult/);
  });

  test('o resumo da lista não repete o resultado do cabeçalho', async t => {
    const page = await open(t);
    assert.doesNotMatch(await text(page.locator('#f-count')), /resultado no orçamento/);
    await page.fill('#f-search', 'Compra a');
    await page.waitForFunction(() => /resultado no orçamento/.test(document.getElementById('f-count').textContent));
  });

  test('os seletores de tag dizem o que filtram', async t => {
    const page = await open(t);
    const labels = id => page.locator(`${id} option`).allTextContents();
    assert.deepEqual(await labels('#f-tag-mode'), ['Tags: qualquer', 'Tags: todas', 'Tags: nenhuma']);
    assert.deepEqual(await labels('#f-tag-presence'), ['Com ou sem tag', 'Com tag', 'Sem tag']);
  });

  test('o "Maior favorecido" ignora lançamento sem favorecido', async t => {
    const page = await open(t);
    const summary = await text(page.locator('#trx-charts-summary'));
    assert.match(summary, /Maior favorecido: Padaria Central/);
  });

  test('"+ tag" não ocupa linha e só aparece no hover, no foco ou na linha selecionada', async t => {
    const page = await open(t);
    const row = page.locator('.txn-row').filter({ hasText: 'Compra b' });
    const add = row.locator('.txn-tags-add');
    const opacity = () => add.evaluate(el => getComputedStyle(el).opacity);
    await page.mouse.move(0, 0);
    assert.equal(await opacity(), '0');
    const resting = await height(row);
    assert.ok(resting < 52, `linha sem tag tem uma altura só: ${resting}px`);
    await row.hover();
    assert.equal(await opacity(), '1');
    assert.equal(await height(row), resting, 'o hover não muda a altura');
    await page.mouse.move(0, 0);
    await add.focus();
    assert.equal(await opacity(), '1');
    await add.blur();
    await page.locator('#trx-select-toggle').click();
    await row.locator('.txn-select').check();
    await page.mouse.move(0, 0);
    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());
    assert.equal(await opacity(), '1');
  });

  test('o vínculo com agendamento tem legenda visível e tooltip', async t => {
    const page = await open(t);
    const mark = page.locator('.txn-sched').first();
    assert.equal((await mark.innerText()).trim(), 'agendamento');
    assert.match(await mark.getAttribute('data-tooltip') || '', /Quitou o agendamento Aluguel/);
  });

  test('em 1024px: orçamento inteiro, barra alinhada e descrição em até duas linhas', async t => {
    const long = payload();
    long.transactions[0].description = 'PAGAMENTO DE BOLETO CONDOMINIO RESIDENCIAL JARDIM DAS ACACIAS';
    const page = await open(t, { viewport: { width: 804, height: 900 } }, long);
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.addStyleTag({ content: '#trx-content { max-width: 772px; }' });
    const layout = await page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      const select = /** @type {HTMLSelectElement} */ (document.getElementById('f-scope'));
      const probe = /** @type {HTMLSelectElement} */ (select.cloneNode(true));
      probe.style.cssText = 'width:max-content;min-width:max-content;flex:none;position:absolute';
      select.parentElement.appendChild(probe);
      const needed = probe.getBoundingClientRect().width;
      probe.remove();
      const desc = document.querySelector('.txn-desc-text');
      return { needed, got: select.getBoundingClientRect().width,
        search: box('#f-search').top, chip: box('.chip-tog').top, button: box('#trx-select-toggle').top,
        lines: desc.getBoundingClientRect().height / parseFloat(getComputedStyle(desc).lineHeight) };
    });
    assert.ok(layout.got >= layout.needed - 1, `orçamento cortado: ${layout.got} < ${layout.needed}`);
    assert.ok(Math.abs(layout.search - layout.chip) <= 1, `busca ${layout.search} x chips ${layout.chip}`);
    assert.ok(Math.abs(layout.button - layout.chip) <= 6, `Selecionar ${layout.button} x ${layout.chip}`);
    assert.ok(layout.lines <= 2.2, `descrição em ${layout.lines} linhas`);
  });

  test('"Aplicar 0 sugestões" não tem cara de botão habilitado', async t => {
    const data = payload();
    data.reviewCounts = { category: 2, payee: 0 };
    const page = await open(t, {
      categoryReview: categoryReviewPayload({ high: { confidence: 'baixa' }, medium: { confidence: 'baixa' } }),
    }, data);
    await openReviews(page, '#trx-uncat');
    const look = () => page.locator('#uncat-apply').evaluate(el => {
      const style = getComputedStyle(el);
      return { disabled: /** @type {HTMLButtonElement} */ (el).disabled, bg: style.backgroundColor };
    });
    const off = await look();
    await page.selectOption('#uncat-category-0', 'food');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    const on = await look();
    assert.equal(off.disabled, true);
    assert.equal(on.disabled, false);
    assert.notEqual(off.bg, on.bg, 'desabilitado não usa a cor de ação');
  });
});
