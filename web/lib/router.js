'use strict';
// @ts-check
/* global window, document, history, location, fetch, requestAnimationFrame, CustomEvent,
          cachedFetch, prunePageCache, serverReachable, fitMoney, refreshVisiblePage, navigator */

/**
 * window.Pages registry — each page script registers itself here. `init` may
 * return a promise that resolves once the page's first data render is done
 * (from cache or network) — the router uses it to keep the view transition's
 * "new" snapshot from being the loading skeleton.
 * `canLeave` é opcional: devolve false (ou uma promessa de false) para segurar a navegação (alterações não salvas).
 * @type {Record<string, { init: (root: HTMLElement) => (void|Promise<*>), teardown: () => void, canLeave?: () => boolean|Promise<boolean>, refresh?: () => Promise<any>, prefetch?: () => Promise<any> }>}
 */
window.Pages = window.Pages || {};

/** @type {{ key: string, teardown: () => void, href?: string } | null} */
let _current = null;

/** Página em que o documento foi carregado: é dela a CSP em vigor. */
let _documentKey = '';

/** Posição da entrada atual no histórico (`history.state.idx`): permite desfazer uma travessia recusada. */
let _pos = 0;
/** Há um `history.go` de reversão em curso: o `popstate` dele não é navegação. */
let _reverting = false;
/** Contador de navegações: só a mais recente pode trocar a página e o endereço. */
let _navSeq = 0;
/** Contador de pedidos de saída: com a confirmação aberta, só o mais recente decide. */
let _leaveSeq = 0;
/** Entrada do histórico onde o navegador está após Voltar/Avançar ainda não decididos. */
let _traversalIdx = null;
/** Há uma navegação do usuário buscando a página nova. */
let _navLoading = false;

/** Endereço atual (caminho + query + hash), para restaurar quando a saída é recusada. */
function _here() {
  return location.pathname + location.search + location.hash;
}

/**
 * Max time (ms) a SPA navigation waits for the new page's first render
 * before letting the view transition complete anyway. Warm-cache loads
 * resolve well within this and the transition captures real content instead
 * of the skeleton; slow/cold loads just proceed with the skeleton, as before.
 */
const PAGE_READY_TIMEOUT_MS = 200;

/** @param {number} ms @returns {Promise<void>} */
function _delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Reexecuta fitMoney (compactação mil/mi/bi) depois que o container terminou
 * de assentar — layout + view transition (se houver). fitMoney síncrono
 * dentro de mountHero/renderGlassRowEl, disparado durante o swap do router,
 * mede overflow antes do commit de layout e sempre reporta "cabe" (falso
 * negativo) — daí o requestAnimationFrame, que só roda após o próximo paint.
 * @param {HTMLElement} container
 */
function _refitMoney(container) {
  if (typeof fitMoney !== 'function') return;
  requestAnimationFrame(() => fitMoney(container));
}

/**
 * Initialise the router. Call once after DOM ready (from app.js).
 */
function initRouter() {
  document.addEventListener('click', _onClick);
  window.addEventListener('popstate', _onPopstate);
  const key = _keyFromPath(location.pathname);
  _documentKey = key;
  _pos = typeof history.state?.idx === 'number' ? history.state.idx : 0;
  history.replaceState({ ...history.state, key, idx: _pos }, '');
  _current = { key, teardown: () => {}, href: _here() };
  // Call init for the current page if it's in the registry
  const container = document.getElementById('page-content');
  if (container && window.Pages[key]) {
    const ready = window.Pages[key].init(container);
    _current = { key, teardown: window.Pages[key].teardown ?? (() => {}), href: _here() };
    Promise.resolve(ready).then(() => _refitMoney(container));
  }
  setTimeout(warmCache, WARM_DELAY_MS);
  document.addEventListener('visibilitychange', _onVisibility);
  window.addEventListener('app:server', function (e) {
    if (/** @type {CustomEvent} */ (e).detail.state === 'online') warmCache({ force: true });
  });
}

/**
 * O aquecimento sai depois dos pedidos da tela visível: são ~37 pedidos de uma
 * vez, e o servidor responde um por vez.
 */
const WARM_DELAY_MS = 1000;
/** Escondido por menos que isto (troca rápida de app), a tela não refaz pedidos. */
const RESUME_REFRESH_MIN_HIDDEN_MS = 60 * 1000;
/** Quando o app ficou escondido; 0 enquanto visível. */
let _hiddenAt = 0;

/**
 * O PWA volta da suspensão sem recarregar. A tela visível se atualiza (antes,
 * seguia com o dado de quando foi desenhada) e o cache das outras páginas
 * aquece — sem isso ele envelhecia desde a última abertura a frio, e é ele que
 * aparece quando o servidor some.
 */
function _onVisibility() {
  if (document.visibilityState !== 'visible') {
    _hiddenAt = Date.now();
    return;
  }
  if (_hiddenAt && Date.now() - _hiddenAt >= RESUME_REFRESH_MIN_HIDDEN_MS) {
    refreshVisiblePage();
    // O sino persiste entre as páginas: sem isto, a volta mantém o retrato de ontem.
    window.dispatchEvent(new CustomEvent('app:alerts-refresh'));
  }
  _hiddenAt = 0;
  setTimeout(warmCache, WARM_DELAY_MS);
}

const WARM_MIN_INTERVAL_MS = 15 * 60 * 1000;
let _warmedAt = 0;
/** @type {Promise<unknown>|null} */
let _warming = null;

/**
 * Aquece o IndexedDB com a estrutura e os dados de todas as páginas, para a
 * navegação sem servidor funcionar até em página nunca visitada nesta sessão.
 * Uma rodada por vez, no máximo a cada 15 min — salvo `force` (o servidor
 * voltou) — e nunca com o servidor fora de alcance.
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<unknown>}
 */
function warmCache(opts) {
  // O assistente standalone não tem as outras telas: o aquecimento é do app principal.
  if (document.body?.classList.contains('bare-body')) return Promise.resolve();
  if (_warming || !serverReachable()) return _warming || Promise.resolve();
  if (!(opts && opts.force) && Date.now() - _warmedAt < WARM_MIN_INTERVAL_MS) return Promise.resolve();
  _warmedAt = Date.now();
  prunePageCache(Object.keys(window.Pages));
  const tarefas = Object.keys(window.Pages).flatMap(function (k) {
    const page = window.Pages[k];
    return [cachedFetch(`/api/page/${k}`, { usable: _usablePage }), page.prefetch ? page.prefetch() : null];
  });
  _warming = Promise.allSettled(tarefas).finally(function () { _warming = null; });
  return _warming;
}

/**
 * Extract page key from a pathname like '/dashboard' → 'dashboard'.
 * @param {string} pathname
 * @returns {string}
 */
function _keyFromPath(pathname) {
  return pathname.replace(/^\//, '').split('/')[0] || 'dashboard';
}

/**
 * Resolve a URL canônica usada pelos links da navegação principal.
 * @param {string} navKey
 * @returns {string}
 */
function _navHref(navKey) {
  return navKey === 'dashboard' ? '/' : '/' + navKey;
}

/**
 * @param {MouseEvent} e
 */
function _onClick(e) {
  // only plain left-clicks, no modifier keys, no non-anchor targets
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const a = /** @type {HTMLElement} */ (e.target).closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (!href || !href.startsWith('/') || href.startsWith('//')) return;
  // only intercept same-origin links
  try { if (new URL(href, location.origin).origin !== location.origin) return; } catch { return; }
  const key = _keyFromPath(new URL(href, location.origin).pathname);
  // only intercept if target page is registered
  if (!window.Pages[key]) return;
  e.preventDefault();
  _navigate(key, href, true);
}

/**
 * @param {PopStateEvent} e
 */
function _onPopstate(e) {
  if (_reverting) { _reverting = false; return; }
  const key = e.state?.key || _keyFromPath(location.pathname);
  if (window.Pages[key]) _navigate(key, _here(), false, e.state?.idx);
}

/**
 * A página atual pode segurar a saída (alterações não salvas). Vale para toda
 * navegação do usuário, inclusive o clique no link da própria página (que a
 * remonta); só refreshCurrentPage não passa pelo gancho. Em popstate o
 * navegador já andou no histórico: a travessia recusada é desfeita com
 * history.go (sem empilhar entrada nem apagar as à frente). Sem posição
 * conhecida, devolve o endereço anterior por pushState. Com a confirmação
 * aberta o usuário pode navegar de novo: só o pedido mais recente decide (navega
 * ou restaura o histórico a partir de onde o navegador parou); os superados
 * terminam como recusados, sem tocar no histórico.
 * @param {boolean} push
 * @param {number} [idx] posição da entrada de destino (popstate)
 * @returns {Promise<boolean>} true se a saída foi recusada ou o pedido foi superado
 */
async function _leaveRefused(push, idx) {
  if (!_current) return false;
  const mine = ++_leaveSeq;
  if (!push && typeof idx === 'number') _traversalIdx = idx;
  const refused = (await window.Pages[_current.key]?.canLeave?.()) === false;
  if (mine !== _leaveSeq) return true;
  const browserIdx = _traversalIdx;
  _traversalIdx = null;
  if (!refused) return false;
  if (!push || browserIdx !== null) _restoreCurrentLocation(browserIdx);
  return true;
}

/** @param {number|null|undefined} idx */
function _restoreCurrentLocation(idx) {
  const delta = typeof idx === 'number' ? idx - _pos : 0;
  if (delta) {
    _reverting = true;
    history.go(-delta);
  } else if (_current?.href && _here() !== _current.href) {
    history.pushState({ key: _current.key, idx: _pos }, '', _current.href);
  }
  return delta;
}

/**
 * A CSP que libera o widget Pluggy Connect vem só no documento de /configuracao:
 * num documento aberto em outra página, o swap SPA manteria a política antiga e
 * o SDK seria bloqueado. Sem servidor e sem service worker, o swap usa o cache local.
 * @param {string} key destino
 */
function _needsDocumentLoad(key) {
  return key === 'configuracao' && _documentKey !== key
    && (serverReachable() || Boolean(navigator.serviceWorker?.controller));
}

/** O sino vive no chrome e não é remontado: numa troca de página, relê se a
 *  visão já tem mais de 30 s (web/alertas.js). Recarregar a mesma página
 *  (refreshCurrentPage) não conta como troca.
 * @param {string|null} anterior @param {string} key */
function _refreshAlertsOnNavigate(anterior, key) {
  if (key !== anterior) /** @type {any} */ (globalThis).Alertas?.refreshIfStale?.();
}

/**
 * Busca a página (cache ou rede) para a navegação `seq`.
 * @param {string} key
 * @param {string} href
 * @param {number} seq número da navegação; resultado de uma superada é descartado
 * @returns {Promise<any|null>} o JSON da página, ou null quando a navegação termina aqui
 */
async function _loadPage(key, href, seq) {
  let json;
  try {
    // cachedFetch stores responses in IndexedDB so navigation works offline
    // (SW passes /api/ through without caching, so bare fetch always fails offline)
    const result = await cachedFetch(`/api/page/${key}`, { usable: _usablePage });
    if (seq !== _navSeq) return;
    json = result.data;
    // null é sessão vencida: cachedFetch já mandou para o login.
    if (json === null) return;
    if (!json.ok) { location.href = href; return; }
    if (typeof Locale !== 'undefined') json = { ...json, html: Locale.pageHtml(json) };
  } catch {
    if (seq !== _navSeq) return;
    if (!serverReachable()) throw new Error('OFFLINE_NO_CACHE');
    // O servidor responde, mas esta busca falhou — carga completa pelo cache do SW
    location.href = href;
    return;
  }
  return json;
}

/** @type {(() => void)|null} */
let _retryOffline = null;

/** @param {(() => void)|null} retry @param {string} [key] */
function _showOfflineNavigation(retry, key) {
  _retryOffline = retry;
  let notice = document.getElementById('page-offline-retry');
  if (!notice && retry) {
    const container = document.getElementById('page-content');
    if (!container?.parentElement) return;
    notice = document.createElement('div');
    notice.id = 'page-offline-retry';
    notice.className = 'alert alert--warn';
    const message = document.createElement('span');
    message.setAttribute('role', 'status');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = Locale.t('common:actions.retry');
    button.addEventListener('click', () => _retryOffline?.());
    notice.appendChild(message);
    notice.appendChild(button);
    container.parentElement.insertBefore(notice, container);
  }
  if (!notice) return;
  notice.hidden = !retry;
  const message = notice.querySelector('span');
  if (message && key) {
    message.textContent = Locale.t('common:offline.navigation', { page: Locale.t('navigation:pages.' + key) });
  }
}

/** @param {HTMLElement} container */
function _focusPage(container) {
  const target = container.querySelector('h1') || container;
  target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  if (document.activeElement !== target) {
    container.setAttribute('tabindex', '-1');
    container.focus({ preventScroll: true });
  }
}

/** @param {string} key @param {string} href @param {boolean} push @param {number} [idx] */
function _retryOfflineNavigation(key, href, push, idx) {
  const delta = _restoreCurrentLocation(push ? history.state?.idx : idx);
  _showOfflineNavigation(() => {
    if (!push && delta) history.go(delta);
    else void _navigate(key, href, true);
  }, key);
}

/**
 * Perform a SPA navigation.
 * @param {string} key
 * @param {string} href
 * @param {boolean} push  — true = pushState, false = popstate (don't push again)
 * @param {number} [idx] posição da entrada no histórico (só popstate)
 * @param {boolean} [refresh] recarga da página atual: sem canLeave, e cede a uma navegação em curso
 */
async function _navigate(key, href, push, idx, refresh = false) {
  if (refresh ? _navLoading : await _leaveRefused(push, idx)) return;
  // Um service worker novo assumiu (nova versão do servidor) e o reload foi
  // adiado porque a aba estava visível — ver registerSW em web/app.js. Fazer a
  // navegação como carga completa em vez de swap SPA, para não seguir servindo
  // HTML de uma versão com JS/CSS de outra.
  if (window.__swUpdatePending || _needsDocumentLoad(key)) return _loadDocument(href, push);
  const seq = ++_navSeq;
  _navLoading = !refresh;
  let json;
  try {
    json = await _loadPage(key, href, seq);
  } catch {
    if (seq === _navSeq && !refresh) _retryOfflineNavigation(key, href, push, idx);
  } finally {
    if (!json && seq === _navSeq) _navLoading = false;
  }
  if (!json) return;
  // O servidor já é de outra versão que o JS desta aba: o documento novo traz os dois juntos.
  if (_isOtherBuild(json) && serverReachable()) return _loadDocument(href, push);

  // Encapsulate all DOM mutations for the View Transitions API. Async: when
  // run through startViewTransition, the "new" snapshot isn't captured until
  // this promise resolves, so awaiting the page's first render here (bounded
  // by PAGE_READY_TIMEOUT_MS) keeps the transition from snapshotting the
  // loading skeleton and then visibly jumping once data arrives.
  async function doSwap() {
    try {
      await _swap();
    } finally {
      if (seq === _navSeq) _navLoading = false;
    }
  }

  async function _swap() {
    if (seq !== _navSeq) return;
    const anterior = _current?.key ?? null;
    const previousFocus = document.activeElement;
    _current?.teardown?.();

    const container = document.getElementById('page-content');
    if (!container) { location.href = href; return; }
    container.innerHTML = json.html;

    _updateShell(json.meta);
    if (!refresh) _showOfflineNavigation(null);

    if (push) history.pushState({ key, idx: ++_pos }, '', href);
    else if (typeof idx === 'number') _pos = idx;

    const initFn = window.Pages[key]?.init;
    const ready = initFn ? initFn(container) : null;

    _current = {
      key,
      teardown: window.Pages[key]?.teardown ?? (() => {}),
      href: _here(),
    };

    _refreshAlertsOnNavigate(anterior, key);

    if (ready && typeof (/** @type {any} */ (ready)).then === 'function') {
      await Promise.race([ready, _delay(PAGE_READY_TIMEOUT_MS)]);
    }

    if (seq !== _navSeq) return;
    if (push && (document.activeElement === previousFocus || document.activeElement === document.body)) _focusPage(container);

    _refitMoney(container);

    const scroller = container.querySelector('.db-scroll');
    if (scroller) scroller.scrollTop = 0;

    if (location.hash) {
      var target = container.querySelector(location.hash);
      if (target && scroller) {
        var tRect = target.getBoundingClientRect();
        var sRect = scroller.getBoundingClientRect();
        scroller.scrollTop += tRect.top - sRect.top - scroller.clientTop;
      }
    }
  }

  const startVT = /** @type {any} */ (document).startViewTransition;
  if (typeof startVT === 'function') {
    // startViewTransition captures a screenshot of the old state,
    // runs doSwap(), then animates old → new. Uma navegação que chega antes de
    // a anterior terminar substitui a transição: as promises da antiga rejeitam
    // com AbortError e, sem handler, o WebKit reporta `pageerror`. O abort é
    // esperado (o usuário pode trocar de mês rápido), não uma falha da página.
    const transition = startVT.call(document, doSwap);
    if (transition) {
      if (transition.ready) transition.ready.catch(() => {});
      if (transition.finished) transition.finished.catch(() => {});
    }
  } else {
    doSwap();
  }
}

/** Carga completa de `href`, no lugar da troca SPA. @param {string} href @param {boolean} push */
function _loadDocument(href, push) {
  if (push) location.assign(href); else location.reload();
}

/** O parcial é de outra versão que o shell (`window.ActualShellBuild`, web/boot.js).
 * @param {{ build?: string }} data */
function _isOtherBuild(data) {
  const shell = /** @type {any} */ (window).ActualShellBuild;
  return Boolean(shell) && data.build !== shell;
}

/** Com o servidor ao alcance, o guardado não passa por outra versão nem outro idioma. */
function _usablePage(data) {
  if (_isOtherBuild(data)) return false;
  return typeof Locale === 'undefined' || typeof data.template === 'string' || (data.locale || 'pt-BR') === Locale.locale;
}

/**
 * Update document title, active nav items, and topbar state.
 * @param {{ title: string, pageTitle: string|null, syncTag: boolean, navKey: string }} meta
 */
function _updateShell(meta) {
  // document title
  const localizedTitle = typeof Locale !== 'undefined' ? Locale.t('navigation:pages.' + meta.navKey) : null;
  document.title = localizedTitle ? 'Actual+ — ' + localizedTitle : meta.title;

  const activeHref = _navHref(meta.navKey);

  // active nav: sidebar items
  document.querySelectorAll('a.sb-item').forEach(el => {
    const active = el.getAttribute('href') === activeHref;
    el.classList.toggle('active', active);
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });

  // active nav: mobile tabbar. A aba Mais é a SEÇÃO da navegação: selecionada
  // (classe active) em qualquer página dela, mas `aria-current` só diz "page"
  // quando a página atual É /mais — em /automacao ela diz "true" (seção
  // atual), nunca "page" (a página é a Automação, não o Mais). Derivado do
  // próprio DOM (hrefs das abas): não há segunda lista de destinos aqui.
  const tabs = [...document.querySelectorAll('a.mtab')];
  const maisTab = tabs.find(el => el.getAttribute('href') === '/mais') || null;
  const isDirect = tabs.some(el => el !== maisTab && el.getAttribute('href') === activeHref);
  for (const el of tabs) {
    const exact = el.getAttribute('href') === activeHref;
    const section = el === maisTab && !exact && !isDirect;
    el.classList.toggle('active', exact || section);
    if (exact) el.setAttribute('aria-current', 'page');
    else if (section) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  }

  // page-title span in topbar (e.g. "Relatórios")
  const pageTitleEl = document.querySelector('.db-page-title');
  if (meta.pageTitle) {
    if (pageTitleEl) {
      pageTitleEl.textContent = localizedTitle || meta.pageTitle;
    }
  } else if (pageTitleEl) {
    pageTitleEl.textContent = '';
  }
}

/** Há um campo da página em uso ou com valor que ainda não veio do servidor? */
function _hasDraft() {
  const fields = document.getElementById('page-content')?.querySelectorAll('input, textarea') || [];
  return Array.from(fields).some(el => {
    const field = /** @type {HTMLInputElement} */ (el);
    if (field === document.activeElement) return true;
    return field.type === 'checkbox' || field.type === 'radio'
      ? field.checked !== field.defaultChecked : field.value !== field.defaultValue;
  });
}

/**
 * Re-fetches and re-renders the current page in place, without a full
 * `location.reload()`. Sem releitura própria nem do gesto, remonta a página —
 * salvo com texto não aplicado, que a remontagem apagaria. Used after an action (pluggy sync, download-budget,
 * categorize) completes, so the topbar/shell state is preserved. No-op if
 * the current page isn't in the router (shouldn't happen post-init).
 * @returns {Promise<void>}
 */
function refreshCurrentPage() {
  if (!_current || _navLoading) return Promise.resolve();
  const refresh = window.Pages[_current.key]?.refresh;
  if (refresh) return refresh();
  if (!window.__swUpdatePending) {
    const inPlace = typeof refreshMountedPage === 'function' ? refreshMountedPage() : null;
    if (inPlace) return inPlace.then(() => {});
    if (_hasDraft()) return Promise.resolve();
  }
  return _navigate(_current.key, _here(), false, undefined, true);
}

if (typeof window !== 'undefined') {
  window.initRouter = initRouter;
  window.refreshCurrentPage = refreshCurrentPage;
  initRouter(); // scripts are at end of <body> — DOM is ready
}
