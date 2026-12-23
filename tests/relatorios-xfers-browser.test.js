'use strict';
require('./_setup');

/**
 * Detalhe "Ver composição por mês" do card Transferências (Relatórios) no CSS
 * de verdade, com o detalhe ABERTO.
 *
 * Categoria com os dois sentidos no mês ganha uma linha secundária com as duas
 * partes assinadas (empréstimo recebido que quitou outro no mesmo mês). São dois
 * valores de cinco dígitos a mais por categoria: no telefone a linha precisa
 * quebrar entre as partes, nunca dentro de um valor, e nada pode passar da
 * borda do card. O markup vem de `renderXfers` REAL, não de uma cópia.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness.js');
const { loadRelatorios } = require('./_relatorios-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

const flow = (credit, debit) => ({ credit, debit });
const XFERS = [
  { month: '2026-06', label: 'Jun/26', byCategory: {
    '🐷 Reserva': flow(10511, 16000), '📈 Investimentos': flow(51011, 84000),
    '🔁 Empréstimos': flow(1253300, 124288) } },
  { month: '2026-07', label: 'Jul/26', byCategory: {
    '⚠️ Transferência': flow(300290, 290), '🐷 Reserva': flow(13852, 54646),
    '📈 Investimentos': flow(0, 28000), '🔁 Empréstimos': flow(6449065, 4154589) } },
  { month: '2026-08', label: 'Ago/26', byCategory: { '📈 Investimentos': flow(0, 0) } },
];

function cardHtml() {
  const { api } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host, hosts: { xfers: host } });
  api.renderXfers(XFERS);
  return host.innerHTML;
}

async function montar(page, { sidebar, html }) {
  // Sem o meta, o WebKit com `isMobile` desenha a página a 980px e o teste do
  // telefone mediria um desktop.
  await page.setContent(`<html><head>
    <meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
    <div style="display:flex">
      <aside style="width:${sidebar}px;flex:none"></aside>
      <main class="db-main"><div class="db-scroll"><div class="db-inner">
        <div class="rel-charts-grid">
          <div>${html}</div>
          <div><div class="card chart-card"></div></div>
        </div>
      </div></div></main>
    </div></body></html>`);
  await addAppCss(page);
  await page.$eval('.glist-more', el => { /** @type {HTMLDetailsElement} */ (el).open = true; });
}

/** Toda parte e todo valor ficam dentro do card, e nenhum valor quebra em duas linhas. */
async function medirPartes(page) {
  return page.evaluate(() => {
    const card = document.querySelector('.chart-card').getBoundingClientRect();
    const valores = [...document.querySelectorAll('.transf-detail-parts .prv, .transf-detail-cat b')];
    return {
      partes: document.querySelectorAll('.transf-detail-parts').length,
      // A linha secundária começa abaixo do líquido, nunca ao lado dele.
      aoLado: [...document.querySelectorAll('.transf-detail-parts')]
        .filter(el => el.getBoundingClientRect().top
          < el.parentElement.querySelector('b').getBoundingClientRect().bottom - 1)
        .map(el => el.textContent),
      largura: document.documentElement.clientWidth,
      fora: valores.filter(el => el.getBoundingClientRect().right > card.right + 0.5)
        .map(el => el.textContent),
      quebrados: valores.filter(el => el.getClientRects().length > 1).map(el => el.textContent),
    };
  });
}

async function verificar(page, label) {
  await assertNoOverflow(page, { label });
  const m = await medirPartes(page);
  assert.equal(m.partes, 6, `${label}: seis categorias com os dois sentidos`);
  assert.deepEqual(m.aoLado, [], `${label}: partes na mesma linha do líquido`);
  assert.deepEqual(m.fora, [], `${label}: valor além da borda do card`);
  assert.deepEqual(m.quebrados, [], `${label}: valor quebrado em duas linhas`);
}

test('RELATÓRIOS · Transferências: as partes cabem no card do iPhone (WebKit)', async t => {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true,
  });
  await montar(page, { sidebar: 0, html: cardHtml() });
  assert.equal(await page.evaluate(() => document.documentElement.clientWidth), IPHONE_VIEWPORT.width);
  await verificar(page, 'Transferências @390px WebKit');
  await page.close();
});

test('RELATÓRIOS · Transferências: as partes cabem no card no desktop', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const html = cardHtml();
  // 1024 com a sidebar aberta é onde o card fica mais estreito no desktop.
  for (const [viewport, sidebar] of [[1024, 220], [1920, 220]]) {
    const page = await browser.newPage({ viewport: { width: viewport, height: 1080 } });
    await montar(page, { sidebar, html });
    await verificar(page, `Transferências @${viewport}px/sidebar ${sidebar}`);
    await page.close();
  }
});
