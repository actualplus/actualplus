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

/** Teto do cache entre requisições: meses e recortes arbitrários criam chaves novas. */
const MAX_CACHE_ENTRIES = 1000;
/** @type {Map<string, string[]>} */
const _sharedCache = new Map();
/** @type {Map<string, Promise<string[]>>} */
const _sharedInFlight = new Map();

/** A API rejeita com objeto simples (`{type, message}`), não com `Error`. @param {any} e */
const _reason = e => (typeof e?.message === 'string' && e.message ? e.message : errMsg(e));

/** @returns {Promise<GetScheduleDates>} */
async function _loadGetScheduleDates() {
  const api = await require('./sdk.js').loadActualAPI();
  if (typeof api.getScheduleDates !== 'function') throw new TypeError('SDK sem getScheduleDates (requer @actual-app/api 26.11+)');
  return (date, options) => api.getScheduleDates(date, options);
}

/**
 * Guarda uma cópia própria e descarta a entrada mais antiga se passou do teto.
 * @param {string} key @param {string[]} dates
 */
function _rememberShared(key, dates) {
  _sharedCache.delete(key);
  _sharedCache.set(key, dates);
  while (_sharedCache.size > MAX_CACHE_ENTRIES) {
    const oldest = _sharedCache.keys().next().value;
    if (oldest === undefined) break;
    _sharedCache.delete(oldest);
  }
}

/**
 * Devolve uma cópia da entrada e a renova como a mais recente.
 * @param {string} key @returns {string[]|undefined}
 */
function _recallShared(key) {
  const dates = _sharedCache.get(key);
  if (dates === undefined) return undefined;
  _sharedCache.delete(key);
  _sharedCache.set(key, dates);
  return dates.slice();
}

/**
 * Projeta uma chave pela via padrão do SDK, compartilhando o resultado entre
 * requisições. A mesma chave em voo é aguardada uma vez só; falha sai do mapa
 * em voo e não é memorizada.
 * @param {string} cacheKey
 * @param {GetScheduleDates} getScheduleDates
 * @param {string|Record<string, any>} date
 * @param {DateOptions} options
 * @returns {Promise<string[]>}
 */
async function _projectShared(cacheKey, getScheduleDates, date, options) {
  const cached = _recallShared(cacheKey);
  if (cached !== undefined) return cached;
  let pending = _sharedInFlight.get(cacheKey);
  if (!pending) {
    pending = Promise.resolve().then(() => getScheduleDates(date, options)).then(result => {
      const stored = [...result];
      _rememberShared(cacheKey, stored);
      return stored;
    }).finally(() => { _sharedInFlight.delete(cacheKey); });
    _sharedInFlight.set(cacheKey, pending);
  }
  return (await pending).slice();
}

/**
 * Projeta várias regras de uma vez. Cada chave que a API recusa fica de fora
 * (o chamador cai no cálculo local); o motivo sai num único aviso.
 * @param {DateRequest[]} requests
 * @param {GetScheduleDates} [getDates] injetável; por padrão, o do SDK carregado.
 *   O injetado não lê nem grava o cache compartilhado entre chamadas.
 * @returns {Promise<Map<string, string[]>>} chave → datas ISO crescentes
 */
async function projectScheduleDates(requests, getDates) {
  /** @type {Map<string, string[]>} */
  const projected = new Map();
  if (requests.length === 0) return projected;
  const useShared = !getDates;
  let getScheduleDates;
  try { getScheduleDates = getDates ?? await _loadGetScheduleDates(); }
  catch (e) {
    warn(`  ⚠️  projeção de datas indisponível, usando o cálculo local: ${_reason(e)}`);
    return projected;
  }
  const failures = [];
  /** Mesma regra e mesmas opções compartilham a chamada (o término por N
   * ocorrências é idêntico para agendamentos que repetem a regra). */
  /** @type {Map<string, string[]>} */
  const local = new Map();
  for (const { key, date, options } of requests) {
    const cacheKey = JSON.stringify([date, options]);
    try {
      let dates;
      if (useShared) {
        dates = await _projectShared(cacheKey, getScheduleDates, date, options);
      } else {
        const stored = local.get(cacheKey);
        if (stored === undefined) {
          const fresh = [...await getScheduleDates(date, options)];
          local.set(cacheKey, fresh);
          dates = fresh.slice();
        } else {
          dates = stored.slice();
        }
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
