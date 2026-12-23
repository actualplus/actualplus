'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { createTokenStore } = require('../integrations/mercado-livre-store');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = crypto.randomBytes(32).toString('base64');
  return { dir, key, store: createTokenStore(dir, key) };
}

test('tokens persistem cifrados no banco único e podem ser removidos', t => {
  const { dir, key, store } = fixture(t);
  assert.equal(store.read(), null);
  const tokens = { accessToken: 'access-sensitive', refreshToken: 'refresh-sensitive', expiresAt: 42 };
  store.write(tokens);
  assert.deepEqual(createTokenStore(dir, key).read(), tokens);
  const file = path.join(dir, 'actualplus.sqlite');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('access-sensitive') && !raw.includes('refresh-sensitive'));
  store.clear();
  store.clear();
  assert.equal(store.read(), null);
});

test('chave incorreta ou payload adulterado falham sem revelar tokens', t => {
  const { dir, store } = fixture(t);
  store.write({ accessToken: 'sensitive', refreshToken: 'secret', expiresAt: 42 });
  assert.throws(() => createTokenStore(dir, crypto.randomBytes(32).toString('base64')).read(),
    { message: 'MELI_STORAGE_ERROR' });
  const db = new Database(path.join(dir, 'actualplus.sqlite'));
  db.prepare("UPDATE meli_secrets SET payload = '{broken' WHERE kind = 'tokens'").run();
  db.close();
  assert.throws(() => store.read(), { message: 'MELI_STORAGE_ERROR' });
});

test('banco corrompido vira erro de armazenamento, sem texto puro', t => {
  const { dir, store } = fixture(t);
  store.write({ accessToken: 'token' });
  fs.writeFileSync(path.join(dir, 'actualplus.sqlite'), '{broken');
  assert.throws(() => store.read(), { message: 'MELI_STORAGE_ERROR' });
});

test('chave deve ser base64 canônica de exatamente 32 bytes', t => {
  const { dir } = fixture(t);
  for (const key of ['', 'abc', crypto.randomBytes(16).toString('base64'), ' '.repeat(44)]) {
    assert.throws(() => createTokenStore(dir, key), { message: 'MELI_CONFIG_INVALID' });
  }
});

test('registros de configuração e tokens são separados e ligados ao seu tipo pela cifra', t => {
  const { dir, key, store } = fixture(t);
  const settings = createTokenStore(dir, key, 'settings');
  store.write({ accessToken: 'token' });
  settings.write({ clientSecret: 'app-secret' });
  store.clear();
  assert.deepEqual(settings.read(), { clientSecret: 'app-secret' });
  const db = new Database(path.join(dir, 'actualplus.sqlite'));
  db.prepare("INSERT INTO meli_secrets(kind,payload) SELECT 'tokens',payload FROM meli_secrets WHERE kind='settings'").run();
  db.close();
  assert.throws(() => store.read(), { message: 'MELI_STORAGE_ERROR' });
});
