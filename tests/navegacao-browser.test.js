'use strict';
require('./_setup');

/**
 * Navegação do shell (avaliação da navegação de 09/10/2026), sobre o servidor
 * falso de tools/screenshots:
 * - o sino é o único lugar dos alertas: a aba Mais, a linha da Automação e a
 *   sidebar não carregam mais o selo de propostas novas;
 * - a sidebar recolhida mantém o rótulo como nome do link, com a descrição só
 *   na dica.
 * Comportamento em Chromium.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT, IPAD_PRO_11_VIEWPORT } = require('../tools/screenshots/viewports.js');

const MAIS_TAB = 'a.mtab[href="/mais"]';
const PHONE = { viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true };

/** @param {any} t */
async function startServer(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
}

/** @param {any} t */
async function chromiumBrowser(t) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  return browser;
}

test('telefone e desktop: a navegação não tem mais selo de propostas', async t => {
  const base = await startServer(t);
  const page = await (await chromiumBrowser(t)).newPage(PHONE);
  await page.route('**/api/import-rules/status', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true,
      proposalCounts: { new: 12, conflict: 4 },
      proposalCountsByConfidence: { new: { high: 12 }, conflict: { high: 4 } },
    }) }));

  await page.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-import-rules-badge]').count(), 0, 'o shell ainda cria o selo');
  assert.equal(await page.locator(`${MAIS_TAB} .mtab-badge`).count(), 0);

  await page.locator(MAIS_TAB).click();
  await page.waitForURL(`${base}/mais`);
  assert.equal(await page.locator('a.mais-link[href="/automacao"] [data-import-rules-badge]').count(), 0);
  assert.equal(await page.locator('a.mais-link[href="/automacao"] .ir-kind').count(), 0);

  const desktop = await (await chromiumBrowser(t)).newPage({ viewport: { width: 1280, height: 800 } });
  await desktop.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded' });
  await desktop.waitForTimeout(300);
  assert.equal(await desktop.locator('.sb-item[href="/automacao"] [data-import-rules-badge]').count(), 0);
});

test('sidebar recolhida: o nome do link é o rótulo, e a dica traz rótulo e descrição', async t => {
  const base = await startServer(t);
  const page = await (await chromiumBrowser(t)).newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => { try { localStorage.setItem('actualplus-sidebar-collapsed', '1'); } catch { /* sem storage */ } });
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('sidebar-collapsed')), true);

  const link = page.getByRole('link', { name: 'Projeção', exact: true });
  assert.equal(await link.count(), 1, 'recolhida, o nome do link virou a frase da dica');
  assert.equal(await link.getAttribute('href'), '/forecast');
  assert.match(await link.getAttribute('title') || '', /^Projeção — \S/);
  // O rótulo continua fora da vista: só o ícone ocupa o item.
  const box = await page.locator('a.sb-item[href="/forecast"] .sb-label').boundingBox();
  assert.ok(box && box.width <= 1 && box.height <= 1, `rótulo visível na sidebar recolhida: ${JSON.stringify(box)}`);
});

// ─── Recolher a sidebar: ícone na divisória, só por aproximação ──────────────

const HANDLE = '#btn-sidebar-toggle';
const isCollapsed = page => page.evaluate(() => document.documentElement.classList.contains('sidebar-collapsed'));

/** Espera o ícone ficar à vista e clicável, ou invisível e fora do toque.
 * @param {any} page @param {boolean} shown @param {string} why */
async function waitHandle(page, shown, why) {
  await page.waitForFunction(([sel, want]) => {
    const cs = getComputedStyle(/** @type {Element} */ (document.querySelector(/** @type {string} */ (sel))));
    return want ? cs.opacity === '1' && cs.pointerEvents === 'auto' : cs.opacity === '0' && cs.pointerEvents === 'none';
  }, [HANDLE, shown], { timeout: 3000 }).catch(() => assert.fail(why));
}

/** Centro do ícone e borda direita da sidebar, depois de a largura assentar.
 * @param {any} page @param {number} sidebarWidth */
async function handleGeometry(page, sidebarWidth) {
  await page.waitForFunction(w => document.querySelector('.db-sidebar').getBoundingClientRect().width === w, sidebarWidth);
  return page.evaluate(sel => {
    const b = document.querySelector(sel).getBoundingClientRect();
    const svg = document.querySelector(sel + ' svg');
    return {
      cx: Math.round(b.left + b.width / 2), cy: Math.round(b.top + b.height / 2),
      divider: Math.round(document.querySelector('.db-sidebar').getBoundingClientRect().right),
      middle: Math.round(window.innerHeight / 2),
      flipped: new DOMMatrixReadOnly(getComputedStyle(svg).transform).a < 0,
    };
  }, HANDLE);
}

/** Um Y de toque numa faixa sem link, abaixo do último item da sidebar e
 * dentro da altura dela: a lista do menu cresce (o Holerite entrou no fim de
 * "Dia a dia"), e um Y fixo acaba caindo sobre um link. `elementFromPoint`
 * confere cada x usado, e a faixa precisa de folga vertical para não roçar a
 * borda de um link.
 * @param {any} page @param {number[]} xs */
async function sidebarFreeY(page, xs) {
  const found = await page.evaluate(columns => {
    const nav = /** @type {HTMLElement} */ (document.querySelector('.sb-nav'));
    const lastBottom = Math.max(...[...nav.querySelectorAll('a')].map(a => a.getBoundingClientRect().bottom));
    const navBottom = nav.getBoundingClientRect().bottom;
    const handle = document.querySelector('#btn-sidebar-toggle')?.getBoundingClientRect();
    const free = y => columns.every(x => !document.elementFromPoint(x, y)?.closest('a'))
      && (!handle || y < handle.top - 12 || y > handle.bottom + 12);
    const step = 4;
    const slack = 40;
    /** @type {number|null} */
    let start = null;
    for (let y = Math.ceil(lastBottom) + step; y + slack <= navBottom; y += step) {
      if (!free(y)) { start = null; continue; }
      start ??= y;
      if (y - start >= slack) return { y: Math.round(start + slack / 2) };
    }
    return { y: null };
  }, xs);
  assert.notEqual(found.y, null, `sem faixa sem link na sidebar para os toques em x=${xs.join(', ')}`);
  return /** @type {number} */ (found.y);
}

// Uma página só para os três: cada carga de página dispara o aquecimento do
// cache (dezenas de pedidos) e pesa nos testes de browser vizinhos. `/mais` é a
// página mais leve com o shell inteiro. Os testes rodam em ordem e cada um
// devolve a sidebar aberta.
describe('sidebar: ícone de recolher na divisória (desktop)', () => {
  /** @type {any} */
  let page;
  /** @type {any} */
  let browser;
  /** @type {any} */
  let server;

  before(async () => {
    server = createFakeServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await launchShared(chromium, chromiumLaunchOptions());
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`http://127.0.0.1:${server.address().port}/mais`, { waitUntil: 'domcontentloaded' });
  });
  after(async () => {
    await browser?.close();
    server.closeAllConnections?.();
    server.close();
  });

  test('só aparece com o ponteiro sobre a linha divisória', async () => {
    await page.mouse.move(900, 400);
    await waitHandle(page, false, 'longe da sidebar o ícone continua à vista');
    assert.equal(await page.locator(`.db-sidebar ${HANDLE}`).count(), 0, 'dentro da sidebar o ícone é cortado na divisória');

    // Sobre a sidebar, mas longe da divisória (em x = 220), não é "perto".
    await page.mouse.move(110, 300);
    await waitHandle(page, false, 'no meio da sidebar o ícone apareceu');
    await page.mouse.move(180, 300);
    await waitHandle(page, false, 'a 40px da divisória o ícone apareceu');

    for (const x of [200, 218, 221, 245]) {
      await page.mouse.move(x, 300);
      await waitHandle(page, false, `fora da linha (x=${x}) o ícone apareceu`);
    }
    await page.mouse.move(219.5, 300);
    await waitHandle(page, true, 'ponteiro sobre a divisória não mostrou o ícone');
    const open = await handleGeometry(page, 220);
    assert.deepEqual([open.cx, open.cy], [open.divider, open.middle], 'o ícone fica no centro da divisória');
    assert.equal(open.flipped, false);
    assert.equal(await page.locator(HANDLE).getAttribute('aria-label'), 'Recolher barra lateral');

    await page.mouse.move(220, 400);
    await page.mouse.move(230, 400);
    await waitHandle(page, true, 'o botão sumiu ao mover o ponteiro sobre ele');
    await page.mouse.move(260, 300);
    await waitHandle(page, false, 'além da faixa o ícone some');

    // O ponteiro que sai da janela não deixa o ícone para trás.
    await page.mouse.move(220, 300);
    await waitHandle(page, true, 'ponteiro de volta à divisória não mostrou o ícone');
    await page.dispatchEvent('html', 'pointerleave');
    await waitHandle(page, false, 'o ponteiro saiu da janela e o ícone ficou');
  });

  test('o clique recolhe e esconde o ícone; perto de novo, ele volta no outro sentido', async () => {
    await page.mouse.move(220, 300);
    await waitHandle(page, true, 'ponteiro perto da divisória não mostrou o ícone');
    await page.mouse.click(220, 400);
    assert.equal(await isCollapsed(page), true);
    await waitHandle(page, false, 'recolhida pelo clique, o ícone continua à vista');
    assert.equal(await page.evaluate(() => localStorage.getItem('actualplus-sidebar-collapsed')), '1');

    await page.mouse.move(30, 300);
    await waitHandle(page, false, 'fora da linha recolhida o ícone apareceu');
    await page.mouse.move(52, 300);
    await waitHandle(page, true, 'ponteiro perto da sidebar recolhida não mostrou o ícone');
    const closed = await handleGeometry(page, 52);
    assert.deepEqual([closed.cx, closed.cy], [closed.divider, closed.middle]);
    assert.equal(closed.flipped, true, 'recolhida, a seta aponta para fora');
    assert.equal(await page.locator(HANDLE).getAttribute('aria-label'), 'Expandir barra lateral');

    // Ao expandir, a divisória se afasta do ponteiro: o ícone some e só volta
    // quando o ponteiro chega perto dela de novo.
    await page.mouse.click(52, 400);
    assert.equal(await isCollapsed(page), false);
    await waitHandle(page, false, 'expandida pelo clique, o ícone continua à vista');
    await page.mouse.move(60, 405);
    await page.waitForTimeout(250);
    await waitHandle(page, false, 'o ícone voltou com o ponteiro quase parado');
    await page.mouse.move(120, 300);
    await waitHandle(page, false, 'o ícone voltou com o ponteiro no meio da sidebar');
    await page.mouse.move(220, 300);
    await waitHandle(page, true, 'o ponteiro chegou à divisória e o ícone não voltou');
  });

  test('aparece ao receber foco do teclado, e continua à vista depois de acionado', async () => {
    // O clique do teste anterior deixou o foco no botão; o Tab parte do documento.
    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());
    await page.mouse.move(900, 400);
    await waitHandle(page, false, 'longe da sidebar o ícone continua à vista');

    for (let i = 0; i < 40 && !(await page.evaluate(sel => document.activeElement === document.querySelector(sel), HANDLE)); i++) {
      await page.keyboard.press('Tab');
    }
    await waitHandle(page, true, 'com o foco do teclado o ícone não apareceu');
    await page.keyboard.press('Enter');
    assert.equal(await isCollapsed(page), true);
    await waitHandle(page, true, 'o foco continua no botão: ele não pode sumir de quem navega por teclado');
    await page.keyboard.press('Enter');
    assert.equal(await isCollapsed(page), false);
  });
});

test('sidebar no iPad (WebKit): o toque mostra o ícone por 3 s; escondido, ele não recebe toque', async t => {
  let browser;
  try {
    browser = await launchShared(webkit, { headless: true });
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  t.after(() => browser.close());
  const base = await startServer(t);
  const page = await browser.newPage({ viewport: IPAD_PRO_11_VIEWPORT, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await page.clock.install();
  await page.goto(`${base}/mais`, { waitUntil: 'domcontentloaded' });
  const middle = IPAD_PRO_11_VIEWPORT.height / 2;
  // O menu cresce (o Holerite entrou no fim de "Dia a dia"): o Y dos toques na
  // sidebar sai do layout — abaixo do último link, sem link em nenhum dos x
  // usados — em vez de uma coordenada fixa que o próximo item derruba.
  const inContent = /** @type {const} */ ([600, IPAD_PRO_11_VIEWPORT.height - 60]);

  assert.equal(await isCollapsed(page), true, 'iPad em retrato nasce com a sidebar recolhida');
  await waitHandle(page, false, 'sem toque o ícone está à vista');
  await page.touchscreen.tap(50, await sidebarFreeY(page, [50]));
  await waitHandle(page, false, 'toque fora da linha recolhida mostrou o ícone');

  // O primeiro toque no lugar do ícone só o mostra — o clique desse toque cai
  // no ícone, que apareceu debaixo do dedo, e não pode acioná-lo.
  await page.touchscreen.tap(52, middle);
  await waitHandle(page, true, 'o toque na divisória não mostrou o ícone');
  await page.waitForTimeout(150);
  assert.equal(await isCollapsed(page), true, 'o toque que mostrou o ícone também o acionou');
  const box = await page.locator(HANDLE).boundingBox();
  assert.ok(box && box.width >= 32 && box.height >= 32, `alvo pequeno para o dedo: ${JSON.stringify(box)}`);

  await page.touchscreen.tap(52, middle);
  await page.waitForFunction(() => !document.documentElement.classList.contains('sidebar-collapsed'), null, { timeout: 3000 })
    .catch(() => assert.fail('o toque no ícone à vista não expandiu a sidebar'));
  await waitHandle(page, false, 'expandida, o ícone continua à vista');

  // O Y vem do layout já assentado: durante a transição de largura os itens
  // ainda se movem, e o ponto tem de valer para a sidebar aberta.
  await page.waitForFunction(() => document.querySelector('.db-sidebar').getBoundingClientRect().width === 220);
  const blankY = await sidebarFreeY(page, [110, 205, 218, 220, 221, 245]);
  const midSidebar = /** @type {const} */ ([110, blankY]);
  const onDivider = /** @type {const} */ ([220, blankY]);

  // Conferido na hora, pela classe: esperar o ícone sumir passaria também com
  // o toque mostrando-o, porque ele some sozinho depois de 3 s.
  await page.touchscreen.tap(...midSidebar);
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('sidebar-near')), false,
    'o toque no meio da sidebar mostrou o ícone');

  for (const x of [205, 218, 221, 245]) {
    await page.touchscreen.tap(x, blankY);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('sidebar-near')), false,
      `toque fora da linha (x=${x}) mostrou o ícone`);
  }
  await page.touchscreen.tap(...onDivider);
  await waitHandle(page, true, 'o toque junto da divisória não mostrou o ícone');
  await page.clock.fastForward(3100);
  await waitHandle(page, false, 'três segundos depois do toque o ícone continua à vista');

  await page.touchscreen.tap(...onDivider);
  await waitHandle(page, true, 'o toque junto da divisória não mostrou o ícone');
  await page.touchscreen.tap(...inContent);
  await waitHandle(page, false, 'o toque no conteúdo não escondeu o ícone');
  assert.equal(new URL(page.url()).pathname, '/mais', 'um dos toques caiu num link');
});
