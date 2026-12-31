'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { comPagina, abrirAba, CATALOGO_PILARES, comSegredos } = require('./_configuracao-harness.js');

const sources = {
  ...CATALOGO_PILARES,
  categories: [
    ...CATALOGO_PILARES.categories,
    { id: 'diaria-a', name: 'Diária', group: '💰 Receitas' },
    { id: 'diaria-b', name: 'Diária', group: '💰 Receitas' },
    { id: 'viagem', name: 'Hospedagem e transporte', group: '🏠 Casa' },
  ],
};

for (const width of [390, 1440]) {
  test(`categorias de viagens têm opção vazia e gravam o ID escolhido em ${width}px`, async () => {
    await comPagina(async page => {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await abrirAba(page, 'Contas e categorias');
      const card = page.locator('[data-q="viagens-trabalho"]');
      const allowance = card.locator('select[data-path="categorias.diariasViagem"]');
      const expense = card.locator('select[data-path="categorias.viagensTrabalho"]');
      assert.equal(await card.getByRole('heading', { name: 'Categorias de viagens a trabalho' }).count(), 1);
      assert.match(await card.locator('.cfg-note').textContent(), /mostrar o saldo das viagens no Executivo mensal/);
      assert.equal(await allowance.inputValue(), '');
      assert.equal(await expense.inputValue(), '');
      assert.equal(await allowance.locator('option[value="viagem"]').count(), 0);
      assert.equal(await expense.locator('option[value="diaria-a"], option[value="c-inv"]').count(), 0);
      assert.equal(await page.locator('#cfg-actions').isVisible(), false);
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.QA_VIAGENS_DIR) {
        await card.screenshot({ path: path.join(process.env.QA_VIAGENS_DIR, `configuracao-vazia-${width}.png`) });
      }

      await allowance.selectOption('diaria-b');
      await expense.selectOption('viagem');
      assert.equal(await allowance.locator('option:checked').textContent(), 'Diária');
      assert.equal(await expense.locator('option:checked').textContent(), 'Hospedagem e transporte');
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.QA_VIAGENS_DIR) {
        await card.screenshot({ path: path.join(process.env.QA_VIAGENS_DIR, `configuracao-preenchida-${width}.png`) });
      }
      await page.evaluate(() => {
        const app = /** @type {any} */ (window);
        const fetch = app.fetch;
        app.fetch = async (url, init) => {
          const response = await fetch(url, init);
          if (url === '/api/config' && init?.method === 'PUT' && response?.ok) {
            app.__cfg.values.categorias = app.__puts.at(-1).categorias;
          }
          return response;
        };
      });
      await page.click('#cfg-save');
      await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
      const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
      assert.deepEqual(saved.diariasViagem, { id: 'diaria-b', rotulo: 'Diária', tipo: 'categoria' });
      assert.deepEqual(saved.viagensTrabalho, { id: 'viagem', rotulo: 'Hospedagem e transporte', tipo: 'categoria' });

      await page.locator('#cfg-actions').waitFor({ state: 'hidden' });
      assert.equal(await allowance.inputValue(), 'diaria-b');
      await allowance.selectOption('');
      await page.click('#cfg-save');
      await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 2);
      assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts[1].categorias.diariasViagem), '');
      assert.deepEqual(errors, []);
    }, { sources, url: 'http://actual.test/configuracao' }, { width, height: 900 });
  });
}

test('nome gravado de viagem vira referência por ID ao salvar outra opção', async () => {
  const p = comSegredos();
  p.categorias.diariasViagem = 'Salário';
  p.categorias.viagensTrabalho = 'Hospedagem e transporte';
  const sourcesComViagem = {
    ...CATALOGO_PILARES,
    categories: [
      ...CATALOGO_PILARES.categories,
      { id: 'viagem', name: 'Hospedagem e transporte', group: '🏠 Casa' },
    ],
  };
  await comPagina(async page => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await abrirAba(page, 'Contas e categorias');
    const card = page.locator('[data-q="viagens-trabalho"]');
    const allowance = card.locator('select[data-path="categorias.diariasViagem"]');
    const expense = card.locator('select[data-path="categorias.viagensTrabalho"]');
    assert.equal(await allowance.locator('option:checked').textContent(), 'Salário');
    assert.equal(await expense.locator('option:checked').textContent(), 'Hospedagem e transporte');
    await page.locator('select[data-path="categorias.investimento"]').selectOption({ label: '📈 Aportes' });
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
    assert.deepEqual(saved.diariasViagem, { id: 'c-sal', rotulo: 'Salário', tipo: 'categoria' });
    assert.deepEqual(saved.viagensTrabalho, { id: 'viagem', rotulo: 'Hospedagem e transporte', tipo: 'categoria' });
    assert.deepEqual(errors, []);
  }, { parametros: p, sources: sourcesComViagem, url: 'http://actual.test/configuracao' });
});

test('nome ambíguo ou de natureza trocada fica gravado como escrito', async () => {
  const p = comSegredos();
  p.categorias.diariasViagem = 'Diária';
  p.categorias.viagensTrabalho = 'Salário';
  const sources = {
    ...CATALOGO_PILARES,
    categories: [
      ...CATALOGO_PILARES.categories,
      { id: 'diaria-a', name: 'Diária', group: '💰 Receitas' },
      { id: 'diaria-b', name: 'Diária', group: '💰 Receitas' },
    ],
  };
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const card = page.locator('[data-q="viagens-trabalho"]');
    const allowance = card.locator('select[data-path="categorias.diariasViagem"]');
    const expense = card.locator('select[data-path="categorias.viagensTrabalho"]');
    assert.equal(await allowance.inputValue(), 'Diária');
    assert.equal(await allowance.locator('option:checked').textContent(), 'Diária');
    assert.equal(await expense.inputValue(), 'Salário');
    assert.equal(await expense.locator('option:checked').textContent(), 'Salário');
    await page.locator('select[data-path="categorias.investimento"]').selectOption({ label: '📈 Aportes' });
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
    assert.equal(saved.diariasViagem, 'Diária');
    assert.equal(saved.viagensTrabalho, 'Salário');
  }, { parametros: p, sources, url: 'http://actual.test/configuracao' });
});

test('sem catálogo o seletor mostra o nome gravado e salvar outra opção preserva', async () => {
  const p = comSegredos();
  p.categorias.diariasViagem = 'Diária';
  p.categorias.viagensTrabalho = 'Hospedagem';
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const card = page.locator('[data-q="viagens-trabalho"]');
    const allowance = card.locator('select[data-path="categorias.diariasViagem"]');
    const expense = card.locator('select[data-path="categorias.viagensTrabalho"]');
    assert.equal(await allowance.inputValue(), 'Diária');
    assert.equal(await allowance.locator('option:checked').textContent(), 'Diária');
    assert.equal(await expense.inputValue(), 'Hospedagem');
    assert.equal(await expense.locator('option:checked').textContent(), 'Hospedagem');
    await page.locator('[data-path="categorias.investimento"]').fill('Outra');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
    assert.equal(saved.diariasViagem, 'Diária');
    assert.equal(saved.viagensTrabalho, 'Hospedagem');
  }, { parametros: p, sources: { ok: true, available: false, accounts: [], categories: [], groups: [] }, url: 'http://actual.test/configuracao' });
});

test('só a opção vazia apaga o nome gravado no seletor de viagens', async () => {
  const p = comSegredos();
  p.categorias.diariasViagem = 'Diária';
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const card = page.locator('[data-q="viagens-trabalho"]');
    const allowance = card.locator('select[data-path="categorias.diariasViagem"]');
    await allowance.selectOption('');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
    assert.equal(saved.diariasViagem, '');
  }, { parametros: p, sources: { ok: true, available: true, accounts: [], categories: [], groups: [] }, url: 'http://actual.test/configuracao' });
});
