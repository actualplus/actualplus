'use strict';
require('./_setup');

// Paginação das parcelas futuras por mês (PROJEÇÃO): 12 meses por página e 10
// parcelas visíveis por mês antes do "Mostrar todas". A linha de Total e a
// contagem/valor de cada mês somam o payload inteiro, não a página.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast } = require('./_forecast-harness.js');

const PRIVACY = path.join(__dirname, '..', 'web', 'privacy.js');

const estado = page => page.evaluate(() => {
  const card = document.querySelector('#fc-installments');
  const meses = [...card.querySelectorAll('[data-inst-index]')];
  return {
    visiveis: meses.filter(m => !m.hasAttribute('hidden')).map(m => Number(m.getAttribute('data-inst-index'))),
    domMeses: meses.length,
    itensPorMes: meses.map(m => m.querySelectorAll('li').length),
    maisPorMes: meses.map(m => m.querySelectorAll('[data-inst-more]').length),
    status: card.querySelector('.ins-page-status')?.textContent.trim() || null,
    anterior: card.querySelector('[data-inst-go="-1"]')?.hasAttribute('disabled'),
    proxima: card.querySelector('[data-inst-go="1"]')?.hasAttribute('disabled'),
    total: card.querySelector('.dtable-row--total')?.textContent.replace(/\s+/g, ' ').trim(),
    overflow: document.documentElement.scrollWidth > innerWidth,
  };
});

for (const width of [1280, 390, 320]) {
  test(`PROJEÇÃO: parcelas futuras paginam meses e parcelas (${width}px)`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await renderForecast(page, { parcelas: { months: 14, perMonth: 14 }, realCss: true });

    const inicial = await estado(page);
    assert.deepEqual(inicial.visiveis, [...Array(12).keys()]);
    assert.equal(inicial.domMeses, 12, 'só os meses da página visível são materializados');
    assert.deepEqual(inicial.itensPorMes, Array(12).fill(10), '10 parcelas por mês antes do "Mostrar todas"');
    assert.equal(inicial.status, '1–12 de 14');
    assert.equal(inicial.anterior, true);
    assert.equal(inicial.proxima, false);
    assert.match(inicial.total, /Total geral\s*196/, 'o total soma os 14 meses');

    await page.locator('#fc-installments [data-inst-go="1"]').click();
    const segunda = await estado(page);
    assert.deepEqual(segunda.visiveis, [12, 13]);
    assert.equal(segunda.domMeses, 2, 'a página nova substitui a antiga no DOM');
    assert.deepEqual(segunda.itensPorMes, [10, 10]);
    assert.equal(segunda.status, '13–14 de 14');
    assert.equal(segunda.proxima, true);
    assert.equal(segunda.total, inicial.total, 'o total não muda de página');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-inst-go')), '-1',
      'o foco passa ao botão ainda ativo');

    await page.locator('#fc-installments [data-inst-go="-1"]').click();
    assert.deepEqual((await estado(page)).visiveis, [...Array(12).keys()]);

    // Dentro do mês: 10 parcelas no DOM e o "Mostrar todas" para as 4 restantes.
    const mes = page.locator('#fc-installments details.fc-inst-month').first();
    await mes.locator('summary').click();
    assert.equal(await mes.locator('li').count(), 10);
    assert.equal(await mes.locator('li:visible').count(), 10);
    const botao = mes.locator('[data-inst-more]');
    assert.match(await botao.innerText(), /mais 4/);
    assert.ok((await botao.boundingBox()).height >= 44, 'alvo de toque de 44px');
    await botao.click();
    assert.equal(await mes.locator('li').count(), 14, 'o resto é criado ao clicar, não antes');
    assert.equal(await mes.locator('li:visible').count(), 14);
    assert.equal(await mes.locator('[data-inst-more]').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'LI');
    assert.match(await page.evaluate(() => document.activeElement?.textContent || ''), /Parcela 1\.11/);
    assert.equal((await estado(page)).overflow, false, 'sem rolagem horizontal');
  });
}

test('PROJEÇÃO: 30 meses × 30 parcelas materializa só a página e cria o resto ao paginar', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await renderForecast(page, { parcelas: { months: 30, perMonth: 30 } });

  const inicial = await estado(page);
  assert.deepEqual(inicial.visiveis, [...Array(12).keys()]);
  assert.equal(inicial.domMeses, 12, 'os 30 meses não viram DOM de uma vez');
  assert.deepEqual(inicial.itensPorMes, Array(12).fill(10));
  assert.deepEqual(inicial.maisPorMes, Array(12).fill(1));
  assert.match(inicial.total, /Total geral\s*900/, 'a linha de Total soma o payload inteiro');

  // "Mostrar todas" completa o mês a partir do payload (30 parcelas).
  const mes = page.locator('#fc-installments details.fc-inst-month').first();
  await mes.locator('summary').click();
  await mes.locator('[data-inst-more]').click();
  assert.equal(await mes.locator('li').count(), 30);
  assert.match(await page.evaluate(() => document.activeElement?.textContent || ''), /Parcela 1\.11/);
  assert.equal(await mes.locator('[data-inst-more]').count(), 0);

  // Uma página adiante: meses 12–23, ainda 10 parcelas por mês.
  await page.locator('#fc-installments [data-inst-go="1"]').click();
  const terceira = await estado(page);
  assert.deepEqual(terceira.visiveis, [...Array(12).keys()].map(i => i + 12));
  assert.equal(terceira.domMeses, 12);
  assert.deepEqual(terceira.itensPorMes, Array(12).fill(10));

  // Privacidade ligada: os nós criados depois (a página seguinte) já nascem mascarados.
  await page.addScriptTag({ path: PRIVACY });
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  await page.locator('#fc-installments [data-inst-go="1"]').click();
  const ultima = await estado(page);
  assert.deepEqual(ultima.visiveis, [...Array(6).keys()].map(i => i + 24));
  assert.equal(ultima.domMeses, 6, 'última página cria só os meses que faltam');
  assert.equal(ultima.proxima, true);
  const valores = await page.locator('#fc-installments details.fc-inst-month .prv').allInnerTexts();
  assert.ok(valores.length > 0);
  assert.ok(valores.every(valor => !/\d/.test(valor)), 'valores novos mascarados: ' + valores[0]);
});

test('PROJEÇÃO: parcelas futuras sem excesso não mostram controles', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await renderForecast(page, { parcelas: { months: 3, perMonth: 4 } });
  assert.equal(await page.locator('#fc-installments .ins-pagination').count(), 0);
  assert.equal(await page.locator('#fc-installments [data-inst-more]').count(), 0);
  assert.equal(await page.locator('#fc-installments details.fc-inst-month:visible').count(), 3);
});
