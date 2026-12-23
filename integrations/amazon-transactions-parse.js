// @ts-check
'use strict';
// Extração pura da página "Seus pagamentos" da Amazon Brasil: nenhuma rede, nenhum DOM, nenhum script.

const { HOSTS, ID_PATTERN, parseMoney, parseDate, stripNoise, decodeEntities, toLines, elementFrom } = require('./amazon-parse');
const { foldKeepSpaces } = require('../lib/text.js');

const LINE_ITEM = /<div\b[^>]*class\s*=\s*["'][^"']*\bapx-transactions-line-item-component-container\b[^"']*["'][^>]*>/gi;
const DATE_CONTAINER = /<div\b[^>]*class\s*=\s*["'][^"']*\bapx-transaction-date-container\b[^"']*["'][^>]*>/gi;
const SECTION_BOX = /<div\b[^>]*class\s*=\s*["'][^"']*\ba-box-inner\b[^"']*\ba-padding-base\b[^"']*["'][^>]*>\s*<span\b[^>]*class\s*=\s*["'][^"']*\ba-text-bold\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi;
const METHOD_COLUMN = /<div\b[^>]*class\s*=\s*["'][^"']*\ba-span9\b[^"']*["'][^>]*>/i;
const AMOUNT_SPAN = /<span\b[^>]*class\s*=\s*["'][^"']*\ba-size-base-plus\b[^"']*["'][^>]*>/i;
const MERCHANT_SPAN = /<span\b[^>]*class\s*=\s*["']a-size-base["'][^>]*>([\s\S]*?)<\/span>/i;
const LINK = /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>[\s\S]*?<\/a\s*>/gi;
const ORDER_ID = new RegExp(`^${ID_PATTERN}$`);
const CARD = /\b(Visa|Mastercard|American Express|Amex|Elo|Hipercard)\b[\s*•·-]*(\d{4})\b/i;
const UNBRANDED_CARD = /(?:^|\s)\*{2,}\s*(\d{4})\b/;
const PIX = /\bpix\b/i;

/** @param {string} text */
const fold = foldKeepSpaces;

/** @param {string} html */
function titleText(html) {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html) ?? /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return title ? toLines(title[1]).join(' ') : '';
}

/** @param {string} text @returns {{kind: 'card'|'pix'|'other', brand?: string, last4?: string}} */
function parseMethod(text) {
  const value = String(text ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (PIX.test(value)) return { kind: 'pix' };
  const card = CARD.exec(value);
  if (card) {
    const brand = /^amex$/i.test(card[1]) ? 'American Express' : card[1];
    return { kind: 'card', brand, last4: card[2] };
  }
  const generic = UNBRANDED_CARD.exec(value);
  return generic ? { kind: 'card', last4: generic[1] } : { kind: 'other' };
}

/** @param {string} text */
function normalizeMerchant(text) {
  return decodeEntities(text).replace(/\s+/g, '');
}

/** @param {string} block @returns {{orderId: string, refund: boolean} | null} */
function orderLink(block) {
  for (const match of block.matchAll(LINK)) {
    let url;
    try { url = new URL(decodeEntities(match[1]), `https://${HOSTS[0]}`); } catch { continue; }
    if (url.protocol !== 'https:' || !HOSTS.includes(url.hostname)) continue;
    const id = url.searchParams.get('orderID') ?? '';
    if (!ORDER_ID.test(id)) continue;
    const text = toLines(match[0].replace(/^<a\b[^>]*>|<\/a\s*>$/gi, '')).join(' ');
    return { orderId: id, refund: /^reembolso\b/i.test(text) };
  }
  return null;
}

/** Texto do elemento do valor: o sinal de reembolso está ali, não no início do bloco. @param {string} block */
function amountText(block) {
  const span = AMOUNT_SPAN.exec(block);
  const element = span ? elementFrom(block, span.index) : null;
  return element ? toLines(element).join(' ') : '';
}

/** @param {string} block @returns {number | null} */
function amountCents(block) {
  const money = parseMoney(amountText(block));
  return money ? money.cents : null;
}

/** @param {string} block */
function refundClass(block) {
  const span = AMOUNT_SPAN.exec(block);
  return Boolean(span && /a-color-success/.test(span[0]));
}

/** @param {string} block */
function methodText(block) {
  const column = METHOD_COLUMN.exec(block);
  const element = column ? elementFrom(block, column.index) : null;
  return element ? toLines(element).join(' ') : '';
}

/** @param {string} html @returns {{state: string, eventName: string} | null} */
function nextPage(html) {
  const clean = stripNoise(html);
  const form = /<form\b[^>]*\baction\s*=\s*["'][^"']*\/cpe\/yourpayments\/transactions[^"']*["'][^>]*>/i.exec(clean);
  const block = form ? elementFrom(clean, form.index) : null;
  if (!block) return null;
  const stateInput = /<input\b[^>]*\bname\s*=\s*["']ppw-widgetState["'][^>]*>/i.exec(block);
  const state = stateInput ? valueOf(stateInput[0]) : '';
  const next = /<input\b[^>]*\bname\s*=\s*["']([^"']*DefaultNextPageNavigationEvent[^"']*)["'][^>]*>/i.exec(block);
  if (!state || !next || /\bdisabled\b/i.test(next[0])) return null;
  return { state, eventName: decodeEntities(next[1]) };
}

/** @param {string} tag @returns {string} */
function valueOf(tag) {
  const value = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(tag);
  return value ? decodeEntities(value[1]) : '';
}

/** Página "Seus pagamentos": cobranças e reembolsos agrupados por data, com o formulário de paginação.
 * @param {string} html */
function parseTransactionsPage(html) {
  const source = String(html ?? '');
  const clean = stripNoise(source);
  const events = [];
  for (const match of clean.matchAll(SECTION_BOX)) {
    const text = toLines(match[1]).join(' ');
    if (text) events.push({ index: match.index, section: text });
  }
  for (const match of clean.matchAll(DATE_CONTAINER)) {
    const element = elementFrom(clean, match.index);
    events.push({ index: match.index, date: element ? parseDate(toLines(element).join(' ')) : null });
  }
  events.sort((a, b) => a.index - b.index);

  const transactions = [];
  let discarded = 0;
  let section = null;
  let date = null;
  let eventAt = 0;
  for (const match of clean.matchAll(LINE_ITEM)) {
    while (eventAt < events.length && events[eventAt].index < match.index) {
      const event = events[eventAt++];
      if (event.section !== undefined) section = event.section;
      else date = event.date;
    }
    const block = elementFrom(clean, match.index) ?? clean.slice(match.index);
    const link = orderLink(block);
    const cents = amountCents(block);
    if (!link || cents === null) { discarded++; continue; }
    const refund = link.refund || refundClass(block) || /^\s*\+/.test(amountText(block));
    const merchant = MERCHANT_SPAN.exec(block);
    transactions.push({
      date, section,
      method: parseMethod(methodText(block)),
      cents: refund ? Math.abs(cents) : -Math.abs(cents),
      refund,
      orderId: link.orderId,
      merchant: merchant ? normalizeMerchant(merchant[1]) : '',
    });
  }

  const recognized = transactions.length > 0 || fold(titleText(source)).includes('seus pagamentos');
  return { transactions, next: nextPage(source), recognized, discarded };
}

/** Chave estável de uma cobrança/reembolso para o registro de cobertura: pedido + data + valor + reembolso.
 * @param {{orderId: string, date: string | null, cents: number, refund: boolean}} row */
function chargeKey(row) {
  return `${row.orderId}|${row.date ?? ''}|${row.cents}|${row.refund ? 1 : 0}`;
}

module.exports = { parseTransactionsPage, parseMethod, normalizeMerchant, chargeKey };
