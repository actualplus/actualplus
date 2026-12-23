'use strict';
const { writeParameters } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');

// Formato das respostas da API pública da CoinGecko (`/simple/price` com
// variação de 24h e horário; `/coins/{id}/market_chart` diário).
const PRICES = {
  bitcoin: { brl: 416944, brl_24h_change: 1.1372477673358568, last_updated_at: 1791906265 },
  monero: { brl: 2649.96, brl_24h_change: -0.13928971608295115, last_updated_at: 1791906265 },
  ripple: { brl: 6.84, last_updated_at: 1791906265 },
};

test('parsePrices: preço em reais, variação de 24h e instante da cotação', () => {
  const { _parsePrices } = require('../integrations/coingecko/client.js');
  const out = _parsePrices(PRICES, ['bitcoin', 'monero', 'ripple']);
  assert.deepEqual(out.bitcoin, { value: 416944, change24h: 1.1372477673358568, readAt: new Date(1791906265000).toISOString() });
  assert.equal(out.monero.change24h, -0.13928971608295115);
  assert.equal(out.ripple.change24h, null, 'variação ausente é ausência, não zero');
});

test('parsePrices lança em resposta parcial ou malformada', () => {
  const { _parsePrices } = require('../integrations/coingecko/client.js');
  assert.throws(() => _parsePrices(PRICES, ['bitcoin', 'ethereum']), /sem preço de ethereum/);
  assert.throws(() => _parsePrices({ bitcoin: { brl: 0, last_updated_at: 1 } }, ['bitcoin']), /preço de bitcoin inválido/);
  assert.throws(() => _parsePrices({ bitcoin: { brl: 10 } }, ['bitcoin']), /horário de bitcoin inválido/);
  assert.throws(() => _parsePrices('<html>', ['bitcoin']), TypeError);
  assert.throws(() => _parsePrices(null, ['bitcoin']), TypeError);
});

test('parseHistory: um ponto por dia, com a data UTC do carimbo', () => {
  const { _parseHistory } = require('../integrations/coingecko/client.js');
  const out = _parseHistory({ prices: [[1760400000000, 1705.7675384110373], [1760486400000, 1703.5421527188255]] });
  assert.deepEqual(out, [
    { refDate: '2025-10-14', value: 1705.7675384110373 },
    { refDate: '2025-10-15', value: 1703.5421527188255 },
  ]);
  assert.throws(() => _parseHistory({ prices: [] }), /histórico inesperado/);
  assert.throws(() => _parseHistory({ prices: [[1760400000000, null]] }), /preço do histórico inválido/);
  assert.throws(() => _parseHistory({ status: { error_code: 429 } }), TypeError);
});

/** Carrega o cliente com `lib/utils.request` trocado. */
function withRequest(impl, fn) {
  const utils = require('../lib/utils.js');
  const original = utils.request;
  const modulePath = require.resolve('../integrations/coingecko/client.js');
  utils.request = impl;
  delete require.cache[modulePath];
  return Promise.resolve(fn(require('../integrations/coingecko/client.js'))).finally(() => {
    utils.request = original;
    delete require.cache[modulePath];
  });
}

test('fetchPrices pede as moedas em reais numa chamada; fetchDailyHistory, 365 dias', async () => {
  /** @type {string[]} */ const urls = [];
  await withRequest(async (url, options) => {
    // Sem User-Agent a CoinGecko responde 403.
    assert.ok(options.headers['User-Agent'], 'toda chamada se identifica');
    urls.push(String(url));
    return { status: 200, body: String(url).includes('market_chart') ? { prices: [[1760400000000, 10]] } : PRICES };
  }, async client => {
    await client.fetchPrices(['bitcoin', 'monero', 'ripple']);
    await client.fetchDailyHistory('monero');
  });
  const prices = new URL(urls[0]);
  assert.equal(prices.pathname, '/api/v3/simple/price');
  assert.deepEqual([prices.searchParams.get('ids'), prices.searchParams.get('vs_currencies')], ['bitcoin,monero,ripple', 'brl']);
  const history = new URL(urls[1]);
  assert.equal(history.pathname, '/api/v3/coins/monero/market_chart');
  assert.deepEqual([history.searchParams.get('vs_currency'), history.searchParams.get('days'), history.searchParams.get('interval')],
    ['brl', '365', 'daily']);
});

test('limite de requisições (429) sai com mensagem e marca próprias', async () => {
  await withRequest(async () => ({ status: 429, body: { status: { error_code: 429 } } }), async client => {
    await assert.rejects(client.fetchPrices(['bitcoin']),
      (/** @type {any} */ error) => error.rateLimited === true && /limite de requisições \(429\)/.test(error.message));
  });
  await withRequest(async () => ({ status: 503, body: '' }), async client => {
    await assert.rejects(client.fetchDailyHistory('bitcoin'),
      (/** @type {any} */ error) => error.rateLimited === undefined && /CoinGecko respondeu 503/.test(error.message));
  });
});

/** Cabeçalhos de uma chamada de preço e uma de histórico. */
async function headersSent() {
  /** @type {Record<string, string>[]} */ const sent = [];
  await withRequest(async (url, options) => {
    sent.push(options.headers);
    return { status: 200, body: String(url).includes('market_chart') ? { prices: [[1760400000000, 10]] } : PRICES };
  }, async client => {
    await client.fetchPrices(['bitcoin', 'monero', 'ripple']);
    await client.fetchDailyHistory('monero');
  });
  return sent;
}

test('sem chave configurada, nenhuma chamada manda o cabeçalho da chave', async t => {
  t.after(() => writeParameters());
  writeParameters();
  const sent = await headersSent();
  assert.equal(sent.length, 2);
  for (const headers of sent) assert.equal('x-cg-demo-api-key' in headers, false);
  assert.equal(require('../integrations/coingecko/client.js').hasKey(), false);
});

test('com a chave gravada na configuração, toda chamada a manda no cabeçalho', async t => {
  t.after(() => writeParameters());
  writeParameters({ coingecko: { apiKey: '  CG-chave-de-teste ' } });
  const sent = await headersSent();
  assert.deepEqual(sent.map(headers => headers['x-cg-demo-api-key']), ['CG-chave-de-teste', 'CG-chave-de-teste']);
  assert.equal(require('../integrations/coingecko/client.js').hasKey(), true);
});

// A CoinGecko responde 401 à chave que não reconhece. Sem chave enviada, 401 é
// só mais uma resposta inesperada da fonte.
test('chave recusada (401) sai com mensagem própria, que aponta a Configuração', async t => {
  t.after(() => writeParameters());
  writeParameters({ coingecko: { apiKey: 'CG-chave-errada' } });
  await withRequest(async () => ({ status: 401, body: { status: { error_code: 10002 } } }), async client => {
    await assert.rejects(client.fetchPrices(['bitcoin']),
      (/** @type {any} */ error) => error.rateLimited === undefined
        && /CoinGecko recusou a chave de API \(401\)/.test(error.message)
        && error.message.endsWith('Configuração › Conexões › CoinGecko'));
  });
  writeParameters();
  await withRequest(async () => ({ status: 401, body: '' }), async client => {
    await assert.rejects(client.fetchPrices(['bitcoin']), /CoinGecko respondeu 401/);
  });
});
