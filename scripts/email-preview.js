#!/usr/bin/env node
'use strict';
// @ts-check
// Preview local dos emails com dados reais — SQLite puro, sem SDK, sem SMTP,
// sem Pushover. Chama os mesmos fetch* do pipeline e grava o HTML de cada
// email em disco para QA visual no browser.
//
// Uso:
//   node scripts/email-preview.js --db /caminho/db.sqlite \
//     [--out preview/] [--only daily,weekly,executive,big4,spending,forecast,morning] \
//     [--charts] [--public-url https://host:8765] [--sarcasmo tars|desativado] [--fixtures]
//
// --fixtures usa as fixtures sintéticas (as mesmas do QA visual) em vez do
// banco: permite conferir o texto dos e-mails em qualquer máquina, sem SDK.
//
// Sem --db usa o cache padrão do budget (mesma resolução do daemon). Em
// máquina de dev sem .env, stubs inofensivos suprem as vars obrigatórias do
// config — os caminhos exercitados aqui nunca tocam servidor.
// --charts renderiza o PNG Chart.js do Big 4 (Evolução anual) via Playwright
// (mais lento); sem a flag a seção de imagem sai omitida (mesmo fallback do
// envio real quando a geração de gráfico falha).

const path = require('path');
const fs   = require('fs');

const args   = process.argv.slice(2);
const argVal = (/** @type {string} */ flag, /** @type {string} */ def) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const hasFlag = (/** @type {string} */ flag) => args.includes(flag);

const dbArg = argVal('--db', '');
if (dbArg) process.env.AB_DIRECT_DB_PATH = path.resolve(dbArg);

// Stubs só quando não há .env (dev) — nunca mascaram configuração real.
if (!fs.existsSync(path.join(__dirname, '..', '.env'))) {
  for (const [k, v] of Object.entries({
    AB_SERVER_URL: 'http://preview.invalid',
    AB_PASSWORD:   'preview',
    AB_BUDGET_ID:  'preview',
    AB_ACCOUNTS:   'preview:Preview',
  })) {
    if (!process.env[k]) process.env[k] = v;
  }
}

const config      = require('../config/config.js');
const { big4Cfg } = require('../config/big4.js');
const { aporteAccountNames } = require('../actual/accounts.js');
const { todayStr } = require('../lib/utils.js');
const dates = require('../lib/dates.js');
const { createEmailDocument } = require('../email/document.js');

const outDir     = path.resolve(argVal('--out', path.join(__dirname, '..', 'preview')));
const publicUrl  = argVal('--public-url', config.email.publicUrl || '');
const only       = argVal('--only', '').split(',').map(s => s.trim()).filter(Boolean);
const withCharts = hasFlag('--charts');
const fixturesMode = hasFlag('--fixtures');
const sarcasmoArg = argVal('--sarcasmo', '');
const wants      = (/** @type {string} */ name) => only.length === 0 || only.includes(name);
const theme      = require('../email/theme.js').getTheme();
// O mesmo contexto do envio real: idioma confirmado + preferência de sarcasmo.
// `--sarcasmo tars|desativado` força o modo para comparar antes/depois.
const { emailLocaleContext } = require('../email/context.js');
const context = emailLocaleContext(sarcasmoArg === 'tars' || sarcasmoArg === 'desativado' ? sarcasmoArg : undefined);

async function loadBudgetContext(months) {
  const { loadBudgetContext } = require('../actual');
  try { return await loadBudgetContext(months); }
  catch (e) { report.push(`⚠️ contexto de orçamento: ${e instanceof Error ? e.message : String(e)}`); return null; }
}

/** @type {string[]} */
const report = [];

/**
 * Executa um builder de preview com isolamento de falha — um email quebrado
 * não impede os demais de renderizar.
 * @param {string} name
 * @param {() => Promise<{html:string,text:string}>|{html:string,text:string}} fn
 */
async function tryBuild(name, fn) {
  if (!wants(name)) return;
  try {
    const document = await fn();
    const htmlFile = path.join(outDir, `${name}.html`);
    const textFile = path.join(outDir, `${name}.txt`);
    fs.writeFileSync(htmlFile, document.html);
    fs.writeFileSync(textFile, document.text);
    report.push(
      `✅ ${name} → ${path.relative(process.cwd(), htmlFile)} + ${path.relative(process.cwd(), textFile)}`,
    );
  } catch (e) {
    report.push(`❌ ${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function withPreviewOmissions(document, omissions) {
  if (omissions.length === 0) return document;
  const label = `Preview local — omitido: ${omissions.join('; ')}.`;
  const escaped = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const notice = `<p style="margin:16px auto 0;max-width:608px;padding:0 20px;color:#7f8da3;font:12px/1.5 sans-serif">${escaped}</p>`;
  const html = /<\/body>/i.test(document.html)
    ? document.html.replace(/<\/body>/i, `${notice}</body>`)
    : `${document.html}${notice}`;
  return createEmailDocument({
    subject: document.subject,
    preheader: document.preheader,
    html,
    text: `${document.text}\n\nLimitações do preview\n${label}`,
  });
}

async function buildFixturePreviews() {
  const fixtures = require('../tools/screenshots/fixtures.js');
  const { buildMorningBriefingDocument } = require('../email/morning.js');
  const { buildPeriodEmailDocument } = require('../email/period.js');
  const { buildExecutiveEmailDocument } = require('../email/executive.js');
  const { buildBig4ReportDocument } = require('../email/big4.js');
  const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
  const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
  await tryBuild('daily', () => buildPeriodEmailDocument({
    data: fixtures.daily, theme, variant: 'daily', publicUrl, context,
  }));
  await tryBuild('weekly', () => buildPeriodEmailDocument({
    data: fixtures.weekly, theme, variant: 'weekly', publicUrl, context,
  }));
  await tryBuild('executive', () => buildExecutiveEmailDocument(fixtures.executive, theme, { publicUrl, context }));
  await tryBuild('big4', () => buildBig4ReportDocument(fixtures.big4, null, theme, { publicUrl, context }));
  await tryBuild('spending', () => buildMonthlySpendingDocument(fixtures.dashboard, { publicUrl, context }));
  await tryBuild('forecast', () => buildBudgetForecastDocument(fixtures.forecast, { publicUrl, context }));
  await tryBuild('morning', () => buildMorningBriefingDocument(fixtures.morning, theme, { publicUrl, context }));
  console.log(report.join('\n'));
  if (report.some(l => l.startsWith('❌'))) process.exitCode = 1;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  if (fixturesMode) return buildFixturePreviews();
  // Mesmo snapshot que o tick entrega aos dois e-mails: sem ele o preview
  // mostraria o Big-4 degradado em Envelope e não serviria para comparar
  // antes/depois de uma troca de modo.
  const periodMonthKey = todayStr().slice(0, 7);
  const periodSnapshot = (await loadBudgetContext([periodMonthKey]))?.snapshots.get(periodMonthKey) || null;

  await tryBuild('daily', async () => {
    const { fetchDailyReportData } = require('../actual');
    const { buildPeriodEmailDocument } = require('../email/period.js');
    const data = fetchDailyReportData(todayStr(), big4Cfg(), { budgetSnapshot: periodSnapshot });
    return buildPeriodEmailDocument({
      data, theme, variant: 'daily', publicUrl, context,
    });
  });

  await tryBuild('weekly', async () => {
    const { fetchWeeklyReportData } = require('../actual');
    const { buildPeriodEmailDocument } = require('../email/period.js');
    const data   = fetchWeeklyReportData(todayStr(), big4Cfg(), { budgetSnapshot: periodSnapshot });
    return buildPeriodEmailDocument({
      data, theme, variant: 'weekly', publicUrl, context,
    });
  });

  await tryBuild('executive', async () => {
    const { fetchExecutiveReportData } = require('../actual');
    const { buildExecutiveEmailDocument } = require('../email/executive.js');
    const now = new Date();
    const reportMonth = now.getMonth() === 0 ? 12 : now.getMonth();
    const reportYear = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
    const reportMonthKey = `${reportYear}-${String(reportMonth).padStart(2, '0')}`;
    const budgetContext = await loadBudgetContext([reportMonthKey]);
    const data = fetchExecutiveReportData(reportYear, reportMonth, {
      investmentAccountName: aporteAccountNames().investmentName,
      savingsAccountName: aporteAccountNames().savingsName,
      budgetSnapshot: budgetContext?.snapshots.get(reportMonthKey) || null,
    });
    return withPreviewOmissions(
      buildExecutiveEmailDocument(data, theme, { publicUrl, context }),
      ['extras de snapshot mensal (Big 4, metas, patrimônio, reserva, recorrentes e conquistas)'],
    );
  });

  await tryBuild('big4', async () => {
    const { fetchBig4History }   = require('../actual');
    const { buildBig4ReportDocument } = require('../email/big4.js');
    // Mesmos meses do envio real (sendBig4ReportEmail em orchestration/pipeline.js):
    // 12 meses FECHADOS, sem o corrente. Com o mês em andamento o preview mostrava
    // veredito parcial que o e-mail de fixture sintético nunca manda.
    const now = new Date();
    const months = Array.from({ length: 12 }, (_, index) => dates.monthKey(dates.monthsAgo(now, 12 - index)));
    const budgetContext = await loadBudgetContext(months);
    const data = await fetchBig4History(12, big4Cfg(), {
      includeCurrentMonth: false,
      budgetContextByMonth: budgetContext?.snapshots || null,
    });
    let charts = null;
    if (withCharts) {
      const { generateBig4ChartImages } = require('../email/charts.js');
      charts = await generateBig4ChartImages(data, theme);
    }
    return withPreviewOmissions(
      buildBig4ReportDocument({ ...data, reserveHealth: null }, charts, theme, { publicUrl, context }),
      [
        'saúde da reserva (snapshot)',
        ...(withCharts ? [] : ['gráficos históricos (--charts para incluir)']),
      ],
    );
  });

  await tryBuild('spending', async () => {
    const { fetchMonthlySpendingReport } = require('../actual');
    const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
    // Mês anterior JÁ FECHADO, como sendMonthlySpendingReportEmail
    // (orchestration/pipeline.js): no mês fechado não há receita agendada
    // pendente, então o preview é o e-mail inteiro.
    const monthStr = dates.monthKey(dates.monthsAgo(new Date(), 1));
    const budgetContext = await loadBudgetContext([monthStr]);
    const data = fetchMonthlySpendingReport(monthStr, undefined, 0, {
      budgetSnapshot: budgetContext?.snapshots.get(monthStr) || null,
    });
    return buildMonthlySpendingDocument(data, { publicUrl, context });
  });

  await tryBuild('forecast', async () => {
    const { fetchBudgetForecastData } = require('../actual');
    const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
    const forecastOpts = require('../actual/forecast.js').PAGE_WINDOW;
    let data = fetchBudgetForecastData(forecastOpts);
    const months = [...new Set(data.budgetContextMonths
      || [...(data.histMonths || []), ...(data.fcMonths || [])])]
      .map(ym => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`);
    const budgetContext = await loadBudgetContext(months);
    if (budgetContext) {
      data = fetchBudgetForecastData({
        ...forecastOpts,
        budgetMode: budgetContext.mode,
        budgetContextByMonth: budgetContext.snapshots,
      });
    }
    return buildBudgetForecastDocument(data, { publicUrl, context });
  });

  await tryBuild('morning', () => {
    const { fetchMorningBriefingData }   = require('../actual');
    const { loadPreferences }             = require('../lib/utils.js');
    const { buildMorningBriefingDocument } = require('../email/morning.js');
    const { onBudget, creditCards, loans, favorites } = fetchMorningBriefingData(loadPreferences().favoriteAccounts);
    // schedules/dailyBudget/alertas exigem SDK — preview mostra as seções de
    // saldos com dados reais e as demais vazias.
    return withPreviewOmissions(buildMorningBriefingDocument({
      date: todayStr(),
      schedules: [], overdueSchedules: [],
      onBudgetBalances: onBudget, creditCardBalances: creditCards, loanBalances: loans,
      favoriteBalances: favorites,
      overdraftInUse: [], creditCardInUse: [],
      dailyBudget: null, predictiveAlerts: [], overBudget: { total: 0, categories: [] },
    }, theme, { publicUrl, context }), [
      'agendamentos, orçamento diário e alertas preditivos (exigem SDK)',
    ]);
  });

  console.log(report.join('\n'));
  if (report.some(l => l.startsWith('❌'))) process.exitCode = 1;
}

main().catch(e => { console.error(`Preview falhou: ${e.message}`); process.exit(1); });
