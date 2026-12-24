'use strict';
// @ts-check

const { request } = require('../../lib/utils.js');

const SGS_BASE   = 'https://api.bcb.gov.br/dados/serie/bcdata.sgs';
const PTAX_BASE  = 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata';
const PTAX_MOEDAS = 'https://olinda.bcb.gov.br/olinda/servico/PTAX_Site/versao/v1/odata';
const TIMEOUT_MS = 20000;

/** @param {string} iso @returns {string} dd/mm/yyyy */
function _br(iso) { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; }
/** @param {string} iso @returns {string} MM-DD-YYYY (formato PTAX) */
function _ptax(iso) { const [y, m, d] = iso.split('-'); return `${m}-${d}-${y}`; }
/** @param {string} br @returns {string} YYYY-MM-DD */
function _isoFromBr(br) { const [d, m, y] = String(br).split('/'); return `${y}-${m}-${d}`; }
/** @param {string} stamp @returns {string} YYYY-MM-DD de "YYYY-MM-DD HH:..." */
function _isoFromStamp(stamp) { return String(stamp).slice(0, 10); }

/** @param {unknown} raw @returns {number} */
function _num(raw) {
  const n = Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(n)) throw new TypeError(`valor inválido: ${String(raw)}`);
  return n;
}

/** @param {string} url @returns {Promise<any>} */
async function _getJson(url) {
  const resp = await request(url, { timeoutMs: TIMEOUT_MS });
  if (resp.status !== 200) throw new Error(`BCB respondeu ${resp.status}`);
  return resp.body;
}

/** @param {Array<{data:string, valor:string}>} body @returns {Array<{refDate:string, value:number}>} */
function _parseSgs(body) {
  if (!Array.isArray(body)) throw new TypeError('SGS: resposta inesperada');
  return body.map(r => ({ refDate: _isoFromBr(r.data), value: _num(r.valor) }));
}

/** @param {any} body @returns {Array<{refDate:string, value:number}>} */
function _parsePtaxPeriodo(body) {
  const rows = body?.value;
  if (!Array.isArray(rows)) throw new TypeError('PTAX: resposta inesperada');
  return rows.map(r => ({ refDate: _isoFromStamp(r.dataHoraCotacao), value: _num(r.cotacaoVenda) }));
}

/**
 * Paridade de compra por dia de UMA moeda na PTAX_Site. Só vale moeda tipo A
 * (paridade = unidades por dólar). Lista vazia (período sem pregão, HTTP 200) e
 * linha de outra moeda ou fora do formato lançam: nunca uma série vazia.
 * @param {any} body @param {{code:number, moeda:string}} source
 * @returns {Array<{refDate:string, parity:number}>}
 */
function _parsePtaxParidade(body, { code, moeda }) {
  const rows = body?.value;
  if (!Array.isArray(rows)) throw new TypeError(`PTAX ${moeda}: resposta inesperada`);
  if (!rows.length) throw new TypeError(`PTAX: sem cotação de ${moeda} no período`);
  return rows.map(r => {
    const valid = r?.codigoMoeda === code && r.tipoMoeda === 'A'
      && /^\d{4}-\d{2}-\d{2}$/.test(r.dataCotacao)
      && Number.isFinite(r.paridadeCompra) && r.paridadeCompra > 0;
    if (!valid) throw new TypeError(`PTAX: linha inesperada para ${moeda}`);
    return { refDate: r.dataCotacao, parity: r.paridadeCompra };
  });
}

/**
 * @param {number} code
 * @param {{start?: string|null, end?: string|null}} [opts]
 * @returns {Promise<Array<{refDate:string, value:number}>>}
 */
async function fetchSgsSeries(code, { start = null, end = null } = {}) {
  const params = new URLSearchParams({ formato: 'json' });
  if (start) params.set('dataInicial', _br(start));
  if (end) params.set('dataFinal', _br(end));
  return _parseSgs(await _getJson(`${SGS_BASE}.${code}/dados?${params.toString()}`));
}

/**
 * @param {string} startIso @param {string} endIso
 * @returns {Promise<Array<{refDate:string, value:number}>>}
 */
async function fetchPtaxPeriod(startIso, endIso) {
  const url = `${PTAX_BASE}/CotacaoDolarPeriodo(dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)`
    + `?@dataInicial='${_ptax(startIso)}'&@dataFinalCotacao='${_ptax(endIso)}'&$format=json`;
  return _parsePtaxPeriodo(await _getJson(url));
}

/**
 * Fechamento PTAX de venda, em reais, de moeda que o serviço PTAX não cota.
 * A `taxaVenda` da PTAX_Site vem arredondada a 5 casas (0,00087 no lugar de
 * 0,0008732), então a taxa é refeita como o BCB a calcula para moeda tipo A:
 * PTAX de venda do dólar do mesmo dia / paridade de compra da moeda.
 * @param {{code:number, moeda:string}} source `code` é o código BCB da moeda
 * @param {string} startIso @param {string} endIso
 * @returns {Promise<Array<{refDate:string, value:number}>>}
 */
async function fetchPtaxCurrencyPeriod(source, startIso, endIso) {
  const url = `${PTAX_MOEDAS}/CotacaoPeridoMoeda(inicioPeriodo='${_ptax(startIso)}',`
    + `fimPeriodo='${_ptax(endIso)}',codigoMoeda=${source.code})?$format=json`;
  const parities = _parsePtaxParidade(await _getJson(url), source);
  const dollar = new Map((await fetchPtaxPeriod(startIso, endIso)).map(p => [p.refDate, p.value]));
  return parities.map(({ refDate, parity }) => {
    const usd = dollar.get(refDate);
    if (usd === undefined) throw new Error(`PTAX ${source.moeda}: sem PTAX do dólar em ${refDate}`);
    return { refDate, value: usd / parity };
  });
}

module.exports = {
  fetchSgsSeries, fetchPtaxPeriod, fetchPtaxCurrencyPeriod, _parseSgs, _parsePtaxPeriodo,
};
