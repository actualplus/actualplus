'use strict';
// @ts-check

// Adaptador de `getScheduleDates` do SDK do Actual (26.11+): as datas em que um
// agendamento cai, as mesmas da UI (mês curto, fim de semana, término).
//
// A função só existe na API, e a API precisa estar carregada; as páginas que
// leem o SQLite direto e de forma síncrona não a têm. Por isso a projeção é
// pedida à parte, em lote, e quem consome mantém o cálculo local como fallback:
// sem API, com agendamento que ela recusa ou com versão antiga do SDK, a chave
// simplesmente não aparece no resultado.

const { warn, errMsg } = require('../lib/utils.js');

/**
 * @typedef {{start?: string, end?: string, count?: number}} DateOptions
 * @typedef {(date: string|Record<string, any>, options?: DateOptions) => Promise<string[]>} GetScheduleDates
 * @typedef {{key: string, date: string|Record<string, any>, options: DateOptions}} DateRequest
 */

/** A API rejeita com objeto simples (`{type, message}`), não com `Error`. @param {any} e */
const _reason = e => (typeof e?.message === 'string' && e.message ? e.message : errMsg(e));

/** @returns {Promise<GetScheduleDates>} */
async function _loadGetScheduleDates() {
  const api = await require('./sdk.js').loadActualAPI();
  if (typeof api.getScheduleDates !== 'function') throw new TypeError('SDK sem getScheduleDates (requer @actual-app/api 26.11+)');
  return (date, options) => api.getScheduleDates(date, options);
}

/**
 * Projeta várias regras de uma vez. Cada chave que a API recusa fica de fora
 * (o chamador cai no cálculo local); o motivo sai num único aviso.
 * @param {DateRequest[]} requests
 * @param {GetScheduleDates} [getDates] injetável; por padrão, o do SDK carregado
 * @returns {Promise<Map<string, string[]>>} chave → datas ISO crescentes
 */
async function projectScheduleDates(requests, getDates) {
  /** @type {Map<string, string[]>} */
  const projected = new Map();
  if (requests.length === 0) return projected;
  let getScheduleDates;
  try { getScheduleDates = getDates ?? await _loadGetScheduleDates(); }
  catch (e) {
    warn(`  ⚠️  projeção de datas indisponível, usando o cálculo local: ${_reason(e)}`);
    return projected;
  }
  const failures = [];
  /** Mesma regra e mesmas opções compartilham a chamada (o término por N
   * ocorrências é idêntico para agendamentos que repetem a regra). */
  const cache = new Map();
  for (const { key, date, options } of requests) {
    const cacheKey = JSON.stringify([date, options]);
    let dates = cache.get(cacheKey);
    try {
      if (!dates) {
        dates = await getScheduleDates(date, options);
        cache.set(cacheKey, dates);
      }
      projected.set(key, dates);
    } catch (e) { failures.push(`${key}: ${_reason(e)}`); }
  }
  if (failures.length > 0) {
    warn(`  ⚠️  ${failures.length} agendamento(s) sem projeção da API, usando o cálculo local (${failures[0]})`);
  }
  return projected;
}

module.exports = { projectScheduleDates };
