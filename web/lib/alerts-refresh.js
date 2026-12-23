/* alerts-refresh.js — toda gravação em /api recarrega o sino de alertas. */
/* O sino (web/alertas.js) vive no chrome e guarda a última leitura. Em vez de
   cada tela lembrar de avisá-lo depois de gravar, o aviso mora aqui, no fetch
   por onde passam todos os helpers (cachedFetch, fetchWithTimeout, requestJson
   e chamadas diretas). Assim uma tela nova já nasce coberta. */
(function () {
'use strict';
// @ts-check

/** Métodos que gravam. Leitura (GET/HEAD) só consulta: não muda o que há a avisar. */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Gatilhos de sincronização assíncrona: o 2xx só diz que o trabalho foi aceito.
 *  O desfecho chega depois, por `app:sync-complete` (sucesso) ou pelo aviso da
 *  falha — recarregar no aceite mostraria o retrato de antes da sincronização. */
const DEFERRED_WRITES = new Set([
  '/api/force-sync',
  '/api/import-account',
  '/api/download-budget',
]);

/** @param {any} input @param {RequestInit|undefined} init @returns {string} */
function _method(input, init) {
  if (init && typeof init.method === 'string') return init.method.toUpperCase();
  if (input && typeof input.method === 'string') return String(input.method).toUpperCase();
  return 'GET';
}

/** @param {any} input @returns {string} */
function _url(input) {
  if (typeof input === 'string') return input;
  if (input && typeof input.url === 'string') return input.url;
  return String(input);
}

/** Caminho sem query/hash, para casar tanto URL relativa quanto absoluta.
 * @param {string} url @returns {string} */
function _path(url) {
  try {
    return new URL(url, location.href).pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

/** @param {string} path @returns {boolean} */
function _needsRefresh(path) {
  if (!path.startsWith('/api/') || path === '/api/alertas') return false;
  // Marcar como lida e registrar um aviso local não mudam o retrato ativo do
  // sino: recarregá-lo criaria um laço de pedidos a cada toast.
  if (path === '/api/notificacoes' || path.startsWith('/api/notificacoes/')) return false;
  return !DEFERRED_WRITES.has(path);
}

const nativeFetch = window.fetch.bind(window);

window.fetch = function (input, init) {
  const response = nativeFetch(input, init);
  if (WRITE_METHODS.has(_method(input, init)) && _needsRefresh(_path(_url(input)))) {
    // Só a resposta 2xx confirma a gravação; erro de rede e 4xx/5xx seguem o
    // caminho de erro de quem chamou, que avisa o sino quando for o caso.
    response.then(function (res) {
      if (res && res.ok) window.dispatchEvent(new CustomEvent('app:alerts-refresh'));
    }, function () { /* a falha é tratada por quem pediu */ });
  }
  return response;
};
})();
