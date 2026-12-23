#!/usr/bin/env node
'use strict';
// @ts-check
// QA visual determinístico dos sete EmailDocuments. Usa exclusivamente as
// fixtures sintéticas do gerador público de screenshots.

require('../tests/_setup.js');

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const fixtures = require('../tools/screenshots/fixtures.js');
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

async function buildDocuments() {
  const big4Charts = await generateBig4ChartImages(fixtures.big4, theme);

  const weekly = buildPeriodEmailDocument({
    data: fixtures.weekly,
    theme,
    variant: 'weekly',
    publicUrl,
    context,
  });
  const executive = buildExecutiveEmailDocument(fixtures.executive, theme, { publicUrl, context });
  const big4 = buildBig4ReportDocument(fixtures.big4, big4Charts, theme, { publicUrl, context });

  const chartPayloads = {
    big4: assertChartPayloads('big4', big4, big4Charts),
  };
  console.log(`CHART_PAYLOADS:${JSON.stringify(chartPayloads)}`);

  /** @type {Array<[string, {html:string}]>} */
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
    ['executive', executive],
    ['big4', big4],
    ['monthly-spending', buildMonthlySpendingDocument(fixtures.dashboard, { publicUrl, context })],
    ['budget-forecast', buildBudgetForecastDocument(fixtures.forecast, { publicUrl, context })],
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
