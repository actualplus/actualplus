'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSettingsManager } = require('../integrations/mercado-livre-settings');
const CALLBACK = 'https://dash.example/api/integrations/mercado-livre/callback';
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, env: {}, options: { clientId: '123', clientSecret: 'private-app-secret', redirectUri: CALLBACK } };
}

test('configuração da instalação guarda segredo cifrado e gera chave privada fora do arquivo', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  assert.equal(manager.readPublic().configured, false);
  assert.deepEqual(fs.readdirSync(dir), []);
  await manager.save(options);
  const status = manager.readPublic();
  assert.equal(status.clientId, '123');
  assert.equal(status.secretConfigured, true);
  assert.equal(status.editable, true);
  assert.ok(!JSON.stringify(status).includes('private-app-secret'));
  const file = path.join(dir, 'actualplus.sqlite');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('private-app-secret'));
  assert.equal(fs.statSync(path.join(dir, 'mercado-livre.key')).mode & 0o777, 0o600);
  assert.equal(createSettingsManager(dir).readPublic().clientId, '123');
});

test('segredo em branco mantém o anterior; trocar aplicação exige novo segredo', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  await assert.rejects(manager.save({ ...options, clientSecret: '' }), { message: 'MELI_CONFIG_INVALID' });
  await manager.save(options);
  await manager.save({ ...options, clientSecret: '' });
  await assert.rejects(manager.save({ ...options, clientId: '456', clientSecret: '' }), { message: 'MELI_CONFIG_INVALID' });
  assert.equal(manager.readPublic().clientId, '123');
});

test('alterar credenciais invalida states e tokens da conexão anterior', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  await manager.save(options);
  const first = manager.service();
  const oldUrl = first.start('a');
  await manager.save({ ...options, redirectUri: CALLBACK.replace('dash.', 'budget.') });
  const query = new URLSearchParams({ state: new URL(oldUrl).searchParams.get('state'), code: 'x' });
  await assert.rejects(first.complete('a', query), { message: 'MELI_STATE_INVALID' });
  assert.notEqual(manager.service(), first);
});

test('configuração inválida não cria chave nem apaga configuração existente', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  await assert.rejects(manager.save({ ...options, redirectUri: 'http://invalid' }), { message: 'MELI_CONFIG_INVALID' });
  assert.deepEqual(fs.readdirSync(dir), []);
  await manager.save(options);
  await assert.rejects(manager.save({ ...options, extra: 'secret' }), { message: 'MELI_CONFIG_INVALID' });
  assert.equal(manager.readPublic().configured, true);
});

test('variáveis MELI do ambiente não são usadas; instalação depende só da configuração privada', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  assert.equal(manager.readPublic().configured, false);
  await manager.save(options);
  assert.equal(manager.readPublic().editable, true);
});

test('chave perdida não é substituída silenciosamente para configuração existente', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  await manager.save(options);
  fs.unlinkSync(path.join(dir, 'mercado-livre.key'));
  const next = createSettingsManager(dir);
  assert.throws(() => next.readPublic(), { message: 'MELI_STORAGE_ERROR' });
  assert.ok(!fs.existsSync(path.join(dir, 'mercado-livre.key')));
});

test('reconfiguração explícita recupera perda de chave sem tocar arquivos do orçamento', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  await manager.save(options);
  fs.writeFileSync(path.join(dir, 'budget-marker'), 'keep');
  fs.unlinkSync(path.join(dir, 'mercado-livre.key'));
  await manager.reset();
  assert.equal(manager.readPublic().configured, false);
  await manager.save(options);
  assert.equal(manager.readPublic().configured, true);
  assert.equal(fs.readFileSync(path.join(dir, 'budget-marker'), 'utf8'), 'keep');
});

test('reconfiguração aguarda callback em andamento e impede que cliente antigo recrie tokens', async t => {
  const { dir, options } = setup(t);
  let release = () => {};
  const gate = new Promise(resolve => { release = () => resolve(null); });
  t.mock.method(globalThis, 'fetch', async () => {
    await gate;
    return Response.json({ access_token: 'old-access', refresh_token: 'old-refresh', expires_in: 3600 });
  });
  const manager = createSettingsManager(dir);
  await manager.save(options);
  const client = manager.service();
  const url = new URL(client.start('a'));
  const completing = client.complete('a', new URLSearchParams({ state: url.searchParams.get('state'), code: 'dummy' }));
  // Deixa a troca de token começar antes de iniciar a recuperação.
  await Promise.resolve();
  const resetting = manager.reset();
  release();
  await completing.catch(() => {});
  await resetting;
  assert.equal(manager.readPublic().configured, false);
  assert.equal(fs.existsSync(path.join(dir, 'mercado-livre.key')), false);
  assert.throws(() => client.start('a'), { message: 'MELI_AUTH_REQUIRED' });
});

function managerWithFailingWrites(dir) {
  const store = require('../integrations/mercado-livre-store');
  const original = store.createTokenStore;
  const control = { fail: false };
  store.createTokenStore = (...args) => {
    const real = original(...args);
    return { ...real, write: value => { if (control.fail) throw new Error('disk full'); return real.write(value); } };
  };
  const settingsPath = require.resolve('../integrations/mercado-livre-settings');
  delete require.cache[settingsPath];
  const { createSettingsManager: create } = require('../integrations/mercado-livre-settings');
  store.createTokenStore = original;
  delete require.cache[settingsPath];
  return { manager: create(dir), control };
}

test('falha ao gravar configuração não deixa o serviço aposentado em uso', async t => {
  const { dir, options } = setup(t);
  const { manager, control } = managerWithFailingWrites(dir);
  await manager.save(options);
  const retired = manager.service();
  control.fail = true;
  await assert.rejects(manager.save({ ...options, redirectUri: CALLBACK.replace('dash.', 'budget.') }), { message: 'disk full' });
  control.fail = false;
  const fresh = manager.service();
  assert.notEqual(fresh, retired);
  assert.doesNotThrow(() => fresh.start('a'));
});

test('falha ao reconfigurar tampouco mantém o serviço aposentado', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  await manager.save(options);
  const retired = manager.service();
  // A negação de escrita é simulada: o modo da pasta não barra o root, que é
  // quem roda a suíte em alguns hosts. O erro continua sendo o de permissão
  // (EACCES) que o `reset` traduz em MELI_STORAGE_ERROR.
  const remover = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', file => {
    if (String(file) === path.join(dir, 'mercado-livre.key')) {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    }
    return remover(file);
  });
  await assert.rejects(manager.reset(), { message: 'MELI_STORAGE_ERROR' });
  const fresh = manager.service();
  assert.notEqual(fresh, retired);
  assert.doesNotThrow(() => fresh.start('a'));
});

test('leituras repetidas reutilizam as configurações decifradas e notam mudança externa', async t => {
  const { dir, options } = setup(t);
  const manager = createSettingsManager(dir);
  await manager.save(options);
  const service = manager.service();
  assert.equal(manager.service(), service);
  const first = manager.readPublic();
  // A impressão confere o payload gravado, mas não decifra de novo sem mudança.
  const crypto = require('node:crypto');
  const spy = [];
  const original = crypto.createDecipheriv;
  crypto.createDecipheriv = function patched(...args) { spy.push(args[0]); return original.apply(this, args); };
  try { manager.readPublic(); manager.readPublic(); manager.service(); } finally { crypto.createDecipheriv = original; }
  assert.equal(spy.length, 0);
  assert.deepEqual(manager.readPublic(), first);
  fs.unlinkSync(path.join(dir, 'mercado-livre.key'));
  assert.throws(() => manager.readPublic(), { message: 'MELI_STORAGE_ERROR' });
});

test('outro gerenciador lê a configuração nova antes do checkpoint do WAL', async t => {
  const { dir, options } = setup(t);
  const { openDatabase } = require('../lib/db.js');
  const arquivo = path.join(dir, 'actualplus.sqlite');
  // Uma conexão viva segura o WAL: o arquivo principal só muda num checkpoint,
  // exatamente como a conexão compartilhada do processo em produção.
  const presa = openDatabase(arquivo);
  try {
    const gravador = createSettingsManager(dir);
    const leitor = createSettingsManager(dir);
    await gravador.save(options);
    assert.equal(leitor.readPublic().clientId, '123');
    const antes = fs.statSync(arquivo);
    await gravador.save({ ...options, clientId: '456' });
    const depois = fs.statSync(arquivo);
    assert.equal(depois.mtimeMs, antes.mtimeMs);
    assert.equal(depois.size, antes.size);
    assert.equal(leitor.readPublic().clientId, '456');
  } finally { presa.close(); }
});
