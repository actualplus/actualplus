#!/usr/bin/env node
'use strict';
// @ts-check
// Junta os fragmentos de `changelog.d/` na seção "Não lançado" do CHANGELOG.md.
//
//   node scripts/changelog-release.js [--dry-run]
//
// Cada PR acrescenta `changelog.d/<data>-<assunto>.md` (só as linhas da mudança, no
// formato do Keep a Changelog) em vez de editar o CHANGELOG.md — o arquivo era o
// ponto de conflito entre PRs paralelos. No release, este script insere os
// fragmentos, em ordem de nome, no topo de "Não lançado" e apaga os arquivos.
// O `README.md` da pasta não é fragmento e fica.
const fs = require('node:fs');
const path = require('node:path');

const MARCADOR = '## [Não lançado]';
const IGNORAR = new Set(['readme.md']);

/** Fragmentos da pasta, em ordem estável de nome. @param {string} dir */
function fragmentosDe(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(nome => nome.endsWith('.md') && !IGNORAR.has(nome.toLowerCase()))
    .sort();
}

/**
 * Junta os fragmentos no CHANGELOG.md (ou só calcula o resultado, com `dryRun`).
 * @param {{root?: string, dryRun?: boolean}} [options]
 */
function juntar({ root = path.join(__dirname, '..'), dryRun = false } = {}) {
  const changelog = path.join(root, 'CHANGELOG.md');
  const pasta = path.join(root, 'changelog.d');
  const nomes = fragmentosDe(pasta);
  if (!nomes.length) return { nomes, alterado: false, texto: fs.readFileSync(changelog, 'utf8') };

  const atual = fs.readFileSync(changelog, 'utf8');
  const inicio = atual.indexOf(MARCADOR);
  if (inicio < 0) throw new Error(`CHANGELOG.md sem a seção "${MARCADOR}"`);
  const divisor = inicio + MARCADOR.length;
  const bloco = nomes
    .map(nome => fs.readFileSync(path.join(pasta, nome), 'utf8').trim())
    .filter(Boolean)
    .join('\n');
  const restante = atual.slice(divisor).replace(/^\n+/, '');
  const texto = `${atual.slice(0, divisor)}\n\n${bloco}\n\n${restante}`;

  if (!dryRun) {
    fs.writeFileSync(changelog, texto);
    for (const nome of nomes) fs.rmSync(path.join(pasta, nome));
  }
  return { nomes, alterado: true, texto };
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  const resultado = juntar({ dryRun });
  if (!resultado.alterado) {
    console.log('changelog: nenhum fragmento em changelog.d/');
  } else if (dryRun) {
    console.log(`changelog: ${resultado.nomes.length} fragmento(s) — --dry-run, nada gravado\n`);
    console.log(resultado.texto);
  } else {
    console.log(`changelog: ${resultado.nomes.length} fragmento(s) juntado(s) em "Não lançado"`);
  }
}

module.exports = { juntar, fragmentosDe, MARCADOR };
