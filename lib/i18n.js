'use strict';
// @ts-check
const fs = require('node:fs');
const path = require('node:path');
const shared = require('./i18n-shared.js');
const Fmt = require('./format-shared.js');

const LOCALES_DIR = path.join(__dirname, '..', 'locales');

/** Namespaces em que a piada nunca entra: autenticação, cálculo financeiro,
 * alerta, plano, parcelas, notificações e instalação. */
const TARS_BLOCKED_NAMESPACES = Object.freeze([
  'auth', 'forecast', 'plano', 'installments', 'notifications', 'setup',
]);

/** @param {string} directory @returns {Record<string, any>} */
function readCatalogs(directory) {
  return Object.fromEntries(fs.readdirSync(directory).filter(file => file.endsWith('.json'))
    .map(file => [file.slice(0, -5), JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'))]));
}

const resources = Object.fromEntries(shared.SUPPORTED_LOCALES.map(locale => [
  locale, readCatalogs(path.join(LOCALES_DIR, locale)),
]));

/** Catálogos com só as chaves reescritas. O diretório ausente é um modo
 * desligado de verdade: nada é lido, nada entra no bundle. */
const tarsResources = Object.fromEntries(shared.SUPPORTED_LOCALES.map(locale => {
  const directory = path.join(LOCALES_DIR, locale + '-tars');
  return [locale, fs.existsSync(directory) ? readCatalogs(directory) : {}];
}));

/** Um contexto independente por idioma; nenhum consumidor muda o idioma de outro.
 * @param {string} locale
 * @param {'tars'|'desativado'} [sarcasmo] */
function createLocaleContext(locale, sarcasmo = 'desativado') {
  const messages = shared.createLocaleContext(locale, resources, sarcasmo === 'tars' ? tarsResources : null);
  return Object.freeze({ ...messages, fmt: Fmt.createForLocale(messages) });
}

/** Conteúdo gerado dos mesmos JSON usados no Node, servido como asset local versionado.
 * `namespaces` limita o pacote das telas de autenticação; sem ele, vão todos. */
function browserResources(namespaces = null) {
  return 'globalThis.ActualLocaleResources = ' + serializeResources(resources, namespaces) + ';\n';
}

/** Asset separado: desligado, o navegador nem baixa as sobreposições. */
function browserTarsResources(namespaces = null) {
  return 'globalThis.ActualLocaleTarsResources = ' + serializeResources(tarsResources, namespaces) + ';\n';
}

/**
 * Seguro dentro de script application/json; nenhuma mensagem vira código executável.
 * @param {Record<string, Record<string, any>>} catalogs
 * @param {string[]|null} [namespaces]
 */
function serializeResources(catalogs, namespaces = null) {
  const selected = namespaces === null ? catalogs : Object.fromEntries(shared.SUPPORTED_LOCALES.map(locale => [
    locale,
    Object.fromEntries(namespaces.filter(ns => catalogs[locale][ns]).map(ns => [ns, catalogs[locale][ns]])),
  ]));
  return JSON.stringify(selected).replace(/</g, '\\u003c');
}

/** Os catálogos fazem parte do token que invalida o shell e o precache do PWA.
 * @returns {Array<[string,string]>} */
function catalogFiles() {
  /** @param {string} locale @param {Record<string, any>} catalogs @param {string} suffix */
  const files = (locale, catalogs, suffix) => Object.keys(catalogs).sort().map(namespace =>
    /** @type {[string,string]} */ ([locale + suffix + '/' + namespace + '.json',
      path.join(LOCALES_DIR, locale + suffix, namespace + '.json')]));
  return shared.SUPPORTED_LOCALES.flatMap(locale => [
    ...files(locale, resources[locale], ''),
    ...files(locale, tarsResources[locale], '-tars'),
  ]);
}

module.exports = { ...shared, TARS_BLOCKED_NAMESPACES, createLocaleContext, browserResources,
  browserTarsResources, serializeResources, catalogFiles, resources, tarsResources };
