// @ts-check
'use strict';
/**
 * forecast-ano.js — o seletor "Próximos 12 meses | Ano AAAA" da Projeção e a visão do ano.
 * A janela de 12 meses continua em web/forecast.js; a escolha mora na URL (`?visao=ano`).
 */
(function () {
  var Charts = window.Charts;
  var Model = window.ForecastAnoModel.createForLocale(window.Locale);
  /** @param {string} key @param {Record<string, unknown>} [params] */
  var t = function (key, params) {
    return window.Locale.tSafe('forecast:year.' + key, params || {});
  };
  var PARAM = 'visao', YEAR = 'ano';
  /** @typedef {ReturnType<typeof import('./forecast-ano-model.js').build>} View */
  /** @typedef {{load: () => Promise<unknown>, cancel: () => void}} WindowView
   * a janela de 12 meses (web/forecast.js) */
  /** @type {{root: HTMLElement, window: WindowView, year: number|null}|null} */
  var _page = null;
  /** @type {{destroy(): void}|null} */
  var _chart = null;

  /** @param {string} id */
  var el = function (id) {
    return /** @type {HTMLElement} */ (_page && _page.root.querySelector('#' + id));
  };
  var _loader = createPageLoader({
    loading: function () { return el('fc-loading'); },
    error: function () { return el('fc-error'); },
    content: function () { return el('fc-ano'); },
  });

  function isYear() {
    return new URLSearchParams(location.search).get(PARAM) === YEAR;
  }

  // ─── SELETOR ───────────────────────────────────────────────────────────────
  function syncSelector() {
    var box = el('fc-view');
    if (!box || !_page) return;
    var year = _page.year;
    // Sem o ano do servidor não há segunda opção a oferecer.
    box.hidden = !year && !isYear();
    box.querySelectorAll('[data-view]').forEach(function (button) {
      var view = button.getAttribute('data-view');
      button.setAttribute('aria-pressed', String((view === YEAR) === isYear()));
      if (view === YEAR) {
        button.textContent = year ? t('selector.year', { year: year }) : '…';
      }
    });
  }

  /** @param {boolean} year */
  function select(year) {
    if (year === isYear()) return;
    var url = new URL(location.href);
    if (year) url.searchParams.set(PARAM, YEAR); else url.searchParams.delete(PARAM);
    history.replaceState(history.state, '', url.pathname + url.search);
    syncSelector();
    load();
  }

  /** Carrega a visão escolhida e esconde a outra.
   * @returns {Promise<unknown>} */
  function load() {
    if (!_page) return Promise.resolve();
    var year = isYear();
    el(year ? 'fc-content' : 'fc-ano').hidden = true;
    el('fc-error').hidden = true;
    if (!year) { _loader.invalidate(); return _page.window.load(); }
    // Releitura atrasada da outra visão não pode revelar o conteúdo dela.
    _page.window.cancel();
    return loadYear();
  }

  function loadYear() {
    var token = _loader.token();
    return Charts.ensureChartJs().then(function () {
      if (!_loader.isCurrent(token) || !isYear()) return undefined;
      return _loader.load('/api/forecast/ano', { onData: render, retry: load });
    }, function () {
      if (!_loader.isCurrent(token)) return;
      _loader.fail(window.Locale.tSafe('forecast:state.chartsError'), load);
    });
  }

  // ─── DESENHO ───────────────────────────────────────────────────────────────
  /** O cabeçalho é o canônico (`mountPageHead`); o orçado e a frase vão sob o valor.
   * @param {View} view */
  function renderHead(view) {
    var box = el('fc-ano-head');
    var head = view.head;
    el('fc-ano-title').textContent = view.title;
    el('fc-ano-situation').textContent = view.situation;
    mountPageHead(box, {
      label: head.label, value: head.value, tooltip: head.tip,
      valueTone: head.negative ? 'neg' : undefined,
    });
    box.classList.add('fc-ano-head');
    var value = /** @type {HTMLElement} */ (box.querySelector('[data-tooltip]'));
    value.setAttribute('data-keep', 'ano-head');
    value.setAttribute('tabindex', '0');
    /** @type {HTMLElement} */ (box.querySelector('.phead-r')).insertAdjacentHTML('beforeend',
      '<div class="fc-ano-note">' + esc(head.budget) + '</div>'
      + '<div class="fc-ano-note">' + esc(head.phrase) + '</div>');
  }

  /** @param {View['cards'][number]} card */
  function cardHtml(card) {
    var tip = card.tip ? ' tabindex="0" data-keep="ano-' + esc(card.key) + '"'
      + ' data-tooltip="' + esc(card.tip) + '"' : '';
    var line = function (/** @type {string} */ text, /** @type {string} */ cls) {
      return text ? '<div class="fc-ano-note ' + cls + '">' + esc(text) + '</div>' : '';
    };
    return '<div class="card fc-ano-card" data-card="' + esc(card.key) + '">'
      + '<div class="fc-ano-label">' + esc(card.label) + '</div>'
      + '<div class="fc-ano-value num prv"' + tip + '>' + esc(card.value) + '</div>'
      + line(card.budget, '') + line(card.diff, esc(card.diffTone)) + line(card.extra, '')
      + '</div>';
  }

  /** @param {View['chart']} chart */
  function chartHtml(chart) {
    var legend = chart.legend.map(function (item) {
      return '<span class="rpt-leg"><span class="fc-ano-key fc-ano-key--' + esc(item.kind)
        + '"></span>' + esc(item.label) + '</span>';
    }).join('');
    var body = chart.drawable
      ? '<div class="chart-card"><canvas id="fc-ano-canvas" role="img" aria-label="'
        + esc(chart.aria) + '" aria-describedby="fc-ano-summary"></canvas>'
        + '<p id="fc-ano-summary" class="sr-only">' + esc(chart.summary) + '</p></div>'
        + '<div class="rpt-legend">' + legend + '</div>'
      : emptyState(chart.empty, { plain: true });
    return '<div class="card rpt-card"><div class="rpt-hd"><span class="rpt-title">'
      + esc(chart.title) + '</span></div>' + body + '</div>';
  }

  /** @param {View} view */
  function tableHtml(view) {
    var drop = function (/** @type {View['columns'][number]} */ column) {
      return column.phone ? '' : ' cell-drop';
    };
    var head = view.columns.map(function (column) {
      var tip = column.tip ? ' tabindex="0" data-keep="ano-' + esc(column.field) + '"'
        + ' data-tooltip="' + esc(column.tip) + '"' : '';
      return '<span class="num' + drop(column) + '"' + tip + '>' + esc(column.label) + '</span>';
    }).join('');
    var rows = view.rows.map(function (row) {
      return '<div class="dtable-row"><span class="trunc">' + esc(row.name) + '</span>'
        + row.cells.map(function (cell, i) {
          var over = view.columns[i].field === 'diferenca' ? ' fc-ano-over' : '';
          return '<span class="num prv' + over + drop(view.columns[i]) + '">' + esc(cell)
            + '</span>';
        }).join('') + '</div>';
    }).join('');
    var body = view.rows.length
      ? '<div class="dtable fc-ano-table">'
        + '<div class="dtable-hd"><span>' + esc(view.categoryLabel) + '</span>' + head + '</div>'
        + rows + '</div>'
      : emptyState(view.emptyText, { plain: true });
    return '<div class="card rpt-card"><div class="rpt-hd"><span class="rpt-title">'
      + esc(view.tableTitle) + '</span></div>' + body + '</div>';
  }

  /** @param {View} view */
  function linksHtml(view) {
    var chevron = '<svg class="link-chev" aria-hidden="true"><use href="#chev-icon"/></svg>';
    var closed = view.closedLink
      ? '<a class="page-jump" data-keep="ano-closed" href="/relatorios#rel-grade">'
        + esc(view.closedLink)
        + chevron + '</a>'
      : '';
    return '<div class="fc-ano-links">' + closed
      + '<button type="button" class="page-jump" data-keep="ano-window" data-view-window>'
      + esc(view.windowLink)
      + chevron + '</button></div>';
  }

  /** @param {import('./data-contract').DataSuccess<'/api/forecast/ano'>} data */
  function render(data) {
    if (!_page) return;
    var view = Model.build(data);
    _page.year = data.ano;
    syncSelector();
    var box = el('fc-ano');
    var body = el('fc-ano-body');
    Charts.destroyChart(_chart); _chart = null;
    // O foco sobrevive ao redesenho: o carregador desenha dentro de `keepViewState`, que o
    // devolve pelo `data-keep` de cada controle.
    renderHead(view);
    body.replaceChildren(document.createRange().createContextualFragment(
      (view.warning ? '<div class="alert alert--warn">' + esc(view.warning) + '</div>' : '')
      + '<div class="fc-ano-cards">' + view.cards.map(cardHtml).join('') + '</div>'
      + chartHtml(view.chart) + tableHtml(view) + linksHtml(view)));
    el('fc-loading').hidden = true;
    box.hidden = false;
    if (view.chart.drawable) _chart = drawChart(view.chart);
    prepareTooltipTargets(box);
  }

  // ─── GRÁFICO ───────────────────────────────────────────────────────────────
  /** @typedef {{text: string, y: number}} EndSpot
   * @typedef {{ctx: CanvasRenderingContext2D, width: number, chartArea: {right: number},
   *   scales: {y: {getPixelForValue(v: number): number}},
   *   $yearEndLabels?: EndSpot[]}} EndChart */
  var LABEL_GAP = 14;
  var END_FONT = '700 11px ';

  /** Valor final das duas linhas, à direita do último ponto e sem se sobrepor.
   * A máscara de privacidade vale a cada desenho: ligar o modo só redesenha o gráfico.
   * @param {Array<{value: number, color: string, text: string}>} ends */
  function endValues(ends) {
    return {
      id: 'fcAnoEnd',
      afterDatasetsDraw: function (/** @type {EndChart} */ chart) {
        var spots = ends.map(function (end) {
          return { y: chart.scales.y.getPixelForValue(end.value), end: end };
        }).sort(function (a, b) { return a.y - b.y; });
        if (spots.length > 1 && spots[1].y - spots[0].y < LABEL_GAP) {
          var middle = (spots[0].y + spots[1].y) / 2;
          spots[0].y = middle - LABEL_GAP / 2;
          spots[1].y = middle + LABEL_GAP / 2;
        }
        var ctx = chart.ctx;
        ctx.save();
        ctx.font = END_FONT + Charts.fontFamily;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        // O "•" é mais largo que o dígito: o texto se ajusta ao espaço, que não muda.
        var x = chart.chartArea.right + 6;
        spots.forEach(function (spot) {
          ctx.fillStyle = spot.end.color;
          ctx.fillText(Charts.maskMoney(spot.end.text), x, spot.y, chart.width - x);
        });
        ctx.restore();
        chart.$yearEndLabels = spots.map(function (spot) {
          return { text: Charts.maskMoney(spot.end.text), y: spot.y };
        });
      },
    };
  }

  /** @param {View['chart']} view */
  function drawChart(view) {
    var colors = Charts.chartColors();
    var reais = function (/** @type {number|null} */ v) { return v == null ? null : v / 100; };
    var lastClosed = view.closed - 1;
    var series = [{ values: view.projected.map(reais), color: colors.blue }];
    if (view.budget.some(function (v) { return v != null; })) {
      series.push({ values: view.budget.map(reais), color: colors.muted });
    }
    var ends = series.filter(function (s) { return s.values[11] != null; }).map(function (s) {
      var value = /** @type {number} */ (s.values[11]);
      return { value: value, color: s.color,
        text: window.Fmt.formatBRLCompact(value, {}) };
    });
    var datasets = series.map(function (s, index) {
      var projected = index === 0;
      return {
        label: t(projected ? 'chart.projected' : 'chart.budget'),
        data: s.values,
        borderColor: s.color,
        backgroundColor: s.color,
        borderWidth: 2,
        // Projetado: contínuo até o último mês fechado, tracejado dali em diante.
        segment: projected ? {
          borderDash: function (/** @type {{p1DataIndex: number}} */ ctx) {
            return ctx.p1DataIndex > lastClosed ? [5, 4] : undefined;
          },
        } : undefined,
        pointRadius: function (/** @type {{dataIndex: number}} */ ctx) {
          return projected && ctx.dataIndex === lastClosed ? 5 : 0;
        },
        pointHoverRadius: 4,
        pointHitRadius: 12,
      };
    });
    var measure = /** @type {CanvasRenderingContext2D} */ (
      document.createElement('canvas').getContext('2d'));
    measure.font = END_FONT + Charts.fontFamily;
    var width = ends.reduce(function (max, end) {
      return Math.max(max, measure.measureText(end.text).width);
    }, 0);
    var canvas = /** @type {HTMLCanvasElement} */ (el('fc-ano-canvas'));
    return new window.Chart(canvas, {
      type: 'line',
      plugins: [endValues(ends)],
      data: { labels: view.labels, datasets: datasets },
      options: Charts.defaultOptions({
        layout: { padding: { top: 10, right: Math.ceil(width) + 8 } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: {
            label: function (/** @type {{dataset: {label?: string}, raw: unknown}} */ ctx) {
              return ctx.dataset.label + ': ' + Charts.money(/** @type {number} */ (ctx.raw));
            },
          } },
        },
      }),
    });
  }

  // ─── CICLO ─────────────────────────────────────────────────────────────────
  /** @param {HTMLElement} root @param {WindowView} view */
  function init(root, view) {
    _page = { root: root, window: view, year: null };
    el('fc-view').addEventListener('click', function (e) {
      var button = /** @type {Element} */ (e.target).closest('[data-view]');
      if (button) select(button.getAttribute('data-view') === YEAR);
    });
    el('fc-ano').addEventListener('click', function (e) {
      if (/** @type {Element} */ (e.target).closest('[data-view-window]')) select(false);
    });
    syncSelector();
  }

  /** O ano que a janela de 12 meses recebeu do servidor. @param {number|null|undefined} year */
  function offer(year) {
    if (!_page || !year) return;
    _page.year = year;
    syncSelector();
  }

  function teardown() {
    _loader.invalidate();
    Charts.destroyChart(_chart); _chart = null;
    _page = null;
  }

  window.ForecastAno = { init: init, load: load, offer: offer, teardown: teardown };
})();
