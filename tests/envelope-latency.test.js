'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  percentile, summarize, compareP95, compareWithBaseline,
  endpointHealthy, unhealthyEndpoints,
} = require('../scripts/benchmark-envelope-endpoints.js');

test('benchmark: percentil e resumo são determinísticos', () => {
  assert.equal(percentile([30, 10, 20, 40, 50], 0.5), 30);
  assert.deepEqual(summarize([
    { ms: 10, status: 200 }, { ms: 20, status: 200 }, { ms: 40, status: 500 },
  ]), {
    samples: 3, minMs: 10, medianMs: 20, p95Ms: 40, maxMs: 40,
    statuses: { '200': 2, '500': 1 },
  });
});

test('benchmark: limite de regressão é o menor entre 20% e 250 ms', () => {
  assert.deepEqual(compareP95(100, 119), {
    baselineP95Ms: 100, currentP95Ms: 119, allowedRegressionMs: 20,
    deltaMs: 19, ok: true,
  });
  assert.equal(compareP95(2000, 2250).allowedRegressionMs, 250);
  assert.equal(compareP95(2000, 2251).ok, false);
});

test('benchmark: compara somente endpoints com P95 válido', () => {
  const checks = compareWithBaseline(
    { dashboard: { p95Ms: 120 }, forecast: { p95Ms: null } },
    { endpoints: { dashboard: { p95Ms: 100 }, forecast: { p95Ms: 100 } } },
  );
  assert.equal(checks.dashboard.ok, true);
  assert.deepEqual(checks.forecast, { ok: null, reason: 'p95_unavailable' });
});

test('benchmark: exige amostras e HTTP 200 em todos os endpoints', () => {
  assert.equal(endpointHealthy({ samples: 2, statuses: { '200': 2 }}), true);
  assert.equal(endpointHealthy({ samples: 2, statuses: { '200': 1, '500': 1 }}), false);
  assert.deepEqual(unhealthyEndpoints({
    dashboard: { samples: 2, statuses: { '200': 2 }},
    plano: { samples: 2, statuses: { '200': 1, error: 1 }},
    forecast: { samples: 0, statuses: {}},
  }), ['plano', 'forecast']);
});
