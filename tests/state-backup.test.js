'use strict';
// Importação do estado legado (state.json e o espelho .bak de versões antigas)
// e backups do orçamento.
// Isola os arquivos num TMP para não poluir o estado real.

const fs   = require('fs');
const os   = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-state-backup-'));
process.env.ACTUALPLUS_CACHE_DIR = TMP;
process.on('exit', () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best-effort */ }
});

require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');

const { loadState, saveState, RUN_STATE_FILE } = require('../lib/state.js');
const { forget } = require('./_documentos');
const Database = require('better-sqlite3');
const {
  createVerifiedBudgetBackup,
  captureDatabaseFingerprint,
  assertBudgetIntegrity,
  captureProtectedState,
  createManifestWriter,
} = require('../actual/import-rules/backup.js');

const BAK_FILE = RUN_STATE_FILE + '.bak';

function cleanup() {
  for (const f of [RUN_STATE_FILE, BAK_FILE]) fs.rmSync(f, { force: true });
  forget('state');
}

// ─── loadState: fallback para .bak ───────────────────────────────────────────

test('loadState: usa .bak quando state.json tem JSON inválido', () => {
  cleanup();
  // Escreve um .bak válido com lastMonthlyEmail
  fs.writeFileSync(BAK_FILE, JSON.stringify({ lastMonthlyEmail: '2026-06-01', x: 42 }));
  // state.json corrompido
  fs.writeFileSync(RUN_STATE_FILE, '{{CORRUPTED JSON}}');

  const state = loadState();
  assert.equal(state.lastMonthlyEmail, '2026-06-01', 'deve recuperar lastMonthlyEmail do .bak');
  assert.equal(state.x, 42);
});

test('loadState: usa .bak quando state.json não existe', () => {
  cleanup();
  fs.writeFileSync(BAK_FILE, JSON.stringify({ lastMonthlyEmail: '2026-06-01' }));
  // state.json ausente

  const state = loadState();
  assert.equal(state.lastMonthlyEmail, '2026-06-01');
});

test('loadState: retorna {} quando state.json E .bak estão ausentes', () => {
  cleanup();
  const state = loadState();
  assert.deepEqual(state, {});
});

test('loadState: retorna {} quando state.json E .bak estão corrompidos', () => {
  cleanup();
  fs.writeFileSync(RUN_STATE_FILE, 'CORRUPTED');
  fs.writeFileSync(BAK_FILE, 'ALSO CORRUPTED');
  const state = loadState();
  assert.deepEqual(state, {});
});

test('loadState: prefere state.json válido mesmo que .bak exista', () => {
  cleanup();
  fs.writeFileSync(RUN_STATE_FILE, JSON.stringify({ source: 'primary' }));
  fs.writeFileSync(BAK_FILE, JSON.stringify({ source: 'backup' }));
  const state = loadState();
  assert.equal(state.source, 'primary');
});

// ─── depois da importação ────────────────────────────────────────────────────

test('importado o estado, nem o legado nem o .bak voltam a ser lidos ou gravados', () => {
  cleanup();
  fs.writeFileSync(RUN_STATE_FILE, '{{CORRUPTED}}');
  fs.writeFileSync(BAK_FILE, JSON.stringify({ lastMonthlyEmail: '2026-06-01' }));
  saveState({ lastRestarts: [1] });
  fs.writeFileSync(RUN_STATE_FILE, JSON.stringify({ lastMonthlyEmail: 'velho' }));

  assert.deepEqual(loadState(), { lastMonthlyEmail: '2026-06-01', lastRestarts: [1] });
  assert.deepEqual(JSON.parse(fs.readFileSync(BAK_FILE, 'utf8')), { lastMonthlyEmail: '2026-06-01' });
});

test('backup verificado comprova tamanho, SHA-256 e integrity_check', t => {
  // Fails if the physical safety copy is accepted without byte and SQLite verification.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-budget-backup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixtureDb = path.join(dir, 'db.sqlite');
  const db = new Database(fixtureDb);
  db.exec('CREATE TABLE transactions(id TEXT PRIMARY KEY, amount INTEGER); INSERT INTO transactions VALUES (\'t1\', 100);');
  db.close();

  const result = createVerifiedBudgetBackup(fixtureDb, 'pre-import-rules');
  assert.equal(result.size, fs.statSync(fixtureDb).size);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.integrity, 'ok');
  assert.ok(fs.existsSync(result.path));
});

test('fingerprint integral cobre schema e linhas fora do estado protegido', t => {
  // Fails if reopen verification can miss a change outside transactions/*budget*.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-full-fingerprint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sourcePath = path.join(dir, 'source.sqlite');
  const copyPath = path.join(dir, 'copy.sqlite');
  const source = new Database(sourcePath);
  source.exec("CREATE TABLE rules(id TEXT PRIMARY KEY, payload TEXT); INSERT INTO rules VALUES ('r1', 'one');");
  source.close();
  fs.copyFileSync(sourcePath, copyPath);
  assert.equal(captureDatabaseFingerprint(sourcePath).sha256, captureDatabaseFingerprint(copyPath).sha256);

  const copy = new Database(copyPath);
  copy.exec("ALTER TABLE rules ADD COLUMN options TEXT; UPDATE rules SET options = 'changed' WHERE id = 'r1';");
  copy.close();
  assert.notEqual(captureDatabaseFingerprint(sourcePath).sha256, captureDatabaseFingerprint(copyPath).sha256);
});

test('fingerprint integral ignora somente o token volátil kvcache_key', t => {
  // Fails while Actual's random cache-clean token looks like an external active-database mutation.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-cache-key-fingerprint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sourcePath = path.join(dir, 'source.sqlite');
  const copyPath = path.join(dir, 'copy.sqlite');
  const source = new Database(sourcePath);
  source.exec(`
    CREATE TABLE rules(id TEXT PRIMARY KEY, payload TEXT);
    INSERT INTO rules VALUES ('r1', 'same');
    CREATE TABLE kvcache_key(id INTEGER PRIMARY KEY, key REAL);
    INSERT INTO kvcache_key VALUES (1, 123.45);
  `);
  source.close();
  fs.copyFileSync(sourcePath, copyPath);

  const copy = new Database(copyPath);
  copy.exec('UPDATE kvcache_key SET key = 987.65 WHERE id = 1;');
  copy.close();
  assert.equal(captureDatabaseFingerprint(sourcePath).sha256, captureDatabaseFingerprint(copyPath).sha256);

  const structurallyChangedCacheKey = new Database(copyPath);
  structurallyChangedCacheKey.exec('UPDATE kvcache_key SET id = 2 WHERE id = 1;');
  structurallyChangedCacheKey.close();
  assert.notEqual(captureDatabaseFingerprint(sourcePath).sha256, captureDatabaseFingerprint(copyPath).sha256);

  const materiallyChangedCopy = new Database(copyPath);
  materiallyChangedCopy.exec("UPDATE rules SET payload = 'changed' WHERE id = 'r1';");
  materiallyChangedCopy.close();
  assert.notEqual(captureDatabaseFingerprint(sourcePath).sha256, captureDatabaseFingerprint(copyPath).sha256);
});

test('integrity_check readonly rejeita base ativa inválida', t => {
  // Fails if a corrupted active database can be finalized after SDK sync.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-active-integrity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const validPath = path.join(dir, 'valid.sqlite');
  const valid = new Database(validPath);
  valid.exec('CREATE TABLE rules(id TEXT PRIMARY KEY);');
  valid.close();
  assert.equal(assertBudgetIntegrity(validPath), 'ok');

  const invalidPath = path.join(dir, 'invalid.sqlite');
  fs.writeFileSync(invalidPath, 'not sqlite');
  assert.throws(() => assertBudgetIntegrity(invalidPath), /integrity|database|sqlite/i);
});

test('estado protegido detecta mudança de linha e remoção de tabela budget', t => {
  // Fails if post-check hashing omits a transaction column or the protected table inventory.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-protected-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE transactions(id TEXT PRIMARY KEY, amount INTEGER, notes TEXT);
    CREATE TABLE zero_budgets(month TEXT PRIMARY KEY, amount INTEGER);
    INSERT INTO transactions VALUES ('t1', 100, 'original');
    INSERT INTO zero_budgets VALUES ('2026-08', 50);
  `);
  db.close();

  const before = captureProtectedState(dbPath);
  const changedDb = new Database(dbPath);
  changedDb.prepare('UPDATE transactions SET notes = ? WHERE id = ?').run('changed', 't1');
  changedDb.exec('DROP TABLE zero_budgets');
  changedDb.close();
  const after = captureProtectedState(dbPath);

  assert.notEqual(after.sha256, before.sha256);
  assert.deepEqual(before.tableNames, ['transactions', 'zero_budgets']);
  assert.deepEqual(after.tableNames, ['transactions']);
});

test('manifesto persiste atomicamente com permissão 0600', async t => {
  // Fails if sensitive rollback state is left world-readable or partially replaced.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-manifest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const backupPath = path.join(dir, 'db.sqlite.bak');
  fs.writeFileSync(backupPath, 'backup');
  const writer = createManifestWriter(backupPath);

  await writer.write({ state: 'started', operations: [] });
  await writer.write({ state: 'completed', operations: [{ type: 'createRule', id: 'r1' }] });

  assert.equal(fs.statSync(writer.path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(writer.path, 'utf8')), {
    state: 'completed', operations: [{ type: 'createRule', id: 'r1' }],
  });
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.includes('.tmp-')), []);
});
