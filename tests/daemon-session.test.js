'use strict';
require('./_setup');

const { test, beforeEach } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');

// Isola sessões em diretório temporário por teste
const TMP = path.join(os.tmpdir(), `session-test-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const SESS_FILE = path.join(TMP, 'sessions.json');

// Re-require depois de setar ACTUALPLUS_CACHE_DIR
const {
  hashPassword, verifyPassword,
  generateToken,
  createSession, validateSession, validateAndRenew,
  cleanExpiredSessions, destroySession, destroyAllSessions, sessionKey,
  startSessionSweeper, importarLegado,
  parseSessionCookie, makeSessionCookie, clearSessionCookie,
} = require('../daemon/session.js');
const config = require('../config/config.js');
const { getDb } = require('../lib/db.js');

const db = getDb();

/** @param {{createdAt: number, lastRenewedAt: number, expiresAt: number, epoch: string}} entry */
function put(key, entry) {
  db.prepare(`INSERT INTO sessoes(chave, criada_em, renovada_em, expira_em, epoca)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(chave) DO UPDATE SET criada_em = excluded.criada_em,
    renovada_em = excluded.renovada_em, expira_em = excluded.expira_em, epoca = excluded.epoca`)
    .run(key, entry.createdAt, entry.lastRenewedAt, entry.expiresAt, entry.epoch);
}

function limpar() {
  db.prepare('DELETE FROM sessoes').run();
  db.prepare("DELETE FROM importacoes_legado WHERE nome = 'sessoes'").run();
  fs.rmSync(SESS_FILE, { force: true });
}

beforeEach(limpar);

const onDisk = () => Object.fromEntries(db.prepare('SELECT * FROM sessoes').all().map(row => [row.chave, {
  createdAt: row.criada_em, lastRenewedAt: row.renovada_em, expiresAt: row.expira_em, epoch: row.epoca,
}]));

// ─── hashPassword / verifyPassword ──────────────────────────────────────────

test('hashPassword retorna string começando com scrypt$', async () => {
  const h = await hashPassword('minhasenha');
  assert.ok(h.startsWith('scrypt$'));
  const parts = h.split('$');
  assert.equal(parts.length, 6);
});

test('verifyPassword: senha correta retorna true', async () => {
  const h = await hashPassword('abc123');
  assert.equal(await verifyPassword('abc123', h), true);
});

test('verifyPassword: senha errada retorna false', async () => {
  const h = await hashPassword('abc123');
  assert.equal(await verifyPassword('wrongpass', h), false);
});

test('verifyPassword: hash vazio retorna false', async () => {
  assert.equal(await verifyPassword('abc', ''), false);
});

test('verifyPassword: hash malformado retorna false', async () => {
  assert.equal(await verifyPassword('abc', 'scrypt$a$b'), false);
});

test('dois hashes da mesma senha são diferentes (salt aleatorio)', async () => {
  const h1 = await hashPassword('senha');
  const h2 = await hashPassword('senha');
  assert.notEqual(h1, h2);
  assert.equal(await verifyPassword('senha', h1), true);
  assert.equal(await verifyPassword('senha', h2), true);
});

// ─── generateToken ──────────────────────────────────────────────────────────

test('generateToken retorna string hex de 64 chars', () => {
  const t = generateToken();
  assert.equal(typeof t, 'string');
  assert.equal(t.length, 64);
  assert.match(t, /^[0-9a-f]+$/);
});

test('tokens consecutivos são únicos', () => {
  const t1 = generateToken();
  const t2 = generateToken();
  assert.notEqual(t1, t2);
});

// ─── sessões ─────────────────────────────────────────────────────────────────

test('createSession retorna token; validateSession confirma', () => {
  const token = createSession();
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 0);
  assert.equal(validateSession(token), true);
});

test('validateSession: token desconhecido retorna false', () => {
  assert.equal(validateSession('aaaa'), false);
});

test('validateSession: undefined retorna false', () => {
  assert.equal(validateSession(undefined), false);
});

test('cleanExpiredSessions remove sessao expirada', () => {
  const token = generateToken();
  put(sessionKey(token), {
    createdAt: Date.now() - 10000, lastRenewedAt: Date.now() - 10000,
    expiresAt: Date.now() - 5000, epoch: 'x',
  });
  cleanExpiredSessions();
  assert.deepEqual(onDisk(), {});
});

test('validateSession expira sessao vencida', () => {
  const token = generateToken();
  put(sessionKey(token), {
    createdAt: Date.now() - 10000, lastRenewedAt: Date.now() - 10000,
    expiresAt: Date.now() - 5000, epoch: 'x',
  });
  assert.equal(validateSession(token), false);
  assert.deepEqual(onDisk(), {});
});

// ─── cookie helpers ──────────────────────────────────────────────────────────

test('parseSessionCookie: extrai token do header', () => {
  assert.equal(parseSessionCookie('session=abc123'), 'abc123');
  assert.equal(parseSessionCookie('other=x; session=tok42; foo=bar'), 'tok42');
});

test('parseSessionCookie: sem session cookie retorna undefined', () => {
  assert.equal(parseSessionCookie('foo=bar'), undefined);
  assert.equal(parseSessionCookie(undefined), undefined);
  assert.equal(parseSessionCookie(''), undefined);
});

test('makeSessionCookie: contém o token e flags corretas', () => {
  const c = makeSessionCookie('mytoken');
  assert.ok(c.includes('session=mytoken'));
  assert.ok(c.includes('HttpOnly'));
  assert.ok(c.includes('SameSite=Lax'));
});

// ─── sliding session (validateAndRenew) ─────────────────────────────────────

test('makeSessionCookie inclui Expires além de Max-Age', () => {
  const c = makeSessionCookie('tok');
  assert.match(c, /Max-Age=\d+/);
  assert.match(c, /Expires=[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT/);
});

test('createSession registra lastRenewedAt igual ao createdAt', () => {
  const token = createSession();
  const entry = onDisk()[sessionKey(token)];
  assert.ok(entry, 'sessão deve existir');
  assert.equal(typeof entry.lastRenewedAt, 'number');
  assert.equal(entry.lastRenewedAt, entry.createdAt);
});

test('validateAndRenew: válido e não renova dentro do threshold', () => {
  const token = createSession();
  const result = validateAndRenew(token);
  assert.equal(result.valid, true);
  assert.equal(result.renewed, false);
});

test('validateAndRenew: renova quando lastRenewedAt excede 24h', () => {
  const token = createSession();
  const key = sessionKey(token);
  const entry = onDisk()[key];
  const ttl = entry.expiresAt - entry.createdAt;
  entry.lastRenewedAt = Date.now() - 25 * 60 * 60 * 1000;
  entry.expiresAt = Date.now() + ttl;
  put(key, entry);

  const result = validateAndRenew(token);
  assert.equal(result.valid, true);
  assert.equal(result.renewed, true);

  const after = onDisk()[key];
  assert.ok(after.lastRenewedAt > entry.lastRenewedAt, 'lastRenewedAt avança');
  assert.ok(after.expiresAt > Date.now() + ttl - 1000, 'expiresAt renova para agora+TTL');
});

test('validateAndRenew: com sessão de 1 dia renova antes do vencimento', () => {
  const original = config.frontend.sessionDays;
  try {
    config.frontend.sessionDays = 1;
    const token = createSession();
    const key = sessionKey(token);
    const entry = onDisk()[key];
    entry.lastRenewedAt = Date.now() - 20 * 60 * 60 * 1000;
    entry.expiresAt = Date.now() + 4 * 60 * 60 * 1000;
    put(key, entry);

    const result = validateAndRenew(token);
    assert.equal(result.valid, true);
    assert.equal(result.renewed, true, 'renova com margem antes de vencer');
    assert.ok(onDisk()[key].expiresAt > Date.now() + 23 * 60 * 60 * 1000,
      'expiresAt volta a valer o TTL de 1 dia');
  } finally {
    config.frontend.sessionDays = original;
  }
});

test('validateAndRenew: não renova duas vezes seguidas (throttle)', () => {
  const token = createSession();
  const key = sessionKey(token);
  const entry = onDisk()[key];
  entry.lastRenewedAt = Date.now() - 25 * 60 * 60 * 1000;
  put(key, entry);

  const r1 = validateAndRenew(token);
  const r2 = validateAndRenew(token);
  assert.equal(r1.renewed, true, 'primeiro acesso renova');
  assert.equal(r2.renewed, false, 'segundo acesso imediato não renova');
});

test('validateAndRenew: token desconhecido retorna {valid:false}', () => {
  const r = validateAndRenew('token-inexistente');
  assert.equal(r.valid, false);
  assert.equal(r.renewed, false);
});

test('validateAndRenew: undefined retorna {valid:false}', () => {
  const r = validateAndRenew(undefined);
  assert.equal(r.valid, false);
  assert.equal(r.renewed, false);
});

test('a tabela guarda o hash do token, nunca o token', () => {
  const token = createSession();
  const row = db.prepare('SELECT chave FROM sessoes WHERE chave = ?').get(sessionKey(token));
  assert.ok(row);
  assert.equal(JSON.stringify(onDisk()).includes(token), false);
});

test('sessão no formato antigo (token em claro, sem marca de senha) não vale', () => {
  const token = generateToken();
  const now = Date.now();
  put(token, { createdAt: now, lastRenewedAt: now, expiresAt: now + 86400000, epoch: '' });
  put(sessionKey(token), { createdAt: now, lastRenewedAt: now, expiresAt: now + 86400000, epoch: '' });
  assert.equal(validateSession(token), false);
  cleanExpiredSessions();
  assert.deepEqual(onDisk(), {});
});

test('trocar a senha encerra as sessões abertas', () => {
  const original = config.frontend.passwordHash;
  try {
    config.frontend.passwordHash = 'scrypt$1$1$1$aa$bb';
    const token = createSession();
    assert.equal(validateSession(token), true);
    config.frontend.passwordHash = 'scrypt$1$1$1$cc$dd';
    assert.equal(validateSession(token), false);
  } finally {
    config.frontend.passwordHash = original;
  }
});

test('destroySession encerra só a sessão do token', () => {
  const a = createSession();
  const b = createSession();
  destroySession(a);
  assert.equal(validateSession(a), false);
  assert.equal(validateSession(b), true);
  destroySession(undefined);
  destroySession('desconhecido');
  assert.equal(validateSession(b), true);
});

test('destroyAllSessions encerra todas', () => {
  const a = createSession();
  const b = createSession();
  destroyAllSessions();
  assert.equal(validateSession(a), false);
  assert.equal(validateSession(b), false);
});

test('clearSessionCookie expira o cookie no browser', () => {
  const c = clearSessionCookie(true);
  assert.match(c, /^session=;/);
  assert.match(c, /Max-Age=0/);
  assert.match(c, /Secure/);
  assert.doesNotMatch(clearSessionCookie(false), /Secure/);
});

test('verifyPassword aceita hash antigo (N=2^14) e recusa hash com tamanho errado', async () => {
  const salt = 'ab'.repeat(16);
  const antigo = crypto.scryptSync('senha', salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  assert.equal(await verifyPassword('senha', `scrypt$16384$8$1$${salt}$${antigo}`), true);
  assert.equal(await verifyPassword('senha', `scrypt$16384$8$1$${salt}$${antigo.slice(2)}`), false);
});

test('hashPassword usa N=2^17', async () => {
  assert.equal((await hashPassword('x')).split('$')[1], '131072');
});

// ─── persistência ───────────────────────────────────────────────────────────

test('criar, destruir e destruir todas persistem no banco', () => {
  const a = createSession();
  const b = createSession();
  assert.ok(onDisk()[sessionKey(a)] && onDisk()[sessionKey(b)]);
  destroySession(a);
  assert.equal(sessionKey(a) in onDisk(), false);
  assert.ok(onDisk()[sessionKey(b)]);
  destroyAllSessions();
  assert.deepEqual(onDisk(), {});
});

test('renovação persiste no banco', () => {
  const token = createSession();
  const key = sessionKey(token);
  const entry = onDisk()[key];
  entry.lastRenewedAt = Date.now() - 25 * 60 * 60 * 1000;
  put(key, entry);
  assert.equal(validateAndRenew(token).renewed, true);
  assert.ok(onDisk()[key].lastRenewedAt > entry.lastRenewedAt);
});

test('sessão de época antiga segue inválida e sai do banco', () => {
  const original = config.frontend.passwordHash;
  try {
    config.frontend.passwordHash = 'scrypt$1$1$1$aa$bb';
    const token = createSession();
    validateAndRenew(token);
    config.frontend.passwordHash = 'scrypt$1$1$1$cc$dd';
    assert.equal(validateAndRenew(token).valid, false);
    assert.equal(sessionKey(token) in onDisk(), false);
  } finally {
    config.frontend.passwordHash = original;
  }
});

test('cleanExpiredSessions persiste a limpeza', () => {
  const live = createSession();
  put('velha', { createdAt: 1, lastRenewedAt: 1, expiresAt: Date.now() - 1, epoch: 'x' });
  cleanExpiredSessions();
  assert.equal('velha' in onDisk(), false);
  assert.equal(validateSession(live), true);
});

test('JSON legado é importado uma vez, sem token em claro', () => {
  const token = generateToken();
  const now = Date.now();
  fs.writeFileSync(SESS_FILE, JSON.stringify({
    [token]: { createdAt: now, lastRenewedAt: now, expiresAt: now + 86400000 },
    [sessionKey(token)]: { createdAt: now, lastRenewedAt: now, expiresAt: now + 86400000, epoch: 'legado' },
  }), { mode: 0o600 });
  assert.equal(importarLegado(SESS_FILE, db), true);
  assert.deepEqual(Object.keys(onDisk()), [sessionKey(token)], 'token em claro não entra');
  fs.writeFileSync(SESS_FILE, JSON.stringify({ qualquer: { createdAt: now, expiresAt: now + 1 } }));
  importarLegado(SESS_FILE, db);
  assert.deepEqual(Object.keys(onDisk()), [sessionKey(token)], 'já importado');
});

test('validação de sessão não abre transação de escrita depois da importação', () => {
  // Falha enquanto cada pedido autenticado abre BEGIN IMMEDIATE só para reler o marcador.
  const token = createSession();
  const original = db.transaction;
  let tentativas = 0;
  db.transaction = () => { tentativas++; throw new Error('transação de escrita desnecessária'); };
  try {
    assert.doesNotThrow(() => validateAndRenew(token));
  } finally {
    db.transaction = original;
  }
  assert.equal(tentativas, 0);
});

// ─── sweeper ────────────────────────────────────────────────────────────────

test('startSessionSweeper: timer não segura o processo e limpa expiradas', async () => {
  put('velha', { createdAt: 1, lastRenewedAt: 1, expiresAt: Date.now() - 1, epoch: 'x' });
  const timer = startSessionSweeper(10);
  try {
    assert.equal(timer.hasRef(), false);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.deepEqual(onDisk(), {});
  } finally {
    clearInterval(timer);
  }
});
