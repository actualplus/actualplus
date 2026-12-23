#!/usr/bin/env node
'use strict';
// @ts-check
// Typecheck do frontend (`web/`) com catraca por arquivo.
//
//   node scripts/typecheck-web.js            # falha se algum arquivo piorou
//   node scripts/typecheck-web.js --update   # grava a contagem atual (só se nada piorou)
//   node scripts/typecheck-web.js --init     # cria o baseline do zero (uma vez)
//
// O web/ entrou no typecheck com erros herdados — quase todos narrowing de DOM
// (`Element` onde o código usa `.value`) e overloads do Chart.js. Consertar tudo
// de uma vez mexeria em toda página. A catraca trava o que existe: arquivo novo
// entra limpo, e arquivo que melhora obriga a baixar o número aqui.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'typecheck-web-baseline.json');

/** @returns {Record<string, number>} */
function contarErros() {
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const r = spawnSync(process.execPath, [tsc, '-p', 'jsconfig.web.json', '--noEmit'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  /** @type {Record<string, number>} */
  const porArquivo = {};
  for (const linha of r.stdout.split('\n')) {
    const m = linha.match(/^([^(\s]+)\(\d+,\d+\): error TS\d+/);
    if (m) porArquivo[m[1]] = (porArquivo[m[1]] || 0) + 1;
  }
  if (r.status !== 0 && Object.keys(porArquivo).length === 0) {
    throw new Error(`tsc falhou sem listar erros:\n${r.stdout}${r.stderr}`);
  }
  return porArquivo;
}

/** @param {Record<string, number>} contagem */
function _gravar(contagem) {
  const ordenado = Object.fromEntries(Object.entries(contagem).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(BASELINE, JSON.stringify(ordenado, null, 2) + '\n');
  process.stdout.write('Baseline gravado.\n');
}

function main() {
  const atual = contarErros();
  if (process.argv.includes('--init')) {
    _gravar(atual);
    return 0;
  }
  const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const piorou = [];
  const melhorou = [];
  for (const arquivo of new Set([...Object.keys(atual), ...Object.keys(base)])) {
    const agora = atual[arquivo] || 0;
    const antes = base[arquivo] || 0;
    if (agora > antes) piorou.push(`${arquivo}: ${antes} → ${agora}`);
    else if (agora < antes) melhorou.push(`${arquivo}: ${antes} → ${agora}`);
  }
  if (piorou.length) {
    process.stderr.write(`Typecheck do web/ piorou (rode npx tsc -p jsconfig.web.json --noEmit):\n  ${piorou.join('\n  ')}\n`);
    return 1;
  }
  if (process.argv.includes('--update')) {
    _gravar(atual);
    return 0;
  }
  if (melhorou.length) {
    process.stderr.write(`Menos erros que o baseline — baixe a catraca com --update:\n  ${melhorou.join('\n  ')}\n`);
    return 1;
  }
  const total = Object.values(atual).reduce((s, n) => s + n, 0);
  process.stdout.write(`Typecheck do web/: ${total} erro(s) herdado(s), nenhum novo.\n`);
  return 0;
}

process.exit(main());
