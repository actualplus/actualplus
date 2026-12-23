'use strict';
// @ts-check
const fs = require('fs');
const path = require('path');

const DEPLOYED_VERSION = path.join(__dirname, '..', '.deployed-version');
const VERSION_PATTERN = /^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/;
const DEFAULT_READ = fs.readFileSync;

/**
 * Versão publicada: o deploy grava `.deployed-version` (tag sem o `v`) antes
 * de reiniciar. Sem marcador legível ou válido, vale a versão do pacote.
 * @param {(file: string, encoding: 'utf8') => string} read
 * @returns {string}
 */
function _readAppVersion(read) {
  try {
    const version = read(DEPLOYED_VERSION, 'utf8').trim();
    if (VERSION_PATTERN.test(version)) return version;
  } catch { /* instalações sem marcador usam a versão do pacote */ }
  return require('../package.json').version;
}

/** @type {string|null} */
let _appVersionCache = null;

/**
 * A versão do processo é fixada na primeira leitura padrão: o deploy regrava o
 * marcador antes do reinício, e o processo antigo não pode anunciar a nova.
 * Leitor injetado (testes) não usa nem altera o valor guardado.
 * @param {(file: string, encoding: 'utf8') => string} [read]
 * @returns {string}
 */
function appVersion(read = fs.readFileSync) {
  if (read === DEFAULT_READ) {
    if (_appVersionCache === null) _appVersionCache = _readAppVersion(read);
    return _appVersionCache;
  }
  return _readAppVersion(read);
}

/**
 * O deploy registra o commit sem exigir bump de versão. O token dos assets
 * cobre instalações sem esse arquivo e alterações de conteúdo no mesmo commit.
 * @param {string} assetToken
 * @param {(file: string, encoding: 'utf8') => string} [read]
 * @returns {string}
 */
function serverBuild(assetToken, read = fs.readFileSync) {
  try {
    const revision = read(path.join(__dirname, '..', '.deployed-revision'), 'utf8').trim();
    if (/^[a-f0-9]{40,64}$/.test(revision)) return `${assetToken}:${revision}`;
  } catch { /* instalações sem marcador usam o conteúdo dos assets */ }
  return assetToken;
}

// Congela a versão no arranque do processo que carrega este módulo.
appVersion();

module.exports = { serverBuild, appVersion };
