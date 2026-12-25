'use strict';
require('./_setup');

// Posicionamento de quadros e controles: "Ver cálculo" no Plano, ordem das
// seções da reserva na Configuração e "Analisar agora" na Automação.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const {
  addAppCss, ROOT, chromiumLaunchOptions, installLocale, installSharedFormatters,
  installDomStubs, loadWebScripts, assertNoOverflow,
} = require('./_web-harness.js');
const { comPagina, abrirAba } = require('./_configuracao-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');

/** @param {import('playwright').Page} page */
async function renderPlano(page) {
  await page.route('**/static/fonts/*.woff2', route => route.fulfill({
    path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)),
    contentType: 'font/woff2',
  }));
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'plano.html'), 'utf8');
  await page.setContent(`<base href="http://actual.test/"><main id="root">${partial}</main>`);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page);
  await installDomStubs(page);
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.getViewMonth = () => w.todayMonth();
    w.cachedFetch = async url => url.startsWith('/api/plano')
      ? { data: { ok: true, ...payload }, ok: true } : { data: { ok: false }, ok: true };
  }, JSON.parse(JSON.stringify(fixtures.plano)));
  await loadWebScripts(page, ['plano-model.js', 'charts.js', 'plano.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.plano.init(document.getElementById('root')));
  await page.locator('#pl-content').waitFor({ state: 'visible', timeout: 15000 });
}

for (const width of [360, 390, 440, 1440]) {
  test(`PLANO ${width}px: "Ver cálculo" fica logo abaixo da receita-base, alinhado a ela, e o painel abre abaixo dele`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await renderPlano(page);

    assert.equal(await page.locator('#pl-head .phead-r .pl-base-toggle').count(), 0,
      'o controle não mora mais no canto do cabeçalho');
    const settle = () => page.evaluate(async () => {
      await document.fonts.ready;
      // A entrada do cabeçalho (`.phead.reveal`) desloca o controle enquanto
      // roda; medir ou clicar no meio dela deixa as coordenadas velhas.
      await Promise.all(document.getAnimations()
        .filter(a => /** @type {any} */ (a.effect)?.target?.closest?.('#pl-head'))
        .map(a => a.finished.catch(() => {})));
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    const box = async sel => { await settle(); return page.locator(sel).first().boundingBox(); };
    const val = await box('#pl-head .phead-val');
    const tog = await box('.pl-base-toggle');
    assert.ok(val && tog);
    assert.ok(tog.y >= val.y + val.height - 1, `controle abaixo do valor (${tog.y} vs ${val.y + val.height})`);
    assert.ok(tog.y - (val.y + val.height) <= 24, 'controle colado ao valor');
    assert.ok(Math.abs((tog.x + tog.width) - (val.x + val.width)) <= 2, 'alinhado à borda direita do número');

    await page.locator('.pl-base-toggle').click();
    const panel = await box('#pl-base-body');
    assert.ok(panel && panel.y >= tog.y + tog.height - 1, 'painel abre abaixo do controle');
    const ctx = await box('#pl-head .phead-ctx');
    assert.ok(ctx && ctx.y >= panel.y + panel.height - 1, 'o contexto desce com o painel, sem sobrepor');
    await assertNoOverflow(page, { label: `plano ver cálculo ${width}` });
    await page.close();
  });
}

test('CONFIGURAÇÃO 1440px: reserva em largura total; folga e projeção lado a lado abaixo dela', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Plano');
    const rect = id => page.locator(`[data-q="${id}"]`).evaluate(e => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right };
    });
    const [plano, reserva, folga, projecao] = await Promise.all(['plano', 'reserva', 'folga', 'projecao'].map(rect));
    const form = await page.locator('.cfg-cards').evaluate(e => e.getBoundingClientRect().width);
    assert.ok(Math.abs(reserva.w - form) <= 1, 'reserva ocupa a largura toda');
    assert.ok(Math.abs(plano.w - form) <= 1, 'pilares também: sem vão ao lado');
    assert.ok(plano.y < reserva.y && reserva.y < folga.y, 'ordem plano, reserva, folga');
    assert.ok(folga.y >= reserva.y + reserva.h, 'folga abaixo da reserva');
    assert.ok(Math.abs(folga.y - projecao.y) <= 1, 'folga e projeção na mesma linha');
    assert.ok(folga.right <= projecao.x, 'folga à esquerda da projeção');
    await assertNoOverflow(page, { label: 'config plano 1440' });
  }, undefined, { width: 1440, height: 900 });
});

test('CONFIGURAÇÃO 390px: reserva, folga e projeção empilhadas', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Plano');
    const ys = await page.$$eval('[data-q="reserva"], [data-q="folga"], [data-q="projecao"]',
      els => els.map(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width]; }));
    assert.equal(ys.length, 3);
    assert.ok(ys.every(r => r[0] === ys[0][0] && r[2] === ys[0][2]), 'mesma coluna');
    assert.ok(ys[0][1] < ys[1][1] && ys[1][1] < ys[2][1]);
    await assertNoOverflow(page, { label: 'config plano 390' });
  }, undefined, { width: 390, height: 844 });
});

/** Conexões tem duas colunas independentes: os cartões não se alinham por linha.
 * @param {import('playwright').Page} page */
async function assertDuasColunas(page) {
  const { total, colunas, soltos } = await page.locator('#cfg-form .cfg-cards').evaluate(grade => {
    const caixa = e => { const r = e.getBoundingClientRect(); return { x: r.x, w: r.width, right: r.right }; };
    return { total: caixa(grade),
      soltos: grade.querySelectorAll(':scope > :not(.cfg-coluna)').length,
      colunas: [...grade.querySelectorAll(':scope > .cfg-coluna')].map(c => ({ ...caixa(c),
        cartoes: [...c.querySelectorAll(':scope > .cfg-q')].map(e => e.getBoundingClientRect().width) })) };
  });
  assert.equal(soltos, 0, 'conexões: todo cartão está numa coluna');
  assert.equal(colunas.length, 2, 'conexões: duas colunas');
  const [esquerda, direita] = colunas;
  assert.ok(Math.abs(esquerda.x - total.x) <= 1 && Math.abs(direita.right - total.right) <= 1
    && esquerda.right <= direita.x && Math.abs(esquerda.w - direita.w) <= 1,
  'conexões: as colunas juntas ocupam a largura toda');
  for (const coluna of colunas) {
    assert.ok(coluna.cartoes.length > 0, 'conexões: coluna sem cartão');
    assert.ok(coluna.cartoes.every(w => Math.abs(w - coluna.w) <= 1), 'conexões: cartão estreito na coluna');
  }
}

test('CONFIGURAÇÃO 1440px: nenhuma aba deixa um quadro sozinho em meia largura', async () => {
  await comPagina(async page => {
    const abas = await page.$$eval('#cfg-tabs .viewtab', els => els.map(e => e.getAttribute('data-aba')));
    for (const aba of abas) {
      await page.click(`[data-aba="${aba}"]`);
      if (aba === 'conexoes') {
        await assertDuasColunas(page);
        await assertNoOverflow(page, { label: `config ${aba} 1440` });
        continue;
      }
      const linhas = await page.$$eval('#cfg-form .cfg-q', els => {
        const m = new Map();
        for (const e of els) { const r = e.getBoundingClientRect(); const k = Math.round(r.y); m.set(k, (m.get(k) || []).concat([r.width])); }
        return [...m.values()];
      });
      const total = await page.locator('#cfg-form .cfg-cards').first().evaluate(e => e.getBoundingClientRect().width);
      for (const larguras of linhas) {
        assert.ok(larguras.length > 1 || larguras[0] >= total - 1, `aba ${aba}: quadro sozinho em meia largura`);
      }
      await assertNoOverflow(page, { label: `config ${aba} 1440` });
    }
  }, undefined, { width: 1440, height: 900 });
});

for (const width of [360, 390, 440, 1440]) {
  test(`AUTOMAÇÃO ${width}px: "Analisar agora" tem a largura do conteúdo, à direita do título`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.route('**/static/fonts/*.woff2', route => route.fulfill({
      path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)),
      contentType: 'font/woff2',
    }));
    const { createLocaleContext } = require('../lib/i18n.js');
    const { localizeTemplate } = require('../lib/localized-template.js');
    const partial = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'automacao.html'), 'utf8'),
      createLocaleContext('pt-BR'));
    await page.setContent(`<base href="http://actual.test/"><main class="db-main">${partial}</main>`);
    await addAppCss(page);
    await page.evaluate(() => { /** @type {HTMLElement} */ (document.getElementById('ir-content')).hidden = false; });
    const botao = await page.locator('#ir-analyze').boundingBox();
    const titulo = await page.locator('#ir-head .phead-month').boundingBox();
    const cabeca = await page.locator('#ir-head .phead-top').boundingBox();
    assert.ok(botao && titulo && cabeca);
    assert.ok(botao.width < cabeca.width / 2, `botão esticado: ${botao.width} de ${cabeca.width}`);
    assert.ok(botao.x >= titulo.x + titulo.width, 'ao lado do título, não abaixo');
    assert.ok(Math.abs(botao.x + botao.width - (cabeca.x + cabeca.width)) <= 2, 'alinhado à direita');
    await page.close();
  });
}
