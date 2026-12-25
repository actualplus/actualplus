'use strict';
// @ts-check
// Catraca de erros do `tsc` por arquivo, comum às travas de typecheck: arquivo
// que piora reprova, e arquivo que melhora obriga a baixar o número do baseline.
//
//   (sem flag)  falha se algum arquivo piorou ou melhorou sem baixar o número
//   --update    grava a contagem atual (só se nada piorou)
//   --init      cria o baseline do zero (uma vez)

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/**
 * @typedef {{status: number|null, stdout: string, stderr: string}} ResultadoTsc
 * @typedef {{codigo: 0|1, mensagem: string}} Veredito
 */

/** @param {string[]} args @returns {ResultadoTsc} */
function rodarTscLocal(args) {
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  return spawnSync(process.execPath, [tsc, ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Erros por arquivo. Saída incompleta nunca vira contagem: processo que não
 * terminou, erro sem arquivo (configuração) ou falha sem erro listado lançam.
 * @param {ResultadoTsc} r
 * @returns {Record<string, number>}
 */
function contarErros(r) {
  /** @type {Record<string, number>} */
  const porArquivo = {};
  for (const linha of (r.stdout || '').split('\n')) {
    const m = linha.match(/^([^(\s]+)\(\d+,\d+\): error TS\d+/);
    if (m) porArquivo[m[1]] = (porArquivo[m[1]] || 0) + 1;
  }
  const incompleta = r.status === null || /^error TS\d+/m.test(r.stdout || '')
    || (r.status !== 0 && Object.keys(porArquivo).length === 0);
  if (incompleta) {
    throw new Error(`tsc falhou sem listar todos os erros por arquivo:\n${r.stdout}${r.stderr}`);
  }
  return porArquivo;
}

/** @param {string} baseline @param {Record<string, number>} contagem @returns {Veredito} */
function gravar(baseline, contagem) {
  const ordenado = Object.fromEntries(
    Object.entries(contagem).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(baseline, JSON.stringify(ordenado, null, 2) + '\n');
  return { codigo: 0, mensagem: 'Baseline gravado.' };
}

/** @param {Record<string, number>} atual @param {Record<string, number>} base */
function comparar(atual, base) {
  /** @type {string[]} */
  const piorou = [];
  /** @type {string[]} */
  const melhorou = [];
  for (const arquivo of new Set([...Object.keys(atual), ...Object.keys(base)])) {
    const agora = atual[arquivo] || 0;
    const antes = base[arquivo] || 0;
    if (agora > antes) piorou.push(`${arquivo}: ${antes} → ${agora}`);
    else if (agora < antes) melhorou.push(`${arquivo}: ${antes} → ${agora}`);
  }
  return { piorou, melhorou };
}

/**
 * @param {object} opcoes
 * @param {string} opcoes.nome  o que está sendo checado, para as mensagens
 * @param {string} opcoes.baseline  caminho do JSON com a contagem por arquivo
 * @param {() => ResultadoTsc} opcoes.rodarTsc
 * @param {(arquivo: string) => boolean} [opcoes.contar]  perímetro; padrão: todos
 * @param {string[]} [opcoes.argv]
 * @returns {Veredito}
 */
function executarCatraca({ nome, baseline, rodarTsc, contar = () => true, argv = [] }) {
  const atual = Object.fromEntries(
    Object.entries(contarErros(rodarTsc())).filter(([arquivo]) => contar(arquivo)));
  if (argv.includes('--init')) return gravar(baseline, atual);
  const { piorou, melhorou } = comparar(atual, JSON.parse(fs.readFileSync(baseline, 'utf8')));
  if (piorou.length) {
    return { codigo: 1, mensagem: `Typecheck ${nome} piorou:\n  ${piorou.join('\n  ')}` };
  }
  if (argv.includes('--update')) return gravar(baseline, atual);
  if (melhorou.length) {
    const lista = melhorou.join('\n  ');
    return { codigo: 1,
      mensagem: `Typecheck ${nome}: menos erros que o baseline — baixe com --update:\n  ${lista}` };
  }
  const total = Object.values(atual).reduce((s, n) => s + n, 0);
  return { codigo: 0, mensagem: `Typecheck ${nome}: ${total} erro(s) herdado(s), nenhum novo.` };
}

/**
 * Ponto de entrada de uma trava: roda o `tsc` do repositório, imprime o
 * veredito e sai com o código dele.
 * @param {{nome: string, baseline: string, tscArgs: string[],
 *   contar?: (arquivo: string) => boolean}} trava
 */
function principal({ tscArgs, ...trava }) {
  const { codigo, mensagem } = executarCatraca({
    ...trava, rodarTsc: () => rodarTscLocal(tscArgs), argv: process.argv.slice(2),
  });
  (codigo ? process.stderr : process.stdout).write(`${mensagem}\n`);
  if (codigo) {
    process.stderr.write(`Para ver os erros: npx tsc ${tscArgs.join(' ')}\n`);
  }
  process.exitCode = codigo;
}

module.exports = { executarCatraca, principal };
