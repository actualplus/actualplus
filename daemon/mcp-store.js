'use strict';
// @ts-check
// Clientes e tokens do conector MCP, documento `mcp-oauth` do banco único. Como em
// `sessions.json`, o disco guarda só o SHA-256 de cada token: quem copia o banco
// (backup, volume) não ganha acesso.
// Códigos de autorização vivem em memória: duram 60 s e são de uso único.

const crypto = require('node:crypto');
const { createDocumentStore, MANTER } = require('../lib/document-store.js');

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 60 * 1000;
const MAX_CLIENTS = 50;
const UNUSED_CLIENT_MS = 24 * 60 * 60 * 1000;
const MAX_CODES = 100;
const MAX_USED_REFRESH = 20;
const LAST_USE_WRITE_MS = 5 * 60 * 1000;
const SCOPE = 'leitura';

const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

/**
 * @typedef {{id: string, name: string, redirectUris: string[], kind: 'dcr'|'cimd', createdAt: number,
 *   authorizedAt: number|null}} McpClient
 * @typedef {{id: string, clientId: string, resource: string, createdAt: number, lastUsedAt: number,
 *   epoch: string, accessHash: string, accessExpiresAt: number, refreshHash: string,
 *   refreshExpiresAt: number, usedRefresh: string[]}} McpGrant
 * @typedef {{clients: Record<string, McpClient>, grants: Record<string, McpGrant>}} McpState
 */

/**
 * Estado persistido: `load` lê; `change` altera sob a trava de escrita (`fn` muta
 * o estado, e devolver `MANTER` não grava).
 * @param {string} file JSON legado @param {import('better-sqlite3').Database} [db]
 */
function stateStore(file, db) {
  const documents = createDocumentStore({
    nome: 'mcp-oauth', versao: 1, padrao: () => ({ clients: {}, grants: {} }), arquivoLegado: file, db,
    migrar: data => {
      if (!data || typeof data !== 'object') throw new TypeError('estado do MCP inválido');
      return { clients: data.clients || {}, grants: data.grants || {} };
    },
  });

  /** @returns {McpState} */
  const load = () => documents.ler();

  /** @param {(state: McpState) => unknown} fn */
  function change(fn) {
    documents.atualizar(state => (fn(state) === MANTER ? MANTER : state));
  }

  return { load, change };
}

/**
 * Cliente sem autorização vigente sai quando fica parado: nunca autorizado, depois de um dia;
 * já autorizado, depois do prazo do refresh.
 * @param {McpState} state @param {number} at
 */
function pruneClients(state, at) {
  for (const [id, client] of Object.entries(state.clients)) {
    if (Object.values(state.grants).some(grant => grant.clientId === id)) continue;
    const idle = client.authorizedAt ? at - client.authorizedAt > REFRESH_TTL_MS : at - client.createdAt > UNUSED_CLIENT_MS;
    if (idle) delete state.clients[id];
  }
}

/** @param {McpState} state @param {number} at @param {string} current época da senha vigente */
function pruneGrants(state, at, current) {
  for (const [id, grant] of Object.entries(state.grants)) {
    if (grant.refreshExpiresAt < at || grant.epoch !== current || !state.clients[grant.clientId]) delete state.grants[id];
  }
}

/** Códigos de autorização em memória: 60 s, uso único e presos à época da senha. @param {() => number} now @param {() => string} epoch */
function codeBook(now, epoch) {
  /** @type {Map<string, any>} */
  const codes = new Map();

  /** @param {{clientId: string, redirectUri: string, challenge: string, resource: string}} input */
  function createCode(input) {
    for (const [key, entry] of codes) if (entry.expiresAt < now()) codes.delete(key);
    if (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value);
    const code = randomToken();
    codes.set(sha256(code), { ...input, epoch: epoch(), expiresAt: now() + CODE_TTL_MS });
    return code;
  }

  /** Uso único: o código sai do mapa na primeira leitura, válida ou não. @param {string} code */
  function consumeCode(code) {
    const key = sha256(code);
    const entry = codes.get(key);
    codes.delete(key);
    return entry && entry.expiresAt >= now() && entry.epoch === epoch() ? entry : null;
  }

  /** Descarta os códigos pendentes de um cliente. @param {string} clientId @returns {number} quantos saíram */
  function dropCodes(clientId) {
    let dropped = 0;
    for (const [key, entry] of codes) {
      if (entry.clientId !== clientId) continue;
      codes.delete(key);
      dropped += 1;
    }
    return dropped;
  }

  return { createCode, consumeCode, dropCodes, clear: () => codes.clear() };
}

/**
 * Emissão, rotação e validação de tokens.
 * @param {{load: () => McpState, change: (fn: (state: McpState) => unknown) => void, epoch: () => string,
 *   now: () => number}} deps
 */
function tokenBook({ load, change, epoch, now }) {
  /** @param {McpGrant} grant */
  function rotate(grant) {
    const access = randomToken();
    const refresh = randomToken();
    grant.accessHash = sha256(access);
    grant.accessExpiresAt = now() + ACCESS_TTL_MS;
    grant.refreshHash = sha256(refresh);
    grant.refreshExpiresAt = now() + REFRESH_TTL_MS;
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: SCOPE };
  }

  /** Primeiro par de tokens de uma autorização. @param {{clientId: string, resource: string}} input */
  function issueTokens({ clientId, resource }) {
    /** @type {any} */
    let tokens;
    change(state => {
      pruneGrants(state, now(), epoch());
      const client = state.clients[clientId];
      if (!client) throw new Error('invalid_client');
      client.authorizedAt = now();
      /** @type {any} */
      const grant = { id: crypto.randomBytes(12).toString('hex'), clientId, resource, createdAt: now(), lastUsedAt: now(),
        epoch: epoch(), usedRefresh: [] };
      tokens = rotate(grant);
      state.grants[grant.id] = grant;
    });
    return tokens;
  }

  /**
   * Rotação dentro da transação: o refresh usado vira histórico; reapresentar um
   * refresh antigo revoga a família inteira.
   * @param {McpState} state @param {{refreshToken: string, clientId: string, resource: string}} input
   */
  function applyRefresh(state, { refreshToken, clientId, resource }) {
    pruneGrants(state, now(), epoch());
    const hash = sha256(refreshToken);
    const grants = Object.values(state.grants);
    const reused = grants.find(grant => grant.usedRefresh.includes(hash));
    if (reused) {
      delete state.grants[reused.id];
      return { error: 'invalid_grant', revoked: true };
    }
    const grant = grants.find(item => item.refreshHash === hash);
    if (!grant || grant.refreshExpiresAt < now() || grant.clientId !== clientId) return { error: 'invalid_grant' };
    if (grant.resource !== resource) return { error: 'invalid_target' };
    grant.usedRefresh = [...grant.usedRefresh, grant.refreshHash].slice(-MAX_USED_REFRESH);
    grant.lastUsedAt = now();
    return { tokens: rotate(grant) };
  }

  /** @param {{refreshToken: string, clientId: string, resource: string}} input */
  function refreshTokens(input) {
    /** @type {any} */
    let result;
    change(state => {
      result = applyRefresh(state, input);
      return result.error && !result.revoked ? MANTER : undefined;
    });
    return result;
  }

  /** @param {string} grantId */
  function touch(grantId) {
    change(state => {
      const grant = state.grants[grantId];
      if (!grant) return MANTER;
      grant.lastUsedAt = now();
    });
  }

  /**
   * Token de acesso válido para este recurso, sob a senha vigente.
   * @param {string} token @param {string} resource
   * @returns {{grantId: string, clientId: string, clientName: string}|null}
   */
  function validateAccess(token, resource) {
    if (!token) return null;
    const state = load();
    const hash = sha256(token);
    const grant = Object.values(state.grants).find(item => item.accessHash === hash);
    if (!grant || grant.accessExpiresAt < now() || grant.epoch !== epoch() || grant.resource !== resource) return null;
    const client = state.clients[grant.clientId];
    if (!client) return null;
    if (now() - grant.lastUsedAt > LAST_USE_WRITE_MS) touch(grant.id);
    return { grantId: grant.id, clientId: client.id, clientName: client.name };
  }

  return { issueTokens, refreshTokens, validateAccess };
}

/** Clientes com autorização vigente, para a Configuração. @param {McpState} state */
function authorizedClients(state) {
  const byClient = new Map();
  for (const grant of Object.values(state.grants)) {
    const entry = byClient.get(grant.clientId) || { authorizedAt: grant.createdAt, lastUsedAt: grant.lastUsedAt };
    entry.authorizedAt = Math.min(entry.authorizedAt, grant.createdAt);
    entry.lastUsedAt = Math.max(entry.lastUsedAt, grant.lastUsedAt);
    byClient.set(grant.clientId, entry);
  }
  return [...byClient.entries()].map(([id, entry]) => ({
    clientId: id, name: state.clients[id].name,
    authorizedAt: new Date(entry.authorizedAt).toISOString(), lastUsedAt: new Date(entry.lastUsedAt).toISOString(),
  })).sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

/**
 * @param {{file: string, db?: import('better-sqlite3').Database, epoch: () => string, now?: () => number}} options
 * `file` é o JSON legado.
 * `epoch` marca a senha vigente: grant criado sob outra senha deixa de valer.
 */
function createMcpStore({ file, db, epoch, now = Date.now }) {
  const { load, change } = stateStore(file, db);
  const codes = codeBook(now, epoch);

  /**
   * Registro dinâmico (RFC 7591) ou documento de metadados (client_id = URL).
   * @param {{id?: string, name: string, redirectUris: string[], kind: 'dcr'|'cimd'}} input
   * @returns {McpClient}
   */
  function saveClient({ id, name, redirectUris, kind }) {
    const clientId = id || `mcp_${crypto.randomBytes(16).toString('hex')}`;
    /** @type {any} */
    let client;
    change(state => {
      pruneClients(state, now());
      const existing = state.clients[clientId];
      if (!existing && Object.keys(state.clients).length >= MAX_CLIENTS) throw new Error('too_many_clients');
      client = { id: clientId, name, redirectUris, kind, createdAt: existing?.createdAt ?? now(),
        authorizedAt: existing?.authorizedAt ?? null };
      state.clients[clientId] = client;
    });
    return client;
  }

  /** @param {string} id @returns {McpClient|null} */
  function getClient(id) {
    const { clients } = load();
    return Object.hasOwn(clients, id) ? clients[id] : null;
  }

  /**
   * Revoga as autorizações e os códigos pendentes de um cliente; o registro fica para uma nova autorização.
   * Sem apagar o código, ele ainda trocaria por um par de tokens novo nos 60 s de vida.
   * @param {string} clientId
   */
  function revokeClient(clientId) {
    const droppedCodes = codes.dropCodes(clientId);
    let revoked = false;
    change(state => {
      const ids = Object.keys(state.grants).filter(id => state.grants[id].clientId === clientId);
      if (!ids.length) return MANTER;
      for (const id of ids) delete state.grants[id];
      revoked = true;
    });
    return revoked || droppedCodes > 0;
  }

  function revokeAll() {
    codes.clear();
    change(state => { state.grants = {}; });
  }

  function listAuthorized() {
    const state = load();
    pruneGrants(state, now(), epoch());
    return authorizedClients(state);
  }

  return { saveClient, getClient, createCode: codes.createCode, consumeCode: codes.consumeCode,
    ...tokenBook({ load, change, epoch, now }), revokeClient, revokeAll, listAuthorized };
}

module.exports = { createMcpStore, sha256, SCOPE, MAX_CLIENTS, ACCESS_TTL_MS, REFRESH_TTL_MS, CODE_TTL_MS };
