#!/usr/bin/env node
'use strict';
// Benchmark read-only dos endpoints que propagam o BudgetContext. Ele usa o
// mesmo bootstrap/snapshot do QA visual, mas não captura screenshots nem grava
// dados no SQLite. O resultado contém somente tempos, status e prontidão.
//
// Uso:
//   node scripts/benchmark-envelope-endpoints.js --db .qa-scratch/db.sqlite \
//     --out .qa-scratch/envelope-latency.json --iterations 5
//   node scripts/benchmark-envelope-endpoints.js --baseline antes.json
//   node scripts/benchmark-envelope-endpoints.js --write-baseline antes.json

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const argValue = (flag, fallback = '') => {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const dbPath = path.resolve(argValue('--db', path.join('.qa-scratch', 'db.sqlite')));
const outputPath = path.resolve(argValue('--out', path.join('.qa-scratch', 'envelope-latency.json')));
const baselinePath = argValue('--baseline', '');
const writeBaselinePath = argValue('--write-baseline', '');
const iterations = Math.max(1, Number.parseInt(argValue('--iterations', '5'), 10) || 5);
const requestedPort = Number.parseInt(argValue('--port', '0'), 10);

const routes = Object.freeze([
  ['dashboard', '/api/dashboard'],
  ['plano', '/api/plano'],
  ['mes', '/api/mes'],
  ['forecast', '/api/forecast'],
]);

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index];
}

function summarize(samples) {
  const values = samples.map(sample => sample.ms).filter(Number.isFinite);
  return {
    samples: values.length,
    minMs: values.length ? Math.min(...values) : null,
    medianMs: percentile(values, 0.5),
    p95Ms: percentile(values, 0.95),
    maxMs: values.length ? Math.max(...values) : null,
    statuses: Object.fromEntries([...new Set(samples.map(sample => String(sample.status)))].sort()
      .map(status => [status, samples.filter(sample => String(sample.status) === status).length])),
  };
}

/**
 * Limite do plano: a regressão tolerada é o menor entre 20% e 250 ms.
 * @param {number} baselineP95
 * @param {number} currentP95
 */
function compareP95(baselineP95, currentP95) {
  const allowedRegressionMs = Math.min(baselineP95 * 0.2, 250);
  return {
    baselineP95Ms: baselineP95,
    currentP95Ms: currentP95,
    allowedRegressionMs,
    deltaMs: currentP95 - baselineP95,
    ok: currentP95 <= baselineP95 + allowedRegressionMs,
  };
}

function compareWithBaseline(current, baseline) {
  const comparison = {};
  for (const [name, result] of Object.entries(current)) {
    const before = baseline?.endpoints?.[name];
    if (!before || !Number.isFinite(before.p95Ms) || !Number.isFinite(result.p95Ms)) {
      comparison[name] = { ok: null, reason: 'p95_unavailable' };
      continue;
    }
    comparison[name] = compareP95(before.p95Ms, result.p95Ms);
  }
  return comparison;
}

/** @param {{samples: number, statuses: Record<string, number>}} summary @returns {boolean} */
function endpointHealthy(summary) {
  return summary.samples > 0 && Object.keys(summary.statuses).every(status => status === '200');
}

/** @param {Record<string, {samples: number, statuses: Record<string, number>}>} endpoints */
function unhealthyEndpoints(endpoints) {
  return Object.entries(endpoints)
    .filter(([, summary]) => !endpointHealthy(summary))
    .map(([name]) => name);
}

/** @returns {Promise<number>} */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : null;
      probe.close(error => {
        if (error) reject(error);
        else if (Number.isInteger(port) && port > 0) resolve(port);
        else reject(new Error('não foi possível reservar uma porta local'));
      });
    });
  });
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function requestEndpoint(request, route) {
  const started = process.hrtime.bigint();
  try {
    const response = await request.get(route);
    await response.body();
    return {
      ms: Number(process.hrtime.bigint() - started) / 1e6,
      status: response.status(),
    };
  } catch (error) {
    return {
      ms: Number(process.hrtime.bigint() - started) / 1e6,
      status: 'error',
      error: error instanceof Error ? error.message.slice(0, 120) : 'request_failed',
    };
  }
}

async function main() {
  if (!fs.existsSync(dbPath)) throw new Error(`SQLite não encontrado: ${dbPath}`);
  const port = requestedPort > 0 ? requestedPort : await findFreePort();

  // QA_DB_PATH/QA_CACHE_DIR precisam estar definidos antes do require: config
  // captura CACHE_DIR no carregamento e o harness gera parameters.json isolado.
  process.env.QA_DB_PATH = dbPath;
  process.env.QA_CACHE_DIR = process.env.QA_CACHE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-envelope-latency-'));
  process.env.QA_PORT = String(port);
  const harness = require('../tools/qa-visual.js');
  harness._setEnv();
  const stop = await harness._startServer();
  const playwright = require('playwright');
  const baseURL = `http://127.0.0.1:${port}`;
  const request = await playwright.request.newContext({ baseURL });
  const samples = Object.fromEntries(routes.map(([name]) => [name, []]));
  let health = null;
  try {
    const login = await request.post('/login', { form: { password: harness.PASSWORD } });
    if (login.status() < 200 || login.status() >= 400) {
      throw new Error(`login falhou: HTTP ${login.status()}`);
    }
    const healthResponse = await request.get('/api/health');
    health = await healthResponse.json();

    // Uma chamada de aquecimento reduz a influência do carregamento inicial de
    // módulos. Ela não entra no relatório nem altera o banco.
    for (const [, route] of routes) await requestEndpoint(request, route);
    for (let index = 0; index < iterations; index++) {
      for (const [name, route] of routes) samples[name].push(await requestEndpoint(request, route));
    }
  } finally {
    await request.dispose();
    await stop();
  }

  const endpoints = Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, summarize(values)]));
  const result = {
    kind: 'actualplus-endpoint-latency',
    at: new Date().toISOString(),
    db: dbPath,
    iterations,
    budget: {
      mode: health?.budgetMode ?? null,
      ready: health?.budgetReady === true,
      source: 'api/health — somente modo e prontidão',
    },
    endpoints,
    comparison: baselinePath ? compareWithBaseline(endpoints, loadJson(path.resolve(baselinePath))) : null,
  };
  writeJson(outputPath, result);
  if (writeBaselinePath) writeJson(path.resolve(writeBaselinePath), result);

  console.log(`Benchmark de endpoints — modo=${result.budget.mode ?? 'desconhecido'} pronto=${result.budget.ready}`);
  for (const [name, summary] of Object.entries(endpoints)) {
    console.log(`  ${name}: mediana=${summary.medianMs?.toFixed(1) ?? '—'}ms p95=${summary.p95Ms?.toFixed(1) ?? '—'}ms status=${JSON.stringify(summary.statuses)}`);
  }
  if (result.comparison) {
    const failed = Object.entries(result.comparison).filter(([, check]) => check.ok === false);
    console.log(failed.length ? `❌ ${failed.length} endpoint(s) acima do limite` : '✅ regressão dentro do limite aplicável');
    if (failed.length) process.exitCode = 1;
  }
  const unhealthy = unhealthyEndpoints(endpoints);
  if (unhealthy.length) {
    console.log(`❌ endpoint(s) sem HTTP 200: ${unhealthy.join(', ')}`);
    process.exitCode = 1;
  }
  console.log(`Relatório: ${outputPath}`);
}

if (require.main === module) main().catch(error => {
  console.error(`Benchmark falhou: ${error.message}`);
  process.exitCode = 1;
});

module.exports = {
  percentile, summarize, compareP95, compareWithBaseline,
  endpointHealthy, unhealthyEndpoints, findFreePort,
};
