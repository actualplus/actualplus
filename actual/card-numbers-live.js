'use strict';
// @ts-check

// Leitura das lojas e do razão que alimenta os três números do cartão
// (`actual/card-numbers.js`): fatura mais recente, ciclo aberto e perfil.

const { billsStore } = require('./bills-store.js');
const { publicBill, openBillWindow, latestBillBalance, closedBillCards } = require('./bills.js');
const { buildCardNumbers } = require('./card-numbers.js');
const { resolveFinancialProfiles, publicFinancialProfile } = require('./financial-profile.js');
const { financialProfileStore } = require('./financial-profile-store.js');
const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { warn, errMsg } = require('../lib/utils.js');

/** Fatura fechada mais recente da conta, pelo vencimento, e a fatura ABERTA do
 * ciclo corrente: compras desde o último fechamento + o saldo da fatura fechada
 * mais recente, separado em "a pagar" (antes do vencimento + carência) e
 * rotativo (depois). `toPayClosing`/`toPayDueDate` são o fechamento e o
 * vencimento dessa fatura fechada a pagar (`null` sem ela). Somar o restante de TODAS as faturas contava fatura de
 * anos anteriores que a Pluggy devolve sem pagamento. `null` sem fatura — evita
 * desenhar um card vazio.
 * @param {string} accountId
 * @param {{accounts?: Record<string, any>}} [doc] `bills.json` já lido (uma leitura por payload)
 * @returns {{latest: Bill, openEstimate: {cycle:number, toPay:number, revolving:number, total:number,
 *   from:string, to:string, due:string, toPayEstimated:boolean, toPayDue:string|null,
 *   toPayClosing:string|null, toPayDueDate:string|null}|null, reconciled: null}|null} */
function billsFor(accountId, doc = billsStore.read()) {
  const bills = doc.accounts?.[accountId]?.bills || [];
  if (!bills.length) return null;
  const latest = [...bills].sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || ''))[0];
  let openEstimate = null;
  try {
    const now = new Date();
    const win = openBillWindow(latest, now);
    if (win) {
      const { fetchCardCyclePurchases, fetchClosedBillTotals } = require('./index.js');
      const cycle = fetchCardCyclePurchases(accountId, dates.abDateInt(dates.parseIso(win.from)),
        dates.abDateInt(dates.parseIso(win.to)), dates.abDateInt(now), undefined, win.due.slice(0, 7)).total;
      const balance = latestBillBalance(bills, now);
      const revolving = balance?.revolving ? balance.amount : 0;
      const closed = closedBillCards(new Map([[accountId, bills]]),
        [{ id: accountId, rotulo: '' }], fetchClosedBillTotals, now)[0];
      const toPay = closed?.amount || 0;
      openEstimate = {
        cycle, toPay, toPayEstimated: closed?.estimated || false, toPayDue: closed?.payBy || null,
        toPayClosing: closed?.to || null, toPayDueDate: closed?.due || null,
        revolving, total: cycle + toPay + revolving,
        from: win.from, to: win.to, due: win.due,
      };
    }
  } catch (e) {
    warn(`⚠️  Fatura em aberto "${accountId}" indisponível: ${errMsg(e)}`);
  }
  return { latest: publicBill(latest), openEstimate, reconciled: null };
}

/**
 * Os três números de cada cartão, lidos das lojas ao vivo, por id de conta —
 * a entrada do e-mail. Falha de leitura vira ausência: o e-mail cai na soma.
 * Cartão sem fatura e sem limite coletado fica FORA do mapa: o objeto com os
 * três números nulos esconderia o saldo conhecido do razão na linha do cartão.
 * @param {Array<{id: string, ledgerBalance?: number|null}>} cards
 * @param {Date} [now]
 * @returns {Map<string, ReturnType<typeof buildCardNumbers>>}
 */
function cardNumbersFor(cards, now = new Date()) {
  const out = new Map();
  if (cards.length === 0) return out;
  try {
    const billsDoc = billsStore.read();
    const profiles = resolveFinancialProfiles({
      document: financialProfileStore.read(),
      configuredAccounts: config.actualBudget.contas,
      ledgerBalances: {}, now,
    });
    for (const card of cards) {
      const resolved = profiles.get(card.id);
      const profile = resolved ? publicFinancialProfile(resolved) : null;
      const numbers = buildCardNumbers({
        profileCard: profile?.creditCard ?? null,
        sourceState: profile?.sourceState ?? 'unavailable',
        collectedAt: profile?.collectedAt ?? null,
        bills: billsFor(card.id, billsDoc),
        ledgerBalance: card.ledgerBalance ?? null,
        now,
      });
      // Ausência é nulo, não zero: só entra o que tem fatura ou limite real.
      if (numbers.currentBill !== null || numbers.used !== null || numbers.available !== null) {
        out.set(card.id, numbers);
      }
    }
  } catch (e) {
    warn(`⚠️  números do cartão indisponíveis: ${errMsg(e)}`);
  }
  return out;
}

module.exports = { billsFor, cardNumbersFor };
