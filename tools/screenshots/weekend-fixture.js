'use strict';
// Dados sintéticos compartilhados pelo screenshot e pelos testes de interface.
const { weekendWindow } = require('../../actual/weekend-spending.js');
const dates = require('../../lib/dates.js');

function buildWeekendFixture(now = new Date('2026-06-12T14:00:00')) {
  const window = weekendWindow(now);
  const totals = [28000, 42000, 35000, 51000, 19000, 39000, 46000, 36000, 24000];
  const weekends = window.starts.map((start, index) => {
    const total = totals[index];
    const complete = start !== window.currentStart;
    const amounts = complete ? [Math.round(total * 0.25), Math.round(total * 0.5), Math.round(total * 0.25)] : [total, 0, 0];
    const days = amounts.map((amount, day) => ({ date: dates.addDays(start, day), total: amount }));
    const categories = [{ id: 'restaurant', name: 'Restaurantes e cafés', group: 'Alimentação', total }];
    const transactions = days.filter(day => day.total).map((day, i) => ({
      id: start + '-' + i, date: day.date, description: ['Café da praça', 'Restaurante do bairro', 'Delivery'][i],
      category: categories[0].name, categoryId: 'restaurant', amount: day.total,
    }));
    return { start, end: dates.addDays(start, 2), complete, total, days, categories, transactions };
  });
  return { ok: true, asOf: window.asOf, nextRefreshAt: window.nextRefreshAt,
    configured: true, categoryIssues: [], completeCount: 8, average: 37000, weekends };
}

module.exports = { buildWeekendFixture };
