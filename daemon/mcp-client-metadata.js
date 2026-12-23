'use strict';
// @ts-check
// Client ID Metadata Document: o client_id é uma URL https e o documento JSON
// nela descreve o cliente. Buscar URL escolhida por terceiros é SSRF em
// potencial, então: só https na porta padrão, nome resolvido antes e conexão
// presa ao IP conferido (nada de IP privado, loopback, link-local, CGNAT ou
// multicast), sem seguir redirecionamento, com tempo e tamanho limitados.

const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');

const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024;
const CACHE_MS = 60 * 60 * 1000;
const MAX_CACHE = 50;

const V4_BLOCKED = new net.BlockList();
for (const [prefix, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) V4_BLOCKED.addSubnet(String(prefix), Number(bits), 'ipv4');
const V6_BLOCKED = new net.BlockList();
for (const [prefix, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32],
  ['64:ff9b::', 96]]) V6_BLOCKED.addSubnet(String(prefix), Number(bits), 'ipv6');

/**
 * Endereço público? IPv4 mapeado em IPv6 (`::ffff:a.b.c.d`) vale pelo IPv4. Listas
 * separadas porque o BlockList do Node casa IPv4 com sub-redes IPv6 mapeadas.
 * @param {string} address
 */
function isPublicIp(address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPublicIp(mapped[1]);
  const family = net.isIP(address);
  if (family === 4) return !V4_BLOCKED.check(address, 'ipv4');
  if (family === 6) return !/^::ffff:/i.test(address) && !V6_BLOCKED.check(address, 'ipv6');
  return false;
}

/**
 * URL aceita como client_id: https, porta padrão, com caminho, sem credenciais nem fragmento.
 * @param {string} value @returns {URL|null}
 */
function clientIdUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/') return null;
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) return null;
  if (url.href !== value) return null;
  return url;
}

const MAX_REDIRECTS = 5;
const MAX_NAME = 100;

/**
 * redirect_uri aceita: https, ou http só em loopback (clientes de desktop e o Inspector).
 * Sem fragmento e sem credenciais. @param {unknown} value
 */
function validRedirectUri(value) {
  if (typeof value !== 'string' || value.length > 2000) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/** Nome de cliente exibível: texto de terceiro, sem controle e curto. @param {unknown} value @param {string} fallback */
function clientName(value, fallback) {
  const text = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim() : '';
  return (text || fallback).slice(0, MAX_NAME);
}

/**
 * Metadados de cliente público (RFC 7591 / documento de metadados), já normalizados.
 * `grant_types` precisa incluir `authorization_code` e `response_types`, `code` (ou vir
 * ausentes, quando valem esses padrões). Tipos que o servidor não suporta são ignorados
 * — ele só emite `authorization_code` e `refresh_token` — em vez de recusar o cliente.
 * @param {any} doc @param {string|null} clientId URL esperada no documento, ou null no registro dinâmico
 * @returns {{id: string, name: string, redirectUris: string[]}}
 */
function validClientMetadata(doc, clientId) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('invalid_client_metadata');
  if (clientId !== null && doc.client_id !== clientId) throw new Error('invalid_client_metadata');
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECTS || !uris.every(validRedirectUri)) throw new Error('invalid_redirect_uri');
  // CIMD no ChatGPT: a lista plural anuncia os métodos que o cliente aceita, e o
  // campo legado singular só expressa preferência. O servidor só aceita `none`
  // (cliente público), então basta a lista incluir `none`; sem a lista, vale o
  // campo legado. Documento com lista malformada é recusado, não interpretado.
  const methods = doc.token_endpoint_auth_methods_supported;
  let method;
  if (methods !== undefined) {
    if (!Array.isArray(methods) || !methods.length || !methods.every(item => typeof item === 'string')) throw new Error('invalid_client_metadata');
    method = methods.includes('none') ? 'none' : null;
  } else {
    method = doc.token_endpoint_auth_method ?? 'none';
  }
  if (method !== 'none') throw new Error('invalid_client_metadata');
  const grants = doc.grant_types ?? ['authorization_code'];
  if (!Array.isArray(grants) || !grants.includes('authorization_code')) throw new Error('invalid_client_metadata');
  const responses = doc.response_types ?? ['code'];
  if (!Array.isArray(responses) || !responses.includes('code')) throw new Error('invalid_client_metadata');
  const fallback = clientId ? new URL(clientId).hostname : new URL(uris[0]).hostname;
  return { id: clientId || '', name: clientName(doc.client_name, fallback), redirectUris: [...new Set(uris)] };
}

/** @param {string} host @param {(host: string, options: any) => Promise<Array<{address: string, family: number}>>} lookup */
async function publicAddress(host, lookup) {
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(entry => !isPublicIp(entry.address))) throw new Error('client_metadata_private_address');
  return addresses[0];
}

/** @param {URL} url @param {{address: string, family: number}} target @returns {Promise<string>} */
function fetchPinned(url, target) {
  return new Promise((resolve, reject) => {
    const request = https.get({
      host: url.hostname, servername: url.hostname, path: url.pathname + url.search, port: 443,
      headers: { Accept: 'application/json', 'User-Agent': 'actualplus-mcp' }, timeout: TIMEOUT_MS,
      lookup: (_host, options, callback) => (options?.all
        ? callback(null, [{ address: target.address, family: target.family }])
        : callback(null, target.address, target.family)),
    }, response => {
      if (response.statusCode !== 200) { response.resume(); reject(new Error(`client_metadata_http_${response.statusCode}`)); return; }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
        if (Buffer.byteLength(body) > MAX_BYTES) { request.destroy(); reject(new Error('client_metadata_too_large')); }
      });
      response.on('end', () => resolve(body));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('client_metadata_timeout')));
    request.on('error', reject);
  });
}

/**
 * @param {{lookup?: (host: string, options: any) => Promise<Array<{address: string, family: number}>>, fetchDocument?: (url: URL, target: any) => Promise<string>, now?: () => number}} [deps]
 */
function createClientMetadataResolver({ lookup = /** @type {any} */ (dns.promises.lookup), fetchDocument = fetchPinned, now = Date.now } = {}) {
  /** @type {Map<string, {at: number, value: any}>} */
  const cache = new Map();
  /**
   * Documento validado: client_id igual à URL, redirect_uris https (ou loopback http) e nome.
   * @param {string} clientId
   * @returns {Promise<{id: string, name: string, redirectUris: string[]}>}
   */
  async function resolve(clientId) {
    const url = clientIdUrl(clientId);
    if (!url) throw new Error('client_metadata_invalid_url');
    const hit = cache.get(clientId);
    if (hit && now() - hit.at < CACHE_MS) return hit.value;
    const target = await publicAddress(url.hostname, lookup);
    const body = await fetchDocument(url, target);
    let doc;
    try { doc = JSON.parse(body); } catch { throw new Error('client_metadata_invalid_json'); }
    const value = validClientMetadata(doc, clientId);
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(clientId, { at: now(), value });
    return value;
  }
  return { resolve };
}

module.exports = { createClientMetadataResolver, isPublicIp, clientIdUrl, validRedirectUri, validClientMetadata };
