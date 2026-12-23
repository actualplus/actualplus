'use strict';
// Paginação por cursor assinado dos contratos MCP novos (daemon/ferramentas/cursor.js):
// keyset com chave composta, escopo, expiração e marca d'água. Dados sintéticos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createPager, SIGNED_CURSOR } = require('../daemon/ferramentas/cursor.js');
const C = require('../daemon/ferramentas/comum.js');

const SECRET = Buffer.alloc(32, 7);
const TTL = 60_000;
/** @type {import('../daemon/ferramentas/cursor.js').Order} */
const ORDER = [['date', 'desc'], ['id', 'asc']];
const SCOPE = { contract: 'exemplo', budgetId: 'orcamento-sintetico-1',
  filters: { flow: 'despesa' } };

/** Sete linhas, cinco na mesma data, fora de ordem. */
const fixture = () => [
  ['e', '2026-06-10'], ['b', '2026-06-10'], ['g', '2026-06-09'], ['a', '2026-06-11'],
  ['d', '2026-06-10'], ['c', '2026-06-10'], ['f', '2026-06-10'],
].map(([id, date]) => ({ id, date, amount: -100 }));

function setup(start = 1_000_000) {
  const clock = { now: start };
  const paginate = createPager({ secret: SECRET, now: () => clock.now, ttlMs: TTL });
  const ask = (rows, cursor, extra = {}) =>
    paginate({ rows, cursor, scope: SCOPE, order: ORDER, size: 3, ...extra });
  return { clock, paginate, ask };
}

const ids = page => page.rows.map(row => row.id);

/** Percorre as páginas, chamando `rows()` a cada uma. */
function walk(ask, rows) {
  const pages = [];
  let cursor;
  do {
    pages.push(ask(rows(pages.length), cursor));
    cursor = pages.at(-1).nextCursor;
    assert.ok(pages.length < 20, 'paginação não termina');
  } while (cursor);
  return pages;
}

const refused = pattern => error => {
  assert.equal(error.toolError, true, 'recusa tem de ser erro de ferramenta');
  assert.match(error.message, pattern);
  return true;
};

test('datas iguais com ids distintos: nenhuma linha repetida nem pulada', () => {
  const { ask } = setup();
  const pages = walk(ask, fixture);
  assert.deepEqual(pages.map(ids), [['a', 'b', 'c'], ['d', 'e', 'f'], ['g']]);
  assert.ok(pages.every(page => !('aviso' in page)), 'sem mudança não há aviso');
});

test('ordem de chegada das linhas não importa para a página nem para a marca', () => {
  const { ask } = setup();
  const second = ask(fixture().reverse(), ask(fixture()).nextCursor);
  assert.deepEqual(ids(second), ['d', 'e', 'f']);
  assert.equal(second.aviso, undefined);
});

test('chave numérica e direção por campo', () => {
  const { paginate } = setup();
  const rows = [2, 10, 1, 33].map(id => ({ id }));
  /** @type {import('../daemon/ferramentas/cursor.js').Order} */
  const order = [['id', 'asc']];
  const query = { rows, scope: SCOPE, order, size: 2 };
  const first = paginate(query);
  const second = paginate({ ...query, cursor: first.nextCursor });
  assert.deepEqual([...ids(first), ...ids(second)], [1, 2, 10, 33]);
  assert.equal(second.nextCursor, undefined);
});

test('inserção entre páginas: sem repetir nem pular, com aviso verificável até o fim', () => {
  const { ask } = setup();
  const changed = () => [...fixture(),
    { id: 'bb', date: '2026-06-10', amount: -1 }, // antes da última chave vista
    { id: 'dd', date: '2026-06-10', amount: -1 }]; // depois dela
  const pages = walk(ask, index => (index === 0 ? fixture() : changed()));
  assert.deepEqual(pages.flatMap(ids), ['a', 'b', 'c', 'd', 'dd', 'e', 'f', 'g']);
  assert.equal(pages[0].aviso, undefined);
  for (const page of pages.slice(1)) {
    assert.equal(page.aviso.code, 'dados_alterados');
    assert.match(page.aviso.message, /refaça a consulta sem cursor/);
    assert.notEqual(page.aviso.marcaInicial, page.aviso.marcaAtual);
  }
  assert.equal(pages[1].aviso.marcaInicial, pages.at(-1).aviso.marcaInicial,
    'a marca inicial é a da primeira página');
});

test('edição de valor e remoção da última linha vista também são avisadas', () => {
  const { ask } = setup();
  const cursor = ask(fixture()).nextCursor;
  const edited = fixture().map(row => (row.id === 'a' ? { ...row, amount: -999 } : row));
  assert.equal(ask(edited, cursor).aviso.code, 'dados_alterados');
  const removed = ask(fixture().filter(row => row.id !== 'c'), cursor);
  assert.deepEqual(ids(removed), ['d', 'e', 'f']);
  assert.equal(removed.aviso.code, 'dados_alterados');
});

test('cursor adulterado, ilegível ou de outro segredo é recusado pela assinatura', () => {
  const { ask } = setup();
  const [version, payload, mac] = ask(fixture()).nextCursor.split('.');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  const forged = Buffer.from(JSON.stringify({ ...data, e: data.e + TTL })).toString('base64url');
  const flipped = mac.slice(0, -1) + (mac.endsWith('A') ? 'B' : 'A');
  const other = createPager({ secret: Buffer.alloc(32, 8), now: () => 1_000_000 });
  const foreign = other({ rows: fixture(), scope: SCOPE, order: ORDER, size: 3 }).nextCursor;
  for (const cursor of [`${version}.${forged}.${mac}`, `${version}.${payload}.${flipped}`,
    `${version}.${payload}.${mac.slice(2)}`, `${version}.${payload}`, `${version}.${payload}.`,
    `${version}.${payload}.${mac}.x`, foreign]) {
    assert.throws(() => ask(fixture(), cursor), refused(/invalid_cursor: assinatura/), cursor);
  }
});

test('versão desconhecida é recusada, inclusive o cursor por offset antigo', () => {
  const { ask } = setup();
  const [, payload] = ask(fixture()).nextCursor.split('.');
  const mac = crypto.createHmac('sha256', SECRET).update(`v2.${payload}`).digest('base64url');
  for (const cursor of [`v2.${payload}.${mac}`, C.encodeCursor(3), 'lixo', '', 42]) {
    assert.throws(() => ask(fixture(), cursor), refused(/invalid_cursor: versão/), `${cursor}`);
  }
});

test('expiração com relógio injetado; cada página renova o prazo', () => {
  const { clock, ask } = setup();
  const first = ask(fixture()).nextCursor;
  clock.now += TTL - 1;
  const second = ask(fixture(), first).nextCursor;
  clock.now += 1;
  assert.throws(() => ask(fixture(), first), refused(/invalid_cursor: expirado/));
  assert.deepEqual(ids(ask(fixture(), second)), ['g']);
});

test('outro orçamento, outro filtro, outro contrato ou outra ordenação são recusados', () => {
  const { ask } = setup();
  const cursor = ask(fixture()).nextCursor;
  const withScope = patch => () => ask(fixture(), cursor, { scope: { ...SCOPE, ...patch } });
  assert.throws(withScope({ budgetId: 'orcamento-sintetico-2' }), refused(/outro orçamento/));
  assert.throws(withScope({ filters: { flow: 'receita' } }), refused(/outros filtros/));
  assert.throws(withScope({ filters: {} }), refused(/outros filtros/));
  assert.throws(withScope({ contract: 'outro' }), refused(/outros filtros/));
  assert.throws(() => ask(fixture(), cursor, { order: [['date', 'asc'], ['id', 'asc']] }),
    refused(/outra ordenação/));
});

test('mesmos filtros noutra ordem de chaves ou com null explícito continuam valendo', () => {
  const { ask } = setup();
  const scope = filters => ({ scope: { ...SCOPE, filters } });
  const cursor = ask(fixture(), undefined, scope({ flow: 'despesa', text: 'x' })).nextCursor;
  const again = scope({ text: 'x', accountIds: null, to: undefined, flow: 'despesa' });
  assert.deepEqual(ids(ask(fixture(), cursor, again)), ['d', 'e', 'f']);
});

test('o cursor não expõe segredo, orçamento nem filtros, e cabe no esquema', () => {
  const { ask } = setup();
  const scope = { ...SCOPE, filters: { text: 'termo-reservado' } };
  const cursor = ask(fixture(), undefined, { scope }).nextCursor;
  const decoded = Buffer.from(cursor.split('.')[1], 'base64url').toString('utf8');
  for (const hidden of [SCOPE.budgetId, 'termo-reservado', SECRET.toString('base64url'),
    SECRET.toString('hex')]) {
    assert.ok(!decoded.includes(hidden) && !cursor.includes(hidden), hidden);
  }
  assert.ok(cursor.length <= SIGNED_CURSOR.maxLength);
});

test('sem segredo informado, cada processo sorteia o seu; segredo curto é recusado', () => {
  const query = { rows: fixture(), scope: SCOPE, order: ORDER, size: 3 };
  const [one, two] = [createPager(), createPager()];
  const cursor = one(query).nextCursor;
  assert.deepEqual(ids(one({ ...query, cursor })), ['d', 'e', 'f']);
  assert.throws(() => two({ ...query, cursor }), refused(/assinatura/));
  assert.throws(() => createPager({ secret: Buffer.alloc(31) }), /32 bytes/);
});

test('contrato mal montado falha como erro de programação, não do cliente', () => {
  const { ask } = setup();
  const programming = pattern => error => !error.toolError && pattern.test(error.message);
  const row = { id: 'a', date: '2026-06-10' };
  assert.throws(() => ask([row, { ...row }]), programming(/chave repetida/));
  assert.throws(() => ask([{ date: '2026-06-10' }]), programming(/chave de ordenação/));
  assert.throws(() => ask([{ id: 'a', date: null }]), programming(/chave de ordenação/));
  assert.throws(() => ask([row, { id: 1, date: '2026-06-10' }]), programming(/tipos misturados/));
  assert.throws(() => ask([row], undefined, { size: 0 }), programming(/size/));
  assert.throws(() => ask([row], undefined, { size: C.PAGE_MAX + 1 }), programming(/size/));
  assert.throws(() => ask([row], undefined, { order: [] }), programming(/order/));
  assert.throws(() => ask([row], undefined, { order: [['id', 'up']] }), programming(/order/));
  assert.throws(() => ask([row], undefined, { scope: { contract: 'x', filters: {} } }),
    programming(/budgetId/));
  const huge = ['a', 'b'].map(id => ({ id: id.repeat(2000), date: '2026-06-10' }));
  assert.throws(() => ask(huge, undefined, { size: 1 }), programming(/longa demais/));
});

test('lista vazia e página final não devolvem cursor', () => {
  const { ask } = setup();
  assert.deepEqual(ask([]), { rows: [] });
  assert.equal(ask(fixture(), undefined, { size: 7 }).nextCursor, undefined);
});

// ─── Como um contrato novo adota o módulo ────────────────────────────────────

test('exemplo de adoção: esquema, escopo com filtros resolvidos e aviso na saída', () => {
  const paginate = createPager({ secret: SECRET });
  const inputSchema = { type: 'object', additionalProperties: false, required: [],
    properties: { desde: C.DATE, cursor: SIGNED_CURSOR } };
  const execute = (sources, args) => {
    C.validateArgs(inputSchema, args);
    // Filtros já com os defaults aplicados: se o default mudar (virada do dia), o cursor cai.
    const filters = { desde: args.desde ?? `${sources.today.slice(0, 7)}-01` };
    return paginate({ rows: sources.rows.filter(row => row.date >= filters.desde),
      scope: { contract: 'exemplo', budgetId: sources.budgetId, filters },
      order: ORDER, size: 3, cursor: args.cursor });
  };
  const sources = { today: '2026-06-12', budgetId: 'orcamento-sintetico-1', rows: fixture() };
  const first = execute(sources, {});
  assert.deepEqual(ids(execute(sources, { cursor: first.nextCursor })), ['d', 'e', 'f']);
  assert.throws(() => execute({ ...sources, today: '2026-07-01' }, { cursor: first.nextCursor }),
    refused(/outros filtros/));
});
