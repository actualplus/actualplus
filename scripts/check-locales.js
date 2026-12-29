#!/usr/bin/env node
'use strict';
// @ts-check
const fs = require('node:fs');
const path = require('node:path');
const { SUPPORTED_LOCALES } = require('../lib/i18n-shared.js');

/** @param {any} object @param {string} [prefix] @returns {Record<string,string>} */
function messages(object, prefix = '') {
  /** @type {Record<string,string>} */
  const result = {};
  for (const [key, value] of Object.entries(object)) {
    const name = prefix ? prefix + '.' + key : key;
    if (typeof value === 'string') result[name] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(result, messages(value, name));
    else throw new Error('Translation must be text: ' + name);
  }
  return result;
}

/** @param {string} text */
function parameters(text) {
  return [...new Set([...text.matchAll(/{{\s*([a-zA-Z][\w]*)\s*}}/g)].map(match => match[1]))].sort();
}

/** @param {Record<string,string>} catalog @param {string} locale @param {string} file */
function pluralErrors(catalog, locale, file) {
  const errors = [];
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  for (const key of Object.keys(catalog).filter(key => key.endsWith('_other'))) {
    const base = key.slice(0, -6);
    for (const category of categories) {
      if (!(base + '_' + category in catalog)) errors.push(locale + '/' + file + ': missing plural ' + base + '_' + category);
    }
  }
  return errors;
}

/** @param {string} [root] @returns {string[]} */
function checkLocales(root = path.join(__dirname, '..', 'locales')) {
  const errors = [];
  const namespaces = fs.readdirSync(path.join(root, 'en')).filter(file => file.endsWith('.json')).sort();
  for (const locale of SUPPORTED_LOCALES) {
    const actual = fs.readdirSync(path.join(root, locale)).filter(file => file.endsWith('.json')).sort();
    if (JSON.stringify(actual) !== JSON.stringify(namespaces)) errors.push(locale + ': namespaces differ');
    for (const file of namespaces) {
      if (!actual.includes(file)) continue;
      const baseline = messages(JSON.parse(fs.readFileSync(path.join(root, 'en', file), 'utf8')));
      const translated = messages(JSON.parse(fs.readFileSync(path.join(root, locale, file), 'utf8')));
      errors.push(...pluralErrors(translated, locale, file));
      for (const key of new Set([...Object.keys(baseline), ...Object.keys(translated)])) {
        const pluralBase = key.replace(/_(zero|one|two|few|many|other)$/, '_other');
        const original = baseline[key] ?? (pluralBase !== key ? baseline[pluralBase] : undefined), text = translated[key];
        if (original === undefined || text === undefined) errors.push(locale + '/' + file + ': missing key ' + key);
        else if (!text.trim()) errors.push(locale + '/' + file + ': empty key ' + key);
        else if (/<\/?[a-z][^>]*>/i.test(text)) errors.push(locale + '/' + file + ': markup in ' + key);
        else if (JSON.stringify(parameters(original)) !== JSON.stringify(parameters(text))) errors.push(locale + '/' + file + ': parameters differ in ' + key);
      }
    }
  }
  return errors;
}

/** Identificadores de linha e de conta com cara de chave; não são texto. */
const NOT_KEYS = new Set([
  'automacao:integridade', 'automacao:conflitos', 'automacao:propostas', 'plano:excedido',
  'plano:sobrealocado', 'plano:nao-planejado', 'plano:saque', 'plano:configuracao',
  'holerite:despesas', 'holerite:conta',
]);

/** Chave existe como texto, como forma plural ou como grupo de textos.
 * @param {string[]} keys @param {string} key */
function declares(keys, key) {
  return keys.some(name => name === key || name === key + '_other' || name.startsWith(key + '.'));
}

/**
 * Chaves escritas por extenso num fonte: `'ns:chave'`, atributo `data-locale-*`
 * e chamada de atalho local (`const tr = key => t('ns:' + key)`). Chave montada
 * por concatenação fica de fora.
 * @param {string} source @param {string[]} namespaces @returns {string[]}
 */
function usedKeys(source, namespaces) {
  const ns = '(' + namespaces.join('|') + ')';
  const literal = new RegExp('([\'"`])' + ns + ':([\\w.-]*\\w)\\1(?!\\s*\\+)', 'g');
  const found = [...source.matchAll(literal)].map(match => match[2] + ':' + match[3]);
  const wrapper = new RegExp('const (\\w+) = [^\\n]*\\bt\\(\\s*\'' + ns + ':\' \\+', 'g');
  const wrappers = new Map();
  for (const [, name, space] of source.matchAll(wrapper)) {
    wrappers.set(name, [...(wrappers.get(name) ?? []), space]);
  }
  for (const [name, spaces] of wrappers) {
    // Nome de atalho repetido com outro namespace no mesmo arquivo: não há como saber qual vale.
    if (spaces.length > 1) continue;
    const call = new RegExp('(?<![\\w.])' + name + "\\(\\s*'([\\w.-]*\\w)'(?!\\s*\\+)", 'g');
    found.push(...[...source.matchAll(call)].map(match => spaces[0] + ':' + match[1]));
  }
  return found;
}

/** Toda chave usada na tela existe no catálogo base (o resto é a paridade acima).
 * @param {string[]} [files] @returns {string[]} */
function checkUsedKeys(files = screenSources()) {
  const root = path.join(__dirname, '..', 'locales', 'en');
  const catalogs = new Map(fs.readdirSync(root).filter(file => file.endsWith('.json')).map(file =>
    [file.slice(0, -5), Object.keys(messages(JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))))]));
  return files.flatMap(file => usedKeys(fs.readFileSync(file, 'utf8'), [...catalogs.keys()])
    .filter(key => {
      const [namespace = '', name = ''] = key.split(':');
      return !NOT_KEYS.has(key) && !declares(catalogs.get(namespace) ?? [], name);
    })
    .map(key => path.basename(file) + ': unknown key ' + key));
}

/** Fontes que desenham tela: o cliente e a casca servida. */
function screenSources() {
  const web = path.join(__dirname, '..', 'web');
  return [web, path.join(web, 'lib')].flatMap(dir => fs.readdirSync(dir)
    .filter(file => file.endsWith('.js') || file.endsWith('.html')).map(file => path.join(dir, file)))
    .concat(path.join(__dirname, '..', 'daemon', 'chrome.js'));
}

if (require.main === module) {
  const errors = [...checkLocales(), ...checkUsedKeys()];
  if (errors.length) { process.stderr.write(errors.join('\n') + '\n'); process.exitCode = 1; }
  else process.stdout.write('Locale catalogs: keys and parameters match.\n');
}
module.exports = { checkLocales, checkUsedKeys, messages };
