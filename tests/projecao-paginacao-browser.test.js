'use strict';
require('./_setup');

// Paginação do quadro "Saldo nos próximos 60 dias" (PROJEÇÃO).
//
// Antes, até 60 dias de eventos eram renderizados de uma vez. A paginação é de
// exibição: os dados já estão em memória, então o teste cobra o que o usuário vê
// — quantas linhas, em que ordem, e o cabeçalho do dia — e não um novo payload.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { renderForecast } = require('./_forecast-harness.js');

const PAGE_SIZE = 15;

/** Estado do quadro: linhas visíveis, status e cabeçalhos de dia visíveis. */
const estado = page => page.evaluate(() => {
  const tabela = document.querySelector('#fc-prj-table');
  const card = document.querySelector('#fc-projecao');
  const linhas = [...tabela.querySelectorAll('.dtable-row[data-prj-index]')];
  const visiveis = linhas.filter(linha => !linha.hasAttribute('hidden'));
  const dias = [...tabela.querySelectorAll('.fc-prj-day')].filter(dia => !dia.hasAttribute('hidden'));
  return {
    total: linhas.length,
    visiveis: visiveis.map(linha => Number(linha.getAttribute('data-prj-index'))),
    status: card.querySelector('.ins-page-status')?.textContent.trim() || null,
    anterior: card.querySelector('[data-prj-go="-1"]')?.hasAttribute('disabled'),
    proxima: card.querySelector('[data-prj-go="1"]')?.hasAttribute('disabled'),
    temControles: Boolean(card.querySelector('.ins-pagination')),
    dias: dias.map(dia => dia.textContent.trim()),
    primeiroDiaVisivel: visiveis[0]?.getAttribute('data-prj-day') || null,
    primeiroEhInicioDeDia: visiveis[0]?.getAttribute('data-prj-day-start') === '1',
    diaAntesDoPrimeiro: (() => {
      const anterior = visiveis[0]?.previousElementSibling;
      return anterior && anterior.classList.contains('fc-prj-day') && !anterior.hasAttribute('hidden')
        ? anterior.textContent.trim() : null;
    })(),
    cabecalhoFantasma: Boolean(tabela.querySelector('.fc-prj-day[data-prj-ghost]')),
  };
});

test('PROJEÇÃO: paginação dos 60 dias avança, volta e reimprime o dia cortado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  // 27 linhas = 2 páginas; 2 eventos por dia ⇒ a 2ª página abre no MEIO do dia 8.
  await renderForecast(page, { projecaoRows: 27 });

  const inicial = await estado(page);
  assert.equal(inicial.total, 27);
  assert.equal(inicial.temControles, true, '27 linhas não cabem numa página');
  assert.deepEqual(inicial.visiveis, Array.from({ length: PAGE_SIZE }, (_, i) => i));
  assert.equal(inicial.status, '1–15 de 27');
  assert.equal(inicial.anterior, true, 'na 1ª página Anterior começa desabilitado');
  assert.equal(inicial.proxima, false);

  const controles = await page.evaluate(() => {
    const card = document.querySelector('#fc-projecao');
    const grupo = card.querySelector('.ins-pagination');
    const status = card.querySelector('.ins-page-status');
    return {
      role: grupo.getAttribute('role'),
      label: grupo.getAttribute('aria-label'),
      controls: [...grupo.querySelectorAll('button')].map(botao => botao.getAttribute('aria-controls')),
      statusRole: status.getAttribute('role'),
      statusLive: status.getAttribute('aria-live'),
    };
  });
  assert.equal(controles.role, 'group');
  assert.ok(controles.label, 'o grupo precisa de nome acessível');
  assert.deepEqual(controles.controls, ['fc-prj-table', 'fc-prj-table']);
  assert.equal(controles.statusRole, 'status');
  assert.equal(controles.statusLive, 'polite');

  await page.locator('#fc-projecao [data-prj-go="1"]').click();
  const segunda = await estado(page);
  assert.deepEqual(segunda.visiveis, Array.from({ length: 12 }, (_, i) => i + PAGE_SIZE));
  assert.equal(segunda.status, '16–27 de 27');
  assert.equal(segunda.anterior, false);
  assert.equal(segunda.proxima, true, 'na última página Próxima fica desabilitada');
  assert.equal(segunda.primeiroEhInicioDeDia, false, 'o corte de 15 cai no meio do dia 8');
  assert.equal(segunda.cabecalhoFantasma, true);
  assert.equal(segunda.primeiroDiaVisivel, segunda.diaAntesDoPrimeiro,
    'a página que abre no meio de um dia reimprime o cabeçalho dele');
  // Um cabeçalho por dia visível, sem repetir o dia entre páginas.
  assert.deepEqual(segunda.dias, [...new Set(segunda.dias)]);
  assert.equal(segunda.dias.length, 7, 'dias 8 a 14 na 2ª página');

  await page.locator('#fc-projecao [data-prj-go="-1"]').click();
  const volta = await estado(page);
  assert.deepEqual(volta.visiveis, inicial.visiveis);
  assert.equal(volta.status, '1–15 de 27');
  assert.equal(volta.primeiroEhInicioDeDia, true, 'a 1ª página começa num dia inteiro');
  assert.equal(volta.cabecalhoFantasma, false, 'sem cópia de cabeçalho sobrando');
  assert.equal(volta.dias.length, 8, 'dias 1 a 8 na 1ª página');
});

test('PROJEÇÃO: trocar a visão do quadro volta à 1ª página', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // `banco` traz a leitura por conta, que é o que cria o seletor de visão.
  await renderForecast(page, { realCss: true, projecaoRows: 27, banco: { balance: 1500000, limite: 500000 } });

  await page.locator('#fc-projecao [data-prj-go="1"]').click();
  assert.equal((await estado(page)).status, '16–27 de 27');

  await page.selectOption('#fc-cash-view', 'conta');
  const depois = await estado(page);
  assert.equal(depois.status, '1–15 de 27', 'visão nova começa na 1ª página');
  assert.deepEqual(depois.visiveis, Array.from({ length: PAGE_SIZE }, (_, i) => i));
  assert.equal(depois.anterior, true);
});

test('PROJEÇÃO: trocar a conta do quadro redesenha só a tabela de 60 dias', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await renderForecast(page, { realCss: true, projecaoRows: 27, banco: { balance: 1500000, limite: 500000 } });

  // O cenário e os quatro gráficos já estão desenhados. O contador de
  // `CenarioModel.apply` mede o recálculo do cenário; a identidade dos charts
  // prova que nenhum foi destruído e recriado.
  const antes = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__applyCalls = 0;
    const apply = w.CenarioModel.apply;
    w.CenarioModel.apply = function () {
      w.__applyCalls++;
      return apply.apply(this, arguments);
    };
    w.__chartsAntes = ['fc-canvas-acum', 'fc-canvas-rd', 'fc-canvas-b4', 'fc-canvas-nw']
      .map(id => w.Chart.getChart(id));
    return {
      grade: document.querySelector('#fc-grade').innerHTML,
      quadro: document.querySelector('#fc-projecao').innerHTML,
      view: /** @type {HTMLSelectElement} */ (document.querySelector('#fc-cash-view')).value,
    };
  });
  assert.equal(antes.view, 'bancos');

  await page.selectOption('#fc-cash-view', 'conta');

  const depois = await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    return {
      grade: document.querySelector('#fc-grade').innerHTML,
      quadro: document.querySelector('#fc-projecao').innerHTML,
      view: /** @type {HTMLSelectElement} */ (document.querySelector('#fc-cash-view')).value,
      applyCalls: w.__applyCalls,
      chartsMesmos: ['fc-canvas-acum', 'fc-canvas-rd', 'fc-canvas-b4', 'fc-canvas-nw']
        .every((id, i) => w.Chart.getChart(id) === w.__chartsAntes[i]),
    };
  });

  assert.equal(depois.view, 'conta');
  assert.notEqual(depois.quadro, antes.quadro, 'o quadro afetado é redesenhado');
  assert.equal(depois.applyCalls, 0, 'o cenário calculado é reutilizado');
  assert.equal(depois.chartsMesmos, true, 'os quatro gráficos continuam os mesmos');
  assert.equal(depois.grade, antes.grade, 'a grade não é reconstruída');
});

test('PROJEÇÃO: total que cabe numa página não mostra controles', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await renderForecast(page, { projecaoRows: 9 });

  const curto = await estado(page);
  assert.equal(curto.total, 9);
  assert.equal(curto.visiveis.length, 9);
  assert.equal(curto.temControles, false);
  assert.equal(curto.status, null, 'sem controles, sem linha de status');
});

test('PROJEÇÃO: controles cabem a 320 e 390px sem rolar de lado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of [320, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await renderForecast(page, { realCss: true, projecaoRows: 27 });

    const medidas = await page.evaluate(() => {
      const card = document.querySelector('#fc-projecao');
      const grupo = card.querySelector('.ins-pagination');
      const cardRect = card.getBoundingClientRect();
      const botoes = [...grupo.querySelectorAll('button')].map(botao => botao.getBoundingClientRect());
      return {
        overflow: card.scrollWidth - card.clientWidth,
        dentro: botoes.every(rect => rect.left >= cardRect.left - 1 && rect.right <= cardRect.right + 1),
        altura: botoes.map(rect => Math.round(rect.height)),
      };
    });
    assert.ok(medidas.overflow <= 1, `card vaza ${medidas.overflow}px a ${width}px`);
    assert.equal(medidas.dentro, true, `botões fora do card a ${width}px`);
    assert.ok(medidas.altura.every(altura => altura >= 44),
      `alvo de toque de 44px a ${width}px (medido: ${medidas.altura.join(', ')})`);

    // No telefone o cabeçalho do dia é a única data da linha: ele precisa
    // aparecer de verdade na página que abre no meio do dia.
    await page.locator('#fc-projecao [data-prj-go="1"]').click();
    const cabecalho = await page.evaluate(() => {
      const primeiro = [...document.querySelectorAll('#fc-prj-table .fc-prj-day')]
        .filter(dia => !dia.hasAttribute('hidden') && dia.getBoundingClientRect().height > 0)[0];
      return primeiro ? primeiro.textContent.trim() : null;
    });
    assert.ok(cabecalho, 'cabeçalho do dia visível a ' + width + 'px');
    await page.close();
  }
});
