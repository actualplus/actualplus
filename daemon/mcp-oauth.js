'use strict';
// @ts-check
// OAuth 2.1 do conector MCP: o Actual+ é ao mesmo tempo o servidor de
// autorização e o recurso. Clientes públicos (sem segredo), PKCE S256
// obrigatório, `resource` (RFC 8707) preso à URL do `/mcp`, redirect_uri
// comparada exatamente com a registrada.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { localizeTemplate, escapeHtml } = require('../lib/localized-template.js');
const { validClientMetadata, clientIdUrl } = require('./mcp-client-metadata.js');
const { SCOPE } = require('./mcp-store.js');

const CSRF_TTL_MS = 10 * 60 * 1000;
const RETURN_COOKIE = 'oauth_return';
const WEBSITE_URL = 'https://actualpl.us';
const PKCE = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CSRF_SECRET = crypto.randomBytes(32);
const TEMPLATE = path.join(__dirname, '..', 'web', 'oauth-authorize.html');
const AUTH_PARAMS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];

/** @param {string} base URL pública sem barra final */
function endpoints(base) {
  return { issuer: base, resource: `${base}/mcp`, resourceMetadata: `${base}/.well-known/oauth-protected-resource/mcp`,
    authorize: `${base}/oauth/authorize`, token: `${base}/oauth/token`, register: `${base}/oauth/register` };
}

/** @param {string} base */
function protectedResourceMetadata(base) {
  const e = endpoints(base);
  return { resource: e.resource, authorization_servers: [e.issuer], scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'], resource_name: 'Actual+', resource_documentation: WEBSITE_URL };
}

/** @param {string} base */
function authorizationServerMetadata(base) {
  const e = endpoints(base);
  return { issuer: e.issuer, authorization_endpoint: e.authorize, token_endpoint: e.token, registration_endpoint: e.register,
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
    service_documentation: WEBSITE_URL };
}

/** Escopo pedido: vazio ou só `leitura`. @param {string|null} scope */
const validScope = scope => !scope || scope.split(' ').filter(Boolean).every(item => item === SCOPE);

/** `resource` ausente vale o `/mcp`; presente, tem de ser exatamente ele. @param {string|null} value @param {string} resource */
const validResource = (value, resource) => !value || value.replace(/\/$/, '') === resource;

/**
 * Cliente do pedido: registrado (DCR) ou client_id = URL do documento de metadados.
 * @param {any} store @param {any} resolver @param {string} clientId
 */
async function resolveClient(store, resolver, clientId) {
  if (!clientId || clientId.length > 2000) return null;
  if (!clientIdUrl(clientId)) return store.getClient(clientId);
  try {
    const doc = await resolver.resolve(clientId);
    return store.saveClient({ id: clientId, name: doc.name, redirectUris: doc.redirectUris, kind: 'cimd' });
  } catch { return null; }
}

/**
 * Valida o pedido de autorização. `fatal` não pode voltar ao cliente (cliente ou redirect
 * desconhecidos); `redirectError` volta ao redirect_uri.
 * @param {URLSearchParams} params @param {{store: any, resolver: any, base: string}} deps
 */
async function checkAuthorizeRequest(params, { store, resolver, base }) {
  const get = name => params.get(name);
  const client = await resolveClient(store, resolver, get('client_id') || '');
  const redirectUri = get('redirect_uri') || '';
  if (!client || !client.redirectUris.includes(redirectUri)) return { fatal: 'errorClient' };
  const state = get('state');
  if (state && state.length > 1000) return { fatal: 'errorClient' };
  const { resource } = endpoints(base);
  const problem = get('response_type') !== 'code' ? 'unsupported_response_type'
    : get('code_challenge_method') !== 'S256' || !CHALLENGE.test(get('code_challenge') || '') ? 'invalid_request'
      : !validResource(get('resource'), resource) ? 'invalid_target'
        : !validScope(get('scope')) ? 'invalid_scope' : null;
  if (problem) return { client, redirectUri, state, redirectError: problem };
  return { client, redirectUri, state, challenge: get('code_challenge'), resource };
}

/** URL de retorno com os parâmetros da resposta e o `iss` (RFC 9207). @param {string} redirectUri @param {Record<string, string|null>} values */
function redirectWith(redirectUri, values) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(values)) if (value) url.searchParams.set(key, value);
  return url.href;
}

/** Token anti-CSRF preso à sessão e ao pedido. @param {string} sessionHash @param {URLSearchParams} params @param {number} [at] */
function csrfToken(sessionHash, params, at = Date.now()) {
  const payload = [at, sessionHash, ...AUTH_PARAMS.map(name => params.get(name) || '')].join('\n');
  return `${at}.${crypto.createHmac('sha256', CSRF_SECRET).update(payload).digest('base64url')}`;
}

/** @param {string} token @param {string} sessionHash @param {URLSearchParams} params @param {number} [now] */
function validCsrf(token, sessionHash, params, now = Date.now()) {
  const at = Number(String(token || '').split('.')[0]);
  if (!Number.isFinite(at) || now - at > CSRF_TTL_MS || at > now + 1000) return false;
  const expected = Buffer.from(csrfToken(sessionHash, params, at));
  const given = Buffer.from(String(token));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** @param {string} content @param {any} context */
function renderPage(content, context) {
  return localizeTemplate(fs.readFileSync(TEMPLATE, 'utf8'), context).replace('<!--CONTENT-->', content);
}

/** @param {string} key `errorClient` ou `errorExpired` @param {any} context */
function errorPage(key, context) {
  return renderPage(`<h1>${escapeHtml(context.t('auth:oauth.errorTitle'))}</h1><p>${escapeHtml(context.t(`auth:oauth.${key}`))}</p>`, context);
}

/** Página "Autorizar <cliente> a ler seus dados". @param {{client: any, redirectUri: string, params: URLSearchParams, csrf: string}} request @param {any} context */
function consentPage({ client, redirectUri, params, csrf }, context) {
  const t = (key, values) => escapeHtml(context.t(`auth:oauth.${key}`, values));
  const hidden = AUTH_PARAMS.filter(name => params.get(name) !== null)
    .map(name => `<input type="hidden" name="${name}" value="${escapeHtml(params.get(name))}">`).join('');
  const host = new URL(redirectUri).host;
  const heading = t('heading', { client: '\u0000' }).replace('\u0000', `<span class="oauth-client">${escapeHtml(client.name)}</span>`);
  return renderPage(`<h1>${heading}</h1>
  <p>${t('redirect', { host })}</p>
  <div class="oauth-scope"><p><strong>${t('scopeTitle')}</strong></p><p>${t('scope')}</p></div>
  <p>${t('revoke')}</p>
  <form method="POST" action="/oauth/authorize">${hidden}<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
    <div class="oauth-actions">
      <button type="submit" name="decision" value="deny" class="btn btn--ghost">${t('deny')}</button>
      <button type="submit" name="decision" value="allow" class="btn btn--primary">${t('allow')}</button>
    </div>
  </form>`, context);
}

/** Verificador PKCE S256 contra o desafio guardado. @param {string} verifier @param {string} challenge */
function pkceMatches(verifier, challenge) {
  if (!PKCE.test(verifier || '')) return false;
  const computed = Buffer.from(crypto.createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && crypto.timingSafeEqual(computed, expected);
}

/**
 * POST /oauth/token. Devolve `{status, body}`.
 * @param {URLSearchParams} form @param {{store: any, base: string}} deps
 */
function exchangeToken(form, { store, base }) {
  const { resource } = endpoints(base);
  const grant = form.get('grant_type');
  const clientId = form.get('client_id') || '';
  const error = (code, status = 400) => ({ status, body: { error: code } });
  if (!store.getClient(clientId)) return error('invalid_client', 401);
  if (!validResource(form.get('resource'), resource)) return error('invalid_target');
  if (grant === 'authorization_code') {
    const entry = store.consumeCode(form.get('code') || '');
    if (!entry || entry.clientId !== clientId || entry.redirectUri !== form.get('redirect_uri')) return error('invalid_grant');
    if (!pkceMatches(form.get('code_verifier') || '', entry.challenge)) return error('invalid_grant');
    return { status: 200, body: store.issueTokens({ clientId, resource: entry.resource }) };
  }
  if (grant === 'refresh_token') {
    const result = store.refreshTokens({ refreshToken: form.get('refresh_token') || '', clientId, resource });
    return result.tokens ? { status: 200, body: result.tokens } : error(result.error);
  }
  return error('unsupported_grant_type');
}

/**
 * POST /oauth/register (RFC 7591), só clientes públicos.
 * @param {any} body @param {{store: any}} deps
 */
function registerClient(body, { store }) {
  let meta;
  try { meta = validClientMetadata(body, null); } catch (error) {
    return { status: 400, body: { error: error.message === 'invalid_redirect_uri' ? 'invalid_redirect_uri' : 'invalid_client_metadata' } };
  }
  let client;
  try { client = store.saveClient({ name: meta.name, redirectUris: meta.redirectUris, kind: 'dcr' }); } catch {
    return { status: 400, body: { error: 'invalid_client_metadata', error_description: 'limite de clientes registrados atingido' } };
  }
  return { status: 201, body: { client_id: client.id, client_id_issued_at: Math.floor(client.createdAt / 1000), client_name: client.name,
    redirect_uris: client.redirectUris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], scope: SCOPE } };
}

module.exports = { endpoints, protectedResourceMetadata, authorizationServerMetadata, checkAuthorizeRequest, redirectWith,
  csrfToken, validCsrf, consentPage, errorPage, exchangeToken, registerClient, pkceMatches, RETURN_COOKIE, AUTH_PARAMS };
