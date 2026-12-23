'use strict';
// @ts-check
// Facade: re-exports the public API from email/ submodules.
// Explicit list preserves the original encapsulation — internal helpers
// (createRenderers, getTheme, buildChartsHtml, send, etc.) stay private.
const period    = require('./period.js');
const executive = require('./executive.js');
const morning   = require('./morning.js');
const big4      = require('./big4.js');
const transport = require('./transport.js');
const spending  = require('./monthly-spending.js');
const forecast  = require('./budget-forecast.js');

module.exports = {
  sendMorningBriefing:        morning.sendMorningBriefing,
  sendDailyReport:            period.sendDailyReport,
  sendWeeklyReport:           period.sendWeeklyReport,
  weeklyReadingFacts:         period.weeklyReadingFacts,
  sendExecutiveReport:        executive.sendExecutiveReport,
  executiveReadingFacts:      executive.executiveReadingFacts,
  sendPlainEmail:             transport.sendPlainEmail,
  sendBig4Report:             big4.sendBig4Report,
  sendMonthlySpendingReport:  spending.sendMonthlySpendingReport,
  sendBudgetForecastReport:   forecast.sendBudgetForecastReport,
};
