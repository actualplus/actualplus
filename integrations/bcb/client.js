'use strict';
// @ts-check

const { request } = require('../../lib/utils.js');

const SGS_BASE   = 'https://api.bcb.gov.br/dados/serie/bcdata.sgs';
const PTAX_BASE  = 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata';
const PTAX_SITE  = 'https://ptax.bcb.gov.br/ptax_internet/consultaBoletim.do';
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
 * CSV de fechamento de UMA moeda no período, do site de cotações do BCB:
 * `ddmmaaaa;código;tipo;símbolo;compra;venda;paridade compra;paridade venda`.
 * O valor é a cotação de VENDA em reais, como a PTAX do dólar. Sem dado o site
 * responde uma página HTML com status 200, e um identificador errado devolve
 * outra moeda: toda linha tem de ser do símbolo pedido, senão lança — nunca
 * uma série vazia nem a moeda vizinha.
 * @param {unknown} body @param {string} symbol
 * @returns {Array<{refDate:string, value:number}>}
 */
function _parsePtaxCsv(body, symbol) {
  if (typeof body !== 'string') throw new TypeError('PTAX CSV: resposta inesperada');
  const lines = body.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) throw new TypeError(`PTAX CSV: sem cotação de ${symbol} no período`);
  return lines.map(line => {
    const cols = line.split(';');
    if (cols.length !== 8 || !/^\d{8}$/.test(cols[0]) || cols[3] !== symbol) {
      throw new TypeError(`PTAX CSV: linha inesperada para ${symbol}`);
    }
    const day = cols[0];
    return { refDate: `${day.slice(4)}-${day.slice(2, 4)}-${day.slice(0, 2)}`, value: _num(cols[5]) };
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
 * Fechamento PTAX de moeda que o Olinda não cota (ele só tem dez). `code` é o
 * identificador da moeda no formulário do site, não o código de três dígitos
 * que vem dentro do CSV.
 * @param {{code:number, moeda:string}} source @param {string} startIso @param {string} endIso
 * @returns {Promise<Array<{refDate:string, value:number}>>}
 */
async function fetchPtaxCurrencyPeriod(source, startIso, endIso) {
  const params = new URLSearchParams({
    method: 'gerarCSVFechamentoMoedaNoPeriodo', ChkMoeda: String(source.code),
    DATAINI: _br(startIso), DATAFIM: _br(endIso),
  });
  return _parsePtaxCsv(await _getJson(`${PTAX_SITE}?${params.toString()}`), source.moeda);
}

module.exports = {
  fetchSgsSeries, fetchPtaxPeriod, fetchPtaxCurrencyPeriod, _parseSgs, _parsePtaxPeriodo, _parsePtaxCsv,
};
