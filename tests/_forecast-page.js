'use strict';
// Carrega web/forecast.js num vm com o IIFE reaberto, para os testes de unidade
// exercitarem a aritmética da página sem browser. O contexto é o mesmo de
// produção (web/lib/page.js e web/components.js reais); só o DOM é stub.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { realCharts } = require('./_charts-real.js');

const sourcePath = path.join(__dirname, '..', 'web', 'forecast.js');

/**
 * API interna da página exposta aos testes.
 * @param {any} context
 * @returns {any}
 */
function loadForecastFromContext(context) {
  const source = fs.readFileSync(sourcePath, 'utf8').replace(/\}\)\(\);\s*$/, `
    globalThis.__fcTest = {
      _scenario,
      _reservaAcumulada: typeof _reservaAcumulada === 'function' ? _reservaAcumulada : undefined,
      _resolveBase,
      _resolveBaseOnce: typeof _resolveBaseOnce === 'function' ? _resolveBaseOnce : undefined,
      loadForecast,
      teardownForecast,
      _runway,
      _renderHead,
      _renderProjecao,
      _cashContext,
      setCashView: function (view) { _cashView = view; },
      setLoaderRefs: function (refs) {
        fcLoading = refs.loading || null;
        fcError = refs.error || null;
        fcContent = refs.content || null;
      },
      _renderBaseSelector,
      _renderGrade,
      _renderChartAcum,
      _renderChartRd,
      _renderChartB4,
      _bucketsAbertosInicial,
      FC_BUCKETS_COLAPSADOS,
      disable: function (ids) { _gradeDisabled = new Set(ids); },
      _cenarioView,
      _comparisonColumns,
      _opText,
      _opNotes,
      setOps: function (ops) { _cenario = Alternativas.setOps(Alternativas.create(), ops); },
      results: function () { return _cenarioResults; },
      setAlternatives: function (lists) {
        // Lista vazia também é uma alternativa; setOps não a criaria.
        _cenario = lists.reduce(function (state, ops) {
          return Alternativas.add(state, ops);
        }, Alternativas.create());
      },
      // Simula o clique no seletor: além de trocar a base, marca a escolha do
      // usuário (a promoção automática só vale antes dela).
      setBase: function (b) { _fcBase = b; _baseChosen = true; },
      _big4CardTotals,
      _nwCardTotals,
      _cardTips,
      setRenderRefs: function (refs) {
        fcHead = refs.head || null;
        fcPeriod = refs.period || null;
        fcBase = refs.base || null;
        fcGrade = refs.grade || null;
        fcCanvasAcum = refs.canvasAcum || null;
        fcChartAcumCard = refs.cardAcum || null;
        fcCanvasRd = refs.canvasRd || null;
        fcChartRdCard = refs.cardRd || null;
        fcCanvasB4 = refs.canvasB4 || null;
        fcChartB4Card = refs.cardB4 || null;
        fcB4Legend = refs.legendB4 || null;
        fcCanvasNw = refs.canvasNw || null;
        fcChartNwCard = refs.cardNw || null;
        fcProjecao = refs.projecao || null;
      },
      chartConfigs: globalThis.chartConfigs,
      headCalls: globalThis.headCalls,
    };
  })();`);
  vm.runInNewContext(source, context, { filename: sourcePath });
  return context.__fcTest;
}

/** Contexto mínimo da página: Charts, Locale e formatadores reais. */
function pageContext() {
  const chartConfigs = [];
  const headCalls = [];
  // Em produção estes chegam de web/app.js ao escopo global; o carregador de
  // página (lib/page.js) os lê na hora da falha.
  const locale = require('../lib/i18n.js').createLocaleContext('pt-BR');
  return {
    chartConfigs,
    headCalls,
    Locale: locale,
    performance: { now: () => 0 },
    serverReachable: () => true,
    offlineEmptyState: () => 'offline',
    mountErrorState: () => {},
    window: {
      Charts: {
        chartColors: () => ({ green: 'green', red: 'red', muted: 'muted', border: 'border' }),
        cssVar: () => '', alpha: (c) => c, destroyChart: () => {},
        originFill: realCharts().originFill,
        endLabelPlugin: (opts) => ({ id: 'end', opts }), defaultOptions: (opts) => opts,
        yearBoundaryPlugin: (years) => ({ id: 'yearBoundary', years }),
        money: (v) => {
          if (v == null) throw new Error('Charts.money recebeu null');
          return String(v);
        },
        moneyText: (v) => {
          if (v == null) throw new Error('Charts.moneyText recebeu null');
          return String(v);
        },
        maskMoney: (v) => v, chartFont: () => ({}), brlTick: () => () => '',
      },
      Chart: function (_canvas, config) { chartConfigs.push(config); return { resize() {} }; },
      PlanoModel: { stackedAxis: () => ({ min: 0, max: 100 }) },
      LiquidezModel: require('../web/liquidez-model.js'),
      TransacoesModel: require('../web/transacoes-model.js'),
      CenarioModel: require('../web/cenario-model.js'),
      CenarioAlternativas: require('../web/cenario-alternativas.js'),
      CenarioComparacaoModel: require('../web/cenario-comparacao-model.js'),
      CenarioExemplos: require('../web/cenario-exemplos.js'),
      Locale: locale,
      ForecastModel: require('../web/forecast-model.js'),
      ForecastTotaisModel: require('../web/forecast-totais-model.js'),
      // O seletor de visão (web/forecast-ano.js) aqui só repassa a janela de 12 meses.
      ForecastAno: (() => {
        let loadWindow = () => Promise.resolve();
        return { init: (_root, view) => { loadWindow = view.load; }, load: () => loadWindow(),
          offer: () => {}, teardown: () => {} };
      })(),
      Pages: {},
    },
    document: {},
    CSS: { escape: (s) => s },
    // Ciclo de vida real (web/lib/page.js), não um stub: o módulo é o mesmo que
    // a página usa em produção. `pct` idem, da fonte única.
    ...require('../web/lib/page.js'),
    ...require('../web/components.js'),
    pct: require('../lib/format-shared.js').pct,
    // Idem: o escopo do patrimônio é o MESMO texto de Contas e Relatórios, e
    // web/app.js o reexpõe como global em produção.
    NET_WORTH_SCOPE: require('../lib/format-shared.js').NET_WORTH_SCOPE,
    // Nome do pilar: catálogo único, como web/app.js reexpõe em produção.
    pillarLabel: require('../lib/format-shared.js').pillarLabel,
    esc: (v) => String(v),
    fmtBRL: (v) => {
      if (v == null) throw new Error('fmtBRL recebeu null');
      return `R$ ${v}`;
    },
    // A grade mês a mês imprime o compacto (a coluna não comporta o valor
    // cheio com 12 meses). A guarda de null vale para ele igual: uma lacuna
    // formatada como dinheiro é a mesma mentira em qualquer escala.
    formatBRLCompact: (v, opts) => {
      if (v == null) throw new Error('formatBRLCompact recebeu null');
      return require('../lib/format-shared.js').formatBRLCompact(v, opts);
    },
    fmtSigned: (v) => {
      if (v == null) throw new Error('fmtSigned recebeu null');
      return String(v);
    },
    // Datas da tabela de 60 dias: a fonte única, como web/app.js reexpõe.
    fmtDayMonth: require('../lib/format-shared.js').fmtDayMonth,
    fmtDayHeader: require('../lib/format-shared.js').fmtDayHeader,
    mountPageHead: (_el, model) => { headCalls.push(model); },
    prepareTooltipTargets: () => {},
  };
}

function loadForecast() {
  return loadForecastFromContext(pageContext());
}

module.exports = { loadForecast, loadForecastFromContext, pageContext, sourcePath };
