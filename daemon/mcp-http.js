'use strict';
// @ts-check
// Rotas do conector MCP. `handleMcpPublic` roda antes da checagem de origem do
// servidor: `/mcp`, `/oauth/token` e `/oauth/register` são chamados por servidores
// de terceiros (Claude, ChatGPT) sem cookie, e a autorização é o token. A tela de
// consentimento (POST /oauth/authorize) e a API de gestão exigem sessão e mesma
// origem. MCP desligado: nada disto existe (404).

const path = require('node:path');
const config = require('../config/config.js');
const { isMcpPublicUrl } = require('../config/config-schema.js');
const { createMcpStore, sha256 } = require('./mcp-store.js');
const { createAccessLog, createWindowLimiter, createTokenBucketLimiter } = require('./mcp-log.js');
const { createClientMetadataResolver } = require('./mcp-client-metadata.js');
const oauth = require('./mcp-oauth.js');
const { handleMessage, SUPPORTED_VERSIONS, ERR, fail } = require('./mcp-server.js');

const TOOL_CALLS_PER_MIN = 60;
const TOOL_BURST = 30;
const REQUESTS_PER_MIN = 300;
const OAUTH_CALLS_PER_MIN = 30;
const OAUTH_GLOBAL_PER_MIN = 300;
const RETURN_MAX_AGE_S = 600;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version', 'Access-Control-Max-Age': '600' };
// O diálogo "Add custom connector" de claude.ai e do ChatGPT verifica o servidor
// pelo navegador. Só essas duas origens recebem CORS no /mcp; qualquer outra
// continua recusada (proteção contra DNS rebinding).
const MCP_ORIGINS = new Set(['https://claude.ai', 'https://chatgpt.com']);
const MCP_CORS = { 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id', 'Access-Control-Max-Age': '600' };
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

let shared = null;

/** Estado do processo: armazenamento, registro, limites e resolvedor de metadados. */
function services() {
  if (shared) return shared;
  const { passwordEpoch } = require('./session.js');
  shared = {
    store: createMcpStore({ file: path.join(config.CACHE_DIR, 'mcp-oauth.json'), epoch: passwordEpoch }),
    log: createAccessLog({ file: path.join(config.CACHE_DIR, 'mcp-acessos.log') }),
    resolver: createClientMetadataResolver(),
    toolLimiter: createTokenBucketLimiter({ burst: TOOL_BURST, refillPerMin: TOOL_CALLS_PER_MIN }),
    requestLimiter: createWindowLimiter({ max: REQUESTS_PER_MIN, windowMs: 60_000 }),
    oauthLimiter: createWindowLimiter({ max: OAUTH_CALLS_PER_MIN, windowMs: 60_000 }),
    oauthGlobal: createWindowLimiter({ max: OAUTH_GLOBAL_PER_MIN, windowMs: 60_000 }),
    sources: null,
  };
  return shared;
}

/** URL pública EFETIVA do conector: `mcp.publicUrl` quando preenchida, senão a do app. */
const base = () => String(config.mcp?.publicUrl || config.frontend.publicUrl || '').replace(/\/+$/, '');
const enabled = () => !!config.mcp?.enabled && isMcpPublicUrl(base());

/** Por que o conector está fora do ar: demonstração, URL pública sem https/sem caminho ou só desligado. */
function offReason() {
  if (config.demo.enabled) return 'demo';
  return isMcpPublicUrl(base()) ? 'off' : 'publicUrl';
}

/** @param {any} res @param {number} status @param {any} body @param {Record<string, string>} [headers] */
function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text),
    'X-Content-Type-Options': 'nosniff', ...NO_STORE, ...headers });
  res.end(text);
}

/** @param {any} res @param {number} retryAfter */
function tooMany(res, retryAfter, headers = {}) {
  sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': String(retryAfter), ...headers });
}

/** Limite por IP e global para /oauth/*. @param {any} req @param {any} helpers */
function oauthAllowed(req, helpers) {
  const s = services();
  const perIp = s.oauthLimiter.hit(helpers.clientIp(req));
  const global = s.oauthGlobal.hit('*');
  return perIp.ok && global.ok ? null : Math.max(perIp.retryAfter, global.retryAfter);
}

/** @param {any} req @param {any} res @param {any} helpers */
async function readFormOr400(req, res, helpers) {
  try { return await helpers.readForm(req); } catch {
    sendJson(res, 400, { error: 'invalid_request' }, CORS);
    return null;
  }
}

// ─── /oauth/authorize ────────────────────────────────────────────────────────

/** @param {any} req @param {any} res @param {any} helpers */
function sendHtml(req, res, helpers, html, status = 200, formTarget = '') {
  const csp = helpers.securityHeaders['Content-Security-Policy'].replace("form-action 'self'", `form-action 'self'${formTarget ? ` ${formTarget}` : ''}`);
  res.writeHead(status, { ...helpers.securityHeaders, 'Content-Security-Policy': csp, 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE });
  res.end(html);
}

/** Sem sessão: guarda o pedido num cookie curto e manda para o login, que volta aqui. */
function sendToLogin(req, res, helpers, url) {
  const secure = helpers.isSecure(req) ? '; Secure' : '';
  const back = encodeURIComponent(url.pathname + url.search);
  res.writeHead(302, { ...helpers.securityHeaders, Location: '/login',
    'Set-Cookie': `${oauth.RETURN_COOKIE}=${back}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${RETURN_MAX_AGE_S}${secure}` });
  res.end();
}

/** @param {any} req @param {any} res @param {URL} url @param {any} helpers */
async function authorizePage(req, res, url, helpers) {
  const s = services();
  const context = helpers.localeContext(req);
  const checked = await oauth.checkAuthorizeRequest(url.searchParams, { store: s.store, resolver: s.resolver, base: base() });
  if (checked.fatal) { sendHtml(req, res, helpers, oauth.errorPage(checked.fatal, context), 400); return; }
  if (checked.redirectError) {
    helpers.redirect(res, 302, oauth.redirectWith(checked.redirectUri, { error: checked.redirectError, state: checked.state, iss: base() }));
    return;
  }
  if (!helpers.authed(req, res)) { sendToLogin(req, res, helpers, url); return; }
  // A sessão do primeiro acesso só serve para definir a senha: o conector fica
  // bloqueado até ela existir, para não autorizar leitura antes da troca.
  if (config.frontend.mustChangePassword) { helpers.redirect(res, 302, '/primeira-senha'); return; }
  const csrf = oauth.csrfToken(sha256(helpers.sessionToken(req)), url.searchParams);
  const html = oauth.consentPage({ client: checked.client, redirectUri: checked.redirectUri, params: url.searchParams, csrf }, context);
  sendHtml(req, res, helpers, html, 200, new URL(checked.redirectUri).origin);
}

/** @param {any} req @param {any} res @param {any} helpers */
async function authorizeDecision(req, res, helpers) {
  const s = services();
  const context = helpers.localeContext(req);
  if (!helpers.allowedOrigin(req) || !helpers.authed(req, res)) { sendHtml(req, res, helpers, oauth.errorPage('errorExpired', context), 403); return; }
  // Mesma regra da tela: nenhum código sai antes de a primeira senha ser definida.
  if (config.frontend.mustChangePassword) { helpers.redirect(res, 302, '/primeira-senha'); return; }
  let form;
  try { form = await helpers.readForm(req); } catch { sendHtml(req, res, helpers, oauth.errorPage('errorExpired', context), 400); return; }
  const params = new URLSearchParams(oauth.AUTH_PARAMS.filter(name => form.has(name)).map(name => [name, form.get(name) || '']));
  if (!oauth.validCsrf(form.get('csrf') || '', sha256(helpers.sessionToken(req)), params)) {
    sendHtml(req, res, helpers, oauth.errorPage('errorExpired', context), 403);
    return;
  }
  const checked = await oauth.checkAuthorizeRequest(params, { store: s.store, resolver: s.resolver, base: base() });
  if (checked.fatal) { sendHtml(req, res, helpers, oauth.errorPage(checked.fatal, context), 400); return; }
  const back = values => helpers.redirect(res, 303, oauth.redirectWith(checked.redirectUri, { ...values, state: checked.state, iss: base() }));
  if (checked.redirectError) { back({ error: checked.redirectError }); return; }
  if (form.get('decision') !== 'allow') { back({ error: 'access_denied' }); return; }
  const code = s.store.createCode({ clientId: checked.client.id, redirectUri: checked.redirectUri, challenge: checked.challenge, resource: checked.resource });
  back({ code });
}

// ─── /mcp ────────────────────────────────────────────────────────────────────

/** @param {any} req */
function bearer(req) {
  const match = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i.exec(String(req.headers.authorization || ''));
  return match ? match[1] : '';
}

/** CORS liberado no /mcp só para as duas origens dos conectores; vazio para as demais. @param {any} req */
function mcpCors(req) {
  const origin = String(req.headers.origin || '');
  return MCP_ORIGINS.has(origin) ? { ...MCP_CORS, 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
}

/**
 * Checagens de transporte do Streamable HTTP, na ordem e com os códigos do transporte do SDK.
 * @param {any} req @returns {[number, string, Record<string, string>?]|null} status, mensagem e cabeçalhos
 */
function transportProblem(req) {
  if (req.method !== 'POST') return [405, 'Method not allowed.', { Allow: 'POST' }];
  const accept = String(req.headers.accept || '');
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    return [406, 'Not Acceptable: Client must accept both application/json and text/event-stream'];
  }
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return [415, 'Unsupported Media Type: Content-Type must be application/json'];
  const version = req.headers['mcp-protocol-version'];
  if (version !== undefined && !SUPPORTED_VERSIONS.includes(String(version))) {
    return [400, `Bad Request: Unsupported protocol version: ${String(version).slice(0, 32)}`
      + ` (supported versions: ${SUPPORTED_VERSIONS.join(', ')})`];
  }
  return null;
}

/**
 * Chamada de ferramenta executável na mensagem já lida. Lote não é suportado
 * (handleMessage recusa array), então só há uma chamada por requisição.
 * @param {any} message @returns {{tool: string}|null}
 */
function toolCallOf(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  if (message.jsonrpc !== '2.0' || message.method !== 'tools/call' || message.id === undefined) return null;
  return { tool: typeof message.params?.name === 'string' ? message.params.name : '' };
}

/** @param {any} req @param {any} res @param {any} helpers */
async function mcpEndpoint(req, res, helpers) {
  const s = services();
  const { resource, resourceMetadata } = oauth.endpoints(base());
  const origin = req.headers.origin;
  const cors = mcpCors(req);
  // Primeiro acesso não concede acesso MCP, nem com tokens de uma credencial
  // anterior: a senha inicial ainda pode ser trocada por qualquer um no login.
  if (config.frontend.mustChangePassword) { sendJson(res, 403, { error: 'password_change_required' }, cors); return; }
  if (origin && origin !== new URL(base()).origin && !MCP_ORIGINS.has(origin)) {
    sendJson(res, 403, fail(null, ERR.transport, 'Forbidden: origin not allowed'));
    return;
  }
  if (req.method === 'OPTIONS' && cors['Access-Control-Allow-Origin']) {
    res.writeHead(204, { ...cors, ...NO_STORE });
    res.end();
    return;
  }
  const token = bearer(req);
  const access = s.store.validateAccess(token, resource);
  if (!access) {
    const challenge = `Bearer resource_metadata="${resourceMetadata}", scope="leitura"${token ? ', error="invalid_token"' : ''}`;
    sendJson(res, 401, { error: token ? 'invalid_token' : 'unauthorized' }, { 'WWW-Authenticate': challenge, ...cors });
    return;
  }
  const recordDenied = tool => s.log.record({ client: access.clientId, clientName: access.clientName,
    tool, ok: false, ms: 0, reason: 'rate_limited' });
  const requestLimit = s.requestLimiter.hit(access.grantId);
  if (!requestLimit.ok) { recordDenied(''); tooMany(res, requestLimit.retryAfter, cors); return; }
  const problem = transportProblem(req);
  if (problem) { sendJson(res, problem[0], fail(null, ERR.transport, problem[1]), { ...problem[2], ...cors }); return; }
  let message;
  try { message = await helpers.readJson(req); } catch { sendJson(res, 400, fail(null, ERR.parse, 'Parse error: Invalid JSON'), cors); return; }
  const toolCall = toolCallOf(message);
  if (toolCall) {
    const toolLimit = s.toolLimiter.hit(access.grantId);
    if (!toolLimit.ok) { recordDenied(toolCall.tool); tooMany(res, toolLimit.retryAfter, cors); return; }
  }
  const onCall = entry => s.log.record({ client: access.clientId, clientName: access.clientName, ...entry });
  s.sources ||= require('./mcp-tool-calls.js').defaultSources();
  const response = await handleMessage(message, { sources: s.sources, onCall, base: base() });
  if (response === null) { res.writeHead(202, { ...NO_STORE, ...cors }); res.end(); return; }
  sendJson(res, response.error?.code === ERR.invalidRequest ? 400 : 200, response, cors);
}

// ─── Roteamento ──────────────────────────────────────────────────────────────

const WELL_KNOWN = {
  '/.well-known/oauth-protected-resource': () => oauth.protectedResourceMetadata(base()),
  '/.well-known/oauth-protected-resource/mcp': () => oauth.protectedResourceMetadata(base()),
  '/.well-known/oauth-authorization-server': () => oauth.authorizationServerMetadata(base()),
};

/** @param {any} req @param {any} res @param {URL} url @param {any} helpers */
async function oauthRoute(req, res, url, helpers) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /oauth/authorize') { await authorizePage(req, res, url, helpers); return; }
  if (route === 'POST /oauth/authorize') { await authorizeDecision(req, res, helpers); return; }
  if (route === 'POST /oauth/token') {
    const form = await readFormOr400(req, res, helpers);
    if (!form) return;
    const result = oauth.exchangeToken(form, { store: services().store, base: base() });
    sendJson(res, result.status, result.body, CORS);
    return;
  }
  if (route === 'POST /oauth/register') {
    let body;
    try { body = await helpers.readJson(req); } catch { sendJson(res, 400, { error: 'invalid_client_metadata' }, CORS); return; }
    const result = oauth.registerClient(body, { store: services().store });
    sendJson(res, result.status, result.body, CORS);
    return;
  }
  sendJson(res, 405, { error: 'method_not_allowed' }, CORS);
}

/**
 * Rotas públicas do conector. Devolve false quando a rota não é dele ou o MCP está desligado.
 * @param {any} req @param {any} res @param {URL} url @param {any} helpers
 */
async function handleMcpPublic(req, res, url, helpers) {
  const pathname = url.pathname;
  const ours = pathname === '/mcp' || pathname.startsWith('/oauth/') || pathname.startsWith('/.well-known/oauth-');
  if (!ours || !enabled()) return false;
  if (req.method === 'OPTIONS' && pathname !== '/mcp') { res.writeHead(204, CORS); res.end(); return true; }
  if (pathname === '/mcp') { await mcpEndpoint(req, res, helpers); return true; }
  if (Object.hasOwn(WELL_KNOWN, pathname)) {
    if (req.method !== 'GET') { sendJson(res, 405, { error: 'method_not_allowed' }, { ...CORS, Allow: 'GET' }); return true; }
    sendJson(res, 200, WELL_KNOWN[pathname](), { ...CORS, 'Cache-Control': 'max-age=300' });
    return true;
  }
  if (!pathname.startsWith('/oauth/')) return false;
  const retryAfter = oauthAllowed(req, helpers);
  if (retryAfter) { tooMany(res, retryAfter, CORS); return true; }
  await oauthRoute(req, res, url, helpers);
  return true;
}

/**
 * API de gestão para a Configuração: clientes autorizados, revogação e registro de acessos.
 * Roda depois da checagem de origem do servidor e exige sessão.
 * @param {any} req @param {any} res @param {URL} url @param {any} helpers
 */
async function handleMcpAdmin(req, res, url, helpers) {
  if (!url.pathname.startsWith('/api/mcp/')) return false;
  if (!helpers.authed(req, res)) { sendJson(res, 401, { ok: false, error: 'unauthorized' }); return true; }
  const s = services();
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/mcp/status') {
    const on = enabled();
    sendJson(res, 200, { ok: true, enabled: on, resource: on ? oauth.endpoints(base()).resource : null,
      reason: on ? null : offReason() });
  } else if (route === 'GET /api/mcp/clients') {
    sendJson(res, 200, { ok: true, clients: s.store.listAuthorized() });
  } else if (route === 'POST /api/mcp/clients/revoke') {
    let body;
    try { body = await helpers.readJson(req); } catch { body = null; }
    const clientId = body?.clientId;
    if (typeof clientId !== 'string' || !clientId || clientId.length > 2000) { sendJson(res, 400, { ok: false, error: 'invalid_request' }); return true; }
    sendJson(res, 200, { ok: true, revoked: s.store.revokeClient(clientId) });
  } else if (route === 'GET /api/mcp/log') {
    sendJson(res, 200, { ok: true, entries: s.log.tail(Number(url.searchParams.get('n') || 50)) });
  } else {
    sendJson(res, 404, { ok: false, error: 'not_found' });
  }
  return true;
}

/** Encerrar todas as sessões (ou trocar a senha) também derruba o acesso dos conectores. */
function revokeAllMcp() {
  services().store.revokeAll();
}

/**
 * Volta do login para o consentimento, se o pedido veio de /oauth/authorize.
 * @param {string|undefined} cookieHeader @returns {string|null}
 */
function oauthReturnPath(cookieHeader) {
  for (const part of String(cookieHeader || '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== oauth.RETURN_COOKIE) continue;
    let value;
    try { value = decodeURIComponent(rest.join('=')); } catch { return null; }
    return value.startsWith('/oauth/authorize?') && !/[\r\n\\]/.test(value) ? value : null;
  }
  return null;
}

/** Set-Cookie que apaga o cookie de retorno. @param {boolean} secure */
function clearReturnCookie(secure) {
  return `${oauth.RETURN_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}

module.exports = { handleMcpPublic, handleMcpAdmin, revokeAllMcp, oauthReturnPath, clearReturnCookie, services };
