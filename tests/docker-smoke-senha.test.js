// @ts-check
'use strict';
// O smoke test da imagem lê a senha inicial no log do container. Se o texto do
// primeiro acesso mudar, a extração do workflow falha aqui, sem Docker.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const config = require('../config/config');
const { readCredentials } = require('../lib/frontend-credentials');
const { verifyPassword } = require('../daemon/session');
const { startFrontendWithSecret } = require('./_initial-secret');

const WORKFLOW = path.join(__dirname, '..', '.github', 'workflows', 'docker.yml');

/** Roda o mesmo `sed` do workflow sobre um log. @param {string} log */
function extract(log) {
  const script = fs.readFileSync(WORKFLOW, 'utf8').match(/sed -n '(s\/.*senha inicial.*\/p)'/)?.[1];
  assert.ok(script, 'docker.yml não tem a extração da senha inicial');
  const result = spawnSync('sed', ['-n', script], { input: log, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** @returns {Promise<number>} */
function freePort() {
  return new Promise(resolve => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
  });
}

test('a extração do workflow acha a senha só no log do primeiro arranque', async () => {
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_PORT = String(await freePort());
  process.env.FRONTEND_HOST = '127.0.0.1';
  config.reloadParameters();

  const first = await startFrontendWithSecret();
  await first.stop();
  const password = extract(first.log);
  const { passwordHash } = readCredentials(config.CACHE_DIR);
  assert.equal(await verifyPassword(password, passwordHash), true, 'a senha extraída não entra');

  config.reloadParameters();
  const second = await startFrontendWithSecret({ fresh: false });
  await second.stop();
  assert.equal(extract(second.log), '', 'o aviso de reinício não é uma senha');
});
