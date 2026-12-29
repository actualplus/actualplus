/* transacoes.js — página de transações. Depende de app.js (esc, fmtBRL, etc.). */
(function () {
'use strict';
// @ts-check

/** @type {HTMLElement|null} */ let trxLoading  = null;
/** @type {HTMLElement|null} */ let trxError    = null;
/** @type {HTMLElement|null} */ let trxContent  = null;
/** @type {HTMLElement|null} */ let trxHead     = null;
/** @type {HTMLElement|null} */ let trxList     = null;
/** @type {HTMLElement|null} */ let trxUncat    = null;
/** @type {HTMLElement|null} */ let trxPayee    = null;
/** @type {HTMLElement|null} */ let trxMeli     = null;
/** @type {HTMLElement|null} */ let trxRevisar  = null;
/** @type {MutationObserver|null} */ let _revisarObserver = null;

const context = Locale;
const TrxModel = window.TransacoesModel.createForLocale(context);
const Charts = /** @type {any} */ (window).Charts;
const tr = (key, values) => context.t('transacoes:' + key, values);
const htmlMessage = (key, values) => esc(tr(key, values));

let viewMonth = todayMonth();
/** Mês em andamento segundo o servidor: é dele a revisão; o relógio do navegador pode divergir.
 * @type {string|null} */
let _serverMonth = null;
const PAGE_SIZE = 50;
/** Página aberta da lista (base 0). Filtro, busca, recorte e mês voltam à primeira; edição mantém. */
let _page = 0;
let _mountGen = 0;
const _loader = createPageLoader({
  loading: () => trxLoading, error: () => trxError, content: () => trxContent,
});
const _reviewGen = { category: 0, payee: 0 };
const _operationGen = { category: 0, payee: 0 };
const _operationLock = { category: null, payee: null };
/** @type {{ render: (month: string) => void, destroy: () => void } | null} */ let _trxNav = null;
/** @type {Array} */ let _txns = [];
/** Identidade imutável de cada entrega; só a revisão atual pode publicar.
 * @typedef {{mount:number, gen:number, revision:number, month:string, range:Readonly<{de:string, ate:string}>|null}} LoadContext */
let _loadGen = 0;
/** @type {{context:LoadContext, status:'carregando'|'completo'|'parcial'|'erro'|'superado'}|null} */
let _delivery = null;
/** @typedef {{context:LoadContext, json:TransacoesData, base:any[], order:string[], extras:Map<string,any[]>, missing:Set<string>}} RangeState */
/** @type {RangeState|null} */ let _rangeState = null;
/** @type {((json: TransacoesData) => void)|null} */ let _renderFresh = null;

function _isCurrent(context) {
  return !!trxContent && !!context && _delivery?.context === context && context.mount === _mountGen;
}

function _supersedeDelivery() {
  if (_delivery) _delivery.status = 'superado';
}

function _nextDelivery(context) {
  _supersedeDelivery();
  const next = Object.freeze({ ...context, revision: context.revision + 1 });
  _delivery = { context: next, status: 'carregando' };
  return next;
}

// Rótulos das colunas, só no desktop (o CSS esconde abaixo de 1024px, onde
// Conta e Categoria viram ícones). `aria-hidden`: cada célula já se anuncia
// ("Favorecido: …", "Conta: …"), e cabeçalho de coluna dentro de lista não é
// ARIA válido.
const COLUMN_HEAD = `
  <div class="trx-colhead" aria-hidden="true">
    <span>${htmlMessage('columns.description')}</span>
    <span class="trx-colhead-payee">${htmlMessage('columns.payee')}</span>
    <span>${htmlMessage('columns.account')}</span>
    <span>${htmlMessage('columns.category')}</span>
    <span class="num">${htmlMessage('columns.amount')}</span>
  </div>`;

/** Payload de cache antigo não traz `currentMonth`: nele vale o relógio do navegador. */
function _reviewMonth() {
  return _serverMonth || todayMonth();
}

function _reviewToken(kind) {
  return { kind, generation: ++_reviewGen[kind], month: viewMonth, context: _delivery?.context };
}

function _reviewIsCurrent(token) {
  return !!trxContent && _isCurrent(token.context) &&
    token.generation === _reviewGen[token.kind] &&
    token.month === viewMonth &&
    token.month === _reviewMonth();
}

function _invalidateReviews() {
  _reviewGen.category++;
  _reviewGen.payee++;
}

function _reviewContainer(kind) {
  return kind === 'category' ? trxUncat : trxPayee;
}

function _invalidateReviewOperations() {
  _operationGen.category++;
  _operationGen.payee++;
}

function _beginReviewOperation(kind, container) {
  if (_operationLock[kind]) return null;
  const token = {
    kind,
    generation: ++_operationGen[kind],
    month: viewMonth,
    mount: _mountGen,
    container,
  };
  _operationLock[kind] = token;
  _updateReviewCta(kind);
  return token;
}

function _reviewOperationIsCurrent(token) {
  return _operationLock[token.kind] === token &&
    token.generation === _operationGen[token.kind] &&
    token.month === viewMonth &&
    token.mount === _mountGen &&
    token.container === _reviewContainer(token.kind) &&
    token.container.isConnected;
}

function _reviewOperationButtonIsCurrent(token, button) {
  return _reviewOperationIsCurrent(token) &&
    button.isConnected &&
    token.container.contains(button);
}

function _pendingReviewButton(token, button) {
  const guardedClassList = {
    add: (...names) => {
      if (_reviewOperationButtonIsCurrent(token, button)) button.classList.add(...names);
    },
    remove: (...names) => {
      if (_reviewOperationButtonIsCurrent(token, button)) button.classList.remove(...names);
    },
  };
  return /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    get disabled() { return button.disabled; },
    set disabled(value) {
      if (!_reviewOperationButtonIsCurrent(token, button)) return;
      button.disabled = value ? true : !!_operationLock[token.kind];
    },
    classList: guardedClassList,
  }));
}

function _releaseReviewOperation(token) {
  if (_operationLock[token.kind] !== token) return;
  _operationLock[token.kind] = null;
  _updateReviewCta(token.kind);
}

function _updateReviewCta(kind) {
  if (kind === 'category') _updateCategoryReviewCta();
  else _updatePayeeReviewCta();
}

// ─── CABEÇALHO DE PÁGINA ─────────────────────────────────────────────────────

function renderHead(transactions) {
  if (!trxHead) return;
  const aggregate = TrxModel.monthAggregate(transactions, viewMonth);
  // Entradas/saídas e "maior despesa" saíram para a lista: os dois totais são o
  // header dela, a maior despesa é marcada na própria linha, e "sem categoria"
  // já era o card #trx-uncat logo abaixo — o tile existia só para rolar até ele.
  mountPageHead(trxHead, {
    // Mês futuro não tem resultado: a manchete soma o que já está lançado nele.
    label: aggregate.future ? tr('netFutureMonth') : tr('netMonth'),
    value: fmtSigned(aggregate.net, { plus: true }),
    tooltip: TrxModel.flowScopeTip({
      month: viewMonth, future: aggregate.future,
      eligible: aggregate.eligible, net: aggregate.net,
      // O corte de hoje só existe no mês em andamento; mês fechado e futuro
      // somam todo o período e não levam a nota de realizado até hoje.
      asOf: !aggregate.future && monthRegime(viewMonth) === 'current' ? todayISO() : null,
    }),
    ctxHtml: '',
    // Resultado vs zero é juízo real — e juízo só cabe a mês que já tem resultado.
    judgment: aggregate.future ? null : (aggregate.net >= 0 ? 'pos' : 'neg'),
  });
  prepareTooltipTargets(trxHead);
}

// ─── FILTROS ────────────────────────────────────────────────────────────────

/** Estado dos filtros. `de`/`ate` são o recorte de data do deep link. */
const filterState = { ...TrxModel.FILTER_REST, q: '', de: '', ate: '', billMonth: '', grupo: '' };

// ─── TAGS E SELEÇÃO EM LOTE ─────────────────────────────────────────────────
/** Catálogo cadastrado (cor/nome) carregado sob demanda uma vez por visita. */
/** @type {Array<{id:string, tag:string, color:string|null, description:string|null, hidden:boolean}>|null} */
let _tagCatalog = null;
/** @type {Promise<any>|null} */ let _tagCatalogPending = null;
/** Modo de seleção em lote; a seleção só vive nas linhas visíveis. */
let _selectMode = false;
/** @type {Set<string>} */ const _selected = new Set();
/** @type {'add'|'remove'|null} */ let _bulkAction = null;
/** @type {string|null} */ let _bulkTag = null;
/** @type {string} */ let _bulkQuery = '';
/** A tag do lote foi criada pelo botão "Criar #x" (não veio das opções). */
let _bulkNew = false;

/** Recorte ativo, ou `null`. @returns {{de: string, ate: string}|null} */
function _range() {
  return filterState.de ? { de: filterState.de, ate: filterState.ate } : null;
}

/** Põe o recorte no estado e na URL. O que o picker escolhe vira o mesmo estado
 * que o link do e-mail produz, inclusive na barra de endereço: um recorte
 * escolhido à mão tem que sobreviver ao refresh e poder ser compartilhado.
 * @param {{de: string, ate: string}} range */
function _applyRange(range) {
  _inlineEditor = null;
  _page = 0;
  filterState.billMonth = '';
  filterState.de = range.de;
  filterState.ate = range.ate;
  if (window.history && window.history.replaceState) {
    window.history.replaceState(null, '', `${window.location.pathname}?de=${range.de}&ate=${range.ate}${filterState.installments ? '&parceladas=1' : ''}${filterState.grupo ? '&grupo=' + encodeURIComponent(filterState.grupo) : ''}`);
  }
  return loadTransacoes(range.de.slice(0, 7));
}

/** Parâmetros que sobrevivem à saída do recorte de datas. */
function _keptParams() {
  const params = new URLSearchParams();
  if (filterState.installments) params.set('parceladas', '1');
  if (filterState.grupo) params.set('grupo', filterState.grupo);
  return params;
}

/** Tira o recorte do estado E da URL — um link de e-mail não pode ficar colado
 * na barra de endereço depois que o usuário pediu outro mês. */
function _clearRange() {
  if (!filterState.de) return;
  _inlineEditor = null;
  _page = 0;
  filterState.billMonth = '';
  filterState.de = '';
  filterState.ate = '';
  if (window.history && window.history.replaceState) {
    window.history.replaceState(null, '', window.location.pathname + (_keptParams().size ? '?' + _keptParams() : ''));
  }
}

/** Contagem da faixa e do cabeçalho: as linhas do holerite não são transações. Só com elas na
 * lista, conta os descontos. @param {any[]} list */
function _listCounts(list) {
  const actual = (/** @type {any[]} */ rows) => rows.filter(row => !TrxModel.isPayslipLine(row));
  const shown = actual(list).length;
  return { payslipOnly: list.length > 0 && !shown, shown, count: actual(_txns).length };
}

/** Faixa que declara o recorte. Sem ela o cabeçalho diria "Setembro" mostrando
 * sete dias. O X devolve o mês inteiro, sem recarregar a página. */
function _renderRangeStrip(list) {
  const el = document.getElementById('trx-range');
  if (!el) return;
  const range = _range();
  if (!range) { el.hidden = true; el.innerHTML = ''; return; }
  const label = TrxModel.rangeLabel(range);
  const missing = _rangeState && _isCurrent(_rangeState.context)
    ? _rangeState.order.filter(month => _rangeState && _rangeState.missing.has(month)) : [];
  const { payslipOnly, shown } = _listCounts(list);
  el.hidden = false;
  el.innerHTML = `<span class="trx-range-lbl">${esc(label)}</span>`
    + `<span>· ${payslipOnly ? htmlMessage('payslip.count', { count: list.length })
      : htmlMessage('entries', { count: shown })}</span>`
    + `<button type="button" class="trx-range-clear" id="trx-range-clear">${htmlMessage('rangeClear')}</button>`
    + _rangePartialHtml(missing);
  const clear = document.getElementById('trx-range-clear');
  if (clear) {
    clear.addEventListener('click', function () {
      _clearRange();
      loadTransacoes(viewMonth);
    });
  }
  const retry = document.getElementById('trx-range-retry');
  if (retry) {
    const state = _rangeState;
    retry.addEventListener('click', () => _retryRangeMonths(state));
  }
}

/** O complemento do recorte falhou: a faixa continua mostrando o intervalo
 * inteiro, então precisa dizer que a lista e os totais estão incompletos.
 * @param {string[]} months @returns {string} */
function _rangePartialHtml(months) {
  if (!months.length) return '';
  const labels = months.map(month => context.fmt.monthLabel(month, 'long')).join(', ');
  return `<span class="trx-range-warn" role="status">${htmlMessage('rangePartial', { months: labels })}`
    + `<button type="button" class="trx-range-retry" id="trx-range-retry">${htmlMessage('rangeRetry')}</button></span>`;
}

/** Nova tentativa dos meses que faltaram, sem recarregar o mês aberto.
 * @returns {void} */
function _retryRangeMonths(state) {
  if (!state || !_isCurrent(state.context) || state.missing.size === 0) return;
  const retry = document.getElementById('trx-range-retry');
  if (retry instanceof HTMLButtonElement) retry.disabled = true;
  const revisionState = {
    ...state, context: _nextDelivery(state.context),
    extras: new Map(state.extras), missing: new Set(state.missing),
  };
  const months = revisionState.order.filter(month => revisionState.missing.has(month));
  _mergeRangeMonths(revisionState, months).then(() => _publishTransactions(revisionState, false, true)).catch(() => {});
}

function _setupFilterListeners() {
  document.getElementById('f-count')?.addEventListener('click', event => {
    if (/** @type {Element} */ (event.target).closest('[data-show-scope]')) _showAllScopes();
  });
  _setupInstallmentFilter();
  const fSearch = document.getElementById('f-search');
  const fAcct = document.getElementById('f-acct');
  const fCat = document.getElementById('f-cat');
  const fScope = document.getElementById('f-scope');
  const chips = Array.from(document.querySelectorAll('.chip-tog[data-kind]'));

  if (fSearch) {
    fSearch.addEventListener('input', e => {
      filterState.q = e.target.value || '';
      _page = 0;
      _renderTransactionsList({ deferCharts: true });
    });
  }

  if (fAcct) {
    fAcct.addEventListener('change', e => {
      filterState.acct = e.target.value || '';
      _page = 0;
      _renderTransactionsList();
    });
  }

  if (fCat) {
    fCat.addEventListener('change', e => {
      filterState.cat = e.target.value || '';
      _page = 0;
      _renderTransactionsList();
    });
  }

  if (fScope) {
    fScope.addEventListener('change', e => {
      filterState.scope = e.target.value || 'all';
      _page = 0;
      _renderTransactionsList();
    });
  }

  chips.forEach(ch => {
    ch.addEventListener('click', () => {
      filterState.kind = ch.dataset.kind || 'all';
      _setInstallmentFilter(false);
      _syncTypeChips();
      _page = 0;
      _renderTransactionsList();
    });
  });

  // Só existe no telefone (CSS): abre e fecha o painel dos filtros escondidos.
  const toggle = document.getElementById('f-toggle');
  const filters = document.getElementById('trx-filters');
  if (toggle && filters) {
    toggle.addEventListener('click', () => {
      const open = filters.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
    });
  }

  _setupTagFilterListeners();
}

/** O "clique fora" do menu de tags: um por montagem, removido no teardown.
 * @type {((event: Event) => void)|null} */
let _closeTagMenuOutside = null;

/** Controles de tag do painel: multisseleção com busca, modo e presença. */
function _setupTagFilterListeners() {
  const button = document.getElementById('f-tags');
  const menu = document.getElementById('f-tags-menu');
  const search = /** @type {HTMLInputElement|null} */ (document.getElementById('f-tags-search'));
  const mode = /** @type {HTMLSelectElement|null} */ (document.getElementById('f-tag-mode'));
  const presence = /** @type {HTMLSelectElement|null} */ (document.getElementById('f-tag-presence'));
  const apply = () => { _page = 0; _clearSelection(); _renderTransactionsList(); };

  if (button && menu) {
    button.addEventListener('click', () => {
      const open = menu.hidden;
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      if (open) {
        const mount = _mountGen;
        _ensureTagCatalog().then(() => { if (mount === _mountGen) _renderTagFilterOptions(); }).catch(() => {});
        if (search) { search.value = ''; search.focus(); }
      }
    });
    menu.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      button.focus();
    });
    _closeTagMenuOutside = event => {
      if (menu.hidden) return;
      const target = /** @type {Node} */ (event.target);
      if (menu.contains(target) || button.contains(target)) return;
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    };
    document.addEventListener('pointerdown', _closeTagMenuOutside);
    menu.addEventListener('change', event => {
      const input = /** @type {HTMLInputElement} */ (event.target);
      if (input.name !== 'tag-filter') return;
      const name = input.getAttribute('data-tag-name') || input.value;
      const key = TrxModel.tagKey(name);
      const current = new Map(filterState.tags.map(tag => [TrxModel.tagKey(tag), tag]));
      if (input.checked) current.set(key, name); else current.delete(key);
      filterState.tags = [...current.values()];
      apply();
    });
  }
  if (search) search.addEventListener('input', () => _renderTagFilterOptions());
  if (mode) mode.addEventListener('change', () => { filterState.tagMode = mode.value; apply(); });
  if (presence) presence.addEventListener('change', () => { filterState.tagPresence = presence.value; apply(); });
}

function _setupInstallmentFilter() {
  const button = document.getElementById('f-installments');
  if (!button) return;
  button.textContent = TrxModel.installmentLocale().t('installments:filter');
  _syncTypeChips();
  button.addEventListener('click', () => {
    filterState.kind = 'all';
    _setInstallmentFilter(!filterState.installments);
    _syncTypeChips();
    _page = 0;
    _renderTransactionsList();
  });
}

/**
 * Liga ou desliga o recorte de parceladas, no estado e na URL. Desligar leva
 * junto o mês da fatura, que só existe dentro desse recorte.
 * @param {boolean} on
 */
function _setInstallmentFilter(on) {
  if (filterState.installments === on) return;
  filterState.installments = on;
  const params = new URLSearchParams(window.location.search);
  if (on) params.set('parceladas', '1');
  else { filterState.billMonth = ''; params.delete('parceladas'); params.delete('fatura'); }
  window.history.replaceState(null, '', window.location.pathname + (params.size ? '?' + params : ''));
}

/**
 * A fila de tipos tem uma escolha por vez, e Parceladas é uma delas: com o
 * recorte ligado nenhum outro chip fica pressionado, nem "Tudo".
 */
function _syncTypeChips() {
  for (const chip of document.querySelectorAll('.trx-fchips .chip-tog')) {
    const el = /** @type {HTMLElement} */ (chip);
    const pressed = el.id === 'f-installments'
      ? filterState.installments
      : !filterState.installments && el.dataset.kind === filterState.kind;
    el.setAttribute('aria-pressed', String(pressed));
  }
}

/** Selo do botão "Filtros": quantos filtros do painel recolhido saíram do repouso. */
function _renderFilterBadge() {
  const badge = document.getElementById('f-badge');
  const toggle = document.getElementById('f-toggle');
  if (!badge || !toggle) return;
  const count = TrxModel.hiddenFilterCount(filterState);
  badge.hidden = count === 0;
  badge.textContent = count ? String(count) : '';
  toggle.setAttribute('aria-label', count ? tr('filters.active', { count }) : tr('filters.toggle'));
}

/** Catálogo cadastrado, uma leitura por visita. Falha vira lista vazia: as tags
 * observadas nas notas continuam aparecendo (sem cor/cadastro). */
function _ensureTagCatalog() {
  if (_tagCatalog) return Promise.resolve(_tagCatalog);
  if (_tagCatalogPending) return _tagCatalogPending;
  const mount = _mountGen;
  _tagCatalogPending = apiFetch('/api/tags/cadastro', { cache: 'no-store' })
    .then(async response => {
      if (!response) return [];
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok || !Array.isArray(data.tags)) return [];
      return data.tags.filter(entry => entry.registered === true);
    })
    .catch(() => [])
    .then(tags => { if (mount === _mountGen) _tagCatalog = tags; return tags; })
    .finally(() => { if (mount === _mountGen) _tagCatalogPending = null; });
  return _tagCatalogPending;
}

const _tagCollator = new Intl.Collator(context.locale, { numeric: true, sensitivity: 'base' });

/** @param {string} key chave de `TrxModel.tagKey` */
function _tagMeta(key) {
  const entry = (_tagCatalog || []).find(item => TrxModel.tagKey(item.tag) === key);
  if (!entry) return { registered: false, color: null };
  return { registered: true, color: _tagColor(entry.color) };
}

/** Só aceita cor CSS hex: o catálogo vem do banco do Actual, mas o style inline
 * não pode virar caminho para valor arbitrário. @param {unknown} value */
function _tagColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value) ? value : null;
}

/** Tags para os seletores: observadas na lista (com contagem) + cadastradas
 * (mesmo sem lançamento no mês). Mais usadas primeiro; depois nome. */
/** @type {{txns:any[], catalog:any, options:ReturnType<typeof _collectTagOptions>}|null} */
let _tagOptionCache = null;

function _tagOptions(query = '') {
  if (_tagOptionCache?.txns !== _txns || _tagOptionCache.catalog !== _tagCatalog) {
    _tagOptionCache = { txns: _txns, catalog: _tagCatalog, options: _collectTagOptions() };
  }
  const needle = TrxModel.normalizeText(query).trim();
  return _tagOptionCache.options.filter(entry => !needle || TrxModel.normalizeText(entry.tag).includes(needle));
}

function _collectTagOptions() {
  /** @type {Map<string, {tag:string, count:number}>} */
  const map = new Map();
  for (const transaction of _txns) {
    for (const tag of transaction.tags || []) {
      const key = TrxModel.tagKey(tag);
      if (!key) continue;
      const entry = map.get(key) || { tag, count: 0 };
      entry.count += 1;
      map.set(key, entry);
    }
  }
  for (const entry of _tagCatalog || []) {
    const key = TrxModel.tagKey(entry.tag);
    if (key && !entry.hidden && !map.has(key)) map.set(key, { tag: entry.tag, count: 0 });
  }
  return [...map.entries()]
    .map(([key, entry]) => ({ key, ...entry, ..._tagMeta(key) }))
    .sort((a, b) => b.count - a.count || _tagCollator.compare(a.tag, b.tag));
}

/** @param {{key:string, tag:string, count:number, registered:boolean, color:string|null}} entry */
function _tagOptionHtml(entry, { checkbox = false, checked = false, selected = false } = {}) {
  const dot = `<span class="txn-tag-dot"${entry.color ? ` style="background:${entry.color}"` : ''} aria-hidden="true"></span>`;
  const name = `<span class="txn-tag-opt-name">#${esc(entry.tag)}</span>`;
  const loose = entry.registered ? '' : ` <span class="txn-tag-opt-loose">${htmlMessage('tags.loose')}</span>`;
  const count = entry.count ? ` <span class="txn-tag-opt-count">${entry.count}</span>` : '';
  if (checkbox) {
    return `<label class="txn-tag-opt"><input type="checkbox" name="tag-filter"`
      + ` value="${esc(entry.key)}" data-tag-name="${esc(entry.tag)}"`
      + `${checked ? ' checked' : ''}>${dot}${name}${loose}${count}</label>`;
  }
  return `<button type="button" class="txn-tag-opt${selected ? ' is-active' : ''}"`
    + ` data-tag-choice="${esc(entry.key)}" aria-pressed="${selected}"`
    + ` data-tag-name="${esc(entry.tag)}">${dot}${name}${loose}${count}</button>`;
}

/** Opções do filtro de tags; preserva a seleção mesmo quando um lançamento do
 * mês deixa de ter a tag. */
function _renderTagFilterOptions() {
  const host = document.getElementById('f-tags-options');
  const search = /** @type {HTMLInputElement|null} */ (document.getElementById('f-tags-search'));
  const button = document.getElementById('f-tags');
  const badge = document.getElementById('f-tags-badge');
  if (badge) {
    badge.hidden = filterState.tags.length === 0;
    badge.textContent = String(filterState.tags.length);
  }
  if (button) {
    button.setAttribute('aria-label', filterState.tags.length
      ? tr('filters.tagsActive', { count: filterState.tags.length }) : tr('filters.tags'));
  }
  if (!host) return;
  const options = _tagOptions(search ? search.value : '');
  const selected = new Set(filterState.tags.map(tag => TrxModel.tagKey(tag)));
  for (const tag of filterState.tags) {
    const key = TrxModel.tagKey(tag);
    if (!options.some(entry => entry.key === key)) {
      options.unshift({ key, tag, count: 0, ..._tagMeta(key) });
    }
  }
  const focused = host.contains(document.activeElement) ? /** @type {HTMLInputElement} */ (document.activeElement).value : null;
  host.innerHTML = options.length
    ? options.map(entry => _tagOptionHtml(entry, { checkbox: true, checked: selected.has(entry.key) })).join('')
    : `<p class="txn-tag-opt-empty">${htmlMessage('filters.tagOptionsEmpty')}</p>`;
  if (focused) /** @type {HTMLElement|null} */ (host.querySelector(`input[value="${CSS.escape(focused)}"]`))?.focus({ preventScroll: true });
}

/** Chip de uma tag: bolinha com a cor cadastrada; tracejado quando a tag só
 * existe na nota. @param {string} tag */
function _tagChipHtml(tag) {
  const key = TrxModel.tagKey(tag);
  const meta = _tagMeta(key);
  const color = meta.color ? ` style="--tag-color:${meta.color}"` : '';
  return `<span class="txn-tag${meta.registered ? '' : ' txn-tag--loose'}"${color}>`
    + '<span class="txn-tag-dot" aria-hidden="true"></span>'
    + `<span class="txn-tag-name">#${esc(tag)}</span></span>`;
}

/** Linha de chips. No desktop a área é um botão que abre o mesmo editor de
 * tags; no telefone a edição mora na folha. @param {any} t */
function _tagChipsHtml(t) {
  const tags = Array.isArray(t.tags) ? t.tags : [];
  if (!tags.length) {
    if (!t.editable || !_canEdit()) return '';
    return `<button type="button" class="txn-tags txn-tags-edit txn-tags-add" data-tag-edit="${esc(t.id)}"`
      + ' aria-haspopup="dialog"'
      + ` aria-label="${htmlMessage('tags.editFor', { name: _mobileRowName(t) })}">`
      + `${htmlMessage('tags.addShort')}</button>`;
  }
  const chips = tags.map(_tagChipHtml).join('');
  if (!t.editable || !_canEdit()) return `<span class="txn-tags">${chips}</span>`;
  return `<button type="button" class="txn-tags txn-tags-edit" data-tag-edit="${esc(t.id)}"`
    + ' aria-haspopup="dialog"'
    + ` aria-label="${htmlMessage('tags.editFor', { name: _mobileRowName(t) })}">${chips}</button>`;
}

/** @param {{state: 'pago'|'agendado'}} link */
function _scheduleIconHtml(link) {
  const symbol = link.state === 'pago' ? 'nav-sched-paid' : 'nav-sched-due';
  return `<svg viewBox="0 0 15 15" width="14" height="14" aria-hidden="true"><use href="#${symbol}"/></svg>`;
}

/** Indicador discreto do agendamento na linha. @param {ReturnType<typeof TrxModel.scheduleLink>} link */
function _scheduleMarkHtml(link) {
  if (!link) return '';
  return `<span class="txn-sched" role="img" aria-label="${esc(link.label)}"`
    + ` data-tooltip="${esc(link.label)}">${_scheduleIconHtml(link)}<span>${htmlMessage('schedule.mark')}</span></span>`;
}

/** Ícone decorativo do vínculo no telefone: o rótulo do botão já traz a frase. */
function _scheduleDecorHtml(link) {
  if (!link) return '';
  return `<span class="txn-sched" aria-hidden="true">${_scheduleIconHtml(link)}</span>`;
}

/** Descrição da linha do desktop; com vínculo, o ícone anda junto do texto. @param {any} t */
function _descriptionLeadHtml(t) {
  const link = TrxModel.scheduleLink(t, context);
  if (!link) return _descriptionCellHtml(t);
  // Truncada numa linha, a descrição ganha o tooltip com o texto inteiro mais cedo.
  return `<span class="txn-desc-lead">${_descriptionCellHtml(t, 20)}${_scheduleMarkHtml(link)}</span>`;
}

/** Linha da folha do telefone que leva a Agendamentos. @param {any} t */
function _sheetScheduleHtml(t) {
  const link = TrxModel.scheduleLink(t, context);
  if (!link) return '';
  return `<a class="txn-sheet-sched" href="/agendamentos" aria-label="${esc(link.label)}">`
    + `${_scheduleIconHtml(link)}<span>${esc(link.name)}</span></a>`;
}

function _selectCheckboxHtml(t) {
  if (!_selectMode) return '';
  return `<input type="checkbox" class="txn-select" data-select-id="${esc(t.id)}"`
    + `${_selected.has(t.id) ? ' checked' : ''}`
    + ` aria-label="${htmlMessage('tags.bulk.selectRow', { name: _mobileRowName(t) })}">`;
}

function _txnRowHtml(t, largestId) {
  const largest = largestId && t.id === largestId && _canEdit()
    ? `<span class="txn-largest" role="img" aria-label="${htmlMessage('largestTip')}" data-tooltip="${htmlMessage('largestTip')}">${htmlMessage('largest')}</span>` : '';
  if (TrxModel.isPayslipLine(t)) return _payslipRowHtml(t);
  if (!_canEdit()) return _mobileRowHtml(t, largestId);
  const currency = TrxModel.currencyOf(t);
  const fmt = fmtForCurrency(currency);
  const sign = t.amount < 0 ? '−' : (t.amount > 0 ? '+' : '');
  // Badge, escopo e texto vêm dos helpers compartilhados com o Dashboard.
  const badge = txnLineBadge(t);
  // "Maior despesa" era um glass card no topo; agora é marcada onde ela está.
  return `
    <div class="txn-row${largest ? ' txn-row--largest' : ''}${_selectMode ? ' txn-row--select' : ''}" role="listitem">
      ${_selectCheckboxHtml(t)}
      <span class="txn-desc">${_descriptionLeadHtml(t)}${installmentChipHtml(t)}${largest}${txnScopeHtml(t)}${_tagChipsHtml(t)}</span>
      ${_payeeCellHtml(t)}
      <span class="txn-meta">
        ${txnAccountHtml({ accountName: t.accountName, accountType: t.accountType })}
        ${_categoryCellHtml(t, badge)}
      </span>
      <span class="txn-val prv ${TrxModel.rowValueClass(t)}">${sign}${fmt(Math.abs(t.amount))}</span>
    </div>`;
}

/** Nome principal da linha do telefone: o favorecido; sem ele, a descrição. */
function _mobileRowName(t) {
  return Fmt.maskDocuments(t.payeeName) || txnDescription(t) || tr('noDescription');
}

/** Rótulo textual da categoria/conta na segunda linha do telefone. */
function _mobileCategoryLabel(t) {
  if (TrxModel.isLinkedTransfer(t)) return TrxModel.transferLabel(t, context);
  return t.categoryName || context.t('transaction.uncategorized');
}

/** Abaixo de 1024px a linha inteira é o alvo de toque da folha inferior. O
 * botão leva duas linhas: favorecido + valor; categoria · conta em 12px. */
function _mobileRowHtml(t, largestId) {
  const fmt = fmtForCurrency(TrxModel.currencyOf(t));
  const sign = t.amount < 0 ? '−' : (t.amount > 0 ? '+' : '');
  const amount = `${sign}${fmt(Math.abs(t.amount))}`;
  const name = _mobileRowName(t);
  const largest = largestId && t.id === largestId ? ' txn-row--largest' : '';
  const largestBadge = largest
    ? `<span class="txn-largest" role="img" aria-label="${htmlMessage('largestTip')}" data-tooltip="${htmlMessage('largestTip')}">${htmlMessage('largest')}</span>` : '';
  // Nome longo carrega o texto inteiro no tooltip; o rótulo acessível já cobre
  // o toque normal e não precisa de um segundo anúncio.
  const tip = name.length > 42 ? ` data-tooltip="${esc(name)}"` : '';
  // O `aria-label` do botão esconde o conteúdo dele: o vínculo entra no próprio rótulo.
  const schedule = TrxModel.scheduleLink(t, context);
  const openLabel = [tr('sheet.open', { name, amount }), schedule?.label].filter(Boolean).join('. ');
  return `
    <div class="txn-row txn-row--tap${largest}${_selectMode ? ' txn-row--select' : ''}" role="listitem">
      ${_selectCheckboxHtml(t)}
      <button type="button" class="txn-tap" data-txn-sheet="${esc(t.id)}" aria-haspopup="dialog"
        aria-label="${esc(openLabel)}"${tip}>
        <span class="txn-tap-top">
          <span class="txn-tap-name txn-desc-text">${esc(name)}</span>
          <span class="txn-val prv ${TrxModel.rowValueClass(t)}">${amount}</span>
        </span>
        <span class="txn-tap-sub">
          <span class="txn-tap-cat">${esc(_mobileCategoryLabel(t))}</span>
          <span aria-hidden="true">·</span>
          <span class="txn-tap-acct">${esc(t.accountName || '')}</span>${_scheduleDecorHtml(schedule)}
          ${largestBadge}
        </span>
        ${_tagChipsHtml(t)}
      </button>
    </div>`;
}

/** Desconto do holerite: somente leitura. A linha inteira leva à página do holerite; no modo de
 * seleção fica inerte, porque não há o que editar em lote. */
function _payslipRowHtml(t) {
  const amount = `−${fmtForCurrency('BRL')(Math.abs(t.amount))}`;
  const value = `<span class="txn-val prv ${TrxModel.rowValueClass(t)}">${amount}</span>`;
  const account = tr('payslip.account');
  const tag = _selectMode ? 'span' : 'a';
  const link = cls => `<${tag} class="${cls}"` + (_selectMode ? ''
    : ` href="/holerite" aria-label="${htmlMessage('payslip.open', { name: t.description, amount })}"`)
    + '>';
  if (!_canEdit()) {
    return `<div class="txn-row txn-row--tap txn-row--payslip${_selectMode ? ' txn-row--select' : ''}" role="listitem">${link('txn-tap')}
      <span class="txn-tap-top"><span class="txn-tap-name txn-desc-text">${esc(t.description)}</span>${value}</span>
      <span class="txn-tap-sub"><span class="txn-tap-cat">${esc(t.groupName)}</span>
        <span aria-hidden="true">·</span><span class="txn-tap-acct">${esc(account)}</span></span>
    </${tag}></div>`;
  }
  return `
    <div class="txn-row txn-row--payslip${_selectMode ? ' txn-row--select' : ''}" role="listitem">
      ${_selectMode ? '<span></span>' : ''}
      <span class="txn-desc">${link('txn-payslip-link')}<span class="txn-desc-text">${esc(t.description)}</span></${tag}></span>
      <span class="txn-payee txn-payee--none" aria-hidden="true">—</span>
      <span class="txn-meta">
        <span class="txn-acct" role="img" aria-label="${esc(context.t('account.label', { name: account }))}">
          <span class="acct-logo acct-logo--sm"><span class="acct-fb acct-fb-gen"><svg viewBox="0 0 15 15" width="14" height="14" aria-hidden="true"><use href="#nav-holerite"/></svg></span></span>
          <span class="txn-acct-name" aria-hidden="true">${esc(account)}</span></span>
        ${txnLineBadge({ ...t, categoryName: t.groupName })}
      </span>
      ${value}
    </div>`;
}

/** Favorecido do Actual: coluna própria, que o CSS só mostra quando o card tem
 * largura para ela (`@container trx`). Sem favorecido, um traço. No desktop a
 * célula de uma linha editável é um botão que abre o campo de sugestões. */
function _payeeCellHtml(t) {
  const editable = t.editable && _canEdit();
  if (!t.payeeName) {
    if (!editable) return '<span class="txn-payee txn-payee--none" aria-hidden="true">—</span>';
    return `<button type="button" class="txn-payee txn-payee--none txn-payee-edit" data-payee-edit="${esc(t.id)}"`
      + _jointEditAttributes(t)
      + ` aria-label="${htmlMessage('edit.payee', { name: tr('edit.noPayee') })}">—</button>`;
  }
  const content = `<span class="sr-only">${htmlMessage('payeePrefix')}</span>${esc(Fmt.maskDocuments(t.payeeName))}`;
  if (!editable) {
    return `<span class="txn-payee trunc" data-tooltip="${esc(Fmt.maskDocuments(t.payeeName))}">${content}</span>`;
  }
  return `<button type="button" class="txn-payee txn-payee-edit trunc" data-payee-edit="${esc(t.id)}"`
    + ` data-tooltip="${esc(Fmt.maskDocuments(t.payeeName))}"` + _jointEditAttributes(t)
    + ` aria-label="${htmlMessage('edit.payee', { name: Fmt.maskDocuments(t.payeeName) })}">${content}</button>`;
}

// ─── EDIÇÃO NA LINHA (DESKTOP) ───────────────────────────────────────────────
// No desktop a categoria, o favorecido e a descrição (campo Notas do Actual) de
// uma linha editável (`editable`, regra do servidor) são botões. A categoria
// abre um <select> do catálogo e grava ao escolher; o favorecido abre um campo
// com as sugestões dos favorecidos existentes; a descrição abre um campo de
// texto. Os dois campos gravam com Enter ou ao sair deles (Esc cancela). Sem
// diálogo — é uma troca só, desfeita na mesma tela. No telefone a linha não
// muda. Split, transferência e conta fora do orçamento ficam de fora
// (`fetchEditLock`, que as três rotas revalidam).
const EDIT_MQ = '(min-width: 1024px)';
/** @type {MediaQueryList|null} */ let _editMq = null;
/** @type {Array<{id: string, name: string, group: string}>|null} */ let _categoryCatalog = null;
/** @type {Array<{id: string, name: string}>|null} */ let _payeeCatalog = null;
/** Edição gravada que o payload ainda não confirmou (`applyEditOverrides`).
 * @type {Map<string, {categoryId?: string, categoryName?: string, notes?: string, payeeId?: string, payeeName?: string}>} */
const _editOverrides = new Map();
/** @type {string|null} transação cuja gravação está no ar */ let _editSaving = null;

function _canEdit() {
  return !!(_editMq && _editMq.matches);
}

function _onEditModeChange() {
  if (_canEdit() && _txnSheet) _closeTransactionSheet();
  _renderTransactionsList();
}

function _categoryCellHtml(t, badge) {
  if (!t.editable || !_canEdit()) return badge;
  const current = t.categoryName || context.t('transaction.uncategorized');
  // O tooltip do selo vai para o botão: com `data-tooltip` no selo, o preparo de
  // tooltips o tornaria uma segunda parada de foco dentro do botão.
  const tip = /\sdata-tooltip="([^"]*)"/.exec(badge);
  const inner = tip ? badge.replace(tip[0], '') : badge;
  const tipAttr = tip ? ` data-tooltip="${tip[1]}"` : '';
  return `<button type="button" class="txn-cat-edit" data-cat-edit="${esc(t.id)}"${tipAttr}`
    + _jointEditAttributes(t) + ` aria-label="${htmlMessage('edit.category', { name: current })}">${inner}</button>`;
}

function _jointEditAttributes(transaction) {
  if (!transaction.installment) return '';
  return ' aria-description="' + esc(TrxModel.installmentView(transaction.installment).editHint) + '"';
}

function _describeJointEditor(control, transaction) {
  if (!transaction.installment) return;
  const hint = TrxModel.installmentView(transaction.installment).editHint;
  control.setAttribute('aria-description', hint);
  // Orientação, não conta: usa o mesmo `data-tooltip` acessível da página, sem
  // forçar os três blocos. O title nativo não abre por teclado nem no toque.
  control.setAttribute('data-tooltip', hint);
  showToast(hint, 'info');
}

function _descriptionCellHtml(t, tipFrom = 40) {
  const full = txnDescription(t);
  // Nome longo é limitado a duas linhas no toque; o texto inteiro vai no
  // data-tooltip (toque e teclado), sem abrir a edição só para ler.
  const tip = full.length > tipFrom ? ` data-tooltip="${esc(full)}"` : '';
  if (!t.editable || !_canEdit()) return `<span class="txn-desc-text"${tip}>${esc(full)}</span>`;
  return `<button type="button" class="txn-desc-edit" data-desc-edit="${esc(t.id)}"`
    + _jointEditAttributes(t) + tip
    + ` aria-label="${htmlMessage('edit.description', { name: txnDescription(t) || tr('noDescription') })}">`
    + `<span class="txn-desc-text">${esc(full)}</span></button>`;
}

async function _loadCategoryCatalog() {
  if (_categoryCatalog) return _categoryCatalog;
  try {
    const r = await apiFetch('/api/categories', { cache: 'no-store' });
    if (!r) { return null; }
    const data = await r.json();
    if (!r.ok || !data.ok || !Array.isArray(data.categories)) throw new Error(TrxModel.responseError(data, r.status));
    _categoryCatalog = data.categories;
    return _categoryCatalog;
  } catch (e) {
    showToast(tr('edit.catalogError', { detail: e.message }), 'error');
    return null;
  }
}

async function _loadPayeeCatalog() {
  if (_payeeCatalog) return _payeeCatalog;
  try {
    const r = await apiFetch('/api/payees', { cache: 'no-store' });
    if (!r) { return null; }
    const data = await r.json();
    if (!r.ok || !data.ok || !Array.isArray(data.payees)) throw new Error(TrxModel.responseError(data, r.status));
    _payeeCatalog = data.payees;
    return _payeeCatalog;
  } catch (e) {
    showToast(tr('edit.payeeCatalogError', { detail: e.message }), 'error');
    return null;
  }
}

/** Mesma comparação do servidor para reaproveitar um favorecido existente:
 * caixa e acentos não contam. */
function _payeeKey(value) {
  return window.TextFold.fold(String(value || '').normalize('NFKC'));
}

/** Sugestões do campo: favorecidos do catálogo que contêm o texto digitado
 * (sem caixa/acentos), no máximo oito — o resto continua digitável. */
function _payeeSuggestions(catalog, query) {
  const key = _payeeKey(query);
  const list = key ? catalog.filter(p => _payeeKey(p.name).includes(key)) : catalog;
  return list.slice(0, 8);
}

/** @typedef {'data-cat-edit'|'data-desc-edit'|'data-payee-edit'|'data-tag-edit'} EditAttr */
/** @type {EditAttr[]} */ const EDIT_ATTRS = ['data-cat-edit', 'data-desc-edit', 'data-payee-edit', 'data-tag-edit'];

/** @param {EditAttr} attr @param {string} id */
function _focusEditButton(attr, id) {
  const button = trxList && trxList.querySelector(`[${attr}="${CSS.escape(id)}"]`);
  if (button) /** @type {HTMLElement} */ (button).focus();
}

/** @type {{attr: EditAttr, id: string, node: HTMLElement}|null} */
let _inlineEditor = null;

/** Mantém os listeners, o campo e a seleção de texto durante a troca das linhas.
 * @param {string} html @param {boolean} preserveEditor */
function _replaceTransactionRows(html, preserveEditor) {
  if (!trxList) return;
  const focused = trxList.contains(document.activeElement) ? document.activeElement : null;
  const focusedAttr = focused && EDIT_ATTRS.find(attr => focused.hasAttribute(attr));
  const focusedId = focusedAttr && focused?.getAttribute(focusedAttr);
  const focusedSheetId = focused?.getAttribute('data-txn-sheet');
  const editor = preserveEditor ? _inlineEditor : null;
  const restoreFocus = editor && focused instanceof HTMLElement && editor.node.contains(focused);
  // O blur causado pela remoção não pode disparar a gravação do rascunho.
  _inlineEditor = null;
  trxList.innerHTML = html;
  const replacement = editor && trxList.querySelector(`[${editor.attr}="${CSS.escape(editor.id)}"]`);
  if (replacement && editor) {
    replacement.replaceWith(editor.node);
    _inlineEditor = editor;
  }
  prepareTooltipTargets(trxList);
  if (replacement && restoreFocus && focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  if (focusedAttr && focusedId) _focusEditButton(focusedAttr, focusedId);
  if (focusedSheetId) _focusTransactionRow(focusedSheetId);
}

/** Fecha o editor redesenhando a lista e devolve o foco ao botão da linha.
 * @param {EditAttr} attr @param {string} id */
function _closeEditor(attr, id) {
  _renderTransactionsList();
  _focusEditButton(attr, id);
}

// ─── FOLHA DE EDIÇÃO (TELEFONE) ─────────────────────────────────────────────
// Abaixo de 1024px a linha inteira é um botão que abre esta folha inferior. Os
// campos usam as MESMAS rotas da edição inline (categoria, favorecido e notas),
// e só gravam ao tocar em Salvar. O resumo de uma linha bloqueada mostra o
// motivo que o servidor já aplica (`editable`).
/** @typedef {{dialog: HTMLDialogElement, opener: HTMLElement, transaction: any,
 *   mount: number, payeeCatalog: Array<{id: string, name: string}>|null,
 *   tags: string[], newTags: Set<string>, tagQuery: string, saving: boolean}} TransactionSheet */
/** @type {TransactionSheet|null} */ let _txnSheet = null;
/** @type {{scroller: HTMLElement|null, top: number, overflow: string, bodyOverflow: string}|null} */
let _txnSheetScroll = null;

/** Data do cabeçalho: "Seg, 07 dez 2026". Intl entrega o vocabulário; aqui só
 * tiramos os pontos de abreviação e capitalizamos o dia da semana. */
function _sheetDate(iso) {
  const [year, month, day] = String(iso || '').split('-').map(Number);
  if (!year || !month || !day) return String(iso || '');
  const locale = context.locale === 'en' ? 'en-US' : 'pt-BR';
  const parts = new Intl.DateTimeFormat(locale, {
    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
  }).formatToParts(new Date(year, month - 1, day, 12));
  const pick = type => (parts.find(part => part.type === type) || {}).value || '';
  const weekday = pick('weekday').replace(/\.$/u, '');
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${pick('day')} `
    + `${pick('month').replace(/\.$/u, '')} ${pick('year')}`;
}

/** @param {any} t */
function _sheetAmount(t) {
  const fmt = fmtForCurrency(TrxModel.currencyOf(t));
  const sign = t.amount < 0 ? '−' : (t.amount > 0 ? '+' : '');
  return `${sign}${fmt(Math.abs(t.amount))}`;
}

/** @param {any} t @returns {string} */
function _sheetCategoryOptions(t) {
  // O catálogo exclui categorias ocultas (e as de grupos ocultos): a categoria
  // atual da linha continua como opção para a folha abrir com ela selecionada.
  const current = t.categoryId && t.categoryName
    ? { id: t.categoryId, name: t.categoryName } : null;
  const catalog = _categoryCatalog && _categoryCatalog.length ? _categoryCatalog : [];
  return _catSelectHtml(catalog, t.categoryId || '', current);
}

/** @param {any} t */
function _sheetEditorHtml(t) {
  const hint = t.installment
    ? `<p class="txn-sheet-hint">${esc(TrxModel.installmentView(t.installment).editHint)}</p>` : '';
  return `${hint}
    <div class="txn-sheet-field">
      <label class="txn-sheet-label" for="txn-sheet-category">${htmlMessage('sheet.category')}
        <span class="txn-sheet-changed" hidden>${htmlMessage('sheet.changed')}</span></label>
      <select id="txn-sheet-category" class="sel txn-sheet-control txn-sheet-category">
        ${_sheetCategoryOptions(t)}</select>
    </div>
    <div class="txn-sheet-field">
      <label class="txn-sheet-label" for="txn-sheet-payee">${htmlMessage('sheet.payee')}</label>
      <div class="txn-sheet-payee">
        <input id="txn-sheet-payee" class="txn-sheet-control txn-sheet-payee-input" type="text"
          value="${esc(t.payeeName || '')}" autocomplete="off" aria-autocomplete="list"
          role="combobox" aria-expanded="false" aria-controls="txn-sheet-suggest"
          aria-label="${htmlMessage('sheet.payee')}" />
        <button type="button" class="txn-sheet-payee-clear" data-sheet-payee-clear
          aria-label="${htmlMessage('sheet.clearPayee')}" hidden>×</button>
      </div>
      <div id="txn-sheet-suggest" class="txn-sheet-suggest" role="listbox"
        aria-label="${htmlMessage('sheet.suggestions')}" hidden></div>
    </div>
    <div class="txn-sheet-field">
      <label class="txn-sheet-label" for="txn-sheet-description">${htmlMessage('sheet.description')}</label>
      <input id="txn-sheet-description" class="txn-sheet-control txn-sheet-description" type="text"
        value="${esc(t.descriptionText ?? t.description ?? '')}" placeholder="${htmlMessage('sheet.descriptionPlaceholder')}"
        autocomplete="off" />
    </div>
    <div class="txn-sheet-field">
      <span class="txn-sheet-label" id="txn-sheet-tags-label">${htmlMessage('sheet.tags')}</span>
      <div class="txn-sheet-tags" id="txn-sheet-tags" role="group"
           aria-labelledby="txn-sheet-tags-label">${_sheetTagChipsHtml(t.tags || [])}</div>
      <div id="txn-sheet-tag-picker" class="txn-sheet-tag-picker" hidden></div>
      <p class="txn-sheet-tag-preview" id="txn-sheet-tag-preview"></p>
    </div>`;
}

/** Chips da folha com o botão de remover de cada tag. @param {string[]} tags */
function _sheetTagChipsHtml(tags) {
  const chips = tags.map(tag => `<span class="txn-tag txn-tag--editable">${_tagChipInner(tag)}`
    + `<button type="button" class="txn-tag-x" data-sheet-tag-remove="${esc(tag)}"`
    + ` aria-label="${htmlMessage('tags.removeTag', { tag })}">×</button></span>`).join('');
  return `${chips}<button type="button" class="txn-sheet-tag-add" data-sheet-tag-add`
    + ' aria-expanded="false" aria-controls="txn-sheet-tag-picker">'
    + `${htmlMessage('sheet.tagsAdd')}</button>`;
}

/** @param {any} t */
function _sheetReadonlyHtml(t) {
  const reason = t.transferAccount || TrxModel.isTransferRow(t) ? 'transfer' : (t.offBudget ? 'offbudget' : 'split');
  const facts = [
    ['value', _sheetAmount(t), TrxModel.rowValueClass(t)],
    ['date', _sheetDate(t.date), ''],
    ['account', t.accountName || '—', ''],
    ['category', _mobileCategoryLabel(t), ''],
    ['description', txnDescription(t), ''],
  ].map(([label, value, cls]) => `<li><span>${htmlMessage('sheet.' + label)}</span>`
    + `<span class="${cls}">${esc(value)}</span></li>`).join('');
  return `<p class="txn-sheet-notice" data-sheet-reason="${reason}">${htmlMessage('sheet.reason.' + reason)}</p>`
    + `<ul class="txn-sheet-facts" aria-label="${htmlMessage('sheet.factsLabel')}">${facts}</ul>`;
}

/** @param {any} t */
function _sheetHtml(t) {
  const editable = !!t.editable;
  const footer = editable
    ? `<button type="button" class="txn-sheet-btn txn-sheet-btn--ghost" data-sheet-cancel>${esc(context.t('actions.cancel'))}</button>`
      + `<button type="button" class="txn-sheet-btn txn-sheet-btn--primary" data-sheet-save>${esc(context.t('actions.save'))}</button>`
    : `<button type="button" class="txn-sheet-btn txn-sheet-btn--primary txn-sheet-btn--full" data-sheet-close>${esc(context.t('actions.close'))}</button>`;
  return `
    <button type="button" class="txn-sheet-grip" data-sheet-handle
      aria-label="${htmlMessage('sheet.drag')}"><span></span></button>
    <header class="txn-sheet-hd">
      <div class="txn-sheet-hd-main">
        <h2 id="txn-sheet-title">${esc(_mobileRowName(t))}</h2>
        <p class="txn-sheet-sub">${esc(tr('sheet.dateAndAccount', {
          date: _sheetDate(t.date), account: t.accountName || '—',
        }))}</p>
        ${_sheetScheduleHtml(t)}
        ${t.installment ? `<div class="txn-sheet-installment">${installmentChipHtml(t)}</div>` : ''}
      </div>
      <span class="txn-sheet-val prv ${TrxModel.rowValueClass(t)}">${_sheetAmount(t)}</span>
    </header>
    <div class="txn-sheet-body">
      ${editable ? _sheetEditorHtml(t) : _sheetReadonlyHtml(t)}
      <p class="txn-sheet-error" role="alert" hidden></p>
    </div>
    <footer class="txn-sheet-ft">${footer}</footer>`;
}

/** @param {HTMLDialogElement} dialog @param {string} selector @returns {HTMLElement|null} */
function _sheetEl(dialog, selector) {
  return /** @type {HTMLElement|null} */ (dialog.querySelector(selector));
}

function _lockSheetScroll() {
  const scroller = document.getElementById('db-scroll');
  _txnSheetScroll = {
    scroller,
    top: scroller ? scroller.scrollTop : 0,
    overflow: scroller ? scroller.style.overflow : '',
    bodyOverflow: document.body.style.overflow,
  };
  if (scroller) scroller.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
}

function _unlockSheetScroll() {
  if (!_txnSheetScroll) return;
  const saved = _txnSheetScroll;
  _txnSheetScroll = null;
  if (saved.scroller) {
    saved.scroller.style.overflow = saved.overflow;
    saved.scroller.scrollTop = saved.top;
  }
  document.body.style.overflow = saved.bodyOverflow;
}

/** A folha acompanha o teclado do iOS: `visualViewport` mede a área visível e
 * o campo em foco rola para dentro dela, sem mexer na página de trás. */
function _syncSheetViewport() {
  const sheet = _txnSheet;
  if (!sheet) return;
  const viewport = window.visualViewport;
  const height = viewport ? viewport.height : window.innerHeight;
  const offsetTop = viewport ? viewport.offsetTop : 0;
  const keyboard = Math.max(0, Math.round(window.innerHeight - height - offsetTop));
  sheet.dialog.style.setProperty('--txn-sheet-kb', keyboard + 'px');
  sheet.dialog.style.setProperty('--txn-sheet-vh', Math.round(height) + 'px');
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== sheet.dialog && sheet.dialog.contains(active)) {
    active.scrollIntoView({ block: active.classList.contains('txn-sheet-payee-input') ? 'start' : 'nearest' });
  }
}

function _onSheetViewportChange() {
  _syncSheetViewport();
}

/** @param {string} id */
function _focusTransactionRow(id) {
  const button = trxList && /** @type {HTMLElement|null} */ (
    trxList.querySelector(`[data-txn-sheet="${CSS.escape(id)}"]`));
  if (button) button.focus({ preventScroll: true });
}

function _closeTransactionSheet() {
  const sheet = _txnSheet;
  if (!sheet) return;
  _txnSheet = null;
  sheet.dialog.removeEventListener('close', _onSheetDialogClose);
  window.visualViewport?.removeEventListener('resize', _onSheetViewportChange);
  window.visualViewport?.removeEventListener('scroll', _onSheetViewportChange);
  sheet.dialog.close();
  sheet.dialog.remove();
  _unlockSheetScroll();
  _focusTransactionRow(sheet.transaction.id);
}

function _onSheetDialogClose() {
  if (_txnSheet) _closeTransactionSheet();
}

/** @param {HTMLDialogElement} dialog @param {any} transaction @param {number} mount */
function _openTransactionSheet(dialog, transaction, mount) {
  dialog.className = 'txn-sheet';
  dialog.id = 'txn-sheet';
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'txn-sheet-title');
  dialog.innerHTML = _sheetHtml(transaction);
  dialog.tabIndex = -1;
  document.body.appendChild(dialog);
  _lockSheetScroll();
  _txnSheet = {
    dialog, opener: document.activeElement instanceof HTMLElement ? document.activeElement : dialog,
    transaction, mount, payeeCatalog: null, tags: [...(transaction.tags || [])],
    newTags: new Set(), tagQuery: '', saving: false,
  };
  dialog.addEventListener('cancel', event => { event.preventDefault(); _closeTransactionSheet(); });
  dialog.addEventListener('close', _onSheetDialogClose);
  dialog.addEventListener('click', event => {
    if (event.target === dialog && !_txnSheet?.saving) _closeTransactionSheet();
  });
  dialog.showModal();
  window.visualViewport?.addEventListener('resize', _onSheetViewportChange);
  window.visualViewport?.addEventListener('scroll', _onSheetViewportChange);
  _wireSheet(dialog, transaction);
  _syncSheetViewport();
  // O foco pousa na folha (não na alça): sem teclado abrindo sozinho no iPhone e
  // sem o anel de foco na borda logo na abertura. O primeiro Tab vai para a alça.
  dialog.focus({ preventScroll: true });
  if (transaction.editable) _hydrateSheetCatalogs(dialog, transaction, mount).catch(() => {});
}

/** @param {HTMLElement} button */
function _openSheetFromRow(button) {
  const id = button.getAttribute('data-txn-sheet') || '';
  const transaction = _txns.find(item => item.id === id);
  if (!transaction || _txnSheet) return;
  const dialog = document.createElement('dialog');
  _openTransactionSheet(dialog, transaction, _mountGen);
}

/** Precisa estar aqui para o `preventDefault` de um clique no fundo: no
 * <dialog> nativo, o alvo do clique fora da folha é o próprio dialog. */
function _wireSheet(dialog, transaction) {
  const cancel = _sheetEl(dialog, '[data-sheet-cancel]');
  const close = _sheetEl(dialog, '[data-sheet-close]');
  const save = _sheetEl(dialog, '[data-sheet-save]');
  if (cancel) cancel.addEventListener('click', () => _closeTransactionSheet());
  if (close) close.addEventListener('click', () => _closeTransactionSheet());
  if (save) save.addEventListener('click', () => { _saveTransactionSheet().catch(() => {}); });
  _wireSheetDrag(dialog);
  _trapSheetFocus(dialog);
  if (!transaction.editable) return;
  _wireSheetCategory(dialog);
  _wireSheetPayee(dialog);
  _wireSheetTags(dialog);
  _wireSheetFocus(dialog);
}

/** @param {HTMLDialogElement} dialog */
function _wireSheetDrag(dialog) {
  const grip = _sheetEl(dialog, '[data-sheet-handle]');
  if (!grip) return;
  let start = 0;
  let dragging = false;
  let moved = 0;
  grip.addEventListener('pointerdown', event => {
    dragging = true;
    start = event.clientY;
    moved = 0;
    dialog.classList.add('is-dragging');
    try { grip.setPointerCapture(event.pointerId); } catch { /* toque sintético */ }
  });
  grip.addEventListener('pointermove', event => {
    if (!dragging) return;
    moved = Math.max(0, event.clientY - start);
    dialog.style.transform = `translateY(${moved}px)`;
  });
  const release = () => {
    if (!dragging) return;
    dragging = false;
    dialog.classList.remove('is-dragging');
    if (moved > 88 && !_txnSheet?.saving) { _closeTransactionSheet(); return; }
    dialog.style.transform = '';
  };
  grip.addEventListener('pointerup', release);
  grip.addEventListener('pointercancel', release);
  grip.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!_txnSheet?.saving) _closeTransactionSheet();
    }
  });
}

/** O <dialog> nativo já prende o foco no navegador real; a catraca cobre o
 * caminho de teclado em motores que deixam o Tab vazar para a página. */
function _trapSheetFocus(dialog) {
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const focusables = [...dialog.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]',
    )].filter(element => element instanceof HTMLElement && element.getClientRects().length > 0
      && getComputedStyle(element).visibility !== 'hidden');
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
}

/** @param {HTMLDialogElement} dialog */
function _wireSheetCategory(dialog) {
  const select = /** @type {HTMLSelectElement|null} */ (dialog.querySelector('.txn-sheet-category'));
  const changed = _sheetEl(dialog, '.txn-sheet-changed');
  if (!select || !changed) return;
  const update = () => {
    changed.hidden = select.value === (_txnSheet?.transaction.categoryId || '');
    _hideSheetError(dialog);
  };
  select.addEventListener('change', update);
  update();
}

/** @param {HTMLDialogElement} dialog */
function _wireSheetPayee(dialog) {
  const input = /** @type {HTMLInputElement|null} */ (dialog.querySelector('.txn-sheet-payee-input'));
  const menu = _sheetEl(dialog, '.txn-sheet-suggest');
  const clear = _sheetEl(dialog, '[data-sheet-payee-clear]');
  if (!input || !menu || !clear) return;
  const updateClear = () => { clear.hidden = input.value.length === 0; };
  input.addEventListener('input', () => {
    delete input.dataset.showAll;
    updateClear();
    _renderSheetSuggestions(dialog);
    _hideSheetError(dialog);
  });
  input.addEventListener('focus', () => {
    input.dataset.showAll = '1';
    updateClear();
    _renderSheetSuggestions(dialog);
    requestAnimationFrame(() => _syncSheetViewport());
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (menu.contains(document.activeElement)) return;
      menu.hidden = true;
      input.setAttribute('aria-expanded', 'false');
    }, 120);
  });
  clear.addEventListener('click', () => {
    input.value = '';
    updateClear();
    _renderSheetSuggestions(dialog);
    input.focus();
  });
  // O ponteiro não pode tirar o foco do campo antes de escolher a sugestão.
  menu.addEventListener('pointerdown', event => event.preventDefault());
  menu.addEventListener('click', event => {
    const target = /** @type {HTMLElement} */ (event.target);
    const option = /** @type {HTMLElement|null} */ (target.closest('[data-payee-option]'));
    const create = /** @type {HTMLElement|null} */ (target.closest('[data-payee-create]'));
    if (!option && !create) return;
    input.value = option?.getAttribute('data-payee-name') || create?.getAttribute('data-payee-name') || '';
    updateClear();
    menu.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.focus();
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    _closeTransactionSheet();
  });
  _renderSheetSuggestions(dialog);
  updateClear();
}

/** Campo de tags da folha: chips removíveis e "+ tag", tudo local até Salvar.
 * @param {HTMLDialogElement} dialog */
function _wireSheetTags(dialog) {
  const description = /** @type {HTMLInputElement|null} */ (dialog.querySelector('.txn-sheet-description'));
  if (description) description.addEventListener('input', () => _renderSheetTagPreview(dialog));
  _renderSheetTags(dialog);
}

/** @param {HTMLDialogElement} dialog */
function _renderSheetTags(dialog) {
  const sheet = _txnSheet;
  const host = _sheetEl(dialog, '#txn-sheet-tags');
  if (!sheet || sheet.dialog !== dialog || !host) return;
  host.innerHTML = _sheetTagChipsHtml(sheet.tags);
  host.querySelectorAll('[data-sheet-tag-remove]').forEach(control => control.addEventListener('click', () => {
    const key = TrxModel.tagKey(control.getAttribute('data-sheet-tag-remove'));
    sheet.tags = sheet.tags.filter(tag => TrxModel.tagKey(tag) !== key);
    sheet.newTags.delete(key);
    _renderSheetTags(dialog);
  }));
  const add = host.querySelector('[data-sheet-tag-add]');
  if (add) add.addEventListener('click', () => {
    const picker = _sheetEl(dialog, '#txn-sheet-tag-picker');
    if (!picker) return;
    const open = picker.hidden;
    picker.hidden = !open;
    add.setAttribute('aria-expanded', String(open));
    if (!open) return;
    _renderSheetTagPicker(dialog, '');
    /** @type {HTMLInputElement|null} */ (picker.querySelector('input'))?.focus();
  });
  _renderSheetTagPreview(dialog);
}

/** @param {HTMLDialogElement} dialog */
function _renderSheetTagPreview(dialog) {
  const sheet = _txnSheet;
  const preview = _sheetEl(dialog, '#txn-sheet-tag-preview');
  const input = /** @type {HTMLInputElement|null} */ (dialog.querySelector('.txn-sheet-description'));
  if (!sheet || !preview) return;
  const text = String(input?.value || '').trim();
  const final = [text, ...sheet.tags.map(tag => `#${tag}`)].filter(Boolean).join(' ');
  preview.textContent = tr('sheet.tagsPreview', { text: final || tr('tags.none') });
}

/** @param {HTMLDialogElement} dialog @param {string} query */
function _renderSheetTagPicker(dialog, query) {
  const sheet = _txnSheet;
  const picker = _sheetEl(dialog, '#txn-sheet-tag-picker');
  if (!sheet || !picker) return;
  const current = new Set(sheet.tags.map(TrxModel.tagKey));
  const options = _tagOptions(query).filter(entry => !current.has(entry.key)).slice(0, 8);
  const name = TrxModel.normalizeTagInput(query);
  const exact = name && (current.has(TrxModel.tagKey(name)) || _tagMeta(TrxModel.tagKey(name)).registered);
  picker.innerHTML = `<label class="sr-only" for="txn-sheet-tag-search">${htmlMessage('tags.searchPlaceholder')}</label>`
    + `<input id="txn-sheet-tag-search" class="txn-tag-search" type="search" autocomplete="off"`
    + ` value="${esc(query)}" placeholder="${htmlMessage('tags.searchPlaceholder')}">`
    + options.map(entry => _tagOptionHtml(entry)).join('')
    + (name && !exact ? `<button type="button" class="txn-tag-opt txn-tag-opt--create"`
      + ` data-sheet-tag-create="${esc(name)}">${esc(tr('tags.create', { tag: name }))}</button>` : '');
  const input = /** @type {HTMLInputElement|null} */ (picker.querySelector('input'));
  if (input) {
    input.addEventListener('input', () => { _renderSheetTagPicker(dialog, input.value); });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        picker.hidden = true;
        _sheetEl(dialog, '[data-sheet-tag-add]')?.setAttribute('aria-expanded', 'false');
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const typed = TrxModel.normalizeTagInput(input.value);
        if (typed) _sheetAddTag(dialog, typed, true);
      }
    });
    if (query) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }
  picker.querySelectorAll('[data-tag-choice]').forEach(control => control.addEventListener('click', () => {
    _sheetAddTag(dialog, control.getAttribute('data-tag-name') || '');
  }));
  const create = picker.querySelector('[data-sheet-tag-create]');
  if (create) create.addEventListener('click', () => {
    _sheetAddTag(dialog, create.getAttribute('data-sheet-tag-create') || '', true);
  });
}

/** @param {HTMLDialogElement} dialog @param {string} tag @param {boolean} [create] */
function _sheetAddTag(dialog, tag, create = false) {
  const sheet = _txnSheet;
  if (!sheet) return;
  const key = TrxModel.tagKey(tag);
  if (key && !sheet.tags.some(item => TrxModel.tagKey(item) === key)) sheet.tags.push(tag);
  if (key && create) sheet.newTags.add(key);
  const picker = _sheetEl(dialog, '#txn-sheet-tag-picker');
  if (picker) picker.hidden = true;
  _sheetEl(dialog, '[data-sheet-tag-add]')?.setAttribute('aria-expanded', 'false');
  _renderSheetTags(dialog);
}

/** @param {HTMLDialogElement} dialog */
function _wireSheetFocus(dialog) {
  dialog.addEventListener('focusin', event => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target.matches('.txn-sheet-control')) requestAnimationFrame(() => _syncSheetViewport());
  });
}

/** @param {HTMLDialogElement} dialog */
function _renderSheetSuggestions(dialog) {
  const input = /** @type {HTMLInputElement|null} */ (dialog.querySelector('.txn-sheet-payee-input'));
  const menu = _sheetEl(dialog, '.txn-sheet-suggest');
  if (!input || !menu) return;
  const catalog = _txnSheet?.payeeCatalog || [];
  // Ao abrir o campo, a lista mostra todos os favorecidos; o texto atual só
  // filtra depois que a pessoa digita (o valor de partida é o nome da linha).
  const query = input.dataset.showAll === '1' ? '' : input.value;
  const suggestions = _payeeSuggestions(catalog, query);
  const exact = catalog.some(payee => _payeeKey(payee.name) === _payeeKey(query));
  const locked = _txnSheet?.saving ? ' disabled' : '';
  const rows = suggestions.map(payee => {
    const name = payee.name;
    return `<button type="button" role="option" data-payee-option="${esc(payee.id)}"`
      + ` data-payee-name="${esc(name)}"${locked}>${_highlightPayee(name, query)}</button>`;
  });
  if (query.trim() && !exact) {
    rows.push(`<button type="button" role="option" data-payee-create data-payee-name="${esc(query.trim())}"`
      + `${locked}>${esc(tr('sheet.createPayee', { name: query.trim() }))}</button>`);
  }
  const focused = document.activeElement === input || input.dataset.showAll === '1';
  menu.innerHTML = rows.join('');
  menu.hidden = rows.length === 0 || !focused;
  input.setAttribute('aria-expanded', String(!menu.hidden));
}

/** Destaca o trecho digitado no nome do favorecido, sem diferenciar caixa nem
 * acento (o índice vem do texto sem diacríticos, que preserva o comprimento). */
function _highlightPayee(name, query) {
  const haystack = window.TextFold.foldKeepSpaces(name);
  const needle = window.TextFold.foldKeepSpaces(query).trim();
  const at = needle ? haystack.indexOf(needle) : -1;
  if (at < 0) return esc(name);
  return esc(name.slice(0, at)) + '<mark>' + esc(name.slice(at, at + needle.length))
    + '</mark>' + esc(name.slice(at + needle.length));
}

/** @param {HTMLDialogElement} dialog @param {any} transaction @param {number} mount */
async function _hydrateSheetCatalogs(dialog, transaction, mount) {
  const [categories, payees] = await Promise.all([_loadCategoryCatalog(), _loadPayeeCatalog(), _ensureTagCatalog()]);
  if (!_txnSheet || _txnSheet.dialog !== dialog || mount !== _mountGen) return;
  _txnSheet.payeeCatalog = payees;
  if (categories) {
    const select = /** @type {HTMLSelectElement|null} */ (dialog.querySelector('.txn-sheet-category'));
    if (select) {
      const chosen = select.value || transaction.categoryId || '';
      const current = chosen === transaction.categoryId && transaction.categoryName
        ? { id: chosen, name: transaction.categoryName } : null;
      select.innerHTML = _catSelectHtml(categories, chosen, current);
      select.value = chosen;
    }
  }
  _renderSheetSuggestions(dialog);
  _renderSheetTags(dialog);
}

/** @param {HTMLDialogElement} dialog @param {string} message */
function _showSheetError(dialog, message) {
  const error = _sheetEl(dialog, '.txn-sheet-error');
  if (!error) return;
  error.textContent = message;
  error.hidden = false;
}

/** @param {HTMLDialogElement} dialog */
function _hideSheetError(dialog) {
  const error = _sheetEl(dialog, '.txn-sheet-error');
  if (error) error.hidden = true;
}

/** @param {TransactionSheet} sheet @param {boolean} saving */
function _setSheetSaving(sheet, saving) {
  sheet.saving = saving;
  const dialog = sheet.dialog;
  dialog.setAttribute('aria-busy', String(saving));
  // Enquanto a gravação está em voo, os campos ficam travados: o que fosse
  // digitado depois do Salvar seria capturado tarde e descartado ao fechar.
  const fields = dialog.querySelectorAll(
    '.txn-sheet-category, .txn-sheet-payee-input, .txn-sheet-description, '
    + '[data-sheet-payee-clear], .txn-sheet-suggest button, .txn-sheet-tags button, '
    + '.txn-sheet-tag-picker input, .txn-sheet-tag-picker button');
  for (const field of fields) {
    if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement
      || field instanceof HTMLButtonElement) field.disabled = saving;
  }
  const save = /** @type {HTMLButtonElement|null} */ (dialog.querySelector('[data-sheet-save]'));
  const cancel = /** @type {HTMLButtonElement|null} */ (dialog.querySelector('[data-sheet-cancel]'));
  if (save) {
    save.disabled = saving;
    save.textContent = saving ? htmlMessage('sheet.saving') : esc(context.t('actions.save'));
  }
  if (cancel) cancel.disabled = saving;
}

/** @param {any} t @param {HTMLDialogElement} dialog */
function _sheetChanges(t, dialog) {
  const select = /** @type {HTMLSelectElement|null} */ (dialog.querySelector('.txn-sheet-category'));
  const payee = /** @type {HTMLInputElement|null} */ (dialog.querySelector('.txn-sheet-payee-input'));
  const description = /** @type {HTMLInputElement|null} */ (dialog.querySelector('.txn-sheet-description'));
  if (!select || !payee || !description) return null;
  const categoryId = select.value;
  const payeeName = payee.value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const notes = description.value.trim();
  const initialTags = Array.isArray(t.tags) ? t.tags : [];
  const tags = _txnSheet?.tags || [];
  const initialKeys = new Set(initialTags.map(TrxModel.tagKey));
  const currentKeys = new Set(tags.map(TrxModel.tagKey));
  return {
    categoryId, payeeName, notes, tags,
    removedTags: initialTags.filter(tag => !currentKeys.has(TrxModel.tagKey(tag))),
    addedTags: tags.filter(tag => !initialKeys.has(TrxModel.tagKey(tag))),
    categoryChanged: Boolean(categoryId) && categoryId !== (t.categoryId || ''),
    payeeChanged: payeeName !== (t.payeeName || '').trim(),
    notesChanged: notes !== String(t.descriptionText ?? t.description ?? '').trim(),
    tagsChanged: initialTags.length !== tags.length
      || initialTags.some(tag => !currentKeys.has(TrxModel.tagKey(tag))),
  };
}

/** @param {HTMLDialogElement} dialog @param {ReturnType<typeof _sheetChanges>} changes */
function _validateSheet(dialog, changes) {
  if (!changes) return true;
  const select = /** @type {HTMLSelectElement} */ (dialog.querySelector('.txn-sheet-category'));
  if (!changes.categoryId && _txnSheet?.transaction.categoryId) {
    _showSheetError(dialog, htmlMessage('sheet.categoryRequired'));
    select.focus();
    return false;
  }
  if (changes.payeeChanged && !changes.payeeName) {
    _showSheetError(dialog, htmlMessage('edit.payeeEmpty'));
    /** @type {HTMLElement|null} */ (dialog.querySelector('.txn-sheet-payee-input'))?.focus();
    return false;
  }
  if (changes.notesChanged && !changes.notes && !changes.tags.length) {
    _showSheetError(dialog, htmlMessage('edit.empty'));
    /** @type {HTMLElement|null} */ (dialog.querySelector('.txn-sheet-description'))?.focus();
    return false;
  }
  return true;
}

/** Grava apenas os campos alterados, pelas rotas da edição inline. Os overrides
 * mantêm a linha otimista mesmo se o payload do mês ainda for o antigo. */
async function _saveTransactionSheet() {
  const sheet = _txnSheet;
  if (!sheet || sheet.saving) return;
  const changes = _sheetChanges(sheet.transaction, sheet.dialog);
  if (!changes || !_validateSheet(sheet.dialog, changes)) return;
  const { categoryChanged, payeeChanged, notesChanged, tagsChanged } = changes;
  if (!categoryChanged && !payeeChanged && !notesChanged && !tagsChanged) { _closeTransactionSheet(); return; }
  const applied = [];
  const txnMonth = sheet.transaction.date.slice(0, 7);
  _setSheetSaving(sheet, true);
  _editSaving = sheet.transaction.id;
  try {
    if (categoryChanged) _pushSheetEdit(applied, sheet, await _saveSheetCategory(sheet, changes.categoryId));
    if (payeeChanged) _pushSheetEdit(applied, sheet, await _saveSheetPayee(sheet, changes.payeeName));
    // As tags entram antes das notas: apagar a descrição e associar uma tag no
    // mesmo Salvar deixaria a nota vazia recusada se a nota fosse a primeira.
    for (const tag of changes.removedTags) {
      _pushSheetEdit(applied, sheet, await _saveSheetTag(sheet, 'remove', tag));
    }
    for (const tag of changes.addedTags) {
      _pushSheetEdit(applied, sheet,
        await _saveSheetTag(sheet, 'add', tag, sheet.newTags.has(TrxModel.tagKey(tag))));
    }
    if (notesChanged) _pushSheetEdit(applied, sheet, await _saveSheetNotes(sheet, changes.notes));
    if (sheet.mount !== _mountGen) return;
    _txns = TrxModel.applyEditOverrides(_txns, _editOverrides);
    for (const item of applied) _jointEditToast(item.data, item.message);
    if (_txnSheet === sheet) _closeTransactionSheet();
    _refreshJointEdits(sheet.mount, applied.map(item => item.data), txnMonth);
  } catch (error) {
    if (sheet.mount !== _mountGen) return;
    if (applied.length) {
      _txns = TrxModel.applyEditOverrides(_txns, _editOverrides);
      _refreshJointEdits(sheet.mount, applied.map(item => item.data), txnMonth);
    }
    if (_txnSheet === sheet) _showSheetError(sheet.dialog, tr('sheet.saveError', { detail: error.message }));
  } finally {
    _editSaving = null;
    if (_txnSheet === sheet) _setSheetSaving(sheet, false);
  }
}

/** Depois de cada campo gravado, a base da folha acompanha o servidor: uma
 * nova tentativa compara com o que já foi confirmado, não com o valor original.
 * @param {TransactionSheet} sheet @param {{data: any, message: string, patch: object}} item */
function _applySheetEdit(sheet, item) {
  sheet.transaction = { ...sheet.transaction, ...item.patch };
  return item;
}

/** Resposta de uma folha que já foi desmontada não entra na lista: o retorno
 * nulo das três gravações é descartado aqui. @param {any[]} applied
 * @param {TransactionSheet} sheet @param {{data: any, message: string, patch: object}|null} item */
function _pushSheetEdit(applied, sheet, item) {
  if (item) applied.push(_applySheetEdit(sheet, item));
}

/** @param {TransactionSheet} sheet @param {string} categoryId */
async function _saveSheetCategory(sheet, categoryId) {
  const data = await _postEdit('/api/transaction-category', { id: sheet.transaction.id, categoryId });
  if (sheet.mount !== _mountGen) return null;
  const category = (_categoryCatalog || []).find(item => item.id === categoryId);
  const categoryName = category ? category.name : '';
  _rememberJointEdit(data, sheet.transaction.id, { categoryId, categoryName });
  return { data, message: tr('edit.categoryDone', { name: categoryName }), patch: { categoryId, categoryName } };
}

/** @param {TransactionSheet} sheet @param {string} payeeName */
async function _saveSheetPayee(sheet, payeeName) {
  const catalog = _txnSheet?.payeeCatalog || await _loadPayeeCatalog() || [];
  const match = catalog.find(payee => _payeeKey(payee.name) === _payeeKey(payeeName));
  const data = await _postEdit('/api/transaction-payee',
    match ? { id: sheet.transaction.id, payeeId: match.id } : { id: sheet.transaction.id, payeeName });
  if (sheet.mount !== _mountGen) return null;
  if (!match && data.payeeId && data.payeeName) catalog.push({ id: data.payeeId, name: data.payeeName });
  _rememberJointEdit(data, sheet.transaction.id, { payeeId: data.payeeId, payeeName: data.payeeName });
  return { data, message: tr('edit.payeeDone', { name: data.payeeName }), patch: { payeeName: data.payeeName } };
}

/** @param {TransactionSheet} sheet @param {string} notes */
async function _saveSheetNotes(sheet, notes) {
  const data = await _postEdit('/api/transaction-notes', { id: sheet.transaction.id, notes });
  if (sheet.mount !== _mountGen) return null;
  // A nota pode diferir por parcela (cada uma mantém as próprias tags): o
  // override local cobre só a escolhida, e o recarregamento dos meses traz as
  // demais do servidor.
  _rememberEdit(sheet.transaction.id, {
    notes: data.notes, descriptionText: data.descriptionText, tags: data.tags,
  });
  return {
    data, message: tr('edit.descriptionDone'),
    patch: { description: data.notes, descriptionText: data.descriptionText, tags: data.tags },
  };
}

/** Grava uma tag da folha (a lista local já tem o resultado otimista).
 * @param {TransactionSheet} sheet @param {'add'|'remove'} action @param {string} tag
 * @param {boolean} [create] a tag foi criada no campo, não escolhida de uma existente */
async function _saveSheetTag(sheet, action, tag, create = false) {
  if (action === 'add' && create) await _createRegisteredTag(tag);
  const data = await _postEdit('/api/transaction-tags',
    action === 'add' ? { ids: [sheet.transaction.id], add: tag } : { ids: [sheet.transaction.id], remove: tag });
  if (sheet.mount !== _mountGen) return null;
  const result = Array.isArray(data.results) ? data.results[0] : null;
  if (!result) throw new Error(tr('http.unknown'));
  if (result.status === 'skipped') throw new Error(_tagSkipReason(result.reason));
  _rememberEdit(sheet.transaction.id, {
    notes: result.notes, descriptionText: result.descriptionText, tags: result.tags,
  });
  // `sheet.tags` continua sendo o conjunto pedido: o resultado intermediário de
  // uma troca de várias tags não pode virar o estado da folha. Se a próxima
  // gravação falhar, a nova tentativa repete o que o usuário pediu. O resultado
  // por transação (não o envelope) leva `ids`/`months` da parcela vinculada para
  // o recarregamento dos outros meses afetados.
  return {
    data: result, message: tr('tags.saved'),
    patch: { notes: result.notes, descriptionText: result.descriptionText, tags: result.tags },
  };
}

/** @param {HTMLElement} button */
async function _openCategoryEditor(button) {
  const id = button.getAttribute('data-cat-edit') || '';
  const transaction = _txns.find(t => t.id === id);
  if (!transaction || _editSaving) return;
  const mount = _mountGen;
  const catalog = await _loadCategoryCatalog();
  if (!catalog || mount !== _mountGen || !button.isConnected) return;

  const select = document.createElement('select');
  select.className = 'sel txn-cat-select';
  select.setAttribute('aria-label', tr('edit.categoryFor', { name: txnDescription(transaction) || tr('transaction') }));
  _describeJointEditor(select, transaction);
  select.innerHTML = _catSelectHtml(catalog, transaction.categoryId || '');
  button.replaceWith(select);
  prepareTooltipTargets(select);
  select.focus();
  // O clique já pediu a lista: abri-la poupa um segundo clique. Sem ativação do
  // usuário (catálogo lento) o navegador recusa, e o select focado basta.
  try { select.showPicker(); } catch { /* recusado: o select segue focado */ }

  let closed = false;
  const close = () => {
    if (closed || mount !== _mountGen) return;
    closed = true;
    _closeEditor('data-cat-edit', id);
  };
  // Com a lista nativa aberta, o 1º Esc é dela; o seguinte (ou sair do campo)
  // fecha o editor.
  select.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  select.addEventListener('blur', () => { if (_editSaving !== id) close(); });
  select.addEventListener('change', async () => {
    const categoryId = select.value;
    if (!categoryId || categoryId === transaction.categoryId) { close(); return; }
    _editSaving = id;
    select.disabled = true;
    try {
      const data = await _postEdit('/api/transaction-category', { id, categoryId });
      if (mount !== _mountGen) return;
      const category = catalog.find(c => c.id === categoryId);
      const categoryName = category ? category.name : '';
      _rememberJointEdit(data, id, { categoryId, categoryName });
      _jointEditToast(data, tr('edit.categoryDone', { name: categoryName }));
      if (mount !== _mountGen) return;
      _txns = TrxModel.applyEditOverrides(_txns, _editOverrides);
      _refreshJointEdit(mount, data, transaction.date.slice(0, 7));
    } catch (e) {
      showToast(tr('edit.categoryError', { detail: e.message }), 'error');
    } finally {
      _editSaving = null;
      close();
    }
  });
}

/** Liga o campo de favorecido ao painel de sugestões: filtra o catálogo,
 * destaca com as setas e entrega a opção escolhida. Enter sem destaque grava o
 * texto digitado; Esc fecha pelo `close` do editor. */
function _wirePayeeSuggestions(input, menu, catalog, { choose, submit, close }) {
  /** Índice da sugestão destacada pelo teclado; -1 é o texto digitado. */
  let active = -1;
  /** @returns {HTMLElement[]} */
  const options = () => /** @type {HTMLElement[]} */ ([...menu.querySelectorAll('[data-payee-option]')]);
  /** @param {number} index */
  const highlight = index => {
    active = index;
    const all = options();
    all.forEach((option, i) => option.classList.toggle('is-active', i === index));
    const chosen = all[index];
    if (chosen) input.setAttribute('aria-activedescendant', chosen.id);
    else input.removeAttribute('aria-activedescendant');
  };
  /** @param {string} query */
  const render = query => {
    const suggestions = _payeeSuggestions(catalog, query);
    menu.innerHTML = suggestions.map((payee, index) => `<button type="button" role="option" id="txn-payee-option-${index}"`
      + ` data-payee-option="${esc(payee.id)}" data-payee-name="${esc(payee.name)}">${esc(payee.name)}</button>`).join('');
    menu.hidden = suggestions.length === 0;
    input.setAttribute('aria-expanded', String(suggestions.length > 0));
    active = -1;
    input.removeAttribute('aria-activedescendant');
    options().forEach(option => option.classList.remove('is-active'));
  };
  render('');
  input.addEventListener('input', () => render(input.value));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      highlight(Math.min(active + 1, options().length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      highlight(Math.max(active - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = options()[active];
      if (chosen) choose(chosen);
      else submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  // O clique numa sugestão não pode tirar o foco do campo antes de gravar.
  menu.addEventListener('pointerdown', e => e.preventDefault());
  menu.addEventListener('click', e => {
    const option = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-payee-option]'));
    if (option) choose(option);
  });
}

/** @param {HTMLElement} button */
async function _openPayeeEditor(button) {
  const id = button.getAttribute('data-payee-edit') || '';
  const transaction = _txns.find(t => t.id === id);
  if (!transaction || _editSaving) return;
  const mount = _mountGen;
  const catalog = await _loadPayeeCatalog();
  if (!catalog || mount !== _mountGen || !button.isConnected) return;

  const editor = document.createElement('div');
  editor.className = 'txn-payee txn-payee-editor';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'txn-payee-input';
  input.value = transaction.payeeName || '';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', 'txn-payee-menu');
  input.setAttribute('aria-label', tr('edit.payeeLabel'));
  input.setAttribute('autocomplete', 'off');
  const menu = document.createElement('div');
  menu.className = 'txn-payee-menu';
  menu.id = 'txn-payee-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', tr('edit.payeeLabel'));
  menu.hidden = true;
  editor.append(input, menu);
  _describeJointEditor(input, transaction);
  button.replaceWith(editor);
  _inlineEditor = { attr: 'data-payee-edit', id, node: editor };
  prepareTooltipTargets(input);
  input.focus();
  input.select();

  let closed = false;
  const close = () => {
    if (closed || mount !== _mountGen || _inlineEditor?.node !== editor) return;
    closed = true;
    _closeEditor('data-payee-edit', id);
  };
  const save = async () => {
    if (closed || _editSaving || _inlineEditor?.node !== editor) return;
    const name = input.value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
    if (name === (transaction.payeeName || '').trim()) { close(); return; }
    if (!name) { showToast(tr('edit.payeeEmpty'), 'error'); close(); return; }
    const match = catalog.find(p => _payeeKey(p.name) === _payeeKey(name));
    _editSaving = id;
    input.disabled = true;
    try {
      const data = await _postEdit('/api/transaction-payee',
        match ? { id, payeeId: match.id } : { id, payeeName: name });
      if (mount !== _mountGen) return;
      if (!match && data.payeeId && data.payeeName) catalog.push({ id: data.payeeId, name: data.payeeName });
      _rememberJointEdit(data, id, { payeeId: data.payeeId, payeeName: data.payeeName });
      _jointEditToast(data, tr('edit.payeeDone', { name: data.payeeName }));
      if (mount !== _mountGen) return;
      _txns = TrxModel.applyEditOverrides(_txns, _editOverrides);
      _refreshJointEdit(mount, data, transaction.date.slice(0, 7));
    } catch (e) {
      showToast(tr('edit.payeeError', { detail: e.message }), 'error');
    } finally {
      _editSaving = null;
      close();
    }
  };
  const choose = option => {
    input.value = option.getAttribute('data-payee-name') || '';
    save();
  };
  _wirePayeeSuggestions(input, menu, catalog, { choose, submit: save, close });
  input.addEventListener('blur', () => {
    if (_editSaving !== id && !menu.contains(document.activeElement)) save();
  });
}

/** @param {HTMLElement} button */
function _openDescriptionEditor(button) {
  const id = button.getAttribute('data-desc-edit') || '';
  const transaction = _txns.find(t => t.id === id);
  if (!transaction || _editSaving) return;
  const mount = _mountGen;

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'txn-desc-input';
  // A descrição editável é o texto sem hashtags; as tags vigentes voltam no
  // servidor ao salvar (a rota reacrescenta as tags da nota atual).
  input.value = transaction.descriptionText ?? transaction.description ?? '';
  input.setAttribute('aria-label', tr('edit.descriptionLabel'));
  _describeJointEditor(input, transaction);
  button.replaceWith(input);
  _inlineEditor = { attr: 'data-desc-edit', id, node: input };
  prepareTooltipTargets(input);
  input.focus();
  input.select();

  let closed = false;
  const close = () => {
    if (closed || mount !== _mountGen || _inlineEditor?.node !== input) return;
    closed = true;
    _closeEditor('data-desc-edit', id);
  };
  const save = async () => {
    if (closed || _editSaving || _inlineEditor?.node !== input) return;
    const notes = input.value.trim();
    if (notes === String(transaction.descriptionText ?? transaction.description ?? '').trim()) { close(); return; }
    // O bank sync preencheria a nota vazia de novo com o texto do banco; com
    // tags vigentes na linha, a rota reacrescenta elas e a nota continua não
    // vazia (o espelho da folha do telefone em `_validateSheet`).
    const retainedTags = Array.isArray(transaction.tags) ? transaction.tags : [];
    if (!notes && !retainedTags.length) { showToast(tr('edit.empty'), 'error'); close(); return; }
    _editSaving = id;
    input.disabled = true;
    try {
      const data = await _postEdit('/api/transaction-notes', { id, notes });
      if (mount !== _mountGen) return;
      _rememberEdit(id, {
        notes: data.notes, descriptionText: data.descriptionText, tags: data.tags,
      });
      _jointEditToast(data, tr('edit.descriptionDone'));
      if (mount !== _mountGen) return;
      _txns = TrxModel.applyEditOverrides(_txns, _editOverrides);
      _refreshJointEdit(mount, data, transaction.date.slice(0, 7));
    } catch (e) {
      showToast(tr('edit.descriptionError', { detail: e.message }), 'error');
    } finally {
      _editSaving = null;
      close();
    }
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  input.addEventListener('blur', () => { if (_editSaving !== id) save(); });
}

function _localWriteToast(message, syncPending, skipped = 0) {
  if (syncPending) showToast(tr('edit.syncPending', { message }), 'warning', 5000);
  else showToast(message, skipped ? 'warning' : 'ok', skipped ? 5000 : undefined);
}

/** Grava no servidor; lança com a mensagem da rota.
 * @param {string} url @param {object} body @returns {Promise<any>} */
async function _postEdit(url, body) {
  const r = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r) { throw new Error(tr('http.sessionExpired')); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error(TrxModel.responseError(data, r.status));
  if (typeof invalidateFinancialCache === 'function') await invalidateFinancialCache();
  return data;
}

function _rememberJointEdit(data, id, patch) {
  for (const member of data.ids || [id]) _rememberEdit(member, patch);
}

function _jointEditToast(data, ordinaryMessage) {
  if (!data.ids) {
    if (data.syncPending) showToast(tr('edit.syncPending', { message: ordinaryMessage }), 'warning');
    else showToast(ordinaryMessage, 'ok');
    return;
  }
  const message = TrxModel.installmentLocale().t('installments:'
    + (data.syncPending ? 'syncPending' : 'edited'), { count: data.ids.length });
  showToast(message, data.syncPending ? 'info' : 'ok');
}

function _refreshJointEdit(mount, data, fallbackMonth) {
  _refreshJointEdits(mount, [data], fallbackMonth);
}

/** Recarrega a união dos meses que as respostas confirmaram (uma parcela pode
 * tocar vários), sem repetir a lógica do caminho de uma edição só.
 * @param {number} mount @param {any[]} datas @param {string} fallbackMonth */
function _refreshJointEdits(mount, datas, fallbackMonth) {
  _refreshAfterEdit(mount, fallbackMonth);
  const months = new Set();
  for (const data of datas) for (const month of data.months || []) months.add(month);
  for (const month of months) {
    if (month !== fallbackMonth && month !== viewMonth) _reloadHistoryMonth(month);
  }
}

/** Soma a edição às que o payload ainda não confirmou (categoria, favorecido
 * e descrição da mesma linha convivem). @param {string} id @param {object} patch */
function _rememberEdit(id, patch) {
  _editOverrides.set(id, { ..._editOverrides.get(id), ...patch });
}

/** A edição move totais, `flowKind`, a busca e a contagem da revisão: o mês
 * aberto é relido do servidor e aplicado pelo caminho da carga, sem o
 * "Carregando" e sem perder a rolagem. O mês da transação, se for o vizinho do
 * recorte, só renova o cache — a tela já mostra a edição pelo `_editOverrides`.
 * @param {number} mount @param {string} txnMonth */
function _refreshAfterEdit(mount, txnMonth) {
  const month = viewMonth;
  const render = _renderFresh;
  const generation = _loadGen;
  const apply = json => {
    if (mount !== _mountGen || !json || !json.ok) return;
    if (generation === _loadGen && month === viewMonth && render) {
      render(json);
      return;
    }
    // A navegação já trocou o mês: este payload ainda é a verdade do mês
    // relido e substitui a série retida. Com o mês na janela exibida, o
    // acumulado é redesenhado; senão o dado fica pronto para a volta.
    if (_replaceHistoryMonth(month, json) && _inHistoryWindow(month)) _renderCharts();
  };
  cachedFetch(`/api/transacoes?month=${month}`, { onUpdate: apply })
    .then(result => { if (result && !result.fromCache) apply(result.data); })
    .catch(() => {});
  if (txnMonth !== month) _reloadHistoryMonth(txnMonth);
}

/** @param {MouseEvent} e */
function _onListClick(e) {
  const target = /** @type {HTMLElement|null} */ (e.target);
  if (!target) return;
  const pageButton = target.closest('[data-trx-page]');
  if (pageButton) { _clearSelection(); _changePage(/** @type {HTMLElement} */ (pageButton)); return; }
  if (_selectMode) {
    if (target.closest('.txn-select')) return;
    const row = target.closest('.txn-row');
    const holder = row && row.querySelector('[data-select-id]');
    if (holder) { _toggleSelected(holder.getAttribute('data-select-id') || ''); return; }
  }
  const tags = target.closest('[data-tag-edit]');
  if (tags) { _openTagEditor(/** @type {HTMLElement} */ (tags)); return; }
  const sheet = target.closest('[data-txn-sheet]');
  if (sheet) { _openSheetFromRow(/** @type {HTMLElement} */ (sheet)); return; }
  const category = target.closest('[data-cat-edit]');
  if (category) { _openCategoryEditor(/** @type {HTMLElement} */ (category)); return; }
  const payee = target.closest('[data-payee-edit]');
  if (payee) { _openPayeeEditor(/** @type {HTMLElement} */ (payee)); return; }
  const description = target.closest('[data-desc-edit]');
  if (description) _openDescriptionEditor(/** @type {HTMLElement} */ (description));
}

/** @param {{page: number, pageCount: number, from: number, to: number, total: number}} paged */
function _paginationHtml(paged) {
  if (paged.pageCount < 2) return '';
  return `<div class="ins-pagination trx-pagination" role="group" aria-label="${htmlMessage('table.pagesAria')}">`
    + `<button type="button" class="btn btn--ghost" data-trx-page="-1" aria-controls="trx-list"${paged.page === 0 ? ' disabled' : ''}>${htmlMessage('table.previous')}</button>`
    + `<span class="ins-page-status" role="status" aria-live="polite" aria-atomic="true">${htmlMessage('table.pageStatus', { from: paged.from, to: paged.to, count: paged.total })}</span>`
    + `<button type="button" class="btn btn--ghost" data-trx-page="1" aria-controls="trx-list"${paged.page === paged.pageCount - 1 ? ' disabled' : ''}>${htmlMessage('table.next')}</button>`
    + '</div>';
}

/** @param {HTMLElement} button */
function _changePage(button) {
  if (button.hasAttribute('disabled')) return;
  const step = Number(button.getAttribute('data-trx-page'));
  _page += step;
  _renderTransactionsList();
  const target = trxList && (trxList.querySelector(`[data-trx-page="${step}"]:not([disabled])`)
    || trxList.querySelector('[data-trx-page]:not([disabled])'));
  if (target) /** @type {HTMLElement} */ (target).focus({ preventScroll: true });
  if (trxList) trxList.scrollIntoView({ block: 'start' });
}

/** Liga/desliga o modo de seleção. Trocar de modo zera a seleção e fecha o popover. */
function _setSelectMode(on) {
  if (_selectMode === on) return;
  _selectMode = on;
  _selected.clear();
  _bulkAction = null;
  _bulkTag = null;
  _bulkQuery = '';
  _bulkNew = false;
  const toggle = document.getElementById('trx-select-toggle');
  if (toggle) toggle.setAttribute('aria-pressed', String(on));
  _closeBulkPop();
  _renderTransactionsList();
  if (on) {
    const first = trxList && trxList.querySelector('.txn-select');
    if (first instanceof HTMLElement) first.focus();
  }
}

/** Limpa a seleção sem sair do modo (usada ao trocar filtro/página). */
function _clearSelection() {
  if (!_selected.size && !_bulkAction) return;
  _selected.clear();
  _bulkAction = null;
  _bulkTag = null;
  _bulkQuery = '';
  _bulkNew = false;
  _closeBulkPop();
  _renderBulkBar();
}

/** Depois de filtrar redesenhar, só continua selecionado o que está visível. */
function _pruneSelection(list) {
  if (!_selectMode) return;
  const visible = new Set(list.map(transaction => transaction.id));
  _selected.forEach(id => { if (!visible.has(id)) _selected.delete(id); });
}

/** @param {string} id */
function _toggleSelected(id) {
  if (_selected.has(id)) _selected.delete(id); else _selected.add(id);
  const box = trxList && /** @type {HTMLInputElement|null} */ (
    trxList.querySelector(`[data-select-id="${CSS.escape(id)}"]`));
  if (box) box.checked = _selected.has(id);
  _renderBulkBar();
}

function _selectedTransactions() {
  return _txns.filter(transaction => _selected.has(transaction.id));
}

/** Barra "N selecionadas" e o botão que entra/sai do modo. */
function _renderBulkBar() {
  const toggle = document.getElementById('trx-select-toggle');
  const bar = document.getElementById('trx-bulk');
  const count = document.getElementById('trx-bulk-count');
  if (toggle) {
    toggle.textContent = tr('tags.bulk.select');
    toggle.setAttribute('aria-pressed', String(_selectMode));
    toggle.hidden = _selectMode;
  }
  if (!bar) return;
  bar.hidden = !_selectMode;
  if (!_selectMode) return;
  if (count) count.textContent = tr('tags.bulk.selected', { count: _selected.size });
  for (const button of bar.querySelectorAll('[data-bulk-action]')) {
    if (button instanceof HTMLButtonElement) button.disabled = _selected.size === 0;
  }
  if (_bulkAction) _renderBulkPop();
}

/** @param {'add'|'remove'} action */
function _openBulkPop(action) {
  if (!_selected.size) { showToast(tr('tags.bulk.noSelection'), 'info'); return; }
  _bulkAction = action;
  _bulkTag = null;
  _bulkQuery = '';
  _bulkNew = false;
  const mount = _mountGen;
  _ensureTagCatalog().then(() => { if (mount === _mountGen) _renderBulkPop(); }).catch(() => {});
  _renderBulkPop();
  const input = document.getElementById('trx-bulk-search');
  if (input instanceof HTMLInputElement) input.focus();
}

function _closeBulkPop() {
  _bulkAction = null;
  _bulkTag = null;
  _bulkQuery = '';
  _bulkNew = false;
  const pop = document.getElementById('trx-bulk-pop');
  if (!pop) return;
  pop.hidden = true;
  pop.innerHTML = '';
}

/** Nome efetivo do lote: a opção clicada ou o texto válido digitado. */
function _bulkEffectiveTag() {
  return _bulkTag || TrxModel.normalizeTagInput(_bulkQuery);
}

function _bulkCounts(tag, action) {
  const list = _selectedTransactions();
  const key = TrxModel.tagKey(tag);
  const have = list.filter(transaction =>
    (transaction.tags || []).some(item => TrxModel.tagKey(item) === key)).length;
  return { total: list.length, have, missing: list.length - have, action };
}

/** Popover do lote: busca, opções, aviso de quantos ficam iguais e Aplicar. */
function _renderBulkPop() {
  const pop = document.getElementById('trx-bulk-pop');
  if (!pop) return;
  if (!_bulkAction || !_selected.size) { _closeBulkPop(); return; }
  pop.innerHTML = `<div class="trx-bulk-pop-hd">${htmlMessage(_bulkAction === 'add' ? 'tags.add' : 'tags.remove')}</div>`
    + `<label class="sr-only" for="trx-bulk-search">${htmlMessage('tags.searchPlaceholder')}</label>`
    + '<input id="trx-bulk-search" class="trx-bulk-search" type="search" autocomplete="off"'
    + ` value="${esc(_bulkQuery)}" placeholder="${htmlMessage('tags.searchPlaceholder')}">`
    + '<div class="trx-tag-options" id="trx-bulk-options"></div>'
    + '<p class="trx-bulk-warning" id="trx-bulk-warning" role="status"></p>'
    + '<div class="trx-bulk-pop-ft"><button type="button" class="btn btn--primary trx-bulk-apply" data-bulk-apply></button></div>';
  pop.hidden = false;
  // Delegados no próprio popover: a digitação atualiza só a lista, sem
  // reconstruir o campo e perder o foco/cursor a cada tecla.
  pop.oninput = event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.id !== 'trx-bulk-search') return;
    _bulkQuery = input.value;
    _bulkTag = null;
    _bulkNew = false;
    _refreshBulkBody(pop);
  };
  pop.onkeydown = event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    _closeBulkPop();
    const trigger = document.querySelector('[data-bulk-action]:not([disabled])');
    if (trigger instanceof HTMLElement) trigger.focus();
  };
  pop.onclick = event => {
    const target = /** @type {HTMLElement} */ (event.target);
    const choice = target.closest('[data-tag-choice]');
    const create = target.closest('[data-bulk-create]');
    const apply = target.closest('[data-bulk-apply]');
    if (choice) { _bulkTag = choice.getAttribute('data-tag-name') || ''; _bulkQuery = ''; _bulkNew = false; }
    else if (create) { _bulkTag = create.getAttribute('data-bulk-create') || ''; _bulkQuery = ''; _bulkNew = true; }
    else if (apply) { _applyBulk().catch(() => {}); return; }
    else return;
    const input = /** @type {HTMLInputElement|null} */ (pop.querySelector('#trx-bulk-search'));
    if (input) input.value = _bulkQuery;
    _refreshBulkBody(pop);
  };
  _refreshBulkBody(pop);
}

/** Atualiza opções, aviso e botão Aplicar sem tocar no campo de busca.
 * @param {HTMLElement} pop */
function _refreshBulkBody(pop) {
  const action = _bulkAction;
  const tag = _bulkEffectiveTag();
  const options = _tagOptions(_bulkQuery).slice(0, 40);
  const canCreate = action === 'add' && tag && !_tagMeta(TrxModel.tagKey(tag)).registered;
  const host = pop.querySelector('#trx-bulk-options');
  if (host) {
    host.innerHTML = (options.length ? options.map(entry => _tagOptionHtml(entry, {
      selected: tag ? TrxModel.tagKey(entry.tag) === TrxModel.tagKey(tag) : false,
    })).join('') : `<p class="txn-tag-opt-empty">${htmlMessage('tags.empty')}</p>`)
      + (canCreate ? `<button type="button" class="txn-tag-opt txn-tag-opt--create"`
        + ` data-bulk-create="${esc(tag)}">${esc(tr('tags.create', { tag }))}</button>` : '');
  }
  const warning = pop.querySelector('#trx-bulk-warning');
  if (warning) warning.textContent = tag ? _bulkWarning(_bulkCounts(tag, action)) : '';
  const apply = /** @type {HTMLButtonElement|null} */ (pop.querySelector('[data-bulk-apply]'));
  if (apply) {
    apply.disabled = !tag;
    apply.textContent = tr(action === 'add' ? 'tags.bulk.applyAdd' : 'tags.bulk.applyRemove',
      { count: _selected.size });
  }
}

/** @param {{total:number, have:number, missing:number, action:string}} counts */
function _bulkWarning(counts) {
  return counts.action === 'add'
    ? tr('tags.bulk.warningAdd', { count: counts.total, already: counts.have })
    : tr('tags.bulk.warningRemove', { count: counts.total, missing: counts.missing });
}

async function _applyBulk() {
  const tag = _bulkEffectiveTag();
  const action = _bulkAction;
  const ids = [..._selected];
  if (!tag || !action || !ids.length) { showToast(tr('tags.bulk.needTag'), 'info'); return; }
  // O mount que iniciou o lote, não o que estiver aberto quando a resposta
  // chegar: a página pode ter sido remontada (sair e voltar de Transações).
  const mount = _mountGen;
  const apply = document.querySelector('[data-bulk-apply]');
  if (apply instanceof HTMLButtonElement) { apply.disabled = true; apply.textContent = tr('tags.bulk.applying'); }
  try {
    if (action === 'add' && _bulkNew) await _createRegisteredTag(tag);
    const data = await _postEdit('/api/transaction-tags',
      action === 'add' ? { ids, add: tag } : { ids, remove: tag });
    if (mount !== _mountGen) return;
    const results = Array.isArray(data.results) ? data.results : [];
    for (const result of results) {
      if (result.status === 'ok' || result.status === 'unchanged') {
        // Só a linha escolhida recebe o override: as outras parcelas da série
        // podem ter tags diferentes, e o recarregamento dos meses as atualiza.
        _rememberEdit(result.id, {
          notes: result.notes, descriptionText: result.descriptionText, tags: result.tags,
        });
      }
    }
    _txns = TrxModel.applyEditOverrides(_txns, _editOverrides);
    const message = tr(action === 'add' ? 'tags.bulk.doneAdd' : 'tags.bulk.doneRemove', {
      applied: data.applied || 0, unchanged: data.unchanged || 0, skipped: data.skipped || 0, tag,
    });
    _localWriteToast(message, data.syncPending, data.skipped);
    _selected.clear();
    _selectMode = false;
    _bulkAction = null;
    _bulkTag = null;
    _bulkQuery = '';
    _bulkNew = false;
    _closeBulkPop();
    _renderTransactionsList();
    _refreshJointEdits(mount, results.filter(result => result.status === 'ok'), viewMonth);
  } catch (e) {
    if (mount !== _mountGen) return;
    showToast(tr('tags.saveError', { detail: e.message }), 'error');
    if (apply instanceof HTMLButtonElement) {
      apply.disabled = false;
      apply.textContent = tr(action === 'add' ? 'tags.bulk.applyAdd' : 'tags.bulk.applyRemove',
        { count: ids.length });
    }
  }
}

/** Cadastra a tag antes de associá-la; se não der, a tag vive só na nota. */
async function _createRegisteredTag(tag) {
  const mount = _mountGen;
  try {
    await _ensureTagCatalog();
    if (mount !== _mountGen) return false;
    if (_tagMeta(TrxModel.tagKey(tag)).registered) return true;
    await _postEdit('/api/tags', { tag });
    if (mount !== _mountGen) return false;
    _tagCatalog = null;
    await _ensureTagCatalog();
    return true;
  } catch {
    showToast(tr('tags.createError'), 'warning');
    return false;
  }
}

/** Botão que abriu o editor de tags; recebe o foco de volta ao fechar. */
/** @type {HTMLElement|null} */ let _tagEditorTrigger = null;

/** Fecha o popover de tags do desktop, se aberto. */
function _closeTagEditor() {
  const open = document.querySelector('.txn-tag-pop');
  if (!open) return;
  document.querySelectorAll('.txn-tag-pop').forEach(pop => pop.remove());
  const trigger = _tagEditorTrigger;
  _tagEditorTrigger = null;
  if (trigger?.isConnected) {
    trigger.setAttribute('aria-expanded', 'false');
    trigger.focus({ preventScroll: true });
  }
}

/** Área dos chips no desktop: editor de UMA linha, grava na hora. @param {HTMLElement} button */
function _openTagEditor(button) {
  const id = button.getAttribute('data-tag-edit') || '';
  const transaction = _txns.find(item => item.id === id);
  const row = button.closest('.txn-row');
  if (!transaction || !row || _editSaving) return;
  _closeTagEditor();
  _tagEditorTrigger = button;
  button.setAttribute('aria-expanded', 'true');
  const pop = document.createElement('div');
  pop.className = 'txn-tag-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', tr('tags.editFor', { name: _mobileRowName(transaction) }));
  row.appendChild(pop);
  _renderTagEditor(pop, transaction, '');
  const input = /** @type {HTMLInputElement|null} */ (pop.querySelector('.txn-tag-search'));
  if (input) input.focus();
}

/** @param {HTMLElement} pop @param {any} transaction @param {string} query */
function _renderTagEditor(pop, transaction, query) {
  const current = Array.isArray(transaction.tags) ? transaction.tags : [];
  const currentKeys = new Set(current.map(TrxModel.tagKey));
  const chips = current.map(tag => `<span class="txn-tag txn-tag--editable">${_tagChipInner(tag)}`
    + `<button type="button" class="txn-tag-x" data-tag-remove="${esc(tag)}"`
    + ` aria-label="${htmlMessage('tags.removeTag', { tag })}">×</button></span>`).join('');
  const options = _tagOptions(query).filter(entry => !currentKeys.has(entry.key)).slice(0, 8);
  const name = TrxModel.normalizeTagInput(query);
  const exact = name && (currentKeys.has(TrxModel.tagKey(name)) || _tagMeta(TrxModel.tagKey(name)).registered);
  pop.innerHTML = `<label class="sr-only" for="txn-tag-search">${htmlMessage('tags.searchPlaceholder')}</label>`
    + `<input id="txn-tag-search" class="txn-tag-search" type="search" autocomplete="off"`
    + ` value="${esc(query)}" placeholder="${htmlMessage('tags.searchPlaceholder')}">`
    + `<div class="txn-tag-current" role="group" aria-label="${htmlMessage('tags.current')}">`
    + (chips || `<span class="txn-tag-opt-empty">${htmlMessage('tags.none')}</span>`)
    + '</div>'
    + `<div class="txn-tag-suggest">`
    + options.map(entry => _tagOptionHtml(entry)).join('')
    + (name && !exact ? `<button type="button" class="txn-tag-opt txn-tag-opt--create"`
      + ` data-tag-create="${esc(name)}">${esc(tr('tags.create', { tag: name }))}</button>` : '')
    + '</div>';
  const input = /** @type {HTMLInputElement|null} */ (pop.querySelector('.txn-tag-search'));
  if (input) {
    input.addEventListener('input', () => {
      const caret = input.value;
      _renderTagEditor(pop, transaction, caret);
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); _closeTagEditor(); return; }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const typed = TrxModel.normalizeTagInput(input.value);
      if (typed) _applySingleTag(transaction.id, 'add', typed, true).catch(() => {});
    });
  }
  pop.querySelectorAll('[data-tag-remove]').forEach(control => control.addEventListener('click', () => {
    _applySingleTag(transaction.id, 'remove', control.getAttribute('data-tag-remove') || '').catch(() => {});
  }));
  pop.querySelectorAll('[data-tag-choice]').forEach(control => control.addEventListener('click', () => {
    _applySingleTag(transaction.id, 'add', control.getAttribute('data-tag-name') || '').catch(() => {});
  }));
  const create = pop.querySelector('[data-tag-create]');
  if (create) create.addEventListener('click', () => {
    _applySingleTag(transaction.id, 'add', create.getAttribute('data-tag-create') || '', true).catch(() => {});
  });
  if (input && query) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

/** Miolo visual de um chip, sem o botão de remover. @param {string} tag */
function _tagChipInner(tag) {
  const meta = _tagMeta(TrxModel.tagKey(tag));
  const color = meta.color ? ` style="--tag-color:${meta.color}"` : '';
  return `<span class="txn-tag-dot" aria-hidden="true"${color}></span><span class="txn-tag-name">#${esc(tag)}</span>`;
}

/** Motivo neutro de um pulo vindo da rota. @param {string} reason */
function _tagSkipReason(reason) {
  try { return context.t('transacoes:http.' + reason); } catch { return reason; }
}

/** Associa/remove uma tag de UMA linha e atualiza a lista otimista.
 * @param {string} id @param {'add'|'remove'} action @param {string} tag
 * @param {boolean} [create] o usuário pediu para cadastrar uma tag nova */
async function _applySingleTag(id, action, tag, create = false) {
  const transaction = _txns.find(item => item.id === id);
  const mount = _mountGen;
  if (!transaction) return;
  _closeTagEditor();
  try {
    if (action === 'add' && create) await _createRegisteredTag(tag);
    const data = await _postEdit('/api/transaction-tags',
      action === 'add' ? { ids: [id], add: tag } : { ids: [id], remove: tag });
    if (mount !== _mountGen) return;
    const result = Array.isArray(data.results) ? data.results[0] : null;
    if (!result) throw new Error(tr('http.unknown'));
    if (result.status === 'skipped') {
      showToast(tr('tags.skipped', { reason: _tagSkipReason(result.reason) }), 'warning');
      return;
    }
    _rememberEdit(id, {
      notes: result.notes, descriptionText: result.descriptionText, tags: result.tags,
    });
    _txns = TrxModel.applyEditOverrides(_txns, _editOverrides);
    _renderTransactionsList();
    _focusEditButton('data-tag-edit', id);
    _localWriteToast(tr('tags.saved'), result.syncPending);
    if (result.status === 'ok') _refreshJointEdit(mount, result, transaction.date.slice(0, 7));
  } catch (e) {
    if (mount !== _mountGen) return;
    showToast(tr('tags.saveError', { detail: e.message }), 'error');
  }
}

/** Algum filtro saiu do repouso? Decide o rótulo "x de y" e o tooltip da lista. */
function _filterActive() {
  return filterState.kind !== 'all' || TrxModel.normalizeText(filterState.q).trim()
    || filterState.acct || filterState.cat || filterState.scope !== 'all' || filterState.installments
    || filterState.billMonth || filterState.grupo || filterState.tags.length > 0
    || filterState.tagMode !== 'any' || filterState.tagPresence !== 'any';
}

/** @type {{source:any[], filters:string, query:string, list:any[]}|null} */
let _filtered = null;

/** A extensão de uma busca só pode descartar linhas. Ao apagar um termo ou
 * trocar os demais filtros, volta ao recorte completo. */
function _filteredTransactions() {
  const { q, ...rest } = filterState;
  const filters = JSON.stringify(rest);
  const query = TrxModel.normalizeText(q).trim();
  const previous = _filtered?.source === _txns && _filtered.filters === filters ? _filtered : null;
  if (previous?.query === query) return previous.list;
  const base = previous && query.includes(previous.query) ? previous.list : _txns;
  const list = base.filter(transaction => TrxModel.matchesTransaction(transaction, filterState, query));
  _filtered = { source: _txns, filters, query, list };
  return list;
}

let _chartSearchTimer = 0;

/** Total do cabeçalho do dia; vazio quando não acrescenta nada.
 * @param {string} day @param {any[]} txns o dia inteiro */
function _dayTotalHtml(day, txns) {
  const dayAggregate = TrxModel.aggregate(txns);
  const actual = txns.filter(row => !TrxModel.isPayslipLine(row));
  // Dia só com linhas do holerite não tem total: nem valor, nem "—". Dia com UM lançamento
  // elegível imprimia o mesmo número duas vezes, a 25px de distância: o total só acrescenta quando
  // há o que somar (F13 da revisão de design de 09/2026). `excludedCount` mantém o total mesmo com
  // uma linha só: ali ele diz que há movimento fora do recorte comparável.
  if (!actual.length || (dayAggregate.eligible.length === 1 && !dayAggregate.excludedCount
    && actual.length === 1)) return '';
  if (!dayAggregate.eligible.length) {
    return `<span role="img" data-tooltip="${esc(TrxModel.noTotalTip(txns, { scope: fmtDayHeader(day) }))}" aria-label="${htmlMessage('noTotal')}">—</span>`;
  }
  return `${htmlMessage('netBudget')} ${fmtSigned(dayAggregate.net, { plus: true })}`;
}

function _renderTransactionsList({ preserveEditor = false, deferCharts = false } = {}) {
  if (!trxList) return;
  const list = _filteredTransactions();
  const active = _filterActive();
  _pruneSelection(list);
  const paged = TrxModel.paginateByDay(list, _page, PAGE_SIZE);
  preserveEditor &&= _page === paged.page;
  _page = paged.page;
  // Maior despesa do MÊS (não do recorte filtrado) — é a semântica que o card
  // do topo tinha.
  const largestId = TrxModel.aggregate(_txns, { asOf: todayISO() }).largestExpense?.id ?? null;
  let html = '';
  for (const { date: day, all: txns, rows } of paged.days) {
    const lbl = fmtDayHeader(day) + (isFutureDate(day) ? ' · ' + tr('future') : '');
    const dayTotal = _dayTotalHtml(day, txns);
    html += `
      <div class="trx-day" role="heading" aria-level="2">
        <span class="trx-day-lbl">${esc(lbl)}</span>
        <span class="trx-day-rule"></span>
        <span class="trx-day-total">${dayTotal}</span>
      </div>
      <div class="trx-day-rows" role="list">${rows.map(t => _txnRowHtml(t, largestId)).join('')}</div>`;
  }
  if (!paged.days.length) {
    // Mês sem NENHUMA transação não é "filtro sem resultado": o escopo "No
    // orçamento" nasce ativo e não pode transformar ausência em culpa do filtro.
    // O vazio substitui o conteúdo de `.trx-list`, que já é um card: sem uma
    // segunda borda/fundo. O vazio standalone das demais páginas segue com .card.
    html = _txns.length === 0
      ? emptyState(tr('emptyMonth'), { plain: true })
      : emptyState(tr('emptyFilter'), { plain: true });
  } else {
    html = COLUMN_HEAD + html + _paginationHtml(paged);
  }
  keepViewState(trxList, () => _replaceTransactionRows(html, preserveEditor));

  _renderRangeStrip(list);
  _renderFilterBadge();
  _renderTagFilterOptions();
  _renderBulkBar();
  window.clearTimeout(_chartSearchTimer);
  if (deferCharts) _chartSearchTimer = window.setTimeout(() => _renderCharts(list), 120);
  else _renderCharts(list);

  const fCount = document.getElementById('f-count');
  if (fCount) {
    const counts = _listCounts(list);
    const countTxt = counts.payslipOnly ? htmlMessage('payslip.count', { count: list.length })
      : htmlMessage(active ? 'filteredCount' : 'count', counts);
    // Total do mês termina hoje (DV7); a lista mostra o futuro com "· futuro".
    // Em mês futuro nada aconteceu ainda: o total é dos lançamentos futuros, e
    // o rótulo diz isso.
    const aggregate = TrxModel.monthAggregate(list, viewMonth);
    // Entradas e saídas eram dois glass cards no topo; viraram o resumo do
    // header da lista, ao lado da contagem que já morava aqui.
    // Rotulados com o nome dos próprios filtros (Entradas/Saídas): sem rótulo,
    // os dois números antes do líquido não diziam o que eram.
    let flowTxt = '';
    const listTip = TrxModel.listTotalsTip({
      future: aggregate.future, income: aggregate.totalIn, expense: aggregate.totalOut, net: aggregate.net,
      // Mesmo corte do `monthAggregate`: no mês em andamento o realizado termina hoje.
      asOf: aggregate.future ? null : todayISO(),
    });
    const payslip = list.filter(TrxModel.isPayslipLine);
    if (payslip.length && payslip.length === list.length) {
      const total = payslip.reduce((sum, row) => sum - row.amount, 0);
      flowTxt = ` · <span data-tooltip="${htmlMessage('payslip.totalTip')}">${htmlMessage('payslip.total')}`
        + ` <span class="trx-total prv">${fmtForCurrency('BRL')(total)}</span></span>`;
    } else if (aggregate.eligible.length) {
      flowTxt = ` · <span data-tooltip="${esc(listTip)}">${htmlMessage(aggregate.future ? 'inflowsFuture' : 'inflows')} <span class="trx-total prv val-pos">${fmtSigned(aggregate.totalIn, { plus: true })}</span>`
        + ` · ${htmlMessage(aggregate.future ? 'outflowsFuture' : 'outflows')} <span class="trx-total prv val-out">${fmtSigned(aggregate.totalOut)}</span></span>`;
    } else if (list.length) {
      const noTotalTip = TrxModel.noTotalTip(list, {
        // Mesmo corte do `monthAggregate`: no mês em andamento o realizado
        // termina hoje; lançamento futuro aparece na lista, mas não no total.
        asOf: aggregate.future ? null : todayISO(),
      });
      flowTxt = ` · <span role="img" data-tooltip="${esc(noTotalTip)}" aria-label="${htmlMessage('noTotal')}">${htmlMessage('noTotal')}</span>`;
    }
    if (payslip.length && payslip.length < list.length) {
      flowTxt += ` · <span>${htmlMessage('payslip.excluded')}</span>`;
    }
    // O resultado do recorte só entra quando difere do que o cabeçalho já mostra.
    const headNet = TrxModel.monthAggregate(_txns.filter(row => row.date.startsWith(viewMonth)), viewMonth).net;
    const totTxt = active && aggregate.eligible.length
      && Math.round(aggregate.net * 100) !== Math.round(headNet * 100)
      ? ` · <span data-tooltip="${esc(listTip)}">${htmlMessage('netBudget')} <span class="trx-total prv">${fmtSigned(aggregate.net, { plus: true })}</span></span>`
      : '';
    fCount.innerHTML = `${countTxt}${_scopeHiddenHtml(counts.shown)}${flowTxt}${totTxt}`;
    prepareTooltipTargets(fCount);
  }
}

/** Quantas o escopo de orçamento esconde sob os demais filtros, com o botão que mostra todas.
 * @param {number} shown */
function _scopeHiddenHtml(shown) {
  if (filterState.scope === 'all') return '';
  const unscoped = { ...filterState, scope: 'all' };
  const query = TrxModel.normalizeText(filterState.q).trim();
  const count = _listCounts(_txns.filter(row => TrxModel.matchesTransaction(row, unscoped, query))).shown - shown;
  if (count <= 0) return '';
  const key = filterState.scope === 'on' ? 'hiddenOffBudget' : 'hiddenOnBudget';
  return ` · ${htmlMessage(key, { count })} <button type="button" class="trx-scope-show" data-show-scope>`
    + `${htmlMessage('showHidden')}</button>`;
}

function _showAllScopes() {
  const select = /** @type {HTMLSelectElement|null} */ (document.getElementById('f-scope'));
  if (!select) return;
  select.value = 'all';
  select.dispatchEvent(new Event('change'));
  select.focus();
}

function loadTransacoes(month, options = {}) {
  if (month !== viewMonth) {
    _inlineEditor = null;
    _page = 0;
  }
  viewMonth = month;
  _supersedeDelivery();
  const range = _range();
  const initial = Object.freeze({
    mount: _mountGen, gen: ++_loadGen, revision: 0, month,
    range: range ? Object.freeze(range) : null,
  });
  _delivery = { context: initial, status: 'carregando' };
  _invalidateReviews();
  _invalidateReviewOperations();
  /** @type {Promise<any>} */ let pending = Promise.resolve();
  const belongs = () => _delivery?.context.gen === initial.gen && initial.mount === _mountGen;
  /** @param {TransacoesData} json @param {boolean} awaitReviews @param {boolean} [fresh] */
  const render = (json, awaitReviews, fresh) => {
    if (!belongs() || !Array.isArray(json.transactions)) return;
    const context = _nextDelivery(_delivery.context);
    pending = _renderTransacoes(json, context, awaitReviews, fresh !== false).catch(() => {});
  };
  _renderFresh = json => {
    if (!belongs() || !Array.isArray(json.transactions)) return;
    // Uma releitura pós-edição substitui também a base ainda em voo.
    _loader.invalidate();
    render(json, false, true);
  };
  return _loader.load(`/api/transacoes?month=${month}`, {
    onData: (json, fresh) => render(json, !!options.awaitReviews, fresh),
    retry: () => { if (_isCurrent(initial)) loadTransacoes(month); },
  }).then(() => {
    if (_isCurrent(initial)) _delivery.status = 'erro';
    return pending;
  });
}

/** @param {TransacoesData} json @param {LoadContext} context @returns {RangeState} */
function _newRangeState(json, context) {
  return {
    context, json, base: TrxModel.withPayslipLines(json),
    order: context.range ? TrxModel.monthsInRange(context.range).filter(month => month !== context.month) : [],
    extras: new Map(), missing: new Set(),
  };
}

/** Junta o mês aberto com os complementos na ordem do intervalo, sem duplicar
 * id — o mês aberto vence.
 * @param {RangeState} state @returns {any[]} */
function _composeRangeTxns(state) {
  const txns = state.base.slice();
  const seen = new Set(txns.map(transaction => transaction.id));
  for (const month of state.order) {
    for (const transaction of state.extras.get(month) || []) {
      if (seen.has(transaction.id)) continue;
      seen.add(transaction.id);
      txns.push(transaction);
    }
  }
  return txns;
}

/** A semana do Resumo semanal cruza a virada do mês sempre que o domingo cai
 * perto dela, e o payload é de UM mês. O mês vizinho entra como complemento:
 * se a busca falhar, a lista fica menor, nunca errada — e a faixa avisa que os
 * dados estão parciais, com nova tentativa.
 * @param {RangeState} state @param {string[]} [months] */
async function _mergeRangeMonths(state, months) {
  const targets = months || state.order;
  for (const month of targets) {
    try {
      const result = await cachedFetch(`/api/transacoes?month=${month}`, {
        onUpdate: fresh => _applyExtraMonth(state, month, fresh, true),
      });
      if (!_isCurrent(state.context)) return;
      // O complemento também é o mês inteiro: fresco, ele corrige a série
      // retida. Do cache não entra, para não desfazer uma edição recente.
      if (!_applyExtraMonth(state, month, result && result.data, !result?.fromCache)) {
        state.missing.add(month);
      }
    } catch {
      if (!_isCurrent(state.context)) return;
      state.missing.add(month);
    }
  }
}

/** Guarda o mês complementar no estado do intervalo. A revalidação do cache chega
 * depois da pintura: se o intervalo ainda for o ativo, a lista e o total são
 * recompostos. @param {RangeState} state @param {string} month @param {any} json
 * @param {boolean} fresh vindo do servidor @returns {boolean} o payload tinha lista */
function _applyExtraMonth(state, month, json, fresh) {
  if (!Array.isArray(json?.transactions) || !_isCurrent(state.context)) return false;
  state.extras.set(month, TrxModel.withPayslipLines(json));
  state.missing.delete(month);
  if (fresh) _replaceHistoryMonth(month, json);
  if (_rangeState === state) {
    _publishTransactions(state, false, false, false).catch(() => {});
  }
  return true;
}

/** Pinta cabeçalho, filtros e lista a partir de um conjunto já composto.
 * @param {any[]} viewTxns transações do mês aberto @param {any[]} txns lista final
 * @param {boolean} [fresh] payload veio do servidor, não do cache a revalidar */
function _paintTransactions(viewTxns, txns, fresh) {
  _txns = TrxModel.applyEditOverrides(txns, _editOverrides);
  if (_pendingGroupParam !== null) {
    const sameMonth = viewMonth === _pendingGroupParamMonth;
    const valid = sameMonth ? TrxModel.validGroupParam(_pendingGroupParam, _txns) : '';
    // Cache antigo pode não ter `groupId` (contrato anterior) ou ainda não
    // conhecer o grupo: o parâmetro só é descartado quando o dado FRESCO diz
    // que o grupo não existe — senão o link do Dashboard abriria sem filtro.
    if (valid || fresh || !sameMonth) {
      filterState.grupo = valid;
      // Os gráficos não contam as linhas do holerite: abri-los só mostraria cartões vazios.
      _chartsForcedOpen = Boolean(valid) && !valid.startsWith('holerite:');
      _pendingGroupParam = null;
    }
  }
  Object.assign(filterState, TrxModel.reconcileFilters(filterState, _txns));
  _trxNav.render(viewMonth);
  renderHead(viewTxns);

  // Conta e categoria saem de `_txns`, não do payload: com o recorte cruzando a
  // virada do mês, os selects têm de cobrir os dois meses que a lista mostra.
  const accts = TrxModel.sortLabels([...new Set(_txns.filter(t => !TrxModel.isPayslipLine(t))
    .map(t => t.accountName))]);
  const cats = TrxModel.sortLabels([...new Set(_txns.map(t => t.categoryName).filter(Boolean))]);
  const fAcct = document.getElementById('f-acct');
  const fCat = document.getElementById('f-cat');
  if (fAcct) {
    fAcct.innerHTML = `<option value="">${htmlMessage('filters.accounts')}</option>` + accts.map(a => `<option>${esc(a)}</option>`).join('')
      + (_txns.some(TrxModel.isPayslipLine)
        ? `<option value="${TrxModel.PAYSLIP_ACCOUNT}">${htmlMessage('payslip.accountOption')}</option>` : '');
    fAcct.value = filterState.acct;
  }
  if (fCat) {
    fCat.innerHTML = `<option value="">${htmlMessage('filters.categories')}</option>` + cats.map(c => `<option>${esc(c)}</option>`).join('');
    fCat.value = filterState.cat;
  }
  const fScope = document.getElementById('f-scope');
  if (fScope) fScope.value = filterState.scope;

  _renderTransactionsList({ preserveEditor: true });
  // Cor e cadastro das tags chegam depois da lista; uma segunda pintura põe a
  // bolinha certa e o tracejado de "só na nota". A leitura fica em cache.
  if (!_tagCatalog) {
    const delivery = _delivery?.context;
    _ensureTagCatalog().then(() => {
      if (_isCurrent(delivery) && _txns.length) _renderTransactionsList({ preserveEditor: true });
    }).catch(() => {});
  }
  _ensureHistory();
}

/** @typedef {import('./data-contract').DataSuccess<'/api/transacoes'>} TransacoesData */
/** @param {TransacoesData} json @param {LoadContext} context @param {boolean} awaitReviews
 * @param {boolean} fresh payload veio do servidor (não do cache a revalidar) */
async function _renderTransacoes(json, context, awaitReviews, fresh) {
  const state = _newRangeState(json, context);
  await _mergeRangeMonths(state);
  if (!_isCurrent(context)) return;
  const refreshReviews = !_rangeState || _rangeState.context.gen !== context.gen
    || !TrxModel.sameReviewCounts(_rangeState.json.reviewCounts, json.reviewCounts)
    || !!trxUncat?.querySelector('[aria-busy="true"]') || !!trxPayee?.querySelector('[aria-busy="true"]');
  await _publishTransactions(state, awaitReviews, refreshReviews, fresh);
}

/** Publicação síncrona do conjunto confirmado e das seções que o descrevem.
 * @param {RangeState} state @param {boolean} awaitReviews @param {boolean} refreshReviews
 * @param {boolean} [fresh] payload fresco; ausente é tratado como cache */
async function _publishTransactions(state, awaitReviews, refreshReviews, fresh) {
  const txns = _composeRangeTxns(state);
  if (!_isCurrent(state.context)) return;
  _rangeState = state;
  _serverMonth = state.json.currentMonth || null;
  _delivery.status = state.missing.size ? 'parcial' : 'completo';
  // Payload primário fresco é a verdade do mês inteiro: mantém coerente a
  // série que o acumulado usa quando este mês virar histórico. O cache que
  // apenas revalida não entra (`fresh`), e o recorte não é armazenado.
  if (fresh) _replaceHistoryMonth(state.context.month, state.json);
  _paintTransactions(state.base, txns, fresh);
  // A folha de um lançamento que o dado novo não tem mais sai com ele.
  if (_txnSheet && !_txnSheet.saving && !state.missing.size
    && !txns.some(row => row.id === _txnSheet?.transaction.id)) _closeTransactionSheet();
  if (refreshReviews) {
    _invalidateReviews();
    _invalidateReviewOperations();
  }
  const counts = state.json.reviewCounts;
  const reviews = refreshReviews ? [
    loadUncategorizedReview(counts ? counts.category : null),
    loadPayeeReview(counts ? counts.payee : null),
  ] : [];
  revealContent({ loading: trxLoading, content: trxContent, head: trxHead });
  if (awaitReviews) await Promise.all(reviews);
}

// ─── GRÁFICOS ────────────────────────────────────────────────────────────────
// Painel recolhível entre os filtros e a lista. "Gasto" é a despesa líquida da
// fonte única (ver `spendingByGroup` no model): os totais por grupo batem com a
// rosca do Dashboard. Os três cards seguem os filtros ativos da lista; o
// acumulado ignora só o intervalo de datas (`de`/`ate`), porque compara o mês.

const CHARTS_KEY = 'actualplus-trx-charts';
const GROUP_BARS = 6;
/** Deep link `?grupo=` abre o painel sem gravar a preferência. */
let _chartsForcedOpen = false;
/** `?grupo=` da URL, validado no primeiro desenho (precisa da lista carregada). @type {string|null} */
let _pendingGroupParam = null;
/** Mês do deep link: navegar para outro mês não reaplica o filtro do link. */
let _pendingGroupParamMonth = '';
/** @type {any} */ let _chartCum = null;
/** Meses anteriores já lidos (payload cru), para a média do acumulado. @type {Map<string, any[]>} */
const _history = new Map();
/** @type {Set<string>} */ const _historyPending = new Set();

function _chartsPref() {
  try { return window.localStorage.getItem(CHARTS_KEY) === '1'; } catch { return false; }
}

function _chartsOpen() {
  return _chartsForcedOpen || _chartsPref();
}

function _toggleCharts() {
  const next = !_chartsOpen();
  _chartsForcedOpen = false;
  try { window.localStorage.setItem(CHARTS_KEY, next ? '1' : '0'); } catch { /* sem armazenamento: vale a sessão */ }
  _renderCharts();
}

/** Põe o filtro de grupo no estado e na URL. @param {string} grupo */
function _setGroupFilter(grupo) {
  filterState.grupo = grupo;
  _page = 0;
  const params = new URLSearchParams(window.location.search);
  if (grupo) params.set('grupo', grupo); else params.delete('grupo');
  window.history.replaceState(null, '', window.location.pathname + (params.size ? '?' + params : ''));
  _renderTransactionsList();
}

/** @param {string} name */
function _setSearch(name) {
  filterState.q = filterState.q === name ? '' : name;
  const input = /** @type {HTMLInputElement|null} */ (document.getElementById('f-search'));
  if (input) input.value = filterState.q;
  _page = 0;
  _renderTransactionsList();
}

function _asOfForSpending() {
  return monthRegime(viewMonth) === 'future' ? undefined : todayISO();
}

/** Mês exibido × média dos anteriores, com os filtros da lista menos o intervalo. */
/** @param {any[]} list */
function _comparison(list) {
  const base = { ...filterState, de: '', ate: '', billMonth: '' };
  const query = TrxModel.normalizeText(base.q).trim();
  const keep = (/** @type {any} */ t) => TrxModel.matchesTransaction(t, base, query);
  const unbounded = !filterState.de && !filterState.ate && !filterState.billMonth;
  const current = (unbounded ? list : _txns).filter(t => t.date.slice(0, 7) === viewMonth && (unbounded || keep(t)));
  const history = TrxModel.previousMonths(viewMonth).filter(m => _history.has(m)).map(m => {
    const raw = _history.get(m) || [];
    return { month: m, transactions: raw.filter(keep), rawCount: raw.length };
  });
  return TrxModel.monthComparison({ month: viewMonth, today: todayISO(), current, history });
}

/** Lista de transações de um payload, ou null se ele não a traz.
 * @param {any} json @returns {any[]|null} */
function _historyTransactions(json) {
  const list = json && json.transactions;
  return Array.isArray(list) ? list : null;
}

/** O mês que chegou faz parte da janela do mês EXIBIDO agora? A requisição
 * pode ter partido de outro mês (ou o mês pode ter mudado) antes de resolver:
 * quem decide o redesenho é a visão atual, não a que pediu o dado.
 * @param {string} month @returns {boolean} */
function _inHistoryWindow(month) {
  return TrxModel.previousMonths(viewMonth).includes(month);
}

/** Um payload fresco de mês inteiro SUBSTITUI a série retida: a edição que
 * muda a categoria de um lançamento precisa chegar à média do mês seguinte.
 * Só é chamado com dado do servidor — cache vencido nunca cobre o histórico —
 * e com `json` mensal completo, nunca a composição do recorte de data.
 * @param {string} month @param {any} json @returns {boolean} atualizou? */
function _replaceHistoryMonth(month, json) {
  const list = _historyTransactions(json);
  if (!list) return false;
  if (!_history.has(month) && !_inHistoryWindow(month)) return false;
  _history.set(month, list);
  return true;
}

/** Relê um mês que a edição tocou sem ser o exibido. O dado chega depois (até
 * depois de navegar) e substitui a série retida, sem confundir o mês aberto.
 * @param {string} month */
function _reloadHistoryMonth(month) {
  const mount = _mountGen;
  const apply = json => {
    if (mount !== _mountGen || !json || !json.ok) return;
    if (_replaceHistoryMonth(month, json) && _inHistoryWindow(month)) _renderCharts();
  };
  cachedFetch(`/api/transacoes?month=${month}`, { onUpdate: apply })
    .then(result => { if (result && !result.fromCache) apply(result.data); })
    .catch(() => {});
}

/** Lê os 3 meses anteriores (cache do aparelho) e redesenha quando chegam. */
function _ensureHistory() {
  const mount = _mountGen;
  const month = viewMonth;
  for (const m of TrxModel.previousMonths(month)) {
    if (_history.has(m) || _historyPending.has(m)) continue;
    _historyPending.add(m);
    let updated = false;
    /** Substitui a série do mês e redesenha o acumulado. @param {any[]} list */
    const store = list => {
      if (mount !== _mountGen) return;
      _history.set(m, list);
      // A leitura pode ter sido pedida por outro mês (troca com requisições em
      // voo): redesenha quando ela pertence à janela do mês exibido no momento
      // em que o dado chega, senão a média de junho ficaria presa em março.
      if (_inHistoryWindow(m)) _renderCharts();
    };
    cachedFetch(`/api/transacoes?month=${m}`, {
      background: true,
      // O cache responde primeiro e revalida em segundo plano. Sem ouvir a
      // revalidação, a média ficaria presa no payload vencido: o
      // `_history.has(m)` impede uma nova leitura pelo resto da sessão.
      onUpdate: fresh => {
        const list = _historyTransactions(fresh);
        if (!list) return;
        updated = true;
        store(list);
      },
    }).then(result => {
      _historyPending.delete(m);
      if (updated) return;
      const list = _historyTransactions(result && result.data);
      if (list) store(list);
    }).catch(() => { _historyPending.delete(m); });
  }
}

/** @param {{name: string|null, id: string}} group */
function _groupName(group) {
  return group.id === TrxModel.NO_GROUP || !group.name ? tr('charts.group.none') : group.name;
}

const _pct = (/** @type {number} */ value) => context.number(value, { maximumFractionDigits: 0 });

/** Uma barra horizontal clicável (ou só texto, sem ação).
 * @param {{label: string, value: number, pct: number, aria: string, action?: string, pressed?: boolean, data?: string}} o */
function _barHtml(o) {
  const inner = `<span class="trx-bar-lbl">${esc(o.label)}</span>`
    + `<span class="trx-bar-val prv">${fmtBRL(o.value)}<small>${_pct(o.pct)}%</small></span>`
    + `<span class="trx-bar-track" aria-hidden="true"><span class="trx-bar-fill" style="width:${Math.max(2, Math.min(100, o.pct)).toFixed(1)}%"></span></span>`;
  if (!o.action) return `<li><div class="trx-bar" role="group" aria-label="${esc(o.aria)}">${inner}</div></li>`;
  return `<li><button type="button" class="trx-bar" ${o.data} aria-pressed="${o.pressed ? 'true' : 'false'}"`
    + ` aria-label="${esc(o.aria + '. ' + o.action)}" data-tooltip="${esc(o.aria)}">${inner}</button></li>`;
}

/** @param {ReturnType<typeof TrxModel.spendingByGroup>} groups */
function _groupsCardHtml(groups) {
  const shown = groups.groups.slice(0, GROUP_BARS);
  const rest = groups.groups.slice(GROUP_BARS);
  let rows = shown.map(g => {
    const name = _groupName(g);
    const pressed = filterState.grupo === g.id;
    return _barHtml({
      label: name, value: g.value, pct: g.pct, pressed, data: `data-trx-group="${esc(g.id)}"`,
      aria: tr('charts.group.aria', { name, value: fmtBRL(g.value), percent: _pct(g.pct) }),
      action: tr(pressed ? 'charts.group.unfilter' : 'charts.group.filter'),
    });
  }).join('');
  if (rest.length) {
    const value = rest.reduce((sum, g) => sum + g.value, 0);
    const label = tr('charts.group.others', { count: rest.length });
    rows += _barHtml({ label, value, pct: groups.total > 0 ? value / groups.total * 100 : 0,
      aria: tr('charts.group.aria', { name: label, value: fmtBRL(value), percent: _pct(value / groups.total * 100) }) });
  }
  const body = rows ? `<ul class="trx-bars">${rows}</ul>` : `<p class="text-note">${htmlMessage('charts.group.empty')}</p>`;
  return _chartCardHtml('charts.group', body);
}

/** @param {ReturnType<typeof TrxModel.topPayees>} payees */
function _payeesCardHtml(payees) {
  const rows = payees.items.map(p => {
    const name = p.name || tr('charts.payees.none');
    const pressed = Boolean(p.name) && filterState.q === p.name;
    return _barHtml({
      label: name, value: p.value, pct: p.pct, pressed, data: `data-trx-payee="${esc(p.name)}"`,
      aria: tr('charts.payees.aria', { name, value: fmtBRL(p.value), percent: _pct(p.pct) }),
      action: p.name ? tr(pressed ? 'charts.payees.unfilter' : 'charts.payees.filter') : undefined,
    });
  }).join('');
  const body = rows ? `<ul class="trx-bars">${rows}</ul>` : `<p class="text-note">${htmlMessage('charts.payees.empty')}</p>`;
  return _chartCardHtml('charts.payees', body);
}

/** @param {any} comparison */
function _cumulativeCardHtml(comparison) {
  const last = comparison.days - 1;
  let note = '';
  if (!comparison.days) note = tr('charts.cumulative.empty');
  else if (!comparison.historyCount) note = tr('charts.cumulative.noHistory');
  else if (comparison.historyCount < 3) note = tr('charts.cumulative.partialNote', { count: comparison.historyCount });
  const alt = last >= 0
    ? [tr('charts.cumulative.aria', { value: fmtBRL(comparison.current[last]) }),
      comparison.average ? tr('charts.cumulative.ariaAverage', { value: fmtBRL(comparison.average[last]) }) : '']
      .filter(Boolean).join('; ') + '.'
    : '';
  const plot = comparison.days
    ? `<div class="trx-cum-plot"><canvas id="trx-cum-canvas" role="img" aria-label="${esc(alt)}"></canvas></div>` : '';
  return _chartCardHtml('charts.cumulative', plot + (note ? `<p class="text-note trx-cum-note">${esc(note)}</p>` : ''));
}

/** @param {string} prefix chave de i18n (`charts.group`…) @param {string} body */
function _chartCardHtml(prefix, body) {
  return `<article class="trx-chart-card"><h3 class="trx-chart-title">${htmlMessage(prefix + '.title')}`
    + `${infoIcon(tr(prefix + '.info'))}</h3>${body}</article>`;
}

function _summaryText(groups, comparison, payees) {
  const s = TrxModel.chartsSummary({ groups, comparison, payees });
  const parts = [];
  if (s.topGroup) parts.push(tr('charts.summary.group', { name: _groupName({ id: groups.groups[0].id, name: s.topGroup.name }), percent: _pct(s.topGroup.pct) }));
  if (s.accumulated != null) {
    parts.push(s.average != null
      ? tr('charts.summary.accumulatedVs', { value: fmtBRL(s.accumulated), average: fmtBRL(s.average) })
      : tr('charts.summary.accumulated', { value: fmtBRL(s.accumulated) }));
  }
  if (s.topPayee) parts.push(tr('charts.summary.payee', { name: s.topPayee.name }));
  return parts.length ? parts.join(' · ') : tr('charts.summary.empty');
}

function _groupFilterName() {
  if (filterState.grupo === TrxModel.NO_GROUP) return tr('charts.group.none');
  const found = _txns.find(t => TrxModel.groupKeyOf(t) === filterState.grupo);
  // Grupo do holerite num mês sem holerite: o nome vem do id, que nunca vai à tela.
  if (!found && filterState.grupo.startsWith('holerite:')) {
    return tr('payslip.group.' + filterState.grupo.split(':')[1]);
  }
  return found?.groupName || filterState.grupo;
}

/** Chave da barra (grupo ou favorecido) que estava com o foco, se ele estava
 * dentro do painel. O redesenho troca os botões: sem devolver o foco, quem usa
 * teclado cai no `<body>` e perde o lugar. @param {HTMLElement} body */
function _chartBarFocusKey(body) {
  const active = document.activeElement;
  if (!active || !body.contains(active)) return null;
  for (const attr of /** @type {const} */ (['data-trx-group', 'data-trx-payee'])) {
    if (active.hasAttribute(attr)) return { attr, value: active.getAttribute(attr) || '' };
  }
  return null;
}

/** @param {HTMLElement} body @param {{attr: 'data-trx-group'|'data-trx-payee', value: string}|null} focus */
function _restoreChartBarFocus(body, focus) {
  if (!focus) return;
  const bar = body.querySelector(`[${focus.attr}="${CSS.escape(focus.value)}"]`);
  const target = bar || document.getElementById('trx-charts-toggle');
  if (target) /** @type {HTMLElement} */ (target).focus();
}

/** @type {{root:HTMLElement, list:any[], history:any[][], key:string}|null} */
let _chartsRendered = null;

function _renderCharts(list = _filteredTransactions()) {
  const root = document.getElementById('trx-charts');
  const body = document.getElementById('trx-charts-body');
  const toggle = document.getElementById('trx-charts-toggle');
  const summary = document.getElementById('trx-charts-summary');
  const pill = document.getElementById('trx-charts-filter');
  if (!root || !body || !toggle || !summary || !pill) return;
  window.clearTimeout(_chartSearchTimer);
  const open = _chartsOpen();
  const asOf = _asOfForSpending();
  const history = TrxModel.previousMonths(viewMonth).map(month => _history.get(month));
  const key = JSON.stringify([viewMonth, todayISO(), asOf, open, filterState.q, filterState.grupo,
    _filtered?.filters]);
  if (_chartsRendered?.root === root && _chartsRendered.list === list && _chartsRendered.key === key
    && history.every((rows, index) => rows === _chartsRendered?.history[index])) return;
  _chartsRendered = { root, list, history, key };
  const focus = _chartBarFocusKey(body);
  toggle.setAttribute('aria-expanded', String(open));
  root.classList.toggle('is-open', open);
  body.hidden = !open;
  summary.hidden = open;

  if (filterState.grupo) {
    const name = _groupFilterName();
    pill.hidden = false;
    pill.innerHTML = `<span class="trx-gpill"><span class="trx-gpill-lbl">${esc(tr('charts.groupFilter.pill', { name }))}</span>`
      + `<button type="button" class="trx-gpill-x" aria-label="${esc(tr('charts.groupFilter.remove', { name }))}"><span aria-hidden="true">×</span></button></span>`;
  } else { pill.hidden = true; pill.innerHTML = ''; }

  const groups = TrxModel.spendingByGroup(list, { asOf });
  const payees = TrxModel.topPayees(list, { asOf });
  const comparison = _comparison(list);
  // Só linhas do holerite: os gráficos não as contam, e "R$ 0,00" diria que nada foi descontado.
  const payslipOnly = list.length > 0 && list.every(TrxModel.isPayslipLine);
  summary.textContent = payslipOnly ? tr('charts.summary.payslip') : _summaryText(groups, comparison, payees);
  summary.title = summary.textContent;

  _destroyCumulative();
  if (!open) { body.innerHTML = ''; _restoreChartBarFocus(body, focus); return; }
  body.innerHTML = payslipOnly ? `<p class="text-note">${htmlMessage('charts.summary.payslip')}</p>`
    : _groupsCardHtml(groups) + _cumulativeCardHtml(comparison) + _payeesCardHtml(payees);
  prepareTooltipTargets(body);
  if (!payslipOnly && comparison.days) _drawCumulative(comparison);
  _restoreChartBarFocus(body, focus);
}

function _destroyCumulative() {
  if (Charts) Charts.destroyChart(_chartCum);
  _chartCum = null;
}

/** @param {any} comparison */
function _drawCumulative(comparison) {
  if (!Charts) return;
  const mount = _mountGen;
  // `ensureChartJs` resolve depois: outro mês pode ter sido aberto nesse meio
  // tempo, e este desenho já não vale. O desenho do mês atual substitui.
  const month = viewMonth;
  const canvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById('trx-cum-canvas'));
  Charts.ensureChartJs().then(() => {
    if (!canvas?.isConnected || mount !== _mountGen || month !== viewMonth || !window.Chart) return;
    _destroyCumulative();
    const c = Charts.chartColors();
    const days = comparison.days;
    const labels = Array.from({ length: days }, (_, i) => String(i + 1));
    const datasets = [{
      label: tr('charts.cumulative.month'), data: comparison.current.map((/** @type {number} */ v) => v / 100),
      borderColor: c.blue, backgroundColor: c.blue, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.15,
    }];
    if (comparison.average) {
      datasets.push({
        label: comparison.historyCount < 3
          ? tr('charts.cumulative.averagePartial', { count: comparison.historyCount }) : tr('charts.cumulative.average'),
        data: comparison.average.map((/** @type {number} */ v) => v / 100),
        borderColor: c.muted, backgroundColor: c.muted, borderWidth: 2, borderDash: [6, 4], pointRadius: 0, pointHoverRadius: 4, tension: 0.15,
      });
    }
    _chartCum = new window.Chart(canvas, {
      type: 'line',
      data: { labels, datasets },
      options: Charts.defaultOptions({
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: datasets.length > 1, position: 'bottom', labels: { color: c.text, font: Charts.chartFont(), boxWidth: 18, boxHeight: 2 } },
          tooltip: {
            callbacks: {
              title: (/** @type {any[]} */ items) => tr('charts.cumulative.day', { day: items[0].label }),
              label: (/** @type {any} */ item) => Charts.maskMoney(`${item.dataset.label}: ${fmtBRL(Math.round(item.raw * 100))}`),
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 12 } },
          y: { beginAtZero: true, grid: { color: c.border }, ticks: { color: c.muted, font: Charts.chartFont(), maxTicksLimit: 5, callback: Charts.brlTick() } },
        },
      }),
    });
  }).catch(() => {});
}

function _setupChartsPanel() {
  const toggle = document.getElementById('trx-charts-toggle');
  const body = document.getElementById('trx-charts-body');
  const pill = document.getElementById('trx-charts-filter');
  if (toggle) toggle.addEventListener('click', _toggleCharts);
  if (body) {
    body.addEventListener('click', event => {
      const target = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-trx-group], [data-trx-payee]'));
      if (!target) return;
      if (target.hasAttribute('data-trx-group')) {
        const id = target.getAttribute('data-trx-group') || '';
        _setGroupFilter(filterState.grupo === id ? '' : id);
      } else {
        _setSearch(target.getAttribute('data-trx-payee') || '');
      }
    });
  }
  if (pill) pill.addEventListener('click', event => {
    if (/** @type {HTMLElement} */ (event.target).closest('.trx-gpill-x')) _setGroupFilter('');
  });
}

// ─── REVISÃO DE TRANSAÇÕES SEM CATEGORIA ─────────────────────────────────────
// Card com cada transação pendente e um <select> de categorias pré-selecionado
// pela sugestão do LLM (smart default). O usuário confirma/troca e aplica.

// D1 (revisão visual de 26/09/2026): as duas revisões ficam ACIMA do extrato,
// e abertas empurravam a busca para y≈666 e o primeiro lançamento para y≈744
// numa tela de 993px com só quatro pendências. Cada uma vira uma faixa de uma
// linha, recolhida, que diz quantas há e quantas já têm sugestão pronta; abrir
// é uma ação. Recolher só esconde o corpo (`hidden`): seleção e texto digitado
// continuam no DOM, e nada é aplicado por abrir ou fechar. O estado aberto fica
// por aparelho (`data-dobra`, web/dobras.js) e sobrevive a re-render e recarga.

const REVIEW_ICONS = { meli: '#icon-cart', category: '#icon-tag', payee: '#icon-person' };

/**
 * Miolo de uma linha do card "Para revisar": ícone do tipo, nome, contagem em
 * pílula, situação e seta. Todas as linhas (pronta, carregando, erro) usam a
 * mesma anatomia e a mesma altura.
 * @param {{kind: 'meli'|'category'|'payee', title: string, count?: number|null, sub?: string,
 *   subClass?: string, tail?: string, tone?: 'bad'}} row
 */
function _reviewRowInner(row) {
  const icon = row.tone === 'bad' ? '#icon-warn' : REVIEW_ICONS[row.kind];
  const count = row.count ? `<span class="trx-rev-count">${row.count}</span>` : '';
  return `
    <span class="trx-rev-ico${row.tone ? ` trx-rev-ico--${row.tone}` : ''}" aria-hidden="true">
      <svg width="16" height="16" fill="none"><use href="${icon}"/></svg>
    </span>
    <span class="trx-rev-main">
      <span class="trx-rev-top"><span class="trx-rev-name">${esc(row.title)}</span>${count}</span>
      <span class="trx-rev-sub${row.subClass ? ` ${row.subClass}` : ''}">${row.sub || ''}</span>
    </span>
    ${row.tail || ''}`;
}

const REVIEW_ARROW = '<svg class="chev trx-rev-arrow" aria-hidden="true"><use href="#chev-icon"/></svg>';

/**
 * Linha recolhível (categoria e favorecido): abre no lugar.
 * @param {'category'|'payee'} kind
 * @param {string} title
 * @param {number} count
 * @param {string} body
 */
function _reviewBannerHtml(kind, title, count, body) {
  const bodyId = `trx-review-${kind}-body`;
  return `
    <section class="trx-rev trx-review" data-count="${count}" aria-label="${esc(title)}" data-dobra-container>
      <button type="button" class="trx-rev-hdr trx-review-hdr" aria-expanded="false" aria-controls="${bodyId}"
              data-dobra="transacoes.revisao-${kind}" data-dobra-padrao="fechado" data-dobra-hidden>
        ${_reviewRowInner({ kind, title, count, subClass: 'trx-review-ready', tail: REVIEW_ARROW })}
      </button>
      <div class="trx-rev-body trx-review-body" id="${bodyId}" hidden>${body}</div>
    </section>`;
}

/** Linha enquanto a sugestão do LLM não chega: mesma altura da linha pronta.
 * @param {'category'|'payee'} kind
 * @param {string} title
 * @param {number|null} [count] pendências, quando já conhecidas */
function _reviewLoadingHtml(kind, title, count) {
  return `
    <section class="trx-rev trx-review" data-count="${count || 0}" aria-busy="true" aria-label="${esc(title)}">
      <div class="trx-rev-hdr">
        ${_reviewRowInner({ kind, title, count, sub: htmlMessage('review.loading') })}
      </div>
    </section>`;
}

/** @param {HTMLElement} container */
function _bindReviewToggle(container) {
  container.onclick = function (event) {
    const target = /** @type {Element|null} */ (event.target);
    const header = target && target.closest ? target.closest('button.trx-review-hdr') : null;
    if (!header) return;
    const banner = header.closest('.trx-review');
    if (!banner) return;
    setCollapsibleOpen(header, banner, header.getAttribute('aria-expanded') !== 'true', { panelHidden: true });
  };
}

/** @param {HTMLElement} container @param {number} ready */
function _setReviewReady(container, ready) {
  const sub = container.querySelector('.trx-review-ready');
  if (!sub) return;
  sub.textContent = ready > 0 ? tr('review.ready', { count: ready }) : '';
  sub.classList.toggle('trx-rev-sub--ok', ready > 0);
}

/** @param {HTMLElement} container @param {'category'|'payee'} kind @param {string} title
 * @param {() => unknown} retry */
function _renderReviewError(container, kind, title, retry) {
  const button = `<button type="button" class="btn btn--ghost trx-rev-retry">${htmlMessage('review.retry')}</button>`;
  container.innerHTML = `
    <section class="trx-rev trx-review" data-count="0" role="alert" aria-label="${esc(title)}">
      <div class="trx-rev-hdr">
        ${_reviewRowInner({ kind, title, tone: 'bad', sub: htmlMessage('review.loadError'), tail: button })}
      </div>
    </section>`;
  // Sem argumento: o retry pergunta de novo, e o evento de clique não é contagem.
  container.querySelector('button')?.addEventListener('click', () => retry());
}

// F5 (revisão 18/08/2026, P11): devolve {texto, classe} em vez de só o
// texto — a decisão de sinal (val-out/val-pos) mora aqui, na mesma regra que
// txnRowHtml (web/components.js) usa, para não duplicá-la no call site.
// O backend devolve a confiança como CHAVE de enum (`alta`/`media`/`baixa`) e
// ela era interpolada crua na tela — "IA: Presentes (media)", sem acento, porque
// nome de campo de máquina não é texto de interface. Achado na revisão de design
// de 09/2026.
/** @param {string} value @returns {string} */
function confidenceLabel(value) {
  const key = TrxModel.normalizeText(value || '');
  return ['alta', 'media', 'baixa'].includes(key) ? tr('confidence.' + key) : String(value || '');
}

function _reviewAmount(t) {
  return {
    texto: fmtSigned(t.amount, { fmt: fmtForCurrency(t.currency), plus: true }),
    classe: TrxModel.rowValueClass(t),
  };
}

function _catSelectHtml(categories, selectedId, current = null) {
  const byGroup = {};
  for (const c of categories) { (byGroup[c.group] = byGroup[c.group] || []).push(c); }
  let opts = `<option value="">${htmlMessage('review.choose')}</option>`;
  for (const g of Object.keys(byGroup)) {
    opts += `<optgroup label="${esc(g)}">`;
    for (const c of byGroup[g]) {
      opts += `<option value="${esc(c.id)}"${c.id === selectedId ? ' selected' : ''}>${esc(c.name)}</option>`;
    }
    opts += '</optgroup>';
  }
  if (current && current.id === selectedId && !categories.some(c => c.id === current.id)) {
    opts += `<option value="${esc(current.id)}" selected>${esc(current.name || current.id)}</option>`;
  }
  return opts;
}

function renderUncategorizedReview(data) {
  if (!trxUncat) return;
  const txns = data.transactions || [];
  if (txns.length === 0) {
    trxUncat.innerHTML = '';
    return;
  }
  const cats = data.categories || [];
  const sugg = data.suggestions || {};
  const nameToIds = {};
  for (const c of cats) {
    const name = c.name.trim().toLowerCase();
    (nameToIds[name] = nameToIds[name] || []).push(c.id);
  }

  const rows = txns.map((t, index) => {
    const s     = sugg[t.id];
    const matchingIds = s
      ? (nameToIds[(s.categoryName || '').trim().toLowerCase()] || [])
      : [];
    const selId = s && s.confidence === 'alta' && matchingIds.length === 1
      ? matchingIds[0]
      : '';
    // A sugestão só aparece quando ACRESCENTA algo: com confiança alta o
    // `<select>` já vem pré-selecionado com ela, e repetir a mesma palavra 60px
    // abaixo não informava nada além da confiança (F14 da revisão de design).
    const hint  = !s ? ''
      : (selId
        ? `<span class="uncat-hint">${htmlMessage('review.confidence', { level: confidenceLabel(s.confidence) })}</span>`
        : `<span class="uncat-hint">${htmlMessage('review.suggestion', { name: s.categoryName, level: confidenceLabel(s.confidence) })}</span>`);
    const controlId = `uncat-category-${index}`;
    const label = `<label class="sr-only" for="${controlId}">${htmlMessage('review.categoryFor', { name: t.description || tr('noDescription') })}</label>`;
    const amount = _reviewAmount(t);
    return `
      <div class="uncat-row" data-id="${esc(t.id)}">
        <div class="uncat-meta">
          <span class="uncat-date">${esc(fmtDayMonth(t.date))}</span>
          <span class="uncat-desc">${esc(t.description || tr('noDescription'))}</span>
          <span class="trx-acct">${esc(t.accountName)}</span>
          <span class="uncat-val prv ${amount.classe}">${amount.texto}</span>
        </div>
        <div class="uncat-pick">
          ${label}
          <select class="uncat-select sel" id="${controlId}">${_catSelectHtml(cats, selId)}</select>
          ${hint}
        </div>
      </div>`;
  }).join('');

  trxUncat.innerHTML = _reviewBannerHtml('category', tr('review.categoryTitle'), txns.length, `
      ${rows}
      <div class="uncat-actions">
        <button type="button" class="btn btn--primary" id="uncat-apply"></button>
      </div>`);
  _bindReviewToggle(trxUncat);

  const applyBtn = document.getElementById('uncat-apply');
  if (applyBtn) applyBtn.addEventListener('click', _applyUncategorized);
  trxUncat.onchange = _updateCategoryReviewCta;
  trxUncat.oninput = _updateCategoryReviewCta;
  _updateCategoryReviewCta();
}

function _updateCategoryReviewCta() {
  if (!trxUncat) return;
  const button = document.getElementById('uncat-apply');
  if (!button) return;
  const count = Array.from(trxUncat.querySelectorAll('.uncat-select'))
    .filter(control => control.value).length;
  _setReviewReady(trxUncat, count);
  button.disabled = count === 0 || !!_operationLock.category;
  if (!_operationLock.category) button.classList.remove('waiting');
  button.textContent = tr('review.applySuggestions', { count });
}

async function _applyUncategorized() {
  const container = trxUncat;
  if (!container || _operationLock.category) return;
  const items = [];
  container.querySelectorAll('.uncat-row').forEach(function (row) {
    const sel = row.querySelector('.uncat-select');
    if (sel && sel.value) items.push({ id: row.getAttribute('data-id'), categoryId: sel.value });
  });
  if (items.length === 0) { showToast(tr('review.needCategory'), 'error'); return; }
  const btn = container.querySelector('#uncat-apply');
  if (!btn) return;
  const token = _beginReviewOperation('category', container);
  if (!token) return;
  try {
    const confirmed = await confirmDialog({
      title: tr('review.confirmCategory'),
      body: tr('review.bodyCategories', { count: items.length }),
      confirmLabel: tr('review.applyCategories', { count: items.length }),
    });
    if (!_reviewOperationIsCurrent(token) || !confirmed) return;
    await withPending(_pendingReviewButton(token, btn), async () => {
      try {
        if (!_reviewOperationIsCurrent(token)) return;
        const r = await apiFetch('/api/apply-categorization', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items }),
        });
        if (!_reviewOperationIsCurrent(token)) return;
        if (!r) { return; }
        const data = await r.json();
        if (data.ok && typeof invalidateFinancialCache === 'function') await invalidateFinancialCache();
        if (!_reviewOperationIsCurrent(token)) return;
        if (!data.ok) throw new Error(TrxModel.responseError(data));
        if (data.syncPending) {
          showToast(TrxModel.installmentLocale().t('installments:syncPending', { count: data.applied }), 'warning');
        } else
        if (data.skipped > 0) {
          showToast(tr('review.categoriesDone', { count: data.applied }).replace(/\.$/, '; ') + tr('review.categoriesSkipped', { count: data.skipped }), 'warning', 5000);
        } else {
          showToast(tr('review.categoriesDone', { count: data.applied }), 'ok');
        }
        if (!_reviewOperationIsCurrent(token)) return;
        await loadTransacoes(token.month, { awaitReviews: true });
      } catch (e) {
        if (!_reviewOperationIsCurrent(token)) return;
        showToast(tr('review.applyError', { detail: e.message }), 'error');
      }
    });
  } finally {
    _releaseReviewOperation(token);
  }
}

// As sugestões das revisões saem de uma chamada à IA: prazo maior que o das demais leituras.
const REVIEW_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * @param {number|null} [pending] pendências que /api/transacoes já contou; `0`
 *   dispensa a faixa e a ida ao servidor; ausente, pergunta como antes.
 */
async function loadUncategorizedReview(pending) {
  if (!trxUncat) return;
  const token = _reviewToken('category');
  const isCurrent = _reviewIsCurrent(token);
  if (viewMonth !== _reviewMonth() || pending === 0) { trxUncat.innerHTML = ''; return; }
  if (!isCurrent) return;
  trxUncat.innerHTML = _reviewLoadingHtml('category', tr('review.categoryTitle'), pending);
  try {
    const r = await apiFetch('/api/uncategorized-suggestions', { timeoutMs: REVIEW_TIMEOUT_MS });
    if (!_reviewIsCurrent(token)) return;
    if (!r) { return; }
    const data = await r.json();
    if (!_reviewIsCurrent(token)) return;
    if (!data || !data.ok) {
      _renderReviewError(trxUncat, 'category', tr('review.categoryTitle'), loadUncategorizedReview);
      return;
    }
    renderUncategorizedReview(data);
  } catch {
    if (!_reviewIsCurrent(token)) return;
    _renderReviewError(trxUncat, 'category', tr('review.categoryTitle'), loadUncategorizedReview);
  }
}

// ─── REVISÃO DE BENEFICIÁRIO (payee) ─────────────────────────────────────────
// Card com transações de cartão sem favorecido (a regra determinística do
// Actual e o filtro de ruído bancário já não resolveram) e um campo de texto
// livre pré-preenchido pela sugestão do LLM, quando houver. Favorecido é
// texto aberto (get-or-create no Actual) — não um <select> fechado como
// categoria.

function renderPayeeReview(data) {
  if (!trxPayee) return;
  const txns = data.transactions || [];
  if (txns.length === 0) {
    trxPayee.innerHTML = '';
    return;
  }
  const sugg = data.suggestions || {};

  const rows = txns.map((t, index) => {
    const s      = sugg[t.id];
    const suggested = s && s.confidence === 'alta' ? s.payeeName : '';
    // Mesma regra do card de categoria: com confiança alta o campo já vem
    // preenchido com a sugestão, e repeti-la abaixo só diria a mesma palavra.
    const hint   = !s ? ''
      : (suggested
        ? `<span class="uncat-hint">${htmlMessage('review.confidence', { level: confidenceLabel(s.confidence) })}</span>`
        : `<span class="uncat-hint">${htmlMessage('review.suggestion', { name: s.payeeName, level: confidenceLabel(s.confidence) })}</span>`);
    const controlId = `payee-name-${index}`;
    const label = `<label class="sr-only" for="${controlId}">${htmlMessage('review.payeeFor', { name: t.description || tr('noDescription') })}</label>`;
    const amount = _reviewAmount(t);
    return `
      <div class="uncat-row" data-id="${esc(t.id)}">
        <div class="uncat-meta">
          <span class="uncat-date">${esc(fmtDayMonth(t.date))}</span>
          <span class="uncat-desc">${esc(t.description || tr('noDescription'))}</span>
          <span class="trx-acct">${esc(t.accountName)}</span>
          <span class="uncat-val prv ${amount.classe}">${amount.texto}</span>
        </div>
        <div class="uncat-pick">
          ${label}
          <input type="text" class="uncat-payee-input" id="${controlId}" value="${esc(suggested)}" placeholder="${htmlMessage('review.payeePlaceholder')}">
          ${hint}
        </div>
      </div>`;
  }).join('');

  // Lido só agora: inclui o que foi digitado com a releitura em voo.
  const drafts = _payeeDrafts(trxPayee);
  trxPayee.innerHTML = _reviewBannerHtml('payee', tr('review.payeeTitle'), txns.length, `
      ${rows}
      <div class="uncat-actions">
        <button type="button" class="btn btn--primary" id="payee-apply"></button>
      </div>`);
  trxPayee.dataset.month = viewMonth;
  _bindReviewToggle(trxPayee);
  _restorePayeeDrafts(trxPayee, drafts);

  const applyBtn = document.getElementById('payee-apply');
  if (applyBtn) applyBtn.addEventListener('click', _applyPayeeReview);
  trxPayee.onchange = _updatePayeeReviewCta;
  trxPayee.oninput = _updatePayeeReviewCta;
  _updatePayeeReviewCta();
}

/** O que a pessoa digitou na revisão desenhada, por id do lançamento, e o que
 * estava aberto e em foco. @param {HTMLElement} container */
function _payeeDrafts(container) {
  /** @type {Map<string, string>} */
  const typed = new Map();
  let focused = null;
  for (const row of container.querySelectorAll('.uncat-row')) {
    const id = row.getAttribute('data-id') || '';
    const input = /** @type {HTMLInputElement} */ (row.querySelector('.uncat-payee-input'));
    if (input.value !== input.defaultValue) typed.set(id, input.value);
    if (input === document.activeElement) {
      focused = { id, start: input.selectionStart, end: input.selectionEnd };
    }
  }
  return { typed, focused, open: !!container.querySelector('[aria-expanded="true"]') };
}

/** Casa por id do lançamento; o que sumiu do dado novo continua sumido.
 * @param {HTMLElement} container @param {ReturnType<typeof _payeeDrafts>} drafts */
function _restorePayeeDrafts(container, { typed, focused, open }) {
  if (open) /** @type {HTMLElement|null} */ (container.querySelector('[aria-expanded="false"]'))?.click();
  for (const row of container.querySelectorAll('.uncat-row')) {
    const id = row.getAttribute('data-id') || '';
    const input = /** @type {HTMLInputElement} */ (row.querySelector('.uncat-payee-input'));
    input.value = typed.get(id) ?? input.value;
    if (focused?.id !== id) continue;
    input.focus({ preventScroll: true });
    input.setSelectionRange(focused.start, focused.end);
  }
}

function _updatePayeeReviewCta() {
  if (!trxPayee) return;
  const button = document.getElementById('payee-apply');
  if (!button) return;
  const count = Array.from(trxPayee.querySelectorAll('.uncat-payee-input'))
    .filter(control => control.value.trim()).length;
  _setReviewReady(trxPayee, count);
  button.disabled = count === 0 || !!_operationLock.payee;
  if (!_operationLock.payee) button.classList.remove('waiting');
  button.textContent = tr('review.applyFill', { count });
}

async function _applyPayeeReview() {
  const container = trxPayee;
  if (!container || _operationLock.payee) return;
  const items = [];
  container.querySelectorAll('.uncat-row').forEach(function (row) {
    const input = row.querySelector('.uncat-payee-input');
    const value = input ? input.value.trim() : '';
    if (value) items.push({ id: row.getAttribute('data-id'), payeeName: value });
  });
  if (items.length === 0) { showToast(tr('review.needPayee'), 'error'); return; }
  const btn = container.querySelector('#payee-apply');
  if (!btn) return;
  const token = _beginReviewOperation('payee', container);
  if (!token) return;
  try {
    const confirmed = await confirmDialog({
      title: tr('review.confirmPayee'),
      body: tr('review.bodyPayees', { count: items.length }),
      confirmLabel: tr('review.applyPayees', { count: items.length }),
    });
    if (!_reviewOperationIsCurrent(token) || !confirmed) return;
    await withPending(_pendingReviewButton(token, btn), async () => {
      try {
        if (!_reviewOperationIsCurrent(token)) return;
        const r = await apiFetch('/api/apply-payee', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items }),
        });
        if (!_reviewOperationIsCurrent(token)) return;
        if (!r) { return; }
        const data = await r.json();
        if (!_reviewOperationIsCurrent(token)) return;
        if (!data.ok) throw new Error(TrxModel.responseError(data));
        const done = tr('review.payeesDone', { count: data.applied });
        const message = data.skipped
          ? done.replace(/\.$/, '; ') + tr('review.payeesSkipped', { count: data.skipped })
          : done;
        _localWriteToast(message, data.syncPending, data.skipped);
        if (!_reviewOperationIsCurrent(token)) return;
        await loadTransacoes(token.month, { awaitReviews: true });
      } catch (e) {
        if (!_reviewOperationIsCurrent(token)) return;
        showToast(tr('review.applyError', { detail: e.message }), 'error');
      }
    });
  } finally {
    _releaseReviewOperation(token);
  }
}

/** @param {number|null} [pending] como em `loadUncategorizedReview` */
async function loadPayeeReview(pending) {
  if (!trxPayee) return;
  const token = _reviewToken('payee');
  const isCurrent = _reviewIsCurrent(token);
  if (viewMonth !== _reviewMonth() || pending === 0) { trxPayee.innerHTML = ''; return; }
  if (!isCurrent) return;
  // Releitura do mesmo mês: a revisão desenhada fica até a resposta.
  if (trxPayee.dataset.month !== viewMonth || !trxPayee.querySelector('.uncat-row')) {
    trxPayee.innerHTML = _reviewLoadingHtml('payee', tr('review.payeeTitle'), pending);
  }
  try {
    const r = await apiFetch('/api/payee-suggestions', { timeoutMs: REVIEW_TIMEOUT_MS });
    if (!_reviewIsCurrent(token)) return;
    if (!r) { return; }
    const data = await r.json();
    if (!_reviewIsCurrent(token)) return;
    if (!data || !data.ok) {
      _renderReviewError(trxPayee, 'payee', tr('review.payeeTitle'), loadPayeeReview);
      return;
    }
    renderPayeeReview(data);
  } catch {
    if (!_reviewIsCurrent(token)) return;
    _renderReviewError(trxPayee, 'payee', tr('review.payeeTitle'), loadPayeeReview);
  }
}

// ─── CONCILIAÇÃO DE COMPRAS (MERCADO LIVRE E AMAZON) ────────────────────────
// A API já casou as compras com os débitos; aqui a pessoa confirma uma vaga por
// pagamento/parcela. O aviso só existe quando alguma integração está conectada E há
// proposta pendente — sem isso, o contêiner fica vazio, sem altura reservada.
// Cada proposta carrega a fonte; apply e dismiss vão para as rotas dela. Os ids
// de pedido das duas fontes têm formatos disjuntos (dígitos × NNN-NNNNNNN-NNNNNNN).
const MELI_SOURCES = {
  'mercado-livre': '/api/integrations/mercado-livre',
  amazon: '/api/integrations/amazon',
};
/** @type {any[]} */ let _meliProposals = [];
/** Fontes das últimas propostas não vazias: o estado vazio diz de qual fonte falou.
 * @type {string[]} */ let _meliLastSources = [];
/** Fontes cuja última leitura falhou: mantêm as propostas anteriores e o aviso de desatualizado.
 * @type {string[]} */ let _meliStaleSources = [];
/** @type {Record<string, Record<string, string>>} */ let _meliChoices = {};
/** Escolhas feitas pelo usuário (vaga → lançamento): só elas sobrevivem a uma releitura e ficam fora do lote.
 * @type {Record<string, Record<string, string>>} */ let _meliManual = {};
/** `?conciliar=<fonte>` da URL, consumido na primeira leitura das propostas.
 * @type {string|null} */ let _meliOpenParam = null;
let _meliGen = 0;
let _meliBusy = false;
/** @type {{applied: number, dryRun: number, failures: Array<{title: string, detail: string}>}|null} */ let _meliResult = null;
let _meliProgress = '';
/** @type {HTMLDialogElement|null} */ let _meliPanel = null;
/** @type {ReturnType<typeof bindDialog>|null} */ let _meliBinding = null;

function _meliToken() { return { gen: ++_meliGen, mount: _mountGen }; }
/** @param {{gen: number, mount: number}|null} token */
function _meliCurrent(token) {
  return !!trxMeli && !!token && token.gen === _meliGen && token.mount === _mountGen;
}

/** @param {string} path @param {'GET'|'POST'} [method] @param {object} [body] @param {string} [source] */
async function _meliRequest(path, method = 'GET', body, source = 'mercado-livre') {
  /** @type {RequestInit} */
  const options = { method, cache: 'no-store', headers: {} };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await apiFetch(MELI_SOURCES[source] + path, options);
  if (!response) { throw new Error('MELI_AUTH_REQUIRED'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    throw new Error(typeof data.error === 'string' && data.error ? data.error : 'MELI_INTERNAL_ERROR');
  }
  return data;
}

/** @param {any[]} proposals @param {string[]} [staleSources] */
function _meliSetProposals(proposals, staleSources = []) {
  _meliProposals = (Array.isArray(proposals) ? proposals : []).slice().sort((a, b) => {
    const byDate = String(b?.orderDate || '').localeCompare(String(a?.orderDate || ''));
    return byDate || String(a?.orderId || '').localeCompare(String(b?.orderId || ''));
  });
  _meliStaleSources = staleSources.slice();
  if (_meliProposals.length) _meliLastSources = TrxModel.meliSources(_meliProposals);
  _meliManual = TrxModel.meliKeepManual(_meliProposals, _meliManual);
  _meliChoices = TrxModel.meliReconcileSelections(_meliProposals, _meliManual);
  _renderMeliBanner();
  if (_meliPanel) _renderMeliPanel();
}

/** Propostas de uma fonte. Falha é distinta de "desconectado/sem propostas": quem chama mantém
 * as anteriores e mostra o aviso de lista desatualizada.
 * @param {string} source @returns {Promise<{source: string, proposals?: any[], failed?: boolean}>} */
async function _meliSourceProposals(source) {
  try {
    const status = await _meliRequest('/status', 'GET', undefined, source);
    if (!status.connected) return { source, proposals: [] };
    const data = await _meliRequest('/proposals', 'GET', undefined, source);
    return { source, proposals: (Array.isArray(data.proposals) ? data.proposals : [])
      .map((/** @type {any} */ proposal) => ({ ...proposal, source })) };
  } catch { return { source, failed: true }; }
}

async function loadMeliProposals() {
  if (!trxMeli) return;
  const token = _meliToken();
  const results = await Promise.all(Object.keys(MELI_SOURCES).map(_meliSourceProposals));
  if (!_meliCurrent(token) || location.pathname === '/login') return;
  const merged = TrxModel.meliMergeProposals(_meliProposals, results);
  _meliSetProposals(merged.proposals, merged.stale);
  // Link do sino: abre o painel uma vez, depois que as propostas carregaram.
  const wanted = _meliOpenParam;
  _meliOpenParam = null;
  if (wanted && TrxModel.meliAutoOpen(wanted, _meliProposals)) _openMeliPanel(document.getElementById('trx-meli-open'));
}

/** Aviso não bloqueante quando a última leitura de uma fonte falhou. */
function _meliStaleHtml() {
  const title = tr('meli.staleTitle');
  const retry = `<button type="button" class="btn btn--ghost trx-rev-retry" id="trx-meli-retry">${htmlMessage('review.retry')}</button>`;
  return `<section class="trx-rev trx-review" data-count="0" role="status" aria-label="${esc(title)}">
    <div class="trx-rev-hdr">
      ${_reviewRowInner({ kind: 'meli', title, sub: htmlMessage('meli.stale'), tail: retry })}
    </div>
  </section>`;
}

function _renderMeliBanner() {
  if (!trxMeli) return;
  if (!_meliProposals.length && !_meliStaleSources.length) { trxMeli.innerHTML = ''; return; }
  const parts = [];
  if (_meliProposals.length) {
    const title = TrxModel.meliPanelTitle(_meliProposals);
    const count = _meliProposals.length;
    parts.push(`<section class="trx-rev trx-rev--panel" data-count="${count}" aria-label="${esc(title)}">
      <button type="button" class="trx-rev-hdr" id="trx-meli-open" aria-haspopup="dialog">
        ${_reviewRowInner({ kind: 'meli', title, count, sub: esc(TrxModel.meliBannerSub(_meliProposals)), tail: REVIEW_ARROW })}
      </button>
    </section>`);
  }
  if (_meliStaleSources.length) parts.push(_meliStaleHtml());
  trxMeli.innerHTML = parts.join('');
  const button = document.getElementById('trx-meli-open');
  if (button) button.addEventListener('click', () => _openMeliPanel(button));
  const retry = document.getElementById('trx-meli-retry');
  if (retry) retry.addEventListener('click', () => { loadMeliProposals().catch(() => {}); });
}

/** @param {string} value */
function _meliDate(value) {
  const iso = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? fmtDayMonth(iso) : String(value || '');
}

/** Tooltip acessível do número ambíguo (total × parcela): focável por teclado e anunciado.
 * @param {string} hint */
function _meliHintAttrs(hint) {
  return hint ? ` data-tooltip="${esc(hint)}" tabindex="0" aria-description="${esc(hint)}"` : '';
}

/** @param {any} order @param {number} slotIndex @param {any} slot */
function _meliSlotHtml(order, slotIndex, slot) {
  const orderId = String(order.orderId);
  const key = String(slot?.slot ?? slot?.key ?? '');
  const selection = _meliChoices[orderId] || {};
  const radioName = `meli-slot-${orderId}-${slotIndex}`;
  const legend = TrxModel.meliSlotLabel(order.slots || [], slot);
  const method = TrxModel.meliMethodLabel(slot);
  const refund = slot?.refund === true || order.refund === true;
  const options = (slot.candidates || []).map((/** @type {any} */ candidate) => {
    const date = _meliDate(candidate.date);
    const account = candidate.accountName || tr('meli.unknownAccount');
    const label = candidate.label || tr('noDescription');
    const amount = TrxModel.meliSigned(candidate.amountCents, refund);
    const accessible = tr('meli.candidateAria', { date, account, amount, label });
    const checked = selection[key] === candidate.transactionId;
    return `<label class="meli-candidate">
      <input type="radio" name="${esc(radioName)}" value="${esc(candidate.transactionId)}"
        data-meli-slot="${esc(key)}" aria-label="${esc(accessible)}"${checked ? ' checked' : ''}${_meliBusy ? ' disabled' : ''}>
      <span class="meli-candidate-main">
        <span class="meli-candidate-date">${esc(date)}</span>
        <span class="meli-candidate-account">${esc(account)}</span>
        ${TrxModel.meliCandidateDiffers(slot, candidate)
          ? `<span class="meli-candidate-value meli-candidate-value--differs prv"${_meliHintAttrs(TrxModel.meliAmountHint(slot, candidate))}>${esc(amount)}</span>` : ''}
        <span class="meli-candidate-label">${esc(label)}</span>
        ${candidate.contested ? `<span class="meli-candidate-flag">${esc(tr('meli.disputed'))}</span>` : ''}
      </span>
    </label>`;
  }).join('');
  return `<fieldset class="meli-slot" data-slot="${esc(key)}"${refund ? ' data-refund="true"' : ''}${_meliBusy ? ' disabled' : ''}>
    <legend class="meli-slot-legend">
      <span>${esc(legend)}</span>
      ${method ? `<span class="meli-slot-method">${esc(method)}</span>` : ''}
      ${TrxModel.meliShowSlotValue(order, slot)
        ? `<span class="meli-slot-value prv">${esc(TrxModel.meliSigned(slot.expectedCents, refund))}</span>` : ''}
    </legend>
    <p class="meli-choose"${TrxModel.meliNeedsChoice(slot, selection) ? '' : ' hidden'}>${esc(tr('meli.chooseDebit'))}</p>
    ${options}
  </fieldset>`;
}

/** @param {any} order */
function _meliOrderHtml(order) {
  const orderId = String(order.orderId);
  const ready = TrxModel.meliOrderReady(order, _meliChoices[orderId] || {});
  const title = order.description || order.title || tr('noDescription');
  const refund = order.refund === true;
  return `<li class="meli-order${refund ? ' meli-order--refund' : ''}" data-order-id="${esc(orderId)}"${refund ? ' data-refund="true"' : ''}>
    <header class="meli-order-hd">
      <h3 class="meli-order-title">${esc(title)}</h3>
      <p class="meli-order-meta">
        <span>${htmlMessage('meli.orderDate', { date: _meliDate(order.orderDate) })}</span>
        <span class="meli-source meli-source--${esc(TrxModel.meliSources([order])[0])}">${esc(TrxModel.meliSourceLabel(order.source))}</span>
        ${refund ? `<span class="pill pill--sm pill--ok meli-order-badge">${esc(tr('meli.refund'))}</span>` : ''}
        <span class="meli-manual"${Object.keys(_meliManual[orderId] || {}).length ? '' : ' hidden'}>${esc(tr('meli.manualChoice'))}</span>
        <span class="meli-order-value prv"${_meliHintAttrs(TrxModel.meliOrderValueHint(order))}>${esc(TrxModel.meliSigned(TrxModel.meliOrderTotalCents(order), refund))}</span>
      </p>
    </header>
    <div class="meli-slots">${(order.slots || []).map((slot, index) => _meliSlotHtml(order, index, slot)).join('')}</div>
    <footer class="meli-order-actions">
      <button type="button" class="btn btn--primary" data-meli-apply="${esc(orderId)}"
        ${_meliBusy || !ready ? 'disabled' : ''}${ready ? '' : ` data-tooltip="${esc(tr('meli.chooseHint'))}"`}>${htmlMessage('meli.apply')}</button>
      <button type="button" class="btn btn--ghost" data-meli-dismiss="${esc(orderId)}"
        data-tooltip="${esc(tr('meli.dismissHint'))}" aria-label="${esc(tr('meli.dismiss'))}. ${esc(tr('meli.dismissHint'))}"
        ${_meliBusy ? 'disabled' : ''}>${htmlMessage('meli.dismiss')}</button>
      <span class="meli-order-hint"${ready ? ' hidden' : ''}>${esc(tr('meli.chooseHint'))}</span>
    </footer>
  </li>`;
}

function _meliResultHtml() {
  if (!_meliResult) return '';
  const done = _meliResult.applied
    ? `<p class="meli-result-ok">${htmlMessage('meli.bulkDone', { count: _meliResult.applied })}</p>` : '';
  const preview = _meliResult.dryRun ? `<p class="meli-result-bad">${htmlMessage('meli.dryRun')}</p>` : '';
  const failures = _meliResult.failures.length
    ? `<p class="meli-result-bad">${htmlMessage('meli.bulkFailed', { count: _meliResult.failures.length })}</p>
      <ul class="meli-result-list">${_meliResult.failures.map(failure =>
        `<li>${htmlMessage('meli.bulkFailure', { title: failure.title, detail: failure.detail })}</li>`).join('')}</ul>`
    : '';
  return `<div class="meli-result" role="status" aria-live="polite">${done}${preview}${failures}</div>`;
}

function _meliPanelHtml() {
  const count = _meliProposals.length;
  const uniqueCount = TrxModel.meliUniqueOrders(_meliProposals, _meliManual).length;
  const orders = _meliProposals.map(_meliOrderHtml).join('');
  return `<div class="side-panel-grab" aria-hidden="true"></div>
    <header class="side-panel-header">
      <div class="side-panel-heading">
        <p class="meli-eyebrow">${esc(TrxModel.meliSources(_meliProposals).map(TrxModel.meliSourceLabel).join(' · '))}</p>
        <h2 id="meli-panel-title">${esc(TrxModel.meliPanelTitle(_meliProposals))}</h2>
        <p class="meli-panel-sub" id="meli-panel-sub">${htmlMessage('meli.panelSubtitle', { count })}</p>
      </div>
      <button type="button" class="side-panel-close" data-meli-close aria-label="${htmlMessage('meli.close')}">
        <span aria-hidden="true">×</span>
      </button>
    </header>
    ${count ? `<div class="meli-toolbar">
      <button type="button" class="btn btn--primary meli-apply-uniques" data-meli-apply-uniques
        data-tooltip="${esc(tr('meli.applyUniqueHint'))}"
        ${_meliBusy || !uniqueCount ? 'disabled' : ''}>${htmlMessage('meli.applyUnique', { count: uniqueCount })}</button>
      <span class="meli-progress" role="status" aria-live="polite">${esc(_meliProgress)}</span>
    </div>` : ''}
    ${_meliResultHtml()}
    <div class="meli-panel-body">
      ${count ? `<ul class="meli-orders">${orders}</ul>`
        : `<div class="meli-empty"><p class="meli-empty-title">${htmlMessage('meli.empty')}</p>
          <p class="meli-empty-hint">${esc(TrxModel.meliEmptyHint(_meliLastSources))}</p></div>`}
    </div>`;
}

function _renderMeliPanel() {
  if (!_meliPanel) return;
  _meliPanel.setAttribute('aria-busy', _meliBusy ? 'true' : 'false');
  // Só o corpo do painel é redesenhado: toast e tooltip vivem como filhos
  // diretos do <dialog>, fora desta área, e sobrevivem à releitura.
  let body = /** @type {HTMLElement|null} */ (_meliPanel.querySelector(':scope > .side-panel-body'));
  if (!body) {
    body = document.createElement('div');
    body.className = 'side-panel-body';
    _meliPanel.prepend(body);
  }
  body.innerHTML = _meliPanelHtml();
}

function _meliOrderById(orderId) {
  return _meliProposals.find(order => String(order.orderId) === String(orderId));
}

function _updateMeliPanelControls() {
  if (!_meliPanel) return;
  const unique = TrxModel.meliUniqueOrders(_meliProposals, _meliManual);
  const bulk = /** @type {HTMLButtonElement|null} */ (_meliPanel.querySelector('[data-meli-apply-uniques]'));
  if (bulk) {
    bulk.disabled = _meliBusy || unique.length === 0;
    bulk.textContent = tr('meli.applyUnique', { count: unique.length });
    bulk.setAttribute('data-tooltip', tr('meli.applyUniqueHint'));
  }
  for (const input of _meliPanel.querySelectorAll('.meli-candidate input')) {
    /** @type {HTMLInputElement} */ (input).disabled = _meliBusy;
  }
  for (const fieldset of _meliPanel.querySelectorAll('.meli-slot')) {
    /** @type {HTMLFieldSetElement} */ (fieldset).disabled = _meliBusy;
  }
  for (const button of _meliPanel.querySelectorAll('[data-meli-apply]')) {
    const order = _meliOrderById(button.getAttribute('data-meli-apply') || '');
    const ready = !!order && TrxModel.meliOrderReady(order, _meliChoices[String(order.orderId)] || {});
    const apply = /** @type {HTMLButtonElement} */ (button);
    apply.disabled = _meliBusy || !ready;
    if (ready) apply.removeAttribute('data-tooltip'); else apply.setAttribute('data-tooltip', tr('meli.chooseHint'));
    const hint = apply.closest('.meli-order-actions')?.querySelector('.meli-order-hint');
    if (hint) /** @type {HTMLElement} */ (hint).hidden = ready;
  }
  for (const orderEl of _meliPanel.querySelectorAll('.meli-order')) {
    const order = _meliOrderById(orderEl.getAttribute('data-order-id') || '');
    if (!order) continue;
    const selection = _meliChoices[String(order.orderId)] || {};
    for (const fieldset of orderEl.querySelectorAll('.meli-slot')) {
      const slot = (order.slots || []).find((/** @type {any} */ item) =>
        String(item?.slot ?? item?.key ?? '') === fieldset.getAttribute('data-slot'));
      const prompt = /** @type {HTMLElement|null} */ (fieldset.querySelector('.meli-choose'));
      if (prompt) prompt.hidden = !TrxModel.meliNeedsChoice(slot, selection);
    }
  }
  for (const button of _meliPanel.querySelectorAll('[data-meli-dismiss]')) {
    /** @type {HTMLButtonElement} */ (button).disabled = _meliBusy;
  }
}

/** @param {boolean} busy @param {string} [progress] */
function _meliSetBusy(busy, progress = '') {
  _meliBusy = busy;
  _meliProgress = progress;
  if (!_meliPanel) return;
  const label = _meliPanel.querySelector('.meli-progress');
  if (label) label.textContent = progress;
  _updateMeliPanelControls();
}

/** @param {HTMLElement|null} opener */
function _openMeliPanel(opener) {
  if (_meliPanel || !_meliProposals.length) return;
  _meliResult = null;
  _meliProgress = '';
  const panel = document.createElement('dialog');
  panel.className = 'side-panel meli-panel';
  panel.setAttribute('aria-labelledby', 'meli-panel-title');
  panel.setAttribute('aria-describedby', 'meli-panel-sub');
  document.body.appendChild(panel);
  _meliPanel = panel;
  _renderMeliPanel();
  panel.addEventListener('click', event => {
    if (event.target !== panel) _onMeliPanelClick(event);
  });
  panel.addEventListener('change', _onMeliPanelChange);
  // A confirmação de descarte vive dentro do painel: o Esc dela não fecha o painel (bindDialog).
  _meliBinding = bindDialog(panel, {
    opener, closeOnBackdrop: true, initialFocus: '[data-meli-close]',
    onClose: () => { panel.remove(); if (_meliPanel === panel) { _meliPanel = null; _meliBinding = null; } },
  });
  _meliBinding.show();
}

/** @param {boolean} [refocus] */
function _closeMeliPanel(refocus = true) {
  if (!_meliPanel || !_meliBinding) return;
  const binding = _meliBinding;
  _meliBinding = null;
  binding.close({ refocus });
  _meliPanel = null;
}

/** @param {MouseEvent} event */
function _onMeliPanelClick(event) {
  const target = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (event.target).closest(
    '[data-meli-close], [data-meli-apply], [data-meli-dismiss], [data-meli-apply-uniques]'));
  if (!target || !_meliPanel?.contains(target)) return;
  if (target.hasAttribute('data-meli-close')) { _closeMeliPanel(); return; }
  if (target.hasAttribute('data-meli-apply-uniques')) { _meliApplyUniques(); return; }
  const applyId = target.getAttribute('data-meli-apply');
  if (applyId) { _meliApplyOrder(applyId); return; }
  const dismissId = target.getAttribute('data-meli-dismiss');
  if (dismissId) _meliDismissOrder(dismissId);
}

/** @param {Event} event */
function _onMeliPanelChange(event) {
  const input = /** @type {HTMLInputElement|null} */ (/** @type {HTMLElement} */ (event.target)
    .closest('input[type="radio"][data-meli-slot]'));
  if (!input || !_meliPanel?.contains(input)) return;
  const orderEl = /** @type {HTMLElement|null} */ (input.closest('.meli-order'));
  if (!orderEl) return;
  const orderId = orderEl.getAttribute('data-order-id') || '';
  const order = _meliOrderById(orderId);
  if (!order) return;
  const slot = input.getAttribute('data-meli-slot') || '';
  const choices = _meliChoices[orderId] || {};
  // Um lançamento só pode resolver uma vaga. Ao escolhê-lo aqui, a escolha
  // igual em outra vaga do mesmo pedido sai — o servidor recusaria as duas.
  const manual = _meliManual[orderId] || {};
  for (const [key, value] of Object.entries(choices)) {
    if (key !== slot && value === input.value) { delete choices[key]; delete manual[key]; }
  }
  choices[slot] = input.value;
  manual[slot] = input.value;
  _meliChoices[orderId] = choices;
  _meliManual[orderId] = manual;
  orderEl.querySelector('.meli-manual')?.removeAttribute('hidden');
  for (const radio of orderEl.querySelectorAll('.meli-candidate input')) {
    const element = /** @type {HTMLInputElement} */ (radio);
    const key = element.getAttribute('data-meli-slot') || '';
    element.checked = choices[key] === element.value;
  }
  _updateMeliPanelControls();
}

async function _meliInvalidateCache() {
  try { if (typeof invalidateFinancialCache === 'function') await invalidateFinancialCache(); } catch { /* cache local */ }
}

async function _meliRefreshAfterAction() {
  await Promise.allSettled([loadMeliProposals(), loadTransacoes(viewMonth)]);
}

/** @param {string} orderId */
async function _meliApplyOrder(orderId) {
  if (_meliBusy) return;
  const order = _meliOrderById(orderId);
  if (!order) return;
  const selection = _meliChoices[orderId] || TrxModel.meliInitialSelection(order);
  if (!TrxModel.meliOrderReady(order, selection)) return;
  if (TrxModel.meliSelectionDisputed(order, selection)) {
    const confirmed = await confirmDialog({
      title: tr('meli.disputeTitle'),
      body: tr('meli.disputeBody'),
      confirmLabel: tr('meli.disputeConfirm'),
      cancelLabel: context.t('actions.cancel'),
    });
    if (!confirmed || _meliBusy) return;
  }
  _meliResult = null;
  _meliSetBusy(true, tr('meli.bulkProgress', { done: 1, total: 1 }));
  try {
    const result = await _meliRequest('/proposals/apply', 'POST', {
      orderId, transactionIds: TrxModel.meliApplyIds(order, selection),
    }, order.source);
    const outcome = TrxModel.meliApplyOutcome(result);
    if (outcome !== 'failed' && outcome !== 'dryRun') await _meliInvalidateCache();
    if (outcome === 'ok' || outcome === 'partial') {
      const message = outcome === 'ok' ? tr('meli.applied') : tr('meli.appliedPartial');
      if (result.syncPending) showToast(tr('edit.syncPending', { message }), 'warning', 5000);
      else showToast(message, outcome === 'ok' ? 'ok' : 'warning', outcome === 'partial' ? 5000 : undefined);
    } else if (outcome === 'dryRun') showToast(tr('meli.dryRun'), 'warning', 5000);
    else showToast(tr('meli.applyError', { detail: TrxModel.meliError('MELI_NOT_APPLIED') }), 'error');
  } catch (error) {
    showToast(tr('meli.applyError', { detail: TrxModel.meliError(/** @type {Error} */ (error).message) }), 'error');
  } finally {
    _meliSetBusy(false, '');
    await _meliRefreshAfterAction();
  }
}

/** @param {string} orderId */
async function _meliDismissOrder(orderId) {
  if (_meliBusy) return;
  const order = _meliOrderById(orderId);
  if (!order) return;
  const title = order.description || order.title || tr('noDescription');
  const confirmed = await confirmDialog({
    title: tr('meli.dismissTitle'),
    body: tr('meli.dismissBody', { title }),
    confirmLabel: tr('meli.dismiss'),
    cancelLabel: context.t('actions.cancel'),
  });
  if (!confirmed || _meliBusy) return;
  _meliResult = null;
  _meliSetBusy(true, tr('meli.bulkProgress', { done: 1, total: 1 }));
  try {
    await _meliRequest('/proposals/dismiss', 'POST', { orderId }, order.source);
    await _meliInvalidateCache();
    showToast(tr('meli.dismissed'), 'ok');
  } catch (error) {
    showToast(tr('meli.dismissError', { detail: TrxModel.meliError(/** @type {Error} */ (error).message) }), 'error');
  } finally {
    _meliSetBusy(false, '');
    await _meliRefreshAfterAction();
  }
}

async function _meliApplyUniques() {
  if (_meliBusy) return;
  const orders = TrxModel.meliUniqueOrders(_meliProposals, _meliManual);
  if (!orders.length) return;
  _meliResult = null;
  const failures = [];
  let applied = 0;
  let dryRun = 0;
  let writes = 0;
  let partial = false;
  let syncPending = false;
  _meliSetBusy(true, tr('meli.bulkProgress', { done: 1, total: orders.length }));
  for (let index = 0; index < orders.length; index++) {
    const order = orders[index];
    _meliSetBusy(true, tr('meli.bulkProgress', { done: index + 1, total: orders.length }));
    const orderId = String(order.orderId);
    try {
      const result = await _meliRequest('/proposals/apply-batch', 'POST', {
        orderId, transactionIds: TrxModel.meliApplyIds(order, TrxModel.meliInitialSelection(order)),
      }, order.source);
      const outcome = TrxModel.meliApplyOutcome(result);
      if (result.syncPending) syncPending = true;
      if (!result.dryRun && Array.isArray(result.applied)) writes += result.applied.length;
      const title = order.description || order.title || tr('noDescription');
      if (outcome === 'ok') applied++;
      else if (outcome === 'dryRun') dryRun++;
      else {
        if (outcome === 'partial') partial = true;
        failures.push({ title, detail: TrxModel.meliError(outcome === 'partial' ? 'MELI_PARTIAL' : 'MELI_NOT_APPLIED') });
      }
    } catch (error) {
      failures.push({
        title: order.description || order.title || tr('noDescription'),
        detail: TrxModel.meliError(/** @type {Error} */ (error).message),
      });
    }
  }
  _meliResult = { applied, dryRun, failures };
  _meliSetBusy(false, '');
  // Escrita parcial também deixa o sync pendente: o aviso não pode depender de
  // uma compra inteira concluída, mas o texto mantém a contagem das completas.
  if (syncPending && writes) {
    const message = [applied ? tr('meli.bulkDone', { count: applied }) : '',
      partial ? tr('meli.appliedPartial') : ''].filter(Boolean).join(' ');
    showToast(tr('edit.syncPending', { message }), 'warning', 5000);
  }
  if (writes) await _meliInvalidateCache();
  await _meliRefreshAfterAction();
}

// O card "Para revisar" não tem estado próprio: cada linha se renderiza no seu
// contêiner e o card acompanha o que há dentro (oculto e sem altura quando as
// três linhas estão vazias; total = soma das contagens que as linhas declaram).
function _syncReviewCard() {
  if (!trxRevisar) return;
  const slots = Array.from(trxRevisar.querySelectorAll('.trx-rev-slot'));
  const rows = slots.flatMap(slot => Array.from(slot.querySelectorAll('.trx-rev')));
  trxRevisar.hidden = rows.length === 0;
  const total = rows.reduce((sum, row) => sum + Number(row.getAttribute('data-count') || 0), 0);
  const label = trxRevisar.querySelector('#trx-revisar-total');
  const text = total > 0 ? String(total) : '';
  // Só escreve quando muda: o texto mora dentro do card observado.
  if (label && label.textContent !== text) label.textContent = text;
}

/** @param {HTMLElement|null} card */
function _bindReviewCard(card) {
  trxRevisar = card;
  _revisarObserver?.disconnect();
  if (!card) return;
  _revisarObserver = new MutationObserver(_syncReviewCard);
  _revisarObserver.observe(card, { childList: true, subtree: true });
  _syncReviewCard();
}

// ─── INIT / TEARDOWN (Pages registry) ────────────────────────────────────────

/**
 * @param {HTMLElement} _root
 */
/** Fechamento do editor de tags por clique fora: uma vez por página, não por
 * montagem (a SPA pode remontar a tela). */
let _tagPointerWired = false;

/** Liga os controles do lote e o fechamento do editor de tags ao clicar fora.
 * Fica fora de `init` para a função de montagem caber no limite de 100 linhas. */
function _wireSelectionUi() {
  if (trxList) trxList.addEventListener('change', event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input?.matches?.('[data-select-id]')) _toggleSelected(input.getAttribute('data-select-id') || '');
  });
  const selectToggle = document.getElementById('trx-select-toggle');
  if (selectToggle) selectToggle.addEventListener('click', () => _setSelectMode(!_selectMode));
  const bulk = document.getElementById('trx-bulk');
  if (bulk) {
    bulk.querySelectorAll('[data-bulk-action]').forEach(button => button.addEventListener('click', () => {
      _openBulkPop(/** @type {'add'|'remove'} */ (button.getAttribute('data-bulk-action')));
    }));
    const cancel = bulk.querySelector('[data-bulk-cancel]');
    if (cancel) cancel.addEventListener('click', () => _setSelectMode(false));
  }
  if (!_tagPointerWired) {
    _tagPointerWired = true;
    document.addEventListener('pointerdown', event => {
      const target = /** @type {Node} */ (event.target);
      if (target instanceof Element && target.closest('[data-tag-edit]')) return;
      if (target instanceof Node && document.querySelector('.txn-tag-pop')?.contains(target)) return;
      _closeTagEditor();
    });
  }
  _renderBulkBar();
}

/** Estado de um mount novo: catálogos e edição em voo não sobrevivem à visita. */
function _resetMountState() {
  _categoryCatalog = null;
  _payeeCatalog = null;
  _inlineEditor = null;
  _editOverrides.clear();
  _page = 0;
  _editSaving = null;
  _tagCatalog = null;
  _tagCatalogPending = null;
  _selectMode = false;
  _selected.clear();
  _bulkAction = null;
  _bulkTag = null;
  _bulkQuery = '';
  _bulkNew = false;
  _closeTagEditor();
  _closeBulkPop();
}

/** Filtro de tags no padrão da visita: sem seleção e os dois selects em
 * "qualquer". Os controles remontam assim; zerar o estado junto evita uma lista
 * filtrada por trás de controles neutros quando a pessoa sai e volta. */
function _resetTagFilter() {
  filterState.tags = [];
  filterState.tagMode = 'any';
  filterState.tagPresence = 'any';
  const mode = /** @type {HTMLSelectElement|null} */ (document.getElementById('f-tag-mode'));
  if (mode) mode.value = filterState.tagMode;
  const presence = /** @type {HTMLSelectElement|null} */ (document.getElementById('f-tag-presence'));
  if (presence) presence.value = filterState.tagPresence;
}

function initTransacoes(_root) {
  _mountGen++;
  trxLoading = document.getElementById('trx-loading');
  trxError = document.getElementById('trx-error');
  trxContent = document.getElementById('trx-content');
  trxHead = document.getElementById('trx-head');
  trxList = document.getElementById('trx-list');
  trxUncat = document.getElementById('trx-uncat');
  trxPayee = document.getElementById('trx-payee');
  trxMeli = document.getElementById('trx-meli');
  _bindReviewCard(document.getElementById('trx-revisar'));
  _meliProposals = [];
  _meliLastSources = [];
  _meliStaleSources = [];
  _meliChoices = {};
  _meliResult = null;
  _meliProgress = '';
  _meliBusy = false;
  _meliGen++;
  _closeMeliPanel(false);
  initTooltip();

  // O deep link do Resumo diário (`?de=`) e do semanal (`?de=&ate=`) manda no
  // mês inicial: abrir no mês do relógio e filtrar por uma semana de outro mês
  // mostraria uma lista vazia. Intervalo inválido é ignorado — link velho num
  // e-mail antigo abre o mês, não uma tela quebrada.
  const range = TrxModel.parseDateRange(window.location.search);
  // O alerta de "sem categoria" (`?mes=`) descreve o mês corrente da contagem e
  // precisa reabri-lo mesmo que o seletor esteja em outro mês (o `getViewMonth`
  // devolve o último mês navegado, lembrado entre páginas).
  const linkedMonth = new URLSearchParams(window.location.search).get('mes') || '';
  const monthLink = /^\d{4}-(0[1-9]|1[0-2])$/.test(linkedMonth) ? linkedMonth : '';
  viewMonth = range ? range.de.slice(0, 7) : (monthLink || getViewMonth({ future: true }));
  filterState.kind = 'all';
  filterState.installments = new URLSearchParams(window.location.search).get('parceladas') === '1';
  // Link da Projeção: o mês é o da fatura, que o recorte de datas sozinho não separa.
  const billMonth = new URLSearchParams(window.location.search).get('fatura') || '';
  filterState.billMonth = filterState.installments && /^\d{4}-(0[1-9]|1[0-2])$/.test(billMonth) ? billMonth : '';
  // Busca textual por deep link (`?q=`): a página de Tags usa isso como
  // paliativo até o filtro exato de tags existir (ver web/tags.js).
  const linkedQuery = new URLSearchParams(window.location.search).get('q') || '';
  filterState.q = linkedQuery.slice(0, 100);
  filterState.grupo = '';
  _pendingGroupParam = new URLSearchParams(window.location.search).get('grupo');
  _pendingGroupParamMonth = viewMonth;
  _meliOpenParam = new URLSearchParams(window.location.search).get('conciliar');
  _chartsForcedOpen = false;
  _history.clear();
  _historyPending.clear();
  filterState.acct = '';
  filterState.cat = '';
  // O recorte de data não mexe no repouso da página: "No orçamento" continua
  // sendo o escopo inicial, com ou sem deep link.
  filterState.scope = 'on';
  _resetTagFilter();
  filterState.de = range ? range.de : '';
  filterState.ate = range ? range.ate : '';

  _setupFilterListeners();
  const searchInput = /** @type {HTMLInputElement|null} */ (document.getElementById('f-search'));
  if (searchInput && filterState.q) searchInput.value = filterState.q;
  _setupChartsPanel();
  _resetMountState();
  _editMq = window.matchMedia(EDIT_MQ);
  _editMq.addEventListener('change', _onEditModeChange);
  if (trxList) trxList.addEventListener('click', _onListClick);
  _wireSelectionUi();

  _trxNav = mountMonthChrome({
    mountEl: document.getElementById('trx-nav-mount'),
    scrollEl: document.getElementById('db-scroll'),
    month: viewMonth,
    // Esta página lista lançamento futuro: o seletor vai até o último mês com um.
    page: 'transacoes',
    urlsFor: _monthUrls,
    // Pedir outro mês é pedir outro recorte: o intervalo sai, senão dois estados
    // mandariam na mesma lista e o usuário veria um mês vazio.
    onMonth: function (month) { _clearRange(); return loadTransacoes(month); },
    onRefresh: function () { return Promise.all([loadTransacoes(viewMonth), loadMeliProposals()]); },
    // Opt-in do rodapé de intervalo. Só esta página o passa — as outras cinco
    // que montam o mesmo seletor são de mês inteiro.
    range: {
      value: _range,
      onApply: _applyRange,
      onClear: function () { _clearRange(); return loadTransacoes(viewMonth); },
    },
  });

  const loading = loadTransacoes(viewMonth);
  loadMeliProposals().catch(() => {});
  return loading;
}

function teardownTransacoes() {
  if (_closeTagMenuOutside) document.removeEventListener('pointerdown', _closeTagMenuOutside);
  _closeTagMenuOutside = null;
  _supersedeDelivery();
  _delivery = null;
  _loader.invalidate();
  _mountGen++;
  _loadGen++;
  _rangeState = null;
  _invalidateReviews();
  _invalidateReviewOperations();
  _txns = [];
  _inlineEditor = null;
  // Outra visita não herda a revisão desenhada nesta.
  delete trxPayee?.dataset.month;
  _filtered = null;
  _tagOptionCache = null;
  _chartsRendered = null;
  window.clearTimeout(_chartSearchTimer);
  _destroyCumulative();
  _history.clear();
  _historyPending.clear();
  _renderFresh = null;
  _meliGen++;
  _meliProposals = [];
  _meliLastSources = [];
  _meliStaleSources = [];
  _meliChoices = {};
  _meliResult = null;
  _meliProgress = '';
  _meliBusy = false;
  _closeMeliPanel(false);
  if (_editMq) _editMq.removeEventListener('change', _onEditModeChange);
  if (_txnSheet) _closeTransactionSheet();
  _editMq = null;
  trxLoading = trxError = trxContent = trxHead = trxList = trxUncat = trxPayee = trxMeli = trxRevisar = null;
  _revisarObserver?.disconnect();
  _revisarObserver = null;
  if (_trxNav) _trxNav.destroy();
  _trxNav = null;
}

/** URLs que a página busca para um mês — o que o aquecimento deixa no aparelho.
 * @param {string} month @returns {import('./data-contract').CacheUrl[]} */
function _monthUrls(month) {
  return [`/api/transacoes?month=${month}`];
}

// ─── PAGES REGISTRY ──────────────────────────────────────────────────────────

window.Pages = window.Pages || {};
window.Pages['transacoes'] = {
  init: initTransacoes,
  teardown: teardownTransacoes,
  prefetch: function () { return prefetchMonths(_monthUrls, 'transacoes'); },
};

})();
