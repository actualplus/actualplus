'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAmazon } = require('../integrations/amazon');
const fx = require('./_amazon-fixtures');
const pay = require('./_amazon-transactions-fixture');

const COOKIE = 'session-id=FAKE-SESSION; x-acbbr=FAKE-ACBBR';
const LIST = 'https://www.amazon.com.br/gp/your-account/order-history';
const TRANSACTIONS = 'https://www.amazon.com.br/cpe/yourpayments/transactions';
const detailUrl = id => `https://www.amazon.com.br/your-orders/order-details?orderID=${id}`;
const NOW = Date.parse('2026-11-12T12:00:00Z');

const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });

function harness(routes) {
  const calls = [];
  const store = { value: { v: 1, state: 'active', cookie: COOKIE }, read() { return this.value; },
    write(value) { this.value = value; }, clear() { this.value = null; } };
  const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers, body: init.body });
    const route = routes[String(url)];
    if (route === undefined) throw new Error(`unrouted ${url}`);
    const value = typeof route === 'function' ? await route(init) : route;
    return value instanceof Response ? value.clone() : value;
  };
  return { service: createAmazon({ store, fetchImpl, now: () => NOW }), calls, store };
}

const listWithTitles = (ids, overrides = {}) => html(fx.listPage(ids, { dates: Object.fromEntries(ids.map(id => [id, '4 de novembro de 2026'])),
  contents: Object.fromEntries(ids.map(id => [id, overrides[id] ?? '<a href="/dp/B0CUPSTAN1">Copo</a>'])) }));

test('consulta com transações pagina por POST com estado e evento, sem cookie em URL', async () => {
  const page1 = pay.page({ groups: [{ date: '4 de novembro de 2026', lines: [pay.line()] }], next: 'PAGE-2' });
  const page2 = pay.page({ groups: [{ date: '4 de outubro de 2026', lines: [pay.line({ amount: pay.REFUND_VALUE, refund: true })] }] });
  const { service, calls } = harness({
    [LIST]: listWithTitles([pay.ORDER.retail, pay.ORDER.refund]),
    [TRANSACTIONS]: init => (init.method === 'POST' ? html(page2) : html(page1)),
  });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.transactions.length, 2);
  assert.deepEqual(result.transactions.map(item => [item.orderId, item.cents, item.refund]),
    [[pay.ORDER.retail, -15327, false], [pay.ORDER.refund, 4499, true]]);
  assert.equal(result.transactionsPage.recognized, true);
  assert.equal(result.transactionsPage.pagesRead, 2);
  assert.equal(result.transactionsPage.stopReason, 'no_next_page');

  const get = calls.filter(call => call.url === TRANSACTIONS && call.method === 'GET');
  const post = calls.filter(call => call.url === TRANSACTIONS && call.method === 'POST');
  assert.equal(get.length, 1);
  assert.equal(post.length, 1);
  assert.equal(post[0].headers.Origin, 'https://www.amazon.com.br');
  assert.equal(post[0].headers.Referer, TRANSACTIONS);
  assert.equal(post[0].headers['Sec-Fetch-Site'], 'same-origin');
  assert.equal(post[0].headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(post[0].headers.Cookie, COOKIE);
  const body = new URLSearchParams(post[0].body);
  assert.equal(body.get('ppw-widgetState'), 'STATE-PAGE-2&TOKEN');
  assert.equal(body.get('ppw-widgetEvent:DefaultNextPageNavigationEvent:{"nextPageKey":"PAGE-2"}'), '');
  assert.equal([...body.keys()].length, 2);
  assert.ok(!String(post[0].body).includes('FAKE-SESSION'));
});

test('a página de transações também renova os cookies da sessão', async () => {
  const page = pay.page({ groups: [{ date: '4 de novembro de 2026', lines: [pay.line()] }] });
  const { service, store } = harness({
    [LIST]: listWithTitles([pay.ORDER.retail]),
    [TRANSACTIONS]: html(page, 200, { 'set-cookie': 'session-token=NEW-VALUE; Path=/; Domain=.amazon.com.br' }),
  });
  await service.query({ withTransactions: true });
  assert.match(store.value.cookie, /session-token=NEW-VALUE/);
});

test('para ao passar da janela de 60 dias e não segue a próxima página', async () => {
  const page1 = pay.page({ groups: [{ date: '4 de novembro de 2026', lines: [pay.line()] }], next: 'PAGE-2' });
  const page2 = pay.page({ groups: [{ date: '1 de agosto de 2026', lines: [pay.line()] }], next: 'PAGE-3' });
  const { service, calls } = harness({
    [LIST]: listWithTitles([pay.ORDER.retail]),
    [TRANSACTIONS]: init => html(init.method === 'POST' ? page2 : page1),
  });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.transactionsPage.pagesRead, 2);
  assert.equal(result.transactionsPage.stopReason, 'window');
  const posts = calls.filter(call => call.method === 'POST');
  assert.equal(posts.length, 1);
  assert.ok(!String(posts[0].body).includes('PAGE-3'));
});

test('página repetida encerra a paginação mesmo com botão de próxima', async () => {
  const page = pay.page({ groups: [{ date: '4 de novembro de 2026', lines: [pay.line()] }], next: 'PAGE-2' });
  const { service, calls } = harness({
    [LIST]: listWithTitles([pay.ORDER.retail]),
    [TRANSACTIONS]: html(page),
  });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.transactionsPage.stopReason, 'repeated_page');
  assert.equal(result.transactionsPage.pagesRead, 2);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('limite de 3 páginas de transações por consulta', async () => {
  const seen = [];
  const { service, calls } = harness({
    [LIST]: listWithTitles([pay.ORDER.retail]),
    [TRANSACTIONS]: init => {
      const key = String(init.method) === 'POST' ? String(init.body).includes('PAGE-3') ? 3 : String(init.body).includes('PAGE-2') ? 2 : 0 : 1;
      if (seen.includes(key)) throw new Error('página repetida não deveria ser pedida');
      seen.push(key);
      const month = 11 - key;
      return html(pay.page({ groups: [{ date: `4 de ${month === 10 ? 'outubro' : 'novembro'} de 2026`, lines: [pay.line()] }], next: `PAGE-${key + 1}` }));
    },
  });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.transactionsPage.pagesRead, 3);
  assert.equal(result.transactionsPage.stopReason, 'page_limit');
  assert.equal(calls.filter(call => call.method === 'POST').length, 2);
});

test('sem botão de próxima encerra com uma página', async () => {
  const { service } = harness({ [LIST]: listWithTitles([pay.ORDER.retail]),
    [TRANSACTIONS]: html(pay.page({ groups: [{ date: '4 de novembro de 2026', lines: [pay.line()] }] })) });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.transactionsPage.pagesRead, 1);
  assert.equal(result.transactionsPage.stopReason, 'no_next_page');
});

test('página não reconhecida cai no fluxo de detalhes atual', async () => {
  const ids = fx.IDS.slice(0, 2);
  const { service, calls } = harness({
    [LIST]: html(fx.listPage(ids)),
    [TRANSACTIONS]: html(fx.UNEXPECTED_PAGE),
    [detailUrl(ids[0])]: html(fx.CASES.cup.html),
    [detailUrl(ids[1])]: html(fx.CASES.shoe.html),
  });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.transactionsPage.recognized, false);
  assert.deepEqual(result.transactions, []);
  assert.deepEqual(result.orders.map(order => order.id), ids);
  assert.ok(result.orders.every(order => order.detail));
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
});

test('com transações, o detalhe só abre quando falta título ou há parcelamento, dentro do limite', async () => {
  const ids = ['702-0000000-0000011', '702-0000000-0000012', '702-0000000-0000013', '702-0000000-0000014', '702-0000000-0000015'];
  const lines = ids.map((orderId, index) => pay.line({ amount: `-R$ ${10 + index},00`, orderId }));
  const { service, calls } = harness({
    [LIST]: html(fx.listPage(ids, { dates: Object.fromEntries(ids.map(id => [id, '4 de novembro de 2026'])), contents: {
      [ids[0]]: '<a href="/dp/B0CUPSTAN1">Com título</a>',
      [ids[1]]: '',
      [ids[2]]: '<a href="/dp/B0SHOEMIZ1">Parcelado</a><span>2 x R$ 5,00</span>',
      [ids[3]]: '',
      [ids[4]]: '',
    } })),
    [TRANSACTIONS]: html(pay.page({ groups: [{ date: '4 de novembro de 2026', lines }] })),
    [detailUrl(ids[1])]: html(fx.detailPage(ids[1], fx.product('B0ABCDEFG1', 'Item 2') + fx.row('Total do pedido', 'R$ 11,00'))),
    [detailUrl(ids[2])]: html(fx.detailPage(ids[2], fx.product('B0ABCDEFG2', 'Item 3') + fx.row('Total do pedido', 'R$ 12,00'))),
    [detailUrl(ids[3])]: html(fx.detailPage(ids[3], fx.product('B0ABCDEFG3', 'Item 4') + fx.row('Total do pedido', 'R$ 13,00'))),
  });
  const result = await service.query({ withTransactions: true });
  const details = calls.filter(call => call.url.includes('order-details')).map(call => new URL(call.url).searchParams.get('orderID'));
  assert.deepEqual(details, [ids[1], ids[2], ids[3]]);
  assert.ok(result.orders[0].detail === null);
  assert.equal(result.transactionsPage.pagesRead, 1);
});

test('cobrança já registrada não relê o detalhe nem para recuperar o título', async () => {
  const id = '702-0000000-0000021';
  const tx = pay.line({ amount: '-R$ 20,00', orderId: id });
  const key = `${id}|2026-11-04|-2000|0`;
  const routes = {
    [LIST]: html(fx.listPage([id], { dates: { [id]: '4 de novembro de 2026' }, contents: { [id]: '' } })),
    [TRANSACTIONS]: html(pay.page({ groups: [{ date: '4 de novembro de 2026', lines: [tx] }] })),
    [detailUrl(id)]: html(fx.detailPage(id, fx.product('B0ABCDEFG1', 'Item') + fx.row('Total do pedido', 'R$ 20,00'))),
  };
  const first = harness(routes);
  await first.service.query({ withTransactions: true });
  assert.deepEqual(first.calls.filter(call => call.url.includes('order-details')).map(call => call.url), [detailUrl(id)]);

  const second = harness(routes);
  await second.service.query({ withTransactions: true, knownCharges: new Set([key]) });
  assert.equal(second.calls.filter(call => call.url.includes('order-details')).length, 0);
});

test('login, desafio e 429 na página de transações seguem os mesmos códigos', async () => {
  const cases = [[html(fx.LOGIN_PAGE), 'AMAZON_SESSION_INVALID'], [html(fx.CAPTCHA_PAGE), 'AMAZON_VERIFICATION_REQUIRED'], [html('x', 429), 'AMAZON_RATE_LIMITED']];
  for (const [page, code] of cases) {
    const { service } = harness({ [LIST]: listWithTitles([pay.ORDER.retail]), [TRANSACTIONS]: page });
    await assert.rejects(service.query({ withTransactions: true }), { message: code });
  }
});

test('bloqueio na paginação de transações interrompe os detalhes seguintes', async () => {
  const id = '702-0000000-0000031';
  const page1 = pay.page({ groups: [{ date: '4 de novembro de 2026', lines: [pay.line({ amount: '-R$ 20,00', orderId: id })] }], next: 'PAGE-2' });
  const { service, calls } = harness({
    [LIST]: html(fx.listPage([id], { dates: { [id]: '4 de novembro de 2026' }, contents: { [id]: '' } })),
    [TRANSACTIONS]: init => (init.method === 'POST' ? html('x', 429) : html(page1)),
    [detailUrl(id)]: html(fx.detailPage(id, fx.product('B0ABCDEFG1', 'Item') + fx.row('Total do pedido', 'R$ 20,00'))),
  });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.transactionsPage.stopReason, 'error');
  assert.equal(result.transactionsPage.error, 'AMAZON_RATE_LIMITED');
  assert.equal(result.coverage.stopReason, 'error');
  assert.equal(result.coverage.error, 'AMAZON_RATE_LIMITED');
  assert.equal(result.coverage.detailsRead, 0);
  assert.equal(calls.filter(call => call.url.includes('order-details')).length, 0);
});

test('lista de pedidos bloqueada não inicia a página de transações', async () => {
  const id = fx.IDS[0];
  const first = html(fx.listPage([id], { dates: { [id]: '4 de novembro de 2026' },
    contents: { [id]: '<a href="/dp/B0CUPSTAN1">Copo</a>' }, next: 10 }));
  const { service, calls } = harness({
    [LIST]: first,
    [`${LIST}?startIndex=10`]: html('x', 429),
    [TRANSACTIONS]: html(pay.page()),
  });
  const result = await service.query({ withTransactions: true });
  assert.equal(result.coverage.stopReason, 'error');
  assert.equal(result.coverage.error, 'AMAZON_RATE_LIMITED');
  assert.equal(result.transactionsPage.recognized, false);
  assert.equal(calls.filter(call => call.url === TRANSACTIONS).length, 0);
  assert.equal(calls.filter(call => call.url.includes('order-details')).length, 0);
});
