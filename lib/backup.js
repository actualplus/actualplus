'use strict';
// @ts-check
// Cópia diária do estado do Actual+ (não do orçamento — esse mora no servidor
// Actual e tem backup próprio lá).
//
// Todo o estado da aplicação está no banco único (`actualplus.sqlite`), menos a
// configuração editável (`parameters.json`). O snapshot é a cópia dos dois, os
// últimos KEEP_DAYS, em `<ACTUALPLUS_CACHE_DIR>/backups/AAAA-MM-DD/`.

const fs       = require('fs');
const path     = require('path');
const Database = require('better-sqlite3');
const config   = require('../config/config.js');
const { openDatabase } = require('./db.js');
const { todayISO } = require('./format-shared.js');
const { ARQUIVOS_LEGADOS, importarDocumentosLegados } = require('./legacy-documents.js');
const { ARQUIVOS_EVENTOS, importarEventosLegados } = require('./eventos-legados.js');

const KEEP_DAYS = 7;

// Fica fora do banco de propósito: é o arquivo que conserta uma instalação.
const JSON_FILES = ['parameters.json'];
const SQLITE_FILES = ['actualplus.sqlite'];

/** Apaga o banco que esta função criou quando nada válido entrou nele. */
function removerBancoCriado(arquivo) {
  for (const sufixo of ['', '-wal', '-shm']) fs.rmSync(`${arquivo}${sufixo}`, { force: true });
}

/** Importa os JSON legados antes de copiar o banco. Sem legado, não há o que
 * importar. Com legado e sem banco, o banco é criado pela mesma abertura dos
 * stores: um cache que só tem JSON legado não pode perder o dado no snapshot.
 * Se a importação não deixar linha (legado inválido ou falha), o JSON volta
 * para o snapshot como fallback; importado, o backup só precisa do SQLite.
 * @param {string} cacheDir @returns {string[]} JSON legados a copiar como fallback */
function importarLegados(cacheDir) {
  const presentes = ARQUIVOS_LEGADOS.filter(name => fs.existsSync(path.join(cacheDir, name)));
  const eventos = ARQUIVOS_EVENTOS.filter(name => fs.existsSync(path.join(cacheDir, name)));
  if (!presentes.length && !eventos.length) return [];
  const arquivo = path.join(cacheDir, 'actualplus.sqlite');
  const existia = fs.existsSync(arquivo);
  /** @type {import('better-sqlite3').Database} */
  let db;
  try { db = openDatabase(arquivo); }
  catch {
    if (!existia) removerBancoCriado(arquivo);
    return presentes; // sem banco para importar: o backup leva o JSON cru
  }
  /** @type {ReturnType<typeof importarDocumentosLegados>} */
  let resultados = [];
  /** @type {ReturnType<typeof importarEventosLegados>} */
  let eventosImportados = [];
  let abortou = false;
  try {
    resultados = importarDocumentosLegados({ cacheDir, db });
    eventosImportados = importarEventosLegados({ cacheDir, db });
  } catch { abortou = true; }
  finally { db.close(); }
  if (abortou) {
    if (!existia) removerBancoCriado(arquivo);
    return presentes; // importação abortada: o JSON vai no snapshot inteiro
  }
  // Criado agora e nada válido entrou: não era um banco que o cache precisava.
  if (!existia && ![...resultados, ...eventosImportados].some(r => r.status === 'importado')) {
    removerBancoCriado(arquivo);
  }
  // Sem linha depois da importação (inválido ou falhou): o JSON não pode sumir.
  return resultados.filter(r => r.status === 'falhou' || r.status === 'invalido').map(r => r.arquivo);
}

// Documentos do banco único que não vão para o backup: cookies do Meu Pluggy e
// tokens de acesso (backup deles é superfície a mais).
const SECRET_DOCUMENTS = ['pluggy-state', 'captura', 'mcp-oauth'];

/** Anula os segredos na CÓPIA. A linha fica para o restauro não confundir o
 * documento ausente com um legado antigo.
 * @param {string} file */
function _redact(file) {
  const db = new Database(file);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'documentos'").get()) return;
    db.pragma('secure_delete = ON');
    const redact = db.prepare("UPDATE documentos SET conteudo = 'null' WHERE nome = ?");
    for (const nome of SECRET_DOCUMENTS) redact.run(nome);
    // Sessões nunca foram para o snapshot: o backup restaurado pede login de novo.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sessoes'").get()) {
      db.prepare('DELETE FROM sessoes').run();
    }
    // Segredos das integrações são cifrados, mas o backup não precisa levá-los.
    for (const tabela of ['meli_secrets', 'amazon_secrets']) {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabela)) {
        db.prepare(`DELETE FROM ${tabela}`).run();
      }
    }
    db.exec('VACUUM');
  } finally { db.close(); }
}

/**
 * Tira o snapshot do dia, se ainda não existe, e poda os antigos.
 * @param {{cacheDir?: string, today?: string, keep?: number}} [opts]
 * @returns {Promise<{dir: string, files: string[]}|null>} null se o de hoje já existe
 */
async function snapshotCacheDir(opts = {}) {
  const cacheDir = opts.cacheDir ?? config.CACHE_DIR;
  const today = opts.today ?? todayISO();
  const keep = opts.keep ?? KEEP_DAYS;
  const root = path.join(cacheDir, 'backups');
  const dir = path.join(root, today);
  if (fs.existsSync(dir)) return null;

  const tmp = `${dir}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const files = [];
  // Legado sem linha ainda não está no SQLite (importação preguiçosa): importa
  // antes de copiar o banco, e só copia o JSON que não pôde ser importado.
  const fallback = importarLegados(cacheDir);
  for (const name of [...JSON_FILES, ...fallback]) {
    const src = path.join(cacheDir, name);
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, path.join(tmp, name));
    fs.chmodSync(path.join(tmp, name), 0o600);
    files.push(name);
  }
  // SQLite se copia pela API de backup: copiar o arquivo com uma escrita em
  // andamento pode gerar uma cópia corrompida.
  for (const name of SQLITE_FILES) {
    const src = path.join(cacheDir, name);
    if (!fs.existsSync(src)) continue;
    const db = new Database(src, { readonly: true });
    try { await db.backup(path.join(tmp, name)); } finally { db.close(); }
    _redact(path.join(tmp, name));
    fs.chmodSync(path.join(tmp, name), 0o600);
    files.push(name);
  }
  fs.renameSync(tmp, dir);
  fs.chmodSync(root, 0o700);

  const antigos = fs.readdirSync(root).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  for (const velho of antigos.slice(0, Math.max(0, antigos.length - keep))) {
    fs.rmSync(path.join(root, velho), { recursive: true, force: true });
  }
  return { dir, files };
}

module.exports = { snapshotCacheDir, JSON_FILES, SQLITE_FILES, KEEP_DAYS };
