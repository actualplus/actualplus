// @ts-check
'use strict';
const crypto = require('node:crypto');
const { paymentEvidence, discountEvidence, cents } = require('./mercado-livre-order');
const { normalizePayment, isEligible, indexOrders, serializeIndex, restoreIndex, purchaseFromPayment } = require('./mercado-livre-payment');
const API = 'https://api.mercadolibre.com';
const PAYMENTS_API = 'https://api.mercadopago.com';
const CALLBACK_PATH = '/api/integrations/mercado-livre/callback';
const STATE_TTL = 10 * 60 * 1000;
const MAX_BODY = 262144;
const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const ERROR_BODY_MAX = 4096;

/** @param {string} value */
function digest(value) { return crypto.createHash('sha256').update(value).digest('base64url'); }

/** @param {any} options */
function validateOptions(options) {
  let uri;
  try { uri = new URL(options.redirectUri); } catch { throw new Error('MELI_CONFIG_INVALID'); }
  if (uri.protocol !== 'https:' || uri.username || uri.password || uri.search || uri.hash
      || uri.pathname !== CALLBACK_PATH || !/^\d+$/.test(options.clientId)
      || typeof options.clientSecret !== 'string' || !options.clientSecret.trim()) throw new Error('MELI_CONFIG_INVALID');
}

/** OAuth e diagnóstico somente leitura. A fila serializa refresh, callback e desconexão.
 * @param {{clientId: string, clientSecret: string, redirectUri: string, store: any,
 * fetchImpl?: typeof fetch, now?: () => number}} options */
function createMercadoLivre(options) {
  validateOptions(options);
  const ctx = { ...options, fetchImpl: options.fetchImpl || fetch, now: options.now || Date.now,
    pending: new Map(), tail: Promise.resolve(), retired: false, buyer: null };
  return {
    retire: () => { ctx.retired = true; ctx.buyer = null; ctx.pending.clear(); return ctx.tail; },
    status: () => ({ connected: Boolean(ctx.store.read()) }),
    start: session => startAuthorization(ctx, session),
    complete: (session, query) => completeAuthorization(ctx, session, query),
    probe: () => serialize(ctx, () => probeOrders(ctx)),
    orderDetails: id => serialize(ctx, () => orderDetails(ctx, id)),
    listPurchases: query => serialize(ctx, () => listPurchases(ctx, query)),
    disconnect: () => {
      ctx.pending.clear();
      return serialize(ctx, () => { ctx.buyer = null; ctx.store.clear(); return { connected: false }; });
    },
  };
}

/** @param {any} ctx @param {() => any} operation */
function serialize(ctx, operation) {
  const next = ctx.tail.then(() => {
    if (ctx.retired) throw new Error('MELI_AUTH_REQUIRED');
    return operation();
  });
  ctx.tail = next.catch(() => {});
  return next;
}

/** @param {any} ctx @param {string} session */
function startAuthorization(ctx, session) {
  if (ctx.retired) throw new Error('MELI_AUTH_REQUIRED');
  if (!session) throw new Error('MELI_STATE_INVALID');
  const owner = digest(session);
  for (const [key, entry] of ctx.pending) {
    if (entry.expiresAt <= ctx.now() || entry.owner === owner) ctx.pending.delete(key);
  }
  if (ctx.pending.size >= 100) throw new Error('MELI_BUSY');
  const state = crypto.randomBytes(32).toString('base64url');
  const verifier = crypto.randomBytes(32).toString('base64url');
  ctx.pending.set(digest(state), { owner, verifier, expiresAt: ctx.now() + STATE_TTL });
  const query = new URLSearchParams({ response_type: 'code', client_id: ctx.clientId,
    redirect_uri: ctx.redirectUri, state, code_challenge: digest(verifier), code_challenge_method: 'S256' });
  return `https://auth.mercadolivre.com.br/authorization?${query}`;
}

/** @param {any} ctx @param {string} session @param {URLSearchParams} query */
async function completeAuthorization(ctx, session, query) {
  const state = query.get('state') || '';
  const key = digest(state);
  const entry = ctx.pending.get(key);
  if (!session || query.getAll('state').length !== 1 || !entry
      || entry.owner !== digest(session) || entry.expiresAt <= ctx.now()) throw new Error('MELI_STATE_INVALID');
  ctx.pending.delete(key);
  if (query.has('error')) throw new Error('MELI_CONSENT_DENIED');
  const code = query.get('code');
  if (query.getAll('code').length !== 1 || !code || code.length > 4096) throw new Error('MELI_STATE_INVALID');
  return serialize(ctx, async () => {
    const tokens = await exchangeTokens(ctx, { grant_type: 'authorization_code', code,
      redirect_uri: ctx.redirectUri, code_verifier: entry.verifier });
    ctx.buyer = null;
    ctx.store.write(tokens);
    return { connected: true };
  });
}

/** @param {any} ctx @param {Record<string, string>} fields */
async function exchangeTokens(ctx, fields) {
  const body = new URLSearchParams({ ...fields, client_id: ctx.clientId, client_secret: ctx.clientSecret });
  // 400 na troca do código indica aplicação/redirect/PKCE errados; no refresh, o refresh token é que não vale mais.
  const badRequest = fields.grant_type === 'authorization_code' ? 'MELI_CONFIG_INVALID' : 'MELI_AUTH_REQUIRED';
  const raw = await request(ctx, '/oauth/token', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() }, badRequest);
  const validAccess = raw && tokenString(raw.access_token)
    && Number.isInteger(raw.expires_in) && raw.expires_in >= 1 && raw.expires_in <= 2678400;
  // Sem o escopo offline_access o Mercado Livre responde 200 sem refresh_token.
  if (validAccess && (raw.refresh_token === undefined || raw.refresh_token === null)) throw new Error('MELI_OFFLINE_ACCESS_REQUIRED');
  if (!validAccess || !tokenString(raw.refresh_token)) throw new Error('MELI_UPSTREAM_INVALID');
  return { accessToken: raw.access_token, refreshToken: raw.refresh_token, expiresAt: ctx.now() + raw.expires_in * 1000 };
}

/** @param {any} value */
function tokenString(value) {
  // eslint-disable-next-line no-control-regex -- Tokens não podem conter controles em cabeçalhos HTTP.
  return typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[\s\x00-\x1f\x7f]/.test(value);
}

/** @param {any} ctx */
function savedTokens(ctx) {
  const saved = ctx.store.read();
  if (!saved) throw new Error('MELI_AUTH_REQUIRED');
  if (!tokenString(saved.accessToken) || !tokenString(saved.refreshToken) || !Number.isFinite(saved.expiresAt)) {
    throw new Error('MELI_STORAGE_ERROR');
  }
  return saved;
}

/** Persiste o refresh token rotacionado antes de devolver o novo access token.
 * @param {any} ctx @param {{refreshToken: string}} saved */
async function refreshTokens(ctx, saved) {
  try {
    const refreshed = await exchangeTokens(ctx, { grant_type: 'refresh_token', refresh_token: saved.refreshToken });
    ctx.buyer = null;
    ctx.store.write(refreshed);
    return refreshed.accessToken;
  } catch (error) {
    if (error.message === 'MELI_AUTH_REQUIRED') { ctx.buyer = null; ctx.store.clear(); }
    throw error;
  }
}

/** @param {any} ctx */
async function accessToken(ctx) {
  const saved = savedTokens(ctx);
  if (saved.expiresAt > ctx.now() + 60000) return saved.accessToken;
  return refreshTokens(ctx, saved);
}

/** Consulta de dados: um 401 pode ser só access token vencido, então renova uma vez e repete uma vez.
 * @param {any} ctx @param {string} endpoint */
async function dataRequest(ctx, endpoint) {
  const token = await accessToken(ctx);
  try { return await request(ctx, endpoint, bearer(token)); }
  catch (error) { if (error.message !== 'MELI_AUTH_REQUIRED') throw error; }
  return request(ctx, endpoint, bearer(await refreshTokens(ctx, savedTokens(ctx))));
}

/** @param {string} token */
function bearer(token) { return { headers: { Authorization: `Bearer ${token}` } }; }

/** Identidade guardada em memória enquanto o conjunto de tokens for o mesmo.
 * @param {any} ctx */
async function currentBuyer(ctx) {
  const me = await dataRequest(ctx, '/users/me');
  const id = identifier(me?.id);
  ctx.buyer = { accessToken: ctx.store.read()?.accessToken, id };
  return id;
}

/** @param {any} ctx */
async function buyerId(ctx) {
  const saved = savedTokens(ctx);
  if (ctx.buyer && ctx.buyer.accessToken === saved.accessToken) return ctx.buyer.id;
  return currentBuyer(ctx);
}

/** @param {any} ctx */
async function probeOrders(ctx) {
  const buyer = await currentBuyer(ctx);
  const query = new URLSearchParams({ buyer, limit: '10', offset: '0', sort: 'date_desc' });
  const orders = await dataRequest(ctx, `/orders/search?${query}`);
  if (!Array.isArray(orders?.results) || orders.results.length > 10
      || !Number.isSafeInteger(orders.paging?.total) || orders.paging.total < orders.results.length) throw new Error('MELI_UPSTREAM_INVALID');
  return { buyerId: buyer, total: orders.paging.total, orders: orders.results.map(normalizeOrder),
    sampled: true, checkedAt: new Date(ctx.now()).toISOString() };
}

/** @param {any} ctx @param {string} id */
async function orderDetails(ctx, id) {
  const orderId = identifier(id);
  const buyer = await buyerId(ctx);
  const order = await dataRequest(ctx, `/orders/${orderId}`);
  if (identifier(order?.buyer?.id) !== buyer) throw new Error('MELI_ACCESS_DENIED');
  if (identifier(order?.id) !== orderId) throw new Error('MELI_UPSTREAM_INVALID');
  const normalized = normalizeOrder(order);
  const payments = paymentEvidence(order);
  let discounts;
  try { discounts = discountEvidence(await dataRequest(ctx, `/orders/${orderId}/discounts`)); }
  catch (error) {
    if (error.message === 'MELI_AUTH_REQUIRED') throw error;
    discounts = { available: false, error: error.message, entries: [] };
  }
  return { order: normalized, payments, discounts };
}

/** Cobranças do Mercado Pago (o que chega à fatura) desde `since`, da mais antiga para a mais nova, ligadas aos
 * pedidos do ML pelos ids dos itens. Em limite de taxa ou de páginas devolve o que leu e `resumeFrom`.
 * `since` é só o ponto de retomada dos pagamentos; os pedidos partem de `ordersSince` (a janela completa da
 * conciliação), para que todo pagamento relido encontre o pedido associado.
 * Com mais pedidos que o limite de páginas, `ordersCursor` (posição na busca e índice dos pedidos já lidos) volta
 * em `query.ordersCursor` no sync seguinte, que continua dali em vez de reler as mesmas primeiras páginas.
 * `ineligibleIds`: pedidos lidos (propostas antigas por pedido saem) e cobranças que deixaram de valer.
 * @param {any} ctx @param {{since: string, ordersSince?: string, ordersCursor?: any}} query */
async function listPurchases(ctx, { since, ordersSince = since, ordersCursor }) {
  for (const date of [since, ordersSince]) {
    if (typeof date !== 'string' || !Number.isFinite(Date.parse(date))) throw new Error('MELI_CONFIG_INVALID');
  }
  const buyer = await buyerId(ctx);
  const from = new Date(since).toISOString().replace('Z', '-00:00');
  const payments = await readPages(ctx, '/v1/payments/search', { sort: 'date_created', criteria: 'asc',
    range: 'date_created', begin_date: from, end_date: 'NOW' }, { offset: 0, resumeFrom: since });
  const ordersFrom = new Date(ordersSince).toISOString().replace('Z', '-00:00');
  const earlier = restoreIndex(ordersCursor?.index);
  const orders = await readPages(ctx, '/orders/search', { buyer, 'order.date_created.from': ordersFrom, sort: 'date_asc' },
    ordersCursor ? { offset: ordersCursor.offset, resumeFrom: ordersCursor.date } : { offset: 0, resumeFrom: ordersSince });
  const stopped = [payments, orders].filter(read => read.stoppedBy);
  const resumeFrom = stopped.map(read => read.resumeFrom).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? since;
  // Sem todos os pedidos lidos, os títulos de cobranças mais novas que o último pedido ficariam incompletos.
  const limit = orders.stoppedBy ? Date.parse(orders.resumeFrom) : Infinity;
  const items = [...earlier, ...indexOrders(orders.results)];
  const purchases = [];
  const ineligible = orders.results.map(order => identifier(order.id));
  for (const raw of payments.results) {
    const payment = normalizePayment(raw);
    if (Date.parse(payment.date) > limit) continue;
    if (isEligible(payment)) purchases.push(purchaseFromPayment(payment, items));
    else if (payment.orderType === 'mercadolibre') ineligible.push(`mp${payment.id}`);
  }
  return { purchases, ineligibleIds: ineligible, stoppedBy: stopped[0]?.stoppedBy ?? null, resumeFrom,
    ordersCursor: { offset: orders.offset, date: orders.resumeFrom, index: serializeIndex(items) } };
}

/** Lê as páginas de uma busca ordenada por data, uma por vez, a partir de `start`; `offset` é onde parou.
 * @param {any} ctx @param {string} endpoint @param {Record<string, string>} params
 * @param {{offset: number, resumeFrom: string}} start
 * @returns {Promise<{results: any[], stoppedBy: string|null, resumeFrom: string, offset: number}>} */
async function readPages(ctx, endpoint, params, start) {
  const read = { results: /** @type {any[]} */ ([]), stoppedBy: /** @type {string|null} */ (null),
    resumeFrom: start.resumeFrom, offset: start.offset };
  let offset = start.offset;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) { read.stoppedBy = 'MELI_PAGE_LIMIT'; break; }
    const query = new URLSearchParams({ ...params, limit: String(PAGE_SIZE), offset: String(offset) });
    let found;
    try { found = await dataRequest(ctx, `${endpoint}?${query}`); }
    catch (error) {
      if (error.message !== 'MELI_RATE_LIMITED') throw error;
      read.stoppedBy = error.message;
      break;
    }
    if (!Array.isArray(found?.results) || found.results.length > PAGE_SIZE
        || !Number.isSafeInteger(found.paging?.total)) throw new Error('MELI_UPSTREAM_INVALID');
    for (const raw of found.results) {
      if (typeof raw?.date_created !== 'string') throw new Error('MELI_UPSTREAM_INVALID');
      read.results.push(raw);
      read.resumeFrom = raw.date_created;
    }
    offset += found.results.length;
    read.offset = offset;
    if (!found.results.length || offset >= found.paging.total) break;
  }
  return read;
}

/** @param {any} value */
function identifier(value) {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^\d{1,30}$/.test(String(value))) {
    throw new Error('MELI_UPSTREAM_INVALID');
  }
  return String(value);
}

/** Apenas campos de compra; nunca repassa o objeto externo completo.
 * @param {any} order */
function normalizeOrder(order) {
  if (!order || typeof order.date_created !== 'string' || !Number.isFinite(Date.parse(order.date_created))
      || typeof order.currency_id !== 'string' || !/^[A-Z]{3}$/.test(order.currency_id)
      || !Number.isFinite(order.total_amount) || order.total_amount < 0
      || !Array.isArray(order.order_items) || order.order_items.length > 100) throw new Error('MELI_UPSTREAM_INVALID');
  return { id: identifier(order.id), date: order.date_created, currency: order.currency_id,
    totalCents: cents(order.total_amount),
    paidCents: Number.isFinite(order.paid_amount) && order.paid_amount >= 0 ? cents(order.paid_amount) : null,
    items: order.order_items.map(normalizeItem) };
}

/** @param {any} line */
function normalizeItem(line) {
  if (!line || !Number.isSafeInteger(line.quantity) || line.quantity < 1
      || !Number.isFinite(line.unit_price) || line.unit_price < 0
      || typeof line.item?.title !== 'string') throw new Error('MELI_UPSTREAM_INVALID');
  // eslint-disable-next-line no-control-regex -- Remove controles de texto recebido da API.
  return { title: line.item.title.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 240),
    quantity: line.quantity, unitPriceCents: cents(line.unit_price) };
}

/** Endpoints fixos, sem redirects, sem retries e sem repassar o texto de erros externos.
 * @param {any} ctx @param {string} endpoint @param {any} options @param {string} [badRequest] erro do HTTP 400 */
async function request(ctx, endpoint, options, badRequest) {
  let response;
  try {
    const base = endpoint.startsWith('/v1/') ? PAYMENTS_API : API;
    response = await ctx.fetchImpl(`${base}${endpoint}`, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch { throw new Error('MELI_UPSTREAM_ERROR'); }
  if (!response.ok) {
    const upstream = await upstreamErrorName(response);
    const fail = code => Object.assign(new Error(code), { httpStatus: response.status, upstreamError: upstream });
    if (response.status === 401) throw fail('MELI_AUTH_REQUIRED');
    if (response.status === 400 && badRequest) throw fail(badRequest);
    if (response.status === 403) throw fail('MELI_ACCESS_DENIED');
    if (response.status === 429) throw fail('MELI_RATE_LIMITED');
    throw fail('MELI_UPSTREAM_ERROR');
  }
  return boundedJson(response);
}

/** Só o identificador curto do campo `error` (ex.: invalid_grant); nunca o texto livre do corpo.
 * @param {Response} response @returns {Promise<string | undefined>} */
async function upstreamErrorName(response) {
  try {
    const name = JSON.parse(await boundedText(response, ERROR_BODY_MAX))?.error;
    return typeof name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : undefined;
  } catch { return undefined; }
}

/** Lê no máximo `limit` bytes em streaming e cancela o stream ao atingir o limite.
 * @param {Response} response @param {number} limit */
async function boundedText(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  try {
    while (size < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value.subarray(0, limit - size)));
      size += chunks.at(-1).length;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

/** @param {Response} response */
async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('MELI_UPSTREAM_INVALID');
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) throw new Error();
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw new Error('MELI_UPSTREAM_INVALID'); }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

module.exports = { createMercadoLivre, validateMercadoLivreOptions: validateOptions };
