'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAmazon } = require('../integrations/amazon');
const fx = require('./_amazon-fixtures');
const real = require('./_amazon-detail-fixture');

const COOKIE = 'session-id=FAKE-ID-1; session-token=FAKE-TOKEN-1; x-acbbr=FAKE-X-1';
const LIST = 'https://www.amazon.com.br/gp/your-account/order-history';
const page2 = `${LIST}?startIndex=10`;
const detailUrl = id => `https://www.amazon.com.br/your-orders/order-details?orderID=${id}`;
const NOW = Date.parse('2026-11-10T12:00:00Z');

/** @param {string} body @param {string[]} cookies @param {number} [status] @param {Record<string,string>} [extra] */
function reply(body, cookies = [], status = 200, extra = {}) {
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8', ...extra });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(body, { status, headers });
}

function harness(routes) {
  const box = { value: { v: 1, state: 'active', cookie: COOKIE }, writes: 0 };
  const store = { read: () => box.value, write: v => { box.value = v; box.writes++; }, clear: () => {} };
  const sent = [];
  const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ _init) => {
    const r = routes[String(url)];
    if (r === undefined) throw new Error('unrouted');
    return (typeof r === 'function' ? r() : r).clone();
  };
  const spy = async (/** @type {any} */ url, /** @type {any} */ init) => { sent.push(init.headers.Cookie); return fetchImpl(url, init); };
  return { service: createAmazon({ store, fetchImpl: spy, now: () => NOW }), box, sent };
}
const pairs = cookie => Object.fromEntries(cookie.split('; ').map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));

test('atualiza só os cookies que já existem e grava uma vez', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.listPage([fx.IDS[0]]), ['session-token=FAKE-TOKEN-2; Path=/; Secure', 'x-acbbr=FAKE-X-2; Domain=.amazon.com.br']),
    [detailUrl(fx.IDS[0])]: reply(fx.CASES.cup.html.replace(fx.IDS[0], fx.IDS[0])) });
  await service.query();
  assert.deepEqual(pairs(box.value.cookie), { 'session-id': 'FAKE-ID-1', 'session-token': 'FAKE-TOKEN-2', 'x-acbbr': 'FAKE-X-2' });
  assert.equal(box.writes, 1);
  assert.equal(box.value.renewedAt, new Date(NOW).toISOString());
  assert.equal(/** @type {any} */ (service.status()).renewedAt, new Date(NOW).toISOString());
});

test('aceita cookie novo, de outro domínio, path diferente e valores inválidos', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.EMPTY_LIST, ['novo=FAKE-NEW', 'session-token=FAKE-OTHER; Domain=.evil.example',
    'session-id=FAKE-OK; Domain=www.amazon.com.br', 'x-acbbr=bad value; Path=/', 'outro=FAKE-PATH; Path=/gp',
    'invalido nome=FAKE; Path=/', 'controle=FAKE\x01; Path=/', 'vazio=; Path=/']) });
  await service.query();
  assert.deepEqual(pairs(box.value.cookie), { 'session-id': 'FAKE-OK', 'session-token': 'FAKE-TOKEN-1',
    'x-acbbr': 'FAKE-X-1', 'novo': 'FAKE-NEW' });
  assert.equal(box.writes, 1);
  assert.equal(box.value.renewedAt, new Date(NOW).toISOString());
});

test('cookie novo de domínio amazon.com.br e path raiz entra na sessão', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.EMPTY_LIST, ['at-acbbr=FAKE-AT; Domain=amazon.com.br; Path=/',
    'sess-at-acbbr=FAKE-SESS; Domain=.amazon.com.br', 'outro=FAKE-OK; Domain=www.amazon.com.br; Path=/']) });
  await service.query();
  assert.deepEqual(pairs(box.value.cookie), { 'session-id': 'FAKE-ID-1', 'session-token': 'FAKE-TOKEN-1',
    'x-acbbr': 'FAKE-X-1', 'at-acbbr': 'FAKE-AT', 'sess-at-acbbr': 'FAKE-SESS', 'outro': 'FAKE-OK' });
});

test('valor acima de 4096 bytes é ignorado; valor no limite entra', async () => {
  const big = 'v'.repeat(4097);
  const edge = 'w'.repeat(4096);
  const { service, box } = harness({ [LIST]: reply(fx.EMPTY_LIST, [`grande=${big}; Path=/`, `limite=${edge}; Path=/`]) });
  await service.query();
  const jar = pairs(box.value.cookie);
  assert.equal(jar.grande, undefined);
  assert.equal(jar.limite, edge);
});

test('até 60 cookies na sessão; novos acima do limite são ignorados e os existentes renovam', async () => {
  const existing = Array.from({ length: 60 }, (_, index) => `c${index}=FAKE-${index}`).join('; ');
  const record = { v: 1, state: 'active', cookie: existing };
  const box = { value: record };
  const store = { read: () => box.value, write: value => { box.value = value; }, clear() {} };
  const service = createAmazon({ store, now: () => NOW, fetchImpl: async () => reply(fx.EMPTY_LIST, ['novo=FAKE-NEW', 'c0=FAKE-0-NEW']) });
  await service.query();
  const jar = pairs(box.value.cookie);
  assert.equal(Object.keys(jar).length, 60);
  assert.equal(jar.novo, undefined);
  assert.equal(jar.c0, 'FAKE-0-NEW');
});

test('cabeçalho Cookie limitado a 8 KB: cookie novo que passa do limite é ignorado', async () => {
  const existing = ['a=' + 'x'.repeat(2600), 'b=' + 'y'.repeat(2600), 'c=' + 'z'.repeat(2600)].join('; ');
  const box = { value: { v: 1, state: 'active', cookie: existing } };
  const store = { read: () => box.value, write: value => { box.value = value; }, clear() {} };
  const service = createAmazon({ store, now: () => NOW, fetchImpl: async () => reply(fx.EMPTY_LIST, ['novo=' + 'n'.repeat(500)]) });
  await service.query();
  const jar = pairs(box.value.cookie);
  assert.equal(jar.novo, undefined);
  assert.ok(box.value.cookie.length <= 8192);
});

test('cookies existentes renovam acima de 8 KB; cookie novo continua limitado a 8 KB', async () => {
  const existing = ['a=' + 'x'.repeat(2998), 'b=' + 'y'.repeat(2998), 'c=' + 'z'.repeat(2998), 'x-acbbr=FAKE-X-1'].join('; ');
  assert.ok(existing.length > 8192 && existing.length <= 12288);
  const box = { value: { v: 1, state: 'active', cookie: existing } };
  const store = { read: () => box.value, write: value => { box.value = value; }, clear() {} };
  const service = createAmazon({ store, now: () => NOW,
    fetchImpl: async () => reply(fx.EMPTY_LIST, ['x-acbbr=FAKE-X-NEW; Path=/', 'novo=FAKE-NEW; Path=/']) });
  await service.query();
  const jar = pairs(box.value.cookie);
  assert.equal(jar['x-acbbr'], 'FAKE-X-NEW');
  assert.equal(jar.novo, undefined);
  assert.ok(box.value.cookie.length <= 12288);
});

test('limite de cookie novo registra só contagem, nunca nome ou valor', async () => {
  const captured = [];
  const originals = ['log', 'warn', 'error', 'info'].map(k => [k, console[k]]);
  for (const [k] of originals) console[k] = (...a) => captured.push(a.join(' '));
  try {
    const existing = Array.from({ length: 60 }, (_, index) => `c${index}=FAKE-${index}`).join('; ');
    const box = { value: { v: 1, state: 'active', cookie: existing } };
    const store = { read: () => box.value, write: value => { box.value = value; }, clear() {} };
    const service = createAmazon({ store, now: () => NOW, fetchImpl: async () => reply(fx.EMPTY_LIST, ['segredo-nome=FAKE-SECRET-VALUE']) });
    await service.query();
  } finally { for (const [k, fn] of originals) console[k] = fn; }
  const text = captured.join('\n');
  assert.equal(text.includes('segredo-nome'), false);
  assert.equal(text.includes('FAKE-SECRET-VALUE'), false);
  assert.match(text, /ignorado/);
});

test('remoção (Max-Age=0, Expires passado, valor vazio) não apaga', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.EMPTY_LIST, ['session-token=; Path=/', 'session-id=FAKE-GONE; Max-Age=0',
    'x-acbbr=FAKE-GONE; Expires=Thu, 01 Jan 1970 00:00:00 GMT']) });
  await service.query();
  assert.equal(box.value.cookie, COOKIE);
  assert.equal(box.value.renewedAt, undefined);
});

test('não grava em login, verificação, 429 nem em 3xx para login', async () => {
  const set = ['session-token=FAKE-TOKEN-9'];
  const cases = [
    [reply(fx.LOGIN_PAGE, set), 'AMAZON_SESSION_INVALID'],
    [reply(fx.CAPTCHA_PAGE, set), 'AMAZON_VERIFICATION_REQUIRED'],
    [reply('', set, 429), 'AMAZON_RATE_LIMITED'],
    [reply('', set, 302, { location: 'https://www.amazon.com.br/ap/signin?x=1' }), 'AMAZON_SESSION_INVALID'],
    [reply('', set, 302, { location: 'https://www.amazon.com.br/ap/cvf/request' }), 'AMAZON_VERIFICATION_REQUIRED'],
  ];
  for (const [response, code] of cases) {
    const { service, box } = harness({ [LIST]: response });
    await assert.rejects(service.query({ keepSession: true }), (/** @type {any} */ e) => e.message === code);
    assert.equal(box.value.cookie, COOKIE);
  }
});

test('bloqueio em página posterior descarta as renovações da consulta', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.listPage([fx.IDS[0]], { next: 10 }), ['session-token=FAKE-TOKEN-2']),
    [page2]: reply('', ['session-id=FAKE-ID-2'], 429), [detailUrl(fx.IDS[0])]: reply('', [], 429) });
  const result = await service.query({ keepSession: true });
  assert.equal(result.coverage.error, 'AMAZON_RATE_LIMITED');
  assert.equal(box.value.cookie, COOKIE);
});

test('a próxima requisição da mesma consulta usa o valor renovado por página 200 normal', async () => {
  const { service, sent, box } = harness({
    [LIST]: reply(fx.listPage([fx.IDS[0]], { next: 10 }), ['session-token=FAKE-TOKEN-2']),
    [page2]: reply(fx.listPage([fx.IDS[1]]), ['session-token=FAKE-TOKEN-3']),
    [detailUrl(fx.IDS[0])]: reply(fx.CASES.cup.html), [detailUrl(fx.IDS[1])]: reply(fx.CASES.shoe.html) });
  await service.query();
  assert.match(sent[0], /session-token=FAKE-TOKEN-1/);
  assert.match(sent[1], /session-token=FAKE-TOKEN-2/);
  assert.match(sent[2], /session-token=FAKE-TOKEN-3/);
  assert.equal(box.writes, 1);
  assert.match(box.value.cookie, /FAKE-TOKEN-3/);
});

test('3xx, erro HTTP e página não reconhecida no detalhe não renovam nada', async () => {
  const set = ['session-token=FAKE-TOKEN-9'];
  const cases = [
    reply('', set, 302, { location: 'https://www.amazon.com.br/gp/other' }),
    reply(fx.CASES.cup.html, set, 502),
    reply(fx.UNEXPECTED_PAGE, set),
  ];
  for (const response of cases) {
    const { service, box } = harness({ [LIST]: reply(fx.listPage([fx.IDS[0]])), [detailUrl(fx.IDS[0])]: response });
    await service.query();
    assert.equal(box.value.cookie, COOKIE);
    assert.equal(box.value.renewedAt, undefined);
  }
});

test('503 com CAPTCHA no detalhe não sobrescreve o token salvo', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.listPage([fx.IDS[0]])),
    [detailUrl(fx.IDS[0])]: reply(fx.CAPTCHA_PAGE, ['session-token=FAKE-CHALLENGE'], 503) });
  await service.query({ keepSession: true });
  assert.equal(box.value.cookie, COOKIE);
});

test('bloqueio no detalhe depois de erro não bloqueante na lista não grava nada', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.listPage([fx.IDS[0]], { next: 10 }), ['session-token=FAKE-TOKEN-2']),
    [page2]: reply('', [], 502), [detailUrl(fx.IDS[0])]: reply('', ['session-id=FAKE-ID-2'], 429) });
  const result = await service.query({ keepSession: true });
  assert.equal(result.coverage.error, 'AMAZON_UPSTREAM_ERROR');
  assert.equal(box.value.cookie, COOKIE);
  assert.equal(box.value.renewedAt, undefined);
  assert.equal(box.value.lastSync.code, 'AMAZON_RATE_LIMITED');
});

test('falha ao gravar não interrompe a consulta e nenhum valor aparece em erro ou log', async () => {
  const captured = [];
  const originals = ['log', 'warn', 'error', 'info'].map(k => [k, console[k]]);
  for (const [k] of originals) console[k] = (...a) => captured.push(a.join(' '));
  try {
    const box = { value: { v: 1, state: 'active', cookie: COOKIE } };
    const store = { read: () => box.value, write: () => { throw new Error('AMAZON_STORAGE_ERROR'); }, clear() {} };
    const service = createAmazon({ store, now: () => NOW,
      fetchImpl: async () => reply(fx.EMPTY_LIST, ['session-token=FAKE-TOKEN-SECRET']) });
    const result = await service.query();
    assert.equal(result.orders.length, 0);
    assert.equal(box.value.cookie, COOKIE);
  } finally { for (const [k, fn] of originals) console[k] = fn; }
  assert.equal(captured.join('\n').includes('FAKE-TOKEN'), false);
  assert.deepEqual(captured, ['[amazon] renovação da sessão não gravada']);
});

test('a renovação por Set-Cookie preserva savedAt e a sessão conectada', async () => {
  const { service, box } = harness({ [LIST]: reply(fx.EMPTY_LIST, ['session-token=FAKE-TOKEN-2']) });
  box.value = { ...box.value, savedAt: '2026-11-01T08:00:00.000Z', validatedAt: '2026-11-01T08:00:00.000Z' };
  await service.query();
  assert.equal(box.value.savedAt, '2026-11-01T08:00:00.000Z');
  assert.equal(/** @type {any} */ (service).savedAt(), '2026-11-01T08:00:00.000Z');
  assert.equal(box.value.renewedAt, new Date(NOW).toISOString());
  assert.match(box.value.cookie, /FAKE-TOKEN-2/);
});

test('fallback sem getSetCookie separa cookies com vírgula no Expires', async () => {
  const response = { status: 200, headers: { get: n => ({ 'content-type': 'text/html', 'set-cookie':
    'session-token=FAKE-TOKEN-5; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/, x-acbbr=FAKE-X-5; Path=/' })[n.toLowerCase()] ?? null },
    body: new Response(fx.EMPTY_LIST).body, clone() { return this; } };
  const box = { value: { v: 1, state: 'active', cookie: COOKIE } };
  const store = { read: () => box.value, write: v => { box.value = v; }, clear() {} };
  const service = createAmazon({ store, now: () => NOW, fetchImpl: /** @type {any} */ (async () => response) });
  await service.query();
  assert.deepEqual(pairs(box.value.cookie), { 'session-id': 'FAKE-ID-1', 'session-token': 'FAKE-TOKEN-5', 'x-acbbr': 'FAKE-X-5' });
});

const REAL_URL = detailUrl(real.DETAIL_ID);
const realList = () => reply(fx.listPage([real.DETAIL_ID]));

test('detalhe 200 no layout data-component com o ID esperado renova o token', async () => {
  const { service, box } = harness({ [LIST]: realList(),
    [REAL_URL]: reply(real.realDetailPage(), ['session-token=FAKE-TOKEN-2; Path=/']) });
  const result = await service.query();
  assert.equal(result.orders[0].detail.id, real.DETAIL_ID);
  assert.equal(pairs(box.value.cookie)['session-token'], 'FAKE-TOKEN-2');
  assert.equal(box.value.renewedAt, new Date(NOW).toISOString());
});

test('detalhe com ID diferente ou sem componente de ID não renova', async () => {
  const semId = real.realDetailPage().replace(/data-component="orderId"/, 'data-component="outro"');
  for (const body of [real.realDetailPage({ id: '222-2222222-2222222' }), semId]) {
    const { service, box } = harness({ [LIST]: realList(), [REAL_URL]: reply(body, ['session-token=FAKE-TOKEN-9']) });
    await service.query();
    assert.equal(box.value.cookie, COOKIE);
    assert.equal(box.value.renewedAt, undefined);
  }
});

test('CAPTCHA com HTTP 200 e 3xx/5xx no detalhe real não renovam', async () => {
  const set = ['session-token=FAKE-TOKEN-9'];
  const cases = [reply(fx.CAPTCHA_PAGE, set), reply(real.realDetailPage(), set, 502),
    reply('', set, 302, { location: 'https://www.amazon.com.br/gp/other' })];
  for (const response of cases) {
    const { service, box } = harness({ [LIST]: realList(), [REAL_URL]: response });
    await service.query({ keepSession: true });
    assert.equal(box.value.cookie, COOKIE);
  }
});
