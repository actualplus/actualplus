'use strict';
require('./_setup');
// .dockerignore é allowlist: tudo que o daemon carrega precisa estar liberado, e
// nada de dado local (openfinance/, .qa-scratch/, estado de agentes) pode estar.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function allowlist() {
  const lines = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8')
    .split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  assert.equal(lines[0], '*', 'a primeira regra tem que excluir tudo');
  return lines.filter(l => l.startsWith('!')).map(l => l.slice(1));
}

/** @param {string[]} allowed @param {string} rel */
function included(allowed, rel) {
  return allowed.some(a => (a.endsWith('/') ? rel.startsWith(a) : rel === a));
}

/** Arquivos locais alcançados por require() a partir das entradas do container. */
function requireGraph(entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const [, spec] of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      let target = path.resolve(path.dirname(file), spec);
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.js');
      else if (!fs.existsSync(target) && fs.existsSync(`${target}.js`)) target = `${target}.js`;
      if (fs.existsSync(target) && /\.(js|json)$/.test(target)) queue.push(target);
    }
  }
  return [...seen].map(f => path.relative(ROOT, f));
}

test('todo módulo que o daemon carrega entra na imagem', () => {
  const allowed = allowlist();
  const entries = ['sync.js', 'scripts/chart-runner.js']
    .map(f => path.join(ROOT, f));
  const missing = requireGraph(entries).filter(rel => !included(allowed, rel));
  assert.deepEqual(missing, []);
});

test('todo asset servido pelo frontend entra na imagem', () => {
  const allowed = allowlist();
  const { _STATIC_MAP } = require('../daemon/http.js');
  const missing = Object.values(_STATIC_MAP)
    .map(([, file]) => path.relative(ROOT, file))
    .filter(rel => !included(allowed, rel));
  assert.deepEqual(missing, []);
});

test('catálogos de idioma entram na imagem e inventário de desenvolvimento fica fora', () => {
  const allowed = allowlist();
  assert.equal(included(allowed, 'locales/en/common.json'), true);
  assert.equal(included(allowed, 'locales/pt-BR/common.json'), true);
  assert.equal(included(allowed, 'locales/en-tars/dashboard.json'), true);
  assert.equal(included(allowed, 'locales/pt-BR-tars/dashboard.json'), true);
  assert.equal(included(allowed, 'locales/inventory.json'), false);
});

test('migrações do banco entram na imagem', () => {
  const allowed = allowlist();
  const dir = path.join(ROOT, 'db', 'migrations');
  const missing = fs.readdirSync(dir).filter(name => !included(allowed, `db/migrations/${name}`));
  assert.deepEqual(missing, []);
});

test('dado local e material de desenvolvimento ficam fora', () => {
  const allowed = allowlist();
  for (const rel of [
    'openfinance/banco/item/2026-01/transactions.json', '.qa-scratch/a.png', '.claude/settings.local.json',
    'tests/x.test.js', 'tools/qa-visual.js', 'docs/x.md', 'CLAUDE.md', 'PLAN.md', '.env',
    'coverage/lcov.info', 'privado', 'scratchpad/x', '.worktrees/x/sync.js', 'assets/screenshots/x.png',
  ]) {
    assert.equal(included(allowed, rel), false, rel);
  }
  const ignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8');
  for (const pattern of ['**/*.sqlite', '**/*.db', '**/.env']) assert.match(ignore, new RegExp(pattern.replace(/\*/g, '\\*').replace(/\./g, '\\.')));
});

test('a pasta de backup do README não entra no git nem no contexto do build', () => {
  const allowed = allowlist();
  for (const rel of ['backup-20260101-120000/actualplus/parameters.json',
    'backup-before-restore-20260101-120000/actual/server-files/account.sqlite']) {
    assert.equal(included(allowed, rel), false, rel);
    const ignored = spawnSync('git', ['check-ignore', '--no-index', '-q', rel], { cwd: ROOT });
    assert.equal(ignored.status, 0, rel);
  }
});

test('README em português e em inglês têm os mesmos comandos de backup e restauração', () => {
  const block = (/** @type {string} */ file, /** @type {string} */ name) => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const match = text.match(new RegExp(`<!-- readme:${name} -->\\n *\`\`\`bash\\n([\\s\\S]*?)\`\`\``));
    assert.ok(match, `${file}: bloco ${name}`);
    return match[1];
  };
  for (const name of ['backup', 'restore']) {
    assert.equal(block('README.en.md', name), block('README.md', name), name);
  }
});
