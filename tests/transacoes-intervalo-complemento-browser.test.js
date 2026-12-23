'use strict';
require('./_setup');

// Transações no navegador: o mês complementar de um intervalo que cruza a
// virada (falha, revalidação e corrida com a troca de mês).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage } = require('./_transacoes-harness.js');

function txn(id, date, amount) {
  return {
    id, date, amount, description: id, notes: '', payeeName: '', importedDescription: '',
    categoryName: 'Alimentação', accountName: 'Conta B', currency: 'BRL', offBudget: false,
    transferAccount: null, flowKind: 'despesa',
  };
}

function rangePayloads(outubro = [txn('outubro', '2026-10-02', -2000)]) {
  return {
    '2026-09': { transactions: [txn('setembro', '2026-09-28', -1000)] },
    '2026-10': { transactions: outubro },
  };
}

const RANGE = '?de=2026-09-27&ate=2026-10-03';

function rowsText(page) {
  return page.locator('#trx-list').innerText();
}

describe('TRANSAÇÕES: mês complementar do intervalo', { concurrency: false }, () => {
  test('falha do complemento mostra aviso de dados parciais e permite tentar de novo', async t => {
    const payloads = rangePayloads();
    const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
      payloads, currentMonth: '2026-09', search: RANGE, failComplementMonths: ['2026-10'],
    });
    t.after(() => browser.close());

    await page.waitForSelector('#trx-range .trx-range-warn', { state: 'visible', timeout: 5000 });
    const aviso = await page.locator('#trx-range .trx-range-warn').innerText();
    assert.match(aviso, /dados parciais/i, `o aviso declara os dados parciais: ${aviso}`);
    assert.match(aviso, /outubro/i, `o aviso nomeia o mês ausente: ${aviso}`);

    const lista = await rowsText(page);
    assert.match(lista, /setembro/, 'o mês aberto continua na lista');
    assert.doesNotMatch(lista, /outubro/, 'o complemento ausente não aparece');

    await page.evaluate(() => { delete /** @type {any} */ (window).__complementFailures['2026-10']; });
    await page.locator('#trx-range-retry').click();

    await page.waitForFunction(() => {
      const texto = document.querySelector('#trx-list')?.textContent || '';
      return texto.includes('outubro')
        && !document.querySelector('#trx-range .trx-range-warn');
    }, undefined, { timeout: 5000 });
    assert.match(await rowsText(page), /setembro[\s\S]*outubro|outubro[\s\S]*setembro/);
  });

  test('revalidação do complemento corrige a lista e o total do intervalo', async t => {
    const payloads = rangePayloads();
    const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
      payloads, currentMonth: '2026-09', search: RANGE,
      staleComplements: { '2026-10': {
        cached: { transactions: [txn('outubro', '2026-10-02', -1000)] },
        fresh: { transactions: [txn('outubro', '2026-10-02', -2000)] },
      } },
    });
    t.after(() => browser.close());

    await page.waitForFunction(() => (document.querySelector('#trx-list')?.textContent || '').includes('outubro'));
    const antes = await rowsText(page);
    assert.match(antes, /10,00/, 'o cache vencido aparece primeiro');
    await page.evaluate(() => /** @type {any} */ (window).__resolveComplementUpdate());
    await page.waitForFunction(() => (document.querySelector('#trx-list')?.textContent || '').includes('20,00'),
      undefined, { timeout: 5000 });
    assert.equal(await page.locator('.txn-row').count(), 2, 'sem duplicar linhas');
  });

  test('aviso de dados parciais ocupa a linha inteira no celular', async t => {
    const payloads = rangePayloads();
    const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
      payloads, currentMonth: '2026-09', search: RANGE, failComplementMonths: ['2026-10'],
      viewport: { width: 390, height: 844 },
    });
    t.after(() => browser.close());

    await page.waitForSelector('#trx-range .trx-range-warn', { state: 'visible', timeout: 5000 });
    const medida = await page.evaluate(() => {
      const faixa = /** @type {HTMLElement} */ (document.getElementById('trx-range'));
      const aviso = /** @type {HTMLElement} */ (faixa.querySelector('.trx-range-warn'));
      const limpar = /** @type {HTMLElement} */ (document.getElementById('trx-range-clear'));
      const rotulo = /** @type {HTMLElement} */ (faixa.querySelector('.trx-range-lbl'));
      const estilo = getComputedStyle(faixa);
      return {
        larguraUtil: faixa.clientWidth - parseFloat(estilo.paddingLeft) - parseFloat(estilo.paddingRight),
        avisoTopo: aviso.getBoundingClientRect().top,
        avisoLargura: aviso.getBoundingClientRect().width,
        limparBase: limpar.getBoundingClientRect().bottom,
        rotuloCentro: (rotulo.getBoundingClientRect().top + rotulo.getBoundingClientRect().bottom) / 2,
        limparCentro: (limpar.getBoundingClientRect().top + limpar.getBoundingClientRect().bottom) / 2,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });

    // Sem `flex-wrap` no pai, o `flex-basis: 100%` do aviso era espremido ao
    // lado do botão de limpar em vez de começar uma linha.
    assert.ok(medida.avisoTopo >= medida.limparBase - 1,
      `o aviso começa abaixo da linha do rótulo e do Limpar: ${JSON.stringify(medida)}`);
    assert.ok(medida.avisoLargura >= medida.larguraUtil - 1,
      `o aviso usa a largura da faixa: ${JSON.stringify(medida)}`);
    assert.ok(medida.scrollWidth <= medida.clientWidth, 'o aviso não cria rolagem horizontal');
    // Alinhados pelo centro: o rótulo pode quebrar em duas linhas no celular, mas
    // a linha do aviso não o separa do Limpar.
    assert.ok(Math.abs(medida.rotuloCentro - medida.limparCentro) <= 1,
      `rótulo e Limpar seguem na mesma linha flex: ${JSON.stringify(medida)}`);
  });

  test('complemento atrasado de um mês não vaza para o mês seguinte', async t => {
    const payloads = rangePayloads();
    const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
      payloads, currentMonth: '2026-09', search: RANGE,
      deferComplementMonths: ['2026-10'], waitForInit: false,
    });
    t.after(() => browser.close());

    // A carga do mês espera o complemento; a troca de mês acontece com ele em voo.
    await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads >= 2,
      undefined, { timeout: 5000 });
    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-10'));
    await page.waitForFunction(() => (document.querySelector('#trx-list')?.textContent || '').includes('outubro'),
      undefined, { timeout: 5000 });

    await page.evaluate(payload => /** @type {any} */ (window).__resolveComplement('2026-10', payload), {
      transactions: [txn('fantasma', '2026-10-02', -9000)],
    });
    await page.waitForFunction(() => /** @type {any} */ (window).__complementResolved === 1);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));

    const lista = await rowsText(page);
    assert.doesNotMatch(lista, /fantasma/, 'a carga antiga não anexa lançamentos ao mês novo');
    assert.equal(await page.locator('.txn-row').count(), 1, 'só o lançamento do mês novo fica na lista');
  });

  test('complemento antigo não revela a tela quando a base do mês novo ainda não chegou', async t => {
    const payloads = {
      '2026-09': { transactions: [txn('setembro', '2026-09-28', -1000)] },
      '2026-10': { transactions: [txn('outubro', '2026-10-02', -2000)] },
      '2026-11': { transactions: [txn('novembro', '2026-11-02', -3000)] },
    };
    const { browser, page } = await openTransactionsPage(payloads['2026-09'], {
      payloads, currentMonth: '2026-09', search: RANGE,
      deferComplementMonths: ['2026-10', '2026-11'], waitForInit: false,
    });
    t.after(() => browser.close());

    // Base de setembro na tela; o complemento de outubro (carga 2) segue em voo.
    await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads >= 2,
      undefined, { timeout: 5000 });
    // Navega para novembro: a base dele fica pendente (carga 3) e a tela entra
    // em "Carregando". O complemento antigo resolve nesse meio-tempo.
    // Sem devolver a promessa da carga: a base de novembro só chega no resolve
    // abaixo, e `evaluate` esperaria por ela.
    await page.evaluate(() => { /** @type {any} */ (window).__trxNavigate('set', '2026-11'); });
    await page.waitForFunction(() => /** @type {any} */ (window).__transactionLoads >= 3,
      undefined, { timeout: 5000 });
    await page.evaluate(payload => /** @type {any} */ (window).__resolveComplement('2026-10', payload), {
      transactions: [txn('fantasma', '2026-10-02', -9000)],
    });
    await page.waitForFunction(() => /** @type {any} */ (window).__complementResolved === 1);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));

    const lista = await rowsText(page);
    assert.doesNotMatch(lista, /setembro|fantasma/,
      'a carga antiga não pinta o mês anterior nem o complemento atrasado');
    assert.equal(await page.locator('#trx-content').isVisible(), false,
      'a carga antiga não revela a tela antes da base do mês novo');

    await page.evaluate(payload => /** @type {any} */ (window).__resolveComplement('2026-11', payload), {
      transactions: [txn('novembro', '2026-11-02', -3000)],
    });
    await page.waitForFunction(() => (document.querySelector('#trx-list')?.textContent || '').includes('novembro'),
      undefined, { timeout: 5000 });
    assert.equal(await page.locator('.txn-row').count(), 1, 'só o lançamento do mês novo fica na lista');
    assert.doesNotMatch(await rowsText(page), /setembro|fantasma/);
  });
});
