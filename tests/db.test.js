'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { openDatabase, getDb, closeDb } = require('../lib/db.js');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'db-test-'));
const versoes = db => db.prepare('SELECT versao FROM schema_migrations ORDER BY versao').all().map(r => r.versao);

/** @param {Record<string, string>} files */
function migrationsDir(files) {
  const dir = tmpDir();
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

test('getDb abre uma vez só o banco no CACHE_DIR, 0600 e com os pragmas', () => {
  const db = getDb();
  assert.equal(getDb(), db);
  assert.equal(db.name, path.join(config.CACHE_DIR, 'actualplus.sqlite'));
  const pragma = name => db.pragma(name, { simple: true });
  assert.deepEqual(
    [pragma('journal_mode'), pragma('busy_timeout'), pragma('synchronous'), pragma('foreign_keys')],
    ['wal', 5000, 1, 1]);
  assert.ok(Number(pragma('journal_size_limit')) > 0);
  db.prepare("INSERT INTO documentos VALUES ('x', 1, '{}', 'agora')").run();
  for (const file of [db.name, `${db.name}-wal`, `${db.name}-shm`]) {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, file);
  }
  closeDb();
  assert.equal(db.open, false);
  assert.notEqual(getDb(), db, 'depois de fechar, abre de novo');
  closeDb();
});

test('documentos é STRICT e só aceita JSON válido', () => {
  const db = openDatabase(path.join(tmpDir(), 'a.sqlite'));
  const insert = db.prepare('INSERT INTO documentos VALUES (?, ?, ?, ?)');
  assert.throws(() => insert.run('x', 1, '{não', 'agora'), /CHECK constraint/);
  assert.throws(() => insert.run('x', 'um', '{}', 'agora'), /cannot store TEXT/);
  db.close();
});

test('migrações rodam em ordem, uma vez, e aceitam .sql e .js', () => {
  const dbPath = path.join(tmpDir(), 'a.sqlite');
  const dir = migrationsDir({
    '002-linha.js': "module.exports = db => db.prepare('INSERT INTO t VALUES (2)').run();",
    '001-tabela.sql': 'CREATE TABLE t (x INTEGER) STRICT;',
  });
  openDatabase(dbPath, { migrationsDir: dir }).close();
  const db = openDatabase(dbPath, { migrationsDir: dir });
  assert.deepEqual(versoes(db), [1, 2]);
  assert.deepEqual(db.prepare('SELECT x FROM t').all(), [{ x: 2 }]);
  const row = db.prepare('SELECT nome, aplicada_em FROM schema_migrations WHERE versao = 1').get();
  assert.equal(row.nome, 'tabela');
  assert.ok(Number.isFinite(Date.parse(row.aplicada_em)));
  db.close();
});

test('migração que falha é desfeita inteira e interrompe a abertura', () => {
  const dbPath = path.join(tmpDir(), 'a.sqlite');
  const dir = migrationsDir({
    '001-ok.sql': 'CREATE TABLE a (x INTEGER) STRICT;',
    '002-ruim.sql': 'CREATE TABLE b (x INTEGER) STRICT; INSERT INTO nao_existe VALUES (1);',
  });
  assert.throws(() => openDatabase(dbPath, { migrationsDir: dir }), /002-ruim\.sql.*nao_existe/);
  const db = new Database(dbPath);
  assert.deepEqual(versoes(db), [1]);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name = 'b'").get().n, 0);
  db.close();
});

test('nome de migração fora do padrão ou número repetido falha', () => {
  const dbPath = path.join(tmpDir(), 'a.sqlite');
  for (const files of [{ 'inicial.sql': '' }, { '001-a.sql': '', '001-b.sql': '' }]) {
    assert.throws(() => openDatabase(dbPath, { migrationsDir: migrationsDir(files) }), /migração/);
  }
});

test('banco com esquema à frente do código não é alterado e a abertura falha com aviso', t => {
  const dbPath = path.join(tmpDir(), 'a.sqlite');
  const futuro = new Database(dbPath);
  futuro.exec(`CREATE TABLE schema_migrations(versao INTEGER PRIMARY KEY, nome TEXT, aplicada_em TEXT) STRICT;
    INSERT INTO schema_migrations VALUES (999, 'futuro', '2027-01-01T00:00:00.000Z');`);
  futuro.close();
  const antes = fs.readFileSync(dbPath);
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  assert.throws(() => openDatabase(dbPath), /versão 999.*mais nova/);
  const logged = stderr.mock.calls.map(c => String(c.arguments[0])).join('');
  stderr.mock.restore();
  assert.match(logged, /versão 999/);
  assert.deepEqual(fs.readFileSync(dbPath), antes);
  assert.equal(fs.existsSync(`${dbPath}-wal`), false);
});
