'use strict';
// @ts-check

// Os três números do cartão, com definição única para e-mail, Contas e log:
// fatura atual, limite usado e limite disponível. Sem I/O: quem lê as lojas e o
// razão monta a entrada (`daemon/pagedata.js`, `actual/reports.js`). Valores em
// centavos; `ledgerBalance` segue o sinal do razão (dívida negativa).

/** Diferença tolerada entre o usado do banco e o razão: R$ 0,01. */
const RECONCILIATION_TOLERANCE_CENTS = 1;

/**
 * @typedef {{amount: number, due: string|null, closing: string|null,
 *   source: 'published'|'estimated'}} CurrentBill
 */

/**
 * Fatura que o app do banco chama de "total até hoje": a fechada ainda a pagar
 * (publicada ou estimada pelo razão) até vencer ou ser paga; sem ela, a
 * publicada com saldo e vencimento futuro; sem ela, o ciclo aberto do razão,
 * sempre rotulado como estimado.
 *
 * @param {{latest: any, openEstimate: any, now: Date}} input
 * @returns {CurrentBill|null}
 */
function selectCurrentBill({ latest, openEstimate, now }) {
  if (openEstimate?.toPay > 0) {
    return {
      amount: openEstimate.toPay,
      due: openEstimate.toPayDueDate ?? null,
      closing: openEstimate.toPayClosing ?? null,
      source: openEstimate.toPayEstimated ? 'estimated' : 'published',
    };
  }
  const today = isoDay(now);
  if (latest?.remainingAmount > 0 && latest.dueDate >= today) {
    return {
      amount: latest.remainingAmount,
      due: latest.dueDate,
      closing: latest.closingDate ?? null,
      source: 'published',
    };
  }
  if (openEstimate && Number.isFinite(openEstimate.cycle)) {
    return { amount: openEstimate.cycle, due: openEstimate.due ?? null, closing: openEstimate.to ?? null, source: 'estimated' };
  }
  return null;
}

/** @param {Date} date */
function isoDay(date) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** @param {any} card @returns {number|null} */
function usedLimitOf(card) {
  if (Number.isSafeInteger(card?.usedLimit)) return card.usedLimit;
  if (Number.isSafeInteger(card?.totalLimit) && Number.isSafeInteger(card?.availableLimit)
      && card.totalLimit >= card.availableLimit) return card.totalLimit - card.availableLimit;
  return null;
}

/**
 * @param {{profileCard: any, sourceState: 'current'|'stale'|'unavailable', collectedAt: string|null,
 *   bills: {latest: any, openEstimate: any}|null, ledgerBalance: number|null, now: Date}} input
 */
function buildCardNumbers({ profileCard, sourceState, collectedAt, bills, ledgerBalance, now }) {
  const used = usedLimitOf(profileCard);
  const available = Number.isSafeInteger(profileCard?.availableLimit)
    ? /** @type {number} */ (profileCard.availableLimit) : null;
  const ledgerUsed = Number.isSafeInteger(ledgerBalance) ? -(/** @type {number} */ (ledgerBalance)) : null;
  const diverges = used !== null && ledgerUsed !== null
    && Math.abs(used - ledgerUsed) > RECONCILIATION_TOLERANCE_CENTS;
  return {
    currentBill: bills ? selectCurrentBill({ ...bills, now }) : null,
    used: used === null ? null : { amount: used },
    available: available === null ? null
      : { amount: available, stale: sourceState === 'stale', collectedAt },
    reconciliation: diverges ? { ledger: ledgerUsed, bank: used, collectedAt } : null,
  };
}

/**
 * Linha do log do sync: o limite usado de cada cartão (banco quando coletado;
 * senão o razão completo, dito como tal), com o razão ao lado se divergir.
 * O formatador recebe o cartão para preservar a moeda de cada conta num lote
 * misto BRL/USD; os centavos nunca são convertidos.
 * @param {Array<{id: string, name: string, balance: number}>} cards saldo = razão completo
 * @param {Map<string, any>} profiles perfis resolvidos por id de conta
 * @param {(cents: number, card: {id: string, name: string, balance: number}) => string} format
 */
function cardLimitLogLine(cards, profiles, format) {
  const parts = cards.map(card => {
    const ledgerUsed = -card.balance;
    const used = usedLimitOf(profiles.get(card.id)?.creditCard);
    if (used === null) return `${card.name} (razão ${format(ledgerUsed, card)}, sem coleta do banco)`;
    const diverges = Math.abs(used - ledgerUsed) > RECONCILIATION_TOLERANCE_CENTS;
    return `${card.name} (${format(used, card)}${diverges ? `; razão ${format(ledgerUsed, card)}` : ''})`;
  });
  return `Limite usado: ${parts.join(', ')}`;
}

module.exports = { cardLimitLogLine, selectCurrentBill, buildCardNumbers, RECONCILIATION_TOLERANCE_CENTS };
