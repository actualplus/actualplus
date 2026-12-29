'use strict';
// @ts-check
/* global location */

/**
 * http.js — chamadas de rede do front, num só lugar.
 *
 * Cada tela copiava o seu `request()` (geração + AbortController) ou um
 * `fetch` seguido de `if (r.status === 401) location.href = '/login'`. As
 * cópias divergiram: Configuração, Setup, Regras de importação, Pergunte e as
 * telas de integração (Captura, Amazon, MCP, Mercado Livre) não tratavam a
 * sessão vencida e mostravam erro genérico em vez do login.
 *
 * - `apiFetch`: o `fetch` com a sessão vencida tratada e, nas leituras
 *   (GET/HEAD), prazo que vale até o corpo terminar. Devolve a `Response`,
 *   ou `null` quando era 401 (a página já está indo ao login; quem chama
 *   apenas sai).
 * - `apiJson` / `apiPost`: devolvem o corpo JSON. 401 vai ao login e lança
 *   `AbortError` (as telas já ignoram esse erro em silêncio). Resposta
 *   obsoleta (`isCurrent() === false` ao chegar) também vira `AbortError`.
 *   Falha vira `ApiError` com `status`, `code`, `apiError` e `body`.
 */

/** Falha de uma chamada à API. `message` é o `error`, senão o `code`, senão `unknown`. */
class ApiError extends Error {
  /** @param {string} message @param {{ status?: number, body?: any }} [info] */
  constructor(message, info = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = info.status ?? 0;
    this.body = info.body ?? null;
    this.code = info.body?.code;
    this.apiError = info.body?.error;
  }
}

const READ_TIMEOUT_MS = 60000;

/**
 * Toda leitura nasce com prazo, que cobre o corpo: o sinal continua ligado
 * depois dos cabeçalhos, por isso o timer não é desarmado. Escrita não ganha
 * prazo automático — cortar um POST deixa dúvida se gravou.
 * @param {RequestInit & {timeoutMs?: number}} [init]
 *   `timeoutMs`: prazo próprio de uma leitura demorada de propósito.
 * @returns {RequestInit|undefined}
 */
function _withDeadline(init) {
  const method = String(init?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return init;
  const { timeoutMs = READ_TIMEOUT_MS, signal: caller, ...rest } = init || {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs);
  // Em Node (testes), o prazo pendente não segura o processo.
  /** @type {{unref?: () => void}} */ (/** @type {unknown} */ (timer))?.unref?.();
  const cancel = () => { clearTimeout(timer); ctrl.abort(caller?.reason); };
  if (caller?.aborted) cancel();
  else caller?.addEventListener('abort', cancel, { once: true });
  return { ...rest, signal: ctrl.signal };
}

function abortError() { return new DOMException('Aborted', 'AbortError'); }

/**
 * Sessão recusada: passa pela limpeza financeira compartilhada (lib/cache.js)
 * e só redireciona depois que ela termina. Sem cache.js (testes isolados), cai
 * no redirecionamento direto de antes.
 * @returns {Promise<any>}
 */
function sessionExpired() {
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  const handler = g && typeof /** @type {any} */ (g).handleUnauthorized === 'function'
    ? /** @type {any} */ (g).handleUnauthorized
    : g && typeof /** @type {any} */ (g)._handleUnauthorized === 'function'
      ? /** @type {any} */ (g)._handleUnauthorized : null;
  if (!handler) {
    location.href = '/login';
    return Promise.resolve(null);
  }
  try {
    return Promise.resolve(handler()).catch(() => {
      location.href = '/login';
      return null;
    });
  } catch {
    location.href = '/login';
    return Promise.resolve(null);
  }
}

/**
 * 401 só é recusa de sessão no cliente autenticado; formulários de login e a
 * rota de Bearer da captura têm autenticação própria.
 * @param {string} url @param {RequestInit} [init]
 */
function _isSessionRefusal(url, init) {
  if (init && /** @type {any} */ (init).allowUnauthorized === true) return false;
  let pathname = String(url || '');
  try { pathname = new URL(pathname, 'http://local').pathname; }
  catch { pathname = pathname.split('?')[0].split('#')[0]; }
  return !(pathname === '/login' || pathname === '/primeira-senha'
    || pathname === '/api/captura' || pathname.startsWith('/api/captura/'));
}

/**
 * @param {string} url @param {RequestInit & {timeoutMs?: number}} [init]
 * @returns {Promise<Response|null>} `null`: sessão vencida, redirecionando.
 */
async function apiFetch(url, init) {
  const response = await fetch(url, _withDeadline(init));
  if (response && response.status === 401 && _isSessionRefusal(url, init)) {
    await sessionExpired();
    return null;
  }
  return response;
}

/**
 * @param {string} url
 * @param {{ method?: string, body?: any, signal?: AbortSignal, isCurrent?: () => boolean,
 *           requireOk?: boolean, allowUnauthorized?: boolean, headers?: Record<string, string>,
 *           cache?: RequestCache }} [opts]
 *   `body`: serializado como JSON. `isCurrent`: devolve false quando uma chamada
 *   mais nova tomou o lugar (a resposta é descartada). `requireOk`: também exige
 *   `body.ok` verdadeiro. `allowUnauthorized`: devolve o 401 como erro comum
 *   (formulário/autenticação própria) sem invalidar a sessão do app.
 * @returns {Promise<any>}
 */
async function apiJson(url, opts = {}) {
  /** @type {RequestInit} */
  const init = { method: opts.method || 'GET' };
  if (opts.signal) init.signal = opts.signal;
  if (opts.cache) init.cache = opts.cache;
  if (opts.allowUnauthorized) /** @type {any} */ (init).allowUnauthorized = true;
  if (opts.headers) init.headers = { ...opts.headers };
  if (opts.body !== undefined && init.method !== 'GET') {
    init.headers = { 'Content-Type': 'application/json', ...init.headers };
    init.body = JSON.stringify(opts.body);
  }
  const response = await apiFetch(url, init);
  if (!response) throw abortError();
  const body = await response.json().catch(() => null);
  if (opts.signal?.aborted || (opts.isCurrent && !opts.isCurrent())) throw abortError();
  // Corpo que não terminou ou não é JSON não é resposta, nem com status 200.
  if (!response.ok || body === null || (opts.requireOk && !body.ok)) {
    throw new ApiError(body?.error || body?.code || (body === null ? 'invalid-response' : 'unknown'), { status: response.status, body });
  }
  return body;
}

/** @param {string} url @param {any} [body] @param {Parameters<typeof apiJson>[1]} [opts] */
function apiPost(url, body, opts = {}) {
  return apiJson(url, { ...opts, method: 'POST', body: body === undefined ? undefined : body });
}

if (typeof module === 'object' && module.exports) module.exports = { apiFetch, apiJson, apiPost, sessionExpired, ApiError };
