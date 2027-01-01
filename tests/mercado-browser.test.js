'use strict';
// @ts-check
require('./_setup');

/**
 * Página Mercado no shell real (fake server + CSS).
 *
 * O que este arquivo trava: a página revela sem erro, o quadro macro puro tem
 * um cartão por indicador do catálogo (mensal + 12m para IPCA/INPC), fonte/competência,
 * sparkline acessível, a cotação que o clique inverte e nenhum cruzamento com contas.
 *
 * **O mobile roda em WebKit, não Chromium** (o app é usado só pelo iPhone; ver
 * CLAUDE.md). Sem o binário, o caso se declara pulado em vez de falhar — CI sem
 * WebKit não fica vermelha.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
// Require concatenado (convenção de tests/frontend-pages-smoke.test.js): o
// caminho literal puxaria o gerador para dentro do programa do tsc.
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { DEMO_NOW, chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { SERIES_KEYS } = require('../integrations/bcb/series.js');

const TILES = SERIES_KEYS.length;

/** Asserções comuns a qualquer viewport/motor. @param {import('playwright').Page} page @param {string} where */
async function assertMercado(page, where) {
  assert.equal(await page.locator('.mkt-tile').count(), TILES, `${where}: tiles`);
  const sparks = page.locator('.mkt-spark');
  assert.equal(await sparks.count(), TILES, `${where}: sparklines`);
  for (let i = 0; i < await sparks.count(); i++) {
    assert.equal(await sparks.nth(i).getAttribute('role'), 'img', `${where}: spark ${i} sem role`);
    assert.match(await sparks.nth(i).getAttribute('aria-label') ?? '', /Histórico de \d+ meses, de \S+ de \d{4} a \S+ de \d{4}/,
      `${where}: o nome acessível diz a janela real da série, não um "12 meses" fixo`);
  }
  // D4: a janela da sparkline é visível, nas pontas do eixo, e bate com o nome acessível.
  const axes = page.locator('.mkt-spark-axis');
  assert.equal(await axes.count(), TILES, `${where}: pontas do eixo`);
  for (let i = 0; i < await axes.count(); i++) {
    assert.match(await axes.nth(i).innerText(), /^[A-Z][a-zç]{2}\/\d{2}\s+[A-Z][a-zç]{2}\/\d{2}$/, `${where}: eixo ${i}`);
  }
  // Um ponto por leitura desenhada, cada um com período e valor no tooltip.
  const selicMarks = page.locator('#indicador-selic .mkt-spark-hit');
  const selicDots = await selicMarks.count();
  assert.ok(selicDots >= 2, `${where}: sparkline sem pontos`);
  assert.equal(await page.locator('#indicador-selic .mkt-spark-dot').count(), selicDots);
  assert.match(await selicMarks.last().getAttribute('data-tooltip') ?? '',
    /^\d{2}\/\d{2}\/\d{4} · [\d,]+% a\.a\.$/, `${where}: tooltip do ponto diário`);
  // A sparkline é aria-hidden; a tabela <details> é a leitura acessível dos
  // mesmos pontos, com uma linha por marca.
  assert.equal(await page.locator('.mkt-tile details.mkt-points').count(), TILES, `${where}: tabela de pontos`);
  assert.equal(await page.locator('#indicador-selic details.mkt-points tbody tr').count(), selicDots,
    `${where}: uma linha por ponto desenhado`);
  assert.match(await page.locator('#indicador-ipca .mkt-spark-hit').last().getAttribute('data-tooltip') ?? '',
    /^\d{2}\/\d{2}\/\d{4} · [\d,]+% no mês$/, `${where}: tooltip do ponto mensal`);
  // A camada é aria-hidden: ponto de gráfico não vira parada de Tab.
  assert.equal(await page.locator('.mkt-spark-hit[tabindex]').count(), 0, `${where}: ponto focável`);
  const body = await page.locator('body').innerText();
  assert.ok(!/NaN|undefined/.test(body), `${where}: imprimiu NaN/undefined`);
  // A unidade misturada geraria 1375% — a regra é razão, não pontos.
  assert.ok(!/1\.?3\d{3}%|137\d%/.test(body), `${where}: percentual em pontos`);
  assert.match(body, /juros e crédito/i);
  assert.match(body, /inflação/i);
  assert.match(body, /câmbio/i);
  assert.doesNotMatch(body, /onde isso toca sua carteira|Cartão Dólar USD|Financiamento Exemplo/i);
  assert.match(await page.locator('#indicador-ipca').innerText(), /IPCA · mensal[\s\S]*0,24%/);
  assert.match(await page.locator('#indicador-inpc').innerText(), /INPC · mensal[\s\S]*0,26%/);
  // Série mensal lida hoje (fixture) traz a variação; a que não foi, nenhuma.
  assert.match(await page.locator('#indicador-ipca12 .mkt-dt').innerText(), /▼0,22 p\.p\./, `${where}: IPCA lido hoje`);
  assert.equal(await page.locator('#indicador-poupanca .mkt-dt').innerText(), 'estável', `${where}: poupança sem leitura nova hoje`);
  assert.match(await page.locator('#indicador-cdi .mkt-meta').innerText(), /^Referência \d{2}\/\d{2}/, `${where}: CDI usa referência, não vigência`);
  assert.doesNotMatch(await page.locator('#indicador-cdi .mkt-meta').innerText(), /Vigente desde/);
  assert.match(await page.locator('#indicador-ipca12 .mkt-val').innerText(), /4,22%\s*em 12 meses/, `${where}: IPCA 12 meses com unidade`);
  assert.match(await page.locator('#indicador-cdi details.mkt-points').textContent(), /01\/06\/2025[^\d]*10,40% a\.a\./, `${where}: histórico com data completa e duas casas`);
  assert.match(await page.locator('#indicador-tr .mkt-meta').innerText(), /Referência \d{2}\/\d{2}/, `${where}: a TR é diária`);
  assert.equal(await page.locator('.mkt-group').count(), 4);
  // Criptomoedas: única seção sem fonte oficial — a nota diz a fonte, cada
  // cartão diz a hora da leitura e a variação diz a base (24 horas).
  const cripto = page.locator('#mkt-group-cripto');
  assert.equal(await cripto.locator('.mkt-tile').count(), 4, `${where}: BTC, ETH, XMR e XRP`);
  assert.match(await cripto.locator('.mkt-note').innerText(), /Não é cotação oficial\.\s+Fonte: CoinGecko\.$/);
  assert.equal(await cripto.locator('.mkt-note').evaluate(el => getComputedStyle(el).maxWidth), 'none',
    `${where}: a nota curta usa o espaço da seção`);
  assert.notEqual(await page.locator('.mkt-foot').evaluate(el => getComputedStyle(el).maxWidth), 'none',
    `${where}: a explicação longa preserva a largura de leitura`);
  // O crédito à fonte é um link, e abre fora do app.
  const fonte = cripto.locator('.mkt-note a');
  assert.deepEqual(await fonte.evaluate(a => [a.textContent, a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]),
    ['CoinGecko', 'https://www.coingecko.com/', '_blank', 'noopener'], `${where}: crédito à fonte`);
  assert.match(await fonte.evaluate(a => getComputedStyle(a).textDecorationLine), /underline/, `${where}: link no meio do texto não se distingue só pela cor`);
  assert.equal(await page.locator('.mkt-note').count(), 1, `${where}: as seções oficiais não levam nota`);
  assert.match(await page.locator('#indicador-btc .mkt-val').innerText(), /^R\$\s416\.944$/, `${where}: sem centavos`);
  assert.match(await page.locator('#indicador-btc .mkt-dt').innerText(), /^▲1,1% em 24h$/);
  assert.match(await page.locator('#indicador-xmr .mkt-meta').innerText(), /Leitura \d{2}\/\d{2},? \d{2}:\d{2}/);
  // A fonte não se repete no cartão: fica no tooltip do "i".
  assert.doesNotMatch(await page.locator('#indicador-xmr .mkt-meta').innerText(), /BCB SGS|CoinGecko/);
  assert.match(await page.locator('#indicador-xmr .mkt-meta .mkt-src').getAttribute('data-tooltip'), /CoinGecko/);
  // A variação diz o período a que se refere.
  assert.equal(await page.locator('#indicador-ipca12 .mkt-dt-when').innerText(), 'em 30 dias');
  assert.equal(await page.locator('#indicador-tr .mkt-dt-when').innerText(), 'no dia');
  assert.doesNotMatch(await page.locator('#mkt-head').innerText(), /oficiais/i, `${where}: o cabeçalho não chama a página inteira de oficial`);
  assert.match(await page.locator('#mkt-foot').innerText(), /Juros, inflação e câmbio vêm de fontes oficiais/);
  // `.prv` é só dinheiro — o percentual fica visível (mesma lei das outras páginas).
  const prvBad = await page.evaluate(() => {
    for (const el of document.querySelectorAll('.prv')) {
      const txt = el.textContent || '';
      if (txt.includes('%')) return txt.trim().slice(0, 40);
    }
    return null;
  });
  assert.equal(prvBad, null, `${where}: .prv com percentual`);
  await assertNoOverflow(page, { label: `mercado ${where}` });

  // Cabeçalho sem mês: título estático no slot esquerdo, sem eyebrow
  // redundante e sem manchete — uma palavra-título à direita lia como um
  // segundo título (revisão de design de 09/2026).
  const head = await page.locator('#mkt-head').boundingBox();
  const title = await page.locator('#mkt-head .phead-month').boundingBox();
  assert.ok(head && title, `${where}: cabeçalho incompleto`);
  assert.ok(title.x <= head.x + 1, `${where}: título fora da borda esquerda`);
  assert.equal(await page.locator('#mkt-head .phead-val').count(), 0,
    `${where}: manchete no Mercado`);
  assert.equal(await page.locator('#mkt-head .phead-lbl').count(), 0,
    `${where}: eyebrow redundante no Mercado`);
}

/**
 * Dedo no iPhone: tocar num ponto mostra o tooltip dele, arrastar troca para o
 * ponto sob o dedo, soltar esconde. Os eventos de toque são despachados no
 * elemento com as coordenadas reais (o Playwright não arrasta toque no WebKit).
 * @param {import('playwright').Page} page
 */
/**
 * Guarani e peso valem frações de centavo: o cartão cota por mil unidades e o
 * clique inverte a leitura (unidades por real) — valor, seta e gráfico juntos.
 * @param {import('playwright').Page} page @param {string} where @param {'click'|'tap'} gesture
 */
async function assertFlip(page, where, gesture) {
  const tile = page.locator('#indicador-guarani');
  const value = tile.locator('.mkt-val');
  // O número e a unidade são dois elementos sem espaço entre eles (a folga é do CSS).
  const squash = (/** @type {string} */ raw) => raw.replace(/\s+/g, '');
  const text = async () => squash(await value.innerText());
  assert.equal(await text(), squash('R$ 0,88 por mil guaranis'), `${where}: cotação por mil`);
  assert.equal(await tile.locator('.mkt-dt').innerText(), '▲0,5%');
  assert.equal(await tile.locator('.mkt-flip').innerText(), 'Ver em guaranis por real');
  assert.equal(await page.locator('.mkt-flip').count(), 2, `${where}: só guarani e peso invertem`);

  // Clique no corpo do cartão (o rótulo), não no botão.
  await tile.locator('.mkt-lbl')[gesture]();
  assert.equal(await text(), squash('1.138 guaranis por real'), `${where}: leitura invertida`);
  assert.equal(await tile.locator('.mkt-dt').innerText(), '▼0,5%', `${where}: a seta inverte com o número`);
  assert.equal(await tile.locator('.mkt-flip').innerText(), 'Ver em reais por mil guaranis');
  assert.match(await tile.locator('.mkt-spark-hit').last().getAttribute('data-tooltip') ?? '', /1\.138 guaranis por real$/);
  assert.equal(await tile.locator('.mkt-val.prv').count(), 1,
    `${where}: a leitura invertida é dinheiro para a máscara de privacidade`);
  assert.equal(squash(await page.locator('#indicador-pesoArgentino .mkt-val').innerText()),
    squash('R$ 3,29 por mil pesos'), `${where}: o outro cartão não muda`);

  // A escolha é do aparelho: sobrevive a recarregar a página.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#mkt-content').waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await text(), squash('1.138 guaranis por real'), `${where}: escolha lembrada`);

  // O botão é o caminho do teclado, e o foco fica nele depois do redesenho.
  await tile.locator('.mkt-flip').focus();
  await page.keyboard.press('Enter');
  assert.equal(await text(), squash('R$ 0,88 por mil guaranis'), `${where}: volta pela tecla`);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-flip')), 'guarani', `${where}: foco no botão`);
  await assertNoOverflow(page, { label: `mercado invertido ${where}` });
}

async function assertTouchScrub(page) {
  const hits = page.locator('#indicador-selic .mkt-spark-hit');
  await hits.first().scrollIntoViewIfNeeded();
  const center = async (/** @type {number} */ i) => {
    const box = await hits.nth(i).boundingBox();
    assert.ok(box, `ponto ${i} sem caixa`);
    return { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
  };
  const tip = page.locator('#js-tooltip');
  const touch = async (/** @type {string} */ type, /** @type {{clientX:number, clientY:number}} */ at) => {
    const init = type === 'touchend' ? { touches: [], changedTouches: [{ identifier: 1, ...at }] }
      : { touches: [{ identifier: 1, ...at }], changedTouches: [{ identifier: 1, ...at }] };
    await hits.first().dispatchEvent(type, init);
  };
  await touch('touchstart', await center(0));
  assert.equal(await tip.textContent(), await hits.first().getAttribute('data-tooltip'), 'toque: tooltip do 1º ponto');
  const last = (await hits.count()) - 1;
  await touch('touchmove', await center(last));
  assert.equal(await tip.textContent(), await hits.nth(last).getAttribute('data-tooltip'), 'arrasto: tooltip do ponto sob o dedo');
  assert.equal(await page.locator('#indicador-selic .tip-active').count(), 1);
  assert.equal(await hits.nth(last).evaluate(el => el.classList.contains('tip-active')), true);
  await touch('touchend', await center(last));
  assert.equal(await tip.evaluate(el => el.classList.contains('visible')), false, 'soltar esconde o tooltip');
  assert.equal(await page.locator('.tip-active').count(), 0);
}

test('MERCADO: desktop em Chromium, mobile em WebKit, sem overflow', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;

  const desktop = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => desktop.close());
  {
    const page = await desktop.newPage({ viewport: { width: 1920, height: 1080 } });
    /** @type {string[]} */ const errors = [];
    page.on('pageerror', error => errors.push(`1920×1080: ${error.message}`));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(`1920×1080 (console): ${message.text()}`);
    });
    await page.clock.setFixedTime(DEMO_NOW);
    await page.goto(`http://127.0.0.1:${port}/mercado`, { waitUntil: 'domcontentloaded' });
    await page.locator('#mkt-content').waitFor({ state: 'visible', timeout: 15000 });
    await assertMercado(page, '1920×1080');
    // Mouse sobre um ponto: tooltip com o texto dele, e o ponto cresce.
    const hit = page.locator('#indicador-selic .mkt-spark-hit').nth(1);
    await hit.hover();
    await page.locator('#js-tooltip.visible').waitFor({ timeout: 2000 });
    assert.equal(await page.locator('#js-tooltip').textContent(), await hit.getAttribute('data-tooltip'));
    assert.equal(await page.locator('#indicador-selic .tip-active').count(), 1, '1920×1080: ponto ativo');
    await assertFlip(page, '1920×1080', 'click');
    assert.deepEqual(errors, [], '1920×1080: erros de JS');
    await page.close();
  }

  // Mobile: WebKit (motor do iPhone). Skip se o binário não estiver instalado.
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const mobile = await launchShared(webkit, { headless: true });
  t.after(() => mobile.close());
  {
    const page = await mobile.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
    /** @type {string[]} */ const errors = [];
    page.on('pageerror', error => errors.push(`390×844: ${error.message}`));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(`390×844 (console): ${message.text()}`);
    });
    await page.clock.setFixedTime(DEMO_NOW);
    await page.goto(`http://127.0.0.1:${port}/mercado`, { waitUntil: 'domcontentloaded' });
    await page.locator('#mkt-content').waitFor({ state: 'visible', timeout: 15000 });
    await assertMercado(page, '390×844 WebKit');
    await assertTouchScrub(page);
    await assertFlip(page, '390×844 WebKit', 'tap');
    assert.deepEqual(errors, [], '390×844: erros de JS');
    await page.close();
  }
});

// Sem leitura nenhuma, o carimbo "Atualizado" sem data e dezoito travessões não
// dizem o que aconteceu; com leitura parcial, o cartão em falta precisa se
// nomear em vez de só mostrar "—".
test('MERCADO: estado vazio localizado e indicador indisponível nomeado', async t => {
  const fixtures = require('../tools/screenshots/fixtures.js');
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const vazio = { ...fixtures, mercado: { ...fixtures.mercado, updatedAt: null, series: {} } };
  const serverVazio = createFakeServer(vazio);
  await new Promise(resolve => serverVazio.listen(0, '127.0.0.1', resolve));
  t.after(() => { serverVazio.closeAllConnections?.(); serverVazio.close(); });
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.clock.setFixedTime(DEMO_NOW);
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (serverVazio.address()).port}/mercado`, { waitUntil: 'domcontentloaded' });
    await page.locator('#mkt-content').waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await page.locator('.mkt-tile').count(), 0, 'sem leitura não desenha dezoito travessões');
    assert.equal(await page.locator('#mkt-board .empty').innerText(), 'Nenhuma leitura do mercado disponível ainda.');
    assert.equal(await page.locator('#mkt-head .phead-ctx').isVisible(), false, 'carimbo sem data não aparece');
    assert.doesNotMatch(await page.locator('#mkt-head').innerText(), /Atualizado/);
    await page.close();
  }

  const serieParcial = { ...fixtures.mercado.series };
  delete serieParcial.dolar;
  const parcial = { ...fixtures, mercado: { ...fixtures.mercado, series: serieParcial } };
  const serverParcial = createFakeServer(parcial);
  await new Promise(resolve => serverParcial.listen(0, '127.0.0.1', resolve));
  t.after(() => { serverParcial.closeAllConnections?.(); serverParcial.close(); });
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.clock.setFixedTime(DEMO_NOW);
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (serverParcial.address()).port}/mercado`, { waitUntil: 'domcontentloaded' });
    await page.locator('#mkt-content').waitFor({ state: 'visible', timeout: 15000 });
    const dolar = page.locator('#indicador-dolar');
    assert.equal(await dolar.locator('.mkt-val').innerText(), '—');
    assert.match(await dolar.locator('.mkt-meta').innerText(), /Indisponível/);
    assert.match(await page.locator('#mkt-head').innerText(), /Atualizado/);
    await page.close();
  }
});

test('MERCADO desktop: grupo de cinco indicadores não deixa card órfão e responde à largura do contêiner', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 1200, height: 900 }, { width: 1024, height: 900 }, { width: 1920, height: 1080 }]) {
    const page = await browser.newPage({ viewport });
    await page.clock.setFixedTime(DEMO_NOW);
    await page.goto(`http://127.0.0.1:${port}/mercado`, { waitUntil: 'domcontentloaded' });
    await page.locator('#mkt-content').waitFor({ state: 'visible', timeout: 15000 });
    const grupos = await page.evaluate(() => [...document.querySelectorAll('.mkt-board')]
      .filter(board => board.querySelectorAll('.mkt-tile').length === 5)
      .map(board => {
        const tiles = [...board.querySelectorAll('.mkt-tile')].map(el => el.getBoundingClientRect());
        const colunas = getComputedStyle(board).gridTemplateColumns.split(' ').filter(Boolean).length;
        const linhas = [...new Set(tiles.map(r => Math.round(r.top)))];
        const ultima = tiles.filter(r => Math.round(r.top) === linhas[linhas.length - 1]);
        return {
          colunas,
          ultimaLinha: ultima.length,
          larguraUltima: ultima.length === 1 ? ultima[0].width : null,
          larguraBoard: board.getBoundingClientRect().width,
        };
      }));
    assert.ok(grupos.length >= 1, `${viewport.width}px: nenhum grupo de cinco para medir`);
    for (const grupo of grupos) {
      if (grupo.colunas === 5) {
        assert.equal(grupo.ultimaLinha, 5, `${viewport.width}px: cinco colunas com card órfão`);
      } else if (grupo.colunas === 3) {
        assert.equal(grupo.ultimaLinha, 2, `${viewport.width}px: 3 colunas com card órfão`);
      } else {
        // Abaixo de 760px a regra existente faz o último ímpar ocupar a linha
        // inteira; não é órfão nem regressão do arranjo móvel.
        assert.ok(grupo.ultimaLinha === 2
          || (grupo.ultimaLinha === 1 && Math.abs(grupo.larguraUltima - grupo.larguraBoard) <= 1),
        `${viewport.width}px: ${grupo.colunas} colunas deixaram card órfão`);
      }
    }
    await page.close();
  }
});
