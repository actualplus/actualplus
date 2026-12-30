'use strict';
// @ts-check
/**
 * _relatorios-harness.js — carrega web/relatorios.js num contexto de VM e expõe
 * os renderers.
 *
 * Vivia dentro de tests/relatorios-rendering.test.js. Saiu de lá quando um
 * segundo teste passou a precisar do MARKUP REAL do card Orçado vs Realizado:
 * medir layout sobre uma cópia do template no arquivo de teste é justamente
 * como um `--cols-lg` errado sobrevive — a cópia continua passando depois de a
 * produção mudar.
 *
 * Regras de domínio vêm dos módulos reais (`lib/format-shared.js`,
 * `web/components.js`); só o que depende de Chart.js, DOM e rede é stub.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.join(__dirname, '..', 'web', 'relatorios.js');

const Fmt = require('../lib/format-shared.js');
const RelatoriosModel = require('../web/relatorios-model.js');
const { realCharts } = require('./_charts-real.js');
const { fmtBRL, fmtSigned, fmtDayMonth, monthLabel, MONTH_PT, nextMonth, prevMonth } = Fmt;
const { createLocaleContext } = require('../lib/i18n.js');
const { esc, legendHtml, schedStatusBadge, lateSeverity,
        emptyState, infoIcon, chartSummary, chartCard, chartCardEmpty,
        listMoreHtml, gradeTable, gradeVal, gradeHasValue, gradeAllocHtml, gradeShareTip,
        gradeFreeTip, gradeReservaTip, payslipBadge,
      } = require('../web/components.js');

/**
 * @param {{ensureChartJs?: () => Promise<void>, cachedFetch?: Function,
 *   onMountErrorState?: Function, locale?: 'en'|'pt-BR'}} [options]
 *   `ensureChartJs`/`cachedFetch` deixam o teste controlar a carga da página
 *   (falha do Chart.js, desmonte durante a espera); `onMountErrorState`
 *   captura o retry oferecido no lugar do skeleton.
 * @returns {{api: any, charts: any[], glassRows: any[], host: {innerHTML: string},
 *   pheadCalls: any[]}}
 */
function loadRelatorios(options = {}) {
  const locale = createLocaleContext(options.locale || 'pt-BR');
  const charts = [];
  const glassRows = [];
  // O cabeçalho é montado por app.js, que este harness não carrega — o que
  // importa aqui é o que relatorios.js DECIDE passar, que é onde o rótulo
  // "poupados" ficava fixo. O markup do .phead-ctx é guardado por
  // tests/frontend-phead.test.js.
  const pheadCalls = [];
  // Serve como canvas de gráfico E como retorno de getElementById — daí os
  // métodos de elemento no stub.
  const canvas = {
    addEventListener: () => {},
    getAttribute: () => null,
    setAttribute: () => {},
  };
  // querySelectorAll stub: renderGrade varre `.grade-grp` no host para abrir os
  // buckets iniciais (mesmo padrão do fcGrade real de forecast.js). Sem isso o
  // host genérico (usado por default em toda página que não passa `hosts.*`
  // dedicado) quebraria no primeiro render — TestNode, em
  // relatorios-rendering.test.js, já segue o mesmo padrão.
  const host = { innerHTML: '', querySelectorAll: () => [] };
  const Charts = {
    originFill: realCharts().originFill,
    alpha: (color) => color,
    brlTick: () => () => '',
    chartColors: () => ({ green: '#0a0', red: '#a00', muted: '#777', border: '#ddd', blue: '#00a' }),
    chartFont: () => ({}),
    cssVar: () => '',
    defaultOptions: (options) => options,
    destroyChart: () => {},
    endLabelPlugin: () => ({}),
    ensureChartJs: options.ensureChartJs || (() => Promise.resolve()),
    yearBoundaryPlugin: (years) => ({ id: 'yearBoundary', years }),
    maskMoney: (value) => value,
  };
  /** @type {any} */
  const context = {
    ...require('../web/lib/page.js'),
    Charts,
    MONTH_PT,
    monthLabel,
    emptyState,
    esc,
    legendHtml,
    schedStatusBadge,
    chartSummary,
    chartCard,
    chartCardEmpty,
    listMoreHtml,
    fmtBRL,
    fmtDayMonth,
    gradeTable,
    gradeVal, gradeHasValue,
    gradeAllocHtml,
    gradeShareTip,
    gradeFreeTip,
    gradeReservaTip,
    payslipBadge,
    NET_WORTH_SCOPE: Fmt.NET_WORTH_SCOPE,
    Fmt,
    Locale: locale,
    fmtSigned,
    infoIcon,
    pct: Fmt.pct,
    pillarLabel: Fmt.pillarLabel,
    lateSeverity,
    mountPageHead: (el, opts) => { pheadCalls.push(opts); },
    mountErrorState: (el, message, retry) => {
      if (options.onMountErrorState) options.onMountErrorState(el, message, retry);
    },
    cachedFetch: options.cachedFetch || (() => Promise.resolve({ data: null })),
    mountMonthNav: () => ({ destroy() {} }),
    navigator: { onLine: true },
    nextMonth,
    offlineEmptyState: () => '',
    pill: () => '',
    prepareTooltipTargets: () => {},
    prevMonth,
    todayMonth: () => '2026-08',
    window: {
      Chart: function Chart(canvasArg, config) { charts.push({ canvas: canvasArg, config }); },
      Charts,
      RelatoriosModel,
      Fmt,
      Locale: locale,
      Pages: {},
      matchMedia: () => ({ matches: false }),
    },
    document: { getElementById: () => canvas },
  };
  const source = fs.readFileSync(sourcePath, 'utf8').replace(/\}\)\(\);\s*$/, `
    globalThis.__relatoriosTest = {
      RPT,
      loadRelatorios,
      teardownRelatorios,
      /** Elementos de carga/erro/conteúdo que a página real busca por id. */
      setPageRefs: function (refs) {
        relLoading = refs.loading || null;
        relError = refs.error || null;
        relRetry = refs.retry || null;
        relContent = refs.content || null;
        relHead = refs.head || null;
      },
      /** Marca uma carga já concluída sem precisar renderizar o histórico inteiro. */
      setHistoricoShown: function (shown) { _histShown = !!shown; },
      renderHead,
      renderGrade,
      renderOrcadoRealizado: function (meses, budgetSemantics) {
        return renderOrcadoRealizado(Model.buildHistoryView({ meses, budgetSemantics }).months);
      },
      renderPatrimonio,
      renderReceitaDespesa: function (meses) {
        return renderReceitaDespesa(Model.buildHistoryView({ meses }).months);
      },
      renderReceitaMix: function (meses) {
        return renderReceitaMix(Model.buildHistoryView({ meses }).months);
      },
      renderRigidez,
      renderSaldoAcumulado,
      renderTaxaPoupanca: function (meses) {
        return renderTaxaPoupanca(Model.buildHistoryView({ meses }).months);
      },
      renderXfers,
      renderConcentracao,
      renderIndicadores,
      setElements: function (elements) {
        var hosts = elements.hosts || {};
        relHead = hosts.head || elements.host;
        relGrade = hosts.grade || elements.host;
        relOrcadoRealizado = hosts.orcadoRealizado || elements.host;
        relPatrimonio = hosts.patrimonio || elements.host;
        relReceitaDespesa = hosts.receitaDespesa || elements.host;
        relReceitaMix = hosts.receitaMix || elements.host;
        relRigidez = hosts.rigidez || elements.host;
        relSaldoAcumulado = hosts.saldoAcumulado || elements.host;
        relTaxaPoupanca = hosts.taxaPoupanca || elements.host;
        relXfers = hosts.xfers || elements.host;
        relConcentracao = hosts.concentracao || elements.host;
        relIndicadores = hosts.indicadores || elements.host;
        saCanvas = elements.canvas;
        rdCanvas = elements.canvas;
        nwCanvas = elements.canvas;
        rmCanvas = elements.canvas;
        rigCanvas = elements.canvas;
        srCanvas = elements.canvas;
        xfCanvas = elements.canvas;
      },
    };
  })();`);
  vm.runInNewContext(source, context, { filename: sourcePath });
  context.__relatoriosTest.setElements({ canvas, host });
  return { api: context.__relatoriosTest, charts, glassRows, host, pheadCalls };
}

module.exports = { loadRelatorios, sourcePath };
