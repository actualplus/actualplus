#!/usr/bin/env node
'use strict';
// @ts-check
// QA visual determinístico dos EmailDocuments. Usa exclusivamente as
// fixtures sintéticas do gerador público de screenshots.

require('../tests/_setup.js');

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const fixtures = require('../tools/screenshots/fixtures.js');
const { annualReviewFixture } = require('../tests/_annual-review-fixture.js');
const { buildAnnualReviewDocument } = require('../email/annual-review.js');
const { getTheme } = require('../email/theme.js');
const { buildMorningBriefingDocument } = require('../email/morning.js');
const { buildPeriodEmailDocument } = require('../email/period.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildBig4ReportDocument } = require('../email/big4.js');
const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
const { generateBig4ChartImages } = require('../email/charts.js');

const args = process.argv.slice(2);

/**
 * @param {string} flag
 * @param {string} fallback
 */
function argValue(flag, fallback) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

/** @type {'dark'} */
const colorScheme = 'dark';

const outDir = path.resolve(argValue('--out', path.join(__dirname, '..', '.qa-scratch', 'email-dark')));
const empty = args.includes('--empty');
const saveDocuments = args.includes('--documents');
const publicUrl = 'https://actual.example.com';
const theme = getTheme();
const widths = [608, 390];
const sarcasmoArg = argValue('--sarcasmo', '');
// Mesmo contexto do envio: a QA visual também precisa cobrir o modo TARS.
const { emailLocaleContext } = require('../email/context.js');
const context = emailLocaleContext(sarcasmoArg === 'tars' || sarcasmoArg === 'desativado' ? sarcasmoArg : undefined);

function assertChartPayloads(report, document, charts) {
  const buffers = Object.values(charts).filter(Buffer.isBuffer);
  if (buffers.length === 0) throw new Error(`${report}: nenhum gráfico PNG foi gerado`);
  for (const buffer of buffers) {
    const payload = `data:image/png;base64,${buffer.toString('base64')}`;
    if (!document.html.includes(payload)) {
      throw new Error(`${report}: EmailDocument não incorporou um gráfico PNG gerado`);
    }
  }
  return buffers.length;
}

function emptyFixtures() {
  const executive = {
    ...fixtures.executive, reading: null, workTrips: null,
    receita: { total: 0, sources: [] },
    despesas: { operationalTotal: 0, byGroup: [], byCategory: [] },
    investimentos: { balance: 0, grossIn: 0, grossOut: 0, net: 0 },
    economias: null, savingsRate: null, netWorth: null, big4: null,
    reserveHealth: null, fixedRatio: null, goalProgress: null,
    savingsGoalProgress: null, achievements: [], recurring: null,
    accountBalances: [], onBudgetBalances: [], offBudgetBalances: [],
  };
  const big4 = { history: [], hasGuiltFree: false, adherenceScore: 0, okCount: 0, maxOk: 0, avgIncome: 0 };
  const forecast = {
    ...fixtures.forecast, nMonths: 0, histMonths: [], expGrps: [], fcMonths: [],
    avgInc: 0, medInc: 0, totalAvgExp: 0, totalMedExp: 0, divergences: [], oneoffs: [],
  };
  return { executive, big4, forecast };
}

/** @returns {Promise<Array<[string, {html: string, text: string}]>>} */
async function buildDocuments() {
  /** @type {[string, {html: string, text: string}]} */
  const annual = ['annual-review', buildAnnualReviewDocument(
    annualReviewFixture({ empty, workTrips: !args.includes('--no-work-trips') }), theme, { context, publicUrl })];
  if (args.includes('--annual-only')) return [annual];
  const sample = empty ? emptyFixtures() : fixtures;
  const big4Charts = empty ? {} : await generateBig4ChartImages(sample.big4, theme);
  /** @type {Array<[string, {html: string, text: string}]>} */
  const monthly = [
    ['executive', buildExecutiveEmailDocument(sample.executive, theme, { publicUrl, context })],
    ['big4', buildBig4ReportDocument(sample.big4, big4Charts, theme, { publicUrl, context })],
    ['budget-forecast', buildBudgetForecastDocument(sample.forecast, { publicUrl, context })],
  ];
  if (empty) return [...monthly, annual];
  const chartPayloads = { big4: assertChartPayloads('big4', monthly[1][1], big4Charts) };
  console.log(`CHART_PAYLOADS:${JSON.stringify(chartPayloads)}`);

  const weekly = buildPeriodEmailDocument({
    data: fixtures.weekly,
    theme,
    variant: 'weekly',
    publicUrl,
    context,
  });
  /** @type {Array<[string, {html: string, text: string}]>} */
  const documents = [
    ['morning', buildMorningBriefingDocument(fixtures.morning, theme, { publicUrl, context })],
    ['daily', buildPeriodEmailDocument({
      data: fixtures.daily,
      theme,
      variant: 'daily',
      publicUrl,
      context,
    })],
    ['weekly', weekly],
    ...monthly,
    annual,
    ['monthly-spending', buildMonthlySpendingDocument(fixtures.dashboard, { publicUrl, context })],
  ];
  return documents;
}

function chromiumLaunchOptions() {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return { headless: true };
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(candidate => fs.existsSync(candidate));
  return system ? { headless: true, executablePath: system } : { headless: true };
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const documents = await buildDocuments();
  if (saveDocuments) for (const [name, document] of documents) {
    fs.writeFileSync(path.join(outDir, `${name}.html`), document.html);
    fs.writeFileSync(path.join(outDir, `${name}.txt`), document.text);
  }

  let captures = 0;
  let overflowFailures = 0;
  let pageErrors = 0;
  let consoleErrors = 0;
  const browser = await chromium.launch(chromiumLaunchOptions());

  try {
    // As capturas são independentes: todas em paralelo no mesmo navegador.
    const jobs = documents.flatMap(([report, emailDocument]) => widths.map(width => ({ report, emailDocument, width })));
    await Promise.all(jobs.map(async ({ report, emailDocument, width }) => {
      const page = await browser.newPage({
        viewport: { width, height: 100 },
        deviceScaleFactor: 1,
        colorScheme,
        reducedMotion: 'reduce',
      });
      page.on('pageerror', error => {
        pageErrors += 1;
        console.error(`[${report}-${width}] pageerror: ${error.message}`);
      });
      page.on('console', message => {
        if (message.type() !== 'error') return;
        consoleErrors += 1;
        console.error(`[${report}-${width}] console.error: ${message.text()}`);
      });

      // HTML local: `load` já espera as imagens; `networkidle` só somava 500ms.
      await page.setContent(emailDocument.html, { waitUntil: 'load' });
      const overflow = await page.evaluate(() => {
        const root = document.documentElement;
        const body = document.body;
        return {
          scrollWidth: Math.max(root.scrollWidth, body.scrollWidth),
          clientWidth: Math.min(root.clientWidth, body.clientWidth),
        };
      });
      if (overflow.scrollWidth > overflow.clientWidth) {
        overflowFailures += 1;
        console.error(
          `[${report}-${width}] overflow: scrollWidth=${overflow.scrollWidth} clientWidth=${overflow.clientWidth}`,
        );
      }

      await page.screenshot({
        path: path.join(outDir, `${report}-${width}.png`),
        type: 'png',
        fullPage: true,
      });
      captures += 1;
      await page.close();
    }));
  } finally {
    await browser.close();
  }

  const summary = {
    reports: documents.length,
    captures,
    overflowFailures,
    pageErrors,
  };
  console.log(JSON.stringify(summary));
  if (overflowFailures > 0 || pageErrors > 0 || consoleErrors > 0) {
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
