// @ts-check
'use strict';
// Série de parcelas do banco que prova uma cobrança 1x da Amazon: "Seus pagamentos" mostra o total do pedido e o
// banco lança uma parcela por mês. Só a soma exata em centavos, a série completa de 1 a N e um único final de cartão provam.

const MAX_COMBINATIONS = 64;

/** @typedef {{id: string, accountId: string, date: string, amount: number, text: string,
 * installment?: {number: number, total: number}, card?: string}} SeriesDebit */

/** @param {string} isoDate @param {number} offset meses @returns {string} YYYY-MM */
function monthOf(isoDate, offset) {
  const [year, month] = isoDate.slice(0, 7).split('-').map(Number);
  const index = year * 12 + (month - 1) + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** @param {string | undefined} wanted @param {string | undefined} actual */
const sameCard = (wanted, actual) => !wanted || !actual || wanted === actual;

/** Combinações com um lançamento por número de parcela, até o limite; além dele, nenhuma (sem prova).
 * @param {SeriesDebit[][]} lists @returns {SeriesDebit[][]} */
function combinations(lists) {
  let size = 1;
  for (const list of lists) size *= list.length;
  if (size > MAX_COMBINATIONS) return [];
  /** @type {SeriesDebit[][]} */
  let result = [[]];
  for (const list of lists) result = result.flatMap(prefix => list.map(debit => [...prefix, debit]));
  return result;
}

/** Séries completas (1..N) cuja soma é exatamente o total, a partir de cada parcela 1 dentro da janela da cobrança.
 * @param {{pool: SeriesDebit[], total: number, card: string | undefined,
 * anchorFits: (debit: SeriesDebit) => boolean, allowed: (debit: SeriesDebit, number: number) => boolean}} input
 * @returns {SeriesDebit[][]} */
function findSeries({ pool, total, card, anchorFits, allowed }) {
  const found = new Map();
  const anchors = pool.filter(debit => debit.installment?.number === 1
    && anchorFits(debit) && sameCard(card, debit.card) && allowed(debit, 1));
  for (const anchor of anchors) {
    const count = anchor.installment?.total ?? 0;
    const lists = [[anchor]];
    for (let number = 2; number <= count; number++) {
      lists.push(pool.filter(debit => debit.installment?.total === count && debit.installment.number === number
        && debit.accountId === anchor.accountId && sameCard(anchor.card, debit.card)
        && debit.date.slice(0, 7) === monthOf(anchor.date, number - 1) && allowed(debit, number)));
    }
    if (count < 2 || lists.some(list => !list.length)) continue;
    for (const combo of combinations(lists)) {
      if (combo.reduce((sum, debit) => sum - debit.amount, 0) !== total) continue;
      if (new Set([card, ...combo.map(debit => debit.card)].filter(Boolean)).size > 1) continue;
      found.set(combo.map(debit => debit.id).join(','), combo);
    }
  }
  return [...found.values()];
}

/** Série única que prova a cobrança 1x. A parcela 1 vale na janela da cobrança ou, com `acceptsBack`, até 5 dias antes
 * com o texto da fonte. Parcelas já aplicadas a esta compra e vaga entram na prova; as aplicadas em outro lugar não.
 * @param {{purchaseId: string, rule: {key: string, accepts: (date: string) => boolean,
 * acceptsBack?: (date: string) => boolean, card?: string}, total: number, debits: SeriesDebit[],
 * excluded: {resolved: Set<string>, applied: Set<string>, appliedSlots?: Set<string>}, preferredText: RegExp}} input
 * @returns {SeriesDebit[][]} séries completas possíveis; só uma é prova */
function provenSeries({ purchaseId, rule, total, debits, excluded, preferredText }) {
  const appliedHere = (/** @type {SeriesDebit} */ debit, /** @type {number} */ number) =>
    excluded.appliedSlots?.has(`${purchaseId}:${rule.key}.${number}:${debit.id}`) === true;
  const pool = debits.filter(debit => debit.installment && debit.amount < 0
    && (!excluded.applied.has(debit.id) || appliedHere(debit, debit.installment.number)));
  const allowed = (/** @type {SeriesDebit} */ debit, /** @type {number} */ number) =>
    appliedHere(debit, number) || !excluded.resolved.has(`${purchaseId}:${rule.key}.${number}:${debit.id}`);
  const anchorFits = (/** @type {SeriesDebit} */ debit) => rule.accepts(debit.date)
    || (Boolean(rule.acceptsBack?.(debit.date)) && preferredText.test(debit.text));
  return findSeries({ pool, total, card: rule.card, anchorFits, allowed });
}

/** Vagas `vaga.N` da única série possível, sem as já concluídas; o `method` da cobrança vai junto.
 * @param {string} key @param {SeriesDebit[]} members @param {Set<string>} done chaves `compra:vaga` concluídas
 * @param {string} purchaseId @param {any} method */
function slotsOfSeries(key, members, done, purchaseId, method) {
  const slots = [];
  members.forEach((debit, at) => {
    if (done.has(`${purchaseId}:${key}.${at + 1}`)) return;
    slots.push({ key: `${key}.${at + 1}`, expectedCents: Math.abs(debit.amount), installments: members.length,
      credit: false, method, candidates: [debit], pick: debit.id });
  });
  return slots;
}

module.exports = { provenSeries, slotsOfSeries, monthOf };
