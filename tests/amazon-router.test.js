'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const fx = require('./_amazon-fixtures');
const PREFIX = '/api/integrations/amazon';
const COOKIE = 'session-id=SECRET-SESSION-ID; session-token=SECRET-TOKEN-VALUE; x-acbbr=SECRET-ACBBR-VALUE';

function captureRouter(t) {
  let listener;
  const server = /** @type {any} */ (new EventEmitter());
  server.listen = () => server;
  server.close = done => { done(); return server; };
  t.mock.method(http, 'createServer', fn => { listener = fn; return server; });
  const { startHttpServer } = require('../daemon/http');
  t.after(startHttpServer({ host: '127.0.0.1', port: 0 }));
  return async (method, suffix, headers = {}, payload) => {
    const req = /** @type {any} */ (new EventEmitter());
    Object.assign(req, { method, url: `${PREFIX}${suffix}`, headers: { host: 'dash.example', ...headers }, socket: {} });
    req.resume = () => {}; req.destroy = () => {};
    const res = /** @type {any} */ (new EventEmitter());
    res.headers = {}; res.statusCode = 200;
    res.setHeader = (n, v) => { res.headers[n.toLowerCase()] = v; };
    res.getHeader = n => res.headers[n.toLowerCase()];
    res.writeHead = (s, extra = {}) => { res.statusCode = s; for (const [n, v] of Object.entries(extra)) res.setHeader(n, v); };
    res.end = body => { res.body = body || ''; res.emit('finish'); };
    const done = listener(req, res);
    if (payload !== undefined) setImmediate(() => { req.emit('data', JSON.stringify(payload)); req.emit('end'); });
    await done;
    return { status: res.statusCode, headers: res.headers, body: res.body };
  };
}

test('roteador aplica CSRF, primeira senha e login antes da Amazon', async t => {
  const config = require('../config/config');
  const previous = config.frontend.mustChangePassword;
  t.after(() => { config.frontend.mustChangePassword = previous; });
  const request = captureRouter(t);
  config.frontend.mustChangePassword = false;
  assert.equal((await request('PUT', '/session', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await request('POST', '/query', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('POST', '/disconnect', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('GET', '/status')).status, 401);
  config.frontend.mustChangePassword = true;
  assert.equal((await request('GET', '/status')).status, 403);
});

test('fluxo real: conectar, consultar e desconectar com cookie cifrado e sem escrita financeira', async t => {
  const config = require('../config/config');
  const previous = config.frontend.mustChangePassword;
  t.after(() => { config.frontend.mustChangePassword = previous; });
  config.frontend.mustChangePassword = false;
  const html = body => new Response(body, { headers: { 'content-type': 'text/html' } });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url: String(url), cookie: init.headers.Cookie });
    if (String(url).includes('order-details')) return html(fx.CASES.cup.html);
    return html(fx.listPage([fx.CASES.cup.id]));
  });
  const actual = require('../actual');
  t.mock.method(actual, 'loadActualAPI', () => { throw new Error('SDK must not load'); });
  const notes = t.mock.method(actual, 'setTransactionNotes', () => { throw new Error('must not write'); });
  const request = captureRouter(t);
  const { createSession, makeSessionCookie } = require('../daemon/session');
  const headers = { cookie: makeSessionCookie(createSession()), 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
  const connected = await request('PUT', '/session', headers, { cookie: COOKIE });
  assert.equal(connected.status, 200);
  assert.ok(!connected.body.includes('SECRET'));
  const cacheDir = config.CACHE_DIR;
  assert.ok(!fs.readFileSync(path.join(cacheDir, 'actualplus.sqlite')).includes('SECRET'));
  const status = await request('GET', '/status', headers);
  assert.deepEqual(Object.keys(JSON.parse(status.body)).sort(), ['connected', 'ok', 'state', 'userAgentSaved', 'validatedAt']);
  const query = await request('POST', '/query', headers, {});
  const result = JSON.parse(query.body);
  assert.equal(result.orders[0].detail.values.find(v => v.label === 'total').cents, 15327);
  assert.ok(!query.body.includes('SECRET'));
  assert.ok(sent.every(call => call.url.startsWith('https://www.amazon.com.br/') && call.cookie === COOKIE));
  assert.equal(JSON.parse((await request('POST', '/disconnect', headers, {})).body).state, 'none');
  assert.ok(!fs.existsSync(path.join(cacheDir, 'amazon.key')));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(cacheDir, 'actualplus.sqlite'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM amazon_secrets').get().n, 0);
  db.close();
  assert.equal(notes.mock.callCount(), 0);
});
