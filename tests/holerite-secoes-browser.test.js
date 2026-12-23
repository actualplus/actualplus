'use strict';
// Página /holerite: raio-x do salário (vista "Raio-X" da cascata), conferência do líquido, naturezas por código
// (troca com confirmação) e mapeamento banco → conta, as três últimas em seções recolhidas. Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs, installMonthNav, loadWebScripts } = require('./_web-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

const section = (tipo, over = {}) => ({
  tipo, parcela: null, gross: 900000, net: 480000, grossItems: [{ codigo: '0001', descricao: 'SALARIO BASE', valor: 900000 }],
  grossChanges: [], changes: [],
  blocks: [
    { key: 'imposto', value: 210000, pct: 210000 / 900000, items: [{ codigo: '1001', descricao: 'INSS', valor: 210000 }], changes: [] },
    { key: 'previdencia', value: 50000, pct: 50000 / 900000, items: [], changes: [
      { codigo: '2001', descricao: 'PREV COMPL', natureza: 'previdencia', previous: 40000, current: 50000, difference: 10000 }] },
  ], ...over,
});

const PAGE_DATA = () => ({
  ok: true,
  latest: { month: '2026-09', savings: { previdencia: 50000, fgts: 72000, total: 122000 }, fgtsBalance: null },
  history: [
    { month: '2026-09', type: 'mensal', parcel: null, net: 480000, savings: { previdencia: 50000, fgts: 72000, total: 122000 } },
    { month: '2026-08', type: 'mensal', parcel: null, net: 450000, savings: { previdencia: 40000, fgts: 60000, total: 100000 } },
  ],
  months: ['2026-09', '2026-08'],
  xray: {
    '2026-09': { month: '2026-09', previousMonth: '2026-08', types: ['mensal', 'plr'], sections: [section('mensal'), section('plr', { gross: 1000000, net: 850000 })] },
    '2026-08': { month: '2026-08', previousMonth: null, types: ['mensal'], sections: [section('mensal', { gross: 800000, net: 450000 })] },
  },
  conference: { items: [
    { key: '2026-09:mensal', month: '2026-09', tipo: 'mensal', parcela: null, expected: 480000, date: '2026-09-30', banco: '033', status: 'divergent', credit: { id: 't1', amount: 470000 }, difference: -10000 },
    { key: '2026-08:mensal', month: '2026-08', tipo: 'mensal', parcela: null, expected: 450000, date: '2026-08-31', banco: '033', status: 'ok', credit: { id: 't0', amount: 450000 }, difference: 0 },
  ] },
  natures: [
    { codigo: '0100', descricao: 'Férias reav.', natureza: 'compensacao', conta: null, holerites: 2, par: { codigo: '1100', descricao: 'Desc. férias' } },
    { codigo: '3001', descricao: 'CONTRIB ASSOCIACAO', natureza: 'contribuicao', conta: null, holerites: 2, par: null },
  ],
  loans: [{ id: 'c1', rotulo: 'Consignado' }],
  banks: [{ banco: '033', conta: 'acc-a' }, { banco: '104', conta: null }],
  accounts: [{ id: 'acc-a', name: 'Conta A' }, { id: 'acc-b', name: 'Conta B' }],
});

async function renderHolerite(page, data = PAGE_DATA(), locale = 'pt-BR') {
  const content = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'), createLocaleContext(locale));
  await page.setContent(content);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, locale);
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async () => ({ data: payload, fromCache: false });
    w.invalidateFinancialCache = async () => {};
    w.__posts = [];
    w.fetch = async (url, init) => {
      w.__posts.push({ url: String(url), body: JSON.parse(init.body) });
      return { status: 200, json: async () => ({ ok: true, holerites: 2 }) };
    };
  }, data);
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

/** Seções recolhidas abrem pelo <summary>, como o usuário faz. @param {any} page @param {string} name */
const openFold = async (page, name) => page.locator(`details[data-fold="${name}"] > summary`).click();

const text = async locator => (await locator.innerText()).replace(/ /g, ' ');

test('HOLERITE raio-x: vista "Raio-X" da cascata, barra do bruto ao líquido do holerite escolhido e % do bruto', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);

  assert.equal(await page.locator('#hol-xray-section').count(), 0, 'o raio-x deixou de ser seção própria');
  assert.equal(await page.locator('[data-xray-section]').count(), 0, 'a vista por rubrica é a padrão');
  await page.getByRole('button', { name: 'Detalhe do salário' }).click();
  const bars = page.locator('[data-xray-section]');
  assert.equal(await bars.count(), 1, 'um holerite por vez: o do tipo selecionado');
  const mensal = await text(bars.nth(0));
  assert.match(mensal, /Mensal/);
  assert.match(mensal, /Impostos[\s\S]*R\$ 2\.100,00[\s\S]*23,3%/);
  assert.match(mensal, /Líquido[\s\S]*R\$ 4\.800,00/);
  const segment = bars.nth(0).locator('[data-xray-segment="previdencia"]');
  assert.match((await segment.getAttribute('data-tooltip')).replace(/\u00a0/g, ' '), /PREV COMPL: R\$ 400,00 → R\$ 500,00/);

  await page.locator('[data-head-type="plr"]').click();
  assert.match(await text(page.locator('[data-xray-section]')), /PLR[\s\S]*R\$ 10\.000,00/);
  await page.locator('#hol-btn-prev').click();
  assert.equal(await page.locator('[data-xray-section]').count(), 1);
  assert.match(await text(page.locator('#hol-rubrics')), /R\$ 8\.000,00/);
});

test('HOLERITE conferência: uma linha por holerite com o estado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);
  assert.equal(await page.locator('#hol-conference-section').evaluate(d => /** @type {HTMLDetailsElement} */ (d).open), true, 'o mais recente diverge: abre sozinha');
  const rows = page.locator('[data-conference-row]');
  assert.equal(await rows.count(), 2);
  assert.match(await text(rows.nth(0)), /setembro[\s\S]*Diverge[\s\S]*R\$ 4\.700,00[\s\S]*R\$ 100,00/i);
  assert.equal(await rows.nth(0).getAttribute('data-status'), 'divergent');
  assert.match(await text(rows.nth(1)), /Confere/);
});

test('HOLERITE conferência: sem leitura do extrato a seção some', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, { ...PAGE_DATA(), conference: null });
  assert.equal(await page.locator('#hol-conference-section').isVisible(), false);
});

test('HOLERITE naturezas: par de compensação lado a lado; trocar pede confirmação e só então grava', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);
  await openFold(page, 'adjust');
  const compensacao = page.locator('[data-nature-row="0100"]');
  assert.match(await text(compensacao), /Férias reav\.[\s\S]*Par: Desc\. férias \(1100\)/);

  const row = page.locator('[data-nature-row="3001"]');
  await row.locator('[data-nature-select]').selectOption('previdencia');
  await row.getByRole('button', { name: 'Aplicar' }).click();
  const dialog = page.getByRole('dialog');
  assert.match(await text(dialog), /3001.*Previdência complementar.*todos os holerites.*\(2\)/s);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__posts.length), 0, 'nada grava antes de confirmar');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__posts.length), 0);

  await row.getByRole('button', { name: 'Aplicar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar' }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__posts.length === 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__posts[0]),
    { url: '/api/holerite/natureza', body: { codigo: '3001', natureza: 'previdencia' } });
});

test('HOLERITE naturezas: consignado envia a conta escolhida', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);
  await openFold(page, 'adjust');
  const row = page.locator('[data-nature-row="3001"]');
  await row.locator('[data-nature-select]').selectOption('consignado');
  await row.locator('[data-nature-loan]').selectOption('c1');
  await row.getByRole('button', { name: 'Aplicar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar' }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__posts.length === 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__posts[0].body), { codigo: '3001', natureza: 'consignado', conta: 'c1' });
});

test('HOLERITE bancos: um mapeamento por banco do holerite, salvo ao escolher a conta', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page);
  await openFold(page, 'adjust');
  assert.equal(await page.locator('[data-bank-row]').count(), 2);
  await page.locator('[data-bank-row="104"] select').selectOption('acc-b');
  await page.waitForFunction(() => /** @type {any} */ (window).__posts.length === 1);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__posts[0]),
    { url: '/api/holerite/banco', body: { banco: '104', conta: 'acc-b' } });
});

test('HOLERITE seções: em inglês, textos completos', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderHolerite(page, PAGE_DATA(), 'en');
  await page.getByRole('button', { name: 'Salary detail' }).click();
  assert.match(await text(page.locator('#hol-rubrics-section')), /Taxes/i);
  assert.match(await text(page.locator('#hol-conference-section')), /Net pay check[\s\S]*Differs/i);
  await openFold(page, 'adjust');
  assert.match(await text(page.locator('#hol-natures-section')), /Type of each item/i);
  assert.match(await text(page.locator('#hol-banks-section')), /Credit banks[\s\S]*Bank 033/i);
});
