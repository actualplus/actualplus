'use strict';
require('./_setup');

// Projeção no navegador: larguras de coluna e nomes longos nas tabelas e na grade.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, assertNoDesktopSqueeze, assertNoOverflow } = require('./_web-harness.js');
const { CATEGORIA_LONGA, renderForecast } = require('./_forecast-harness.js');

// As três tabelas da Projeção foram o caso mais grave do defeito de desktop:
// Divergências cortava 102px da Categoria ("🔧 Manutenção Residencial ⏰" pede
// 232px, o track dava 130px) tendo 202px parados à direita da própria tabela,
// e Valor/Acumulado da tabela de 60 dias transbordavam sobre a célula vizinha.
// Medido com dado de fixture sintético a 1920×1080 — a resolução de desktop padrão, que é
// onde a distribuição falha, porque as larguras nasceram feitas para 390px.
test('PROJEÇÃO: nenhuma coluna aperta o conteúdo tendo espaço livre na linha (1920×1080)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await renderForecast(page, { realCss: true, longNames: true });

  await assertNoDesktopSqueeze(page, { label: 'PROJEÇÃO @1920' });
});

test('PROJEÇÃO: Categoria da tabela de 60 dias ocupa a mesma coluna em todas as linhas', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 600, height: 900 }, { width: 1440, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    await renderForecast(page, { realCss: true, longNames: true });

    const rects = await page.locator(
      '#fc-projecao .dtable-hd > :nth-child(3), #fc-projecao .dtable-row > :nth-child(3)',
    ).evaluateAll(cells => cells.map(cell => {
      const rect = cell.getBoundingClientRect();
      return { x: rect.x, width: rect.width };
    }));
    const xs = rects.map(rect => rect.x);
    const widths = rects.map(rect => rect.width);
    assert.ok(Math.max(...xs) - Math.min(...xs) <= 1,
      `${viewport.width}px: Categoria começa em posições diferentes: ${JSON.stringify(rects)}`);
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1,
      `${viewport.width}px: Categoria tem larguras diferentes: ${JSON.stringify(rects)}`);
  }
});

// A célula quebra linha em vez de cortar, então coluna estreita demais aparece
// como linha mais alta. A 160px seis nomes reais dobravam a linha em todas as
// larguras de desktop, com mais de 800px de sobra na Descrição a 1920px.
test('PROJEÇÃO desktop: a Categoria da tabela de 60 dias cabe em uma linha', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1024, height: 768 }]) {
    const page = await browser.newPage({ viewport });
    await renderForecast(page, { realCss: true, longNames: true });

    const alturas = await page.locator('#fc-projecao .dtable-row > :nth-child(3)').evaluateAll(cells =>
      cells.map(cell => ({ nome: cell.textContent, altura: Math.round(cell.getBoundingClientRect().height) })));
    assert.ok(alturas.some(a => a.nome === CATEGORIA_LONGA), 'o cenário precisa do nome mais longo');
    const menor = Math.min(...alturas.map(a => a.altura));
    assert.deepEqual(alturas.filter(a => a.altura > menor + 1), [],
      `${viewport.width}px: categoria em mais de uma linha`);
  }
});

/** Abre todos os buckets e grupos da grade — o defeito só existe com as
 *  categorias à mostra, e o 1º render deixa os grupos colapsados. */
async function expandirGrade(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.grade-grp, .grade-subgrp').forEach(el => {
      el.classList.add('open');
      const toggle = el.querySelector('.grade-lbl--toggle, .grade-lbl--gtoggle');
      if (toggle) toggle.setAttribute('aria-expanded', 'true');
    });
  });
}

// O rótulo da grade é uma largura FIXA com `white-space:nowrap`. Sem
// `overflow:hidden` o nome que não cabe é PINTADO por cima da primeira coluna
// de valores — e, como a célula é sticky com fundo próprio, viaja junto no
// scroll horizontal. O cenário sintético usa um rótulo deliberadamente longo
// para exercer o limite do track em todas as larguras.
//
// Dois motivos para nenhum teste ter pego: `_MEASURE_SQUEEZE` não varre a
// grade, e não adiantaria varrer — `.grade-row` é `display:contents` e o
// harness descarta linha sem client rect. Por isso `assertNoOverflow` mede a
// CÉLULA, que tem caixa nos dois desenhos.
test('PROJEÇÃO: nome de categoria longo não vaza sobre a coluna de valores', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const [viewport, sidebar] of [[390, 0], [900, 220], [1024, 220], [1280, 220],
                                     [1440, 220], [1920, 220], [1024, 52]]) {
    const page = await browser.newPage({ viewport: { width: viewport, height: 1000 } });
    await renderForecast(page, { realCss: true, longNames: true, sidebar });
    await expandirGrade(page);
    await assertNoOverflow(page, { label: `PROJEÇÃO @${viewport}px/sidebar ${sidebar}` });
    await page.close();
  }
});

// A outra metade da lei: truncar é legítimo quando não há espaço, e defeito
// quando há. A 1920px os seis tracks de dinheiro ficavam com 198px cada para
// 66px de conteúdo — ~790px parados — enquanto o rótulo cortava 54px. O degrau
// de --grade-lbl existe para isso, e é `@container` porque a sidebar muda a
// largura disponível dentro da MESMA janela: a 1280px o container mede 997px
// com ela aberta (rótulo estreito, senão a grade de 12 meses passaria a rolar)
// e 1165px com ela colapsada (rótulo largo).
test('PROJEÇÃO: a coluna de rótulo cresce quando o container comporta', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const casos = [
    { viewport: 1280, sidebar: 220, esperado: 140 },
    // 1083px de container: o degrau do meio, onde o rótulo mais largo deixaria
    // a grade de 12 meses sem folga antes de rolar.
    { viewport: 1366, sidebar: 220, esperado: 200 },
    { viewport: 1280, sidebar: 52, esperado: 232 },
    { viewport: 1440, sidebar: 220, esperado: 232 },
    { viewport: 390, sidebar: 0, esperado: 140 },
  ];

  for (const caso of casos) {
    const page = await browser.newPage({ viewport: { width: caso.viewport, height: 1000 } });
    await renderForecast(page, { realCss: true, longNames: true, sidebar: caso.sidebar });
    await expandirGrade(page);

    const medida = await page.evaluate(() => {
      const grade = document.querySelector('.grade');
      const primeiroTrack = Math.round(parseFloat(
        getComputedStyle(grade).gridTemplateColumns.split(' ')[0]));
      const lbl = document.querySelector('.grade-row.buck .grade-lbl');
      const scroller = grade.closest('.tscroll');
      return {
        primeiroTrack,
        larguraLbl: Math.round(lbl.getBoundingClientRect().width),
        // A coluna fixa tem que ocupar exatamente o 1º track: se divergir, o
        // snap pousa a coluna de valores por baixo do rótulo.
        stick: Math.round(parseFloat(getComputedStyle(scroller).scrollPaddingLeft)),
        rola: scroller.scrollWidth > scroller.clientWidth,
      };
    });

    assert.equal(medida.primeiroTrack, caso.esperado,
      `@${caso.viewport}px/sidebar ${caso.sidebar}: --grade-lbl resolveu ${medida.primeiroTrack}px`);
    assert.equal(medida.larguraLbl, caso.esperado,
      `@${caso.viewport}px/sidebar ${caso.sidebar}: a célula não ocupa o track`);
    if (medida.rola) {
      assert.equal(medida.stick, caso.esperado,
        `@${caso.viewport}px/sidebar ${caso.sidebar}: a grade rola e o scroll-padding `
        + `(${medida.stick}px) não bate com o track (${caso.esperado}px)`);
    }
    await page.close();
  }
});

// O rótulo quebra linha em vez de cortar. Com 200px sobram 156px para o texto
// depois do recuo e do respiro, e nomes de 163px para cima dobravam a linha a
// 1920px, onde as colunas de mês têm centenas de píxeis parados.
test('PROJEÇÃO desktop: o nome de categoria mais longo cabe em uma linha na grade', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const [viewport, sidebar] of [[1920, 220], [1440, 220], [1280, 52]]) {
    const page = await browser.newPage({ viewport: { width: viewport, height: 1000 } });
    await renderForecast(page, { realCss: true, longNames: true, sidebar });
    await expandirGrade(page);

    const alturas = await page.locator('.grade-c-lbl').evaluateAll(cells => cells
      .filter(cell => cell.getClientRects().length)
      .map(cell => ({ nome: cell.textContent.trim(), altura: Math.round(cell.getBoundingClientRect().height) })));
    assert.ok(alturas.some(a => a.nome === CATEGORIA_LONGA), 'o cenário precisa do nome mais longo');
    const menor = Math.min(...alturas.map(a => a.altura));
    assert.deepEqual(alturas.filter(a => a.altura > menor + 1), [],
      `@${viewport}px/sidebar ${sidebar}: rótulo de categoria em mais de uma linha`);
    await page.close();
  }
});

// O fixture padrão tem 6 meses, mas a visualização completa tem 12. A grade só
// existia dentro de rolagem horizontal e o caso completo não era exercitado. Aqui a
// grade é montada com 12 colunas contra o CSS de verdade, na largura de
// conteúdo que um desktop de 1280 oferece com a sidebar aberta (963px).
test('PROJEÇÃO: grade de 12 meses cabe sem rolagem horizontal no desktop', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const { gradeCellHtml } = require('../web/components.js');

  // Valores sintéticos de magnitudes variadas; a célula sai do mesmo
  // `gradeCellHtml` que a Projeção usa, não de uma cópia do formato.
  const vals = [8295000, -2389016, 1638000, -13912150, 230300, -1995000,
                8330000, -2886100, 690900, -7863800, 388500, -538230];
  const meses = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun',
                 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const linha = lbl => `<div class="grade-row"><div class="grade-lbl">${lbl}</div>`
    + vals.map(v => gradeCellHtml(v, 'signed', '')).join('')
    + '</div>';

  // 1366 e 1385 com a sidebar aberta são os dois limiares do rótulo (1083px e
  // 1102px de container): onde cada degrau começa a valer é onde a folga é menor.
  for (const [viewport, sidebar] of [[1280, 220], [1366, 220], [1385, 220], [1440, 220], [1920, 220], [1280, 52]]) {
    const page = await browser.newPage({ viewport: { width: viewport, height: 900 } });
    await page.setContent(`<html><body>
      <div style="display:flex"><aside style="width:${sidebar}px;flex:none"></aside>
      <main class="db-main"><div class="db-scroll"><div class="db-inner">
      <div id="fc-grade" class="grade-host"><div class="card grade-card"><div class="tscroll" style="--stick:140px">
      <div class="grade" style="grid-template-columns:var(--grade-lbl) repeat(12, minmax(66px, auto))">
        <div class="grade-row grade-row--hdr"><div class="grade-lbl"></div>
        ${meses.map(m => `<div class="grade-th">${m}/26</div>`).join('')}</div>
        ${linha('💰 Receita')}${linha('🏠 Custos fixos')}${linha('Acumulado')}
      </div></div></div></div></div></div></main></div></body></html>`);
    await addAppCss(page);

    const { visivel, necessario } = await page.evaluate(() => {
      const sc = document.querySelector('.tscroll');
      return { visivel: sc.clientWidth, necessario: sc.scrollWidth };
    });
    assert.ok(necessario <= visivel,
      `grade de 12 meses rola ${necessario - visivel}px a ${viewport}px `
      + `(sidebar ${sidebar}px): ${necessario} necessários para ${visivel} disponíveis. `
      + 'O piso da coluna (.grade-td min-width + o minmax do track), o degrau de '
      + '--grade-lbl e o formato de gradeVal andam juntos — mexer num exige '
      + 'medir os outros.');
    await page.close();
  }
});
