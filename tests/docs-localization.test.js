'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Nomes de variáveis, inclusive as linhas comentadas de exemplo. */
function variableNames(source) {
  return source.split('\n')
    .map(line => line.match(/^#?\s*([A-Z][A-Z0-9_]*)=/))
    .filter(Boolean)
    .map(match => match[1]);
}

/** Variáveis efetivas, sem comentários nem linhas vazias. */
function assignments(source) {
  return source.split('\n')
    .filter(line => /^[A-Z][A-Z0-9_]*=/.test(line))
    .map(line => line.replace(/\s+#.*$/, '').trim());
}

test('the English bootstrap example has exactly the same variables as the Portuguese one', () => {
  const ptNames = variableNames(read('.env.example'));
  const enNames = variableNames(read('.env.example.en'));
  assert.equal(ptNames.length, 9, 'the bootstrap file advertises 9 variables');
  assert.deepEqual(enNames, ptNames);
  assert.deepEqual(assignments(read('.env.example.en')), assignments(read('.env.example')));
});

test('the English README and SETUP use the English bootstrap example', () => {
  assert.match(read('README.en.md'), /cp \.env\.example\.en \.env/);
  assert.match(read('SETUP.en.md'), /cp \.env\.example\.en \.env/);
  assert.match(read('README.en.md'), /\[`\.env\.example\.en`\]\(\.env\.example\.en\)/);
});

test('the English bootstrap example has no Portuguese prose', () => {
  const en = read('.env.example.en');
  assert.doesNotMatch(en, /\b(?:não|para|com|uma|orçamento|configuração|arquivo|senha|servidor)\b/i);
  assert.doesNotMatch(en, /variáveis|usuário|instalação/i);
});
