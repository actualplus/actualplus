'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { createAmazon, browserHeaders } = require('../integrations/amazon');
const fx = require('./_amazon-fixtures');

const LIST = 'https://www.amazon.com.br/gp/your-account/order-history';
const page2 = `${LIST}?startIndex=10`;
const detailUrl = id => `https://www.amazon.com.br/your-orders/order-details?orderID=${id}`;
const COOKIE = 'session-id=FAKE-ID-1; x-acbbr=FAKE-X-1';
const NOW = Date.parse('2026-11-10T12:00:00Z');

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const FIREFOX_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';
const EDGE_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const GENERIC = 'Mozilla/5.0 (compatible; ActualPlus)';

const CHROME_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7';
const SIMPLE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const LANGUAGE = 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7';

function harness(record, routes) {
  const box = { value: record };
  const store = { read: () => box.value, write: value => { box.value = value; }, clear: () => { box.value = null; } };
  const calls = [];
  const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ init) => {
    calls.push({ url: String(url), headers: init.headers });
    const route = routes[String(url)];
    if (route === undefined) throw new Error('unrouted');
    return (typeof route === 'function' ? route() : route).clone();
  };
  return { service: createAmazon({ store, fetchImpl, now: () => NOW }), calls, box };
}

const record = userAgent => ({ v: 1, state: 'active', cookie: COOKIE, userAgent });
const reply = body => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });

test('perfil Chrome macOS: cabeçalhos de navegador coerentes com o UA', () => {
  const headers = browserHeaders(CHROME_MAC);
  assert.equal(headers.Accept, CHROME_ACCEPT);
  assert.equal(headers['Accept-Encoding'], 'gzip, deflate, br');
  assert.equal(headers['Accept-Language'], LANGUAGE);
  assert.equal(headers['Sec-Ch-Ua'], '"Chromium";v="131", "Google Chrome";v="131", "Not.A/Brand";v="24"');
  assert.equal(headers['Sec-Ch-Ua-Mobile'], '?0');
  assert.equal(headers['Sec-Ch-Ua-Platform'], '"macOS"');
  assert.equal(headers['Sec-Fetch-Dest'], 'document');
  assert.equal(headers['Sec-Fetch-Mode'], 'navigate');
  assert.equal(headers['Sec-Fetch-User'], '?1');
  assert.equal(headers['Upgrade-Insecure-Requests'], '1');
});

test('perfil Chrome Android: mobile e plataforma Android', () => {
  const headers = browserHeaders(CHROME_ANDROID);
  assert.equal(headers['Sec-Ch-Ua'], '"Chromium";v="131", "Google Chrome";v="131", "Not.A/Brand";v="24"');
  assert.equal(headers['Sec-Ch-Ua-Mobile'], '?1');
  assert.equal(headers['Sec-Ch-Ua-Platform'], '"Android"');
  assert.equal(headers['Sec-Fetch-User'], '?1');
});

test('perfil Edge: marca Microsoft Edge no Sec-Ch-Ua', () => {
  const headers = browserHeaders(EDGE_WIN);
  assert.equal(headers['Sec-Ch-Ua'], '"Chromium";v="131", "Microsoft Edge";v="131", "Not.A/Brand";v="24"');
  assert.equal(headers['Sec-Ch-Ua-Platform'], '"Windows"');
});

test('perfil Safari: sem Sec-Ch-Ua e sem Sec-Fetch-User', () => {
  const headers = browserHeaders(SAFARI_MAC);
  assert.equal(headers.Accept, SIMPLE_ACCEPT);
  assert.equal(headers['Accept-Encoding'], 'gzip, deflate, br');
  assert.equal(headers['Accept-Language'], LANGUAGE);
  for (const name of Object.keys(headers)) assert.ok(!name.startsWith('Sec-Ch-Ua'), name);
  assert.equal(headers['Sec-Fetch-Dest'], 'document');
  assert.equal(headers['Sec-Fetch-Mode'], 'navigate');
  assert.equal(headers['Sec-Fetch-User'], undefined);
  assert.equal(headers['Upgrade-Insecure-Requests'], undefined);
});

test('perfil Firefox: sem Sec-Ch-Ua, com Sec-Fetch e Upgrade-Insecure-Requests', () => {
  const headers = browserHeaders(FIREFOX_WIN);
  assert.equal(headers.Accept, SIMPLE_ACCEPT);
  assert.equal(headers['Accept-Encoding'], 'gzip, deflate, br');
  assert.equal(headers['Accept-Language'], LANGUAGE);
  for (const name of Object.keys(headers)) assert.ok(!name.startsWith('Sec-Ch-Ua'), name);
  assert.equal(headers['Sec-Fetch-Dest'], 'document');
  assert.equal(headers['Sec-Fetch-Mode'], 'navigate');
  assert.equal(headers['Sec-Fetch-User'], '?1');
  assert.equal(headers['Upgrade-Insecure-Requests'], '1');
});

test('UA genérico mantém o comportamento anterior, sem Sec-Fetch', () => {
  assert.deepEqual(browserHeaders(GENERIC), { Accept: 'text/html', 'Accept-Language': 'pt-BR,pt;q=0.9' });
  assert.deepEqual(browserHeaders('Mozilla/5.0 (Unknown/1.0)'), { Accept: 'text/html', 'Accept-Language': 'pt-BR,pt;q=0.9' });
});

test('primeira lista: Sec-Fetch-Site none e sem Referer; seguintes usam same-origin e a lista anterior', async () => {
  const { service, calls } = harness(record(CHROME_MAC), {
    [LIST]: reply(fx.listPage([fx.IDS[0]], { next: 10 })),
    [page2]: reply(fx.listPage([fx.IDS[1]])),
    [detailUrl(fx.IDS[0])]: reply(fx.CASES.cup.html),
    [detailUrl(fx.IDS[1])]: reply(fx.CASES.shoe.html),
  });
  await service.query();
  assert.equal(calls.length, 4);
  assert.equal(calls[0].headers['Sec-Fetch-Site'], 'none');
  assert.equal(calls[0].headers.Referer, undefined);
  assert.equal(calls[1].headers['Sec-Fetch-Site'], 'same-origin');
  assert.equal(calls[1].headers.Referer, LIST);
  assert.equal(calls[2].headers['Sec-Fetch-Site'], 'same-origin');
  assert.equal(calls[2].headers.Referer, page2);
  assert.equal(calls[3].headers['Sec-Fetch-Site'], 'same-origin');
  assert.equal(calls[3].headers.Referer, page2);
  for (const call of calls) {
    assert.equal(call.headers['User-Agent'], CHROME_MAC);
    assert.equal(call.headers['Sec-Ch-Ua-Platform'], '"macOS"');
  }
});

test('conectar também é a primeira navegação da sessão', async () => {
  const { service, calls } = harness(null, { [LIST]: reply(fx.EMPTY_LIST) });
  await service.connect(COOKIE, CHROME_MAC);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['Sec-Fetch-Site'], 'none');
  assert.equal(calls[0].headers.Referer, undefined);
});

test('resposta com br/gzip é descomprimida pelo fetch e o limite vale para os bytes lidos', async t => {
  const body = fx.EMPTY_LIST;
  const encoded = { br: zlib.brotliCompressSync(body), gzip: zlib.gzipSync(body) };
  const server = http.createServer((req, res) => {
    const encoding = String(req.url).includes('gzip') ? 'gzip' : 'br';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': encoding });
    res.end(encoded[encoding]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const local = encoding => async (/** @type {any} */ _url, /** @type {any} */ init) => fetch(`http://127.0.0.1:${port}/${encoding}`, init);

  for (const encoding of ['br', 'gzip']) {
    const store = { value: record(CHROME_MAC), read() { return this.value; }, write(value) { this.value = value; }, clear() {} };
    const ok = createAmazon({ store, fetchImpl: local(encoding), now: () => NOW });
    const result = await ok.query();
    assert.equal(result.coverage.stopReason, 'empty', encoding);
  }

  const store = { value: record(CHROME_MAC), read() { return this.value; }, write(value) { this.value = value; }, clear() {} };
  const limited = createAmazon({ store, fetchImpl: local('br'), now: () => NOW, limits: { maxBytes: 64 } });
  await assert.rejects(limited.query(), (/** @type {any} */ error) => error.message === 'AMAZON_TOO_LARGE');
});
