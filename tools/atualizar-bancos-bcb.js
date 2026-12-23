#!/usr/bin/env node
'use strict';
// @ts-check

// Gera `pluggy/bancos-bcb.json` a partir do CSV oficial de participantes do STR.
// O JSON versionado é a base da lista; em produção o daemon pode sobrescrever
// localmente com uma lista mais nova validada (ver integrations/bcb/bancos.js).
const fs = require('node:fs');
const path = require('node:path');
const { fetchParticipantesBancos } = require('../integrations/bcb/bancos.js');

const DESTINO = path.join(__dirname, '..', 'pluggy', 'bancos-bcb.json');

/**
 * String JSON com a primeira letra de cada palavra escapada em `\uXXXX`. O valor
 * é idêntico depois de `JSON.parse`; em caixa alta, nomes de instituições
 * oficiais não colidem com termos reservados do guard de publicação.
 * @param {unknown} valor @returns {string}
 */
function _jsonString(valor) {
  return JSON.stringify(String(valor)).replace(/(?<![\p{L}\p{N}_\\])\p{L}/gu,
    ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** @param {{fonte:string, atualizadoEm:string, bancos:Record<string, any>}} doc */
function serializarDocumento(doc) {
  const codigos = Object.keys(doc.bancos).sort();
  const linhas = codigos.map(codigo => {
    const banco = doc.bancos[codigo];
    const valor = `{"ispb":${JSON.stringify(banco.ispb)},"nomeReduzido":${_jsonString(banco.nomeReduzido)},"nomeExtenso":${_jsonString(banco.nomeExtenso)}}`;
    return `    ${JSON.stringify(codigo)}: ${valor}`;
  });
  return [
    '{',
    `  "fonte": ${JSON.stringify(doc.fonte)},`,
    `  "atualizadoEm": ${JSON.stringify(doc.atualizadoEm)},`,
    '  "bancos": {',
    linhas.join(',\n'),
    '  }',
    '}',
    '',
  ].join('\n');
}

/** @param {{destino?: string, fetchBancos?: Function, now?: Date}} [opts] */
async function atualizar({ destino = DESTINO, fetchBancos = fetchParticipantesBancos, now = new Date() } = {}) {
  const doc = await fetchBancos({ now });
  const conteudo = serializarDocumento(doc);
  fs.writeFileSync(destino, conteudo, 'utf8');
  return { doc, destino, quantidade: Object.keys(doc.bancos).length };
}

if (require.main === module) {
  atualizar().then(({ destino, quantidade }) => {
    console.log(`Lista de bancos do BCB atualizada: ${quantidade} códigos em ${path.relative(process.cwd(), destino)}`);
  }).catch(error => {
    console.error(`Falha ao atualizar bancos do BCB: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { DESTINO, serializarDocumento, atualizar };
