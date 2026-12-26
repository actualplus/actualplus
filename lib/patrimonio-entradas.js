'use strict';
// @ts-check
//
// Quando contas passam a entrar no retrato mensal do patrimônio, o gráfico salta sem ganho nenhum:
// este módulo aponta esses meses a partir dos saldos por conta gravados em `netWorthHistory`.

/** @typedef {{month: string, unknown: true}
 *   | {month: string, added: string[], removed: string[], usd: boolean}} NetWorthEntry */

/** Contas com saldo de um retrato que não existiam no outro. @param {Record<string, number>} from
 * @param {Record<string, number>} against */
const missingFrom = (from, against) => Object.keys(from).filter(name => from[name] !== 0 && !(name in against));

/** @param {string} month @param {any} entry @param {any} previous @returns {NetWorthEntry|null} */
function compare(month, entry, previous) {
  if (typeof entry !== 'object') return null;
  // Formato antigo guarda só o total: não há como saber o que mudou na composição.
  if (typeof previous !== 'object') return { month, unknown: true };
  const added = missingFrom(entry.balances ?? {}, previous.balances ?? {});
  const usd = Boolean(entry.usd) && !previous.usd;
  if (!added.length && !usd) return null;
  return { month, added, removed: missingFrom(previous.balances ?? {}, entry.balances ?? {}), usd };
}

/**
 * Meses do intervalo em que o retrato ganhou contas em relação ao retrato anterior.
 *
 * @param {Record<string, any>|undefined} history `netWorthHistory` cru.
 * @param {string|null} startMonth Primeiro mês exibido (inclusive); `null` sem limite.
 * @param {string|null} endMonth Último mês exibido (inclusive); `null` sem limite.
 * @returns {NetWorthEntry[]}
 */
function netWorthEntrants(history, startMonth, endMonth) {
  const months = Object.keys(history ?? {}).filter(month => history?.[month] != null).sort();
  return months.flatMap((month, index) => {
    const shown = (startMonth === null || month >= startMonth) && (endMonth === null || month <= endMonth);
    if (!shown || index === 0) return [];
    const entry = compare(month, history?.[month], history?.[months[index - 1]]);
    return entry ? [entry] : [];
  });
}

module.exports = { netWorthEntrants };
