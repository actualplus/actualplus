/* boot.js — roda no <head> de toda página do app, antes do CSS pintar. */
'use strict';
// @ts-check

// Sidebar recolhida? A escolha do usuário vale ('1' recolhida, '0' aberta);
// sem escolha, janela entre o layout de telefone e 1200px nasce recolhida: a
// sidebar de 220px deixava ~800px de conteúdo em 1024 (descrição de Transações
// em 4 linhas, filtros cortados) e 566px no iPad Pro 11 em retrato.
// Fonte única: `app.js` relê a mesma regra daqui.
(function () {
  var KEY = 'actualplus-sidebar-collapsed';
  var NARROW = '(min-width: 769px) and (max-width: 1199px)';
  /** @returns {string|null} */
  function stored() {
    try { return localStorage.getItem(KEY); } catch { return null; }
  }
  /** @returns {boolean} */
  function startsCollapsed() {
    var pref = stored();
    if (pref === '1') return true;
    if (pref === '0') return false;
    return window.matchMedia(NARROW).matches;
  }
  /** @type {any} */ (window).ActualSidebar = { KEY: KEY, NARROW: NARROW, stored: stored, startsCollapsed: startsCollapsed };
  if (startsCollapsed()) document.documentElement.classList.add('sidebar-collapsed');
})();

(function () {
  // Esse parâmetro só contorna o shell antigo uma vez; não seleciona idioma
  // nem muda a rota/identidade instalada do PWA.
  var launch = new URL(location.href);
  if (launch.searchParams.has('__actualplus_fresh_shell')) {
    launch.searchParams.delete('__actualplus_fresh_shell');
    history.replaceState(history.state, '', launch);
  }
  var meta = /** @type {HTMLMetaElement|null} */ (document.querySelector('meta[name="app-version"]'));
  var buildMeta = /** @type {HTMLMetaElement|null} */ (document.querySelector('meta[name="app-build"]'));
  var p = meta ? meta.content : '';
  // O build muda a cada deploy que mexe em asset, mesmo sem bump de versão.
  // Placeholder não substituído (shell de fixture/espelho) não é build: comparar
  // com ele recarregaria em laço.
  var b = buildMeta && !buildMeta.content.includes('__') ? buildMeta.content : '';
  // lib/router.js só monta parcial desta mesma versão.
  /** @type {any} */ (window).ActualShellBuild = b;
  /** Contorna o shell antigo uma vez; não apaga caches financeiros, sessão nem
   * destino de push. */
  function freshReload() {
    var fresh = new URL(location.href);
    fresh.searchParams.set('__actualplus_fresh_shell', '1');
    location.replace(fresh.href);
  }
  // Recusa de sessão passa pela limpeza compartilhada de lib/cache.js. Este
  // script roda no <head>, antes dela: se a resposta chegar primeiro, fica o
  // pedido para o cache.js consumir assim que carregar.
  function sessionRefused() {
    var win = /** @type {any} */ (window);
    var handler = typeof win.handleUnauthorized === 'function' ? win.handleUnauthorized
      : typeof win._handleUnauthorized === 'function' ? win._handleUnauthorized : null;
    if (handler) {
      try {
        return Promise.resolve(handler()).catch(function () {
          location.href = '/login';
          return null;
        });
      } catch {
        location.href = '/login';
        return Promise.resolve(null);
      }
    }
    win.__actualplusSessionRefused = true;
    return Promise.resolve(null);
  }
  // Em Sobre, o primeiro render aproveita o diagnóstico em voo.
  var entry = launch.pathname.replace(/^\//, '').split('/')[0] || 'dashboard';
  // Roda antes de lib/http.js: o prazo da leitura, corpo incluído, é daqui.
  var deadline = new AbortController();
  setTimeout(function () { deadline.abort(); }, 60000);
  // ap-lint-disable-next-line leitura-direta -- roda antes de lib/http.js; o prazo é o deadline acima
  var diagnostics = fetch(entry === 'sobre' ? '/api/diagnostics' : '/api/bootstrap',
    { cache: 'no-store', signal: deadline.signal })
    .then(function (r) {
      if (r.status === 401) {
        return sessionRefused().then(function () { return { status: 401, data: null }; });
      }
      return r.json().then(function (data) { return { status: r.status, data: data }; });
    })
    .catch(function () { return null; });
  if (entry === 'sobre') /** @type {any} */ (window).ActualDiagnosticsRequest = diagnostics;
  diagnostics.then(function (got) {
    var d = got && got.data;
    // A sonda já existente confirma a preferência da instância, inclusive
    // quando outro aparelho a mudou. Primeiro acesso continua temporário.
    var preference = d && d.localization;
    var activeLocale = /** @type {any} */ (window).Locale;
    var confirmedLocale = preference && !preference.firstAccess
      && (preference.locale === 'en' || preference.locale === 'pt-BR') ? preference.locale : null;
    if (confirmedLocale) {
      try { localStorage.setItem('actualplus.locale', confirmedLocale); } catch {}
    }
    if (confirmedLocale && activeLocale && activeLocale.locale !== confirmedLocale) {
      freshReload();
      return;
    }
    // O shell cacheado carrega o asset TARS (ou não) conforme o modo da época.
    // A preferência confirmada manda: sem isto, uma rota em cache religava o
    // TARS depois de desligado (ou o contrário) até um reload manual.
    var confirmedSarcasm = d && (d.sarcasmo === 'tars' || d.sarcasmo === 'desativado') ? d.sarcasmo : null;
    if (confirmedSarcasm && activeLocale && activeLocale.sarcasmo !== confirmedSarcasm) {
      freshReload();
      return;
    }
    if (confirmedLocale) /** @type {any} */ (window).ActualConfirmedLocale = confirmedLocale;
    // Só recarrega. NÃO faz unregister do service worker: o activate do SW
    // novo já remove os caches de versões antigas e o skipWaiting já o faz
    // assumir — unregister aqui só apagaria o precache, deixando o app sem
    // shell offline até ele se refazer.
    if (d && ((d.version && d.version !== p) || (d.build && b && d.build !== b))) location.reload();
  }).catch(function () {});
})();
