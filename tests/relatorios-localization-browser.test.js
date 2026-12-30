// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { ROOT, chromiumLaunchOptions, addAppCss, installLocale, installDomStubs, loadWebScripts, assertNoOverflow } = require('./_web-harness.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');

function payload() {
  return {
    ok: true,
    windowMonths: 1,
    meses: [{
      month: '2026-08', label: 'Ago/26', hasData: true,
      incomeEffective: 500000, totalExpenses: 300000,
      savingsRate: 114, savingsRateTarget: 5,
      fixedBudgeted: 200000, guiltFreeBudgeted: 50000,
      fixedSpent: 200000, guiltFreeSpent: 50000, otherSpent: 50000,
      incomeRecurring: 500000, incomeVariable: 0,
    }],
    saldos: [{ month: '2026-08', label: 'Ago/26', saldo: 250000 }],
    reservaSaldos: [{ month: '2026-08', label: 'Ago/26', saldo: 100000 }],
    netWorthHistory: { '2026-08': 125000 },
    xfers: [{ month: '2026-08', label: 'Ago/26', byCategory: {
      '📈 Investimentos': { credit: 0, debit: 10000 },
    } }],
    grade: {
      label: 'Ago/26',
      months: [{ month: '2026-08', label: 'Ago/26', receita: 500000, despesa: 300000,
        aportes: 10000, saldo: 190000, saldoOrcado: 200000, transferencias: 0 }],
      incomeSources: [{ cat: 'Salário', values: [500000] }],
      buckets: [
        { key: 'fixos', values: [200000], groups: [] },
        { key: 'guilt', values: [50000], groups: [] },
        { key: 'outros', values: [50000], groups: [] },
      ],
    },
    concentracao: { windowMonths: 1, totalTxns: 10, n50: 3, n50Share: 0.5, top10Share: 0.8, largest: [] },
    tendencia: null,
    horizonteLongo: null,
    fixedRatioMax: 0.7,
    warnMarginPp: 10,
  };
}

/** @param {import('playwright').Page} page @param {'en'|'pt-BR'} locale */
async function renderRelatorios(page, locale) {
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'relatorios.html'), 'utf8');
  await page.setContent(`<main id="root">${localizeTemplate(partial, createLocaleContext(locale))}</main>`);
  await addAppCss(page);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'format-shared.js') });
  await installLocale(page, locale);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'tooltip-blocks.js') });
  await loadWebScripts(page, ['transacoes-model.js']);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'bank-logos-shared.js') });
  await loadWebScripts(page, ['components.js']);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    for (const name of ['MONTH_PT', 'todayMonth', 'todayISO', 'isFutureDate', 'prevMonth', 'nextMonth',
      'monthLabel', 'fmtDayMonth', 'fmtDayHeader', 'fmtDateFull', 'fmtDateTime', 'fmtMonths',
      'fmtBRL', 'fmtUSD', 'fmtSigned', 'formatBRLCompact', 'liveNetWorth', 'isUSDAccount',
      'pct', 'fmtPercent', 'fmtMultiple', 'NET_WORTH_SCOPE', 'pillarLabel']) {
      w[name] = w.Locale.fmt[name];
    }
    for (const name of ['esc', 'bankAvatar', 'bankLogoHtml', 'txnAccountHtml', 'txnCategoryBadge',
      'txnRowHtml', 'categoryIconHtml', 'lateSeverity', 'schedStatusBadge', 'legendHtml', 'emptyState',
      'offlineEmptyState', 'infoIcon', 'chartSummary', 'chartCard', 'chartCardEmpty', 'listMoreHtml',
      'gradeTable', 'gradeCellHtml', 'gradeVal', 'gradeHasValue', 'gradeAllocHtml', 'gradeShareTip', 'gradeFreeTip',
      'gradeReservaTip']) {
      w[name] = w.ActualUI[name];
    }
    w.fmtForCurrency = currency => (currency === 'USD' ? w.fmtUSD : w.fmtBRL);
  });
  await installDomStubs(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.serverReachable = () => true;
    w.offlineEmptyState = () => '';
    w.getViewMonth = () => '2026-08';
    w.prefetchMonths = () => Promise.resolve();
  });
  await loadWebScripts(page, ['charts.js', 'relatorios-model.js']);
  await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'chart.umd.min.js') });
  const data = payload();
  await page.evaluate(value => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async () => ({ data: value, ok: true });
  }, data);
  await loadWebScripts(page, ['relatorios.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.relatorios.init(document.getElementById('root')));
  await page.locator('#rel-content').waitFor({ state: 'visible', timeout: 15000 });
}

test('RELATÓRIOS: inglês traduz cabeçalho, cards e grade sem perder o dado', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderRelatorios(page, 'en');
  assert.equal(await page.locator('#rel-window-label').textContent(), 'History · 1 closed month');
  assert.match(await page.locator('#rel-head').innerText(), /average contribution rate/i);
  const titles = await page.locator('#rel-content .rpt-title').evaluateAll(els => els.map(el => el.textContent.trim()));
  for (const expected of ['Cash at month end', 'Income × Expenses', 'Net worth', 'Monthly contribution rate',
    'Budgeted vs Actual', 'Budget rigidity index', 'Income: recurring × variable', 'Transfers',
    'Spending concentration']) {
    assert.ok(titles.includes(expected), `${expected} ausente em ${titles.join(' | ')}`);
  }
  const grade = await page.locator('#rel-grade').textContent();
  assert.match(grade, /Actual month by month · Aug\/26/);
  assert.match(grade, /Balance after contributions/);
  assert.match(grade, /Total expenses/);
  assert.match(await page.locator('#rel-concentracao').innerText(), /10 largest/);
  assert.doesNotMatch(await page.locator('#rel-content').innerText(), /\{\{/);
  assert.doesNotMatch(await page.locator('#rel-content').innerText(),
    /Caixa no fechamento|Receita × Despesa|Orçado vs Realizado|Índice de rigidez|Não alocado|Unallocated/);
  await assertNoOverflow(page, { label: 'Relatórios en desktop' });
});

test('RELATÓRIOS: pt-BR continua com o vocabulário canônico', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderRelatorios(page, 'pt-BR');
  assert.equal(await page.locator('#rel-window-label').textContent(), 'Histórico · 1 mês fechado');
  assert.match(await page.locator('#rel-head').innerText(), /taxa de aporte média/i);
  const titles = await page.locator('#rel-content .rpt-title').evaluateAll(els => els.map(el => el.textContent.trim()));
  for (const expected of ['Caixa no fechamento', 'Receita × Despesa', 'Patrimônio', 'Taxa de aporte mensal',
    'Orçado vs Realizado', 'Índice de rigidez orçamentária', 'Receita: recorrente × variável', 'Transferências',
    'Concentração de gastos']) {
    assert.ok(titles.includes(expected), `${expected} ausente em ${titles.join(' | ')}`);
  }
  const grade = await page.locator('#rel-grade').textContent();
  assert.match(grade, /Realizado mês a mês · Ago\/26/);
  assert.match(grade, /Saldo após aportes/);
  assert.match(await page.locator('#rel-concentracao').innerText(), /10 maiores/);
});

test('RELATÓRIOS: inglês no iPhone não cria rolagem horizontal', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderRelatorios(page, 'en');
  assert.equal(await page.locator('#rel-window-label').textContent(), 'History · 1 closed month');
  await assertNoOverflow(page, { label: 'Relatórios en iPhone' });
});
