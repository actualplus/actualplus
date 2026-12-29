/* cache.js — IndexedDB cache for API responses. Stale-while-revalidate. */
'use strict';
// @ts-check

var DB_NAME = 'actualplus-cache';
var DB_VERSION = 1;
var STORE_NAME = 'api-responses';

var CHANNEL_NAME = 'actualplus-cache';
var GENERATION_KEY = 'actualplus-cache-generation';
var LOGOUT_KEY = 'actualplus-cache-logout';
var _logoutAtLoad = _readLogout();
var _logoutStopped = _logoutAtLoad.startsWith('pending:');
/** Limpeza interrompida em retomada nesta carga; as buscas esperam ela. */
/** @type {Promise<void>|null} */
var _recovery = null;

var _db = null;
var _financialCacheGeneration = 0;
/** @type {BroadcastChannel|null} */
var _channel = null;
/** Recusa de sessão em andamento/concluída: uma limpeza e um redirecionamento por aba. */
/** @type {Promise<null>|null} */
var _unauthorizedPromise = null;
var _unauthorizedDone = false;

/** Aborta os pedidos de cache pendentes (inclusive os de outra aba em logout). */
function _abortPendingRequests() {
  if (!_pending) return;
  _pending.forEach(function (ctrl) { try { ctrl.abort(); } catch { /* já liquidou */ } });
}

function _readLogout() {
  try { return localStorage.getItem(LOGOUT_KEY) || ''; }
  catch { return ''; }
}

/** `pending:<token>` só vira `done:<token>`; qualquer outro valor fica como está. */
function _doneMarker(marker) {
  return marker.startsWith('pending:') ? 'done:' + marker.slice('pending:'.length) : marker;
}

function _cacheStopped() {
  return _logoutStopped || _readLogout() !== _logoutAtLoad;
}

function _closeCacheDB() {
  if (_db) _db.close();
  _db = null;
}

function _stopCacheForLogout() {
  _logoutStopped = true;
  _financialCacheGeneration++;
  _closeCacheDB();
}

/** Exclusão local confirmada (`done:`): o cache pode voltar a funcionar. */
function _liftCacheBlock() {
  _logoutAtLoad = _readLogout();
  _logoutStopped = false;
  _financialCacheGeneration++;
  _closeCacheDB();
}

function _onRemoteInvalidation() {
  _financialCacheGeneration++;
}

/**
 * Outra aba invalidou o cache: a resposta pendente aqui, anterior à edição,
 * não pode repovoar o IndexedDB compartilhado. BroadcastChannel quando existe;
 * senão o evento `storage` de uma chave de geração. Sem nenhum dos dois (Node
 * dos testes) a invalidação segue só local.
 */
function _listenForRemoteInvalidation() {
  if (typeof BroadcastChannel === 'function') {
    _channel = new BroadcastChannel(CHANNEL_NAME);
    _channel.onmessage = function (e) {
      if (e.data?.type === 'logout') _stopCacheForLogout();
      else _onRemoteInvalidation();
    };
    // No Node, um canal aberto manteria o processo vivo.
    if (typeof (/** @type {any} */ (_channel)).unref === 'function') /** @type {any} */ (_channel).unref();
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', function (e) {
      if (e.key === LOGOUT_KEY && _readLogout() !== _logoutAtLoad) _stopCacheForLogout();
      if (!_channel && e.key === GENERATION_KEY) _onRemoteInvalidation();
    });
  }
}

function _broadcastInvalidation() {
  if (_channel) {
    _channel.postMessage({ type: 'invalidate' });
    return;
  }
  try {
    // Valor sempre novo: o evento `storage` só dispara quando a chave muda.
    localStorage.setItem(GENERATION_KEY, Date.now() + ':' + Math.random());
  } catch { /* Sem localStorage a invalidação fica só nesta aba. */ }
}

/**
 * Aba fechada no meio do logout, ou POST de logout que falhou, deixam
 * `pending:` no aparelho. A próxima carga retoma a exclusão local idempotente
 * em vez de ficar sem cache para sempre. O cache só volta a funcionar com o
 * IndexedDB confirmando a exclusão; a sessão nova (login já feito, ou sessão
 * que o servidor não encerrou) segue intacta, sem redirecionamento.
 * @returns {Promise<void>}
 */
function _resumePendingLogout() {
  var marker = _readLogout();
  if (!marker.startsWith('pending:')) return Promise.resolve();
  if (_recovery) return _recovery;
  _stopCacheForLogout();
  var work = _clearLocalData(marker).then(function () {
    // Outra aba pode ter iniciado um logout mais novo durante a retomada.
    if (_readLogout() !== _doneMarker(marker)) return;
    _liftCacheBlock();
  }, function () {
    // Exclusão não confirmada: o cache continua bloqueado, sem repovoar a
    // sessão anterior. Uma nova tentativa vem na próxima carga ou reconexão.
  });
  _recovery = work;
  work.then(function () { if (_recovery === work) _recovery = null; });
  return work;
}

_listenForRemoteInvalidation();
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', function () {
    if (_readLogout().startsWith('pending:')) _resumePendingLogout();
  });
}
_resumePendingLogout();

function _openDB() {
  if (_cacheStopped()) return Promise.reject(new Error('Cache encerrado'));
  if (_db) return Promise.resolve(_db);
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = function (e) {
      var db = /** @type {IDBDatabase} */ (/** @type {IDBOpenDBRequest} */ (e.target).result);
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        var store = db.createObjectStore(STORE_NAME, { keyPath: 'url' });
        store.createIndex('timestamp', 'timestamp', { unique: false });
      }
    };
    req.onsuccess = function (e) {
      var db = /** @type {IDBDatabase} */ (/** @type {IDBOpenDBRequest} */ (e.target).result);
      if (_cacheStopped()) {
        db.close();
        reject(new Error('Cache encerrado'));
        return;
      }
      _db = db;
      db.onclose = function () { if (_db === db) _db = null; };
      db.onversionchange = function (event) {
        db.close();
        if (_db === db) _db = null;
        if (event.newVersion === null) _stopCacheForLogout();
      };
      resolve(db);
    };
    req.onerror = function (e) {
      reject(/** @type {IDBOpenDBRequest} */ (e.target).error);
    };
    req.onblocked = function () {
      reject(new Error('IndexedDB blocked'));
    };
  });
}

function _get(url) {
  return _openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_NAME, 'readonly');
      var store = tx.objectStore(STORE_NAME);
      var req = store.get(url);
      req.onsuccess = function () { resolve(req.result || null); };
      req.onerror = function () { reject(req.error); };
    });
  });
}

/**
 * @param {string} url
 * @param {any} data
 * @param {string|null} [etag] versão que o servidor deu a este dado; volta no
 *   `If-None-Match` da revalidação
 * @param {number} [generation] geração em que o dado foi pedido; se uma
 *   invalidação veio enquanto o IndexedDB abria, nada é gravado
 */
function _put(url, data, etag, generation) {
  if (_staleCacheWrite(generation)) return Promise.resolve();
  var record = { url: url, data: data, timestamp: Date.now(), etag: etag || null };
  return _openDB().then(function (db) {
    if (_staleCacheWrite(generation)) return undefined;
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_NAME, 'readwrite');
      var store = tx.objectStore(STORE_NAME);
      try {
        var req = store.put(record);
        req.onsuccess = function () { resolve(); };
        req.onerror = function () {
          if (req.error && req.error.name === 'QuotaExceededError') {
            _evictAndRetry(record, generation).then(resolve, reject);
          } else {
            reject(req.error);
          }
        };
      } catch (e) {
        if (e.name === 'QuotaExceededError') {
          _evictAndRetry(record, generation).then(resolve, reject);
        } else {
          reject(e);
        }
      }
    });
  });
}

/** @param {number} [generation] */
function _staleCacheWrite(generation) {
  return _cacheStopped() || (generation !== undefined && generation !== _financialCacheGeneration);
}

function _evictAndRetry(record, generation) {
  return _openDB().then(function (db) {
    if (_staleCacheWrite(generation)) return undefined;
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_NAME, 'readwrite');
      var store = tx.objectStore(STORE_NAME);
      var index = store.index('timestamp');
      var cursorReq = index.openCursor(null, 'next');
      var count = 0;
      var maxEvict = 20;
      cursorReq.onsuccess = function (e) {
        var cursor = /** @type {IDBCursorWithValue} */ (/** @type {IDBRequest} */ (e.target).result);
        if (cursor && count < maxEvict) {
          cursor.delete();
          count++;
          cursor.continue();
        } else {
          try {
            var retry = store.put(record);
            retry.onsuccess = function () { resolve(); };
            retry.onerror = function () { reject(retry.error); };
          } catch (e2) { reject(e2); }
        }
      };
      cursorReq.onerror = function () { reject(cursorReq.error); };
    });
  });
}

/**
 * Buscas sem cache esperando a rede. Quando a sonda declara o servidor fora de
 * alcance, elas são abortadas: sem isso a tela fica no carregando até o
 * TCP desistir, porque o endereço da VPN costuma pendurar a conexão, não recusá-la.
 * @type {Set<AbortController>}
 */
var _pending = new Set();
var SLOW_FETCH_MS = 5000;
/** Com o servidor respondendo à sonda, um pedido mudo ainda tem prazo. */
var FETCH_TIMEOUT_MS = 60000;

if (typeof window !== 'undefined') {
  window.addEventListener('app:server', function (e) {
    if (/** @type {CustomEvent} */ (e).detail.state === 'online') return;
    _pending.forEach(function (ctrl) { ctrl.abort(); });
  });
}

/**
 * Mesma regra de `daemon/http.js`: agenda incompleta, bloco indisponível ou
 * série auxiliar fora do ar. A resposta serve para a tela, mas não para
 * apagar a última cópia completa guardada no aparelho.
 * @param {any} data
 * @returns {boolean}
 */
function _isPartialPayload(data) {
  return !!data && (data.agendaIncomplete === true || data.incomplete === true
    || (Array.isArray(data.unavailableBlocks) && data.unavailableBlocks.length > 0));
}

/**
 * O banner offline mostra este carimbo como o horário dos dados financeiros.
 * Estrutura de página (`/api/page/*`) não é dado financeiro.
 * @param {string} url
 */
function _noteLastSync(url) {
  if (url.startsWith('/api/') && !url.startsWith('/api/page/')) {
    localStorage.setItem('actualplus-last-sync', Date.now().toString());
  }
}

/**
 * Guarda a resposta no IndexedDB sem deixar uma parcial passar por cima de uma
 * cópia completa. Sem nenhuma cópia, a parcial ainda vale para o offline.
 * @param {string} url @param {any} data @param {string|null} etag
 * @param {number} generation
 * @returns {Promise<void>}
 */
async function _storeResponse(url, data, etag, generation) {
  if (/^\/api\/contas(?:\?|$)/.test(url) && data?.unavailableBlocks?.includes('debts')) return;
  if (_isPartialPayload(data) && generation === _financialCacheGeneration) {
    var guardada = await _get(url).catch(function () { return null; });
    if (guardada && !_isPartialPayload(guardada.data) && generation === _financialCacheGeneration) return;
  }
  _put(url, data, etag, generation).catch(function () {});
}

/**
 * Sessão vencida ou revogada em outro aparelho: os saldos e lançamentos não
 * podem continuar abrindo offline. Aborta os pedidos pendentes, apaga os dados
 * locais (IndexedDB e Cache Storage), avisa as outras abas pelo canal de
 * invalidação e só então vai ao login. Chamadas concorrentes (boot, cache,
 * cliente HTTP) esperam a mesma limpeza.
 * @returns {Promise<null>}
 */
function _handleUnauthorized() {
  if (_unauthorizedPromise) return _unauthorizedPromise;
  if (_unauthorizedDone) { location.href = '/login'; return Promise.resolve(null); }
  _unauthorizedPromise = (async function () {
    _abortPendingRequests();
    _financialCacheGeneration++;
    _broadcastInvalidation();
    if (_readLogout().startsWith('pending:')) {
      // Outra aba já registrou o logout: conclui o mesmo marcador em vez de
      // disputar a exclusão do IndexedDB com um token novo.
      try { await _resumePendingLogout(); } catch { /* o login não espera a limpeza */ }
      _stopCacheForLogout();
    } else {
      try { await clearLocalData(); } catch { /* o login não espera a limpeza */ }
    }
    _unauthorizedDone = true;
    location.href = '/login';
    return null;
  })();
  return _unauthorizedPromise;
}

/**
 * Conta à telemetria (web/lib/telemetry.js) se o aparelho serviu do cache.
 * Ausente nos harnesses de Node, que carregam este arquivo sozinho.
 * @param {string} url @param {boolean} hit
 */
function _noteCache(url, hit) {
  if (typeof telemetryNoteCache === 'function') telemetryNoteCache(url, hit);
}

/**
 * `fetch` que conta ao estado de alcance o que aconteceu: resposta (qualquer
 * status) prova o servidor; falha de rede só pede uma sonda — uma requisição
 * que caiu não prova queda.
 * @param {string} url
 * @param {AbortSignal} [signal]
 * @param {string|null} [etag] versão guardada: com ela o servidor responde 304
 *   sem corpo quando nada mudou
 * @returns {Promise<Response>}
 */
async function _fetchServer(url, signal, etag) {
  /** @type {RequestInit} */
  var init = {};
  if (signal) init.signal = signal;
  /** @type {Record<string, string>} */
  var headers = {};
  if (etag) headers['If-None-Match'] = etag;
  if (url.startsWith('/api/page/') && typeof /** @type {any} */ (globalThis).Locale?.pageHtml === 'function') headers['X-Page-Template'] = '1';
  init.headers = headers;
  try {
    var res = await fetch(url, init);
    noteServerResponse();
    return res;
  } catch (e) {
    probeServer();
    throw e;
  }
}

/**
 * @template {import('../data-contract').CacheUrl} Url
 * @param {Url} url
 * @param {import('../data-contract').CacheOptions<import('../data-contract').DataResponse<Url>>} [opts]
 *   `revalidate: false` (pré-carregamento): com cópia guardada não vai à rede.
 *   `usable`: o guardado só serve se passar — senão, com o servidor ao alcance,
 *   vai à rede. Fora de alcance o guardado serve sempre: o banner já diz a data.
 * @returns {Promise<{ data: import('../data-contract').DataResponse<Url>|null, fromCache: boolean }>}
 */
// eslint-disable-next-line no-unused-vars -- global de classic script: chamado por dashboard/contas/plano/relatorios via <script src>
async function cachedFetch(url, opts) {
  // Logout interrompido: nenhuma leitura antes da exclusão local confirmar.
  if (_recovery) await _recovery;
  if (_cacheStopped()) return { data: null, fromCache: false };
  opts = opts || {};
  var generation = _financialCacheGeneration;

  /** @type {{ data: any } | null} */
  var cached = null;
  try {
    cached = await _get(url);
    if (_staleCacheWrite(generation)) return { data: null, fromCache: false };
    var vencido = cached && opts.usable && !opts.usable(cached.data) && serverReachable();
    if (cached && !vencido) {
      _noteCache(url, true);
      if (serverReachable() && opts.revalidate !== false) _revalidate(url, cached, opts.onUpdate);
      return { data: cached.data, fromCache: true };
    }
  } catch { /* IDB unavailable, fall through to network */ }

  if (_cacheStopped()) return { data: null, fromCache: false };
  _noteCache(url, false);
  var shared = _inflightFetches.get(url);
  var joined = !!shared && shared.generation === generation;
  if (!joined) {
    shared = { generation: generation, promise: _fetchAndStore(url, generation) };
    _inflightFetches.set(url, shared);
    var release = function () { if (_inflightFetches.get(url) === shared) _inflightFetches.delete(url); };
    shared.promise.then(release, release);
  }
  try {
    var result = await shared.promise;
  } catch (e) {
    // O guardado recusado por `usable` ainda é melhor que nada com o servidor fora.
    if (cached && e instanceof Error && e.message === 'OFFLINE_NO_CACHE') return { data: cached.data, fromCache: true };
    throw e;
  }
  // Cada consumidor recebe a sua cópia: uma página que altera o resultado não
  // mexe no que a outra leu.
  return joined && result.data ? { data: JSON.parse(JSON.stringify(result.data)), fromCache: false } : result;
}

/**
 * Busca de rede em andamento por URL, compartilhada entre quem pede junto
 * (prefetch e página, duas páginas) com o cache frio. A geração financeira
 * separa buscas de antes e depois de uma edição.
 * @type {Map<string, {generation: number, promise: Promise<{ data: any, fromCache: boolean }>}>}
 */
var _inflightFetches = new Map();

/**
 * Parte de rede do cachedFetch: busca, guarda no IDB e devolve o resultado.
 * Fora de alcance e sem resposta, lança `OFFLINE_NO_CACHE`.
 * @param {string} url
 * @param {number} generation geração financeira em que o pedido começou
 * @returns {Promise<{ data: any, fromCache: boolean }>}
 */
async function _fetchAndStore(url, generation) {
  var ctrl = new AbortController();
  _pending.add(ctrl);
  // Busca que demora pergunta pelo servidor; já fora de alcance, pergunta na hora
  // (nenhuma transição viria abortá-la).
  var guard = setTimeout(function () {
    probeServer().then(function (state) { if (state !== 'online') ctrl.abort(); });
  }, serverReachable() ? SLOW_FETCH_MS : 0);
  var deadline = setTimeout(function () {
    ctrl.abort(new DOMException('timeout', 'TimeoutError'));
  }, FETCH_TIMEOUT_MS);
  /** @type {Response|undefined} */
  var res;
  // O prazo vale até o corpo terminar: cabeçalhos recebidos não são resposta.
  try {
    try {
      res = await _fetchServer(url, ctrl.signal);
    } finally {
      clearTimeout(guard);
      _pending.delete(ctrl);
    }
    return await _readResponse(url, res, generation, ctrl.signal);
  } catch (e) {
    // Corpo recebido e inválido (ou status de erro) é falha deste pedido.
    if (res && !ctrl.signal.aborted) throw e;
    // Sem cache e sem resposta: a sonda decide se é o servidor fora (estado
    // offline na tela) ou uma falha desta requisição (erro com "Tentar de novo").
    // Abortada pela sonda, a resposta já está dada — não pergunta de novo.
    var fora = !serverReachable() || await probeServer() !== 'online';
    if (fora) throw new Error('OFFLINE_NO_CACHE');
    // Cortado no meio do corpo, o navegador diz só AbortError: vale o motivo do abort.
    throw ctrl.signal.aborted ? ctrl.signal.reason : e;
  } finally {
    clearTimeout(deadline);
  }
}

/**
 * Lê a resposta de rede do cachedFetch e guarda no IDB o que veio inteiro.
 * @param {string} url
 * @param {Response} res
 * @param {number} generation
 * @param {AbortSignal} signal abortado quando o prazo vence
 * @returns {ReturnType<typeof _fetchAndStore>}
 */
async function _readResponse(url, res, generation, signal) {
  if (_cacheStopped()) return { data: null, fromCache: false };
  // 401 é sessão vencida: os dados locais saem antes do login.
  if (res.status === 401) {
    await _handleUnauthorized();
    return { data: null, fromCache: false };
  }
  if (!res.ok) {
    // Coded failures are presented in the reader's context and never enter IDB.
    var failure = await res.json().catch(function () {
      if (signal.aborted) throw signal.reason;
      return null;
    });
    if (failure && failure.ok === false && failure.code === 'dataFailed') {
      return { data: { ok: false, code: failure.code, ...(failure.errorKey ? { errorKey: failure.errorKey } : {}) }, fromCache: false };
    }
    throw new Error('HTTP ' + res.status);
  }
  var json = await res.json();
  if (_staleCacheWrite(generation)) return { data: null, fromCache: false };
  _storeResponse(url, json, res.headers.get('ETag'), generation).catch(function () {});
  _noteLastSync(url);
  return { data: json, fromCache: false };
}

/** URLs sendo garantidas agora: dois desenhos seguidos da mesma tela pedem uma vez. */
/** @type {Map<string, Promise<void>>} */
var _ensuring = new Map();

/**
 * Garante a resposta de `url` no aparelho sem ler à toa: o que já está
 * guardado não gera pedido (quem abrir a tela revalida), e com o servidor fora
 * de alcance não há o que buscar. Para aquecer o que o usuário pode abrir em
 * seguida; falha de rede não é erro de ninguém.
 * @param {import('../data-contract').CacheUrl} url
 * @returns {Promise<void>}
 */
// eslint-disable-next-line no-unused-vars -- global de classic script: chamado por lib/page.js
function ensureCached(url) {
  var pending = _ensuring.get(url);
  if (pending) return pending;
  var work = _get(url)
    .then(function (cached) {
      if (cached || !serverReachable()) return undefined;
      return cachedFetch(url).then(function () {});
    })
    // Sem IndexedDB não há onde guardar; sem rede, a sonda de alcance já avisa.
    .catch(function () {})
    .finally(function () { _ensuring.delete(url); });
  _ensuring.set(url, work);
  return work;
}

/**
 * True if two JSON-serializable values are equivalent by content. Used to
 * skip a redundant re-render when a background revalidation returns the same
 * payload that's already on screen (avoids a second, needless DOM/chart
 * re-render right after the page has just painted).
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
function _sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function _parseRevalidationResponse(res) {
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/**
 * Revalidações em andamento por URL, compartilhadas entre quem pede junto
 * (prefetch e página, duas páginas). A promise resolve com o dado novo, ou
 * null quando nada mudou ou a geração financeira mudou no caminho.
 * @type {Map<string, {generation: number, promise: Promise<any>}>}
 */
var _revalidating = new Map();
/** Revalidação de fundo não pode pendurar a URL para sempre: além do prazo, cancela. */
var REVALIDATE_TIMEOUT_MS = 15000;

/**
 * Pede o dado de novo e o guarda no IDB; resolve com o JSON novo (ou null).
 * @param {string} url
 * @param {string|null|undefined} cachedEtag
 * @param {number} generation
 * @returns {Promise<any>}
 */
function _fetchRevalidation(url, cachedEtag, generation) {
  /** @type {string|null} */
  var etag = null;
  var ctrl = new AbortController();
  var guard = setTimeout(function () { ctrl.abort(); }, REVALIDATE_TIMEOUT_MS);
  return _fetchServer(url, ctrl.signal, cachedEtag).then(async function (res) {
    if (_cacheStopped()) return null;
    if (res.status === 401) { await _handleUnauthorized(); return null; }
    if (res.status === 304) {
      _noteLastSync(url);
      return null;
    }
    etag = res.headers.get('ETag');
    return _parseRevalidationResponse(res);
  }).then(function (json) {
    if (!json || _staleCacheWrite(generation)) return null;
    _storeResponse(url, json, etag, generation).catch(function () {});
    _noteLastSync(url);
    return json;
  }).finally(function () { clearTimeout(guard); });
}

/**
 * Busca o dado de novo em segundo plano. Manda a versão guardada: 304 é o
 * servidor confirmando que a tela já está atual — sem corpo, sem parse e sem
 * redesenho. Quem chega durante uma revalidação da mesma URL (mesma geração)
 * se pendura nela, com o seu próprio `onUpdate`.
 * @param {string} url
 * @param {{ data: any, etag?: string|null }} cached
 * @param {((data: any) => void)} [onUpdate]
 */
function _revalidate(url, cached, onUpdate) {
  var generation = _financialCacheGeneration;
  var shared = _revalidating.get(url);
  if (!shared || shared.generation !== generation) {
    var entry = {
      generation: generation,
      promise: _fetchRevalidation(url, cached.etag, generation),
    };
    shared = entry;
    _revalidating.set(url, entry);
    var release = function () { if (_revalidating.get(url) === entry) _revalidating.delete(url); };
    entry.promise.then(release, release);
  }
  if (!onUpdate) {
    shared.promise.catch(function () { /* o banner de alcance já avisa; o cache segue na tela */ });
    return;
  }
  shared.promise.then(function (json) {
    if (json && !_staleCacheWrite(generation) && !_sameJson(json, cached.data)) onUpdate(json);
  }).catch(function () { /* o banner de alcance já avisa; o cache segue na tela */ });
}

/** Toda edição financeira invalida também respostas de outros meses/páginas.
 * A geração impede uma resposta anterior à edição de repovoar o cache. */
async function invalidateFinancialCache() {
  _financialCacheGeneration++;
  _broadcastInvalidation();
  try {
    const db = await _openDB();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).clear();
      transaction.oncomplete = () => resolve(undefined);
      transaction.onerror = () => reject(transaction.error);
    });
  } catch { /* Sem IDB a próxima consulta já vai ao servidor. */ }
  // Toda edição que invalida o cache muda o que o sino avisa (transações sem
  // categoria, holerite, agenda): pede a recarga sem cada chamador lembrar.
  // No Node não há janela: os testes carregam este arquivo sozinho.
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('app:alerts-refresh'));
  }
}

/**
 * Apaga os parciais de páginas que esta versão não tem mais. As que existem são
 * uma entrada por URL, sobrescrita pela versão nova.
 * @param {string[]} keys páginas registradas em `window.Pages`
 * @returns {Promise<void>}
 */
// eslint-disable-next-line no-unused-vars -- global de classic script: chamado por lib/router.js
async function prunePageCache(keys) {
  const atuais = new Set(keys.map(key => '/api/page/' + key));
  try {
    const db = await _openDB();
    const store = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME);
    const req = store.getAllKeys();
    req.onsuccess = () => {
      for (const url of req.result) {
        if (String(url).startsWith('/api/page/') && !atuais.has(String(url))) store.delete(url);
      }
    };
  } catch { /* Sem IDB não há o que limpar. */ }
}

/** @param {(() => void)} [onBlocked] */
function _deleteCacheDB(onBlocked) {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = function () { resolve(undefined); };
    req.onerror = function () { reject(req.error); };
    req.onblocked = function () {
      // O mesmo pedido prossegue quando a última conexão fecha.
      _channel?.postMessage({ type: 'logout' });
      onBlocked?.();
    };
  });
}

/**
 * Exclusão local idempotente de um logout já marcado como `pending:`.
 * Resolve só quando o IndexedDB confirma (`onsuccess`); bloqueada
 * (`onblocked`), as outras abas são avisadas e fecham a conexão, e o mesmo
 * pedido prossegue. Falha de exclusão rejeita e as abas seguem bloqueadas.
 * @param {string} marker o `pending:<token>` que esta limpeza representa
 * @param {{ onBlocked?: () => void, afterClear?: () => Promise<void> }} [opts]
 * @returns {Promise<void>}
 */
async function _clearLocalData(marker, { onBlocked, afterClear } = {}) {
  _stopCacheForLogout();
  _channel?.postMessage({ type: 'logout' });
  await _deleteCacheDB(onBlocked);
  if (typeof caches !== 'undefined') {
    var keys = await caches.keys();
    await Promise.all(keys.map(function (key) { return caches.delete(key); }));
  }
  try { localStorage.removeItem('actualplus-last-sync'); } catch { /* Armazenamento indisponível. */ }
  var afterClearError = null;
  try { await afterClear?.(); } catch (e) { afterClearError = e; }
  // A exclusão local já foi confirmada: falha do logout no servidor não pode
  // deixar o marcador `pending:`, que bloquearia o cache em toda reabertura.
  try {
    if (_readLogout() === marker) localStorage.setItem(LOGOUT_KEY, _doneMarker(marker));
  } catch { /* As abas que receberam o aviso continuam bloqueadas. */ }
  if (afterClearError) throw afterClearError;
}

/**
 * Apaga o cache offline e bloqueia o repovoamento pelas abas da sessão.
 * Resolve só quando a exclusão do IndexedDB confirma (`onsuccess`); bloqueada
 * (`onblocked`), as outras abas são avisadas e fecham a conexão, e o mesmo
 * pedido prossegue. Falha de exclusão rejeita e as abas seguem bloqueadas.
 * @param {{ onBlocked?: () => void, afterClear?: () => Promise<void> }} [opts]
 * @returns {Promise<void>}
 */
// eslint-disable-next-line no-unused-vars -- global de classic script: chamado por sobre.js
async function clearLocalData({ onBlocked, afterClear } = {}) {
  var token = Date.now() + ':' + Math.random();
  var marker = 'pending:' + token;
  try { localStorage.setItem(LOGOUT_KEY, marker); } catch { /* BroadcastChannel ainda fecha as outras abas. */ }
  try {
    await _clearLocalData(marker, { onBlocked, afterClear });
  } catch (e) {
    // Logout do servidor falhou, mas a exclusão local já está confirmada: a
    // sessão atual continua válida e esta aba não pode ficar sem cache.
    if (_readLogout() === _doneMarker(marker)) _liftCacheBlock();
    throw e;
  }
}

// Handler compartilhado: boot.js (que roda antes deste arquivo) e lib/http.js
// encaminham a recusa de sessão para cá e aguardam a limpeza antes do login.
if (typeof window !== 'undefined') {
  var _win = /** @type {any} */ (window);
  _win.handleUnauthorized = _handleUnauthorized;
  _win._handleUnauthorized = _handleUnauthorized;
  if (_win.__actualplusSessionRefused) {
    _win.__actualplusSessionRefused = false;
    _handleUnauthorized();
  }
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    cachedFetch,
    invalidateFinancialCache: invalidateFinancialCache,
    handleUnauthorized: _handleUnauthorized,
    _sameJson: _sameJson,
    _parseRevalidationResponse: _parseRevalidationResponse,
  };
}
