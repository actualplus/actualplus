'use strict';
require('./_setup');

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');

const chartCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-email-charts-'));
process.env.ACTUALPLUS_CACHE_DIR = chartCacheDir;

const { getTheme } = require('../email/theme.js');
const { CACHE_DIR } = require('../lib/utils.js');

after(() => fs.rmSync(chartCacheDir, { recursive: true, force: true }));

/** @type {any} */
let lastRendererSpec = null;

function loadChartsWithFakeRenderer({ exitCode = 0 } = {}) {
  const chartsPath = require.resolve('../email/charts.js');
  const mutableChildProcess = /** @type {any} */ (childProcess);
  const originalSpawn = childProcess.spawn;
  mutableChildProcess.spawn = () => {
    /** @type {any} */
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.stdin = {
      write: (/** @type {string} */ chunk) => { lastRendererSpec = JSON.parse(String(chunk)); },
      end: () => setImmediate(() => {
        if (exitCode !== 0) {
          child.stderr.emit('data', 'synthetic renderer failure');
          child.emit('close', exitCode);
          return;
        }
        child.stdout.emit('data', JSON.stringify({
          '#c-bar': Buffer.from('png').toString('base64'),
        }));
        child.emit('close', 0);
      }),
    };
    return child;
  };
  delete require.cache[chartsPath];
  try {
    return require('../email/charts.js');
  } finally {
    mutableChildProcess.spawn = originalSpawn;
  }
}

function big4ChartData() {
  return {
    history: [{
      month: 6,
      year: 2026,
      partial: false,
      fixed: { pct: 45 },
      investment: { pct: 15 },
      savings: { pct: 20 },
      guiltFree: { pct: 20 },
    }],
    hasGuiltFree: true,
    avgFixed: { target: 55 },
    avgInvestment: { target: 10 },
    avgSavings: { target: 10 },
    avgGuiltFree: { target: 25 },
  };
}

function newChartTempFiles(prefix, before) {
  return fs.readdirSync(CACHE_DIR)
    .filter(name => name.startsWith(prefix) && !before.has(name));
}

async function assertParentCleansTempFile(prefix, render) {
  const before = new Set(fs.readdirSync(CACHE_DIR));
  const chartsPath = require.resolve('../email/charts.js');
  const charts = loadChartsWithFakeRenderer({ exitCode: 1 });

  await assert.rejects(() => render(charts), /synthetic renderer failure/);
  const leaked = newChartTempFiles(prefix, before);
  for (const name of leaked) fs.rmSync(path.join(CACHE_DIR, name), { force: true });
  delete require.cache[chartsPath];
  require('../email/charts.js');

  assert.deepEqual(leaked, [], `${prefix} HTML temporário deve ser removido pelo processo pai`);
}

test('generateBig4ChartImages: séries tratam targets apenas como referências', async () => {
  const chartsPath = require.resolve('../email/charts.js');
  const charts = loadChartsWithFakeRenderer();
  const originalWriteFileSync = fs.writeFileSync;
  let renderedHtml = '';
  fs.writeFileSync = (_file, content) => { renderedHtml = String(content); };
  try {
    const images = await charts.generateBig4ChartImages(big4ChartData(), getTheme());
    assert.equal(images.bar.toString(), 'png');
  } finally {
    fs.writeFileSync = originalWriteFileSync;
    delete require.cache[chartsPath];
    require('../email/charts.js');
  }

  for (const label of [
    'Fixos (ref. ≤55%)',
    'Investimentos (ref. ≥10%)',
    'Reserva (ref. ≥10%)',
    'Gasto livre (ref. ≤25%)',
  ]) {
    assert.ok(renderedHtml.includes(label), `HTML do gráfico contém "${label}"`);
  }
  assert.doesNotMatch(renderedHtml, /\(meta [≤≥]/i);
});


test('generateBig4ChartImages: processo pai remove HTML temporário quando renderer falha', async () => {
  await assertParentCleansTempFile(
    'big4-charts-',
    charts => charts.generateBig4ChartImages(big4ChartData(), getTheme()),
  );
});

test('chart-runner remove HTML temporário mesmo quando Chromium falha ao iniciar', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-chart-runner-'));
  const tmpFile = path.join(tmpDir, 'chart.html');
  fs.writeFileSync(tmpFile, '<!doctype html><body></body>', 'utf8');

  const result = childProcess.spawnSync(process.execPath, ['scripts/chart-runner.js'], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: {
      ...process.env,
      CHROMIUM_PATH: path.join(tmpDir, 'missing-chromium'),
    },
    input: JSON.stringify({
      file: tmpFile,
      viewport: { width: 100, height: 100 },
      selectors: ['body'],
    }),
  });

  const stillExists = fs.existsSync(tmpFile);
  fs.rmSync(tmpDir, { recursive: true, force: true });

  assert.notEqual(result.status, 0, 'fixture deve forçar falha no launch do Chromium');
  assert.equal(stillExists, false, result.stderr);
});

// T2 (prova de 15/09/2026): o PNG era desenhado a 800 px e exibido a 552 px (e a
// ~358 px no telefone), então rótulo de 13 px chegava a ~9 px e ~6 px. Agora o
// canvas tem a largura de exibição e é capturado a 2×, e o rótulo dentro do
// segmento escolhe a tinta pelo contraste: branco dava 3,24:1 sobre --seg-fixos.
test('generateBig4ChartImages: desenha na largura de exibição a 2× e escolhe a tinta do rótulo', async () => {
  const chartsPath = require.resolve('../email/charts.js');
  const charts = loadChartsWithFakeRenderer();
  const originalWriteFileSync = fs.writeFileSync;
  let renderedHtml = '';
  fs.writeFileSync = (_file, content) => { renderedHtml = String(content); };
  try {
    await charts.generateBig4ChartImages({ ...big4ChartData(), history: [
      ...big4ChartData().history,
      { month: 7, year: 2026, partial: true, fixed: { pct: 30 }, investment: { pct: 5 }, savings: { pct: 5 }, guiltFree: { pct: 10 } },
    ] }, getTheme());
  } finally {
    fs.writeFileSync = originalWriteFileSync;
    delete require.cache[chartsPath];
    require('../email/charts.js');
  }
  assert.match(renderedHtml, /id="c-bar" class="card" style="width:552px"/);
  assert.match(renderedHtml, /<canvas id="bar" width="552"/);
  assert.equal(lastRendererSpec.deviceScaleFactor, 2);
  const datasets = JSON.parse(renderedHtml.match(/datasets: (\[.*?\]) \},\n/s)[1]);
  const fixed = datasets.find(dataset => dataset.label.startsWith('Fixos'));
  const rest = datasets.at(-1);
  assert.deepEqual(fixed.labelInk, ['#0f1420', '#ffffff'], 'escuro no segmento cheio; branco no mês parcial esmaecido');
  assert.deepEqual(rest.labelInk, ['#ffffff', '#ffffff'], 'não alocado (--seg-free) mantém branco');
  assert.match(renderedHtml, /color: ctx => ctx\.dataset\.labelInk\[ctx\.dataIndex\]/);
  assert.match(renderedHtml, /getDatasetMeta\(ctx\.datasetIndex\)/, 'rótulo só entra se o segmento tem altura em pixels para ele');
});
