'use strict';
// @ts-check
// pluggy/compe.js — nome do banco pelo código COMPE que abre `bankData.transferNumber`
// ("104/0001/12345-6"). A fonte dos nomes é a lista oficial de participantes do
// STR do BCB (versionada em `pluggy/bancos-bcb.json`, com cache local que
// prevalece quando o daemon baixa uma lista mais nova e válida). Código fora da
// lista não vira nome.

const { bancosBcbStore } = require('../lib/bancos-bcb.js');
const { validarBancos } = require('../integrations/bcb/bancos.js');
const versionado = require('./bancos-bcb.json');

const CONECTORES = new Set([
  'A', 'AS', 'O', 'OS', 'DE', 'DO', 'DA', 'DOS', 'DAS', 'E', 'EM',
  'NA', 'NO', 'NAS', 'NOS', 'PARA', 'COM',
]);
/** Siglas financeiras/marcas que têm vogal e não podem virar título comum. */
const SIGLAS = new Set([
  'CTVM', 'DTVM', 'CCTVM', 'CCVM', 'BTG', 'XP', 'BRB', 'C6', 'CFI', 'SCFI',
  'BNDES', 'UBS', 'ICBC', 'CEF', 'ABC', 'IP',
]);
const SUFIXOS = [
  /\s*-\s*IP$/i,
  /\s+IP\s+LTDA\.?$/i,
  /\s+LTDA\.?$/i,
  /\s+S\/A$/i,
  /\s+S\.A\.?$/i,
];

/** @param {string} texto @returns {string} */
function _limparSufixos(texto) {
  let atual = texto.trim();
  for (let iter = 0; iter < 6; iter++) {
    let mudou = false;
    for (const re of SUFIXOS) {
      const novo = atual.replace(re, '').trim();
      if (novo !== atual) { atual = novo; mudou = true; }
    }
    if (!mudou) break;
  }
  return atual;
}

/** @param {string} limpo @returns {boolean} */
function _ehSigla(limpo) {
  if (/\d/.test(limpo) || SIGLAS.has(limpo)) return true;
  return limpo.length >= 2 && limpo.length <= 5 && !/[AEIOUÁÉÍÓÚÂÊÔÃÕÀ]/i.test(limpo);
}

/** @param {string} palavra @returns {string} */
function _capitalizar(palavra) {
  const minuscula = palavra.toLocaleLowerCase('pt-BR');
  const indice = minuscula.search(/[a-zà-ÿ]/i);
  if (indice < 0) return palavra;
  return minuscula.slice(0, indice) + minuscula[indice].toLocaleUpperCase('pt-BR')
    + minuscula.slice(indice + 1);
}

/**
 * Nome legível de um `nomeReduzido` do BCB: expande `BCO`, remove os sufixos
 * societários pedidos e aplica caixa de título preservando siglas.
 * @param {unknown} nomeReduzido
 * @returns {string}
 */
function nomeLegivel(nomeReduzido) {
  if (typeof nomeReduzido !== 'string') return '';
  let texto = _limparSufixos(nomeReduzido.replace(/\s+/g, ' ').trim());
  texto = texto.replace(/\bBCO\.?(?=\s|$)/gi, 'BANCO');
  let primeira = true;
  const tokens = texto.split(' ').map(token => {
    if (!token || token === '-') return token;
    const limpo = token.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').toUpperCase();
    if (!limpo) return token;
    if (_ehSigla(limpo)) { primeira = false; return token.toUpperCase(); }
    if (!primeira && CONECTORES.has(limpo)) {
      primeira = false;
      return token.toLocaleLowerCase('pt-BR');
    }
    primeira = false;
    return token.split('-').map(parte => (parte ? _capitalizar(parte) : '')).join('-');
  });
  return tokens.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Lista vigente: a última lista validada em cache local prevalece sobre a
 * versionada no repositório; cache ausente/inválido usa a versionada.
 * @returns {Record<string, {ispb:string, nomeReduzido:string, nomeExtenso:string}>}
 */
function _bancosEfetivos() {
  const cache = bancosBcbStore.read();
  if (cache?.bancos && Object.keys(cache.bancos).length > 0) {
    try { return validarBancos(cache.bancos); } catch { /* cache inválido: usa versionada */ }
  }
  return validarBancos(versionado.bancos);
}

/** @param {unknown} codigo código COMPE (3 dígitos) @returns {string|null} */
function bancoPorCompe(codigo) {
  const chave = String(codigo ?? '').trim();
  if (!/^\d{3}$/.test(chave)) return null;
  const banco = _bancosEfetivos()[chave];
  const nome = banco ? nomeLegivel(banco.nomeReduzido) : '';
  return nome || null;
}

/** @param {any} conta conta crua da API @returns {string|null} */
function bancoDaConta(conta) {
  const codigo = /^\s*(\d{3})\//.exec(String(conta?.bankData?.transferNumber ?? ''))?.[1];
  return codigo ? bancoPorCompe(codigo) : null;
}

/** Identidade única das contas de `financialRelationships`: um só banco válido.
 * @param {any} identidade @returns {{codigo:string|null, nome:string|null}} */
function _instituicaoDaIdentidade(identidade) {
  const contas = identidade?.financialRelationships?.accounts;
  if (!Array.isArray(contas)) return { codigo: null, nome: null };
  /** @type {Map<string, string>} */
  const porCodigo = new Map();
  const nomes = new Set();
  for (const conta of contas) {
    const codigo = String(conta?.compeCode ?? '').trim();
    if (!/^\d{3}$/.test(codigo)) continue;
    const nome = bancoPorCompe(codigo);
    if (!nome) continue;
    porCodigo.set(codigo, nome);
    nomes.add(nome);
    if (nomes.size > 1) return { codigo: null, nome: null };
  }
  if (nomes.size !== 1) return { codigo: null, nome: null };
  return { codigo: porCodigo.size === 1 ? [...porCodigo.keys()][0] : null, nome: [...nomes][0] };
}

/**
 * Código COMPE único pelas contas de `financialRelationships` de GET /identity.
 * Lê exclusivamente `compeCode` (nenhum nome, documento, contato ou número de
 * conta — mesma allowlist de privacidade de `actual/identity.js`). Códigos fora
 * da tabela são ignorados; dois bancos diferentes ou nenhum válido não viram código.
 * @param {any} identidade payload cru de GET /identity
 * @returns {string|null}
 */
function compeDaIdentidade(identidade) {
  return _instituicaoDaIdentidade(identidade).codigo;
}

/**
 * Instituição única pelas contas de `financialRelationships` de GET /identity.
 * @param {any} identidade payload cru de GET /identity
 * @returns {string|null}
 */
function bancoDaIdentidade(identidade) {
  return _instituicaoDaIdentidade(identidade).nome;
}

/** @param {PluggyConexao|undefined} entrada @returns {string} */
function compeGravado(entrada) {
  const codigo = typeof entrada?.bancoIdentidadeCompe === 'string'
    ? entrada.bancoIdentidadeCompe.trim() : '';
  return /^\d{3}$/.test(codigo) ? codigo : '';
}

/**
 * Nome atual da instituição gravada na conexão: o código COMPE em cache resolve
 * pelo catálogo vigente; sem código (ou fora do catálogo), vale o nome gravado.
 * @param {PluggyConexao|undefined} entrada @returns {string}
 */
function bancoIdentidadeAtual(entrada) {
  const compe = compeGravado(entrada);
  const atual = compe ? bancoPorCompe(compe) : null;
  if (atual) return atual;
  return typeof entrada?.bancoIdentidade === 'string' ? entrada.bancoIdentidade.trim() : '';
}

module.exports = {
  bancoDaConta, bancoPorCompe, compeDaIdentidade, bancoDaIdentidade, nomeLegivel,
  compeGravado, bancoIdentidadeAtual,
};
