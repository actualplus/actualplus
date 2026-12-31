/* relatorios.js — histórico mensal de meses fechados. */
(function () {
'use strict';
// @ts-check

var Charts = window.Charts;

/** @type {HTMLElement|null} */ let relLoading          = null;
/** @type {HTMLElement|null} */ let relError            = null;
/** @type {HTMLElement|null} */ let relRetry            = null;
/** @type {HTMLElement|null} */ let relContent          = null;
/** @type {HTMLElement|null} */ let relHead             = null;
/** @type {HTMLElement|null} */ let relSaldoAcumulado   = null;
/** @type {HTMLElement|null} */ let relReceitaDespesa   = null;
/** @type {HTMLElement|null} */ let relPatrimonio       = null;
/** @type {HTMLElement|null} */ let relTaxaPoupanca     = null;
/** @type {HTMLElement|null} */ let relOrcadoRealizado  = null;
/** @type {HTMLElement|null} */ let relIndicadores      = null;
/** @type {HTMLElement|null} */ let relRigidez          = null;
/** @type {HTMLElement|null} */ let relReceitaMix       = null;
/** @type {HTMLElement|null} */ let relXfers            = null;
/** @type {HTMLElement|null} */ let relConcentracao     = null;
/** @type {HTMLElement|null} */ let relGrade            = null;
/** @type {HTMLCanvasElement|null} */ let saCanvas      = null;
/** @type {HTMLCanvasElement|null} */ let rdCanvas      = null;
/** @type {HTMLCanvasElement|null} */ let nwCanvas      = null;
/** @type {HTMLCanvasElement|null} */ let srCanvas      = null;
/** @type {HTMLCanvasElement|null} */ let rigCanvas     = null;
/** @type {HTMLCanvasElement|null} */ let rmCanvas      = null;
/** @type {HTMLCanvasElement|null} */ let xfCanvas      = null;

var context = window.Locale;
var t = function (key, params) { return context.t('relatorios:' + key, params || {}); };
var tx = function (key, params) { return esc(t(key, params)); };
var Model = window.RelatoriosModel.createForLocale(context);

// Catálogo dos cards do histórico: título, tooltip de cálculo, referência e
// aria-label do canvas, num lugar só. Antes o título de cada card estava escrito
// duas vezes — no render e na lista hardcoded de _setHistoricoState —, e os dois
// precisavam ser editados juntos.
var RPT = {
  saldoAcumulado: {
    title: t('cards.cash.title'),
    info: t('cards.cash.info'),
    canvasId: 'sa-canvas',
    ariaLabel: t('cards.cash.aria'),
  },
  receitaDespesa: {
    title: t('cards.rd.title'),
    info: t('cards.rd.info'),
    canvasId: 'rd-canvas',
    ariaLabel: t('cards.rd.aria'),
  },
  patrimonio: {
    title: t('cards.nw.title'),
    info: t('cards.nw.info'),
    canvasId: 'nw-canvas',
    ariaLabel: t('cards.nw.aria'),
  },
  taxaPoupanca: {
    title: t('cards.savings.title'),
    shortTitle: t('cards.savings.shortTitle'),
    info: t('cards.savings.info'),
    canvasId: 'sr-canvas',
    ariaLabel: t('cards.savings.aria'),
  },
  orcadoRealizado: {
    title: t('cards.budget.title'),
    info: t('cards.budget.info'),
  },
  rigidez: {
    title: t('cards.rigidity.title'),
    shortTitle: t('cards.rigidity.shortTitle'),
    info: t('cards.rigidity.info'),
    canvasId: 'rig-canvas',
    ariaLabel: t('cards.rigidity.aria'),
  },
  indicadores: {
    title: t('cards.indicators.title'),
    info: t('cards.indicators.info'),
  },
  receitaMix: {
    title: t('cards.mix.title'),
    info: t('cards.mix.info'),
    canvasId: 'rm-canvas',
    ariaLabel: t('cards.mix.aria'),
  },
  xfers: {
    title: t('cards.xfers.title'),
    info: t('cards.xfers.info'),
    canvasId: 'xf-canvas',
    ariaLabel: t('cards.xfers.aria'),
  },
  concentracao: {
    title: t('cards.concentration.title'),
    info: t('cards.concentration.info'),
  },
  grade: {
    title: t('cards.grade.title'),
    info: t('cards.grade.info'),
    ariaLabel: t('cards.grade.aria'),
  },
};

let viewMonth = todayMonth();
/** @type {{ render: (month: string) => void, destroy: () => void } | null} */ let _relNav = null;
const _loader = createPageLoader({
  loading: () => relLoading, error: () => relError, content: () => relContent,
});
/** @type {import('chart.js').Chart|null} */ let _chartSa     = null;
/** @type {import('chart.js').Chart|null} */ let _chartRd     = null;
/** @type {import('chart.js').Chart|null} */ let _chartNw     = null;
/** @type {import('chart.js').Chart|null} */ let _chartSr     = null;
/** @type {import('chart.js').Chart|null} */ let _chartRig    = null;
/** @type {import('chart.js').Chart|null} */ let _chartRm     = null;
/** @type {import('chart.js').Chart|null} */ let _chartXf     = null;
// ─── CABEÇALHO DE PÁGINA ─────────────────────────────────────────────────────

// A página é só o histórico de 12 meses fechados (PLAN.md D1). A manchete é a
// única leitura que resume a série inteira: a taxa de aporte MÉDIA dos meses
// com dado. Sem parcial e sem veredito de mês — a série já é toda fechada.
function renderHead(meses) {
  if (!relHead) return;
  var valid = (meses || []).filter(function (m) { return typeof m.savingsRate === 'number'; });
  if (!valid.length) {
    mountPageHead(relHead, {
      label: t('head.average'), value: '—',
      ctxHtml: t('head.empty'), judgment: null,
    });
    return;
  }
  var avg = Math.round(valid.reduce(function (s, m) { return s + m.savingsRate; }, 0) / valid.length);
  // A meta de cada mês é o alvo de aporte dele (o mesmo do Plano: maior entre
  // o piso e o agendado) ÷ receita; o juízo compara média com média dos MESMOS
  // meses — a meta do último mês sozinha julgava nove meses pela regra de um.
  var targets = valid.map(function (m) { return m.savingsRateTarget; })
    .filter(function (t) { return typeof t === 'number'; });
  var target = targets.length
    ? Math.round(targets.reduce(function (s, t) { return s + t; }, 0) / targets.length)
    : 20;
  var period = Model.periodLabel(valid);
  mountPageHead(relHead, {
    label: period ? t('head.averagePeriod', { period: period }) : t('head.average'),
    value: avg + '%',
    tooltip: Model.historyTip({ windowMonths: (meses || []).length, months: meses || [] }),
    // A janela é a faixa "Histórico · N meses fechados" logo abaixo e a meta é a
    // linha do gráfico: aqui só o caixa, que a taxa não mede.
    ctxHtml: _leftInCashHtml(valid),
    judgment: avg >= target ? 'pos' : 'neg',
  });
  prepareTooltipTargets(relHead);
}

/** Ficou em caixa somado nos meses da média; um mês sem valor deixa o total indisponível.
 * @param {any[]} months */
function _leftInCashHtml(months) {
  const known = months.every(function (m) { return Number.isFinite(m.leftInCash); });
  const total = known ? months.reduce(function (sum, m) { return sum + m.leftInCash; }, 0) : null;
  const value = total === null
    ? tx('head.cashLeftUnavailable') : '<b class="prv">' + esc(fmtSigned(total)) + '</b>';
  return '<span data-tooltip="' + tx('head.cashLeftTip') + '">' + tx('head.cashLeft') + ': ' + value + '</span>';
}

// Anos por ponto, para a marca de virada de ano. A janela de 12 meses fechados
// sempre cruza Dez→Jan.
function _yearsOf(rows) {
  return (rows || []).map(function (r) { return Number(String(r.month).slice(0, 4)); });
}

/** Rótulo de uma linha mensal: o fato neutro (`month`) manda; o `label` do
 * payload antigo é só compatibilidade. @param {any} m */
function _monthLabelOf(m) {
  if (!m) return '';
  return m.month ? monthLabel(m.month, 'short') : String(m.label || '');
}

/** @param {any[]} rows */
function _labelsOf(rows) {
  return (rows || []).map(_monthLabelOf);
}

/** Faixa "Ago/25–Jul/26" das colunas. @param {any[]} rows */
function _rangeOf(rows) {
  if (!rows || !rows.length) return '';
  if (rows.length === 1) return _monthLabelOf(rows[0]);
  return _monthLabelOf(rows[0]) + '–' + _monthLabelOf(rows[rows.length - 1]);
}

// ─── CAIXA NO FECHAMENTO (histórico) ─────────────────────────────────────────
// Espelha o "Caixa projetado" da Projeção — mesma forma, mesma cor por
// sinal, mesmo end label —, mas sobre saldo REAL medido no fechamento de cada
// mês. Sem banda de incerteza (passado não tem) e sem linha de piso de liquidez
// (é limiar prospectivo).
//
// O último ponto desta série é, por construção, o `saldoBase` que ancora a
// Projeção: as duas páginas emendam no mesmo centavo.
function renderSaldoAcumulado(saldos, unavailable) {
  if (!saCanvas) {
    relSaldoAcumulado.innerHTML = '';
    return;
  }
  Charts.destroyChart(_chartSa);
  _chartSa = null;
  if (!saldos || saldos.length === 0) {
    relSaldoAcumulado.innerHTML = chartCardEmpty({
      ...RPT.saldoAcumulado,
      tooltip: Model.cashCardTip({ saldos: saldos }),
      msg: unavailable ? t('empty.unavailable') : t('empty.period'),
      state: unavailable ? 'unavailable' : undefined,
    });
    return;
  }
  var c       = Charts.chartColors();
  var labels  = _labelsOf(saldos);
  var values  = saldos.map(function (s) { return typeof s.saldo === 'number' ? s.saldo / 100 : null; });

  relSaldoAcumulado.innerHTML = chartCard({
    ...RPT.saldoAcumulado,
    tooltip: Model.cashCardTip({ saldos: saldos }),
    summary: saldos.map(function (s, i) {
      return { label: labels[i], value: values[i] === null ? null : fmtSigned(s.saldo) };
    }),
  });

  var canvas = document.getElementById('sa-canvas');
  if (!canvas) return;
  saCanvas = /** @type {HTMLCanvasElement} */ (canvas);

  var zeroCol   = Charts.cssVar('--border3') || c.muted;
  var lastValue = values[values.length - 1];
  var plugins   = [Charts.yearBoundaryPlugin(_yearsOf(saldos))];
  if (lastValue != null) {
    plugins.push(Charts.endLabelPlugin({
      data: values,
      color: function (v) { return v >= 0 ? c.green : c.red; },
    }));
  }

  _chartSa = new window.Chart(canvas, {
    type: 'line',
    plugins: plugins,
    data: {
      labels: labels,
      datasets: [{
        data: values,
        borderColor: lastValue == null ? c.muted : (lastValue >= 0 ? c.green : c.red),
        segment: { borderColor: function (ctx) { return ctx.p1.parsed.y >= 0 ? c.green : c.red; } },
        fill: Charts.originFill(values, Charts.alpha(c.green, 0.15), Charts.alpha(c.red, 0.13)),
        tension: 0.25,
        borderJoinStyle: 'round',
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHitRadius: 12,
        borderWidth: 2,
      }],
    },
    options: Charts.defaultOptions({
      layout: { padding: { top: 14 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              if (ctx.raw == null) return t('chart.noData');
              return Charts.money(/** @type {number} */ (ctx.raw), { plus: true });
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 },
        },
        y: {
          grid: {
            color: function (g) { return g.tick.value === 0 ? zeroCol : c.border; },
            lineWidth: function (g) { return g.tick.value === 0 ? 1.5 : 1; },
          },
          ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick() },
        },
      },
    }),
  });
}

// ─── RECEITA × DESPESA (histórico) ───────────────────────────────────────────
// A despesa é a COMPLETA (`totalExpenses`, que já soma gasto oculto e
// não-categorizado), a mesma da linha "Despesa" da grade. `totalOperational`,
// que os cards de razão logo abaixo usam, deixaria gasto real fora da barra.
// Aporte não entra: é transferência (`actual/fluxo.js`).
function renderReceitaDespesa(meses) {
  if (!rdCanvas) {
    relReceitaDespesa.innerHTML = '';
    return;
  }
  Charts.destroyChart(_chartRd);
  _chartRd = null;
  if (!meses || meses.length === 0) {
    relReceitaDespesa.innerHTML = chartCardEmpty({ ...RPT.receitaDespesa, tooltip: Model.receitaDespesaTip({ months: meses }), msg: t('empty.period') });
    return;
  }
  var c        = Charts.chartColors();
  var labels   = _labelsOf(meses);
  var receitas = meses.map(function (m) { return m.incomeTotalReais; });
  var despesas = meses.map(function (m) { return m.expenseReais; });

  relReceitaDespesa.innerHTML = chartCard({
    ...RPT.receitaDespesa,
    tooltip: Model.receitaDespesaTip({ months: meses }),
    summary: meses.map(function (m, i) {
      if (!m.hasReportData) return { label: labels[i], value: null };
      return {
        label: labels[i],
        value: t('chart.rdSummary', { income: fmtBRL(Math.round(receitas[i] * 100)), expense: fmtBRL(Math.round(despesas[i] * 100)) }),
      };
    }),
    legend: [
      { label: t('chart.income'), color: 'var(--green-l)' },
      { label: t('chart.expense'), color: 'var(--red-h)' },
    ],
  });

  var canvas = document.getElementById('rd-canvas');
  if (!canvas) return;
  rdCanvas = /** @type {HTMLCanvasElement} */ (canvas);

  _chartRd = new window.Chart(canvas, {
    type: 'bar',
    plugins: [Charts.yearBoundaryPlugin(_yearsOf(meses))],
    data: {
      labels: labels,
      datasets: [
        {
          label: t('chart.income'),
          data: receitas,
          backgroundColor: Charts.alpha(c.green, 0.7),
          borderRadius: 4,
          categoryPercentage: 0.7,
          barPercentage: 0.85,
        },
        {
          label: t('chart.expense'),
          data: despesas,
          backgroundColor: Charts.alpha(c.red, 0.7),
          borderRadius: 4,
          categoryPercentage: 0.7,
          barPercentage: 0.85,
        },
      ],
    },
    options: Charts.defaultOptions({
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              if (ctx.raw == null) return ctx.dataset.label + ': —';
              return ctx.dataset.label + ': ' + Charts.money(/** @type {number} */ (ctx.raw));
            },
            footer: function (items) {
              if (!items.length) return '';
              var i = items[0].dataIndex;
              if (receitas[i] == null || despesas[i] == null) return '';
              var net = Math.round((receitas[i] - despesas[i]) * 100);
              return Charts.maskMoney(t('chart.net', { amount: fmtSigned(net, { plus: true }) }));
            },
          },
        },
      },
    }),
  });
}

// Housel, juros compostos: retorno bom sustentado por muito tempo. Nota de
// projeção a 10 anos — extrapolação do alvo de aporte do mês, com faixa de
// sensibilidade. `null` sem aporte ou sem patrimônio.
// Dez anos à frente não sustentam centavos: dois algarismos significativos.
function _longRangeMoney(cents) {
  var reais = Number((cents / 100).toPrecision(2));
  return Fmt.formatBRLCompact(reais, { locale: Locale.formatLocale }).replace(/[,.]00(?=\D|$)/, '');
}

function _horizonteNote(h) {
  if (!h) return null;
  var ret = h.realReturn > 0 ? t('chart.horizonReturn', { rate: Math.round(h.realReturn * 100) }) : '';
  return t('chart.horizon', {
    aporte: 'R$\u00a0' + Fmt.fmtReaisInteiros(h.monthlyAporteCents),
    ret: ret,
    end: _longRangeMoney(h.endValueCents),
    years: h.years,
    low: _longRangeMoney(h.bandLowCents),
    high: _longRangeMoney(h.bandHighCents),
  });
}

/** Frase de um mês em que o retrato do patrimônio mudou de composição. */
function _netWorthEntryText(entry) {
  var month = monthLabel(entry.month, 'short');
  if (entry.unknown) return t('chart.nwUnknown', { month: month });
  var items = entry.added.concat(entry.usd ? [t('chart.nwAbroad')] : []).join(', ');
  return t('chart.nwEnters', { month: month, items: items })
    + (entry.removed.length ? ' ' + t('chart.nwLeaves', { items: entry.removed.join(', ') }) : '');
}

function renderPatrimonio(netWorthHistory, horizonteLongo, netWorthEntries) {
  if (!nwCanvas) {
    relPatrimonio.innerHTML = '';
    return;
  }
  Charts.destroyChart(_chartNw);
  _chartNw = null;
  var entries = Object.entries(netWorthHistory || {}).sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
  if (entries.length === 0) {
    relPatrimonio.innerHTML = chartCardEmpty({ ...RPT.patrimonio, tooltip: Model.netWorthTip({ history: netWorthHistory }), msg: t('empty.history') });
    return;
  }
  var c     = Charts.chartColors();
  var labels = entries.map(function (e) { return monthLabel(e[0], 'short'); });
  var values = entries.map(function (e) { return e[1] == null ? null : e[1] / 100; });

  var horizNote = _horizonteNote(horizonteLongo);
  var changes = netWorthEntries || [];
  var marked = entries.map(function (e) { return changes.some(function (c) { return c.month === e[0]; }); });
  relPatrimonio.innerHTML = chartCard({
    ...RPT.patrimonio,
    tooltip: Model.netWorthTip({ history: netWorthHistory }),
    after: changes.length ? '<p class="rpt-note">' + esc(changes.map(_netWorthEntryText).join(' ') + ' '
      + t('chart.nwMarked')) + '</p>' : undefined,
    chips: horizNote ? '<span class="rpt-note">' + esc(horizNote) + '</span>' : undefined,
    summary: entries.map(function (e, i) {
      return { label: labels[i], value: values[i] === null ? null : fmtSigned(e[1]) };
    }).concat(horizNote ? [{ label: t('chart.projection'), value: _longRangeMoney(horizonteLongo.endValueCents) }] : []),
  });

  var canvas = document.getElementById('nw-canvas');
  if (!canvas) return;
  nwCanvas = canvas;

  var hasNeg = values.some(function (v) { return v !== null && v < 0; });
  var zeroCol = Charts.cssVar('--border3') || c.muted;
  var lastValue = values[values.length - 1];
  var nwPlugins = [];
  if (lastValue != null) {
    nwPlugins.push(Charts.endLabelPlugin({ data: values, color: function (v) { return Charts.netWorthColor(v, c); } }));
  }
  _chartNw = new window.Chart(canvas, {
    type: 'line',
    plugins: nwPlugins,
    data: {
      labels: labels,
      datasets: [{
        data: values,
        borderColor: c.blue,
        borderWidth: 2,
        tension: 0.25,
        borderJoinStyle: 'round',
        // O ponto fixo marca o mês em que contas passaram a entrar (frase sob o gráfico).
        pointRadius: marked.map(function (m) { return m ? 4 : 0; }),
        pointBackgroundColor: c.blue,
        pointHoverRadius: 4,
        pointHitRadius: 12,
        segment: { borderColor: function (ctx) { return Charts.netWorthColor(ctx.p1.parsed.y, c); } },
        fill: Charts.originFill(values, Charts.alpha(c.blue, 0.10), Charts.alpha(c.red, 0.10)),
      }],
    },
    options: Charts.defaultOptions({
      layout: { padding: { top: 14 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              if (ctx.raw === null) return t('chart.noData');
              return Charts.money(/** @type {number} */ (ctx.raw), { plus: true });
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 },
        },
        y: {
          grid: {
            color: function (g) { return hasNeg && g.tick.value === 0 ? zeroCol : c.border; },
            lineWidth: function (g) { return hasNeg && g.tick.value === 0 ? 1.5 : 1; },
          },
          ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick() },
        },
      },
    }),
  });
}

/** @param {HTMLElement} card @param {unknown[]|undefined} meses @param {boolean} notConfigured */
function _renderSavingsEmpty(card, meses, notConfigured) {
  var msg = notConfigured ? Locale.t('pillars.notConfigured') : t('empty.period');
  var link = notConfigured ? `<a href="/configuracao?aba=contas">${esc(Locale.t('plano:pillar.configure'))}</a>` : '';
  keepViewState(card, () => {
    card.innerHTML = chartCardEmpty({ ...RPT.taxaPoupanca, title: RPT.taxaPoupanca.shortTitle,
      tooltip: Model.savingsCardTip({ months: meses }), msg }) + link;
  });
}

// A meta é POR MÊS, não uma constante da janela: ela é o alvo de aporte
// daquele mês (maior entre o piso e o agendado) sobre a receita-base dele.
// Uma linha reta tirada do primeiro mês afirmaria sobre os outros onze uma meta que não era a deles.
function renderTaxaPoupanca(meses) {
  const card = relTaxaPoupanca;
  if (!card) return;
  if (!srCanvas) {
    relTaxaPoupanca.innerHTML = '';
    return;
  }
  Charts.destroyChart(_chartSr);
  _chartSr = null;
  var notConfigured = meses?.some((/** @type {{investSpent: number|null, reservaSpent: number|null}} */ m) => m.investSpent === null && m.reservaSpent === null)
    && !meses.some((/** @type {{savingsRateValue: number|null}} */ m) => Number.isFinite(m.savingsRateValue));
  if (!meses?.length || notConfigured) {
    _renderSavingsEmpty(card, meses, notConfigured);
    return;
  }
  var c       = Charts.chartColors();
  var targets = meses.map(function (m) { return m.savingsRateTargetValue; });
  var values  = meses.map(function (m) { return m.savingsRateValue; });
  var maxPct  = Math.max(
    ...targets.filter(function (v) { return v !== null; }),
    ...values.filter(function (v) { return v !== null; }), 0,
  );
  var labels  = _labelsOf(meses);
  var amber   = Charts.cssVar('--amber-l') || '#fbbf24';
  var bg      = values.map(function (v, i) {
    if (v === null) return 'transparent';
    var target = targets[i];
    return v >= target ? Charts.alpha(c.green, 0.7)
      : v >= target / 2 ? Charts.alpha(amber, 0.7)
        : Charts.alpha(c.red, 0.7);
  });
  var lastTarget = targets[targets.length - 1];
  var lastTargetTxt = lastTarget == null ? '' : t('chart.rateLastMonth', { target: lastTarget });

  relTaxaPoupanca.innerHTML = chartCard({
    ...RPT.taxaPoupanca,
    tooltip: Model.savingsCardTip({ months: meses }),
    info: t('chart.rateInfo', { lastMonth: lastTargetTxt }),
    ariaLabel: t('chart.rateAria'),
    summary: meses.map(function (m, i) {
      if (m.savingsRateValue == null) return { label: labels[i], value: null };
      return { label: labels[i], value: targets[i] == null
        ? m.savingsRateValue + '%'
        : t('chart.targetSummary', { value: m.savingsRateValue, target: targets[i] }) };
    }),
    legend: [{ label: t('chart.targetLegend'), dash: true }],
  });

  var canvas = document.getElementById('sr-canvas');
  if (!canvas) return;
  srCanvas = canvas;

  _chartSr = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [
        { label: t('chart.rate'), data: values, backgroundColor: bg, borderRadius: 3, barPercentage: 0.6, order: 0 },
        // `stepped` porque a meta é um patamar por mês, não uma reta interpolada
        // entre dois meses: a diagonal sugeriria valores intermediários que
        // nenhum mês teve.
        { type: 'line', label: t('chart.targetLine'), data: targets, borderColor: c.muted, borderDash: [6, 4], borderWidth: 1, pointRadius: 0, fill: false, order: 1, stepped: 'middle' },
      ],
    },
    options: Charts.defaultOptions({
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              if (ctx.datasetIndex === 1) return t('chart.targetTooltip', { value: ctx.raw });
              if (ctx.raw === null) return t('chart.noData');
              return ctx.raw + '%';
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont() },
        },
        y: {
          suggestedMin: 0,
          suggestedMax: Math.max(100, maxPct + 10),
          grid: { color: c.border },
          ticks: {
            color: c.muted,
            font: Charts.chartFont(),
            callback: function (v) { return v + '%'; },
          },
        },
      },
    }),
  });
}

function renderOrcadoRealizado(meses) {
  if (!relOrcadoRealizado) return;
  if (!meses || meses.length === 0) {
    relOrcadoRealizado.innerHTML = chartCardEmpty({ ...RPT.orcadoRealizado, tooltip: Model.budgetCardTip({ months: meses }), msg: t('empty.period') });
    return;
  }
  const rows = meses.map(m => {
    // Mês anterior ao orçamento não é "orçou e gastou zero": as três células
    // viram travessão, como na grade ao lado.
    if (m.budgetComparison === null) {
      return `<div class="dtable-row">
      <span class="cell-mut">${esc(_monthLabelOf(m))}</span>
      <span class="num prv">—</span>
      <span class="num prv">—</span>
      <span class="num prv">—</span>
    </div>`;
    }
    const { budgeted: bgt, spent, delta } = m.budgetComparison;
    if (bgt === null || delta === null) {
      return `<div class="dtable-row">
      <span class="cell-mut">${esc(_monthLabelOf(m))}</span>
      <span class="num prv">—</span>
      <span class="num prv" data-tooltip="${esc(fmtBRL(spent))}">${gradeVal(spent)}</span>
      <span class="num prv">—</span>
    </div>`;
    }
    // Δ contra o orçado: magnitude sem "+"/"−" (convenção da tela), cor pelo
    // significado (acima vermelho, abaixo verde) e o sentido em palavra no
    // tooltip e no rótulo acessível. A célula é focável: o leitor de tela ouve
    // o valor completo com "acima/abaixo do orçado".
    const dv = context.fmt.signedValue('delta', delta);
    const dTip = dv.dir === 'even' ? fmtBRL(0) : fmtBRL(Math.abs(delta)) + ' ' + t(dv.dir === 'over' ? 'chart.deltaOver' : 'chart.deltaUnder');
    return `<div class="dtable-row">
      <span class="cell-mut">${esc(_monthLabelOf(m))}</span>
      <span class="num prv" data-tooltip="${esc(fmtBRL(bgt))}">${gradeVal(bgt)}</span>
      <span class="num prv" data-tooltip="${esc(fmtBRL(spent))}">${gradeVal(spent)}</span>
      <span class="num prv${dv.cls ? ' ' + dv.cls : ''}" tabindex="0" aria-label="${esc(dTip)}" data-tooltip="${esc(dTip)}">${gradeVal(delta)}</span>
    </div>`;
  }).join('');
  relOrcadoRealizado.innerHTML = chartCard({
    ...RPT.orcadoRealizado,
    tooltip: Model.budgetCardTip({ months: meses }),
    // Três colunas de dinheiro, não quatro: `Recebido` é receita, outro assunto
    // dentro de um card cujo Δ é realizado − orçado. Sem ela as três que restam
    // cabem em 313px (área útil a 390px) com o Δ em coluna própria.
    //
    // Sem coluna descritiva, o rótulo `Mês` é a PRIMARY (`minmax(52px,1fr)`) —
    // a sobra do desktop vira respiro depois de "Mar/26", a mesma posição de
    // sobra das outras tabelas. As três de dinheiro são o papel MONEY:
    // `minmax(piso, var(--dt-money))`, iguais entre si e ramficando pelo token
    // no desktop. O `.rpt-budget-table` mantém o `column-gap: 2px` (4 colunas
    // densas a 390px). Piso 78px a 390 (3×78 + 52 + 6 de gap = 292 < 313);
    // 84px a 1024 (a mesma media query que parte `.rel-charts-grid` e encolhe o
    // card para ~331px — 3×84 + 52 + 6 = 310, cabe).
    //
    // Reais inteiros, com o "R$" no cabeçalho e os centavos no tooltip — o
    // formato da grade mês a mês. Com centavos, um Δ de cinco dígitos passa dos
    // 85px que a coluna tem a 390px na Plus Jakarta Sans e vaza sobre a borda.
    body: '<div class="dtable rpt-budget-table" style="--cols:minmax(52px,1fr) repeat(3, minmax(78px,var(--dt-money))); '
      + '--cols-lg:minmax(52px,1fr) repeat(3, minmax(84px,var(--dt-money)))">'
      + '<div class="dtable-hd"><span>' + tx('chart.budgetMonth') + '</span>'
      + '<span class="num">' + tx('chart.budgeted') + '</span><span class="num">' + tx('chart.realized') + '</span>'
      + '<span class="num">' + tx('chart.delta') + '</span></div>'
      + rows + '</div>'
      + '<p class="dtable-note text-note">' + tx('chart.deltaLegend') + '</p>',
  });
}

// Housel, "wealth is what you don't see": o estilo de vida sobe devagar e cada
// aumento vira o novo piso. A reta de mínimos quadrados sobre os Fixos é
// a catraca. `null` quando não há 6 meses de dado.
function _trendLegendRow(tendencia) {
  if (!tendencia) return null;
  var onFixed = !!tendencia.fixed;
  var trend = tendencia.fixed || tendencia.operational;
  if (!trend || trend.pctVsFirst == null) return null;
  var pct = Math.round(trend.pctVsFirst * 100);
  return {
    label: onFixed ? t('chart.trendFixed') : t('chart.trendSpend'),
    value: t('chart.trendValue', { sign: pct >= 0 ? '+' : '−', value: Math.abs(pct), months: tendencia.monthsUsed }),
    tooltip: Model.trendTip({ tendencia: tendencia }),
  };
}

function renderRigidez(meses, fixedRatioMax, tendencia, warnMarginPp) {
  if (!rigCanvas) {
    relRigidez.innerHTML = '';
    return;
  }
  Charts.destroyChart(_chartRig);
  _chartRig = null;
  if (!meses || meses.length === 0) {
    relRigidez.innerHTML = chartCardEmpty({ ...RPT.rigidez, title: RPT.rigidez.shortTitle, tooltip: Model.rigidityCardTip({ months: meses, fixedRatioMax: fixedRatioMax }), msg: t('empty.period') });
    return;
  }
  // Sem literal de teto: o `?? 0.70` que existia aqui era a oitava cópia do
  // mesmo default, e a página não é lugar de decidir política. O servidor
  // sempre manda o valor (`_buildHistoricoData`); se um dia não mandar, o
  // card diz que não há teto em vez de inventar um.
  var ratio    = fixedRatioMax ?? meses[0]?.fixedRatioMax ?? null;
  if (ratio == null) {
    relRigidez.innerHTML = chartCardEmpty({ ...RPT.rigidez, title: RPT.rigidez.shortTitle,
      tooltip: Model.rigidityCardTip({ months: meses, fixedRatioMax: fixedRatioMax }),
      msg: t('chart.rigidityNoTarget') });
    return;
  }
  var target   = Math.round(ratio * 100);
  var warn     = target + warnMarginPp;
  var c        = Charts.chartColors();
  var labels   = _labelsOf(meses);
  var values   = meses.map(function (m) { return m.fixedRatioPct ?? null; });
  var amber    = Charts.cssVar('--amber-l') || '#fbbf24';
  var highest  = Math.max(target, ...values.filter(function (v) { return v !== null; }));
  var bg       = values.map(function (v) { return v === null ? 'transparent' : (v > warn ? Charts.alpha(c.red, 0.7) : v > target ? Charts.alpha(amber, 0.7) : Charts.alpha(c.green, 0.7)); });
  var refData  = Array.from({ length: values.length }, function () { return target; });
  var trendRow = _trendLegendRow(tendencia);

  relRigidez.innerHTML = chartCard({
    ...RPT.rigidez,
    tooltip: Model.rigidityCardTip({ months: meses, fixedRatioMax: ratio }),
    info: t('chart.rigidityInfo', { target: target }),
    ariaLabel: t('chart.rigidityAria', { target: target }),
    summary: meses.map(function (m, i) { return { label: labels[i], value: m.fixedRatioPct == null ? null : m.fixedRatioPct + '%' }; })
      .concat(trendRow ? [{ label: trendRow.label, value: trendRow.value }] : []),
    // A tendência é um número calculado, sem série no gráfico: fica fora da legenda.
    after: trendRow ? '<p class="rpt-note" tabindex="0" data-tooltip="' + esc(trendRow.tooltip) + '">'
      + esc(trendRow.label + ': ' + trendRow.value) + '</p>' : undefined,
    legend: [{ label: t('chart.rigidityLegend', { target: target }), dash: true }],
  });

  var canvas = document.getElementById('rig-canvas');
  if (!canvas) return;
  rigCanvas = canvas;

  _chartRig = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [
        { label: t('chart.rigidity'), data: values, backgroundColor: bg, borderRadius: 3, barPercentage: 0.7, order: 0 },
        { type: 'line', label: t('chart.rigidityTarget', { target: target }), data: refData, borderColor: c.muted, borderDash: [6, 4], borderWidth: 1, pointRadius: 0, fill: false, order: 1 },
      ],
    },
    options: Charts.defaultOptions({
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              if (ctx.datasetIndex === 1) return t('chart.rigidityTooltip', { target: target });
              if (ctx.raw === null) return t('chart.noData');
              return ctx.raw + '%';
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont() },
        },
        y: {
          min: 0,
          suggestedMax: Math.max(100, highest + 10),
          grid: { color: c.border },
          ticks: { color: c.muted, font: Charts.chartFont(), callback: function (v) { return v + '%'; } },
        },
      },
    }),
  });
}

// Card "Receita: recorrente × variável" — separa salário (RECURRING_INCOME_
// CATEGORIES) de receita irregular (13º/bônus/reembolsos/depósitos avulsos) por
// mês fechado. A linha tracejada marca a média do salário recorrente na janela —
// mostra quanto do mês é "dado" (recorrente) vs "sorte" (variável), evitando o
// erro de planejar sobre uma receita média inflada por entradas irregulares.
function renderReceitaMix(meses) {
  if (!rmCanvas) {
    if (relReceitaMix) relReceitaMix.innerHTML = '';
    return;
  }
  Charts.destroyChart(_chartRm);
  _chartRm = null;
  if (!meses || meses.length === 0) {
    relReceitaMix.innerHTML = chartCardEmpty({ ...RPT.receitaMix, tooltip: Model.incomeMixTip({ months: meses }), msg: t('empty.period') });
    return;
  }
  var c         = Charts.chartColors();
  var incomeVar   = Charts.cssVar('--income-variable') || '#6c84a8';
  var surface   = Charts.cssVar('--surface2') || '#161d2e';
  var labels    = _labelsOf(meses);
  var recorrente = meses.map(function (m) { return m.incomeRecurringReais; });
  var variavel   = meses.map(function (m) { return m.incomeVariableReais; });
  var baseData   = meses.map(function (m) { return m.recurringAverageReais; });

  relReceitaMix.innerHTML = chartCard({
    ...RPT.receitaMix,
    tooltip: Model.incomeMixTip({ months: meses }),
    summary: meses.map(function (m, i) {
      if (!m.hasReportData) return { label: labels[i], value: null };
      return {
        label: labels[i],
        value: t('chart.recurringSummary', { recurring: fmtBRL(Math.round(recorrente[i] * 100)), variable: fmtBRL(Math.round(variavel[i] * 100)) }),
      };
    }),
    legend: [
      { label: t('chart.recurring'), color: c.green },
      { label: t('chart.variable'), color: incomeVar },
      { label: t('chart.recurringLegend'), dash: true },
    ],
  });

  var canvas = document.getElementById('rm-canvas');
  if (!canvas) return;
  rmCanvas = canvas;

  _chartRm = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [
        { label: t('chart.recurring'), data: recorrente, backgroundColor: Charts.alpha(c.green, 0.8),
          borderColor: surface, borderWidth: 2, barPercentage: 0.6, stack: 'receita' },
        { label: t('chart.variable'), data: variavel, backgroundColor: Charts.alpha(incomeVar, 0.8),
          borderColor: surface, borderWidth: 2, barPercentage: 0.6, stack: 'receita',
          borderRadius: { topLeft: 3, topRight: 3 } },
        { type: 'line', label: t('chart.recurringAverage'), data: baseData, borderColor: c.muted,
          borderDash: [6, 4], borderWidth: 1, pointRadius: 0, fill: false, order: -1 },
      ],
    },
    options: Charts.defaultOptions({
      layout: { padding: { top: 14 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              var prefixo = ctx.dataset.type === 'line' ? t('chart.recurringAverage') : ctx.dataset.label;
              return prefixo + ': ' + Charts.money(ctx.raw);
            },
            footer: function (items) {
              var total = items.filter(function (it) { return it.dataset.type !== 'line'; })
                .reduce(function (s, it) { return s + it.raw; }, 0);
              return t('chart.total', { amount: Charts.money(total) });
            },
          },
        },
      },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont() },
        },
        y: {
          stacked: true,
          grid: { color: c.border },
          ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick() },
        },
      },
    }),
  });
}

// Card "Transferências" — o fluxo LÍQUIDO do grupo de transferência por mês
// fechado. Leitura de reconciliação do caixa:
//   ΔCaixa = (Receita − Despesa) + líquido das Transferências
// (identidade verificada em fixture sintético, centavo a centavo). Positivo = entrou no caixa
// (empréstimo, resgate); negativo = saiu (aporte, amortização). Uma série só e
// cor neutra: agrupar por categoria numa escala compartilhada deixava
// Investimentos/Reserva microscópicos, porque Empréstimos oscila dezenas de milhares. A
// composição por categoria vive no detalhe em texto (ver _xfersDetailBody).
//
// As cores por categoria continuam existindo só para o pontinho do detalhe:
// as categorias-padrão têm token fixo (Investimentos/Reserva reaproveitam
// --seg-inv/--seg-res do card Aportes) e qualquer categoria nova recebe cor via
// hash estável do nome — sempre a mesma cor para a mesma categoria.
/** @typedef {{name:string, value:number, credit:number, debit:number, bothWays:boolean}} XferMovement */

/** Corpo do detalhe "Ver composição por mês": uma linha por mês com movimento,
 * categoria + líquido assinado. Onde a barra do gráfico é uma só, aqui o valor
 * pequeno continua legível. Categoria com os dois sentidos ganha uma linha
 * secundária com as duas partes — só o líquido escondia o empréstimo recebido
 * quando outro foi quitado no mesmo mês. Meses sem movimento viram uma nota única.
 * @param {{months:Array<{label:string,movements:XferMovement[]}>,emptyLabels:string[]}} view
 * @param {Object<string,string>} catColor
 * @returns {{body: string, hasRows: boolean}} */
function _xfersDetailBody(view, catColor) {
  var rows = [];
  view.months.forEach(function (m) {
    if (!m.movements.length) return;
    rows.push('<div class="transf-detail-row">'
      + '<span class="transf-detail-month">' + esc(m.label) + '</span>'
      + '<span class="transf-detail-cats">'
      + m.movements.map(function (movement) {
          var name = movement.name;
          var value = movement.value;
          return '<span class="transf-detail-cat">'
            + '<i class="transf-detail-dot" style="background:' + esc(catColor[name]) + '"></i>'
            + '<span class="transf-detail-name">' + esc(name) + '</span>'
            + '<b class="prv">'
            + context.fmt.signedValue('flow', value, { transfer: true }).text + '</b>'
            + (movement.bothWays
              ? '<span class="transf-detail-parts">'
                + '<span class="prv">' + fmtSigned(movement.credit, { plus: true }) + '</span> · '
                + '<span class="prv">' + fmtSigned(-movement.debit) + '</span></span>'
              : '')
            + '</span>';
        }).join('')
      + '</span></div>');
  });
  var nota = view.emptyLabels.length
    ? '<p class="transf-detail-note">' + esc(t('chart.semester', { months: view.emptyLabels.join(', ') })) + '</p>'
    : '';
  return {
    body: '<div class="transf-detail">' + rows.join('') + nota + '</div>',
    hasRows: rows.length > 0,
  };
}

// ─── COBERTURA E APORTES ─────────────────────────────────────────────────────
// Três números sobre a janela fechada, ao lado da Taxa de aporte. Valor em
// nível 2 da escala (`--type-value-kpi`); a definição fica no tooltip do número,
// porque "1,15×" e "R$ 2.000" sozinhos não dizem a base nem a janela.
/** Leitura em palavras da razão salário ÷ despesa; `null` indisponível não explica nada. */
function _coverageReading(ratio) {
  if (ratio == null) return null;
  if (ratio >= 1) return t('indicators.salary.covers');
  return t('indicators.salary.coversPart', { percent: Math.min(99, Math.round(ratio * 100)) });
}

function _indicatorHtml(label, valueText, tooltip, extraClass, note) {
  return '<div class="rel-stat">'
    + '<span class="rel-stat-lbl">' + esc(label) + '</span>'
    + '<b class="rel-stat-val' + (extraClass ? ' ' + extraClass : '') + '" tabindex="0"'
    + ' data-tooltip="' + esc(tooltip) + '">' + esc(valueText) + '</b>'
    + (note ? '<span class="rel-stat-lbl">' + esc(note) + '</span>' : '') + '</div>';
}

function renderIndicadores(meses) {
  if (!relIndicadores) return;
  var view = Model.buildContributionIndicators(meses);
  if (!(meses || []).length) {
    relIndicadores.innerHTML = chartCardEmpty({ ...RPT.indicadores, msg: t('indicators.empty') });
    return;
  }
  var money = function (cents) { return cents == null ? '—' : fmtSigned(cents); };
  var signClass = function (cents) { return cents < 0 ? 'prv val-neg' : 'prv'; };
  relIndicadores.innerHTML = chartCard({
    ...RPT.indicadores,
    body: '<div class="rel-stats">'
      + _indicatorHtml(t('indicators.salary.label'), Model.formatRatio(view.salaryRatio),
        Model.salaryCoverageTip(view), '', _coverageReading(view.salaryRatio))
      + _indicatorHtml(t('indicators.avg.label'), money(view.averageContribution),
        Model.averageContributionTip(view), signClass(view.averageContribution))
      + _indicatorHtml(t('indicators.year.label'), money(view.yearContribution),
        Model.yearContributionTip(view), signClass(view.yearContribution))
      + '</div>',
  });
  prepareTooltipTargets(relIndicadores);
}

function renderXfers(xfers, unavailable) {
  if (!xfCanvas) {
    if (relXfers) relXfers.innerHTML = '';
    return;
  }
  Charts.destroyChart(_chartXf);
  _chartXf = null;
  if (!xfers || xfers.length === 0) {
    relXfers.innerHTML = chartCardEmpty({ ...RPT.xfers, tooltip: Model.transfersCardTip({ xfers: xfers }), msg: unavailable ? t('empty.unavailable') : t('empty.period'), state: unavailable ? 'unavailable' : undefined });
    return;
  }
  var view     = Model.buildTransferView(xfers);
  var c        = Charts.chartColors();
  var zeroCol  = Charts.cssVar('--border3') || c.muted;
  var labels   = _labelsOf(view.months);
  var values   = view.months.map(function (m) { return m.net / 100; });
  if (view.categories.length === 0) {
    relXfers.innerHTML = chartCardEmpty({ ...RPT.xfers, tooltip: Model.transfersCardTip({ xfers: xfers }), msg: t('empty.period') });
    return;
  }
  var catColor = {};
  view.categories.forEach(function (category) {
    catColor[category.name] = Charts.cssVar(category.colorToken);
  });
  var detalhe = _xfersDetailBody(view, catColor);

  relXfers.innerHTML = chartCard({
    ...RPT.xfers,
    tooltip: Model.transfersCardTip({ xfers: xfers }),
    summary: view.months.map(function (m, i) {
      return {
        label: labels[i],
        value: t('chart.xfersSummary', {
          net: fmtSigned(m.net, { plus: true }),
          detail: m.movements.length ? t('chart.xfersDetail', { movements: m.movements.map(function (movement) {
              return movement.name + ' ' + fmtSigned(movement.value, { plus: true })
                + (movement.bothWays
                  ? t('chart.xfersBothWays', {
                      credit: fmtSigned(movement.credit, { plus: true }),
                      debit: fmtSigned(-movement.debit),
                    })
                  : '');
            }).join(', ') }) : '',
        }),
      };
    }),
    after: detalhe.hasRows
      ? listMoreHtml({ open: t('chart.composition'), close: t('chart.hide'), dobra: 'relatorios.composicao', body: detalhe.body })
      : '',
  });

  var canvas = document.getElementById('xf-canvas');
  if (!canvas) return;
  xfCanvas = canvas;

  _chartXf = new window.Chart(canvas, {
    type: 'bar',
    plugins: [Charts.yearBoundaryPlugin(_yearsOf(xfers))],
    data: {
      labels: labels,
      datasets: [{
        label: t('cards.xfers.title'),
        data: values,
        backgroundColor: Charts.alpha(c.blue, 0.85),
        borderRadius: 4,
        categoryPercentage: 0.7,
        barPercentage: 0.85,
      }],
    },
    options: Charts.defaultOptions({
      layout: { padding: { top: 14 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              return Charts.money(/** @type {number} */ (ctx.raw), { plus: true });
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 },
        },
        y: {
          grid: {
            color: function (g) { return g.tick.value === 0 ? zeroCol : c.border; },
            lineWidth: function (g) { return g.tick.value === 0 ? 1.5 : 1; },
          },
          ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick() },
        },
      },
    }),
  });
}

// ─── CONCENTRAÇÃO DE GASTOS (Histórico) ─────────────────────────────────────
// Cauda longa: quantas transações somam metade do gasto operacional dos últimos
// 12 meses. Card de leitura (markup, sem canvas), como a grade.

/** Linha do expansor das maiores transações: Data · Descrição · Valor. Mesma
 * trinca (e mesmos formatadores compartilhados) das listas de transação do app;
 * a descrição pode quebrar, o valor nunca.
 * @param {{date: string, description: string, amount: number}} t
 * @returns {string} */
function concTxnRow(t) {
  return '<div class="conc-tx">'
    + '<span class="conc-tx-date">' + esc(fmtDayMonth(t.date)) + '</span>'
    + '<span class="conc-tx-desc">' + esc(t.description || '—') + '</span>'
    + (function () {
      var v = context.fmt.signedValue('flow', t.amount);
      return '<span class="conc-tx-val prv ' + v.cls + '">' + v.text + '</span>';
    }())
    + '</div>';
}

/** @param {{windowMonths:number,totalTxns:number,n50:number,n50Share:number,top10Share:number,largest?:Array<{date:string,description:string,amount:number}>}|null} conc */
function renderConcentracao(conc, unavailable) {
  if (!relConcentracao) return;
  if (!conc) {
    relConcentracao.innerHTML = chartCardEmpty({
      ...RPT.concentracao,
      tooltip: Model.concentrationTip({ conc: conc }),
      msg: unavailable ? t('empty.unavailable') : t('empty.short'),
      state: unavailable ? 'unavailable' : undefined,
    });
    return;
  }
  var top10  = Math.round(conc.top10Share * 100);
  var n50Pct = Math.round(conc.n50Share * 100);
  // Payload antigo (sem `largest`) não ganha expansor — nada de erro, o texto
  // agregado sozinho já conta a leitura de forma.
  var largest = conc.largest || [];
  var more = largest.length
    ? listMoreHtml({
        open: t('chart.largest'),
        close: t('chart.hide'),
        dobra: 'relatorios.maiores-lancamentos',
        body: '<div class="conc-txs">' + largest.map(concTxnRow).join('') + '</div>',
      })
    : '';
  // Card de leitura: o texto do corpo já é o conteúdo acessível (não é canvas —
  // não há dado preso em pixels que exija resumo sr-only à parte).
  relConcentracao.innerHTML = chartCard({
    ...RPT.concentracao,
    tooltip: Model.concentrationTip({ conc: conc }),
    body: '<div class="conc-read">'
      + '<p class="conc-lead text-note">' + t('chart.concentrationLead', {
        count: '<b>' + t('chart.largestCount') + '</b>', share: '<b>' + top10 + '%</b>', months: conc.windowMonths,
      }) + '</p>'
      + '<p class="conc-sub text-note">' + t('chart.concentrationSub', {
        count: '<b>' + conc.n50 + '</b>', percent: n50Pct, total: conc.totalTxns,
      }) + '</p>'
      + more
      + '</div>',
  });
}

// ─── GRADE: realizado mês a mês (Histórico) ──────────────────────────────────
// Mesma forma da grade da Projeção, olhando para trás: realizado em vez de
// projetado, saldo MEDIDO em vez de derivado.

var GRADE_BUCKETS = {
  fixos:  pillarLabel('fixos'),
  guilt:  pillarLabel('guilt'),
  inv:    pillarLabel('inv'),
  res:    pillarLabel('res'),
  outros: t('chart.other'),
};
// Aportes líquidos (Reserva + Investimentos) e Outros nascem fechados: são
// poucas linhas de valor estável, ou despesa não classificada — nenhum dos dois
// é o que se olha primeiro. Fixos e Gasto livre abrem, que é onde a decisão
// mora. Mesma regra de _bucketsAbertosInicial na Projeção.
var GRADE_ABERTOS = { fixos: true, guilt: true, transferencias: true };

/**
 * Últimas linhas da grade no Envelope: a capacidade do mês, aberta em alocado e
 * saldo trazido, e o saldo final dos envelopes. No Tracking não há linha de
 * modo — o saldo após aportes orçado mora no tooltip da linha.
 * @param {any[]} months
 * @returns {any[]}
 */
function _gradeEnvelopeRows(months) {
  return [
    { type: 'group', key: 'capacidade', level: 'bucket', label: t('grade.capacity'),
      tooltip: Model.gradeCapacityTip(), noSum: true,
      cells: months.map(function (m) { return m.fundingCapacity; }), cellCls: 'val-pos',
      rowCls: 'grade-row grade-row--bold grade-row--funded',
      children: [
        { type: 'row', label: t('grade.allocated'),
          tooltip: Model.gradeAllocatedTip(),
          cells: months.map(function (m) { return m.fundingAllocated; }),
          rowCls: 'grade-row grade-sub', labelCls: 'grade-g-lbl', cellCls: 'grade-g-td' },
        { type: 'row', label: t('grade.carryIn'),
          tooltip: Model.gradeCarryInTip(), noSum: true,
          cells: months.map(function (m) { return m.fundingCarryIn; }), kind: 'balance',
          rowCls: 'grade-row grade-sub', labelCls: 'grade-g-lbl', cellCls: 'grade-g-td' },
      ] },
    { type: 'row', label: t('grade.finalBalance'),
      tooltip: Model.gradeFinalBalanceTip(), noSum: true,
      cells: months.map(function (m) { return m.fundingBalance; }), kind: 'balance',
      rowCls: 'grade-row grade-row--bold' },
  ];
}

/** Nome de uma linha da grade: as montadas pelo servidor vêm com `labelKey`; as
 * do orçamento mostram o próprio nome. @param {any} line @param {string} name */
function _gradeLabel(line, name) {
  return line.labelKey ? t('grade.payroll.' + line.labelKey) : name;
}

/** Linha que abre uma linha do holerite em rubricas.
 * @param {any} c @returns {any} */
function _gradeRubricRow(c) {
  return { type: 'row', label: _gradeLabel(c, c.cat), cells: c.values, avg: c.avg,
           payslip: c.origin === 'payroll',
           rowCls: 'grade-row grade-sub grade-sub-cat grade-cat-row', labelCls: 'grade-c-lbl' };
}

/** @typedef {{values: Array<number|null>, cats?: GradeCategoryDetail[]}} GradeCategoryDetail */
/** @param {GradeCategoryDetail} c */
function _gradeCategoryVisible(c) {
  return gradeHasValue(c.values) || (c.cats || []).some(_gradeCategoryVisible);
}

/** Categoria dentro de um grupo: linha simples, ou grupo próprio quando abre em rubricas.
 * @param {any} c @param {string} key chave do grupo que a contém @returns {any} */
function _gradeCatRow(c, key) {
  var children = (c.cats || []).filter(_gradeCategoryVisible).map(_gradeRubricRow);
  if (!children.length) return _gradeRubricRow(c);
  return { type: 'group', key: key + '::' + c.labelKey, level: 'group',
    label: _gradeLabel(c, c.cat), cells: c.values, avg: c.avg, payslip: c.origin === 'payroll',
    rowCls: 'grade-row grade-sub grade-cat-row', cellCls: 'grade-g-td',
    children: children };
}

/**
 * @typedef {{type: 'row', label: string, cells: Array<number|null>, avg?: number,
 *   payslip: boolean, rowCls: string, labelCls: string}} GradeRubricRow
 * @typedef {{type: 'group', key: string, legacyKey?: string, level: 'group', label: string,
 *   cells: Array<number|null>, avg?: number, payslip: boolean, rowCls: string,
 *   cellCls: string, children: GradeRubricRow[]}} GradeCategoryGroupRow
 * @typedef {{type: 'group', key: string, legacyKey: string|null, level: 'group', label: string,
 *   tooltip: string|null, cells: Array<number|null>, cellCls: string, payslip: boolean,
 *   children: Array<GradeRubricRow|GradeCategoryGroupRow>}} GradeExpenseRow
 */

/** @param {string} bucket @param {import('../actual/grade-historica').GradeGroup[]} groups
 * @returns {GradeExpenseRow[]} */
function _gradeExpenseRows(bucket, groups) {
  var byName = groups.map(function (g) {
    return bucket + (g.origin === 'payroll' ? '::payroll::' : '::') + g.grp;
  });
  return groups.map(function (g, i) {
    var unique = groups.every(function (other, j) {
      // ap-lint-disable-next-line por-nome -- detectar homônimos antes de reaproveitar a chave de dobra antiga salva por nome
      return j === i || (other.grp !== g.grp && byName[j] !== byName[i]);
    });
    var legacyKey = unique ? byName[i] : null;
    var key = g.key || !unique ? 'grupo::' + bucket + '::' + (g.key || 'legacy:' + i) : /** @type {string} */ (legacyKey);
    var payroll = g.origin === 'payroll';
    return /** @type {GradeExpenseRow} */ ({
      type: 'group', key: key, legacyKey: legacyKey, level: 'group',
      label: _gradeLabel(g, g.grp), tooltip: payroll ? Model.gradeDeductionsTip() : null,
      cells: g.values, cellCls: 'grade-g-td', payslip: payroll,
      children: g.cats.filter(_gradeCategoryVisible).map(function (c) {
        /** @type {GradeRubricRow|GradeCategoryGroupRow} */
        var row = _gradeCatRow(c, key);
        if (legacyKey && row.type === 'group') row.legacyKey = legacyKey + '::' + c.labelKey;
        return row;
      }),
    });
  }).filter(function (group) { return group.children.length; });
}

/** Fonte de receita: linha simples, ou grupo quando o holerite diz de que rubricas é feita.
 * @param {any} s @returns {any} */
function _gradeIncomeRow(s) {
  var payslip = s.origin === 'payroll';
  var row = { type: 'row', label: _gradeLabel(s, s.cat), cells: s.values,
              tooltip: payslip ? Model.gradeIncomeSourceTip(s.labelKey) : null, payslip: payslip,
              rowCls: 'grade-row grade-sub', labelCls: 'grade-g-lbl', cellCls: 'grade-g-td' };
  var children = (s.cats || []).filter(_gradeCategoryVisible).map(_gradeRubricRow);
  if (!children.length) return row;
  return Object.assign(row, { type: 'group', key: 'receita::payroll::' + s.labelKey,
    level: 'group', children: children });
}

/**
 * Reserva ou Investimentos, filho de Aportes líquidos, com as categorias logo
 * abaixo (sem o nível de grupo: são poucas, e a grade tem só dois níveis de
 * colapso). Pilar sem categoria é linha simples — chevron que abre nada é
 * promessa falsa.
 * @param {any} b       bucket `res`/`inv` de buildHistoricalGrade
 * @param {any[]} months
 * @param {Array<number|null>} saldoReserva  saldo da Reserva no fechamento, por mês
 * @returns {any}
 */
function _gradeAporteRow(b, months, saldoReserva) {
  // Sem aporte lançado não há grupos: o descontado no holerite abre direto nas rubricas.
  var cats = (b.groups || []).reduce(function (acc, g) { return acc.concat(g.cats); },
    b.cats || []);
  var visibleCats = cats.filter(_gradeCategoryVisible);
  if (!visibleCats.length && (cats.length || !gradeHasValue(b.values))) return null;
  var row = {
    key: b.key, label: GRADE_BUCKETS[b.key], cells: b.values, kind: 'signed',
    rowCls: 'grade-row grade-sub grade-pillar grade-pillar--' + b.key,
    cellCls: 'grade-g-td', payslip: b.origin === 'payroll',
    cellTips: b.values.map(function (v, i) {
      return gradeShareTip(b.key, v, months[i], {
        reserve: b.key === 'res', reservaSaldo: b.key === 'res' ? saldoReserva[i] : null,
      });
    }),
  };
  if (!visibleCats.length) return Object.assign(row, { type: 'row', labelCls: 'grade-g-lbl' });
  return Object.assign(row, {
    type: 'group', level: 'group',
    children: visibleCats.map(function (c) { return _gradeCatRow(c, b.key); }),
  });
}

/** Outras transferências: linha simples, ou aberta quando o mês tem consignado.
 * @param {any} grade @returns {any} */
function _gradeTransfersRow(grade) {
  var row = { type: 'row', label: t('grade.otherTransfers'),
    tooltip: Model.gradeOtherTransfersTip((grade.transfers || []).some(function (p) {
      return p.noAverage;
    })),
    cells: grade.months.map(function (m) { return m.transferencias; }), kind: 'signed',
    rowCls: 'grade-row' };
  if (!grade.transfers) return row;
  return Object.assign(row, {
    type: 'group', key: 'transferencias', level: 'bucket',
    children: grade.transfers.map(function (part) {
      return { type: 'row', label: _gradeLabel(part, part.cat), cells: part.values,
               kind: 'signed', payslip: part.origin === 'payroll', noAverage: part.noAverage,
               rowCls: 'grade-row grade-sub', labelCls: 'grade-g-lbl' };
    }),
  });
}

/** Nota acima da grade, só quando alguma linha vem do holerite.
 * @param {any[]} rows @returns {string} */
function _gradePayslipNote(rows) {
  var temSelo = function (row) { return row.payslip || (row.children || []).some(temSelo); };
  if (!rows.some(temSelo)) return '';
  return '<p class="dtable-note text-note grade-payslip-note">' + payslipBadge() + ' '
    + tx('grade.payslipNote') + '</p>';
}

/**
 * @param {any} grade
 * @param {any[]} saldos           série de fetchCashBalanceHistory
 * @param {any[]} reservaSaldos    série de fetchReservaBalanceHistory
 */
function renderGrade(grade, saldos, reservaSaldos, unavailable) {
  if (!relGrade) return;
  if (!grade || !grade.months || !grade.months.length) {
    relGrade.innerHTML = emptyState(t('empty.months'));
    return;
  }
  // A grade usa as duas séries medidas. Quando uma delas falhou, as células em
  // "—" não são ausência de saldo: a nota abaixo da tabela diz que a leitura
  // está indisponível.
  var unavailableNotes = [];
  if (unavailable && unavailable.indexOf('saldos') !== -1) unavailableNotes.push(tx('empty.unavailableCash'));
  if (unavailable && unavailable.indexOf('reservaSaldos') !== -1) unavailableNotes.push(tx('empty.unavailableReserve'));
  var months = grade.months;
  var buckets = grade.buckets || [];
  var envelope = grade.budgetMode === 'envelope';
  var receita = months.map(function (m) { return m.receita; });

  function serie(lista) {
    // A série de saldo vem de OUTRA query (medida, não derivada) e pode faltar
    // um mês. Casa por `month`, nunca por índice: uma janela mais curta
    // deslocaria a coluna inteira em silêncio.
    var porMes = {};
    (lista || []).forEach(function (p) { porMes[p.month] = p.saldo; });
    return months.map(function (m) {
      return Object.prototype.hasOwnProperty.call(porMes, m.month) ? porMes[m.month] : null;
    });
  }

  var rows = [];

  var incomeChildren = (grade.incomeSources || []).filter(_gradeCategoryVisible).map(_gradeIncomeRow);
  if (incomeChildren.length) {
    // `containerCls`/`rowCls` NÃO são opcionais aqui: sem eles o bloco Receita
    // sai com o visual genérico de bucket (chevron de despesa, sem a cor de
    // receita) em vez do `grade-income` que a Projeção usa para o mesmo bloco.
    // Os dois campos foram acrescentados a `gradeTable` na Task 3, justamente
    // porque o contrato original não conseguia expressar este caso.
    rows.push({ type: 'group', key: 'receita', level: 'bucket', label: t('grade.income'),
                tooltip: Model.gradeIncomeTip(), cells: receita,
                cellCls: 'val-pos',
                containerCls: 'grade-income',
                rowCls: 'grade-row grade-row--bold grade-row--income',
                children: incomeChildren });
  } else {
    rows.push({ type: 'row', label: t('grade.income'), tooltip: Model.gradeIncomeTip(),
                cells: receita, cellCls: 'val-pos',
                rowCls: 'grade-row grade-row--bold grade-row--income' });
  }

  function bucketRow(key) {
    var b = buckets.find(function (x) { return x.key === key; });
    if (!b) return null;
    var children = _gradeExpenseRows(key, b.groups || []);
    if (!children.length) return null;
    return {
      type: 'group', key: key, level: 'bucket', label: GRADE_BUCKETS[key] || key,
      cells: b.values,
      cellTips: b.values.map(function (v, i) { return gradeShareTip(key, v, months[i]); }),
      children: children,
    };
  }

  function pushBuckets(keys) {
    keys.forEach(function (k) { var r = bucketRow(k); if (r) rows.push(r); });
  }

  rows.push({ type: 'section', label: t('grade.dailySection') });
  pushBuckets(['fixos', 'guilt', 'outros']);
  rows.push({ type: 'row', label: t('grade.totalExpenses'),
              tooltip: Model.gradeTotalExpensesTip(),
              cells: months.map(function (m) { return m.despesa; }), cellCls: 'val-neg',
              rowCls: 'grade-row grade-row--bold grade-row--subtotal' });

  var saldoReserva = serie(reservaSaldos);
  var aporteChildren = ['res', 'inv'].map(function (key) {
    return buckets.find(function (b) { return b.key === key; });
  }).filter(Boolean).map(function (b) { return _gradeAporteRow(b, months, saldoReserva); }).filter(Boolean);
  rows.push({ type: aporteChildren.length ? 'group' : 'row', key: 'aportes', level: 'bucket',
              label: t('grade.contributions'), tooltip: Model.gradeContributionsTip(),
              cells: months.map(function (m) { return m.aportes; }), kind: 'signed',
              rowCls: 'grade-row grade-row--bold grade-row--subtotal', children: aporteChildren });
  rows.push({ type: 'row', label: t('grade.notAllocated'),
              tooltip: Model.gradeNotAllocatedTip({ envelope: envelope }),
              cells: months.map(function (m) { return m.saldo; }), kind: 'signed',
              cellTips: envelope ? null : months.map(function (m) {
                return gradeFreeTip(m.saldo, m.saldoOrcado,
                  { label: t('grade.referenceBudgeted'), missing: t('grade.missingBudget') }, m.label);
              }),
              rowCls: 'grade-row grade-row--bold grade-row--total' });
  rows.push(_gradeTransfersRow(grade));
  rows.push({ type: 'row', label: t('grade.cashClosing'),
              tooltip: Model.gradeCashClosingTip(), noSum: true,
              cells: serie(saldos), kind: 'balance',
              rowCls: 'grade-row grade-row--bold' });
  if (envelope) rows.push.apply(rows, _gradeEnvelopeRows(months));

  // Parte da receita no período. Na Projeção é projeção; aqui é fato.
  var serieAlloc = { livre: months.map(function (m) { return m.saldo; }) };
  buckets.forEach(function (b) { serieAlloc[b.key] = b.values; });
  var allocSummary = gradeAllocHtml(receita, serieAlloc, { livreLabel: t('grade.notAllocated') });

  relGrade.innerHTML = '<div class="card grade-card">' +
    '<div class="grade-head"><div>' +
    '<p class="sec-label">' + tx('grade.title', { label: _rangeOf(months) }) + '</p>' +
    '<p class="dtable-note text-note">' + (envelope
      ? tx('grade.noteEnvelope')
      : tx('grade.noteTracking'))
    + infoIcon(RPT.grade.info) + '</p>'
    + _gradePayslipNote(rows)
    + unavailableNotes.map(function (msg) {
      return '<p class="dtable-note text-note">' + msg + '</p>';
    }).join('') + '</div>' +
    allocSummary + '</div>' +
    '<div class="tscroll" style="--stick:140px">' +
    gradeTable({
      columns: _labelsOf(months),
      labelHead: t('grade.labelHead'),
      labelVar: '--grade-lbl',
      rows: rows,
      // Acumulado e Média dos meses com dado da linha. A Projeção usa as
      // mesmas duas colunas, mas deixa o mês em curso fora pelo `from`.
      total: { label: t('grade.total') },
      avg: { label: t('grade.average') },
      // Só Fixos e Gasto livre nascem abertos. `receita` fica fora de propósito: o
      // total dela já é a linha principal, e as fontes são detalhe.
      dobra: { prefix: 'relatorios.grade', abertos: GRADE_ABERTOS },
    }) +
    '</div></div>';

  prepareTooltipTargets(relGrade);
}

function _setHistoricoState(state) {
  Charts.destroyChart(_chartSa);  _chartSa = null;
  Charts.destroyChart(_chartRd);  _chartRd = null;
  Charts.destroyChart(_chartNw);  _chartNw = null;
  Charts.destroyChart(_chartSr);  _chartSr = null;
  Charts.destroyChart(_chartRig); _chartRig = null;
  Charts.destroyChart(_chartRm);  _chartRm = null;
  Charts.destroyChart(_chartXf);  _chartXf = null;

  var message = state === 'loading'
    ? t('state.loading')
    : t('state.error');
  // A grade não é um chartCard — é uma tabela larga fora de .rel-charts-grid —,
  // então não entra na lista de oito abaixo.
  if (relGrade) {
    relGrade.innerHTML = emptyState(state === 'loading'
      ? t('state.loading')
      : t('state.error'));
  }
  // Os títulos saem do catálogo RPT — antes esta lista repetia os oito e
  // precisava ser editada junto de cada render.
  [
    [relSaldoAcumulado, RPT.saldoAcumulado],
    [relReceitaDespesa, RPT.receitaDespesa],
    [relPatrimonio, RPT.patrimonio],
    [relTaxaPoupanca, RPT.taxaPoupanca],
    [relOrcadoRealizado, RPT.orcadoRealizado],
    [relIndicadores, RPT.indicadores],
    [relRigidez, RPT.rigidez],
    [relReceitaMix, RPT.receitaMix],
    [relXfers, RPT.xfers],
    [relConcentracao, RPT.concentracao],
  ].forEach(function (section) {
    if (!section[0]) return;
    var def = section[1];
    section[0].innerHTML = chartCardEmpty({
      title: def.shortTitle || def.title, msg: message, state: state,
    });
  });
}

// A página é só o histórico de 12 meses fechados: um fetch só. Não passa pelo
// `_loader.load` porque, depois do primeiro render, uma falha ao trocar de mês
// NÃO derruba a página inteira — cada card mostra o próprio estado de erro
// (`_setHistoricoState`) e os cards já carregados ficam. Só a primeira carga
// (sem conteúdo ainda) usa a tela de erro cheia. Os blocos do mês corrente
// saíram para web/mes.js, consumidos pelo Dashboard.
let _histShown = false;

function _showEl(el, visible) { if (el) el.hidden = !visible; }

/** A página só tem meses fechados: mês em andamento (ou futuro) e o anterior
 * caem na MESMA janela e na MESMA URL. Sem essa chave canônica, o aquecimento
 * pedia duas vezes e o cache guardava duas cópias do mesmo histórico.
 * @param {string} month @returns {string} */
function _closedMonth(month) {
  var current = todayMonth();
  return month < current ? month : prevMonth(current);
}

async function loadRelatorios(month) {
  viewMonth = month;
  // O rótulo do mês atualiza já, na troca — não espera o fetch, que pode falhar.
  if (_relNav) _relNav.render(month);
  const firstLoad = !_histShown;
  _setHistoricoState('loading');
  // O retry pertence ao último erro: some assim que uma nova consulta começa.
  _showEl(relRetry, false);
  if (relRetry) relRetry.innerHTML = '';
  if (firstLoad) { _showEl(relLoading, true); _showEl(relError, false); }
  // A geração é capturada ANTES da espera do Chart.js: a biblioteca pode
  // levar segundos, e um teardown nesse meio-tempo não pode deixar a
  // continuação buscar dados nem pintar uma página que já saiu.
  _loader.invalidate();
  const token = _loader.token();
  const fail = function (message) {
    if (!_loader.isCurrent(token)) return;
    _setHistoricoState('error');
    if (firstLoad) {
      _showEl(relLoading, false);
      mountErrorState(relError, message, function () { return loadRelatorios(month); });
      _showEl(relError, true);
    } else {
      // Depois da primeira carga a página fica de pé: o erro vai para os cards,
      // e este retry, junto ao seletor, mantém o mês escolhido e o caminho de
      // volta sem recarregar a página.
      mountErrorState(relRetry, message, function () { return loadRelatorios(month); });
      _showEl(relRetry, true);
    }
  };
  try {
    await Charts.ensureChartJs();
  } catch (e) {
    // Sem Chart.js não há o que desenhar. Antes a rejeição subia para o
    // router (sem catch) e o skeleton ficava na tela, sem mensagem e sem
    // como tentar de novo.
    if (!_loader.isCurrent(token)) return;
    console.warn('loadRelatorios: Chart.js falhou:', e);
    fail(t('state.chartsError'));
    return;
  }
  if (!_loader.isCurrent(token)) return;
  try {
    const result = await cachedFetch(`/api/relatorios/historico?month=${encodeURIComponent(_closedMonth(month))}`, {
      onUpdate: function (fresh) {
        if (_loader.isCurrent(token) && fresh && fresh.ok) _renderHistorico(fresh, month);
      },
    });
    if (!_loader.isCurrent(token)) return;
    const json = result && result.data;
    if (!json || !json.ok) { fail(t('state.errorShort')); return; }
    _renderHistorico(json, month);
  } catch (e) {
    if (!_loader.isCurrent(token)) return;
    console.warn('loadRelatorios falhou:', e);
    fail(t('state.errorShort'));
  }
}

/** @typedef {import('./data-contract').DataSuccess<'/api/relatorios/historico'>} HistoricoData */
/** @param {HistoricoData} json */
function _renderHistorico(json, month) {
  _relNav.render(month);
  var history = Model.buildHistoryView(json);
  var winLabel = document.getElementById('rel-window-label');
  if (winLabel) winLabel.textContent = history.windowLabel;
  // Série que o servidor não conseguiu ler não é "sem dado": a resposta nomeia
  // o bloco e o card mostra indisponível, em vez de vender a falha como vazio.
  var unavailable = Array.isArray(json.unavailableBlocks) ? json.unavailableBlocks : [];
  var unavailableBlock = function (key) { return unavailable.indexOf(key) !== -1; };
  // O cabeçalho é montado antes de revelar para a animação já pegar o texto.
  renderHead(history.months);
  _showEl(relError, false);
  _showEl(relRetry, false);
  // Revelar ANTES de desenhar: o Chart.js mede o canvas no construtor e, com o
  // contêiner `hidden`, nasce 0×0. A ordem antiga deixava os dois gráficos de
  // linha em branco até a troca de mês — o ResizeObserver não os recuperava.
  revealContent({ loading: relLoading, content: relContent, head: relHead });
  _histShown = true;
  // Ordem de render = ordem de exibição: a grade fecha a página, então é a
  // última (antes ela era a primeira chamada e a última seção da tela).
  renderSaldoAcumulado(json.saldos, unavailableBlock('saldos'));
  renderReceitaDespesa(history.months);
  renderOrcadoRealizado(history.months);
  renderPatrimonio(json.netWorthHistory, json.horizonteLongo, json.netWorthEntries);
  renderTaxaPoupanca(history.months);
  renderIndicadores(history.months);
  renderRigidez(history.months, json.fixedRatioMax, json.tendencia, json.warnMarginPp);
  renderReceitaMix(history.months);
  renderXfers(json.xfers, unavailableBlock('transferencias'));
  renderConcentracao(json.concentracao, unavailableBlock('concentracao'));
  renderGrade(json.grade, json.saldos, json.reservaSaldos, unavailable);
}

// ─── INIT / TEARDOWN (Pages registry) ────────────────────────────────────────

/**
 * @param {HTMLElement} _root
 */
function initRelatorios(_root) {
  relLoading          = document.getElementById('rel-loading');
  relError            = document.getElementById('rel-error');
  relRetry            = document.getElementById('rel-retry');
  relContent          = document.getElementById('rel-content');
  initScrollShadow(relContent);
  relHead             = document.getElementById('rel-head');
  relSaldoAcumulado   = document.getElementById('rel-saldo-acumulado');
  relReceitaDespesa   = document.getElementById('rel-receita-despesa');
  relPatrimonio       = document.getElementById('rel-patrimonio');
  relTaxaPoupanca     = document.getElementById('rel-taxa-poupanca');
  relOrcadoRealizado  = document.getElementById('rel-orcado-realizado');
  relIndicadores      = document.getElementById('rel-indicadores');
  relRigidez          = document.getElementById('rel-rigidez');
  relReceitaMix       = document.getElementById('rel-receita-mix');
  relXfers            = document.getElementById('rel-xfers');
  relConcentracao     = document.getElementById('rel-concentracao');
  relGrade            = document.getElementById('rel-grade');
  initCollapsibles(relGrade, {
    toggles: [
      { header: '.grade-lbl--gtoggle', container: '.grade-subgrp' },
      { header: '.grade-lbl--toggle', container: '.grade-grp' },
    ],
  });
  saCanvas            = document.getElementById('sa-canvas');
  rdCanvas            = document.getElementById('rd-canvas');
  nwCanvas            = document.getElementById('nw-canvas');
  srCanvas            = document.getElementById('sr-canvas');
  rigCanvas           = document.getElementById('rig-canvas');
  rmCanvas            = document.getElementById('rm-canvas');
  xfCanvas            = document.getElementById('xf-canvas');

  const monthParam = new URLSearchParams(window.location.search).get('month');
  viewMonth = monthParam && /^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam) && monthRegime(monthParam) === 'closed'
    ? monthParam : getViewMonth();

  var _relScroll = document.getElementById('db-scroll');
  _relNav = mountMonthChrome({
    mountEl: document.getElementById('rel-nav-mount'),
    scrollEl: _relScroll,
    month: viewMonth,
    urlsFor: _monthUrls,
    onMonth: loadRelatorios,
    onRefresh: function () { return loadRelatorios(viewMonth); },
  });

  initTooltip();

  return loadRelatorios(viewMonth);
}

function teardownRelatorios() {
  _loader.invalidate();
  _histShown = false;
  Charts.destroyChart(_chartSa); _chartSa = null;
  Charts.destroyChart(_chartRd); _chartRd = null;
  Charts.destroyChart(_chartNw); _chartNw = null;
  Charts.destroyChart(_chartSr); _chartSr = null;
  Charts.destroyChart(_chartRig); _chartRig = null;
  Charts.destroyChart(_chartRm);  _chartRm  = null;
  Charts.destroyChart(_chartXf);  _chartXf  = null;
  relLoading = relError = relRetry = relContent = relHead = null;
  relSaldoAcumulado = relReceitaDespesa = null;
  relPatrimonio = relTaxaPoupanca = relOrcadoRealizado = null;
  relIndicadores = relRigidez = relReceitaMix = relXfers = relConcentracao = relGrade = null;
  saCanvas = rdCanvas = nwCanvas = srCanvas = rigCanvas = rmCanvas = xfCanvas = null;
  if (_relNav) _relNav.destroy();
  _relNav = null;
}

/** URLs que a página busca para um mês — o que o aquecimento deixa no aparelho.
 * @param {string} month @returns {import('./data-contract').CacheUrl[]} */
function _monthUrls(month) {
  return [`/api/relatorios/historico?month=${encodeURIComponent(_closedMonth(month))}`];
}

// ─── PAGES REGISTRY ──────────────────────────────────────────────────────────

window.Pages = window.Pages || {};
window.Pages['relatorios'] = {
  init: initRelatorios,
  teardown: teardownRelatorios,
  prefetch: function () { return prefetchMonths(_monthUrls); },
};
})();
