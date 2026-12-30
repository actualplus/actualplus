'use strict';
// @ts-check
// Módulos opcionais instalados fora do repositório, em `ACTUALPLUS_MODULES_DIR`
// (vazio ou ausente: nada é carregado). Cada subpasta é um módulo:
//
//   module.json    { "name": "exemplo", "version": "1.0.0", "contract": 1 }
//   index.js       opcional: exporta { nextWakeAt({ db }), onWake({ db, now }) }
//   migrations/    opcional: só NNN-descricao.sql, trilha própria do módulo
//
// A trilha fica em `module_migrations`, separada de `schema_migrations`: o núcleo
// não a lê, então voltar a versão do núcleo ou retirar o módulo não impede a
// abertura do banco. Tabelas, índices, views e gatilhos do módulo levam o prefixo
// `mod_<nome>__` (hífen vira `_`), e é por ele que `removeModule` os apaga.
// Qualquer outro arquivo em `migrations/`, `.js` inclusive, recusa o módulo antes
// de ele executar ou gravar algo. A migração não pode criar objeto temporário, que
// encobriria o permanente de mesmo nome, nem anexar outro banco (`ATTACH`), nem
// encerrar a própria transação (`COMMIT`, `END`, `ROLLBACK`).
//
// Dois limites aceitos: o módulo é código confiável e curto, no mesmo processo, e
// um `onWake` que não termina para o laço do daemon; a migração pode escrever em
// tabelas alheias, o núcleo só confere o esquema.

const fs = require('node:fs');
const path = require('node:path');
const { getDb, listMigrations } = require('./db.js');
const { warn } = require('./utils.js');

/** Versão do contrato que este núcleo aceita. */
const CONTRACT = 1;
const MODULE_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const MIGRATION_FILE = /^\d{3}-[a-z0-9-]+\.sql$/;
/** Respiro entre o fim de um `onWake` e o próximo do mesmo módulo: sem ele, um
 * vencimento que não avança (falha, defeito) faria o daemon girar em laço. */
const MIN_REWAKE_MS = 60_000;

/** @typedef {import('better-sqlite3').Database} Connection */
/** @typedef {{nextWakeAt?: (context: {db: Connection}) => Date|null,
 *   onWake?: (context: {db: Connection, now: Date}) => unknown}} Hooks */
/** @typedef {{name: string, version: string, hooks: Hooks}} LoadedModule */

/** @param {unknown} error */
const reason = error => (error instanceof Error ? error.message : String(error));

/** @param {string} name */
function prefixOf(name) {
  if (!MODULE_NAME.test(name)) throw new Error(`nome de módulo inválido: "${name}"`);
  return `mod_${name.replaceAll('-', '_')}__`;
}

/** @param {string} dir */
function readManifest(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'module.json'), 'utf8'));
  const { name, version, contract } = manifest ?? {};
  if (typeof name !== 'string') throw new Error('module.json sem "name"');
  prefixOf(name);
  if (typeof version !== 'string' || !version) throw new Error('module.json sem "version"');
  if (contract !== CONTRACT) {
    throw new Error(`módulo ${name} pede o contrato ${contract}; este núcleo aceita ${CONTRACT}`);
  }
  return { name, version };
}

/** @param {string} dir @returns {Hooks} */
function readHooks(dir) {
  const entry = path.join(dir, 'index.js');
  if (!fs.existsSync(entry)) return {};
  const hooks = require(entry);
  const types = [typeof hooks.nextWakeAt, typeof hooks.onWake];
  if (types.some(type => type !== types[0] || !['function', 'undefined'].includes(type))) {
    throw new Error('index.js precisa exportar as funções nextWakeAt e onWake juntas');
  }
  return hooks;
}

/** Objetos do esquema principal e do temporário. O `sql` de um objeto temporário não
 * diz `TEMP`, então o esquema entra na chave.
 * @param {Connection} db */
const schemaObjects = db => new Map(
  /** @type {{esquema: string, name: string, tbl_name: string, sql: string}[]} */ (
    db.prepare(`SELECT 'main' AS esquema, name, tbl_name, sql FROM sqlite_master
      UNION ALL SELECT 'temp', name, tbl_name, sql FROM sqlite_temp_master`).all())
    .map(row => [`${row.esquema}\n${row.name}\n${row.tbl_name}\n${row.sql}`, row]));

/** Recusa a migração que criou, alterou ou apagou algo fora do prefixo do módulo.
 * @param {ReturnType<typeof schemaObjects>} before
 * @param {ReturnType<typeof schemaObjects>} after @param {string} prefix */
function assertOwnObjects(before, after, prefix) {
  const changed = [...before].filter(([key]) => !after.has(key))
    .concat([...after].filter(([key]) => !before.has(key)));
  for (const [, { esquema, name, tbl_name: table }] of changed) {
    if (esquema === 'temp') throw new Error(`migração cria o objeto temporário "${name}"`);
    // Índices automáticos e `sqlite_sequence` são criados pelo próprio SQLite.
    const ownName = name.startsWith(prefix) || name.startsWith('sqlite_');
    if (name !== 'sqlite_sequence' && !(ownName && table.startsWith(prefix))) {
      throw new Error(`migração mexe em "${name}", fora do prefixo ${prefix}`);
    }
  }
}

/** Comentários, textos e nomes entre aspas, que podem citar um comando sem executá-lo. */
const SQL_NOISE = /--[^\n]*|\/\*[\s\S]*?(\*\/|$)|'(''|[^'])*'|"(""|[^"])*"|`[^`]*`|\[[^\]]*\]/g;
/** `ATTACH` e `ROLLBACK` como comando; `ROLLBACK TO` um savepoint não encerra a transação. */
const FORBIDDEN = /(?:^|;)\s*(ATTACH\b|ROLLBACK\b(?!(?:\s+TRANSACTION)?\s+TO\b))/i;

/** Recusa antes de executar: o `ATTACH` sobrevive à transação desfeita, e depois de um
 * `ROLLBACK` o resto da migração gravaria fora dela.
 * @param {string} sql */
function assertAllowedSql(sql) {
  const command = FORBIDDEN.exec(sql.replace(SQL_NOISE, ' '))?.[1]?.toUpperCase();
  if (command === 'ATTACH') throw new Error('migração anexa outro banco (ATTACH)');
  if (command) throw new Error('migração encerra a transação (ROLLBACK)');
}

/** Uma violação de chave estrangeira adiada faz o SQLite recusar `COMMIT` e `END`.
 * @param {Connection} db @returns {() => void} desfaz o bloqueio */
function blockCommit(db) {
  db.exec(`CREATE TEMP TABLE module_guard(id INTEGER PRIMARY KEY,
      pai REFERENCES module_guard DEFERRABLE INITIALLY DEFERRED);
    INSERT INTO temp.module_guard VALUES (1, 2)`);
  return () => db.exec('DROP TABLE temp.module_guard');
}

/** @param {Connection} db @param {string} file */
function runMigration(db, file) {
  const sql = fs.readFileSync(file, 'utf8');
  assertAllowedSql(sql);
  const allowCommit = blockCommit(db);
  try {
    db.exec(sql);
  } catch (error) {
    if (/** @type {{code?: string}} */ (error).code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') throw error;
    throw new Error('chave estrangeira violada (a migração não pode usar COMMIT nem END)',
      { cause: error });
  }
  if (!db.inTransaction) throw new Error('migração encerra a transação');
  allowCommit();
}

/** @param {Connection} db */
const hasTrail = db => Boolean(
  db.prepare("SELECT 1 FROM main.sqlite_master WHERE name = 'module_migrations'").get());

/** @param {Connection} db @param {string} name */
function appliedVersion(db, name) {
  if (!hasTrail(db)) return 0;
  const row = /** @type {{versao: number|null}} */ (db.prepare(
    'SELECT max(versao) AS versao FROM module_migrations WHERE modulo = ?').get(name));
  return row.versao ?? 0;
}

/** Só SQL. É lida antes de qualquer código do módulo rodar.
 * @param {string} dir */
function readMigrations(dir) {
  const migrationsDir = path.join(dir, 'migrations');
  if (!fs.existsSync(migrationsDir)) return [];
  const other = fs.readdirSync(migrationsDir).find(file => !MIGRATION_FILE.test(file));
  if (other) throw new Error(`migração "${other}" não é aceita: use NNN-descricao.sql`);
  const migrations = listMigrations(migrationsDir);
  if (migrations[0]?.versao === 0) throw new Error('migração 000 não é aceita: comece em 001');
  return migrations;
}

/** Cada migração numa transação: falha não deixa tabela nem registro pela metade.
 * @param {Connection} db @param {string} name
 * @param {ReturnType<typeof listMigrations>} migrations */
function migrateModule(db, name, migrations) {
  const latest = migrations.at(-1)?.versao ?? 0;
  const applied = appliedVersion(db, name);
  if (applied > latest) {
    throw new Error(`o banco está na versão ${applied} do módulo, mais nova que a instalada (${latest})`);
  }
  const apply = db.transaction((/** @type {typeof migrations[number]} */ migration) => {
    db.exec(`CREATE TABLE IF NOT EXISTS module_migrations(modulo TEXT, versao INTEGER, nome TEXT,
      aplicada_em TEXT, PRIMARY KEY (modulo, versao)) STRICT`);
    if (db.prepare('SELECT 1 FROM module_migrations WHERE modulo = ? AND versao = ?')
      .get(name, migration.versao)) return;
    const before = schemaObjects(db);
    runMigration(db, migration.file);
    assertOwnObjects(before, schemaObjects(db), prefixOf(name));
    db.prepare(`INSERT INTO module_migrations
      VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run(name, migration.versao, migration.nome);
  });
  for (const migration of migrations.filter(m => m.versao > applied)) apply.immediate(migration);
}

/** @param {string} root @param {(message: string) => void} onWarning @returns {string[]} */
function moduleDirs(root, onWarning) {
  try {
    return fs.readdirSync(root).sort().map(entry => path.resolve(root, entry)).filter(dir => {
      try { return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory(); }
      catch (error) {
        onWarning(`⚠️  Entrada de módulo ilegível (${dir}): ${reason(error)}`);
        return false;
      }
    });
  } catch (error) {
    onWarning(`⚠️  Diretório de módulos ilegível (${root}): ${reason(error)}`);
    return [];
  }
}

/** Há o que carregar? Não executa código de módulo nem abre o banco. Diretório
 * ilegível conta, para `loadModules` avisar.
 * @param {string|undefined} [dir] */
function hasModuleCandidates(dir = process.env.ACTUALPLUS_MODULES_DIR) {
  if (!dir) return false;
  let unreadable = false;
  const found = moduleDirs(dir, () => { unreadable = true; });
  return found.length > 0 || unreadable;
}

/** Despertares dos módulos carregados; erro de um módulo vira aviso.
 * @param {LoadedModule[]} modules @param {() => Connection} database
 * @param {(message: string) => void} onWarning */
function createHost(modules, database, onWarning) {
  /** @type {Map<string, number>} */
  const notBefore = new Map();

  /** @param {LoadedModule} module @returns {Date|null} */
  const dueAt = ({ name, hooks }) => {
    if (!hooks.nextWakeAt) return null;
    try {
      const due = hooks.nextWakeAt({ db: database() });
      if (due === null || due === undefined) return null;
      if (!(due instanceof Date) || Number.isNaN(due.getTime())) throw new Error('data inválida');
      return new Date(Math.max(due.getTime(), notBefore.get(name) ?? 0));
    } catch (error) {
      onWarning(`⚠️  Módulo ${name}: próximo despertar ignorado: ${reason(error)}`);
      return null;
    }
  };

  return {
    modules,
    /** @returns {Date|null} o vencimento mais próximo entre os módulos */
    nextWakeAt() {
      const dues = modules.map(dueAt).flatMap(due => (due ? [due.getTime()] : []));
      return dues.length ? new Date(Math.min(...dues)) : null;
    },
    /** Roda no máximo um módulo vencido, o que espera há mais tempo.
     * @param {Date} [now] @returns {Promise<boolean>} `true` quando algum rodou */
    async runDue(now = new Date()) {
      const [next] = modules
        .flatMap(module => {
          const due = dueAt(module);
          return due && due <= now ? [{ module, due }] : [];
        })
        .sort((a, b) => a.due.getTime() - b.due.getTime());
      if (!next) return false;
      const { name, hooks } = next.module;
      const started = Date.now();
      try { await hooks.onWake?.({ db: database(), now }); }
      catch (error) { onWarning(`⚠️  Módulo ${name} falhou: ${reason(error)}`); }
      finally { notBefore.set(name, now.getTime() + Date.now() - started + MIN_REWAKE_MS); }
      return true;
    },
  };
}

/**
 * Carrega e migra os módulos do diretório. Módulo recusado gera aviso e não
 * afeta os demais nem o núcleo.
 * @param {{dir?: string, db?: Connection, onWarning?: (message: string) => void}} [options]
 */
function loadModules({ dir = process.env.ACTUALPLUS_MODULES_DIR, db, onWarning = warn } = {}) {
  const database = () => db ?? getDb();
  /** @type {Map<string, LoadedModule>} por nome, que é o id do módulo */
  const modules = new Map();
  for (const moduleDir of dir ? moduleDirs(dir, onWarning) : []) {
    try {
      const { name, version } = readManifest(moduleDir);
      if (modules.has(name)) throw new Error(`nome "${name}" repetido`);
      const migrations = readMigrations(moduleDir);
      const hooks = readHooks(moduleDir);
      migrateModule(database(), name, migrations);
      modules.set(name, { name, version, hooks });
    } catch (error) {
      onWarning(`⚠️  Módulo em ${moduleDir} recusado: ${reason(error)}`);
    }
  }
  return createHost([...modules.values()], database, onWarning);
}

/** @param {string} name */
const quote = name => `"${name.replaceAll('"', '""')}"`;

/** Tabelas ou views do banco principal com o prefixo do módulo, ou as demais.
 * @param {Connection} db @param {string} prefix */
const moduleObjects = (db, prefix, own = true) => /** @type {{type: string, name: string,
  sql: string}[]} */ (db.prepare(`SELECT type, name, sql FROM main.sqlite_master
    WHERE type IN ('table', 'view') ORDER BY rowid DESC`).all())
  .filter(object => object.name.startsWith(prefix) === own);

/** Apagar uma tabela referenciada de fora apagaria ou quebraria linhas alheias.
 * @param {Connection} db @param {string} prefix */
function assertNotReferenced(db, prefix) {
  for (const { name } of moduleObjects(db, prefix, false)) {
    const keys = /** @type {{table: string}[]} */ (db.pragma(`main.foreign_key_list(${quote(name)})`));
    if (keys.some(key => key.table.toLowerCase().startsWith(prefix))) {
      throw new Error(`a tabela "${name}" referencia o módulo; nada foi removido`);
    }
  }
}

/** Apaga as tabelas, views e a trilha de um módulo; o resto do banco fica como está.
 * @param {Connection} db @param {string} name */
function removeModule(db, name) {
  const prefix = prefixOf(name);
  db.transaction(() => {
    assertNotReferenced(db, prefix);
    db.pragma('defer_foreign_keys = ON');
    const drop = (/** @type {{type: string, name: string}} */ object) =>
      db.exec(`DROP ${object.type} IF EXISTS main.${quote(object.name)}`);
    // Tabela virtual primeiro: ela apaga as próprias tabelas internas, que o
    // SQLite não deixa apagar por fora.
    moduleObjects(db, prefix).filter(o => o.sql.startsWith('CREATE VIRTUAL')).forEach(drop);
    // Da mais nova para a mais antiga: quem referencia sai antes do referenciado.
    moduleObjects(db, prefix).forEach(drop);
    if (hasTrail(db)) db.prepare('DELETE FROM main.module_migrations WHERE modulo = ?').run(name);
  }).immediate();
}

module.exports = { loadModules, hasModuleCandidates, removeModule, CONTRACT };
