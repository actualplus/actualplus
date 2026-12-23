'use strict';
// @ts-check

// Liquidez da Reserva: quanto do saldo dá para resgatar HOJE. Junta as duas
// leituras que já existem — as posições de investimento vinculadas à conta
// (`buildInvestmentsView`: resgatável, bloqueado, desconhecido, conciliação com
// o razão) e a saúde da Reserva (`computeReserveHealth`, que chama este módulo).
// Posição e razão são duas visões do MESMO dinheiro: aqui nada se soma.
//
// O selo de Reserva completa só sai com liquidez `confirmed`: posições
// conciliadas com o razão, todas com liquidez conhecida, coletadas há pouco.
// Qualquer outro estado mostra o que se sabe, sem selo.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');

/** Dias desde a última coleta das posições até elas deixarem de valer. */
const STALE_AFTER_DAYS = 3;

/**
 * @typedef {{state: 'confirmed'|'partial'|'unknown', reason: string|null, availableToday: number|null,
 *   locked: number|null, lockedUntil: string|null, unknown: number|null, collectedAt: string|null}} ReserveLiquidity
 */

/** @param {string} reason @returns {ReserveLiquidity} */
const _unknown = reason => ({ state: 'unknown', reason, availableToday: null, locked: null, lockedUntil: null,
  unknown: null, collectedAt: null });

/**
 * @param {{state: string, summary: any}|null|undefined} view visão da conta em `buildInvestmentsView`
 * @param {string|null} collectedAt coleta mais ANTIGA entre os itens vinculados (ISO)
 * @param {Date} [now]
 * @returns {ReserveLiquidity}
 */
function reserveLiquidity(view, collectedAt, now = new Date()) {
  if (!view) return _unknown('no-account');
  if (view.state === 'no-link' || view.state === 'awaiting-sync' || !view.summary) return _unknown(view.state);
  const s = view.summary;
  const figures = { availableToday: s.availableTodayCents, locked: s.lockedCents, lockedUntil: s.lockedUntil,
    unknown: s.unknownLiquidityCents, collectedAt };
  /** @param {string} reason @returns {ReserveLiquidity} */
  const partial = reason => ({ state: 'partial', reason, ...figures });
  if (view.state !== 'reconciled') return partial(view.state);
  if (s.unknownLiquidityCents > 0) return partial('unknown-liquidity');
  const age = collectedAt ? dates.daysBetween(dates.isoDate(new Date(collectedAt)), dates.isoDate(now)) : null;
  if (age === null || age > STALE_AFTER_DAYS) return partial('stale');
  return { state: 'confirmed', reason: null, ...figures };
}

/**
 * Lê a liquidez da conta de papel `reserva`, por ID. Sem conta com o papel, ou
 * com a leitura falhando, a liquidez é desconhecida — nunca "tudo líquido".
 * @param {Date} [now] @returns {ReserveLiquidity}
 */
function fetchReserveLiquidity(now = new Date()) {
  const conta = (config.actualBudget.contas || []).find(c => c.papel === 'reserva');
  if (!conta) return _unknown('no-account');
  // Tardio: a fachada reexporta este módulo.
  const actual = require('./index.js');
  const doc = actual.investmentsStore.read();
  const view = actual.buildInvestmentsViewLive([conta], doc, dates.abDateInt(now))
    .find(candidate => candidate.accountId === conta.id);
  const collected = (conta.investimentoItemIds || []).map(id => doc.items?.[id]?.lastSuccessAt || null);
  const collectedAt = collected.length && collected.every(Boolean)
    ? /** @type {string[]} */ (collected).reduce((oldest, at) => (at < oldest ? at : oldest)) : null;
  return reserveLiquidity(view, collectedAt, now);
}

module.exports = { reserveLiquidity, fetchReserveLiquidity, STALE_AFTER_DAYS };
