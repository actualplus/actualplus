/* insights.js — página Insights: leituras que não pertencem a um mês. */
(function () {
'use strict';
// @ts-check

var Charts = window.Charts;
var Model = window.InsightsModel.createForLocale(window.Locale);
var t = function (key, params) { return window.Locale.t('insights:' + key, params || {}); };

/** @type {HTMLElement|null} */ let insLoading = null;
/** @type {HTMLElement|null} */ let insError = null;
/** @type {HTMLElement|null} */ let insContent = null;
/** @type {HTMLElement|null} */ let insHead = null;
let insWeekends = /** @type {HTMLElement|null} */ (null);
let _weekendChart = null;
/** Última view renderizada, de onde sai o gráfico montado em separado. */
let _weekendView = null;
/** Muda a cada render do card: uma montagem de gráfico antiga não escreve no DOM novo. */
let _weekendCardToken = 0;
let _weekendPayload = null;
let _weekendSelected = null;
let _weekendGeneration = 0;
let _refreshTimer = null;
let _tableSequence = 0;
/** Colunas da grade no último equilíbrio; 0 antes da primeira carga completa. */
let _columnCount = 0;
let _gridObserver = null;
const TABLE_PAGE_SIZE = 10;
/** No desktop a lista de recorrentes cabe inteira na coluna. */
const RECURRING_DESKTOP_PAGE_SIZE = 30;
const DESKTOP = '(min-width: 768px)';
/** Linhas completas de cada tabela paginada; o DOM só recebe a página atual.
 * @type {Map<string, {rows: any[], withDate: boolean, size: number}>} */
const _tableRows = new Map();
/** Estado por card simples: geração (descarta resposta de carga antiga) e o
 * último payload, de onde sai o `nextRefreshAt`. @type {Map<string, {generation: number, payload: any}>} */
const _cardState = new Map();
const WEEKEND_CARD = {
  key: 'fim-de-semana',
  headingLevel: 2,
  title: t('card.weekend.title'),
  tooltip: t('card.weekend.tooltip'),
};

/** Explicação persistente, operável por toque e teclado, sem tooltip no título.
 * `methodHtml` (seções com os números do payload) substitui o parágrafo fixo.
 * `key` nomeia o card na chave de recolhimento (`insights.<key>.metodo`).
 * @param {any} options */
function _insightCard(options) {
  var method = options.methodHtml
    || (options.tooltip ? '<p class="ins-method-text">' + esc(options.tooltip) + '</p>' : '');
  return chartCard({ ...options, headingLevel: 2, tooltip: undefined,
    after: (options.after || '') + (method
      ? '<details class="ins-disc ins-method" data-dobra="insights.' + options.key + '.metodo"><summary>' + esc(t('method.summary')) + '</summary>' + method + '</details>' : '') });
}

/**
 * A manchete da página resume a seção protagonista — hoje, só os finais de
 * semana. `judgment: null`: gasto livre não é meta nem limite, então o valor não
 * veste verde/vermelho. Quando houver mais cards, ela passa a agregar a página.
 * @param {any} view
 */
function _renderHead(view) {
  if (!insHead) return;
  if (!view || !view.configured) {
    mountPageHead(insHead, {
      label: t('head.label'),
      value: '—',
      ctxHtml: esc(view ? t('head.unconfigured') : t('head.unavailable')),
      judgment: null,
    });
    return;
  }
  mountPageHead(insHead, {
    label: t('head.label'),
    value: view.averageLabel,
    ctxHtml: esc(view.subtitle),
    tooltip: t('head.tooltip'),
    judgment: null,
  });
  prepareTooltipTargets(insHead);
}

/**
 * Tabela dos cards: [Data ·] Descrição (etiquetas na linha do nome, detalhe na
 * 2ª linha) · Valor. Uma só para finais de semana, custo do dinheiro,
 * pagamentos recorrentes e compras fora do padrão.
 * @param {{dateLabel?: string, description: string, detail: string, amountLabel: string,
 *   tags?: {kind: string, text: string, tooltip: string}[]}[]} rows
 * @param {string} cols  `--cols`/`--cols-sm`/`--cols-lg` da `.dtable`
 * @param {{date?: boolean, head?: string, valueHead?: string, label?: string, pageSize?: number}} [opts]
 */
function _txnTable(rows, cols, opts) {
  var o = opts || {};
  var withDate = o.date !== false;
  var id = 'ins-table-' + (++_tableSequence);
  var size = o.pageSize || TABLE_PAGE_SIZE;
  _tableRows.set(id, { rows: rows, withDate: withDate, size: size });
  // Uma largura por tabela, com folga para entreletras aumentado. Header e
  // linhas usam o mesmo track; nunca max-content independente em cada linha.
  // 0,66em por caractere cobre o glifo de dinheiro em 13px (~0,5em) mais o
  // entreletras de 0,12em do WCAG 1.4.12 — o teste de 320px mede os dois. O
  // `Nch + 3em` anterior reservava quase o dobro da largura do texto.
  var valueChars = Math.max.apply(null, rows.map(function (row) { return row.amountLabel.length; }).concat([10]));
  cols += ';--ins-value-width:calc(' + valueChars + ' * 0.66em + 4px)';
  return '<div class="ins-table-wrap" data-ins-table-page="0">' + _tablePagination(id, rows.length, size)
    + '<table id="' + id + '" class="dtable ins-table" role="table" style="' + cols + '">'
    + '<caption class="sr-only">' + esc(o.label || t('table.label')) + '</caption>'
    + '<thead role="rowgroup"><tr class="dtable-hd" role="row">'
    + (withDate ? '<th class="cell-drop" scope="col" role="columnheader">' + esc(t('table.date')) + '</th>' : '')
    + '<th scope="col" role="columnheader">' + esc(o.head || t('table.description')) + '</th>'
    + '<th class="num" scope="col" role="columnheader">' + esc(o.valueHead || t('table.value')) + '</th></tr></thead>'
    + '<tbody role="rowgroup">' + _txnPageRows(rows, withDate, 0, size) + '</tbody></table></div>';
}

/** Fecha a montagem de um card: descarta os dados das tabelas que saíram do
 * documento e prepara as etiquetas. A limpeza só pode rodar depois do
 * `innerHTML`; durante a geração do HTML, as tabelas do mesmo card ainda não
 * estão no DOM. @param {HTMLElement} el */
function _settleCard(el) {
  _tableRows.forEach(function (_entry, key) { if (!document.getElementById(key)) _tableRows.delete(key); });
  prepareTooltipTargets(el);
}

/** @param {any[]} rows @param {boolean} withDate @param {number} page @param {number} size */
function _txnPageRows(rows, withDate, page, size) {
  return rows.slice(page * size, (page + 1) * size).map(function (row) {
    return _txnRow(row, withDate);
  }).join('');
}

/** @param {any} row @param {boolean} withDate */
function _txnRow(row, withDate) {
  var tags = (row.tags || []).map(function (tag) {
    return '<span class="sched-label sched-label--' + esc(tag.kind) + '" data-tooltip="' + esc(tag.tooltip) + '">'
      + esc(tag.text) + '</span>';
  }).join('');
  var inlineDate = withDate ? '<span class="ins-date-inline">' + esc(row.dateLabel || '') + ' · </span>' : '';
  return '<tr class="dtable-row" role="row">'
    + (withDate ? '<td class="cell-drop" role="cell">' + esc(row.dateLabel || '') + '</td>' : '')
    + '<td class="ins-text" role="cell"><span class="ins-desc"><span class="trunc">'
    + esc(row.description) + '</span>' + tags + '</span><span class="ins-sub trunc">'
    + inlineDate + esc(row.detail) + '</span></td><td class="num prv" role="cell">'
    + esc(row.amountLabel) + '</td></tr>';
}

/** @param {string} id @param {number} count @param {number} size */
function _tablePagination(id, count, size) {
  var win = paginationWindow(count, 0, size);
  return paginationControls({
    count: count,
    size: size,
    attr: 'ins-page',
    controls: id,
    label: t('table.pagesAria'),
    previous: t('table.previous'),
    next: t('table.next'),
    status: t('table.pageStatus', { from: win.from, to: win.to, count: count }),
  });
}

/** @param {HTMLButtonElement} button */
function _changeTablePage(button) {
  var wrap = button.closest('.ins-table-wrap');
  var table = wrap.querySelector('table');
  var entry = table && _tableRows.get(table.id);
  if (!entry) return;
  var rows = entry.rows;
  var requested = Number(wrap.getAttribute('data-ins-table-page')) + Number(button.getAttribute('data-ins-page'));
  var win = paginationWindow(rows.length, requested, entry.size);
  if (button.disabled || win.page !== requested) return;
  wrap.setAttribute('data-ins-table-page', String(win.page));
  var tbody = wrap.querySelector('tbody');
  tbody.innerHTML = _txnPageRows(rows, entry.withDate, win.page, entry.size);
  prepareTooltipTargets(tbody);
  wrap.querySelector('.ins-page-status').textContent = t('table.pageStatus', {
    from: win.from,
    to: win.to,
    count: rows.length,
  });
  var previous = /** @type {HTMLButtonElement} */ (wrap.querySelector('[data-ins-page="-1"]'));
  var next = /** @type {HTMLButtonElement} */ (wrap.querySelector('[data-ins-page="1"]'));
  previous.disabled = !win.hasPrevious;
  next.disabled = !win.hasNext;
  // O botão apagado no limite é o que acabou de ser apertado: o foco não pode
  // cair no <body>, então vai para o vizinho ainda habilitado.
  if (button.disabled) (win.page === 0 ? next : previous).focus({ preventScroll: true });
  wrap.scrollIntoView({ block: 'start' });
}

/** Conteúdo da região `aria-live`: o que muda ao trocar de fim de semana. */
function _weekendBreakdown(view) {
  var selected = view.selected;
  return '<p class="ins-weekend-status">' + esc(selected.label + ' · ' + selected.status) + '</p>'
    // Só "Por dia" fica à vista: é o que explica o fim de semana em três linhas.
    + '<section class="ins-weekend-days" aria-label="' + esc(t('weekend.daysAria')) + '"><h3>'
    + esc(t('weekend.daysTitle')) + '</h3>'
    + '<dl class="ins-kv">' + selected.days.map(function (day) {
      return '<div class="kv-row"><dt class="kv-lbl">' + esc(day.label + ' (' + day.dateLabel + ')')
        + '</dt><dd class="kv-val num' + (day.pending ? '' : ' prv') + '">'
        + (day.pending ? esc(t('weekend.pending')) : esc(day.totalLabel)) + '</dd></div>';
    }).join('') + '</dl></section>';
}

function _weekendDetails(view) {
  var selected = view.selected;
  if (!selected) return '';
  return '<div class="ins-weekend-detail-head">'
    + '<label for="ins-weekend-select">' + esc(t('weekend.selectLabel')) + '</label>'
    + compactSelect('<select id="ins-weekend-select" class="sel" aria-controls="ins-weekend-breakdown">'
      + view.weekends.map(function (weekend) {
        return '<option value="' + esc(weekend.start) + '"'
          + (weekend.start === selected.start ? ' selected' : '') + '>' + esc(_weekendOptionLabel(weekend)) + '</option>';
      }).join('') + '</select>', _weekendOptionLabel(selected))
    + '<span class="ins-weekend-total">' + esc(t('weekend.total')) + ' <strong class="num prv">'
    + esc(selected.totalLabel) + '</strong></span></div>'
    + '<div id="ins-weekend-breakdown" aria-live="polite" aria-atomic="true">'
    + _weekendBreakdown(view) + '</div>';
}

/**
 * Os dois disclosures do fim de semana — categoria e transações —, fechados por
 * padrão. Ficam num rodapé de largura inteira, fora da coluna do detalhamento:
 * dentro dela empurravam o detalhe 124px abaixo do gráfico e sobrava um vazio da
 * largura da coluna.
 * @param {any} view
 */
function _weekendDisclosures(view) {
  var selected = view.selected;
  if (!selected) return '';
  return '<details class="ins-disc ins-weekend-cats" data-dobra="insights.fim-de-semana.categorias"><summary>' + esc(t('weekend.categories'))
    + (selected.categories.length ? ' (' + selected.categories.length + ')' : '') + '</summary>'
    + '<section aria-label="' + esc(t('weekend.categoriesAria')) + '">'
    + (selected.categories.length ? '<dl class="ins-kv">' + selected.categories.map(function (category) {
      return '<div class="kv-row"><dt class="kv-lbl ins-text">' + esc(category.name)
        + '<span class="sr-only"> · ' + esc(category.group) + '</span></dt><dd class="kv-val num prv">'
        + esc(category.totalLabel) + '</dd></div>';
    }).join('') + '</dl>' : emptyState(t('weekend.categoriesEmpty')))
    + '</section></details>'
    + (selected.transactions.length ? '<details class="ins-disc" data-dobra="insights.fim-de-semana.transacoes"><summary>'
      + esc(t('weekend.transactions', { count: selected.transactions.length })) + '</summary>'
      + _txnTable(selected.transactions.map(function (transaction) {
        return { dateLabel: transaction.dateLabel, description: transaction.description,
          detail: transaction.category, amountLabel: transaction.amountLabel };
      }), '--cols:calc(10ch + 1em) minmax(0,1fr) var(--ins-value-width);--cols-sm:minmax(0,1fr) var(--ins-value-width);--cols-lg:calc(10ch + 1em) minmax(0,1fr) var(--ins-value-width)',
      { label: t('weekend.transactionsAria') })
      + '</details>' : '');
}

function _selectWeekend(start) {
  if (!_weekendPayload || !insWeekends) return;
  var view = Model.buildWeekendView(_weekendPayload, start);
  var details = insWeekends.querySelector('.ins-weekend-details');
  var discs = insWeekends.querySelector('.ins-weekend-discs');
  var select = /** @type {HTMLSelectElement|null} */ (details && details.querySelector('#ins-weekend-select'));
  var breakdown = details && details.querySelector('#ins-weekend-breakdown');
  if (!details || !discs || !select || !breakdown || !view.selected) return;
  _weekendSelected = view.selected.start;
  // Seletor e região aria-live ficam montados: recriá-los pelo innerHTML tirava
  // o foco e podia não anunciar o novo fim de semana. Só o conteúdo muda.
  select.value = view.selected.start;
  var selText = details.querySelector('.sel-text');
  if (selText) selText.textContent = _weekendOptionLabel(view.selected);
  var total = details.querySelector('.ins-weekend-total strong');
  if (total) total.textContent = view.selected.totalLabel;
  breakdown.innerHTML = _weekendBreakdown(view);
  discs.innerHTML = _weekendDisclosures(view);
  _settleCard(insWeekends);
  if (_weekendChart) {
    _weekendChart.data.datasets[0].borderWidth = view.weekends.map(function (weekend) {
      return weekend.start === _weekendSelected ? 3 : 0;
    });
    _weekendChart.update('none');
  }
  prepareTooltipTargets(details);
}

function _renderWeekends(payload) {
  if (!insWeekends) return;
  _weekendPayload = payload;
  var view = Model.buildWeekendView(payload, _weekendSelected);
  _renderHead(view);
  Charts.destroyChart(_weekendChart);
  _weekendChart = null;
  _weekendView = null;
  _weekendCardToken++;
  if (!view.configured) {
    insWeekends.innerHTML = _insightCard({ ...WEEKEND_CARD,
      body: emptyState(t('weekend.emptyConfig'))
        + '<p class="dtable-note text-note"><a href="/configuracao">' + esc(t('weekend.reviewCategories')) + '</a></p>',
    });
    return;
  }
  _weekendSelected = view.selected.start;
  _weekendView = view;
  insWeekends.innerHTML = _insightCard({ ...WEEKEND_CARD,
    body: '<div class="ins-weekend-context"><span>' + esc(t('weekend.context', {
      window: view.windowLabel, asOf: view.asOfLabel,
    })) + '</span></div>'
      + (view.hasCategoryIssues ? '<p class="dtable-note text-note">' + esc(t('weekend.categoryIssues'))
        + ' <a href="/configuracao">' + esc(t('weekend.review')) + '</a></p>' : '')
      // Gráfico e detalhamento dividem a faixa a partir de 900px de CONTAINER;
      // abaixo disso empilham. Os disclosures ficam num rodapé de largura
      // inteira, embaixo das duas colunas. O wrapper existe para a grade não
      // depender de a largura da janela e da sidebar concordarem.
      + '<div class="ins-weekend-layout">'
      + '<div class="ins-weekend-main">'
      + '<div class="chart-card ins-weekend-chart"><canvas id="weekend-canvas" role="img" aria-label="'
      + esc(t('card.weekend.chartAria')) + '"></canvas></div>'
      + '<div class="rpt-legend ins-weekend-legend">' + legendHtml([
        { label: t('weekend.legendGuilt'), color: 'var(--seg-guilt)' },
        view.weekends.some(function (w) { return !w.complete; })
          ? { label: t('weekend.legendOngoing'), color: 'var(--seg-guilt)', faded: true } : null,
        { label: t('weekend.legendAverage'), color: 'var(--muted)', dash: true },
      ]) + '</div>'
      + '</div>'
      + '<div class="ins-weekend-details">' + _weekendDetails(view) + '</div>'
      + '<div class="ins-weekend-discs">' + _weekendDisclosures(view) + '</div>'
      + '</div>'
      + '<div>' + chartSummary(WEEKEND_CARD.title, view.weekends.map(function (weekend) {
        return { label: weekend.label + ' · ' + weekend.status, value: weekend.totalLabel };
      })) + '</div>',
  });
  _settleCard(insWeekends);
}

/** Troca a área do gráfico por uma nota quando o Chart.js não carrega. Os
 * números textuais (média, seletor, "Por dia", categorias e transações) já
 * estão na tela e não dependem dele. */
function _weekendChartFailure() {
  var area = insWeekends && insWeekends.querySelector('.ins-weekend-chart');
  if (area) area.innerHTML = '<p class="dtable-note text-note">' + esc(t('weekend.chartFailure')) + '</p>';
}

/**
 * Monta o gráfico depois do conteúdo textual. A falha de carga fica restrita à
 * área do gráfico: o card inteiro não vira estado de erro.
 * @param {any} view @param {number} token
 */
async function _mountWeekendChart(view, token) {
  try {
    await Charts.ensureChartJs();
  } catch {
    if (token === _weekendCardToken) _weekendChartFailure();
    return;
  }
  if (token !== _weekendCardToken || !insWeekends) return;
  var canvas = document.getElementById('weekend-canvas');
  if (!canvas) return;
  try {
    var colors = Charts.chartColors(), guilt = Charts.cssVar('--seg-guilt');
    var values = view.weekends.map(function (w) { return w.valueReais; });
    var layout = Charts.periodChartLayout(canvas.clientWidth, values);
    var wideTick = Charts.brlTick();
    _weekendChart = new window.Chart(canvas, {
      type: 'bar',
      plugins: [Charts.weekendLabelsPlugin(view.weekends.map(function (w) { return !w.complete; }))],
      data: {
        labels: view.weekends.map(function (weekend) { return weekend.label; }),
        datasets: [{
          label: t('chart.guilt'), data: values,
          backgroundColor: view.weekends.map(function (w) { return Charts.alpha(guilt, w.complete ? 0.8 : 0.2); }),
          borderColor: colors.text,
          borderWidth: view.weekends.map(function (w) { return w.start === _weekendSelected ? 3 : 0; }),
          borderSkipped: false, borderRadius: 4, maxBarThickness: 72,
        }, {
          type: 'line', label: t('chart.average'),
          data: view.weekends.map(function () { return view.averageReais; }),
          borderColor: colors.muted, borderDash: [6, 5], borderWidth: 1.5,
          pointRadius: 0, pointHitRadius: 0, fill: false,
        }],
      },
      options: Charts.defaultOptions({
        animation: false,
        layout: { padding: { top: 4 } },
        // A troca de densidade entra ANTES do update que o resize dispara: o
        // Chart.js 4 chama onResize e só então reconstrói as escalas.
        onResize: function (chart, size) {
          layout = Charts.periodChartLayout(size.width, values);
          chart.config.options.scales.y.ticks.display = layout.showYAxis;
        },
        onClick: function (_event, elements) {
          if (elements.length) _selectWeekend(view.weekends[elements[0].index].start);
        },
        plugins: { legend: { display: false }, tooltip: { callbacks: {
          title: function (items) { return view.weekends[items[0].dataIndex].fullLabel; },
          label: function (ctx) { return ctx.dataset.label + ': ' + Charts.money(ctx.raw); },
        } } },
        scales: {
          x: { grid: { display: false }, ticks: {
            color: colors.muted, font: Charts.chartFont(), maxRotation: 0, autoSkip: false,
            callback: function (_value, index) {
              var weekend = view.weekends[index];
              if (layout.narrow) return weekend.axisParts;
              return weekend.complete ? weekend.label : [weekend.label, t('chart.ongoing')];
            },
          } },
          y: { beginAtZero: true, grace: '15%', grid: { color: colors.border }, ticks: {
            display: layout.showYAxis, color: colors.muted, font: Charts.chartFont(),
            callback: function (value) { return layout.narrow ? Charts.moneyShort(value) : wideTick(value); },
          } },
        },
      }),
    });
  } catch {
    if (token === _weekendCardToken) _weekendChartFailure();
  }
}

/** Rótulo de um final de semana no seletor. @param {any} weekend */
function _weekendOptionLabel(weekend) {
  return weekend.fullLabel + (weekend.complete ? '' : ' · ' + t('weekend.statusOngoing'));
}

function _weekendChange(event) {
  if (event.target.id === 'ins-weekend-select') _selectWeekend(event.target.value);
}

// ─── CARDS SIMPLES (sem gráfico) ─────────────────────────────────────────────

const MONEY_COST_TOOLTIP = t('card.money.tooltip');

/** @param {any} payload @returns {string} */
function _moneyCostBody(payload) {
  var view = Model.buildMoneyCostView(payload);
  var note = view.missingNote
    ? '<p class="dtable-note text-note ins-note" id="ins-custo-fora">' + esc(view.missingNote) + '</p>' : '';
  if (view.empty) {
    return emptyState(t('card.money.empty')) + note;
  }
  // A qualificação vem em texto, dentro da mesma linha do total, e o total
  // aponta para a nota com os nomes: quem lê em voz alta ouve os dois juntos.
  var coverage = view.coverageLabel
    ? '<span class="pill pill--warn ins-coverage">' + esc(view.coverageLabel) + '</span>' : '';
  return '<p class="ins-lead"' + (view.coverageLabel ? ' aria-describedby="ins-custo-fora"' : '') + '>'
    + '<strong class="ins-lead-val num prv">' + esc(view.totalLabel) + '</strong>' + coverage
    + '<span class="ins-lead-ctx">' + esc(view.windowLabel) + '</span></p>'
    + '<dl class="ins-kv">' + view.components.map(function (component) {
      return '<div class="kv-row' + (component.zero ? ' muted' : '') + '"><dt class="kv-lbl">'
        + esc(component.label) + '</dt><dd class="kv-val num prv">' + esc(component.totalLabel) + '</dd></div>';
    }).join('') + '</dl>'
    + note
    + '<details class="ins-disc" data-dobra="insights.custo-dinheiro.lancamentos"><summary>'
    + esc(t('card.money.entries', { count: view.count })) + '</summary>'
    + view.months.map(_moneyCostMonth).join('')
    + '</details>';
}

/** Um mês dos lançamentos: o resumo traz contagem e subtotal, a tabela abre
 * com ele. O mais recente nasce aberto — quem pediu o detalhe vê linhas.
 * @param {any} month @param {number} index @returns {string} */
function _moneyCostMonth(month, index) {
  return '<details class="ins-disc ins-month" data-dobra="insights.custo-dinheiro.mes.' + esc(month.key) + '"'
    + ' data-dobra-padrao="' + (index === 0 ? 'aberto' : 'fechado') + '"' + (index === 0 ? ' open' : '') + '><summary>'
    + '<span class="ins-month-label">' + esc(month.label)
    + '<span class="ins-month-count"> · ' + esc(month.countLabel) + '</span></span>'
    + '<span class="ins-month-total num prv">' + esc(month.totalLabel) + '</span></summary>'
    + _txnTable(month.transactions, '--cols:calc(6ch + 1em) minmax(0,1fr) var(--ins-value-width);--cols-sm:minmax(0,1fr) var(--ins-value-width);--cols-lg:calc(6ch + 1em) minmax(0,1fr) var(--ins-value-width)',
      { label: t('card.money.monthCaption', { month: month.label }) })
    + '</details>';
}

const RECURRING_TOOLTIP = t('card.recurring.tooltip');

/** @param {any} payload @returns {string} */
function _recurringBody(payload) {
  var view = Model.buildRecurringView(payload);
  if (view.empty) return emptyState(t('card.recurring.empty'));
  var pageSize = window.matchMedia(DESKTOP).matches ? RECURRING_DESKTOP_PAGE_SIZE : TABLE_PAGE_SIZE;
  var table = function (rows, stopped) {
    return _txnTable(rows.map(function (row) {
      return { description: row.description, tags: row.tags, amountLabel: row.amountLabel,
        detail: row.detail + ' · ' + (stopped ? row.lastLabel : row.sinceLabel) };
    }), '--cols:minmax(0,1fr) var(--ins-value-width);--cols-sm:minmax(0,1fr) var(--ins-value-width);--cols-lg:minmax(0,1fr) var(--ins-value-width)',
    { date: false, head: t('table.payee'), valueHead: t('table.monthlyValue'), pageSize: pageSize,
      label: stopped ? t('card.recurring.captionStopped') : t('card.recurring.captionActive') });
  };
  return '<p class="ins-lead"><strong class="ins-lead-val num prv">' + esc(view.monthlyTotalLabel) + '</strong>'
    + '<span class="ins-lead-ctx">' + esc(t('card.recurring.perMonth', { countLabel: view.countLabel })) + '</span></p>'
    + (view.active.length ? table(view.active, false) : '')
    + (view.stopped.length ? '<details class="ins-disc" data-dobra="insights.recorrencias.parados"><summary>'
      + esc(t('card.recurring.stopped', { count: view.stopped.length }))
      + '</summary>' + table(view.stopped, true) + '</details>' : '');
}

const OUTLIERS_TOOLTIP = t('card.outliers.tooltip');

/** @param {any} payload @returns {string} */
function _outliersBody(payload) {
  var view = Model.buildOutliersView(payload);
  var note = view.fixedNote ? '<p class="dtable-note text-note ins-note">' + esc(view.fixedNote) + '</p>' : '';
  if (view.empty) return emptyState(t('card.outliers.empty')) + note;
  var cols = '--cols:calc(10ch + 1em) minmax(0,1fr) var(--ins-value-width);--cols-sm:minmax(0,1fr) var(--ins-value-width);--cols-lg:calc(10ch + 1em) minmax(0,1fr) var(--ins-value-width)';
  return '<p class="ins-lead"><strong class="ins-lead-val num">' + esc(view.countLabel) + '</strong>'
    + '<span class="ins-lead-ctx">' + esc(view.windowLabel) + '</span></p>'
    + _txnTable(view.top, cols, { label: t('card.outliers.caption') })
    + (view.rest.length ? '<details class="ins-disc" data-dobra="insights.fora-do-padrao.demais"><summary>'
      + esc(t('card.outliers.more', { count: view.rest.length })) + '</summary>'
      + _txnTable(view.rest, cols, { label: t('card.outliers.captionOther') }) + '</details>' : '')
    + note;
}

const SPEND_FREE_TOOLTIP = t('card.spendfree.tooltip');

/** @param {any} payload @returns {string} */
function _spendFreeBody(payload) {
  var view = Model.buildSpendFreeView(payload);
  if (!view.configured) {
    return emptyState(t('card.spendfree.empty'))
      + '<p class="dtable-note text-note"><a href="/configuracao">' + esc(t('card.spendfree.reviewCategories')) + '</a></p>';
  }
  return '<p class="ins-lead"><strong class="ins-lead-val num">' + esc(view.leadLabel) + '</strong>'
    + '<span class="ins-lead-ctx">' + esc(view.contextLabel) + '</span></p>'
    + '<dl class="ins-kv">' + view.rows.map(function (row) {
      return '<div class="kv-row"><dt class="kv-lbl">' + esc(row.label) + '</dt><dd class="kv-val num">'
        + esc(row.value) + (row.tooltip ? '<span class="ins-sub">' + esc(row.tooltip) + '</span>' : '') + '</dd></div>';
    }).join('') + '</dl>'
    + (view.hasCategoryIssues ? '<p class="dtable-note text-note ins-note">' + esc(t('card.spendfree.categoryIssues'))
      + ' <a href="/configuracao">' + esc(t('card.spendfree.review')) + '</a></p>' : '');
}

const DEBT_RESERVE_SLOT = 'ins-divida-reserva';
/** Estado da simulação: vive só nesta página e some ao sair. */
let _debtSim = { open: false, amount: 0 };
/** O que foi digitado no simulador, como está: a releitura do card o devolve. */
let _debtTyped = /** @type {string|null} */ (null);

/** @param {any} step @returns {string} */
function _debtStepHtml(step) {
  var status = step.status.label
    ? '<span class="ins-dr-status' + (step.status.kind ? ' ins-dr-status--' + step.status.kind : '') + '">'
      + (step.status.kind === 'feito' ? '<svg class="ins-dr-check" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.5l4.5-5"/></svg>' : '')
      + '<span>' + esc(step.status.label) + '</span></span>' : '';
  var marker = step.num === null
    ? '<span class="ins-dr-num ins-dr-num--never" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M3.8 12.2 12.2 3.8"/></svg></span>'
    : '<span class="ins-dr-num" aria-hidden="true">' + step.num + '</span>';
  var meter = step.meter
    ? '<div class="meter ins-dr-meter" role="img" aria-label="' + esc(step.meter.label) + '">'
      + '<div class="meter-seg ins-dr-meter-base" style="left:0;width:' + step.meter.basePct.toFixed(2) + '%"></div>'
      + '<div class="meter-seg ins-dr-meter-add" style="left:' + step.meter.basePct.toFixed(2) + '%;width:'
      + step.meter.addPct.toFixed(2) + '%"></div></div>' : '';
  return '<div class="ins-dr-marker">' + marker + '</div><div class="ins-dr-main">'
    + '<div class="ins-dr-head"><h3 class="ins-dr-title">' + esc(step.title) + '</h3>' + status + '</div>'
    + step.items.map(function (item) {
      return '<div class="ins-dr-item"><span class="ins-dr-item-name">' + esc(item.name) + '</span>'
        + '<span class="ins-dr-item-val num prv">' + esc(item.amountLabel) + '</span>'
        + '<span class="ins-sub ins-dr-item-detail text-note"'
        + (item.rateTooltip ? ' data-tooltip="' + esc(item.rateTooltip) + '"' : '')
        + '>' + esc(item.detail) + '</span></div>';
    }).join('')
    + meter
    + (step.meta ? '<p class="ins-sub ins-dr-meta text-note">' + esc(step.meta) + '</p>' : '')
    + (step.note ? '<p class="ins-dr-note">' + esc(step.note) + '</p>' : '')
    + (step.exception ? '<div class="ins-dr-exception"><p class="ins-dr-exception-title">' + esc(step.exception.title)
      + '</p><p class="ins-dr-note">' + esc(step.exception.text) + '</p></div>' : '')
    + '</div>';
}

/** @param {any} step */
function _debtStepClass(step) {
  return 'ins-dr-step' + (step.status.kind === 'agora' ? ' is-now' : '')
    + (step.status.kind === 'recebe' ? ' is-receiving' : '') + (step.muted ? ' is-muted' : '');
}

/** Escada: passos numerados numa lista ordenada; "Não antecipar" fora dela.
 * @param {any} view */
function _debtStepsHtml(view) {
  var ordered = view.steps.filter(function (step) { return step.num !== null; });
  var never = view.steps.filter(function (step) { return step.num === null; });
  return '<ol class="ins-dr-steps">' + ordered.map(function (step) {
    return '<li class="' + _debtStepClass(step) + '">' + _debtStepHtml(step) + '</li>';
  }).join('') + '</ol>'
    + never.map(function (step) {
      return '<div class="' + _debtStepClass(step) + '">' + _debtStepHtml(step) + '</div>';
    }).join('');
}

/** @param {any} view */
function _debtChipsHtml(view) {
  return view.chips.map(function (chip) {
    return '<button type="button" class="chip-tog" data-dr-amount="' + chip.value + '" aria-pressed="'
      + (chip.selected ? 'true' : 'false') + '">' + esc(chip.label) + '</button>';
  }).join('');
}

/** Barras de custo anual + tabela Recomendado × Só juro. @param {any} sim */
function _debtCompareHtml(sim) {
  var mark = sim.yieldPct === null ? ''
    : '<div class="ins-dr-yield" style="left:' + sim.yieldPct.toFixed(2) + '%"></div>';
  var bars = '<div class="ins-dr-bars" role="img" aria-label="' + esc(sim.ariaLabel) + '">'
    + sim.bars.map(function (bar) {
      return '<div class="ins-dr-bar-row"><div class="ins-dr-bar-name"><span>' + esc(bar.name) + '</span>'
        + '<span class="ins-dr-kind">' + esc(bar.kindLabel) + '</span></div>'
        + '<div class="ins-dr-bar-track"><div class="ins-dr-bar" style="width:' + bar.widthPct.toFixed(2) + '%"></div>' + mark + '</div>'
        + '<span class="ins-dr-bar-val num">' + esc(bar.rateLabel) + '</span></div>';
    }).join('') + '</div>';
  var legend = '<div class="ins-dr-legend"><span><i class="ins-dr-swatch"></i>'
    + esc(t('card.debt.legendDebt')) + '</span>'
    + (sim.yieldLabel ? '<span><i class="ins-dr-swatch ins-dr-swatch--line"></i>' + esc(sim.yieldLabel) + '</span>' : '')
    + '</div>';
  // `.prv` vai num span: no `td` ele vira inline-block e tira a célula da tabela.
  var cell = function (text, cls) {
    return '<td class="num' + (cls ? ' ' + cls : '') + '"><span class="prv">' + esc(text) + '</span></td>';
  };
  var table = '<table class="ins-dr-table"><caption>' + esc(sim.caption) + '</caption>'
    + '<thead><tr><th scope="col">' + esc(t('card.debt.tableDestination')) + '</th>'
    + '<th scope="col" class="num ins-dr-rec">' + esc(t('card.debt.tableRecommended')) + '</th>'
    + '<th scope="col" class="num">' + esc(t('card.debt.tableInterestOnly')) + '</th></tr></thead><tbody>'
    + sim.rows.map(function (row) {
      return '<tr' + (row.differs ? ' class="is-diff"' : '') + '><th scope="row">' + esc(row.label) + '</th>'
        + cell(row.rec, 'ins-dr-rec') + cell(row.pure) + '</tr>';
    }).join('')
    + sim.totals.map(function (row, index) {
      return '<tr class="ins-dr-total' + (index === 0 ? ' is-first' : '') + '"><th scope="row">' + esc(row.label) + '</th>'
        + cell(row.rec, 'ins-dr-rec') + cell(row.pure) + '</tr>';
    }).join('') + '</tbody></table>';
  return '<section class="ins-dr-compare" aria-label="' + esc(t('card.debt.compareAria')) + '">'
    + '<h3 class="ins-dr-compare-title">' + esc(t('card.debt.compareTitle')) + '</h3>'
    + '<p class="ins-sub">' + esc(t('card.debt.compareSubtitle')) + '</p>'
    + legend + bars + table + '<p class="ins-dr-verdict text-note">' + esc(sim.verdict) + '</p></section>';
}

// O que a simulação aberta manda para empréstimos; o link "Ver impacto no caixa" leva à Projeção.
var _debtImpact = [];

/** Resultado da simulação aberta. @param {any} view */
function _debtResultHtml(view) {
  _debtImpact = view.sim ? view.sim.impact || [] : [];
  if (!view.sim) {
    return '<p class="ins-sub">' + esc(t('card.debt.simIntro')) + '</p>';
  }
  var sim = view.sim;
  var kv = function (label, value) {
    return '<div class="kv-row"><dt class="kv-lbl">' + esc(label) + '</dt><dd class="kv-val num prv">' + esc(value) + '</dd></div>';
  };
  return '<dl class="ins-kv ins-dr-summary">' + kv(t('card.debt.resultSaved'), sim.savedLabel)
    + kv(t('card.debt.resultFreed'), sim.freedLabel)
    + (sim.reserveLabel ? kv(t('card.debt.resultReserve'), sim.reserveLabel) : '')
    + (sim.leftLabel ? kv(t('card.debt.resultLeft'), sim.leftLabel) : '') + '</dl>'
    // A Projeção recebe a dívida e o valor em memória (`CenarioModel.handoff`), nunca na URL.
    + (sim.impact && sim.impact.length ? '<p class="ins-sub"><a class="page-jump" href="/forecast" data-dr-impact>'
      + esc(t('card.debt.impactLink')) + '<svg class="link-chev" aria-hidden="true"><use href="#chev-icon"/></svg></a></p>' : '')
    + _debtCompareHtml(sim);
}

/** "Como é calculado" por seção: título, parágrafos e lista (ordenada na escada).
 * @param {any} payload @returns {string} */
function _debtMethodHtml(payload) {
  return '<div class="ins-method-body">' + Model.buildDebtReserveMethod(payload).map(function (section) {
    var tag = section.ordered ? 'ol' : 'ul';
    return '<div class="ins-method-section"><h3>' + esc(section.title) + '</h3>'
      + section.paragraphs.map(function (text) { return '<p class="ins-method-text">' + esc(text) + '</p>'; }).join('')
      + (section.items.length ? '<' + tag + ' class="ins-method-list">' + section.items.map(function (item) {
        return '<li>' + esc(item) + '</li>';
      }).join('') + '</' + tag + '>' : '')
      + '</div>';
  }).join('') + '</div>';
}

/** @param {any} payload @returns {string} */
function _debtReserveBody(payload) {
  var view = Model.buildDebtReserveView(payload, _debtSim);
  var note = view.reserveMissing ? '<p class="dtable-note text-note ins-note">'
    + esc(payload.reserveNotConfigured ? Locale.t('pillars.notConfigured') : t('card.debt.reserveMissing'))
    + ' <a href="/configuracao?aba=contas">' + esc(t('card.debt.reserveLink')) + '</a></p>' : '';
  if (view.empty) {
    return emptyState(t('card.debt.empty')) + (payload.reserveNotConfigured ? note : '');
  }
  return '<p class="ins-sub ins-dr-intro">' + esc(t('card.debt.intro')) + '</p>'
    + '<div class="ins-dr-ladder" data-dr-ladder>' + _debtStepsHtml(view) + '</div>' + note
    + '<details class="ins-disc ins-dr-sim" data-dr-sim data-dobra="insights.reserva-divida.simulador"'
    + (_debtSim.open ? ' open' : '') + '>'
    + '<summary>' + esc(t('card.debt.simSummary')) + ' <span class="ins-dr-sim-hint">'
    + esc(t('card.debt.simHint')) + '</span></summary>'
    + '<div class="ins-dr-sim-body"><label class="ins-dr-label" for="ins-dr-valor">'
    + esc(t('card.debt.simLabel')) + '</label>'
    + '<div class="cfg-input-wrap ins-dr-field"><span class="cfg-unit">R$</span>'
    + '<input id="ins-dr-valor" class="cfg-input ins-dr-input" type="text" inputmode="numeric" autocomplete="off" '
    + 'placeholder="0" value="' + esc(_debtTyped ?? view.amountText) + '"></div>'
    + '<div class="ins-dr-chips" data-dr-chips>' + _debtChipsHtml(view) + '</div>'
    + '<div class="ins-dr-result" data-dr-result aria-live="polite">' + _debtResultHtml(view) + '</div></div>'
    + '</details>';
}

/**
 * Atualiza os atalhos no lugar: recriar os botões tirava o foco do teclado de
 * quem acabava de escolher um. Só quando a lista muda os botões são refeitos.
 * @param {Element} chips @param {any} view
 */
function _syncDebtChips(chips, view) {
  var buttons = Array.from(chips.querySelectorAll('[data-dr-amount]'));
  var same = buttons.length === view.chips.length && buttons.every(function (button, index) {
    return button.getAttribute('data-dr-amount') === String(view.chips[index].value);
  });
  if (!same) {
    var focused = document.activeElement && chips.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-dr-amount') : null;
    chips.innerHTML = _debtChipsHtml(view);
    var again = focused === null ? null : chips.querySelector('[data-dr-amount="' + focused + '"]');
    if (again) /** @type {HTMLElement} */ (again).focus({ preventScroll: true });
    return;
  }
  buttons.forEach(function (button, index) {
    var chip = view.chips[index];
    button.setAttribute('aria-pressed', chip.selected ? 'true' : 'false');
    if (button.textContent !== chip.label) button.textContent = chip.label;
  });
}

/** Digitar ou escolher um valor redesenha escada, atalhos e resultado — nunca o
 * campo, que perderia o foco e o cursor. */
function _repaintDebtSim() {
  var el = document.getElementById(DEBT_RESERVE_SLOT);
  var payload = (_cardState.get(DEBT_RESERVE_SLOT) || {}).payload;
  if (!el || !payload) return;
  var view = Model.buildDebtReserveView(payload, _debtSim);
  var ladder = el.querySelector('[data-dr-ladder]');
  var chips = el.querySelector('[data-dr-chips]');
  var result = el.querySelector('[data-dr-result]');
  if (ladder) {
    ladder.innerHTML = _debtStepsHtml(view);
    prepareTooltipTargets(ladder);
  }
  if (chips) _syncDebtChips(chips, view);
  if (result) result.innerHTML = _debtResultHtml(view);
}

/** @param {Event} event */
function _debtSimInput(event) {
  var target = /** @type {HTMLInputElement} */ (event.target);
  if (!target || target.id !== 'ins-dr-valor') return;
  _debtTyped = target.value;
  _debtSim = { open: _debtSim.open, amount: Model.parseSimAmount(target.value) };
  _repaintDebtSim();
}

/** `toggle` não borbulha: o ouvinte fica na captura do conteúdo. @param {Event} event */
function _debtSimToggle(event) {
  var target = /** @type {HTMLDetailsElement} */ (event.target);
  if (!target || !target.matches || !target.matches('[data-dr-sim]')) return;
  if (target.open === _debtSim.open) return;
  _debtSim = { open: target.open, amount: _debtSim.amount };
  _repaintDebtSim();
}

/** @param {Element} button */
function _debtSimPick(button) {
  _debtSim = { open: _debtSim.open, amount: Number(button.getAttribute('data-dr-amount')) || 0 };
  var input = /** @type {HTMLInputElement|null} */ (document.getElementById('ins-dr-valor'));
  _debtTyped = null;
  _repaintDebtSim();
  var view = Model.buildDebtReserveView((_cardState.get(DEBT_RESERVE_SLOT) || {}).payload, _debtSim);
  if (input) input.value = view.amountText;
}

/** Cards que não pertencem a mês nenhum; cada um carrega, falha e se
 * recupera sozinho — um endpoint fora não derruba os outros. A ordem da lista é
 * a ordem do DOM em web/partials/insights.html (custo · dívida ou Reserva ·
 * fora do padrão · dias sem gasto · recorrentes): a carga é paralela, mas quem
 * começa primeiro — e é retomado primeiro em _refreshAll — é quem aparece primeiro. */
const CARDS = /** @type {const} */ ([
  { slot: 'ins-custo-dinheiro', key: 'custo-dinheiro', url: '/api/insights/custo-do-dinheiro', title: t('card.money.title'),
    tooltip: MONEY_COST_TOOLTIP, render: _moneyCostBody,
    failure: t('card.money.failure') },
  { slot: DEBT_RESERVE_SLOT, key: 'reserva-divida', url: '/api/insights/divida-ou-reserva', title: t('card.debt.title'),
    method: _debtMethodHtml, render: _debtReserveBody,
    failure: t('card.debt.failure') },
  { slot: 'ins-fora-do-padrao', key: 'fora-do-padrao', url: '/api/insights/fora-do-padrao', title: t('card.outliers.title'),
    tooltip: OUTLIERS_TOOLTIP, render: _outliersBody,
    failure: t('card.outliers.failure') },
  { slot: 'ins-dias-sem-gasto', key: 'dias-sem-gasto', url: '/api/insights/dias-sem-gasto', title: t('card.spendfree.title'),
    tooltip: SPEND_FREE_TOOLTIP, render: _spendFreeBody,
    failure: t('card.spendfree.failure') },
  { slot: 'ins-recorrencias', key: 'recorrencias', url: '/api/insights/recorrencias', title: t('card.recurring.title'),
    tooltip: RECURRING_TOOLTIP, render: _recurringBody,
    failure: t('card.recurring.failure') },
]);

/** @typedef {typeof CARDS[number]['url']} CardUrl */
/** @typedef {import('./data-contract').DataSuccess<CardUrl | '/api/insights/finais-de-semana'>} InsightPayload */

/**
 * O guardado serve enquanto a janela dele vale. Depois da meia-noite, com o
 * servidor ao alcance, vai à rede: dado de ontem não aparece como em andamento.
 * Fora de alcance o guardado serve mesmo vencido — o banner já diz a data dele.
 * @param {InsightPayload | import('./data-contract').DataFailure} payload
 */
function _insightUsable(payload) {
  return Boolean(payload && payload.ok) && Date.now() < Date.parse(/** @type {InsightPayload} */ (payload).nextRefreshAt);
}

/**
 * @param {typeof CARDS[number] & {tooltip?: string,
 *   method?: (payload: import('./data-contract').DataSuccess<CardUrl>) => string}} card
 */
async function loadCard(card) {
  const el = document.getElementById(card.slot);
  if (!el) return;
  const state = _cardState.get(card.slot) || { generation: 0, payload: null };
  _cardState.set(card.slot, state);
  const generation = ++state.generation;
  const meta = { key: card.key, title: card.title, tooltip: card.tooltip, headingLevel: /** @type {2} */ (2) };
  /** @param {import('./data-contract').DataSuccess<typeof card.url>} payload */
  const paint = (payload) => {
    state.payload = payload;
    keepViewState(el, () => {
      el.innerHTML = _insightCard({ ...meta, body: card.render(payload),
        methodHtml: card.method ? card.method(payload) : undefined });
    });
    _settleCard(el);
    _scheduleRefresh();
  };
  // Releitura: o card desenhado fica até o dado novo chegar.
  if (!state.payload) {
    el.innerHTML = chartCardEmpty({ ...meta, tooltip: undefined, msg: t('card.loading'), state: 'loading' });
  }
  try {
    const result = await cachedFetch(card.url, {
      usable: _insightUsable,
      onUpdate: (fresh) => { if (generation === state.generation && fresh.ok) paint(fresh); },
    });
    if (!result.data || !result.data.ok) throw new Error(card.failure);
    if (generation !== state.generation) return;
    paint(result.data);
  } catch {
    if (generation !== state.generation) return;
    state.payload = null;
    el.innerHTML = _insightCard({ ...meta, body: emptyState(card.failure)
      + '<button type="button" class="ins-retry" data-card-retry="' + esc(card.slot) + '">'
      + esc(t('card.retry')) + '</button>' });
    prepareTooltipTargets(el);
  }
}

// ─── ATUALIZAÇÃO À MEIA-NOITE ────────────────────────────────────────────────

/** Coluna do assunto de cada card, na ordem de `CARDS`. */
const HOME_COLUMN = [0, 0, 1, 1, 1];

/** Com duas colunas, redistribui os cards pela altura para não sobrar buraco;
 * em uma coluna volta à ordem de leitura. Só muda ao terminar uma carga ou ao
 * trocar o número de colunas: abrir um detalhe não move card. */
function _balanceGrid() {
  var grid = insContent && insContent.querySelector('.ins-grid');
  if (!grid) return;
  var columns = grid.querySelectorAll(':scope > .ins-column');
  var sections = CARDS.map(function (card) { return document.getElementById(card.slot); });
  if (columns.length !== 2 || sections.some(function (section) { return !section; })) return;
  _columnCount = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
  var plan = _columnCount === 2
    ? Model.balanceColumns(sections.map(function (s) { return s.getBoundingClientRect().height; }),
      HOME_COLUMN, parseFloat(getComputedStyle(columns[0]).rowGap) || 0)
    : HOME_COLUMN;
  var focused = /** @type {HTMLElement|null} */ (document.activeElement);
  [0, 1].forEach(function (column) {
    sections.filter(function (_section, i) { return plan[i] === column; }).forEach(function (section, at) {
      if (columns[column].children[at] !== section) {
        columns[column].insertBefore(section, columns[column].children[at] || null);
      }
    });
  });
  if (focused && focused !== document.activeElement && grid.contains(focused)) {
    focused.focus({ preventScroll: true });
  }
}

/** Observa a grade: o número de colunas segue a largura disponível. */
function _watchGrid() {
  var grid = insContent && insContent.querySelector('.ins-grid');
  if (!grid || !window.ResizeObserver) return;
  _gridObserver = new ResizeObserver(function () {
    var count = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    if (_columnCount && count !== _columnCount) _balanceGrid();
  });
  _gridObserver.observe(grid);
}

/** Carrega os cards e, na primeira vez com todos na tela, equilibra as colunas.
 * A releitura não move card: o bloco aberto continua onde estava. */
function _loadCards() {
  return Promise.all(CARDS.map(loadCard)).then(function () { if (!_columnCount) _balanceGrid(); });
}

/** Payloads carregados: o de ontem não pode ser servido depois da meia-noite. */
function _payloads() {
  return [_weekendPayload].concat(CARDS.map(function (card) {
    return (_cardState.get(card.slot) || {}).payload;
  }));
}

function _refreshAll() {
  return Promise.all([loadWeekends(), _loadCards()]);
}

function _scheduleRefresh() {
  clearTimeout(_refreshTimer);
  var times = _payloads().filter(Boolean).map(function (payload) { return Date.parse(payload.nextRefreshAt); });
  if (!times.length) return;
  var delay = Math.min.apply(null, times) - Date.now();
  if (delay > 0) _refreshTimer = setTimeout(_refreshAll, delay + 1000);
}

function _visibility() {
  if (document.visibilityState !== 'visible') return;
  var stale = _payloads().some(function (payload) {
    return !payload || Date.now() >= Date.parse(payload.nextRefreshAt);
  });
  if (stale) _refreshAll();
}

function _pageClick(event) {
  var pageButton = event.target.closest('[data-ins-page]');
  if (pageButton) { _changeTablePage(pageButton); return; }
  var amountButton = event.target.closest('[data-dr-amount]');
  if (amountButton) { _debtSimPick(amountButton); return; }
  // Sem `return`: quem navega é o roteador; aqui só vai o que a Projeção abre.
  if (event.target.closest('[data-dr-impact]')) window.CenarioModel.handoff = _debtImpact.slice();
  if (event.target.closest('[data-weekend-retry]')) { loadWeekends(); return; }
  var retry = event.target.closest('[data-card-retry]');
  if (!retry) return;
  var card = CARDS.find(function (item) { return item.slot === retry.getAttribute('data-card-retry'); });
  if (card) loadCard(card);
}

async function loadWeekends() {
  if (!insWeekends) return;
  const generation = ++_weekendGeneration;
  if (!insWeekends.querySelector('.ins-weekend-layout')) {
    Charts.destroyChart(_weekendChart);
    _weekendChart = null;
    insWeekends.innerHTML = chartCardEmpty({ ...WEEKEND_CARD, tooltip: undefined,
      msg: t('card.weekend.loading'), state: 'loading' });
  }
  /** @param {any} payload */
  const paint = (payload) => {
    keepViewState(insWeekends, () => _renderWeekends(payload));
    _scheduleRefresh();
    // O gráfico monta em separado: a API respondida não espera o Chart.js, e a
    // falha dele não derruba média, seletor e tabelas.
    if (_weekendView) _mountWeekendChart(_weekendView, _weekendCardToken);
  };
  try {
    const result = await cachedFetch('/api/insights/finais-de-semana', {
      usable: _insightUsable,
      onUpdate: (fresh) => { if (generation === _weekendGeneration && fresh.ok) paint(fresh); },
    });
    if (!result.data || !result.data.ok) throw new Error('Resposta indisponível');
    if (generation !== _weekendGeneration) return;
    paint(result.data);
  } catch {
    if (generation !== _weekendGeneration) return;
    _weekendPayload = null;
    _weekendView = null;
    _weekendCardToken++;
    _renderHead(null);
    insWeekends.innerHTML = _insightCard({ ...WEEKEND_CARD,
      body: emptyState(t('card.weekend.failure'))
        + '<button type="button" class="ins-retry" data-weekend-retry>'
        + esc(t('card.retry')) + '</button>',
    });
  }
}

// ─── INIT / TEARDOWN (Pages registry) ────────────────────────────────────────

/**
 * @param {HTMLElement} _root
 */
function initInsights(_root) {
  insLoading  = document.getElementById('ins-loading');
  insError    = document.getElementById('ins-error');
  insContent  = document.getElementById('ins-content');
  insHead     = document.getElementById('ins-head');
  insWeekends = document.getElementById('ins-finais-semana');
  if (insContent) {
    insContent.addEventListener('change', _weekendChange);
    insContent.addEventListener('click', _pageClick);
    insContent.addEventListener('input', _debtSimInput);
    insContent.addEventListener('toggle', _debtSimToggle, true);
  }
  document.addEventListener('visibilitychange', _visibility);
  initTooltip();
  prepareTooltipTargets(document);
  initPullToRefresh(document.getElementById('db-scroll'), _refreshAll);
  // Cada card tem o próprio carregando e o próprio erro: a estrutura aparece já.
  revealContent({ loading: insLoading, error: insError, content: insContent, head: insHead });
  _watchGrid();
  var weekends = loadWeekends();
  _loadCards();
  return weekends;
}

function teardownInsights() {
  _weekendGeneration++;
  _weekendCardToken++;
  if (_gridObserver) _gridObserver.disconnect();
  _gridObserver = null;
  _columnCount = 0;
  _cardState.forEach(function (state) { state.generation++; });
  _cardState.clear();
  _tableRows.clear();
  clearTimeout(_refreshTimer);
  _refreshTimer = null;
  document.removeEventListener('visibilitychange', _visibility);
  if (insContent) {
    insContent.removeEventListener('change', _weekendChange);
    insContent.removeEventListener('click', _pageClick);
    insContent.removeEventListener('input', _debtSimInput);
    insContent.removeEventListener('toggle', _debtSimToggle, true);
  }
  _debtSim = { open: false, amount: 0 };
  _debtTyped = null;
  Charts.destroyChart(_weekendChart);
  _weekendChart = null;
  _weekendView = null;
  _weekendPayload = null;
  _weekendSelected = null;
  insWeekends = null;
  insLoading = insError = insContent = insHead = null;
}

// ─── PAGES REGISTRY ──────────────────────────────────────────────────────────

window.Pages = window.Pages || {};
window.Pages['insights'] = {
  init: initInsights,
  teardown: teardownInsights,
  prefetch: function () {
    return Promise.all(/** @type {(CardUrl | '/api/insights/finais-de-semana')[]} */ (['/api/insights/finais-de-semana']).concat(CARDS.map(function (card) { return card.url; }))
      .map(function (url) { return cachedFetch(url); }));
  },
};
}());
