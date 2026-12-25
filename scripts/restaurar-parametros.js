#!/usr/bin/env node
'use strict';
// @ts-check
// Restaura o parameters.json de um backup sem apagar as credenciais que o arquivo vivo ainda tem.
// Não lê nem altera o `.env`. Imprime só nomes de campos, nunca valores.
//
// Se o destino de uma credencial atual difere entre a cópia e o arquivo vivo, nada é gravado sem
// a escolha: --par=atual (destino e credencial do arquivo atual) ou --par=copia (destino da cópia,
// credencial em branco).
//
// Uso: node scripts/restaurar-parametros.js <backups/AAAA-MM-DD/parameters.json> [--par=...]

const fs = require('fs');
const { loadParameters, saveParameters, parametersFile } = require('../lib/parameters.js');
const { restaurarSegredos } = require('../lib/segredos-config.js');

/** @param {string[]} args @returns {{origem: string|undefined, escolha?: 'atual'|'copia'}} */
function lerArgumentos(args) {
  /** @type {{origem: string|undefined, escolha?: 'atual'|'copia'}} */
  const saida = { origem: undefined };
  for (const arg of args) {
    if (arg === '--par=atual') saida.escolha = 'atual';
    else if (arg === '--par=copia') saida.escolha = 'copia';
    else if (arg.startsWith('-') || saida.origem) {
      throw new Error('argumento não reconhecido. Nada foi gravado.');
    } else saida.origem = arg;
  }
  return saida;
}

/** @param {{campos: string[], credenciais: string[]}[]} conflitos */
function recusa(conflitos) {
  const linhas = conflitos.map(c =>
    `  - ${c.campos.join(', ')} (credenciais: ${c.credenciais.join(', ')})`);
  return 'estes campos diferem (ou não dá para comparar) entre a cópia e o arquivo atual:\n'
    + `${linhas.join('\n')}\nNada foi gravado. Rode de novo com uma das opções:\n`
    + '  --par=atual  fica com o destino e as credenciais do arquivo atual\n'
    + '  --par=copia  fica com o destino da cópia, com as credenciais em branco para preencher';
}

/** @param {string|undefined} origem @returns {Record<string, any>} */
function lerCopia(origem) {
  if (!origem) throw new Error('informe o parameters.json do backup.');
  const texto = fs.readFileSync(origem, 'utf8');
  // O erro do parser cita trechos do arquivo: não repassar.
  try { return JSON.parse(texto); }
  catch { throw new Error(`${origem} não é JSON válido.`); }
}

function main() {
  const { origem, escolha } = lerArgumentos(process.argv.slice(2));
  const copia = lerCopia(origem);
  const vivo = loadParameters();
  if (!vivo.data && vivo.problem !== 'missing') {
    throw new Error(`${parametersFile()} está ilegível ou inválido e pode ter credenciais. `
      + 'Conserte-o ou mova-o para outro lugar antes de restaurar. Nada foi gravado.');
  }
  const { documento, mantidas, faltantes, conflitos } = restaurarSegredos(
    copia, vivo.data ?? {}, escolha ? { escolha } : {});
  if (!documento) throw new Error(recusa(conflitos));
  saveParameters(documento);
  process.stdout.write(`Restaurado em ${parametersFile()}.\n`);
  if (mantidas.length) {
    process.stdout.write(`Mantidas do arquivo atual: ${mantidas.join(', ')}\n`);
  }
  if (faltantes.length) {
    process.stdout.write(`Faltam (preencha em Configuração): ${faltantes.join(', ')}\n`);
  }
  process.stdout.write('Reinicie o daemon para aplicar.\n');
}

try { main(); }
catch (e) {
  process.stderr.write(`Restauração não feita: ${e instanceof Error ? e.message : e}\n`);
  process.exitCode = 1;
}
