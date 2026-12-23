'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, loadWebScripts, installSharedFormatters, addAppCss } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

// Registros do sistema no navegador: só o que depende de layout ou de CSS. A
// carga, os cursores, os filtros, o ciclo de 5 s, a pausa, a privacidade e o
// teardown são testados sem navegador em sobre-logs.test.js.
const SOBRE_HTML = fs.readFileSync(
  path.join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');

const entry = (n, over = {}) => ({
  cursor: 'c' + n, at: '2026-06-12T10:00:00-03:00', day: '2026-06-12',
  time: '10:00:' + String(60 - n).padStart(2, '0'), level: 'info', source: 'actualplus',
  message: 'linha ' + n, ...over,
});
const page1 = (entries, hasMore = false) => ({ status: 200, body: { ok: true, available: true, entries, hasMore } });

/** Respostas de /api/logs saem da fila, na ordem; o que sobra responde página vazia.
 * @param {import('playwright').Page} page @param {any[]} responses */
function queueLogs(page, responses) {
  return page.evaluate((r) => { /** @type {any} */ (window).__queue = r; }, responses);
}

const logCalls = page => page.evaluate(
  () => /** @type {any} */ (window).__calls.filter(u => u.startsWith('/api/logs')));

/** Os registros moram nos Detalhes técnicos: o caminho até eles é o menu ⋯. @param {import('playwright').Page} page */
async function openDetails(page) {
  await page.click('#sb-more');
  await page.click('[data-menu="detalhes"]');
}

async function mount(browser, viewport, responses, opts = {}, { details = true } = {}) {
  const page = await browser.newPage({ viewport, ...opts });
  const now = new Date('2026-08-01T12:00:00-03:00');
  // Parado: o tempo só anda por runFor. Correndo sozinho, a demora real sob carga
  // entrava na conta e o tick de 5 s saía antes do runFor que o espera.
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  await page.setContent(`<body>${SOBRE_HTML}</body>`);
  await addAppCss(page);
  await installSharedFormatters(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__calls = [];
    w.__queue = [];
    w.__gate = null;
    w.initPullToRefresh = () => {};
    w.fetch = async (url) => {
      const u = String(url);
      w.__calls.push(u);
      if (!u.startsWith('/api/logs')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, version: '2.0.0', uptime: 60,
          syncWindows: [7, 13, 19, 22] }) };
      }
      const next = w.__queue.shift()
        || { status: 200, body: { ok: true, available: true, entries: [], hasMore: false } };
      if (next.gate) await new Promise(resolve => { w.__gate = resolve; });
      return { ok: next.status < 400, status: next.status, json: async () => next.body };
    };
  });
  await queueLogs(page, responses);
  await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
  await page.evaluate(() => { /** @type {any} */ (window).Pages.sobre.init(document.body); });
  if (details) await openDetails(page);
  return page;
}

const rows = page => page.locator('#sb-logs-list .sb-logs-row');

test('linha nova acima de quem rolou para a lista não desloca a leitura', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const many = Array.from({ length: 60 }, (_, i) => entry(i + 10));
  const fresh = [5, 6, 7, 8, 9].map(n => entry(n));
  const page = await mount(browser, { width: 1920, height: 700 }, [page1(many), page1(fresh)]);
  await rows(page).first().waitFor();
  const target = rows(page).filter({ hasText: /linha 40$/ });
  await page.evaluate(() => {
    // Como no app: #page-content tem altura fixa e quem rola é o #sb-scroll.
    document.body.style.cssText =
      'height:100vh;margin:0;display:flex;flex-direction:column;overflow:hidden';
    const row = /** @type {HTMLElement} */ ([...document.querySelectorAll('.sb-logs-msg')]
      .find(el => el.textContent === 'linha 40'));
    row.scrollIntoView({ block: 'center' });
  });
  const scrolled = await page.evaluate(
    () => /** @type {HTMLElement} */ (document.getElementById('sb-scroll')).scrollTop);
  assert.ok(scrolled > 0, 'o leitor rolou para dentro da lista');
  const before = (await target.boundingBox())?.y;
  await page.clock.runFor(5000);
  await page.waitForFunction(() => document.querySelectorAll('.sb-logs-row').length === 65);
  const after = (await target.boundingBox())?.y;
  assert.ok(before !== undefined && after !== undefined);
  assert.ok(Math.abs(after - before) <= 1, `linha 40 saiu de ${before} para ${after}`);
  await page.close();
});

test('no teto de 500 linhas a leitura não pula quando entram linhas novas', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const flat = n => entry(n, { time: '10:00:00' });
  const many = Array.from({ length: 500 }, (_, i) => flat(i + 10));
  const fresh = [5, 6, 7, 8, 9].map(flat);
  const page = await mount(browser, { width: 1920, height: 700 }, [page1(many), page1(fresh)]);
  await rows(page).first().waitFor();
  const target = rows(page).filter({ hasText: /linha 250$/ });
  await page.evaluate(() => {
    document.body.style.cssText =
      'height:100vh;margin:0;display:flex;flex-direction:column;overflow:hidden';
    const row = /** @type {HTMLElement} */ ([...document.querySelectorAll('.sb-logs-msg')]
      .find(el => el.textContent === 'linha 250'));
    row.scrollIntoView({ block: 'center' });
  });
  const before = (await target.boundingBox())?.y;
  await page.clock.runFor(5000);
  await page.waitForFunction(() => document.querySelector('.sb-logs-msg')?.textContent === 'linha 5');
  assert.equal(await rows(page).count(), 500, 'a lista continua no teto');
  const after = (await target.boundingBox())?.y;
  assert.ok(before !== undefined && after !== undefined);
  assert.ok(Math.abs(after - before) <= 2, `linha 250 saiu de ${before} para ${after}`);
  await page.close();
});

const flatEntry = (n, over = {}) => entry(n, { time: '10:00:00', ...over });

/** Monta a lista como no app (#sb-scroll rola) e entrega o scroller para o teste posicionar. */
async function mountScrollable(browser, first, fresh) {
  const page = await mount(browser, { width: 1920, height: 700 }, [page1(first), page1(fresh)]);
  await rows(page).first().waitFor();
  await page.evaluate(() => {
    document.body.style.cssText =
      'height:100vh;margin:0;display:flex;flex-direction:column;overflow:hidden';
    // Alturas inteiras: a borda só coincide exatamente com o fim da linha anterior assim.
    const css = document.createElement('style');
    css.textContent = '#sb-logs-list > * { height: 36px; box-sizing: border-box; overflow: hidden; }';
    document.head.appendChild(css);
  });
  return page;
}

/** Rola até o topo da linha da mensagem (ou do cabeçalho logo antes dela, com `header`)
 * coincidir com a borda superior do scroller. */
const alignToEdge = (page, message, header = false) => page.evaluate(({ message, header }) => {
  const sc = /** @type {HTMLElement} */ (document.getElementById('sb-scroll'));
  let el = /** @type {Element} */ ([...document.querySelectorAll('.sb-logs-msg')]
    .find(e => e.textContent === message)).closest('.sb-logs-row');
  if (header) el = el.previousElementSibling;
  // Scroll é inteiro: empurra a lista pela fração para a posição do alvo ser inteira.
  const list = /** @type {HTMLElement} */ (document.getElementById('sb-logs-list'));
  const offset = () => el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
  for (let i = 0; i < 64 && offset() % 1; i++) list.style.paddingTop = (i / 64) + 'px';
  sc.scrollTop = offset();
  return el.getBoundingClientRect().top - sc.getBoundingClientRect().top;
}, { message, header });

const scrollTopOf = page => page.evaluate(
  () => /** @type {HTMLElement} */ (document.getElementById('sb-scroll')).scrollTop);

async function expectKept(page, target, before, freshFirst, total) {
  await page.clock.runFor(5000);
  await page.waitForFunction(n => document.querySelector('.sb-logs-msg')?.textContent === n, freshFirst);
  assert.equal(await rows(page).count(), total);
  const after = (await target.boundingBox())?.y;
  assert.ok(before !== undefined && after !== undefined);
  assert.ok(Math.abs(after - before) <= 2, `linha saiu de ${before} para ${after}`);
}

test('no teto, linha alinhada à borda superior mantém a posição', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const many = Array.from({ length: 500 }, (_, i) => flatEntry(i + 10));
  const page = await mountScrollable(browser, many, [5, 6, 7, 8, 9].map(n => flatEntry(n)));
  assert.equal(await alignToEdge(page, 'linha 250'), 0, 'linha exatamente na borda');
  const target = rows(page).filter({ hasText: /linha 250$/ });
  const before = (await target.boundingBox())?.y;
  await expectKept(page, target, before, 'linha 5', 500);
  await page.close();
});

test('no teto, cabeçalho de dia na borda mantém a posição', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const many = Array.from({ length: 500 }, (_, i) =>
    flatEntry(i + 10, { day: i < 250 ? '2026-06-12' : '2026-06-11' }));
  const page = await mountScrollable(browser, many, [5, 6, 7, 8, 9].map(n => flatEntry(n)));
  const hasHeader = await page.evaluate(() => /** @type {Element} */ ([...document.querySelectorAll('.sb-logs-msg')]
    .find(el => el.textContent === 'linha 260')).closest('.sb-logs-row').previousElementSibling
    .classList.contains('sb-logs-row'));
  assert.equal(hasHeader, false, 'há um cabeçalho antes da linha 260');
  assert.equal(await alignToEdge(page, 'linha 260', true), 0, 'cabeçalho exatamente na borda');
  const target = rows(page).filter({ hasText: /linha 260$/ });
  const before = (await target.boundingBox())?.y;
  await expectKept(page, target, before, 'linha 5', 500);
  await page.close();
});

test('ao cruzar o teto (400 + 200 novas) a leitura rolada não pula', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const many = Array.from({ length: 400 }, (_, i) => flatEntry(1000 + i));
  const fresh = Array.from({ length: 200 }, (_, i) => flatEntry(500 + i));
  const page = await mountScrollable(browser, many, fresh);
  assert.equal(await alignToEdge(page, 'linha 1200'), 0, 'linha exatamente na borda');
  const target = rows(page).filter({ hasText: /linha 1200$/ });
  const before = (await target.boundingBox())?.y;
  await expectKept(page, target, before, 'linha 500', 500);
  await page.close();
});

test('leitor no topo continua no topo ao entrar linhas no teto', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const many = Array.from({ length: 500 }, (_, i) => flatEntry(i + 10));
  const page = await mountScrollable(browser, many, [5, 6, 7, 8, 9].map(n => flatEntry(n)));
  assert.equal(await scrollTopOf(page), 0);
  await page.clock.runFor(5000);
  await page.waitForFunction(() => document.querySelector('.sb-logs-msg')?.textContent === 'linha 5');
  assert.equal(await scrollTopOf(page), 0);
  await page.close();
});

test('linha nova entra no topo sem recriar as linhas que já estavam', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await mount(browser, { width: 1920, height: 700 },
    [page1([entry(10), entry(11), entry(12)]), page1([entry(8), entry(9)])]);
  await rows(page).first().waitFor();
  await page.evaluate(() => {
    document.querySelectorAll('#sb-logs-list .sb-logs-row').forEach(r => { /** @type {any} */ (r).__velho = true; });
  });
  await page.clock.runFor(5000);
  await page.waitForFunction(() => document.querySelectorAll('.sb-logs-row').length === 5);
  const texts = await page.evaluate(() => [...document.querySelectorAll('#sb-logs-list .sb-logs-msg')].map(e => e.textContent));
  assert.deepEqual(texts, ['linha 8', 'linha 9', 'linha 10', 'linha 11', 'linha 12']);
  const velhos = await page.evaluate(() => [...document.querySelectorAll('#sb-logs-list .sb-logs-row')].map(r => !!(/** @type {any} */ (r).__velho)));
  assert.deepEqual(velhos, [false, false, true, true, true], 'as antigas são os mesmos nós');
  assert.equal(await page.locator('#sb-logs-list .sb-logs-day').count(), 1, 'mesmo dia: um cabeçalho só');
  await page.close();
});

test('registros do sistema não existem no telefone (WebKit)', async (t) => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await mount(browser, IPHONE_VIEWPORT, [page1([entry(1)])],
    { hasTouch: true, isMobile: true }, { details: false });
  await page.click('#sb-more');
  assert.equal(await page.locator('[data-menu="registros"]').isVisible(), false,
    'o menu não oferece o que o telefone não tem');
  await page.click('[data-menu="detalhes"]');
  await page.evaluate(() => true);
  assert.equal(await page.locator('#sb-adv').isVisible(), true, 'os Detalhes técnicos abriram');
  assert.equal(await page.locator('#sb-logs-sec').isVisible(), false);
  assert.deepEqual(await logCalls(page), []);
  await page.close();
});
