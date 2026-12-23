'use strict';
require('./_setup');

/**
 * Layout do card "Orçado vs Realizado" (Relatórios) no CSS de verdade.
 *
 * O defeito que este arquivo trava: `--cols-lg` é ligado por
 * `@media (min-width:1024px)` — a MESMA media query que parte
 * `.rel-charts-grid` em duas colunas. O template largo entrava em vigor
 * exatamente onde o card ENCOLHE. A 1024px com a sidebar aberta a linha tem
 * 331px e o `repeat(3, 124px)` pedia 390px: a coluna Mês colapsava a 0px e o Δ
 * — a conclusão da tabela — saía cortado pela borda do card como `+R$ 1.5`,
 * sem scrollbar nenhuma avisando.
 *
 * Por isso o markup vem de `renderOrcadoRealizado` REAL, não de uma cópia do
 * template aqui: medir layout sobre uma cópia é como um `--cols-lg` errado
 * sobrevive — a cópia continua passando depois de a produção mudar.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness.js');
const { loadRelatorios } = require('./_relatorios-harness.js');

// Valores sintéticos de cinco dígitos exercitam a compactação em larguras
// estreitas.
const MESES = [
  { label: 'Mar/26', fixedBudgeted: 8295000, guiltFreeBudgeted: 0, fixedSpent: 9389016, guiltFreeSpent: 0, otherSpent: 0 },
  { label: 'Abr/26', fixedBudgeted: 9012150, guiltFreeBudgeted: 0, fixedSpent: 8391215, guiltFreeSpent: 0, otherSpent: 0 },
  { label: 'Mai/26', fixedBudgeted: 8330000, guiltFreeBudgeted: 0, fixedSpent: 9886100, guiltFreeSpent: 0, otherSpent: 0 },
  { label: 'Jun/26', fixedBudgeted: 7863800, guiltFreeBudgeted: 0, fixedSpent: 7388500, guiltFreeSpent: 0, otherSpent: 0 },
  { label: 'Jul/26', fixedBudgeted: 8938230, guiltFreeBudgeted: 0, fixedSpent: 9169384, guiltFreeSpent: 0, otherSpent: 0 },
  { label: 'Ago/26', fixedBudgeted: 1342000, guiltFreeBudgeted: 0, fixedSpent: 1287654, guiltFreeSpent: 0, otherSpent: 0 },
];

/** Markup de produção do card. */
function cardHtml() {
  const { api, host } = loadRelatorios();
  api.renderOrcadoRealizado(MESES);
  return host.innerHTML;
}

/**
 * Monta a página com o shell real: a sidebar decide a largura disponível, e
 * `.rel-charts-grid` é quem coloca o card em meia largura a partir de 1024px.
 * Os cards vizinhos são placeholders — o que importa é a grade ter 2 colunas.
 */
async function montar(page, { sidebar, html }) {
  await page.setContent(`<html><body>
    <div style="display:flex">
      <aside style="width:${sidebar}px;flex:none"></aside>
      <main class="db-main"><div class="db-scroll"><div class="db-inner">
        <p class="sec-label">Histórico · 12 meses fechados</p>
        <div class="rel-charts-grid">
          <div>${html}</div>
          <div><div class="card chart-card"></div></div>
          <div><div class="card chart-card"></div></div>
          <div><div class="card chart-card"></div></div>
        </div>
      </div></div></main>
    </div></body></html>`);
  await addAppCss(page);
}

// As larguras não são redondas por acaso: 1024 é onde .rel-charts-grid vira
// duas colunas (o pior caso), 1100/1200 são a banda em que o card segue
// estreito, e 1280+ é onde ele volta a ter folga. A sidebar entra nas duas
// posições porque colapsá-la muda a largura disponível na MESMA janela.
const LARGURAS = [
  [1024, 220], [1100, 220], [1200, 220], [1280, 220], [1440, 220], [1920, 220],
  [1024, 52], [1280, 52],
  [390, 0], [768, 0], [900, 220],
];

test('RELATÓRIOS · Orçado vs Realizado: nada transborda o card em nenhuma largura', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const html = cardHtml();

  for (const [viewport, sidebar] of LARGURAS) {
    const page = await browser.newPage({ viewport: { width: viewport, height: 900 } });
    await montar(page, { sidebar, html });
    await assertNoOverflow(page, { label: `Orçado vs Realizado @${viewport}px/sidebar ${sidebar}` });
    await page.close();
  }
});

test('RELATÓRIOS · Orçado vs Realizado: a coluna Mês nunca colapsa', async t => {
  // `minmax(0,1fr)` no primeiro track parece inofensivo — e é, enquanto sobra
  // espaço. Quando os tracks de dinheiro somam mais que a linha, o 1fr resolve
  // para ZERO e o rótulo da linha desaparece inteiro. Piso medido: "Mar/26"
  // mede 38px; 52px é o mesmo valor que --cols já usava.
  const MIN = 38;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const html = cardHtml();

  for (const [viewport, sidebar] of LARGURAS) {
    const page = await browser.newPage({ viewport: { width: viewport, height: 900 } });
    await montar(page, { sidebar, html });

    const medida = await page.evaluate(() => {
      const row = document.querySelector('.dtable-row');
      const tracks = getComputedStyle(row).gridTemplateColumns
        .split(' ').map(t => Math.round(parseFloat(t)));
      return {
        mes: tracks[0],
        somaTracks: tracks.reduce((a, b) => a + b, 0) + parseFloat(getComputedStyle(row).columnGap) * (tracks.length - 1),
        linha: Math.round(row.getBoundingClientRect().width),
        texto: (row.firstElementChild.textContent || '').trim(),
      };
    });

    assert.ok(medida.mes >= MIN,
      `@${viewport}px/sidebar ${sidebar}: coluna Mês com ${medida.mes}px (mínimo ${MIN}px) `
      + `para «${medida.texto}» — o rótulo da linha some e as linhas ficam sem identidade`);
    assert.ok(medida.somaTracks <= medida.linha + 1,
      `@${viewport}px/sidebar ${sidebar}: os tracks somam ${medida.somaTracks}px numa linha de `
      + `${medida.linha}px — a última coluna é cortada pela borda do card`);
    await page.close();
  }
});
