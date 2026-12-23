'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createAmazon } = require('../integrations/amazon');
const { createAmazonManager } = require('../integrations/amazon-settings');
const fx = require('./_amazon-fixtures');

const COOKIE = 'session-id=FAKE-ID-1; session-token=FAKE-TOKEN-1; x-acbbr=FAKE-X-1';
const FALLBACK = 'Mozilla/5.0 (compatible; ActualPlus)';
const AGENT = 'Mozilla/5.0 (FakeBrowser/1.0; Test) ActualPlusQA';
const NOW = Date.parse('2026-11-10T12:00:00Z');

const listOk = async () => new Response(fx.EMPTY_LIST, { status: 200, headers: { 'content-type': 'text/html' } });

function memoryStore(record = null) {
  let value = record;
  return { read: () => value, write: next => { value = next; }, clear: () => { value = null; }, current: () => value };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-agent-'));
  t.after(() => {
    for (const entry of fs.readdirSync(dir)) {
      const file = path.join(dir, entry);
      if (fs.statSync(file).isDirectory()) {
        for (const child of fs.readdirSync(file)) fs.unlinkSync(path.join(file, child));
        fs.rmdirSync(file);
      } else fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
  });
  return dir;
}

/** @param {typeof fetch} [fetchImpl] */
function captureHeaders(fetchImpl = listOk) {
  const headers = [];
  return { headers, fetchImpl: async (/** @type {any} */ url, /** @type {any} */ init) => { headers.push(init.headers); return fetchImpl(url, init); } };
}

test('User-Agent do navegador é validado ao salvar, guardado cifrado e usado em toda requisição', async t => {
  const dir = tempDir(t);
  const { headers, fetchImpl } = captureHeaders();
  const manager = createAmazonManager(dir, { fetchImpl, now: () => NOW });
  const saved = await manager.connect(COOKIE, AGENT);
  assert.equal(saved.connected, true);
  assert.equal(saved.userAgentSaved, true);
  assert.equal(headers[0]['User-Agent'], AGENT);
  assert.equal(headers[0]['Accept-Language'], 'pt-BR,pt;q=0.9');
  await manager.query();
  assert.equal(headers[1]['User-Agent'], AGENT);
  const raw = fs.readFileSync(path.join(dir, 'actualplus.sqlite'), 'utf8');
  assert.ok(!raw.includes(AGENT));
  const db = new Database(path.join(dir, 'actualplus.sqlite'));
  const payloads = db.prepare('SELECT payload FROM amazon_secrets').all().map(row => row.payload).join('\n');
  db.close();
  assert.ok(!payloads.includes(AGENT) && !payloads.includes(COOKIE));
  assert.equal(fs.statSync(path.join(dir, 'actualplus.sqlite')).mode & 0o777, 0o600);
});

test('sessão antiga sem User-Agent usa o valor atual como fallback', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { headers, fetchImpl } = captureHeaders();
  const amazon = createAmazon({ store, fetchImpl, now: () => NOW });
  const status = amazon.status();
  assert.equal(status.userAgentSaved, false);
  await amazon.query();
  assert.equal(headers[0]['User-Agent'], FALLBACK);
  assert.equal(headers[0]['Accept-Language'], 'pt-BR,pt;q=0.9');
});

test('User-Agent inválido é recusado com código, sem consultar a Amazon', async () => {
  const store = memoryStore();
  let calls = 0;
  const amazon = createAmazon({ store, now: () => NOW, fetchImpl: async () => { calls++; return listOk(); } });
  const invalid = [42, null, '', '   ', 'linha\nquebrada', 'retorno\rqualquer', 'acentuação', 'x'.repeat(513)];
  for (const value of invalid) {
    await assert.rejects(amazon.connect(COOKIE, value), { message: 'AMAZON_CONFIG_INVALID' }, String(value));
  }
  assert.equal(calls, 0);
  assert.equal(store.current(), null);
});

test('User-Agent nunca aparece em status, erro, log ou resposta', async t => {
  const dir = tempDir(t);
  const lines = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));
  console.error = (...args) => lines.push(args.join(' '));
  t.after(() => Object.assign(console, original));
  const manager = createAmazonManager(dir, { fetchImpl: listOk, now: () => NOW });
  const status = await manager.connect(COOKIE, AGENT);
  await manager.query();
  const serialized = JSON.stringify(status);
  assert.equal(serialized.includes(AGENT), false);
  assert.equal(lines.join('\n').includes(AGENT), false);
  let error;
  try { await manager.connect(COOKIE, `${AGENT}\nquebrado`); } catch (failure) { error = failure; }
  assert.equal(error.message, 'AMAZON_CONFIG_INVALID');
  assert.equal(String(error.stack || '').includes(AGENT), false);
});

test('cola uma sessão nova substitui o User-Agent, inclusive voltando ao fallback', async () => {
  const store = memoryStore();
  const { headers, fetchImpl } = captureHeaders();
  const amazon = createAmazon({ store, fetchImpl, now: () => NOW });
  await amazon.connect(COOKIE, AGENT);
  await amazon.query();
  assert.equal(headers[1]['User-Agent'], AGENT);
  await amazon.connect(COOKIE, 'Mozilla/5.0 (Outro/2.0)');
  await amazon.query();
  assert.equal(headers[3]['User-Agent'], 'Mozilla/5.0 (Outro/2.0)');
  await amazon.connect(COOKIE);
  assert.equal(amazon.status().userAgentSaved, false);
  await amazon.query();
  assert.equal(headers[5]['User-Agent'], FALLBACK);
});
