'use strict';
// @ts-check
// Na imagem Docker o auto-reparo do SDK não roda (node_modules é do root), então
// a divergência de versão com o servidor tem de aparecer no health e no log.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const actual = require('../actual');
const version = require('../actual/version.js');
const { startTestServer, req } = require('./_http-helpers.js');

/** @param {string} serverVersion */
const answering = serverVersion => async () => ({
  ok: true, apiVersion: '26.12.0', serverVersion, mismatch: serverVersion !== '26.12.0',
});
const offline = async () => ({ ok: false, apiVersion: '26.12.0', mismatch: false, error: 'ECONNREFUSED' });

/** @param {string} url @param {() => Promise<void>} run */
async function inContainer(url, run) {
  const saved = { url: config.actualBudget.serverURL, setup: config.setupNeeded };
  config.actualBudget.serverURL = url;
  config.setupNeeded = false;
  process.env.ACTUALPLUS_CONTAINER = '1';
  try { await run(); } finally {
    delete process.env.ACTUALPLUS_CONTAINER;
    config.actualBudget.serverURL = saved.url;
    config.setupNeeded = saved.setup;
  }
}

test('servidor em outra versão: esperada e encontrada, avisadas uma vez no log', async () => {
  const lines = [];
  const original = process.stderr.write;
  process.stderr.write = chunk => { lines.push(String(chunk)); return true; };
  try {
    await inContainer('http://a.invalid', async () => {
      await version.refreshContainerSdk(answering('26.11.0'));
      await version.refreshContainerSdk(answering('26.11.0'));
      assert.deepEqual(version.containerSdkMismatch(answering('26.11.0')),
        { expected: '26.12.0', found: '26.11.0' });
    });
  } finally { process.stderr.write = original; }
  const warnings = lines.filter(line => line.includes('26.11.0'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /esperada 26\.12\.0.*encontrada 26\.11\.0/);
});

test('servidor fora do ar não apaga a divergência já confirmada', async () => {
  await inContainer('http://b.invalid', async () => {
    await version.refreshContainerSdk(answering('26.11.0'));
    await version.refreshContainerSdk(offline);
    assert.equal(version.containerSdkMismatch(offline)?.found, '26.11.0');
    await version.refreshContainerSdk(answering('26.12.0'));
    assert.equal(version.containerSdkMismatch(offline), null);
  });
});

test('fora do container e antes da configuração não há verificação', async () => {
  let calls = 0;
  const counting = async () => { calls += 1; return answering('26.11.0')(); };
  await version.refreshContainerSdk(counting);
  await inContainer('http://c.invalid', async () => {
    config.setupNeeded = true;
    await version.refreshContainerSdk(counting);
    assert.equal(version.containerSdkMismatch(counting), null);
  });
  assert.equal(calls, 0);
});

test('GET /api/health responde 503 com as duas versões enquanto elas divergem', async () => {
  const original = actual.probeDb;
  actual.probeDb = () => true;
  const { port, stop } = await startTestServer();
  try {
    await inContainer('http://d.invalid', async () => {
      await version.refreshContainerSdk(answering('26.11.0'));
      const response = await req(port, '/api/health');
      const body = JSON.parse(response.body);
      assert.equal(response.status, 503);
      assert.equal(body.ok, false);
      assert.equal(body.error, 'sdk_version_mismatch');
      assert.deepEqual(body.sdk, { expected: '26.12.0', found: '26.11.0' });
    });
  } finally {
    actual.probeDb = original;
    await stop();
  }
});
