'use strict';
// @ts-check

// Preço de mercado de criptomoedas em reais: a API da CoinGecko. Não é fonte
// oficial — é o preço agregado de várias corretoras — e não garante
// disponibilidade. Medido em 13/10/2026: é a única das fontes abertas com as
// quatro moedas do catálogo em reais (Mercado Bitcoin e Binance não têm Monero;
// a Kraken só o cota em dólar).
//
// Funciona sem chave, com um limite de requisições dividido por IP e variável.
// Com a chave do plano gratuito (`coingecko.apiKey`) o limite é da conta. Chave
// de plano pago não serve aqui: usa outro host e outro cabeçalho.
const { request } = require('../../lib/utils.js');
const config = require('../../config/config.js');

const BASE = 'https://api.coingecko.com/api/v3';
const TIMEOUT_MS = 20000;
const HISTORY_DAYS = 365;
// Sem `User-Agent` a CoinGecko responde 403 (medido em 13/10/2026), e o
// cliente HTTP do Node não manda nenhum por conta própria.
const HEADERS = Object.freeze({ 'User-Agent': 'actualplus', Accept: 'application/json' });
const KEY_HEADER = 'x-cg-demo-api-key';

/** A chave gravada na Configuração; lida a cada chamada, porque salvar aplica sem restart. */
function _apiKey() { return config.coingecko.apiKey; }

/** @returns {boolean} há chave gravada, e o limite de requisições é o da conta */
function hasKey() { return !!_apiKey(); }

/**
 * 429 é o limite de requisições. Sai com mensagem própria e `rateLimited`: é o
 * que o log da fase precisa para dizer que a causa foi o limite, e não a rede.
 * 401 com chave enviada é a chave recusada, e a mensagem diz onde trocá-la.
 * @param {string} url @returns {Promise<any>}
 */
async function _getJson(url) {
  const key = _apiKey();
  const headers = key ? { ...HEADERS, [KEY_HEADER]: key } : { ...HEADERS };
  const resp = await request(url, { timeoutMs: TIMEOUT_MS, headers });
  if (resp.status === 429) {
    throw Object.assign(new Error('CoinGecko recusou por limite de requisições (429)'), { rateLimited: true });
  }
  if (resp.status === 401 && key) {
    throw new Error('CoinGecko recusou a chave de API (401) — confira a chave em Configuração › Conexões › CoinGecko');
  }
  if (resp.status !== 200) throw new Error(`CoinGecko respondeu ${resp.status}`);
  return resp.body;
}

/** @param {unknown} raw @param {string} what @returns {number} */
function _positive(raw, what) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) throw new TypeError(`CoinGecko: ${what} inválido`);
  return raw;
}

/**
 * Preço atual de cada moeda pedida. `change24h` é a variação percentual das
 * últimas 24 horas como a fonte publica (pode faltar); `readAt` é o instante
 * da cotação, não o da busca. Moeda pedida que não veio lança — resposta
 * parcial não vira preço ausente calado.
 * @param {any} body @param {string[]} ids
 * @returns {Record<string, {value:number, change24h:number|null, readAt:string}>}
 */
function _parsePrices(body, ids) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('CoinGecko: resposta inesperada');
  return Object.fromEntries(ids.map(id => {
    const row = body[id];
    if (row === null || typeof row !== 'object') throw new TypeError(`CoinGecko: sem preço de ${id}`);
    const change = row.brl_24h_change;
    return [id, {
      value: _positive(row.brl, `preço de ${id}`),
      change24h: typeof change === 'number' && Number.isFinite(change) ? change : null,
      readAt: new Date(_positive(row.last_updated_at, `horário de ${id}`) * 1000).toISOString(),
    }];
  }));
}

/**
 * Um ponto por dia, em reais. O carimbo de cada ponto é meia-noite UTC.
 * @param {any} body @returns {Array<{refDate:string, value:number}>}
 */
function _parseHistory(body) {
  const rows = body?.prices;
  if (!Array.isArray(rows) || !rows.length) throw new TypeError('CoinGecko: histórico inesperado');
  return rows.map(row => {
    if (!Array.isArray(row)) throw new TypeError('CoinGecko: ponto de histórico inesperado');
    return {
      refDate: new Date(_positive(row[0], 'data do histórico')).toISOString().slice(0, 10),
      value: _positive(row[1], 'preço do histórico'),
    };
  });
}

/**
 * Uma chamada para todas as moedas.
 * @param {string[]} ids identificadores da CoinGecko (`bitcoin`, `monero`…)
 * @returns {Promise<Record<string, {value:number, change24h:number|null, readAt:string}>>}
 */
async function fetchPrices(ids) {
  const params = new URLSearchParams({
    ids: ids.join(','), vs_currencies: 'brl', include_24hr_change: 'true', include_last_updated_at: 'true',
  });
  return _parsePrices(await _getJson(`${BASE}/simple/price?${params.toString()}`), ids);
}

/**
 * @param {string} id
 * @returns {Promise<Array<{refDate:string, value:number}>>}
 */
async function fetchDailyHistory(id) {
  const params = new URLSearchParams({ vs_currency: 'brl', days: String(HISTORY_DAYS), interval: 'daily' });
  return _parseHistory(await _getJson(`${BASE}/coins/${encodeURIComponent(id)}/market_chart?${params.toString()}`));
}

module.exports = { fetchPrices, fetchDailyHistory, hasKey, _parsePrices, _parseHistory };
