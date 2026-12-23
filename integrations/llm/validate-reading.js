// @ts-check
'use strict';
const { foldKeepSpaces } = require('../../lib/text.js');

// Guarda da leitura escrita pelo LLM: todo número que o texto imprime precisa
// existir nos fatos que ele recebeu. O LLM escolhe e liga fatos; quem calcula é
// o app. Um valor que não está nos fatos é conta do modelo — ou invenção — e o
// e-mail sai sem o bloco em vez de carregar um segundo número para o assunto.
//
// A leitura acompanha o idioma do e-mail: os fatos ingleses usam `1,324.00` e
// `Sep 17`; os brasileiros, `1.324,00` e `17/09`. Os dois formatos são
// normalizados para a mesma chave canônica antes de comparar, moeda incluída.

/** Teto da leitura, o mesmo número que o prompt declara; acima disso virou relatório. */
const READING_MAX_CHARS = 600;

const PERCENT = /(\d+(?:[.,]\d+)?)\s*(?:%|percent|per\s+cent|por\s+cento)/gi;
const POINTS = /(\d+(?:[.,]\d+)?)\s*(?:p\.?\s?p\.?|percentage\s+points?|pontos?\s+percentua(?:l|is))/gi;
const NUMERIC_DATE = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g;
const HYPHEN_DATE = /\b(\d{1,2})-(\d{1,2})(?:-(\d{2,4}))?\b/g;
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const ORDINAL_DAY = /\b(\d{1,2})(?:st|nd|rd|th)\b/gi;
const CURRENCY = String.raw`(R\$|US\$|USD\$?|\$)`;
const SIGN = String.raw`([+−-]?)`;

/** @type {Array<[string, number]>} */
const MONTH_NAMES = [
  ['january', 1], ['janeiro', 1], ['jan', 1],
  ['february', 2], ['fevereiro', 2], ['feb', 2], ['fev', 2],
  ['march', 3], ['março', 3], ['marco', 3], ['mar', 3],
  ['april', 4], ['abril', 4], ['apr', 4], ['abr', 4],
  ['may', 5], ['maio', 5], ['mai', 5],
  ['june', 6], ['junho', 6], ['jun', 6],
  ['july', 7], ['julho', 7], ['jul', 7],
  ['august', 8], ['agosto', 8], ['aug', 8], ['ago', 8],
  ['september', 9], ['setembro', 9], ['sept', 9], ['sep', 9], ['set', 9],
  ['october', 10], ['outubro', 10], ['oct', 10], ['out', 10],
  ['november', 11], ['novembro', 11], ['nov', 11],
  ['december', 12], ['dezembro', 12], ['dec', 12], ['dez', 12],
];

/** @param {string} text */
function _fold(text) {
  return foldKeepSpaces(text).replace(/\./g, '');
}

/** @type {Map<string, number>} */
const MONTH_LOOKUP = new Map(MONTH_NAMES.map(([name, month]) => [_fold(name), month]));
const MONTH_RE = MONTH_NAMES.map(([name]) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .sort((a, b) => b.length - a.length).join('|');
const MONTH_DAY = new RegExp(
  String.raw`\b(${MONTH_RE})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b`, 'gi');
const DAY_MONTH = new RegExp(
  String.raw`\b(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:de|of))?\s+(${MONTH_RE})\.?\b`, 'gi');

/** @param {string} value @param {'en'|'pt-BR'} locale @returns {string} */
function _numberKey(value, locale) {
  const raw = String(value);
  // Grupo de milhar só existe no separador do idioma; o outro é decimal.
  const normalized = locale === 'en' ? raw.replace(/,/g, '') : raw.replace(/\./g, '').replace(',', '.');
  const number = Number(normalized);
  return Number.isFinite(number) ? String(number) : raw.replace(',', '.');
}

/** @param {string} sign @returns {''|'+'|'-'} */
function _signKey(sign) {
  return sign === '+' ? '+' : sign === '-' || sign === '−' ? '-' : '';
}

/** @param {string} currency @param {string} sign @param {string} integer
 * @param {string|undefined} cents @param {'en'|'pt-BR'} locale @returns {string} */
function _moneyKey(currency, sign, integer, cents, locale) {
  const whole = locale === 'en' ? integer.replace(/,/g, '') : integer.replace(/\./g, '');
  return `${currency} ${_signKey(sign)}${Number(whole) * 100 + Number(cents || 0)}`;
}

/** @param {string} symbol @returns {'R$'|'US$'} */
function _currencyKey(symbol) {
  return symbol === 'R$' ? 'R$' : 'US$';
}

/** @param {string} month @param {string} day @returns {string} */
function _dateKey(month, day) {
  return `date:${String(Number(month)).padStart(2, '0')}-${String(Number(day)).padStart(2, '0')}`;
}

/** @param {'en'|'pt-BR'} locale */
function _moneyPattern(locale) {
  const number = locale === 'en'
    ? String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?`
    : String.raw`(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?`;
  return new RegExp(`${SIGN}\\s*` + CURRENCY + String.raw`\s*` + SIGN + String.raw`\s*` + number, 'g');
}

/** Dinheiro sem símbolo, como o validador histórico aceitava. @param {'en'|'pt-BR'} locale */
function _bareMoneyPattern(locale) {
  return locale === 'en'
    ? /([+−-]?)(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\b/g
    : /([+−-]?)(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})\b/g;
}

/**
 * Todos os números policiados de um texto, normalizados: dinheiro em centavos
 * com a moeda, percentual, pontos percentuais e data mês-dia. Sinal fica de
 * fora — "+R$ 45,00" e "R$ 45,00" são o mesmo valor citado.
 * @param {string} text
 * @param {'en'|'pt-BR'|string} [locale]
 * @returns {string[]}
 */
function extractNumbers(text, locale = 'pt-BR') {
  const lang = locale === 'en' ? 'en' : 'pt-BR';
  /** @type {string[]} */
  const found = [];
  let rest = String(text || '').replace(/[\u00A0\u202F]/g, ' ');
  rest = rest.replace(POINTS, (_, value) => { found.push(`pp:${_numberKey(value, lang)}`); return ' '; });
  rest = rest.replace(PERCENT, (_, value) => { found.push(`${_numberKey(value, lang)}%`); return ' '; });
  rest = rest.replace(_moneyPattern(lang), (_, signBefore, symbol, signAfter, integer, cents) => {
    found.push(_moneyKey(_currencyKey(symbol), signBefore || signAfter, integer, cents, lang));
    return ' ';
  });
  rest = rest.replace(_bareMoneyPattern(lang), (_, sign, integer, cents) => {
    found.push(_moneyKey('R$', sign, integer, cents, lang));
    return ' ';
  });
  /** @param {string} month @param {string} day */
  const pushDate = (month, day) => {
    found.push(_dateKey(month, day));
    found.push(`day:${String(Number(day)).padStart(2, '0')}`);
  };
  rest = rest.replace(ISO_DATE, (_, _year, month, day) => { pushDate(month, day); return ' '; });
  rest = rest.replace(HYPHEN_DATE, (_, first, second) => {
    pushDate(lang === 'en' ? first : second, lang === 'en' ? second : first);
    return ' ';
  });
  rest = rest.replace(NUMERIC_DATE, (_, first, second) => {
    pushDate(lang === 'en' ? first : second, lang === 'en' ? second : first);
    return ' ';
  });
  rest = rest.replace(MONTH_DAY, (_, name, day) => {
    pushDate(String(MONTH_LOOKUP.get(_fold(name)) || 0), day);
    return ' ';
  });
  rest = rest.replace(DAY_MONTH, (_, day, name) => {
    pushDate(String(MONTH_LOOKUP.get(_fold(name)) || 0), day);
    return ' ';
  });
  rest.replace(ORDINAL_DAY, (_, day) => {
    found.push(`day:${String(Number(day)).padStart(2, '0')}`);
    return ' ';
  });
  return found;
}

const INCOME_ADVANCE_PT = new RegExp(
  String.raw`(?:antecip|adiant)\w*[^.!?]{0,30}(?:sal[aá]ri|receita|reembols|recebiment)`
  + String.raw`|(?:sal[aá]ri|receita|reembols|recebiment)\w*\s+(?:antecipad|adiantad)\w*`, 'i');
const INCOME_NOUN_EN = String.raw`(?:salar(?:y|ies)|paycheck|paycheque|wages?|income|revenue|refund|reimbursement|receipts?)`;
const INCOME_ADVANCE_EN = new RegExp(
  String.raw`\b(?:advance|advancing|anticipate|anticipating|pull|pulling|bring|bringing)\b[^.!?]{0,30}\b${INCOME_NOUN_EN}\b`
  + String.raw`|\b(?:early|earlier)\s+${INCOME_NOUN_EN}\b`
  + String.raw`|\b(?:get|getting|have|having|ask\s+for|request|requesting)\b[^.!?]{0,30}\b${INCOME_NOUN_EN}\b[^.!?]{0,20}\b(?:early|earlier|sooner|advance\w*)\b`
  + String.raw`|\b${INCOME_NOUN_EN}\s+advance\b`
  + String.raw`|\b(?:get|getting|be)\s+paid\s+early\b`, 'i');

/**
 * @param {unknown} text  saída do LLM
 * @param {string} facts  exatamente o que o LLM recebeu
 * @param {{locale?: string}|string} [options]  idioma do e-mail; sem ele, pt-BR
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
function validateReading(text, facts, options = {}) {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: 'texto vazio' };
  const opts = options || {};
  const locale = (typeof opts === 'string' ? opts : opts.locale) === 'en' ? 'en' : 'pt-BR';
  const trimmed = text.trim();
  if (trimmed.length > READING_MAX_CHARS) {
    return { ok: false, reason: `${trimmed.length} caracteres (teto ${READING_MAX_CHARS})` };
  }
  if (/[<>*#`[\]|]/.test(trimmed)) return { ok: false, reason: 'marcação HTML ou markdown' };
  if (INCOME_ADVANCE_PT.test(trimmed) || INCOME_ADVANCE_EN.test(trimmed)) {
    return { ok: false, reason: 'sugere antecipar receita' };
  }
  const allowed = extractNumbers(facts, locale);
  const orphan = extractNumbers(trimmed, locale).find(number => !allowed.some(candidate => _sameNumber(number, candidate)));
  if (orphan) return { ok: false, reason: `número fora dos fatos: ${_display(orphan, locale)}` };
  return { ok: true, text: trimmed };
}

/** Mesmo valor e moeda; sinal só contradiz quando os dois lados o declaram.
 * @param {string} left @param {string} right */
function _sameNumber(left, right) {
  const a = /^(R\$|US\$) ([+-]?)(\d+)$/.exec(left);
  const b = /^(R\$|US\$) ([+-]?)(\d+)$/.exec(right);
  if (!a || !b) return left === right;
  if (a[1] !== b[1] || a[3] !== b[3]) return false;
  return !a[2] || !b[2] || a[2] === b[2];
}

/** Chave de volta à grafia de leitura, para o log apontar o número.
 * @param {string} key @param {'en'|'pt-BR'} locale */
function _display(key, locale) {
  if (key.startsWith('date:')) {
    const [month, day] = key.slice(5).split('-');
    return locale === 'en' ? `${month}/${day}` : `${day}/${month}`;
  }
  if (key.startsWith('pp:')) return `${key.slice(3)} p.p.`;
  if (key.startsWith('day:')) return key.slice(4);
  const money = /^(R\$|US\$) ([+-]?)(\d+)$/.exec(key);
  if (!money) return key;
  const [, currency, sign, centsText] = money;
  const cents = Number(centsText);
  const value = (cents / 100).toLocaleString(locale === 'en' ? 'en-US' : 'pt-BR', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  return `${sign === '-' ? '−' : sign}${currency} ${value}`;
}

module.exports = { validateReading, extractNumbers, READING_MAX_CHARS };
