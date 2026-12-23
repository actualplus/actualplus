'use strict';
// Página /holerite: selo comemorativo do aumento do salário base (cabeçalho e Histórico), animação só na
// primeira abertura da competência, tooltip, reduced-motion, privacidade e celular. Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs, installMonthNav, loadWebScripts } = require('./_web-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

const R = (codigo, descricao, tipo, block, valor) =>
  ({ codigo, descricao, referencia: null, tipo, natureza: block, block, valor });
const section = base => ({
  tipo: 'mensal', parcela: null, gross: base, net: Math.round(base * 0.7), grossItems: [], grossChanges: [], changes: [],
  rubricas: [R('0001', 'Salário base', 'vencimento', 'provento', base), R('2010', 'IRRF', 'desconto', 'imposto', Math.round(base * 0.3))],
  blocks: [{ key: 'imposto', value: Math.round(base * 0.3), pct: 0.3, items: [], changes: [] }],
});
const row = (month, net) => ({ month, type: 'mensal', parcel: null, net, savings: { previdencia: 0, fgts: 0, total: 0 } });
const RAISE = { from: 1000000, to: 1046300, ratio: 0.0463, diff: 46300, previousMonth: '2026-09' };
const PAGE_DATA = () => ({
  ok: true,
  latest: { month: '2026-10', savings: { previdencia: 0, fgts: 0, total: 0 }, fgtsBalance: null },
  history: [row('2026-10', 733000), row('2026-09', 700000), row('2026-08', 700000)],
  months: ['2026-10', '2026-09', '2026-08'],
  xray: {
    '2026-10': { month: '2026-10', previousMonth: '2026-09', types: ['mensal'], sections: [section(1046300)], raise: RAISE },
    '2026-09': { month: '2026-09', previousMonth: '2026-08', types: ['mensal'], sections: [section(1000000)], raise: null },
    '2026-08': { month: '2026-08', previousMonth: null, types: ['mensal'], sections: [section(1000000)], raise: null },
  },
  conference: { items: [] }, natures: [], loans: [], banks: [], accounts: [], irpf: null,
});

const URL = 'http://holerite.test/holerite';
const TOOLTIP = 'Parabéns! Aumento de salário em outubro de 2026 · Salário base: R$ 10.000,00 → R$ 10.463,00 (+4,63%, +R$ 463,00)';

/** @param {import('playwright').Page} page @param {{locale?: string, storage?: boolean}} [options] */
async function mount(page, { locale = 'pt-BR', storage = true } = {}) {
  const html = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'), createLocaleContext(locale));
  await page.route(URL, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${html}</body></html>` }));
  await page.goto(URL);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, locale);
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(({ payload, withStorage }) => {
    const w = /** @type {any} */ (window);
    if (!withStorage) {
      Object.defineProperty(window, 'localStorage', { get() { throw new Error('storage indisponível'); } });
    }
    w.cachedFetch = async () => ({ data: payload, fromCache: false });
    w.invalidateFinancialCache = async () => {};
  }, { payload: PAGE_DATA(), withStorage: storage });
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

async function newPage(t, engine = chromium, options = {}) {
  let browser;
  try { browser = await launchShared(engine, engine === chromium ? chromiumLaunchOptions() : { headless: true }); }
  catch { t.skip('navegador indisponível'); return null; }
  t.after(() => browser.close());
  return browser.newPage(options);
}

const badge = page => page.locator('#hol-head [data-raise]');
const animationOf = (locator, pseudo = null) => locator.evaluate((el, p) => getComputedStyle(el, p).animationName, pseudo);

test('HOLERITE aumento: selo no cabeçalho antes de Importar e selo compacto na linha do Histórico', async t => {
  const page = await newPage(t);
  if (!page) return;
  await mount(page);
  assert.equal((await badge(page).innerText()).trim(), '🎉 Aumento! +4,6%');
  const order = await page.locator('#hol-head .hol-head-actions > *').evaluateAll(list => list.map(el => el.className));
  assert.match(order[0], /hol-raise-wrap/);
  assert.match(order.at(-1), /hol-import/);
  await page.locator('details[data-fold="history"] > summary').click();
  const october = page.locator('[data-payslip-history="2026-10:mensal"] [data-raise-history]');
  assert.equal((await october.innerText()).trim(), '🎉 +4,6%');
  assert.equal(await page.locator('[data-payslip-history="2026-09:mensal"] [data-raise-history]').count(), 0);
  const style = await october.evaluate(el => { const s = getComputedStyle(el); return { shadow: s.boxShadow, animation: s.animationName }; });
  assert.deepEqual(style, { shadow: 'none', animation: 'none' });
});

test('HOLERITE aumento: o tooltip traz os valores e o aria-label é equivalente; o modo privacidade mascara os valores', async t => {
  const page = await newPage(t);
  if (!page) return;
  await mount(page);
  const target = badge(page);
  assert.equal((await target.getAttribute('data-tooltip')).replace(/ /g, ' '), TOOLTIP);
  assert.equal(await target.getAttribute('aria-label'), await target.getAttribute('data-tooltip'));
  assert.equal(await target.getAttribute('tabindex'), '0');
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'privacy.js') });
  await page.evaluate(() => {
    localStorage.setItem('actualplus-privacy', '1');
    document.body.classList.add('privacy-on');
    /** @type {any} */ (window).Privacy.apply(document.body);
  });
  const masked = await target.getAttribute('data-tooltip');
  assert.doesNotMatch(masked, /10\.463|10\.000|463,00/);
  assert.match(masked, /Parabéns! Aumento de salário em outubro de 2026/);
});

test('HOLERITE aumento: na primeira abertura há brilho e confete; na segunda, nada anima', async t => {
  const page = await newPage(t);
  if (!page) return;
  await mount(page);
  assert.equal(await animationOf(badge(page), '::after'), 'hol-raise-shine');
  assert.equal(await page.locator('#hol-head .hol-raise-confetti i').count(), 10);
  assert.equal(await animationOf(page.locator('#hol-head .hol-raise-confetti i').first()), 'hol-raise-confetti');
  const confetti = await page.locator('#hol-head .hol-raise-confetti').evaluate(el => getComputedStyle(el).pointerEvents);
  assert.equal(confetti, 'none');
  await page.reload();
  await mount(page);
  assert.equal(await page.evaluate(() => localStorage.getItem('actualplus.holerite.aumento.2026-10')), '1');
  assert.equal(await page.locator('#hol-head .hol-raise-confetti').count(), 0);
  assert.equal(await animationOf(badge(page), '::after'), 'none');
  assert.equal((await badge(page).innerText()).trim(), '🎉 Aumento! +4,6%');
});

test('HOLERITE aumento: sem armazenamento o selo fica parado', async t => {
  const page = await newPage(t);
  if (!page) return;
  await mount(page, { storage: false });
  assert.equal((await badge(page).innerText()).trim(), '🎉 Aumento! +4,6%');
  assert.equal(await page.locator('#hol-head .hol-raise-confetti').count(), 0);
  assert.equal(await animationOf(badge(page), '::after'), 'none');
});

test('HOLERITE aumento: com prefers-reduced-motion nada anima', async t => {
  const page = await newPage(t);
  if (!page) return;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(page);
  assert.equal(await animationOf(badge(page), '::after'), 'none');
  const confetti = page.locator('#hol-head .hol-raise-confetti');
  assert.equal(await confetti.evaluate(el => getComputedStyle(el).display), 'none');
  assert.equal(await confetti.locator('i').first().evaluate(el => getComputedStyle(el).animationName), 'none');
});

test('HOLERITE aumento: mês sem aumento não tem selo, no cabeçalho nem no Histórico', async t => {
  const page = await newPage(t);
  if (!page) return;
  await mount(page);
  await page.locator('#hol-btn-prev').click();
  assert.equal(await badge(page).count(), 0);
  assert.equal(await page.locator('#hol-head .hol-raise-wrap').count(), 0);
});

test('HOLERITE aumento: em inglês o selo e o tooltip usam o catálogo en', async t => {
  const page = await newPage(t);
  if (!page) return;
  await mount(page, { locale: 'en' });
  assert.equal((await badge(page).innerText()).trim(), '🎉 Raise! +4.6%');
  assert.match(await badge(page).getAttribute('data-tooltip'), /^Congratulations! Salary raise in October 2026 · Base salary: R\$.10,000\.00 → R\$.10,463\.00 \(\+4\.63%, \+R\$.463\.00\)$/);
});

/** @type {[string, any, number][]} */
const VIEWPORTS = [['Chromium', chromium, 1440], ['WebKit', webkit, 390], ['WebKit', webkit, 440]];
for (const [name, engine, width] of VIEWPORTS) {
  test(`HOLERITE aumento: ${name} ${width}px sem overflow e com o selo inteiro dentro da tela`, async t => {
    const page = await newPage(t, engine, { viewport: { width, height: 900 } });
    if (!page) return;
    await mount(page);
    await page.locator('details[data-fold="history"] > summary').click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0);
    for (const selector of ['#hol-head [data-raise]', '[data-raise-history]']) {
      const box = await page.locator(selector).first().boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, `${selector} dentro da tela`);
    }
    const layout = async () => page.locator('#hol-head .hol-import').boundingBox();
    const before = await layout();
    await page.waitForTimeout(1600);
    assert.deepEqual(await layout(), before, 'o confete não desloca o layout');
  });
}
