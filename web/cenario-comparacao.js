/* cenario-comparacao.js — o card "Comparação" da Projeção: gráfico do caixa no
 * fim de cada mês, tabela de indicadores e o caixa mês a mês. As colunas e linhas vêm
 * de web/cenario-comparacao-model.js; aqui só o DOM. */
/* global esc, fmtBRL, fmtSigned, fmtDayMonth */
(function () {
  'use strict';

  var Model = window.CenarioComparacaoModel;
  var Charts = window.Charts;
  /** Abaixo desta largura de gráfico o fim da linha leva só a letra. */
  var NARROW_CHART = 560;
  var LABEL_ROOM = 190;
  var LABEL_GAP = 14;
  var MORE_KEYS = ['income', 'expense', 'contributions', 'transfers', 'interest'];
  var TIPS = ['lowest', 'credit', 'transfers', 'interest'];

  var chart = null;
  /** Recolhíveis abertos, mantidos enquanto a página redesenha. */
  var open = { more: false, months: false };

  function t(key, values) { return window.Locale.t('forecast:compare.' + key, values || {}); }
  function month(ym) { return window.ForecastModel.monthWithYear(ym); }

  function columnName(column) { return column.letter ? column.name : t('current'); }

  /** Letra com a cor da alternativa; a situação atual não tem. */
  function badge(column) {
    return column.letter ? '<span class="fc-cmp-badge" data-alt="' + esc(column.letter)
      + '" aria-hidden="true">' + esc(column.letter.toUpperCase()) + '</span>' : '';
  }

  function note(text, extra) {
    return '<span class="fc-cmp-note' + (extra || '') + '">' + esc(text) + '</span>';
  }

  function creditHtml(state) {
    if (state.kind === 'none') return '<span class="fc-cmp-value">' + esc(t('creditNever')) + '</span>';
    var text = state.kind === 'exhausted' ? t('creditExhausted')
      : t('creditEnds', { when: state.kind === 'date' ? fmtDayMonth(state.date)
        : month(state.month.ym) });
    return '<span class="pill pill--sm pill--bad">' + esc(text) + '</span>';
  }

  function valueHtml(key, cell) {
    if (cell.credit) return creditHtml(cell.credit);
    if (cell.value === null) {
      return '<span class="fc-cmp-value">—</span>' + [].concat(cell.reason).map(function (reason) {
        return note(t('reason.' + reason));
      }).join('');
    }
    var text = key === 'interest' ? fmtBRL(cell.value) : fmtSigned(cell.value);
    return '<span class="fc-cmp-value num">' + esc(text) + '</span>';
  }

  var TONES = { good: ' val-pos', bad: ' val-neg' };

  function cellHtml(key, cell) {
    var html = valueHtml(key, cell);
    if (key === 'lowest' && cell.value !== null) {
      html += note(cell.date ? t('on', { date: fmtDayMonth(cell.date) }) : t('today'));
    }
    (cell.partial || []).forEach(function (partial) { html += note(t('partial.' + partial)); });
    return html + deltaHtml(cell.delta);
  }

  function deltaHtml(delta) {
    var html = '';
    if (!delta) return html;
    return html + note(delta.tone === 'same' ? t('same') : fmtSigned(delta.value, { plus: true }),
      ' num' + (TONES[delta.tone] || ''));
  }

  function rowLabel(key, months) {
    var last = months.length ? month(months[months.length - 1].ym) : '';
    var label = esc(t('row.' + key, { month: last }));
    if (TIPS.indexOf(key) < 0) return label;
    return label + ' <span class="fc-cmp-tip" data-tooltip="' + esc(t('tip.' + key))
      + '" aria-label="' + esc(t('help', { name: t('row.' + key) })) + '">?</span>';
  }

  /** Os valores de uma linha, um por coluna. */
  function cellsHtml(key, cells, columns) {
    return cells.map(function (cell, i) {
      return '<td role="cell"><span class="fc-cmp-col" aria-hidden="true">' + badge(columns[i])
        + esc(columnName(columns[i])) + '</span><span class="fc-cmp-data">'
        + cellHtml(key, cell) + '</span></td>';
    }).join('');
  }

  function headHtml(corner, columns) {
    return '<thead role="rowgroup"><tr role="row">' + corner + columns.map(function (column) {
      return '<th scope="col" role="columnheader">' + badge(column) + esc(columnName(column)) + '</th>';
    }).join('') + '</tr></thead>';
  }

  /** Uma linha da tabela. No estreito vira bloco, e cada valor repete o nome da
   * coluna; os papéis ARIA mantêm a semântica de tabela com `display` trocado. */
  function rowHtml(row, columns, months) {
    return '<tr role="row" class="fc-cmp-row--' + row.key + '"><th scope="row" role="rowheader">'
      + rowLabel(row.key, months) + '</th>' + cellsHtml(row.key, row.cells, columns) + '</tr>';
  }

  /** `name` é o recolhível (`more` ou `months`), também a chave do texto. */
  function toggleHtml(name) {
    return '<button type="button" class="fc-cmp-toggle fc-cmp-toggle--' + name + '" data-cmp="' + name
      + '" aria-expanded="' + open[name] + '" aria-controls="fc-cmp-' + name + '">' + esc(t(name))
      + ' <span class="link-chev" aria-hidden="true">›</span></button>';
  }

  function monthsHtml(model, columns) {
    var rows = model.monthly.map(function (row) {
      return '<tr role="row"><th scope="row" role="rowheader">' + esc(month(row.ym)) + '</th>'
        + cellsHtml('cash', row.cells, columns) + '</tr>';
    }).join('');
    return toggleHtml('months') + '<div id="fc-cmp-months"' + (open.months ? '' : ' hidden')
      + '><table class="fc-cmp-table fc-cmp-monthly" role="table"><caption class="sr-only">'
      + esc(t('monthsCaption')) + '</caption>'
      + headHtml('<th scope="col" role="columnheader">' + esc(t('month')) + '</th>', columns)
      + '<tbody role="rowgroup">' + rows + '</tbody></table></div>';
  }

  function tableHtml(model, columns, months) {
    var group = function (rows) {
      return rows.map(function (row) { return rowHtml(row, columns, months); }).join('');
    };
    var isMore = function (row) { return MORE_KEYS.indexOf(row.key) >= 0; };
    return '<table class="fc-cmp-table" role="table"><caption class="sr-only">' + esc(t('tableCaption'))
      + '</caption>' + headHtml('<td role="cell"></td>', columns) + '<tbody role="rowgroup">'
      + group(model.rows.filter(function (row) { return !isMore(row); }))
      + '</tbody><tbody role="rowgroup" id="fc-cmp-more" class="fc-cmp-more' + (open.more ? ' is-open' : '')
      + '">' + group(model.rows.filter(isMore)) + '</tbody></table>'
      + toggleHtml('more');
  }

  function legendHtml(columns) {
    return '<ul class="fc-cmp-legend">' + columns.map(function (column) {
      return '<li>' + (column.letter ? badge(column) : '<span class="fc-cmp-dash" aria-hidden="true">'
        + '</span>') + esc(columnName(column)) + '</li>';
    }).join('') + '</ul>';
  }

  /** O que o gráfico mostra, por extenso: o fim e o ponto mais baixo de cada linha. */
  function summary(model, columns, months) {
    return model.series.map(function (serie, i) {
      var points = serie.values.map(function (value, j) { return { value: value, j: j }; })
        .filter(function (point) { return Number.isFinite(point.value); });
      if (!points.length) return t('summaryEmpty', { name: columnName(columns[i]) });
      var last = points[points.length - 1];
      var low = points.reduce(function (a, b) { return b.value < a.value ? b : a; });
      return t('summaryLine', { name: columnName(columns[i]),
        end: Charts.moneyText(last.value / 100), endMonth: month(months[last.j].ym),
        low: Charts.moneyText(low.value / 100), lowMonth: month(months[low.j].ym) });
    }).join(' ');
  }

  var CHART_GAPS = { balance: 'chartUnavailable', budget: 'chartUnavailableBudget',
    data: 'chartUnavailableData' };

  function chartHtml(model, columns, months) {
    var html = '<p class="text-note">' + esc(t('chartTitle')) + '</p>';
    if (model.gap) return html + '<p class="fc-cmp-note">' + esc(t(CHART_GAPS[model.gap])) + '</p>';
    return html + '<div class="fc-cmp-chart"><canvas role="img" aria-label="' + esc(t('chartAria'))
      + '" aria-describedby="fc-cmp-summary"></canvas></div><p id="fc-cmp-summary" class="sr-only">'
      + esc(summary(model, columns, months)) + '</p>' + legendHtml(columns);
  }

  function warningsHtml(model) {
    return model.warnings.map(function (item) {
      return '<p class="fc-cen-warn">' + esc(t('warning', { name: item.name, count: item.count,
        total: item.total })) + '</p>';
    }).join('');
  }

  function fit(ctx, text, width) {
    if (ctx.measureText(text).width <= width) return text;
    var chars = Array.from(text);
    while (chars.length && ctx.measureText(chars.join('') + '…').width > width) chars.pop();
    return chars.join('') + '…';
  }

  /** Ponto e nome (ou letra) no fim de cada linha, sem um nome sobre o outro. */
  function endLabels(columns, colors) {
    return {
      id: 'fcCompareLabels',
      beforeLayout: function (c) {
        c.options.layout.padding.right = c.width < NARROW_CHART ? 20 : LABEL_ROOM;
      },
      afterDatasetsDraw: function (c) {
        var ends = [];
        c.data.datasets.forEach(function (set, i) {
          var j = set.data.findLastIndex(function (v) { return v !== null; });
          if (j >= 0) ends.push({ i: i, point: c.getDatasetMeta(i).data[j] });
        });
        var narrow = c.width < NARROW_CHART;
        var ys = Model.spreadLabels(ends.map(function (end) { return end.point.y; }),
          { gap: LABEL_GAP, min: c.chartArea.top, max: c.chartArea.bottom });
        var ctx = c.ctx;
        ctx.save();
        ctx.font = '700 ' + Charts.chartFont().size + 'px ' + Charts.chartFont().family;
        ctx.textBaseline = 'middle';
        ends.forEach(function (end, k) {
          var column = columns[end.i];
          ctx.fillStyle = colors[end.i];
          ctx.beginPath();
          ctx.arc(end.point.x, end.point.y, 3, 0, Math.PI * 2);
          ctx.fill();
          var letter = column.letter ? column.letter.toUpperCase() : '';
          var text = narrow ? letter : (letter ? letter + ' · ' + column.name : t('currentShort'));
          ctx.fillStyle = Charts.chartColors().text;
          ctx.fillText(fit(ctx, text, LABEL_ROOM - 12), end.point.x + 8, ys[k]);
        });
        ctx.restore();
      },
    };
  }

  function draw(canvas, model, columns, months) {
    var c = Charts.chartColors();
    var colors = columns.map(function (column) {
      return column.letter ? Charts.cssVar('--alt-' + column.letter) : c.muted;
    });
    chart = new window.Chart(canvas, {
      type: 'line',
      plugins: [endLabels(columns, colors)],
      data: {
        labels: window.ForecastModel.seriesLabels(months.map(function (m) { return m.ym; })),
        datasets: model.series.map(function (serie, i) {
          return { label: columnName(columns[i]),
            data: serie.values.map(function (v) { return v === null ? null : v / 100; }),
            borderColor: colors[i], backgroundColor: colors[i], borderWidth: 2,
            borderDash: serie.letter ? [] : [6, 4], pointRadius: months.length > 1 ? 0 : 3,
            pointHitRadius: 12, tension: 0 };
        }),
      },
      options: Charts.defaultOptions({
        // O card é redesenhado a cada mudança: sem animar as linhas desde o zero.
        animation: false,
        layout: { padding: { top: 8, right: LABEL_ROOM } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          // O nome vem do usuário: vai como texto para o canvas, nunca como HTML.
          tooltip: { callbacks: { label: function (ctx) {
            return ctx.dataset.label + ': ' + Charts.money(ctx.raw);
          } } },
        },
      }),
    });
  }

  function destroy() {
    Charts.destroyChart(chart);
    chart = null;
  }

  function clear(slot) {
    destroy();
    slot.innerHTML = '';
    slot.hidden = true;
  }

  /** @param {HTMLElement} slot
   * @param {{columns: any[]|null, months: any[], period: string, base: string}} input
   *   sem `columns`, só o convite a fazer a primeira mudança */
  function render(slot, input) {
    var focused = slot.contains(document.activeElement)
      && document.activeElement.getAttribute('data-cmp');
    destroy();
    slot.hidden = false;
    var head = '<div class="rpt-hd"><h2 class="rpt-title">'
      + esc(t('title', { period: input.period, base: input.base })) + '</h2></div>';
    if (!input.columns) {
      slot.innerHTML = head + '<p class="text-note">' + esc(t('empty')) + '</p>';
      return;
    }
    var model = Model.build(input.columns), columns = input.columns, months = input.months;
    slot.innerHTML = head + chartHtml(model, columns, months) + warningsHtml(model)
      + tableHtml(model, columns, months) + monthsHtml(model, columns)
      + '<p class="fc-cmp-foot text-note">' + esc(t('footer')) + '</p>';
    var canvas = slot.querySelector('canvas');
    if (canvas && window.Chart) draw(canvas, model, columns, months);
    var again = focused && slot.querySelector('[data-cmp="' + focused + '"]');
    if (again) /** @type {HTMLElement} */ (again).focus();
  }

  function onClick(event) {
    var button = event.target.closest && event.target.closest('[data-cmp]');
    if (!button) return;
    var name = button.getAttribute('data-cmp');
    open[name] = !open[name];
    button.setAttribute('aria-expanded', String(open[name]));
    if (name === 'months') event.currentTarget.querySelector('#fc-cmp-months').hidden = !open[name];
    else event.currentTarget.querySelector('.fc-cmp-more').classList.toggle('is-open', open[name]);
  }

  const api = { render: render, clear: clear, onClick: onClick };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CenarioComparacao = api;
}());
