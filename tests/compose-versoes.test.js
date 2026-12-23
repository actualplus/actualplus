'use strict';
// O @actual-app/api só conversa com o servidor da mesma versão (migrações do
// orçamento). O compose sobe os dois lado a lado: bump de um sem o outro quebra
// o bank sync no primeiro re-download do orçamento.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const API = require('../package.json').dependencies['@actual-app/api'];

for (const file of ['compose.yaml', 'compose.demo.yaml', 'compose.simples.yaml']) {
  test(`${file} usa a versão do @actual-app/api (quando sobe o servidor)`, () => {
    const compose = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const tag = compose.match(/image:\s*actualbudget\/actual-server:(\S+)/)?.[1];
    if (!tag) {
      // compose.simples.yaml é só o Actual+: não sobe servidor para conferir.
      assert.equal(file, 'compose.simples.yaml');
      return;
    }
    assert.notEqual(tag, 'latest');
    assert.equal(tag, API);
  });
}

test('compose.demo.yaml sobe os dois serviços com volumes, rede e limites próprios', () => {
  const compose = fs.readFileSync(path.join(ROOT, 'compose.demo.yaml'), 'utf8');
  for (const service of ['actual:', 'actualplus:', 'semear:']) {
    assert.ok(compose.includes(`  ${service}`), `serviço ${service} ausente`);
  }
  assert.match(compose, /demo-actual:/);
  assert.match(compose, /demo-actualplus:/);
  assert.match(compose, /networks: \[demo\]/);
  assert.match(compose, /mem_limit: 384m/);
  assert.match(compose, /mem_limit: 768m/);
  assert.match(compose, /restart: unless-stopped/);
  assert.match(compose, /ACTUAL_LOGIN_METHOD: password/);
  assert.match(compose, /FRONTEND_TRUST_PROXY: "1"/);
  assert.match(compose, /ACTUALPLUS_DEMO: "1"/);
  assert.match(compose, /127\.0\.0\.1:\$\{DEMO_ACTUAL_PORT:-5106\}/);
  assert.match(compose, /127\.0\.0\.1:\$\{DEMO_ACTUALPLUS_PORT:-8865\}/);
  // O proxy é do operador: nenhum perfil caddy/tailscale entra no demo.
  assert.doesNotMatch(compose, /caddy|tailscale|profiles:/i);
});

test('Dockerfile.completo embute o Actual Budget da versão do @actual-app/api', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile.completo'), 'utf8');
  assert.equal(dockerfile.match(/^ARG ACTUAL_VERSION=(\S+)$/m)?.[1], API);
  assert.match(dockerfile, /^FROM actualbudget\/actual-server:\$\{ACTUAL_VERSION\} AS /m);
});

test('docker.yml preenche o ACTUAL_VERSION a partir do package.json', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/docker.yml'), 'utf8');
  assert.ok(workflow.includes(`dependencies['@actual-app/api']`), 'versão não vem do package.json');
  assert.doesNotMatch(workflow, /ACTUAL_VERSION=\d/);
});

test('compose.completo.yaml fixa a interface: o .env não desliga nem muda a porta', () => {
  const compose = fs.readFileSync(path.join(ROOT, 'compose.completo.yaml'), 'utf8');
  const environment = compose.match(/^ {4}environment:\n((?: {6}.*\n)+)/m)?.[1] ?? '';
  assert.match(environment, /^ {6}FRONTEND_ENABLE: "1"$/m);
  assert.match(environment, /^ {6}FRONTEND_HOST: 0\.0\.0\.0$/m);
  assert.match(environment, /^ {6}FRONTEND_PORT: "8765"$/m);
  assert.match(compose, /- "host\.docker\.internal:host-gateway"/);
});

test('docker.yml publica a imagem completa sobre o digest do build da mesma execução', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/docker.yml'), 'utf8');
  assert.match(workflow, /^ {8}id: build-base$/m);
  assert.ok(workflow.includes(
    'BASE_IMAGE=ghcr.io/actualplus/actualplus@${{ steps.build-base.outputs.digest }}\n'));
});

test('os compose apontam para a imagem publicada, com a versão em ACTUALPLUS_VERSION', () => {
  const read = (/** @type {string} */ file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
  assert.match(read('compose.simples.yaml'),
    /^ {4}image: ghcr\.io\/actualplus\/actualplus:\$\{ACTUALPLUS_VERSION:-latest\}$/m);
  assert.ok(read('compose.completo.yaml')
    .includes('ghcr.io/actualplus/actualplus-completo:${ACTUALPLUS_VERSION:-latest}}'));
});
