/* tags.js — página Tags: catálogo do período, relatório da tag escolhida e
   gerenciamento do cadastro. Números vêm prontos do servidor (motor do
   Pergunte); a página só formata e desenha. */
(function () {
'use strict';
// @ts-check

var Charts = window.Charts;
var Model = window.TagsModel.createForLocale(window.Locale);
var t = function (key, params) { return window.Locale.t('tags:' + key, params || {}); };
var f = window.Locale.fmt;

/** @type {any} */ var els = {};
/** @type {ReturnType<typeof createPageLoader>|null} */ var _loader = null;
/** @type {{render: (month: string) => void, destroy: () => void}|null} */ var _nav = null;
var viewMonth = todayMonth();
var _detailToken = 0;
  /** Consulta do detalhe pedido por último. */
  var _detailUrl = '';
/** @type {any} */ var _catalogo = null;
/** @type {any} */ var _detail = null;
/** @type {any} */ var _form = null;
var _selectedTag = '';
var _showHidden = false;
var _term = '';
/** @type {any} */ var _catChart = null;
/** @type {any} */ var _monthChart = null;
var _searchTimer = 0;

function periodOf(month) { return Model.periodForMonth(month, todayISO()); }

/** @param {string} month @returns {`/api/tags?${string}`} */
function catalogoUrl(month) {
  var range = periodOf(month);
  return '/api/tags?from=' + encodeURIComponent(range.from) + '&to=' + encodeURIComponent(range.to) + '&ocultas=1';
}

function resumoUrl(tag, month) {
  var range = periodOf(month);
  return '/api/tags/resumo?from=' + encodeURIComponent(range.from) + '&to=' + encodeURIComponent(range.to)
    + '&tag=' + encodeURIComponent(tag);
}

function show(el, visible) { if (el) el.hidden = !visible; }

function canWrite() { return typeof apiJson === 'function'; }

/** Motivo curto de erro da rota, sem vazar o corpo cru. @param {any} error */
function errorText(error, fallback) {
  var code = error && (error.apiError || error.code || error.message);
  if (code === 'duplicate_tag') return t('errors.duplicate');
  if (code === 'invalid_tag') return t('errors.invalidTag');
  if (code === 'invalid_color') return t('errors.invalidColor');
  if (code === 'tag_changed') return t('errors.changed');
  if (code === 'sdk_busy' || code === 'tick_in_progress') return t('errors.busy');
  if (code === 'partial_write') {
    var body = (error && error.body) || {};
    if (body.syncPending) return t('errors.pending', { count: body.alterados || 0 });
    return t('errors.partial', { count: body.alterados || 0 });
  }
  return fallback;
}

function chipHtml(item) {
  var color = item.color ? ' style="' + (item.registered ? 'background:' : 'border-color:') + esc(item.color) + '"' : '';
  var cls = 'tags-chip' + (item.registered ? '' : ' tags-chip--notes') + (item.hidden ? ' tags-chip--hidden' : '');
  return '<span class="' + cls + '"><span class="tags-dot"' + color + '></span><span class="tags-chip-name">'
    + esc(item.tag) + '</span>' + (item.hidden ? '<span class="tags-hidden-mark">' + esc(t('list.hidden')) + '</span>' : '') + '</span>';
}

// ─── LISTA ──────────────────────────────────────────────────────────────────

function rowHtml(item) {
  var money = Model.costView(item.net);
  var active = Model.tagKeyOf(item.tag) === Model.tagKeyOf(_selectedTag);
  var partialTip = item.partial ? t('partial', { count: item.missingAmount || 0 }) : '';
  return '<button type="button" class="tags-row' + (active ? ' is-active' : '') + '"'
    + ' data-tag="' + esc(item.tag) + '"' + (active ? ' aria-current="true"' : '')
    + (partialTip ? ' data-tooltip="' + esc(partialTip) + '"' : '') + '>'
    + chipHtml(item)
    + '<span class="tags-row-count">' + (item.transactionCount || 0) + '</span>'
    + '<span class="tags-row-val ' + money.cls + '">'
    + esc(money.text) + (item.partial ? '<sup class="tags-row-partial" aria-hidden="true">†</sup>' : '') + '</span></button>';
}

function visibleTags() {
  return Model.visibleTags(_catalogo ? _catalogo.tags : [], { showHidden: _showHidden, term: _term });
}

function renderFoot() {
  if (!els.listFoot) return;
  if (!_catalogo) { els.listFoot.innerHTML = ''; return; }
  var buttons = [];
  if (_catalogo.unregisteredCount > 0) {
    buttons.push('<button type="button" class="tags-foot-btn" data-action="register-first">'
      + esc(t('list.unregistered', { count: _catalogo.unregisteredCount })) + '</button>');
  }
  if (_catalogo.untaggedCount > 0) {
    buttons.push('<span class="tags-foot-note">' + esc(t('list.untagged', { count: _catalogo.untaggedCount })) + '</span>');
  }
  if (visibleTags().some(function (item) { return item.partial; })) {
    buttons.push('<span class="tags-foot-legend">' + esc(t('partialLegend')) + '</span>');
  }
  els.listFoot.innerHTML = buttons.join('');
}

function renderList() {
  if (!els.list || !_catalogo) return;
  var rows = visibleTags();
  els.list.innerHTML = rows.length ? rows.map(rowHtml).join('')
    : '<p class="tags-list-empty">' + esc(t('empty.noSearch')) + '</p>';
  if (typeof prepareTooltipTargets === 'function') prepareTooltipTargets(els.list);
  renderFoot();
}

function renderExcludes() {
  if (!els.excluded) return;
  var groups = (_catalogo && _catalogo.excluded && _catalogo.excluded.groups) || [];
  var count = reason => groups.filter(item => item.reason === reason).reduce(function (sum, item) { return sum + item.count; }, 0);
  var transfers = count('transferencias');
  var offBudget = count('fora-do-orcamento');
  var usd = count('usd');
  if (!transfers && !offBudget && !usd) { els.excluded.hidden = true; return; }
  els.excluded.hidden = false;
  els.excluded.textContent = t('excluded', { transferencias: transfers, fora: offBudget, usd: usd });
}

function renderEmpty(kind) {
  if (!els.empty) return;
  if (!kind) { els.empty.hidden = true; els.empty.innerHTML = ''; show(els.layout, true); return; }
  els.empty.hidden = false;
  if (kind === 'no-tags') {
    els.empty.innerHTML = '<div class="card tags-empty-card"><h2 class="tags-empty-title">' + esc(t('empty.noTagsTitle')) + '</h2>'
      + '<p class="tags-empty-body">' + esc(t('empty.noTagsBody')) + '</p></div>';
    if (!_form) show(els.layout, false);
    return;
  }
  els.empty.innerHTML = '<div class="card tags-empty-card"><p class="tags-empty-body">' + esc(t('empty.noTransactions')) + '</p></div>';
  show(els.layout, true);
}

function selectTag(tag, mobile) {
  _selectedTag = tag;
  _form = null;
  _detail = null;
  renderList();
  if (els.layout) els.layout.classList.toggle('tags-layout--detail', !!mobile);
  loadDetail(tag);
}

/** @param {any} payload */
function renderCatalogo(payload, month) {
  _catalogo = payload;
  if (els.title) els.title.textContent = t('page.titleRange', { period: Model.periodLabel(payload.coverage || periodOf(month || viewMonth)) });
  renderExcludes();
  var rows = visibleTags();
  if (!_selectedTag) {
    var active = rows.filter(function (item) { return (item.transactionCount || 0) > 0; })
      .sort(function (a, b) { return (b.transactionCount || 0) - (a.transactionCount || 0); })[0];
    if (active) _selectedTag = active.tag;
  }
  var selected = Model.selectionOf(rows, _selectedTag);
  _selectedTag = selected ? selected.tag : '';
  renderEmpty(Model.emptyKind(payload));
  renderList();
  revealContent({ loading: els.loading, content: els.content, head: els.head });
  if (!selected) {
    _detail = null;
    if (!_form && els.detail) els.detail.innerHTML = '';
    return;
  }
  loadDetail(_selectedTag);
}

// ─── DETALHE ────────────────────────────────────────────────────────────────

function partialHtml(detail) {
  return detail.partial
    ? '<p class="tags-partial">' + esc(t('partial', { count: detail.missingAmount || 0 })) + '</p>' : '';
}

function detailActions(detail) {
  var actions = [];
  if (!detail.tag.registered) actions.push('<button type="button" class="btn btn--primary" data-action="register">' + esc(t('detail.register')) + '</button>');
  else {
    actions.push('<button type="button" class="btn btn--ghost" data-action="edit">' + esc(t('detail.edit')) + '</button>');
    actions.push('<button type="button" class="btn btn--ghost" data-action="rename">' + esc(t('detail.rename')) + '</button>');
    actions.push('<button type="button" class="btn btn--ghost" data-action="toggle-hidden">'
      + esc(detail.tag.hidden ? t('detail.show') : t('detail.hide')) + '</button>');
  }
  // TODO(tags): trocar busca textual (`q=#tag`) pelo parâmetro do filtro exato
  // de tags quando a tela de Transações publicar o filtro.
  var link = '/transacoes?mes=' + encodeURIComponent(viewMonth) + '&q=' + encodeURIComponent('#' + detail.tag.tag);
  actions.push('<a class="btn btn--ghost" href="' + esc(link) + '" data-action="view">' + esc(t('detail.viewTransactions')) + '</a>');
  if (detail.tag.registered) actions.push('<button type="button" class="btn btn--danger" data-action="delete">' + esc(t('detail.delete')) + '</button>');
  return actions.join('');
}

function metricCards(detail) {
  var expense = Model.amountView('expense', detail.expenses);
  var income = Model.amountView('income', detail.income);
  var other = Model.otherTagsText(detail.otherTags);
  var cards = Model.grossCards(detail);
  return '<div class="tags-cards">'
    + (cards.expenses ? '<article class="card tags-card"><span class="tags-card-label">' + esc(t('detail.expenses')) + '</span>'
      + '<strong class="tags-card-val ' + expense.cls + '">' + esc(expense.text) + '</strong></article>' : '')
    + (cards.income ? '<article class="card tags-card"><span class="tags-card-label" data-tooltip="' + esc(t('detail.incomeTip')) + '">'
      + esc(t('detail.income')) + '</span><strong class="tags-card-val ' + income.cls + '">' + esc(income.text) + '</strong></article>' : '')
    + '<article class="card tags-card"><span class="tags-card-label">' + esc(t('detail.countCard')) + '</span>'
    + '<strong class="tags-card-val">' + (detail.tag.transactionCount || 0) + '</strong></article>'
    + '<article class="card tags-card"><span class="tags-card-label" data-tooltip="' + esc(t('detail.alsoTip')) + '">'
    + esc(t('detail.also')) + '</span><strong class="tags-card-val">' + (detail.otherTags.count || 0) + '</strong>'
    + '<span class="tags-card-sub">' + esc(other) + '</span></article></div>';
}

function detailHtml(detail) {
  var net = Model.costView(detail.net);
  var meta = Model.detailMeta(detail);
  var status = esc(detail.tag.registered ? t('detail.registered') : t('detail.unregistered'));
  return '<button type="button" class="btn btn--ghost tags-back" data-action="back">← ' + esc(t('detail.back')) + '</button>'
    + '<div class="tags-detail-head"><div>' + chipHtml(detail.tag)
    + '<span class="tags-status">' + status + '</span>'
    + (detail.tag.description ? '<p class="tags-desc">' + esc(detail.tag.description) + '</p>' : '')
    + '</div><div class="tags-detail-actions">' + detailActions(detail) + '</div></div>'
    + '<div class="card tags-hero"><p class="tags-kpi-label" data-tooltip="' + esc(t('detail.netTip')) + '">' + esc(t('detail.netCost')) + '</p>'
    + '<p class="tags-kpi-val ' + net.cls + '" data-tooltip="' + esc(t('detail.netTip')) + '">' + esc(net.text) + '</p>'
    + '<p class="tags-kpi-meta"><span>' + esc(meta.count) + '</span>'
    + (meta.dates ? '<span aria-hidden="true">·</span><span data-tooltip="' + esc(t('detail.metaTip')) + '">' + esc(meta.dates) + '</span>' : '')
    + '</p>' + partialHtml(detail) + '</div>'
    + metricCards(detail)
    + '<div class="tags-charts"><div id="tags-cat-card"></div><div id="tags-month-card"></div></div>';
}

function renderDetail(detail) {
  _detail = detail;
  if (!els.detail) return;
  els.detail.classList.remove('is-loading');
  // Formulário aberto: o detalhe só atualiza o estado, para não apagar o que
  // o usuário já digitou enquanto a resposta do resumo estava pendente.
  if (_form) return;
  keepViewState(els.detail, function () { els.detail.innerHTML = detailHtml(detail); });
  if (typeof prepareTooltipTargets === 'function') prepareTooltipTargets(els.detail);
  renderCategoryChart(detail); renderMonthChart(detail);
}

function renderDetailError(error) {
  if (!els.detail) return;
  els.detail.classList.remove('is-loading');
  // Formulário aberto: não troca o DOM nem perde o que foi digitado.
  if (_form) return;
  els.detail.innerHTML = '<div class="card tags-detail-error"><p>' + esc(errorText(error, t('errors.detail'))) + '</p>'
    + '<button type="button" class="btn btn--ghost" data-action="retry-detail">'
    + esc(window.Locale.t('common:actions.retry')) + '</button></div>';
}

function loadDetail(tag) {
  if (!tag || !els.detail) return;
  var token = ++_detailToken;
  // Recarga com formulário aberto: mantém o DOM (e o que foi digitado); a
  // resposta atualiza _detail e o formulário fecha sobre o estado novo.
  // Releitura do mesmo detalhe: ele fica na tela até a resposta.
  var shown = _detailUrl === resumoUrl(tag, viewMonth) && els.detail.querySelector('.tags-hero');
  _detailUrl = resumoUrl(tag, viewMonth);
  if (!_form && !shown) {
    els.detail.classList.add('is-loading');
    els.detail.innerHTML = '<button type="button" class="btn btn--ghost tags-back" data-action="back">← '
      + esc(t('detail.back')) + '</button>'
      + '<div class="card skel-card" style="height:180px"><div class="skel" style="height:100%;border-radius:6px"></div></div>';
  }
  apiJson(resumoUrl(tag, viewMonth))
    .then(function (json) {
      if (token !== _detailToken) return;
      renderDetail(json);
    })
    .catch(function (error) {
      if (token !== _detailToken) return;
      if (error && error.name === 'AbortError') return;
      renderDetailError(error);
    });
}

// ─── GRÁFICOS ───────────────────────────────────────────────────────────────

function yearsOf(rows) {
  return (rows || []).map(function (row) { return Number(String(row.label).slice(0, 4)); });
}

function renderCategoryChart(detail) {
  var host = document.getElementById('tags-cat-card');
  if (!host) return;
  Charts.destroyChart(_catChart); _catChart = null;
  var rows = (detail.byCategory || []).filter(function (row) { return row.amount !== null && row.amount !== 0; });
  if (!rows.length) {
    host.innerHTML = chartCardEmpty({ title: t('charts.byCategory'), tooltip: t('charts.categoryAria'), msg: t('charts.empty') });
    return;
  }
  var labels = rows.map(function (row) { return row.label || t('charts.noCategory'); });
  var values = rows.map(function (row) { return row.amount / 100; });
  host.innerHTML = chartCard({
    title: t('charts.byCategory'), canvasId: 'tags-cat-canvas', ariaLabel: t('charts.categoryAria'),
    summary: rows.map(function (row, i) { return { label: labels[i], value: f.fmtBRL(row.amount) }; }),
  });
  var canvas = document.getElementById('tags-cat-canvas');
  if (!canvas || !window.Chart) return;
  var c = Charts.chartColors();
  _catChart = new window.Chart(canvas, {
    type: 'bar',
    data: { labels: labels, datasets: [{ data: values, borderRadius: 4, maxBarThickness: 30,
      backgroundColor: values.map(function (value) { return Charts.alpha(value >= 0 ? c.red : c.green, 0.7); }) }] },
    options: Charts.defaultOptions({
      indexAxis: 'y',
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { color: c.border }, ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick(), maxTicksLimit: 4 } },
        y: { grid: { display: false }, ticks: { color: c.muted, font: Charts.chartFont() } },
      },
    }),
  });
}

function renderMonthChart(detail) {
  var host = document.getElementById('tags-month-card');
  if (!host) return;
  Charts.destroyChart(_monthChart); _monthChart = null;
  var rows = detail.byMonth || [];
  var withValue = rows.filter(function (row) { return row.amount !== null; });
  if (!withValue.length) {
    host.innerHTML = chartCardEmpty({ title: t('charts.byMonth'), tooltip: t('charts.monthAria'), msg: t('charts.empty') });
    return;
  }
  var labels = rows.map(function (row) { return f.monthLabel(String(row.label).slice(0, 7), 'short'); });
  var values = rows.map(function (row) { return row.amount === null ? null : row.amount / 100; });
  host.innerHTML = chartCard({
    title: t('charts.byMonth'), canvasId: 'tags-month-canvas', ariaLabel: t('charts.monthAria'),
    summary: rows.map(function (row, i) { return { label: labels[i], value: row.amount === null ? null : f.fmtBRL(row.amount) }; }),
  });
  var canvas = document.getElementById('tags-month-canvas');
  if (!canvas || !window.Chart) return;
  var c = Charts.chartColors();
  _monthChart = new window.Chart(canvas, {
    type: 'bar',
    plugins: [Charts.yearBoundaryPlugin(yearsOf(rows))],
    data: { labels: labels, datasets: [{ data: values, borderRadius: 4,
      backgroundColor: values.map(function (value) { return value !== null && value < 0 ? Charts.alpha(c.green, 0.7) : Charts.alpha(c.red, 0.7); }) }] },
    options: Charts.defaultOptions({
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 } },
        y: { grid: { color: c.border }, ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick() } },
      },
    }),
  });
}

// ─── FORMULÁRIO ─────────────────────────────────────────────────────────────

function formHtml() {
  var mode = _form.mode;
  var create = mode === 'create';
  var rename = mode === 'rename';
  var titles = { create: 'detail.createTitle', edit: 'detail.editTitle', rename: 'detail.renameTitle', register: 'detail.registerTitle' };
  var title = t(titles[mode] || titles.register);
  var name = create || rename
    ? '<label class="tags-field"><span>' + esc(t('detail.name')) + '</span><input id="tags-form-name" class="trx-search" type="text" maxlength="100" required autocomplete="off" value="' + esc(rename ? _form.tag : '') + '" placeholder="' + esc(t('detail.nameHint')) + '"></label>'
    : '<p class="tags-form-fixed"><span>' + esc(t('detail.name')) + '</span><strong>#' + esc(_form.tag) + '</strong></p>';
  var hint = rename
    ? '<p class="tags-form-hint">' + esc(t('detail.renameHint', { tag: _form.tag })) + '</p>'
    : (create ? '' : '<p class="tags-form-hint">' + esc(t('detail.nameHint')) + '</p>');
  var color = rename ? '' : '<div class="tags-field"><span>' + esc(t('detail.color')) + '</span>'
    + '<label class="tags-color"><input id="tags-form-color" type="color" value="' + esc(_form.color || '#6f8bfa') + '"'
    + (_form.hasColor ? '' : ' disabled') + '>'
    + '<input id="tags-form-no-color" type="checkbox"' + (_form.hasColor ? '' : ' checked') + '> ' + esc(t('detail.noColor')) + '</label></div>';
  var description = rename ? '' : '<label class="tags-field"><span>' + esc(t('detail.description')) + '</span>'
    + '<textarea id="tags-form-desc" class="tags-textarea" maxlength="280" rows="3" placeholder="' + esc(t('detail.descriptionHint')) + '">' + esc(_form.description) + '</textarea></label>';
  return '<button type="button" class="btn btn--ghost tags-back" data-action="back">← ' + esc(t('detail.back')) + '</button>'
    + '<form class="card tags-form" id="tags-form" novalidate>'
    + '<h2 class="tags-form-title">' + esc(title) + '</h2>'
    + name + hint + color + description
    + '<p class="tags-form-error" id="tags-form-error" role="alert" hidden></p>'
    + '<div class="tags-form-actions"><button type="button" class="btn btn--ghost" data-action="back">' + esc(t('detail.cancel')) + '</button>'
    + '<button type="submit" class="btn btn--primary" id="tags-form-save">' + esc(t('detail.save')) + '</button></div>'
    + '</form>';
}

function openForm(mode, tag) {
  _form = { mode: mode, tag: tag || '', id: null, color: '#6f8bfa', hasColor: false, description: '' };
  if (tag && mode !== 'create') {
    var view = Model.formFromTag(tag);
    _form = { mode: mode, tag: view.tag, id: view.id, color: view.color, hasColor: view.hasColor, description: view.description };
  }
  if (els.detail) els.detail.innerHTML = formHtml();
}

function formError(message) {
  var box = document.getElementById('tags-form-error');
  if (!box) return;
  box.hidden = false;
  box.textContent = message;
}

function saveButton(busy) {
  var button = /** @type {HTMLButtonElement|null} */ (document.getElementById('tags-form-save'));
  if (!button) return;
  button.disabled = busy;
  button.textContent = busy ? t('detail.saving') : t('detail.save');
}

function submitForm() {
  if (!_form || !canWrite()) return;
  var submitted = _form;
  var mode = submitted.mode;
  var nameEl = /** @type {HTMLInputElement|null} */ (document.getElementById('tags-form-name'));
  var colorEl = /** @type {HTMLInputElement|null} */ (document.getElementById('tags-form-color'));
  var noColorEl = /** @type {HTMLInputElement|null} */ (document.getElementById('tags-form-no-color'));
  var descEl = /** @type {HTMLTextAreaElement|null} */ (document.getElementById('tags-form-desc'));
  if (mode === 'rename') {
    var novo = nameEl ? nameEl.value.trim() : '';
    if (!novo || /[#\s]/.test(novo)) { formError(t('errors.invalidTag')); return; }
    submitRename(submitted, novo);
    return;
  }
  var tag = mode === 'create' ? (nameEl ? nameEl.value.trim() : '') : submitted.tag;
  if (!tag || /[#\s]/.test(tag)) { formError(t('errors.invalidTag')); return; }
  var color = noColorEl && noColorEl.checked ? null : (colorEl ? colorEl.value : null);
  var body = mode === 'edit'
    ? { id: submitted.id, color: color, description: descEl ? descEl.value.trim() : '' }
    : { tag: tag, color: color, description: descEl ? descEl.value.trim() : '' };
  var url = mode === 'edit' ? '/api/tags/editar' : '/api/tags';
  saveButton(true);
  apiJson(url, { method: 'POST', body: body, requireOk: true })
    .then(function () {
      // O modo vem do formulário enviado: Cancelar ou trocar de linha durante
      // a requisição não pode impedir a confirmação nem a recarga do catálogo.
      showToast(t(mode === 'edit' ? 'detail.updated' : 'detail.created'), 'ok');
      return afterWrite(submitted);
    })
    .catch(function (error) {
      if (error && error.name === 'AbortError') return;
      if (_form !== submitted) { showToast(errorText(error, t('errors.save')), 'error'); return; }
      formError(errorText(error, t('errors.save')));
      saveButton(false);
    });
}

/** Renomear muda o nome e as notas; recarrega o catálogo já na tag nova. */
function submitRename(submitted, nome) {
  saveButton(true);
  apiJson('/api/tags/renomear', { method: 'POST', body: { id: submitted.id, nome: nome }, requireOk: true })
    .then(function (json) {
      _selectedTag = json.tag || nome;
      // Falha, sync pendente ou ocorrência residual nas notas: o cadastro
      // continua com o nome antigo, então o aviso diz quantos lançamentos
      // mudaram e repetir conclui o resto sem duplicar.
      if (json.syncPending || json.restantes > 0) showToast(t('errors.pending', { count: json.alterados || 0 }), 'error');
      else if (json.falhas > 0) showToast(t('errors.partial', { count: json.alterados || 0 }), 'error');
      else showToast(t('detail.renamed', { count: json.alterados || 0 }), 'ok');
      return afterWrite(submitted);
    })
    .catch(function (error) {
      if (error && error.name === 'AbortError') return;
      if (_form !== submitted) { showToast(errorText(error, t('errors.save')), 'error'); return; }
      formError(errorText(error, t('errors.save')));
      saveButton(false);
    });
}

// ─── ESCRITAS ───────────────────────────────────────────────────────────────

/** @param {any} [form] formulário enviado; só fecha se ainda for o atual */
function afterWrite(form) {
  if (!form || _form === form) _form = null;
  if (typeof invalidateFinancialCache === 'function') return invalidateFinancialCache().then(function () { return loadAll(viewMonth); });
  return loadAll(viewMonth);
}

function toggleHidden() {
  if (!_detail || !_detail.tag.registered || !canWrite()) return;
  var hidden = !_detail.tag.hidden;
  apiJson('/api/tags/editar', { method: 'POST', body: { id: _detail.tag.id, hidden: hidden }, requireOk: true })
    .then(function () { showToast(t(hidden ? 'detail.hiddenDone' : 'detail.shownDone'), 'ok'); return afterWrite(); })
    .catch(function (error) { if (error && error.name !== 'AbortError') showToast(errorText(error, t('errors.save')), 'error'); });
}

/** Diálogo de excluir com a opção de tirar a tag também das notas. @param {any} tag @param {number} count */
function askDelete(tag, count) {
  var box = document.createElement('div');
  var text = document.createElement('p');
  text.className = 'tags-delete-text';
  text.textContent = t('detail.deleteBody', { tag: tag.tag });
  box.appendChild(text);
  // A opção de limpar as notas fica disponível mesmo com contagem local zero:
  // outra sessão pode ter aplicado a tag e o sync só aparece na escrita.
  var label = document.createElement('label');
  label.className = 'tags-delete-extra';
  var check = document.createElement('input');
  check.type = 'checkbox';
  check.id = 'tags-delete-notes';
  var caption = document.createElement('span');
  caption.textContent = count > 0 ? t('detail.deleteAlso', { count: count }) : t('detail.deleteAlsoZero');
  label.appendChild(check);
  label.appendChild(caption);
  box.appendChild(label);
  return confirmDialog({
    title: t('detail.deleteTitle'),
    body: box,
    confirmLabel: t('detail.deleteConfirm'),
    danger: true,
  }).then(function (accepted) {
    if (!accepted) return null;
    var tambem = !!(check && check.checked);
    return apiJson('/api/tags/excluir', {
      method: 'POST', body: { id: tag.id, tambemDasTransacoes: tambem }, requireOk: true,
    }).then(function (json) {
      showToast(tambem ? t('detail.deletedNotes', { count: json.alterados || 0 }) : t('detail.deleted'), 'ok');
      return afterWrite();
    });
  });
}

function removeTag() {
  if (!_detail || !_detail.tag.registered || !canWrite()) return;
  var tag = _detail.tag;
  // A contagem do diálogo é de todo o histórico: excluir o cadastro sem a opção
  // deixa as notas como estão; com a opção, todas precisam ser reescritas.
  apiJson('/api/tags/contagem?tag=' + encodeURIComponent(tag.tag))
    .then(function (json) { return askDelete(tag, Math.max(0, Number(json.count) || 0)); })
    .catch(function (error) { if (error && error.name !== 'AbortError') showToast(errorText(error, t('errors.delete')), 'error'); });
}

// ─── EVENTOS ────────────────────────────────────────────────────────────────

function onListClick(event) {
  var button = event.target.closest('[data-tag]');
  if (button) { selectTag(button.getAttribute('data-tag'), true); return; }
  if (event.target.closest('[data-action="register-first"]')) {
    var first = visibleTags().find(function (item) { return !item.registered; });
    if (first) { selectTag(first.tag, true); openForm('register', first); }
  }
}

function onDetailClick(event) {
  var action = event.target.closest('[data-action]');
  if (!action) return;
  var name = action.getAttribute('data-action');
  if (name === 'back') {
    var wasForm = !!_form;
    _form = null;
    if (wasForm) {
      if (_detail) renderDetail(_detail);
      else {
        if (els.layout) els.layout.classList.remove('tags-layout--detail');
        if (els.detail) els.detail.innerHTML = '';
      }
      return;
    }
    if (els.layout) els.layout.classList.remove('tags-layout--detail');
    if (_detail) renderDetail(_detail);
    else if (els.detail) els.detail.innerHTML = '';
    return;
  }
  if (name === 'edit' && _detail) openForm('edit', _detail.tag);
  else if (name === 'rename' && _detail) openForm('rename', _detail.tag);
  else if (name === 'register' && _detail) openForm('register', _detail.tag);
  else if (name === 'toggle-hidden') toggleHidden();
  else if (name === 'delete') removeTag();
  else if (name === 'retry-detail') loadDetail(_selectedTag);
}

function onDetailSubmit(event) {
  if (event.target && event.target.id === 'tags-form') {
    event.preventDefault();
    submitForm();
  }
}

function onDetailInput(event) {
  if (event.target && event.target.id === 'tags-form-no-color') {
    var color = /** @type {HTMLInputElement|null} */ (document.getElementById('tags-form-color'));
    if (color) color.disabled = event.target.checked;
  }
}

function onSearch() {
  clearTimeout(_searchTimer);
  _searchTimer = window.setTimeout(function () {
    _term = els.search ? els.search.value : '';
    renderList();
    var rows = visibleTags();
    var selected = Model.selectionOf(rows, _selectedTag);
    if (!selected) {
      _selectedTag = ''; _detail = null;
      if (els.detail) els.detail.innerHTML = '';
      return;
    }
    if (Model.tagKeyOf(selected.tag) !== Model.tagKeyOf(_selectedTag)) selectTag(selected.tag, false);
  }, 120);
}

function onHiddenToggle() {
  _showHidden = !!(els.hiddenToggle && els.hiddenToggle.checked);
  renderList();
  var selected = Model.selectionOf(visibleTags(), _selectedTag);
  if (!selected) {
    _selectedTag = ''; _detail = null;
    if (els.detail) els.detail.innerHTML = '';
    return;
  }
  if (Model.tagKeyOf(selected.tag) !== Model.tagKeyOf(_selectedTag)) selectTag(selected.tag, false);
}

// ─── CARGA ──────────────────────────────────────────────────────────────────

function loadAll(month) {
  viewMonth = month || viewMonth;
  if (!_loader) return Promise.resolve();
  return _loader.load(catalogoUrl(viewMonth), {
    onData: function (json) { renderCatalogo(json, viewMonth); },
    retry: function () { return loadAll(viewMonth); },
  }).then(function () { if (_nav) _nav.render(viewMonth); });
}

function initTags() {
  els = {
    loading: document.getElementById('tags-loading'),
    error: document.getElementById('tags-error'),
    content: document.getElementById('tags-content'),
    layout: document.getElementById('tags-layout'),
    empty: document.getElementById('tags-empty'),
    list: document.getElementById('tags-list'),
    listFoot: document.getElementById('tags-list-foot'),
    detail: document.getElementById('tags-detail'),
    head: document.getElementById('tags-head'),
    title: document.getElementById('tags-title'),
    search: /** @type {HTMLInputElement|null} */ (document.getElementById('tags-search')),
    hiddenToggle: /** @type {HTMLInputElement|null} */ (document.getElementById('tags-hidden')),
    excluded: document.getElementById('tags-excluded'),
    newButton: document.getElementById('tags-new'),
  };
  initScrollShadow(els.content);
  _loader = createPageLoader({
    loading: function () { return els.loading; }, error: function () { return els.error; }, content: function () { return els.content; },
  });
  viewMonth = getViewMonth();
  _term = '';
  _showHidden = false;
  _selectedTag = '';
  _form = null;
  if (els.list) els.list.addEventListener('click', onListClick);
  if (els.detail) {
    els.detail.addEventListener('click', onDetailClick);
    els.detail.addEventListener('submit', onDetailSubmit);
    els.detail.addEventListener('input', onDetailInput);
  }
  if (els.search) els.search.addEventListener('input', onSearch);
  if (els.hiddenToggle) els.hiddenToggle.addEventListener('change', onHiddenToggle);
  if (els.newButton) els.newButton.addEventListener('click', function () {
    show(els.layout, true);
    if (els.layout) els.layout.classList.add('tags-layout--detail');
    openForm('create');
  });
  _nav = mountMonthChrome({
    mountEl: document.getElementById('tags-nav-mount'),
    scrollEl: document.getElementById('db-scroll'),
    month: viewMonth,
    urlsFor: function (month) { return [catalogoUrl(month)]; },
    onMonth: function (month) { return loadAll(month); },
    onRefresh: function () { return loadAll(viewMonth); },
  });
  initTooltip();
  var ready = typeof Charts.ensureChartJs === 'function' ? Charts.ensureChartJs().catch(function () { /* sem gráfico: os cards ficam vazios */ }) : Promise.resolve();
  return ready.then(function () { return loadAll(viewMonth); });
}

function teardownTags() {
  // Invalida a geração do catálogo: uma resposta atrasada desta visita não pode
  // sobrescrever o `els`/`viewMonth` da próxima. O detalhe já sobe o token abaixo.
  if (_loader) _loader.invalidate();
  _loader = null;
  if (_nav) _nav.destroy();
  _nav = null;
  _detailToken++;
  _detailUrl = '';
  Charts.destroyChart(_catChart); _catChart = null;
  Charts.destroyChart(_monthChart); _monthChart = null;
  els = {};
  _catalogo = null; _detail = null; _form = null;
}

window.Pages = window.Pages || {};
window.Pages['tags'] = { init: initTags, teardown: teardownTags };
})();
