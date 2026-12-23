// @ts-check
'use strict';
const { HOSTS, LIST_PATH, classifyPage, extractOrderCards, isProvedOrderDetail, nextStartIndex, parseOrderDetail } = require('./amazon-parse');
const { parseTransactionsPage, chargeKey } = require('./amazon-transactions-parse');

const ORIGIN = `https://${HOSTS[0]}`;
const LIST_URL = `${ORIGIN}${LIST_PATH}`;
const TRANSACTIONS_URL = `${ORIGIN}/cpe/yourpayments/transactions`;
const TRANSACTION_PAGES = 3;
/** Mesma janela da cobertura de compras (`amazon-coverage.js`), sem carregar o SQLite aqui. */
const WINDOW_DAYS = 60;
const DEFAULT_LIMITS = { pages: 3, details: 3, maxBytes: 4 * 1024 * 1024, requestMs: 15000, totalMs: 60000 };
const MAX_COOKIE = 12288;
const MAX_SESSION_COOKIE = 8192;
const MAX_SESSION_COOKIES = 60;
const MAX_COOKIE_VALUE = 4096;
const MAX_USER_AGENT = 512;
const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const FALLBACK_USER_AGENT = 'Mozilla/5.0 (compatible; ActualPlus)';
const AUTH_COOKIES = new Set(['at-acbbr', 'x-acbbr', 'sess-at-acbbr']);
const LANGUAGE = 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7';
const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7';
const SIMPLE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const ENCODINGS = 'gzip, deflate, br';
const NAVIGATION = { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' };
const NAVIGATION_USER = { ...NAVIGATION, 'Sec-Fetch-User': '?1', 'Upgrade-Insecure-Requests': '1' };
const LOGIN_PATH = /^\/ap\/signin(?:[/?]|$)/;
const CHALLENGE_PATH = /^\/(?:ap\/(?:cvf|challenge)|errors\/validateCaptcha)(?:[/?]|$)/;
const SYNC_BLOCKS = ['AMAZON_SESSION_INVALID', 'AMAZON_VERIFICATION_REQUIRED', 'AMAZON_RATE_LIMITED'];
const STOP_ON_DETAIL = ['AMAZON_VERIFICATION_REQUIRED', 'AMAZON_RATE_LIMITED'];

const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/;

/** Cabeçalhos coerentes com o navegador que criou a sessão; UA desconhecido mantém o comportamento anterior.
 * Cabeçalhos de navegação (Site/Referer) entram na requisição, não aqui.
 * @param {string} userAgent @returns {Record<string, string>} */
function browserHeaders(userAgent) {
  const chrome = /Chrome\/(\d+)/.exec(userAgent);
  if (chrome && !/OPR\//.test(userAgent)) {
    const edge = /Edg\/(\d+)/.exec(userAgent);
    const platform = /Android/.test(userAgent) ? 'Android' : /Windows/.test(userAgent) ? 'Windows'
      : /Macintosh|Mac OS X/.test(userAgent) ? 'macOS' : /Linux/.test(userAgent) ? 'Linux' : null;
    return {
      Accept: BROWSER_ACCEPT, 'Accept-Encoding': ENCODINGS, 'Accept-Language': LANGUAGE,
      'Sec-Ch-Ua': `"Chromium";v="${chrome[1]}", ${edge ? `"Microsoft Edge";v="${edge[1]}"` : `"Google Chrome";v="${chrome[1]}"`}, "Not.A/Brand";v="24"`,
      'Sec-Ch-Ua-Mobile': /Mobile/.test(userAgent) ? '?1' : '?0',
      ...(platform ? { 'Sec-Ch-Ua-Platform': `"${platform}"` } : {}), ...NAVIGATION_USER,
    };
  }
  if (/Firefox\//.test(userAgent)) {
    return { Accept: SIMPLE_ACCEPT, 'Accept-Encoding': ENCODINGS, 'Accept-Language': LANGUAGE, ...NAVIGATION_USER };
  }
  if (/Version\/[\d.]+/.test(userAgent) && /Safari\//.test(userAgent)) {
    return { Accept: SIMPLE_ACCEPT, 'Accept-Encoding': ENCODINGS, 'Accept-Language': LANGUAGE, ...NAVIGATION };
  }
  return { Accept: 'text/html', 'Accept-Language': 'pt-BR,pt;q=0.9' };
}

/** Jar da consulta: atualiza cookies existentes e aceita os novos renovados pela Amazon.
 * `userAgent` é o do navegador que criou a sessão; sem ele, o valor histórico.
 * `referer` é a última página de lista lida, usada só nas requisições seguintes.
 * `blocked` guarda o código do primeiro bloqueio visto (sessão, verificação, 429), independente da cobertura.
 * @param {string} header @param {string} [userAgent] */
function createJar(header, userAgent = FALLBACK_USER_AGENT) {
  return { header, userAgent, changed: false, blocked: null, referer: null };
}

/** Separa `Set-Cookie` sem `getSetCookie`; a vírgula do `Expires` não divide.
 * @param {Headers} headers @returns {string[]} */
function setCookieList(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const raw = headers.get('set-cookie');
  return raw ? raw.split(/,(?=\s*[!#$%&'*+.^_`|~0-9A-Za-z-]+=)/) : [];
}

/** @param {string} line @param {number} now @returns {{name: string, value: string} | null} */
function parseSetCookie(line, now) {
  const [first, ...attrs] = line.split(';').map(part => part.trim());
  const at = first.indexOf('=');
  if (at < 1) return null;
  const name = first.slice(0, at);
  const value = first.slice(at + 1);
  if (!COOKIE_NAME.test(name) || !value || value.length > MAX_COOKIE_VALUE || !COOKIE_VALUE.test(value)) return null;
  for (const attr of attrs) {
    const eq = attr.indexOf('=');
    const key = (eq < 0 ? attr : attr.slice(0, eq)).toLowerCase();
    const val = eq < 0 ? '' : attr.slice(eq + 1).trim();
    if (key === 'domain' && !/^(?:\.?amazon\.com\.br|www\.amazon\.com\.br)$/i.test(val)) return null;
    if (key === 'path' && val !== '/') return null;
    if (key === 'max-age' && !(Number(val) > 0)) return null;
    if (key === 'expires') {
      const time = Date.parse(val);
      if (Number.isNaN(time) || time <= now) return null;
    }
  }
  return { name, value };
}

/** Aplica ao jar as atualizações e os cookies novos de uma resposta aceitável.
 * Limites: valor até 4096 bytes (no parse); cookies existentes renovam até MAX_COOKIE; os novos só entram
 * enquanto o cabeçalho resultante couber em 8 KB e 60 cookies. O novo que não couber é ignorado e as
 * substituições da mesma resposta continuam valendo.
 * @param {{header: string, changed: boolean}} jar @param {Headers} headers @param {number} now */
function applySetCookies(jar, headers, now) {
  const updates = new Map();
  for (const line of setCookieList(headers)) {
    const parsed = parseSetCookie(line, now);
    if (parsed) updates.set(parsed.name, parsed.value);
  }
  if (!updates.size) return;
  const parts = jar.header.split('; ');
  const names = new Set(parts.map(pair => pair.slice(0, pair.indexOf('='))));
  const next = parts.map(pair => {
    const at = pair.indexOf('=');
    const name = pair.slice(0, at);
    return updates.has(name) ? `${name}=${updates.get(name)}` : pair;
  });
  if (next.join('; ').length > MAX_COOKIE) return;
  let ignored = 0;
  for (const [name, value] of updates) {
    if (names.has(name)) continue;
    const pair = `${name}=${value}`;
    if (next.length >= MAX_SESSION_COOKIES || next.join('; ').length + 2 + pair.length > MAX_SESSION_COOKIE) { ignored++; continue; }
    next.push(pair);
    names.add(name);
  }
  if (ignored) console.warn(`[amazon] renovação: ${ignored} cookie(s) novo(s) ignorado(s)`);
  const header = next.join('; ');
  if (header === jar.header || header.length > MAX_COOKIE) return;
  jar.header = header;
  jar.changed = true;
}

/** Erros carregam só um código: nenhum cookie, cabeçalho ou corpo remoto.
 * @param {string} code */
const fail = code => new Error(code);

/** Cookie colado do navegador para o formato de cabeçalho; nada fora de ASCII imprimível.
 * @param {unknown} raw */
function normalizeCookie(raw) {
  const text = typeof raw === 'string' ? raw.replace(/^\s*cookie\s*:\s*/i, '').trim() : '';
  if (!text || text.length > MAX_COOKIE || !/^[\x20-\x7e]+$/.test(text)) throw fail('AMAZON_CONFIG_INVALID');
  const pairs = text.split(';').map(part => part.trim());
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at < 1 || !COOKIE_NAME.test(pair.slice(0, at))) throw fail('AMAZON_CONFIG_INVALID');
  }
  return pairs.join('; ');
}

/** User-Agent colado do navegador: string imprimível em ASCII, até 512 caracteres, sem CR/LF.
 * Campo ausente (`undefined`) mantém o fallback; qualquer outro tipo ou valor fora da regra é inválido.
 * @param {unknown} raw @returns {string | null} */
function normalizeUserAgent(raw) {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') throw fail('AMAZON_CONFIG_INVALID');
  const text = raw.trim();
  if (!text || text.length > MAX_USER_AGENT || !/^[\x20-\x7e]+$/.test(text)) throw fail('AMAZON_CONFIG_INVALID');
  return text;
}

/** @param {string} location @param {string} base */
function redirectError(location, base) {
  let target;
  try { target = new URL(location, base); } catch { return fail('AMAZON_REDIRECT_UNKNOWN'); }
  if (target.protocol !== 'https:' || !HOSTS.includes(target.hostname)) return fail('AMAZON_REDIRECT_UNKNOWN');
  const path = target.pathname + target.search;
  if (LOGIN_PATH.test(path)) return fail('AMAZON_SESSION_INVALID');
  if (CHALLENGE_PATH.test(path)) return fail('AMAZON_VERIFICATION_REQUIRED');
  return fail('AMAZON_REDIRECT_UNKNOWN');
}

/** @param {Response} response @param {number} max */
async function readBody(response, max) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > max) { discardBody(response); throw fail('AMAZON_TOO_LARGE'); }
  const chunks = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > max) { void reader?.cancel().catch(() => {}); throw fail('AMAZON_TOO_LARGE'); }
    chunks.push(part.value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

/** Libera a conexão sem esperar o corpo; falhas do cancelamento não mudam o erro.
 * @param {Response} response */
function discardBody(response) {
  try { void response.body?.cancel().catch(() => {}); } catch { /* corpo já consumido ou bloqueado */ }
}

/** @param {Response} response @param {string} url */
function statusError(response, url) {
  if (response.status >= 300 && response.status < 400) return redirectError(response.headers.get('location') || '', url);
  if (response.status === 429) return fail('AMAZON_RATE_LIMITED');
  if (response.status !== 200) return fail('AMAZON_UPSTREAM_ERROR');
  if (!/^text\/html\b/i.test(response.headers.get('content-type') || '')) return fail('AMAZON_UNEXPECTED_PAGE');
  return null;
}

/** @param {Response} response @param {string} url @param {number} max */
async function readHtml(response, url, max) {
  const error = statusError(response, url);
  if (error) { discardBody(response); throw error; }
  return readBody(response, max);
}

/** Uma leitura HTTPS GET (ou POST de formulário) para o host da lista, sem redirecionamento automático.
 * `Set-Cookie` só renova o jar em HTTP 200 HTML classificado como página normal; bloqueios ficam em `jar.blocked`.
 * `detailId`: no detalhe, a página também renova quando o `orderId` esperado é provado pelo `data-component`.
 * `accept`: outra página reconhecida (transações) que também pode renovar; `navigate`: atualiza o Referer seguinte.
 * @param {any} ctx @param {string} url @param {{header: string, userAgent: string, changed: boolean, blocked: string | null, referer: string | null}} jar @param {number} deadline
 * @param {string} [detailId]
 * @param {{method?: string, body?: string, headers?: Record<string, string>, accept?: (html: string) => boolean, navigate?: boolean}} [options] */
async function request(ctx, url, jar, deadline, detailId, options = {}) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || !HOSTS.includes(target.hostname) || target.username || target.port) throw fail('AMAZON_CONFIG_INVALID');
  const remaining = deadline - ctx.now();
  if (remaining <= 0) throw fail('AMAZON_TIMEOUT');
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(fail('AMAZON_TIMEOUT')); }, Math.min(ctx.limits.requestMs, remaining));
  });
  const profile = browserHeaders(jar.userAgent);
  const method = options.method === 'POST' ? 'POST' : 'GET';
  const navigation = method === 'POST'
    ? { 'Sec-Fetch-Site': 'same-origin', Origin: ORIGIN, Referer: url, ...options.headers }
    : profile['Sec-Fetch-Dest']
      ? (jar.referer ? { 'Sec-Fetch-Site': 'same-origin', Referer: jar.referer } : { 'Sec-Fetch-Site': 'none' }) : {};
  const isList = url === LIST_URL || url.startsWith(`${LIST_URL}?`);
  const exchange = async () => {
    let response;
    try {
      response = await ctx.fetchImpl(url, { method, redirect: 'manual', signal: controller.signal, ...(options.body ? { body: options.body } : {}),
        headers: { ...profile, ...navigation, Cookie: jar.header, 'User-Agent': jar.userAgent } });
    } catch { throw fail('AMAZON_NETWORK_ERROR'); }
    try {
      const body = await readHtml(response, url, ctx.limits.maxBytes);
      const kind = classifyPage(body);
      if (kind === 'login') jar.blocked ||= 'AMAZON_SESSION_INVALID';
      else if (kind === 'challenge') jar.blocked ||= 'AMAZON_VERIFICATION_REQUIRED';
      // Só HTTP 200 HTML reconhecido como página normal (lista, transações, detalhe provado) renova o jar.
      else if ((kind === 'orders' || kind === 'empty' || (detailId && isProvedOrderDetail(body, detailId))
          || (options.accept && options.accept(body))) && !controller.signal.aborted) {
        applySetCookies(jar, response.headers, ctx.now());
        if (isList || options.navigate) jar.referer = url;
      }
      return body;
    } catch (error) {
      if (SYNC_BLOCKS.includes(error?.message)) jar.blocked ||= error.message;
      throw error?.message?.startsWith('AMAZON_') ? error : fail('AMAZON_NETWORK_ERROR');
    }
  };
  try { return await Promise.race([exchange(), timeout]); } finally { clearTimeout(timer); }
}

/** Página já recebida: login/desafio nunca são lista vazia.
 * @param {string} html @returns {'orders' | 'empty'} */
function requireListPage(html) {
  const kind = classifyPage(html);
  if (kind === 'login') throw fail('AMAZON_SESSION_INVALID');
  if (kind === 'challenge') throw fail('AMAZON_VERIFICATION_REQUIRED');
  if (kind === 'unexpected') throw fail('AMAZON_UNEXPECTED_PAGE');
  return kind;
}

/** Corpo do formulário de paginação: estado do widget + o nome do evento como campo vazio.
 * @param {{state: string, eventName: string}} next */
function pageBody(next) {
  const params = new URLSearchParams();
  params.append('ppw-widgetState', next.state);
  params.append(next.eventName, '');
  return params.toString();
}

/** Página "Seus pagamentos": GET inicial e POST do formulário para as próximas. Só a primeira página não
 * reconhecida cai no fluxo antigo; falhas de rede/bloqueio seguem os códigos das outras páginas.
 * Para ao passar da janela, em página repetida, sem próxima ou no limite de 3 páginas.
 * @param {any} ctx @param {any} jar @param {number} deadline */
async function collectTransactions(ctx, jar, deadline) {
  const transactions = [];
  const signatures = new Set();
  const requested = new Set();
  let pagesRead = 0;
  let next = null;
  /** @type {{stopReason: string, error?: string}} */
  let stop = { stopReason: 'no_next_page' };
  while (pagesRead < TRANSACTION_PAGES) {
    if (pagesRead > 0 && ctx.now() >= deadline) { stop = { stopReason: 'deadline' }; break; }
    let html;
    try {
      if (pagesRead === 0) {
        html = await request(ctx, TRANSACTIONS_URL, jar, deadline, undefined,
          { accept: body => parseTransactionsPage(body).recognized, navigate: true });
      } else {
        if (!next) break;
        html = await request(ctx, TRANSACTIONS_URL, jar, deadline, undefined, { method: 'POST',
          body: pageBody(next), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          accept: body => parseTransactionsPage(body).recognized, navigate: true });
      }
      const kind = classifyPage(html);
      if (kind === 'login') throw fail('AMAZON_SESSION_INVALID');
      if (kind === 'challenge') throw fail('AMAZON_VERIFICATION_REQUIRED');
    } catch (error) {
      if (pagesRead === 0 || error.message === 'AMAZON_SESSION_INVALID') throw error;
      stop = { stopReason: 'error', error: error.message };
      break;
    }
    const page = parseTransactionsPage(html);
    if (!page.recognized) {
      if (pagesRead === 0) return { transactions: [], pagesRead: 0, stop: { stopReason: 'unrecognized' }, recognized: false };
      stop = { stopReason: 'error', error: 'AMAZON_UNEXPECTED_PAGE' };
      break;
    }
    pagesRead++;
    if (signatures.has(html)) { stop = { stopReason: 'repeated_page' }; break; }
    signatures.add(html);
    transactions.push(...page.transactions);
    const start = new Date(ctx.now() - WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
    if (page.transactions.some(tx => tx.date !== null && tx.date < start)) { stop = { stopReason: 'window' }; break; }
    next = page.next;
    if (!next) { stop = { stopReason: 'no_next_page' }; break; }
    if (requested.has(next.eventName)) { stop = { stopReason: 'repeated_page' }; break; }
    requested.add(next.eventName);
  }
  if (pagesRead >= TRANSACTION_PAGES && stop.stopReason === 'no_next_page' && next) stop = { stopReason: 'page_limit' };
  return { transactions, pagesRead, stop, recognized: pagesRead > 0 };
}

/** @param {any} ctx @param {any} jar @param {number} deadline */
async function readDetail(ctx, id, jar, deadline) {
  const html = await request(ctx, `${ORIGIN}/your-orders/order-details?orderID=${encodeURIComponent(id)}`, jar, deadline, id);
  const kind = classifyPage(html);
  if (kind === 'login') throw fail('AMAZON_SESSION_INVALID');
  if (kind === 'challenge') throw fail('AMAZON_VERIFICATION_REQUIRED');
  const detail = parseOrderDetail(html, id);
  if (!detail) throw fail('AMAZON_UNEXPECTED_PAGE');
  return detail;
}

/** Lista até `pages` páginas; só a primeira falha derruba a consulta.
 * @param {any} ctx @param {any} jar @param {number} deadline */
async function collectOrders(ctx, jar, deadline) {
  const orders = [];
  const seen = new Set();
  const signatures = new Set();
  const requested = new Set([0]);
  let index = 0;
  let pagesRead = 0;
  /** @type {{stopReason: string, error?: string}} */
  let stop = { stopReason: 'page_limit' };
  while (pagesRead < ctx.limits.pages) {
    if (pagesRead > 0 && ctx.now() >= deadline) { stop = { stopReason: 'deadline' }; break; }
    let html;
    try {
      html = await request(ctx, index ? `${LIST_URL}?startIndex=${index}` : LIST_URL, jar, deadline);
      if (requireListPage(html) === 'empty' && pagesRead === 0) { stop = { stopReason: 'empty' }; pagesRead++; break; }
      if (classifyPage(html) !== 'orders') throw fail('AMAZON_UNEXPECTED_PAGE');
    } catch (error) {
      if (pagesRead === 0 || error.message === 'AMAZON_SESSION_INVALID') throw error;
      stop = { stopReason: 'error', error: error.message };
      break;
    }
    pagesRead++;
    const cards = extractOrderCards(html);
    const ids = cards.map(card => card.id);
    const signature = ids.join(',');
    const fresh = ids.filter(id => !seen.has(id));
    if (signatures.has(signature)) { stop = { stopReason: 'repeated_page' }; break; }
    if (!fresh.length) { stop = { stopReason: 'no_new_ids' }; break; }
    signatures.add(signature);
    for (const card of cards.filter(item => fresh.includes(item.id))) {
      seen.add(card.id);
      orders.push({ id: card.id, date: card.date, titles: card.titles, installmentHint: card.installmentHint, detail: null, detailError: null });
    }
    const next = nextStartIndex(html);
    if (next === null) { stop = { stopReason: 'no_next_page' }; break; }
    if (next <= index || requested.has(next)) { stop = { stopReason: 'unrecognized_pagination' }; break; }
    requested.add(next);
    index = next;
  }
  return { orders, pagesRead, stop };
}

/** `pick` escolhe, em ordem, quais pedidos detalhar; o limite de detalhes continua valendo. Sem `pick`, os primeiros da lista.
 * @param {any} ctx @param {any[]} orders @param {any} jar @param {number} deadline @param {((orders: any[]) => any[]) | undefined} [pick] */
async function collectDetails(ctx, orders, jar, deadline, pick) {
  let read = 0;
  /** @type {{stopReason: string, error?: string} | null} */
  let stop = null;
  for (const order of (pick ? pick(orders) : orders).slice(0, ctx.limits.details)) {
    if (ctx.now() >= deadline) { stop = { stopReason: 'deadline' }; break; }
    try {
      order.detail = await readDetail(ctx, order.id, jar, deadline);
      read++;
    } catch (error) {
      if (error.message === 'AMAZON_SESSION_INVALID') throw error;
      order.detailError = error.message;
      if (STOP_ON_DETAIL.includes(error.message)) { stop = { stopReason: 'error', error: error.message }; break; }
    }
  }
  return { read, stop };
}

/** @param {any} ctx @param {any} jar @param {((orders: any[]) => any[]) | undefined} [pick]
 * @param {{withTransactions?: boolean, knownCharges?: Set<string>}} [options] */
async function collect(ctx, jar, pick, options = {}) {
  const deadline = ctx.now() + ctx.limits.totalMs;
  const { orders, pagesRead, stop } = await collectOrders(ctx, jar, deadline);
  const orderBlocked = stop.stopReason === 'error' && STOP_ON_DETAIL.includes(stop.error || '');
  const page = options.withTransactions && !orderBlocked
    ? await collectTransactions(ctx, jar, deadline)
    : { transactions: [], pagesRead: 0, stop: { stopReason: 'not_requested' }, recognized: false };
  const pageBlocked = page.stop.stopReason === 'error' && STOP_ON_DETAIL.includes(page.stop.error || '');
  const blocked = orderBlocked || pageBlocked;
  let details;
  if (page.recognized) {
    /** @type {Map<string, any[]>} */
    const charges = new Map();
    for (const tx of page.transactions) charges.set(tx.orderId, [...(charges.get(tx.orderId) ?? []), tx]);
    const known = options.knownCharges ?? new Set();
    const needed = orders.filter(order => {
      const list = charges.get(order.id) ?? [];
      if (!list.length) return false;
      if (order.titles?.length && !order.installmentHint) return false;
      return !list.every(tx => known.has(chargeKey(tx)));
    });
    details = blocked ? { read: 0, stop: null } : await collectDetails(ctx, orders, jar, deadline, () => needed);
  } else {
    details = blocked ? { read: 0, stop: null } : await collectDetails(ctx, orders, jar, deadline, pick);
  }
  const final = details.stop && stop.stopReason !== 'error' ? details.stop
    : pageBlocked && stop.stopReason !== 'error' ? page.stop : stop;
  const complete = final.stopReason === 'no_next_page' && orders.every(order => order.detail);
  return { orders, transactions: page.transactions,
    transactionsPage: { recognized: page.recognized, pagesRead: page.pagesRead, pagesLimit: TRANSACTION_PAGES, stopReason: page.stop.stopReason,
      ...(page.stop.error ? { error: page.stop.error } : {}) },
    coverage: { pagesRead, pagesLimit: ctx.limits.pages, detailsRead: details.read,
    detailsLimit: ctx.limits.details, ordersFound: orders.length, stopReason: final.stopReason,
    ...(final.error ? { error: final.error } : {}), complete, period: null } };
}

/** @param {{store: {read: () => any, write: (value: any) => void, clear: () => void},
 * fetchImpl?: typeof fetch, now?: () => number, limits?: Partial<typeof DEFAULT_LIMITS>}} options */
function createAmazon(options) {
  const ctx = { store: options.store, fetchImpl: options.fetchImpl || fetch, now: options.now || Date.now,
    limits: { ...DEFAULT_LIMITS, ...options.limits }, tail: /** @type {Promise<unknown>} */ (Promise.resolve()) };
  /** @template T @param {() => T | Promise<T>} operation @returns {Promise<T>} */
  const serialize = operation => {
    const next = ctx.tail.then(operation);
    ctx.tail = next.catch(() => {});
    return next;
  };
  return { status: () => status(ctx), savedAt: () => ctx.store.read()?.savedAt ?? null,
    connect: (/** @type {unknown} */ cookie, /** @type {unknown} */ userAgent) => serialize(() => connect(ctx, cookie, userAgent)),
    query: (/** @type {{keepSession?: boolean, pick?: (orders: any[]) => any[], withTransactions?: boolean, knownCharges?: Set<string>}} */ opts = {}) => serialize(() => query(ctx, opts)), disconnect: () => serialize(() => { ctx.store.clear(); return status(ctx); }) };
}

/** @param {any} ctx */
function status(ctx) {
  const record = ctx.store.read();
  if (!record) return { connected: false, state: 'none', userAgentSaved: false };
  if (record.state !== 'active') return { connected: false, state: 'invalid', userAgentSaved: Boolean(record.userAgent) };
  return { connected: true, state: 'active', validatedAt: record.validatedAt, userAgentSaved: Boolean(record.userAgent),
    ...(record.lastSync ? { lastSync: record.lastSync } : {}), ...(record.renewedAt ? { renewedAt: record.renewedAt } : {}) };
}

/** Sessão autenticada na Amazon Brasil: um dos cookies `*-acbbr`.
 * @param {string} header */
function hasAuthCookie(header) {
  return header.split('; ').some(pair => AUTH_COOKIES.has(pair.slice(0, pair.indexOf('='))));
}

/** @param {any} ctx @param {unknown} raw @param {unknown} [rawUserAgent] */
async function connect(ctx, raw, rawUserAgent) {
  const cookie = normalizeCookie(raw);
  const userAgent = normalizeUserAgent(rawUserAgent);
  if (!hasAuthCookie(cookie)) throw fail('AMAZON_SESSION_INCOMPLETE');
  const html = await request(ctx, LIST_URL, createJar(cookie, userAgent || FALLBACK_USER_AGENT), ctx.now() + ctx.limits.totalMs);
  requireListPage(html);
  const savedAt = new Date(ctx.now()).toISOString();
  ctx.store.write({ v: 1, state: 'active', cookie, ...(userAgent ? { userAgent } : {}), validatedAt: savedAt, savedAt });
  return status(ctx);
}

/** `keepSession`: consulta automática; nunca descarta o cookie, só registra o último erro para a Configuração.
 * `pick`: seleção dos detalhes da sincronização (cobertura gradual); a consulta manual não a usa.
 * `withTransactions`: a conciliação também lê "Seus pagamentos" (a Configuração não usa).
 * @param {any} ctx @param {{keepSession?: boolean, pick?: (orders: any[]) => any[],
 * withTransactions?: boolean, knownCharges?: Set<string>}} opts */
async function query(ctx, { keepSession = false, pick, withTransactions = false, knownCharges } = {}) {
  const record = ctx.store.read();
  if (!record) throw fail('AMAZON_SESSION_REQUIRED');
  if (record.state !== 'active') throw fail('AMAZON_SESSION_INVALID');
  const stamp = new Date(ctx.now()).toISOString();
  const jar = createJar(record.cookie, record.userAgent || FALLBACK_USER_AGENT);
  try {
    const result = await collect(ctx, jar, pick, { withTransactions, knownCharges });
    const { lastSync: _cleared, ...kept } = record;
    const code = jar.blocked || (SYNC_BLOCKS.includes(result.coverage.error) ? result.coverage.error : null);
    const blocked = keepSession && code;
    const renewal = jar.changed && !code ? { cookie: jar.header, renewedAt: stamp } : {};
    const next = { ...kept, ...renewal, validatedAt: stamp, ...(blocked ? { lastSync: { code, at: stamp } } : {}) };
    // Falha ao gravar a renovação não derruba a consulta nem apaga a sessão anterior; o aviso não traz cookie.
    try { ctx.store.write(next); } catch (error) {
      if (!jar.changed) throw error;
      console.warn('[amazon] renovação da sessão não gravada');
    }
    return result;
  } catch (error) {
    if (keepSession) {
      if (SYNC_BLOCKS.includes(error.message)) ctx.store.write({ ...record, lastSync: { code: error.message, at: stamp } });
    } else if (error.message === 'AMAZON_SESSION_INVALID') {
      ctx.store.write({ v: 1, state: 'invalid', invalidatedAt: stamp });
    }
    throw error;
  }
}

module.exports = { createAmazon, browserHeaders, normalizeCookie, DEFAULT_LIMITS };
