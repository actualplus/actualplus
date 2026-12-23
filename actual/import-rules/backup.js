'use strict';
// @ts-check

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { backupBudgetDb, verifyBudgetBackup } = require('../../scripts/one-off-safety.js');

function hash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function protectedValue(value) {
  if (Buffer.isBuffer(value)) return { type: 'blob', hex: value.toString('hex') };
  if (value === null) return { type: 'null' };
  return { type: typeof value, value };
}

function fingerprintValue(table, column, value) {
  if (String(table).toLowerCase() === 'kvcache_key' && String(column).toLowerCase() === 'key') {
    return { type: 'volatile-cache-token' };
  }
  return protectedValue(value);
}

function requireIntegrity(db) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  if (rows.length !== 1 || rows[0].integrity_check !== 'ok') {
    throw new Error(`Active budget integrity_check failed (${rows.length} result rows)`);
  }
  return 'ok';
}

/** Runs SQLite integrity_check through a readonly, fileMustExist connection. */
function assertBudgetIntegrity(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return requireIntegrity(db);
  } finally {
    db.close();
  }
}

/**
 * Hashes the complete logical SQLite state without returning schema or row
 * contents. This remains stable across physical page-layout differences.
 */
function captureDatabaseFingerprint(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    requireIntegrity(db);
    const schema = db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
      ORDER BY type, name, tbl_name, sql`).all();
    const tables = schema.filter(item => item.type === 'table').map(item => {
      const columns = db.prepare(`PRAGMA table_xinfo(${quoteIdentifier(item.name)})`).all()
        .map(column => ({ cid: column.cid, name: column.name, type: column.type, notnull: column.notnull,
          dfltValue: column.dflt_value, pk: column.pk, hidden: column.hidden }))
        .sort((left, right) => left.cid - right.cid);
      const readableColumns = columns.filter(column => column.hidden === 0).map(column => column.name);
      const selection = readableColumns.map(quoteIdentifier).join(', ');
      const rows = selection ? db.prepare(`SELECT ${selection} FROM ${quoteIdentifier(item.name)}`).all() : [];
      const canonicalRows = rows.map(row => readableColumns.map(column => fingerprintValue(item.name, column, row[column])))
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right), 'en'));
      return { name: item.name, columns, rows: canonicalRows };
    });
    return { sha256: hash({ schema, tables }), tableCount: tables.length, integrity: 'ok' };
  } finally {
    db.close();
  }
}

/**
 * Creates the physical copy through the shared helper, then proves it is an
 * exact, readable SQLite database before returning control to application code.
 */
function createVerifiedBudgetBackup(dbPath, tag) {
  const backupPath = backupBudgetDb(dbPath, tag);
  return verifyBudgetBackup(dbPath, backupPath);
}

/**
 * Hashes every value in transactions and every table whose name contains
 * "budget". Table inventory and columns are part of the digest, so removals and
 * schema changes cannot disappear behind an otherwise identical row hash.
 * `excludeTransactionIds` drops only those transaction rows from the digest; it
 * exists for the failed-rollback recovery, which proves those IDs beforehand.
 */
function captureProtectedState(dbPath, { excludeTransactionIds = [] } = {}) {
  const excluded = new Set(excludeTransactionIds.map(String));
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const tableNames = db.prepare(`SELECT name FROM sqlite_master
      WHERE type = 'table' AND (LOWER(name) = 'transactions' OR LOWER(name) LIKE '%budget%')
      ORDER BY LOWER(name), name`).all().map(row => row.name);
    const tables = tableNames.map(name => {
      const columns = db.prepare(`PRAGMA table_info(${quoteIdentifier(name)})`).all()
        .map(column => column.name).sort((left, right) => left.localeCompare(right, 'en'));
      const selection = columns.map(quoteIdentifier).join(', ');
      const all = selection ? db.prepare(`SELECT ${selection} FROM ${quoteIdentifier(name)}`).all() : [];
      const rows = name.toLowerCase() === 'transactions' ? all.filter(row => !excluded.has(String(row.id))) : all;
      const canonicalRows = rows.map(row => columns.map(column => protectedValue(row[column])))
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right), 'en'));
      return { name, columns, rowCount: canonicalRows.length, sha256: hash({ name, columns, rows: canonicalRows }) };
    });
    return { tableNames, tables, sha256: hash(tables) };
  } finally {
    db.close();
  }
}

/**
 * Persists the complete rollback journal using same-directory rename, making
 * each state transition atomic on the target filesystem.
 */
function createManifestWriter(backupPath) {
  const manifestPath = `${backupPath}.manifest.json`;
  return {
    path: manifestPath,
    async write(manifest) {
      const temporaryPath = `${manifestPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
      try {
        fs.writeFileSync(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        fs.chmodSync(temporaryPath, 0o600);
        fs.renameSync(temporaryPath, manifestPath);
        fs.chmodSync(manifestPath, 0o600);
      } catch (error) {
        try { fs.unlinkSync(temporaryPath); } catch {}
        throw error;
      }
      return manifestPath;
    },
  };
}

function readManifest(manifestPath) {
  return JSON.parse(fs.readFileSync(path.resolve(manifestPath), 'utf8'));
}

const BACKUP_RETENTION_DAYS = 30;
// A backup exists to undo an application. A failed or rolled back one has
// nothing left to undo, and undoing a completed one over a budget that kept
// changing for a month is not a realistic recovery. rollback_failed is never
// pruned: it still needs its files for manual recovery.
const PRUNABLE_STATUSES = new Set(['completed', 'failed', 'rolled_back']);

function listAllApplications(store) {
  const all = [];
  for (let offset = 0; ; offset += 500) {
    const page = store.listApplications({ limit: 500, offset });
    all.push(...page);
    if (page.length < 500) return all;
  }
}

/**
 * Deletes backups and manifests of prunable applications, once finished longer
 * ago than the retention window. Files are found by the application ID in
 * their name, which also catches a backup a later operation stopped pointing to.
 * @param {{store: any, backupDir: string, now?: Date}} options
 */
function pruneApplicationBackups({ store, backupDir, now = new Date() }) {
  const cutoff = now.getTime() - BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let names;
  try {
    names = fs.readdirSync(backupDir);
  } catch (error) {
    if (/** @type {any} */ (error).code === 'ENOENT') return { applications: 0, files: 0 };
    throw error;
  }
  const result = { applications: 0, files: 0 };
  for (const application of listAllApplications(store)) {
    const finishedAt = Date.parse(application.completedAt || application.startedAt || '');
    if (!Number.isFinite(finishedAt) || finishedAt > cutoff || !PRUNABLE_STATUSES.has(application.status)) continue;
    const marker = new RegExp(`\\.pre-import-rules-(?:rollback-|recovery-)?${application.id}\\.`);
    const files = names.filter(name => marker.test(name));
    for (const name of files) fs.unlinkSync(path.join(backupDir, name));
    if (files.length || application.backupPath || application.manifestPath) {
      store.forgetApplicationFiles(application.id);
      result.applications++;
      result.files += files.length;
    }
  }
  return result;
}

module.exports = {
  createVerifiedBudgetBackup,
  captureDatabaseFingerprint,
  assertBudgetIntegrity,
  captureProtectedState,
  createManifestWriter,
  readManifest,
  pruneApplicationBackups,
};
