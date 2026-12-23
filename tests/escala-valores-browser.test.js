'use strict';
// Escala única de tamanho para valores monetários (R$): nível 1 = cabeçalho da página, nível 2 = valor
// principal de card/KPI, nível 3 = faixa de resumo e subtotal de card. Nenhum valor de card passa do
// cabeçalho em nenhuma largura. Servidor e dados fictícios da galeria de capturas.
require('./_setup');

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

const TOL = 0.5;
// [desktop, mobile] em px por nível
const NIVEL = { 1: [28, 22], 2: [22, 18], 3: [18, 15] };
const px = (nivel, width) => NIVEL[nivel][width <= 480 ? 1 : 0];

/** Um servidor e um navegador para o arquivo todo. @type {Promise<{port: number, browser: any}>|null} */
let ambiente = null;
/** @type {() => Promise<void>} */
let fechar = async () => {};
after(() => fechar());
const ambienteComum = () => ambiente ||= (async () => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch(chromiumLaunchOptions());
  fechar = async () => { await browser.close(); server.close(); };
  return { port: /** @type {any} */ (server.address()).port, browser };
})();

/** @param {any} _t @param {string} route @param {number} width @param {string} [espera] */
async function abrir(_t, route, width, espera = '.phead-val') {
  const { port, browser } = await ambienteComum();
  // Larguras de telefone usam emulação móvel (barra sobreposta): é o contêiner
  // real do aparelho — a 390px, 362px de conteúdo, o limite do nível 3.
  const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: 'America/Sao_Paulo',
    ...(width <= 480 ? { hasTouch: true, isMobile: true } : {}) });
  await page.goto(`http://127.0.0.1:${port}${route}`);
  await page.locator(espera).first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(1200);
  return page;
}

/** Abre as seções recolhidas (telefone) para medir o que está dentro delas. @param {any} page */
async function abrirSecoes(page) {
  const fechado = page.locator('button.acct-sec-hd[aria-expanded="false"]');
  for (let n = await fechado.count(); n > 0; n = await fechado.count()) await fechado.first().click();
}

/** Tamanho calculado do primeiro elemento visível do seletor. @param {any} page @param {string} sel */
const tamanho = (page, sel) => page.evaluate(s => {
  const el = [...document.querySelectorAll(s)].find(e => /** @type {HTMLElement} */ (e).offsetParent);
  return el ? parseFloat(getComputedStyle(el).fontSize) : null;
}, sel);

/** Telefone: o Fluxo é uma aba do card integrado; mostra-o para medir os saldos. @param {any} page */
async function mostrarFluxo(page) {
  const aba = page.locator('#dash-hub-tabs [data-hub-view="flow"]');
  if (await aba.isVisible()) await aba.click();
}

/** Nenhum valor visível fora do cabeçalho supera `.phead-val`. @param {any} page */
async function semValorMaiorQueCabecalho(page) {
  const r = await page.evaluate(() => {
    const vis = e => /** @type {HTMLElement} */ (e).offsetParent !== null;
    const h = document.querySelector('.phead-val');
    const head = h ? parseFloat(getComputedStyle(h).fontSize) : innerWidth <= 480 ? 22 : 28; // Mercado não tem cabeçalho com valor
    const acima = [];
    for (const e of document.querySelectorAll('.prv, .destino-donut-center b, .tl-balance b, .dash-safety-value, .dash-safety-amount, .dash-sum-val')) {
      if (!vis(e) || e.closest('.phead-val')) continue;
      const fs = parseFloat(getComputedStyle(e).fontSize);
      if (fs > head + 0.01) acima.push(`${e.className} ${fs}px "${(e.textContent || '').trim().slice(0, 20)}"`);
    }
    return { head, acima };
  });
  assert.deepEqual(r.acima, [], `valor de card maior que o cabeçalho (${r.head}px)`);
}

for (const width of [1440, 390]) {
  test(`ESCALA @${width}: Dashboard segue os níveis 1-3 e nada passa do cabeçalho`, async t => {
    const page = await abrir(t, '/dashboard', width);
    const esperado = [
      ['.phead-val', 1],
      ['.destino-donut-center b', 2],
      ['.tl-balance b', 2],
      [width > 480 ? '.dash-safety-value' : '.dash-sum-val', 3],
      [width > 480 ? '.dash-safety-amount' : '.dash-sum-val', 3],
      ['.dash-summary .destino-hd-val', 3],
    ];
    // Telefone: Despesas e Fluxo são abas; mede a rosca primeiro e os saldos depois.
    await semValorMaiorQueCabecalho(page);
    let noFluxo = false;
    for (const [sel, nivel] of esperado) {
      if (sel === '.tl-balance b' && !noFluxo) { await mostrarFluxo(page); noFluxo = true; }
      const fs = await tamanho(page, String(sel));
      assert.ok(fs !== null, `${sel} visível`);
      assert.ok(Math.abs(/** @type {number} */ (fs) - px(/** @type {1|2|3} */ (nivel), width)) <= TOL,
        `${sel}: ${fs}px, esperado ${px(/** @type {1|2|3} */ (nivel), width)}px`);
    }
    // o par do Fluxo (realizado/projetado) tem o mesmo peso e os dois valores o mesmo tamanho
    const pesos = await page.$$eval('.tl-balance b', els => els.map(e => getComputedStyle(e).fontWeight));
    assert.deepEqual(pesos, ['600', '600']);
    await semValorMaiorQueCabecalho(page);
  });

  test(`ESCALA @${width}: Insights, Mercado, Holerite e Contas seguem a escala`, async t => {
    const casos = [
      ['/insights', [['.ins-lead-val', 2]]],
      ['/mercado', [['.mkt-val', 2]]],
      ['/holerite', [['.hol-wf-row--net .hol-wf-value', 2], ['.hol-savings-top b', 2],
        ['.hol-wf-row--gross .hol-wf-value', 3], ['.hol-wf-row--deductions .hol-wf-value', 3]]],
      ['/contas', []],
    ];
    for (const [route, itens] of casos) {
      const page = await abrir(t, String(route), width, route === '/mercado' ? '.mkt-val' : '.phead-val');
      await abrirSecoes(page);
      for (const [sel, nivel] of /** @type {any[]} */ (itens)) {
        const fs = await tamanho(page, sel);
        assert.ok(fs !== null, `${route}: ${sel} visível`);
        assert.ok(Math.abs(fs - px(nivel, width)) <= TOL, `${route} ${sel}: ${fs}px, esperado ${px(nivel, width)}px`);
      }
      const nivel1 = await tamanho(page, '.phead-val');
      if (route !== '/mercado') assert.ok(Math.abs(/** @type {number} */ (nivel1) - px(1, width)) <= TOL, `${route}: cabeçalho ${nivel1}px`);
      // Contas: valor principal dos cartões (dívida, FGTS, investimentos) é nível 3, os demais campos nível 4
      for (const sel of ['.acct-debt-metrics > div:first-child strong', '.acct-fgts .acct-limit-grid > div:first-child strong',
        '.acct-invest .acct-limit-grid > div:first-child strong']) {
        const fs = await tamanho(page, sel);
        if (fs !== null) assert.ok(Math.abs(fs - px(3, width)) <= TOL, `${route} ${sel}: ${fs}px`);
      }
      await semValorMaiorQueCabecalho(page);
      await page.close();
    }
  });
}

/** Troca o texto dos valores por extremos (cabeçalho −R$ 44.786,86, saldos negativos de 5 dígitos). @param {any} page */
async function extremos(page) {
  await page.evaluate(() => {
    const set = (sel, txt) => document.querySelectorAll(sel).forEach(e => { e.textContent = txt; });
    set('.phead-val', '−R$ 44.786,86');
    set('.tl-balance b', '−R$ 12.345,67');
    set('.destino-donut-center b', 'R$ 88.577,30');
    set('.dash-safety-value, .dash-safety-amount, .dash-sum-val', 'R$ 122.000,00');
    set('.dash-summary .destino-hd-val', 'R$ 11.850,00'); // cinco dígitos, o caso do Resumo em três colunas
    set('.hol-wf-value', '−R$ 14.786,86'); // folha de 5 dígitos; o 6º dígito só vale para o cabeçalho
    set('.hol-savings-top b', 'R$ 11.220,00');
  });
}

/** Sem quebra de linha, corte nem overflow nos elementos da escala. @param {any} page @param {string[]} sels */
async function semQuebraNemCorte(page, sels) {
  const r = await page.evaluate(seletores => {
    const falhas = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) falhas.push(`overflow horizontal da página ${doc.scrollWidth}>${doc.clientWidth}`);
    for (const sel of seletores) {
      for (const e of document.querySelectorAll(sel)) {
        const h = /** @type {HTMLElement} */ (e);
        if (!h.offsetParent) continue;
        const cs = getComputedStyle(h);
        const linha = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
        const box = h.getBoundingClientRect();
        if (box.height > linha * 1.5) falhas.push(`${sel} quebrou em ${Math.round(box.height / linha)} linhas`);
        if (h.scrollWidth > h.clientWidth + 1) falhas.push(`${sel} cortado (${h.scrollWidth}>${h.clientWidth})`);
        const pai = h.closest('.card, .phead');
        if (pai) {
          const c = pai.getBoundingClientRect();
          if (box.right > c.right + 0.5 || box.left < c.left - 0.5) falhas.push(`${sel} vaza do cartão`);
        }
      }
    }
    return falhas;
  }, sels);
  assert.deepEqual(r, []);
}

for (const width of [360, 390, 1440]) {
  test(`ESCALA @${width}: Dashboard com valores extremos não quebra nem vaza, e o par do Fluxo cabe numa linha`, async t => {
    const page = await abrir(t, '/dashboard', width);
    await mostrarFluxo(page);
    await extremos(page);
    await semQuebraNemCorte(page, ['.phead-val', '.tl-balance b', '.destino-donut-center b',
      '.dash-safety-value', '.dash-safety-amount', '.dash-sum-val', '.dash-summary .destino-hd-val']);
    const tops = await page.$$eval('.tl-balance b', els => els.map(e => Math.round(e.getBoundingClientRect().top)));
    assert.equal(tops.length, 2);
    assert.equal(tops[0], tops[1], 'realizado e projetado na mesma linha');
    const [a, b] = await page.$$eval('.tl-balance b', els => els.map(e => e.getBoundingClientRect()));
    assert.ok(a.right <= b.left, 'os dois valores não se sobrepõem');
  });
}

// A 320px de telefone o contêiner do Resumo fica abaixo de 300px: Receita e
// Despesa na primeira linha, Resultado na segunda, os três em 13px e sem corte.
test('ESCALA @320: Resumo com cinco dígitos empilha em duas linhas e não corta', async t => {
  const page = await abrir(t, '/dashboard', 320);
  await extremos(page);
  await semQuebraNemCorte(page, ['.dash-summary .destino-hd-val']);
  const resumo = await page.$$eval('.dash-summary .destino-hd-cell', cells => cells.map(c => ({
    top: Math.round(c.getBoundingClientRect().top),
    font: getComputedStyle(/** @type {Element} */ (c.querySelector('.destino-hd-val'))).fontSize,
  })));
  assert.equal(resumo[0].top, resumo[1].top, 'Receita e Despesa na primeira linha');
  assert.ok(resumo[2].top > resumo[0].top, 'Resultado na segunda linha');
  assert.deepEqual(resumo.map(r => r.font), ['13px', '13px', '13px']);
});

for (const width of [360, 390, 1440]) {
  test(`ESCALA @${width}: Holerite com valores extremos não quebra nem vaza`, async t => {
    const page = await abrir(t, '/holerite', width);
    await extremos(page);
    await semQuebraNemCorte(page, ['.phead-val', '.hol-wf-row--net .hol-wf-value',
      '.hol-wf-row--gross .hol-wf-value', '.hol-wf-row--deductions .hol-wf-value', '.hol-savings-top b']);
  });
}

for (const width of [390, 1440]) {
  test(`ESCALA @${width}: Insights, Mercado e Contas com valores extremos não quebram nem vazam`, async t => {
    for (const [route, sels, set] of [
      ['/insights', ['.phead-val', '.ins-lead-val.prv'], ['.phead-val', '.ins-lead-val.prv']],
      ['/mercado', ['.mkt-val.prv'], ['.mkt-val.prv']],
      ['/contas', ['.phead-val', '.acct-invest .acct-limit-grid > div:first-child strong'], ['.phead-val']],
    ]) {
      const page = await abrir(t, String(route), width, route === '/mercado' ? '.mkt-val' : '.phead-val');
      await abrirSecoes(page);
      await page.evaluate(alvos => {
        for (const s of alvos) document.querySelectorAll(s).forEach(e => { e.textContent = s === '.phead-val' ? '−R$ 44.786,86' : 'R$ 122.000,00'; });
      }, set);
      await semQuebraNemCorte(page, /** @type {string[]} */ (sels));
      await page.close();
    }
  });
}
