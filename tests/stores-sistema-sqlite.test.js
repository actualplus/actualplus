'use strict';
require('./_setup');

// Stores de sistema no banco único: cada um importa o JSON legado uma vez e
// passa a gravar em `documentos`, sem tocar mais no arquivo.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const { getDb, openDatabase } = require('../lib/db.js');
const { snapshotCacheDir, JSON_FILES } = require('../lib/backup.js');

const legacyPath = name => path.join(config.CACHE_DIR, `${name}.json`);

/** Grava o JSON legado e devolve o texto, para conferir que ficou intocado. */
function writeLegacy(name, doc, file = legacyPath(name)) {
  const text = JSON.stringify(doc);
  fs.writeFileSync(file, text);
  return text;
}

function stored(name, db = getDb()) {
  const row = db.prepare('SELECT conteudo FROM documentos WHERE nome = ?').get(name);
  return row ? JSON.parse(row.conteudo) : undefined;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-sistema-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tempDb(t, dir = tempDir(t)) {
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  t.after(() => db.close());
  return db;
}

test('state: importa o JSON legado, grava no banco e não escreve .bak', () => {
  const text = writeLegacy('state', { date: '2026-09-01', netWorthHistory: {} });
  const { loadState, saveState } = require('../lib/state.js');
  assert.equal(loadState().date, '2026-09-01');
  saveState({ lastDailyEmail: 'x' });
  assert.deepEqual(stored('state'), { date: '2026-09-01', netWorthHistory: {}, lastDailyEmail: 'x' });
  assert.equal(fs.readFileSync(legacyPath('state'), 'utf8'), text);
  assert.equal(fs.existsSync(legacyPath('state') + '.bak'), false);
});

test('state: o backup datado dos scripts sai do banco, não do JSON legado', () => {
  const { backupStateFile } = require('../scripts/one-off-safety.js');
  const { loadState } = require('../lib/state.js');
  const file = backupStateFile('teste');
  assert.match(path.basename(file), /^state\.json\.teste\..+\.bak$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), loadState());
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('preferences: importa o legado normalizado e grava no banco', () => {
  const text = writeLegacy('preferences', { favoriteAccounts: ['abc123', 7], sarcasmo: 'outro' });
  const { loadPreferences, setSarcasm } = require('../lib/preferences.js');
  assert.deepEqual(loadPreferences(), {
    favoriteAccounts: ['abc123'], dismissedNextSteps: [], sarcasmo: 'desativado', avisarVersaoNova: true,
  });
  setSarcasm('tars');
  assert.equal(stored('preferences').sarcasmo, 'tars');
  assert.deepEqual(stored('preferences').favoriteAccounts, ['abc123']);
  assert.equal(fs.readFileSync(legacyPath('preferences'), 'utf8'), text);
});

test('installation: importa o legado do diretório e grava no banco dele', t => {
  const { resolveInstallation } = require('../lib/localization.js');
  const dir = tempDir(t);
  const file = path.join(dir, 'installation.json');
  const text = writeLegacy('installation', { version: 1, locale: 'pt-BR', firstAccess: true }, file);
  const loaded = { data: null, problem: /** @type {const} */ ('missing'), error: null };
  assert.deepEqual(resolveInstallation(loaded, dir, false), { locale: 'pt-BR', firstAccess: true });
  const configured = { data: { localization: { locale: 'en' } }, problem: null, error: null };
  assert.deepEqual(resolveInstallation(configured, dir, false), { locale: 'en', firstAccess: false });
  assert.deepEqual(stored('installation', tempDb(t, dir)), { version: 1, locale: 'en', firstAccess: false });
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('push-subscriptions: importa o legado e grava no banco', () => {
  const sub = endpoint => ({ endpoint, keys: { p256dh: 'a', auth: 'b' }, createdAt: 1 });
  const text = writeLegacy('push-subscriptions', [sub('https://um'), { keys: {} }]);
  const store = require('../integrations/webpush/store.js');
  assert.deepEqual(store.loadSubscriptions(), [sub('https://um')]);
  store.addSubscription(sub('https://dois'));
  assert.deepEqual(stored('push-subscriptions').map(s => s.endpoint), ['https://um', 'https://dois']);
  assert.equal(store.clearSubscriptions(), 2);
  assert.deepEqual(store.loadSubscriptions(), [], 'o legado não volta depois de apagar');
  assert.equal(fs.readFileSync(legacyPath('push-subscriptions'), 'utf8'), text);
});

test('llm-sugestoes: importa o legado e grava no banco somando ao que já havia', () => {
  const old = { fp: '-1|a', categoria: 'X', confianca: 'alta', at: '2026-09-01' };
  const text = writeLegacy('llm-sugestoes', { schemaVersion: 1, items: { t1: old } });
  const store = require('../integrations/llm/suggestion-store.js');
  assert.deepEqual(store.readSuggestions(), { t1: old });
  /** @type {Parameters<typeof store.saveSuggestions>[0]} */
  const items = {};
  store.saveSuggestions(items, [{ txn: { id: 't2', amount: -2 }, categoria: 'Y', confianca: 'baixa' }],
    new Date('2026-09-02T12:00:00Z'));
  assert.deepEqual(Object.keys(stored('llm-sugestoes').items).sort(), ['t1', 't2']);
  assert.deepEqual(Object.keys(items), ['t2']);
  assert.equal(fs.readFileSync(legacyPath('llm-sugestoes'), 'utf8'), text);
});

test('mcp-oauth: importa os clientes e grava no banco', t => {
  const { createMcpStore } = require('../daemon/mcp-store.js');
  const dir = tempDir(t);
  const db = tempDb(t, dir);
  const file = path.join(dir, 'mcp-oauth.json');
  const client = { id: 'c1', name: 'Um', redirectUris: [], kind: 'dcr', createdAt: Date.now(), authorizedAt: null };
  const text = writeLegacy('mcp-oauth', { clients: { c1: client }, grants: {} }, file);
  const store = createMcpStore({ file, db, epoch: () => 'e' });
  assert.equal(store.getClient('c1').name, 'Um');
  store.saveClient({ name: 'Dois', redirectUris: [], kind: 'dcr' });
  assert.equal(Object.keys(stored('mcp-oauth', db).clients).length, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('captura: importa o legado, grava no banco e não perde a escrita de outra instância', t => {
  const { createCapturaStore } = require('../actual/captura-store.js');
  const dir = tempDir(t);
  const db = tempDb(t, dir);
  const filePath = path.join(dir, 'captura.json');
  const legacy = { schemaVersion: 1, tokens: [], cartoes: [], pendentes: [], processadas: [], gravadas: [] };
  const text = writeLegacy('captura', legacy, filePath);
  const um = createCapturaStore({ filePath, db });
  const dois = createCapturaStore({ filePath, db });
  um.createToken('iphone');
  dois.registrarVinculo('tx1');
  assert.equal(stored('captura', db).tokens.length, 1);
  assert.equal(stored('captura', db).vinculadas.length, 1);
  assert.equal(fs.readFileSync(filePath, 'utf8'), text);
});

test('indicadores: importa o legado, grava no banco e a marca muda a cada gravação', t => {
  const { createIndicadoresStore, emptyDocument } = require('../actual/indicadores-store.js');
  const dir = tempDir(t);
  const db = tempDb(t, dir);
  const filePath = path.join(dir, 'indicadores.json');
  const legacy = { ...emptyDocument(), updatedAt: '2026-09-01T10:00:00.000Z' };
  const text = writeLegacy('indicadores', legacy, filePath);
  const store = createIndicadoresStore({ filePath, db });
  assert.deepEqual(store.read(), legacy);
  const before = store.stamp();
  store.write({ ...legacy, updatedAt: '2026-09-02T10:00:00.000Z' });
  assert.equal(stored('indicadores', db).updatedAt, '2026-09-02T10:00:00.000Z');
  assert.notEqual(store.stamp(), before);
  assert.equal(fs.readFileSync(filePath, 'utf8'), text);
});

test('feriados: importa o legado, grava no banco e outra instância vê a gravação', t => {
  const { createFeriadosStore } = require('../lib/feriados.js');
  const dir = tempDir(t);
  const db = tempDb(t, dir);
  const filePath = path.join(dir, 'feriados.json');
  const year = name => ({ fetchedAt: '2026-01-01T00:00:00.000Z', dates: [{ date: '2026-01-01', name }] });
  const text = writeLegacy('feriados', { schemaVersion: 2, years: { 2026: year('Ano novo') } }, filePath);
  const reader = createFeriadosStore({ filePath, db });
  assert.equal(reader.holidayName('2026-01-01'), 'Ano novo');
  createFeriadosStore({ filePath, db }).write({ schemaVersion: 2, years: { 2026: year('Confraternização') } });
  assert.equal(reader.holidayName('2026-01-01'), 'Confraternização');
  assert.equal(stored('feriados', db).years['2026'].dates[0].name, 'Confraternização');
  assert.equal(fs.readFileSync(filePath, 'utf8'), text);
});

test('backup: os JSON migrados saem da lista e os segredos saem da cópia do banco', async t => {
  for (const name of ['state', 'preferences', 'push-subscriptions', 'llm-sugestoes']) {
    assert.equal(JSON_FILES.includes(`${name}.json`), false, name);
  }
  const dir = tempDir(t);
  const db = tempDb(t, dir);
  const insert = db.prepare('INSERT INTO documentos VALUES (?, 1, ?, ?)');
  for (const name of ['pluggy-state', 'captura', 'mcp-oauth', 'state']) {
    insert.run(name, JSON.stringify({ marca: `segredo-${name}` }), '2026-09-01T00:00:00.000Z');
  }
  const snapshot = await snapshotCacheDir({ cacheDir: dir, today: '2026-09-02' });
  assert.deepEqual(fs.readdirSync(snapshot.dir), ['actualplus.sqlite'], 'sem -wal/-shm sobrando');
  const file = path.join(snapshot.dir, 'actualplus.sqlite');
  const bytes = fs.readFileSync(file);
  for (const name of ['pluggy-state', 'captura', 'mcp-oauth']) {
    assert.equal(bytes.includes(`segredo-${name}`), false, name);
  }
  assert.ok(bytes.includes('segredo-state'));
  const copy = openDatabase(file);
  t.after(() => copy.close());
  // A linha fica (nula): restaurar o backup não reimporta o legado.
  assert.equal(stored('captura', copy), null);
  assert.equal(stored('captura', db).marca, 'segredo-captura', 'o original não muda');
});

test('installation: banco de esquema mais novo não quebra o load da config', t => {
  const dir = tempDir(t);
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  db.prepare("INSERT INTO schema_migrations VALUES (999, 'futura', '2026-09-01')").run();
  db.close();
  // `lib/utils.js` carregado no meio do load ficaria em cache com a config vazia.
  const script = `const config = require('./config/config.js');
    const early = Object.keys(require.cache).some(file => file.endsWith('utils.js'));
    if (early || config.localization.firstAccess !== false) process.exit(1);`;
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8',
    env: { ...process.env, ACTUALPLUS_CACHE_DIR: dir },
  });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stderr, /versão 999/, 'o aviso do banco chega ao log');
});
