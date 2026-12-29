'use strict';
// @ts-check
require('./_setup');

/**
 * Layout da página Insights no shell real (fake server + CSS + Chart.js).
 *
 * O defeito que este arquivo trava: o gráfico de finais de semana tinha piso de
 * 850px dentro de um scroller horizontal. No iPhone 15 (393×852) só três das nove
 * barras apareciam e a 1024px com a sidebar aberta o final de semana mais recente — o
 * selecionado e o "Em andamento" — ficava fora do card. A revisão de UI deu
 * "0 overflow" porque mediu o documento, e o transbordamento morava num
 * scroller interno. Aqui quem é medido é o card.
 *
 * Dois pagamentos: a fixture do screenshot (valores de três dígitos) e uma com
 * a magnitude de produção (quatro e cinco dígitos). Os pequenos cabem impressos
 * sobre qualquer barra e deixariam passar um gráfico estreito sem nenhum número
 * visível — a armadilha de fixture sintética registrada no CLAUDE.md.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
// Require concatenado (convenção de tests/frontend-pages-smoke.test.js): o
// caminho literal puxaria o gerador, que não é @ts-check, para o tsc.
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDebtReserveFixture } = require('../tools/screenshots/debt-reserve-fixture.js');
const { buildWeekendFixture } = require('../tools/screenshots/weekend-fixture.js');
const { buildMoneyCostFixture } = require('../tools/screenshots/money-cost-fixture.js');
const { buildOutliersFixture } = require('../tools/screenshots/outliers-fixture.js');
const { buildRecurringFixture } = require('../tools/screenshots/recurring-fixture.js');
const { chromiumLaunchOptions, assertNoOverflow, assertNoDesktopSqueeze } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

const SAMPLE_TOTALS = [128000, 342015, 95040, 1251090, 0, 239000, 1864033, 736000, 44090];

function sampleFixture() {
  const fixture = buildWeekendFixture(new Date('2026-06-12T14:00:00'));
  fixture.weekends.forEach((weekend, index) => { weekend.total = SAMPLE_TOTALS[index]; });
  fixture.average = 581897;
  return fixture;
}

/** Roda NO BROWSER: geometria do card e do gráfico de finais de semana. */
const _MEASURE = () => {
  const card = /** @type {HTMLElement} */ (document.querySelector('#ins-finais-semana .card'));
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('weekend-canvas'));
  const chart = /** @type {any} */ (window).Chart.getChart(canvas);
  const cardBox = card.getBoundingClientRect();
  const canvasBox = canvas.getBoundingClientRect();
  const scrollers = [...card.querySelectorAll('*')]
    .filter(el => el.scrollWidth > el.clientWidth + 1
      && ['auto', 'scroll'].includes(getComputedStyle(el).overflowX))
    .map(el => el.className);
  const x = chart.scales.x;
  const ctx = canvas.getContext('2d');
  ctx.font = `${x.options.ticks.font.size}px ${x.options.ticks.font.family}`;
  const ticks = x.ticks.map((_tick, index) => {
    const raw = x.options.ticks.callback.call(x, index, index);
    const lines = Array.isArray(raw) ? raw : [raw];
    const width = Math.max(...lines.map(line => ctx.measureText(line).width));
    const center = x.getPixelForTick(index);
    return { text: lines.join(' '), left: center - width / 2, right: center + width / 2 };
  });
  return {
    cardRight: cardBox.right, canvasRight: canvasBox.right, canvasLeft: canvasBox.left,
    cardLeft: cardBox.left, scrollers,
    area: { left: chart.chartArea.left, right: chart.chartArea.right },
    bars: chart.getDatasetMeta(0).data.map(bar => bar.x),
    labels: chart.$periodLabels || [],
    ticks,
    yTicks: chart.scales.y.options.ticks.display,
  };
};

/** @param {{left: number, right: number, text: string}[]} boxes */
function overlaps(boxes) {
  const sorted = [...boxes].sort((a, b) => a.left - b.left);
  return sorted.slice(1)
    .filter((box, index) => box.left < sorted[index].right)
    .map((box, index) => `« ${sorted[index].text} » × « ${box.text} »`);
}

/** @param {any} m @param {string} where */
function assertChartFits(m, where) {
  assert.ok(m.canvasRight <= m.cardRight + 1 && m.canvasLeft >= m.cardLeft - 1,
    `${where}: canvas sai do card (${m.canvasLeft}–${m.canvasRight} × ${m.cardLeft}–${m.cardRight})`);
  assert.deepEqual(m.scrollers, [], `${where}: o card não pode ter scroller horizontal`);
  assert.equal(m.bars.length, 9, `${where}: nove finais de semana`);
  for (const bar of m.bars) {
    assert.ok(bar >= m.area.left && bar <= m.area.right, `${where}: barra em ${bar} fora da área`);
  }
  assert.deepEqual(overlaps(m.labels), [], `${where}: rótulos de valor sobrepostos`);
  assert.deepEqual(overlaps(m.ticks), [], `${where}: rótulos do eixo x sobrepostos`);
  assert.ok(m.labels.length === 0 || m.labels.length === m.bars.length,
    `${where}: rótulos são todos ou nenhum (${m.labels.length} de ${m.bars.length})`);
  assert.ok(new Set(m.labels.map(label => label.text.startsWith('R$'))).size <= 1,
    `${where}: um formato só por gráfico — ${m.labels.map(label => label.text).join(', ')}`);
  assert.ok(m.yTicks || m.labels.length === m.bars.length,
    `${where}: sem eixo y, todo valor precisa estar impresso sobre a barra`);
  // A fixture só tem reais redondos: o formato cheio sai sem ",00".
  assert.deepEqual(m.labels.filter(label => label.text.endsWith(',00')).map(label => label.text), [],
    `${where}: centavos zerados no rótulo de valor`);
}

async function withServer(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  return { browser, base: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}` };
}

/** @param {import('playwright').Browser} browser @param {string} base
 * @param {{width: number, height: number}} viewport @param {any} [payload] */
async function openInsights(browser, base, viewport, payload) {
  const page = await browser.newPage({ viewport });
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (payload) {
    await page.route('**/api/insights/finais-de-semana', route =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) }));
  }
  await page.goto(`${base}/insights`, { waitUntil: 'domcontentloaded' });
  await page.locator('#weekend-canvas').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(() => {
    const canvas = document.getElementById('weekend-canvas');
    const chart = canvas && /** @type {any} */ (window).Chart?.getChart(canvas);
    return !!chart?.$periodLabels;
  });
  return { page, errors };
}

// Resoluções de referência: iPhone 14 (390×844) e 1920×1080. 1024 fica no meio
// como a largura em que a sidebar aberta muda a decisão de layout.
const VIEWPORTS = [
  IPHONE_VIEWPORT,
  { width: 1024, height: 768 },
  { width: 1920, height: 1080 },
];

test('finais de semana cabem no card em toda largura, sem scroller', async t => {
  const { browser, base } = await withServer(t);
  for (const [name, payload] of [['fixture', undefined], ['magnitude de fixture sintético', sampleFixture()]]) {
    for (const viewport of VIEWPORTS) {
      const { page, errors } = await openInsights(browser, base, viewport, payload);
      assertChartFits(await page.evaluate(_MEASURE), `${name} ${viewport.width}px`);
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
});

test('valores grandes no telefone devolvem o eixo y em vez de sumir com os números', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[0], sampleFixture());
  const m = await page.evaluate(_MEASURE);
  assert.equal(m.yTicks, true, 'rótulo curto de 4–5 dígitos não cabe em ~32px; o eixo tem que voltar');
  await page.close();
});

test('cabeçalho sem mês: título no slot esquerdo e manchete na borda direita', async t => {
  const { browser, base } = await withServer(t);
  for (const viewport of VIEWPORTS) {
    const { page, errors } = await openInsights(browser, base, viewport);
    const m = await page.evaluate(() => {
      const head = document.querySelector('#ins-head');
      if (!head) return null;
      const titleEl = head.querySelector('.phead-month');
      const valEl = head.querySelector('.phead-val');
      if (!titleEl || !valEl) return null;
      const h = head.getBoundingClientRect();
      const title = titleEl.getBoundingClientRect();
      const val = valEl.getBoundingClientRect();
      return { headLeft: h.left, headRight: h.right, titleLeft: title.left, valRight: val.right };
    });
    assert.ok(m, `${viewport.width}px: cabeçalho ausente`);
    assert.ok(m.titleLeft <= m.headLeft + 1, `${viewport.width}px: título fora da borda esquerda`);
    assert.ok(m.valRight >= m.headRight - 1,
      `${viewport.width}px: manchete não encosta na borda direita`);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('manchete da média carrega o tooltip do recorte de gasto livre', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[0]);
  const tip = (await page.locator('#ins-head .phead-val').getAttribute('data-tooltip') || '').replace(/\u00a0/g, ' ');
  assert.match(tip, /Média dos finais de semana completos/);
  assert.match(tip, /Transferências e abatimentos ficam fora/);
  assert.equal(await page.locator('#ins-head .phead-val').getAttribute('tabindex'), '0');
  await page.close();
});

test('redimensionar troca a densidade sem recriar o gráfico', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[2]);
  const wide = await page.evaluate(_MEASURE);
  assert.equal(wide.ticks[0].text, '17–19/04', 'largo: intervalo com mês');
  await page.setViewportSize(VIEWPORTS[0]);
  await page.waitForFunction(() => {
    const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('weekend-canvas'));
    return chart && chart.width < 400;
  });
  const narrow = await page.evaluate(_MEASURE);
  assertChartFits(narrow, 'após resize 1920→390');
  assert.equal(narrow.ticks[0].text, '17 abr', 'estreito: dia da sexta e mês');
  assert.equal(narrow.ticks[1].text, '24', 'estreito: mês só quando muda');
  assert.equal(narrow.yTicks, false, 'fixture de três dígitos cabe sobre as barras');
  await page.close();
});

/**
 * Roda NO BROWSER: o par gráfico × detalhamento do card de finais de semana.
 *
 * O defeito que este recorte trava: o card empilhava 310px de gráfico sobre ~290px
 * de detalhamento e ocupava 759px — mais de duas telas de iPhone somadas com a
 * manchete. A partir de 900px de CONTAINER (não de viewport: a sidebar colapsa de
 * 220px para 52px) as duas metades dividem a faixa, e os disclosures ficam num
 * rodapé de largura inteira embaixo das duas.
 */
const _MEASURE_SPLIT = () => {
  /** @param {string} selector */
  const box = selector => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right),
      width: Math.round(r.width), height: Math.round(r.height) };
  };
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('weekend-canvas'));
  const cats = /** @type {HTMLDetailsElement} */ (document.querySelector('#ins-finais-semana .ins-weekend-cats'));
  const discs = document.querySelector('#ins-finais-semana .ins-weekend-discs');
  const details = document.querySelector('#ins-finais-semana .ins-weekend-details');
  const detailsCss = getComputedStyle(details);
  const discsCss = discs ? getComputedStyle(discs) : null;
  return {
    card: box('#ins-finais-semana .card'),
    main: box('#ins-finais-semana .ins-weekend-main'),
    details: box('#ins-finais-semana .ins-weekend-details'),
    discs: box('#ins-finais-semana .ins-weekend-discs'),
    discBoxes: discs ? [...discs.children].map(el => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right),
        borderTop: getComputedStyle(el).borderTopWidth };
    }) : [],
    // Cascata: o `border-top` do detalhamento já foi redeclarado DEPOIS do
    // @container e o desktop ganhava um "L" (borda em cima e na esquerda) que
    // fazia do detalhamento um quadro fechado.
    detailsBorderTop: detailsCss.borderTopWidth,
    detailsBorderLeft: detailsCss.borderLeftWidth,
    detailsPaddingTop: detailsCss.paddingTop,
    discsBorderTop: discsCss ? discsCss.borderTopWidth : null,
    canvas: box('#weekend-canvas'),
    canvasHeight: getComputedStyle(canvas).height,
    catsOpen: cats ? cats.open : null,
    catsSummary: cats ? (cats.querySelector('summary') || {}).textContent : null,
  };
};

/**
 * Alturas medidas em 17/09/2026, com folga. Antes: 759px no desktop e 849px no
 * telefone. A 1024px a lateral nasce recolhida e o card passa do limiar de 900px,
 * em duas colunas. Abaixo do limiar ele empilha: a coluna do detalhe ficaria com
 * 271px e a tabela de transações (312px de largura mínima) transbordaria a caixa.
 *
 * O teto do desktop trava o defeito que a captura de fixture sintético pegou: com os dois
 * disclosures dentro da coluna da direita, o detalhamento ficava 124px mais alto
 * que o gráfico e sobrava um vazio de 750px de largura embaixo dele (461px de
 * card). Com os disclosures no rodapé de largura inteira, as colunas fecham
 * juntas e o card cai para ~403px.
 */
const LAYOUT = [
  { width: 1920, columns: 2, maxHeight: 500 },
  { width: 1440, columns: 2, maxHeight: 500 },
  { width: 1024, columns: 2, maxHeight: 500 },
  { width: IPHONE_VIEWPORT.width, columns: 1, maxHeight: 760 },
];

test('finais de semana: duas colunas quando o card comporta, empilhado quando não', async t => {
  const { browser, base } = await withServer(t);
  for (const { width, columns, maxHeight } of LAYOUT) {
    const { page, errors } = await openInsights(browser, base, { width, height: 900 });
    const m = await page.evaluate(_MEASURE_SPLIT);
    const where = `${width}px`;
    const mainBottom = m.main.top + m.main.height;
    const detailsBottom = m.details.top + m.details.height;
    if (columns === 2) {
      assert.ok(Math.abs(m.main.top - m.details.top) <= 1,
        `${where}: gráfico e detalhamento na mesma linha (${m.main.top} × ${m.details.top})`);
      assert.ok(m.details.left >= m.main.right,
        `${where}: detalhamento à direita do gráfico (${m.details.left} × ${m.main.right})`);
      assert.ok(m.main.width < m.card.width * 0.7,
        `${where}: gráfico não pode tomar o card inteiro (${m.main.width} de ${m.card.width})`);
      // As colunas fecham juntas porque os disclosures saíram de dentro do
      // detalhamento — dentro dela a diferença era de 153px nesta fixture (124px
      // em fixture sintético). O que sobra é a quebra em duas linhas do cabeçalho do detalhe,
      // cujo select é mais longo aqui ("12–14 jun · Em andamento"): uma linha é ~29px.
      assert.ok(detailsBottom - mainBottom <= 48,
        `${where}: coluna do detalhe ${detailsBottom - mainBottom}px abaixo do gráfico`);
      // Sem quadro: nem borda em cima, nem na esquerda, e o detalhe alinha com o
      // topo do gráfico. Uma régua só, contínua, acima do rodapé.
      assert.equal(m.detailsBorderTop, '0px', `${where}: detalhamento com borda de topo`);
      assert.equal(m.detailsBorderLeft, '0px', `${where}: detalhamento com régua vertical`);
      assert.equal(m.detailsPaddingTop, '0px', `${where}: detalhamento desalinhado do gráfico`);
      assert.equal(m.discsBorderTop, '1px', `${where}: rodapé sem a régua contínua`);
      for (const disc of m.discBoxes) {
        assert.equal(disc.borderTop, '0px', `${where}: régua por disclosure no rodapé de duas colunas`);
      }
    } else {
      assert.ok(m.details.top > m.main.top, `${where}: empilhado`);
      assert.ok(Math.abs(m.main.width - m.details.width) <= 1,
        `${where}: as duas faixas empilhadas com a mesma largura (${m.main.width} × ${m.details.width})`);
      // Empilhado o detalhamento precisa da régua de topo (separa do gráfico) e
      // cada disclosure da sua (o rodapé não tem régua própria aqui).
      assert.equal(m.detailsBorderTop, '1px', `${where}: detalhamento sem régua separando do gráfico`);
      assert.equal(m.discsBorderTop, '0px', `${where}: régua do rodapé em faixa empilhada`);
      assert.equal(m.discBoxes[0].borderTop, '1px', `${where}: disclosure sem régua própria`);
    }
    // Os disclosures são o rodapé do card: abaixo das duas colunas, atravessando
    // o card inteiro, e lado a lado só quando o container comporta.
    assert.equal(m.discBoxes.length, 2, `${where}: dois disclosures`);
    assert.ok(m.discs.top >= Math.max(mainBottom, detailsBottom) - 1,
      `${where}: rodapé entrando nas colunas (${m.discs.top} × ${Math.max(mainBottom, detailsBottom)})`);
    assert.ok(m.discs.width >= m.card.width - 40,
      `${where}: rodapé com a largura do card (${m.discs.width} de ${m.card.width})`);
    const [first, second] = m.discBoxes;
    if (columns === 2) {
      assert.ok(Math.abs(first.top - second.top) <= 1,
        `${where}: disclosures lado a lado (${first.top} × ${second.top})`);
      assert.ok(second.left >= first.right, `${where}: segundo disclosure à direita do primeiro`);
    } else {
      assert.ok(second.top > first.top, `${where}: disclosures empilhados`);
      assert.ok(Math.abs(first.left - second.left) <= 1, `${where}: mesma margem esquerda`);
    }
    assert.ok(m.card.height < maxHeight, `${where}: card de ${m.card.height}px`);
    assert.equal(m.canvasHeight, width === IPHONE_VIEWPORT.width ? '180px' : '200px',
      `${where}: altura default do .chart-card, sem override do card`);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('finais de semana: "Por categoria" recolhido, com a contagem no resumo', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[2]);
  const m = await page.evaluate(_MEASURE_SPLIT);
  assert.equal(m.catsOpen, false, 'fechado por padrão');
  assert.match(m.catsSummary || '', /Por categoria \(1\)/);
  const cats = page.locator('#ins-finais-semana .ins-weekend-cats');
  assert.equal(await cats.locator('.kv-row').first().isVisible(), false, 'conteúdo fora de vista quando fechado');
  await cats.locator('summary').click();
  assert.equal(await cats.evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), true);
  assert.equal(await cats.locator('.kv-row').first().isVisible(), true);
  // "Por dia" continua à vista sem toque nenhum.
  assert.equal(await page.locator('#ins-finais-semana .ins-weekend-days .kv-row').first().isVisible(), true);
  await page.close();
});

test('trocar o fim de semana mantém seletor e região aria-live montados', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[2]);
  const card = page.locator('#ins-finais-semana');
  const select = card.locator('#ins-weekend-select');
  // A região que o leitor de tela anuncia precisa sobreviver à troca: recriada
  // por innerHTML, o anúncio do novo fim de semana pode não acontecer.
  await page.evaluate(() => {
    const region = document.getElementById('ins-weekend-breakdown');
    region.dataset.probe = 'kept';
    region.setAttribute('aria-live', 'polite');
  });
  const before = await select.inputValue();
  const values = await select.locator('option').evaluateAll(options =>
    options.map(option => /** @type {HTMLOptionElement} */ (option).value));
  const target = values.find(value => value !== before);
  assert.ok(target, 'a fixture tem mais de um fim de semana');
  await select.focus();
  await select.selectOption(target);
  const state = await page.evaluate(() => ({
    probe: document.getElementById('ins-weekend-breakdown')?.dataset.probe,
    live: document.getElementById('ins-weekend-breakdown')?.getAttribute('aria-live'),
    active: document.activeElement?.id,
    label: document.querySelector('#ins-finais-semana .ins-weekend-details .sel-text')?.textContent,
    selected: /** @type {HTMLSelectElement} */ (document.getElementById('ins-weekend-select')).value,
  }));
  assert.equal(state.probe, 'kept', 'a região aria-live não pode ser recriada');
  assert.equal(state.live, 'polite', 'a região continua anunciável');
  assert.equal(state.active, 'ins-weekend-select', 'o foco permanece no seletor');
  assert.equal(state.selected, target, 'o valor do seletor acompanha a troca');
  assert.equal(state.label.trim(), (await select.locator(`option[value="${target}"]`).innerText()).trim(),
    'o rótulo compacto do seletor acompanha o valor');
  await page.close();
});

test('falha do Chart.js deixa média, seletor e tabelas do fim de semana na tela', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[2] });
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // A API responde; só o bundle do gráfico não carrega.
  await page.route('**/static/chart.umd.min.js*', route => route.abort());
  await page.goto(`${base}/insights`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('#ins-finais-semana');
  await card.locator('#ins-weekend-select').waitFor({ timeout: 5000 });
  assert.match(await page.locator('#ins-head').innerText(), /R\$/, 'a média continua na manchete');
  assert.ok(await card.locator('#ins-weekend-select option').count() > 1, 'o seletor continua utilizável');
  assert.ok(await card.locator('.ins-weekend-days .kv-row').first().isVisible(), '"Por dia" continua à vista');
  await card.locator('.ins-weekend-cats summary').click();
  assert.ok(await card.locator('.ins-weekend-cats .kv-row').first().isVisible(), 'categorias continuam disponíveis');
  await card.locator('.ins-weekend-discs details').nth(1).locator('summary').click();
  assert.ok(await card.locator('.ins-weekend-discs .dtable-row').first().isVisible(), 'transações continuam disponíveis');
  assert.equal(await page.locator('[data-weekend-retry]').count(), 0, 'o card não cai no estado de falha inteiro');
  assert.match(await card.innerText(), /Gráfico indisponível/i, 'a falha fica restrita à área do gráfico');
  assert.deepEqual(errors, []);
  await page.close();
});

// Um dos poucos testes do repo em WebKit (o motor do iPhone; T41 e o scorecard do
// Plano são os outros). A diferença de motor não quebraria teste nenhum em
// Chromium e apareceria só no aparelho. Sem o binário o teste se declara pulado em
// vez de falhar — CI sem WebKit não pode ficar vermelha.
test('finais de semana: no WebKit do iPhone o card empilha e não rola', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
  await page.goto(`${base}/insights`, { waitUntil: 'domcontentloaded' });
  await page.locator('#weekend-canvas').waitFor({ state: 'visible', timeout: 15000 });
  const m = await page.evaluate(_MEASURE_SPLIT);
  assert.ok(m.details.top > m.main.top, 'WebKit 390px: empilhado');
  assert.equal(m.canvasHeight, '180px', 'WebKit 390px: canvas de telefone');
  assert.ok(m.card.height < 760, `WebKit 390px: card de ${m.card.height}px`);
  assert.ok(m.canvas.left >= m.card.left && m.canvas.right <= m.card.right + 1,
    'WebKit 390px: canvas dentro do card');
  assert.equal(await page.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true,
  'WebKit 390px: sem rolagem horizontal da página');
  await page.close();
});

/** @param {import('playwright').Page} page */
async function openAllDetails(page) {
  await page.evaluate(() => document.querySelectorAll('#ins-content details')
    .forEach(d => { /** @type {HTMLDetailsElement} */ (d).open = true; }));
}

const GRID_CARDS = [
  { slot: '#ins-custo-dinheiro', ready: '.kv-row' },
  { slot: '#ins-recorrencias', ready: '.dtable-row' },
  { slot: '#ins-fora-do-padrao', ready: '.dtable-row' },
  { slot: '#ins-dias-sem-gasto', ready: '.kv-row' },
  { slot: '#ins-divida-reserva', ready: '.ins-dr-step' },
];

/** @param {import('playwright').Page} page */
async function waitGridCards(page) {
  for (const card of GRID_CARDS) await page.locator(`${card.slot} ${card.ready}`).first().waitFor();
}

test('cards da grade: sem transbordar no telefone nem apertar no desktop', async t => {
  const { browser, base } = await withServer(t);
  for (const viewport of VIEWPORTS) {
    const { page, errors } = await openInsights(browser, base, viewport);
    await waitGridCards(page);
    await openAllDetails(page);
    const where = `${viewport.width}px`;
    await assertNoOverflow(page, { label: where });
    if (viewport.width === 1920) await assertNoDesktopSqueeze(page, { label: where });
    for (const card of GRID_CARDS) {
      const scroll = await page.evaluate(slot => {
        const el = /** @type {HTMLElement} */ (document.querySelector(`${slot} .card`));
        return el.scrollWidth - el.clientWidth;
      }, card.slot);
      assert.ok(scroll <= 1, `${where}: ${card.slot} rola na horizontal (+${scroll}px)`);
    }
    assert.equal(await page.locator('#ins-custo-dinheiro .kv-row').count(), 6, `${where}: seis componentes`);
    // D5: a fixture tem uma prestação paga sem juros registrados — a ressalva mora ao
    // lado do total, em texto, e o total aponta para a nota com o nome.
    const lead = page.locator('#ins-custo-dinheiro .ins-lead');
    assert.match(await lead.innerText(), /custo identificado · 1 lançamento fora/, `${where}: ressalva longe do total`);
    assert.equal(await lead.getAttribute('aria-describedby'), 'ins-custo-fora');
    assert.match(await page.locator('#ins-custo-fora').innerText(), /Dívida Imóvel/);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('recorrências: etiqueta de reajuste e nova acompanham a descrição, com de/para no tooltip', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[2]);
  await waitGridCards(page);
  const change = page.locator('#ins-recorrencias .sched-label--up');
  assert.equal(await change.count(), 1);
  assert.match(await change.innerText(), /reajuste \+11,5%/);
  assert.match(await change.getAttribute('data-tooltip') || '', /De R\$.120,00 para R\$.133,80/);
  assert.equal(await page.locator('#ins-recorrencias .sched-label--new').count(), 2);
  const nova = page.locator('#ins-recorrencias .sched-label--new').first();
  assert.match(await nova.getAttribute('data-tooltip') || '', /menos de 90 dias/,
    'o selo "nova" precisa dizer o que significa');
  const sameRow = await page.evaluate(() => {
    const tag = document.querySelector('#ins-recorrencias .sched-label--up');
    const name = tag?.previousElementSibling;
    return !!name && Math.abs(tag.getBoundingClientRect().top - name.getBoundingClientRect().top) < 12;
  });
  assert.ok(sameRow, 'etiqueta na mesma linha do nome no desktop');
  await page.close();
});

test('endpoint fora derruba só o próprio card, e Tentar novamente recupera', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[1] });
  let fail = true;
  await page.route('**/api/insights/custo-do-dinheiro', route => (fail
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false}' })
    : route.fallback()));
  await page.goto(`${base}/insights`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ins-custo-dinheiro [data-card-retry]').waitFor({ timeout: 15000 });
  await page.locator('#weekend-canvas').waitFor({ state: 'visible' });
  assert.match(await page.locator('#ins-custo-dinheiro').innerText(), /Não foi possível carregar o custo do dinheiro/);
  fail = false;
  await page.locator('#ins-custo-dinheiro [data-card-retry]').click();
  await page.locator('#ins-custo-dinheiro .kv-row').first().waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#ins-custo-dinheiro [data-card-retry]').count(), 0);
  await page.close();
});

test('grade: colunas fixas sem esticar cards, ordem de leitura no telefone', async t => {
  const { browser, base } = await withServer(t);
  for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
    const { page } = await openInsights(browser, base, viewport);
    await waitGridCards(page);
    const data = await page.evaluate(() => {
      const grid = document.querySelector('.ins-grid').getBoundingClientRect();
      return {
        grid: grid.width,
        cards: [...document.querySelectorAll('.ins-grid section')].map(el => {
          const card = /** @type {HTMLElement} */ (el.querySelector('.card'));
          const r = el.getBoundingClientRect();
          const cr = card.getBoundingClientRect();
          let contentBottom = cr.top;
          for (const child of card.children) {
            const bottom = child.getBoundingClientRect().bottom;
            if (bottom > contentBottom) contentBottom = bottom;
          }
          const padBottom = parseFloat(getComputedStyle(card).paddingBottom);
          return { id: el.id, left: r.left, top: r.top, width: r.width,
            cardH: cr.height, empty: cr.bottom - contentBottom - padBottom };
        }),
      };
    });
    const cards = data.cards;
    assert.equal(cards.length, GRID_CARDS.length);
    assert.deepEqual(cards.map(card => card.id),
      ['ins-custo-dinheiro', 'ins-divida-reserva', 'ins-fora-do-padrao', 'ins-dias-sem-gasto', 'ins-recorrencias'],
      `${viewport.width}px: ordem DOM da grade`);
    if (viewport.width === 1920) {
      const [custo, divida, fora, dias, recc] = cards;
      // Uma coluna por assunto: dívida e juros à esquerda, hábitos de gasto à direita.
      assert.ok(Math.abs(divida.left - custo.left) <= 1 && divida.top > custo.top,
        'Dívida ou Reserva abaixo do Custo do dinheiro, na mesma coluna');
      // Colunas estáveis: os três cards curtos à esquerda, Recorrências à direita.
      assert.ok(Math.abs(fora.left - recc.left) <= 1 && Math.abs(dias.left - recc.left) <= 1,
        'Fora do padrão, Dias sem gasto e Recorrências na coluna de hábitos');
      assert.ok(recc.left - custo.left > data.grid * 0.4, 'as duas colunas ocupam a grade');
      const bottom = (/** @type {{top: number, cardH: number}} */ card) => card.top + card.cardH;
      const gap = Math.abs(bottom(divida) - bottom(recc));
      assert.ok(gap < 60, `as duas colunas terminam juntas na fixture (${Math.round(gap)}px de diferença)`);
      // Sem esticar: o card fecha na altura do próprio conteúdo (o grid antigo
      // deixava ~161px no Custo e ~251px nos Dias).
      for (const card of cards) {
        assert.ok(card.empty < 4, `${card.id}: ${Math.round(card.empty)}px de vazio interno`);
      }
      const before = recc.left;
      await page.locator('#ins-custo-dinheiro > .card > .ins-disc:not(.ins-method) > summary').click();
      const after = await page.locator('#ins-recorrencias').boundingBox();
      assert.ok(after && Math.abs(after.x - before) <= 1, 'abrir Custo não troca Recorrências de coluna');
    } else {
      for (const card of cards) {
        assert.ok(Math.abs(card.width - data.grid) <= 1, `${card.id}: largura inteira no telefone`);
      }
      for (let i = 1; i < cards.length; i += 1) {
        assert.ok(cards[i].top > cards[i - 1].top, 'empilhados na ordem DOM');
      }
    }
    await page.close();
  }
});

test('grade: recorrentes longos cabem sem paginar no desktop e as colunas terminam perto', async t => {
  const { browser, base } = await withServer(t);
  const fixture = buildRecurringFixture(new Date('2026-06-12T14:00:00'));
  fixture.active = Array.from({ length: 18 },
    (_, i) => ({ ...fixture.active[0], key: `k${i}`, description: `Serviço ${i + 1}` }));
  const open = async viewport => {
    const page = await browser.newPage({ viewport });
    await page.route('**/api/insights/recorrencias', route =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(fixture) }));
    await page.goto(`${base}/insights`, { waitUntil: 'domcontentloaded' });
    await waitGridCards(page);
    return page;
  };
  const rows = '#ins-recorrencias .ins-table-wrap >> nth=0 >> .dtable-row';
  const measure = () => [...document.querySelectorAll('.ins-column')].map(column => {
    const last = column.lastElementChild;
    return last ? last.getBoundingClientRect().bottom : column.getBoundingClientRect().top;
  });

  const desktop = await open(VIEWPORTS[2]);
  assert.equal(await desktop.locator(rows).count(), 18);
  const [left, right] = await desktop.evaluate(measure);
  assert.ok(Math.abs(left - right) < 300, `buraco de ${Math.round(Math.abs(left - right))}px`);
  // Ao estreitar para uma coluna, volta a ordem de leitura.
  await desktop.setViewportSize(VIEWPORTS[0]);
  await desktop.waitForFunction(() => [...document.querySelectorAll('.ins-grid section')]
    .map(el => el.id).join() === 'ins-custo-dinheiro,ins-divida-reserva,ins-fora-do-padrao,'
      + 'ins-dias-sem-gasto,ins-recorrencias');
  await desktop.close();

  const phone = await open(VIEWPORTS[0]);
  assert.equal(await phone.locator(rows).count(), 10, 'no telefone segue paginado');
  await phone.close();
});

test('fora do padrão: cinco à vista, o resto recolhido, múltiplo com a mediana no tooltip', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[0]);
  await waitGridCards(page);
  const card = page.locator('#ins-fora-do-padrao');
  assert.equal(await card.locator(':scope .ins-table').first().locator('.dtable-row').count(), 5);
  assert.match(await card.locator('.ins-disc:not(.ins-method) summary').innerText(), /Mais 1/);
  const tag = card.locator('.sched-label--up').first();
  assert.match(await tag.innerText(), /^55,2× o seu gasto típico em \S/);
  assert.match(await tag.getAttribute('data-tooltip') || '', /mediana.*R\$.145,00/);
  await page.close();
});

test('Insights expõe headings, tabelas e explicações persistentes, sem foco no texto estático', async t => {
  const { browser, base } = await withServer(t);
  const { page } = await openInsights(browser, base, VIEWPORTS[0]);
  await waitGridCards(page);
  assert.equal(await page.locator('h1:visible').innerText(), 'Insights');
  assert.equal(await page.locator('#ins-content h2').count(), 6);
  assert.equal(await page.locator('#ins-divida-reserva ol.ins-dr-steps > li h3').count(), 5,
    'passos numerados da escada são h3 dentro de uma lista ordenada');
  const detail = page.locator('#ins-custo-dinheiro .ins-disc:not(.ins-method):not(.ins-month)');
  await detail.locator(':scope > summary').click();
  const table = detail.locator('.ins-month').first().locator('table');
  assert.match(await table.ariaSnapshot(), /table "Lançamentos do custo do dinheiro em Jun\/26"/);
  assert.match(await table.ariaSnapshot(), /columnheader "Descrição"/);
  assert.equal(await table.locator('.ins-text [tabindex]').count(), 0);
  await detail.locator(':scope > summary').focus();
  await page.keyboard.press('Tab');
  assert.match(await page.evaluate(() => document.activeElement.textContent), /^Jun\/26 · 2 lançamentos/);
  const method = page.locator('#ins-custo-dinheiro .ins-method');
  await method.locator('summary').click();
  assert.match(await method.innerText(), /classificação do banco/);
  await page.locator('#ins-weekend-select').focus();
  assert.ok(await method.evaluate(el => /** @type {HTMLDetailsElement} */ (el).open));
  await page.close();
});

test('WebKit: custo do dinheiro agrupa os lançamentos por mês, com o mais recente aberto', async t => {
  const { webkit } = require('playwright');
  let browser;
  try { browser = await launchShared(webkit); } catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  for (const viewport of [IPHONE_VIEWPORT, VIEWPORTS[2]]) {
    const mobile = viewport === IPHONE_VIEWPORT;
    const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile });
    await page.goto(base + '/insights');
    const where = `${viewport.width}px`;
    const card = page.locator('#ins-custo-dinheiro');
    await card.locator('.ins-disc:not(.ins-method):not(.ins-month) > summary').click();
    const months = card.locator('.ins-month');
    assert.deepEqual(await months.locator('.ins-month-label').allInnerTexts(), [
      'Jun/26 · 2 lançamentos', 'Mai/26 · 7 lançamentos', 'Mar/26 · 1 lançamento',
      'Dez/25 · 1 lançamento', 'Nov/25 · 1 lançamento',
    ], `${where}: um grupo por mês com lançamento, do mais recente ao mais antigo`);
    assert.deepEqual(await months.evaluateAll(els => els.map(el => /** @type {HTMLDetailsElement} */ (el).open)),
      [true, false, false, false, false], `${where}: só o mês mais recente nasce aberto`);
    assert.equal(await months.first().locator('.dtable-row').count(), 2);
    assert.match(await months.nth(1).locator('.ins-month-total').innerText(), /R\$\s?31\.510,00/);
    const header = await months.nth(1).locator('summary').evaluate(el => {
      const box = el.getBoundingClientRect();
      const total = /** @type {HTMLElement} */ (el.querySelector('.ins-month-total')).getBoundingClientRect();
      const label = /** @type {HTMLElement} */ (el.querySelector('.ins-month-label')).getBoundingClientRect();
      return { height: box.height, sameLine: Math.abs(total.top + total.height / 2 - (label.top + label.height / 2)) < 4,
        inside: total.right <= box.right + 0.5 };
    });
    assert.ok(header.sameLine && header.inside, `${where}: subtotal na linha do mês, dentro do card`);
    assert.ok(header.height >= 44, `${where}: alvo de toque do mês (${header.height}px)`);
    await months.nth(1).locator('summary').click();
    assert.equal(await months.nth(1).locator('.dtable-row').count(), 7);
    await page.close();
  }
});

test('lista longa tem dez linhas por página, mantém todas as linhas e transfere foco no limite', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[0] });
  const fixture = buildMoneyCostFixture();
  fixture.transactions = Array.from({ length: 86 }, (_unused, i) => ({
    ...fixture.transactions[i % fixture.transactions.length], id: 'cost-' + i,
    description: 'Lançamento de custo ' + i, date: fixture.asOf,
    // A descrição própria não é prestação do extrato: sem competência/origem,
    // que o modelo usaria para montar o texto e repetiria todas as linhas.
    competencia: null, origem: null,
  }));
  fixture.total = fixture.transactions.reduce((sum, row) => sum + row.amount, 0);
  fixture.components.forEach(component => {
    component.total = fixture.transactions.filter(row => row.component === component.id).reduce((sum, row) => sum + row.amount, 0);
  });
  await page.route('**/api/insights/custo-do-dinheiro', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(fixture) }));
  await page.goto(base + '/insights');
  await page.locator('#ins-custo-dinheiro .ins-disc:not(.ins-method):not(.ins-month) > summary').click();
  const detail = page.locator('#ins-custo-dinheiro .ins-month');
  assert.equal(await detail.count(), 1, 'todos no mesmo mês: um grupo só, e a paginação mora nele');
  const visible = detail.locator('tbody tr:visible');
  const seen = new Set();
  const next = detail.getByRole('button', { name: 'Próxima' });
  for (let pageIndex = 0; pageIndex < 9; pageIndex++) {
    assert.equal(await visible.count(), pageIndex === 8 ? 6 : 10);
    for (const text of await visible.locator('.ins-desc > .trunc').allTextContents()) seen.add(text);
    assert.match(await detail.locator('[role="status"]').innerText(), new RegExp('de 86$'));
    if (pageIndex < 8) await next.click();
  }
  assert.equal(seen.size, 86, 'nenhuma linha se perde ou repete na navegação');
  assert.ok(await next.isDisabled());
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Anterior');
  await detail.getByRole('button', { name: 'Anterior' }).click();
  assert.equal(await visible.count(), 10);
  assert.match(await detail.locator('[role="status"]').innerText(), /71–80 de 86/);
  await page.close();
});

test('WebKit: tooltip de etiqueta persiste depois do toque e fecha fora, ao rolar ou com Escape', async t => {
  const { webkit } = require('playwright');
  let browser;
  try { browser = await launchShared(webkit); } catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const page = await browser.newPage({ viewport: VIEWPORTS[0], isMobile: true, hasTouch: true });
  await page.goto(base + '/insights');
  const tag = page.locator('#ins-fora-do-padrao .sched-label').first();
  await page.locator('#ins-weekend-select').focus();
  await tag.tap();
  await page.waitForTimeout(150);
  assert.ok(await page.locator('#js-tooltip').isVisible());
  assert.match(await page.locator('#js-tooltip').innerText(), /mediana/);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#js-tooltip').isHidden());
  assert.equal(await page.locator('#js-tooltip').textContent(), '');
  await tag.tap();
  await page.locator('#ins-fora-do-padrao h2').tap();
  await page.waitForTimeout(150);
  assert.ok(await page.locator('#js-tooltip').isHidden());
  await tag.tap();
  assert.ok(await page.locator('#js-tooltip').isVisible());
  await page.locator('.db-scroll').evaluate(el => el.scrollBy(0, -30));
  await page.waitForTimeout(150);
  assert.ok(await page.locator('#js-tooltip').isHidden());
});

test('Insights mantém títulos, datas e valores legíveis com espaçamento aumentado a 320px', async t => {
  const { webkit } = require('playwright');
  let browser;
  try { browser = await launchShared(webkit); } catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  await page.goto(base + '/insights');
  await waitGridCards(page);
  await openAllDetails(page);
  await page.addStyleTag({ content: '#ins-content * { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; } #ins-content p { margin-bottom: 2em !important; }' });
  const overflow = await page.evaluate(() => [...document.querySelectorAll('#ins-content *')]
    .filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2 && !el.closest('.sr-only'))
    .map(el => ({ tag: el.tagName, cls: el.className, width: el.clientWidth, content: el.scrollWidth })));
  assert.deepEqual(overflow, [], 'sem cortar nem sobrepor textos e valores');
  await page.close();
});

const { AxeBuilder } = require('@axe-core/playwright');

// Dívida ou Reserva no motor do iPhone: a simulação nasce recolhida no rodapé;
// aberta, digitar redesenha a escada e a comparação sem perder o foco do campo.
test('WebKit: dívida ou Reserva — simulação recolhida, divisão na escada e comparação só por juro', async t => {
  const { webkit } = require('playwright');
  let browser;
  try { browser = await launchShared(webkit); } catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  for (const viewport of [IPHONE_VIEWPORT, VIEWPORTS[2]]) {
    const mobile = viewport === IPHONE_VIEWPORT;
    const where = `${viewport.width}px`;
    // Contexto + página: o AxeBuilder abre uma página em branco no mesmo contexto.
    const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
    const page = await context.newPage();
    /** @type {string[]} */ const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/insights');
    const card = page.locator('#ins-divida-reserva');
    await card.locator('.ins-dr-step').first().waitFor();
    const sim = card.locator('details.ins-dr-sim');
    assert.equal(await sim.evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), false, `${where}: simulação recolhida`);
    assert.deepEqual(await card.locator('.ins-dr-step > .ins-dr-main > .ins-dr-head > .ins-dr-title').allInnerTexts(), [
      'Crédito rotativo', 'Reserva de 1 mês', 'Empréstimos, do maior juro ao menor',
      'Reserva completa · 6 meses', 'Consignado', 'Não antecipar',
    ], `${where}: escada na ordem`);
    assert.equal(await card.locator('.ins-dr-step.is-now').count(), 1, `${where}: um passo da vez`);
    const order = await card.evaluate(el => [...el.querySelectorAll('.ins-disc')].map(d => d.className));
    assert.ok(order[0].includes('ins-dr-sim') && order[1].includes('ins-method'),
      `${where}: simulação no rodapé, antes de "Como é calculado"`);

    await sim.locator('summary').click();
    const input = card.locator('#ins-dr-valor');
    await input.click();
    await input.type('10000');
    await card.locator('.ins-dr-table').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'ins-dr-valor', `${where}: o foco fica no campo`);
    assert.equal(await input.inputValue(), '10000', `${where}: o campo guarda o que foi digitado`);
    const statuses = (await card.locator('.ins-dr-status').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
    assert.deepEqual(statuses.slice(0, 5), ['+ R$ 3.480,00 · zera', '+ R$ 4.900,00 · completa', '+ R$ 1.620,00',
      'não chega aqui', 'não chega aqui'], `${where}: a escada mostra a divisão`);
    assert.match((await card.locator('.ins-dr-verdict').innerText()).replace(/\s+/g, ' '),
      /põe R\$ 4\.900,00 na Reserva/, `${where}: o preço da recomendação`);
    assert.equal(await card.locator('.ins-dr-bar-row').count(), 4, `${where}: uma barra por dívida`);

    await card.locator('[data-dr-amount="300000000"], [data-dr-amount="3000000"]').first().click();
    assert.equal(await input.inputValue(), '30.000', `${where}: atalho preenche o campo`);
    assert.equal(await card.locator('[data-dr-amount="3000000"]').getAttribute('aria-pressed'), 'true');

    const overflow = await card.evaluate(el => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll('*')].filter(child => {
        const r = child.getBoundingClientRect();
        return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1);
      }).map(child => child.className).slice(0, 5);
    });
    assert.deepEqual(overflow, [], `${where}: nada vaza do card`);
    const targets = await card.evaluate(el => [...el.querySelectorAll('summary, .chip-tog, #ins-dr-valor')]
      .map(node => node.getBoundingClientRect().height).filter(h => h < 36));
    assert.deepEqual(targets, [], `${where}: alvos de toque`);

    await card.locator('.ins-method > summary').click();
    assert.deepEqual(await card.locator('.ins-method-section h3').allInnerTexts(),
      ['A ordem', 'Quando o empréstimo vem antes da Reserva', 'De onde vêm as taxas', 'Simulação'],
      `${where}: "Como é calculado" em seções`);
    assert.match((await card.locator('.ins-method').innerText()).replace(/\s+/g, ' '),
      /empatam supondo que você precise do dinheiro em metade dos meses/, `${where}: o teto explicado`);
    const methodOverflow = await card.locator('.ins-method').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(methodOverflow <= 1, `${where}: explicação sem rolagem horizontal`);
    const { violations } = await new AxeBuilder({ page }).include('#ins-divida-reserva')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    assert.deepEqual(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), [],
      `${where}: axe com a simulação aberta`);

    await sim.locator('summary').click();
    assert.equal(await card.locator('.ins-dr-step.is-now').count(), 1, `${where}: recolher volta a escada de hoje`);
    assert.deepEqual(errors, [], `${where}: sem erro de página`);
    await context.close();
  }
});

test('atalho da simulação: o foco do teclado continua num atalho marcado', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[2] });
  await page.goto(base + '/insights');
  const card = page.locator('#ins-divida-reserva');
  await card.locator('.ins-dr-step').first().waitFor();
  await card.locator('details.ins-dr-sim > summary').click();
  const chip = card.locator('.chip-tog').first();
  await chip.focus();
  await page.keyboard.press('Enter');
  const active = await page.evaluate(() => {
    const el = document.activeElement;
    return { chip: !!el && el.classList.contains('chip-tog'), pressed: el && el.getAttribute('aria-pressed') };
  });
  assert.deepEqual(active, { chip: true, pressed: 'true' });
  await page.close();
});

test('cards aparecem enquanto finais de semana ainda carrega, sem estado de erro', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[2] });
  /** @type {() => void} */ let release = () => {};
  const gate = new Promise(resolve => { release = () => resolve(undefined); });
  await page.route('**/api/insights/finais-de-semana', async route => { await gate; await route.fallback(); });
  await page.goto(base + '/insights', { waitUntil: 'domcontentloaded' });
  await page.locator('#ins-custo-dinheiro .kv-row').first().waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await page.locator('#ins-content').isVisible(), true);
  assert.equal(await page.locator('#ins-error').isVisible(), false);
  assert.match(await page.locator('#ins-finais-semana').innerText(), /Carregando/);
  release();
  await page.locator('#weekend-canvas').waitFor({ state: 'visible', timeout: 15000 });
  await page.close();
});

test('tabela paginada só mantém no DOM as linhas da página atual', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[0] });
  const fixture = buildMoneyCostFixture();
  fixture.transactions = Array.from({ length: 86 }, (_unused, i) => ({
    ...fixture.transactions[i % fixture.transactions.length], id: 'cost-' + i,
    description: 'Lançamento de custo ' + i, date: fixture.asOf,
    // A descrição própria não é prestação do extrato: sem competência/origem,
    // que o modelo usaria para montar o texto e repetiria todas as linhas.
    competencia: null, origem: null,
  }));
  await page.route('**/api/insights/custo-do-dinheiro', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(fixture) }));
  await page.goto(base + '/insights');
  await page.locator('#ins-custo-dinheiro .ins-disc:not(.ins-method):not(.ins-month) > summary').click();
  const detail = page.locator('#ins-custo-dinheiro .ins-month');
  assert.equal(await detail.locator('tbody tr').count(), 10);
  await detail.getByRole('button', { name: 'Próxima' }).click();
  assert.equal(await detail.locator('tbody tr').count(), 10);
  assert.equal(await detail.locator('tbody tr .ins-desc > .trunc').first().innerText(), 'Lançamento de custo 10');
  await page.close();
});

test('card com duas tabelas paginadas pagina as duas', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[0] });
  const fixture = buildMoneyCostFixture();
  const older = require('../lib/dates.js').addDays(fixture.asOf, -45);
  fixture.transactions = Array.from({ length: 24 }, (_unused, i) => ({
    ...fixture.transactions[i % fixture.transactions.length], id: 'cost-' + i,
    description: 'Lançamento de custo ' + i, date: i < 12 ? fixture.asOf : older,
  }));
  await page.route('**/api/insights/custo-do-dinheiro', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(fixture) }));
  await page.goto(base + '/insights');
  await page.locator('#ins-custo-dinheiro .ins-disc:not(.ins-method):not(.ins-month) > summary').click();
  const months = page.locator('#ins-custo-dinheiro .ins-month');
  assert.equal(await months.count(), 2);
  await months.nth(1).locator('summary').click();
  for (const index of [0, 1]) {
    const month = months.nth(index);
    await month.getByRole('button', { name: 'Próxima' }).click();
    assert.equal(await month.locator('tbody tr').count(), 2, `tabela ${index + 1}: segunda página`);
  }
  await page.close();
});

test('etiquetas da página seguinte ficam acessíveis pelo teclado', async t => {
  const { browser, base } = await withServer(t);
  const page = await browser.newPage({ viewport: VIEWPORTS[0] });
  const fixture = buildOutliersFixture(new Date('2026-06-12T14:00:00'));
  fixture.items = Array.from({ length: 30 }, (_unused, i) => ({ ...fixture.items[0], id: 'o' + i }));
  await page.route('**/api/insights/fora-do-padrao', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(fixture) }));
  await page.goto(base + '/insights');
  const rest = page.locator('#ins-fora-do-padrao .ins-disc:not(.ins-method)');
  await rest.locator('summary').click();
  await rest.getByRole('button', { name: 'Próxima' }).click();
  const tags = rest.locator('tbody .sched-label[data-tooltip]');
  assert.equal(await tags.count(), 10);
  for (const attr of ['tabindex', 'aria-describedby']) {
    assert.equal(await tags.evaluateAll((els, name) => els.every(el => el.hasAttribute(name)), attr), true, attr);
  }
  await page.close();
});


test('cheque especial mostra os meses medidos e abre a explicação por toque', async t => {
  const { browser, base } = await withServer(t);
  const noRate = buildDebtReserveFixture();
  noRate.emergencyRate = null;
  noRate.costlyThreshold = null;
  for (const item of [...noRate.steps.flatMap(step => step.items), ...noRate.ranking]) {
    if (item.kind !== 'chequeEspecial') continue;
    item.annualRate = null;
    item.rateSource = null;
    item.rateMonths = [];
  }
  const screenshotDir = process.env.INSIGHTS_OVERDRAFT_SCREENSHOTS;
  for (const [width, measured] of /** @type {const} */ ([[390, true], [1440, true], [390, false]])) {
    const mobile = width === 390;
    const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 1000 },
      isMobile: mobile, hasTouch: mobile });
    if (!measured) {
      await page.route('**/api/insights/divida-ou-reserva', route => route.fulfill({ json: noRate }));
    }
    await page.goto(base + '/insights');
    const card = page.locator('#ins-divida-reserva .card');
    const rate = card.locator('.ins-dr-item-detail').first();
    const expected = measured ? /a\.m\..*juros \+ IOF.*uso em / : /taxa sem medição/;
    await rate.filter({ hasText: expected }).waitFor();
    if (screenshotDir) {
      const scenario = measured ? 'cheio' : 'sem-medicao';
      await card.screenshot({ path: `${screenshotDir}/${scenario}-${width}.png`, animations: 'disabled' });
    }
    if (mobile && measured) {
      assert.equal(await rate.getAttribute('aria-describedby'), 'js-tooltip');
      await rate.tap();
      const tip = page.getByRole('tooltip').filter({ hasText: /Não é a taxa contratual nem o CET/ });
      await tip.waitFor({ state: 'visible' });
    }
    await page.close();
  }
});
