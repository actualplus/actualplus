'use strict';
// @ts-check
// As notas da release ganham a versão do Actual Budget exigida, os compose
// anexados saem com a versão da própria release como padrão e a release só é
// marcada como Latest depois disso, quando a tag é a maior.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const API = require('../package.json').dependencies['@actual-app/api'];

/** `gh` falso: guarda as notas, os anexos e registra as marcações de Latest. */
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"$FAKE_DIR/gh-calls"
case "$1 $2" in
  'release view') [ -f "$FAKE_DIR/notes" ] || exit 1; cat "$FAKE_DIR/notes" ;;
  'release edit')
    if [ "\${FAKE_EDIT_FAIL:-}" = 1 ]; then exit 1; fi
    tag="$3"; shift 3
    while [ $# -gt 0 ]; do
      case "$1" in
        --notes-file) cp "$2" "$FAKE_DIR/notes"; shift 2 ;;
        --latest) printf '%s\\n' "$tag" >>"$FAKE_DIR/latest"; shift ;;
        *) shift ;;
      esac
    done ;;
  'release upload')
    if [ "\${FAKE_UPLOAD_FAIL:-}" = 1 ]; then exit 1; fi
    shift 3; for f in "$@"; do [ "$f" = --clobber ] || cp "$f" "$FAKE_DIR/"; done ;;
esac
`;

/** `git` falso: devolve a lista de tags configurada para o `ls-remote`. */
const FAKE_GIT = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"$FAKE_DIR/git-calls"
if [ "\${FAKE_GIT_FAIL:-}" = 1 ]; then
  echo 'falha ao listar tags' >&2
  exit 128
fi
cat "$FAKE_DIR/tags"
`;

/**
 * @param {string|null} notes
 * @param {number} [times]
 * @param {{ tags?: string[], gitFail?: boolean, uploadFail?: boolean, editFail?: boolean }} [opts]
 */
function release(notes, times = 1, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  fs.writeFileSync(path.join(dir, 'gh'), FAKE_GH, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'git'), FAKE_GIT, { mode: 0o755 });
  if (notes !== null) fs.writeFileSync(path.join(dir, 'notes'), notes);
  const tags = opts.tags ?? ['v2026.12.23', 'v2027.01.02'];
  fs.writeFileSync(path.join(dir, 'tags'),
    tags.map((tag, i) => `${String(i + 1).padStart(40, '0')}\trefs/tags/${tag}\n`).join(''));
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH}`,
    FAKE_DIR: dir,
    RELEASE_TRIES: '1',
    FAKE_GIT_FAIL: opts.gitFail ? '1' : '',
    FAKE_UPLOAD_FAIL: opts.uploadFail ? '1' : '',
    FAKE_EDIT_FAIL: opts.editFail ? '1' : '',
  };
  let result;
  for (let i = 0; i < times; i++) {
    result = spawnSync('bash', [path.join(ROOT, 'scripts/docker-release.sh'), 'v2027.01.02'], {
      encoding: 'utf8',
      env,
    });
  }
  const read = (/** @type {string} */ name) => fs.readFileSync(path.join(dir, name), 'utf8');
  const exists = (/** @type {string} */ name) => fs.existsSync(path.join(dir, name));
  return {
    dir, read, exists,
    result: /** @type {import('node:child_process').SpawnSyncReturns<string>} */ (result),
  };
}

test('a linha da versão exigida entra uma só vez, sem apagar as notas', () => {
  const { read, result } = release('## Mudanças\n- item\n', 2);
  assert.equal(result.status, 0, result.stderr);
  const notes = read('notes');
  assert.ok(notes.startsWith('## Mudanças\n- item\n'));
  assert.equal(notes.split(`Exige o Actual Budget ${API}`).length, 2);
});

test('os compose anexados têm a versão da release como padrão', () => {
  const { read, result } = release('notas\n');
  assert.equal(result.status, 0, result.stderr);
  for (const file of ['compose.simples.yaml', 'compose.completo.yaml']) {
    assert.ok(read(file).includes('${ACTUALPLUS_VERSION:-2027.01.02}'), file);
    assert.ok(!read(file).includes('ACTUALPLUS_VERSION:-latest'), file);
  }
  assert.ok(read('compose.yaml').includes('compose.simples.yaml'));
});

test('sem release para a tag, o script falha com mensagem clara', () => {
  const { result } = release(null);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release v2027\.01\.02 não encontrada/);
});

test('a maior tag marca a release como Latest depois do upload', () => {
  const { read, result } = release('notas\n');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read('latest'), 'v2027.01.02\n');
  const calls = read('gh-calls').trim().split('\n');
  const upload = calls.findIndex(call => call.startsWith('release upload'));
  const latest = calls.indexOf('release edit v2027.01.02 --latest');
  assert.ok(upload >= 0 && latest > upload, calls.join('\n'));
});

test('tag menor não marca Latest', () => {
  const { exists, read, result } = release('notas\n', 1,
    { tags: ['v2027.01.02', 'v2027.01.03'] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(exists('latest'), false);
  assert.doesNotMatch(read('gh-calls'), /--latest/);
});

test('falha no upload não marca Latest', () => {
  const { exists, read, result } = release('notas\n', 1, { uploadFail: true });
  assert.notEqual(result.status, 0);
  assert.equal(exists('latest'), false);
  assert.doesNotMatch(read('gh-calls'), /--latest/);
});

test('falha nas notas não marca Latest', () => {
  const { exists, read, result } = release('notas\n', 1, { editFail: true });
  assert.notEqual(result.status, 0);
  assert.equal(exists('latest'), false);
  assert.doesNotMatch(read('gh-calls'), /--latest/);
});

test('lista de tags ilegível falha sem marcar Latest', () => {
  const { exists, read, result } = release('notas\n', 1, { gitFail: true });
  assert.notEqual(result.status, 0);
  assert.equal(exists('latest'), false);
  assert.doesNotMatch(read('gh-calls'), /--latest/);
});

test('o job da release não guarda credencial no checkout', () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, '.github', 'workflows', 'docker.yml'), 'utf8');
  const releaseJob = workflow.slice(workflow.indexOf('  release:'));
  assert.match(releaseJob, /permissions:\s*\n\s*contents: write/);
  const checkout = releaseJob.slice(0, releaseJob.indexOf('- name: Notas e arquivos compose'));
  assert.match(checkout, /persist-credentials: false/);
  assert.doesNotMatch(releaseJob, /secrets\.(?!GITHUB_TOKEN\b)/);
});
