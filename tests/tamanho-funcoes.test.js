'use strict';
// Catraca do limite de 100 linhas por função. As funções que já passavam do
// limite quando a regra entrou estão listadas com o tamanho da época: nenhuma
// pode crescer, função nova nasce dentro do limite, e quem encolher para ≤100
// sai da lista. A lista só diminui.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const LIMITE = 100;
const DIRS = /^(actual|config|daemon|email|integrations|lib|orchestration|pluggy|scripts|web)\//;

/**
 * Funções declaradas na coluna 0 (`function x(` / `async function x(`), do
 * cabeçalho até a primeira `}` na coluna 0. É a forma de todo módulo do repo.
 * @returns {Record<string, number>}
 */
function medir() {
  const arquivos = execFileSync('git', ['ls-files', '*.js'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(f => DIRS.test(f) || f === 'sync.js');
  /** @type {Record<string, number>} */
  const grandes = {};
  for (const arquivo of arquivos) {
    const linhas = fs.readFileSync(path.join(ROOT, arquivo), 'utf8').split('\n');
    let inicio = -1;
    let nome = '';
    linhas.forEach((linha, i) => {
      const m = linha.match(/^(?:async )?function\s+([\w$]+)/);
      if (m && inicio < 0) { inicio = i; nome = m[1]; }
      if (inicio >= 0 && linha.startsWith('}')) {
        const tamanho = i - inicio + 1;
        if (tamanho > LIMITE) grandes[`${arquivo} ${nome}`] = tamanho;
        inicio = -1;
      }
    });
  }
  return grandes;
}

const HERDADAS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'funcoes-grandes.json'), 'utf8'));

test('nenhuma função nova passa de 100 linhas, e as herdadas não crescem', () => {
  const atual = medir();
  const problemas = [];
  for (const [chave, tamanho] of Object.entries(atual)) {
    const antes = HERDADAS[chave];
    if (antes === undefined) problemas.push(`${chave}: ${tamanho} linhas (limite ${LIMITE})`);
    else if (tamanho > antes) problemas.push(`${chave}: cresceu de ${antes} para ${tamanho} linhas`);
  }
  assert.deepEqual(problemas, [], 'quebre a função em partes menores');
});

test('função herdada que encolheu para o limite (ou sumiu) sai da lista', () => {
  const atual = medir();
  const sobra = Object.keys(HERDADAS).filter(chave => atual[chave] === undefined);
  assert.deepEqual(sobra, [], 'remova de tests/fixtures/funcoes-grandes.json');
});
