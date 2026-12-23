/* alertas.js — o sino de alertas da topbar, em todas as páginas. */
/* Depende de app.js (esc, cachedFetch) e de dashboard-model.js. O chrome persiste
   entre as páginas e o router não o remonta: o módulo roda uma vez, iniciado
   pelo shell (app.js). */
(function () {
'use strict';
// @ts-check

const context = /** @type {any} */ (globalThis).Locale;
const DM = /** @type {any} */ (globalThis).DashboardModel.createForLocale(context);
const tr = (/** @type {string} */ key, params = {}) => context.t('dashboard:' + key, params);
const TransacoesModel = /** @type {any} */ (globalThis).TransacoesModel;
const escape = (/** @type {any} */ value) => /** @type {any} */ (globalThis).ActualUI.esc(value);

/** @type {any} */ let _view = null;
/** @type {string|null} */ let _readAt = null;
let _failed = false;
/** HTML do último painel desenhado. */
let _lastHtml = '';
let _started = false;
/** @type {any} */ let _reloadTimer = 0;
/** Quando esta leitura chegou ao app: a troca de página mede a idade por ele. */
let _loadedAt = 0;

/** Histórico paginado do sino. `null` = ainda não pedido nesta carga. */
/** @type {{items: any[], nextCursor: string|null, unread: number, loadedAt: number, loading: boolean, failed: boolean}|null} */
let _history = null;
/** Expansão do histórico nesta abertura: `null` até a contagem global decidir. */
/** @type {boolean|null} */ let _historyOpen = null;
const HISTORY_PAGE = 6;
const HISTORY_MAX_AGE_MS = 60 * 1000;

/** Avisos locais: lote curto e deduplicação por mensagem nesta sessão. */
/** @type {{tone: string, text: string}[]} */
let _localQueue = [];
/** @type {any} */ let _localTimer = 0;
/** @type {Map<string, number>} */
const _localSeen = new Map();
const LOCAL_DEDUPE_MS = 30 * 60 * 1000;
const LOCAL_BATCH_MS = 500;

/** @returns {HTMLElement|null} */
const _el = id => document.getElementById(id);

/** Linha do painel: marcador, texto com detalhe, valor e seta. Mesmos links e
 * tooltips das linhas que o Dashboard mostrava. O detalhe vai sob o texto;
 * o valor, no nível 4 da escala monetária, nunca encolhe.
 * @param {{tone: string, text: string, detail?: string, amount?: number, amountCls?: string, href: string, tooltip: string, action?: string}} row */
function _rowHtml(row) {
  const sub = row.detail || row.action || '';
  const amount = row.amount == null ? ''
    : `<span class="al-amt num prv ${row.amountCls ?? TransacoesModel.signedValueClass(row.amount)}">${escape(fmtSigned(row.amount, { plus: true }))}</span>`;
  // O tooltip só explica; texto cortado entra nele na hora (`_syncCutTip`).
  const tip = escape(row.tooltip);
  return `<a class="al-row al-row--${row.tone}" href="${escape(row.href)}" data-tooltip="${tip}" data-tip="${tip}">
      <span class="al-mk" aria-hidden="true">!</span>
      <span class="al-txt"><span class="al-main">${escape(row.text)}</span>${sub ? `<small class="al-sub">${escape(sub)}</small>` : ''}</span>
      ${amount}<svg class="link-chev" aria-hidden="true"><use href="#chev-icon"/></svg>
    </a>`;
}

/** Antes de o tooltip abrir: título ou detalhe com reticências vai inteiro
 * nele. Mede na hora, porque o corte muda com a largura da janela.
 * @param {Event} e */
function _syncCutTip(e) {
  const row = e.target instanceof Element ? e.target.closest('#alerts-panel .al-row') : null;
  if (!(row instanceof HTMLElement)) return;
  const cut = [...row.querySelectorAll('.al-main, .al-sub')]
    .filter(el => el.scrollWidth > el.clientWidth)
    .map(el => el.textContent);
  row.dataset.tooltip = [...cut, row.dataset.tip].join('\n');
}

/** @param {string} title @param {string} tone @param {any[]} rows */
function _groupHtml(title, tone, rows) {
  if (!rows.length) return '';
  return `<section class="al-grp al-grp--${tone}"><h3 class="al-grp-title">${escape(title)}</h3>${rows.map(_rowHtml).join('')}</section>`;
}

/** Leitura com mais de 5 min deixa de retratar o agora: o painel refaz o pedido. */
const READ_MAX_AGE_MS = 5 * 60 * 1000;

/** Navegar é o momento natural de conferir o sino: depois de 30 s a visão do
 *  chrome já pode ter ficado para trás de uma gravação feita em outra aba. */
const ROUTE_MAX_AGE_MS = 30 * 1000;

/** @param {Date} a @param {Date} b @returns {boolean} */
const _sameLocalDay = (a, b) => a.getFullYear() === b.getFullYear()
  && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** @returns {boolean} */
function _isStale() {
  const when = _readAt ? new Date(_readAt) : null;
  if (!when || Number.isNaN(when.getTime())) return true;
  if (Date.now() - when.getTime() > READ_MAX_AGE_MS) return true;
  return !_sameLocalDay(when, new Date());
}

/** "hoje, HH:MM" só quando a leitura é de hoje no fuso local; senão, a data.
 * @returns {string} */
function _readAtText() {
  const when = _readAt ? new Date(_readAt) : null;
  if (!when || Number.isNaN(when.getTime())) return '';
  const time = when.toLocaleTimeString(context.formatLocale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (!_sameLocalDay(when, new Date())) {
    const local = when.getFullYear() + '-' + String(when.getMonth() + 1).padStart(2, '0')
      + '-' + String(when.getDate()).padStart(2, '0');
    return tr('alerts.readAtDate', { date: fmtDayMonth(local), time });
  }
  return tr('alerts.readAt', { time });
}

/** @param {number} n @param {string} kind @param {string} tone */
function _sevHtml(n, kind, tone) {
  return n > 0 ? `<span class="al-sev al-sev--${tone}" aria-label="${escape(tr('alerts.' + kind, { count: n }))}">${n}</span>` : '';
}

/** Data/hora curta de um evento do histórico, no fuso local. @param {string} iso */
function _historyWhen(iso) {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '';
  const time = when.toLocaleTimeString(context.formatLocale, {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  if (_sameLocalDay(when, new Date())) return tr('alerts.history.whenToday', { time });
  const local = when.getFullYear() + '-' + String(when.getMonth() + 1).padStart(2, '0')
    + '-' + String(when.getDate()).padStart(2, '0');
  return tr('alerts.history.whenDate', { date: fmtDayMonth(local), time });
}

/** @param {any} item */
function _historyMeta(item) {
  const parts = [_historyWhen(item.createdAt)];
  const channels = (item.channels ?? []).map((/** @type {string} */ channel) =>
    tr('alerts.history.channel.' + channel));
  if (channels.length) parts.push(channels.join(' · '));
  if (item.resolvedAt) parts.push(tr('alerts.history.resolved'));
  return parts.filter(Boolean).join(' · ');
}

/** @param {any} item */
function _historyRowHtml(item) {
  const read = !!item.readAt;
  const title = item.href
    ? `<a class="al-hist-title" href="${escape(item.href)}" data-tooltip="${escape((item.title || '') + (item.detail ? '\n\n' + item.detail : ''))}">${escape(item.title || '')}</a>`
    : `<span class="al-hist-title" data-tooltip="${escape((item.title || '') + (item.detail ? '\n\n' + item.detail : ''))}">${escape(item.title || '')}</span>`;
  const action = read
    ? `<span class="al-hist-check" role="img" aria-label="${escape(tr('alerts.history.read'))}">✓</span>`
    : `<button type="button" class="al-hist-read" data-notif-read="${escape(item.id)}" aria-label="${escape(tr('alerts.history.markRead'))}">✓</button>`;
  return `<li class="al-hist-row${read ? ' is-read' : ''}${item.resolvedAt ? ' is-resolved' : ''}">
      <span class="al-hist-dot" aria-hidden="true"></span>
      <span class="al-hist-txt">${title}<small class="al-hist-meta">${escape(_historyMeta(item))}</small></span>
      ${action}
    </li>`;
}

/** @returns {string} */
function _historyHtml() {
  const h = _history;
  const unread = h?.unread ?? 0;
  // Recolhido por padrão quando todas as mensagens estão lidas: a contagem
  // global decide na primeira carga desta abertura e a escolha manual vale até
  // fechar o painel.
  const open = _historyOpen === true;
  const header = `<header class="al-hist-hd">`
    + `<button type="button" class="al-hist-toggle" data-notif-hist aria-expanded="${open}" aria-controls="alerts-history-body">`
    + `<span class="al-hist-title-h">${escape(tr('alerts.history.title'))}</span>`
    + (unread > 0 ? `<span class="al-hist-unread">${escape(tr('alerts.history.unread', { count: unread }))}</span>` : '')
    + `<svg class="link-chev al-hist-chev" aria-hidden="true"><use href="#chev-icon"/></svg>`
    + `</button>`
    + `<button type="button" class="al-hist-all" data-notif-read-all${unread > 0 ? '' : ' disabled'}>`
    + `${escape(tr('alerts.history.markAll'))}</button></header>`;
  let body = '';
  if (!h) body = `<p class="al-hist-empty">${escape(tr('alerts.history.loading'))}</p>`;
  else if (!h.items.length) {
    body = `<p class="al-hist-empty">${escape(tr(h.failed ? 'alerts.history.loadFailed' : 'alerts.history.empty'))}</p>`;
  } else {
    body = `<ul class="al-hist-list">${h.items.map(_historyRowHtml).join('')}</ul>`;
    if (h.nextCursor) {
      body += `<button type="button" class="al-hist-more" data-notif-more${h.loading ? ' disabled' : ''}>`
        + `${escape(tr('alerts.history.more'))}</button>`;
    }
    if (h.failed) body += `<p class="al-unchecked">${escape(tr('alerts.history.loadFailed'))}</p>`;
  }
  return `<section class="al-hist" aria-label="${escape(tr('alerts.history.title'))}">${header}`
    + `<div id="alerts-history-body" class="al-hist-body"${open ? '' : ' hidden'}>${body}</div></section>`;
}

/** @returns {string} */
function _panelHtml() {
  const v = _view;
  const time = _readAtText();
  const head = `<header class="al-hd"><h2 class="al-title">${escape(tr('alerts.title'))}</h2>`
    + (v ? _sevHtml(v.critical, 'critical', 'bad') + _sevHtml(v.warnings, 'warning', 'warn') : '')
    + (time ? `<span class="al-time">${escape(time)}</span>` : '') + '</header>';
  if (!v) return head + `<div class="al-body"><p class="al-empty">${escape(tr(_failed ? 'alerts.loadFailed' : 'alerts.loading'))}</p>${_historyHtml()}</div>`;
  const bad = v.items.filter((/** @type {any} */ i) => i.tone === 'bad');
  const warn = v.items.filter((/** @type {any} */ i) => i.tone !== 'bad');
  const unchecked = v.unchecked ? `<p class="al-unchecked pend-unchecked">${escape(v.unchecked)}</p>` : '';
  const empty = v.total === 0 ? `<p class="al-empty">${escape(tr('alerts.empty'))}</p>` : '';
  return head + `<div class="al-body">${empty}${_groupHtml(tr('alerts.groupCritical'), 'bad', bad)}`
    + `${_groupHtml(tr('alerts.groupWarning'), 'warn', warn)}${unchecked}${_historyHtml()}</div>`;
}

/** Badge e rótulo do sino: a contagem total no badge e no `aria-label`. */
function _renderBell() {
  const btn = _el('btn-alerts');
  const badge = _el('alerts-badge');
  if (!btn || !badge) return;
  const b = _view?.badge;
  badge.hidden = !b;
  badge.textContent = b ? b.label : '';
  badge.classList.toggle('alerts-badge--bad', b?.tone === 'bad');
  badge.classList.toggle('alerts-badge--warn', b?.tone === 'warn');
  btn.dataset.alertCount = String(_view?.total ?? 0);
  btn.setAttribute('aria-label', _view?.total
    ? tr('alerts.bellCount', { count: _view.total })
    : context.t('navigation:alerts.bell'));
}

function _render() {
  _renderBell();
  const panel = _el('alerts-panel');
  if (!panel) return;
  // Revalidação com o mesmo conteúdo não troca o DOM: o foco, a seleção e o que
  // o leitor de tela está lendo ficam onde estavam.
  const html = _panelHtml();
  if (html === _lastHtml && panel.firstElementChild) return;
  _lastHtml = html;
  // O histórico troca de conteúdo ao marcar como lida e ao paginar. Se o foco
  // estava num dos botões, ele volta ao equivalente depois da troca; sem isso o
  // teclado perderia a posição a cada clique.
  const active = panel.contains(document.activeElement) ? document.activeElement : null;
  const focus = active instanceof HTMLElement
    ? (active.dataset.notifHist !== undefined ? '[data-notif-hist]'
      : active.dataset.notifRead ? `[data-notif-read="${active.dataset.notifRead}"]`
      : active.dataset.notifReadAll !== undefined ? '[data-notif-read-all]'
        : active.dataset.notifMore !== undefined ? '[data-notif-more]' : null)
    : null;
  const scroll = panel.querySelector('.al-body')?.scrollTop ?? 0;
  panel.innerHTML = html;
  const body = panel.querySelector('.al-body');
  if (body) body.scrollTop = scroll;
  if (focus) {
    const target = panel.querySelector(focus);
    if (target instanceof HTMLElement) target.focus();
    else panel.focus({ preventScroll: true });
  }
  if (typeof prepareTooltipTargets === 'function') prepareTooltipTargets(panel);
}

/** Sem resposta válida: mantém a última leitura; sem nenhuma, mostra a falha. */
function _fail() {
  if (_view) return;
  _failed = true;
  _render();
}

/** @param {any} json */
function _apply(json) {
  // `cachedFetch` resolve com `{ ok: false }` no erro de dados em vez de lançar:
  // sem tratar isso, o painel ficaria no "carregando" para sempre.
  if (!json || json.ok !== true) { _fail(); return; }
  _failed = false;
  _readAt = json.generatedAt ?? null;
  _loadedAt = Date.now();
  _view = DM.alertasView(json, { consentLabels: /** @type {any} */ (globalThis).ConfiguracaoModel?.CONSENT_STATE_LABEL });
  _render();
  // O ícone do app mostra as linhas CRÍTICAS do sino: normalmente zero e sempre
  // acionável. Avisos ficam só no sino. O push com o app fechado manda o mesmo número.
  setAppBadgeCount(_view.critical);
}

/** O histórico envelhece como o retrato ativo: abrir depois de um minuto pede
 * a página de novo, sem depender de outra aba. */
function _historyIsStale() {
  return !_history || Date.now() - _history.loadedAt > HISTORY_MAX_AGE_MS;
}

/**
 * Página mais recente (ou a seguinte) do histórico. Sem `append`, substitui a
 * lista; com `append`, preserva as linhas já visíveis e usa o cursor.
 * @param {{append?: boolean}} [opts]
 */
async function loadHistory(opts = {}) {
  if (_history?.loading) return;
  const append = opts.append === true;
  const cursor = append ? _history?.nextCursor : null;
  if (append && !cursor) return;
  if (!_history) {
    _history = { items: [], nextCursor: null, unread: 0, loadedAt: 0, loading: true, failed: false };
  } else {
    _history.loading = true;
  }
  _render();
  try {
    const query = `?limit=${HISTORY_PAGE}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
    const response = await apiFetch('/api/notificacoes' + query, { cache: 'no-store' });
    if (!response) return;
    const json = await response.json();
    if (!json || json.ok !== true || !Array.isArray(json.items)) throw new Error('histórico indisponível');
    const known = new Set((_history?.items ?? []).map((/** @type {any} */ item) => item.id));
    const fresh = append ? json.items.filter((/** @type {any} */ item) => !known.has(item.id)) : json.items;
    _history = {
      items: append ? [...(_history?.items ?? []), ...fresh] : fresh,
      nextCursor: typeof json.nextCursor === 'string' ? json.nextCursor : null,
      unread: Number.isSafeInteger(json.unread) && json.unread >= 0 ? json.unread : 0,
      loadedAt: Date.now(),
      loading: false,
      failed: false,
    };
  } catch {
    _history = _history
      ? { ..._history, loading: false, failed: true }
      : { items: [], nextCursor: null, unread: 0, loadedAt: 0, loading: false, failed: true };
  }
  // A primeira carga desta abertura usa a contagem global para decidir a
  // expansão; depois disso, a escolha manual (ou a decidida) prevalece.
  if (_historyOpen === null) _historyOpen = _history.failed ? true : _history.unread > 0;
  _render();
}

/** Marca uma linha como lida. O otimismo é local; a falha devolve o estado e
 * avisa sem bloquear o painel. @param {string} id */
async function _markRead(id) {
  const item = _history?.items.find((/** @type {any} */ row) => row.id === id);
  if (!item || item.readAt) return;
  const before = item.readAt;
  item.readAt = new Date().toISOString();
  if (_history) _history.unread = Math.max(0, _history.unread - 1);
  _render();
  try {
    const response = await apiFetch('/api/notificacoes/ler', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id] }),
    });
    if (!response) return;
    const json = await response.json();
    if (!json || json.ok !== true) throw new Error('leitura não gravada');
    if (_history && Number.isSafeInteger(json.unread)) _history.unread = json.unread;
  } catch {
    item.readAt = before;
    if (_history) _history.unread += 1;
    showToast(tr('alerts.history.markFailed'), 'error');
  }
  _render();
}

/** Marca todas as linhas visíveis/armazenadas como lidas. */
async function _markAllRead() {
  if (!_history || _history.unread === 0) return;
  const before = _history.items.map((/** @type {any} */ item) => item.readAt);
  const beforeUnread = _history.unread;
  const now = new Date().toISOString();
  for (const item of _history.items) if (!item.readAt) item.readAt = now;
  _history.unread = 0;
  _render();
  try {
    const response = await apiFetch('/api/notificacoes/ler', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true }),
    });
    if (!response) return;
    const json = await response.json();
    if (!json || json.ok !== true) throw new Error('leitura não gravada');
    if (_history && Number.isSafeInteger(json.unread)) _history.unread = json.unread;
    // A leitura em lote concluída não deixa nada a conferir: recolhe o histórico
    // sem fechar a central, que ainda pode reabri-lo pelo cabeçalho.
    _historyOpen = false;
  } catch {
    _history.items.forEach((/** @type {any} */ item, /** @type {number} */ index) => { item.readAt = before[index]; });
    _history.unread = beforeUnread;
    showToast(tr('alerts.history.markAllFailed'), 'error');
  }
  _render();
}

/** (Re)carrega os alertas de HOJE. Cache primeiro, revalidando em seguida. */
async function load() {
  try {
    const result = await cachedFetch('/api/alertas', { onUpdate: _apply });
    if (result && result.data) _apply(result.data);
  } catch {
    _fail();
  }
}

/** Rajada de invalidações (edição, sync, pular ocorrência) recarrega uma vez só. */
const RELOAD_DEBOUNCE_MS = 500;
function _scheduleLoad() {
  clearTimeout(_reloadTimer);
  _reloadTimer = setTimeout(load, RELOAD_DEBOUNCE_MS);
}

/** Recarrega se a visão tem mais de `maxAgeMs`. O router chama a cada troca de
 *  página: o sino persiste no chrome e não é remontado.
 * @param {number} [maxAgeMs] */
function refreshIfStale(maxAgeMs = ROUTE_MAX_AGE_MS) {
  if (!_view || Date.now() - _loadedAt > maxAgeMs) _scheduleLoad();
}

/** @returns {boolean} */
const isOpen = () => !!_el('alerts-anchor')?.classList.contains('is-open');

/** @param {boolean} [restoreFocus] */
function close(restoreFocus) {
  const anchor = _el('alerts-anchor');
  const btn = _el('btn-alerts');
  if (!anchor || !btn) return;
  const was = isOpen();
  anchor.classList.remove('is-open');
  btn.setAttribute('aria-expanded', 'false');
  if (was && restoreFocus) btn.focus();
}

function open() {
  const anchor = _el('alerts-anchor');
  const btn = _el('btn-alerts');
  const panel = _el('alerts-panel');
  if (!anchor || !btn || !panel) return;
  anchor.classList.add('is-open');
  btn.setAttribute('aria-expanded', 'true');
  panel.focus({ preventScroll: true });
  // Cada abertura recalcula a expansão inicial do histórico pela contagem
  // global; a escolha manual vale só enquanto o painel está aberto.
  _historyOpen = _history && !_historyIsStale() ? _history.unread > 0 : null;
  _render();
  // Falhou sem nenhuma leitura: abrir é o pedido explícito de tentar de novo.
  // Leitura de outro dia ou com mais de 5 min também não retrata o agora.
  if ((_failed && !_view) || (_view && _isStale())) load();
  // O histórico é carregado sob demanda: abrir com uma lista velha pede a
  // primeira página de novo.
  if (_historyIsStale() && !_history?.loading) loadHistory();
}

/** @param {Event} e */
function _onDocumentClick(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  if (target.closest('#btn-alerts')) { if (isOpen()) close(true); else open(); return; }
  if (target.closest('#alerts-scrim')) { close(true); return; }
  if (target.closest('[data-notif-hist]')) { _historyOpen = _historyOpen !== true; _render(); return; }
  const read = target.closest('[data-notif-read]');
  if (read instanceof HTMLElement && read.dataset.notifRead) { _markRead(read.dataset.notifRead); return; }
  if (target.closest('[data-notif-read-all]')) { _markAllRead(); return; }
  if (target.closest('[data-notif-more]')) { loadHistory({ append: true }); return; }
  // Seguir um link do painel leva a outra página: o painel fecha sem roubar o foco.
  if (target.closest('#alerts-panel a')) close(false);
}

/** Normaliza o tom do toast para o vocabulário do histórico. */
function _localTone(/** @type {string} */ tone) {
  if (tone === 'error') return 'error';
  if (tone === 'ok' || tone === 'success') return 'ok';
  if (tone === 'warn' || tone === 'warning') return 'warn';
  return 'info';
}

/** Envia o lote de avisos. Falha é silenciosa: o histórico é acessório e não
 * pode repetir o aviso nem atrapalhar a ação que o gerou. */
function _flushLocal() {
  const events = _localQueue.splice(0, 20);
  if (!events.length) return;
  try {
    fetch('/api/notificacoes/ui', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }), keepalive: true,
    }).catch(() => {});
  } catch { /* sem rede: o aviso na tela já cumpriu o papel */ }
  if (_localQueue.length) _localTimer = setTimeout(_flushLocal, 200);
}

/**
 * Captura um aviso rotineiro exibido ao usuário (confirmação, erro ao salvar
 * ou carregar, importação e diagnóstico). O feedback na tela continua
 * imediato; o envio é em lote e a mesma mensagem não volta a cada renderização.
 * @param {{tone?: string, text?: unknown}} entry
 */
function captureLocal(entry) {
  try {
    const text = String(entry?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!text) return;
    const tone = _localTone(String(entry?.tone ?? 'info'));
    const key = tone + '|' + text;
    const now = Date.now();
    const last = _localSeen.get(key);
    if (last && now - last < LOCAL_DEDUPE_MS) return;
    _localSeen.set(key, now);
    if (_localSeen.size > 100) {
      for (const [seenKey, at] of _localSeen) if (now - at >= LOCAL_DEDUPE_MS) _localSeen.delete(seenKey);
    }
    _localQueue.push({ tone, text });
    clearTimeout(_localTimer);
    _localTimer = setTimeout(_flushLocal, LOCAL_BATCH_MS);
  } catch { /* nunca interrompe o toast */ }
}

/** Inicia o sino: uma vez por carga do shell. */
function init() {
  if (_started || !_el('btn-alerts')) return;
  _started = true;
  document.addEventListener('click', _onDocumentClick);
  // Captura: roda antes de o tooltip global ler `data-tooltip`.
  for (const type of ['pointerover', 'focusin', 'touchstart']) {
    document.addEventListener(type, _syncCutTip, { capture: true, passive: true });
  }
  // Captura: roda antes do fechamento genérico dos popovers (app.js), que tiraria
  // o `is-open` e deixaria o foco sem destino.
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) close(true); }, true);
  // Sincronizar, pular uma ocorrência e qualquer edição que invalide o cache
  // mudam o que há a avisar.
  window.addEventListener('app:sync-complete', _scheduleLoad);
  window.addEventListener('app:alerts-refresh', _scheduleLoad);
  _render();
  load();
}

/** @type {any} */ (globalThis).NotificationHistory = { captureLocal };
/** @type {any} */ (globalThis).Alertas = {
  init, load, open, close, isOpen, refreshIfStale,
  loadHistory, markRead: _markRead, markAllRead: _markAllRead,
};
})();
