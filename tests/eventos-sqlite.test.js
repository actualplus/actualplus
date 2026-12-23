'use strict';
// Importação única, retenção e concorrência entre processos das tabelas de
// evento do banco único.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const Database = require('better-sqlite3');
const { openDatabase } = require('../lib/db.js');
const { importarEventosLegados } = require('../lib/eventos-legados.js');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eventos-sqlite-'));

const evento = {
  id: '0123456789abcdef0123', key: 'legado:1', kind: 'push', tone: 'warn',
  title: 'Evento legado', detail: '', href: null, channels: ['push'],
  createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
  lastSeenAt: '2026-11-01T10:00:00.000Z', resolvedAt: null, readAt: null,
};

function histograma(ms) {
  return { n: 1, sumMs: ms, maxMs: ms, hist: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0] };
}

function legados() {
  const dir = tmp();
  const token = crypto.randomBytes(32).toString('hex');
  const chave = crypto.createHash('sha256').update(token).digest('hex');
  fs.writeFileSync(path.join(dir, 'notificacoes.json'), JSON.stringify({ schemaVersion: 1, events: [evento] }));
  fs.writeFileSync(path.join(dir, 'telemetry.json'), JSON.stringify({ schemaVersion: 1, days: {
    '2026-10-01': { server: { '/api/legado': { ...histograma(120), bytes: 10 } }, devices: {} },
  } }));
  fs.writeFileSync(path.join(dir, 'mcp-acessos.log'), JSON.stringify({
    at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), client: 'c1', tool: 'agregar', ok: true, ms: 2,
  }) + '\n');
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify({
    [chave]: { createdAt: 1, lastRenewedAt: 1, expiresAt: 9e15, epoch: 'legado' },
  }));
  fs.writeFileSync(path.join(dir, 'pergunte-usage.json'), JSON.stringify({
    month: '2026-11', questions: 3, tokensIn: 30, tokensOut: 3,
  }));
  return { dir, token };
}

/** @param {string} dir @param {(db: import('better-sqlite3').Database) => void} fn */
function emBanco(dir, fn) {
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  try { fn(db); } finally { db.close(); }
}

test('cada JSON/log legado é importado uma vez nas tabelas de evento', () => {
  const { dir } = legados();
  emBanco(dir, db => {
    const primeira = importarEventosLegados({ cacheDir: dir, db });
    assert.deepEqual(primeira.map(item => item.status), Array(5).fill('importado'));
    assert.equal(db.prepare('SELECT count(*) AS n FROM notificacoes').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM telemetria_hist').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM mcp_acessos').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM sessoes').get().n, 1);
    assert.equal(db.prepare('SELECT perguntas FROM pergunte_uso').get().perguntas, 3);

    const segunda = importarEventosLegados({ cacheDir: dir, db });
    assert.deepEqual(segunda.map(item => item.status), Array(5).fill('existente'));
    fs.writeFileSync(path.join(dir, 'notificacoes.json'), JSON.stringify({ schemaVersion: 1, events: [evento, evento] }));
    importarEventosLegados({ cacheDir: dir, db });
    assert.equal(db.prepare('SELECT count(*) AS n FROM notificacoes').get().n, 1, 'não reimporta');
  });
});

/** @returns {Promise<void>} */
function roda(script, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script, ROOT, ...args], {
      stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, ...env },
    });
    let err = '';
    child.stderr.on('data', chunk => { err += String(chunk); });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve(undefined) : reject(new Error(err)));
  });
}

test('dois processos criam sessões no mesmo banco sem perder nenhuma', async () => {
  const dir = tmp();
  const script = `
    const session = require(process.argv[1] + '/daemon/session.js');
    for (let i = 0; i < 20; i++) session.createSession();
  `;
  await Promise.all([
    roda(script, [], { ACTUALPLUS_CACHE_DIR: dir }),
    roda(script, [], { ACTUALPLUS_CACHE_DIR: dir }),
  ]);
  const db = new Database(path.join(dir, 'actualplus.sqlite'), { readonly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM sessoes').get().n, 40); }
  finally { db.close(); }
});

test('dois processos registram acessos no mesmo banco', async () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp-acessos.log');
  const dbPath = path.join(dir, 'actualplus.sqlite');
  const script = `
    const { openDatabase } = require(process.argv[1] + '/lib/db.js');
    const { createAccessLog } = require(process.argv[1] + '/daemon/mcp-log.js');
    const db = openDatabase(process.argv[2]);
    const log = createAccessLog({ db, file: process.argv[3], now: () => Date.parse('2026-06-12T12:00:00Z') });
    for (let i = 0; i < 20; i++) log.record({ client: 'c1', tool: 't' + i, ok: true, ms: i });
  `;
  await Promise.all([roda(script, [dbPath, file]), roda(script, [dbPath, file])]);
  const db = new Database(dbPath, { readonly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM mcp_acessos').get().n, 40); }
  finally { db.close(); }
});

test('duas perguntas em processos diferentes contam uma vez cada', async () => {
  const dir = tmp();
  const dbPath = path.join(dir, 'actualplus.sqlite');
  const file = path.join(dir, 'pergunte-usage.json');
  const script = `
    const { openDatabase } = require(process.argv[1] + '/lib/db.js');
    const { createPergunteService } = require(process.argv[1] + '/daemon/pergunte-service.js');
    const service = createPergunteService({
      db: openDatabase(process.argv[2]), file: process.argv[3],
      today: () => '2026-11-09', configured: () => true, provider: () => 'teste',
      categories: () => [], payees: () => [], accounts: () => [], transactions: () => [],
      classify: async () => ({ text: JSON.stringify({ kind: 'clarify', question: 'Qual?',
        options: [{ label: 'Uma', question: 'Quanto gastei com uma?' }] }), tokensIn: 1, tokensOut: 1 }),
    });
    service.ask({ question: 'quanto gastei?', consent: true, consentVersion: 4 }).catch(error => {
      console.error(error); process.exit(1);
    });
  `;
  await Promise.all([roda(script, [dbPath, file]), roda(script, [dbPath, file])]);
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.prepare('SELECT perguntas, tokens_in FROM pergunte_uso').get();
    assert.equal(row.perguntas, 2);
    assert.equal(row.tokens_in, 2);
  } finally { db.close(); }
});
