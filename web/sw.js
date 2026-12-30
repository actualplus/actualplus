/* sw.js — Service Worker for Actual+. Caches app shell, serves offline. */
'use strict';

// O placeholder abaixo recebe o token de assets (`_assetToken`: versão + hash
// do conteúdo), então deploy sem bump também troca de cache. Ele precisa ser a
// ÚNICA ocorrência do literal no arquivo: o servidor troca só a primeira.
var CACHE_NAME = 'actualplus-__VERSION__';
// Derived at runtime from CACHE_NAME so the precache can use versioned asset URLs,
// matching exactly what the HTML requests (e.g. /static/app.js?v=1.59.15).
//
// **O token NÃO está no fonte do `daemon/chrome.js`** — ele emite `/static/app.css`
// limpo, e quem acrescenta `?v=<token>` é `_bustStaticUrls`, no caminho de saída
// de `_send` (`daemon/http.js`). Grepar só o chrome.js dá a impressão de que o
// precache pede uma chave que ninguém requisita; foi assim que a v2.143.1 tirou
// os tokens daqui e quebrou o casamento de chave, já que `cacheFirst` resolve com
// `cache.match(request)`, que compara a URL inteira, query inclusive.
// `tests/sw-precache.test.js` passou a derivar as URLs pedidas do MESMO
// `_bustStaticUrls`, para o teste não poder discordar do servidor.
var VERSION = CACHE_NAME.replace('actualplus-', '');
// Cache de nome FIXO (não versionado) com o destino de uma notificação tocada.
// O iOS ignora a URL de `clients.openWindow()` quando o PWA foi encerrado e
// abre no `start_url` — WebKit 263687 — e o service worker não consegue dirigir
// a janela que o sistema abriu. Então ele deixa o destino aqui e a página o
// consome ao subir. Nome fixo de propósito: a página não conhece a versão.
var NAV_CACHE = 'actualplus-nav';
var NAV_KEY = '/__pending-nav';
// ESSENCIAL: sem estas URLs o app não abre offline. A falha de qualquer uma
// rejeita o install inteiro, e a versão anterior (com o cache dela) continua
// ativa — melhor um app de ontem do que um app que não abre.
var ESSENTIAL_URLS = [
  '/',
  '/contas',
  '/transacoes',
  '/automacao',
  '/plano',
  '/relatorios',
  '/tags',
  '/insights',
  '/sobre',
  '/mercado',
  '/agendamentos',
  '/holerite',
  '/configuracao',
  '/setup',
  '/forecast',
  '/mais',
  '/static/app.js?v=' + VERSION,
  '/static/pergunte-model.js?v=' + VERSION,
  '/static/pergunte.js?v=' + VERSION,
  '/static/pergunte.css?v=' + VERSION,
  '/static/components.js?v=' + VERSION,
  '/static/privacy.js?v=' + VERSION,
  '/static/dobras.js?v=' + VERSION,
  '/static/transacoes-model.js?v=' + VERSION,
  '/static/app.css?v=' + VERSION,
  '/static/auth.css?v=' + VERSION,
  '/static/login.css?v=' + VERSION,
  '/static/primeira-senha.css?v=' + VERSION,
  '/static/login.js?v=' + VERSION,
  '/static/primeira-senha.js?v=' + VERSION,
  '/static/boot.js?v=' + VERSION,
  '/static/lib/cache.js?v=' + VERSION,
  '/static/lib/http.js?v=' + VERSION,
  '/static/lib/alerts-refresh.js?v=' + VERSION,
  '/static/lib/page.js?v=' + VERSION,
  '/static/lib/confirm.js?v=' + VERSION,
  '/static/lib/dialog.js?v=' + VERSION,
  '/static/lib/statement-dialog.js?v=' + VERSION,
  '/static/lib/schedule-skip.js?v=' + VERSION,
  '/static/lib/schedule-pay.js?v=' + VERSION,
  '/static/lib/schedule-occurrence.js?v=' + VERSION,
  '/static/lib/router.js?v=' + VERSION,
  '/static/lib/telemetry.js?v=' + VERSION,
  '/static/dashboard-model.js?v=' + VERSION,
  '/static/alertas.js?v=' + VERSION,
  '/static/dashboard.js?v=' + VERSION,
  '/static/contas-model.js?v=' + VERSION,
  '/static/contas.js?v=' + VERSION,
  '/static/transacoes.js?v=' + VERSION,
  '/static/plano-model.js?v=' + VERSION,
  '/static/plano.js?v=' + VERSION,
  '/static/relatorios-model.js?v=' + VERSION,
  '/static/relatorios.js?v=' + VERSION,
  '/static/tags-model.js?v=' + VERSION,
  '/static/tags.js?v=' + VERSION,
  '/static/insights-model.js?v=' + VERSION,
  '/static/insights.js?v=' + VERSION,
  '/static/mercado-model.js?v=' + VERSION,
  '/static/mercado.js?v=' + VERSION,
  '/static/agendamentos-model.js?v=' + VERSION,
  '/static/agendamentos.js?v=' + VERSION,
  '/static/holerite-model.js?v=' + VERSION,
  '/static/holerite.js?v=' + VERSION,
  '/static/mais.js?v=' + VERSION,
  '/static/mes.js?v=' + VERSION,
  '/static/sobre-model.js?v=' + VERSION,
  '/static/sobre.js?v=' + VERSION,
  '/static/liquidez-model.js?v=' + VERSION,
  '/static/irpf-monthly.js?v=' + VERSION,
  '/static/cenario-model.js?v=' + VERSION,
  '/static/cenario-alternativas.js?v=' + VERSION,
  '/static/cenario-comparacao-model.js?v=' + VERSION,
  '/static/cenario-comparacao.js?v=' + VERSION,
  '/static/cenario-exemplos.js?v=' + VERSION,
  '/static/forecast-model.js?v=' + VERSION,
  '/static/forecast-totais-model.js?v=' + VERSION,
  '/static/forecast-ano-model.js?v=' + VERSION,
  '/static/forecast-ano.js?v=' + VERSION,
  '/static/forecast.js?v=' + VERSION,
  '/static/mercado-livre-config-model.js?v=' + VERSION,
  '/static/mercado-livre-config.js?v=' + VERSION,
  '/static/amazon-config-model.js?v=' + VERSION,
  '/static/amazon-config.js?v=' + VERSION,
  '/static/compras-config.js?v=' + VERSION,
  '/static/captura-config-model.js?v=' + VERSION,
  '/static/captura-config.js?v=' + VERSION,
  '/static/mcp-config-model.js?v=' + VERSION,
  '/static/mcp-config.js?v=' + VERSION,
  '/static/configuracao-model.js?v=' + VERSION,
  '/static/configuracao.js?v=' + VERSION,
  '/static/setup-model.js?v=' + VERSION,
  '/static/setup.js?v=' + VERSION,
  '/static/import-rules-model.js?v=' + VERSION,
  '/static/payee-duplicates.js?v=' + VERSION,
  '/static/import-rules.js?v=' + VERSION,
  '/static/text.js?v=' + VERSION,
  '/static/format-shared.js?v=' + VERSION,
  '/static/credit-tiers.js?v=' + VERSION,
  '/static/installments-text.js?v=' + VERSION,
  '/static/tooltip-blocks.js?v=' + VERSION,
  '/static/i18next.min.js?v=' + VERSION,
  '/static/i18n-shared.js?v=' + VERSION,
  '/static/locale-resources.js?v=' + VERSION,
  '/static/locale-auth-resources.js?v=' + VERSION,
  '/static/locale.js?v=' + VERSION,
  '/static/bank-logos-shared.js?v=' + VERSION,
  '/static/charts.js?v=' + VERSION,
  '/static/chart.umd.min.js?v=' + VERSION,
  '/static/manifest.json?locale=en',
  '/static/manifest.json?locale=pt-BR',
  '/static/fonts/plus-jakarta-sans-400.woff2',
  '/static/fonts/plus-jakarta-sans-500.woff2',
  '/static/fonts/plus-jakarta-sans-600.woff2',
  '/static/fonts/plus-jakarta-sans-700.woff2',
  '/static/fonts/plus-jakarta-sans-800.woff2',
];

// OPCIONAL: o app abre e navega sem estes. Uma falha (rede, 404, rota
// autenticada respondendo 302→/login) só deixa o recurso fora do offline; não
// pode impedir a versão nova de assumir.
var OPTIONAL_URLS = [
  '/static/icons/favicon.svg',
  '/static/icons/logo.svg',
  '/static/icons/logomark.svg',
  '/static/icons/icon-16.png',
  '/static/icons/icon-32.png',
  '/static/icons/icon-180.png',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  // Logos de banco e bandeira: entram no cache na instalação, não aos poucos
  // conforme aparecem — sem servidor, conta cujo logo não foi visto desde o
  // último deploy saía sem ele.
  '/static/banks/amex.png',
  '/static/banks/bb.png',
  '/static/banks/bofa.png',
  '/static/banks/bradesco.png',
  '/static/banks/caixa.png',
  '/static/banks/inter.png',
  '/static/banks/itau.png',
  '/static/banks/mercadopago.png',
  '/static/banks/nubank.png',
  '/static/banks/santander.png',
  '/static/cards/elo.png',
  '/static/cards/mastercard.png',
  '/static/cards/visa.png',
];

/**
 * Baixa `urls` para o cache. `required`: a falha de uma URL rejeita a
 * instalação inteira (o `activate` não roda e a versão anterior fica); sem
 * ele, o recurso simplesmente fica fora do offline.
 * fetch+put individual em vez de cache.addAll: isola falha/redirect por URL
 * (uma rota autenticada respondendo 302→/login não envenena a chave).
 * @param {{ put: (url: string, response: any) => Promise<any> }} cache
 * @param {string[]} urls @param {boolean} required
 * @returns {Promise<void>}
 */
function precache(cache, urls, required) {
  return Promise.all(urls.map(function (url) {
    return fetch(url).then(function (response) {
      if (!response || response.status !== 200 || response.redirected) {
        throw new Error('resposta inválida (' + (response ? response.status : 'sem resposta') + ')');
      }
      return cache.put(url, response);
    }).catch(function (error) {
      if (!required) return;
      throw new Error('precache falhou: ' + url + ' — '
        + (error && error.message ? error.message : error));
    });
  }));
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return precache(cache, ESSENTIAL_URLS, true)
        .then(function () { return precache(cache, OPTIONAL_URLS, false); });
    }).then(function () {
      // Take over immediately so the fix applies without requiring the user to
      // close all tabs. The page receives a controllerchange event and reloads.
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        // NAV_CACHE sobrevive à limpeza de versão: ele carrega o destino de uma
        // notificação que acabou de ser tocada, e some-lo aqui apagaria
        // justamente o caminho que a página está prestes a ler.
        keys.filter(function (k) { return k !== CACHE_NAME && k !== NAV_CACHE; })
            .map(function (k) { return caches.delete(k); })
      );
    }).then(function () { return self.clients.claim(); })
  );
});

// ─── WEB PUSH ────────────────────────────────────────────────────────────────

// `applicationServerKey` aceita string base64url por spec, mas WebKit é
// inconsistente com isso entre versões — os bytes sempre funcionam.
// Duplicado em web/sobre.js de propósito: um service worker não compartilha
// escopo com a página, e importScripts por causa de seis linhas custaria mais.
function vapidKeyToBytes(base64url) {
  var padded = (base64url + '==='.slice((base64url.length + 3) % 4))
    .replace(/-/g, '+').replace(/_/g, '/');
  var raw = atob(padded);
  var bytes = new Uint8Array(raw.length);
  for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

// O daemon posta o payload cifrado no push service (Apple/Google), que entrega
// pela conexão persistente do sistema operacional e acorda este worker por
// alguns instantes. É por isso que a notificação chega com o app fechado — o
// service worker não é o app.

/** Normaliza o payload: envelope declarativo (Declarative Web Push, iOS 18.4+)
 * ou o formato legado. O servidor manda os dois no mesmo JSON durante a virada,
 * então um service worker antigo em campo não regride — e este aqui prefere o
 * declarativo, que é o mesmo que o browser leria sozinho.
 *
 * `navigate` é URL absoluta; navegamos pelo PATHNAME dela, nunca pela URL
 * inteira. Assim o app não tem como sair da própria origem, e um hostname
 * diferente do `FRONTEND_PUBLIC_URL` — este app é alcançado por LAN e por
 * Tailscale — não vira uma queda silenciosa no /dashboard. O payload é cifrado
 * e autenticado por VAPID, então a origem declarada não é vetor de ataque; o
 * que importa é nunca navegar para fora de casa, e o pathname garante isso. */
function readPushPayload(data) {
  var declared = data && data.web_push === 8030 && data.notification ? data.notification : null;
  var source = declared || data || {};
  var path = source.path;
  if (declared && declared.navigate) {
    // O guarda é sobre o RESULTADO, não sobre a exceção: `new URL('x::', base)`
    // não lança — parseia `x:` como esquema e devolve `:` como pathname.
    try {
      var parsed = new URL(declared.navigate, self.registration.scope).pathname;
      path = parsed.charAt(0) === '/' ? parsed : null;
    } catch { path = null; }
  }
  var badge = declared ? declared.app_badge : (data || {}).badge;
  return {
    title: source.title,
    body:  source.body,
    tag:   source.tag,
    path:  path || '/dashboard',
    badge: typeof badge === 'number' ? badge : null,
  };
}

self.addEventListener('push', function (event) {
  var raw = {};
  try { raw = event.data ? event.data.json() : {}; } catch { raw = {}; }
  var data = readPushPayload(raw);

  // O iOS pode revogar a subscription de quem recebe um push e não mostra nada
  // (userVisibleOnly). Payload malformado ainda vira notificação, genérica.
  // Com o envelope declarativo essa penalidade some — a própria mensagem é o
  // fallback —, mas o ramo continua para browsers sem suporte.
  var title = data.title || 'Actual+';
  var options = {
    body:     data.body || 'Novidades no seu orçamento.',
    tag:      data.tag || 'actualplus',
    renotify: true,
    icon:     '/static/icons/icon-192.png',
    badge:    '/static/icons/icon-192.png',
    data:     { path: data.path },
  };

  // Badging API (iOS 16.4+): o número no ícone da tela de início, escrito com o
  // app FECHADO — é o service worker que roda, não a página. Só o alerta manda
  // `badge`; o push de transações novas não manda, e aí o ícone fica como está.
  // O badge só aparece com permissão de notificação concedida, que é a mesma do
  // Web Push: quem recebe este push já concedeu. Sem suporte, no-op silencioso.
  var tasks = [self.registration.showNotification(title, options)];
  if (data.badge !== null && 'setAppBadge' in self.navigator) {
    // clearAppBadge em vez de setAppBadge(0): zero é ausência de pendência, e
    // não dependemos de como a plataforma trata o zero.
    tasks.push(data.badge > 0
      ? self.navigator.setAppBadge(data.badge)
      : self.navigator.clearAppBadge());
  }
  // showNotification é obrigatório em TODOS os ramos: o iOS exige userVisibleOnly
  // e cobra com a subscription quem recebe push sem mostrar nada.
  event.waitUntil(Promise.all(tasks));
});

/** Deixa o destino onde a página o encontra ao subir. É o único caminho que
 * sobrevive ao iOS: com o PWA encerrado, `openWindow(url)` abre no `start_url`
 * (WebKit 263687), e mesmo quando `matchAll` devolve um cliente ele pode ainda
 * não receber mensagens — `focus()` chega a lançar `WindowClient focus failed`
 * (WebKit 268797). O carimbo de tempo existe para um destino velho não
 * sequestrar uma abertura manual horas depois. */
function rememberPendingNav(path) {
  return caches.open(NAV_CACHE).then(function (cache) {
    return cache.put(NAV_KEY, new Response(JSON.stringify({ path: path, at: Date.now() })));
  }).catch(function () { /* sem Cache Storage, resta o caminho normal */ });
}

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var path = (event.notification.data && event.notification.data.path) || '/dashboard';

  event.waitUntil(
    rememberPendingNav(path).then(function () {
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    }).then(function (clients) {
      for (var i = 0; i < clients.length; i++) {
        var client = clients[i];
        if (!('focus' in client)) continue;
        // Janela já aberta: navega pelo router da SPA em vez de abrir outra —
        // `client.navigate()` não é confiável no WebKit. O destino pendente
        // cobre o caso em que esta mensagem se perde.
        client.postMessage({ type: 'navigate', path: path });
        // `focus()` lança quando o PWA foi encerrado e o cliente ainda não está
        // pronto; o destino pendente já foi gravado, então o toque não se perde.
        return client.focus().catch(function () {});
      }
      return self.clients.openWindow(path);
    })
  );
});

// O iOS pode invalidar ou rotacionar a subscription sem avisar. Sem reinscrever,
// o push simplesmente para de chegar e nada denuncia isso. Este evento é o
// mecanismo correto por spec; o suporte no WebKit é irregular, então a página
// também reconcilia ao abrir (ver initPush em web/sobre.js).
self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(
    fetch('/api/push/config', { credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (cfg) {
        if (!cfg || !cfg.publicKey) return null;
        return self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: vapidKeyToBytes(cfg.publicKey),
        });
      })
      .then(function (subscription) {
        if (!subscription) return null;
        return fetch('/api/push/subscribe', {
          method:      'POST',
          headers:     { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body:        JSON.stringify(subscription),
        });
      })
      .catch(function () { /* sessão expirada ou offline — a página reconcilia depois */ })
  );
});

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  var pathname = url.pathname;

  // Outra origem (SDK do widget Pluggy): quem busca é a página, sob a CSP dela.
  // O worker tem `connect-src 'self'` e o fetch dele seria bloqueado.
  if (url.origin !== self.location.origin) {
    return;
  }

  // API calls — pass through (page JS handles data cache)
  if (pathname.startsWith('/api/')) {
    return;
  }

  // Download do Atalho da captura — pass through. É arquivo para instalar no
  // iPhone, não asset do shell: guardar no Cache Storage só ocuparia espaço e
  // poderia servir uma versão velha do Atalho.
  if (pathname.startsWith('/atalhos/')) {
    return;
  }

  // Consentimento OAuth — pass through. A página carrega client_id, state,
  // code_challenge e CSRF do pedido atual; como o cache é chaveado por
  // pathname, guardá-la devolveria a autorização anterior a quem pedisse outra.
  if (pathname.startsWith('/oauth/')) {
    return;
  }

  // POST requests — pass through
  if (event.request.method !== 'GET') {
    return;
  }

  // HTML navigation — stale-while-revalidate, só nas rotas do shell. Fora
  // delas a resposta é dinâmica (consentimento, erro) e não pode ser guardada
  // por pathname; passa direto em vez de cair no cache-first de asset.
  var accept = event.request.headers.get('accept') || '';
  var wantsHtml = accept.includes('text/html');
  if (wantsHtml && !isHtmlPath(pathname) && !isAuthPath(pathname)) {
    return;
  }
  if (isAuthPath(pathname)) {
    event.respondWith(networkOnlineFirst(event.request));
    return;
  }
  if (wantsHtml || isHtmlPath(pathname)) {
    event.respondWith(staleWhileRevalidate(event.request, url.searchParams.has('__actualplus_fresh_shell'), event));
    return;
  }

  // Static assets — cache-first
  event.respondWith(cacheFirst(event.request));
});

function isHtmlPath(pathname) {
  return pathname === '/' ||
    pathname.startsWith('/dashboard') ||
    pathname.startsWith('/contas') ||
    pathname.startsWith('/transacoes') ||
    pathname.startsWith('/plano') ||
    pathname.startsWith('/relatorios') ||
    pathname.startsWith('/tags') ||
    pathname.startsWith('/insights') ||
    pathname.startsWith('/mercado') ||
    pathname.startsWith('/agendamentos') ||
    pathname.startsWith('/sobre') ||
    pathname.startsWith('/forecast') ||
    pathname.startsWith('/automacao') ||
    pathname.startsWith('/holerite') ||
    pathname.startsWith('/configuracao') ||
    pathname.startsWith('/setup') ||
    pathname.startsWith('/mais');
}

// Telas de autenticação mostram estado do servidor (aviso de primeiro acesso,
// formulário de troca de senha): com rede, a resposta vem sempre do servidor.
// A última página vista fica no cache só para o caso offline; sem ela, o shell
// já conhecido mantém o app abrindo. Não há cópia no pré-cache.
function isAuthPath(pathname) {
  return pathname === '/login' || pathname === '/primeira-senha';
}

function networkOnlineFirst(request) {
  var key = new URL(request.url).pathname;
  return fetch(request).then(function (response) {
    if (!response || response.status !== 200 || response.redirected) return response;
    return caches.open(CACHE_NAME).then(function (cache) {
      return cache.put(key, response.clone()).catch(function () {});
    }).then(function () { return response; });
  }, function (error) {
    return caches.open(CACHE_NAME).then(function (cache) {
      return cache.match(key).then(function (page) {
        return page || cache.match('/');
      });
    }).then(function (fallback) {
      if (!fallback) throw error;
      return cachedShell(fallback);
    });
  });
}

function staleWhileRevalidate(request, fresh, event) {
  // Chave por pathname (ignora query string): o app-shell HTML é idêntico por rota
  // independentemente de `?standalone=true`/`?month=…` (dados vêm via /api/* no JS),
  // então isso garante que o launch do PWA sempre acerte o shell pré-cacheado.
  var key = new URL(request.url).pathname;
  return caches.open(CACHE_NAME).then(function (cache) {
    return cache.match(key).then(function (cached) {
      var fetchPromise = fetch(request).then(function (networkResponse) {
        // Uma sessão expirada faz as rotas do shell responderem 302 → /login. Uma
        // resposta redirecionada nunca pode ser cacheada nem servida para uma
        // navegação (o browser rejeita com "redirected response... not follow"),
        // então nesse caso caímos para o shell já cacheado em vez de propagar a
        // página de login redirecionada.
        if (networkResponse && networkResponse.status === 200 && !networkResponse.redirected) {
          return cache.put(key, networkResponse.clone()).catch(function () {}).then(function () { return networkResponse; });
        }
        // Sem HTML fresco válido, o shell conhecido ainda permite consulta
        // offline. O bypass não autoriza guardar redirects de autenticação.
        return cache.match('/').then(function (fb) {
          return fb ? cachedShell(fb) : networkResponse;
        });
      }).catch(function () {
        if (cached) return cachedShell(cached);
        return cache.match('/').then(function (fb) {
          if (fb) return cachedShell(fb);
          return cache.match('/login').then(cachedShell);
        });
      });
      // O worker pode dormir logo após entregar o cache; a atualização precisa
      // continuar viva até a resposta nova ser guardada.
      if (event && event.waitUntil) event.waitUntil(fetchPromise.then(function () {}));
      // Marca somente a cópia servida. O HTML fresco mantém a autoridade do
      // servidor; a cópia usa o espelho confirmado no bootstrap do navegador.
      return cached && !fresh ? cachedShell(cached) : fetchPromise;
    });
  });
}

function cachedShell(response) {
  if (!response) return response;
  return response.text().then(function (html) {
    var headers = new Headers(response.headers);
    // O corpo reescrito já não tem o tamanho/encoding da resposta HTTP original.
    headers.delete('Content-Length');
    headers.delete('Content-Encoding');
    return new Response(html.replace(/<html\b/, '<html data-cached-shell="true"'), {
      status: response.status, statusText: response.statusText, headers: headers,
    });
  });
}

function cacheFirst(request) {
  return caches.open(CACHE_NAME).then(function (cache) {
    return cache.match(request).then(function (cached) {
      if (cached) return cached;
      return fetch(request).then(function (response) {
        if (response && response.status === 200 && !response.redirected) {
          cache.put(request, response.clone());
        }
        return response;
      }).catch(function () {
        // `ignoreSearch` existe para reencontrar asset versionado (`?v=`) quando
        // a versão mudou, e para URL sem query. Manifest localizado carrega
        // `?locale=` e NÃO pode cair no manifesto do outro idioma.
        var url = new URL(request.url);
        if (url.search && !url.searchParams.has('v')) return undefined;
        return cache.match(request, { ignoreSearch: true });
      });
    });
  });
}
