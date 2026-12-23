'use strict';
// @ts-check
// As notas da release ganham a versão do Actual Budget exigida e os compose
// anexados saem com a versão da própria release como padrão.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const API = require('../package.json').dependencies['@actual-app/api'];

/** `gh` falso: guarda as notas num arquivo e copia os anexos enviados. */
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'release view') [ -f "$FAKE_DIR/notes" ] || exit 1; cat "$FAKE_DIR/notes" ;;
  'release edit') while [ "$1" != --notes-file ]; do shift; done; cp "$2" "$FAKE_DIR/notes" ;;
  'release upload') shift 3; for f in "$@"; do [ "$f" = --clobber ] || cp "$f" "$FAKE_DIR/"; done ;;
esac
`;

/** @param {string|null} notes @param {number} [times] */
function release(notes, times = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  fs.writeFileSync(path.join(dir, 'gh'), FAKE_GH, { mode: 0o755 });
  if (notes !== null) fs.writeFileSync(path.join(dir, 'notes'), notes);
  let result;
  for (let i = 0; i < times; i++) {
    result = spawnSync('bash', [path.join(ROOT, 'scripts/docker-release.sh'), 'v2027.01.02'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_DIR: dir, RELEASE_TRIES: '1' },
    });
  }
  const read = (/** @type {string} */ name) => fs.readFileSync(path.join(dir, name), 'utf8');
  return { dir, read, result: /** @type {import('node:child_process').SpawnSyncReturns<string>} */ (result) };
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
