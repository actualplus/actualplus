'use strict';
// @ts-check
// Os sete documentos de e-mail de produção montados das fixtures: os testes de
// layout no navegador e o de tamanho de HTML medem os mesmos documentos.
const { getTheme } = require('../email/theme.js');
const { buildMorningBriefingDocument } = require('../email/morning.js');
const { buildPeriodEmailDocument } = require('../email/period.js');
const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildBig4ReportDocument } = require('../email/big4.js');
const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
const { buildAnnualReviewDocument } = require('../email/annual-review.js');
const { annualReviewFixture } = require('./_annual-review-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');

const PUBLIC_URL = 'https://actual.example.com';

/** @returns {[string, { html: string }][]} */
function responsiveReportDocuments() {
  const theme = getTheme();
  return [
    ['morning', buildMorningBriefingDocument(fixtures.morning, theme, { publicUrl: PUBLIC_URL })],
    ['daily', buildPeriodEmailDocument({
      data: fixtures.daily, theme, variant: 'daily', publicUrl: PUBLIC_URL,
    })],
    ['weekly', buildPeriodEmailDocument({
      data: fixtures.weekly, theme, variant: 'weekly', publicUrl: PUBLIC_URL,
    })],
    ['executive', buildExecutiveEmailDocument(fixtures.executive, theme, { publicUrl: PUBLIC_URL })],
    ['big4', buildBig4ReportDocument(fixtures.big4, null, theme, { publicUrl: PUBLIC_URL })],
    ['monthly-spending', buildMonthlySpendingDocument(fixtures.dashboard, { publicUrl: PUBLIC_URL })],
    ['budget-forecast', buildBudgetForecastDocument(fixtures.forecast, { publicUrl: PUBLIC_URL })],
  ];
}

/** A Revisão anual fica fora da lista acima: tem fixture e teto de tamanho próprios.
 * @param {<T>(value: T) => T} [transform] altera o resumo antes da montagem
 * @returns {[string, { html: string }]} */
function annualReviewReportDocument(transform = value => value) {
  const summary = transform(annualReviewFixture({ unquoted: true }));
  return ['annual-review', buildAnnualReviewDocument(summary, getTheme())];
}

module.exports = { PUBLIC_URL, responsiveReportDocuments, annualReviewReportDocument };
