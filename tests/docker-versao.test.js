'use strict';
require('./_setup');
// A imagem publicada leva a versão da tag no marcador que lib/server-build.js lê.
// Sem o build-arg (build local), o marcador não existe e vale o package.json.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('Dockerfile grava .deployed-version só com APP_VERSION válida e depois das dependências', () => {
  const dockerfile = read('Dockerfile');
  const arg = dockerfile.match(/^ARG APP_VERSION=(.*)$/m);
  assert.ok(arg, 'ARG APP_VERSION ausente');
  assert.equal(arg[1], '', 'o padrão do build local precisa ser vazio');
  assert.ok(dockerfile.indexOf('ARG APP_VERSION=') > dockerfile.indexOf('COPY package.json package-lock.json'),
    'o ARG não pode invalidar o cache das dependências');
  const bloco = dockerfile.slice(dockerfile.indexOf('ARG APP_VERSION='), dockerfile.indexOf('\nUSER node'));
  assert.match(bloco, /if \[ -n "\$APP_VERSION" \]/);
  assert.match(bloco, /> \/app\/\.deployed-version/);
  const pattern = bloco.match(/grep -Eq '([^']+)'/)?.[1];
  assert.ok(pattern, 'Dockerfile não valida o formato da versão');
  const re = new RegExp(pattern);
  for (const valido of ['2026.12.23', '2026.12.23.4']) assert.equal(re.test(valido), true, valido);
  for (const invalido of ['1.0.0', 'v2026.12.23', 'texto', '']) assert.equal(re.test(invalido), false, invalido);
});

test('workflow passa uma versão de teste no :ci e confere no /api/health da imagem completa', () => {
  const workflow = read('.github/workflows/docker.yml');
  const dockerJob = workflow.slice(workflow.indexOf('  docker:'), workflow.indexOf('\n  publish:'));
  const testVersion = dockerJob.match(/^\s+TEST_VERSION: (\S+)$/m)?.[1];
  assert.ok(testVersion, 'valor de teste ausente no job de smoke');
  assert.ok(dockerJob.includes(`--build-arg "APP_VERSION=$TEST_VERSION" -t actualplus:ci`));
  assert.ok(dockerJob.includes('grep -q "\\"version\\":\\"$TEST_VERSION\\"" /tmp/completo.json'));
});

test('publish passa a versão da tag no Build e push da imagem base', () => {
  const workflow = read('.github/workflows/docker.yml');
  const publishJob = workflow.slice(workflow.indexOf('\n  publish:'));
  const step = publishJob.slice(publishJob.indexOf('- name: Build e push'));
  assert.ok(step.includes('APP_VERSION=${{ steps.version.outputs.value }}'));
});
