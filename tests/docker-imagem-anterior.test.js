'use strict';
// @ts-check
// De onde o teste de atualização parte: a imagem publicada, um ref git com os
// dois Dockerfiles ou, na primeira publicação, as próprias imagens :ci.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'docker-imagem-anterior.sh');

/** `docker` falso: registra cada chamada; FAKE_PULL é o erro que o registro devolve. */
const FAKE_DOCKER = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"$FAKE_DIR/calls"
case "$1" in
  pull) if [ -n "\${FAKE_PULL:-}" ]; then echo "$FAKE_PULL" >&2; exit 1; fi ;;
  build) cat >/dev/null; exit "\${FAKE_BUILD_STATUS:-0}" ;;
esac
`;

const DENIED = 'Error response from daemon: error from registry: denied\ndenied';
const FULL = ['Dockerfile', 'Dockerfile.completo'];

function repository() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anterior-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  const env = {
    PATH: `${dir}:${process.env.PATH}`, HOME: dir, FAKE_DIR: dir, FAKE_PULL: DENIED,
    GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
    GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
  };
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  git('init', '-q');

  /** @param {string[]} files @param {string} [tag] */
  const commit = (files, tag) => {
    for (const name of files) fs.writeFileSync(path.join(repo, name), 'FROM scratch\n');
    fs.writeFileSync(path.join(repo, 'package.json'),
      JSON.stringify({ dependencies: { '@actual-app/api': '26.1.0' } }));
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'c');
    if (tag) git('tag', tag);
    return git('rev-parse', 'HEAD');
  };

  /** @param {string} [base] @param {Record<string, string>} [extra] */
  const run = (base = '', extra = {}) => {
    const result = spawnSync('bash', [SCRIPT, base], { cwd: repo, encoding: 'utf8', env: { ...env, ...extra } });
    const read = (/** @type {string} */ name) => {
      const file = path.join(dir, name);
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    };
    return { ...result, calls: read('calls'), summary: read('summary') };
  };
  return { commit, run, git };
}

/** @param {ReturnType<ReturnType<typeof repository>['run']>} result */
function assertUsesCi(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.calls, /^tag actualplus:ci actualplus:anterior$/m);
  assert.match(result.calls, /^tag actualplus-completo:ci actualplus-completo:anterior$/m);
  assert.doesNotMatch(result.calls, /^build/m);
  assert.match(result.stdout, /as próprias imagens :ci/);
  assert.match(result.summary, /as próprias imagens :ci/);
}

/** @param {ReturnType<ReturnType<typeof repository>['run']>} result @param {string} ref */
function assertBuilds(result, ref) {
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`construindo a partir de ${ref}`));
  assert.match(result.calls, /^build -t actualplus:anterior -$/m);
  assert.match(result.calls, /ACTUAL_VERSION=26\.1\.0 -t actualplus-completo:anterior -$/m);
}

test('tag no commit raiz: parte das próprias imagens :ci', () => {
  const { commit, run } = repository();
  commit(FULL, 'v1');
  assertUsesCi(run());
});

test('tag anterior e commit anterior sem Dockerfile.completo: parte das imagens :ci', () => {
  const { commit, run } = repository();
  commit(['Dockerfile'], 'v1');
  commit(FULL, 'v2');
  assertUsesCi(run());
});

test('tag anterior sem Dockerfile.completo: usa o commit anterior que tem os dois', () => {
  const { commit, run } = repository();
  commit(['Dockerfile'], 'v1');
  const previous = commit(FULL);
  commit([], 'v2');
  assertBuilds(run(), previous);
});

test('tag anterior completa: constrói a partir dela, não do commit anterior', () => {
  const { commit, run } = repository();
  commit(FULL, 'v1');
  commit([]);
  commit([], 'v2');
  assertBuilds(run(), 'v1');
});

test('em PR, parte da base', () => {
  const { commit, run } = repository();
  commit(FULL, 'v1');
  const base = commit([]);
  commit([]);
  assertBuilds(run(base), base);
});

test('imagem publicada: baixa as duas e não constrói', () => {
  const { commit, run } = repository();
  commit(FULL);
  const result = run('', { FAKE_PULL: '' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.calls, /^tag ghcr\.io\/actualplus\/actualplus:latest actualplus:anterior$/m);
  assert.match(result.calls, /^tag ghcr\.io\/actualplus\/actualplus-completo:latest actualplus-completo:anterior$/m);
  assert.doesNotMatch(result.calls, /^build/m);
});

test('imagem inexistente conta como sem imagem publicada', () => {
  const { commit, run } = repository();
  commit(FULL, 'v1');
  assertUsesCi(run('', { FAKE_PULL: 'Error response from daemon: manifest unknown' }));
});

test('falha do registro que não é ausência reprova, sem construir nada', () => {
  const { commit, run } = repository();
  commit(FULL, 'v1');
  commit([]);
  const result = run('', { FAKE_PULL: 'Error response from daemon: received unexpected HTTP status: 503' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /falha ao consultar ghcr\.io/);
  assert.match(result.stderr, /503/);
  assert.doesNotMatch(result.calls, /^(build|tag)/m);
});

test('falha de build de um ref utilizável reprova', () => {
  const { commit, run } = repository();
  commit(FULL, 'v1');
  commit([]);
  const result = run('', { FAKE_BUILD_STATUS: '1' });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.calls, /actualplus:ci/);
});
