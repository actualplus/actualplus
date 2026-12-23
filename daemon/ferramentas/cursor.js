'use strict';
// @ts-check
// Paginação por chave (keyset) com cursor assinado, para contratos MCP novos. As ferramentas
// já publicadas seguem com o offset de `comum.js`; nada aqui as altera.
//
// Cursor: `v1.<dados em base64url>.<HMAC-SHA256>`. Os dados trazem o hash do orçamento, o hash
// do contrato com os filtros, a ordenação, a última chave composta entregue, a marca d'água
// (hash do conjunto na primeira página) e o prazo. São legíveis pelo cliente, mas não
// alteráveis; o segredo nunca sai deste módulo.

const crypto = require('node:crypto');
const { PAGE_MAX, toolError } = require('./comum.js');

const VERSION = 'v1';
const SECRET_BYTES = 32;
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const MAX_LENGTH = 1024;

/** Esquema do parâmetro `cursor` de um contrato que usa este módulo. */
const SIGNED_CURSOR = Object.freeze({ type: 'string', maxLength: MAX_LENGTH,
  description: 'nextCursor da chamada anterior, com os mesmos filtros' });

/**
 * @typedef {[string, 'asc'|'desc'][]} Order campos da chave; o conjunto deles é único por linha
 * @typedef {{contract: string, budgetId: string, filters: Record<string, unknown>,
 *   calendar?: unknown}} Scope `calendar`: de onde vieram as datas das linhas
 * @typedef {{rows: Record<string, any>[], scope: Scope, order: Order, size?: number,
 *   cursor?: unknown}} Query
 */

const refuse = reason => toolError(`invalid_cursor: ${reason}; refaça a consulta sem cursor`);

/** JSON com as chaves ordenadas: o mesmo conteúdo dá sempre o mesmo texto. @returns {string} */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const digest = value => crypto.createHash('sha256').update(canonical(value)).digest('base64url')
  .slice(0, 22);

/** Filtro ausente, `undefined` e `null` são o mesmo pedido. @param {Scope} scope */
function scopeHashes({ contract, budgetId, filters, calendar }) {
  if (!contract || !budgetId) throw new Error('cursor: scope exige contract e budgetId');
  const present = Object.fromEntries(Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== null));
  return { budget: digest(budgetId), query: digest({ contract, filters: present }),
    ...(calendar === undefined ? {} : { calendar: digest(calendar) }) };
}

/** @param {Order} order @param {number} size */
function checkShape(order, size) {
  const valid = order.length > 0 && order.every(([field, direction]) =>
    field && (direction === 'asc' || direction === 'desc'));
  if (!valid) throw new Error('cursor: order deve listar [campo, asc|desc]');
  if (!Number.isInteger(size) || size < 1 || size > PAGE_MAX) {
    throw new Error(`cursor: size deve ser inteiro de 1 a ${PAGE_MAX}`);
  }
}

/** @param {Record<string, any>} row @param {Order} order @returns {(string|number)[]} */
const keyOf = (row, order) => order.map(([field]) => {
  const value = row[field];
  if (typeof value !== 'string' && !Number.isFinite(value)) {
    throw new Error(`cursor: chave de ordenação ausente ou inválida no campo ${field}`);
  }
  return value;
});

/** Compara duas chaves na ordenação pedida; texto por código, sem depender de locale. */
function compareKeys(a, b, order) {
  for (const [index, [field, direction]] of order.entries()) {
    if (typeof a[index] !== typeof b[index]) {
      throw new Error(`cursor: tipos misturados no campo ${field}`);
    }
    if (a[index] === b[index]) continue;
    const result = a[index] < b[index] ? -1 : 1;
    return direction === 'asc' ? result : -result;
  }
  return 0;
}

/** @param {Record<string, any>[]} rows @param {Order} order */
function sortByKey(rows, order) {
  const keyed = rows.map(row => ({ row, key: keyOf(row, order) }))
    .sort((a, b) => compareKeys(a.key, b.key, order));
  const repeated = keyed.slice(1)
    .some((item, i) => compareKeys(keyed[i].key, item.key, order) === 0);
  if (repeated) throw new Error('cursor: chave repetida; inclua um campo único em order');
  return keyed;
}

/** Assina e confere o texto do cursor. @param {Buffer} secret */
function signer(secret) {
  const key = crypto.createSecretKey(secret);
  const mac = text => crypto.createHmac('sha256', key).update(text).digest('base64url');

  /** @param {object} data */
  function encode(data) {
    const body = `${VERSION}.${Buffer.from(JSON.stringify(data)).toString('base64url')}`;
    const cursor = `${body}.${mac(body)}`;
    if (cursor.length > MAX_LENGTH) throw new Error('cursor: chave de ordenação longa demais');
    return cursor;
  }

  /** @param {unknown} cursor */
  function decode(cursor) {
    const parts = String(cursor).split('.');
    if (parts[0] !== VERSION) throw refuse('versão desconhecida');
    const [version, payload, signature] = parts;
    const expected = Buffer.from(mac(`${version}.${payload}`));
    const received = Buffer.from(signature ?? '');
    if (parts.length !== 3 || received.length !== expected.length
        || !crypto.timingSafeEqual(received, expected)) throw refuse('assinatura inválida');
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  }

  return { encode, decode };
}

/** Recusa cursor vencido ou emitido para outro escopo. */
function checkCursor(data, { budget, query, calendar, order, at }) {
  if (at >= data.e) throw refuse('expirado');
  if (data.b !== budget) throw refuse('emitido para outro orçamento');
  if (data.f !== query) throw refuse('emitido para outros filtros ou outra consulta');
  if (data.c !== calendar) {
    throw refuse('a fonte do calendário dos agendamentos listados mudou desde a primeira página'
      + ' (orçamento aberto ou fechado no servidor, ou agendamentos alterados)');
  }
  if (canonical(data.o) !== canonical(order)) throw refuse('emitido com outra ordenação');
}

const changed = (marcaInicial, marcaAtual) => ({ code: 'dados_alterados',
  message: 'Os dados mudaram desde a primeira página: totais e linhas já entregues podem estar'
    + ' desatualizados; para um retrato consistente, refaça a consulta sem cursor.',
  marcaInicial, marcaAtual });

/**
 * Cria o paginador. Sem `secret`, sorteia um por processo (reiniciar invalida os cursores).
 *
 * A função devolvida recebe o conjunto inteiro já filtrado e entrega a página seguinte à
 * última chave vista. Linha inserida antes dessa chave não aparece e linha cuja chave mudou
 * pode reaparecer; nos dois casos o resultado traz `aviso`.
 * @param {{secret?: Buffer, now?: () => number, ttlMs?: number}} [options]
 */
function createPager({ secret = crypto.randomBytes(SECRET_BYTES), now = Date.now,
  ttlMs = DEFAULT_TTL_MS } = {}) {
  if (secret.length < SECRET_BYTES) {
    throw new Error(`cursor: o segredo precisa de ao menos ${SECRET_BYTES} bytes`);
  }
  const { encode, decode } = signer(secret);

  /** @param {Query} input */
  return function paginate({ rows, scope, order, size = PAGE_MAX, cursor }) {
    checkShape(order, size);
    const { budget, query, calendar } = scopeHashes(scope);
    const at = now();
    const seen = cursor === undefined || cursor === null ? null : decode(cursor);
    if (seen) checkCursor(seen, { budget, query, calendar, order, at });
    const keyed = sortByKey(rows, order);
    const mark = digest(keyed.map(item => item.row));
    const first = seen?.w ?? mark;
    const rest = seen ? keyed.filter(item => compareKeys(item.key, seen.k, order) > 0) : keyed;
    const slice = rest.slice(0, size);
    const next = rest.length > slice.length
      ? { nextCursor: encode({ b: budget, f: query, c: calendar, o: order, k: slice.at(-1)?.key, w: first,
        e: at + ttlMs }) }
      : {};
    return { rows: slice.map(item => item.row), ...next,
      ...(first === mark ? {} : { aviso: changed(first, mark) }) };
  };
}

module.exports = { createPager, SIGNED_CURSOR };
