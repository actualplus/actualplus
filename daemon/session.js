// @ts-check
'use strict';
// daemon-session.js — sessões HTTP para o frontend de configuração.
// Hash de senha via scrypt nativo; tokens aleatórios; TTL configurável.

const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const config = require('../config/config.js');
const { getDb } = require('../lib/db.js');

const SESSIONS_FILE = path.join(config.CACHE_DIR, 'sessions.json');

// ─── HASH / VERIFY ──────────────────────────────────────────────────────────

// Formato: "scrypt$N$r$p$salt$hash" (todos em hex/base64url)
// N=2^17, r=8 é o mínimo do OWASP Password Storage Cheat Sheet. O N viaja no
// hash, então hashes antigos (N=2^14) continuam verificando.
const SCRYPT_N = 131072;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN  = 64;

/** Memória que o scrypt pode usar: 128·N·r·p com folga (o padrão do Node é 32 MB). */
function _maxmem(N, r, p) { return 256 * N * r * p; }

/**
 * Gera hash scrypt da senha. Retorna string para guardar em FRONTEND_PASSWORD_HASH.
 * @param {string} password
 * @returns {Promise<string>}
 */
async function hashPassword(password) {
  const salt   = crypto.randomBytes(16).toString('hex');
  const maxmem = _maxmem(SCRYPT_N, SCRYPT_R, SCRYPT_P);
  const params = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem };
  const derived = await new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, KEY_LEN, params, (e, k) => (e ? reject(e) : resolve(k))));
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

/**
 * @param {string} password
 * @param {string} storedHash
 * @returns {Promise<boolean>}
 */
async function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6) return false;
  const [, N, r, p, salt, expected] = parts;
  const expectedBuf = Buffer.from(expected, 'hex');
  if (expectedBuf.length !== KEY_LEN) return false;
  const params = { N: Number(N), r: Number(r), p: Number(p) };
  const derived = await new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, KEY_LEN,
      { ...params, maxmem: _maxmem(params.N, params.r, params.p) }, (e, k) =>
        e ? reject(e) : resolve(k)));
  return crypto.timingSafeEqual(derived, expectedBuf);
}

// ─── TOKENS ──────────────────────────────────────────────────────────────────

/** @returns {string} */
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

// ─── SESSÕES ─────────────────────────────────────────────────────────────────

// Janela deslizante: acessos renovam expiresAt para agora+TTL, mas no máximo
// 1× a cada threshold para não gravar a sessão a cada request.
const RENEW_THRESHOLD_MS = 24 * 60 * 60 * 1000;

/** TTL da sessão conforme `frontend.sessionDays`. @returns {number} */
function _sessionTtlMs() {
  return config.frontend.sessionDays * 24 * 60 * 60 * 1000;
}

/**
 * Limiar de renovação: no máximo 24h e sempre com margem antes do vencimento
 * (metade do TTL). Com `sessionDays=1` (24h), o limiar fixo de 24h nunca
 * disparava antes de `expiresAt` e a sessão vencia mesmo em uso contínuo.
 * @param {number} ttlMs
 * @returns {number}
 */
function _renewThresholdMs(ttlMs) {
  return Math.min(RENEW_THRESHOLD_MS, ttlMs / 2);
}

/**
 * Chave da sessão no banco: o SHA-256 do token, nunca o token. Quem lê a
 * tabela (backup, cópia do volume) não ganha um cookie válido.
 * @param {string} token
 * @returns {string}
 */
function sessionKey(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Marca da senha vigente. Sessão criada sob outra senha não vale: trocar o
 * FRONTEND_PASSWORD_HASH encerra todas as sessões abertas.
 * @returns {string}
 */
function _passwordEpoch() {
  const hash = config.frontend.passwordHash || '';
  return crypto.createHash('sha256').update(hash).digest('hex').slice(0, 16);
}

/** @typedef {{ expiresAt: number, createdAt: number, lastRenewedAt: number, epoch: string }} SessionEntry */

/** @param {unknown} entry @returns {entry is SessionEntry} */
function _validEntry(entry) {
  const e = /** @type {SessionEntry} */ (entry);
  return e !== null && typeof e === 'object'
    && Number.isFinite(e.createdAt) && Number.isFinite(e.lastRenewedAt) && Number.isFinite(e.expiresAt)
    && typeof e.epoch === 'string' && e.epoch !== '';
}

/**
 * Importa o `sessions.json` legado uma única vez. Entrada no formato antigo
 * (token em claro, sem marca de senha) não entra: o banco só guarda hashes.
 * @param {string} [file] @param {import('better-sqlite3').Database} [db]
 * @returns {boolean}
 */
function importarLegado(file = SESSIONS_FILE, db = getDb()) {
  // Leitura barata antes da transação: cada validação de sessão chama isto e não
  // pode disputar o lock de escrita por um marcador que já está gravado.
  if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('sessoes')) return false;
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('sessoes')) return false;
    /** @type {Record<string, SessionEntry>} */
    let legacy = {};
    // Sem arquivo legado não há o que importar, mas o marcador fica: a próxima
    // validação de sessão não precisa abrir transação de novo.
    try {
      if (fs.existsSync(file)) legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { legacy = {}; }
    const insert = db.prepare(`INSERT OR IGNORE INTO sessoes(
      chave, criada_em, renovada_em, expira_em, epoca
    ) VALUES (?, ?, ?, ?, ?)`);
    let importadas = 0;
    for (const [chave, entry] of Object.entries(legacy ?? {})) {
      if (!/^[0-9a-f]{64}$/.test(chave) || !_validEntry(entry)) continue;
      insert.run(chave, entry.createdAt, entry.lastRenewedAt, entry.expiresAt, entry.epoch);
      importadas++;
    }
    db.prepare('INSERT INTO importacoes_legado(nome, importado_em) VALUES (?, ?)')
      .run('sessoes', new Date().toISOString());
    return importadas > 0;
  }).immediate();
}

/** @param {import('better-sqlite3').Database} db */
function _ensureImport(db) { importarLegado(SESSIONS_FILE, db); }

/**
 * Cria sessão e retorna token.
 * @returns {string}
 */
function createSession() {
  const db = getDb();
  _ensureImport(db);
  const token = generateToken();
  const now = Date.now();
  db.prepare(`INSERT INTO sessoes(chave, criada_em, renovada_em, expira_em, epoca)
    VALUES (?, ?, ?, ?, ?)`)
    .run(sessionKey(token), now, now, now + _sessionTtlMs(), _passwordEpoch());
  return token;
}

/**
 * Valida token e, se válido, renova a sessão de forma throttled (sliding).
 * Renova (re-seta expiresAt + lastRenewedAt) quando `agora - lastRenewedAt`
 * excede o limiar. Só a renovação e a expiração gravam.
 * @param {string|undefined} token
 * @returns {{ valid: boolean, renewed: boolean }}
 */
function validateAndRenew(token) {
  if (!token) return { valid: false, renewed: false };
  const db = getDb();
  _ensureImport(db);
  const key = sessionKey(token);
  const entry = /** @type {any} */ (db.prepare(`SELECT criada_em, renovada_em, expira_em, epoca
    FROM sessoes WHERE chave = ?`).get(key));
  const now = Date.now();
  if (!entry || now > entry.expira_em || entry.epoca !== _passwordEpoch()) {
    if (entry) db.prepare('DELETE FROM sessoes WHERE chave = ?').run(key);
    return { valid: false, renewed: false };
  }
  const lastRenewedAt = entry.renovada_em ?? entry.criada_em ?? now;
  const ttlMs = _sessionTtlMs();
  if (now - lastRenewedAt > _renewThresholdMs(ttlMs)) {
    db.prepare('UPDATE sessoes SET expira_em = ?, renovada_em = ? WHERE chave = ?')
      .run(now + ttlMs, now, key);
    return { valid: true, renewed: true };
  }
  return { valid: true, renewed: false };
}

/**
 * Valida token. Retorna true se existir e não expirado. Wrapper boolean de
 * validateAndRenew para preservar o contrato existente (sem renovação visível).
 * @param {string|undefined} token
 * @returns {boolean}
 */
function validateSession(token) {
  return validateAndRenew(token).valid;
}

/**
 * Encerra a sessão do token (logout deste aparelho).
 * @param {string|undefined} token
 */
function destroySession(token) {
  if (!token) return;
  const db = getDb();
  _ensureImport(db);
  db.prepare('DELETE FROM sessoes WHERE chave = ?').run(sessionKey(token));
}

/** Encerra todas as sessões (aparelho perdido, senha vazada). */
function destroyAllSessions() {
  const db = getDb();
  _ensureImport(db);
  db.prepare('DELETE FROM sessoes').run();
}

/** Remove sessões expiradas ou de outra senha. */
function cleanExpiredSessions() {
  const db = getDb();
  _ensureImport(db);
  db.prepare('DELETE FROM sessoes WHERE expira_em < ? OR epoca <> ?')
    .run(Date.now(), _passwordEpoch());
}

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Limpa sessões expiradas periodicamente. O timer não segura o processo vivo.
 * @param {number} [intervalMs]
 * @returns {NodeJS.Timeout}
 */
function startSessionSweeper(intervalMs = SWEEP_INTERVAL_MS) {
  return setInterval(sweepSafely, intervalMs).unref();
}

/**
 * Uma varredura que não derruba o daemon: se a persistência falhar (volume cheio
 * ou somente leitura), loga; a próxima varredura tenta de novo.
 */
function sweepSafely() {
  try {
    cleanExpiredSessions();
  } catch (e) {
    const { warn, errMsg } = require('../lib/utils.js');
    warn(`⚠️ Limpeza de sessões falhou (${SESSIONS_FILE}): ${errMsg(e)}`);
  }
}

// ─── COOKIE PARSING ──────────────────────────────────────────────────────────

/**
 * Extrai token de sessão do header Cookie.
 * @param {string|undefined} cookieHeader
 * @returns {string|undefined}
 */
function parseSessionCookie(cookieHeader) {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k.trim() === 'session') return rest.join('=').trim();
  }
  return undefined;
}

/**
 * Set-Cookie que apaga o cookie de sessão no browser.
 * @param {boolean} [secure]
 * @returns {string}
 */
function clearSessionCookie(secure = false) {
  const secureFlag = secure ? '; Secure' : '';
  const expired = 'Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
  return `session=; HttpOnly; SameSite=Lax; Path=/; ${expired}${secureFlag}`;
}

/**
 * Gera header Set-Cookie para o token dado.
 * @param {string} token
 * @param {boolean} [secure] - true quando conexão é HTTPS
 * @returns {string}
 */
function makeSessionCookie(token, secure = false) {
  const maxAge = config.frontend.sessionDays * 24 * 60 * 60;
  const secureFlag = secure ? '; Secure' : '';
  // Expires (data absoluta) além de Max-Age — robustez para clients quirks
  // (alguns WebKit tratam cookie só-Max-Age como session cookie em contextos PWA).
  const expires = new Date(Date.now() + maxAge * 1000).toUTCString();
  return `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}; Expires=${expires}${secureFlag}`;
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateToken,
  createSession,
  validateSession,
  validateAndRenew,
  destroySession,
  destroyAllSessions,
  cleanExpiredSessions,
  importarLegado,
  startSessionSweeper,
  sessionKey,
  passwordEpoch: _passwordEpoch,
  parseSessionCookie,
  makeSessionCookie,
  clearSessionCookie,
};
