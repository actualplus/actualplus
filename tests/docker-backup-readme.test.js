// @ts-check
'use strict';
// Os blocos de backup e restauração do README apagam volumes: rodam aqui no bash
// com um `docker` falso no PATH, que só anota como foi chamado.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SERVICES = 'services=(actualplus actual)';

/** @param {string} file @param {string} name */
function readmeBlock(file, name) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const match = text.split(`<!-- readme:${name} -->`)[1]?.match(/```bash\n([\s\S]*?)\n *```/);
  assert.ok(match?.[1], `${file} sem o bloco readme:${name}`);
  return match[1].replace(/^ {3}/gm, '');
}

/** Instalação em `install` e um backup válido em `outside`, fora dela. */
function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'readme-backup-')));
  const dirs = { root, bin: path.join(root, 'bin'), install: path.join(root, 'install'),
    outside: path.join(root, 'outside'), log: path.join(root, 'docker.log') };
  fs.mkdirSync(dirs.bin);
  fs.mkdirSync(dirs.install);
  for (const service of ['actualplus', 'actual']) {
    for (const base of [dirs.outside, dirs.install]) {
      fs.mkdirSync(path.join(base, 'backup-x', service), { recursive: true });
      fs.writeFileSync(path.join(base, 'backup-x', service, 'db'), 'dados');
    }
  }
  fs.writeFileSync(path.join(dirs.bin, 'docker'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >>"$DOCKER_LOG"\necho id\n', { mode: 0o755 });
  return dirs;
}

/**
 * @param {ReturnType<typeof sandbox>} dirs
 * @param {string} name
 * @param {string[]} prelude
 */
function run(dirs, name, prelude) {
  const script = [...prelude, readmeBlock('README.md', name)].join('\n');
  const result = spawnSync('bash', ['-c', script], { cwd: dirs.install, encoding: 'utf8',
    env: { PATH: `${dirs.bin}:${process.env['PATH']}`, DOCKER_LOG: dirs.log } });
  const calls = fs.existsSync(dirs.log) ? fs.readFileSync(dirs.log, 'utf8') : '';
  return { status: result.status, stderr: result.stderr, calls };
}

test('os blocos de backup e restauração são idênticos nos dois READMEs', () => {
  for (const name of ['backup', 'restore']) {
    assert.equal(readmeBlock('README.en.md', name), readmeBlock('README.md', name));
  }
});

for (const kind of ['absoluto', 'relativo']) {
  test(`restauração com caminho ${kind} monta a pasta conferida`, () => {
    const dirs = sandbox();
    const absolute = kind === 'absoluto';
    const backup = absolute ? path.join(dirs.outside, 'backup-x') : 'backup-x';
    const { status, stderr, calls } = run(dirs, 'restore', [SERVICES, `backup='${backup}'`]);
    assert.equal(status, 0, stderr);
    const folder = path.resolve(dirs.install, backup);
    for (const service of ['actualplus', 'actual']) {
      assert.ok(calls.includes(`-v ${folder}/${service}:/backup:ro `), calls);
    }
  });
}

for (const name of ['backup', 'restore']) {
  test(`${name} sem services definido falha sem chamar o docker nem criar pasta`, () => {
    const dirs = sandbox();
    const before = fs.readdirSync(dirs.install);
    const { status, calls } = run(dirs, name, ['backup=backup-x']);
    assert.notEqual(status, 0);
    assert.equal(calls, '');
    assert.deepEqual(fs.readdirSync(dirs.install), before);
  });
}

test('restauração com a pasta errada falha antes de parar os containers', () => {
  for (const backup of ['nao-existe', '', '.']) {
    const dirs = sandbox();
    const { status, calls } = run(dirs, 'restore', [SERVICES, `backup='${backup}'`]);
    assert.notEqual(status, 0, `backup='${backup}'`);
    assert.equal(calls, '', `backup='${backup}'`);
  }
});

test('restauração sem a pasta informada não usa a pasta atual', () => {
  const dirs = sandbox();
  fs.cpSync(path.join(dirs.install, 'backup-x'), dirs.install, { recursive: true });
  const { status, calls } = run(dirs, 'restore', [SERVICES, "backup=''"]);
  assert.notEqual(status, 0);
  assert.equal(calls, '');
});

test('CDPATH do usuário não altera a pasta restaurada', () => {
  const dirs = sandbox();
  const { status, stderr, calls } = run(dirs, 'restore',
    [SERVICES, `export CDPATH='${dirs.outside}'`, 'backup=backup-x']);
  assert.equal(status, 0, stderr);
  assert.ok(calls.includes(`-v ${dirs.install}/backup-x/actual:/backup:ro `), calls);
});

/** O comando que a restauração roda no container, sobre pastas temporárias. */
function inContainer(/** @type {Record<string, string>} */ source) {
  const dirs = sandbox();
  const command = readmeBlock('README.md', 'restore').match(/-c \\\n +'([^']+)'/)?.[1];
  assert.ok(command, 'comando do container não encontrado');
  const volumes = { backup: path.join(dirs.root, 'origem'), data: path.join(dirs.root, 'volume') };
  fs.mkdirSync(volumes.backup);
  fs.mkdirSync(volumes.data);
  for (const [file, text] of Object.entries(source)) {
    fs.writeFileSync(path.join(volumes.backup, file), text);
  }
  fs.writeFileSync(path.join(volumes.data, 'atual'), 'do usuário');
  fs.writeFileSync(path.join(dirs.bin, 'chown'), '#!/bin/sh\n', { mode: 0o755 });
  const script = command.replace(/\/(backup|data)\b/g,
    (_, name) => volumes[/** @type {'backup' | 'data'} */ (name)]);
  const result = spawnSync('sh', ['-c', script], { encoding: 'utf8',
    env: { PATH: `${dirs.bin}:${process.env['PATH']}` } });
  return { status: result.status, files: fs.readdirSync(volumes.data) };
}

test('o container não apaga o volume quando /backup está vazio', () => {
  const { status, files } = inContainer({});
  assert.notEqual(status, 0);
  assert.deepEqual(files, ['atual']);
});

test('o container troca o conteúdo do volume pelo do backup', () => {
  const { status, files } = inContainer({ db: 'dados' });
  assert.equal(status, 0);
  assert.deepEqual(files, ['db']);
});
