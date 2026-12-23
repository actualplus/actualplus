'use strict';

const { buildAllocationSummary } = require('../../actual/insights.js');

function buildDashboardFixturePayload(
  spending,
  extras = {},
  { isCurrentMonth = false, currentMonth = spending.month } = {},
) {
  const completeSpending = structuredClone(spending);
  if (isCurrentMonth) completeSpending.month = currentMonth;
  completeSpending.allocation = buildAllocationSummary(completeSpending, {
    isCurrentMonth,
    scheduledByZone: extras.dailyBudget?.scheduledByZone,
  });
  return { ok: true, isCurrentMonth, currentMonth, spending: completeSpending, ...extras };
}

module.exports = { buildDashboardFixturePayload };
