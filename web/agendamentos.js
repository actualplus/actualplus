/* agendamentos.js — página Agendamentos: custo mensal agendado e o cadastro por
 * periodicidade, com a ficha aberta na linha. Só DOM: números de
 * /api/agendamentos, textos e grupos de AgendamentosModel. Depende de app.js. */
(function () {
'use strict';
// @ts-check

/* global createPageLoader, revealContent, mountPageHead, AgendamentosModel, esc, fmtBRL,
   txnAccountHtml, bankAvatar, bankLogoHtml, schedStatusBadge, emptyState, initTooltip,
   initPullToRefresh, cachedFetch, skipScheduleOccurrence, markScheduleOccurrencePaid,
   linkScheduleOccurrence */

window.Pages = window.Pages || {};

const context = /** @type {any} */ (globalThis).Locale;
const Model = window.AgendamentosModel.createForLocale(context);
const tr = (key, params = {}) => context.t('agendamentos:' + key, params);
const tx = (key, params = {}) => esc(tr(key, params));

/** Translation stays text; markup comes only from escaped local renderers. */
function _rich(key, parts, values = {}) {
  const names = Object.keys(parts);
  const params = { ...values, ...Object.fromEntries(names.map((name, i) => [name, '\uE000' + i + '\uE001'])) };
  return tx(key, params).replace(/\uE000(\d+)\uE001/g, (_, i) => parts[names[Number(i)]]);
}
const TrxModel = window.TransacoesModel;
const WARN_SVG = '<svg width="14" height="14" fill="none" aria-hidden="true"><use href="#icon-warn"/></svg>';

/** No computador cabem mais linhas por página que no telefone. */
const WIDE = window.matchMedia('(min-width: 768px)');
const _pageSize = () => (WIDE.matches ? Model.DESKTOP_PAGE_SIZE : Model.PAGE_SIZE);
/** @param {number} count @param {number} page */
const _pager = (count, page) => Model.pager(count, page, _pageSize());
/** @param {any[]} list @param {number} page */
const _slice = (list, page) => list.slice(page * _pageSize(), (page + 1) * _pageSize());

/** @type {HTMLElement|null} */ let agLoading = null;
/** @type {HTMLElement|null} */ let agError   = null;
/** @type {HTMLElement|null} */ let agContent = null;
/** @type {HTMLElement|null} */ let agHead    = null;
/** @type {HTMLElement|null} */ let agCost    = null;
/** @type {HTMLElement|null} */ let agFilter  = null;
/** @type {HTMLElement|null} */ let agGroups  = null;
/** @typedef {import('./data-contract').DataSuccess<'/api/agendamentos'>} AgendamentosData */
/** @type {AgendamentosData|null} */ let _data = null;
/** @type {'out'|'in'|'all'} */ let _filter = 'out';
/** @type {string|null} */ let _month = null;
/** Pilar que filtra a lista; só existe nas saídas. @type {string|null} */ let _pillar = null;
/** Índice da seção de concluídos. */
let _completedPage = 0;
/** Payload que montou a seção de concluídos atual; trocar o filtro não a recria. */
/** @type {any} */ let _completedData = null;
/** Página atual por grupo ativo (`group.key`). @type {Map<string, number>} */
const _pages = new Map();
/** @type {Map<string, any>} */
const _view = new Map();

/** @param {number} cents @param {boolean} [income] @returns {string} */
function _money(cents, income, currency = 'BRL') {
  return `<span class="prv${income ? ' ag-in-val' : ''}">${income ? '+' : ''}${esc((currency === 'USD' ? context.fmt.fmtUSD : context.fmt.fmtBRL)(cents))}</span>`;
}

/** @param {any} item @returns {string} */
function _emoji(item) {
  const emoji = TrxModel.categoryEmoji(item.category);
  return emoji ? `<span class="ag-emo" data-tooltip="${esc(item.category)}">${emoji}</span>` : '<span class="ag-emo"></span>';
}

/** @param {any} item @returns {string} */
function _value(item) {
  const approx = item.approx
    ? `<span class="ag-approx" role="img" aria-label="${tx('amount.approx')}" data-tooltip="${tx('amount.approx')}">≈</span>` : '';
  // Valor de lançamento: regra única (receita verde "+", despesa "−" de despesa;
  // transferência entre contas, inclusive pagamento de fatura, mantém o sinal e fica neutra).
  const fmt = Model.itemCurrency(item) === 'USD' ? context.fmt.fmtUSD : context.fmt.fmtBRL;
  const signed = context.fmt.signedValue('flow', item.direction === 'in' ? item.amount : -item.amount, { fmt, transfer: item.outsideReason === 'transferencia-entre-contas' });
  return `<span class="ag-amount">${approx}<span class="prv ${signed.cls}">${esc(signed.text)}</span></span>`;
}

/** @param {any} item @returns {string} */
function _perMonth(item) {
  if (!item.countsMonthly) {
    const tip = esc(Model.perMonthTip(item));
    return `<span class="ag-pm-none" role="img" aria-label="${tip}" data-tooltip="${tip}">${tx('amount.excluded')}</span>`;
  }
  return `<span class="prv" data-tooltip="${esc(Model.perMonthTip(item))}">${esc(Model.formatItemAmount(item, item.perMonth))}</span>`;
}

/** @param {any} item @returns {string} */
function _divergenceBadge(item, occurrence) {
  const tip = esc(Model.divergenceTip(item, occurrence));
  return `<span class="sched-label sched-label--divergence" role="img" aria-label="${tip}" data-tooltip="${tip}">${esc(Model.divergenceLabel())}</span>`;
}

/** @param {any} item @param {any} [next] @returns {string} */
function _status(item, next = item.next) {
  if (!next) return '';
  if (next.divergence) return _divergenceBadge(item, next);
  if (next.status === 'overdue') return schedStatusBadge({ daysLate: next.daysLate });
  if (next.status === 'today') return `<span class="sched-label sched-label--pending">${tx('status.today')}</span>`;
  return '';
}

/** Dias e estados do mês, também na linha de metadados do telefone. @param {any} item */
function _monthDates(item) {
  const dates = item.monthDates;
  if (dates.every(d => d.status === 'upcoming')) return esc(Model.monthDatesText(dates));
  return dates.map(d => {
    const badge = d.status === 'paid' ? `<span class="sched-label sched-label--paid">${tx('status.paid')}</span>`
      : d.status === 'skipped' ? `<span class="sched-label sched-label--skipped">${tx('status.skipped')}</span>`
        : _status(item, d);
    return `<span>${esc(Model.monthDatesText([{ ...d, status: 'upcoming' }]))}${badge}</span>`;
  }).join(', ');
}

/** @param {any} item @returns {string} */
function _tags(item) {
  const end = Model.endText(item.recurrence, item.endsThisMonth);
  const tags = [];
  // "Termina neste mês" tira do custo: o selo explica, já que a coluna "Por mês" pode sair.
  const why = item.endsThisMonth && !item.countsMonthly ? ` data-tooltip="${esc(Model.excludedTip(item))}"` : '';
  if (end) tags.push(`<span class="ag-tag"${why}>${esc(end)}</span>`);
  if (item.amount === 0) tags.push(`<span class="ag-tag" data-tooltip="${tx('amount.zeroTip')}">${tx('amount.zero')}</span>`);
  if (!item.inCost) tags.push(`<span class="ag-tag" data-tooltip="${esc(Model.excludedTip(item))}">${tx('amount.outsideCost')}</span>`);
  return tags.join('');
}

/** @param {any} item @returns {string} */
function _nameCell(item) {
  const logo = item.account ? bankLogoHtml(bankAvatar(item.account.name, item.account.type), { compact: true, decorative: true }) : '';
  const next = _month ? `<span>· ${_monthDates(item)}</span>` : item.next && item.next.status === 'upcoming' && item.recurrence.kind !== 'monthly'
    ? `<span>· ${esc(Model.nextText(item.next.date))}</span>` : '';
  return `<span class="ag-name">${_emoji(item)}<span class="ag-name-txt">
    <span class="ag-name-main"><span>${esc(item.name)}</span>${_tags(item)}</span>
    <span class="ag-meta">${logo}<span>${esc(Model.repeatText(item.recurrence))}</span>${next}${_month ? '' : _status(item)}${_tags(item)}</span>
  </span></span>`;
}

/** Linha da página; a ficha só nasce quando aberta (restaurada pelo ID).
 * @param {any} item @returns {string} */
function _row(item) {
  const pmLine = Model.perMonthSame(item) ? ''
    : item.countsMonthly ? `<span class="ag-pm-line" tabindex="-1" data-tooltip="${esc(Model.perMonthTip(item))}">${_rich('amount.perMonth', { value: _money(item.perMonth) })}</span>`
      : `<span class="ag-pm-line" tabindex="-1" data-tooltip="${esc(Model.perMonthTip(item))}">${tr('amount.outsideMonthly')}</span>`;
  const next = _month ? `<span class="ag-next ag-month-dates">${_monthDates(item)}</span>`
    : item.next ? `<span class="ag-next">${esc(Model.nextText(Model.dueShown(item.next)))}${_status(item)}</span>` : '—';
  const account = item.account ? txnAccountHtml({ accountName: item.account.name, accountType: item.account.type }) : '';
  return `<details class="ag-row" data-id="${esc(item.id)}" data-dobra="agendamentos.item.${esc(item.id)}" data-dobra-padrao="fechado"><summary class="dtable-row">
      ${_nameCell(item)}
      <span class="ag-wide">${account}</span>
      <span class="ag-wide ag-rep ag-when">${esc(Model.repeatText(item.recurrence))}</span>
      <span class="ag-wide">${next}</span>
      <span class="num ag-val">${_value(item)}${pmLine}</span>
      <span class="num ag-wide ag-pm-col">${_perMonth(item)}</span>
    </summary></details>`;
}

/** @param {any} item @returns {string} */
function _dates(item) {
  if (item.detail.nextDates.length === 0) return emptyState(tr('dates.empty'));
  return `<div class="ag-dates">${item.detail.nextDates.map(/** @param {any} d */ d => {
    const note = Model.dateNote(d);
    return `<div class="ag-date${d.nominal ? ' is-moved' : ''}"><b>${esc(Model.listDate(d.date))}</b><span>${esc(note)}</span></div>`;
  }).join('')}</div>`;
}

/** @param {any} item @returns {string} */
function _payments(item) {
  const list = item.detail.payments;
  if (list.length === 0) return emptyState(tr('payments.empty'));
  const avg = Model.averagePaid(item);
  const average = avg ? `<div class="ag-avg"><span class="ag-avg-lbl" data-tooltip="${esc(avg.tooltip)}">${esc(avg.label)}</span>`
    + `<span class="ag-avg-val"><span class="prv" data-tooltip="${esc(avg.tooltip)}">${esc(avg.text)}</span>`
    + `<span class="${avg.kind ? `sched-label sched-label--${avg.kind}` : 'ag-count'}">${esc(avg.diff)}</span></span></div>` : '';
  const rows = Model.paymentRows(item).map(/** @param {any} p */ p => {
    const cls = p.kind ? `sched-label sched-label--${p.kind}` : 'ag-count';
    return `<div class="dtable-row"><span>${esc(p.date)}</span>`
      + `<span class="num">${_money(p.paid, false, Model.itemCurrency(item))}</span><span class="num"><span class="${cls}">${esc(p.diff)}</span></span></div>`;
  }).join('');
  return `${average}<div class="dtable ag-pay"><div class="dtable-hd"><span>${tx('payments.date')}</span><span class="num">${tx('payments.paid')}</span>`
    + `<span class="num">${tx('payments.diff')}</span></div>${rows}</div>`;
}

/** "Pular próxima ocorrência" na ficha, só onde o Actual aceita (ver `skipTarget`).
 * @param {any} item @returns {string} */
function _skipAction(item) {
  const target = Model.skipTarget(item);
  if (!target) return '';
  return `<div class="ag-actions"><button type="button" class="btn btn--ghost" data-keep="ag-next:${esc(target.id)}" data-ag-skip="${esc(target.id)}"`
    + ` data-skip-name="${esc(target.name)}" data-skip-date="${esc(target.date)}"`
    + ` aria-label="${esc(context.t('dashboard:agenda.skipLabel', { name: target.name }))}">${tx('skip.button')}</button></div>`;
}

/** Seção de divergência: cada ocorrência que o Actual saltou, com as três ações.
 * @param {any} item @returns {string} */
function _divergenceSection(item) {
  const list = Array.isArray(item.divergences) ? item.divergences : [];
  if (list.length === 0) return '';
  const rows = list.map(/** @param {any} occurrence */ occurrence => {
    const badge = _divergenceBadge(item, occurrence);
    const late = occurrence.daysLate !== null && occurrence.daysLate !== undefined
      ? ` · ${esc(tr('divergence.daysLate', { count: occurrence.daysLate }))}` : '';
    const keep = esc(item.id + ':' + occurrence.dueDate);
    return `<div class="ag-divergence-row">
      <span class="ag-divergence-date"><b>${esc(Model.listDate(Model.dueShown(occurrence)))}</b>${late}</span>${badge}
      <span class="ag-actions">
        <button type="button" class="btn btn--ghost" data-keep="ag-link:${keep}" data-ag-div-link="${esc(item.id)}"
          data-div-name="${esc(item.name)}" data-div-date="${esc(occurrence.dueDate)}">${tx('divergence.link')}</button>
        <button type="button" class="btn btn--ghost" data-keep="ag-paid:${keep}" data-ag-div-paid="${esc(item.id)}"
          data-div-name="${esc(item.name)}" data-div-date="${esc(occurrence.dueDate)}">${tx('divergence.paid')}</button>
        <button type="button" class="btn btn--ghost" data-keep="ag-skip:${keep}" data-ag-skip="${esc(item.id)}"
          data-skip-name="${esc(item.name)}" data-skip-date="${esc(occurrence.dueDate)}"
          aria-label="${esc(context.t('dashboard:agenda.skipLabel', { name: item.name }))}">${tx('skip.button')}</button>
      </span>
    </div>`;
  }).join('');
  return `<div class="ag-divergence"><h3 class="ag-f-h">${tx('divergence.heading')}</h3>
    <p class="ag-note">${esc(Model.divergenceTip(item, list[0]))}</p>${rows}</div>`;
}

/** @param {any} item @returns {string} */
function _ficha(item) {
  const stale = Model.staleText(item.detail.stale, Model.itemCurrency(item));
  const outside = item.inCost ? '' : `<p class="ag-note">${tx('excluded.outside', { reason: Model.outsideText(item.outsideReason) })}</p>`;
  const pillar = Model.pillarLabel(item.pillar);
  return `<div class="ag-ficha"><div class="ag-ficha-grid">
    <div>
      <div class="kv-row"><span>${item.direction === 'in' ? tx('detail.type') : tx('detail.pillar')}</span><b>${esc(pillar)}</b></div>
      <h3 class="ag-f-h">${tx('detail.rule')}</h3><p class="ag-f-p">${esc(Model.ruleText(item))}</p>${outside}
      ${_divergenceSection(item)}
      <h3 class="ag-f-h">${tx('detail.nextDates')}</h3>${_dates(item)}${_skipAction(item)}
    </div>
    <div>
      <h3 class="ag-f-h">${tx('detail.payments')}</h3>${_payments(item)}
      ${stale ? `<div class="ag-callout">${WARN_SVG}<span>${esc(stale)}</span></div>` : ''}
    </div>
  </div></div>`;
}

/** @param {string} key @param {string} tableId @param {ReturnType<typeof Model.pager>} pager */
function _pagination(key, tableId, pager) {
  if (!pager) return '';
  return `<div class="ins-pagination ag-pagination" role="group" aria-label="${tx('table.pagesAria')}" data-group="${esc(key)}">
    <button type="button" class="btn btn--ghost" data-ag-page="-1" aria-controls="${tableId}"${pager.page === 0 ? ' disabled' : ''}>${tx('table.previous')}</button>
    <span class="ag-page-status" role="status" aria-live="polite" aria-atomic="true">${esc(pager.status)}</span>
    <button type="button" class="btn btn--ghost" data-ag-page="1" aria-controls="${tableId}"${pager.page === pager.last ? ' disabled' : ''}>${tx('table.next')}</button></div>`;
}

/** Só as linhas da página corrente.
 * @param {any} group @param {number} page @returns {string} */
function _pageRows(group, page) {
  return _slice(group.items, page).map(_row).join('');
}

/** @param {string} conversion @returns {string} */
function _conversionAttr(conversion) {
  return conversion ? ` data-tooltip="${esc(Model.conversionTip(conversion))}"` : '';
}

/** @param {any} group @returns {string} */
function _groupCard(group) {
  const tableId = 'ag-tab-' + group.key;
  const pager = _pager(group.items.length, _pages.get(group.key) || 0);
  const page = pager?.page || 0;
  _pages.set(group.key, page);
  _view.set(group.key, group);
  const sum = _month
    ? `<span class="ag-hd-sum"><b>${_money(group.monthTotal, _filter === 'in')}</b> ${esc(Model.monthColumnLabel(_month, true))}`
      + (_filter === 'all' && group.monthIncome ? `${tx('group.inflows')}<b>${_money(group.monthIncome, true)}</b>` : '') + '</span>'
    : group.key === 'once'
    ? `<span class="ag-hd-sum">${tx('amount.outsideMonthly')}</span>`
    : `<span class="ag-hd-sum"${_conversionAttr(group.conversion)}>${_rich('amount.perMonth', { value: '<b>' + _money(group.perMonth) + '</b>' })}</span>`;
  return `<section class="card rpt-card ag-group" aria-label="${esc(group.label)}">
    <div class="rpt-hd ag-hd"><h2 class="rpt-title">${esc(group.label)}</h2><span class="pill pill--mute">${group.items.length}</span>${sum}</div>
    ${_pagination(group.key, tableId, pager)}
    <div class="dtable ag-tab${Model.perMonthRedundant(group) ? ' ag-pm-same' : ''}" id="${esc(tableId)}">
      <div class="dtable-hd" aria-hidden="true"><span></span><span>${tx('table.schedule')}</span><span class="ag-wide">${tx('table.account')}</span>
        <span class="ag-wide ag-rep">${tx('table.repeats')}</span><span class="ag-wide">${_month ? esc(Model.monthColumnLabel(_month)) : tx('table.next')}</span><span class="num">${tx('detail.amount')}</span>
        <span class="num ag-wide ag-pm-col">${tx('detail.perMonth')}</span></div>
      ${_pageRows(group, page)}
    </div></section>`;
}

/** Linha de um agendamento concluído. @param {any} item @returns {string} */
function _completedRow(item) {
  return `<div class="glist-row"><span class="glist-lbl">${_emoji(item)}${esc(item.name)}
    <span class="ag-rule">${esc(Model.completedText(item))}</span></span><span class="glist-val">${_money(item.amount, false, Model.itemCurrency(item))}</span></div>`;
}

/** Seção fechada e vazia: as linhas só nascem quando o usuário abre. @returns {string} */
function _completedCard() {
  const count = Array.isArray(_data.completed) ? _data.completed.length : 0;
  if (count === 0) return '';
  return `<details class="card rpt-card ag-done" data-dobra="agendamentos.concluidos" data-dobra-padrao="fechado"><summary class="ag-sub">${tx('completed.heading', { count })}</summary>
    <div class="ag-done-body"></div></details>`;
}

/** Monta a página atual dos concluídos dentro da seção já aberta.
 * @param {HTMLDetailsElement} details */
function _renderCompleted(details) {
  const body = details.querySelector('.ag-done-body');
  const list = Array.isArray(_data?.completed) ? _data.completed : [];
  if (!body || list.length === 0) return;
  const pager = _pager(list.length, _completedPage);
  const page = pager?.page || 0;
  _completedPage = page;
  const rows = _slice(list, page).map(_completedRow).join('');
  const table = body.querySelector('#ag-completed');
  const bar = body.querySelector('.ag-pagination');
  if (table && Boolean(bar) === Boolean(pager)) {
    table.innerHTML = rows;
    if (bar && pager) {
      const status = bar.querySelector('.ag-page-status');
      if (status) status.textContent = pager.status;
      const previous = /** @type {HTMLButtonElement} */ (bar.querySelector('[data-ag-page="-1"]'));
      const next = /** @type {HTMLButtonElement} */ (bar.querySelector('[data-ag-page="1"]'));
      previous.disabled = pager.page === 0;
      next.disabled = pager.page === pager.last;
    }
    return;
  }
  body.innerHTML = `<div class="glist ag-rows" id="ag-completed">${rows}</div>`
    + _pagination('__completed', 'ag-completed', pager);
  prepareTooltipTargets(body);
}

/** Filtro ativo junto ao título da lista: visível também com o resumo recolhido. */
function _renderPillarClear() {
  const button = document.getElementById('ag-pillar-clear');
  if (!button) return;
  button.hidden = !_pillar;
  if (!_pillar) return;
  const pillar = Model.pillarLabel(_pillar);
  const name = button.querySelector('span');
  if (name) name.textContent = pillar;
  button.setAttribute('aria-label', tr('filter.pillarClear', { pillar }));
}

function _renderGroups() {
  if (!agGroups || !_data) return;
  const title = document.getElementById('ag-section-title');
  const clear = document.getElementById('ag-month-clear');
  if (title) title.textContent = _month ? Model.monthTitle(_month) : tr('page.title');
  if (clear) clear.hidden = !_month;
  _renderPillarClear();
  const groups = _month ? Model.monthGroups(_data.items, _data.months, _month, _filter, _pillar)
    : Model.groups(_data.items, _filter, _pillar);
  const empty = Model.emptyText(_filter, _month, _pillar);
  _view.clear();
  const groupsHtml = groups.length === 0 ? emptyState(empty) : groups.map(_groupCard).join('');
  const done = /** @type {HTMLElement|null} */ (agGroups.querySelector(':scope > .ag-done'));
  if (_month) {
    if (done) done.remove();
    agGroups.innerHTML = groupsHtml;
  } else if (done && _completedData === _data) {
    // Trocar o filtro dos ativos não recria a seção de concluídos: estado
    // aberto, página e foco sobrevivem. Só os grupos antes dela mudam.
    for (const child of Array.from(agGroups.children)) if (child !== done) child.remove();
    done.insertAdjacentHTML('beforebegin', groupsHtml);
  } else {
    // O bloco de concluídos não depende dos grupos ativos: um cadastro só com
    // concluídos continua alcançável mesmo quando o filtro não tem itens.
    agGroups.innerHTML = groupsHtml + _completedCard();
    _completedData = _data;
  }
  // A escolha salva reabre a linha já com a ficha: keepViewState acha nela o botão que tinha o foco.
  globalThis.Dobras?.restore(agGroups);
  agGroups.querySelectorAll('.ag-row[open]').forEach(_mountFicha);
  prepareTooltipTargets(agGroups);
}

function _renderFilter() {
  if (!agFilter || !_data) return;
  const counts = _month ? Model.monthFilterCounts(_data.items, _data.months, _month, _pillar)
    : Model.filterCounts(_data.items, _pillar);
  const buttons = Array.from(agFilter.querySelectorAll('[data-filter]'));
  const current = buttons.length === Model.FILTERS.length
    && Model.FILTERS.every((/** @type {any} */ f, /** @type {number} */ i) => buttons[i].getAttribute('data-filter') === f.key);
  if (!current) {
    agFilter.innerHTML = Model.FILTERS.map(/** @param {any} f */ f => `<button type="button" class="chip-tog" data-filter="${f.key}"`
      + ` aria-pressed="${f.key === _filter}">${esc(f.label)}<b>${counts[f.key]}</b></button>`).join('');
    return;
  }
  // Trocar o filtro só atualiza os botões existentes: recriá-los tiraria o foco
  // do controle e interromperia a navegação por teclado.
  Model.FILTERS.forEach((/** @type {any} */ f, /** @type {number} */ i) => {
    const button = /** @type {HTMLElement} */ (buttons[i]);
    button.setAttribute('aria-pressed', String(f.key === _filter));
    const count = button.querySelector('b');
    if (count) count.textContent = String(counts[f.key]);
  });
}

/** Troca a página montando só as linhas dela; fichas abertas voltam abertas pelo ID.
 * @param {HTMLButtonElement} button */
function _changePage(button) {
  const bar = /** @type {HTMLElement} */ (button.closest('.ag-pagination'));
  const key = bar.getAttribute('data-group') || '';
  const group = _view.get(key);
  if (!group) return;
  const pager = _pager(group.items.length, (_pages.get(key) || 0) + Number(button.getAttribute('data-ag-page')));
  if (!pager) return;
  _pages.set(key, pager.page);
  const table = document.getElementById('ag-tab-' + key);
  if (table) {
    table.querySelectorAll(':scope > .ag-row').forEach(row => row.remove());
    table.insertAdjacentHTML('beforeend', _pageRows(group, pager.page));
  }
  const status = bar.querySelector('.ag-page-status');
  if (status) status.textContent = pager.status;
  const previous = /** @type {HTMLButtonElement} */ (bar.querySelector('[data-ag-page="-1"]'));
  const next = /** @type {HTMLButtonElement} */ (bar.querySelector('[data-ag-page="1"]'));
  previous.disabled = pager.page === 0;
  next.disabled = pager.page === pager.last;
  if (button.disabled) (pager.page === 0 ? next : previous).focus({ preventScroll: true });
  bar.scrollIntoView({ block: 'nearest' });
}

/** Troca a página da seção de concluídos, já montada pelo primeiro "abrir".
 * @param {HTMLButtonElement} button */
function _changeCompletedPage(button) {
  const details = /** @type {HTMLDetailsElement|null} */ (button.closest('.ag-done'));
  const list = Array.isArray(_data?.completed) ? _data.completed : [];
  if (!details) return;
  const pager = _pager(list.length, _completedPage + Number(button.getAttribute('data-ag-page')));
  if (!pager) return;
  _completedPage = pager.page;
  _renderCompleted(details);
  if (button.disabled) {
    const target = details.querySelector(pager.page === 0 ? '[data-ag-page="1"]' : '[data-ag-page="-1"]');
    /** @type {HTMLButtonElement|null} */ (target)?.focus({ preventScroll: true });
  }
  details.querySelector('.ag-pagination')?.scrollIntoView({ block: 'nearest' });
}

/** Cruzou a largura do computador: o tamanho da página mudou. */
function _onWidth() {
  _renderGroups();
  const done = /** @type {HTMLDetailsElement|null} */ (agGroups?.querySelector('.ag-done[open]'));
  if (done) _renderCompleted(done);
}

/** Monta a ficha da linha, uma vez.
 * @param {Element|null|undefined} row */
function _mountFicha(row) {
  const id = row?.getAttribute('data-id');
  if (!row || !id || row.querySelector('.ag-ficha')) return;
  const item = _data?.items.find(/** @param {any} i */ i => i.id === id);
  if (item) row.insertAdjacentHTML('beforeend', _ficha(item));
}

/** Monta a ficha no clique do resumo, de forma síncrona: o evento `toggle` é assíncrono e
 * deixaria a linha aberta sem conteúdo por um instante.
 * @param {Event} event */
function _onSummaryClick(event) {
  const summary = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (event.target).closest?.('.ag-row > summary'));
  _mountFicha(summary?.parentElement);
}

/** Linha reaberta pela escolha salva do aparelho (web/dobras.js) também ganha a ficha.
 * @param {Event} event */
function _onToggle(event) {
  const row = /** @type {HTMLDetailsElement} */ (event.target);
  if (row.classList?.contains('ag-done')) {
    if (row.open) _renderCompleted(row);
    return;
  }
  if (row.classList?.contains('ag-row') && row.open) _mountFicha(row);
}

/** Pula a próxima ocorrência (confirmação, POST e avisos compartilhados com o
 * Dashboard) e recarrega a página: próxima data, meses e custo.
 * @param {Event} event */
function _onSkip(event) {
  const target = /** @type {HTMLElement|null} */ (event.target);
  const button = /** @type {HTMLButtonElement|null} */ (target ? target.closest('[data-ag-skip]') : null);
  if (!button) return;
  skipScheduleOccurrence({
    id: button.dataset.agSkip || '', name: button.dataset.skipName || '', date: button.dataset.skipDate || '',
    inferred: Boolean(button.closest('.ag-divergence')), button, reload: _load,
  });
}

/** "Já paga" e "Vincular pagamento" da ocorrência inferida (lib compartilhada).
 * @param {Event} event */
function _onDivergence(event) {
  const target = /** @type {HTMLElement|null} */ (event.target);
  const paid = /** @type {HTMLButtonElement|null} */ (target ? target.closest('[data-ag-div-paid]') : null);
  if (paid) {
    markScheduleOccurrencePaid({ id: paid.dataset.agDivPaid || '', name: paid.dataset.divName || '',
      date: paid.dataset.divDate || '', button: paid, reload: _load });
    return;
  }
  const link = /** @type {HTMLButtonElement|null} */ (target ? target.closest('[data-ag-div-link]') : null);
  if (!link) return;
  linkScheduleOccurrence({ id: link.dataset.agDivLink || '', name: link.dataset.divName || '',
    date: link.dataset.divDate || '', button: link, reload: _load });
}

/** @param {Event} event */
function _onPage(event) {
  const target = /** @type {HTMLElement|null} */ (event.target);
  const button = /** @type {HTMLButtonElement|null} */ (target ? target.closest('[data-ag-page]') : null);
  if (!button || button.disabled) return;
  if (button.closest('.ag-done')) _changeCompletedPage(button);
  else _changePage(button);
}

/** @param {Event} event */
function _onFilter(event) {
  const target = /** @type {HTMLElement|null} */ (event.target);
  const button = target ? target.closest('[data-filter]') : null;
  if (!button) return;
  _filter = /** @type {'out'|'in'|'all'} */ (button.getAttribute('data-filter'));
  if (_filter === 'in') _pillar = null;
  _markPillar();
  _pages.clear();
  _renderFilter();
  _renderGroups();
}

/** @param {Event} event */
function _onMonth(event) {
  const target = /** @type {HTMLElement|null} */ (event.target);
  const button = target?.closest('[data-month], #ag-month-clear');
  if (!button || !_data) return;
  const month = button.getAttribute('data-month');
  const focusMonth = month || _month;
  _month = month === _month ? null : month;
  _completedPage = 0;
  _pages.clear();
  const block = agCost?.querySelector('.ag-cost-months');
  if (block) block.outerHTML = _monthsBlock();
  _renderFilter();
  _renderGroups();
  // O botão é recriado; restaure o foco para Enter, Espaço e Tab continuarem.
  _focusFirst(`[data-month="${focusMonth}"]`, '.ag-cost-toggle');
}

/** Foca o primeiro dos alvos que está na tela (o resumo recolhido esconde os do cartão).
 * @param {...string} selectors */
function _focusFirst(...selectors) {
  const target = selectors.map(s => /** @type {HTMLElement|null} */ (agContent?.querySelector(s)))
    .find(el => el && el.getClientRects().length > 0);
  target?.focus({ preventScroll: true });
}

/** Marca a linha escolhida sem recriar o cartão: o foco fica onde está. */
function _markPillar() {
  agCost?.querySelectorAll('[data-pillar]').forEach(row =>
    row.setAttribute('aria-pressed', String(row.getAttribute('data-pillar') === _pillar)));
}

/** @param {string|null} pillar */
function _setPillar(pillar) {
  _pillar = pillar;
  if (_pillar && _filter === 'in') _filter = 'out';
  _pages.clear();
  _markPillar();
  _renderFilter();
  _renderGroups();
}

/** Linha de pilar (liga, troca ou desliga) e o abre/fecha do resumo no celular; a escolha
 * do abre/fecha é lembrada por web/dobras.js.
 * @param {Event} event */
function _onCost(event) {
  const target = /** @type {HTMLElement|null} */ (event.target);
  const toggle = target?.closest('.ag-cost-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
    return;
  }
  const row = target?.closest('[data-pillar]');
  if (!row || !_data) return;
  const pillar = row.getAttribute('data-pillar');
  _setPillar(pillar === _pillar ? null : pillar);
}

function _onPillarClear() {
  const pillar = _pillar;
  _setPillar(null);
  _focusFirst(`[data-pillar="${pillar}"]`, '.ag-cost-toggle', '#ag-filter [aria-pressed="true"]');
}

/** @param {any[]} rows @returns {string} */
function _pillarBar(rows) {
  const slices = rows.filter(p => p.total > 0).map(p => `<span style="flex:${p.total} 1 0;`
    + `background:${p.color}" data-tooltip="${esc(p.tooltip)}"></span>`).join('');
  return `<div class="ag-bar" role="img" aria-label="${esc(Model.pillarSummary(rows))}">`
    + `${slices}</div>`;
}

/** @param {any} p linha de `Model.pillarRows` @returns {string} */
function _pillarRow(p) {
  return `<button type="button" class="glist-row ag-pillar" data-pillar="${p.key}"`
    + ` aria-pressed="${p.key === _pillar}"><span class="glist-lbl">`
    + `<span class="rpt-dot" style="background:${p.color}"></span>${esc(p.label)} `
    + `<span class="ag-count">${p.count}</span><span class="ag-rule">${esc(p.shareText)}</span>`
    + `</span><span class="glist-val">${_money(p.total)}</span></button>`;
}

/** @param {any[]} rows @returns {string} */
function _pillarBlock(rows) {
  return `<div><h3 class="ag-sub">${tx('cost.byPillar')}</h3>${_pillarBar(rows)}`
    + `<div class="glist ag-rows">${rows.map(_pillarRow).join('')}</div></div>`;
}

/** Resumo recolhido do celular (o CSS o esconde no computador).
 * @param {any[]} rows @returns {string} */
function _summaryBlock(rows) {
  const shares = rows.filter(p => p.total > 0)
    .map(p => `<span>${esc(p.label)} ${esc(p.shareText)}</span>`).join(' · ');
  return `<div class="ag-resumo">${_pillarBar(rows)}<p class="ag-shares">${shares}</p>`
    + '<button type="button" class="ag-cost-toggle" aria-expanded="false"'
    + ' data-dobra="agendamentos.custo" data-dobra-padrao="fechado">'
    + `<span>${tx('cost.toggle')}</span><span aria-hidden="true">›</span></button></div>`;
}

/** @returns {string} */
function _frequencyBlock() {
  const freq = Model.frequencyRows(_data.items);
  const rows = freq.rows.map(/** @param {any} r */ r => `<div class="glist-row"><span class="glist-lbl"${_conversionAttr(r.conversion)}>${esc(r.label)}`
    + ` <span class="ag-count">${r.count}</span></span>`
    + `<span class="glist-val">${_money(r.total)}</span></div>`).join('');
  const notes = Model.costNotes(freq).map(/** @param {string} note */ note => `<p class="ag-note">${esc(note)}</p>`).join('');
  return `<div><h3 class="ag-sub">${tx('cost.byFrequency')}</h3><div class="glist ag-rows">${rows}`
    + `<div class="glist-row ag-total"><span class="glist-lbl">${tx('cost.monthly')}</span><span class="glist-val">${_money(_data.monthlyCost)}</span></div></div>`
    + `${notes}<div class="ag-in"><span>${tx('cost.income')}</span><b>${_money(_data.monthlyIncome, true)}</b></div></div>`;
}

/** @returns {string} */
function _monthsBlock() {
  const bars = Model.monthBars(_data.months, _month);
  const cols = bars.map(/** @param {any} b */ b => `<button type="button" class="ag-month${b.current ? ' is-now' : ''}"`
    + ` data-month="${esc(b.month)}" aria-pressed="${b.selected}" aria-label="${esc(b.ariaLabel)}" data-tooltip="${esc(b.tooltip)}">`
    + `<span class="ag-month-track" aria-hidden="true"><span style="height:${b.heightPct}"></span></span>`
    + `<span class="ag-month-label" aria-hidden="true">${esc(b.label)}</span></button>`).join('');
  const cap = Model.monthsCaption(bars, _month);
  const scale = Model.monthScale(bars);
  const axis = scale ? `<div class="ag-spark-axis" aria-hidden="true"><span class="prv">${esc(scale)}</span><span>0</span></div>` : '';
  return `<div class="ag-cost-months"><h3 class="ag-sub">${tx('months.heading')}</h3>`
    + `<div class="ag-spark-plot">${axis}<div class="ag-spark" role="group" aria-label="${tx('months.heading')}">${cols}</div></div>`
    + `<div class="ag-spark-cap"><span>${esc(cap.currentLabel)} <b>${_money(cap.current)}</b></span>`
    + (_month && cap.paid ? `<span>${_rich('months.status', { paid: _money(cap.paid), pending: _money(cap.pending) })}</span>`
      : cap.peakLabel ? `<span>${tx('months.peak')}${esc(cap.peakLabel)} <b>${_money(cap.peak)}</b></span>` : '') + '</div></div>';
}

/** @param {AgendamentosData} data */
function _render(data) {
  const head = Model.headline(data);
  if (agHead) {
    mountPageHead(agHead, { label: head.label, value: fmtBRL(data.monthlyCost), unit: tr('headline.unit'), tooltip: head.tooltip,
      ctxHtml: _rich('headline.summary', { number: '<b>' + esc(context.number(head.count)) + '</b>' }, { count: head.count, context: head.context })
        + (head.excluded ? ` · ${esc(head.excluded)}` : '') });
  }
  if (agCost) {
    // Sem nenhum agendamento ativo o card de custo não tem o que mostrar: as
    // cinco linhas e a série de 12 meses ficariam zeradas, num card de ~600px
    // logo acima do estado vazio. O título da seção sai junto.
    const semItens = !data.items || data.items.length === 0;
    const titulo = agCost.previousElementSibling;
    agCost.hidden = semItens;
    if (titulo instanceof HTMLElement && titulo.classList.contains('sec-title')) titulo.hidden = semItens;
    const rows = Model.pillarRows(data);
    agCost.innerHTML = `${_summaryBlock(rows)}<div class="ag-cost">`
      + `${_pillarBlock(rows)}${_frequencyBlock()}${_monthsBlock()}</div>`;
    prepareTooltipTargets(agCost);
  }
  _renderFilter();
  _renderGroups();
}

const _loader = createPageLoader({
  loading: () => agLoading,
  error:   () => agError,
  content: () => agContent,
  errorMessage: json => Model.responseError(json),
});

function _load() {
  return _loader.load('/api/agendamentos', {
    onData: json => {
      _data = json;
      if (_month && !json.months.some(m => m.month === _month)) _month = null;
      if (_pillar && !Model.pillarRows(json).some(p => p.key === _pillar)) _pillar = null;
      _render(json);
      revealContent({ loading: agLoading, error: agError, content: agContent, head: agHead });
    },
    retry: _load,
  });
}

/** @param {HTMLElement} _root */
function initAgendamentos(_root) {
  agLoading = document.getElementById('ag-loading');
  agError   = document.getElementById('ag-error');
  agContent = document.getElementById('ag-content');
  agHead    = document.getElementById('ag-head');
  agCost    = document.getElementById('ag-cost');
  agFilter  = document.getElementById('ag-filter');
  agGroups  = document.getElementById('ag-groups');
  if (agFilter) agFilter.addEventListener('click', _onFilter);
  if (agGroups) { agGroups.addEventListener('click', _onPage); agGroups.addEventListener('click', _onSkip); agGroups.addEventListener('click', _onDivergence); agGroups.addEventListener('click', _onSummaryClick); agGroups.addEventListener('toggle', _onToggle, true); }
  if (agCost) { agCost.addEventListener('click', _onMonth); agCost.addEventListener('click', _onCost); }
  document.getElementById('ag-pillar-clear')?.addEventListener('click', _onPillarClear);
  document.getElementById('ag-month-clear')?.addEventListener('click', _onMonth);
  WIDE.addEventListener('change', _onWidth);
  initTooltip();
  initPullToRefresh(document.getElementById('ag-scroll'), _load);
  return _load();
}

function teardownAgendamentos() {
  _loader.invalidate();
  WIDE.removeEventListener('change', _onWidth);
  if (agFilter) agFilter.removeEventListener('click', _onFilter);
  if (agGroups) { agGroups.removeEventListener('click', _onPage); agGroups.removeEventListener('click', _onSkip); agGroups.removeEventListener('click', _onDivergence); agGroups.removeEventListener('click', _onSummaryClick); agGroups.removeEventListener('toggle', _onToggle, true); }
  if (agCost) { agCost.removeEventListener('click', _onMonth); agCost.removeEventListener('click', _onCost); }
  document.getElementById('ag-pillar-clear')?.removeEventListener('click', _onPillarClear);
  document.getElementById('ag-month-clear')?.removeEventListener('click', _onMonth);
  agLoading = agError = agContent = agHead = agCost = agFilter = agGroups = null;
  _data = null;
  _month = null;
  _pillar = null;
  _completedData = null;
  _completedPage = 0;
  _pages.clear();
  _view.clear();
}

window.Pages['agendamentos'] = {
  init: initAgendamentos,
  teardown: teardownAgendamentos,
  prefetch: function () { return cachedFetch('/api/agendamentos'); },
};
})();
