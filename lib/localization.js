// @ts-check
'use strict';
// O sinal de instalação sobrevive à perda do parameters.json. Nenhum idioma
// de navegador substitui uma preferência já gravada.
const fs = require('node:fs');
const path = require('node:path');
const { defaultFor } = require('../config/config-schema.js');
const { openDatabase } = require('./db.js');
const { isReadOnlyDomain } = require('./escopo-leitura.js');
const { createDocumentStore } = require('./document-store.js');

/** @param {unknown} value @returns {'en'|'pt-BR'|null} */
function configuredLocale(value) {
  if (value === 'pt_BR') return 'pt-BR';
  return value === 'en' || value === 'pt-BR' ? value : null;
}

/** @param {any} doc */
function _installationRecord(doc) {
  if (doc?.version !== 1 || typeof doc.firstAccess !== 'boolean' || !configuredLocale(doc.locale)) {
    throw new TypeError('registro de instalação inválido');
  }
  return doc;
}

/**
 * Registro de instalação (`installation`) no banco do diretório informado.
 * Conexão própria e curta: isto roda no load da config, antes de qualquer store.
 * @template T
 * @param {string} dir
 * @param {(registro: {previous: any, untrusted: boolean, save: (doc: any) => void}) => T} use
 * @returns {T}
 */
function _withInstallation(dir, use) {
  // Aviso direto no stderr: `lib/utils.js` depende da config que está carregando.
  const db = isReadOnlyDomain() ? undefined : openDatabase(path.join(dir, 'actualplus.sqlite'), {
    onWarning: message => process.stderr.write(`${message}\n`),
  });
  try {
    let untrusted = false;
    const documents = createDocumentStore({
      nome: 'installation', versao: 1, padrao: () => undefined, migrar: _installationRecord,
      arquivoLegado: path.join(dir, 'installation.json'), db, onWarning: () => { untrusted = true; },
    });
    const previous = documents.ler();
    return use({ previous, untrusted, save: doc => { if (db) documents.gravar(doc); } });
  } finally { db?.close(); }
}

/** @param {string} dir */
function _entries(dir) {
  try { return fs.readdirSync(dir); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

/**
 * Volume vazio + ausência de credenciais antigas identifica instalação nova.
 * Qualquer evidência anterior ou erro de leitura escolhe recuperação em pt-BR.
 * @param {import('./parameters.js').LoadResult} loaded
 * @param {string} dir
 * @param {boolean} legacyCredentials
 * @returns {{locale: 'en'|'pt-BR', firstAccess: boolean}}
 */
function resolveInstallation(loaded, dir, legacyCredentials) {
  const fallback = /** @type {'pt-BR'} */ (defaultFor('localization.locale'));
  try {
    // Antes de abrir o banco: ele mesmo é um arquivo no volume.
    const emptyVolume = _entries(dir).length === 0;
    return _withInstallation(dir, ({ previous, untrusted, save }) => {
      const explicit = configuredLocale(loaded.data?.localization?.locale);
      const firstAccess = !untrusted && loaded.problem === 'missing' && (previous
        ? previous.firstAccess : !legacyCredentials && emptyVolume);
      const locale = loaded.data ? explicit || fallback : previous?.locale || fallback;
      const next = { version: 1, locale, firstAccess };
      if (JSON.stringify(next) !== JSON.stringify(previous)) save(next);
      return { locale, firstAccess };
    });
  } catch {
    // A UI de recuperação precisa subir mesmo com um volume ilegível.
    return { locale: configuredLocale(loaded.data?.localization?.locale) || fallback, firstAccess: false };
  }
}

/** Capturado no início da operação, sem singleton mutável.
 * @param {{locale: string, firstAccess: boolean}} installation
 * @param {string|string[]} [languages]
 */
function requestLocaleContext(installation, languages = []) {
  const { detectLocale, createLocaleContext } = require('./i18n.js');
  const { loadPreferences } = require('./preferences.js');
  const locale = installation.firstAccess ? detectLocale(languages) : installation.locale;
  return createLocaleContext(locale, loadPreferences().sarcasmo);
}

module.exports = { configuredLocale, resolveInstallation, requestLocaleContext };
