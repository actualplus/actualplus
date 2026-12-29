'use strict';
// @ts-check
/**
 * _ui-sweep-i18n.js — invariantes de idioma: na tela (chave crua, texto do outro
 * idioma, plural e separador) e nos catálogos (toda contagem com as duas formas).
 */
const { SUPPORTED_LOCALES, resources } = require('../lib/i18n.js');

/** @param {any} tree @param {string} [prefix] @returns {[string, string][]} */
function entries(tree, prefix = '') {
  if (typeof tree === 'string') return [[prefix, tree]];
  if (!tree || typeof tree !== 'object') return [];
  return Object.entries(tree).flatMap(([key, value]) => entries(value, prefix + '.' + key));
}

const words = (/** @type {string} */ text) => text.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
const normalize = (/** @type {string} */ text) => text.trim().replace(/\s+/g, ' ');

/**
 * O que não pode aparecer na tela de um idioma: frases e palavras que só existem
 * no catálogo do outro. O que veio dos dados é descartado na página.
 * @param {string} locale
 */
function foreignVocabulary(locale) {
  const language = (/** @type {string} */ id) => id.split('-')[0];
  const strings = (/** @type {boolean} */ same) => SUPPORTED_LOCALES
    .filter(id => (language(id) === language(locale)) === same)
    .flatMap(id => entries(resources[id]).map(([, value]) => value));
  const current = strings(true);
  const other = strings(false);
  const known = new Set(current.map(normalize));
  const phrases = [...new Set(other.map(normalize).filter(value =>
    /\p{L}\s+\p{L}/u.test(value) && !value.includes('{{') && !known.has(value)))];
  const knownWords = new Set(current.flatMap(words));
  // A interface em português usa termos ingleses; o contrário é sempre defeito.
  const foreignWords = locale === 'en'
    ? [...new Set(other.flatMap(words).filter(word => !knownWords.has(word)))] : [];
  return { phrases, words: foreignWords, namespaces: Object.keys(resources.en) };
}

/** Frases e palavras dos dados servidos: nunca contam como tradução.
 * @param {ReturnType<typeof foreignVocabulary>} vocabulary @param {Iterable<string>} data */
function withoutData(vocabulary, data) {
  const strings = [...data];
  const phrases = new Set(strings.map(normalize));
  const known = new Set(strings.flatMap(words));
  return {
    ...vocabulary,
    phrases: vocabulary.phrases.filter(value => !phrases.has(value)),
    words: vocabulary.words.filter(word => !known.has(word)),
  };
}

/** Roda na página. @param {ReturnType<typeof foreignVocabulary>} vocabulary */
function languageIssues(vocabulary) {
  const { shown, name } = /** @type {any} */ (window).__sweep;
  const issues = new Set();
  const phrases = new Set(vocabulary.phrases);
  const foreign = new Set(vocabulary.words);
  const namespaces = new Set(vocabulary.namespaces);
  const english = document.documentElement.lang === 'en';
  const plural = english
    ? /(?<![\d.,/])\b1 (days|months|years|items|installments|transactions|accounts|schedules)\b/i
    : /(?<![\d.,/])\b1 (dias|meses|anos|itens|parcelas|lançamentos|transações|contas)(?!\p{L})/iu;
  const opposite = english
    ? /(?:R\$|US\$)\s?\d{1,3}(?:\.\d{3})*,\d{2}\b|(?<![\d.,])\d+,\d{1,2}%/
    : /(?:R\$|US\$)\s?\d{1,3}(?:,\d{3})*\.\d{2}\b|(?<![\d.,])\d+\.\d{1,2}%/;
  const check = (/** @type {Element} */ el, /** @type {string} */ raw) => {
    const value = raw.trim().replace(/\s+/g, ' ');
    const mark = (/** @type {string} */ rule) =>
      issues.add(rule + ' | ' + name(el) + ' | ' + value.slice(0, 60));
    const keys = [...value.matchAll(/\b([a-zA-Z][\w-]*):[a-zA-Z][\w.-]*\b/g)];
    if (/\{\{|\}\}|\[object |\bundefined\b|\bNaN\b/.test(value)
      || keys.some(match => namespaces.has(match[1]))) mark('tradução ou valor cru');
    if (/\p{L}\((?:s|es)\)/u.test(value)) mark('plural com (s)');
    if (plural.test(value)) mark('plural errado');
    if (opposite.test(value)) mark('separador decimal do outro idioma');
    if (phrases.has(value) || (value.toLowerCase().match(/\p{L}{3,}/gu) ?? [])
      .some(word => foreign.has(word))) mark('texto do outro idioma');
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!el || el.closest('script, style') || !shown(el)) continue;
    // Frase montada em vários nós ("1" + "meses") é lida no elemento inteiro.
    const whole = el.childElementCount && el.childElementCount < 4 && (el.textContent?.length ?? 0) < 80;
    check(el, whole ? el.textContent ?? '' : walker.currentNode.textContent ?? '');
  }
  const attributes = ['aria-label', 'placeholder', 'data-tooltip', 'title', 'alt'];
  for (const el of document.querySelectorAll(attributes.map(a => '[' + a + ']').join(', '))) {
    if (!shown(el)) continue;
    for (const attribute of attributes) {
      const value = el.getAttribute(attribute);
      if (value) check(el, value);
    }
  }
  return [...issues];
}

/** Chave com {{count}} seguido de palavra precisa das formas _one e _other. */
function catalogIssues() {
  const issues = [];
  for (const locale of SUPPORTED_LOCALES) {
    const all = entries(resources[locale]);
    const keys = new Set(all.map(([key]) => key));
    for (const [key, value] of all) {
      if (/\p{L}\((?:s|es)\)/u.test(value)) issues.push(locale + ' plural com (s) | ' + key);
      const base = key.replace(/_(zero|one|two|few|many|other)$/, '');
      if (base !== key) {
        if (!keys.has(base + '_one') || !keys.has(base + '_other')) {
          issues.push(locale + ' plural incompleto | ' + base);
        }
      } else if (/\{\{count\}\}\s+\p{L}{3,}/u.test(value)) {
        issues.push(locale + ' contagem sem plural | ' + key);
      }
    }
  }
  return [...new Set(issues)];
}

module.exports = { foreignVocabulary, withoutData, languageIssues, catalogIssues };
