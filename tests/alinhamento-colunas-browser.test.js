'use strict';
require('./_setup');

/**
 * Colunas alinhadas entre linhas: em cada lista com rótulo, barra e valor, o `left` e a largura de cada
 * coluna são os mesmos em todas as linhas, mesmo com rótulos longos e valores de magnitudes diferentes
 * (R$ 9,90 ao lado de R$ 12.345,67). Destino do Mês e Holerite usam os renderizadores reais; as categorias
 * do Plano usam o marcado de `web/plano.js` (a página inteira depende de dados de outras telas).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const {
  ROOT, chromiumLaunchOptions, addAppCss, installLocale, installSharedFormatters, installDomStubs, installMonthNav, loadWebScripts,
  assertNoOverflow,
} = require('./_web-harness.js');
const { loadMes } = require('./_mes-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

const WIDTHS = [390, 1440];
const TOLERANCE = 0.6;

/** Posições de `columns` (seletores relativos à linha) em cada linha de `rowSelector`. */
function measure({ rowSelector, columns }) {
  return [...document.querySelectorAll(rowSelector)].map(row => {
    const rowBox = row.getBoundingClientRect();
    const out = {};
    for (const [name, selector] of Object.entries(columns)) {
      const box = row.querySelector(selector)?.getBoundingClientRect();
      out[name] = box ? { left: box.left, right: box.right, width: box.width, rowLeft: rowBox.left } : null;
    }
    return out;
  });
}

async function assertAligned(page, label, rowSelector, columns, { edges = {}, minRows = 3, edgeOnly = false } = {}) {
  const rows = await page.evaluate(measure, { rowSelector, columns });
  assert.ok(rows.length >= minRows, `${label}: esperava ao menos ${minRows} linhas, achou ${rows.length}`);
  for (const name of Object.keys(columns)) {
    const edgeName = edges[name] ?? 'left';
    const first = rows[0][name];
    assert.ok(first, `${label}: coluna ${name} ausente na primeira linha`);
    rows.forEach((row, i) => {
      const box = row[name];
      assert.ok(box, `${label}: coluna ${name} ausente na linha ${i}`);
      assert.ok(Math.abs(box[edgeName] - first[edgeName]) <= TOLERANCE,
        `${label}: ${name}.${edgeName} da linha ${i} (${box[edgeName]}) difere da primeira (${first[edgeName]})`);
      assert.ok(edgeOnly || Math.abs(box.width - first.width) <= TOLERANCE,
        `${label}: largura de ${name} na linha ${i} (${box.width}) difere da primeira (${first.width})`);
    });
  }
}

const BRL = cents => cents;

test('DESTINO do mês: trilho da barra, valor e percentual alinhados entre linhas', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    const { api } = loadMes();
    const destino = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    api.setElements({ canvas: {}, hosts: { destino } });
    const groups = [
      ['🏠 Moradia, condomínio, manutenção e reformas da casa', 1234567],
      ['🚕 Transporte Urbano e Apps de corrida', 98000],
      ['🍔 Alimentação fora de casa', 4500],
      ['🎬 Lazer', 990],
      ['💊 Saúde e bem-estar', 25000],
    ];
    const total = groups.reduce((sum, [, v]) => sum + BRL(v), 0);
    api.renderDestino({
      totals: { income: total * 2, expense: total },
      buckets: Object.fromEntries(groups.map(([g]) => [g, 'fixed'])),
      income: [{ group: 'Receitas', category: 'Salário', value: total * 2 }],
      spending: groups.map(([group, value]) => ({ group, value })),
      category: groups.map(([group, value]) => ({ group, category: 'Geral', value })),
    });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.setContent(`<html><body><main class="db-main"><div class="db-scroll"><div class="db-inner dash-inner">
        <div id="dash-content"><div class="mes-view dash-desp"><div class="card">${destino.innerHTML}</div></div></div></div></div></main></body></html>`);
      await addAppCss(page);
      await assertAligned(page, `destino ${width}px`, '.destino-leg', {
        dot: '.rpt-dot', label: '.destino-leg-lbl', track: '.destino-leg-track', value: '.destino-leg-value',
      });
      await assertNoOverflow(page, { label: `destino ${width}px` });
    }
  } finally { await browser.close(); }
});

const R = (codigo, descricao, tipo, block, valor) =>
  ({ codigo, descricao, referencia: null, tipo, natureza: block, block, valor });
const SECTION = {
  tipo: 'mensal', parcela: null, gross: 0, net: 1234567, grossItems: [], grossChanges: [], changes: [],
  blocks: [{ key: 'imposto', value: 612000, pct: 0.2, items: [], changes: [] }],
  rubricas: [
    R('0001', 'Salário base e adicional por tempo de serviço acumulado', 'vencimento', 'provento', 2200000),
    R('0610', 'Hora extra', 'vencimento', 'provento', 990),
    R('2010', 'IRRF', 'desconto', 'imposto', 612000),
    R('2600', 'Previdência complementar com contribuição voluntária', 'desconto', 'previdencia', 242400),
    R('3100', 'Consignado', 'desconto', 'consignado', 1234567),
  ],
};
const CONFERENCE = {
  items: [
    { key: 'a', status: 'ok', month: '2026-10', tipo: 'mensal', expected: 1234567, date: '2026-10-29',
      credit: { amount: 1234567, accountId: 'acc1' }, difference: 0 },
    { key: 'b', status: 'divergent', month: '2026-09', tipo: 'mensal', expected: 990, date: '2026-09-29',
      credit: { amount: 1980, accountId: 'acc1' }, difference: 990 },
    { key: 'c', status: 'missing', month: '2026-08', tipo: 'decimoTerceiro', parcela: 1, expected: 98765432,
      date: '2026-08-29', credit: null, difference: null },
  ],
};
const PAGE_DATA = {
  ok: true,
  latest: { month: '2026-10', savings: { previdencia: 242400, fgts: 72000, total: 314400 }, fgtsBalance: null },
  history: [{ month: '2026-10', type: 'mensal', parcel: null, net: 1234567,
    savings: { previdencia: 242400, fgts: 72000, total: 314400 } }],
  months: ['2026-10'],
  xray: { '2026-10': { month: '2026-10', previousMonth: null, types: ['mensal'], sections: [SECTION] } },
  conference: CONFERENCE,
  accounts: [{ id: 'acc1', name: 'Conta corrente com nome bem comprido do banco principal' }],
};

async function renderHolerite(page, width, { sidebar = 0 } = {}) {
  await page.setViewportSize({ width, height: 900 });
  const content = localizeTemplate(fs.readFileSync(path.join(ROOT, 'web', 'partials', 'holerite.html'), 'utf8'),
    createLocaleContext('pt-BR'));
  await page.setContent(sidebar
    ? `<html><body><div style="display:flex;height:100vh"><aside class="db-sidebar"></aside>`
      + `<main class="db-main">${content}</main></div></body></html>`
    : content);
  await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page, 'pt-BR');
  await installDomStubs(page);
  await installMonthNav(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await page.evaluate(payload => { /** @type {any} */ (window).cachedFetch = async () => ({ data: payload, fromCache: false }); }, PAGE_DATA);
  await loadWebScripts(page, ['holerite-model.js', 'holerite.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.holerite.init(document.body));
}

test('HOLERITE: cascata, legenda do raio-x e conferência com colunas alinhadas', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    for (const width of WIDTHS) {
      await renderHolerite(page, width);
      await assertAligned(page, `cascata ${width}px`, '.hol-wf-row',
        { label: '.hol-wf-label', track: '.hol-wf-track', value: '.hol-wf-value' }, { minRows: 5, edges: { value: 'right' } });

      await page.getByRole('button', { name: 'Detalhe do salário' }).click();
      await assertAligned(page, `legenda ${width}px`, '.hol-xray .hol-legend li',
        { dot: '.hol-dot', value: 'strong', share: '.hol-share' }, { minRows: 2, edges: { value: 'right' } });

      await page.locator('[data-section="conference"], #hol-conference-section summary').first().click().catch(() => {});
      const conf = page.locator('[data-conference-row]');
      assert.equal(await conf.count(), 3, 'três linhas de conferência');
      await assertAligned(page, `conferência ${width}px`, '[data-conference-row]',
        { expected: '.hol-item-metric:nth-of-type(2) strong', credited: '.hol-item-metric:nth-of-type(3) strong',
          difference: '.hol-item-metric:nth-of-type(4) strong' },
        { edgeOnly: true, edges: { expected: 'right', credited: 'right', difference: 'right' } });
      await assertNoOverflow(page, { label: `holerite ${width}px` });
    }
  } finally { await browser.close(); }
});

test('HOLERITE 800px com sidebar aberta: conferência compacta não transborda', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    // 800px de viewport com os 220px da sidebar aberta dão 532px de conteúdo:
    // menos que os três valores fixos (456px) + folgas + selo. O arranjo
    // compacto tem que vir da largura do bloco, não da media query de viewport.
    await renderHolerite(page, 800, { sidebar: 220 });
    await page.locator('[data-section="conference"], #hol-conference-section summary').first().click().catch(() => {});
    const rows = await page.locator('[data-conference-row]').evaluateAll(elements => elements.map(row => {
      const card = row.getBoundingClientRect();
      const last = row.querySelector('.hol-item-metric:last-child strong').getBoundingClientRect();
      return {
        overflow: row.scrollWidth - row.clientWidth,
        lastRight: last.right,
        lastWidth: last.width,
        cardRight: card.right,
      };
    }));
    assert.equal(rows.length, 3, 'três linhas de conferência');
    rows.forEach((row, i) => {
      assert.ok(row.overflow <= 0,
        `conferência 800px/sidebar aberta: linha ${i} transborda ${row.overflow}px`);
      assert.ok(row.lastWidth > 0 && row.lastRight <= row.cardRight + TOLERANCE,
        `conferência 800px/sidebar aberta: último valor da linha ${i} termina em ${row.lastRight}, `
        + `fora do card (${row.cardRight})`);
    });
    await assertNoOverflow(page, { label: 'holerite 800px/sidebar aberta' });
  } finally { await browser.close(); }
});

function categoryRows() {
  const row = (name, spent, sub, pct) => `<div class="cat-row"><div class="c-dot" style="background:green"></div>
    <div class="c-name">${name}</div><div class="c-val prv">${spent}</div>
    <div class="meter"><div class="meter-fill" style="width:${pct}%;background:green"></div></div>
    <div class="c-sub">${sub}</div></div>`;
  return row('🏠 Condomínio, IPTU e manutenção da casa de praia', 'R$ 12.345,67', 'R$ 1.000,00 restantes', 70)
    + row('🎬 Lazer', 'R$ 9,90', 'R$ 5,00 restantes', 40)
    + row('💊 Saúde', 'R$ 250,00', 'R$ 12.345,67 acima do orçado', 100)
    + '<div class="cat-row cat-row--plan"><div class="c-name">🛒 Mercado do mês futuro com nome longo</div><div class="c-val prv">R$ 1.200,00</div></div>';
}

test('PLANO categorias: barra e subtexto alinhados entre linhas', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  try {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.setContent(`<html><body><main class="db-main"><div class="db-scroll"><div class="db-inner">
        <div class="cat-group open"><div class="cat-body">${categoryRows()}</div></div></div></div></main></body></html>`);
      await addAppCss(page);
      await assertAligned(page, `categorias ${width}px`, '.cat-row:not(.cat-row--plan)',
        { dot: '.c-dot', name: '.c-name', value: '.c-val', bar: '.meter', sub: '.c-sub' });
      await assertNoOverflow(page, { label: `categorias ${width}px` });
    }
  } finally { await browser.close(); }
});
