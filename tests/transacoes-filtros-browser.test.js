'use strict';
require('./_setup');

/**
 * Filtros de Transações recolhidos no telefone, medidos na PÁGINA REAL.
 *
 * Em linha, a barra quebrava em 4 linhas e ocupava 192px no iPhone (WebKit,
 * 390px) antes do primeiro lançamento. No telefone só a busca, o botão
 * "Filtros" e a contagem ficam à vista; o resto abre sob demanda. No desktop a
 * barra continua inteira e o botão não existe.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');


/** Abre /transacoes do servidor falso no motor pedido. */
async function openTransacoes(t, engine, contextOptions, payload) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = engine === 'webkit'
    ? await launchShared(webkit, { headless: true })
    : await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const context = await browser.newContext({ colorScheme: 'dark', ...contextOptions });
  const page = await context.newPage();
  if (payload) {
    await page.route('**/api/transacoes?*', route => route.fulfill({
      json: { ok: true, transactions: payload, reviewCounts: { category: 0, payee: 0 } },
    }));
  }
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  try {
    await gotoQuiet(page, `http://127.0.0.1:${port}/transacoes`, { timeout: 25000 });
  } catch { /* o load já ocorreu; o waitForSelector abaixo é quem decide */ }
  await page.waitForSelector('#trx-content', { state: 'visible', timeout: 15000 });
  return page;
}

/** Sem WebKit instalado o teste se declara pulado — CI sem WebKit não fica vermelha. */
async function webkitAvailable(t) {
  try {
    await (await launchShared(webkit, { headless: true })).close();
    return true;
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return false;
  }
}

test('telefone (WebKit): filtros nascem recolhidos em uma linha de busca + "Filtros"', async t => {
  if (!await webkitAvailable(t)) return;
  const page = await openTransacoes(t, 'webkit', { viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });

  assert.equal(await page.locator('#f-search').isVisible(), true, 'a busca fica à vista');
  assert.equal(await page.locator('#f-toggle').isVisible(), true, 'o botão Filtros aparece');
  assert.equal(await page.locator('#f-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#f-acct').isVisible(), false, 'conta fica no painel fechado');
  assert.equal(await page.locator('.chip-tog[data-kind="out"]').isVisible(), false, 'chips no painel');
  assert.equal(await page.locator('#f-count').isVisible(), true, 'a contagem é resultado, fica à vista');
  assert.equal(await page.locator('#f-badge').isVisible(), false, '"No orçamento" é repouso, sem selo');

  const altura = await page.locator('#trx-filters').evaluate(el => el.getBoundingClientRect().height);
  assert.ok(altura <= 90, `recolhida a barra cabe em busca + contagem: ${altura}px (eram 192px)`);
});

test('telefone (WebKit): abrir o painel, filtrar e fechar deixa o selo contando', async t => {
  if (!await webkitAvailable(t)) return;
  const page = await openTransacoes(t, 'webkit', { viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
  const antes = await page.locator('.txn-row').count();

  await page.locator('#f-toggle').tap();
  assert.equal(await page.locator('#f-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#f-acct').isVisible(), true);
  assert.equal(await page.locator('#f-scope').isVisible(), true);

  await page.locator('.chip-tog[data-kind="out"]').tap();
  // Com o selo aceso (ele alarga o botão), nada do painel aberto passa da borda
  // da lista logo abaixo. A régua é a lista, não a própria barra: a barra cresce
  // junto com o conteúdo, mede zero de vazamento e corta os controles do mesmo
  // jeito — e o rolador da página esconde a sobra do scrollWidth do documento.
  const vazados = await page.evaluate(() => {
    const limite = document.getElementById('trx-list').getBoundingClientRect().right + 0.5;
    const alvos = ['#trx-filters', '#f-toggle', '.trx-fchips', '#f-acct', '#f-cat', '#f-scope'];
    return alvos.filter(sel => document.querySelector(sel).getBoundingClientRect().right > limite);
  });
  assert.deepEqual(vazados, [], 'controle passou da borda direita do conteúdo');

  await page.locator('#f-toggle').tap();

  assert.equal(await page.locator('#f-acct').isVisible(), false, 'painel fechou');
  assert.equal(await page.locator('#f-badge').textContent(), '1', 'um filtro escondido ativo');
  assert.equal(await page.locator('#f-toggle').getAttribute('aria-label'), 'Filtros, 1 ativo');
  assert.ok(await page.locator('.txn-row').count() < antes, 'o filtro escondido continua valendo');

  await page.locator('#f-toggle').tap();
  await page.locator('.chip-tog[data-kind="all"]').tap();
  assert.equal(await page.locator('#f-badge').isVisible(), false, 'de volta ao repouso, sem selo');
});

test('desktop: a barra inteira fica à vista e não há botão "Filtros"', async t => {
  const page = await openTransacoes(t, 'chromium', { viewport: { width: 1280, height: 900 } });

  assert.equal(await page.locator('#f-toggle').isVisible(), false);
  assert.equal(await page.locator('#f-acct').isVisible(), true);
  assert.equal(await page.locator('#f-scope').isVisible(), true);
  assert.equal(await page.locator('.chip-tog[data-kind="xfer"]').isVisible(), true);
});

for (const width of [320, IPHONE_VIEWPORT.width]) {
  test(`telefone (WebKit) ${width}px: selos preservam a descrição e todos os filtros cabem`, async t => {
    if (!await webkitAvailable(t)) return;
    const transactions = [
      { id: 'expense', date: '2026-06-10', amount: -90000, description: 'Pagamento de prestação mensal', accountName: 'Banco Demo', categoryName: '🏠 Moradia', currency: 'BRL', flowKind: 'despesa' },
      { id: 'off', date: '2026-06-10', amount: 10000, description: 'Movimentação da conta de investimentos', accountName: 'Corretora Demo', categoryName: null, currency: 'BRL', offBudget: true, flowKind: 'fora' },
    ];
    const page = await openTransacoes(t, 'webkit', {
      viewport: { ...IPHONE_VIEWPORT, width }, hasTouch: true, isMobile: true,
    }, transactions);
    await page.locator('#f-toggle').tap();
    await page.locator('#f-scope').selectOption('all');
    const chips = await page.locator('.trx-fchips').evaluate(el => {
      const bounds = el.getBoundingClientRect();
      return [...el.querySelectorAll('button')].map(button => {
        const rect = button.getBoundingClientRect();
        return { text: button.textContent, fits: rect.left >= bounds.left - 0.5 && rect.right <= bounds.right + 0.5 };
      });
    });
    assert.equal(chips.length, 5);
    assert.ok(chips.every(chip => chip.fits), `filtro cortado: ${JSON.stringify(chips)}`);
    await page.locator('.chip-tog[data-kind="xfer"]').tap();
    assert.equal(await page.locator('.chip-tog[data-kind="xfer"]').getAttribute('aria-pressed'), 'true');
    await page.locator('.chip-tog[data-kind="all"]').tap();

    const rows = await page.locator('.txn-row [data-txn-sheet]').evaluateAll(elements => elements.map(el => {
      const top = el.querySelector('.txn-tap-top').getBoundingClientRect();
      const sub = el.querySelector('.txn-tap-sub').getBoundingClientRect();
      const cell = el.getBoundingClientRect();
      return {
        text: el.querySelector('.txn-desc-text').textContent,
        sub: el.querySelector('.txn-tap-sub').textContent,
        height: cell.height,
        twoLines: sub.top >= top.bottom - 0.5,
        fits: sub.left >= cell.left - 0.5 && sub.right <= cell.right + 0.5,
      };
    }));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(row => row.text),
      ['Pagamento de prestação mensal', 'Movimentação da conta de investimentos']);
    for (const row of rows) {
      assert.ok(row.height >= 56, `linha de ${row.height}px`);
      assert.equal(row.twoLines, true, `metadados fora da segunda linha: ${JSON.stringify(row)}`);
      assert.equal(row.fits, true, `categoria/conta cortada: ${JSON.stringify(row)}`);
    }

    const semantics = await page.locator('#trx-list').evaluate(el => ({
      role: el.getAttribute('role'),
      groups: [...el.querySelectorAll('[role="list"]')].map(group => ({
        children: [...group.children].map(child => child.getAttribute('role')),
      })),
    }));
    assert.equal(semantics.role, 'region');
    assert.ok(semantics.groups.length > 0);
    assert.ok(semantics.groups.every(group => group.children.every(role => role === 'listitem')),
      'cabeçalhos de data não podem ser filhos de uma lista ARIA');
  });
}

test('ponto verde do mês em andamento tem legenda no tooltip e no rótulo acessível', async t => {
  const page = await openTransacoes(t, 'chromium', { viewport: { width: 1440, height: 900 } });
  const dot = page.locator('#trx-head .month-live');
  assert.equal(await dot.count(), 1, 'mês corrente sem o ponto verde');
  const legend = await dot.getAttribute('data-tooltip');
  assert.match(legend, /mês em andamento/i);
  assert.equal(await dot.getAttribute('aria-label'), legend);
  await dot.hover();
  await page.locator('#js-tooltip').waitFor({ state: 'visible' });
  assert.match(await page.locator('#js-tooltip').innerText(), /mês em andamento/i);
});
