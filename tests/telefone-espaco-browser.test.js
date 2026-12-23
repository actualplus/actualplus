'use strict';
require('./_setup');

/**
 * Espaço no telefone (auditoria de 07/10/2026): cada guarda trava
 * um arranjo que devolveu altura sem perder informação. Medido no motor do
 * iPhone (WebKit) a 390×844, sobre o servidor falso de tools/screenshots. Sem o
 * binário do WebKit o teste se declara pulado (padrão de design-telefone-browser).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { gotoQuiet } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT, IPAD_PRO_11_VIEWPORT } = require('../tools/screenshots/viewports.js');

const PHONE = { viewport: IPHONE_VIEWPORT, deviceScaleFactor: 2, hasTouch: true, isMobile: true };

let server;
let base;
let webkitAvailable = true;

before(async () => {
  server = createFakeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    webkitAvailable = false;
  }
});

after(() => { server.close(); });

/**
 * Abre `route` no aparelho e espera `ready`.
 * @param {any} t @param {string} route @param {string} ready
 * @param {{viewport: {width: number, height: number}, deviceScaleFactor: number, hasTouch: boolean, isMobile: boolean}} [device]
 */
async function open(t, route, ready, device = PHONE) {
  if (!webkitAvailable) {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return null;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ ...device, colorScheme: 'dark' })).newPage();
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  await gotoQuiet(page, `${base}${route}`, { timeout: 25000 }).catch(() => {});
  await page.waitForSelector(ready, { state: 'visible', timeout: 12000 });
  await page.waitForTimeout(400);
  return page;
}

/** Altura de linha única no corpo de tabela (13px × line-height + padding). */
const ONE_LINE_MAX = 34;

test('telefone · Projeção 60 dias: Data vira cabeçalho do dia e a linha cabe numa faixa', async (t) => {
  const page = await open(t, '/forecast', '#fc-projecao .dtable-row');
  if (!page) return;
  const m = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#fc-projecao .dtable-row')];
    // A fatura estimada fica de fora: nome e selo `estimada` não cabem juntos na
    // célula do telefone, e o nome quebra para não ser cortado (regra do `.dtable-row`).
    const short = rows.filter(r => r.querySelector('.txn-desc-text').textContent.trim().length <= 14
      && !r.querySelector('.fc-estimate-badge'));
    return {
      dateVisible: rows.some(r => getComputedStyle(r.children[0]).display !== 'none'),
      days: [...document.querySelectorAll('#fc-projecao .fc-prj-day')].filter(d => d.getBoundingClientRect().height > 0).length,
      shortHeights: short.map(r => Math.round(r.getBoundingClientRect().height)),
    };
  });
  assert.equal(m.dateVisible, false, 'a coluna Data some da linha no telefone');
  assert.ok(m.days > 0, 'cabeçalho do dia visível');
  assert.ok(m.shortHeights.length > 0, 'a fixture precisa de descrição curta');
  // Era 54px: a descrição atravessava a linha e os valores desciam.
  assert.ok(m.shortHeights.every(h => h <= ONE_LINE_MAX), `linhas curtas em uma faixa: ${m.shortHeights}`);
});

test('telefone · Contas: movimentação da conta em duas faixas e condições rótulo · valor', async (t) => {
  const page = await open(t, '/contas', '.acct-row');
  if (!page) return;
  await page.locator('.acct-row .acct-toggle').first().click();
  await page.locator('.acct-row.open + .txn-list .txn-row, .acct-card .txn-list .txn-row').first().waitFor();
  const m = await page.evaluate(() => {
    const row = document.querySelector('.acct-card .txn-list .txn-row');
    const box = el => el.getBoundingClientRect();
    const desc = box(row.querySelector('.txn-desc'));
    const val = box(row.querySelector('.txn-val'));
    const pair = document.querySelector('.acct-card .acct-limit-grid > div');
    return {
      valueBesideDesc: Math.abs(val.top - desc.top) < 6,
      pairInline: pair ? Math.abs(box(pair.children[0]).top - box(pair.children[1]).top) < 6 : null,
    };
  });
  assert.equal(m.valueBesideDesc, true, 'valor na faixa da descrição, não numa terceira linha');
  if (m.pairInline !== null) assert.equal(m.pairInline, true, 'rótulo e valor das condições na mesma linha');
});

test('telefone · Contas: seção Investimentos leva o selo Beta e a ressalva escrita', async (t) => {
  const page = await open(t, '/contas', '#cnt-investments .acct-sec-hd');
  if (!page) return;
  assert.equal((await page.locator('#cnt-investments .acct-sec-hd .beta-tag').innerText()).trim(), 'Beta');
  await page.locator('#cnt-investments .acct-sec-hd').click();
  const note = page.locator('#cnt-investments .acct-beta-note');
  await note.waitFor();
  assert.match(await note.innerText(), /Pluggy.*teste.*divergir/s);
});

test('telefone · Mercado: bloco que sobra sozinho ocupa a linha inteira', async (t) => {
  const page = await open(t, '/mercado', '.mkt-tile');
  if (!page) return;
  const m = await page.evaluate(() => [...document.querySelectorAll('.mkt-board')].map(board => {
    const tiles = [...board.children];
    const last = tiles.at(-1);
    return { odd: tiles.length % 2 === 1, lastW: Math.round(last.getBoundingClientRect().width), boardW: board.clientWidth };
  }));
  const odd = m.filter(b => b.odd);
  assert.ok(odd.length > 0, 'a fixture precisa de um grupo ímpar (Inflação ou Câmbio)');
  for (const b of odd) assert.equal(b.lastW, b.boardW, 'sem meia linha vazia');
});

test('telefone · Plano: grupos de categoria formam uma lista contínua', async (t) => {
  const page = await open(t, '/plano', '.cat-group');
  if (!page) return;
  const gaps = await page.evaluate(() => [...document.querySelectorAll('.cat-group-grid')].flatMap(grid => {
    const groups = [...grid.children];
    return groups.slice(1).map((g, i) => Math.round(g.getBoundingClientRect().top - groups[i].getBoundingClientRect().bottom));
  }));
  assert.ok(gaps.length > 0);
  assert.ok(gaps.every(gap => gap === 0), `sem vão entre grupos: ${gaps}`);
});

test('iPad Pro 11 em retrato: sidebar nasce recolhida; a escolha do usuário vence', async (t) => {
  const IPAD = { viewport: IPAD_PRO_11_VIEWPORT, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
  const page = await open(t, '/plano', '.cat-group', IPAD);
  if (!page) return;
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('sidebar-collapsed')), true);
  // O botão só existe para quem está perto: o primeiro toque na divisória o mostra.
  await page.touchscreen.tap(52, IPAD_PRO_11_VIEWPORT.height / 2);
  await page.locator('#btn-sidebar-toggle').tap();
  await page.waitForFunction(() => !document.documentElement.classList.contains('sidebar-collapsed'));
  await page.reload({ waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForSelector('.cat-group', { state: 'visible' });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('sidebar-collapsed')), false,
    'aberta pelo usuário, continua aberta na próxima página');
});
