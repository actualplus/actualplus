// @ts-check
'use strict';

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeFundingDivergences } = require('../actual/forecast.js');

test('forecast Envelope: snapshot ausente mantém funding nulo', () => {
  const result = computeFundingDivergences({
    fcMonths: [202608],
    fundingReferenceMonth: 202608,
    expCats: [{ id: 'c-a', cat: 'Casa', grp: 'Fixos' }],
    catData: { 'c-a': { fc: { 202608: 120000 } } },
    budgetContextByMonth: new Map(),
  });

  assert.equal(result.projectedExpenses[202608], 120000);
  assert.equal(result.fundingAvailable[202608], false);
  assert.equal(result.fundedExpenses[202608], null);
  assert.equal(result.fundingGap[202608], null);
  assert.equal(result.fundingCoveragePct[202608], null);
  assert.equal(result.fundingByCategory['c-a'][202608], null);
  assert.equal(result.fundingReason[202608], 'snapshot_missing');
  assert.deepEqual(result.divergences, [], 'sem snapshot não há divergência de funding');
});

test('forecast Envelope: capacity parcial vira divergência de funding, não de forecast', () => {
  const result = computeFundingDivergences({
    fcMonths: [202608],
    fundingReferenceMonth: 202608,
    expCats: [{ id: 'c-a', cat: 'Casa', grp: 'Fixos' }],
    catData: { 'c-a': { fc: { 202608: 120000 } } },
    budgetContextByMonth: new Map([['2026-08', {
      mode: 'envelope',
      available: true,
      totals: { toBudget: 50000 },
      groups: [{ isIncome: false, hidden: false, categories: [{
        id: 'c-a', capacity: 80000, carriedIn: 60000, allocated: 20000,
      }] }],
    }]]),
  });

  assert.equal(result.fundedExpenses[202608], 80000);
  assert.equal(result.fundingGap[202608], 40000);
  assert.equal(result.divergences[0].gap, 40000);
  assert.equal(result.toBudget[202608], 50000);
  assert.equal(result.fundingReason[202608], null);
  assert.equal(result.fundingCarriedInByCategory['c-a'][202608], 60000);
  assert.equal(result.fundingAllocatedByCategory['c-a'][202608], 20000);
});

test('forecast Envelope: carry-over materializado no futuro não é contado novamente', () => {
  const snapshot = month => ({
    month,
    mode: 'envelope',
    available: true,
    totals: { toBudget: 0 },
    groups: [{ isIncome: false, hidden: false, categories: [{
      id: 'c-a', capacity: 100000, carriedIn: 100000, allocated: 0,
    }] }],
  });
  const result = computeFundingDivergences({
    fcMonths: [202608, 202609, 202610],
    fundingReferenceMonth: 202608,
    expCats: [{ id: 'c-a', cat: 'Casa', grp: 'Fixos' }],
    catData: { 'c-a': { fc: { 202608: 100000, 202609: 100000, 202610: 100000 } } },
    budgetContextByMonth: new Map([
      ['2026-08', snapshot('2026-08')],
      ['2026-09', snapshot('2026-09')],
      ['2026-10', snapshot('2026-10')],
    ]),
  });

  assert.equal(result.fundedExpenses[202608], 100000);
  assert.equal(result.fundedExpenses[202609], null);
  assert.equal(result.fundedExpenses[202610], null);
  assert.equal(result.fundingReason[202609], 'future_funding_not_defined');
  assert.equal(result.fundingByCategory['c-a'][202609], null);
  assert.deepEqual(result.divMonths, [202608]);
  assert.deepEqual(result.divTotals, { forecast: 100000, funded: 100000, gap: 0 });
  assert.equal(result.divergences[0].forecastTotal, 100000);
  assert.equal(result.divergences[0].fundingTotal, 100000);
});

test('forecast Envelope: To Budget negativo invalida cobertura sem esconder sobrealocação', () => {
  const result = computeFundingDivergences({
    fcMonths: [202608, 202609],
    fundingReferenceMonth: 202608,
    expCats: [{ id: 'c-a', cat: 'Casa', grp: 'Fixos' }],
    catData: { 'c-a': { fc: { 202608: 120000, 202609: 120000 } } },
    budgetContextByMonth: new Map([['2026-08', {
      mode: 'envelope', available: true, totals: { toBudget: -25000 },
      groups: [{ isIncome: false, hidden: false, categories: [{
        id: 'c-a', capacity: 80000, carriedIn: 60000, allocated: 20000,
      }] }],
    }]]),
  });

  assert.equal(result.toBudget[202608], -25000);
  assert.equal(result.fundingAvailable[202608], false);
  assert.equal(result.fundingReason[202608], 'envelope_overallocated');
  assert.equal(result.fundedExpenses[202608], null);
  assert.equal(result.fundingCoveragePct[202608], null);
  assert.deepEqual(result.divergences, []);
});
