'use strict';
// @ts-check
/**
 * _mes-harness.js — carrega web/mes.js num contexto de VM e expõe os renderers
 * dos blocos do mês corrente (fluxo, calendário, destino).
 *
 * Clone de tests/_relatorios-harness.js: os renderers saíram de relatorios.js
 * para mes.js quando o Dashboard virou a página do mês (PLAN.md §3.1). Regras de
 * domínio vêm dos módulos reais (lib/format-shared.js, web/components.js); só o
 * que depende de Chart.js, DOM e rede é stub. A assinatura de `setElements`
 * espelha a do _relatorios-harness para os testes migrarem sem reescrita.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.join(__dirname, '..', 'web', 'mes.js');
const { realCharts } = require('./_charts-real.js');
const appCss = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.css'), 'utf8');

/** Valor hex de um token do `:root` de web/app.css (fonte real, não cópia). */
function cssToken(name) {
  const m = appCss.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\b`));
  return m ? m[1] : '';
}

/** A regra de tinta por contraste é do módulo real: `Charts.inkOn`/`legibleTint`
 *  são funções puras, carregadas de web/charts.js sem DOM. */
function realInkHelpers() {
  const { contrast, blend, inkOn, legibleTint } = realCharts();
  return { contrast, blend, inkOn, legibleTint };
}

const Fmt = require('../lib/format-shared.js');
const TransacoesModel = require('../web/transacoes-model.js');
const TooltipBlocks = require('../lib/tooltip-blocks.js');
const { fmtBRL, fmtSigned } = Fmt;
const { esc, legendHtml, infoIcon, chartSummary, chartCard, cardHeading, chartCardEmpty } = require('../web/components.js');

/**
 * @returns {{api: any, charts: any[], host: {innerHTML: string}, ink: any}}
 */
function loadMes(locale = 'pt-BR') {
  const charts = [];
  const DashboardModel = require('../web/dashboard-model.js')
    .createForLocale(require('../lib/i18n').createLocaleContext(locale));
  // Serve como canvas de gráfico E como retorno de getElementById (tl-canvas)
  // — daí os métodos de elemento no stub.
  const canvas = {
    addEventListener: () => {},
    getAttribute: () => null,
    setAttribute: () => {},
  };
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const Charts = {
    alpha: (color) => color,
    brlTick: () => () => '',
    chartColors: () => ({
      green: cssToken('--green-l'), red: cssToken('--red-h'), muted: cssToken('--muted'),
      border: cssToken('--border'), blue: cssToken('--accent'), text: cssToken('--text'),
    }),
    chartFont: () => ({}),
    cssVar: cssToken,
    ...realInkHelpers(),
    defaultOptions: (options) => options,
    destroyChart: chart => { if (chart) chart.destroy(); },
    endLabelPlugin: (opts) => ({ id: 'end', opts }),
    yearBoundaryPlugin: (years) => ({ id: 'yearBoundary', years }),
    maskMoney: (value) => value,
    fontFamily: 'sans-serif',
  };
  /** @type {any} */
  const context = {
    Locale: require('../lib/i18n').createLocaleContext(locale),
    Charts,
    esc,
    legendHtml,
    infoIcon,
    chartSummary,
    chartCard,
    cardHeading,
    chartCardEmpty,
    fmtBRL,
    fmtSigned,
    pct: Fmt.pct,
    window: {
      Chart: function Chart(canvasArg, config) {
        const record = { canvas: canvasArg, config, destroyed: false };
        this.destroy = () => { record.destroyed = true; };
        charts.push(record);
      },
      Charts,
      TransacoesModel,
      TooltipBlocks,
      DashboardModel,
      matchMedia: () => ({ matches: false }),
    },
    document: { getElementById: () => canvas },
  };
  vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), context, { filename: sourcePath });
  const ink = { ...realInkHelpers(), token: cssToken };
  const MesView = context.window.MesView;

  /** Recebe `{ hosts?: {...}, host? }` — mesmo estilo do _relatorios-harness. */
  function setElements(elements) {
    elements = elements || {};
    const h = elements.hosts || {};
    const fallback = elements.host || host;
    MesView.setElements({
      timeline:   h.timeline   || fallback,
      calendario: h.calendario || fallback,
      destino:    h.destino    || fallback,
      resumo:     h.resumo     || null,
    });
  }
  setElements({ canvas, host });

  return { api: { ...MesView._renderers, setElements, render: MesView.render, destroy: MesView.destroy }, charts, host, ink };
}

module.exports = { loadMes, sourcePath };
