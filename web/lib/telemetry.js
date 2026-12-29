/* telemetry.js — o que este aparelho sente do servidor, em números. */
'use strict';
// @ts-check
/* global todayMonth, serverReachable */

/**
 * Junta, por rota, o tempo total de cada `/api/*` e quanto dele é rede (total
 * menos o `Server-Timing` que o servidor manda), se a conexão era nova e o
 * protocolo; quantas vezes o cache serviu; quanto a tela levou até ter dados;
 * por quanto tempo, com o app à vista, o servidor esteve fora de alcance; e se a
 * sonda de alcance (`/api/health`) abriu conexão nova e quanto ela custou — na
 * volta ao app é a sonda que paga o handshake, e as rotas chegam reaproveitando.
 *
 * O lote vai a `POST /api/telemetry` ao esconder o app e a cada 5 min, e só
 * com o servidor ao alcance — fora, fica guardado e sai na volta. O servidor
 * (daemon/telemetry.js) aceita só esta forma; as faixas do histograma e a
 * chave de rota são as mesmas de lá (`tests/telemetry.test.js` compara).
 */

var TELEMETRY_BUCKETS_MS = [25, 50, 100, 200, 300, 500, 750, 1000, 1500, 2500, 5000];
var TELEMETRY_STORE_KEY = 'actualplus-telemetry';
var TELEMETRY_SEND_MS = 5 * 60 * 1000;
var TELEMETRY_UNTIMED = ['/api/health', '/api/logs', '/api/telemetry', '/api/trigger-status'];
var TELEMETRY_PROBE = '/api/health';

function _telEmptyProbe() {
  return { newConn: 0, reused: 0, connect: _telHist() };
}

/** @returns {any} */
function _telEmpty() {
  return {
    client: {}, cache: {}, paint: {}, reach: { outages: 0, outageMs: 0, maxOutageMs: 0 },
    probe: _telEmptyProbe(),
  };
}

function _telHist() {
  var hist = TELEMETRY_BUCKETS_MS.map(function () { return 0; }).concat([0]);
  return { n: 0, sumMs: 0, maxMs: 0, hist: hist };
}

/** @param {{n: number, sumMs: number, maxMs: number, hist: number[]}} h @param {number} ms */
function _telAdd(h, ms) {
  var v = Math.max(0, Math.round(ms));
  var i = TELEMETRY_BUCKETS_MS.findIndex(function (limit) { return v <= limit; });
  h.hist[i < 0 ? TELEMETRY_BUCKETS_MS.length : i]++;
  h.n++;
  h.sumMs += v;
  h.maxMs = Math.max(h.maxMs, v);
}

/** O lote não enviado sobrevive a recarga e a servidor fora. */
function _telLoad() {
  try {
    var v = JSON.parse(localStorage.getItem(TELEMETRY_STORE_KEY) || 'null');
    if (v && v.client && v.cache && v.paint && v.reach) {
      // Lote guardado antes de a sonda ser medida.
      v.probe = v.probe || _telEmptyProbe();
      return v;
    }
  } catch { /* guardado ilegível: recomeça */ }
  return _telEmpty();
}

function _telSave() {
  try { localStorage.setItem(TELEMETRY_STORE_KEY, JSON.stringify(_telBatch)); }
  catch { /* sem armazenamento: o lote vive só nesta página */ }
}

var _telBatch = _telLoad();
/** @type {number|null} início do trecho de queda em curso, com o app à vista */
var _telOutageStart = null;
var _telOutagePaused = false;

/** Os mesmos recortes do servidor (daemon/telemetry.js). */
var TELEMETRY_HORIZONTE_RECORTES = ['seguranca', 'evolucao'];

/**
 * Chave de rota igual à do servidor: o caminho, o recorte conhecido do
 * Horizonte e o mês só como "o corrente" × "outro mês".
 * @param {string} url
 */
function telemetryRoute(url) {
  var u = new URL(url, location.origin);
  var recorte = u.searchParams.get('recorte') || '';
  var route = u.pathname === '/api/horizonte' && TELEMETRY_HORIZONTE_RECORTES.indexOf(recorte) >= 0
    ? u.pathname + '?recorte=' + recorte : u.pathname;
  var month = u.searchParams.get('month');
  return month && month !== todayMonth() ? route + ' · outro mês' : route;
}

/**
 * `cachedFetch` serviu do aparelho (`hit`) ou foi à rede.
 * @param {string} url @param {boolean} hit
 */
// eslint-disable-next-line no-unused-vars -- chamado por lib/cache.js
function telemetryNoteCache(url, hit) {
  var key = telemetryRoute(url);
  var c = _telBatch.cache[key] = _telBatch.cache[key] || { hit: 0, miss: 0 };
  if (hit) c.hit++; else c.miss++;
}

/**
 * Tempo até a tela ter dados, separado por origem.
 * @param {number} ms @param {boolean} fromCache
 */
// eslint-disable-next-line no-unused-vars -- chamado por lib/page.js
function telemetryNotePaint(ms, fromCache) {
  var page = location.pathname;
  if (!/^\/[a-z-]{0,30}$/.test(page)) return;
  var p = _telBatch.paint[page] = _telBatch.paint[page] || { cache: _telHist(), net: _telHist() };
  _telAdd(fromCache ? p.cache : p.net, ms);
}

/**
 * A sonda não tem `Server-Timing` nem é tela: entra só como conexão nova ×
 * reaproveitada e, nas novas, o tempo de TCP + TLS.
 * @param {PerformanceResourceTiming} entry
 */
function _telProbe(entry) {
  // Sonda que falhou (fora de alcance, teto de espera) não tem conexão a contar.
  if (!(entry.responseStart > 0)) return;
  var p = _telBatch.probe;
  if (entry.connectEnd > entry.connectStart) {
    p.newConn++;
    _telAdd(p.connect, entry.connectEnd - entry.connectStart);
  } else {
    p.reused++;
  }
}

/** @param {PerformanceResourceTiming} entry */
function _telResource(entry) {
  var u = new URL(entry.name);
  if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) return;
  if (u.pathname === TELEMETRY_PROBE) { _telProbe(entry); return; }
  if (TELEMETRY_UNTIMED.indexOf(u.pathname) >= 0) return;
  // Sem `Server-Timing` não há como separar rede de servidor (erro, rota não medida).
  var server = (entry.serverTiming || []).find(function (s) { return s.name === 'app'; });
  if (!server) return;
  var key = telemetryRoute(entry.name);
  var r = _telBatch.client[key] = _telBatch.client[key]
    || { total: _telHist(), net: _telHist(), newConn: 0, reused: 0, protocols: {} };
  _telAdd(r.total, entry.duration);
  _telAdd(r.net, entry.duration - server.duration);
  if (entry.connectEnd > entry.connectStart) r.newConn++; else r.reused++;
  var proto = /^[a-z0-9./-]{1,16}$/.test(entry.nextHopProtocol)
    ? entry.nextHopProtocol : 'desconhecido';
  if (r.protocols[proto] !== undefined || Object.keys(r.protocols).length < 6) {
    r.protocols[proto] = (r.protocols[proto] || 0) + 1;
  }
}

function _telCloseOutage() {
  if (_telOutageStart === null) return;
  var ms = Date.now() - _telOutageStart;
  _telBatch.reach.outageMs += ms;
  _telBatch.reach.maxOutageMs = Math.max(_telBatch.reach.maxOutageMs, ms);
  _telOutageStart = null;
}

/** @param {Event} e */
function _telOnServer(e) {
  var online = /** @type {CustomEvent} */ (e).detail.state === 'online';
  if (online) {
    _telCloseOutage();
    _telOutagePaused = false;
    _telSend();
  } else if (_telOutageStart === null && !_telOutagePaused) {
    _telBatch.reach.outages++;
    _telOutageStart = Date.now();
  }
}

function _telHasData() {
  var b = _telBatch;
  var chaves = Object.keys(b.client).length + Object.keys(b.cache).length
    + Object.keys(b.paint).length;
  return chaves > 0
    || b.reach.outages > 0 || b.reach.outageMs > 0
    || b.probe.newConn > 0 || b.probe.reused > 0;
}

/** Tipo deste aparelho, na mesma chave que o cartão Desempenho do Sobre lê. */
function telemetryDevice() {
  var ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'iphone';
  if (/Android|Mobile/.test(ua)) return 'outro';
  return 'desktop';
}

/** Envia o lote se há o que enviar e o servidor está ao alcance. */
function _telSend() {
  if (!_telHasData() || !serverReachable()) return;
  var body = JSON.stringify(Object.assign({ device: telemetryDevice() }, _telBatch));
  _telBatch = _telEmpty();
  _telSave();
  // `keepalive`: o envio ao esconder o app sobrevive à página congelar.
  fetch('/api/telemetry', {
    method: 'POST', keepalive: true, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: body,
  }).catch(function () { /* perdido: telemetria não insiste */ });
  // O observador já viu as entradas; o buffer do navegador não precisa delas.
  performance.clearResourceTimings();
}

function _telOnVisibility() {
  if (document.visibilityState === 'hidden') {
    // Com o app escondido o iOS congela a página: o tempo fora de vista não conta.
    if (_telOutageStart !== null) { _telCloseOutage(); _telOutagePaused = true; }
    _telSend();
    _telSave();
    return;
  }
  if (_telOutagePaused && !serverReachable()) _telOutageStart = Date.now();
  else _telOutagePaused = false;
}

if (typeof window !== 'undefined' && typeof PerformanceObserver !== 'undefined') {
  new PerformanceObserver(function (list) {
    list.getEntries().forEach(function (entry) {
      _telResource(/** @type {PerformanceResourceTiming} */ (entry));
    });
  }).observe({ type: 'resource', buffered: true });
  window.addEventListener('app:server', _telOnServer);
  document.addEventListener('visibilitychange', _telOnVisibility);
  window.addEventListener('pagehide', _telSave);
  setInterval(function () {
    if (document.visibilityState === 'visible') _telSend();
  }, TELEMETRY_SEND_MS);
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    TELEMETRY_BUCKETS_MS: TELEMETRY_BUCKETS_MS,
    TELEMETRY_UNTIMED: TELEMETRY_UNTIMED,
    telemetryRoute: telemetryRoute,
  };
}
