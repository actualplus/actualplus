'use strict';
require('./_setup');

/**
 * O rodapé de intervalo do seletor de mês, medido na PÁGINA REAL.
 *
 * O deep link `?de=&ate=` (v2.208.0) deu o recorte ao e-mail; aqui ele passa a
 * ser escolhível na própria tela. O seletor (`mountMonthNav`) é compartilhado
 * por seis páginas, e intervalo de dias só quer dizer alguma coisa em
 * Transações — por isso o rodapé é OPT-IN (`opts.range`), e o último teste deste
 * arquivo é o guardião disso: qualquer refatoração que vaze o rodapé para as
 * outras páginas fica vermelha aqui.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');

/** Abre uma página do servidor falso com o relógio fixo em junho/2026. */
async function openPage(t, route, ready, viewport = { width: 1280, height: 900 }) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  try {
    await gotoQuiet(page, `http://127.0.0.1:${port}${route}`, { timeout: 20000 });
  } catch { /* o load já ocorreu; o waitForSelector abaixo é quem decide */ }
  await page.waitForSelector(ready, { state: 'visible', timeout: 15000 });
  return page;
}

/** Mesma página, no motor do iPhone. Sem WebKit instalado o teste se declara
 * pulado em vez de falhar — CI sem WebKit não pode ficar vermelha (mesma regra
 * do T41 e do teste de rolagem do Plano). */
async function openPageWebKit(t, route, ready, viewport) {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport, colorScheme: 'dark', hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await gotoQuiet(page, `http://127.0.0.1:${port}${route}`, { timeout: 25000 });
  } catch { /* o load já ocorreu */ }
  await page.waitForSelector(ready, { state: 'visible', timeout: 15000 });
  return page;
}

async function abrirPicker(page) {
  await page.locator('.month-label').first().click();
  await page.waitForSelector('.month-picker', { state: 'visible', timeout: 5000 });
}

async function aplicarIntervalo(page, de, ate) {
  await page.locator('#mp-range-de').fill(de);
  await page.locator('#mp-range-ate').fill(ate);
  await page.locator('.mp-range-apply').click();
}

test('TRANSAÇÕES: o intervalo escolhido no seletor recorta a lista, a faixa e a URL', async t => {
  const page = await openPage(t, '/transacoes', '#trx-content');
  const antes = await page.locator('.txn-row').count();
  assert.ok(antes > 3, `o mês cheio tem o que recortar: ${antes} linhas`);

  await abrirPicker(page);
  await aplicarIntervalo(page, '2026-06-02', '2026-06-04');

  await page.waitForSelector('#trx-range:not([hidden])', { timeout: 5000 });
  // O popover fecha ao aplicar: quem escolheu já viu o resultado atrás dele.
  assert.equal(await page.locator('.month-picker').count(), 0, 'o popover fecha');

  const faixa = await page.locator('#trx-range').textContent();
  assert.match(faixa, /02\/06 a 04\/06/, `a faixa declara o recorte: ${faixa}`);

  const depois = await page.locator('.txn-row').count();
  assert.ok(depois < antes, `a lista encolheu: ${antes} → ${depois}`);
  const datas = await page.evaluate(() =>
    [...document.querySelectorAll('.trx-day-lbl')].map(el => el.textContent));
  for (const dia of datas) {
    assert.match(dia, /0[234]\/06/, `dia fora do recorte na lista: ${dia}`);
  }

  // O recorte vira URL: sobrevive ao refresh e pode ser compartilhado, como o
  // link do e-mail.
  assert.equal(await page.evaluate(() => location.search), '?de=2026-06-02&ate=2026-06-04');
});

test('TRANSAÇÕES: intervalo invertido não aplica e diz por quê', async t => {
  const page = await openPage(t, '/transacoes', '#trx-content');
  await abrirPicker(page);
  await aplicarIntervalo(page, '2026-06-10', '2026-06-02');

  assert.equal(await page.locator('.month-picker').count(), 1, 'o popover fica aberto para corrigir');
  const erro = await page.locator('#mp-range-err').textContent();
  assert.match(erro, /final vem antes/, `mensagem de recusa: ${erro}`);
  assert.equal(await page.locator('#trx-range').isHidden(), true, 'nada foi recortado');
  assert.equal(await page.evaluate(() => location.search), '', 'a URL não muda numa recusa');
});

test('TRANSAÇÕES: janela maior que 92 dias é recusada com o motivo certo', async t => {
  const page = await openPage(t, '/transacoes', '#trx-content');
  await abrirPicker(page);
  await aplicarIntervalo(page, '2026-01-01', '2026-06-10');

  const erro = await page.locator('#mp-range-err').textContent();
  assert.match(erro, /92 dias/, `mensagem de recusa: ${erro}`);
});

test('TRANSAÇÕES: Limpar no seletor devolve o mês inteiro', async t => {
  const page = await openPage(t, '/transacoes', '#trx-content');
  const antes = await page.locator('.txn-row').count();

  await abrirPicker(page);
  await aplicarIntervalo(page, '2026-06-02', '2026-06-04');
  await page.waitForSelector('#trx-range:not([hidden])', { timeout: 5000 });

  // Reabrir traz os campos preenchidos com o recorte vigente — e o Limpar, que
  // só existe quando há o que limpar.
  await abrirPicker(page);
  assert.equal(await page.locator('#mp-range-de').inputValue(), '2026-06-02');
  assert.equal(await page.locator('#mp-range-ate').inputValue(), '2026-06-04');
  await page.locator('.mp-range-clear').click();

  await page.waitForFunction(count => document.querySelectorAll('.txn-row').length === count, antes,
    { timeout: 5000 });
  assert.equal(await page.locator('#trx-range').isHidden(), true, 'a faixa some');
  assert.equal(await page.evaluate(() => location.search), '', 'a URL volta limpa');
});

test('TRANSAÇÕES: escolher um mês na grade descarta o intervalo — um dono por vez', async t => {
  const page = await openPage(t, '/transacoes', '#trx-content');
  await abrirPicker(page);
  await aplicarIntervalo(page, '2026-06-02', '2026-06-04');
  await page.waitForSelector('#trx-range:not([hidden])', { timeout: 5000 });

  await abrirPicker(page);
  await page.locator('.mp-cell[data-month="2026-05"]').click();
  await page.waitForFunction(() => {
    const strip = document.getElementById('trx-range');
    return strip && strip.hidden;
  }, undefined, { timeout: 5000 });
  assert.equal(await page.evaluate(() => location.search), '', 'o recorte sai também da URL');
});

test('o rodapé de intervalo é OPT-IN: as outras páginas não o ganham', async t => {
  // Guardião do escopo: `opts.range` só vem de Transações. Sem ele o seletor é
  // o de sempre — Plano, Relatórios, Dashboard, Contas e Projeção são páginas de
  // mês inteiro, e um intervalo de dias ali não teria o que filtrar.
  for (const [route, ready] of [['/plano', '#pl-content'], ['/relatorios', '#rel-content']]) {
    const page = await openPage(t, route, ready);
    await abrirPicker(page);
    assert.equal(await page.locator('.mp-range').count(), 0, `${route} ganhou rodapé de intervalo`);
    assert.equal(await page.locator('.mp-grid').count(), 1, `${route} perdeu a grade de meses`);
    const rotulo = await page.locator('.month-picker').getAttribute('aria-label');
    assert.equal(rotulo, 'Selecionar mês', `${route}: o rótulo do diálogo mudou`);
  }
});

test('o campo de data não vaza para fora do popover no telefone (WebKit)', async t => {
  // Medido num iPhone real (16/09/2026): os dois campos passavam da borda
  // direita do popover. `input[type=date]` tem largura intrínseca grande no
  // WebKit, e item de grid não encolhe abaixo do conteúdo sem `min-width: 0` —
  // `width: 100%` não basta. O guardião de viewport não pegava: ele mede a
  // CAIXA do popover, e quem sangrava era o conteúdo dela.
  // **Em WebKit**, o motor do iPhone: o Chromium desenha o campo de data com uma
  // largura intrínseca menor e NÃO reproduz o vazamento — foi por isso que a
  // primeira versão deste teste passou verde sobre o defeito que a foto mostrava.
  const page = await openPageWebKit(t, '/transacoes', '#trx-content', { width: 390, height: 844 });
  if (!page) return;
  await abrirPicker(page);
  // Preenche: no iPhone o campo vazio é estreito, e quem estoura é o texto por
  // extenso ("15 de set. de 2026").
  await page.locator('#mp-range-de').fill('2026-06-09');
  await page.locator('#mp-range-ate').fill('2026-06-15');

  const vazamentos = await page.evaluate(() => {
    const popover = document.querySelector('.month-picker');
    if (!popover) return ['popover não montou'];
    const caixa = popover.getBoundingClientRect();
    return [...document.querySelectorAll('.mp-range-input, .mp-range-actions')].flatMap(el => {
      const r = el.getBoundingClientRect();
      const folga = 2; // arredondamento de subpixel
      if (r.right > caixa.right + folga || r.left < caixa.left - folga) {
        return [`${el.className}: ${Math.round(r.left)}–${Math.round(r.right)} fora de ${Math.round(caixa.left)}–${Math.round(caixa.right)}`];
      }
      return [];
    });
  });

  assert.deepEqual(vazamentos, [], 'conteúdo do rodapé sangrando para fora do popover:\n' + vazamentos.join('\n'));

  // O WebKit headless no Linux NÃO desenha o controle nativo de data do iOS: o
  // campo aparece com o ISO cru e a geometria acima não reproduz a do aparelho.
  // Então o que guarda de verdade é a PROPRIEDADE que faz o campo caber seja
  // qual for a largura intrínseca do controle — item de grid não encolhe abaixo
  // do próprio conteúdo sem `min-width: 0`, e `width: 100%` não substitui isso.
  const encolhe = await page.evaluate(() => {
    const input = document.querySelector('.mp-range-input');
    const css = getComputedStyle(input);
    const pai = getComputedStyle(document.querySelector('.mp-range'));
    return {
      minWidth: css.minWidth, maxWidth: css.maxWidth, box: css.boxSizing,
      appearance: css.appearance || css.webkitAppearance, paiOverflow: pai.overflow,
    };
  });
  assert.equal(encolhe.minWidth, '0px', 'sem min-width:0 o campo de data vaza no iPhone');
  assert.equal(encolhe.box, 'border-box', 'com content-box o padding soma por fora e estoura o track');
  assert.equal(encolhe.appearance, 'none',
    'com o estilo nativo ligado, o campo de data do iOS ignora width:100% e vaza');
  assert.equal(encolhe.paiOverflow, 'hidden',
    'o pai precisa conter: é a garantia de que nada sangra para fora do card');
});
