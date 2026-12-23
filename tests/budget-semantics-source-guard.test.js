'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const READ_PATHS = ['actual', 'daemon', 'web', 'email', 'lib', 'orchestration', 'scripts', 'tools'];

// `scripts/` e `tools/` entraram depois: dois scripts de manutenção liam
// `reflect_budgets` por SQL direto e, em Envelope, leriam a tabela errada em
// silêncio. A allowlist é por CAMINHO, não por padrão, e tem exatamente dois
// donos: a fronteira semântica e o orquestrador da migração — que faz o
// fingerprint SHA-256 das DUAS tabelas por design, para provar que a cópia
// preservou o planejamento Tracking.
const ALLOWED = new Set([
  path.join('actual', 'budget-semantics.js'),
  path.join('scripts', 'envelope-migration.js'),
]);

function sourceFiles() {
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push({ rel: path.relative(ROOT, full), src: fs.readFileSync(full, 'utf8') });
    }
  };
  for (const dir of READ_PATHS) walk(path.join(ROOT, dir));
  return files;
}

function withoutComments(source) {
  return source.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

test('guardião: SQL físico de orçamento fica restrito à fronteira semântica', () => {
  const offenders = sourceFiles()
    .filter(file => !ALLOWED.has(file.rel))
    .filter(file => /(?:reflect_budgets|zero_budgets)/.test(withoutComments(file.src)))
    .map(file => file.rel);
  assert.deepEqual(offenders, [],
    `acesso direto às tabelas fora da allowlist (${[...ALLOWED].join(', ')}): ${offenders.join(', ')}`);
});

test('guardião: spent > budgeted tem allowlist explícita e não orienta Envelope', () => {
  const matches = [];
  for (const file of sourceFiles()) {
    const src = withoutComments(file.src);
    for (const [index, line] of src.split('\n').entries()) {
      if (/\b(?:c\.)?spent\s*>\s*(?:c\.)?budgeted(?=\s*(?:[;),?]|$))/.test(line)) {
        matches.push(`${file.rel}:${index + 1}`);
      }
    }
  }
  assert.deepEqual(matches.map(value => value.split(':')[0]), ['web/plano-model.js'],
    'comparação de gasto contra meta apareceu fora da leitura Tracking allowlisted');
  const model = fs.readFileSync(path.join(ROOT, 'web', 'plano-model.js'), 'utf8');
  assert.match(model, /categoryBudgetView\(category, 'tracking'\)/);
  const plano = fs.readFileSync(path.join(ROOT, 'web', 'plano.js'), 'utf8');
  assert.match(plano, /const isEnvelope = ctx\.budgetMode === 'envelope'/);
  assert.match(plano, /isEnvelope\s+\? _envelopeLine\(/);
  assert.match(plano, /PlanoModel\.categoryBudgetView\(c, 'envelope'\)/);
});
