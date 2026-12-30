'use strict';
// @ts-check
// Banco único do Actual+: `<CACHE_DIR>/actualplus.sqlite`.
//
// Por que um banco: o daemon e o `sync.js` filho de um trigger gravam no mesmo
// diretório. Com um JSON por store (leitura-alteração-gravação sem trava) uma
// atualização apaga a outra; numa transação do SQLite não. As migrações
// versionadas dão esquema conhecido, e o snapshot diário (`lib/backup.js`)
// copia um arquivo só. Os stores usam `lib/document-store.js`.
//
// Ficam FORA do banco, como arquivos:
// - `parameters.json`: configuração editável, é o que conserta uma instalação;
// - `frontend-credentials.json` (`lib/frontend-credentials.js`), `*.key` e `tls.*`:
//   segredos que o backup e o diagnóstico tratam arquivo a arquivo;
// - `daemon.lock` e `sync.lock`: travas pelo próprio sistema de arquivos;
// - `trigger.json` e `trigger-done.json`: IPC observado por `fs.watch`;
// - `actual-budget/` (cópia local do orçamento, do SDK) e `backups/`.
//
// Os SQLite auxiliares que a aplicação já teve (`import-rule-learning.sqlite` e
// as `connection.sqlite` das integrações) são absorvidos pela migração 007: os
// arquivos ficam no lugar para um rollback de deploy, mas nada os abre. As
// chaves `mercado-livre.key` e `amazon.key` continuam em arquivo porque cifram
// as colunas, não o banco.
//
// Este módulo é carregado durante o load de `config/config.js` (via
// `lib/localization.js`): não pode importar `config.js` nem `lib/utils.js` no topo.
//
// Esquema: `db/migrations/NNN-descricao.sql` (ou `.js`, que exporta
// `(db) => void`), em ordem, cada uma numa transação, na abertura. Banco mais
// novo que o código (rollback de deploy) não é tocado: a abertura falha.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { runReadOnlyDomain, isReadOnlyDomain } = require('./escopo-leitura.js');
const { openReadOnlySqlite } = require('./sqlite-leitura.js');
const { CACHE_DIR } = require('./parameters.js');

const DB_FILE = path.join(CACHE_DIR, 'actualplus.sqlite');
const MIGRATIONS_DIR = path.join(__dirname, '..', 'db', 'migrations');
const MIGRATION_NAME = /^(\d{3})-([a-z0-9-]+)\.(sql|js)$/;
const BUSY_TIMEOUT_MS = 5000;
const JOURNAL_SIZE_LIMIT = 4 * 1024 * 1024;

/** @typedef {import('better-sqlite3').Database} Connection */

/** @param {string} dir */
function listMigrations(dir) {
  const migrations = fs.readdirSync(dir).sort().map(file => {
    const match = MIGRATION_NAME.exec(file);
    if (!match) throw new Error(`migração com nome fora de NNN-descricao.sql|js: ${file}`);
    return { versao: Number(match[1]), nome: match[2], file: path.join(dir, file) };
  });
  if (new Set(migrations.map(m => m.versao)).size !== migrations.length) {
    throw new Error(`número de migração repetido em ${dir}`);
  }
  return migrations;
}

/** @param {Connection} db @returns {number} 0 num banco ainda sem migração */
function schemaVersion(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").get();
  if (!table) return 0;
  const row = /** @type {{versao: number|null}} */ (
    db.prepare('SELECT max(versao) AS versao FROM schema_migrations').get());
  return row.versao ?? 0;
}

/** `lib/utils.js` fica fora do topo (ver cabeçalho). @param {string} message */
const warnOnLog = message => require('./utils.js').warn(message);

/** @param {Connection} db @param {number} latest @param {(message: string) => void} onWarning */
function assertNotAhead(db, latest, onWarning) {
  const versao = schemaVersion(db);
  if (versao <= latest) return;
  const message = `${db.name} está na versão ${versao} do esquema, mais nova que a deste código `
    + `(${latest}). Nada foi gravado: volte ao deploy novo ou restaure um backup do banco.`;
  onWarning(`❌ ${message}`);
  throw new Error(message);
}

/** Uma migração pode `ATTACH` um banco antigo para copiá-lo. O `DETACH` dentro
 * da transação falha com "database ... is locked" depois de ler do anexado;
 * solta fora dela, antes da migração seguinte.
 * @param {Connection} db */
function detachLegados(db) {
  const anexados = /** @type {{name: string}[]} */ (db.prepare('PRAGMA database_list').all())
    .filter(row => row.name !== 'main' && row.name !== 'temp');
  for (const { name } of anexados) {
    try { db.prepare(`DETACH DATABASE "${name.replaceAll('"', '""')}"`).run(); }
    catch { /* conexão fecha adiante */ }
  }
}

/** @param {Connection} db @param {ReturnType<typeof listMigrations>} migrations */
function migrate(db, migrations) {
  const apply = db.transaction(migration => {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations(
      versao INTEGER PRIMARY KEY, nome TEXT, aplicada_em TEXT) STRICT`);
    // Dentro da trava de escrita: outro processo pode ter aplicado enquanto esperávamos.
    if (db.prepare('SELECT 1 FROM schema_migrations WHERE versao = ?').get(migration.versao)) return;
    if (migration.file.endsWith('.js')) require(migration.file)(db);
    else db.exec(fs.readFileSync(migration.file, 'utf8'));
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
      .run(migration.versao, migration.nome, new Date().toISOString());
  });
  const current = schemaVersion(db);
  for (const migration of migrations.filter(m => m.versao > current)) {
    try { apply.immediate(migration); }
    catch (error) {
      throw new Error(`migração ${path.basename(migration.file)} falhou em ${db.name}: `
        + `${/** @type {Error} */ (error).message}`, { cause: error });
    }
    detachLegados(db);
  }
}

/** Cria o arquivo já 0600 (`-wal` e `-shm` herdam o modo). Só quando não existe: abrir e
 * fechar um descritor de um banco em uso soltaria as travas POSIX do processo.
 * @param {string} dbPath */
function createPrivateFile(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  try { fs.closeSync(fs.openSync(dbPath, 'wx', 0o600)); }
  catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    fs.chmodSync(dbPath, 0o600);
  }
}

/** A troca para WAL num banco novo não passa pelo `busy_timeout`: dois processos na
 * primeira abertura recebem SQLITE_BUSY na hora. @param {Connection} db */
function enableWal(db) {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      db.pragma('journal_mode = WAL');
      return;
    } catch (error) {
      const busy = /** @type {{code?: string}} */ (error).code === 'SQLITE_BUSY';
      if (!busy || Date.now() > deadline) throw error;
      Atomics.wait(pause, 0, 0, 10);
    }
  }
}

/**
 * Abre e migra um banco. A aplicação usa `getDb()`; isto serve a testes.
 * @param {string} dbPath
 * @param {{migrationsDir?: string, onWarning?: (message: string) => void}} [options]
 * @returns {Connection}
 */
function openDatabase(dbPath, { migrationsDir = MIGRATIONS_DIR, onWarning = warnOnLog } = {}) {
  const migrations = listMigrations(migrationsDir);
  createPrivateFile(dbPath);
  const db = new Database(dbPath);
  try {
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    assertNotAhead(db, migrations.at(-1)?.versao ?? 0, onWarning);
    enableWal(db);
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    db.pragma(`journal_size_limit = ${JOURNAL_SIZE_LIMIT}`);
    migrate(db, migrations);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Conexão de escrita única do processo. @type {Connection|null} */
let connection = null;
/** Conexão de leitura, sem migração, para consultas que não podem escrever. @type {Connection|null} */
let readOnlyConnection = null;
/** Estado do arquivo quando a conexão de leitura é uma cópia em memória. */
let readOnlyStamp = '';

/** O dado só existiria depois de um efeito (criar, migrar, conectar): a consulta não o produz. */
class ReadOnlyUnavailableError extends Error {
  constructor(message = 'banco local ainda não inicializado; consulta somente leitura não cria nem migra o banco') {
    super(message);
    this.code = 'READONLY_UNAVAILABLE';
  }
}

function closeReadOnlyDb() {
  readOnlyConnection?.close();
  readOnlyConnection = null;
}

function closeDb() {
  connection?.close();
  connection = null;
  closeReadOnlyDb();
}

function fileStamp() {
  const stat = fs.statSync(DB_FILE, { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}:${fs.existsSync(`${DB_FILE}-wal`)}` : 'none';
}

/**
 * Conexão de leitura do banco já existente. Nunca cria o arquivo, nunca migra,
 * nunca liga WAL nem cria sidecars: banco ausente devolve `null` para o chamador degradar como
 * dado indisponível.
 * @returns {Connection|null}
 */
function getReadOnlyDb() {
  // A cópia em memória envelhece: vale só enquanto o arquivo for o mesmo e sem escritor.
  if (readOnlyConnection?.open && (!readOnlyConnection.memory || readOnlyStamp === fileStamp())) {
    return readOnlyConnection;
  }
  closeReadOnlyDb();
  if (!fs.existsSync(DB_FILE)) return null;
  try {
    readOnlyStamp = fileStamp();
    const readonly = openReadOnlySqlite(DB_FILE);
    readonly.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    readonly.pragma('query_only = ON');
    readOnlyConnection = readonly;
    return readOnlyConnection;
  } catch (error) {
    warnOnLog(`⚠️  Banco local ilegível para leitura somente: ${/** @type {Error} */ (error).message}`);
    return null;
  }
}

/** Conexão única do processo, aberta no primeiro uso e fechada na saída.
 * No escopo somente leitura devolve a conexão read-only e falha se o banco ainda
 * não existe, em vez de criá-lo.
 * @returns {Connection} */
function getDb() {
  if (isReadOnlyDomain()) {
    const readonly = getReadOnlyDb();
    if (!readonly) throw new ReadOnlyUnavailableError();
    return readonly;
  }
  if (!connection) {
    connection = openDatabase(DB_FILE);
    process.removeListener('exit', closeDb);
    process.on('exit', closeDb);
  }
  return connection;
}

/** Valor atual do contador de geração. Sobe por TRIGGER em toda escrita nas
 * tabelas de dado (as de evento ficam de fora); o cache de respostas usa este
 * número no lugar de varrer o CACHE_DIR.
 * @param {Connection} [db] conexão explícita; padrão: a do processo
 * @returns {number} */
function geracaoAtual(db) {
  const row = /** @type {{valor: number}|undefined} */ ((db ?? getDb())
    .prepare('SELECT valor FROM geracao WHERE id = 1').get());
  return row?.valor ?? 0;
}

module.exports = {
  openDatabase, listMigrations, getDb, closeDb, getReadOnlyDb, closeReadOnlyDb, geracaoAtual,
  runReadOnlyDomain, isReadOnlyDomain, ReadOnlyUnavailableError,
};
