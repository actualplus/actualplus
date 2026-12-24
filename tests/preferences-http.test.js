'use strict';
require('./_setup');

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const { startTestServer, req, login } = require('./_http-helpers.js');
const { loadPreferences } = require('../lib/preferences.js');
const { forget } = require('./_documentos');

// _setup.js configura AB_ACCOUNTS='abc123:Test Account'.
const KNOWN_ID = 'abc123';

/** @type {{port: number, stop: () => Promise<void>}} */ let server;
/** @type {string} */ let cookie;

before(async () => {
  server = await startTestServer();
  cookie = await login(server.port);
});

after(async () => { await server.stop(); });

beforeEach(() => {
  forget('preferences');
});

/** @param {object} body */
const post = (body, headers = {}) => req(server.port, '/api/account-favorite', {
  method: 'POST',
  headers: { cookie, 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

test('rota exige sessão', async () => {
  const res = await req(server.port, '/api/account-favorite', {
    method: 'POST',
    headers: { cookie: '', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: KNOWN_ID, favorite: true }),
  });
  assert.equal(res.status, 401);
});

test('marcar devolve a lista nova e persiste', async () => {
  const res = await post({ id: KNOWN_ID, favorite: true });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, favorites: [KNOWN_ID] });
  assert.deepEqual(loadPreferences().favoriteAccounts, [KNOWN_ID]);
});

test('desmarcar devolve lista vazia', async () => {
  await post({ id: KNOWN_ID, favorite: true });
  const res = await post({ id: KNOWN_ID, favorite: false });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, favorites: [] });
});

test('id ausente ou não-string é 400', async () => {
  for (const body of [{}, { favorite: true }, { id: 42, favorite: true }, { id: '', favorite: true }]) {
    const res = await post(body);
    assert.equal(res.status, 400, `body ${JSON.stringify(body)} deveria ser 400`);
  }
});

test('favorite não-booleano é 400 — nada de coerção silenciosa', async () => {
  // 'true' string virando true faria a rota aceitar entrada torta e gravar
  // estado que o cliente não pediu.
  const res = await post({ id: KNOWN_ID, favorite: 'true' });
  assert.equal(res.status, 400);
});

test('conta fora de AB_ACCOUNTS é 400 e não entra no arquivo', async () => {
  const res = await post({ id: 'conta-que-nao-existe', favorite: true });
  assert.equal(res.status, 400);
  assert.deepEqual(loadPreferences().favoriteAccounts, []);
});

// POST /api/next-step-dismiss — mesmo molde de account-favorite, id de
// NEXT_STEP_IDS em vez de id de conta.
const KNOWN_STEP_ID = 'gasto-livre';

/** @param {object} body */
const postDismiss = (body, headers = {}) => req(server.port, '/api/next-step-dismiss', {
  method: 'POST',
  headers: { cookie, 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

test('next-step-dismiss exige sessão', async () => {
  const res = await req(server.port, '/api/next-step-dismiss', {
    method: 'POST',
    headers: { cookie: '', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: KNOWN_STEP_ID, dismissed: true }),
  });
  assert.equal(res.status, 401);
});

test('next-step-dismiss: dispensar devolve a lista nova e persiste', async () => {
  const res = await postDismiss({ id: KNOWN_STEP_ID, dismissed: true });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, dismissed: [KNOWN_STEP_ID] });
  assert.deepEqual(loadPreferences().dismissedNextSteps, [KNOWN_STEP_ID]);
});

test('next-step-dismiss: reativar desfaz (round-trip)', async () => {
  await postDismiss({ id: KNOWN_STEP_ID, dismissed: true });
  const res = await postDismiss({ id: KNOWN_STEP_ID, dismissed: false });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, dismissed: [] });
  assert.deepEqual(loadPreferences().dismissedNextSteps, []);
});

test('next-step-dismiss: id fora de NEXT_STEP_IDS é 400 e não entra no arquivo', async () => {
  const res = await postDismiss({ id: 'passo-que-nao-existe', dismissed: true });
  assert.equal(res.status, 400);
  assert.deepEqual(loadPreferences().dismissedNextSteps, []);
});

test('next-step-dismiss: corpo torto é 400', async () => {
  for (const body of [{}, { dismissed: true }, { id: 42, dismissed: true }, { id: '', dismissed: true }, { id: KNOWN_STEP_ID, dismissed: 'true' }]) {
    const res = await postDismiss(body);
    assert.equal(res.status, 400, `body ${JSON.stringify(body)} deveria ser 400`);
  }
});

// POST /api/sarcasm — preferência de apresentação, não config do schema.
const postSarcasm = body => req(server.port, '/api/sarcasm', {
  method: 'POST',
  headers: { cookie, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('sarcasm exige sessão', async () => {
  const res = await req(server.port, '/api/sarcasm', {
    method: 'POST',
    headers: { cookie: '', 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: 'tars' }),
  });
  assert.equal(res.status, 401);
});

test('sarcasm liga TARS e persiste', async () => {
  const res = await postSarcasm({ value: 'tars' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sarcasmo: 'tars' });
  assert.equal(loadPreferences().sarcasmo, 'tars');
});

test('sarcasm desliga e volta ao padrão', async () => {
  await postSarcasm({ value: 'tars' });
  const res = await postSarcasm({ value: 'desativado' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sarcasmo: 'desativado' });
  assert.equal(loadPreferences().sarcasmo, 'desativado');
});

test('sarcasm recusa valor fora do enum sem gravar', async () => {
  for (const body of [{}, { value: 'ligado' }, { value: 'TARS' }, { value: true }, { value: '' }]) {
    const res = await postSarcasm(body);
    assert.equal(res.status, 400, `body ${JSON.stringify(body)} deveria ser 400`);
    assert.equal(loadPreferences().sarcasmo, 'desativado');
  }
});

test('config expõe sarcasmo junto do que a página precisa', async () => {
  await postSarcasm({ value: 'tars' });
  const res = await req(server.port, '/api/config', { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).sarcasmo, 'tars');
});

test('diagnostics expõe o sarcasmo confirmado para o bootstrap reconciliar o shell', async () => {
  await postSarcasm({ value: 'tars' });
  const res = await req(server.port, '/api/diagnostics', { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).sarcasmo, 'tars');
});

test('conta on-budget aberta do orçamento, fora da configuração, pode ser favorita (mesma regra da estrela)', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fav-'));
  const file = path.join(tmp, 'db.sqlite');
  const db = new Database(file);
  db.exec('CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0)');
  const ins = db.prepare('INSERT INTO accounts (id, name, offbudget, tombstone, closed) VALUES (?,?,?,?,?)');
  ins.run('aberta-fora', 'Aberta', 0, 0, 0);
  ins.run('fechada', 'Fechada', 0, 0, 1);
  ins.run('off', 'Off-budget', 1, 0, 0);
  ins.run('apagada', 'Apagada', 0, 1, 0);
  db.close();
  const original = config.actualBudget.directDbPath;
  config.actualBudget.directDbPath = file;
  t.after(() => { config.actualBudget.directDbPath = original; fs.rmSync(tmp, { recursive: true }); });

  const ok = await post({ id: 'aberta-fora', favorite: true });
  assert.equal(ok.status, 200);
  assert.deepEqual(loadPreferences().favoriteAccounts, ['aberta-fora']);
  for (const id of ['fechada', 'off', 'apagada', 'inexistente']) {
    assert.equal((await post({ id, favorite: true })).status, 400, id);
  }
});

// POST /api/update-notice — interruptor do aviso de versão nova.
/** @param {object} body */
const postNotice = (body, cookieHeader = cookie) => req(server.port, '/api/update-notice', {
  method: 'POST',
  headers: { cookie: cookieHeader, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('update-notice exige sessão', async () => {
  assert.equal((await postNotice({ value: false }, '')).status, 401);
});

test('update-notice grava o booleano e a Configuração devolve o valor', async () => {
  const res = await postNotice({ value: false });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, avisarVersaoNova: false });
  assert.equal(loadPreferences().avisarVersaoNova, false);
});

test('update-notice com valor não booleano é 400', async () => {
  for (const body of [{}, { value: 'false' }, { value: 0 }]) {
    assert.equal((await postNotice(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(loadPreferences().avisarVersaoNova, true);
});
