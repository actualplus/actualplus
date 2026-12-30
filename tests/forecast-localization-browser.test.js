// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const {
  ROOT, chromiumLaunchOptions, addAppCss, installLocale, installDomStubs, loadWebScripts, assertNoOverflow,
} = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { shapeForecastForWeb, computeNetWorthProjection } = require('../actual/forecast.js');

const SALDO_BASE = 1500000;
const OFF_BUDGET = { anchor: 60000000, drift: 150000 };

function payload() {
  const raw = JSON.parse(JSON.stringify(fixtures.forecast));
  raw.oneoffs = raw.oneoffs.concat([{ name: 'Festival de inverno', occ: [202608], amt: -90000, catId: 'cinema' }]);
  const shaped = shapeForecastForWeb(raw, fixtures.forecastBig4Cfg, SALDO_BASE, raw.saldoHoje);
  return {
    ok: true,
    ...shaped,
    kpis: { ...shaped.kpis, reservaHoje: raw.reservaHoje },
    liquidez: raw.liquidez,
    asOf: raw.asOf,
    projecaoFim: raw.projecaoFim,
    projecaoIndisponivel: false,
    netWorthProjection: computeNetWorthProjection(shaped, raw, OFF_BUDGET),
    projecao: [
      { date: '2026-07-05', name: 'Aluguel', catId: 'aluguel', category: 'Aluguel', group: 'Moradia', amount: -180000, cumulative: SALDO_BASE - 180000, overdue: true },
      { date: '2026-07-10', name: 'Salário', catId: null, category: null, group: null, amount: 1185000, cumulative: SALDO_BASE - 180000 + 1185000 },
    ],
  };
}

/** @param {import('playwright').Page} page @param {'en'|'pt-BR'} locale
 *  @param {(data: any) => void} [mutate] */
async function renderForecast(page, locale, mutate) {
  const partial = fs.readFileSync(path.join(ROOT, 'web', 'partials', 'forecast.html'), 'utf8');
  const { createLocaleContext } = require('../lib/i18n.js');
  const { localizeTemplate } = require('../lib/localized-template.js');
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
    for (const name of ['esc', 'bankAvatar', 'bankLogoHtml', 'txnAccountHtml', 'txnCategoryBadge',
      'txnRowHtml', 'dateCellHtml', 'categoryIconHtml', 'lateSeverity', 'schedStatusBadge', 'legendHtml', 'emptyState',
      'offlineEmptyState', 'infoIcon', 'chartSummary', 'chartCard', 'chartCardEmpty', 'listMoreHtml',
      'gradeTable', 'gradeCellHtml', 'gradeVal', 'gradeHasValue', 'gradeAllocHtml', 'gradeShareTip', 'gradeFreeTip', 'compactSelect',
      'gradeReservaTip', 'noteFactsHtml', 'installmentChipHtml', 'paginationWindow', 'paginationControls']) {
      w[name] = w.ActualUI[name];
    }
    w.fmtForCurrency = currency => (currency === 'USD' ? w.fmtUSD : w.fmtBRL);
  });
  // Em produção app.js reexporta estes globais do Locale; o harness os publica
  // do format-shared padrão. Reaponta para o contexto do teste.
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    for (const name of ['MONTH_PT', 'todayMonth', 'todayISO', 'isFutureDate', 'prevMonth', 'nextMonth',
      'monthLabel', 'fmtDayMonth', 'fmtDayHeader', 'fmtDateFull', 'fmtDateTime', 'fmtMonths',
      'fmtBRL', 'fmtUSD', 'fmtSigned', 'formatBRLCompact', 'liveNetWorth', 'isUSDAccount',
      'pct', 'fmtPercent', 'fmtMultiple', 'NET_WORTH_SCOPE', 'pillarLabel']) {
      w[name] = w.Locale.fmt[name];
    }
  });
  await installDomStubs(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.serverReachable = () => true;
    w.offlineEmptyState = () => '';
  });
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'irpf-monthly.js') });
  await loadWebScripts(page, ['plano-model.js', 'charts.js', 'liquidez-model.js', 'cenario-model.js', 'cenario-alternativas.js', 'cenario-comparacao-model.js', 'cenario-exemplos.js', 'forecast-model.js', 'forecast-totais-model.js']);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'installments-text.js') });
  await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'chart.umd.min.js') });
  const data = payload();
  if (mutate) mutate(data);
  await page.evaluate(value => {
    const w = /** @type {any} */ (window);
    w.cachedFetch = async () => ({ data: value, ok: true });
  }, data);
  await loadWebScripts(page, ['cenario-comparacao.js', 'forecast-ano-model.js', 'forecast-ano.js', 'forecast.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.forecast.init(document.getElementById('root')));
  await page.locator('#fc-content').waitFor({ state: 'visible', timeout: 15000 });
}

test('PROJEÇÃO: inglês traduz cabeçalho, gráficos, grade e 60 dias sem perder o dado', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, 'en');
  assert.equal((await page.locator('#fc-period').innerText()).trim(), 'Jul/26–Dec/26');
  assert.match(await page.locator('#fc-head').innerText(), /projected cash at the end of Dec\/26/i);
  const titles = await page.locator('#fc-content .rpt-title').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(titles.slice(0, 4), ['Projected cash', 'Net worth projection',
    'Projected Income × Expenses', 'Income allocation · pillars']);
  assert.equal(await page.locator('#fc-base-note').innerText(), '3 of 6 months with a defined budget.');
  assert.match(await page.locator('#fc-grade').textContent(), /Projection month by month · Jul\/26–Dec\/26/);
  assert.match(await page.locator('#fc-grade').textContent(), /Income/);
  assert.match(await page.locator('#fc-grade').textContent(), /Total expenses/);
  assert.match(await page.locator('#fc-grade').textContent(), /Unallocated/);
  assert.match(await page.locator('#fc-projecao').textContent(), /Description/);
  assert.match(await page.locator('#fc-projecao').textContent(), /Jul 5/);
  assert.match(await page.locator('#fc-diverg').textContent(), /Jul\/26–Sep\/26/);
  assert.match(await page.locator('#fc-projecao').textContent(), /Overdue/);
  assert.doesNotMatch(await page.locator('#fc-content').innerText(), /\{\{/);
  const summary = await page.locator('#fc-summary-acum').innerText();
  assert.match(summary, /Projected\./);
  assert.match(summary, /Jul: balance/);
  assert.doesNotMatch(await page.locator('#fc-content').innerText(), /Caixa projetado|Receita|Não alocado|Atrasado/);
  await assertNoOverflow(page, { label: 'Projeção en desktop' });
});

test('PROJEÇÃO: pt-BR continua idêntico ao texto de hoje', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, 'pt-BR');
  assert.equal((await page.locator('#fc-period').innerText()).trim(), 'Jul/26–Dez/26');
  assert.match(await page.locator('#fc-head').innerText(), /Caixa projetado no fim de Dez\/26/i);
  const titles = await page.locator('#fc-content .rpt-title').evaluateAll(els => els.map(el => el.textContent.trim()));
  assert.deepEqual(titles.slice(0, 4), ['Caixa projetado', 'Projeção de patrimônio',
    'Receita × Despesa projetadas', 'Alocação da receita · pilares']);
  assert.equal(await page.locator('#fc-base-note').innerText(), '3 de 6 meses com orçamento definido.');
  assert.match(await page.locator('#fc-grade').textContent(), /Projeção mês a mês · Jul\/26–Dez\/26/);
  assert.match(await page.locator('#fc-projecao').textContent(), /Atrasado/);
});

test('PROJEÇÃO: fatura fechada com pagamentos renderiza modos e simulador a 1440 e 390 px', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());

  /** Fatura fechada estimada: compras menos créditos e pagamentos já feitos. */
  const closedBillWithPayments = data => {
    data.accountCash = JSON.parse(JSON.stringify(fixtures.forecast.accountCash));
    const bill = data.accountCash.cardBills.find(row => row.date === '2026-06-22');
    bill.estimated = true;
    bill.amount = 234000;
    bill.detail = {
      state: 'closed', start: '2026-05-29', end: '2026-06-28',
      purchases: { count: 3, amount: 246345 }, credits: { count: 0, amount: 0 }, payments: 12345,
    };
  };

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    await renderForecast(page, 'pt-BR', closedBillWithPayments);

    const badge = page.locator('.fc-estimate-badge[data-tooltip*="Pagamentos depois do fechamento"]').first();
    assert.equal(await badge.count(), 1, `${viewport.width}px: fatura fechada com pagamentos não ganhou o selo`);
    const tooltip = (await badge.getAttribute('data-tooltip')).replace(/\u00a0/g, ' ');
    assert.match(tooltip, /Pagamentos depois do fechamento: −R\$ 123,45/);
    assert.doesNotMatch(tooltip, /Missing translation/);

    assert.equal(await page.locator('#fc-base').isVisible(), true, `${viewport.width}px: seletor de modos ausente`);
    assert.equal(await page.locator('#fc-cen-open').isVisible(), true, `${viewport.width}px: simulador ausente`);
    assert.equal(await page.locator('#fc-error').isVisible(), false, `${viewport.width}px: a página caiu em erro`);
    await page.close();
  }
});

/** 14 meses de parcelas, o 1º com 12: passa de 12 meses e de 10 parcelas. */
function manyInstallments(data) {
  const months = Array.from({ length: 14 }, (_, m) => {
    const count = m === 0 ? 12 : 2;
    return {
      month: `${2026 + Math.floor((7 + m) / 12)}-${String((7 + m) % 12 + 1).padStart(2, '0')}`, count, amount: count * 10000,
      items: Array.from({ length: count }, (_, i) => ({
        date: '2026-08-10', name: `Compra ${m}.${i}`, number: i + 1, total: count, amount: 10000,
      })),
    };
  });
  data.futureInstallments = { count: 38, amount: 380000, months };
}

/** @type {['en'|'pt-BR', Record<string, string>][]} */
const INSTALLMENT_CASES = [
  ['en', { title: 'Future installments', status: '1–12 of 14', next: 'Next', more: 'Show all (2 more)', status2: '13–14 of 14' }],
  ['pt-BR', { title: 'Parcelas futuras', status: '1–12 de 14', next: 'Próxima', more: 'Mostrar todas (mais 2)', status2: '13–14 de 14' }],
];
for (const [locale, expected] of INSTALLMENT_CASES) {
  test(`PROJEÇÃO: parcelas futuras paginadas seguem o idioma da página (${locale})`, async t => {
    const browser = await chromium.launch(chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage();
    await renderForecast(page, locale, manyInstallments);
    const card = page.locator('#fc-installments');
    assert.match(await card.locator('.rpt-title').innerText(), new RegExp(expected.title, 'i'));
    assert.equal((await card.locator('.ins-page-status').innerText()).trim(), expected.status);
    assert.equal((await card.locator('[data-inst-go="1"]').innerText()).trim(), expected.next);
    assert.equal((await card.locator('[data-inst-more]').first().textContent()).trim(), expected.more);
    await card.locator('[data-inst-go="1"]').click();
    assert.equal((await card.locator('.ins-page-status').innerText()).trim(), expected.status2);
  });
}

test('PROJEÇÃO: inglês no iPhone não cria rolagem horizontal', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await renderForecast(page, 'en');
  assert.match(await page.locator('#fc-head').innerText(), /projected cash at the end of Dec\/26/i);
  await assertNoOverflow(page, { label: 'Projeção en iPhone' });
});

test('PROJEÇÃO: cache antigo sem netWorthProjection.months mantém o eixo localizado alinhado', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, 'en', data => { delete data.netWorthProjection.months; });
  const summary = await page.locator('#fc-summary-nw').textContent();
  assert.match(summary, /^Projected\. Close Jun: balance/);
  assert.match(summary, /Dec: balance/);
  assert.doesNotMatch(summary, /Jun: balance.*Jun: balance/);
});
