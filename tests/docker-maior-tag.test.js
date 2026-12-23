// @ts-check
'use strict';
// O job de publicação só move `latest` quando a tag da execução é a maior do
// repositório remoto; aqui o script roda contra um remoto git de verdade.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'docker-maior-tag.sh');

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

/**
 * Cria um clone cujo `origin` tem as tags dadas e roda o script nele.
 * @param {string[]} tags
 * @param {string} tag
 */
function run(tags, tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maior-tag-'));
  const origin = path.join(root, 'origin');
  const clone = path.join(root, 'clone');
  fs.mkdirSync(origin);
  git(origin, 'init', '--quiet');
  git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'base');
  for (const name of tags) git(origin, 'tag', '-a', name, '-m', name);
  git(root, 'clone', '--quiet', '--no-tags', origin, clone);
  return spawnSync('bash', [SCRIPT, tag], { cwd: clone, encoding: 'utf8' });
}

const TAGS = ['v2026.9.30', 'v2026.12.22.4', 'v2026.12.23'];

test('a maior tag leva latest', () => {
  const result = run(TAGS, 'v2026.12.23');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'latest=true\n');
});

test('uma tag menor não leva latest', () => {
  for (const tag of ['v2026.12.22.4', 'v2026.9.30']) {
    const result = run(TAGS, tag);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'latest=false\n', tag);
  }
});

test('o sufixo .N é maior que a mesma data sem sufixo, em ordem numérica', () => {
  const tags = [...TAGS, 'v2026.12.23.2', 'v2026.12.23.10'];
  assert.equal(run(tags, 'v2026.12.23.10').stdout, 'latest=true\n');
  assert.equal(run(tags, 'v2026.12.23.2').stdout, 'latest=false\n');
  assert.equal(run(tags, 'v2026.12.23').stdout, 'latest=false\n');
});

test('lista vazia falha sem decidir latest', () => {
  const result = run(['v1.0.0'], 'v2026.12.23');
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /nenhuma tag v20/);
});

test('falha ao listar as tags falha sem decidir latest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maior-tag-'));
  git(dir, 'init', '--quiet');
  git(dir, 'remote', 'add', 'origin', path.join(dir, 'nao-existe'));
  const result = spawnSync('bash', [SCRIPT, 'v2026.12.23'], { cwd: dir, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
});

test('o workflow só move latest depois do push da versão e pela maior tag', () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, '..', '.github', 'workflows', 'docker.yml'), 'utf8');
  const push = workflow.indexOf('- name: Build e push');
  const move = workflow.indexOf('- name: Mover latest');
  assert.ok(push > 0 && move > push, 'Mover latest precisa vir depois do Build e push');
  assert.doesNotMatch(workflow.slice(0, move), /:latest\b|value=latest/);
  assert.match(workflow, /flavor: latest=false/);
  assert.match(workflow.slice(move), /scripts\/docker-maior-tag\.sh "\$GITHUB_REF_NAME"/);

  const completa = workflow.indexOf('- name: Build e push da imagem completa');
  const moveCompleta = workflow.indexOf('- name: Mover latest da imagem completa');
  assert.ok(completa > move && moveCompleta > completa, 'a completa parte da imagem já publicada');
  assert.match(workflow.slice(moveCompleta), /scripts\/docker-maior-tag\.sh "\$GITHUB_REF_NAME"/);
});
