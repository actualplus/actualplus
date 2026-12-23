'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage } = require('./_transacoes-harness');

function payload(name, month = '2026-09', count = 1) {
  return { reviewCounts: { category: 0, payee: 0 }, transactions: Array.from({ length: count }, (_, i) => ({
    id: name + i, description: name, date: month + '-28', amount: -1000,
    accountName: name, categoryName: name, currency: 'BRL', offBudget: false,
    editable: false, transferAccount: null, flowKind: 'despesa',
  })) };
}

async function snapshot(page) {
  return page.evaluate(() => Object.fromEntries(['trx-head', 'trx-list', 'f-acct', 'f-cat', 'trx-uncat', 'trx-payee', 'f-count']
    .map(id => [id, document.getElementById(id).innerHTML]).concat([
      ['visible', String(!document.getElementById('trx-content').hidden)],
    ])));
}

async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('revalidação publica antes do complemento do cache sem regressão em nenhuma seção', async t => {
  const fresh = payload('fresco');
  const { browser, page } = await openTransactionsPage(payload('antigo'), {
    currentMonth: '2026-09', search: '?de=2026-09-27&ate=2026-10-03',
    payloads: { '2026-09': payload('antigo') },
    deferComplementMonths: ['2026-10'], deferTransactionUpdate: true,
    transactionUpdatePayload: fresh, waitForInit: false,
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads === 2);
  await page.evaluate(() => /** @type {any} */ (window).__resolveTransactionUpdate());
  await page.waitForFunction(() => document.querySelector('#trx-list').textContent.includes('fresco'));
  const confirmed = await snapshot(page);
  await page.evaluate(p => /** @type {any} */ (window).__resolveComplement('2026-10', p), payload('complemento', '2026-10'));
  await settle(page);
  assert.deepEqual(await snapshot(page), confirmed);
  await page.locator('#f-search').fill('antigo');
  assert.equal(await page.locator('.txn-row').count(), 0);
});

for (const action of ['navigate', 'return', 'range', 'clear', 'remount']) {
  test(`carga superada não publica: ${action}`, async t => {
    const { browser, page } = await openTransactionsPage(payload('antigo'), {
      currentMonth: '2026-09', search: '?de=2026-09-27&ate=2026-10-03',
      deferComplementMonths: ['2026-10'], waitForInit: false,
      payloads: { '2026-09': payload('setembro'), '2026-11': payload('novembro', '2026-11') },
    });
    t.after(() => browser.close());
    await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads === 2);
    await page.evaluate(async action => {
      if (action === 'remount') {
        /** @type {any} */ (window).Pages.transacoes.teardown();
        await /** @type {any} */ (window).Pages.transacoes.init(document.body);
      } else if (action === 'range') {
        await /** @type {any} */ (window).__trxRange.onApply({ de: '2026-09-01', ate: '2026-09-30' });
      } else if (action === 'clear') await /** @type {any} */ (window).__trxRange.onClear();
      else {
        await /** @type {any} */ (window).__trxNavigate('set', '2026-11');
        if (action === 'return') await /** @type {any} */ (window).__trxNavigate('set', '2026-09');
      }
    }, action);
    const confirmed = await snapshot(page);
    await page.evaluate(p => /** @type {any} */ (window).__resolveComplement('2026-10', p), payload('fantasma', '2026-10'));
    await settle(page);
    assert.deepEqual(await snapshot(page), confirmed);
  });
}

test('retry de erro capturado não navega nem publica depois de outra carga', async t => {
  const { browser, page } = await openTransactionsPage(payload('antigo'), {
    currentMonth: '2026-09', failComplementMonths: ['2026-09'],
    payloads: { '2026-11': payload('confirmado', '2026-11') },
  });
  t.after(() => browser.close());
  await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-11'));
  const confirmed = await snapshot(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    delete w.__complementFailures['2026-09'];
    w.__transactionRetry();
  });
  await settle(page);
  assert.deepEqual(await snapshot(page), confirmed);
});

test('intervalo compõe vários meses e virada do ano antes de revelar', async t => {
  const payloads = {
    '2026-12': payload('dezembro', '2026-12'),
    '2027-01': payload('janeiro', '2027-01'),
    '2027-02': payload('fevereiro', '2027-02'),
  };
  const { browser, page } = await openTransactionsPage(payloads['2026-12'], {
    payloads, currentMonth: '2026-12', search: '?de=2026-12-01&ate=2027-02-28',
    deferComplementMonths: ['2027-01', '2027-02'], waitForInit: false,
    // Relógio depois do último lançamento do mês (28/12): o realizado do mês
    // corrente corta em `todayISO()`, e antes disso o cabeçalho sairia zerado.
    fixedNow: '2026-12-29T12:00:00-03:00',
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads === 2);
  assert.equal(await page.locator('#trx-content').isVisible(), false);
  await page.evaluate(() => /** @type {any} */ (window).__resolveComplement('2027-01'));
  await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads === 3);
  assert.equal(await page.locator('#trx-content').isVisible(), false);
  await page.evaluate(() => /** @type {any} */ (window).__resolveComplement('2027-02'));
  await page.waitForSelector('.txn-row');
  const sections = await snapshot(page);
  for (const name of ['dezembro', 'janeiro', 'fevereiro']) {
    assert.match(sections['trx-list'], new RegExp(name));
    assert.match(sections['f-acct'], new RegExp(name));
    assert.match(sections['f-cat'], new RegExp(name));
  }
  assert.equal(await page.locator('.txn-row').count(), 3);
  assert.equal(sections.visible, 'true');
  assert.equal(sections['trx-uncat'], '');
  assert.equal(sections['trx-payee'], '');
  assert.match(sections['trx-head'], /10,00/);
});

test('retry parcial em voo fica superado por revalidação; paginação usa a publicação confirmada', async t => {
  const fresh = payload('confirmado', '2026-09', 60);
  const { browser, page } = await openTransactionsPage(payload('antigo'), {
    currentMonth: '2026-09', search: '?de=2026-09-27&ate=2026-10-03',
    payloads: { '2026-09': payload('antigo') },
    failComplementMonths: ['2026-10'], deferTransactionUpdate: true, transactionUpdatePayload: fresh,
  });
  t.after(() => browser.close());
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    delete w.__complementFailures['2026-10'];
    w.__complementDeferrals['2026-10'] = 1;
  });
  await page.locator('#trx-range-retry').click();
  await page.evaluate(() => /** @type {any} */ (window).__resolveTransactionUpdate());
  await page.waitForFunction(() => document.querySelector('#trx-list').textContent.includes('confirmado'));
  const confirmed = await snapshot(page);
  await page.evaluate(p => /** @type {any} */ (window).__resolveComplement('2026-10', p), payload('fantasma', '2026-10'));
  await settle(page);
  assert.deepEqual(await snapshot(page), confirmed);
  await page.locator('[data-trx-page="1"]').click();
  assert.equal(await page.locator('.txn-row').count(), 10);
  assert.doesNotMatch(await page.locator('#trx-list').innerText(), /antigo|fantasma/);
});

test('releitura pós-edição supera revalidação que ainda espera complemento', async t => {
  const base = payload('original');
  base.transactions[0].editable = true;
  const { browser, page } = await openTransactionsPage(base, {
    payloads: { '2026-09': base },
    currentMonth: '2026-09', search: '?de=2026-09-27&ate=2026-10-03',
    deferTransactionUpdate: true, transactionUpdatePayload: payload('obsoleto'),
  });
  t.after(() => browser.close());
  await page.route('**/api/transaction-notes', route => route.fulfill({
    contentType: 'application/json', body: JSON.stringify({ ok: true, notes: 'editado' }),
  }));
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__complementDeferrals['2026-10'] = 1;
    w.__resolveTransactionUpdate();
  });
  await page.waitForFunction(() => /** @type {any} */ (window).__complementResolvers['2026-10']?.length === 1);
  await page.evaluate(p => {
    const w = /** @type {any} */ (window);
    const previous = w.cachedFetch;
    w.cachedFetch = (url, opts) => url.endsWith('2026-09')
      ? Promise.resolve({ data: { ok: true, ...p } }) : previous(url, opts);
  }, payload('editado'));
  await page.locator('[data-desc-edit]').click();
  await page.locator('.txn-desc-input').fill('editado');
  await page.locator('.txn-desc-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('#f-acct').textContent.includes('editado'));
  const confirmed = await snapshot(page);
  await page.evaluate(p => /** @type {any} */ (window).__resolveComplement('2026-10', p), payload('fantasma', '2026-10'));
  await settle(page);
  assert.deepEqual(await snapshot(page), confirmed);
});

test('complemento superado não altera seções nem revela enquanto a nova base está pendente', async t => {
  const { browser, page } = await openTransactionsPage(payload('antigo'), {
    payloads: { '2026-09': payload('antigo') }, currentMonth: '2026-09',
    search: '?de=2026-09-27&ate=2026-10-03',
    deferComplementMonths: ['2026-10', '2026-11'], waitForInit: false,
    // Novembro precisa continuar sendo mês futuro: a fixture vence em 28/11 e,
    // a partir de 01/11, o corte de "realizado até hoje" zeraria o total.
    fixedNow: '2026-09-28T12:00:00-03:00',
  });
  t.after(() => browser.close());
  // O lançamento de 28/11 já ocorreu: o teste de concorrência independe do calendário real.
  await page.clock.setFixedTime('2026-11-30T12:00:00-03:00');
  await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads === 2);
  await page.evaluate(() => { /** @type {any} */ (window).__trxNavigate('set', '2026-11'); });
  await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads === 3);
  const pending = await snapshot(page);
  await page.evaluate(p => /** @type {any} */ (window).__resolveComplement('2026-10', p), payload('fantasma', '2026-10'));
  await settle(page);
  assert.deepEqual(await snapshot(page), pending);
  assert.equal(pending.visible, 'false');
  await page.evaluate(p => /** @type {any} */ (window).__resolveComplement('2026-11', p), payload('confirmado', '2026-11'));
  await page.waitForSelector('.txn-row');
  const confirmed = await snapshot(page);
  assert.match(confirmed['trx-list'], /confirmado/);
  assert.match(confirmed['f-acct'], /confirmado/);
  assert.match(confirmed['f-cat'], /confirmado/);
  assert.match(confirmed['trx-head'], /10,00/);
  assert.equal(confirmed.visible, 'true');
});

for (const [attr, field] of [['desc', '.txn-desc-input'], ['payee', '.txn-payee-input']]) {
  test(`revalidação preserva rascunho e foco do editor de ${attr}`, async t => {
    const initial = payload('original');
    Object.assign(initial.transactions[0], { editable: true, payeeName: 'Loja' });
    const fresh = structuredClone(initial);
    fresh.transactions[0].accountName = 'Conta atualizada';
    const { browser, page } = await openTransactionsPage(initial, {
      currentMonth: '2026-09', viewport: { width: 1440, height: 900 },
      payloads: { '2026-09': initial }, deferTransactionUpdate: true, transactionUpdatePayload: fresh,
    });
    t.after(() => browser.close());
    await page.route('**/api/payees', route => route.fulfill({ json: { ok: true, payees: [] } }));
    await page.locator(`[data-${attr}-edit]`).press('Enter');
    const editor = page.locator(field);
    await editor.fill('Rascunho');
    await editor.press('ArrowLeft');
    await page.evaluate(() => /** @type {any} */ (window).__resolveTransactionUpdate());
    await page.locator('#f-acct option', { hasText: 'Conta atualizada' }).waitFor({ state: 'attached' });
    assert.deepEqual(await editor.evaluate(el => {
      const input = /** @type {HTMLInputElement} */ (el);
      return [input.value, input === document.activeElement, input.selectionStart];
    }), ['Rascunho', true, 7]);
    await editor.press('Escape');
    assert.equal(await page.locator(`[data-${attr}-edit]`).evaluate(el => el === document.activeElement), true);
  });
}
