'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createMercadoLivre } = require('../integrations/mercado-livre');

function fixture(overrides = {}) {
  let saved = null;
  let clock = 1000000;
  const calls = [];
  const store = { read: () => saved, write: value => { saved = value; }, clear: () => { saved = null; } };
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), ...options });
    if (String(url).endsWith('/oauth/token')) return Response.json({
      access_token: 'access-secret', refresh_token: 'refresh-secret', expires_in: 21600,
    });
    if (String(url).endsWith('/users/me')) return Response.json({ id: 123 });
    return Response.json({ results: [{ id: 987, date_created: '2026-11-01T12:00:00Z',
      currency_id: 'BRL', total_amount: 30, paid_amount: 30, buyer: { address: 'never return' },
      order_items: [{ item: { title: 'Livro', id: 'MLB123' }, quantity: 1, unit_price: 30 }] }], paging: { total: 1 } });
  };
  const client = createMercadoLivre({ clientId: '1234', clientSecret: 'app-secret',
    redirectUri: 'https://dash.example/api/integrations/mercado-livre/callback',
    store, fetchImpl, now: () => clock, ...overrides });
  return { client, store, calls, advance: ms => { clock += ms; } };
}
function callback(url, additions = {}) {
  return new URLSearchParams({ state: new URL(url).searchParams.get('state'), code: 'auth-code', ...additions });
}

// Sem vínculo de sessão, a autorização poderia substituir a conta conectada de outro usuário.
test('OAuth usa PKCE S256 e só aceita a sessão original; state é de uso único', async () => {
  const { client, calls, store } = fixture();
  const url = client.start('session-a');
  const auth = new URL(url);
  assert.equal(auth.origin, 'https://auth.mercadolivre.com.br');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(auth.searchParams.get('client_id'), '1234');
  assert.ok(auth.searchParams.get('state').length >= 32);
  await assert.rejects(client.complete('session-b', callback(url)), { message: 'MELI_STATE_INVALID' });
  await client.complete('session-a', callback(url));
  const tokenRequest = new URLSearchParams(calls[0].body);
  assert.equal(tokenRequest.get('client_secret'), 'app-secret');
  const verifier = tokenRequest.get('code_verifier');
  assert.equal(crypto.createHash('sha256').update(verifier).digest('base64url'), auth.searchParams.get('code_challenge'));
  assert.equal(store.read().accessToken, 'access-secret');
  await assert.rejects(client.complete('session-a', callback(url)), { message: 'MELI_STATE_INVALID' });
  assert.equal(calls.length, 1);
});

test('state ausente, expirado, cancelado ou duplicado não faz troca de token', async () => {
  const { client, advance, calls } = fixture();
  await assert.rejects(client.complete('a', new URLSearchParams('code=x')), { message: 'MELI_STATE_INVALID' });
  const expired = client.start('a');
  advance(10 * 60 * 1000);
  await assert.rejects(client.complete('a', callback(expired)), { message: 'MELI_STATE_INVALID' });
  const denied = client.start('a');
  await assert.rejects(client.complete('a', callback(denied, { error: 'access_denied' })), { message: 'MELI_CONSENT_DENIED' });
  await assert.rejects(client.complete('a', callback(denied)), { message: 'MELI_STATE_INVALID' });
  const duplicate = callback(client.start('a'));
  duplicate.append('state', duplicate.get('state'));
  await assert.rejects(client.complete('a', duplicate), { message: 'MELI_STATE_INVALID' });
  assert.equal(calls.length, 0);
});

test('callbacks simultâneos trocam o mesmo código uma única vez', async () => {
  const { client, calls } = fixture();
  const query = callback(client.start('a'));
  const results = await Promise.allSettled([client.complete('a', query), client.complete('a', query)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(calls.length, 1);
});

test('consulta a identidade e pedidos do comprador; amostra não contém tokens ou endereço', async () => {
  const { client, calls } = fixture();
  await assert.rejects(client.probe(), { message: 'MELI_AUTH_REQUIRED' });
  await client.complete('a', callback(client.start('a')));
  const result = await client.probe();
  assert.equal(result.buyerId, '123');
  assert.equal(result.orders[0].items[0].title, 'Livro');
  assert.equal(result.orders[0].id, '987');
  assert.equal(result.total, 1);
  const request = new URL(calls[2].url);
  assert.equal(request.searchParams.get('buyer'), '123');
  assert.equal(request.searchParams.get('limit'), '10');
  assert.equal(calls[2].headers.Authorization, 'Bearer access-secret');
  assert.ok(calls.every(c => c.redirect === 'error' && c.signal));
  const serialized = JSON.stringify(result);
  for (const secret of ['access-secret', 'refresh-secret', 'app-secret', 'never return']) assert.ok(!serialized.includes(secret));
});

test('refresh concorrente ocorre uma vez e persiste refresh_token rotacionado', async () => {
  let refreshes = 0;
  const { client, store } = fixture({ fetchImpl: async url => {
    if (String(url).endsWith('/oauth/token')) {
      refreshes++;
      return Response.json({ access_token: 'new-access', refresh_token: 'rotated', expires_in: 3600 });
    }
    if (String(url).endsWith('/users/me')) return Response.json({ id: 123 });
    return Response.json({ results: [], paging: { total: 0 } });
  } });
  store.write({ accessToken: 'old', refreshToken: 'old-refresh', expiresAt: 0 });
  await Promise.all([client.probe(), client.probe()]);
  assert.equal(refreshes, 1);
  assert.equal(store.read().refreshToken, 'rotated');
  assert.equal(store.read().accessToken, 'new-access');
});

test('desconectar invalida state e apaga tokens mesmo com operação em andamento', async () => {
  let release = () => {};
  const barrier = new Promise(resolve => { release = () => resolve(null); });
  const { client, store } = fixture({ fetchImpl: async () => {
    await barrier;
    return Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
  } });
  const first = callback(client.start('a'));
  const pending = callback(client.start('b'));
  const completing = client.complete('a', first);
  const disconnecting = client.disconnect();
  release();
  await completing;
  await disconnecting;
  assert.equal(store.read(), null);
  await assert.rejects(client.complete('b', pending), { message: 'MELI_STATE_INVALID' });
});

for (const [status, code] of /** @type {Array<[number, string]>} */ ([[401, 'MELI_AUTH_REQUIRED'], [403, 'MELI_ACCESS_DENIED'], [429, 'MELI_RATE_LIMITED'], [500, 'MELI_UPSTREAM_ERROR']])) {
  test(`HTTP ${status} vira diagnóstico sem expor resposta sensível`, async () => {
    const { client, store } = fixture({ fetchImpl: async () => new Response('secret-upstream', { status }) });
    store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 9999999 });
    await assert.rejects(client.probe(), { message: code });
    if (status === 401) assert.equal(store.read(), null);
  });
}

test('token malformado não é salvo; refresh inválido exige reautorizar', async () => {
  const { client, store } = fixture({ fetchImpl: async () => Response.json({ access_token: 'a', expires_in: -1 }) });
  await assert.rejects(client.complete('a', callback(client.start('a'))), { message: 'MELI_UPSTREAM_INVALID' });
  assert.equal(store.read(), null);
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 0 });
  await assert.rejects(client.probe(), { message: 'MELI_UPSTREAM_INVALID' });
});

test('invalid_grant no refresh remove credenciais inutilizáveis sem repetição', async () => {
  const { client, store } = fixture({ fetchImpl: async () => new Response('{"error":"invalid_grant"}', { status: 400 }) });
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 0 });
  await assert.rejects(client.probe(), { message: 'MELI_AUTH_REQUIRED' });
  assert.equal(store.read(), null);
});

test('timeout/rede, JSON inválido, identidade e pedidos malformados falham com erro neutro', async () => {
  const fetchers = [
    async () => { throw new Error('url-with-secret'); },
    async () => new Response('not-json'),
    async () => Response.json({ id: '../other-user' }),
    async url => String(url).endsWith('/users/me') ? Response.json({ id: 123 }) : Response.json({ results: 'bad' }),
    async () => new Response('x'.repeat(262145)),
  ];
  for (const fetchImpl of fetchers) {
    const { client, store } = fixture({ fetchImpl });
    store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 9999999 });
    await assert.rejects(client.probe(), e => ['MELI_UPSTREAM_ERROR', 'MELI_UPSTREAM_INVALID'].includes(/** @type {Error} */ (e).message));
  }
});

test('configuração recusa callback sem HTTPS, credenciais ausentes ou URL com query', () => {
  for (const overrides of [{ redirectUri: 'http://localhost/callback' }, { clientId: '' },
    { clientSecret: '' }, { redirectUri: 'https://dash.example/callback?x=y' },
    { redirectUri: 'https://user:pass@dash.example/callback' }]) {
    assert.throws(() => fixture(overrides), { message: 'MELI_CONFIG_INVALID' });
  }
});

test('status revela somente se há credenciais guardadas', async () => {
  const { client } = fixture();
  assert.deepEqual(client.status(), { connected: false });
  await client.complete('a', callback(client.start('a')));
  assert.deepEqual(client.status(), { connected: true });
});

test('detalhe usa pagamento líquido e parcela da bicicleta, mantendo cupom e cashback separados', async () => {
  const { client, store } = fixture({ fetchImpl: async url => {
    if (String(url).endsWith('/users/me')) return Response.json({ id: 123 });
    if (String(url).endsWith('/discounts')) return Response.json({ details: [
      { type: 'coupon', items: [{ quantity: 1, amounts: { total: 40 } }] },
      { type: 'cashback', items: [{ quantity: 1, amounts: { total: 3.3 } }] },
    ] });
    return Response.json({ id: 987, buyer: { id: 123 }, date_created: '2026-10-30T08:28:20-04:00',
      currency_id: 'BRL', total_amount: 699, paid_amount: 699,
      order_items: [{ item: { title: 'Bicicleta infantil' }, quantity: 1, unit_price: 699 }],
      payments: [{ id: 456, status: 'approved', currency_id: 'BRL', total_paid_amount: 659,
        transaction_amount: 699, coupon_amount: 40, installment_amount: 329.5, installments: 2,
        transaction_amount_refunded: 0, payment_type: 'credit_card', payment_method_id: 'visa',
        card: { number: 'private-card' } }] });
  } });
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 9999999 });
  const detail = await client.orderDetails('987');
  assert.equal(detail.payments[0].totalPaidCents, 65900);
  assert.equal(detail.payments[0].installmentCents, 32950);
  assert.equal(detail.payments[0].installments, 2);
  assert.equal(detail.payments[0].couponCents, 4000);
  assert.equal(detail.discounts.entries[0].type, 'coupon');
  assert.equal(detail.discounts.entries[1].items[0].amountCents, 330);
  assert.ok(!JSON.stringify(detail).includes('private-card'));
});

test('detalhe de comprador diferente é recusado antes de consultar descontos', async () => {
  const urls = [];
  const { client, store } = fixture({ fetchImpl: async url => {
    urls.push(String(url));
    return Response.json(String(url).endsWith('/users/me') ? { id: 123 } : { id: 987, buyer: { id: 999 } });
  } });
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 9999999 });
  await assert.rejects(client.orderDetails('987'), { message: 'MELI_ACCESS_DENIED' });
  assert.equal(urls.length, 2);
});

test('401 em consulta tenta um refresh, persiste o token rotacionado e repete a chamada', async () => {
  const seen = [];
  const { client, store } = fixture({ fetchImpl: async (url, options) => {
    const endpoint = new URL(String(url)).pathname;
    if (endpoint === '/oauth/token') return Response.json({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 });
    seen.push(`${endpoint}:${options.headers.Authorization}`);
    if (options.headers.Authorization === 'Bearer stale') return new Response('', { status: 401 });
    if (endpoint === '/users/me') return Response.json({ id: 123 });
    return Response.json({ results: [], paging: { total: 0 } });
  } });
  store.write({ accessToken: 'stale', refreshToken: 'old-refresh', expiresAt: 9999999 });
  const result = await client.probe();
  assert.equal(result.total, 0);
  assert.equal(store.read().refreshToken, 'rotated');
  assert.deepEqual(seen, ['/users/me:Bearer stale', '/users/me:Bearer fresh', '/orders/search:Bearer fresh']);
});

test('401 em detalhe de pedido também renova uma vez; refresh recusado apaga as credenciais', async () => {
  let refreshes = 0;
  const { client, store } = fixture({ fetchImpl: async url => {
    if (String(url).endsWith('/oauth/token')) { refreshes++; return new Response('{"error":"invalid_grant"}', { status: 400 }); }
    return new Response('', { status: 401 });
  } });
  store.write({ accessToken: 'stale', refreshToken: 'r', expiresAt: 9999999 });
  await assert.rejects(client.orderDetails('987'), { message: 'MELI_AUTH_REQUIRED' });
  assert.equal(refreshes, 1);
  assert.equal(store.read(), null);
});

test('401 repetido depois de renovar não entra em laço de refresh', async () => {
  let refreshes = 0;
  const { client, store } = fixture({ fetchImpl: async url => {
    if (String(url).endsWith('/oauth/token')) { refreshes++; return Response.json({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 }); }
    return new Response('', { status: 401 });
  } });
  store.write({ accessToken: 'stale', refreshToken: 'r', expiresAt: 9999999 });
  await assert.rejects(client.probe(), { message: 'MELI_AUTH_REQUIRED' });
  assert.equal(refreshes, 1);
});

test('400 na troca do código indica configuração inválida; no refresh continua exigindo reautorização', async () => {
  const { client, store } = fixture({ fetchImpl: async () => new Response('{"error":"invalid_request"}', { status: 400 }) });
  await assert.rejects(client.complete('a', callback(client.start('a'))), { message: 'MELI_CONFIG_INVALID' });
  assert.equal(store.read(), null);
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 0 });
  await assert.rejects(client.probe(), { message: 'MELI_AUTH_REQUIRED' });
});

test('valores do pedido saem em centavos, como pagamentos e descontos', async () => {
  const { client, store } = fixture({ fetchImpl: async url => {
    if (String(url).endsWith('/users/me')) return Response.json({ id: 123 });
    return Response.json({ results: [{ id: 987, date_created: '2026-11-01T12:00:00Z', currency_id: 'BRL',
      total_amount: 699.9, paid_amount: 659.1, order_items: [{ item: { title: 'Livro' }, quantity: 1, unit_price: 19.99 }] },
    { id: 988, date_created: '2026-11-01T12:00:00Z', currency_id: 'BRL', total_amount: 5, order_items: [] }],
    paging: { total: 2 } });
  } });
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 9999999 });
  const [first, second] = (await client.probe()).orders;
  assert.equal(first.totalCents, 69990);
  assert.equal(first.paidCents, 65910);
  assert.equal(first.items[0].unitPriceCents, 1999);
  assert.equal(second.paidCents, null);
  assert.ok(!('totalAmount' in first) && !('unitPrice' in first.items[0]));
});

test('detalhes de pedidos consecutivos reutilizam o comprador; novo token ou desconexão o descartam', async () => {
  let identities = 0;
  const { client, store } = fixture({ fetchImpl: async (url, options) => {
    const endpoint = new URL(String(url)).pathname;
    if (endpoint === '/oauth/token') return Response.json({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 });
    if (endpoint === '/users/me') { identities++; return Response.json({ id: 123 }); }
    if (endpoint.endsWith('/discounts')) return Response.json({ details: [] });
    void options;
    return Response.json({ id: 987, buyer: { id: 123 }, date_created: '2026-10-30T08:28:20-04:00',
      currency_id: 'BRL', total_amount: 10, order_items: [], payments: [] });
  } });
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 9999999 });
  await client.orderDetails('987');
  await client.orderDetails('987');
  assert.equal(identities, 1);
  store.write({ accessToken: 'b', refreshToken: 'r', expiresAt: 9999999 });
  await client.orderDetails('987');
  assert.equal(identities, 2);
  await client.disconnect();
  store.write({ accessToken: 'b', refreshToken: 'r', expiresAt: 9999999 });
  await client.orderDetails('987');
  assert.equal(identities, 3);
});

test('resposta 200 sem refresh_token vira MELI_OFFLINE_ACCESS_REQUIRED na troca e no refresh', async () => {
  const noRefresh = async () => Response.json({ access_token: 'a', expires_in: 3600 });
  const { client, store } = fixture({ fetchImpl: noRefresh });
  await assert.rejects(client.complete('a', callback(client.start('a'))), { message: 'MELI_OFFLINE_ACCESS_REQUIRED' });
  assert.equal(store.read(), null);
  store.write({ accessToken: 'a', refreshToken: 'r', expiresAt: 0 });
  await assert.rejects(client.probe(), { message: 'MELI_OFFLINE_ACCESS_REQUIRED' });
});

test('erro do Mercado Livre carrega status e o nome curto do campo error, sem o texto livre', async () => {
  const { client } = fixture({ fetchImpl: async () => Response.json(
    { error: 'invalid_grant', message: 'detalhe secreto-xyz' }, { status: 400 }) });
  await assert.rejects(client.complete('a', callback(client.start('a'))),
    (/** @type {any} */ e) => e.message === 'MELI_CONFIG_INVALID' && e.httpStatus === 400 && e.upstreamError === 'invalid_grant'
      && !JSON.stringify(e).includes('secreto-xyz'));
});

test('corpo de erro maior que o limite é lido só até 4096 bytes e o stream é cancelado', async () => {
  let pulled = 0, cancelled = false;
  const head = new TextEncoder().encode('{"error":"invalid_grant","pad":"');
  const stream = new ReadableStream({
    pull(controller) { pulled++; controller.enqueue(pulled === 1 ? head : new Uint8Array(1024).fill(97)); },
    cancel() { cancelled = true; },
  });
  const { client } = fixture({ fetchImpl: async () => new Response(stream, { status: 400 }) });
  await assert.rejects(client.complete('a', callback(client.start('a'))),
    (/** @type {any} */ e) => e.httpStatus === 400 && e.upstreamError === undefined);
  assert.ok(cancelled);
  assert.ok(pulled <= 6, `leu ${pulled} blocos`);
});
