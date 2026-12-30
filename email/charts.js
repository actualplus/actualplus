'use strict';
// @ts-check
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { CACHE_DIR }        = require('../lib/utils.js');
const { FONT_SANS, FS, FW } = require('./theme.js');
const { makeT, monthName } = require('./localize.js');
const { fontFaceCss } = require('./typography.js');

const CHART_RUNNER = path.join(__dirname, '..', 'scripts', 'chart-runner.js');
const CHART_RUNNER_TIMEOUT_MS = 60_000;

// Renderiza gráficos em processo Playwright isolado para não somar ~500MB de RAM
// do Chromium ao processo principal que já carrega o SDK do Actual Budget.
// spec: {viewport, deviceScaleFactor?, ready?, errorExpr?, timeout?, selectors[]}
// Devolve {[selector]: Buffer} com os PNGs.
async function _spawnChartRenderer(tmpFile, spec) {
  return new Promise((resolve, reject) => {
    const input = JSON.stringify({ file: tmpFile, ...spec });
    let stdout = '';
    let stderr = '';

    const child = spawn(process.execPath, [CHART_RUNNER], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`chart-runner timeout após ${CHART_RUNNER_TIMEOUT_MS / 1000}s`));
    }, CHART_RUNNER_TIMEOUT_MS);

    child.stdin.write(input);
    child.stdin.end();
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });

    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`chart-runner saiu com código ${code}: ${stderr.trim()}`));
        return;
      }
      try {
        const raw = JSON.parse(stdout);
        const buffers = {};
        for (const [sel, b64] of Object.entries(raw)) buffers[sel] = Buffer.from(b64, 'base64');
        resolve(buffers);
      } catch (e) {
        reject(new Error(`chart-runner JSON inválido: ${e.message}`));
      }
    });

    child.on('error', e => { clearTimeout(timer); reject(e); });
  });
}

// @font-face inline (base64) da fonte da marca (fontFaceCss, email/typography.js).
// Canvas não dispara carregamento de fonte como o DOM — os scripts dos gráficos
// fazem document.fonts.load() antes de desenhar (ver _fontReadyJs).
const FONT_WEIGHTS = [400, 500, 600, 700, 800];

// Espera as fontes da marca carregarem antes de desenhar (canvas/SVG → PNG).
const _fontReadyJs = "await Promise.all([400,700].map(w => document.fonts.load(w + \" 12px 'Plus Jakarta Sans'\"))).catch(() => {});";

// Vendor JS embutido inline para evitar dependência de CDN externo em Playwright.
// Scripts baixados de cdn.jsdelivr.net e salvos em vendor/ (sem conexão em runtime).
let _vendorCache = null;
function _loadVendorScripts() {
  if (_vendorCache) return _vendorCache;
  const vendorDir = path.join(__dirname, '..', 'vendor');
  try {
    _vendorCache = {
      chartJs:    fs.readFileSync(path.join(vendorDir, 'chart.umd.min.js'),                   'utf8'),
      datalabels: fs.readFileSync(path.join(vendorDir, 'chartjs-plugin-datalabels.min.js'),   'utf8'),
      annotation: fs.readFileSync(path.join(vendorDir, 'chartjs-plugin-annotation.min.js'),   'utf8'),
      fontFace:   fontFaceCss(FONT_WEIGHTS),
    };
  } catch (e) {
    throw new Error(`Vendor scripts ausentes em ${vendorDir}: ${e.message}`);
  }
  return _vendorCache;
}

// Cores por pilar = paleta categórica canônica --seg-* do web (cor segue a
// entidade: a mesma entidade veste a MESMA cor em todo o app, email incluso).
// Espelha getTheme().seg — teste de paridade em tests/email-theme.test.js.
const BIG4_COLORS = {
  fixed:      '#5b8bf7',  // --seg-fixos — custo estrutural
  investment: '#219e68',  // --seg-inv   — crescimento de patrimônio
  savings:    '#bd8226',  // --seg-res   — reserva de segurança
  guiltFree:  '#c25fb5',  // --seg-guilt — prazer intencional
  other:      '#8b6fc7',  // --seg-other — despesa fora dos pilares
  rest:       '#3d567f',  // --seg-free  — não alocado (slot de de-emphasis)
};

// ─── BIG 4 CHARTS ────────────────────────────────────────────────────────────

function _buildBig4ChartsScripts(t, labels, stackDatasets) {
  return `<script>
Chart.register(ChartDataLabels);
if (window['chartjs-plugin-annotation']) Chart.register(window['chartjs-plugin-annotation']);
Chart.defaults.font.family = ${JSON.stringify(FONT_SANS)};

(async () => {
  ${_fontReadyJs}

new Chart(document.getElementById('bar'), {
  type: 'bar',
  data: { labels: ${JSON.stringify(labels)}, datasets: ${JSON.stringify(stackDatasets)} },
  options: {
    animation: false, responsive: false,
    scales: {
      x: { stacked: true, ticks: { color: '${t.tickPrimary}', font: { size: ${FS.caption} }, maxRotation: 0, autoSkip: false }, grid: { display: false } },
      y: { stacked: true, min: 0, suggestedMax: 105,
           ticks: { color: '${t.tickSecondary}', font: { size: ${FS.caption} }, callback: v => v + '%' }, grid: { color: '${t.grid}' } },
    },
    plugins: {
      legend: { labels: { color: '${t.legend}', font: { size: ${FS.caption} }, padding: 12, boxWidth: 12 } },
      tooltip: { callbacks: { label: ctx => '  ' + ctx.dataset.label + ': ' + ctx.parsed.y + '%' } },
      datalabels: {
        // Rótulo só onde o segmento tem altura para ele, em PIXELS: com a escala
        // indo a 300% (gasto acima da receita), 7% de valor viravam 6 px de barra.
        display: ctx => {
          const bar = ctx.chart.getDatasetMeta(ctx.datasetIndex).data[ctx.dataIndex];
          return !!bar && Math.abs(bar.base - bar.y) >= 16;
        },
        color: ctx => ctx.dataset.labelInk[ctx.dataIndex], font: { weight: ${FW.bold}, size: ${FS.caption} },
        formatter: v => v + '%', anchor: 'center', align: 'center',
      },
    },
  },
});

  window.__big4ChartsReady = true;
})();
</script>`;
}

const BIG4_AMOUNTS = ['fixed', 'guiltFree', 'savings', 'investment', 'other'];

/** Histórico a partir do primeiro mês com dado: antes dele não há coluna nem
 * período a anunciar. Buraco no meio da janela continua na série.
 * @param {any[]|undefined} history @returns {any[]} */
function monthsWithData(history) {
  const months = history || [];
  const first = months.findIndex(month => Boolean(month.income || month.receivedIncome
    || BIG4_AMOUNTS.some(key => month[key]?.amount || month[key]?.pct)));
  return first < 0 ? [] : months.slice(first);
}

function buildBig4ChartsHtml(data, theme, context = null) {
  const t      = theme.chart;
  const tr     = makeT(context, 'charts');
  const months = monthsWithData(data.history);

  // Rótulo em duas linhas (mês sobre ano): em 552 px, doze "Set/25" lado a lado
  // encostavam uns nos outros.
  const labels = months.map(month => [
    monthName(context, month.month, 'short') + (month.partial ? '*' : ''),
    String(month.year).slice(2),
  ]);

  const targets = {
    fixed:      data.avgFixed?.target      ?? 70,
    investment: data.avgInvestment?.target ?? 5,
    savings:    data.avgSavings?.target    ?? 5,
    guiltFree:  data.avgGuiltFree?.target  ?? 20,
  };

  const rgba = (hex, a) => {
    const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
    return `rgba(${r},${g},${b},${a})`;
  };
  const bgArr = (color) => months.map(m => m.partial ? rgba(color, 0.45) : color);
  // Tinta do rótulo por segmento (theme.chart.labelInk*): escura sobre cor cheia,
  // branca sobre --seg-free e sobre o mês parcial esmaecido.
  const inkArr = (solidIsDark) => months.map(m => (solidIsDark && !m.partial ? t.labelInkDark : t.labelInkLight));

  // Barra larga o bastante para "100%" a 12 px caber dentro do segmento.
  const gap = { borderColor: t.cardBg, borderWidth: 1, borderSkipped: false, categoryPercentage: 0.9, barPercentage: 0.95 };
  const stackDatasets = [
    { label: tr('legend.fixed', 'Fixos (ref. ≤{{target}}%)', { target: targets.fixed }),
      data: months.map(m => m.fixed.pct),      backgroundColor: bgArr(BIG4_COLORS.fixed), labelInk: inkArr(true), ...gap },
    ...(data.hasGuiltFree ? [{
      label: tr('legend.guiltFree', 'Gasto livre (ref. ≤{{target}}%)', { target: targets.guiltFree }),
      data: months.map(m => m.guiltFree?.pct ?? 0), backgroundColor: bgArr(BIG4_COLORS.guiltFree), labelInk: inkArr(true), ...gap,
    }] : []),
    { label: tr('legend.savings', 'Reserva (ref. ≥{{target}}%)', { target: targets.savings }),
      data: months.map(m => m.savings.pct),    backgroundColor: bgArr(BIG4_COLORS.savings), labelInk: inkArr(true), ...gap },
    { label: tr('legend.investment', 'Investimentos (ref. ≥{{target}}%)', { target: targets.investment }),
      data: months.map(m => m.investment.pct), backgroundColor: bgArr(BIG4_COLORS.investment), labelInk: inkArr(true), ...gap },
    { label: tr('legend.other', 'Outros'), data: months.map(m => Math.max(0, m.other?.pct ?? 0)),
      backgroundColor: bgArr(BIG4_COLORS.other), labelInk: inkArr(true), ...gap },
    { label: months.some(m => m.incomeReference)
    ? tr('legend.estimatedMargin', 'Margem estimada (mês parcial) / não alocado')
    : tr('legend.unallocated', 'Não alocado'),
      data: months.map(m => Math.max(0, m.unallocated?.pct ?? 0)),
      backgroundColor: bgArr(BIG4_COLORS.rest), labelInk: inkArr(false), ...gap },
  ];

  const v = _loadVendorScripts();
  const script = _buildBig4ChartsScripts(t, labels, stackDatasets);

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8">
<style>
  ${v.fontFace}
  * { box-sizing: border-box; }
  body { background:${t.bg};font-family:${FONT_SANS};margin:0;padding:20px; }
  .card { background:${t.cardBg};margin-bottom:24px; }
</style>
</head><body>
<!-- Largura de EXIBIÇÃO (imgTag width=552) capturada a 2×: desenhado a 800 px e
     reduzido, o rótulo de 13 px chegava a ~9 px no desktop e ~6 px no telefone. -->
<div id="c-bar" class="card" style="width:552px">
  <canvas id="bar" width="552" height="320"></canvas>
</div>
<script>${v.chartJs}</script>
<script>${v.datalabels}</script>
<script>${v.annotation}</script>
${script}
</body></html>`;
}

async function generateBig4ChartImages(data, theme, context = null) {
  const html    = buildBig4ChartsHtml(data, theme, context);
  const tmpFile = path.join(CACHE_DIR, `big4-charts-${crypto.randomBytes(8).toString('hex')}.html`);
  fs.writeFileSync(tmpFile, html, 'utf8');
  try {
    const images = await _spawnChartRenderer(tmpFile, {
      viewport:  { width: 600, height: 400 },
      deviceScaleFactor: 2,
      ready:     'window.__big4ChartsReady === true',
      selectors: ['#c-bar'],
    });
    return { bar: images['#c-bar'] };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

module.exports = {
  BIG4_COLORS,
  buildBig4ChartsHtml,
  generateBig4ChartImages,
  monthsWithData,
};
