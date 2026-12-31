/* mes.js — blocos do mês corrente: fluxo, calendário e destino da despesa.
   Movidos de relatorios.js quando o Dashboard virou a página do mês
   (PLAN.md §3.1). A análise preditiva saiu
   da página com o rearranjo de 2026-09-11 (PLAN.md, revisão 3) — segue só
   na Agenda do dia (computePredictiveAlerts em actual/insights.js).

   É um MOVE, não uma abstração nova: os renderers são os mesmos, só trocaram de
   host. Depende de app.js (esc, fmtBRL, fmtSigned em escopo global),
   components.js (chartCard/chartCardEmpty/chartSummary/legendHtml) e charts.js
   (window.Charts). Consumido só pelo Dashboard, via window.MesView. */
(function () {
'use strict';
// @ts-check

var Charts = window.Charts;
var TrxModel = window.TransacoesModel;
var TooltipBlocks = /** @type {any} */ (window).TooltipBlocks;
var DM = /** @type {any} */ (window).DashboardModel;
const context = /** @type {any} */ (globalThis).Locale;
const { fmtBRL, fmtSigned } = context.fmt;
const tr = (key, params = {}) => context.t('mes:' + key, params);
const tx = (key, params = {}) => esc(tr(key, params));

/** @type {HTMLElement|null} */ let mTimeline   = null;
/** @type {HTMLElement|null} */ let mCalendario = null;
/** @type {HTMLElement|null} */ let mDestino    = null;
/** @type {HTMLElement|null} */ let mResumo     = null;
/** Regime do mês exibido: rotula o resumo (realizado × do mês) e o saldo do Fluxo. */
/** @type {string|null} */ let _regime = null;
/** KPI de despesa média/dia (payload de /api/dashboard). */
/** Visão do card de Fluxo: 'chart' | 'calendar'. Estado de sessão da página. */
let _flowView = 'chart';
/** @type {import('chart.js').Chart|null} */ let _chartTl = null;

// Hairline vertical tracejada no dia de hoje — inline plugin (mesmo padrão do
// _yearBoundaryPlugin de forecast.js; chartjs-plugin-annotation não é servido
// ao bundle web).
function _tlTodayPlugin(idx) {
  return {
    id: 'tlToday',
    afterDatasetsDraw: function (chart) {
      if (idx == null || !chart.scales.x) return;
      var x = chart.scales.x.getPixelForValue(idx);
      var area = chart.chartArea;
      var ctx = chart.ctx;
      var muted = Charts.chartColors().muted;
      ctx.save();
      ctx.strokeStyle = muted;
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, area.top);
      ctx.lineTo(x, area.bottom);
      ctx.stroke();
      ctx.font = '600 ' + Charts.chartFont().size + 'px ' + Charts.fontFamily;
      ctx.fillStyle = muted;
      ctx.textAlign = 'center';
      // Acima da área: o rótulo não encosta na linha de grade do topo.
      ctx.textBaseline = 'bottom';
      ctx.fillText(tr('flow.today'), x, area.top - 4);
      ctx.restore();
    },
  };
}

// `expense` chega LÍQUIDA de reembolso (actual/historico.js, `_fetchMonthlyProjection`):
// a cor e as barras leem o resultado `income − expense` do dia. O texto mostra a
// saída bruta e o reembolso ao lado — crédito de rateio não é receita, e a
// despesa líquida negativa de um dia só com reembolso não diria nada.
// `technical` é o que move o caixa sem ser receita nem despesa (empréstimo,
// amortização, aporte); a linha acumula `cash`, que já o inclui.
function _timelineDayParts(day) {
  if (day.actual || day.forecast) {
    return {
      actual: _grossPart(day.actual),
      forecast: _grossPart(day.forecast),
    };
  }
  var own = { income: day.income, expense: day.expense };
  return day.isForecast
    ? { actual: _grossPart(null), forecast: _grossPart(own) }
    : { actual: _grossPart(own), forecast: _grossPart(null) };
}

function _grossPart(part) {
  var refund = (part && part.refund) || 0;
  var estorno = (part && part.estorno) || 0;
  return {
    income: ((part && part.income) || 0) + estorno,
    estorno: estorno,
    expense: ((part && part.expense) || 0) + refund,
    refund: refund,
    overdue: (part && part.overdue) || 0,
    technical: (part && part.technical) || 0,
    opening: (part && part.opening) || 0,
  };
}

/** Resultado do dia: receita − despesa, sem transferência. Empréstimo recebido
 * ou devolvido, aporte e transferência entre contas próprias ficam em
 * `technical` e movem o caixa, não o resultado. */
function _dayResult(d) {
  return (d.income || 0) - (d.expense || 0);
}

/** Caixa do dia: resultado mais o técnico que cruza o perímetro de caixa
 * (empréstimo, aporte e transferência interna em datas distintas).
 * O `cash` do servidor é a fonte;
 * o fallback mantém os renderers vivos sem timeline completa (fixtures). */
function _dayCash(d) {
  if (typeof d.cash === 'number') return d.cash;
  var actual = (d.actual && d.actual.technical + (d.actual.opening || 0)) || 0;
  var forecast = (d.forecast && d.forecast.technical) || 0;
  return _dayResult(d) + actual + forecast;
}

/** Caixa REALIZADO do dia. Num dia híbrido (lançado + agendado), `cash` soma a
 * previsão; o saldo realizado até hoje só pode somar o que já aconteceu. Sem a
 * divisão actual/forecast (fixtures antigos) vale o `cash` do dia. */
function _realizedCash(d) {
  if (!d.actual && !d.forecast) return _dayCash(d);
  var a = d.actual || {};
  return (a.income || 0) - (a.expense || 0) + (a.technical || 0) + (a.opening || 0);
}

function _hasFlow(part) {
  return part.income !== 0 || part.expense !== 0 || part.refund !== 0
    || part.estorno !== 0 || part.technical !== 0 || part.opening !== 0;
}

function _timelineDayOrigin(day) {
  var parts = _timelineDayParts(day);
  var hasActual = _hasFlow(parts.actual);
  var hasForecast = _hasFlow(parts.forecast);
  if (hasActual && hasForecast) return tr('flow.originHybrid');
  if (hasForecast) return tr('flow.originScheduled');
  return '';
}

function _refundSummary(part) {
  return (part.refund ? tr('flow.summaryCredit', { value: fmtBRL(part.refund) }) : '')
    + (part.estorno ? tr('flow.summaryReversal', { value: fmtBRL(part.estorno) }) : '')
    + (part.technical ? tr('flow.summaryTransfers', { value: fmtSigned(part.technical, { plus: true }) }) : '')
    + (part.opening ? tr('flow.summaryOpening', { value: fmtSigned(part.opening, { plus: true }) }) : '');
}

function _timelineDaySummary(day, cumulative) {
  var parts = _timelineDayParts(day);
  var hasActual = _hasFlow(parts.actual);
  var hasForecast = _hasFlow(parts.forecast);
  var values = [];
  if (hasActual) values.push(tr('flow.summaryActual', { income: fmtBRL(parts.actual.income), expense: fmtBRL(parts.actual.expense) }) + _refundSummary(parts.actual));
  if (hasForecast) {
    values.push(tr('flow.summaryScheduled', { income: fmtBRL(parts.forecast.income), expense: fmtBRL(parts.forecast.expense) }) + _refundSummary(parts.forecast)
      + (parts.forecast.overdue ? tr('flow.summaryOverdue', { value: fmtBRL(parts.forecast.overdue) }) : ''));
  }
  if (!values.length) values.push(tr('flow.summaryActual', { income: fmtBRL(0), expense: fmtBRL(0) }));
  return values.join('; ') + tr('flow.summaryBalance', { value: fmtSigned(cumulative, { plus: true }) });
}

function _timelineTooltip(days, cumCents, todayIdx, projectedToday) {
  return {
  title: function (items) {
    if (!items.length) return '';
    var d = days[items[0].dataIndex];
    var origin = _timelineDayOrigin(d);
    return tr('flow.dayLabel', { day: d.day }) + (origin ? ' · ' + origin : '');
  },
  label: function (ctx) {
    var d = days[ctx.dataIndex];
    var parts = _timelineDayParts(d);
    var lines = [];
    if (parts.actual.income > 0)  lines.push(tr('flow.received', { value: fmtBRL(parts.actual.income) }));
    if (parts.actual.estorno > 0) lines.push(tr('flow.reversal', { value: fmtBRL(parts.actual.estorno) }));
    if (parts.actual.expense > 0) lines.push(tr('flow.expense', { value: fmtBRL(parts.actual.expense) }));
    if (parts.actual.refund > 0)  lines.push(tr('flow.credit', { value: fmtBRL(parts.actual.refund) }));
    if (parts.actual.technical)   lines.push(tr('flow.transfers', { value: fmtSigned(parts.actual.technical, { plus: true }) }));
    if (parts.actual.opening)     lines.push(tr('flow.opening', { value: fmtSigned(parts.actual.opening, { plus: true }) }));
    if (parts.forecast.income > 0)  lines.push(tr('flow.incomeScheduled', { value: fmtBRL(parts.forecast.income) }));
    if (parts.forecast.estorno > 0) lines.push(tr('flow.reversalScheduled', { value: fmtBRL(parts.forecast.estorno) }));
    if (parts.forecast.expense > 0) lines.push(tr('flow.expenseScheduled', { value: fmtBRL(parts.forecast.expense) }));
    if (parts.forecast.overdue > 0) lines.push(tr('flow.overdue', { value: fmtBRL(parts.forecast.overdue) }));
    if (parts.forecast.refund > 0)  lines.push(tr('flow.creditScheduled', { value: fmtBRL(parts.forecast.refund) }));
    if (parts.forecast.technical)   lines.push(tr('flow.transfersScheduled', { value: fmtSigned(parts.forecast.technical, { plus: true }) }));
    lines.push(tr('flow.dayNet', { value: fmtSigned(_dayResult(d), { plus: true }) }));
    lines.push(tr('flow.dayCash', { value: fmtSigned(_dayCash(d), { plus: true }) }));
    lines.push(tr('flow.accumulated', { value: fmtSigned(cumCents[ctx.dataIndex], { plus: true }) }));
    if (ctx.dataIndex === todayIdx && projectedToday !== cumCents[todayIdx]) {
      lines.push(tr('flow.projectedEndOfDay', { value: fmtSigned(projectedToday, { plus: true }) }));
    }
    return lines.map(Charts.maskMoney);
  },
};
}

/** Alternância Gráfico | Calendário do card de Fluxo. Sem Chart.js o Dashboard
 * não monta a linha do tempo: o Calendário é a única leitura e a aba Gráfico
 * não pode aparecer (ela esconderia a própria vista, e não há como voltar). */
function _flowTabsHtml() {
  var views = mTimeline ? ['chart', 'calendar'] : ['calendar'];
  var current = mTimeline ? _flowView : 'calendar';
  return '<div class="flow-tabs" role="group" aria-label="' + tx('flow.views') + '">'
    + views.map(function (view) {
      return '<button type="button" class="flow-tab" data-flow-view="' + view + '" aria-pressed="' + (current === view) + '">'
        + tx(view === 'chart' ? 'flow.tabChart' : 'flow.tabCalendar') + '</button>';
    }).join('') + '</div>';
}

function _applyFlowView() {
  // Sem a linha do tempo a vista Gráfico não existe: nunca deixar o calendário
  // (a única leitura) oculto por um estado antigo.
  if (!mTimeline) _flowView = 'calendar';
  if (mTimeline) mTimeline.classList?.toggle('mes-view--off', _flowView !== 'chart');
  if (mCalendario) mCalendario.classList?.toggle('mes-view--off', _flowView !== 'calendar');
  [mTimeline, mCalendario].forEach(function (host) {
    if (!host) return;
    host.querySelectorAll?.('[data-flow-view]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-flow-view') === _flowView));
    });
  });
}

/** @param {'chart'|'calendar'} view */
function _setFlowView(view) {
  if (view === 'chart' && !mTimeline) return;
  _flowView = view;
  _applyFlowView();
  var host = view === 'chart' ? mTimeline : mCalendario;
  if (view === 'chart' && _chartTl) _chartTl.resize();
  var focus = host && host.querySelector?.('[data-flow-view="' + view + '"]');
  if (focus) /** @type {HTMLElement} */ (focus).focus();
}

function _bindFlowTabs(host) {
  host.querySelectorAll?.('[data-flow-view]').forEach(function (button) {
    button.addEventListener('click', function () { _setFlowView(button.getAttribute('data-flow-view') === 'calendar' ? 'calendar' : 'chart'); });
  });
}

/** Saldos do topo do Fluxo. Mês em andamento: realizado até hoje × projetado ao
 * fim do mês. Mês fechado: início × fechamento. Mês futuro: início × fim agendado.
 * São o mesmo acumulado da linha — nenhum cálculo novo. */
function _flowBalancesHtml(tl, cumCents, projectedClose, todayIdx, regime) {
  var last = cumCents[cumCents.length - 1];
  var lastDay = tl.days[tl.days.length - 1].date;
  var start = typeof tl.saldoInicial === 'number' ? tl.saldoInicial : null;
  var left;
  var right;
  if (todayIdx !== null) {
    left = { label: tr('flow.balanceActual', { date: context.fmt.fmtDayMonth((tl.days[todayIdx] || {}).date) }), value: cumCents[todayIdx] };
    right = { label: tr('flow.balanceProjected', { date: context.fmt.fmtDayMonth(lastDay) }), value: projectedClose };
  } else if (regime === 'future') {
    left = start === null ? null : { label: tr('flow.balanceStart'), value: start };
    right = { label: tr('flow.balanceScheduledEnd'), value: last };
  } else {
    left = start === null ? null : { label: tr('flow.balanceStart'), value: start };
    right = { label: tr('flow.balanceEnd'), value: last };
  }
  var cell = function (side, cls) {
    if (!side) return '<div class="' + cls + '"></div>';
    // Saldo: "−" quando negativo e cor pelo sinal (regra única). O caixa negativo
    // inclui cartões de crédito e cheque especial, e o tooltip diz isso.
    var v = context.fmt.signedValue('balance', side.value);
    var tip = side.value < 0 ? ' data-tooltip="' + esc(tr('flow.negativeCashTip')) + '"' : '';
    return '<div class="' + cls + '"><span>' + esc(side.label) + '</span><b class="prv ' + (v.cls || 'val-pos') + '"' + tip + '>'
      + v.text + '</b></div>';
  };
  return '<div class="tl-balances">' + cell(left, 'tl-balance') + cell(right, 'tl-balance tl-balance--end') + '</div>';
}

/** Fechamento exibido pela linha do Fluxo. Quando hoje é o último dia do mês não
 * há dia seguinte para carregar o agendado: o saldo projetado e o rótulo do fim
 * da linha usam o projetado de hoje, não o realizado. Nos demais dias o último
 * ponto do acumulado já é o projetado, e no mês fechado/futuro ele é o
 * fechamento. O endpoint label lê o dado do próprio plugin, então recebe uma
 * cópia em reais com o último ponto ajustado quando é o dia de hoje no fim. */
function _flowCloseValues(cumCents, projectedToday, todayIdx) {
  var lastToday = todayIdx !== null && todayIdx === cumCents.length - 1;
  var projectedClose = lastToday ? projectedToday : cumCents[cumCents.length - 1];
  var endLabelData = cumCents.map(function (v) { return v / 100; });
  if (lastToday) endLabelData[endLabelData.length - 1] = projectedClose / 100;
  return { projectedClose: projectedClose, endLabelData: endLabelData };
}

function renderTimeline(tl, regime) {
  // O guarda é `mTimeline` (o HOST), não o canvas: uma versão anterior checava
  // uma variável de módulo cacheando o `<canvas>` do último render bem-sucedido.
  // Um mês sem timeline zera `mTimeline.innerHTML` (ramo abaixo); no próximo
  // render, `setElements` reconsultava esse host ainda vazio e a variável
  // ficava `null` PARA SEMPRE — mesmo com um `tl` válido no mês seguinte, o
  // gráfico nunca mais voltava (achado de revisão automatizada no PR).
  if (!mTimeline) return;
  Charts.destroyChart(_chartTl);
  _chartTl = null;
  if (!tl || !Array.isArray(tl.days) || tl.days.length === 0) {
    mTimeline.innerHTML = '';
    return;
  }
  var days     = tl.days;
  var c        = Charts.chartColors();
  var labels   = days.map(function (d) { return String(d.day); });
  var todayIdx = typeof tl.todayIndex === 'number' ? tl.todayIndex : null;

  // A série parte do saldo das contas on-budget BRL no início do mês, não de
  // zero. Partindo de zero a linha mergulhava no vermelho todo começo de mês só
  // porque as contas vencem antes de o salário cair — afirmava "no vermelho"
  // sobre um mês saudável, e o cruzamento do zero não queria dizer nada.
  // Ancorada, cruzar o zero significa caixa negativo de verdade, que é a
  // pergunta que faz alguém agir.
  // Até hoje soma só o realizado (o dia híbrido não leva a previsão para o saldo
  // realizado); depois de hoje a projeção inclui a previsão de hoje e dos dias
  // seguintes. `projectedToday` é o saldo ao fim de hoje com o agendado.
  var cumCents = [];
  var run = typeof tl.saldoInicial === 'number' ? tl.saldoInicial : 0;
  /** @type {any} */ var projectedToday = null;
  days.forEach(function (d, i) {
    if (todayIdx !== null && i <= todayIdx) {
      run += _realizedCash(d);
      cumCents.push(run);
      if (i === todayIdx) {
        projectedToday = run + (_dayCash(d) - _realizedCash(d));
        run = projectedToday;
      }
    } else {
      run += _dayCash(d);
      cumCents.push(run);
    }
  });
  var cumData = cumCents.map(function (v) { return v / 100; });
  var close = _flowCloseValues(cumCents, projectedToday, todayIdx);
  var projectedClose = close.projectedClose;
  var endLabelData = close.endLabelData;
  // O saldo de hoje no gráfico é o realizado; o projetado de hoje abre o trecho
  // tracejado (mesmo x, valor com o agendado do dia).
  var projData = cumData.slice();
  if (todayIdx !== null) projData[todayIdx] = projectedToday / 100;

  // Ritmo diário: líquido do dia em escala √ — faixa qualitativa de eventos
  // (o alcance salário vs. gasto miúdo esmagaria a faixa em escala linear);
  // valores exatos ficam no tooltip.
  var rhythm = days.map(function (d) {
    var net = _dayResult(d) / 100;
    return Math.sign(net) * Math.sqrt(Math.abs(net));
  });
  var rMax = Math.max.apply(null, rhythm.map(Math.abs).concat([1])) * 1.1;

  var hasForecast = days.some(function (d) {
    return _hasFlow(_timelineDayParts(d).forecast);
  });


  var balances = _flowBalancesHtml(tl, cumCents, projectedClose, todayIdx, regime);
  var legend = '<div class="tl-legend">'
    + (regime === 'future' ? '' : '<span class="tl-leg"><i class="tl-leg-sw"></i>' + tx(todayIdx === null ? 'flow.balance' : 'flow.realized') + '</span>')
    + (hasForecast ? '<span class="tl-leg"><i class="tl-leg-sw tl-leg-sw--dash"></i>' + (regime === 'future' ? tx('flow.scheduledFuture') : tx('flow.scheduled')) + '</span>' : '')
    + '<span class="tl-leg" data-tooltip="' + tx('flow.dayLegend') + '"><i class="tl-leg-dot tl-leg-inc"></i><i class="tl-leg-dot tl-leg-exp tl-leg-dot--pair"></i>' + tx('flow.day') + '</span>'
    + '</div>';

  mTimeline.innerHTML = `
    <div class="card tl-card">
      <div class="sec-hd-row tl-hd">
        <div class="tl-title"><span data-tooltip="${tx('flow.tooltip')}">${tx('flow.title')}</span></div>
        ${_flowTabsHtml()}
      </div>
      ${balances}
      <div class="chart-card" style="padding-bottom:0">
        <div class="tl-plot"><canvas id="tl-canvas" role="img" aria-label="${regime === 'future' ? tx('flow.ariaFuture') : tx('flow.aria')}"></canvas></div>
        ${legend}
        ${chartSummary(tr('flow.title'), days.map(function (d, i) {
          return { label: tr('flow.dayLabel', { day: d.day }), value: _timelineDaySummary(d, cumCents[i]) };
        }))}
      </div>
    </div>`;
  _bindFlowTabs(mTimeline);

  // Re-acquire canvas after innerHTML rewrite
  var canvas = document.getElementById('tl-canvas');
  if (!canvas) return;

  // Linha do acumulado: sólida até hoje, tracejada no futuro (mês corrente);
  // meses fechados têm uma linha sólida única. Verde acima de zero, vermelho
  // abaixo (posição codifica o sinal de forma redundante à cor).
  var segColor = function (ctx) { return ctx.p1.parsed.y >= 0 ? c.green : c.red; };
  var lineBase = {
    yAxisID: 'yCum', pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 12,
    tension: 0.25, borderJoinStyle: 'round',
  };
  var lineDatasets;
  if (todayIdx === null) {
    // Mês futuro: a linha inteira é agendada — o mesmo traço e o mesmo
    // preenchimento que o trecho depois de hoje tem no mês em andamento.
    var scheduledOnly = regime === 'future';
    lineDatasets = [Object.assign({}, lineBase, {
      data: cumData, borderWidth: scheduledOnly ? 1.5 : 2,
      borderDash: scheduledOnly ? [5, 4] : undefined,
      borderColor: cumData[cumData.length - 1] >= 0 ? c.green : c.red,
      segment: { borderColor: segColor },
      fill: {
        target: 'origin',
        above: Charts.alpha(c.green, scheduledOnly ? 0.07 : 0.16),
        below: Charts.alpha(c.red, scheduledOnly ? 0.06 : 0.13),
      },
    })];
  } else {
    lineDatasets = [
      Object.assign({}, lineBase, {
        data: cumData.map(function (v, i) { return i <= todayIdx ? v : null; }),
        borderWidth: 2,
        borderColor: cumCents[todayIdx] >= 0 ? c.green : c.red,
        segment: { borderColor: segColor },
        fill: { target: 'origin', above: Charts.alpha(c.green, 0.16), below: Charts.alpha(c.red, 0.13) },
      }),
      Object.assign({}, lineBase, {
        data: projData.map(function (v, i) { return i >= todayIdx ? v : null; }),
        borderWidth: 1.5, borderDash: [5, 4],
        borderColor: projectedClose >= 0 ? c.green : c.red,
        segment: { borderColor: segColor },
        fill: { target: 'origin', above: Charts.alpha(c.green, 0.07), below: Charts.alpha(c.red, 0.06) },
        spanGaps: false,
      }),
    ];
  }

  var datasets = lineDatasets.concat([{
    type: 'bar', yAxisID: 'y', data: rhythm,
    backgroundColor: days.map(function (d) {
      var col = _dayResult(d) >= 0 ? c.green : c.red;
      return col + (d.isForecast ? '4d' : 'b3');
    }),
    borderRadius: 1, barPercentage: 0.85,
  }]);

  var zeroCol = Charts.cssVar('--border3') || c.muted;

  _chartTl = new window.Chart(canvas, {
    type: 'line',
    plugins: [_tlTodayPlugin(todayIdx), Charts.endLabelPlugin({
      data: endLabelData, scaleId: 'yCum',
      color: function (v) { var cc = Charts.chartColors(); return v >= 0 ? cc.green : cc.red; },
    })],
    data: { labels: labels, datasets: datasets },
    options: Charts.defaultOptions({
      layout: { padding: { top: 20 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          mode: 'index', intersect: false, displayColors: false,
          filter: function (item, i) { return i === 0; },
          callbacks: _timelineTooltip(days, cumCents, todayIdx, projectedToday),
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 },
        },
        // Escalas empilhadas num canvas só: a primeira definida rende no rodapé
        // do stack (faixa de ritmo), a última no topo (acumulado).
        y: {
          type: 'linear', position: 'left', stack: 'tl', stackWeight: 1,
          offset: true, min: -rMax, max: rMax,
          grid: { display: false }, ticks: { display: false }, border: { display: false },
        },
        yCum: {
          type: 'linear', position: 'left', stack: 'tl', stackWeight: 2.1,
          suggestedMin: 0, suggestedMax: 0,
          grid: {
            color: function (g) { return g.tick && g.tick.value === 0 ? zeroCol : c.border; },
            lineWidth: function (g) { return g.tick && g.tick.value === 0 ? 1.5 : 1; },
          },
          ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick() },
        },
      },
    }),
  });
}

// ─── CALENDÁRIO DO MÊS: célula por dia tingida pelo caixa do dia ─────────────

// Valor compacto para célula do calendário (sem "R$" — espaço apertado; a
// legenda do card informa a unidade). Sinal sempre presente.
function _calCellVal(cashCents) {
  var abs = Math.abs(cashCents) / 100;
  var sign = cashCents >= 0 ? '+' : '−';
  if (abs >= 1000) {
    var v = abs / 1000;
    // Sufixo curto ("5,9k"): na célula de ~35px do telefone de 360px o "mil"
    // por extenso não cabe entre os respiros laterais e era cortado na borda
    // do card. Sem espaço antes do sufixo pelo mesmo motivo; o valor cheio
    // segue no tooltip do dia.
    return sign + tr('calendar.compact', { value: context.number(v, { maximumFractionDigits: v < 10 ? 1 : 0 }) });
  }
  return sign + Math.round(abs);
}

function _calTipPart(part) {
  return '+' + fmtBRL(part.income) + ' / −' + fmtBRL(part.expense)
    + (part.refund ? tr('calendar.credit', { value: fmtBRL(part.refund) }) : '')
    + (part.estorno ? tr('calendar.reversal', { value: fmtBRL(part.estorno) }) : '');
}

/** Detalhe do dia em três blocos: realizado/agendado por parcela, com as
 * transferências em linha própria, o caixa do dia e, nas notas, feriado,
 * origem e atrasados — o mesmo padrão do resto. */
function _calendarDayTip(day, cash) {
  var parts = _timelineDayParts(day);
  var origin = _timelineDayOrigin(day);
  return TooltipBlocks.tooltipText({
    composition: [
      tr('flow.dayLabel', { day: day.day }),
      tr('calendar.actualLine', { value: _calTipPart(parts.actual) }),
      parts.actual.technical
        ? tr('calendar.transfers', { value: fmtSigned(parts.actual.technical, { plus: true }) })
        : null,
      parts.actual.opening
        ? tr('calendar.opening', { value: fmtSigned(parts.actual.opening, { plus: true }) })
        : null,
      tr('calendar.scheduledLine', { value: _calTipPart(parts.forecast) }),
      parts.forecast.technical
        ? tr('calendar.transfersScheduled', { value: fmtSigned(parts.forecast.technical, { plus: true }) })
        : null,
    ],
    result: [tr('calendar.dayCash', { value: fmtSigned(cash, { plus: true }) })],
    notes: [
      day.holiday ? tr('calendar.holidayNote', { name: _holidayLabel(day.holiday) }) : null,
      origin ? tr('calendar.originNote', { origin: origin }) : null,
      parts.forecast.overdue ? tr('calendar.overdueNote', { value: fmtBRL(parts.forecast.overdue) }) : null,
    ],
  });
}

/**
 * Tinta da célula do calendário e a cor dos textos por cima dela.
 * A intensidade codifica o tamanho do saldo do dia, mas numa tinta forte o
 * número do dia (`--muted`) e o valor (`--text`) caíam abaixo de 4,5:1 — um dia
 * de entrada grande chegava a 1,4:1. `Charts.legibleTint` troca a tinta do texto
 * pela escura quando a célula clareia e, na faixa do meio onde nenhuma passa,
 * reduz a tinta: o texto é a codificação secundária obrigatória, e ela vence.
 * @returns {{cellStyle:string, dayStyle:string, valStyle:string}}
 */
function _calCellTint(d, cash, maxAbs, isToday) {
  var abs = Math.abs(cash);
  // < R$ 1: sem tinta; forecast a meia intensidade (mesma semântica de
  // opacidade do gráfico). Piso 0.10 mantém dias pequenos perceptíveis.
  var alpha = abs < 100 ? 0 : (0.10 + 0.60 * Math.sqrt(abs / maxAbs)) * (d.isForecast ? 0.5 : 1);
  if (alpha <= 0) return { cellStyle: '', dayStyle: '', valStyle: '' };
  var c = Charts.chartColors();
  var dark = Charts.cssVar('--bg');
  var dayInks = [isToday ? c.blue : c.muted, c.text, dark];
  var valInks = [d.isForecast ? Charts.cssVar('--text2') : c.text, c.text, dark];
  // O valor só existe a partir de R$ 100; sem ele, só o número do dia limita a tinta.
  var lists = abs >= 10000 ? [dayInks, valInks] : [dayInks];
  var tint = Charts.legibleTint(cash >= 0 ? c.green : c.red, alpha, Charts.cssVar('--surface2'), lists);
  if (tint.alpha <= 0) return { cellStyle: '', dayStyle: '', valStyle: '' };
  return {
    cellStyle: ' style="background:' + tint.bg + '"',
    dayStyle: ' style="color:' + tint.inks[0] + '"',
    valStyle: tint.inks[1] ? ' style="color:' + tint.inks[1] + '"' : '',
  };
}

const HOLIDAY_CODES = {
  "Confraternização Universal": "newYear",
  "Carnaval": "carnival",
  "Paixão de Cristo": "goodFriday",
  "Tiradentes": "tiradentes",
  "Dia do Trabalho": "labour",
  "Corpus Christi": "corpus",
  "Independência do Brasil": "independence",
  "Nossa Sr.ª Aparecida - Padroeira do Brasil": "aparecida",
  "Finados": "allSouls",
  "Proclamação da República": "republic",
  "Dia Nacional de Zumbi e da Consciência Negra": "blackAwareness",
  "Natal": "christmas"
};

function _holidayLabel(name) {
  return Object.hasOwn(HOLIDAY_CODES, name) ? tr('holidays.' + HOLIDAY_CODES[name]) : name;
}

function renderCalendario(tl) {
  if (!mCalendario) return;
  if (!tl || !Array.isArray(tl.days) || tl.days.length === 0) {
    mCalendario.innerHTML = '';
    return;
  }
  var days = tl.days;
  var parts = tl.month.split('-').map(Number);
  var firstDow = new Date(parts[0], parts[1] - 1, 1).getDay(); // 0 = domingo
  var maxAbs = 1;
  days.forEach(function (d) { maxAbs = Math.max(maxAbs, Math.abs(_dayCash(d))); });
  var hasForecast = days.some(function (d) {
    return _hasFlow(_timelineDayParts(d).forecast);
  });
  // Feriado vem do servidor (lista oficial da ANBIMA): número sublinhado,
  // nome no tooltip e item de legenda só no mês que tem um.
  var hasHoliday = days.some(function (d) { return !!d.holiday; });

  var cells = [0, 1, 2, 3, 4, 5, 6].map(function (index) {
    return '<span class="rcal-w">' + tx('calendar.weekday' + index) + '</span>';
  }).join('');
  for (var i = 0; i < firstDow; i++) cells += '<span class="rcal-c rcal-e"></span>';
  days.forEach(function (d, idx) {
    var cash = _dayCash(d);
    var abs = Math.abs(cash);
    var isToday = idx === tl.todayIndex;
    var tint = _calCellTint(d, cash, maxAbs, isToday);
    var cls = 'rcal-c' + (d.isForecast ? ' rcal-f' : '') + (d.isHybrid ? ' rcal-h' : '') + (isToday ? ' rcal-t' : '');
    // Valor impresso a partir de R$ 100 — codificação secundária obrigatória
    // (verde↔vermelho como canal único falha para daltonismo).
    var val = abs >= 10000 ? '<span class="rcal-v prv"' + tint.valStyle + '>' + _calCellVal(cash) + '</span>' : '';
    var tip = _calendarDayTip(d, cash);
    cells += '<span class="' + cls + '"' + tint.cellStyle + ' data-tooltip="' + esc(tip) + '">'
      + '<span class="rcal-d' + (d.holiday ? ' rcal-hol' : '') + '"' + tint.dayStyle + '>' + d.day + '</span>'
      + val + '</span>';
  });

  mCalendario.innerHTML = '<div class="card tl-card">'
    + '<div class="sec-hd-row tl-hd rcal-hd"><div class="tl-title">'
    +   '<span data-tooltip="' + tx('calendar.tooltip') + '">' + tx('calendar.title') + '</span></div>'
    + _flowTabsHtml() + '</div>'
    + '<div class="tl-legend rcal-legend">'
    +   '<span class="tl-leg"><i class="tl-leg-dot tl-leg-inc"></i>' + tx('calendar.in') + '</span>'
    +   '<span class="tl-leg"><i class="tl-leg-dot tl-leg-exp"></i>' + tx('calendar.out') + '</span>'
    +   (hasForecast ? '<span class="tl-leg"><i class="tl-leg-dot rcal-leg-f"></i>' + tx('flow.scheduled') + '</span>' : '')
    +   (hasHoliday ? '<span class="tl-leg"><i class="tl-leg-sw tl-leg-sw--dot" aria-hidden="true"></i>' + tx('calendar.holiday') + '</span>' : '')
    + '</div>'
    + '<div class="rcal">' + cells + '</div>'
    + '</div>';
  _bindFlowTabs(mCalendario);
}

// ─── DESTINO: despesas por grupo ─────────────────────────────────────────────
// A rosca reparte a despesa operacional por GRUPO. O corte por pilar não existe
// no Dashboard (a classificação em pilares fica no Plano). Receita, despesa e
// resultado moram no resumo do topo (`host.resumo`). O cartão tem altura fixa:
// 5 grupos + "Outros", sem expansor nem detalhe interno; cada linha leva às Transações.

/** Quantos grupos têm fatia própria; do seguinte em diante, tudo soma em "Outros". */
var DONUT_TOP = 5;
/** Cores distintas por grupo, em `--dest-1…--dest-12` (web/app.css). */
var DEST_PALETTE = ['#6f8bfa', '#44dc92', '#f0b429', '#ff757d', '#b78cf2', '#3cc7d9',
  '#f08a4b', '#a3d65c', '#e86fb1', '#5aa0e6', '#d9c25a', '#8fa3b8'];

/** @type {any} Último `flow` renderizado. */
var _lastFlow = null;
/** Alternador Grupos | Fluxo do card de Despesas (estado de sessão; o
 * dashboard também o guarda no aparelho). @type {'groups'|'flow'} */
var _destinoView = 'groups';
/** Observa a largura da plotagem do Sankey: os rótulos diretos são HTML e
 * precisam ser rearrumados quando o card muda de largura. */
/** @type {ResizeObserver|null} */
var _mfLabelObserver = null;
/** Último desenho do Sankey: dá para refazê-lo quando o estado compacto muda
 * ou quando os rótulos medidos exigem mais altura. `minViewH` é o piso do
 * viewBox já aplicado (0 no primeiro desenho). */
/** @type {{view: any, sources: any[], rows: any[], minViewH: number}|null} */
var _mfPlotState = null;
/** Estado compacto da geometria em vigor; `null` antes do primeiro desenho. */
/** @type {boolean|null} */
var _mfPlotCompact = null;
/** @type {any} Três linhas do mês (allocation.monthResult), vindas do payload do
 * Dashboard — a MESMA summary que alimenta a manchete. */
var _monthResult = null;
/** @type {string|null} Mês exibido, para o período no tooltip. */
var _month = null;
/** @type {import('chart.js').Chart|null} */
var _chartDestino = null;
var _cleanupDestinoHighlight = function () {};

/** FNV-1a: a cor de um grupo depende só da identidade dele, nunca da ordem nem do mês. */
function _hashKey(text) {
  var h = 2166136261;
  for (var i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function _paletteColor(index) {
  return Charts.cssVar('--dest-' + (index + 1)) || DEST_PALETTE[index];
}

var DEST_COLOR_STORE = 'actualplus-dest-colors';
/** Índice já atribuído a cada grupo nesta sessão e neste aparelho: um grupo
 * mantém a cor em qualquer mês, mesmo que outro grupo entre ou saia.
 * @type {Record<string, number>|null} */
var _colorMemory = null;

/** @returns {Record<string, number>} */
function _loadColorMemory() {
  if (_colorMemory) return _colorMemory;
  /** @type {Record<string, number>} */ var memory = {};
  try {
    var saved = JSON.parse(globalThis.localStorage?.getItem(DEST_COLOR_STORE) || '{}');
    Object.keys(saved).forEach(function (key) {
      if (Number.isInteger(saved[key]) && saved[key] >= 0 && saved[key] < DEST_PALETTE.length) memory[key] = saved[key];
    });
  } catch { /* sem armazenamento: vale só a sessão */ }
  _colorMemory = memory;
  return memory;
}

/** Cor por chave. Com `remember`, o índice de cada grupo fica guardado (estável
 * entre meses): parte do hash da chave e desliza para a próxima cor ainda não
 * usada por outro grupo conhecido. Sem `remember` (categorias), só vale dentro
 * do desenho. A ordem de resolução é alfabética, nunca por valor.
 * @param {string[]} keys @param {boolean} [remember] @returns {Record<string, string>} */
function _assignColors(keys, remember) {
  /** @type {Record<string, number>} */ var memory = remember ? _loadColorMemory() : {};
  /** @type {Record<number, boolean>} */ var used = {};
  /** @type {Record<string, number>} */ var render = {};
  /** @type {Record<string, string>} */ var out = {};
  var ordered = keys.slice().sort();
  ordered.forEach(function (key) {
    if (memory[key] === undefined) return;
    render[key] = memory[key];
    used[memory[key]] = true;
  });
  var known = Object.keys(memory).map(function (key) { return memory[key]; });
  var fresh = false;
  ordered.forEach(function (key) {
    if (render[key] !== undefined) return;
    var index = _hashKey(key) % DEST_PALETTE.length;
    // Evita primeiro as cores de grupos conhecidos (de outros meses); se não
    // sobrar, evita ao menos as deste desenho.
    for (var step = 0; step < DEST_PALETTE.length && (used[index] || known.indexOf(index) >= 0); step++) index = (index + 1) % DEST_PALETTE.length;
    for (var again = 0; again < DEST_PALETTE.length && used[index]; again++) index = (index + 1) % DEST_PALETTE.length;
    used[index] = true;
    render[key] = index;
    if (remember && known.length < DEST_PALETTE.length) { memory[key] = index; known.push(index); fresh = true; }
  });
  ordered.forEach(function (key) { out[key] = _paletteColor(render[key]); });
  if (fresh) {
    try { globalThis.localStorage?.setItem(DEST_COLOR_STORE, JSON.stringify(memory)); } catch { /* idem */ }
  }
  return out;
}

function _groupTotals(spending) {
  var totals = {};
  (spending || []).forEach(function (s) { var key = _groupKey(s); totals[key] = (totals[key] || 0) + s.value; });
  return totals;
}

// Identity is independent of translated labels, including a real “Outros”.
function _groupKey(row) {
  return JSON.stringify([row.groupKind || 'name', row.group]);
}

function _groupLabel(row) {
  if (row.groupKind === 'other') return tr('destination.other');
  if (row.groupKind === 'uncategorized') return tr('destination.uncategorized');
  return row.group;
}

function _groupView(flow) {
  var labels = {};
  /** @type {Record<string, string>} */ var ids = {};
  var spending = DM.payrollNetSpending(flow.spending || [], _monthResult?.expenseOffsets);
  spending.forEach(function (row) {
    var key = _groupKey(row);
    labels[key] = _groupLabel(row);
    if (row.groupId) ids[key] = row.groupId;
    else if (row.groupKind === 'uncategorized') ids[key] = TrxModel.NO_GROUP;
  });
  return { totals: _groupTotals(spending), ids, labels };
}

function _stripEmojiPrefix(value) {
  return TrxModel.categoryText(value);
}

function _groupEmojiPrefix(value) {
  return TrxModel.categoryEmoji(value);
}

/** Resumo do topo: receita, despesa e resultado do mês. O resultado vem da MESMA
 * summary da manchete do Dashboard (`allocation.monthResult`); o fallback só existe
 * para payload antigo/sem summary e mostra o resultado sem inventar poupança/caixa.
 * No mês em andamento os três números são REALIZADOS — o agendado fica no Fluxo.
 * @param {any} flow @param {any} [monthResult] */
function _renderDestinoHeader(flow, monthResult) {
  var bankIncome  = flow.totals.income || 0;
  var bankExpense = flow.totals.expense || 0;
  // As colunas seguem a MESMA base do resultado quando a summary a traz:
  // receita recebida ajustada pela folha e despesas com os descontos dela.
  // Assim receita − despesa = Resultado também com holerite; o fallback fica
  // para payload antigo, que só tinha o fluxo do banco.
  var hasBasis = monthResult && Number.isFinite(monthResult.income) && Number.isFinite(monthResult.expense);
  var income  = hasBasis ? monthResult.income : bankIncome;
  var expense = hasBasis ? monthResult.expense : bankExpense;
  var summary = monthResult || { result: income - expense };
  var view    = DM.monthResultView(summary, { partial: flow.partial === true });
  var delta   = view ? summary.result : income - expense;
  var lbl     = view ? view.label : tr(delta >= 0 ? 'destination.resultClosed' : 'destination.deficitClosed');
  var shortLbl = view ? view.shortLabel : DM.monthResultShortLabel(delta, { partial: flow.partial === true });
  var payslip = summary.payslipInResult === true;
  var str     = view ? view.amount : context.fmt.signedValue('balance', delta).text;
  var tip     = monthResult ? DM.monthResultTip(summary) : '';
  var kind = _regime === 'current' ? 'Actual' : _regime === 'closed' ? 'Closed' : '';
  // Despesa é magnitude por definição: sem sinal e sem cor (regra única,
  // `signedValue('magnitude')`), igual em todas as telas.
  var expenseTone = context.fmt.signedValue('magnitude', expense).tone;
  return '<div class="destino-hd' + (payslip ? ' destino-hd--payslip' : '') + '">'
    + _summaryCell(tx(payslip ? 'destination.incomePayslip' : 'destination.income' + kind),
      tx(payslip ? 'destination.incomePayslip' : 'destination.incomeShort'), '', fmtSigned(income), 'pos')
    + _summaryCell(tx(payslip ? 'destination.expensePayslip' : 'destination.expense' + kind),
      tx(payslip ? 'destination.expensePayslip' : 'destination.expenseShort'), '', fmtSigned(expense), expenseTone)
    + _summaryCell(esc(lbl), esc(shortLbl), tip, str, view && view.tone ? view.tone : '', ' destino-hd-cell--result')
    + '</div>';
}

/** Uma coluna do resumo: o rótulo longo vale no desktop e o curto, de uma palavra,
 * no telefone (a troca é do CSS, `@container dash`).
 * @param {string} longLabel @param {string} shortLabel @param {string} tip
 * @param {string} value @param {string} tone @param {string} [extra] */
function _summaryCell(longLabel, shortLabel, tip, value, tone, extra) {
  return '<div class="destino-hd-cell' + (extra || '') + '"' + (tip ? ' data-tooltip="' + esc(tip) + '"' : '') + '>'
    + '<div class="destino-hd-lbl"><span class="destino-hd-lbl-full">' + longLabel + '</span>'
    + '<span class="destino-hd-lbl-short">' + shortLabel + '</span></div>'
    + '<div class="destino-hd-val' + (tone ? ' ' + tone : '') + '">' + value + '</div></div>';
}

/** Explica os ajustes da folha que completam a base bancária no gráfico.
 * Devolve só o TEXTO: o card do Resumo o mostra no ⓘ do título, em vez de
 * gastar três linhas de parágrafo no telefone. */
function _payrollNoteText(flow, summary) {
  if (!summary || !summary.payroll) return '';
  var incomeDelta  = Number.isFinite(summary.income) ? summary.income - (flow.totals.income || 0) : 0;
  var expenseDelta = Number.isFinite(summary.expense) ? summary.expense - (flow.totals.expense || 0) : 0;
  var parts = [];
  if (incomeDelta !== 0) parts.push(tr('destination.payrollIncome', { value: fmtSigned(incomeDelta, { plus: true }) }));
  if (expenseDelta !== 0) parts.push(tr('destination.payrollExpense', { value: fmtSigned(expenseDelta, { plus: true }) }));
  if (!parts.length) return '';
  return tr('destination.payrollNote', { items: parts.join(' · ') });
}

/** A despesa é líquida (`actual/fluxo.js`): um grupo pode ficar negativo quando
 * o reembolso do mês supera o gasto (🩺 Plano de Saúde Exemplo, set/2026). Segmento
 * negativo não se desenha — a barra reparte só o positivo, e a nota nomeia o
 * resto, de modo que barra − nota = Despesa do cabeçalho. */
function _splitSegments(keys, totals) {
  var positive = keys.filter(function (k) { return totals[k] > 0; });
  var negative = keys.filter(function (k) { return totals[k] < 0; });
  var base = positive.reduce(function (sum, k) { return sum + totals[k]; }, 0);
  return { positive: positive, negative: negative, base: base };
}

function _renderDestinoNote(negative, totals, labelOf) {
  if (!negative.length) return '';
  var items = negative.map(function (k) {
    return esc(tr('destination.refundItem', { label: labelOf(k), value: fmtBRL(totals[k]) }));
  }).join(' · ');
  return '<p class="dtable-note text-note destino-note">' + tr('destination.refundNote', { items }) + '</p>';
}

/** Nome do grupo na legenda. Havendo emoji em algum, todos ganham a mesma
 * coluna de ícone (vazia sem emoji), para os nomes alinharem.
 * @param {string} label @param {boolean} [iconSlot] */
function _legendLabelHtml(label, iconSlot) {
  if (!iconSlot) return esc(label);
  return '<span class="destino-leg-ico" aria-hidden="true">' + esc(_groupEmojiPrefix(label)) + '</span> '
    + '<span class="destino-leg-name">' + esc(_stripEmojiPrefix(label)) + '</span>';
}

/** Linha da legenda: um link para as Transações do grupo (a fatia leva ao mesmo lugar).
 * @param {{label: string, value: number, color: string, href: string}} row @param {number} idx @param {number} base
 * @param {boolean} credit */
function _legendRowHtml(row, idx, base, credit, iconSlot) {
  var percent = context.number(base > 0 ? row.value / base * 100 : 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  // Com abatimento maior que o gasto o percentual é da rosca, não da Despesa do resumo.
  var share = tr(credit ? 'destination.shareGroups' : 'destination.shareExpense', { percent: percent });
  return '<a class="destino-seg destino-leg" data-idx="' + idx + '" href="' + esc(row.href) + '"'
    + ' data-tooltip="' + esc(row.label + ': ' + fmtSigned(row.value) + ' (' + share + ')') + '"'
    + ' aria-label="' + esc(tr('destination.openGroup', { label: row.label, value: fmtSigned(row.value), share: share })) + '">'
    + '<span class="rpt-dot" style="background:' + row.color + '"></span>'
    + '<span class="destino-leg-lbl">' + _legendLabelHtml(row.label, iconSlot) + '</span>'
    + '<span class="destino-leg-track" aria-hidden="true"><span class="destino-leg-fill" style="width:'
      + Math.max(0, Math.min(100, base > 0 ? row.value / base * 100 : 0)).toFixed(1) + '%;background:' + row.color + '"></span></span>'
    + '<span class="destino-leg-value"><b class="prv">' + fmtSigned(row.value) + '</b>'
    + '<small class="destino-leg-pct">' + esc(percent) + '%</small></span></a>';
}

/** Every destination has a keyboard-accessible legend row, including tiny slices.
 * The ring only receives positive values; refunds remain in the reconciliation note.
 * `slices` = os 5 maiores grupos + "Outros": a altura do cartão não muda com a
 * quantidade de grupos nem com interação alguma. */
function _renderDestinoDonut(slices, base, refundTotal) {
  var barLabel = refundTotal < 0
    ? tr('destination.barCreditGroup', { net: fmtBRL(base + refundTotal), expense: fmtBRL(base), credit: fmtBRL(refundTotal) })
    : tr('destination.barGroup', { expense: fmtBRL(base) });
  var iconSlot = slices.some(function (row) { return !!_groupEmojiPrefix(row.label); });
  var rows = slices.map(function (row, i) {
    return _legendRowHtml(row, i, base, refundTotal < 0, iconSlot);
  }).join('');
  return '<div class="destino-donut-layout">'
    + '<div class="destino-donut-wrap"><canvas class="destino-canvas" aria-hidden="true"></canvas>'
    + '<div class="destino-donut-center"><span>' + tx('destination.totalExpense') + '</span>'
    + '<b class="prv">' + fmtSigned(base + refundTotal) + '</b></div></div>'
    + '<nav class="destino-bar" aria-label="' + esc(barLabel) + '">'
    + rows + '</nav></div>';
}

/** Keep the legend and Chart.js active elements in the same index space. */
function _bindDestinoHighlight(canvas, controls) {
  var disposed = false;
  var touchFocus = false;
  var listeners = [];
  function highlight(idx) {
    if (disposed) return;
    controls.forEach(function (row) {
      row.classList?.toggle('is-highlighted', +row.getAttribute('data-idx') === idx);
    });
    var chart = _chartDestino;
    if (!chart || typeof chart.setActiveElements !== 'function' || typeof chart.update !== 'function') return;
    // Linhas da expansão não têm fatia: o realce delas fica só na legenda.
    var sliceCount = chart.data?.datasets?.[0]?.data?.length ?? 0;
    chart.setActiveElements(idx < 0 || idx >= sliceCount ? [] : [{ datasetIndex: 0, index: idx }]);
    // Legend focus/hover does not leave a stale canvas tooltip behind.
    if (typeof chart.tooltip?.setActiveElements === 'function') chart.tooltip.setActiveElements([], { x: 0, y: 0 });
    chart.update('none');
  }
  function listen(node, event, handler) {
    if (typeof node.addEventListener !== 'function') return;
    node.addEventListener(event, handler);
    listeners.push(function () { node.removeEventListener?.(event, handler); });
  }
  function clear() { highlight(-1); }
  controls.forEach(function (row) {
    listen(row, 'pointerdown', function (event) { touchFocus = event.pointerType === 'touch'; });
    listen(row, 'pointerenter', function (event) {
      if (event.pointerType !== 'touch') highlight(+row.getAttribute('data-idx'));
    });
    listen(row, 'pointerleave', clear);
    listen(row, 'pointercancel', clear);
    // Foco por toque não é foco de teclado: não deixa o realce preso no aparelho.
    listen(row, 'focus', function () { if (!touchFocus) highlight(+row.getAttribute('data-idx')); });
    listen(row, 'blur', function () { touchFocus = false; clear(); });
  });
  listen(canvas, 'pointerleave', clear);
  listen(canvas, 'pointercancel', clear);
  _cleanupDestinoHighlight = function () {
    clear();
    disposed = true;
    listeners.forEach(function (remove) { remove(); });
  };
  return function (event, elements) {
    if (event.type === 'touchend' || event.native?.pointerType === 'touch') {
      Promise.resolve().then(clear);
      return;
    }
    highlight(!elements.length ? -1 : elements[0].index);
  };
}

/** Chart.js owns resizing; always destroy before replacing the canvas. */
function _mountDestinoChart(slices) {
  var canvas = mDestino.querySelector('.destino-canvas');
  if (!canvas) return;
  var onHover = _bindDestinoHighlight(canvas, mDestino.querySelectorAll('.destino-leg'));
  _chartDestino = new window.Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: slices.map(function (s) { return s.label; }),
      datasets: [{ data: slices.map(function (s) { return s.value; }),
        backgroundColor: slices.map(function (s) { return s.color; }),
        borderWidth: 0, hoverOffset: 3 }],
    },
    options: Charts.defaultOptions({
      responsive: true, maintainAspectRatio: false, cutout: '76%', radius: '89%',
      scales: { x: { display: false }, y: { display: false } },
      // Sem 'mouseout': ao ir da fatia direto para a legenda, o mouseout do
      // Chart.js roda DEPOIS do pointerenter da linha e apagaria o realce.
      // A saída do canvas é limpa pelo pointerleave em _bindDestinoHighlight.
      events: ['mousemove', 'click', 'touchstart', 'touchmove', 'touchend'],
      onHover: onHover,
      onClick: function (_event, elements) { if (elements.length) window.location.assign(slices[elements[0].index].href); },
      plugins: { legend: { display: false }, tooltip: {
        callbacks: { label: function (item) { return Charts.maskMoney(item.label + ': ' + fmtSigned(item.raw)); } },
      } },
    }),
  });
}

/** Linha compacta "Investimentos líquidos" (a mesma base do Dashboard). O que
 * antes ficava num expansor ("Além das despesas": aportes, patrocinadora, principal
 * do consignado e caixa) já está no resumo do topo da página, com tooltip.
 * @param {any} summary */
function _renderDestinoDetails(summary) {
  if (!summary || !Number.isFinite(summary.savings)) return '';
  var payroll = summary.payroll;
  return '<div class="destino-bridge"><span>' + tx(payroll ? 'destination.investmentsPayroll' : 'destination.investments')
    + infoIcon(tr(payroll ? 'destination.investmentsPayrollNote' : 'destination.investmentsNote')) + '</span>'
    + '<b class="prv">' + fmtSigned(summary.savings) + '</b></div>';
}

/** Link das Transações para um grupo (ou sem filtro, com `groupId` vazio), no
 * mês exibido: mês passado usa o recorte `?de=&ate=` que a página já entende.
 * @param {string|null} groupId */
function _transacoesHref(groupId) {
  var params = [];
  if (groupId) params.push('grupo=' + encodeURIComponent(groupId));
  // As linhas do holerite só existem no mês do pagamento: o mês exibido vai no link.
  if (_month && _regime !== 'closed' && String(groupId).indexOf('holerite:') === 0) {
    params.push('mes=' + _month);
  }
  if (_month && _regime === 'closed') {
    var parts = _month.split('-').map(Number);
    var last = new Date(parts[0], parts[1], 0).getDate();
    params.push('de=' + _month + '-01', 'ate=' + _month + '-' + String(last).padStart(2, '0'));
  }
  return '/transacoes' + (params.length ? '?' + params.join('&') : '');
}

/** Resumo no host próprio (card de largura cheia, acima do Fluxo). Sem host — como
 * nos harness que montam só a rosca — o resumo continua dentro do card da rosca. */
function _renderResumo(flow) {
  if (!mResumo) return '';
  mResumo.hidden = false;
  // O mês visível já está no cabeçalho da página (navegação de mês) e o h2
  // fica só com "Resumo" + o nome acessível (o mês incluído). A visibilidade
  // do título é do CSS (`@container dash`): no desktop ele nomeia o card ao
  // lado do ⓘ da folha; no telefone, com o seletor Mês | Segurança à vista,
  // ele sai da tela sem sair da árvore de acessibilidade. O ⓘ mora fora do
  // h2 para poder ir ao canto direito quando o seletor ocupa a linha.
  var payrollNote = _payrollNoteText(flow, _monthResult);
  var info = payrollNote
    ? '<span class="dash-sum-info">' + infoIcon(payrollNote, tr('destination.payrollNoteLabel')) + '</span>'
    : '';
  var title = _month ? cardHeading(tr('summary.title'), info, {
    className: 'dash-summary-title',
    ariaLabel: tr('summary.titleAria', { month: context.fmt.monthLabel(_month, 'name') }),
  }) : '';
  mResumo.innerHTML = '<div class="card dash-summary">' + title + '<div class="dash-sum-panes"><div class="dash-sum-month">'
    + _renderDestinoHeader(flow, _monthResult) + '</div></div></div>';
  return 'hosted';
}

/** Números do desenho: totais por grupo, o líquido negativo (abatimento maior
 * que o gasto) e as fatias (5 maiores grupos + "Outros"), cada uma com o link
 * das Transações. */
function _destinoModel(flow) {
  var groups = _groupView(flow);
  var totals = groups.totals;
  var keys = Object.keys(totals).sort(function (a, b) { return totals[b] - totals[a]; });
  var payrollKey = '["payroll"]';
  var payrollDelta = _monthResult && Number.isFinite(_monthResult.income) && Number.isFinite(_monthResult.expense)
    ? _monthResult.expense - (flow.totals.expense || 0)
      + (_monthResult.expenseOffsets ?? []).reduce((/** @type {number} */ sum, /** @type {{amount: number}} */ offset) => sum + offset.amount, 0) : 0;
  if (payrollDelta) {
    totals[payrollKey] = payrollDelta;
    keys.push(payrollKey);
  }
  var split   = _splitSegments(keys, totals);
  var refund  = split.negative.reduce(function (sum, k) { return sum + totals[k]; }, 0);
  var labelOf = function (key) { return key === payrollKey ? tr(_monthResult && _monthResult.payroll ? 'destination.payrollDeductions' : 'destination.other') : groups.labels[key]; };
  var colors  = _assignColors(split.positive, true);

  // Os 5 maiores têm fatia própria; do 6º em diante, tudo soma em "Outros".
  var ranked = split.positive.slice().sort(function (a, b) { return totals[b] - totals[a]; });
  var shown  = ranked.slice(0, DONUT_TOP);
  var rest   = ranked.slice(shown.length);
  var row = function (k) {
    var id = k === payrollKey && _monthResult.payroll ? 'holerite:despesas' : groups.ids[k];
    return { key: k, label: labelOf(k), value: totals[k], color: colors[k], href: _transacoesHref(id || null) };
  };
  var slices = shown.map(row);
  if (rest.length) {
    slices.push({
      key: null, color: Charts.cssVar('--muted') || '#899fbe', label: tr('destination.other'),
      value: rest.reduce(function (sum, k) { return sum + totals[k]; }, 0), href: _transacoesHref(null),
    });
  }
  return { totals: totals, split: split, refund: refund, labelOf: labelOf, count: ranked.length, slices: slices };
}

/** Cabeçalho do card: no modo Grupos o título é "Despesas por grupo"; no modo
 * Fluxo, "Fluxo do dinheiro". As duas leituras ficam no mesmo h2 e o CSS mostra
 * só a do modo ativo (o alternador troca o atributo do card). */
function _destinoTitleHtml() {
  return '<span class="dash-dest-title dash-dest-title--groups" data-tooltip="'
    + esc(tr('destination.tooltip')) + '">' + tx('destination.title') + '</span>'
    + '<span class="dash-dest-title dash-dest-title--flow" data-tooltip="'
    + esc(tr('moneyflow.tooltip')) + '">' + tx('moneyflow.title') + '</span>';
}

/** Botão ⇄ que alterna Grupos | Fluxo no card. No telefone ele vive na linha do
 * seletor do hub (Despesas | Saldo | Calendário), à direita; no desktop fica à
 * direita do título do card. `aria-pressed` marca a leitura alternativa (Fluxo)
 * e o rótulo sempre diz a ação do próximo toque. O estado é sincronizado em
 * dashboard.js (`_applyDestinoView`) nos dois botões. */
function _destinoToggleHtml(view) {
  var flow = view === 'flow';
  var label = tr(flow ? 'destination.toggleToGroups' : 'destination.toggleToFlow');
  return '<button type="button" class="dash-dest-toggle" aria-pressed="' + String(flow) + '"'
    + ' aria-label="' + esc(label) + '" data-tooltip="' + esc(label) + '">'
    + '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">'
    + '<path d="M2.5 5.5h10M10 3.5l2 2-2 2M13.5 10.5h-10M6 8.5l-2 2 2 2" stroke="currentColor"'
    + ' stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
}

/** @param {any} flow @param {{monthResult?: any, allocation?: any, regime?: string, view?: 'groups'|'flow'}} [opts] */
function renderDestino(flow, opts) {
  opts = opts || {};
  if (!mDestino) {
    // Sem host do destino (painel sem Chart.js) o Resumo ainda é desenhado.
    if (mResumo) { mResumo.innerHTML = ''; mResumo.hidden = true; }
    if (flow) _renderResumo(flow);
    return;
  }
  if (_mfLabelObserver) { _mfLabelObserver.disconnect(); _mfLabelObserver = null; }
  _mfPlotState = null;
  _mfPlotCompact = null;
  _cleanupDestinoHighlight();
  Charts.destroyChart(_chartDestino);
  _chartDestino = null;
  _lastFlow = flow;
  var monthResult = opts.monthResult || _monthResult;
  var regime = opts.regime || _regime || 'current';
  /** @type {'groups'|'flow'} */ var view = opts.view === 'flow' ? 'flow' : 'groups';
  _destinoView = view;
  if (mDestino.dataset) mDestino.dataset.destView = view;
  if (mResumo) { mResumo.innerHTML = ''; mResumo.hidden = true; }
  if (!flow) {
    mDestino.innerHTML = chartCardEmpty({ title: tr('destination.title'), tooltip: tr('destination.tooltip'), msg: tr('destination.empty') });
    return;
  }
  if (!flow.income.length && !flow.spending.length) {
    // Começo do mês: o resumo mostra os zeros do período e o cartão diz que não há despesa.
    _renderResumo(flow);
    mDestino.innerHTML = chartCardEmpty({ title: tr('destination.title'), msg: tr('destination.noExpense') });
    return;
  }
  var model = _destinoModel(flow);
  var hosted = _renderResumo(flow);
  var flowView = DM.moneyFlowView(flow, { monthResult: monthResult, allocation: opts.allocation || null });
  var donut = model.slices.length
    ? _renderDestinoDonut(model.slices, model.split.base, model.refund)
    : '<p class="destino-none text-note">' + tx('destination.noExpense') + '</p>';
  var groupsBody = donut
    + _renderDestinoNote(model.split.negative, model.totals, model.labelOf);
  var flowBody = '';
  if (!flowView) {
    var msg = (flow.totals?.income || 0) === 0 ? tr('moneyflow.noIncome') : tr('moneyflow.empty');
    flowBody = '<p class="destino-none text-note">' + esc(msg) + '</p>';
  } else {
    var rows = _moneyFlowRows(flowView);
    var sources = _moneyFlowSources(flowView);
    flowBody = _moneyFlowPlot(flowView, sources, rows, mDestino)
      + _moneyFlowMobileLists(flowView, sources, rows)
      + _moneyFlowNote(flowView, regime);
  }
  mDestino.innerHTML = chartCard({
    title: tr('destination.title'),
    titleHtml: _destinoTitleHtml(),
    headingAside: _destinoToggleHtml(view),
    className: 'dash-dest-card',
    attrs: ' data-dest-view="' + view + '"',
    body: (hosted ? '' : _renderDestinoHeader(flow, monthResult))
      + '<div class="dash-dest-panes">'
      + '<div class="dash-dest-pane dash-dest-pane--groups">' + groupsBody + '</div>'
      + '<div class="dash-dest-pane dash-dest-pane--flow">' + flowBody + '</div>'
      + '</div>'
      + _renderDestinoDetails(monthResult),
  });
  if (model.slices.length) _mountDestinoChart(model.slices);
  if (flowView) { _layoutMoneyFlowLabels(mDestino); _observeMoneyFlowLabels(mDestino); }
}

/** Tooltip de um fluxo do Sankey: valor e percentual das receitas, e a
 * ressalva do destino quando o valor é ambíguo. */
function _moneyFlowTip(label, value, total, note) {
  var pct = total > 0 ? value / total * 100 : 0;
  var text = tr('moneyflow.flowTooltip', {
    label: label,
    value: fmtBRL(value),
    percent: context.number(pct, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  });
  return note ? text + '. ' + note : text;
}

/** Tokens de cor do Sankey (fontes e destinos). Todo token precisa existir em
 * web/app.css: um token inexistente cai no fallback em silêncio — foi assim que
 * o déficit herdou o azul da receita (`--neg` não existe). O teste de
 * `tests/mes-rendering.test.js` cobra cada token. As fontes de receita usam a
 * família do azul de `--accent`: quatro tons claros/escuros distintos entre si,
 * "Outras receitas" no neutro e o ajuste da folha num azul-acinzentado próprio.
 * Os GRUPOS usam `--dest-*` em `_assignColors`, a mesma paleta da rosca e das
 * barras: um grupo tem a mesma cor nas duas vistas. */
var MONEYFLOW_COLOR_TOKENS = {
  income: '--accent',
  income2: '--income-2',
  income3: '--income-3',
  income4: '--income-4',
  otherIncome: '--muted',
  payrollIncome: '--income-adjust',
  refunds: '--seg-res',
  withdrawals: '--seg-inv',
  deficit: '--red-h',
  other: '--muted',
  investment: '--seg-inv',
  savings: '--seg-res',
  aportes: '--accent',
  consignadoUnknown: '--seg-consignado-unknown',
  unspent: '--green-txt',
};

/** Fallback de cada token (mesmos valores de web/app.css) enquanto a folha não
 * carregou; o vermelho negativo segue vermelho, nunca o azul da receita. */
var MONEYFLOW_COLOR_FALLBACK = {
  '--accent': '#6f8bfa',
  '--income-2': '#a7b7ff',
  '--income-3': '#3b54a8',
  '--income-4': '#8ec5ff',
  '--income-adjust': '#5f7396',
  '--seg-res': '#bd8226',
  '--seg-inv': '#219e68',
  '--red-h': '#f87171',
  '--muted': '#899fbe',
  '--seg-free': '#3d567f',
  '--seg-consignado-unknown': '#9a8c62',
  '--green-txt': '#4ade80',
};

/** Cor real de um papel do Sankey, com o fallback do próprio token. */
function _moneyFlowColor(key) {
  var token = MONEYFLOW_COLOR_TOKENS[key] || '--accent';
  return Charts.cssVar(token) || MONEYFLOW_COLOR_FALLBACK[token] || '#6f8bfa';
}

/** Papéis de cor das fontes de receita, na ordem do modelo (maior primeiro). */
var MONEYFLOW_INCOME_ROLES = ['income', 'income2', 'income3', 'income4'];

/** Fontes do Sankey (categorias de receita, ajuste da folha, estornos,
 * resgates, saiu do saldo), com cor. Cada categoria de receita recebe um tom da
 * família do azul; "Outras receitas" fica no neutro. */
function _moneyFlowSources(view) {
  var incomeIndex = 0;
  return view.sources.map(function (src) {
    var role = src.kind;
    if (src.kind === 'income') {
      role = src.key === 'income:other' ? 'otherIncome'
        : MONEYFLOW_INCOME_ROLES[incomeIndex++] || 'income';
    } else if (src.kind === 'payroll') {
      role = 'payrollIncome';
    }
    return { key: src.key, label: src.label, value: src.value, kind: src.kind, color: _moneyFlowColor(role) };
  });
}

/** Destinos do Sankey: grupos da despesa, aportes e o que ficou no saldo, já
 * com a cor de cada um. Zero não vira fluxo. */
function _moneyFlowRows(view) {
  var groupColors = _assignColors(view.groups.filter(function (row) { return row.key !== 'other'; })
    .map(function (row) { return row.key; }), true);
  var rows = view.groups.map(function (row) {
    return {
      key: row.key, label: row.label, value: row.value,
      color: row.key === 'other' ? _moneyFlowColor('other') : groupColors[row.key],
      kind: 'group',
    };
  });
  view.contributions.forEach(function (row) {
    rows.push({ key: row.key, label: row.label, value: row.value, color: _moneyFlowColor(row.key), kind: 'contribution',
      note: row.note });
  });
  if (view.unspent > 0) {
    rows.push({ key: 'unspent', label: tr('moneyflow.unspent'), value: view.unspent,
      color: _moneyFlowColor('unspent'), kind: 'unspent' });
  }
  return rows;
}

/** Coordenada do SVG com duas casas: o HTML não carrega dízimas de ponto flutuante. */
function _mfRound(value) {
  return Math.round(value * 100) / 100;
}

/** Faixa de Bezier entre duas colunas do Sankey. */
function _mfBand(x1, x2, y1, y2, height, color, cls, tip) {
  var mid = _mfRound((x1 + x2) / 2);
  return '<path class="mf-band ' + cls + '" d="M' + _mfRound(x1) + ' ' + _mfRound(y1)
    + ' C' + mid + ' ' + _mfRound(y1) + ' ' + mid + ' ' + _mfRound(y2) + ' ' + _mfRound(x2) + ' ' + _mfRound(y2)
    + ' L' + _mfRound(x2) + ' ' + _mfRound(y2 + height)
    + ' C' + mid + ' ' + _mfRound(y2 + height) + ' ' + mid + ' ' + _mfRound(y1 + height) + ' ' + _mfRound(x1) + ' ' + _mfRound(y1 + height)
    + ' Z" fill="' + color + '" data-tooltip="' + tip + '"></path>';
}

/** Separação mínima entre dois rótulos diretos, no sistema do viewBox. O valor
 * maior que a altura de uma linha (42) abre espaço para o texto em duas linhas
 * quando os nós são pequenos. */
var MF_LABEL_GAP = 58;
var MF_LABEL_HALF = 22;
/** Largura do viewBox do Sankey (o desenho ocupa a largura do canvas). */
var MF_VIEW_W = 240;
/** Faixas superior e inferior do desenho, iguais nas duas geometrias. */
var MF_TOP = 34;
var MF_BOTTOM = 12;
/** Folga em px entre a soma dos rótulos medidos e a altura do canvas, para
 * arredondamento de fonte e subpixel não empurrar a última linha para fora. */
var MF_LABEL_ROOM = 2;
/** Largura do container `dash` abaixo da qual as listas compactas substituem
 * os rótulos diretos — o mesmo corte do `@container dash` em app.css. */
var MF_COMPACT_LIMIT = 480;

/** Altura de desenho que comporta nós e rótulos sem sobreposição. No telefone
 * (≤480px) os rótulos diretos somem, então o desenho dispensa a folga entre
 * eles e fica compacto — as listas de nome + valor não descem uma tela inteira. */
function _moneyFlowHeight(count, compact) {
  if (compact) return Math.max(180, Math.max(1, count) * 36);
  return Math.max(180, (Math.max(1, count) - 1) * MF_LABEL_GAP + 44);
}

/** Altura de desenho (sem as faixas) que atende ao viewBox mínimo medido. */
function _moneyFlowDrawHeight(base, minViewH) {
  if (!(minViewH > 0)) return base;
  return Math.max(base, minViewH - MF_TOP - MF_BOTTOM);
}

/** Container `dash` do painel: o `.dash-inner` mais próximo do card (ou o da
 * página, quando o desenho é montado antes de entrar no DOM). */
function _moneyFlowContainer(root) {
  var el = root && typeof root.closest === 'function' ? root.closest('.dash-inner') : null;
  if (el) return el;
  return globalThis.document && document.querySelector ? document.querySelector('.dash-inner') : null;
}

/** Largura de conteúdo do container `dash` (`.dash-inner`), a mesma que o
 * `@container dash` mede. Zero quando o painel ainda não está na página. */
function _moneyFlowContainerWidth(root) {
  var el = _moneyFlowContainer(root);
  if (!el || typeof el.getBoundingClientRect !== 'function') return 0;
  var box = el.getBoundingClientRect();
  var width = box ? box.width : 0;
  var cs = globalThis.getComputedStyle ? globalThis.getComputedStyle(el) : null;
  if (cs) {
    width -= (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
      + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
  }
  return width > 0 ? width : 0;
}

/** Mesma regra da consulta de container que esconde os rótulos diretos: vale a
 * largura do card (`dash`), não a da janela — a sidebar recolhida e o
 * preenchimento da página dão duas larguras à mesma janela. Sem o painel na
 * página, cai na janela como aproximação. */
function _moneyFlowCompact(root) {
  var width = _moneyFlowContainerWidth(root);
  if (width > 0) return width <= MF_COMPACT_LIMIT;
  try { return !!(globalThis.matchMedia && globalThis.matchMedia('(max-width: 480px)').matches); } catch { return false; }
}

/** Distribui centros de rótulos mantendo `MF_LABEL_GAP` entre eles, dentro da
 * altura desenhada. Os nós pequenos ficam com centros próximos; sem esta
 * separação os rótulos de duas linhas se sobreporiam. */
function _mfSpread(anchors, viewH) {
  var gap = MF_LABEL_GAP;
  var half = MF_LABEL_HALF;
  var minY = half;
  var maxY = Math.max(minY, viewH - half);
  var out = anchors.slice();
  var i;
  for (i = 0; i < out.length; i++) {
    var floor = i ? out[i - 1] + gap : minY;
    out[i] = Math.max(anchors[i], floor);
  }
  if (out.length && out[out.length - 1] > maxY) {
    out[out.length - 1] = maxY;
    for (i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1] - gap);
  }
  if (out.length && out[0] < minY) {
    var shift = Math.min(minY - out[0], maxY - out[out.length - 1]);
    for (i = 0; i < out.length; i++) out[i] += shift;
  }
  // Muitos rótulos para pouca altura: distribui por igual em vez de aceitar
  // sobreposição (a altura nasce dimensionada para não chegar aqui).
  if (out.length && (out[0] < minY - .01 || out[out.length - 1] > maxY + .01)) {
    var step = out.length > 1 ? (maxY - minY) / (out.length - 1) : 0;
    for (i = 0; i < out.length; i++) out[i] = out.length > 1 ? minY + i * step : (minY + maxY) / 2;
  }
  return out;
}

/** Rótulo direto de uma ponta do Sankey. A posição vertical é percentual do
 * SVG no primeiro render; no navegador `_layoutMoneyFlowLabels` troca por px
 * medidos, porque a fonte não escala com o viewBox. */
function _mfLabelHtml(item, side, center, viewH, total) {
  var pct = total > 0 ? item.value / total * 100 : 0;
  var pctTxt = context.number(pct, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var tip = _moneyFlowTip(item.label, item.value, total, item.note);
  return '<div class="mf-lbl mf-lbl--' + esc(item.kind || 'group') + ' mf-lbl--' + side + '"'
    + ' style="top:' + (center / viewH * 100).toFixed(2) + '%"'
    + ' data-anchor="' + (center / viewH * 100).toFixed(2) + '"'
    + ' data-tooltip="' + esc(tip) + '">'
    + '<span class="mf-lbl-dot" style="background:' + item.color + '"></span>'
    + '<span class="mf-lbl-txt"><span class="mf-lbl-name">' + esc(item.label) + '</span>'
    + '<span class="mf-lbl-val"><b class="prv">' + fmtBRL(item.value) + '</b>'
    + (side === 'dst' ? '<small class="mf-lbl-pct">' + pctTxt + '%</small>' : '')
    + '</span></span></div>';
}

/** Conteúdo do plot (colunas de rótulos + canvas). Separado do invólucro para
 * regenerar só a geometria quando o breakpoint compacto muda ou os rótulos
 * medidos pedem mais altura. `minViewH` eleva o viewBox sem mexer na proporção
 * dos nós; 0 mantém a altura padrão do estado. */
function _moneyFlowPlotBody(view, sources, rows, compact, minViewH) {
  var geo = _moneyFlowSvg(view, sources, rows, compact, minViewH);
  var srcCenters = _mfSpread(geo.sourceCenters, geo.height);
  var rowCenters = _mfSpread(geo.rowCenters, geo.height);
  function column(items, centers, side) {
    return items.map(function (item, i) {
      return _mfLabelHtml(item, side, centers[i], geo.height, view.inflow);
    }).join('');
  }
  return '<div class="mf-label-col mf-label-col--src" aria-hidden="true">' + column(sources, srcCenters, 'src') + '</div>'
    + '<div class="mf-canvas">' + geo.html + geo.centerLabel + '</div>'
    + '<div class="mf-label-col mf-label-col--dst" aria-hidden="true">' + column(rows, rowCenters, 'dst') + '</div>';
}

/** Plotagem do Sankey com os rótulos diretos nas duas pontas. O desenho fica
 * mais estreito e os nomes/valores são HTML nas colunas laterais: texto dentro
 * do SVG escalaria com o viewBox e ficaria ilegível no card de meia largura. */
function _moneyFlowPlot(view, sources, rows, root) {
  _mfPlotState = { view: view, sources: sources, rows: rows, minViewH: 0 };
  _mfPlotCompact = _moneyFlowCompact(root);
  return '<div class="mf-plot mf-plot--labels">'
    + _moneyFlowPlotBody(view, sources, rows, _mfPlotCompact, 0) + '</div>';
}

/** Mede cada coluna de rótulos e a largura renderizada do canvas. A altura do
 * SVG é proporcional a essa largura (viewBox 240), então a soma dos rótulos em
 * px é o que decide se o desenho precisa crescer antes de posicioná-los. */
function _mfMeasureLabels(root) {
  var canvas = root.querySelector ? root.querySelector('.mf-canvas') : null;
  var canvasBox = canvas && canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
  var columns = root.querySelectorAll ? Array.prototype.slice.call(root.querySelectorAll('.mf-label-col')) : [];
  return {
    width: canvasBox ? canvasBox.width : 0,
    height: canvasBox ? canvasBox.height : 0,
    columns: columns.map(function (col) {
      var labels = col.querySelectorAll ? Array.prototype.slice.call(col.querySelectorAll('.mf-lbl')) : [];
      if (!labels.length) return null;
      var height = col.getBoundingClientRect ? col.getBoundingClientRect().height : 0;
      if (!(height > 0)) return null;
      var anchors = labels.map(function (el) { return (parseFloat(el.getAttribute('data-anchor')) || 0) / 100 * height; });
      var heights = labels.map(function (el) { return (el.offsetHeight || 30) + 2; });
      return {
        labels: labels,
        anchors: anchors,
        heights: heights,
        height: height,
        needed: heights.reduce(function (sum, h) { return sum + h; }, 0),
      };
    }).filter(Boolean),
  };
}

/** Refaz o desenho com viewBox mais alto quando os rótulos medidos não cabem
 * na altura renderizada. A largura do canvas manda na escala: `viewH` novo é a
 * altura em px necessária convertida de volta para unidades do viewBox. */
function _mfGrowLabels(root, neededPx, info) {
  if (!_mfPlotState || !(info.width > 0) || !(info.height > 0)) return false;
  if (!(neededPx > info.height + .5)) return false;
  var viewH = (neededPx + MF_LABEL_ROOM) * MF_VIEW_W / info.width;
  if (!(viewH > (_mfPlotState.minViewH || 0) + .5)) return false;
  var plot = root.querySelector('.mf-plot');
  if (!plot) return false;
  _mfPlotState.minViewH = viewH;
  plot.innerHTML = _moneyFlowPlotBody(_mfPlotState.view, _mfPlotState.sources, _mfPlotState.rows,
    _mfPlotCompact, viewH);
  _mfObserveSize(root);
  return true;
}

/** Vigia o canvas (altura do desenho) e o container `dash` (o breakpoint
 * compacto é da largura do card). O canvas sozinho não serve: no modo compacto
 * ele para de crescer em 320px e deixaria de avisar quando o card cruzasse os
 * 480px. */
function _mfObserveSize(root) {
  if (!_mfLabelObserver) return;
  _mfLabelObserver.disconnect();
  var canvas = root && root.querySelector ? root.querySelector('.mf-canvas') : null;
  var container = _moneyFlowContainer(root);
  if (canvas) _mfLabelObserver.observe(canvas);
  if (container) _mfLabelObserver.observe(container);
}

/** Ajusta os rótulos diretos com a altura real de cada um. A fonte é fixa em
 * px enquanto o viewBox escala; só a medição garante que dois rótulos pequenos
 * não se encostem em nenhuma largura. Antes de posicionar, cresce o desenho se
 * a soma medida passar da altura renderizada — assim nenhum rótulo sai da área
 * do gráfico nem encosta no rodapé do card. */
function _layoutMoneyFlowLabels(root) {
  if (!root || typeof root.querySelector !== 'function') return;
  var info = _mfMeasureLabels(root);
  if (!info.columns.length) return;
  var needed = info.columns.reduce(function (max, col) { return Math.max(max, col.needed); }, 0);
  if (_mfGrowLabels(root, needed, info)) {
    info = _mfMeasureLabels(root);
    if (!info.columns.length) return;
  }
  info.columns.forEach(function (col) {
    var heights = col.heights;
    var out = col.anchors.slice();
    var i;
    for (i = 0; i < out.length; i++) {
      var floor = i ? out[i - 1] + (heights[i - 1] + heights[i]) / 2 : heights[i] / 2;
      out[i] = Math.max(col.anchors[i], floor);
    }
    var maxLast = col.height - heights[out.length - 1] / 2;
    if (out[out.length - 1] > maxLast) {
      out[out.length - 1] = maxLast;
      for (i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1] - (heights[i] + heights[i + 1]) / 2);
    }
    if (out[0] < heights[0] / 2) {
      var shift = heights[0] / 2 - out[0];
      for (i = 0; i < out.length; i++) out[i] += shift;
    }
    col.labels.forEach(function (el, idx) { el.style.top = out[idx].toFixed(1) + 'px'; });
  });
}

/** As listas compactas só aparecem no telefone (container ≤480px). No desktop
 * elas continuam no DOM, recortadas, para o leitor de tela; nesse estado as
 * linhas saem da tabulação (`tabindex="-1"`), porque focar uma linha invisível
 * é uma parada de Tab sem conteúdo na tela. No telefone voltam a `0`. */
function _syncMoneyFlowLegends(root, compact) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  Array.prototype.forEach.call(root.querySelectorAll('.mf-leg'), function (el) {
    el.setAttribute('tabindex', compact ? '0' : '-1');
    if (!compact) el.removeAttribute('data-tooltip-tabindex-added');
  });
}

/** A geometria do Sankey muda com o estado compacto: alturas diferentes para a
 * mesma quantidade de destinos. Ao cruzar o breakpoint, refaz o desenho com a
 * altura do novo estado; dentro do mesmo estado, só reposiciona os rótulos. */
function _syncMoneyFlowGeometry(root) {
  if (!_mfPlotState || !root || typeof root.querySelector !== 'function') return false;
  var compact = _moneyFlowCompact(root);
  if (compact === _mfPlotCompact) return false;
  var plot = root.querySelector('.mf-plot');
  if (!plot) return false;
  _mfPlotCompact = compact;
  _mfPlotState.minViewH = 0;
  plot.innerHTML = _moneyFlowPlotBody(_mfPlotState.view, _mfPlotState.sources, _mfPlotState.rows, compact, 0);
  _mfObserveSize(root);
  _syncMoneyFlowLegends(root, compact);
  _layoutMoneyFlowLabels(root);
  return true;
}

/** Rearruma os rótulos quando o card muda de largura. O callback também vigia
 * o breakpoint compacto: ali a altura do desenho e o tabindex das legendas
 * precisam ser refeitos. */
function _observeMoneyFlowLabels(root) {
  if (_mfLabelObserver) { _mfLabelObserver.disconnect(); _mfLabelObserver = null; }
  var RO = globalThis.ResizeObserver;
  var canvas = root && root.querySelector ? root.querySelector('.mf-canvas') : null;
  if (typeof RO !== 'function' || !canvas) return;
  _mfLabelObserver = new RO(function () {
    if (_syncMoneyFlowGeometry(root)) return;
    _layoutMoneyFlowLabels(root);
  });
  _mfObserveSize(root);
}

/** Listas compactas do telefone: o Sankey fica sem rótulos e as duas listas
 * abaixo dizem nome e valor. No desktop elas somem (os rótulos diretos bastam). */
function _moneyFlowMobileLists(view, sources, rows) {
  var total = view.inflow;
  var compact = typeof _mfPlotCompact === 'boolean' ? _mfPlotCompact : _moneyFlowCompact();
  function rowHtml(row, withPct) {
    var tip = _moneyFlowTip(row.label, row.value, total, row.note);
    return '<div class="mf-leg mf-leg--' + esc(row.kind || 'group') + (row.src ? ' mf-leg--src' : '')
      + '" role="listitem" tabindex="' + (compact ? '0' : '-1') + '" data-tooltip="' + esc(tip) + '">'
      + '<span class="rpt-dot" style="background:' + row.color + '"></span>'
      + '<span class="mf-leg-lbl">' + esc(row.label) + '</span>'
      + '<span class="mf-leg-value"><b class="prv">' + fmtBRL(row.value) + '</b>'
      + (withPct ? '<small class="mf-leg-pct">' + context.number(total > 0 ? row.value / total * 100 : 0,
        { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%</small>' : '')
      + '</span></div>';
  }
  var fromTitle = tr('moneyflow.fromTitle');
  var toTitle = tr('moneyflow.toTitle');
  return '<div class="mf-legends mf-legends--mobile">'
    + '<section class="mf-sec"><h3 class="mf-sec-hd">' + esc(fromTitle) + '</h3>'
    + '<div class="mf-legend" role="list" aria-label="' + esc(fromTitle) + '">'
    + sources.map(function (row) { return rowHtml(Object.assign({ src: true }, row), false); }).join('')
    + '</div></section>'
    + '<section class="mf-sec"><h3 class="mf-sec-hd">' + esc(toTitle) + '</h3>'
    + '<div class="mf-legend" role="list" aria-label="' + esc(toTitle) + '">'
    + rows.map(function (row) { return rowHtml(row, false); }).join('')
    + '</div></section></div>';
}

/** Nota do mês em andamento/deficit: a frase de resumo vive só no modo Fluxo. */
function _moneyFlowNote(view, regime) {
  if (!(view.deficit > 0)) return '';
  var noteKey = regime === 'current' ? 'moneyflow.deficitNoteCurrent' : 'moneyflow.deficitNote';
  return '<p class="mf-note text-note">' + esc(tr(noteKey, { value: fmtBRL(view.deficit) })) + '</p>';
}

/** SVG de duas colunas (uma fonte só): a fonte à esquerda e um nó por destino à
 * direita, ligados por faixas de Bezier. Cada faixa é um pedaço fonte→destino,
 * então nenhuma passa do nó nem da altura. Sem texto dentro do desenho: nomes,
 * valores e percentuais são HTML nas colunas laterais. */
function _moneyFlowSvgTwo(view, sources, rows, compact, minViewH) {
  var W = MF_VIEW_W;
  var top = MF_TOP;
  var bottom = MF_BOTTOM;
  var gap = rows.length > 1 ? 6 : 0;
  var height = _moneyFlowDrawHeight(_moneyFlowHeight(rows.length, compact), minViewH);
  var usable = height - gap * (rows.length - 1);
  var total = view.inflow;
  var scale = total > 0 ? usable / total : 0;
  var leftX = 16;
  var nodeW = 10;
  var rightX = W - 16 - nodeW;
  var mid = (leftX + nodeW + rightX) / 2;
  var viewH = height + top + bottom;
  var bands = '';
  var nodes = '';
  var rowCenters = [];
  var srcIdx = 0;
  var srcLeft = sources.length ? sources[0].value : 0;
  var srcY = top;
  var y = top;
  rows.forEach(function (row) {
    var need = row.value;
    var rowTip = esc(_moneyFlowTip(row.label, row.value, total, row.note));
    var h = row.value * scale;
    nodes += '<rect class="mf-node" x="' + rightX + '" y="' + _mfRound(y) + '" width="' + nodeW + '" height="' + _mfRound(h)
      + '" rx="3" fill="' + row.color + '" data-tooltip="' + rowTip + '"></rect>';
    rowCenters.push(y + h / 2);
    var dy = y;
    while (need > 1e-9 && srcIdx < sources.length) {
      var piece = Math.min(need, srcLeft);
      var ph = piece * scale;
      bands += '<path class="mf-band" d="M' + (leftX + nodeW) + ' ' + _mfRound(srcY)
        + ' C' + mid + ' ' + _mfRound(srcY) + ' ' + mid + ' ' + _mfRound(dy) + ' ' + rightX + ' ' + _mfRound(dy)
        + ' L' + rightX + ' ' + _mfRound(dy + ph)
        + ' C' + mid + ' ' + _mfRound(dy + ph) + ' ' + mid + ' ' + _mfRound(srcY + ph) + ' ' + (leftX + nodeW) + ' ' + _mfRound(srcY + ph)
        + ' Z" fill="' + row.color + '" data-tooltip="' + rowTip + '"></path>';
      srcY += ph;
      dy += ph;
      need -= piece;
      srcLeft -= piece;
      if (srcLeft <= 1e-9) { srcIdx += 1; srcLeft = srcIdx < sources.length ? sources[srcIdx].value : 0; }
    }
    y += h + gap;
  });
  var srcNodes = '';
  var sourceCenters = [];
  var sy = top;
  sources.forEach(function (src) {
    var h = src.value * scale;
    srcNodes += '<rect class="mf-node mf-node--source mf-node--' + esc(src.kind) + '" x="' + leftX + '" y="' + _mfRound(sy)
      + '" width="' + nodeW + '" height="' + _mfRound(h) + '" rx="3" fill="' + src.color + '" data-tooltip="'
      + esc(_moneyFlowTip(src.label, src.value, total)) + '"></rect>';
    sourceCenters.push(sy + h / 2);
    sy += h;
  });
  return {
    html: '<svg class="mf-svg" viewBox="0 0 ' + W + ' ' + _mfRound(viewH) + '" role="img"'
      + ' aria-label="' + esc(tr('moneyflow.aria', { total: fmtBRL(total), count: rows.length })) + '">'
      + bands + srcNodes + nodes + '</svg>',
    centerLabel: '',
    height: viewH,
    sourceCenters: sourceCenters,
    rowCenters: rowCenters,
  };
}

/** SVG de três colunas: fontes de receita e demais fontes à esquerda, o nó
 * central "Receitas" com o total e os destinos à direita. Cada faixa é uma
 * fonte inteira (esquerda→centro) ou um destino inteiro (centro→direita). O
 * rótulo do total é HTML sobre o desenho para manter o mesmo corpo de texto em
 * qualquer largura (o SVG escala com o viewBox).
 *
 * O nó central tem a altura de TODAS as fontes (`view.inflow`: receita +
 * estornos + resgates + déficit), porque é por ele que o desenho fecha; o
 * rótulo, porém, mostra só a RECEITA do mês (`view.income`). Somar o déficit
 * (ou estorno/resgate) ao lado de "Receitas" dizia que saiu do saldo era
 * receita. */
function _moneyFlowSvgThree(view, sources, rows, compact, minViewH) {
  var W = MF_VIEW_W;
  var top = MF_TOP;
  var bottom = MF_BOTTOM;
  var gap = 6;
  var count = Math.max(sources.length, rows.length);
  var height = _moneyFlowDrawHeight(_moneyFlowHeight(count, compact), minViewH);
  var usable = height - (count > 1 ? gap * (count - 1) : 0);
  var total = view.inflow;
  var income = view.income;
  var scale = total > 0 ? usable / total : 0;
  var leftX = 16;
  var nodeW = 10;
  var rightX = W - 16 - nodeW;
  var centerX = W / 2 - nodeW / 2;
  var viewH = height + top + bottom;
  var bands = '';
  var srcNodes = '';
  var dstNodes = '';
  var sourceCenters = [];
  var rowCenters = [];
  var srcY = top;
  var centerIn = top;
  sources.forEach(function (src) {
    var h = src.value * scale;
    var tip = esc(_moneyFlowTip(src.label, src.value, total));
    bands += _mfBand(leftX + nodeW, centerX, srcY, centerIn, h, src.color,
      'mf-band--src mf-band--' + esc(src.kind), tip);
    srcNodes += '<rect class="mf-node mf-node--source mf-node--' + esc(src.kind) + '" x="' + leftX + '" y="' + _mfRound(srcY)
      + '" width="' + nodeW + '" height="' + _mfRound(h) + '" rx="3" fill="' + src.color + '" data-tooltip="' + tip + '"></rect>';
    sourceCenters.push(srcY + h / 2);
    srcY += h + gap;
    centerIn += h;
  });
  var centerOut = top;
  var y = top;
  rows.forEach(function (row) {
    var h = row.value * scale;
    var tip = esc(_moneyFlowTip(row.label, row.value, total, row.note));
    bands += _mfBand(centerX + nodeW, rightX, centerOut, y, h, row.color, 'mf-band--dst', tip);
    dstNodes += '<rect class="mf-node" x="' + rightX + '" y="' + _mfRound(y) + '" width="' + nodeW
      + '" height="' + _mfRound(h) + '" rx="3" fill="' + row.color + '" data-tooltip="' + tip + '"></rect>';
    rowCenters.push(y + h / 2);
    centerOut += h;
    y += h + gap;
  });
  var center = '<rect class="mf-node mf-node--center" x="' + centerX + '" y="' + top + '" width="' + nodeW
    + '" height="' + _mfRound(usable) + '" rx="3" fill="' + _moneyFlowColor('income') + '" data-tooltip="'
    + esc(tr('moneyflow.incomeCenterTip', { value: fmtBRL(income) })) + '"></rect>';
  var labelTop = _mfRound(top / viewH * 100);
  var label = '<span class="mf-center-lbl" style="top:' + labelTop + '%">'
    + '<span class="mf-center-name">' + esc(tr('moneyflow.incomeCenter')) + '</span> '
    + '<b class="mf-center-val">' + esc(fmtBRL(income)) + '</b></span>';
  return {
    html: '<svg class="mf-svg" viewBox="0 0 ' + W + ' ' + _mfRound(viewH) + '" role="img"'
      + ' aria-label="' + esc(tr('moneyflow.aria', { total: fmtBRL(total), count: rows.length })) + '">'
      + bands + center + srcNodes + dstNodes + '</svg>',
    centerLabel: label,
    height: viewH,
    sourceCenters: sourceCenters,
    rowCenters: rowCenters,
  };
}

/** SVG do Sankey: duas colunas com uma fonte só; três colunas (fontes → nó
 * central "Receitas" → destinos) quando há mais de uma fonte. */
function _moneyFlowSvg(view, sources, rows, compact, minViewH) {
  return sources.length > 1
    ? _moneyFlowSvgThree(view, sources, rows, compact, minViewH)
    : _moneyFlowSvgTwo(view, sources, rows, compact, minViewH);
}

/** Redesenha o gráfico do card quando o usuário volta ao modo Grupos (o canvas
 * nasceu oculto), refaz a geometria se o breakpoint mudou nesse meio-tempo e
 * rearruma os rótulos ao voltar ao Fluxo. */
function resizeDestino() {
  if (_chartDestino && typeof _chartDestino.resize === 'function') _chartDestino.resize();
  if (mDestino && !_syncMoneyFlowGeometry(mDestino)) _layoutMoneyFlowLabels(mDestino);
}

// ─── API PÚBLICA ────────────────────────────────────────────────────────────

/** Liga os hosts a partir do DOM (ou de stubs, no harness de teste). */
function setElements(hosts) {
  hosts = hosts || {};
  mTimeline   = hosts.timeline    || null;
  mCalendario = hosts.calendario  || null;
  mDestino    = hosts.destino     || null;
  mResumo     = hosts.resumo      || null;
}

/**
 * @param {{timeline?:any,calendario?:any,destino?:any,resumo?:any}} hosts
 * @param {any} data payload de /api/mes
 * @param {{regime?: 'closed'|'current'|'future', month?: string|null,
 *   monthResult?: {income?:number, expense?:number, result?:number, savings?:number,
 *   cash?:number, aportes?:number, savingsRate?:number|null}|null,
 *   allocation?: any|null, destinoView?: 'groups'|'flow'}} [opts]
 *   regime do mês (padrão: em andamento), mês exibido e a summary
 *   `allocation.monthResult` do Dashboard (manchete e cabeçalho, mesma conta).
 *   `destinoView` é a leitura escolhida no alternador Grupos | Fluxo.
 */
function render(hosts, data, opts) {
  opts = opts || {};
  data = data || {};
  setElements(hosts);
  _monthResult = opts.monthResult || null;
  _month = opts.month || null;
  // O resumo "realizado + agendado" só faz sentido no mês em andamento: mês
  // fechado não tem agendado, e mês futuro não tem realizado (a manchete da
  // página já diz o saldo dos agendamentos).
  var regime = opts.regime || 'current';
  _regime = regime;
  _destinoView = opts.destinoView === 'flow' ? 'flow' : 'groups';
  // Ordem de render = ordem de exibição (Destino · Fluxo · Calendário): o
  // consumidor não reordena nada depois do reveal.
  renderDestino(data.expenseFlow || null, {
    allocation: opts.allocation || null, monthResult: _monthResult,
    regime: regime, view: _destinoView,
  });
  renderTimeline(data.timeline, regime);
  renderCalendario(data.timeline || null);
  // Sem a linha do tempo (Chart.js ausente) o Calendário é a única leitura do Fluxo.
  if (!mTimeline && mCalendario) _flowView = 'calendar';
  _applyFlowView();
}

/** Remede o gráfico do Fluxo: no telefone o canvas fica oculto (`display:none`)
 * enquanto outra aba do card está à vista e volta com a largura certa. */
function resizeFlow() {
  if (_chartTl) _chartTl.resize();
}

function destroy() {
  Charts.destroyChart(_chartTl);
  _chartTl = null;
  if (_mfLabelObserver) { _mfLabelObserver.disconnect(); _mfLabelObserver = null; }
  mTimeline = mCalendario = mDestino = mResumo = null;
  // Cada visita à página recomeça pelo gráfico.
  _flowView = 'chart';
  _regime = null;
  _colorMemory = null;
  _lastFlow = null;
  _mfPlotState = null;
  _mfPlotCompact = null;
  _monthResult = null;
  _month = null;
  _destinoView = 'groups';
  _cleanupDestinoHighlight();
  Charts.destroyChart(_chartDestino);
  _chartDestino = null;
}

const api = {
  render: render,
  destroy: destroy,
  setElements: setElements,
  resizeFlow: resizeFlow,
  resizeDestino: resizeDestino,
  // Superfície de teste (tests/_mes-harness.js): renderers individuais.
  _renderers: {
    renderTimeline: renderTimeline,
    renderCalendario: renderCalendario,
    renderDestino: renderDestino,
    _setFlowView: _setFlowView,
    _assignColors: _assignColors,
    _renderDestinoHeader: _renderDestinoHeader,
    _renderDestinoDetails: _renderDestinoDetails,
    _stripEmojiPrefix: _stripEmojiPrefix,
    _groupEmojiPrefix: _groupEmojiPrefix,
    _moneyFlowColorTokens: MONEYFLOW_COLOR_TOKENS,
  },
};
if (typeof module === 'object' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.MesView = api;
})();
