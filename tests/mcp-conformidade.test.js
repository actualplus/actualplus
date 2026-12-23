'use strict';
// Conformidade do conector MCP com o SDK oficial (@modelcontextprotocol/sdk, só em
// devDependencies). O servidor não usa o SDK em produção; este teste é o guardião:
// o cliente oficial percorre descoberta OAuth, registro dinâmico (e Client ID Metadata
// Document), PKCE, initialize, tools/list e tools/call em todas as ferramentas, e os
// esquemas zod exportados pelo SDK validam cada resposta. Ao atualizar o SDK, rode este
// arquivo.
//
// Os dados são os do banco sintético das capturas (`tools/screenshots/demo/build.js`: livro
// semeado no schema real do Actual, relógio do processo em 12/06/2026), lidos pelas mesmas
// fontes que o daemon usa em produção. Cada arquivo de teste roda em processo próprio, então
// o relógio e o banco não vazam para os outros.
require('./_setup');
const { getDb } = require('../lib/db.js');
// Sem valor exportado em uso: importar o montador semeia o banco sintético e fixa o
// relógio do processo em 12/06/2026, como as capturas.
require('../tools/screenshots/demo/build.js');

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { UnauthorizedError, auth, refreshAuthorization, discoverAuthorizationServerMetadata } = require('@modelcontextprotocol/sdk/client/auth.js');
const { InvalidGrantError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');
const sdk = require('@modelcontextprotocol/sdk/types.js');
const config = require('../config/config.js');
const { startTestServer, req, login } = require('./_http-helpers.js');
const { defaultSources } = require('../daemon/mcp-tool-calls.js');
const mcpHttp = require('../daemon/mcp-http.js');
const { SUPPORTED_VERSIONS, LATEST_VERSION } = require('../daemon/mcp-server.js');
const { TOOLS, ARGS_DE_TESTE } = require('../daemon/mcp-tools.js');
const { createClientMetadataResolver } = require('../daemon/mcp-client-metadata.js');
const { createWindowLimiter, createTokenBucketLimiter } = require('../daemon/mcp-log.js');
const { forget } = require('./_documentos');

const BASE = 'https://financas.exemplo.com';
const RESOURCE = `${BASE}/mcp`;
const REDIRECT = 'https://cliente.exemplo.org/oauth/callback';
const CIMD_URL = 'https://cliente.exemplo.org/oauth/metadata.json';
const MCP_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

let server;
/** @type {typeof fetch} Cliente fala com a URL pública; a conexão vai ao servidor de teste. */
let fetchLocal;

before(async () => {
  server = await startTestServer();
  fetchLocal = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const target = url.startsWith(BASE) ? `http://127.0.0.1:${server.port}${url.slice(BASE.length)}` : url;
    if (input instanceof Request) return fetch(new Request(target, input), init);
    return fetch(target, init);
  };
});
after(async () => { await server.stop(); });
beforeEach(() => {
  forget('mcp-oauth');
  fs.rmSync(path.join(config.CACHE_DIR, 'mcp-acessos.log'), { force: true });
  const db = getDb();
  db.prepare('DELETE FROM mcp_acessos').run();
  db.prepare("DELETE FROM importacoes_legado WHERE nome = 'mcp_acessos'").run();
  config.mcp.enabled = true;
  config.frontend.publicUrl = BASE;
  const services = mcpHttp.services();
  services.sources = defaultSources();
  services.resolver = createClientMetadataResolver();
  services.toolLimiter = createTokenBucketLimiter({ burst: 1000, refillPerMin: 60_000 });
  services.requestLimiter = createWindowLimiter({ max: 1000, windowMs: 60_000 });
  services.oauthLimiter = createWindowLimiter({ max: 1000, windowMs: 60_000 });
  services.oauthGlobal = createWindowLimiter({ max: 1000, windowMs: 60_000 });
});

/**
 * OAuthClientProvider em memória, como o de um cliente real. A "navegação" para a tela de
 * autorização só guarda a URL; o teste faz login e consentimento por HTTP.
 * @param {{clientMetadataUrl?: string}} [options]
 */
function memoryProvider({ clientMetadataUrl } = {}) {
  const memo = { client: undefined, tokens: undefined, verifier: '', authorizationUrl: /** @type {URL|null} */ (null) };
  return {
    memo,
    get redirectUrl() { return REDIRECT; },
    ...(clientMetadataUrl ? { clientMetadataUrl } : {}),
    get clientMetadata() {
      return { client_name: 'Cliente de conformidade', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none' };
    },
    clientInformation: () => memo.client,
    saveClientInformation: info => { memo.client = info; },
    tokens: () => memo.tokens,
    saveTokens: tokens => { memo.tokens = tokens; },
    redirectToAuthorization: url => { memo.authorizationUrl = url; },
    saveCodeVerifier: verifier => { memo.verifier = verifier; },
    codeVerifier: () => memo.verifier,
  };
}

/** Login e "Permitir" na tela de consentimento; devolve o código do redirecionamento. @param {URL} authorizationUrl */
async function consent(authorizationUrl) {
  assert.equal(authorizationUrl.origin, BASE);
  const cookie = await login(server.port);
  const query = authorizationUrl.search.slice(1);
  const page = await req(server.port, `/oauth/authorize?${query}`, { headers: { Cookie: cookie } });
  assert.equal(page.status, 200, page.body);
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1];
  const res = await req(server.port, '/oauth/authorize', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' },
    body: `${query}&${new URLSearchParams({ csrf: String(csrf), decision: 'allow' })}` });
  assert.equal(res.status, 303, res.body);
  const back = new URL(res.headers.location);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('iss'), BASE);
  return String(back.searchParams.get('code'));
}

const newTransport = provider => new StreamableHTTPClientTransport(new URL(RESOURCE), { authProvider: provider, fetch: fetchLocal });
const newClient = () => new Client({ name: 'conformidade', version: '1.0.0' });

/**
 * Fluxo do cliente oficial: o primeiro connect recebe 401, descobre os metadados, registra
 * (ou usa o client_id URL) e pede autorização; depois do consentimento, troca o código e conecta.
 * @param {ReturnType<typeof memoryProvider>} provider
 */
async function connectWithOAuth(provider) {
  await assert.rejects(newClient().connect(newTransport(provider)), UnauthorizedError);
  assert.ok(provider.memo.authorizationUrl, 'o SDK pediu a tela de autorização');
  const params = provider.memo.authorizationUrl.searchParams;
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('resource'), RESOURCE);
  const transport = newTransport(provider);
  await transport.finishAuth(await consent(provider.memo.authorizationUrl));
  assert.ok(provider.memo.tokens?.access_token);
  const client = newClient();
  await client.connect(transport);
  return client;
}

/** POST cru ao /mcp com o token do provider, para checar o que o cliente oficial não expõe. */
async function rawRpc(accessToken, body, headers = {}) {
  const res = await req(server.port, '/mcp', { method: 'POST',
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${accessToken}`, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, headers: res.headers, body: res.body ? JSON.parse(res.body) : null };
}

/**
 * Erro JSON-RPC validado pelo esquema do SDK. Erro sem pedido identificável leva `id: null`
 * (JSON-RPC 2.0, e é o que o transporte do próprio SDK envia), que o esquema só aceita ausente.
 */
function errorResponse(body) {
  const { id, ...rest } = body;
  return sdk.JSONRPCErrorResponseSchema.parse(id === null ? rest : body).error;
}

test('versões do servidor: a mais nova é a do SDK e todas são aceitas pelo cliente oficial', () => {
  assert.equal(LATEST_VERSION, sdk.LATEST_PROTOCOL_VERSION);
  for (const version of SUPPORTED_VERSIONS) assert.ok(sdk.SUPPORTED_PROTOCOL_VERSIONS.includes(version), version);
});

test('cliente oficial: 401 → metadados → DCR → PKCE → initialize → tools/list → tools/call → refresh', async () => {
  const provider = memoryProvider();
  const client = await connectWithOAuth(provider);
  assert.match(String(provider.memo.client?.client_id), /^mcp_/, 'registro dinâmico');

  assert.equal(client.getServerVersion()?.name, 'actualplus');
  assert.ok(client.getServerCapabilities()?.tools);
  assert.ok(client.getInstructions());

  const { tools } = await client.listTools();
  assert.equal(tools.length, TOOLS.length);
  assert.deepEqual(tools.map(tool => tool.name).sort(), TOOLS.map(tool => tool.name).sort());
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations?.destructiveHint, false, tool.name);
    assert.equal(tool.outputSchema?.type, 'object', tool.name);
  }

  /** @type {Record<string, any>} */
  const results = {};
  for (const tool of tools) {
    const args = ARGS_DE_TESTE[tool.name] ?? {};
    const result = await client.callTool({ name: tool.name, arguments: typeof args === 'function' ? args(results) : args });
    sdk.CallToolResultSchema.parse(result);
    assert.equal(result.isError, false, `${tool.name}: ${JSON.stringify(result.content)}`);
    assert.ok(result.structuredContent, tool.name);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, tool.name);
    results[tool.name] = result.structuredContent;
  }
  assert.ok(results.buscar_transacoes.rows.length > 0, 'lançamentos do banco sintético');
  assert.deepEqual(results.listar_favorecidos.rows.map(row => row.name), ['Padaria Central']);
  await client.close();

  const before = provider.memo.tokens;
  assert.equal(await auth(provider, { serverUrl: RESOURCE, fetchFn: fetchLocal }), 'AUTHORIZED');
  const after = provider.memo.tokens;
  assert.notEqual(after.refresh_token, before.refresh_token, 'refresh com rotação');
  assert.notEqual(after.access_token, before.access_token);
  assert.equal((await rawRpc(after.access_token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200);
  assert.equal((await rawRpc(before.access_token, { jsonrpc: '2.0', id: 2, method: 'ping' })).status, 401);

  const metadata = await discoverAuthorizationServerMetadata(BASE, { fetchFn: fetchLocal });
  await assert.rejects(refreshAuthorization(BASE, { metadata, clientInformation: provider.memo.client, refreshToken: before.refresh_token,
    resource: new URL(RESOURCE), fetchFn: fetchLocal }), InvalidGrantError, 'refresh antigo reapresentado');
  assert.equal((await rawRpc(after.access_token, { jsonrpc: '2.0', id: 3, method: 'ping' })).status, 401, 'família revogada');
});

test('cliente oficial com Client ID Metadata Document: client_id é a URL, sem registro dinâmico', async () => {
  mcpHttp.services().resolver = createClientMetadataResolver({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchDocument: async url => JSON.stringify({ client_id: url.href, client_name: 'Cliente CIMD', redirect_uris: [REDIRECT] }),
  });
  const provider = memoryProvider({ clientMetadataUrl: CIMD_URL });
  const client = await connectWithOAuth(provider);
  assert.equal(provider.memo.client?.client_id, CIMD_URL);
  assert.equal(provider.memo.authorizationUrl?.searchParams.get('client_id'), CIMD_URL);
  const result = await client.callTool({ name: 'listar_contas', arguments: {} });
  assert.equal(result.isError, false);
  await client.close();
  assert.equal(await auth(provider, { serverUrl: RESOURCE, fetchFn: fetchLocal }), 'AUTHORIZED');
});

test('respostas validadas pelos esquemas do SDK: initialize em cada versão, erros JSON-RPC e isError', async () => {
  const provider = memoryProvider();
  await (await connectWithOAuth(provider)).close();
  const token = provider.memo.tokens.access_token;
  const clientInfo = { name: 'conformidade', version: '1.0.0' };

  for (const version of sdk.SUPPORTED_PROTOCOL_VERSIONS) {
    const init = await rawRpc(token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo } });
    const result = sdk.InitializeResultSchema.parse(sdk.JSONRPCResultResponseSchema.parse(init.body).result);
    assert.ok(sdk.SUPPORTED_PROTOCOL_VERSIONS.includes(result.protocolVersion), version);
    assert.equal(result.protocolVersion, SUPPORTED_VERSIONS.includes(version) ? version : LATEST_VERSION, version);
  }
  const unknown = await rawRpc(token, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01', capabilities: {}, clientInfo } });
  assert.equal(sdk.InitializeResultSchema.parse(unknown.body.result).protocolVersion, sdk.LATEST_PROTOCOL_VERSION);

  const list = await rawRpc(token, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, { 'MCP-Protocol-Version': sdk.LATEST_PROTOCOL_VERSION });
  assert.equal(sdk.ListToolsResultSchema.parse(list.body.result).tools.length, TOOLS.length);

  const errorOf = async (body, headers = {}) => {
    const res = await rawRpc(token, body, headers);
    return { status: res.status, error: errorResponse(res.body) };
  };
  assert.equal((await errorOf({ jsonrpc: '2.0', id: 4, method: 'resources/list' })).error.code, sdk.ErrorCode.MethodNotFound);
  assert.equal((await errorOf({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nao_existe' } })).error.code,
    sdk.ErrorCode.InvalidParams);
  const invalid = await errorOf({ jsonrpc: '1.0', id: 6, method: 'ping' });
  assert.deepEqual([invalid.status, invalid.error.code], [400, sdk.ErrorCode.InvalidRequest]);

  const badArgs = await rawRpc(token, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'resumo_mes', arguments: { mes: 'junho' } } });
  const toolError = sdk.CallToolResultSchema.parse(badArgs.body.result);
  assert.equal(toolError.isError, true, 'argumento inválido é erro da ferramenta, não do protocolo');
  assert.equal(toolError.structuredContent, undefined);
});

test('transporte como o do SDK: versão no cabeçalho, Accept, Content-Type e JSON inválido', async () => {
  const provider = memoryProvider();
  await (await connectWithOAuth(provider)).close();
  const token = provider.memo.tokens.access_token;
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  const transportError = async (status, headers, body = JSON.stringify(ping)) => {
    const res = await req(server.port, '/mcp', { method: 'POST', headers: { ...MCP_HEADERS, Authorization: `Bearer ${token}`, ...headers }, body });
    assert.equal(res.status, status, JSON.stringify(headers));
    return errorResponse(JSON.parse(res.body));
  };

  for (const version of SUPPORTED_VERSIONS) {
    assert.equal((await rawRpc(token, ping, { 'MCP-Protocol-Version': version })).status, 200, version);
  }
  const version = await transportError(400, { 'MCP-Protocol-Version': '2099-01-01' });
  assert.equal(version.code, sdk.ErrorCode.ConnectionClosed);
  assert.match(version.message, /Unsupported protocol version/);
  assert.equal((await transportError(406, { Accept: 'application/json' })).code, sdk.ErrorCode.ConnectionClosed);
  assert.equal((await transportError(406, { Accept: 'text/event-stream' })).code, sdk.ErrorCode.ConnectionClosed);
  assert.equal((await transportError(415, { 'Content-Type': 'text/plain' })).code, sdk.ErrorCode.ConnectionClosed);
  assert.equal((await transportError(400, {}, '{"jsonrpc":')).code, sdk.ErrorCode.ParseError);
  assert.equal((await transportError(403, { Origin: 'https://evil.example' })).code, sdk.ErrorCode.ConnectionClosed);
  const get = await req(server.port, '/mcp', { headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` } });
  assert.equal(get.status, 405, 'sem fluxo SSE: o cliente oficial segue só com POST');
});

test('SDK só em devDependencies: fora de dependencies, do código do daemon e da imagem', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.match(pkg.devDependencies['@modelcontextprotocol/sdk'], /^\d+\.\d+\.\d+$/, 'versão fixada');
  assert.equal(pkg.dependencies['@modelcontextprotocol/sdk'], undefined);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8'), /npm ci --omit=dev/);
  const daemon = path.join(__dirname, '..', 'daemon');
  for (const file of fs.readdirSync(daemon).filter(name => name.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(daemon, file), 'utf8'), /@modelcontextprotocol\//, file);
  }
});
