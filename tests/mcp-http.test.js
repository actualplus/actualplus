'use strict';
// Conector MCP ponta a ponta no servidor HTTP do daemon: desligado = 404,
// metadados OAuth, registro dinâmico, consentimento com sessão, token com PKCE,
// rotação de refresh, revogação, limites e as chamadas JSON-RPC.
require('./_setup');

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/config.js');
const { startTestServer, req, reqBuffer, login } = require('./_http-helpers.js');
const { fakeSources } = require('./_mcp-fixture.js');
const mcpHttp = require('../daemon/mcp-http.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { createClientMetadataResolver } = require('../daemon/mcp-client-metadata.js');
const { createWindowLimiter, createTokenBucketLimiter } = require('../daemon/mcp-log.js');
const { forget } = require('./_documentos');
const { getDb } = require('../lib/db.js');

const BASE = 'https://financas.exemplo.com';
const RESOURCE = `${BASE}/mcp`;
const MCP_BASE = 'https://mcp.exemplo.com';
const MCP_RESOURCE = `${MCP_BASE}/mcp`;
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
let server;

before(async () => { server = await startTestServer(); });
after(async () => { await server.stop(); });
beforeEach(() => {
  forget('mcp-oauth');
  fs.rmSync(path.join(config.CACHE_DIR, 'mcp-acessos.log'), { force: true });
  const db = getDb();
  db.prepare('DELETE FROM mcp_acessos').run();
  db.prepare("DELETE FROM importacoes_legado WHERE nome = 'mcp_acessos'").run();
  config.mcp.enabled = true;
  config.mcp.publicUrl = '';
  config.frontend.publicUrl = BASE;
  const services = mcpHttp.services();
  services.sources = fakeSources();
  services.resolver = createClientMetadataResolver();
  services.toolLimiter = createTokenBucketLimiter({ burst: 30, refillPerMin: 60 });
  services.requestLimiter = createWindowLimiter({ max: 300, windowMs: 60_000 });
  services.oauthLimiter = createWindowLimiter({ max: 30, windowMs: 60_000 });
  services.oauthGlobal = createWindowLimiter({ max: 300, windowMs: 60_000 });
});

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
};
const form = values => new URLSearchParams(values).toString();
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
const JSON_RPC = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

/** @param {Record<string, any>} [body] */
async function register(body = { client_name: 'Claude', redirect_uris: [REDIRECT] }) {
  const res = await req(server.port, '/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: JSON.parse(res.body) };
}

function authorizeQuery(clientId, challenge, extra = {}) {
  return new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'xyz', scope: 'leitura', resource: RESOURCE, ...extra }).toString();
}

/** Página de consentimento com sessão e decisão enviada; devolve a URL de retorno. */
async function authorize(cookie, clientId, challenge, decision = 'allow', extra = {}) {
  const query = authorizeQuery(clientId, challenge, extra);
  const page = await req(server.port, `/oauth/authorize?${query}`, { headers: { Cookie: cookie } });
  assert.equal(page.status, 200, page.body);
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)[1];
  const res = await req(server.port, '/oauth/authorize', { method: 'POST',
    headers: { ...FORM, Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' },
    body: `${query}&${form({ csrf, decision })}` });
  assert.equal(res.status, 303, res.body);
  return new URL(res.headers.location);
}

async function token(values) {
  const res = await req(server.port, '/oauth/token', { method: 'POST', headers: FORM, body: form(values) });
  return { status: res.status, body: JSON.parse(res.body), headers: res.headers };
}

/** Cliente registrado e autorizado, com o primeiro par de tokens. */
async function connected() {
  const cookie = await login(server.port);
  const { body: client } = await register();
  const { verifier, challenge } = pkce();
  const back = await authorize(cookie, client.client_id, challenge);
  const res = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: REDIRECT,
    client_id: client.client_id, code_verifier: verifier, resource: RESOURCE });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { cookie, clientId: client.client_id, tokens: res.body };
}

let rpcId = 0;
async function rpc(accessToken, method, params = {}, headers = {}) {
  const res = await req(server.port, '/mcp', { method: 'POST',
    headers: { ...JSON_RPC, Authorization: `Bearer ${accessToken}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  return { status: res.status, headers: res.headers, body: res.body ? JSON.parse(res.body) : null };
}
const call = (accessToken, name, args = {}) => rpc(accessToken, 'tools/call', { name, arguments: args });

test('desligado: /mcp, /oauth/* e /.well-known/oauth-* respondem 404', async () => {
  config.mcp.enabled = false;
  for (const path of ['/mcp', '/oauth/token', '/oauth/register', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
    const res = await req(server.port, path, { method: path.startsWith('/.well') ? 'GET' : 'POST' });
    assert.equal(res.status, 404, path);
  }
});

test('metadados RFC 9728 e RFC 8414 com o emissor na URL pública', async () => {
  const resource = JSON.parse((await req(server.port, '/.well-known/oauth-protected-resource/mcp')).body);
  assert.equal(resource.resource, RESOURCE);
  assert.deepEqual(resource.authorization_servers, [BASE]);
  const as = JSON.parse((await req(server.port, '/.well-known/oauth-authorization-server')).body);
  assert.equal(as.issuer, BASE);
  assert.equal(as.token_endpoint, `${BASE}/oauth/token`);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.equal(resource.resource_name, 'Actual+');
  assert.equal(resource.resource_documentation, 'https://actualpl.us');
  assert.equal(as.service_documentation, 'https://actualpl.us');
});

test('URL pública própria do conector: metadados, recurso e quadro usam mcp.publicUrl', async () => {
  config.mcp.publicUrl = MCP_BASE;
  const resource = JSON.parse((await req(server.port, '/.well-known/oauth-protected-resource/mcp')).body);
  assert.deepEqual(resource.resource, MCP_RESOURCE);
  assert.deepEqual(resource.authorization_servers, [MCP_BASE]);
  const as = JSON.parse((await req(server.port, '/.well-known/oauth-authorization-server')).body);
  assert.equal(as.issuer, MCP_BASE);
  assert.equal(as.token_endpoint, `${MCP_BASE}/oauth/token`);

  const cookie = await login(server.port);
  const status = async () => JSON.parse((await req(server.port, '/api/mcp/status', { headers: { Cookie: cookie } })).body);
  assert.deepEqual(await status(), { ok: true, enabled: true, resource: MCP_RESOURCE, reason: null });

  // A própria URL do conector precisa de https e sem caminho; inválida, o
  // conector não liga e o motivo é o de URL pública.
  config.mcp.publicUrl = 'http://mcp.exemplo.com';
  assert.deepEqual(await status(), { ok: true, enabled: false, resource: null, reason: 'publicUrl' });
  config.mcp.publicUrl = `${MCP_BASE}/caminho`;
  assert.equal((await status()).reason, 'publicUrl');
});

test('sem token: 401 com WWW-Authenticate apontando os metadados do recurso', async () => {
  const res = await req(server.port, '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
  assert.match(res.headers['www-authenticate'], /^Bearer resource_metadata="https:\/\/financas\.exemplo\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
  const invalid = await rpc('token-inventado', 'ping');
  assert.equal(invalid.status, 401);
  assert.match(invalid.headers['www-authenticate'], /error="invalid_token"/);
});

test('fluxo completo: DCR → login → consentimento → token com PKCE → tools/list → tools/call', async () => {
  const { body: client } = await register();
  const { verifier, challenge } = pkce();
  const query = authorizeQuery(client.client_id, challenge);
  const anonymous = await req(server.port, `/oauth/authorize?${query}`);
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.location, '/login');
  const returnCookie = /oauth_return=[^;]+/.exec(String(anonymous.headers['set-cookie']))[0];
  const logged = await req(server.port, '/login', { method: 'POST', headers: { ...FORM, Cookie: returnCookie }, body: 'password=testpass' });
  assert.equal(logged.headers.location, `/oauth/authorize?${query}`);
  const cookie = /session=[^;]+/.exec(String(logged.headers['set-cookie']))[0];

  const page = await req(server.port, logged.headers.location, { headers: { Cookie: cookie } });
  assert.match(page.body, /Claude/);
  assert.match(page.body, /claude\.ai/);
  assert.match(page.headers['content-security-policy'], /form-action 'self' https:\/\/claude\.ai/);

  const back = await authorize(cookie, client.client_id, challenge);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'xyz');
  assert.equal(back.searchParams.get('iss'), BASE);
  const res = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: REDIRECT,
    client_id: client.client_id, code_verifier: verifier, resource: RESOURCE });
  assert.equal(res.status, 200);
  assert.equal(res.body.token_type, 'Bearer');
  assert.equal(res.body.expires_in, 3600);
  assert.equal(res.headers['cache-control'], 'no-store');

  const init = await rpc(res.body.access_token, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.body.result.protocolVersion, '2025-11-25');
  assert.equal(init.headers['mcp-session-id'], undefined);
  const list = await rpc(res.body.access_token, 'tools/list');
  assert.equal(list.body.result.tools.length, TOOLS.length);
  const result = await call(res.body.access_token, 'agregar', { groupBy: 'category' });
  assert.equal(result.body.result.isError, false);
  assert.equal(result.body.result.structuredContent.currency, 'BRL');
  assert.deepEqual(JSON.parse(result.body.result.content[0].text), result.body.result.structuredContent);
});

test('negar devolve access_denied ao cliente', async () => {
  const cookie = await login(server.port);
  const { body: client } = await register();
  const back = await authorize(cookie, client.client_id, pkce().challenge, 'deny');
  assert.equal(back.searchParams.get('error'), 'access_denied');
  assert.equal(back.searchParams.get('code'), null);
});

test('primeira senha pendente: MCP não autoriza nem concede acesso', async () => {
  // Um acesso válido antes da troca obrigatória não pode continuar servindo
  // enquanto a senha inicial estiver pendente.
  const { tokens } = await connected();
  const anterior = config.frontend.mustChangePassword;
  config.frontend.mustChangePassword = true;
  try {
    const cookie = await login(server.port);
    const { body: client } = await register();
    const query = authorizeQuery(client.client_id, pkce().challenge);

    const page = await req(server.port, `/oauth/authorize?${query}`, { headers: { Cookie: cookie } });
    assert.equal(page.status, 302);
    assert.equal(page.headers.location, '/primeira-senha');

    const decisao = await req(server.port, '/oauth/authorize', { method: 'POST',
      headers: { ...FORM, Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' },
      body: `${query}&decision=allow` });
    assert.equal(decisao.status, 302);
    assert.equal(decisao.headers.location, '/primeira-senha');

    assert.equal((await rpc(tokens.access_token, 'ping')).status, 403);
  } finally {
    config.frontend.mustChangePassword = anterior;
  }
});

test('PKCE errado, redirect diferente, resource errado e código reutilizado são recusados', async () => {
  const cookie = await login(server.port);
  const { body: client } = await register();
  const { verifier, challenge } = pkce();
  const exchange = async (code, extra = {}) => token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT,
    client_id: client.client_id, code_verifier: verifier, resource: RESOURCE, ...extra });

  let code = (await authorize(cookie, client.client_id, challenge)).searchParams.get('code');
  assert.equal((await exchange(code, { code_verifier: pkce().verifier })).body.error, 'invalid_grant');
  assert.equal((await exchange(code)).body.error, 'invalid_grant', 'código já consumido pela tentativa errada');

  code = (await authorize(cookie, client.client_id, challenge)).searchParams.get('code');
  assert.equal((await exchange(code, { redirect_uri: 'https://claude.ai/outro' })).body.error, 'invalid_grant');

  code = (await authorize(cookie, client.client_id, challenge)).searchParams.get('code');
  assert.equal((await exchange(code, { resource: 'https://outro.exemplo.com/mcp' })).body.error, 'invalid_target');

  code = (await authorize(cookie, client.client_id, challenge)).searchParams.get('code');
  assert.equal((await exchange(code)).status, 200);
  assert.equal((await exchange(code)).body.error, 'invalid_grant', 'código de uso único');
});

test('autorização: redirect não registrado não redireciona; resource errado volta como invalid_target', async () => {
  const cookie = await login(server.port);
  const { body: client } = await register();
  const unknown = await req(server.port, `/oauth/authorize?${authorizeQuery(client.client_id, pkce().challenge, { redirect_uri: 'https://evil.example/cb' })}`, { headers: { Cookie: cookie } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.headers.location, undefined);
  const wrong = await req(server.port, `/oauth/authorize?${authorizeQuery(client.client_id, pkce().challenge, { resource: 'https://outro.exemplo.com/mcp' })}`, { headers: { Cookie: cookie } });
  assert.equal(wrong.status, 302);
  assert.equal(new URL(wrong.headers.location).searchParams.get('error'), 'invalid_target');
  const plain = await req(server.port, `/oauth/authorize?${authorizeQuery(client.client_id, pkce().challenge, { code_challenge_method: 'plain' })}`, { headers: { Cookie: cookie } });
  assert.equal(new URL(plain.headers.location).searchParams.get('error'), 'invalid_request');
});

test('consentimento sem CSRF válido ou de outra origem é recusado', async () => {
  const cookie = await login(server.port);
  const { body: client } = await register();
  const query = authorizeQuery(client.client_id, pkce().challenge);
  const forged = await req(server.port, '/oauth/authorize', { method: 'POST', headers: { ...FORM, Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' },
    body: `${query}&csrf=1.abc&decision=allow` });
  assert.equal(forged.status, 403);
  const page = await req(server.port, `/oauth/authorize?${query}`, { headers: { Cookie: cookie } });
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)[1];
  const crossSite = await req(server.port, '/oauth/authorize', { method: 'POST', headers: { ...FORM, Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' },
    body: `${query}&${form({ csrf, decision: 'allow' })}` });
  assert.equal(crossSite.status, 403);
});

test('refresh: rotação e reuso do refresh antigo revoga a família', async () => {
  const { clientId, tokens } = await connected();
  const first = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId, resource: RESOURCE });
  assert.equal(first.status, 200);
  assert.notEqual(first.body.refresh_token, tokens.refresh_token);
  assert.equal((await rpc(first.body.access_token, 'ping')).status, 200);
  assert.equal((await rpc(tokens.access_token, 'ping')).status, 401, 'acesso anterior foi substituído');

  const reuse = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
  assert.equal(reuse.body.error, 'invalid_grant');
  assert.equal((await rpc(first.body.access_token, 'ping')).status, 401, 'família revogada');
  const after = await token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: clientId });
  assert.equal(after.body.error, 'invalid_grant');
});

test('revogação individual pela API de gestão e por encerrar todas as sessões', async () => {
  const one = await connected();
  const two = await connected();
  const listed = JSON.parse((await req(server.port, '/api/mcp/clients', { headers: { Cookie: one.cookie } })).body);
  assert.equal(listed.clients.length, 2);
  assert.equal(listed.clients[0].name, 'Claude');
  assert.ok(listed.clients[0].authorizedAt && listed.clients[0].lastUsedAt);

  const revoked = await req(server.port, '/api/mcp/clients/revoke', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: one.cookie, 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify({ clientId: one.clientId }) });
  assert.deepEqual(JSON.parse(revoked.body), { ok: true, revoked: true });
  assert.equal((await rpc(one.tokens.access_token, 'ping')).status, 401);
  assert.equal((await rpc(two.tokens.access_token, 'ping')).status, 200);

  const crossSite = await req(server.port, '/api/mcp/clients/revoke', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: two.cookie, 'Sec-Fetch-Site': 'cross-site' }, body: JSON.stringify({ clientId: two.clientId }) });
  assert.equal(crossSite.status, 403);
  assert.equal((await req(server.port, '/api/mcp/clients')).status, 401);

  await req(server.port, '/api/sessions/revoke-all', { method: 'POST', headers: { Cookie: two.cookie, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal((await rpc(two.tokens.access_token, 'ping')).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: two.tokens.refresh_token, client_id: two.clientId })).body.error, 'invalid_grant');
});

test('revogar o cliente pela API recusa a troca de um código obtido antes (invalid_grant)', async () => {
  const { cookie, clientId } = await connected();
  const { verifier, challenge } = pkce();
  const back = await authorize(cookie, clientId, challenge);
  const revoked = await req(server.port, '/api/mcp/clients/revoke', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify({ clientId }) });
  assert.deepEqual(JSON.parse(revoked.body), { ok: true, revoked: true });
  const res = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: REDIRECT,
    client_id: clientId, code_verifier: verifier, resource: RESOURCE });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_grant');
});

test('status de gestão: URL do conector quando ligado e o motivo quando não dá para ligar', async () => {
  const { cookie } = await connected();
  const status = async () => JSON.parse((await req(server.port, '/api/mcp/status', { headers: { Cookie: cookie } })).body);
  assert.deepEqual(await status(), { ok: true, enabled: true, resource: RESOURCE, reason: null });
  config.mcp.enabled = false;
  assert.deepEqual(await status(), { ok: true, enabled: false, resource: null, reason: 'off' });
  config.frontend.publicUrl = 'http://financas.exemplo.com';
  assert.equal((await status()).reason, 'publicUrl');
  config.frontend.publicUrl = `${BASE}/app`;
  assert.equal((await status()).reason, 'publicUrl', 'URL com caminho não serve de emissor');
  config.frontend.publicUrl = BASE;
  config.demo.enabled = true;
  try { assert.equal((await status()).reason, 'demo'); } finally { config.demo.enabled = false; }
});

test('trocar a senha invalida os tokens MCP', async () => {
  const { tokens } = await connected();
  const saved = config.frontend.passwordHash;
  config.frontend.passwordHash = 'scrypt$outra';
  try { assert.equal((await rpc(tokens.access_token, 'ping')).status, 401); } finally { config.frontend.passwordHash = saved; }
});

test('transporte: origem estranha 403, GET 405, versão desconhecida 400, notificação 202, lote recusado', async () => {
  const { tokens } = await connected();
  assert.equal((await rpc(tokens.access_token, 'ping', {}, { Origin: 'https://evil.example' })).status, 403);
  const get = await req(server.port, '/mcp', { headers: { Authorization: `Bearer ${tokens.access_token}` } });
  assert.equal(get.status, 405);
  const version = await rpc(tokens.access_token, 'tools/list', {}, { 'MCP-Protocol-Version': '2026-07-28' });
  assert.equal(version.status, 400);
  assert.equal(version.body.error.code, -32000);
  assert.match(version.body.error.message, /supported versions: 2025-11-25/);
  const notification = await req(server.port, '/mcp', { method: 'POST',
    headers: { ...JSON_RPC, Authorization: `Bearer ${tokens.access_token}` },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(notification.status, 202);
  assert.equal(notification.body, '');
  const batch = await req(server.port, '/mcp', { method: 'POST',
    headers: { ...JSON_RPC, Authorization: `Bearer ${tokens.access_token}` }, body: '[]' });
  assert.equal(batch.status, 400);
  assert.equal((await rpc(tokens.access_token, 'resources/list')).body.error.code, -32601);
});

test('limite de ferramentas: 20 tools/call com handshake antes de cada uma passam', async () => {
  const { tokens } = await connected();
  const initInfo = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } };
  for (let i = 0; i < 20; i++) {
    assert.equal((await rpc(tokens.access_token, 'initialize', initInfo)).status, 200);
    const notification = await req(server.port, '/mcp', { method: 'POST',
      headers: { ...JSON_RPC, Authorization: `Bearer ${tokens.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    assert.equal(notification.status, 202);
    const result = await call(tokens.access_token, 'agregar', { groupBy: 'category' });
    assert.equal(result.status, 200);
    assert.equal(result.body.result.isError, false);
  }
});

test('limite de ferramentas: passar da cota devolve 429 com Retry-After e grava rate_limited', async () => {
  const { cookie, tokens } = await connected();
  for (let i = 0; i < 30; i++) assert.equal((await call(tokens.access_token, 'listar_contas')).status, 200);
  const limited = await call(tokens.access_token, 'buscar_transacoes');
  assert.equal(limited.status, 429);
  assert.deepEqual(limited.body, { error: 'rate_limited' });
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  const { entries } = JSON.parse((await req(server.port, '/api/mcp/log?n=50', { headers: { Cookie: cookie } })).body);
  assert.equal(entries.length, 31);
  assert.equal(entries[0].ok, false);
  assert.equal(entries[0].reason, 'rate_limited');
  assert.equal(entries[0].tool, 'buscar_transacoes');
  assert.equal(entries[0].clientName, 'Claude');
  assert.equal(entries[1].ok, true);
  assert.equal(entries[1].reason, '');
});

test('initialize, tools/list e ping não consomem a cota de ferramentas', async () => {
  const { tokens } = await connected();
  const initInfo = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } };
  for (let i = 0; i < 35; i++) {
    assert.equal((await rpc(tokens.access_token, 'initialize', initInfo)).status, 200);
    assert.equal((await rpc(tokens.access_token, 'tools/list')).status, 200);
    assert.equal((await rpc(tokens.access_token, 'ping')).status, 200);
  }
  for (let i = 0; i < 30; i++) assert.equal((await call(tokens.access_token, 'listar_contas')).status, 200);
  assert.equal((await call(tokens.access_token, 'listar_contas')).status, 429);
});

test('teto de 300 requisições totais por minuto recusa abuso e grava a recusa', async () => {
  const { cookie, tokens } = await connected();
  for (let i = 0; i < 300; i++) assert.equal((await rpc(tokens.access_token, 'ping')).status, 200);
  const limited = await rpc(tokens.access_token, 'ping');
  assert.equal(limited.status, 429);
  assert.deepEqual(limited.body, { error: 'rate_limited' });
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  const { entries } = JSON.parse((await req(server.port, '/api/mcp/log?n=10', { headers: { Cookie: cookie } })).body);
  assert.equal(entries.length, 1);
  assert.deepEqual([entries[0].ok, entries[0].reason, entries[0].tool], [false, 'rate_limited', '']);
});

test('registro de acessos guarda só metadados e é lido pela API de gestão', async () => {
  const { cookie, tokens } = await connected();
  await call(tokens.access_token, 'buscar_transacoes', { text: 'Mercado' });
  await call(tokens.access_token, 'buscar_transacoes', { from: '1999-01-01', to: '1999-01-31' });
  const { entries } = JSON.parse((await req(server.port, '/api/mcp/log?n=10', { headers: { Cookie: cookie } })).body);
  assert.equal(entries.length, 2);
  assert.deepEqual(Object.keys(entries[0]).sort(), ['at', 'client', 'clientName', 'ms', 'ok', 'reason', 'tool']);
  assert.equal(entries[0].reason, '');
  assert.equal(entries[0].ok, false);
  assert.equal(entries[1].ok, true);
  assert.doesNotMatch(JSON.stringify(entries), /Mercado|1999|Bearer|access_token/);
});

test('registro dinâmico recusa cliente confidencial e redirect inseguro; teto de clientes', async () => {
  assert.equal((await register({ redirect_uris: ['http://evil.example/cb'] })).body.error, 'invalid_redirect_uri');
  assert.equal((await register({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' })).body.error, 'invalid_client_metadata');
  assert.equal((await register({ redirect_uris: ['http://127.0.0.1:6274/oauth/callback'] })).status, 201);
  const { MAX_CLIENTS } = require('../daemon/mcp-store.js');
  mcpHttp.services().oauthLimiter = createWindowLimiter({ max: 1000, windowMs: 60_000 });
  for (let i = 1; i < MAX_CLIENTS; i++) assert.equal((await register()).status, 201);
  const full = await register();
  assert.equal(full.status, 400);
  assert.equal(full.body.error, 'invalid_client_metadata');
});

test('registro dinâmico aceita tipos extras e devolve só os suportados', async () => {
  const res = await register({ client_name: 'Cliente Extras', redirect_uris: [REDIRECT],
    grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:jwt-bearer'], response_types: ['code', 'token'] });
  assert.equal(res.status, 201, res.body.error);
  assert.deepEqual(res.body.grant_types, ['authorization_code', 'refresh_token']);
  assert.deepEqual(res.body.response_types, ['code']);
  assert.equal((await register({ redirect_uris: [REDIRECT], grant_types: ['refresh_token'] })).body.error, 'invalid_client_metadata');
  assert.equal((await register({ redirect_uris: [REDIRECT], response_types: ['token'] })).body.error, 'invalid_client_metadata');
});

test('Client ID Metadata Document: client_id URL resolvido com a proteção contra SSRF', async () => {
  const clientId = 'https://cliente.exemplo.org/oauth/metadata.json';
  const fetched = [];
  mcpHttp.services().resolver = createClientMetadataResolver({
    lookup: async host => (host === 'cliente.exemplo.org' ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]),
    fetchDocument: async (url, target) => {
      fetched.push([url.href, target.address]);
      return JSON.stringify({ client_id: url.href, client_name: 'Cliente\u0007 Exemplo', redirect_uris: [REDIRECT] });
    },
  });
  const cookie = await login(server.port);
  const { verifier, challenge } = pkce();
  const back = await authorize(cookie, clientId, challenge);
  assert.deepEqual(fetched[0], [clientId, '93.184.216.34']);
  const res = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: REDIRECT,
    client_id: clientId, code_verifier: verifier });
  assert.equal(res.status, 200);
  const local = await req(server.port, `/oauth/authorize?${authorizeQuery('https://interno.exemplo.org/meta.json', challenge)}`, { headers: { Cookie: cookie } });
  assert.equal(local.status, 400, 'nome que resolve para loopback não é buscado');
  assert.equal(fetched.length, 1);
});

test('Client ID Metadata Document: o documento real do Claude autoriza e troca token', async () => {
  const clientId = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
  const document = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-client-metadata.json'), 'utf8');
  mcpHttp.services().resolver = createClientMetadataResolver({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchDocument: async () => document,
  });
  const cookie = await login(server.port);
  const { verifier, challenge } = pkce();
  const back = await authorize(cookie, clientId, challenge);
  assert.equal(back.origin + back.pathname, REDIRECT);
  const res = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: REDIRECT,
    client_id: clientId, code_verifier: verifier, resource: RESOURCE });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.access_token);
});

test('ChatGPT: CIMD real autoriza, initialize/tools/list publicam metadados e o ícone baixa', async () => {
  const clientId = 'https://chatgpt.com/oauth/client.json';
  const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const document = fs.readFileSync(path.join(__dirname, 'fixtures', 'chatgpt-client-metadata.json'), 'utf8');
  mcpHttp.services().resolver = createClientMetadataResolver({
    lookup: async () => [{ address: '104.18.32.47', family: 4 }],
    fetchDocument: async () => document,
  });
  const cookie = await login(server.port);
  const { verifier, challenge } = pkce();
  const back = await authorize(cookie, clientId, challenge, 'allow', { redirect_uri: redirect });
  assert.equal(back.origin + back.pathname, redirect);
  assert.equal(back.searchParams.get('iss'), BASE);
  assert.ok(back.searchParams.get('code'));

  const res = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: redirect,
    client_id: clientId, code_verifier: verifier, resource: RESOURCE });
  assert.equal(res.status, 200, JSON.stringify(res.body));

  const init = await rpc(res.body.access_token, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'ChatGPT', version: '1' } });
  const info = init.body.result.serverInfo;
  assert.equal(info.name, 'actualplus');
  assert.equal(info.title, 'Actual+');
  assert.match(info.description, /somente leitura/i);
  assert.equal(info.websiteUrl, 'https://actualpl.us');
  assert.match(init.body.result.instructions, /somente leitura/i);

  const list = await rpc(res.body.access_token, 'tools/list');
  assert.equal(list.body.result.tools.length, TOOLS.length);
  for (const tool of list.body.result.tools) {
    assert.equal(typeof tool.title, 'string', `${tool.name}: sem título`);
    assert.notEqual(tool.title, tool.name, `${tool.name}: título repete o nome`);
    assert.equal(tool.annotations.title, tool.title, `${tool.name}: annotations.title divergente`);
    assert.match(tool.description, /^Somente leitura:/, `${tool.name}: descrição sem leitura`);
    for (const [key, spec] of Object.entries(tool.inputSchema.properties || {})) {
      assert.ok(spec.description, `${tool.name}.${key}: parâmetro sem descrição`);
    }
  }
  const bus = list.body.result.tools.find(tool => tool.name === 'buscar_transacoes');
  assert.equal(bus.title, 'Buscar transações');

  const icon = info.icons.find(item => item.mimeType === 'image/png');
  const iconUrl = new URL(icon.src);
  assert.equal(iconUrl.origin, BASE);
  const download = await reqBuffer(server.port, iconUrl.pathname);
  assert.equal(download.status, 200);
  assert.equal(download.headers['content-type'], 'image/png');
  assert.deepEqual([...download.body.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test('CORS em /mcp: pré-voo e respostas para claude.ai e chatgpt.com; outra origem recusada', async () => {
  const ALLOW = 'GET, POST, DELETE, OPTIONS';
  const HEADERS = 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id';
  const EXPOSE = 'WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id';
  for (const origin of ['https://claude.ai', 'https://chatgpt.com']) {
    const preflight = await req(server.port, '/mcp', { method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type' } });
    assert.equal(preflight.status, 204, origin);
    assert.equal(preflight.headers['access-control-allow-origin'], origin);
    assert.equal(preflight.headers['access-control-allow-methods'], ALLOW);
    assert.equal(preflight.headers['access-control-allow-headers'], HEADERS);
    assert.equal(preflight.headers['access-control-expose-headers'], EXPOSE);
    const unauthorized = await req(server.port, '/mcp', { method: 'POST',
      headers: { ...JSON_RPC, Origin: origin }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers['access-control-allow-origin'], origin);
    assert.equal(unauthorized.headers['access-control-expose-headers'], EXPOSE);
  }
  const { tokens } = await connected();
  const allowed = await rpc(tokens.access_token, 'ping', {}, { Origin: 'https://claude.ai' });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers['access-control-allow-origin'], 'https://claude.ai');
  assert.equal(allowed.headers['access-control-expose-headers'], EXPOSE);
  const blocked = await req(server.port, '/mcp', { method: 'OPTIONS',
    headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers['access-control-allow-origin'], undefined);
});

test('limite por IP no /oauth/*', async () => {
  for (let i = 0; i < 30; i++) assert.equal((await token({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'y' })).status, 401);
  const limited = await req(server.port, '/oauth/token', { method: 'POST', headers: FORM, body: 'grant_type=refresh_token' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});
