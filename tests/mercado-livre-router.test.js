'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const PREFIX = '/api/integrations/mercado-livre';

// Exercita o callback real do servidor sem abrir socket neste host.
function captureRouter(t) {
  let listener;
  const server = /** @type {any} */ (new EventEmitter());
  server.listen = () => server;
  server.close = done => { done(); return server; };
  t.mock.method(http, 'createServer', fn => { listener = fn; return server; });
  const { startHttpServer } = require('../daemon/http');
  const stop = startHttpServer({ host: '127.0.0.1', port: 0 });
  t.after(stop);
  return async (method, suffix, headers = {}) => {
    const res = /** @type {any} */ (new EventEmitter());
    res.headers = {};
    res.statusCode = 200;
    res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = value; };
    res.getHeader = name => res.headers[name.toLowerCase()];
    res.writeHead = (status, extra = {}) => {
      res.statusCode = status;
      for (const [name, value] of Object.entries(extra)) res.setHeader(name, value);
    };
    res.end = body => { res.body = body || ''; res.emit('finish'); };
    await listener({ method, url: `${PREFIX}${suffix}`, headers: { host: 'dash.example', ...headers }, socket: {} }, res);
    return { status: res.statusCode, headers: res.headers, body: res.body };
  };
}

test('roteador aplica CSRF, primeira senha e login antes da integração', async t => {
  const config = require('../config/config');
  const previous = config.frontend.mustChangePassword;
  t.after(() => { config.frontend.mustChangePassword = previous; });
  const request = captureRouter(t);
  config.frontend.mustChangePassword = false;
  assert.equal((await request('POST', '/authorize', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await request('POST', '/probe', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('GET', '/status')).status, 401);
  config.frontend.mustChangePassword = true;
  const blocked = await request('GET', '/status');
  assert.equal(blocked.status, 403);
  assert.equal(JSON.parse(blocked.body).error, 'password_change_required');
});

test('OAuth passa pelo roteador, sessão real e store cifrado sem carregar o SDK', async t => {
  const config = require('../config/config');
  const { createSettingsManager } = require('../integrations/mercado-livre-settings');
  await createSettingsManager(config.CACHE_DIR).save({ clientId: '123', clientSecret: 'app-secret',
    redirectUri: `https://dash.example${PREFIX}/callback` });
  const wasRequired = config.frontend.mustChangePassword;
  config.frontend.mustChangePassword = false;
  t.after(() => { config.frontend.mustChangePassword = wasRequired; });
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).endsWith('/oauth/token')) return Response.json({ access_token: 'access-private', refresh_token: 'refresh-private', expires_in: 3600 });
    if (String(url).endsWith('/users/me')) return Response.json({ id: 123 });
    return Response.json({ results: [], paging: { total: 0 } });
  });
  const actual = require('../actual');
  const sdk = t.mock.method(actual, 'loadActualAPI', () => { throw new Error('SDK must not load'); });
  const notes = t.mock.method(actual, 'setTransactionNotes', () => { throw new Error('must not write'); });
  const request = captureRouter(t);
  const { createSession, makeSessionCookie, destroySession } = require('../daemon/session');
  const token = createSession();
  const headers = { cookie: makeSessionCookie(token), 'sec-fetch-site': 'same-origin' };
  const start = await request('POST', '/authorize', headers);
  assert.equal(start.status, 200);
  const state = new URL(JSON.parse(start.body).authorizationUrl).searchParams.get('state');
  const callback = `/callback?state=${state}&code=authorization-code`;
  const success = await request('GET', callback, { cookie: headers.cookie, 'sec-fetch-site': 'cross-site' });
  assert.equal(success.status, 303);
  assert.equal(success.headers.location, '/configuracao?meli=ok#conexoes');
  assert.equal(success.headers['cache-control'], 'no-store');
  const probe = await request('POST', '/probe', headers);
  assert.equal(probe.status, 200);
  assert.equal(JSON.parse(probe.body).buyerId, '123');
  assert.ok(!probe.body.includes('private'));
  assert.equal((await request('POST', '/disconnect', headers)).status, 200);
  destroySession(token);
  const afterLogout = await request('GET', callback, headers);
  assert.equal(afterLogout.status, 303);
  assert.equal(afterLogout.headers.location, '/login');
  assert.equal(sdk.mock.callCount(), 0);
  assert.equal(notes.mock.callCount(), 0);
});
