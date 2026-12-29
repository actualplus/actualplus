'use strict';
// @ts-check
// Limite de taxa e registro de acessos do conector MCP. O registro guarda só
// metadados (quando, cliente, ferramenta, ok/erro, duração): nunca valores,
// textos do orçamento, argumentos ou tokens.

const fs = require('node:fs');
const { getDb } = require('../lib/db.js');

const LOG_MAX_BYTES = 512 * 1024;
const LOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Duas janelas de 512 KB (arquivo atual + `.1`), em linhas de ~200 bytes. */
const LOG_MAX_ROWS = 4096;
const MAX_READ = 500;

/**
 * Janela fixa por chave, com teto de chaves para não crescer sem limite.
 * @param {{max: number, windowMs: number, maxKeys?: number, now?: () => number}} options
 */
function createWindowLimiter({ max, windowMs, maxKeys = 10_000, now = Date.now }) {
  /** @type {Map<string, {start: number, count: number}>} */
  const windows = new Map();
  return {
    /** @param {string} key @returns {{ok: boolean, retryAfter: number}} */
    hit(key) {
      const at = now();
      let entry = windows.get(key);
      if (!entry || at - entry.start >= windowMs) {
        if (!entry && windows.size >= maxKeys) windows.delete(windows.keys().next().value);
        entry = { start: at, count: 0 };
        windows.set(key, entry);
      }
      entry.count++;
      return { ok: entry.count <= max, retryAfter: Math.max(1, Math.ceil((entry.start + windowMs - at) / 1000)) };
    },
  };
}

/**
 * Balde de tokens por chave: aceita uma rajada inicial e repõe continuamente.
 * @param {{burst: number, refillPerMin: number, maxKeys?: number, now?: () => number}} options
 */
function createTokenBucketLimiter({ burst, refillPerMin, maxKeys = 10_000, now = Date.now }) {
  const ratePerMs = refillPerMin / 60_000;
  /** @type {Map<string, {tokens: number, at: number}>} */
  const buckets = new Map();
  return {
    /** @param {string} key @returns {{ok: boolean, retryAfter: number}} */
    hit(key) {
      const at = now();
      let entry = buckets.get(key);
      if (!entry) {
        if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value);
        entry = { tokens: burst, at };
        buckets.set(key, entry);
      } else {
        const elapsed = Math.max(0, at - entry.at);
        entry.tokens = Math.min(burst, entry.tokens + elapsed * ratePerMs);
        entry.at = Math.max(entry.at, at);
      }
      if (entry.tokens >= 1) {
        entry.tokens -= 1;
        return { ok: true, retryAfter: 0 };
      }
      const waitMs = (1 - entry.tokens) / ratePerMs;
      return { ok: false, retryAfter: Math.max(1, Math.ceil(waitMs / 1000)) };
    },
  };
}

const plain = (value, max) => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, max);

// Recusa por limite não tem coluna própria no esquema (para o rollback só de
// código continuar abrindo o banco): o motivo mora na coluna `ferramenta` como
// marcador estável, e o nome da ferramenta, quando conhecido, vai depois de `:`.
const RATE_LIMITED = 'rate_limited';

/** @param {string} tool @param {boolean} ok @param {string} [reason] @returns {string} */
function encodeFerramenta(tool, ok, reason) {
  const name = plain(tool, 64);
  if (ok || reason !== RATE_LIMITED) return name;
  return (name ? `${RATE_LIMITED}:${name}` : RATE_LIMITED).slice(0, 64);
}

/** @param {string} stored @param {boolean} ok @returns {{tool: string, reason: string}} */
function decodeFerramenta(stored, ok) {
  const value = String(stored ?? '');
  if (!ok && value === RATE_LIMITED) return { tool: '', reason: RATE_LIMITED };
  if (!ok && value.startsWith(`${RATE_LIMITED}:`)) {
    return { tool: value.slice(RATE_LIMITED.length + 1), reason: RATE_LIMITED };
  }
  return { tool: value, reason: '' };
}

/** Linhas do JSON Lines legado, antigas primeiro. @param {string} name @returns {any[]} */
function readLegacyLines(name) {
  try {
    return fs.readFileSync(name, 'utf8').split('\n').filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } catch { return []; }
}

/** Importa `mcp-acessos.log` e o `.1` uma única vez.
 * @param {import('better-sqlite3').Database} db @param {string} file @param {() => number} now
 * @returns {boolean} */
function importLegacy(db, file, now) {
  // Fora da transação: com o marcador gravado, a leitura não pede a trava de escrita.
  if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('mcp_acessos')) return false;
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get('mcp_acessos')) return false;
    const lines = [...readLegacyLines(`${file}.1`), ...readLegacyLines(file)];
    const insert = db.prepare(`INSERT INTO mcp_acessos(
      em, cliente, nome_cliente, ferramenta, ok, duracao_ms
    ) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const line of lines) {
      const at = new Date(String(line?.at ?? '')).getTime();
      if (!Number.isFinite(at)) continue;
      const ok = !!line.ok;
      insert.run(new Date(at).toISOString(), plain(line.client, 200), plain(line.clientName, 100),
        encodeFerramenta(line.tool, ok, line.reason), ok ? 1 : 0, Math.max(0, Math.round(Number(line.ms) || 0)));
    }
    db.prepare('INSERT INTO importacoes_legado(nome, importado_em) VALUES (?, ?)')
      .run('mcp_acessos', new Date(now()).toISOString());
    return lines.length > 0;
  }).immediate();
}

/**
 * Registro de acessos em tabela própria, com poda por idade e teto de linhas.
 * @param {{file: string, db?: import('better-sqlite3').Database, now?: () => number,
 *   maxRows?: number, maxAgeMs?: number}} options
 */
function createAccessLog({ file, db, now = Date.now, maxRows = LOG_MAX_ROWS, maxAgeMs = LOG_MAX_AGE_MS }) {
  const database = () => db ?? getDb();
  const limite = Number.isSafeInteger(maxRows) && maxRows > 0 ? maxRows : LOG_MAX_ROWS;

  /** @param {import('better-sqlite3').Database} handle */
  function importar(handle) {
    const imported = importLegacy(handle, file, now);
    if (imported) prune(handle);
    return imported;
  }

  /** @param {import('better-sqlite3').Database} handle */
  function prune(handle) {
    handle.prepare('DELETE FROM mcp_acessos WHERE em < ?')
      .run(new Date(now() - maxAgeMs).toISOString());
    handle.prepare(`DELETE FROM mcp_acessos WHERE id < (
      SELECT id FROM mcp_acessos ORDER BY id DESC LIMIT 1 OFFSET ?
    )`).run(limite - 1);
  }

  /** @param {{client: string, clientName?: string, tool: string, ok: boolean, ms: number, reason?: string}} entry */
  function record(entry) {
    try {
      const handle = database();
      importar(handle);
      handle.transaction(() => {
        handle.prepare(`INSERT INTO mcp_acessos(em, cliente, nome_cliente, ferramenta, ok, duracao_ms)
          VALUES (?, ?, ?, ?, ?, ?)`)
          .run(new Date(now()).toISOString(), plain(entry.client, 200),
            plain(entry.clientName, 100), encodeFerramenta(entry.tool, entry.ok, entry.reason),
            entry.ok ? 1 : 0, Math.max(0, Math.round(entry.ms)));
        prune(handle);
      }).immediate();
    } catch (error) {
      // Registro é auxiliar: falha de disco avisa no log e não derruba a chamada.
      require('../lib/utils.js').warn(`⚠️  registro MCP: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Últimas `n` entradas, da mais nova para a mais antiga. @param {number} n */
  function tail(n) {
    const limit = Math.min(Math.max(1, Math.trunc(n) || 50), MAX_READ);
    try {
      const handle = database();
      importar(handle);
      return handle.prepare(`SELECT em, cliente, nome_cliente, ferramenta, ok, duracao_ms
        FROM mcp_acessos ORDER BY id DESC LIMIT ?`).all(limit).map(row => {
        const ok = !!row.ok;
        const decoded = decodeFerramenta(row.ferramenta, ok);
        return {
          at: row.em, client: row.cliente, clientName: row.nome_cliente,
          tool: decoded.tool, ok, ms: row.duracao_ms, reason: decoded.reason,
        };
      });
    } catch { return []; }
  }

  return {
    record,
    tail,
    /** Importa o log legado sem esperar uma leitura. @returns {boolean} */
    importarLegado() {
      try { return importar(database()); }
      catch (error) {
        require('../lib/utils.js').warn(`⚠️  registro MCP: ${error instanceof Error ? error.message : error}`);
        return false;
      }
    },
  };
}

module.exports = { createWindowLimiter, createTokenBucketLimiter, createAccessLog, LOG_MAX_BYTES, LOG_MAX_ROWS, MAX_READ };
