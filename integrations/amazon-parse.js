// @ts-check
'use strict';
const { foldKeepSpaces } = require('../lib/text.js');

// Extração pura de HTML da Amazon Brasil: nenhuma rede, nenhum DOM, nenhum script executado.

const HOSTS = ['www.amazon.com.br'];
const LIST_PATH = '/gp/your-account/order-history';
const ID_PATTERN = '\\d{3}-\\d{7}-\\d{7}';
const MARKER_PREFIX = 'amzn1.yourorders.order-card.';
const MARKER = new RegExp(`\\bdata-csa-c-slot-id\\s*=\\s*["']${MARKER_PREFIX.replaceAll('.', '\\.')}(${ID_PATTERN})["']`, 'g');
const MONEY = /(?<![A-Za-z$])R\$\s*([-−–])?\s*(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})(?!\d)/;
const INSTALLMENT = /(?<!\d)(\d{1,2})\s*[x×]\s*(?:de\s*)?(R\$\s*[-−–]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)/i;
const FREE = /^(?:gr[aá]t(?:is|uito))$/i;
const LABEL_TAIL = String.raw`\s*:?\s*(?=$|[-−–]?\s*r\$|gr[aá]t)`;
const LABELS = /** @type {[string, RegExp][]} */ ([
  ['subtotal', new RegExp(`^subtotal(?: dos itens| do\\(s\\) item\\(ns\\))?${LABEL_TAIL}`)],
  ['shipping', new RegExp(`^(?:frete|envio)(?: e manuseio)?${LABEL_TAIL}`)],
  ['promotion', new RegExp(`^(?:promocao|promocoes|desconto|descontos)(?: aplicad[ao]s?)?${LABEL_TAIL}`)],
  ['total', new RegExp(`^total(?: do pedido| geral)${LABEL_TAIL}`)],
  ['total_antes_promocao', new RegExp(`^total${LABEL_TAIL}`)],
]);
const DATE_LABEL = /^(?:pedido (?:realizado|feito)(?: em)?|data do pedido|pedido em)\s*:?\s*(.*)$/;
const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const LONG_DATE = /^(\d{1,2}) de ([a-z]+)\.? de (\d{4})$/;
const SHORT_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const MAX_TITLE = 300;
const MAX_LABEL_LOOKAHEAD = 2;

/** Remove comentários, scripts e estilos; trechos sem fechamento vão até o fim.
 * @param {string} html */
function stripNoise(html) {
  return String(html)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, '')
    .replace(/<style\b[\s\S]*?(?:<\/style\s*>|$)/gi, '');
}

/** @param {string} text */
function decodeEntities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (all, dec, hex, name) => {
    if (name) return Object.hasOwn(named, name.toLowerCase()) ? named[name.toLowerCase()] : all;
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** @param {string} fragment */
function toLines(fragment) {
  return decodeEntities(fragment.replace(/<[^>]*>?/g, '\n'))
    .split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** @param {string} text */
const fold = foldKeepSpaces;

/** Valor em reais para centavos inteiros, sem ponto flutuante.
 * @param {string} text @returns {{cents: number, currency: 'BRL'} | null} */
function parseMoney(text) {
  const match = MONEY.exec(String(text));
  const negative = /-R\$|[-−–]\s*R\$/.test(String(text));
  if (!match) return null;
  const whole = match[2].replaceAll('.', '');
  if (whole.length > 12) return null;
  const cents = Number(whole) * 100 + Number(match[3]);
  return { cents: match[1] || negative ? -cents : cents, currency: 'BRL' };
}

/** IDs dos cartões: só o marcador completo, em atributo, fora de scripts e comentários.
 * @param {string} html @returns {string[]} */
function extractOrderIds(html) {
  const ids = new Set();
  for (const match of stripNoise(html).matchAll(MARKER)) ids.add(match[1]);
  return [...ids];
}

/** @param {string} html @returns {'login' | 'challenge' | 'orders' | 'empty' | 'unexpected'} */
function classifyPage(html) {
  const clean = stripNoise(html);
  const lower = clean.toLowerCase();
  if (/<form\b[^>]*action\s*=\s*["'][^"']*(?:validatecaptcha|\/ap\/cvf|\/ap\/challenge)|id\s*=\s*["']captchacharacters|digite os caracteres/.test(lower)) return 'challenge';
  if (/<form\b[^>]*action\s*=\s*["'][^"']*\/ap\/signin|id\s*=\s*["']ap_(?:email|password)["']|name\s*=\s*["']signin["']/.test(lower)) return 'login';
  if (extractOrderIds(clean).length) return 'orders';
  const folded = fold(decodeEntities(lower));
  const container = folded.includes('your-orders-content-container');
  if (container && /nao fez nenhum pedido|nenhum pedido (?:foi )?encontrado|\b0 pedidos/.test(folded)) return 'empty';
  return 'unexpected';
}

/** Índice da próxima página, só quando o link reconhecido aponta para a lista na própria Amazon.
 * @param {string} html @returns {number | null} */
function nextStartIndex(html) {
  const match = /<li\b[^>]*class\s*=\s*["'][^"']*\ba-last\b[^"']*["'][^>]*>\s*<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(stripNoise(html));
  if (!match) return null;
  let url;
  try { url = new URL(decodeEntities(match[1]), `https://${HOSTS[0]}`); } catch { return null; }
  const values = url.searchParams.getAll('startIndex');
  if (url.protocol !== 'https:' || !HOSTS.includes(url.hostname) || url.pathname !== LIST_PATH
      || values.length !== 1 || !/^\d{1,5}$/.test(values[0])) return null;
  return Number(values[0]);
}

/** Elemento balanceado que abre em `start` (índice do `<`); null se sem fechamento.
 * @param {string} clean @param {number} start */
function elementFrom(clean, start) {
  const tag = /^<([a-z][a-z0-9]*)/i.exec(clean.slice(start));
  if (!tag) return null;
  const tokens = new RegExp(`<(/?)${tag[1]}(?=[\\s>/])`, 'gi');
  tokens.lastIndex = start + 1;
  let depth = 1;
  for (let token = tokens.exec(clean); token; token = tokens.exec(clean)) {
    depth += token[1] ? -1 : 1;
    if (depth === 0) return clean.slice(start, token.index);
  }
  return null;
}

/** Elemento que carrega o texto `needle` (em atributo); null se ausente ou sem fechamento.
 * @param {string} clean @param {number} at */
function elementAround(clean, at) {
  const start = at < 0 ? -1 : clean.lastIndexOf('<', at);
  if (start < 0 || clean.slice(start, at).includes('>')) return null;
  return elementFrom(clean, start);
}

/** Bloco balanceado do elemento que carrega o marcador do pedido.
 * @param {string} clean @param {string} id */
function orderBlock(clean, id) {
  return elementAround(clean, clean.indexOf(`${MARKER_PREFIX}${id}`));
}

/** Primeiro elemento `data-component="<name>"` do detalhe.
 * @param {string} clean @param {string} name */
function componentBlock(clean, name) {
  const found = new RegExp(`\\bdata-component\\s*=\\s*["']${name}["']`).exec(clean);
  return elementAround(clean, found ? found.index : -1);
}

/** @param {string} clean @param {string} id */
function idConfirmed(clean, id) {
  const ids = extractOrderIds(clean);
  if (ids.includes(id)) return true;
  if (ids.length) return false;
  if (new RegExp(`<link\\b[^>]*rel\\s*=\\s*["']canonical["'][^>]*orderID=${id}(?![\\d-])`, 'i').test(clean)) return true;
  const text = toLines(clean).join('\n');
  return new RegExp(`(?:pedido|order)\\s*(?:n[ºo°.]*|#|:)?\\s*${id}(?![\\d-])`, 'i').test(text);
}

/** Data civil válida (ano 2000–2100) em ISO; nunca inventa dia ou mês.
 * @param {number} year @param {number} month @param {number} day @returns {string | null} */
function isoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid = year >= 2000 && year <= 2100 && month >= 1 && month <= 12
    && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return valid ? date.toISOString().slice(0, 10) : null;
}

/** "5 de março de 2025", "9 de set. de 2025" ou "07/01/2025" para ISO.
 * @param {string} text @returns {string | null} */
function parseDate(text) {
  const folded = fold(text).trim();
  const long = LONG_DATE.exec(folded);
  if (long) {
    const index = MONTHS.findIndex(name => name === long[2] || (long[2].length === 3 && name.startsWith(long[2])));
    return index < 0 ? null : isoDate(Number(long[3]), index + 1, Number(long[1]));
  }
  const short = SHORT_DATE.exec(folded);
  return short ? isoDate(Number(short[3]), Number(short[2]), Number(short[1])) : null;
}

/** Data do pedido: o texto logo após o rótulo ("Pedido realizado", "Pedido feito em", "Data do pedido"...),
 * na mesma linha ou na seguinte.
 * @param {string[]} lines @param {'confirmed' | 'candidate'} confidence */
function parseOrderDate(lines, confidence) {
  for (const [index, line] of lines.entries()) {
    const found = DATE_LABEL.exec(fold(line));
    if (!found) continue;
    const label = line.slice(0, line.length - found[1].length).replace(/\s*:?\s*$/, '');
    const text = found[1] ? line.slice(line.length - found[1].length) : (lines[index + 1] ?? '');
    const iso = parseDate(text);
    if (iso) return { iso, source: `${label} | ${text}`, confidence };
  }
  return null;
}

/** Cartões da lista com a data do pedido (null quando o cartão não a mostra ou não a prova), os títulos dos
 * produtos visíveis no cartão e o indício de parcelamento ("N x R$ valor").
 * @param {string} html */
function extractOrderCards(html) {
  const clean = stripNoise(html);
  return extractOrderIds(clean).map(id => {
    const block = orderBlock(clean, id);
    const lines = block ? toLines(block) : [];
    const installments = block ? parseInstallments(lines, 'confirmed') : { state: 'not_stated', entries: [] };
    return { id, date: block ? parseOrderDate(lines, 'confirmed') : null,
      titles: block ? parseProducts(block, 'confirmed').map(product => product.title) : [],
      installmentHint: installments.entries.length > 0 };
  });
}

/** @param {string} fragment @param {'confirmed' | 'candidate'} confidence */
function parseProducts(fragment, confidence) {
  const seen = new Map();
  for (const match of fragment.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const href = decodeEntities(match[1]);
    const asin = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/.exec(href)?.[1];
    const title = toLines(match[2]).join(' ').slice(0, MAX_TITLE);
    let local = true;
    try { local = HOSTS.includes(new URL(href, `https://${HOSTS[0]}`).hostname); } catch { local = false; }
    if (asin && title && local && !seen.has(asin)) seen.set(asin, { asin, title, confidence });
  }
  return [...seen.values()];
}

/** @param {string[]} lines @param {number} index */
function valueNear(lines, index, rest) {
  const candidates = [rest, ...lines.slice(index + 1, index + 1 + MAX_LABEL_LOOKAHEAD)];
  for (const [position, line] of candidates.entries()) {
    if (position > 0 && matchLabel(line)) return null;
    const money = parseMoney(line);
    if (money) return { ...money, text: line };
    if (FREE.test(fold(line).replace(/[^a-z]/g, ''))) return { cents: 0, currency: 'BRL', text: line };
  }
  return null;
}

/** @param {string} line @returns {{label: string, rest: string} | null} */
function matchLabel(line) {
  const folded = fold(line);
  for (const [label, pattern] of LABELS) {
    const found = pattern.exec(folded);
    if (found) return { label, rest: line.slice(found[0].length) };
  }
  return null;
}

/** @param {string[]} lines @param {'confirmed' | 'candidate'} confidence */
function parseValues(lines, confidence) {
  const values = [];
  const seen = new Set();
  for (const [index, line] of lines.entries()) {
    const found = matchLabel(line);
    if (!found || seen.has(found.label)) continue;
    const value = valueNear(lines, index, found.rest);
    if (!value) continue;
    seen.add(found.label);
    const source = value.text === found.rest ? line : `${line} | ${value.text}`;
    values.push({ label: found.label, cents: value.cents, currency: value.currency, source, confidence });
  }
  return values;
}

/** Só parcelas escritas como "N x R$ valor"; ausência não prova pagamento à vista.
 * @param {string[]} lines @param {'confirmed' | 'candidate'} confidence */
function parseInstallments(lines, confidence) {
  const entries = [];
  const seen = new Set();
  for (const line of lines) {
    const match = INSTALLMENT.exec(line);
    const money = match && parseMoney(match[2]);
    if (!match || !money || money.cents <= 0 || seen.has(match[0])) continue;
    seen.add(match[0]);
    entries.push({ count: Number(match[1]), amountCents: money.cents, currency: money.currency,
      source: match[0], confidence });
  }
  return { state: entries.length ? 'explicit' : 'not_stated', entries };
}

/** Detalhe real: `orderId` com exatamente o ID pedido prova o escopo; outro texto é divergência.
 * @param {string} clean @param {string} id @returns {'proved' | 'other' | 'absent'} */
function componentIdState(clean, id) {
  const block = componentBlock(clean, 'orderId');
  if (block === null) return 'absent';
  return toLines(block).join(' ') === id ? 'proved' : 'other';
}

/** Componentes do detalhe real que pertencem ao pedido; navegação e recomendações ficam de fora.
 * @param {string} clean */
function detailParts(clean) {
  const names = ['orderDateLabel', 'orderDate', 'chargeSummary', 'purchasedItems', 'paidInInstallmentsInformation'];
  const parts = Object.fromEntries(names.map(name => [name, componentBlock(clean, name) ?? '']));
  if (!parts.purchasedItems) parts.purchasedItems = componentBlock(clean, 'orderCard') ?? '';
  return parts;
}

/** Data de `orderDate` com o rótulo de `orderDateLabel`; null quando a data não é reconhecida.
 * @param {Record<string, string>} parts */
function componentDate(parts) {
  const text = toLines(parts.orderDate)[0] ?? '';
  const iso = parseDate(text);
  return iso ? { iso, source: `${toLines(parts.orderDateLabel).join(' ')} | ${text}`, confidence: 'confirmed' } : null;
}

/** Sem "Total geral:", "Total:" só vale como valor cobrado se não houver promoção.
 * @param {any[]} values */
function resolveTotal(values) {
  if (values.some(value => value.label === 'total' || value.label === 'promotion')) return values;
  return values.map(value => (value.label === 'total_antes_promocao' ? { ...value, label: 'total' } : value));
}

/** @param {string} clean @param {string} id */
function parseComponentDetail(clean, id) {
  const parts = detailParts(clean);
  const lines = toLines(`${parts.orderDateLabel}\n${parts.orderDate}\n${parts.chargeSummary}\n${parts.purchasedItems}`);
  return { id, scope: 'order', date: componentDate(parts) ?? parseOrderDate(lines, 'confirmed'),
    products: parseProducts(parts.purchasedItems, 'confirmed'), values: resolveTotal(parseValues(lines, 'confirmed')),
    installments: parseInstallments(toLines(parts.paidInInstallmentsInformation), 'confirmed') };
}

/** Detalhe do pedido solicitado; null se a página não confirma o ID.
 * Sem o bloco do pedido, o conteúdo da página inteira vira candidato.
 * @param {string} html @param {string} id
 * @returns {ReturnType<typeof parseComponentDetail>|null} */
function parseOrderDetail(html, id) {
  const clean = stripNoise(html);
  if (!new RegExp(`^${ID_PATTERN}$`).test(id)) return null;
  const component = componentIdState(clean, id);
  if (component === 'other') return null;
  if (component === 'proved') return parseComponentDetail(clean, id);
  if (!idConfirmed(clean, id)) return null;
  const block = orderBlock(clean, id);
  const confidence = block ? 'confirmed' : 'candidate';
  const fragment = block ?? clean;
  const lines = toLines(fragment);
  return { id, scope: block ? 'order' : 'page', date: parseOrderDate(lines, confidence),
    products: parseProducts(fragment, confidence), values: resolveTotal(parseValues(lines, confidence)),
    installments: parseInstallments(lines, confidence) };
}

/** Detalhe lido com sucesso e com o escopo provado pelo componente `orderId` do ID esperado.
 * @param {string} html @param {string} id */
function isProvedOrderDetail(html, id) {
  return componentIdState(stripNoise(html), id) === 'proved' && parseOrderDetail(html, id) !== null;
}

module.exports = { isProvedOrderDetail, HOSTS, LIST_PATH, ID_PATTERN, parseMoney, extractOrderIds, extractOrderCards, classifyPage, nextStartIndex, parseOrderDetail, stripNoise, decodeEntities, toLines, parseDate, elementFrom };
