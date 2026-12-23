'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAmazon } = require('../integrations/amazon');
const fx = require('./_amazon-fixtures');

const COOKIE = 'session-id=SECRET-SESSION-ID; session-token=SECRET-TOKEN-VALUE; x-acbbr=SECRET-ACBBR-VALUE';
const LIST = 'https://www.amazon.com.br/gp/your-account/order-history';
const detailUrl = id => `https://www.amazon.com.br/your-orders/order-details?orderID=${id}`;
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });

function memoryStore(initial = null) {
  const box = { value: initial, writes: 0 };
  return { box, read: () => box.value, write: value => { box.value = value; box.writes++; }, clear: () => { box.value = null; } };
}

/** @param {Record<string, any>} routes URL -> Response | () => Response | Error */
function harness(routes, options = {}) {
  const calls = [];
  const store = options.store || memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), cookie: init.headers?.Cookie ?? init.headers?.cookie, redirect: init.redirect, signal: init.signal });
    const route = routes[String(url)];
    if (route === undefined) throw new Error(`unrouted ${url}`);
    const value = typeof route === 'function' ? await route(init) : route;
    if (value instanceof Error) throw value;
    return value instanceof Response ? value.clone() : value;
  };
  const service = createAmazon({ store, fetchImpl, now: options.now, limits: options.limits });
  return { service, calls, store };
}

const lastSync = service => /** @type {any} */ (service.status()).lastSync;
const rejectsWith = (promise, code) => assert.rejects(promise, (/** @type {any} */ error) => { assert.equal(error.message, code); return true; });

test('conectar valida a sessão na lista, envia o cookie só ao host e guarda cifrável', async () => {
  const store = memoryStore();
  const { service, calls } = harness({ [LIST]: html(fx.listPage([fx.IDS[0]])) }, { store });
  const result = await service.connect(COOKIE);
  assert.deepEqual(Object.keys(result).sort(), ['connected', 'state', 'userAgentSaved', 'validatedAt']);
  assert.equal(result.state, 'active');
  assert.equal(store.box.value.cookie, COOKIE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, LIST);
  assert.equal(calls[0].cookie, COOKIE);
  assert.equal(calls[0].redirect, 'manual');
  assert.ok(!JSON.stringify(result).includes('SECRET'));
});

test('cookie malformado é recusado antes de qualquer rede', async () => {
  const { service, calls, store } = harness({});
  for (const bad of ['', '   ', 'sem-igual', 'a=b\r\nX-Evil: 1', 'a=b\nc=d', 'a=ã', 'a=b;;', 'x'.repeat(13000) + '=1', '=valor', 'a b=c']) {
    await rejectsWith(service.connect(bad), 'AMAZON_CONFIG_INVALID');
  }
  assert.equal(calls.length, 0);
  assert.equal(store.box.writes, 0);
});

test('aceita prefixo "Cookie:" colado do navegador e normaliza', async () => {
  const store = memoryStore();
  const { service, calls } = harness({ [LIST]: html(fx.EMPTY_LIST) }, { store });
  await service.connect('Cookie: a=1; b=2; x-acbbr=3');
  assert.equal(calls[0].cookie, 'a=1; b=2; x-acbbr=3');
  assert.equal(store.box.value.cookie, 'a=1; b=2; x-acbbr=3');
});

test('colagem sem cookie de sessão da Amazon é recusada sem rede e sem tocar na sessão salva', async () => {
  const old = { v: 1, state: 'active', cookie: 'old=1; x-acbbr=old; savedAt=2026-11-01' };
  for (const cookie of ['a=1; b=2', 'session-id=1; at-acbbrx=2', 'x-acbb=1; sess-at=2']) {
    const store = memoryStore(old);
    const { service, calls } = harness({ [LIST]: html(fx.EMPTY_LIST) }, { store });
    await rejectsWith(service.connect(cookie), 'AMAZON_SESSION_INCOMPLETE');
    assert.equal(calls.length, 0);
    assert.deepEqual(store.box.value, old);
    assert.equal(store.box.writes, 0);
  }
});

test('connect aceita cada cookie de sessão da Amazon Brasil', async () => {
  for (const name of ['at-acbbr', 'x-acbbr', 'sess-at-acbbr']) {
    const cookie = `session-id=1; ${name}=FAKE`;
    const store = memoryStore();
    const { service, calls } = harness({ [LIST]: html(fx.EMPTY_LIST) }, { store });
    await service.connect(cookie);
    assert.equal(calls.length, 1, name);
    assert.equal(store.box.value.cookie, cookie);
  }
});

test('HTTP 200 de login ou desafio não conecta nem vira lista vazia', async () => {
  for (const [page, code] of [[fx.LOGIN_PAGE, 'AMAZON_SESSION_INVALID'], [fx.CAPTCHA_PAGE, 'AMAZON_VERIFICATION_REQUIRED'], [fx.UNEXPECTED_PAGE, 'AMAZON_UNEXPECTED_PAGE']]) {
    const store = memoryStore();
    const { service } = harness({ [LIST]: html(page) }, { store });
    await rejectsWith(service.connect(COOKIE), code);
    assert.equal(store.box.value, null);
  }
});

test('falha ao substituir mantém a sessão anterior', async () => {
  const old = { v: 1, state: 'active', cookie: 'old=1' };
  const store = memoryStore(old);
  const { service } = harness({ [LIST]: html(fx.LOGIN_PAGE) }, { store });
  await rejectsWith(service.connect(COOKIE), 'AMAZON_SESSION_INVALID');
  assert.deepEqual(store.box.value, old);
});

test('redirecionamento não é seguido; login e desafio são classificados, o resto é inconclusivo', async () => {
  const cases = [['https://www.amazon.com.br/ap/signin?openid=x', 'AMAZON_SESSION_INVALID'],
    ['/ap/signin', 'AMAZON_SESSION_INVALID'], ['/ap/cvf/request', 'AMAZON_VERIFICATION_REQUIRED'],
    ['/errors/validateCaptcha', 'AMAZON_VERIFICATION_REQUIRED'], ['https://evil.example/ap/signin', 'AMAZON_REDIRECT_UNKNOWN'],
    ['/outro/lugar', 'AMAZON_REDIRECT_UNKNOWN'], ['http://www.amazon.com.br/ap/signin', 'AMAZON_REDIRECT_UNKNOWN']];
  for (const [location, code] of cases) {
    const { service, calls } = harness({ [LIST]: new Response(null, { status: 302, headers: { location } }) },
      { store: memoryStore() });
    await rejectsWith(service.connect(COOKIE), code);
    assert.equal(calls.length, 1, `redirect para ${location} não pode ser seguido`);
  }
  const { service } = harness({ [LIST]: new Response(null, { status: 302 }) }, { store: memoryStore() });
  await rejectsWith(service.connect(COOKIE), 'AMAZON_REDIRECT_UNKNOWN');
});

test('falha de rede não apaga o cookie nem declara expiração', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { service } = harness({ [LIST]: new TypeError(`fetch failed ${COOKIE}`) }, { store });
  await assert.rejects(service.query(), (/** @type {any} */ error) => {
    assert.equal(error.message, 'AMAZON_NETWORK_ERROR');
    assert.ok(!JSON.stringify(error, Object.getOwnPropertyNames(error)).includes('SECRET'));
    return true;
  });
  assert.equal(store.box.value.cookie, COOKIE);
  assert.equal(service.status().state, 'active');
});

test('429, 5xx e tipos não HTML têm códigos próprios', async () => {
  const cases = [[html('x', 429), 'AMAZON_RATE_LIMITED'], [html('x', 503), 'AMAZON_UPSTREAM_ERROR'],
    [html('x', 404), 'AMAZON_UPSTREAM_ERROR'], [new Response('{}', { headers: { 'content-type': 'application/json' } }), 'AMAZON_UNEXPECTED_PAGE']];
  for (const [response, code] of cases) {
    const { service } = harness({ [LIST]: response });
    await rejectsWith(service.query(), code);
  }
});

test('corpo acima do limite falha, com e sem Content-Length', async () => {
  const limits = { maxBytes: 1024 };
  const big = 'x'.repeat(2048);
  const declared = html(big, 200, { 'content-length': '2048' });
  const streamed = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } }), { headers: { 'content-type': 'text/html' } });
  for (const response of [declared, streamed]) {
    const { service } = harness({ [LIST]: response }, { limits });
    await rejectsWith(service.query(), 'AMAZON_TOO_LARGE');
  }
});

test('limite de 4 MiB é o padrão', async () => {
  const { service } = harness({ [LIST]: html('x'.repeat(4 * 1024 * 1024 + 1)) });
  await rejectsWith(service.query(), 'AMAZON_TOO_LARGE');
});

test('timeout de rede aborta a requisição', async () => {
  const hang = init => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const { service, calls } = harness({ [LIST]: hang }, { limits: { requestMs: 20 } });
  await rejectsWith(service.query(), 'AMAZON_TIMEOUT');
  assert.equal(calls[0].signal.aborted, true);
});

test('prazo total interrompe a coleta e devolve o que já foi lido', async () => {
  let clock = 0;
  const { service } = harness({ [LIST]: () => { clock += 60; return html(fx.listPage(fx.IDS.slice(0, 2), { next: 10 })); },
    [detailUrl(fx.IDS[0])]: html(fx.CASES.cup.html.replaceAll(fx.IDS[0], fx.IDS[0])) },
  { now: () => clock, limits: { totalMs: 50 } });
  const result = await service.query();
  assert.equal(result.coverage.stopReason, 'deadline');
  assert.equal(result.coverage.complete, false);
  assert.deepEqual(result.orders.map(o => o.id), fx.IDS.slice(0, 2));
});

test('consulta: três páginas, três detalhes, dedupe e cobertura parcial', async () => {
  const p = (ids, next) => html(fx.listPage(ids, { next }));
  const ids = ['702-0000001-0000001', '702-0000002-0000002', '702-0000003-0000003', '702-0000004-0000004', '702-0000005-0000005', '702-0000006-0000006', '702-0000007-0000007'];
  const routes = { [LIST]: p(ids.slice(0, 3), 10), [`${LIST}?startIndex=10`]: p([ids[2], ...ids.slice(3, 5)], 20),
    [`${LIST}?startIndex=20`]: p(ids.slice(5, 7), 30) };
  for (const id of ids) routes[detailUrl(id)] = html(fx.detailPage(id, fx.product('B0ABCDEFG1', 'Item') + fx.row('Total do pedido', 'R$ 10,00')));
  const { service, calls } = harness(routes);
  const result = await service.query();
  assert.deepEqual(result.orders.map(o => o.id), ids);
  assert.equal(result.coverage.pagesRead, 3);
  assert.equal(result.coverage.pagesLimit, 3);
  assert.equal(result.coverage.stopReason, 'page_limit');
  assert.equal(result.coverage.detailsRead, 3);
  assert.equal(result.coverage.detailsLimit, 3);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.coverage.period, null);
  assert.equal(result.orders.filter(o => o.detail).length, 3);
  assert.equal(calls.filter(c => c.url.includes('order-details')).length, 3);
  assert.ok(calls.every(c => c.url.startsWith('https://www.amazon.com.br/') && c.cookie === COOKIE && c.redirect === 'manual'));
});

test('página repetida e ausência de IDs novos encerram a paginação', async () => {
  const same = html(fx.listPage([fx.IDS[0]], { next: 10 }));
  const repeated = harness({ [LIST]: same, [`${LIST}?startIndex=10`]: same, [detailUrl(fx.IDS[0])]: html(fx.CASES.cup.html) });
  assert.equal((await repeated.service.query()).coverage.stopReason, 'repeated_page');
  const subset = harness({ [LIST]: html(fx.listPage([fx.IDS[0], fx.IDS[1]], { next: 10 })),
    [`${LIST}?startIndex=10`]: html(fx.listPage([fx.IDS[1]], { next: 20 })),
    [detailUrl(fx.IDS[0])]: html(fx.CASES.cup.html), [detailUrl(fx.IDS[1])]: html(fx.CASES.shoe.html) });
  assert.equal((await subset.service.query()).coverage.stopReason, 'no_new_ids');
});

test('índice de paginação que não avança não é seguido', async () => {
  const { service, calls } = harness({ [LIST]: html(fx.listPage([fx.IDS[0]], { next: 0 })), [detailUrl(fx.IDS[0])]: html(fx.CASES.cup.html) });
  const result = await service.query();
  assert.equal(result.coverage.stopReason, 'unrecognized_pagination');
  assert.equal(calls.filter(c => c.url.includes('startIndex')).length, 0);
});

test('sem próxima página reconhecida e todos os detalhes lidos, a cobertura é completa sobre o que a lista mostra', async () => {
  const { service } = harness({ [LIST]: html(fx.listPage(fx.IDS.slice(0, 2))), [detailUrl(fx.IDS[0])]: html(fx.CASES.cup.html), [detailUrl(fx.IDS[1])]: html(fx.CASES.shoe.html) });
  const result = await service.query();
  assert.equal(result.coverage.stopReason, 'no_next_page');
  assert.equal(result.coverage.complete, true);
});

test('três casos financeiros sintéticos: valores rotulados, parcelas só quando explícitas', async () => {
  const { service } = harness({ [LIST]: html(fx.listPage(fx.IDS)), ...Object.fromEntries(Object.values(fx.CASES).map(c => [detailUrl(c.id), html(c.html)])) });
  const { orders } = await service.query();
  const [cup, shoe, sauce] = orders.map(o => o.detail);
  const total = d => d.values.find(v => v.label === 'total').cents;
  assert.deepEqual([total(cup), total(shoe), total(sauce)], [15327, 15990, 2475]);
  assert.equal(cup.values.find(v => v.label === 'promotion').cents, -2874);
  assert.equal(cup.installments.state, 'not_stated');
  assert.deepEqual(shoe.installments.entries.map(e => [e.count, e.amountCents]), [[3, 5330]]);
  assert.equal(sauce.installments.state, 'not_stated');
  for (const detail of [cup, shoe, sauce]) {
    assert.ok(!('charged' in detail) && !('paidCents' in detail) && !('paymentMethod' in detail));
  }
});

test('detalhe que não confirma o ID fica sem dados, sem derrubar a consulta', async () => {
  const { service } = harness({ [LIST]: html(fx.listPage(fx.IDS.slice(0, 2))), [detailUrl(fx.IDS[0])]: html(fx.CASES.shoe.html), [detailUrl(fx.IDS[1])]: html(fx.CASES.shoe.html) });
  const { orders, coverage } = await service.query();
  assert.equal(orders[0].detail, null);
  assert.equal(orders[0].detailError, 'AMAZON_UNEXPECTED_PAGE');
  assert.equal(orders[1].detail.id, fx.IDS[1]);
  assert.equal(coverage.complete, false);
});

test('falha na segunda página ou em detalhe vira cobertura parcial', async () => {
  const net = harness({ [LIST]: html(fx.listPage([fx.IDS[0]], { next: 10 })), [`${LIST}?startIndex=10`]: new TypeError('x'), [detailUrl(fx.IDS[0])]: new TypeError('x') });
  const result = await net.service.query();
  assert.equal(result.coverage.stopReason, 'error');
  assert.equal(result.coverage.error, 'AMAZON_NETWORK_ERROR');
  assert.equal(result.orders[0].detailError, 'AMAZON_NETWORK_ERROR');
  assert.equal(result.coverage.complete, false);
});

test('429 ou verificação na segunda página não inicia nenhum detalhe', async () => {
  const cases = [[html('x', 429), 'AMAZON_RATE_LIMITED'], [html(fx.CAPTCHA_PAGE), 'AMAZON_VERIFICATION_REQUIRED']];
  for (const [page, code] of cases) {
    const { service, calls } = harness({ [LIST]: html(fx.listPage(fx.IDS.slice(0, 2), { next: 10 })), [`${LIST}?startIndex=10`]: page });
    const result = await service.query();
    assert.deepEqual(calls.map(call => call.url), [LIST, `${LIST}?startIndex=10`]);
    assert.deepEqual(result.orders.map(order => order.id), fx.IDS.slice(0, 2));
    assert.equal(result.coverage.stopReason, 'error');
    assert.equal(result.coverage.error, code);
    assert.equal(result.coverage.detailsRead, 0);
    assert.equal(result.coverage.complete, false);
  }
});

test('lista vazia com evidência devolve estado vazio', async () => {
  const { service } = harness({ [LIST]: html(fx.EMPTY_LIST) });
  const result = await service.query();
  assert.deepEqual(result.orders, []);
  assert.equal(result.coverage.stopReason, 'empty');
});

test('login confirmado durante a consulta pausa a coleta e descarta o cookie', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { service, calls } = harness({ [LIST]: html(fx.listPage([fx.IDS[0]])), [detailUrl(fx.IDS[0])]: html(fx.LOGIN_PAGE) }, { store });
  await rejectsWith(service.query(), 'AMAZON_SESSION_INVALID');
  assert.equal(service.status().state, 'invalid');
  assert.equal(JSON.stringify(store.box.value).includes('SECRET'), false);
  const before = calls.length;
  await rejectsWith(service.query(), 'AMAZON_SESSION_INVALID');
  assert.equal(calls.length, before);
});

test('desafio durante a consulta não declara expiração', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { service } = harness({ [LIST]: html(fx.CAPTCHA_PAGE) }, { store });
  await rejectsWith(service.query(), 'AMAZON_VERIFICATION_REQUIRED');
  assert.equal(store.box.value.cookie, COOKIE);
  assert.equal(service.status().state, 'active');
});

test('sem sessão guardada, consultar exige conectar', async () => {
  const { service, calls } = harness({}, { store: memoryStore() });
  assert.deepEqual(service.status(), { connected: false, state: 'none', userAgentSaved: false });
  await rejectsWith(service.query(), 'AMAZON_SESSION_REQUIRED');
  assert.equal(calls.length, 0);
});

test('Set-Cookie de cookie existente renova a sessão guardada (detalhes em amazon-renew)', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { service } = harness({ [LIST]: html(fx.EMPTY_LIST, 200, { 'set-cookie': 'session-token=NEW; Path=/; Domain=.amazon.com.br' }) }, { store });
  await service.query();
  assert.equal(store.box.value.cookie, 'session-id=SECRET-SESSION-ID; session-token=NEW; x-acbbr=SECRET-ACBBR-VALUE');
});

test('desconectar remove a sessão e consultas seguintes exigem conectar', async () => {
  const { service, store } = harness({});
  assert.deepEqual(await service.disconnect(), { connected: false, state: 'none', userAgentSaved: false });
  assert.equal(store.box.value, null);
});

test('status não expõe segredo nem nomes de cookies', () => {
  const { service } = harness({});
  const text = JSON.stringify(service.status());
  assert.ok(!text.includes('SECRET') && !text.includes('session-id'));
});

/** Resposta de erro com corpo que nunca termina; `state.cancelled` registra o cancelamento. */
function unfinishedResponse(status, headers) {
  const state = { cancelled: 0 };
  const body = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { state.cancelled++; } });
  return { state, response: { status, headers: new Headers(headers), body: { cancel: () => body.cancel(), getReader: () => body.getReader() } } };
}

test('respostas de erro cancelam o corpo inacabado antes de propagar o erro', async () => {
  const cases = [
    ['429', 429, { 'content-type': 'text/html' }, 'AMAZON_RATE_LIMITED'],
    ['redirect', 302, { location: 'https://www.amazon.com.br/ap/signin' }, 'AMAZON_SESSION_INVALID'],
    ['status 500', 500, { 'content-type': 'text/html' }, 'AMAZON_UPSTREAM_ERROR'],
    ['não HTML', 200, { 'content-type': 'application/json' }, 'AMAZON_UNEXPECTED_PAGE'],
  ];
  for (const [label, status, headers, code] of cases) {
    const { state, response } = unfinishedResponse(status, headers);
    const { service } = harness({ [LIST]: () => response });
    await rejectsWith(service.query(), code);
    assert.equal(state.cancelled, 1, `${label}: corpo não cancelado`);
  }
});

test('consulta: cada pedido traz a data do cartão da lista (ou null)', async () => {
  const dates = { [fx.IDS[0]]: '5 de março de 2025' };
  const { service } = harness({ [LIST]: html(fx.listPage(fx.IDS.slice(0, 2), { dates })),
    [detailUrl(fx.IDS[0])]: html(fx.CASES.cup.html), [detailUrl(fx.IDS[1])]: html(fx.CASES.shoe.html) });
  const { orders } = await service.query();
  assert.deepEqual(orders[0].date, { iso: '2025-03-05', source: 'Pedido realizado | 5 de março de 2025', confidence: 'confirmed' });
  assert.equal(orders[1].date, null);
});

test('consulta para a conciliação: sessão inválida mantém o cookie e registra o estado', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { service } = harness({ [LIST]: html(fx.LOGIN_PAGE) }, { store, now: () => 1000 });
  await rejectsWith(service.query({ keepSession: true }), 'AMAZON_SESSION_INVALID');
  assert.equal(store.box.value.cookie, COOKIE);
  assert.equal(store.box.value.state, 'active');
  assert.deepEqual(lastSync(service), { code: 'AMAZON_SESSION_INVALID', at: new Date(1000).toISOString() });
});

test('consulta para a conciliação: verificação e 429 registram o código sem tocar no cookie', async () => {
  for (const [response, code] of [[html(fx.CAPTCHA_PAGE), 'AMAZON_VERIFICATION_REQUIRED'], [html('x', 429), 'AMAZON_RATE_LIMITED']]) {
    const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
    const { service, calls } = harness({ [LIST]: response }, { store });
    await rejectsWith(service.query({ keepSession: true }), code);
    assert.equal(calls.length, 1);
    assert.equal(store.box.value.cookie, COOKIE);
    assert.equal(lastSync(service).code, code);
  }
});

test('consulta bem-sucedida limpa o último erro registrado', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE, lastSync: { code: 'AMAZON_RATE_LIMITED', at: 'x' } });
  const { service } = harness({ [LIST]: html(fx.EMPTY_LIST) }, { store });
  await service.query({ keepSession: true });
  assert.equal(lastSync(service), undefined);
});

test('consulta manual com sessão inválida continua descartando o cookie', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { service } = harness({ [LIST]: html(fx.LOGIN_PAGE) }, { store });
  await rejectsWith(service.query(), 'AMAZON_SESSION_INVALID');
  assert.equal(store.box.value.state, 'invalid');
  assert.equal(store.box.value.cookie, undefined);
});

test('consulta para a conciliação: 429 no detalhe devolve o já lido e registra o código', async () => {
  const store = memoryStore({ v: 1, state: 'active', cookie: COOKIE });
  const { service, calls } = harness({ [LIST]: html(fx.listPage(fx.IDS.slice(0, 2))),
    [detailUrl(fx.IDS[0])]: html('x', 429) }, { store });
  const result = await service.query({ keepSession: true });
  assert.equal(result.coverage.error, 'AMAZON_RATE_LIMITED');
  assert.equal(calls.filter(c => c.url.includes('order-details')).length, 1);
  assert.equal(store.box.value.cookie, COOKIE);
  assert.equal(lastSync(service).code, 'AMAZON_RATE_LIMITED');
});
