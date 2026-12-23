'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAmazonManager } = require('../integrations/amazon-settings');
const { createTokenStore } = require('../integrations/mercado-livre-store');
const fx = require('./_amazon-fixtures');

const COOKIE = 'session-id=SECRET-SESSION-ID; session-token=SECRET-TOKEN-VALUE; x-acbbr=SECRET-ACBBR-VALUE';
const okFetch = async () => new Response(fx.listPage([fx.IDS[0]]), { headers: { 'content-type': 'text/html' } });

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function everyFileContent(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push([path.join(entry.parentPath, entry.name), fs.readFileSync(path.join(entry.parentPath, entry.name))]);
  }
  return out;
}

test('cookie é gravado só cifrado, com chave própria e permissões restritas', async t => {
  const dir = tempDir(t);
  const manager = createAmazonManager(dir, { fetchImpl: okFetch });
  assert.deepEqual(manager.status(), { connected: false, state: 'none', userAgentSaved: false });
  await manager.connect(COOKIE);
  assert.equal(manager.status().state, 'active');
  const files = everyFileContent(dir);
  assert.ok(files.length >= 2);
  for (const [file, data] of files) {
    assert.ok(!data.includes('SECRET'), `texto puro em ${file}`);
    assert.ok(!data.includes('session-token'), `nome de cookie em ${file}`);
  }
  assert.equal(fs.statSync(path.join(dir, 'amazon.key')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, 'actualplus.sqlite')).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(path.join(dir, 'mercado-livre.key')));
  assert.ok(!fs.existsSync(path.join(dir, 'amazon', 'connection.sqlite')));
});

test('substituir a sessão troca o cookie guardado e sobrevive a nova instância', async t => {
  const dir = tempDir(t);
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push(init.headers.Cookie); return okFetch(); };
  await createAmazonManager(dir, { fetchImpl }).connect(COOKIE);
  const second = createAmazonManager(dir, { fetchImpl });
  await second.connect('other=VALUE2; x-acbbr=FAKE');
  await createAmazonManager(dir, { fetchImpl }).query().catch(() => {});
  assert.equal(seen.at(-1), 'other=VALUE2; x-acbbr=FAKE');
  assert.ok(everyFileContent(dir).every(([, data]) => !data.includes('VALUE2')));
});

test('desconectar apaga banco e chave; nova conexão gera outra chave', async t => {
  const dir = tempDir(t);
  const manager = createAmazonManager(dir, { fetchImpl: okFetch });
  await manager.connect(COOKIE);
  const firstKey = fs.readFileSync(path.join(dir, 'amazon.key'), 'utf8');
  assert.deepEqual(await manager.disconnect(), { connected: false, state: 'none', userAgentSaved: false });
  assert.ok(!fs.existsSync(path.join(dir, 'amazon.key')));
  assert.ok(!fs.existsSync(path.join(dir, 'amazon', 'connection.sqlite')));
  await manager.connect(COOKIE);
  assert.notEqual(fs.readFileSync(path.join(dir, 'amazon.key'), 'utf8'), firstKey);
});

test('chave perdida ou trocada: erro de armazenamento, sem texto puro; desconectar recupera', async t => {
  const dir = tempDir(t);
  const manager = createAmazonManager(dir, { fetchImpl: okFetch });
  await manager.connect(COOKIE);
  fs.writeFileSync(path.join(dir, 'amazon.key'), Buffer.alloc(32, 7).toString('base64'), { mode: 0o600 });
  assert.throws(() => manager.status(), (/** @type {any} */ error) => error.message === 'AMAZON_STORAGE_ERROR');
  fs.unlinkSync(path.join(dir, 'amazon.key'));
  await assert.rejects(manager.connect('a=b; x-acbbr=1'), (/** @type {any} */ error) => error.message === 'AMAZON_STORAGE_ERROR');
  assert.deepEqual(await manager.disconnect(), { connected: false, state: 'none', userAgentSaved: false });
  await manager.connect('a=b; x-acbbr=1');
  assert.equal(manager.status().state, 'active');
});

test('chave truncada ou em base64 inválido vira erro de armazenamento; desconectar recupera', async t => {
  for (const content of ['abc', '!!!not-base64!!!', '']) {
    const dir = tempDir(t);
    const manager = createAmazonManager(dir, { fetchImpl: okFetch });
    await manager.connect(COOKIE);
    fs.writeFileSync(path.join(dir, 'amazon.key'), content, { mode: 0o600 });
    const storage = (/** @type {any} */ error) => error.message === 'AMAZON_STORAGE_ERROR';
    assert.throws(() => manager.status(), storage);
    await assert.rejects(manager.connect(COOKIE), storage);
    assert.deepEqual(await manager.disconnect(), { connected: false, state: 'none', userAgentSaved: false });
    await manager.connect(COOKIE);
    assert.equal(manager.status().state, 'active');
  }
});

test('payload adulterado também é recuperado ao desconectar', async t => {
  const dir = tempDir(t);
  const manager = createAmazonManager(dir, { fetchImpl: okFetch });
  await manager.connect(COOKIE);
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dir, 'actualplus.sqlite'));
  db.prepare("UPDATE amazon_secrets SET payload = '{broken' WHERE kind = 'session'").run();
  db.close();
  assert.throws(() => manager.status(), (/** @type {any} */ error) => error.message === 'AMAZON_STORAGE_ERROR');
  await manager.disconnect();
  assert.equal(manager.status().state, 'none');
});

test('registro cifrado da Amazon não abre no contexto do Mercado Livre nem em outro tipo', async t => {
  const dir = tempDir(t);
  await createAmazonManager(dir, { fetchImpl: okFetch }).connect(COOKIE);
  const key = fs.readFileSync(path.join(dir, 'amazon.key'), 'utf8');
  const options = { namespace: 'mercado-livre', kinds: ['session'] };
  assert.equal(createTokenStore(dir, key, 'session', options).read(), null, 'outro prefixo não vê a sessão');
  assert.throws(() => createTokenStore(dir, key, 'session'), (/** @type {any} */ error) => error.message === 'MELI_CONFIG_INVALID');
});

test('instalações em diretórios diferentes não compartilham sessão', async t => {
  const a = createAmazonManager(tempDir(t), { fetchImpl: okFetch });
  const b = createAmazonManager(tempDir(t), { fetchImpl: okFetch });
  await a.connect(COOKIE);
  assert.equal(b.status().state, 'none');
});

test('sessão existente sem a chave não é substituída por uma chave nova', async t => {
  const dir = tempDir(t);
  await createAmazonManager(dir, { fetchImpl: okFetch }).connect(COOKIE);
  fs.unlinkSync(path.join(dir, 'amazon.key'));
  await assert.rejects(createAmazonManager(dir, { fetchImpl: okFetch }).connect(COOKIE),
    (/** @type {any} */ error) => error.message === 'AMAZON_STORAGE_ERROR');
});
