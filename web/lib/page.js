'use strict';
// @ts-check
/* global cachedFetch, serverReachable, mountErrorState, offlineEmptyState, initMonthSwipe,
          initPullToRefresh, mountMonthNav, setViewMonth, todayMonth, prevMonth, nextMonth */

/**
 * page.js — ciclo de vida comum das páginas de mês.
 *
 * Cada página repetia, palavra por palavra: a guarda de geração contra
 * revalidação obsoleta, os três `hidden` de loading/erro/conteúdo, o tratamento
 * de offline-sem-cache, o `mountErrorState` de erro de rede, o reveal do cabeçalho e
 * o trio month-nav + swipe + pull-to-refresh. Cinco a seis cópias de cada.
 *
 * A cópia já tinha divergido: quatro páginas carregavam
 * `if (json.status === 401) location.href = '/login'` e o Dashboard não. É
 * código morto nas quatro — daemon/http.js responde 401 com HTTP 401 e corpo
 * `{error:'unauthorized'}`, e web/lib/cache.js intercepta antes de devolver.
 * Nenhum payload tem campo `status`. Ninguém sabia qual estava certa porque a
 * regra não morava em lugar nenhum. Agora mora aqui, uma vez.
 */

/**
 * @typedef {object} PageRefs
 * @property {() => HTMLElement|null} loading
 * @property {() => HTMLElement|null} error
 * @property {() => HTMLElement|null} content
 * @property {(data: import('../data-contract').DataFailure) => string} [errorMessage]
 */

/**
 * Mensagem de um `dataFailed`: a chave da rota quando o servidor a envia,
 * senão o erro genérico. O namespace de Transações não serve para
 * Mercado/Projeção/Relatórios.
 * @param {{errorKey?: string, code?: string}} json @param {{t: (key: string, values?: Record<string, any>) => string}} context
 * @returns {string}
 */
function dataErrorMessage(json, context) {
  if (json?.errorKey) return context.t(json.errorKey);
  return context.t('common:states.loadError');
}

/** @param {unknown} error */
function pageErrorDetail(error) {
  const e = /** @type {{message?: string}|null|undefined} */ (error);
  return e && e.message ? e.message : String(e);
}

/** @typedef {Partial<import('../data-contract').DataRoutes['/api/month-range']>} PageMonthRange */

/** Nome estável de um elemento entre dois desenhos; '' quando não há um.
 * @param {Element} el @returns {string} */
function _viewKey(el) {
  const own = el.id || el.getAttribute('data-keep') || el.getAttribute('data-action');
  if (own) return own;
  const parent = el.tagName === 'SUMMARY' ? el.parentElement : null;
  const key = parent && (parent.id || parent.getAttribute('data-keep') || parent.getAttribute('data-dobra'));
  return key ? 'summary:' + key : '';
}

/** @typedef {Element & {open?: boolean, value?: string, defaultValue?: string,
 *   selectionStart?: number|null, selectionEnd?: number|null, focus: (o?: FocusOptions) => void,
 *   setSelectionRange?: (start: number, end?: number|null) => void}} ViewElement */

/** Elementos de `root` por nome; nome repetido é ambíguo e fica de fora.
 * @param {Element} root @returns {Map<string, ViewElement|null>} */
function _byViewKey(root) {
  const found = /** @type {Map<string, ViewElement|null>} */ (new Map());
  for (const el of root.querySelectorAll('*')) {
    const key = _viewKey(el);
    if (key) found.set(key, found.has(key) ? null : /** @type {ViewElement} */ (el));
  }
  return found;
}

/** Foco, cursor e o texto ainda não aplicado do campo em uso.
 * @param {Element} root */
function _captureFocused(root) {
  const el = /** @type {ViewElement|null} */ (document.activeElement);
  if (!el || !root.contains(el) || !_viewKey(el)) return null;
  const typed = typeof el.defaultValue === 'string' && el.value !== el.defaultValue;
  return { key: _viewKey(el), value: typed ? el.value : null,
    start: el.selectionStart, end: el.selectionEnd };
}

/** @param {Map<string, ViewElement|null>} after @param {ReturnType<typeof _captureFocused>} focused */
function _restoreFocused(after, focused) {
  const el = focused && after.get(focused.key);
  const active = document.activeElement;
  if (!focused || !el || (active && active !== document.body && active !== el)) return;
  if (focused.value !== null) el.value = focused.value;
  if (active !== el) el.focus({ preventScroll: true });
  if (typeof focused.start === 'number') el.setSelectionRange?.(focused.start, focused.end);
}

/**
 * Redesenha `root` sem fechar o que a pessoa abriu nem tirar o foco. O que
 * sumiu do dado novo continua sumido. `<details data-dobra>` é de web/dobras.js.
 * @template T
 * @param {Element|null|undefined} root @param {() => T} render @returns {T}
 */
function keepViewState(root, render) {
  if (!root || typeof root.querySelectorAll !== 'function') return render();
  const open = [..._byViewKey(root)].filter(([, el]) => el && el.tagName === 'DETAILS' && el.open
    && !el.hasAttribute('data-dobra')).map(([key]) => key);
  const focused = _captureFocused(root);
  const result = render();
  if (!open.length && !focused) return result;
  const after = _byViewKey(root);
  for (const key of open) { const el = after.get(key); if (el) el.open = true; }
  _restoreFocused(after, focused);
  return result;
}

/** @typedef {Parameters<typeof offlineEmptyState>[1]
 *   & Parameters<typeof dataErrorMessage>[1]} PageContext */

/** Texto de um `ok:false`: o da página, o da chave que o servidor mandou ou o detalhe.
 * @param {PageRefs} refs @param {import('../data-contract').DataFailure} failure
 * @param {PageContext|undefined} context
 * @param {(key: string, legacy: string, values?: Record<string, unknown>) => string} message
 * @returns {string} */
function _failureText(refs, failure, context, message) {
  if (refs.errorMessage) return refs.errorMessage(failure);
  if (failure.code === 'dataFailed' && context) return dataErrorMessage(failure, context);
  if (!failure.error) return message('states.loadError', 'Erro: desconhecido');
  return message('states.loadErrorDetail', 'Erro: ' + failure.error, { detail: failure.error });
}

/** Estado de erro da página: sem servidor, o de sem conexão; senão a mensagem e o retry.
 * @param {PageRefs} refs @param {PageContext|undefined} context @param {string} text @param {() => void} retry
 * @param {{presentation?: boolean}} [options] */
function _showFailure(refs, context, text, retry, options = {}) {
  const loading = refs.loading();
  if (loading) loading.hidden = true;
  const error = refs.error();
  if (!error) return;
  error.hidden = false;
  if (!options.presentation && !serverReachable()) { error.innerHTML = offlineEmptyState(undefined, context); return; }
  mountErrorState(error, text, retry);
}

/**
 * `ready` é um recurso de que o desenho depende (Chart.js), pedido em paralelo com os dados:
 * o desenho espera os dois, inclusive o da revalidação, e a falha dele mostra `readyError`
 * com "tentar de novo". Revalidação de um load antigo não desenha.
 * @param {Promise<unknown>|undefined} resource @param {(data: unknown) => void} paint
 * @param {() => boolean} current
 */
function _readyGate(resource, paint, current) {
  const ready = resource ? resource.then(() => true, () => false) : null;
  /** @param {unknown} data */
  const repaint = data => {
    if (current() && /** @type {{ok?: boolean}|null} */ (data)?.ok) paint(data);
  };
  /** @param {unknown} data */
  const onUpdate = data => {
    if (ready) void ready.then(ok => { if (ok) repaint(data); });
    else repaint(data);
  };
  return { ready, onUpdate };
}

/**
 * Carregador com guarda de geração. Cada `load()` invalida os anteriores, de
 * modo que uma resposta lenta de um mês antigo nunca pinta por cima do atual.
 * @param {PageRefs} refs
 * @returns {{ load: <Url extends import('../data-contract').CacheUrl>(url: Url, opts: {
 *             onData: (json: import('../data-contract').DataSuccess<Url>, fresh?: boolean) => void,
 *             retry: () => void, usable?: (data: import('../data-contract').DataResponse<Url>) => boolean,
 *             ready?: Promise<unknown>, readyError?: string}) => Promise<void>,
 *             invalidate: () => void, isCurrent: (token: number) => boolean, token: () => number,
 *             fail: (message: string, retry: () => void) => void }}
 */
// eslint-disable-next-line no-unused-vars -- usado pelos scripts de página
function createPageLoader(refs) {
  let generation = 0;
  /** URL cujo dado está desenhado: relê-la não esconde o conteúdo. */
  let painted = '';
  const context = /** @type {any} */ (globalThis).Locale;
  /** @param {string} key @param {string} legacy @param {Record<string, unknown>} [values] */
  const message = (key, legacy, values) => context ? context.t(key, values) : legacy;

  /** @param {HTMLElement|null} el @param {boolean} visible */
  const show = (el, visible) => { if (el) el.hidden = !visible; };

  /** @param {string} text @param {() => void} retry @param {{presentation?: boolean}} [options] */
  const fail = (text, retry, options) => _showFailure(refs, context, text, retry, options);
  return {
    token: () => generation,
    isCurrent: token => token === generation,
    invalidate() { generation++; },

    /**
     * Mostra o estado de erro acionável sem passar pelo fetch. Para falhas
     * anteriores à requisição (ex.: a biblioteca de gráficos não carregou), que
     * de outro modo estourariam no router e deixariam o skeleton na tela.
     * A guarda de geração é de quem chama, como nos demais pontos de falha.
     */
    fail(message, retry) { fail(message, retry); },

    /**
     * Busca `url` (com cache + revalidação em background) e entrega o payload a
     * `onData`, cuidando de loading/erro/offline. `onData` é chamado tanto na
     * primeira resposta quanto na revalidação — sempre com a guarda de geração
     * já aplicada. O segundo argumento diz se o payload veio do servidor
     * (`true`) ou do cache que a revalidação ainda vai corrigir (`false`).
     */
    async load(url, opts) {
      const token = ++generation;
      const t0 = performance.now();
      show(refs.error(), false);
      if (painted !== url || refs.content()?.hidden !== false) {
        show(refs.loading(), true);
        show(refs.content(), false);
      }
      /** @param {import('../data-contract').DataSuccess<typeof url>} data @param {boolean} fresh */
      const paint = (data, fresh) => {
        keepViewState(refs.content(), () => opts.onData(data, fresh));
        painted = url;
      };

      /** Falha da carga: a releitura que mantinha o conteúdo à vista o esconde.
       * @param {string} text @param {{presentation?: boolean}} [options] */
      const failLoad = (text, options) => {
        show(refs.content(), false);
        fail(text, opts.retry, options);
      };

      const gate = _readyGate(opts.ready, fresh => paint(
        /** @type {import('../data-contract').DataSuccess<typeof url>} */ (fresh), true),
      () => token === generation);
      try {
        /** @type {{data: import('../data-contract').DataResponse<typeof url>|null, fromCache: boolean}} */
        const result = await cachedFetch(url, {
          usable: opts.usable,
          onUpdate: gate.onUpdate,
        });
        const missing = gate.ready && !(await gate.ready);
        if (token !== generation) return;
        if (missing) { failLoad(opts.readyError ?? ''); return; }

        if (!result || !result.data) {
          failLoad(message('states.loadError', 'Erro: desconhecido'));
          return;
        }
        const json = result.data;
        if (!json.ok) {
          const failure = /** @type {import('../data-contract').DataFailure} */ (json);
          failLoad(_failureText(refs, failure, context, message));
          return;
        }
        try {
          paint(json, !result.fromCache);
        } catch (e) {
          if (token !== generation) return;
          const detail = pageErrorDetail(e);
          // Falha DEPOIS dos dados é de apresentação (render), não de rede: a
          // mensagem não pode mandar o usuário conferir a conexão. A tradução
          // ausente já degrada para a chave em `tSafe`; este é o cinto para
          // qualquer outro erro de render.
          failLoad(message('states.loadErrorDetail', 'Erro: ' + detail, { detail }), { presentation: true });
          return;
        }
        if (typeof telemetryNotePaint === 'function') {
          telemetryNotePaint(performance.now() - t0, result.fromCache);
        }
      } catch (e) {
        if (token !== generation) return;
        const detail = pageErrorDetail(e);
        failLoad(message('states.networkErrorDetail', 'Erro de rede: ' + detail, { detail }));
      }
    },
  };
}

/**
 * Revela o conteúdo e reinicia a animação do cabeçalho — só na transição
 * loading→conteúdo (cold-load ou troca de mês), nunca no re-render silencioso
 * do stale-while-revalidate, que de outro modo "espalha" o cabeçalho a cada poll.
 * @param {{loading: HTMLElement|null, error?: HTMLElement|null, content: HTMLElement|null, head: HTMLElement|null}} els
 */
// eslint-disable-next-line no-unused-vars -- usado pelos scripts de página
function revealContent(els) {
  const isFreshReveal = els.content ? els.content.hidden : false;
  if (isFreshReveal && els.head) {
    els.head.classList.remove('reveal');
    void els.head.offsetWidth;   // força o restart da animação
    els.head.classList.add('reveal');
  }
  if (els.loading) els.loading.hidden = true;
  if (els.content) els.content.hidden = false;
}

/** Espera entre o desenho de um mês e o aquecimento dos vizinhos dele. */
const NEIGHBOR_WARM_DELAY_MS = 1000;

/**
 * Conecta os três gestos de navegação por mês de uma vez: o month-nav, o swipe
 * horizontal e o pull-to-refresh. `onMonth` recebe o mês já resolvido — as
 * páginas repetiam o mesmo `if prev/next/set/else today` cinco vezes.
 * `scrollEl` ausente (página sem scroller) desliga só os gestos.
 * @param {{mountEl: HTMLElement|null, scrollEl: HTMLElement|null, month: string,
 *          onMonth: (month: string) => void, onRefresh: () => Promise<any>,
 *          range?: MonthNavRange, page?: string, available?: () => string[],
 *          urlsFor?: (month: string) => import('../data-contract').CacheUrl[], currentMonth?: () => string}} o
 *   `page`: chave do teto desta página em `/api/month-range` (ver mountMonthNav)
 *   `urlsFor`: URLs que a página busca para um mês; com ela, o mês em que o
 *   usuário para deixa os vizinhos navegáveis prontos no aparelho (`_warmNeighbors`)
 *   `available`: meses navegáveis (YYYY-MM); o seletor, ‹ ›, o gesto e o teto só
 *   andam entre eles (ver mountMonthNav)
 * @returns {{render: (month: string) => void, destroy: () => void}}
 */
// eslint-disable-next-line no-unused-vars -- usado pelos scripts de página
function mountMonthChrome(o) {
  // `range` é opt-in e viaja intacto: só Transações o passa, e sem ele o picker
  // não ganha rodapé de intervalo (ver mountMonthNav).
  const nav = mountMonthNav(o.mountEl, { month: o.month, onMonth: o.onMonth, range: o.range, page: o.page,
    available: o.available, currentMonth: o.currentMonth });

  if (o.scrollEl) {
    initMonthSwipe(
      o.scrollEl,
      () => { const month = nav && nav.neighbor('prev'); if (month) o.onMonth(month); },
      // Arrastar para a frente para no teto da página, o mesmo que desabilita
      // o botão ›.
      () => { const month = nav && nav.neighbor('next'); if (month) o.onMonth(month); },
    );
    // A faixa navegável também muda com a sincronização.
    initPullToRefresh(o.scrollEl, () => {
      _range = null;
      nav?.reloadRange?.();
      return o.onRefresh();
    });
  }

  /** Faixa navegável, lida uma vez por montagem.
   * @type {ReturnType<typeof cachedFetch<'/api/month-range'>>|null} */
  let _range = null;
  /** Aquecimento dos vizinhos à espera do prazo.
   * @type {ReturnType<typeof setTimeout>|undefined} */
  let _warmTimer;

  /**
   * Deixa no aparelho o mês anterior e o seguinte ao exibido — os dois destinos
   * de `‹`, `›` e do gesto —, dentro da faixa navegável da página. Só busca o
   * que falta (`ensureCached`): mês já guardado revalida quando for aberto.
   * @param {string} month
   */
  function _warmNeighbors(month) {
    const urlsFor = o.urlsFor;
    if (!urlsFor) return;
    _range = _range || cachedFetch('/api/month-range', { revalidate: false });
    _range.then(result => {
      const range = /** @type {PageMonthRange|null} */ (result && result.data);
      if (!range || !range.min) return;
      const current = (o.currentMonth && o.currentMonth()) || range.max || todayMonth();
      const neighbors = [];
      if (month > range.min) neighbors.push(prevMonth(month));
      if (month < monthNavCeiling(range, o.page, current)) neighbors.push(nextMonth(month));
      neighbors.flatMap(urlsFor).forEach(url => ensureCached(url));
    }).catch(() => {
      // Sem a faixa não há o que aquecer; a próxima troca de mês pergunta de novo.
      _range = null;
    });
  }

  return {
    render(month) {
      setViewMonth(month);
      nav.render(month);
      // Depois dos pedidos da tela, e só do mês em que o usuário parou: quem
      // passa por vários meses não aquece os vizinhos de cada um.
      clearTimeout(_warmTimer);
      _warmTimer = setTimeout(() => _warmNeighbors(month), NEIGHBOR_WARM_DELAY_MS);
    },
    destroy() {
      clearTimeout(_warmTimer);
      if (nav) nav.destroy();
    },
  };
}

/**
 * Aquece o mês em andamento e o anterior. O anterior é a volta de mês mais comum e,
 * sem ele no cache, abria esperando a rede — ou "Sem conexão" com o servidor fora.
 * Com `page`, aquece também o mês seguinte quando a página navega até ele: o
 * teto é o que `/api/month-range` declara para ela em `maxByPage`. O servidor
 * recalcula o mesmo conjunto ao fim de cada tick (`dataChanged`, daemon/http.js).
 * @param {(month: string) => import('../data-contract').CacheUrl[]} urlsFor URLs que a página busca para um mês
 * @param {string} [page] chave da página em `maxByPage`; sem ela, não há mês seguinte
 * @param {string|(() => string)} [currentMonth] mês em andamento do servidor
 * @returns {Promise<unknown[]>}
 */
function prefetchMonths(urlsFor, page, currentMonth) {
  /** @param {string[]} months */
  const fetchMonths = months => Promise.all(months.flatMap(urlsFor).map(url => cachedFetch(url)));
  const explicit = typeof currentMonth === 'function' ? currentMonth() : currentMonth;
  const fallback = explicit || todayMonth();
  if (!page) return fetchMonths([fallback, prevMonth(fallback)]);
  // Com página que navega a meses futuros, a faixa do servidor decide qual é
  // o mês em andamento (o relógio do aparelho pode estar em outro mês).
  return cachedFetch('/api/month-range', { revalidate: false }).then(result => {
    const range = /** @type {PageMonthRange|null} */ (result ? result.data : null);
    const validRange = range && typeof range.max === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(range.max);
    const current = explicit || (validRange ? /** @type {string} */ (range.max) : todayMonth());
    const months = [current, prevMonth(current)];
    const next = nextMonth(current);
    const withNext = monthNavCeiling(range, page, current) >= next ? [...months, next] : months;
    return fetchMonths(withNext);
  }).catch(async error => {
    // A faixa caiu, mas os dois meses conhecidos do aparelho já podem ser pedidos.
    await fetchMonths([fallback, prevMonth(fallback)]);
    throw error;
  });
}

// UMD-lite, como lib/format-shared.js e web/components.js: `require` no Node
// (os harnesses de teste montam as páginas num sandbox `vm`) e globais no
// browser, porque os scripts de página são scripts clássicos.
if (typeof module === 'object' && module.exports) {
  module.exports = { keepViewState, createPageLoader, dataErrorMessage, revealContent, mountMonthChrome, prefetchMonths };
} else if (typeof window !== 'undefined') {
  Object.assign(window, { keepViewState });
  /** @type {any} */ (window).createPageLoader = createPageLoader;
  /** @type {any} */ (window).revealContent = revealContent;
  /** @type {any} */ (window).mountMonthChrome = mountMonthChrome;
  /** @type {any} */ (window).prefetchMonths = prefetchMonths;
}
