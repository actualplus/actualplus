#!/usr/bin/env node
'use strict';
// @ts-check
// Catraca das regras próprias de lint (scripts/lint/ap-plugin.mjs), no modelo de
// scripts/typecheck-catraca.js: contagem congelada por arquivo e por regra,
// arquivo que piora reprova e arquivo que melhora obriga a baixar o número.
//
//   (sem flag)  falha se algum arquivo/regra piorou ou melhorou sem baixar o número
//   --update    grava a contagem atual (só se nada piorou)
//   --init      cria o baseline do zero (uma vez)

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const REGRAS = ['catch-mudo', 'dia-utc', 'escrita-direta', 'html-sem-escape', 'innerhtml', 'leitura-direta', 'mapa-objeto', 'por-nome', 'relogio'];
const DIRS_PRODUTO = ['web', 'daemon', 'actual', 'lib', 'email', 'orchestration', 'pluggy', 'integrations'];

/**
 * @typedef {{status: number|null, stdout: string, stderr: string}} ResultadoLint
 * @typedef {{codigo: 0|1, mensagem: string}} Veredito
 * @typedef {Record<string, Record<string, number>>} Contagem
 * @typedef {{linha: number, coluna: number, mensagem: string}} Ocorrencia
 * @typedef {Record<string, Record<string, Ocorrencia[]>>} Ocorrencias
 * @typedef {{arquivo: string, linha: number, coluna: number, severity: string, codigo: string, mensagem: string}} Diagnostico
 */

/**
 * oxlint mais a regra `html-sem-escape`, que precisa da árvore e dos tipos do
 * TypeScript. Saída do oxlint sem diagnósticos segue como veio, para reprovar.
 * @param {string} root
 */
function rodarLintLocal(root = ROOT) {
  const oxlint = path.join(root, 'node_modules', 'oxlint', 'bin', 'oxlint');
  const r = spawnSync(process.execPath, [oxlint, '.', '--format', 'json'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status === null) return r;
  let dados;
  try {
    dados = JSON.parse(r.stdout);
  } catch {
    return r;
  }
  if (!Array.isArray(dados?.diagnostics)) return r;
  const { analisar } = require('./lint/html-escape.js');
  dados.diagnostics.push(...analisar(root));
  return { ...r, stdout: JSON.stringify(dados) };
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function arquivosJs(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entrada.name === 'node_modules' || entrada.name === '.git') continue;
    const p = path.join(dir, entrada.name);
    if (entrada.isDirectory()) out.push(...arquivosJs(p));
    else if (/\.(?:c|m)?js$/.test(entrada.name)) out.push(p);
  }
  return out;
}

/**
 * Exceção só com o comentário próprio e com motivo; esconder regra própria com
 * `eslint-disable`/`oxlint-disable` (ou um disable geral) não vale.
 * @param {string} [root]
 * @returns {string[]}
 */
function validarExcecoes(root = ROOT) {
  const erros = [];
  for (const dir of DIRS_PRODUTO) {
    for (const arquivo of arquivosJs(path.join(root, dir))) {
      const rel = path.relative(root, arquivo).replace(/\\/g, '/');
      const linhas = fs.readFileSync(arquivo, 'utf8').split('\n');
      linhas.forEach((linha, i) => {
        const n = i + 1;
        const idx = linha.indexOf('ap-lint-disable-');
        if (idx >= 0) {
          const texto = linha.slice(idx).replace(/\*\/\s*$/, '').trim();
          const m = texto.match(/^ap-lint-disable-(next-line|line)\s+(\S+)(?:\s+(.*))?$/);
          if (!m) {
            erros.push(`${rel}:${n}: exceção malformada; use // ap-lint-disable-next-line <regra> -- motivo`);
          } else {
            const regra = m[2].replace(/[.,;]+$/, '');
            const resto = (m[3] || '').trim();
            if (!REGRAS.includes(regra)) {
              erros.push(`${rel}:${n}: regra desconhecida em exceção: ${m[2]}`);
            } else if (!resto.startsWith('--') || !resto.slice(2).trim()) {
              erros.push(`${rel}:${n}: exceção para ${regra} sem motivo; use // ap-lint-disable-next-line ${regra} -- motivo`);
            }
          }
        }
        const d = linha.match(/\b(?:eslint|oxlint)-disable(?:-next-line|-line)?\b(.*)$/);
        if (d) {
          const alvo = d[1].split('--')[0].trim().replace(/\*\/\s*$/, '');
          if (!alvo || /(^|[\s,])ap\/[\w-]+/.test(alvo)) {
            erros.push(`${rel}:${n}: exceção de regra própria vai em // ap-lint-disable-next-line <regra> -- motivo (com motivo); disable geral/ap/ não vale`);
          }
        }
      });
    }
  }
  return erros;
}

/**
 * Diagnósticos do oxlint separados entre contagem das regras próprias, erros
 * comuns e erros de exceção. Saída incompleta nunca vira contagem zero: processo
 * que não terminou ou JSON inválido lançam.
 * @param {ResultadoLint} r
 * @returns {{contagem: Contagem, erros: Diagnostico[], excecoes: string[], ocorrencias: Ocorrencias}}
 */
function contarDiagnosticos(r) {
  if (!r || r.status === null) throw new Error(`oxlint não terminou:\n${r?.stderr || ''}`);
  let dados;
  try {
    dados = JSON.parse(r.stdout || '');
  } catch {
    throw new Error(`oxlint falhou sem devolver JSON (status ${r.status}):\n${r.stdout || ''}${r.stderr || ''}`);
  }
  if (!dados || !Array.isArray(dados.diagnostics)) {
    throw new Error(`oxlint devolveu saída sem diagnósticos:\n${r.stdout || ''}${r.stderr || ''}`);
  }
  /** @type {Contagem} */
  const contagem = {};
  /** @type {Diagnostico[]} */
  const erros = [];
  const excecoes = [];
  /** @type {Ocorrencias} */
  const ocorrencias = {};
  for (const d of dados.diagnostics) {
    const arquivo = String(d.filename || '').replace(/\\/g, '/').replace(/^\.\//, '');
    const label = d.labels && d.labels[0] && d.labels[0].span;
    const m = /^ap\((.+)\)$/.exec(d.code || '');
    if (m) {
      if (String(d.message || '').startsWith('Exceção ')) {
        excecoes.push(`${arquivo}:${label?.line ?? 1}: ${d.message}`);
      } else {
        const regra = m[1];
        contagem[arquivo] ||= {};
        contagem[arquivo][regra] = (contagem[arquivo][regra] || 0) + 1;
        ocorrencias[arquivo] ||= {};
        (ocorrencias[arquivo][regra] ||= []).push({
          linha: label?.line ?? 1,
          coluna: label?.column ?? 1,
          mensagem: String(d.message || ''),
        });
      }
      continue;
    }
    erros.push({
      arquivo, linha: label?.line ?? 1, coluna: label?.column ?? 1,
      severity: String(d.severity || 'error'), codigo: String(d.code || 'lint'), mensagem: String(d.message || ''),
    });
  }
  return { contagem, erros, excecoes, ocorrencias };
}

/** @param {string} baseline @param {Contagem} contagem */
function gravar(baseline, contagem) {
  const ordenado = {};
  for (const arquivo of Object.keys(contagem).sort((a, b) => a.localeCompare(b))) {
    const regras = Object.fromEntries(Object.entries(contagem[arquivo])
      .filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)));
    if (Object.keys(regras).length) ordenado[arquivo] = regras;
  }
  const entradas = Object.entries(ordenado)
    .map(([arquivo, regras], i, todas) =>
      `  ${JSON.stringify(arquivo)}: ${JSON.stringify(regras)}${i < todas.length - 1 ? ',' : ''}`);
  const texto = entradas.length ? `{\n${entradas.join('\n')}\n}\n` : '{}\n';
  fs.writeFileSync(baseline, texto);
  return { codigo: /** @type {0} */ (0), mensagem: 'Baseline gravado.' };
}

/** @param {Contagem} atual @param {Contagem} base */
function comparar(atual, base) {
  /** @type {{arquivo: string, regra: string, antes: number, agora: number}[]} */
  const piorou = [];
  /** @type {{arquivo: string, regra: string, antes: number, agora: number}[]} */
  const melhorou = [];
  const arquivos = new Set([...Object.keys(atual), ...Object.keys(base)]);
  for (const arquivo of arquivos) {
    const regras = new Set([...Object.keys(atual[arquivo] || {}), ...Object.keys(base[arquivo] || {})]);
    for (const regra of regras) {
      const agora = atual[arquivo]?.[regra] || 0;
      const antes = base[arquivo]?.[regra] || 0;
      if (agora > antes) piorou.push({ arquivo, regra, antes, agora });
      else if (agora < antes) melhorou.push({ arquivo, regra, antes, agora });
    }
  }
  return { piorou, melhorou };
}

/**
 * @param {object} opcoes
 * @param {string} opcoes.nome
 * @param {string} opcoes.baseline
 * @param {() => ResultadoLint} opcoes.rodarLint
 * @param {string[]} [opcoes.argv]
 * @returns {Veredito}
 */
function executarCatraca({ nome, baseline, rodarLint, argv = [] }) {
  const { contagem, erros, excecoes, ocorrencias } = contarDiagnosticos(rodarLint());
  const comuns = erros.filter(e => e.severity === 'error').map(e =>
    `${e.arquivo}:${e.linha}:${e.coluna} ${e.severity} ${e.codigo}: ${e.mensagem}`);
  const problemas = [...comuns, ...excecoes];
  if (problemas.length) {
    return { codigo: 1, mensagem: `Lint ${nome} falhou:\n  ${problemas.join('\n  ')}` };
  }
  if (argv.includes('--init')) return gravar(baseline, contagem);
  const base = JSON.parse(fs.readFileSync(baseline, 'utf8'));
  const { piorou, melhorou } = comparar(contagem, base);
  if (piorou.length) {
    const linhas = [];
    for (const p of piorou) {
      linhas.push(`${p.arquivo}: ${p.regra} ${p.antes} → ${p.agora}`);
      const lista = [...(ocorrencias[p.arquivo]?.[p.regra] || [])]
        .sort((a, b) => a.linha - b.linha || a.coluna - b.coluna);
      for (const o of lista) {
        linhas.push(`  ${p.arquivo}:${o.linha}:${o.coluna} ${p.regra}: ${o.mensagem}`);
      }
    }
    return { codigo: 1, mensagem: `Lint ${nome} piorou:\n  ${linhas.join('\n  ')}` };
  }
  if (argv.includes('--update')) return gravar(baseline, contagem);
  if (melhorou.length) {
    const linhas = melhorou.map(p => `${p.arquivo}: ${p.regra} ${p.antes} → ${p.agora}`);
    return { codigo: 1,
      mensagem: `Lint ${nome}: menos ocorrências que o baseline — baixe com --update:\n  ${linhas.join('\n  ')}` };
  }
  const total = Object.values(contagem)
    .reduce((s, porRegra) => s + Object.values(porRegra).reduce((a, n) => a + n, 0), 0);
  return { codigo: 0, mensagem: `Lint ${nome}: ${total} ocorrência(s) herdada(s), nenhuma nova.` };
}

/** @param {{nome?: string, baseline?: string}} [t] */
function principal({ nome = 'regras próprias', baseline = path.join(__dirname, 'lint-baseline.json') } = {}) {
  const argv = process.argv.slice(2);
  const invalidas = validarExcecoes();
  const veredito = invalidas.length
    ? { codigo: /** @type {1} */ (1), mensagem: `Exceções de lint inválidas:\n  ${invalidas.join('\n  ')}` }
    : executarCatraca({ nome, baseline, rodarLint: () => rodarLintLocal(), argv });
  (veredito.codigo ? process.stderr : process.stdout).write(`${veredito.mensagem}\n`);
  process.exitCode = veredito.codigo;
}

if (require.main === module) principal();

module.exports = { executarCatraca, principal, contarDiagnosticos, validarExcecoes, rodarLintLocal };
