'use strict';
// Página /holerite: composição por competência (uma por vez), tipos no cabeçalho,
// poupança na folha do holerite escolhido e histórico que comanda a seleção.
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

const R = (codigo, descricao, tipo, block, valor) =>
  ({ codigo, descricao, referencia: null, tipo, natureza: block, block, valor });
const section = (tipo, net, parcela = null) => ({
  tipo, parcela, gross: net + 500000, net, grossItems: [], grossChanges: [], changes: [],
  rubricas: [
    R('0001', 'Salário base', 'vencimento', 'provento', net + 500000),
    R('2010', 'IRRF', 'desconto', 'imposto', 500000),
  ],
  blocks: [{ key: 'imposto', value: 500000, pct: 500000 / (net + 500000), items: [], changes: [] }],
});

const PAGE_DATA = () => ({
  ok: true,
  latest: {
    month: '2026-10',
    savings: { previdencia: 130000, patrocinadora: 40000, fgts: 160000, total: 330000 },
    fgtsBalance: { month: '2026-10', valor: 3560957 },
  },
  history: [
    { month: '2026-10', type: 'mensal', parcel: null, net: 1248000, savings: { previdencia: 130000, patrocinadora: 40000, fgts: 160000, total: 330000 } },
    { month: '2026-10', type: 'plr', parcel: null, net: 500000, savings: { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 } },
    { month: '2026-09', type: 'mensal', parcel: null, net: 1236000, savings: { previdencia: 130000, patrocinadora: 0, fgts: 158000, total: 288000 } },
  ],
  months: ['2026-10', '2026-09'],
  xray: {
    '2026-10': { month: '2026-10', previousMonth: '2026-09', sections: [section('mensal', 1248000), section('plr', 500000)] },
    '2026-09': { month: '2026-09', previousMonth: null, sections: [section('mensal', 1236000)] },
  },
  conference: { items: [
    { key: '2026-10:mensal', month: '2026-10', tipo: 'mensal', parcela: null, expected: 1248000, date: '2026-10-30',
      status: 'ok', credit: { id: 't1', date: '2026-10-30', amount: 1248000, accountId: 'acc-s' }, difference: 0 },
    { key: '2026-09:mensal', month: '2026-09', tipo: 'mensal', parcela: null, expected: 1236000, date: '2026-09-30',
      status: 'pending', credit: null, difference: null },
  ] },
  accounts: [{ id: 'acc-s', name: 'Conta C' }],
  depositTargets: true,
});

/** @param {any} page @param {any} data @param {'pt-BR'|'en'} locale */
async function mount(page, data = PAGE_DATA(), locale = 'pt-BR') {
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
    w.__calls = [];
    w.fetch = async (url, init) => {
      w.__calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
      return { status: 200, json: async () => ({ ok: true, canApply: false, plan: { month: '2026-10', hasTargets: false, items: [], pending: [] } }) };
    };
  }, data);
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

const text = async locator => (await locator.innerText()).replace(/\u00a0/g, ' ');
const openFold = (page, name) => page.locator(`details[data-fold="${name}"] > summary`).click();
const monthLabel = page => page.locator('#hol-head .month-label');

async function newPage(t, options = {}) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  return browser.newPage(options);
}

test('HOLERITE composição: o cabeçalho traz competência, tipos e Importar, e o cartão do mais recente sumiu', async t => {
  const page = await newPage(t);
  await mount(page);
  const head = page.locator('#hol-head');
  assert.equal(await head.locator('h1.sr-only').count(), 1, 'o h1 continua para leitores de tela');
  assert.equal(await text(monthLabel(page)), 'Outubro 2026');
  assert.equal(await head.locator('#hol-btn-prev').isDisabled(), false);
  assert.equal(await head.locator('#hol-btn-next').isDisabled(), true, 'a inicial é a mais recente');
  assert.deepEqual(await head.locator('[data-head-type]').allInnerTexts(), ['Mensal', 'PLR / bônus']);
  assert.equal(await head.locator('[data-head-type="mensal"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await head.getByRole('button', { name: 'Importar holerite' }).count(), 1);
  assert.match(await text(head.locator('.phead-lbl')), /Líquido · Outubro 2026/i);
  assert.match(await text(head.locator('.phead-val')), /R\$ 12\.480,00/);
  assert.equal(await page.locator('[data-payslip-card]').count(), 0, 'o cartão do mais recente saiu');
  assert.equal(await page.locator('#hol-latest').count(), 0);
});

test('HOLERITE composição: a seta de competência move cabeçalho, cascata, poupança e histórico juntos', async t => {
  const page = await newPage(t);
  await mount(page);
  await openFold(page, 'history');
  await page.locator('#hol-btn-prev').click();
  assert.equal(await text(monthLabel(page)), 'Setembro 2026');
  assert.match(await text(page.locator('#hol-head .phead-lbl')), /Setembro 2026/i);
  assert.match(await text(page.locator('#hol-head .phead-val')), /R\$ 12\.360,00/);
  assert.equal(await page.locator('[data-head-type]').count(), 0, 'setembro tem um tipo só: sem abas');
  assert.match(await text(page.locator('[data-rubric-row="net"]')), /R\$ 12\.360,00/);
  assert.match(await text(page.locator('[data-savings]')), /R\$ 2\.880,00/);
  assert.equal(await page.locator('[data-payslip-history="2026-09:mensal"]').getAttribute('aria-current'), 'true');
  await page.locator('#hol-btn-next').click();
  assert.equal(await text(monthLabel(page)), 'Outubro 2026');
  assert.equal(await page.locator('#hol-btn-next').isDisabled(), true);
});

test('HOLERITE composição: a aba de tipo troca a manchete, a cascata e a poupança da mesma competência', async t => {
  const page = await newPage(t);
  await mount(page);
  await openFold(page, 'history');
  await page.locator('[data-head-type="plr"]').click();
  assert.equal(await page.locator('[data-head-type="plr"]').getAttribute('aria-pressed'), 'true');
  assert.match(await text(page.locator('#hol-head .phead-val')), /R\$ 5\.000,00/);
  assert.match(await text(page.locator('[data-rubric-row="net"]')), /R\$ 5\.000,00/);
  assert.match(await text(page.locator('[data-savings]')), /Sem poupança neste holerite/);
  assert.equal(await page.locator('[data-payslip-history="2026-10:plr"]').getAttribute('aria-current'), 'true');
  assert.equal(await page.locator('[data-payslip-history="2026-10:mensal"]').getAttribute('aria-current'), 'false');
});

test('HOLERITE composição: a cascata não tem seletor de mês nem de tipo; a alternância fica no título', async t => {
  const page = await newPage(t);
  await mount(page);
  assert.equal(await page.locator('[data-rubrics-month]').count(), 0);
  assert.equal(await page.locator('[data-rubrics-type]').count(), 0);
  const view = page.locator('#hol-rubrics-view');
  const title = page.locator('#hol-rubrics-title');
  const [v, h] = await Promise.all([view.boundingBox(), title.boundingBox()]);
  assert.ok(v.x > h.x, 'a alternância fica à direita do título da seção');
  assert.ok(Math.abs(v.y - h.y) < 12, 'na mesma linha do título');
  assert.equal(await page.getByRole('button', { name: 'Item por item' }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Detalhe do salário' }).click();
  assert.equal(await page.locator('[data-xray-section]').count(), 1);
  assert.match(await text(page.locator('[data-xray-section]')), /Mensal/);
});

test('HOLERITE poupança: total, barra segmentada, legenda com participação e nota do FGTS', async t => {
  const page = await newPage(t);
  await mount(page);
  const savings = page.locator('[data-savings]');
  assert.match(await text(savings), /Fica com você, fora do líquido[\s\S]*R\$ 3\.300,00/);
  assert.deepEqual(await savings.locator('.hol-seg').evaluateAll(list => list.map(el => /** @type {HTMLElement} */ (el).dataset.savingsSegment)), ['previdencia', 'patrocinadora', 'fgts']);
  assert.match(await text(savings.locator('.hol-legend')), /Previdência[\s\S]*R\$ 1\.300,00[\s\S]*39%[\s\S]*Patrocinadora[\s\S]*R\$ 400,00[\s\S]*12%[\s\S]*FGTS \(fora do bruto\)[\s\S]*R\$ 1\.600,00[\s\S]*48%/);
  assert.match(await text(savings), /Contribuições de FGTS acumuladas, segundo o holerite de outubro de 2026.*R\$ 35\.609,57/);
  assert.match(await savings.locator('[data-savings-fgts]').getAttribute('data-tooltip'), /Não é o saldo da conta FGTS/);
  assert.equal(await savings.getByRole('button', { name: 'Lançar depósitos' }).count(), 1);
});

test('HOLERITE poupança: sem patrocinadora a fatia some; sem poupança a seção mostra a linha curta', async t => {
  const page = await newPage(t);
  const data = PAGE_DATA();
  data.history[2].savings = { previdencia: 130000, patrocinadora: 0, fgts: 158000, total: 288000 };
  await mount(page, data);
  await page.locator('#hol-btn-prev').click();
  assert.equal(await page.locator('[data-savings] [data-savings-segment="patrocinadora"]').count(), 0);
  assert.match(await text(page.locator('[data-savings] .hol-legend')), /Previdência[\s\S]*FGTS/);
  await page.locator('#hol-btn-next').click();
  await page.locator('[data-head-type="plr"]').click();
  const empty = page.locator('[data-savings]');
  assert.match(await text(empty), /Sem poupança neste holerite/);
  assert.equal(await empty.locator('.hol-bar').count(), 0);
  assert.equal(await empty.locator('[data-deposits]').count(), 1,
    'a conta configurada mantém o acesso aos lançamentos mesmo sem poupança');
});

test('HOLERITE poupança: holerite corrigido para previdência e FGTS zero mantém o estorno acessível e pré-visível', async t => {
  const page = await newPage(t);
  const data = PAGE_DATA();
  data.latest.savings = { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 };
  data.history[0].savings = { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 };
  await mount(page, data);
  const savings = page.locator('[data-savings]');
  assert.match(await text(savings), /Sem poupança neste holerite/);
  const plan = { ok: true, canApply: true, plan: { month: '2026-10', hasTargets: true, pending: [], items: [
    { kind: 'fgts', tipo: 'mensal', accountId: 'fg', rotulo: 'FGTS', date: '2026-10-30',
      amount: 0, delta: -64000, action: 'adjust', importedId: 'holerite:2026-10:mensal:fgts' },
    { kind: 'previdencia', tipo: 'mensal', codigo: '2001', descricao: 'PREV MINHA', accountId: 'p1',
      rotulo: 'Previdência minha', date: '2026-10-30', amount: 0, delta: -50000, action: 'adjust',
      importedId: 'holerite:2026-10:mensal:prev:2001' },
  ] } };
  await page.evaluate(payload => {
    const w = /** @type {any} */ (window);
    w.fetch = async (url, init) => {
      w.__calls.push({ url: String(url), body: JSON.parse(init.body) });
      return { status: 200, json: async () => payload };
    };
  }, plan);
  await savings.getByRole('button', { name: 'Lançar depósitos' }).click();
  const dialog = page.getByRole('dialog', { name: /Lançamentos do holerite/ });
  await dialog.getByText('FGTS a recolher · Mensal').waitFor();
  const preview = await text(dialog);
  assert.match(preview, /FGTS a recolher · Mensal[\s\S]*R\$ 640,00[\s\S]*estorno de R\$ 640,00/);
  assert.match(preview, /Previdência · PREV MINHA · Mensal[\s\S]*R\$ 500,00[\s\S]*estorno de R\$ 500,00/);
  assert.equal(await dialog.getByRole('button', { name: 'Lançar nas contas' }).isDisabled(), false,
    'a reversão fica disponível para confirmar');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__calls.some(c => String(c.url).endsWith('/depositos/aplicar'))), false,
    'abrir a prévia não grava nada');
});

test('HOLERITE poupança: Lançar depósitos abre o diálogo da competência selecionada', async t => {
  const page = await newPage(t);
  await mount(page);
  await page.getByRole('button', { name: 'Lançar depósitos' }).click();
  const dialog = page.getByRole('dialog', { name: /Lançamentos do holerite/ });
  assert.match(await text(dialog), /Lançamentos do holerite · outubro de 2026/i);
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  await page.locator('#hol-btn-prev').click();
  await page.getByRole('button', { name: 'Lançar depósitos' }).click();
  assert.match(await text(page.getByRole('dialog', { name: /Lançamentos do holerite/ })), /setembro de 2026/i);
});

test('HOLERITE histórico: tabela compacta, sem botão nas linhas, e clicar ou Enter seleciona a competência', async t => {
  const page = await newPage(t);
  await mount(page);
  await openFold(page, 'history');
  const rows = page.locator('[data-payslip-history]');
  assert.equal(await rows.count(), 3);
  assert.deepEqual(await page.locator('#hol-history-section th').allTextContents(), ['Competência', 'Líquido', 'Poupança']);
  assert.match(await text(rows.nth(0)), /Outubro 2026 · Mensal[\s\S]*R\$ 12\.480,00[\s\S]*R\$ 3\.300,00/);
  assert.equal(await page.locator('#hol-history-section [data-deposits]').count(), 0);
  await rows.nth(2).click();
  assert.equal(await text(monthLabel(page)), 'Setembro 2026');
  assert.equal(await page.locator('[data-payslip-history="2026-09:mensal"]').getAttribute('aria-current'), 'true');
  await page.locator('[data-payslip-history="2026-09:mensal"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.month-group') !== null), true, 'o foco volta ao cabeçalho');
});

test('HOLERITE histórico: selecionar pelo histórico volta a página ao topo', async t => {
  const page = await newPage(t);
  await mount(page);
  await openFold(page, 'history');
  await page.evaluate(() => {
    const scroller = /** @type {HTMLElement} */ (document.getElementById('hol-scroll'));
    scroller.style.height = '240px';
    scroller.style.overflowY = 'auto';
    scroller.scrollTop = 600;
  });
  assert.ok(await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('hol-scroll')).scrollTop) > 0);
  await page.locator('[data-payslip-history="2026-09:mensal"]').click();
  assert.equal(await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('hol-scroll')).scrollTop), 0);
});

test('HOLERITE composição: a data do crédito confirmado é a da transação, igual no desktop e no celular', async t => {
  const page = await newPage(t);
  await page.clock.setFixedTime('2026-10-30T12:00:00');
  const data = PAGE_DATA();
  data.conference.items[0].credit = { id: 't1', date: '2026-10-29', amount: 1248000, accountId: 'acc-s' };
  await mount(page, data);
  const ctx = page.locator('#hol-head .phead-ctx');
  assert.match(await text(ctx), /Confere \(Conta C, 29\/10\)/, 'mostra o dia em que o crédito entrou');
  assert.doesNotMatch(await text(ctx), /30\/10/, 'não repete a disponibilidade prevista');
  await page.locator('#hol-btn-prev').click();
  assert.match(await text(ctx), /Aguardando o crédito \(30\/09\)/,
    'sem crédito, a data prevista continua sendo a referência');
  await page.locator('#hol-btn-next').click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.match(await text(ctx), /Confere \(Conta C, 29\/10\)/, 'o celular mostra a mesma data');
});

test('HOLERITE celular: Importar mantém o texto, abas abaixo do mês e nenhum valor truncado ou estouro', async t => {
  const page = await newPage(t, { viewport: { width: 390, height: 844 } });
  await mount(page);
  const importButton = page.locator('#hol-head [data-payslip-upload]');
  assert.equal(await importButton.getAttribute('aria-label'), 'Importar holerite');
  assert.equal((await importButton.innerText()).trim(), '+ Importar', 'a ação precisa ser identificável por texto');
  const label = await monthLabel(page).boundingBox();
  const tab = await page.locator('[data-head-type="mensal"]').boundingBox();
  const headline = await page.locator('#hol-head .phead-r').boundingBox();
  assert.ok(tab.y >= label.y + label.height - 2, 'as abas descem para baixo da linha do mês');
  assert.ok(headline.y < tab.y, 'a manchete não divide a linha com as abas');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(overflow, 0);
  const truncated = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('#hol-head .phead-val, [data-savings] b, #hol-history-section td')) {
      const node = /** @type {HTMLElement} */ (el);
      if (node.scrollWidth > node.clientWidth + 1) out.push(node.textContent);
    }
    return out;
  });
  assert.deepEqual(truncated, []);
  const value = await page.locator('#hol-head .phead-val').boundingBox();
  assert.ok(value.x >= 0 && value.x + value.width <= 390, 'líquido dentro da tela');
});

test('HOLERITE composição: sem holerite o estado vazio atual continua, sem navegação', async t => {
  const page = await newPage(t);
  await mount(page, { ok: true, latest: null, history: [] });
  assert.equal(await page.locator('[data-payslip-empty]').count(), 1);
  assert.equal(await page.locator('#hol-month').isVisible(), false, 'sem holerite não há navegação');
  assert.equal(await page.locator('#hol-head [data-payslip-upload]').isVisible(), false);
  assert.equal(await page.locator('#hol-savings-section').isVisible(), false);
  assert.equal(await page.locator('#hol-history-section').isVisible(), false);
  assert.match(await text(page.locator('#hol-head .phead-ctx')), /A poupança no holerite, o consignado e o histórico/);
});

test('HOLERITE composição: em inglês o cabeçalho, a poupança e o histórico seguem o idioma', async t => {
  const page = await newPage(t);
  await mount(page, PAGE_DATA(), 'en');
  assert.equal(await text(monthLabel(page)), 'October 2026');
  assert.match(await text(page.locator('#hol-head .phead-lbl')), /Net · October 2026/i);
  assert.match(await text(page.locator('[data-savings]')), /It stays with you, outside net pay[\s\S]*Pension[\s\S]*Employer[\s\S]*FGTS \(outside gross pay\)/);
  await openFold(page, 'history');
  assert.deepEqual(await page.locator('#hol-history-section th').allTextContents(), ['Pay period', 'Net', 'Saving']);
});


test('HOLERITE calendário: abre pelo mês e seleciona uma competência importada', async t => {
  const page = await newPage(t);
  await mount(page);
  await monthLabel(page).click();
  const picker = page.locator('#hol-head .month-picker');
  assert.equal(await picker.count(), 1, 'clicar no mês deve abrir o calendário');
  assert.equal(await picker.locator('[data-month="2026-08"]').isDisabled(), true);
  assert.equal(await picker.locator('[data-month="2026-10"]').getAttribute('aria-current'), 'true');
  await picker.locator('[data-month="2026-09"]').click();
  assert.equal(await picker.count(), 0);
  assert.equal(await text(monthLabel(page)), 'Setembro 2026');
  assert.match(await text(page.locator('#hol-head .phead-val')), /12\.360,00/);
  assert.match(await text(page.locator('[data-rubric-row="net"]')), /12\.360,00/);
  assert.match(await text(page.locator('[data-savings]')), /2\.880,00/);
  assert.equal(await monthLabel(page).evaluate(el => el === document.activeElement), true);
});


test('HOLERITE calendário: teclado, anos e competências ausentes em inglês no celular', async t => {
  const page = await newPage(t, { viewport: { width: 390, height: 844 } });
  const data = PAGE_DATA();
  data.history.push({ month: '2025-12', type: 'mensal', parcel: null, net: 1100000,
    savings: { previdencia: 0, patrocinadora: 0, fgts: 0, total: 0 } });
  await mount(page, data, 'en');
  await monthLabel(page).focus();
  await page.keyboard.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Select month', exact: true });
  assert.equal(await picker.isVisible(), true);
  assert.equal(await monthLabel(page).getAttribute('aria-expanded'), 'true');
  const box = await picker.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, 'o calendário cabe na tela');
  await picker.getByRole('button', { name: 'Previous year' }).click();
  assert.equal(await picker.locator('.mp-year').innerText(), '2025');
  assert.equal(await picker.getByRole('button', { name: 'Previous year' }).isDisabled(), true);
  assert.equal(await picker.locator('[data-month="2025-11"]').isDisabled(), true);
  await picker.locator('[data-month="2025-12"]').click();
  assert.equal(await text(monthLabel(page)), 'December 2025');
  assert.match(await text(page.locator('#hol-head .phead-val')), /11,000\.00/);
  await page.keyboard.press('Space');
  assert.equal(await picker.isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await picker.count(), 0);
  assert.equal(await monthLabel(page).getAttribute('aria-expanded'), 'false');
  assert.equal(await monthLabel(page).evaluate(el => el === document.activeElement), true);
});

test('HOLERITE calendário: fecha fora, ao alternar e ao desmontar a página', async t => {
  const page = await newPage(t);
  await mount(page);
  await monthLabel(page).click();
  await monthLabel(page).click();
  assert.equal(await page.locator('.month-picker').count(), 0);
  await monthLabel(page).click();
  await page.locator('#hol-head .phead-val').click();
  assert.equal(await page.locator('.month-picker').count(), 0);
  await monthLabel(page).click();
  await page.locator('.mp-cell[data-month="2026-09"]').click();
  assert.equal(await page.locator('.month-picker').count(), 0);
  assert.equal(await text(monthLabel(page)), 'Setembro 2026');
  await monthLabel(page).click();
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.teardown());
  await mount(page);
  assert.equal(await monthLabel(page).getAttribute('aria-expanded'), 'false');
  await monthLabel(page).click();
  assert.equal(await page.locator('.month-picker').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.month-picker').count(), 0);
});
