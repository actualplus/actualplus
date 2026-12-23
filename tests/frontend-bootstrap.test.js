// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const config = require('../config/config');
const { readCredentials } = require('../lib/frontend-credentials');
const { req: baseReq } = require('./_http-helpers');
function req(port, pathname, options = {}) {
  return baseReq(port, pathname, { ...options, headers: { ...options.headers, Connection: 'close' } });
}
const { startFrontend } = require('../daemon/frontend-bootstrap');
const { startFrontendWithSecret } = require('./_initial-secret');
const { verifyPassword } = require('../daemon/session');

function reservePort() {
  return new Promise(resolve => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
      server.close(() => resolve(port));
    });
  });
}
function cookie(response) { return response.headers['set-cookie'][0].split(';')[0]; }
function post(port, pathname, body, session = '') {
  return req(port, pathname, { method: 'POST', headers: {
    'Content-Type': 'application/x-www-form-urlencoded', Cookie: session,
  }, body: new URLSearchParams(body).toString() });
}

test('primeiro login exige troca, bloqueia APIs e persiste senha após reinício', async () => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_PORT = String(await reservePort());
  process.env.FRONTEND_HOST = '127.0.0.1';
  config.reloadParameters();
  assert.equal(config.setupNeeded, true, 'mesmo parâmetros válidos aguardam troca');
  const started = await startFrontendWithSecret();
  let stop = started.stop;
  const initialSecret = started.secret;
  const port = config.frontend.port;
  try {
    assert.ok(initialSecret.length >= 20, 'o log de arranque mostra o segredo inicial');
    assert.notEqual(initialSecret, 'changeme');
    assert.equal((await post(port, '/login', { password: 'changeme' })).headers.location, '/login?error=1');
    const loginPage = await req(port, '/login');
    assert.equal(loginPage.body.includes(initialSecret), false, 'o login público não exibe o segredo');
    assert.equal(loginPage.body.includes('changeme'), false);
    assert.equal((await req(port, '/api/health')).status, 200);
    assert.equal((await req(port, '/primeira-senha')).headers.location, '/login');
    assert.equal((await post(port, '/login', { password: 'errada' })).headers.location, '/login?error=1');
    assert.equal((await post(port, '/primeira-senha', { password: 'nova-senha-teste-123', confirm: 'nova-senha-teste-123' })).headers.location, '/login');
    const initial = await post(port, '/login', { password: initialSecret });
    assert.equal(initial.headers.location, '/primeira-senha');
    const session = cookie(initial);
    assert.equal((await req(port, '/api/config', { headers: { Cookie: session } })).status, 403);
    assert.equal((await req(port, '/primeira-senha', { headers: { Cookie: session } })).status, 200);
    assert.equal((await req(port, '/static/primeira-senha.css')).status, 200);
    for (const body of [
      { password: 'curta', confirm: 'curta' },
      { password: 'nova-senha-teste-123', confirm: 'outra' },
    ]) assert.equal((await post(port, '/primeira-senha', body, session)).status, 400);
    const rejectedOrigin = await req(port, '/primeira-senha', { method: 'POST', headers: { Cookie: session, Origin: 'https://outro.local', Connection: 'close' }, body: '' });
    assert.equal(rejectedOrigin.status, 403);
    const changes = await Promise.all([1, 2].map(() => post(port, '/primeira-senha', {
      password: 'nova-senha-teste-123', confirm: 'nova-senha-teste-123',
    }, session)));
    assert.deepEqual(changes.map(r => r.status).sort(), [302, 409]);
    const changed = changes.find(r => r.status === 302);
    assert.equal(changed.headers.location, '/setup');
    assert.equal(config.frontend.mustChangePassword, false);
    assert.equal(config.setupNeeded, false);
    assert.equal((await req(port, '/api/config', { headers: { Cookie: session } })).status, 401);
    const credentials = readCredentials(config.CACHE_DIR);
    assert.equal(await verifyPassword('nova-senha-teste-123', credentials.passwordHash), true);
    assert.equal(await verifyPassword('changeme', credentials.passwordHash), false);
    const file = config.CACHE_DIR + '/frontend-credentials.json';
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(file, 'utf8').includes('nova-senha-teste-123'), false);
    await stop();
    config.reloadParameters();
    stop = await startFrontend();
    assert.equal((await post(port, '/login', { password: initialSecret })).headers.location, '/login?error=1');
    assert.equal((await post(port, '/login', { password: 'nova-senha-teste-123' })).headers.location, '/');
    const oldHash = config.frontend.passwordHash;
    process.env.FRONTEND_PASSWORD_HASH = oldHash;
    fs.writeFileSync(file, 'invalid');
    config.reloadParameters();
    assert.equal(config.frontend.passwordHash, oldHash, 'ambiente explícito tem precedência');
    delete process.env.FRONTEND_PASSWORD_HASH;
  } finally { await stop(); }
});

test('reinício antes da troca mantém o segredo e não o repete no log', async () => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_PORT = String(await reservePort());
  process.env.FRONTEND_HOST = '127.0.0.1';
  const file = config.CACHE_DIR + '/frontend-credentials.json';
  fs.rmSync(file, { force: true });
  config.reloadParameters();
  const first = await startFrontendWithSecret();
  const secret = first.secret;
  await first.stop();
  config.reloadParameters();
  const { stop, log: second } = await startFrontendWithSecret({ fresh: false });
  try {
    assert.equal(second.includes(secret), false, 'o segredo aparece só no primeiro arranque');
    assert.match(second, /Primeiro acesso/);
    const login = await post(config.frontend.port, '/login', { password: secret });
    assert.equal(login.headers.location, '/primeira-senha');
  } finally { await stop(); fs.rmSync(file, { force: true }); config.reloadParameters(); }
});

test('credencial ilegível desliga só a interface, sem voltar a changeme', async () => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_PORT = String(await reservePort());
  process.env.FRONTEND_HOST = '127.0.0.1';
  const file = config.CACHE_DIR + '/frontend-credentials.json';
  fs.writeFileSync(file, 'invalid');
  try {
    config.reloadParameters();
    assert.match(config.frontend.credentialsError, /frontend-credentials\.json.*FRONTEND_PASSWORD_HASH/);
    assert.equal(config.frontend.passwordHash, '');
    assert.equal(config.frontend.mustChangePassword, false, 'arquivo ilegível não reabre o primeiro acesso');
    assert.equal(await startFrontend(), null);
    assert.equal(fs.readFileSync(file, 'utf8'), 'invalid', 'o arquivo fica para ser restaurado');
  } finally {
    fs.rmSync(file, { force: true });
    config.reloadParameters();
  }
});
