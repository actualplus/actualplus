'use strict';
// @ts-check

// Insumos do saldo bancário dos próximos dias — a visão por conta dos 60 dias
// da Projeção, o "Crédito acaba em" e a folga até o salário leem daqui, e quem
// julga é `LiquidezModel.accountCash` (web/liquidez-model.js). Um lugar só para
// o Dashboard, a Projeção e o tick: montar em cada um é o desenho que deixa os
// três divergirem.

const dates = require('../lib/dates.js');
const { billsStore } = require('./bills-store.js');
const { upcomingCardBills } = require('./bills.js');

/** Dias da janela: a mesma de "Saldo nos próximos 60 dias". */
const WINDOW_DAYS = 60;

/**
 * As contas da posição viva (sem outra leitura de saldo), os eventos antes do
 * filtro de perímetro, as faturas de cartão que vencem na janela e o próximo
 * salário — que pode estar no mês seguinte. Lança se a leitura falhar: quem
 * chama decide o que a tela perde, e nunca recebe uma janela vazia no lugar.
 * @param {{contas: Array<{id: string, name: string, balance: number, tipo: string, limite: number|null}>}} position
 *   saída de `fetchFinancialPosition`, com corte em amanhã
 * @param {Date} [now]
 */
function fetchAccountCash(position, now = new Date()) {
  // Tardio: a fachada reexporta este módulo.
  const actual = require('./index.js');
  const asOf = dates.isoDate(now);
  const end = dates.addDays(asOf, WINDOW_DAYS);
  const bankIds = new Set(position.contas.filter(conta => conta.tipo === 'caixa').map(conta => conta.id));
  const salaryIds = actual.fetchSalaryCategoryIds();
  /** @param {Array<any>} events */
  const salaryOf = events => actual.nextSalarySchedule(
    events.filter(event => (event.kind === 'schedule' || (event.kind === 'future-transaction' && event.scheduleId))
      && bankIds.has(event.account)), salaryIds);
  const events = actual.fetchAccountCashEvents(WINDOW_DAYS, undefined, now);
  const salary = salaryOf(events);
  // O banco antecipa o salário de dia não útil: o crédito efetivo parte do vencimento
  // ORIGINAL, não da data do evento (vencido em dia não útil, o evento já vem no dia
  // útil seguinte). Nunca passa do evento, que está na janela: sem busca estendida.
  const salaryEvent = salary && events.find(event => event.id === salary.id && event.date === salary.date);
  const dueDate = salaryEvent?.originalDueDate ?? salary?.date;
  const adjustedDueDate = salaryEvent?.adjustedDueDate;
  const payday = salary && !salary.overdue ? dates.salaryPayday(adjustedDueDate ?? dueDate, asOf) : null;
  return {
    accounts: position.contas, asOf, end,
    events,
    ..._cardBillsAhead(position.contas, events, end, now),
    // `payday`: o dia efetivo do crédito, o mesmo que a folga usa como corte.
    salary: salary ? { ...salary, originalDueDate: dueDate, ...(adjustedDueDate ? { adjustedDueDate } : {}),
      payday: payday ?? salary.date } : null,
  };
}

/** Faturas que saem do banco na janela (`upcomingCardBills`), o calendário dos
 * ciclos abertos e os cartões com dívida cuja fatura não tem data conhecida.
 * @param {Array<{id: string, name: string, balance: number, tipo: string}>} contas
 * @param {Array<{kind: string, account?: string|null, date: string, amount: number}>} events
 * @param {string} end @param {Date} now */
function _cardBillsAhead(contas, events, end, now) {
  const cards = contas.filter(conta => conta.tipo === 'cartao');
  if (!cards.length) return { cardBills: [], undatedCards: [], cardCycles: [] };
  const { fetchCardCyclePurchases, fetchClosedBillTotals } = require('./index.js');
  const stored = billsStore.read().accounts || {};
  /** @param {string} iso */
  const asInt = iso => dates.abDateInt(dates.parseIso(iso));
  const { bills, undated, cycles } = upcomingCardBills({
    billsByAccount: new Map(cards.map(card => [card.id, stored[card.id]?.bills || []])),
    cards: cards.map(card => ({ id: card.id, rotulo: card.name, balance: card.balance })),
    ledger: {
      closedTotals: fetchClosedBillTotals,
      cyclePurchases: (id, from, to, today, forecastMonth) =>
        fetchCardCyclePurchases(id, asInt(from), asInt(to), asInt(today), undefined, forecastMonth),
    },
    scheduled: events.filter(event => event.kind === 'schedule'),
    end, now,
  });
  const noDate = new Set(undated);
  return {
    cardBills: bills,
    cardCycles: cycles,
    undatedCards: cards.filter(card => noDate.has(card.id) && card.balance < 0)
      .map(card => ({ id: card.id, name: card.name })),
  };
}

module.exports = { fetchAccountCash, WINDOW_DAYS };
