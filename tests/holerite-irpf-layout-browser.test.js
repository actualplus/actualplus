'use strict';
// Página /holerite, seção "Imposto de renda do ano": resultado primeiro, cálculo em blocos
// recolhido, formulário "Fora do holerite" sob demanda, tributação exclusiva e observações.
// Fixtures fictícias.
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

const URL = 'http://holerite-irpf.test/holerite';

const slip = (month, tipo = 'mensal', extra = {}) => ({
  competencia: month, tipo, parcela: tipo === 'decimoTerceiro' ? 2 : null,
  totalVencimentos: 1000000, totalDescontos: 248809, liquido: 751191,
  rubricas: [
    { codigo: '0001', descricao: 'SALARIO', referencia: null, tipo: 'vencimento', valor: 1000000, natureza: 'provento', saldoDevedor: null },
    { codigo: '1001', descricao: 'INSS', referencia: null, tipo: 'desconto', valor: 98809, natureza: 'imposto', saldoDevedor: null },
    { codigo: '2001', descricao: 'PREV COMPL', referencia: null, tipo: 'desconto', valor: 150000, natureza: 'previdencia', saldoDevedor: null },
  ],
  baseIrrf: null, dependentesIrrf: null, ...extra,
});

const SLIPS = () => ({
  '2026-08:mensal': slip('2026-08'),
  '2026-09:mensal': slip('2026-09'),
  '2026-10:mensal': slip('2026-10'),
  '2026-11:plr': slip('2026-11', 'plr'),
  '2026-12:decimoTerceiro': slip('2026-12', 'decimoTerceiro'),
});

const IRPF = (manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 0, educacao: [0], dependentes: null }) => {
  const adjustment = require('../actual/irpf.js').annualAdjustment({
    doc: /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: SLIPS() }), year: 2026, manual,
  });
  return { year: 2026, manual, adjustment };
};

const PAGE_DATA = (manual) => ({
  ok: true,
  latest: { month: '2026-10', savings: { previdencia: 150000, fgts: 72000, total: 222000 }, fgtsBalance: null },
  history: [
    { month: '2026-10', type: 'mensal', parcel: null, net: 751191, savings: { previdencia: 150000, fgts: 72000, total: 222000 } },
  ],
  months: ['2026-10'],
  xray: {},
  conference: { items: [] },
  natures: [],
  loans: [],
  banks: [],
  accounts: [],
  irpf: IRPF(manual),
});

/** Monta a página numa origem de verdade (localStorage vale entre recarregamentos). */
async function mount(page, data = PAGE_DATA(), locale = 'pt-BR') {
  const html = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'), createLocaleContext(locale));
  await page.route(URL, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${html}</body></html>` }));
  await page.goto(URL);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, locale);
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.__payload = payload;
    w.cachedFetch = async () => ({ data: w.__payload, fromCache: false });
    w.invalidateFinancialCache = async () => {};
    w.__calls = [];
    w.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      if (String(url) === '/api/holerite/irpf') {
        w.__calls.push({ url: String(url), method: init.method, body });
        w.__payload = { ...w.__payload, irpf: { ...w.__payload.irpf, manual: body.campos } };
      }
      return { status: 200, ok: true, json: async () => ({ ok: true }) };
    };
  }, data);
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

const text = async locator => (await locator.innerText()).replace(/\u00a0/g, ' ');
const calc = page => page.locator('details[data-irpf-calc]');
const form = page => page.locator('[data-irpf-form]');

async function newPage(t, options = {}) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  return browser.newPage(options);
}

async function openIrpf(page) {
  const section = page.locator('details[data-fold="irpf"]');
  if (!(await section.evaluate(d => /** @type {HTMLDetailsElement} */ (d).open))) await section.locator('> summary').click();
}

test('IRPF layout: ao abrir a seção, o saldo é a manchete e a ressalva dos meses vem logo abaixo', async t => {
  const page = await newPage(t);
  await mount(page);
  await openIrpf(page);
  const card = page.locator('[data-irpf-card]');
  assert.equal(await card.isVisible(), true);
  const balance = card.locator('[data-irpf-balance]');
  assert.equal(await balance.isVisible(), true);
  assert.match(await text(balance), /(A pagar|A restituir)\s*R\$/);
  assert.match(await text(card.locator('[data-irpf-months]')), /3 meses com holerite, 9 projetados/);
  // o saldo vem antes do cálculo, da ressalva e do aviso de que não substitui a declaração
  const order = await card.evaluate(el => ['[data-irpf-balance]', '[data-irpf-months]', '[data-irpf-disclaimer]', '[data-irpf-calc]']
    .map(sel => Array.from(el.querySelectorAll(sel)).map(n => Array.from(el.querySelectorAll('*')).indexOf(n))[0]));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'saldo, meses, aviso e cálculo nesta ordem');
  assert.match(await text(card.locator('[data-irpf-disclaimer]')), /Não substitui a declaração/);
  assert.equal(await card.locator('[data-irpf-disclaimer]').evaluate(el => el.classList.contains('hol-note')), true);
});

test('IRPF layout: o cálculo abre recolhido por padrão e o estado é lembrado ao recarregar', async t => {
  const page = await newPage(t);
  await mount(page);
  await openIrpf(page);
  assert.equal(await calc(page).evaluate(d => /** @type {HTMLDetailsElement} */ (d).open), false);
  assert.equal(await page.locator('[data-irpf-calc] [data-irpf-row="income"]').first().isVisible(), false);
  assert.match(await text(calc(page).locator('> summary')), /Como chegamos a esse valor/i);

  await calc(page).locator('> summary').click();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await page.locator('[data-irpf-calc] [data-irpf-row="income"]').first().isVisible(), true);

  await mount(page);
  await openIrpf(page);
  assert.equal(await calc(page).evaluate(d => /** @type {HTMLDetailsElement} */ (d).open), true, 'lembrado ao recarregar');
  assert.equal(await page.locator('[data-irpf-calc] [data-irpf-row="income"]').first().isVisible(), true);
});

test('IRPF layout: o formulário abre pelo botão com a contagem, salva e os valores voltam ao recarregar', async t => {
  const page = await newPage(t);
  const manual = { outrasRendas: 0, irrfOutrasRendas: 0, despesasMedicas: 50000, educacao: [100000, 50000, 25000], dependentes: 2 };
  await mount(page, PAGE_DATA(manual));
  await openIrpf(page);
  const toggle = page.locator('[data-irpf-form-toggle]');
  assert.equal(await form(page).isVisible(), false, 'formulário fechado por padrão');
  assert.match(await text(toggle), /Informar valores fora do holerite\s*\(5 preenchidos\)/);

  await toggle.click();
  assert.equal(await form(page).isVisible(), true);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await page.locator('input[name^="educacao"]').evaluateAll(els => els.map(e => {
    const input = /** @type {HTMLInputElement} */ (e);
    return [input.name, input.value];
  })), [['educacaoTitular', '1000,00'], ['educacaoDependente1', '500,00'], ['educacaoDependente2', '250,00']]);

  await page.locator('input[name="despesasMedicas"]').fill('900,00');
  await page.getByRole('button', { name: 'Salvar e recalcular' }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__calls.length === 1);
  const call = await page.evaluate(() => /** @type {any} */ (window).__calls[0]);
  assert.equal(call.url, '/api/holerite/irpf');
  assert.equal(call.method, 'PUT');
  assert.deepEqual(call.body.campos.educacao, [100000, 50000, 25000]);
  assert.equal(call.body.campos.dependentes, 2);
  assert.equal(call.body.campos.despesasMedicas, 90000);
  // recalculou: a seção voltou fechada e os campos continuam com o que foi salvo
  assert.equal(await form(page).isVisible(), false);
  await page.locator('[data-irpf-form-toggle]').click();
  assert.equal(await page.locator('input[name="despesasMedicas"]').inputValue(), '900,00');

  const saved = await page.evaluate(() => /** @type {any} */ (window).__payload);
  await mount(page, saved);
  await openIrpf(page);
  assert.match(await text(page.locator('[data-irpf-form-toggle]')), /\(5 preenchidos\)/);
  assert.equal(await form(page).isVisible(), false);
  await page.locator('[data-irpf-form-toggle]').click();
  assert.equal(await page.locator('input[name="despesasMedicas"]').inputValue(), '900,00');
  assert.equal(await page.locator('input[name="educacaoDependente2"]').inputValue(), '250,00');
});

test('IRPF layout: 13º e PLR saem do cálculo e ficam no bloco de tributação exclusiva no fim', async t => {
  const page = await newPage(t);
  await mount(page);
  await openIrpf(page);
  const exclusive = page.locator('[data-irpf-exclusive-block]');
  assert.equal(await exclusive.isVisible(), true);
  assert.match(await text(exclusive.locator('h3')), /Fora do ajuste \(tributação exclusiva\)/i);
  const thirteenth = exclusive.locator('[data-irpf-exclusive="thirteenth"]');
  const plr = exclusive.locator('[data-irpf-exclusive="plr"]');
  assert.equal(await thirteenth.count(), 1);
  assert.equal(await plr.count(), 1);
  assert.match(await text(thirteenth), /13º salário[\s\S]*Bruto[\s\S]*retido/);
  assert.match(await text(plr), /PLR[\s\S]*Bruto[\s\S]*retido/);
  // fora do cálculo: nem 13º nem PLR aparecem entre as linhas de "Como chegamos a esse valor"
  assert.equal(await page.locator('[data-irpf-calc] [data-irpf-exclusive]').count(), 0);
  const order = await page.locator('[data-irpf-card] > *').evaluateAll(list => list.map(el => el.getAttribute('data-irpf-calc') !== null ? 'calc'
    : el.getAttribute('data-irpf-exclusive-block') !== null ? 'exclusive' : el.className));
  assert.ok(order.indexOf('calc') < order.indexOf('exclusive'), 'tributação exclusiva depois do cálculo');
});

test('IRPF layout: em 390px a seção aberta, o cálculo e o formulário não têm rolagem horizontal', async t => {
  const page = await newPage(t, { viewport: { width: 390, height: 844 } });
  await mount(page);
  await openIrpf(page);
  await calc(page).locator('> summary').click();
  await page.locator('[data-irpf-form-toggle]').click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(overflow, 0);
  for (const selector of ['[data-irpf-balance]', '[data-irpf-calc]', '[data-irpf-form]', '[data-irpf-exclusive-block]']) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, `${selector} dentro da tela`);
  }
});
