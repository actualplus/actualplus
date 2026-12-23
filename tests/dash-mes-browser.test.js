'use strict';
require('./_setup');

/**
 * Layout de "Este mês" no Dashboard, no CSS de verdade.
 *
 * Os blocos (Destino, Fluxo, Calendário) saíram de Relatórios para o Dashboard
 * quando ele virou a página do mês. O desenho é empilhado na ordem da grade
 * do desktop (dest → fluxo → cal, PLAN.md): `#dash-mes`/`.mes-views` são
 * `display:contents` em TODAS as larguras e cada bloco é item da grade da
 * página (a posição de cada um é travada em tests/dashboard-browser.test.js).
 * O carrossel mobile (scroll-snap + pager) foi removido em 2026-09-12 — este
 * arquivo trava que ele não volta: sem faixa deslizável, sem pager no DOM.
 *
 * O markup de cada bloco vem dos renderers REAIS (tests/_mes-harness.js) e a
 * estrutura, do partial REAL — medir layout sobre uma cópia é como um template
 * errado sobrevive.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, ROOT, chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness.js');
const { loadMes } = require('./_mes-harness.js');

const FLOW = {
  totals: { income: 1185000, expense: 830000 },
  buckets: {
    '🏠 Moradia': 'fixed',
    '🚕 Transporte Urbano e Apps': 'fixed',
    '🍔 Alimentação fora de casa': 'guiltFree',
  },
  income: [{ group: 'Receitas', category: 'Salário', value: 1185000 }],
  spending: [
    { group: '🏠 Moradia', value: 250000 },
    { group: '🚕 Transporte Urbano e Apps', value: 180000 },
    { group: '🍔 Alimentação fora de casa', value: 145000 },
  ],
  category: [
    { group: '🏠 Moradia', category: 'Aluguel', value: 180000 },
    { group: '🏠 Moradia', category: 'Condomínio', value: 70000 },
    { group: '🚕 Transporte Urbano e Apps', category: 'Combustível', value: 100000 },
    { group: '🚕 Transporte Urbano e Apps', category: 'Seguro auto', value: 80000 },
    { group: '🍔 Alimentação fora de casa', category: 'Restaurantes', value: 90000 },
    { group: '🍔 Alimentação fora de casa', category: 'iFood', value: 55000 },
  ],
};

/** Markup de produção de cada bloco. */
function blocos() {
  const { api } = loadMes();
  const destino = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const calendario = { innerHTML: '' };
  api.setElements({ canvas: {}, hosts: { destino, calendario } });
  api.renderDestino(FLOW);
  api.renderCalendario({
    month: '2026-08',
    days: Array.from({ length: 31 }, (_, i) => ({
      day: i + 1, date: `2026-08-${String(i + 1).padStart(2, '0')}`,
      // Valores de milhar ("−24k"): a célula estreita quebra o valor em duas
      // linhas — é a condição que fazia o valor subir sobre o número do dia.
      // O dia 5 soma +5.900 ("+5,9k"), a forma compacta mais larga da célula.
      income: i === 14 ? 1185000 : (i === 4 ? 2990000 : 0),
      expense: (i % 3) * 2400000,
    })),
  });
  return { destino: destino.innerHTML, calendario: calendario.innerHTML };
}

/** A seção #dash-mes vem do partial real — se mudar lá, muda aqui junto. */
function estruturaDoPartial() {
  const html = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'dashboard.html'), 'utf8');
  const inicio = html.indexOf('<section id="dash-mes"');
  const proximaSecao = html.indexOf('<section id="dash-upcoming"', inicio);
  const fim = html.lastIndexOf('</section>', proximaSecao) + '</section>'.length;
  assert.ok(inicio !== -1 && fim > inicio, 'seção #dash-mes não encontrada no partial');
  return html.slice(inicio, fim);
}

async function montar(page, { largura }) {
  const { destino, calendario } = blocos();
  const secao = estruturaDoPartial()
    .replace('<div class="mes-view dash-desp" id="dash-mes-destino" hidden></div>', `<div class="mes-view dash-desp" id="dash-mes-destino">${destino}</div>`)
    .replace('<div class="mes-view" id="dash-mes-calendario" hidden></div>', `<div class="mes-view" id="dash-mes-calendario">${calendario}</div>`)
    .replace(/ hidden/g, '');

  await page.setViewportSize({ width: largura, height: 900 });
  // `.dash-inner` é o container `dash` e `#dash-content` é a grade: sem os
  // dois, o calendário nunca recebe a coluna de 40% que o estreita no desktop
  // (a medição seria sobre uma cópia mais folgada que a página real).
  await page.setContent(`<html><body>
    <main class="db-main"><div class="db-scroll"><div class="db-inner dash-inner">
      <div id="dash-content">${secao}</div>
    </div></div></main>
  </body></html>`);
  await addAppCss(page);
}

function medir() {
  const views = document.querySelector('.mes-views');
  const cs = getComputedStyle(views);
  return {
    display: cs.display,
    overflowX: cs.overflowX,
    scrollSnap: cs.scrollSnapType,
    pagerInDom: !!document.querySelector('.mes-pager, #mes-dots, #mes-count'),
  };
}

test('#dash-mes: blocos entregues à grade da página em todas as larguras, sem pager', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    for (const largura of [1440, 1024, 769, 768, 390]) {
      await montar(page, { largura });
      const m = await page.evaluate(medir);
      assert.equal(m.display, 'contents',
        `${largura}px: .mes-views deveria sumir da árvore de caixas — cada bloco é item da grade da página`);
      assert.equal(m.overflowX, 'visible',
        `${largura}px: .mes-views não pode ter faixa deslizável (overflow-x:${m.overflowX})`);
      assert.ok(!m.scrollSnap || m.scrollSnap === 'none',
        `${largura}px: scroll-snap do carrossel voltou (${m.scrollSnap})`);
      assert.equal(m.pagerInDom, false, `${largura}px: o pager do carrossel voltou ao DOM`);
    }
  } finally { await browser.close(); }
});

test('#dash-mes: nada transborda em 390 / 768 / 1440', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    for (const largura of [390, 768, 1440]) {
      await montar(page, { largura });
      await assertNoOverflow(page, { label: `#dash-mes a ${largura}px` });
    }
  } finally { await browser.close(); }
});

test('#dash-mes: rosca mantém nome, valor e percentual na legenda em telefone e desktop', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    for (const largura of [320, 390, 1440]) {
      await montar(page, { largura });
      const row = page.locator('.destino-leg').first();
      assert.match(await row.getAttribute('aria-label') || '', /🏠 Moradia/);
      assert.match(await row.innerText(), /Moradia/);
      assert.match(await row.innerText(), /R\$/);
      assert.match(await row.innerText(), /%/);
      assert.equal(await row.locator('.destino-leg-lbl').isVisible(), true);
      assert.equal(await page.locator('.destino-donut-wrap').isVisible(), true);
      await assertNoOverflow(page);
    }
  } finally { await browser.close(); }
});

test('#dash-mes: data e valor do calendário não se sobrepõem (telefone e desktop estreito)', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    // 900 e 1024: o Calendário é a coluna de 40% da grade e a célula cai para
    // ~40px — o valor de milhar quebrava em duas linhas no mais estreito e subia
    // sobre o número do dia. É o defeito que só aparecia no desktop, porque o
    // conserto antigo morava num `@media (max-width: 480px)` que nunca via a
    // largura do CARD. 360: a célula tem só 35px; o valor compacto mais largo
    // ("+5,9k") tem de caber com o respiro lateral, sem encostar na borda.
    // 1440: card largo, valor em uma linha — o layout de desktop continua valendo.
    for (const largura of [360, 390, 900, 1024, 1440]) {
      await montar(page, { largura });
      const medidas = await page.locator('.rcal-c:has(.rcal-v)').evaluateAll(cells => cells.map(cell => {
        // Range (caixa do TEXTO): a caixa de borda do `.rcal-v` infla para cima
        // com o `padding-top` e acusaria toque que não existe. Mesmo o range
        // ainda carrega a métrica da fonte — no card largo o line-box do dia
        // invade ~4px do valor sem uma gota de tinta se tocar (conferido em
        // zoom 4x). Por isso o limiar de 6px em cada eixo.
        const textBox = (el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect();
        };
        const date = textBox(cell.querySelector('.rcal-d'));
        const value = textBox(cell.querySelector('.rcal-v'));
        const box = cell.getBoundingClientRect();
        const cs = getComputedStyle(cell);
        const overlapX = Math.min(date.right, value.right) - Math.max(date.left, value.left);
        const overlapY = Math.min(date.bottom, value.bottom) - Math.max(date.top, value.top);
        return { day: cell.querySelector('.rcal-d').textContent,
          intersects: overlapX > 6 && overlapY > 6,
          valueLeft: value.left, valueRight: value.right,
          dateLeft: date.left,
          cellLeft: box.left, cellRight: box.right,
          padLeft: parseFloat(cs.paddingLeft),
          padRight: parseFloat(cs.paddingRight),
          texto: cell.querySelector('.rcal-v').textContent };
      }));
      assert.ok(medidas.length > 0, `${largura}px: fixture precisa renderizar valores no calendário`);
      for (const medida of medidas) {
        assert.equal(medida.intersects, false,
          `${largura}px, dia ${medida.day}: o valor é pintado por cima do número do dia`);
        assert.ok(medida.valueLeft >= medida.cellLeft && medida.valueRight <= medida.cellRight,
          `${largura}px, dia ${medida.day}: valor "${medida.texto}" sai da célula `
          + `(${medida.valueLeft.toFixed(2)}..${medida.valueRight.toFixed(2)} em ${medida.cellLeft.toFixed(2)}..${medida.cellRight.toFixed(2)})`);
        assert.ok(medida.dateLeft >= medida.cellLeft + 3,
          `${largura}px, dia ${medida.day}: o número do dia encosta na borda `
          + `(${(medida.dateLeft - medida.cellLeft).toFixed(2)}px)`);
        assert.ok(medida.padLeft >= 4 && medida.padRight >= 4,
          `${largura}px, dia ${medida.day}: respiro lateral ${medida.padLeft}/${medida.padRight} (mínimo 4)`);
      }
      const grade = await page.evaluate(() => {
        const rcal = /** @type {HTMLElement} */ (document.querySelector('.rcal'));
        return {
          scroll: rcal.scrollWidth,
          client: rcal.clientWidth,
          colunas: getComputedStyle(rcal).gridTemplateColumns.split(' ').length,
        };
      });
      assert.equal(grade.colunas, 7, `${largura}px: a grade do calendário perdeu as 7 colunas`);
      assert.equal(grade.scroll, grade.client,
        `${largura}px: o calendário voltou a rolar na horizontal (${grade.scroll} > ${grade.client})`);
    }
  } finally { await browser.close(); }
});

// O feriado acrescenta um quarto item à legenda (Entrou mais · Saiu mais ·
// Agendado · Feriado), e ela não quebra linha (`.rcal-hd .tl-legend`). O
// telefone é o iPhone, então a medida é no WebKit, com toque.
test('#dash-mes no WebKit: legenda com Feriado cabe no card do telefone e a marca é pontilhada', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());

  const { api } = loadMes();
  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  api.renderCalendario({
    month: '2026-11', todayIndex: 4,
    days: Array.from({ length: 30 }, (_, i) => ({
      day: i + 1, date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      income: i === 4 ? 1185000 : 0, expense: i > 4 ? 240000 : 0,
      actual: { income: i === 4 ? 1185000 : 0, expense: 0 },
      forecast: { income: 0, expense: i > 4 ? 240000 : 0 },
      isForecast: i > 4, isHybrid: false,
      holiday: i + 1 === 20 ? 'Dia Nacional de Zumbi e da Consciência Negra' : null,
    })),
  });

  for (const largura of [393, 1920]) {
    const page = await browser.newPage({ viewport: { width: largura, height: 852 }, hasTouch: true, isMobile: largura < 1024 });
    const secao = estruturaDoPartial()
      .replace('<div class="mes-view" id="dash-mes-calendario" hidden></div>',
        `<div class="mes-view" id="dash-mes-calendario">${calendario.innerHTML}</div>`)
      .replace(/ hidden/g, '');
    // Sem a meta viewport da página real, o WebKit com `isMobile` diagrama a 980px.
    await page.setContent(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"></head><body>
      <main class="db-main"><div class="db-scroll"><div class="db-inner dash-inner">
        <div id="dash-content">${secao}</div>
      </div></div></main>
    </body></html>`);
    await addAppCss(page);
    const m = await page.evaluate(() => {
      const card = document.querySelector('#dash-mes-calendario .tl-card').getBoundingClientRect();
      const legend = document.querySelector('#dash-mes-calendario .tl-legend').getBoundingClientRect();
      const mark = getComputedStyle(document.querySelector('.rcal-hol'));
      return {
        viewport: window.innerWidth,
        items: document.querySelectorAll('#dash-mes-calendario .tl-leg').length,
        rows: new Set([...document.querySelectorAll('#dash-mes-calendario .tl-leg')]
          .map(item => Math.round(item.getBoundingClientRect().top))).size,
        legendRight: legend.right, cardRight: card.right, legendLeft: legend.left, cardLeft: card.left,
        line: mark.textDecorationLine, style: mark.textDecorationStyle,
      };
    });
    assert.ok(m.cardRight - m.cardLeft <= largura, `${largura}px: card de ${m.cardRight - m.cardLeft}px — o viewport não valeu`);
    assert.equal(m.items, 4, `${largura}px: quatro itens na legenda`);
    assert.equal(m.rows, 1, `${largura}px: a legenda é um bloco — nenhum item desce sozinho`);
    assert.ok(m.legendRight <= m.cardRight && m.legendLeft >= m.cardLeft,
      `${largura}px: legenda (${m.legendLeft}–${m.legendRight}) fora do card (${m.cardLeft}–${m.cardRight})`);
    assert.equal(m.line, 'underline');
    assert.equal(m.style, 'dotted');
    await assertNoOverflow(page, { label: `calendário com feriado a ${largura}px` });
    await page.close();
  }
});
