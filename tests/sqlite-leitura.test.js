'use strict';
// Leitura somente leitura de SQLite sem criar sidecars, nos três estados de um banco em WAL.
require('./_setup');

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { openReadOnlySqlite } = require('../lib/sqlite-leitura.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-leitura-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

/** Banco em WAL numa pasta própria, com a conexão de escrita ainda aberta. */
function walDatabase(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const file = path.join(dir, 'a.sqlite');
  const writer = new Database(file);
  writer.pragma('journal_mode = WAL');
  writer.exec('CREATE TABLE t(x); INSERT INTO t VALUES (1)');
  return { dir, file, writer };
}

const rows = db => db.prepare('SELECT x FROM t ORDER BY x').pluck().all();

test('WAL fechado: lê os dados sem criar -wal nem -shm', () => {
  const { dir, file, writer } = walDatabase('fechado');
  writer.close();
  const db = openReadOnlySqlite(file);
  try {
    assert.deepEqual(rows(db), [1]);
    assert.deepEqual(fs.readdirSync(dir), ['a.sqlite']);
    assert.throws(() => db.exec('INSERT INTO t VALUES (2)'), /readonly/);
  } finally { db.close(); }
});

test('WAL com escritor aberto: lê o que ainda está só no -wal', () => {
  const { dir, file, writer } = walDatabase('aberto');
  const before = fs.readdirSync(dir);
  const db = openReadOnlySqlite(file);
  try {
    assert.deepEqual(rows(db), [1]);
    assert.deepEqual(fs.readdirSync(dir), before);
  } finally { db.close(); writer.close(); }
});

test('-wal pendente sem -shm: indisponível, em vez de criar o índice ou ler dado velho', () => {
  const { file, writer } = walDatabase('origem');
  const dir = path.join(root, 'pendente');
  fs.mkdirSync(dir);
  const copy = path.join(dir, 'a.sqlite');
  fs.copyFileSync(file, copy);
  fs.copyFileSync(`${file}-wal`, `${copy}-wal`);
  writer.close();
  assert.throws(() => openReadOnlySqlite(copy), { code: 'READONLY_UNAVAILABLE' });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.sqlite', 'a.sqlite-wal']);
});

/** Roda `sql` no banco a partir de outro processo; devolve `ok` ou o código do erro. */
const otherProcess = (file, sql) => execFileSync(process.execPath, ['-e', `
  const db = new (require('better-sqlite3'))(process.argv[1], { timeout: 0 });
  try { db.exec(process.argv[2]); process.stdout.write('ok'); }
  catch (error) { process.stdout.write(error.code); }
  db.close();
`, file, sql], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });

test('WAL aberto no processo: a leitura não solta a trava e os sidecars permanecem', () => {
  const { dir, file, writer } = walDatabase('travas-wal');
  try {
    const before = fs.readdirSync(dir);
    openReadOnlySqlite(file).close();
    // O modo exclusivo só entra se ninguém segurar a trava compartilhada do arquivo principal.
    assert.equal(otherProcess(file, 'PRAGMA locking_mode = EXCLUSIVE; SELECT x FROM t'), 'SQLITE_BUSY');
    assert.deepEqual(fs.readdirSync(dir), before);
  } finally { writer.close(); }
});

test('rollback com transação no processo: a leitura mantém a trava de escrita', () => {
  const dir = path.join(root, 'travas-rollback');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'a.sqlite');
  const writer = new Database(file);
  try {
    writer.exec('CREATE TABLE t(x); INSERT INTO t VALUES (1); BEGIN IMMEDIATE');
    const db = openReadOnlySqlite(file);
    try { assert.deepEqual(rows(db), [1]); } finally { db.close(); }
    assert.equal(otherProcess(file, 'BEGIN IMMEDIATE'), 'SQLITE_BUSY');
  } finally { writer.close(); }
});

test('arquivo ausente lança e não é criado', () => {
  const file = path.join(root, 'ausente.sqlite');
  assert.throws(() => openReadOnlySqlite(file), { code: 'ENOENT' });
  assert.equal(fs.existsSync(file), false);
});

test('banco local: a cópia em memória não envelhece depois de uma gravação', () => {
  const { getDb, closeDb, getReadOnlyDb } = require('../lib/db.js');
  const insert = name => getDb().prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em)
    VALUES (?, 1, '{}', '2026-06-12T00:00:00Z')`).run(name);
  const names = () => getReadOnlyDb().prepare('SELECT nome FROM documentos ORDER BY nome').pluck().all();
  insert('primeiro');
  closeDb();
  assert.deepEqual(names(), ['primeiro']);
  insert('segundo');
  assert.deepEqual(names(), ['primeiro', 'segundo'], 'com o escritor aberto');
  closeDb();
  assert.deepEqual(names(), ['primeiro', 'segundo'], 'depois de fechado');
  closeDb();
});

/** Banco em WAL fechado, com linhas que ocupam várias páginas e mudam juntas. */
function multiPageDatabase(name) {
  const { dir, file, writer } = walDatabase(name);
  writer.exec(`CREATE TABLE m(v TEXT);
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
    INSERT INTO m SELECT printf('%.*c', 500, 'a') FROM n`);
  writer.close();
  return { dir, file };
}

/**
 * Faz as primeiras `times` cópias de `file` saírem metade de antes e metade de depois de outro
 * processo abrir, atualizar e fechar o banco. Devolve o contador de cópias.
 */
function writeDuringCopy(t, file, times) {
  const read = fs.readFileSync;
  const copies = { count: 0 };
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    if (target !== file) return read(target, ...args);
    copies.count += 1;
    if (copies.count > times) return read(target, ...args);
    const old = read(file);
    const letter = 'bcdef'[copies.count - 1];
    assert.equal(otherProcess(file, `UPDATE m SET v = printf('%.*c', 500, '${letter}')`), 'ok');
    const middle = old.length / 2;
    return Buffer.concat([old.subarray(0, middle), read(file).subarray(middle)]);
  });
  return copies;
}

const letters = db => db.prepare('SELECT DISTINCT substr(v, 1, 1) FROM m').pluck().all();

test('escrita durante a cópia: a imagem misturada é descartada e a cópia se repete', t => {
  const { dir, file } = multiPageDatabase('concorrente');
  const copies = writeDuringCopy(t, file, 1);
  const db = openReadOnlySqlite(file);
  try {
    assert.deepEqual(letters(db), ['b']);
    assert.equal(copies.count, 2);
    assert.deepEqual(fs.readdirSync(dir), ['a.sqlite']);
  } finally { db.close(); }
});

test('escrita durante todas as cópias: indisponível depois de três tentativas', t => {
  const { dir, file } = multiPageDatabase('sempre-concorrente');
  const copies = writeDuringCopy(t, file, Infinity);
  assert.throws(() => openReadOnlySqlite(file), { code: 'READONLY_UNAVAILABLE' });
  assert.equal(copies.count, 3);
  assert.deepEqual(fs.readdirSync(dir), ['a.sqlite']);
});

test('cópia com contador de mudança diferente do arquivo não é aceita', t => {
  const { file, writer } = walDatabase('contador');
  writer.close();
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    const image = read(target, ...args);
    // Metadados iguais (relógio grosso do sistema de arquivos): só o cabeçalho denuncia.
    if (target === file) image.writeUInt32BE(image.readUInt32BE(24) + 1, 24);
    return image;
  });
  assert.throws(() => openReadOnlySqlite(file), { code: 'READONLY_UNAVAILABLE' });
});
