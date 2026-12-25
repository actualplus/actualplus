'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const Database = require('better-sqlite3');
const { snapshotCacheDir } = require('../lib/backup.js');
const { openDatabase } = require('../lib/db.js');
const { createDocumentStore } = require('../lib/document-store.js');

function cacheDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'));
  fs.writeFileSync(path.join(dir, 'parameters.json'), '{"a":1}');
  // Legados não entram mais no snapshot; continuam no lugar.
  fs.writeFileSync(path.join(dir, 'bills.json'), '{"a":1}');
  fs.writeFileSync(path.join(dir, 'import-rule-learning.sqlite'), 'x');
  return dir;
}

test('snapshot copia o banco único e a configuração, nasce 0600', async () => {
  const dir = cacheDir();
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  const store = createDocumentStore({ nome: 'x', versao: 1, padrao: () => ({}), db });
  store.gravar({ a: 1 });
  db.close();

  const snap = await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' });
  assert.ok(snap);
  assert.deepEqual(snap.files.sort(), ['actualplus.sqlite', 'parameters.json']);
  const out = path.join(dir, 'backups', '2026-09-22');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'parameters.json'), 'utf8')), { a: 1 });
  assert.equal(fs.existsSync(path.join(out, 'bills.json')), false);
  assert.equal(fs.existsSync(path.join(out, 'import-rule-learning.sqlite')), false);
  assert.equal(fs.statSync(path.join(out, 'parameters.json')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, 'backups')).mode & 0o700, 0o700);
});

test('a cópia é restaurável: abre e lê o documento gravado', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-restaura-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  const store = createDocumentStore({ nome: 'contratos', versao: 1, padrao: () => ({}), db });
  store.gravar({ schemaVersion: 1, contas: { a: { contrato: 42 } } });
  db.close();

  await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' });
  const restaurado = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-restaurado-'));
  fs.copyFileSync(path.join(dir, 'backups', '2026-09-22', 'actualplus.sqlite'),
    path.join(restaurado, 'actualplus.sqlite'));
  const copia = openDatabase(path.join(restaurado, 'actualplus.sqlite'));
  try {
    const lido = createDocumentStore({ nome: 'contratos', versao: 1, padrao: () => ({}), db: copia }).ler();
    assert.deepEqual(lido, { schemaVersion: 1, contas: { a: { contrato: 42 } } });
    assert.equal(copia.pragma('integrity_check', { simple: true }), 'ok');
  } finally { copia.close(); }
});

test('um snapshot por dia: o segundo do mesmo dia não reescreve', async () => {
  const dir = cacheDir();
  await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' });
  fs.writeFileSync(path.join(dir, 'parameters.json'), '{"a":2}');
  assert.equal(await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' }), null);
  const copia = fs.readFileSync(path.join(dir, 'backups', '2026-09-22', 'parameters.json'), 'utf8');
  assert.deepEqual(JSON.parse(copia), { a: 1 });
});

test('guarda só os últimos N dias', async () => {
  const dir = cacheDir();
  for (const dia of ['2026-09-18', '2026-09-19', '2026-09-20', '2026-09-21', '2026-09-22']) {
    await snapshotCacheDir({ cacheDir: dir, today: dia, keep: 3 });
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')).sort(), ['2026-09-20', '2026-09-21', '2026-09-22']);
});

test('o banco entra no snapshot, inclusive o que ainda está só no WAL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-db-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  db.prepare("INSERT INTO documentos VALUES ('x', 1, '{\"a\":1}', 'agora')").run();
  const snap = await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' });
  assert.deepEqual(snap?.files, ['actualplus.sqlite']);
  const file = path.join(dir, 'backups', '2026-09-22', 'actualplus.sqlite');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const copia = new Database(file, { readonly: true });
  assert.equal(copia.prepare('SELECT conteudo FROM documentos').get().conteudo, '{"a":1}');
  assert.equal(copia.pragma('integrity_check', { simple: true }), 'ok');
  copia.close();
  db.close();
});

test('documento legado nunca lido entra no snapshot pela importação antes da cópia', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-legado-'));
  const documento = {
    schemaVersion: 1,
    anos: { 2024: { outrasRendas: 1000, irrfOutrasRendas: 0, despesasMedicas: 200, educacao: [300], dependentes: 1 } },
  };
  fs.writeFileSync(path.join(dir, 'irpf-manual.json'), JSON.stringify(documento));
  const arquivo = path.join(dir, 'actualplus.sqlite');
  // Instalação já migrada, mas nenhum store leu o JSON legado ainda.
  openDatabase(arquivo).close();
  const antes = new Database(arquivo, { readonly: true });
  assert.equal(antes.prepare("SELECT count(*) AS n FROM documentos WHERE nome = 'irpf-manual'").get().n, 0);
  antes.close();

  const snap = await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' });
  assert.deepEqual(snap?.files, ['actualplus.sqlite']);

  const restaurado = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-legado-restaurado-'));
  fs.copyFileSync(path.join(snap.dir, 'actualplus.sqlite'), path.join(restaurado, 'actualplus.sqlite'));
  const copia = openDatabase(path.join(restaurado, 'actualplus.sqlite'));
  try {
    const { createIrpfManualStore } = require('../actual/irpf-manual.js');
    const store = createIrpfManualStore({ db: copia, filePath: path.join(restaurado, 'irpf-manual.json') });
    assert.deepEqual(store.read(), documento);
  } finally { copia.close(); }
});

test('a cópia não leva segredos de integração', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-segredos-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  db.prepare("INSERT INTO meli_secrets(kind, payload) VALUES ('settings', 'cifrado')").run();
  db.prepare("INSERT INTO amazon_secrets(kind, payload) VALUES ('session', 'cifrado')").run();
  db.close();
  const snap = await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' });
  assert.deepEqual(snap?.files, ['actualplus.sqlite']);
  const copia = new Database(path.join(snap.dir, 'actualplus.sqlite'), { readonly: true });
  assert.equal(copia.prepare('SELECT count(*) AS n FROM meli_secrets').get().n, 0);
  assert.equal(copia.prepare('SELECT count(*) AS n FROM amazon_secrets').get().n, 0);
  copia.close();
});

test('cache vazio não cria banco à toa', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-sem-banco-'));
  const snap = await snapshotCacheDir({ cacheDir: dir, today: '2026-09-22' });
  assert.deepEqual(snap?.files, []);
  assert.equal(fs.existsSync(path.join(dir, 'actualplus.sqlite')), false);
});

test('a lista do snapshot é só o banco único e o parameters.json', () => {
  const { JSON_FILES, SQLITE_FILES } = require('../lib/backup.js');
  assert.deepEqual(JSON_FILES, ['parameters.json']);
  assert.deepEqual(SQLITE_FILES, ['actualplus.sqlite']);
});
