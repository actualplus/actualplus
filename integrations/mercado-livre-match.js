// @ts-check
'use strict';
// Casamento puro entre compras do Mercado Livre e lançamentos do orçamento: sem rede, sem SDK.
const { provenSeries, slotsOfSeries, monthOf } = require('./compra-serie');

const WINDOW_DAYS = 5;
const BACK_DAYS = 5;
const ROUNDING_CENTS = 1;
const MAX_DESCRIPTION = 60;
const FALLBACK_DESCRIPTION = 'Compra Mercado Livre';
const PREFERRED_TEXT = /MERCADO|\bMP\b/i;

/** @typedef {{id: string, accountId: string, accountName?: string, date: string, amount: number, text: string,
 * installment?: {number: number, total: number}, card?: string}} Debit */
/** @typedef {{index: number | string, key?: string, totalPaidCents: number, installments: number, installmentCents: number,
 * orderDateFirst?: boolean, date?: string, credit?: boolean, refund?: boolean, method?: any, id?: string|null}} PurchasePayment
 * `key`: identificador estável do pagamento (id da API; sem ele, a posição). `orderDateFirst`: a 1ª parcela vale na
 * janela da data do pedido e também aceita o total (cobrança à vista); as demais seguem mês a mês, sem reivindicar
 * débitos dessa janela. `date`: data da cobrança na página de pagamentos.
 * `credit`: reembolso casa com crédito; `method`: meio exibido na proposta. */
/** @typedef {{id: string, date: string, titles: string[], refund?: boolean, payments: PurchasePayment[],
 * orderIds?: string[]}} Purchase
 * `orderIds`: pedidos do Mercado Livre ligados à cobrança, para reconhecer conclusões antigas por pedido. */
/** @typedef {{key: string, expectedCents: number, installments: number, credit?: boolean, method?: any, candidates: Debit[], pick: string|null}} Slot */
/** @typedef {{key: string, expectedCents: number, alsoCents?: number | number[], tolerance: number, accepts: (date: string) => boolean,
 * acceptsBack?: (date: string) => boolean, card?: string, installmentNumber?: number, installmentTotal?: number}} SlotRule
 * `acceptsBack`: janela até 5 dias antes da cobrança, só com valor exato, texto da fonte e mesmo cartão (só quando a fonte pede).
 * `installmentNumber`/`installmentTotal`: posição e quantidade de parcelas de um pagamento parcelado.
 * @typedef {{series?: boolean, lookBack?: boolean, futureDebits?: Debit[], futureInstallments?: boolean}} MatchOptions
 * `series`: cobrança 1x pode casar com uma série de parcelas do banco; `futureDebits`: parcelas com data após hoje, vistas só
 * pela prova de série; `futureInstallments`: vagas parceladas explícitas podem usar `futureDebits` com metadado bancário. */
/** @typedef {{orderId: string, status: 'unico'|'ambiguo'|'sem_match', slots: Slot[]}} OrderMatch */

/** @param {string} isoDate YYYY-MM-DD @returns {number} */
function dayNumber(isoDate) {
  const [year, month, day] = isoDate.slice(0, 10).split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86400000);
}

/** Descrição breve do produto: título normalizado, cortado em até 60 caracteres no limite de palavra.
 * Vários itens: breve do primeiro + " +N" (N = demais itens), com o total ainda em até 60.
 * @param {string[]} titles @param {number} [limit] @param {string} [fallback] texto quando não há título */
function briefDescription(titles, limit = MAX_DESCRIPTION, fallback = FALLBACK_DESCRIPTION) {
  const first = normalizeTitle(titles[0] ?? '');
  if (!first) return fallback;
  const suffix = titles.length > 1 ? ` +${titles.length - 1}` : '';
  return truncateAtWord(first, limit - suffix.length) + suffix;
}

/** @param {string} value */
function normalizeTitle(value) {
  // eslint-disable-next-line no-control-regex -- Títulos externos podem trazer controles.
  return value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** @param {string} text @param {number} budget */
function truncateAtWord(text, budget) {
  if (text.length <= budget) return text;
  let cut = text.slice(0, budget - 1);
  if (text[budget - 1] !== ' ') {
    const space = cut.lastIndexOf(' ');
    if (space > 0) cut = cut.slice(0, space);
  }
  return `${cut.trimEnd()}…`;
}

/** @param {PurchasePayment} payment @returns {string} identidade estável do pagamento */
function paymentKeyOf(payment) {
  return payment.key ?? (payment.id ? `p${payment.id}` : String(payment.index));
}

/** Janelas de cada pagamento: 1x vale a data do pedido a +5 dias; parcelado, um lançamento por mês.
 * @param {Purchase} purchase @param {PurchasePayment} payment @param {MatchOptions} [options]
 * @returns {SlotRule[]} */
function paymentSlots(purchase, payment, options = {}) {
  const baseDate = (payment.date ?? purchase.date).slice(0, 10);
  const start = dayNumber(baseDate);
  const key = paymentKeyOf(payment);
  const nearOrder = (/** @type {string} */ date) => dayNumber(date) >= start && dayNumber(date) <= start + WINDOW_DAYS;
  const card = payment.method?.kind === 'card' ? payment.method.last4 : undefined;
  if (payment.installments <= 1) {
    const back = options.lookBack && !payment.credit;
    return [{ key, expectedCents: payment.totalPaidCents, tolerance: 0, accepts: nearOrder,
      ...(back ? { acceptsBack: (/** @type {string} */ date) => dayNumber(date) >= start - BACK_DAYS && dayNumber(date) < start } : {}),
      ...(card ? { card } : {}) }];
  }
  return Array.from({ length: payment.installments }, (_, number) => {
    const month = monthOf(baseDate, number);
    const first = number === 0 && payment.orderDateFirst;
    return { key: `${key}.${number + 1}`, expectedCents: payment.installmentCents,
      ...(first ? { alsoCents: payment.totalPaidCents } : {}), tolerance: ROUNDING_CENTS,
      accepts: first ? nearOrder : (/** @type {string} */ date) => date.slice(0, 7) === month
        && !(payment.orderDateFirst && nearOrder(date)),
      installmentNumber: number + 1, installmentTotal: payment.installments, ...(card ? { card } : {}) };
  });
}

/** @param {SlotRule} slot @param {number} cents */
function amountFits(slot, cents) {
  if (Math.abs(cents - slot.expectedCents) <= slot.tolerance) return true;
  const also = slot.alsoCents === undefined ? [] : Array.isArray(slot.alsoCents) ? slot.alsoCents : [slot.alsoCents];
  return also.includes(cents);
}

/** Todas as vagas da compra já foram concluídas: nada a casar.
 * @param {Purchase} purchase @param {{completed: Set<string>}} excluded */
function allSlotsCompleted(purchase, excluded) {
  const rules = rulesFor(purchase);
  return rules.length > 0 && rules.every(({ rule }) => slotCompleted(purchase, rule, excluded));
}

/** A vaga foi concluída (a 1x só por débito cheio; a série conclui cada `vaga.N` aplicada).
 * @param {Purchase} purchase @param {SlotRule} rule @param {{completed: Set<string>}} excluded */
function slotCompleted(purchase, rule, excluded) {
  return excluded.completed.has(`${purchase.id}:${rule.key}`);
}

/** Alguma parcela `vaga.N` da série já foi aplicada: a vaga cheia nunca volta a ser proposta.
 * @param {Purchase} purchase @param {SlotRule} rule @param {{completed: Set<string>}} excluded */
function seriesStarted(purchase, rule, excluded) {
  const prefix = `${purchase.id}:${rule.key}.`;
  return [...excluded.completed].some(done => done.startsWith(prefix));
}

/** Cobranças (compra + pagamento) que um débito antigo poderia concluir, com as vagas que ele cobre. Num parcelado,
 * o valor total integral dentro dos meses das parcelas cobre todas as vagas.
 * @param {Purchase[]} purchases @param {{orderIds: Set<string>, txDate: string, cents: number}} row */
function legacyCandidates(purchases, row) {
  const candidates = [];
  for (const purchase of purchases) {
    if (!(purchase.orderIds ?? []).some(orderId => row.orderIds.has(orderId))) continue;
    for (const payment of purchase.payments) {
      const base = payment.date ?? purchase.date;
      const rules = paymentSlots(purchase, payment);
      const paidInFull = payment.installments > 1 && row.cents === payment.totalPaidCents
        && row.txDate.slice(0, 7) >= monthOf(base, 0) && row.txDate.slice(0, 7) <= monthOf(base, payment.installments);
      const fitted = rules.filter(rule => paidInFull || (amountFits(rule, row.cents) && rule.accepts(row.txDate)));
      if (!fitted.length) continue;
      const exact = paidInFull || fitted.some(rule => rule.expectedCents === row.cents);
      const distance = Math.abs(dayNumber(row.txDate.slice(0, 10)) - dayNumber(base.slice(0, 10)));
      candidates.push({ purchase, keys: fitted.map(rule => `${purchase.id}:${rule.key}`), exact, distance });
    }
  }
  return candidates;
}

/** Entre várias cobranças candidatas, a de valor exato e data mais próxima; empate: nenhuma.
 * @param {ReturnType<typeof legacyCandidates>} candidates */
function chooseCandidate(candidates) {
  if (candidates.length <= 1) return candidates[0];
  const exact = candidates.filter(candidate => candidate.exact);
  const pool = exact.length ? exact : candidates;
  const nearest = Math.min(...pool.map(candidate => candidate.distance));
  const closest = pool.filter(candidate => candidate.distance === nearest);
  return closest.length === 1 ? closest[0] : undefined;
}

/** Conclusões antigas eram gravadas por pedido do ML (`order_id`), com a data e o valor do lançamento aplicado. Uma
 * cobrança do Mercado Pago já está concluída numa vaga quando algum de seus pedidos (`orderIds`, pelos itens ou pelo
 * `order.id`) tem lançamento aplicado que cabe na vaga: valor da vaga e dentro da janela dela. Cada débito aplicado
 * (`transactionId`) conclui no máximo UMA cobrança; com mais de uma candidata vale a de valor exato e data mais
 * próxima, e no empate nenhuma. Linhas aplicadas de outras fontes não têm `orderIds` e não entram.
 * @param {Purchase[]} purchases
 * @param {Array<{orderId: string, transactionId?: string, txDate: string, txAmountCents: number}>} applied
 * @returns {string[]} chaves `compra:vaga` concluídas */
function legacyCompleted(purchases, applied) {
  /** @type {Map<string, {orderIds: Set<string>, txDate: string, cents: number}>} */
  const rows = new Map();
  applied.forEach((row, index) => {
    const key = row.transactionId ?? `#${index}`;
    const entry = rows.get(key) ?? { orderIds: new Set(), txDate: row.txDate, cents: Math.abs(row.txAmountCents) };
    entry.orderIds.add(row.orderId);
    rows.set(key, entry);
  });
  const done = new Set();
  for (const row of rows.values()) {
    const chosen = chooseCandidate(legacyCandidates(purchases, row));
    for (const key of chosen?.keys ?? []) done.add(key);
  }
  return [...done];
}

/** Regras de vaga da compra: parcelado ou 1x.
 * @param {Purchase} purchase @param {MatchOptions} [options]
 * @returns {Array<{rule: SlotRule, installments: number, method?: any, credit: boolean}>} */
function rulesFor(purchase, options = {}) {
  const rules = [];
  for (const payment of purchase.payments) {
    for (const rule of paymentSlots(purchase, payment, options)) {
      rules.push({ rule, installments: payment.installments, method: payment.method, credit: payment.credit === true });
    }
  }
  return rules;
}

/** Os dois cartões coincidem quando ambos informam o final; sem um deles, não há o que contradizer.
 * @param {string | undefined} wanted @param {string | undefined} actual */
const sameCard = (wanted, actual) => !wanted || !actual || wanted === actual;

/** Dentro da janela da vaga ou, quando a fonte pede, até 5 dias antes só com valor exato, texto da fonte e mesmo cartão.
 * @param {SlotRule} rule @param {Debit & {card?: string}} debit @param {RegExp} preferredText */
function dateFits(rule, debit, preferredText) {
  if (rule.accepts(debit.date)) return true;
  return Boolean(rule.acceptsBack?.(debit.date)) && -debit.amount === rule.expectedCents
    && preferredText.test(debit.text) && sameCard(rule.card, debit.card);
}

/** Candidatos de uma vaga.
 * @param {SlotRule} rule @param {boolean} credit @param {Debit[]} debits @param {string} purchaseId
 * @param {{resolved: Set<string>, applied: Set<string>}} excluded @param {RegExp} preferredText */
function slotCandidates(rule, credit, debits, purchaseId, excluded, preferredText) {
  const candidates = debits.filter(debit => (credit ? debit.amount > 0 && amountFits(rule, debit.amount)
    : debit.amount < 0 && amountFits(rule, -debit.amount))
    && dateFits(rule, debit, preferredText)
    && !excluded.applied.has(debit.id) && !excluded.resolved.has(`${purchaseId}:${rule.key}:${debit.id}`));
  const preferred = candidates.filter(debit => preferredText.test(debit.text));
  return preferred.length ? preferred : candidates;
}

/** @param {Set<string> | undefined} appliedSlots @param {string} purchaseId @param {string} key @param {string} debitId */
function appliedHere(appliedSlots, purchaseId, key, debitId) {
  return appliedSlots?.has(`${purchaseId}:${key}:${debitId}`) === true;
}

/** Contas e cartões informados precisam ser um só em toda a série; ausência não contradiz.
 * @param {Debit[]} members @param {string | undefined} wantedCard */
function consistentSeries(members, wantedCard) {
  const accounts = new Set(members.map(debit => debit.accountId).filter(Boolean));
  if (accounts.size > 1) return false;
  const cards = new Set(members.map(debit => debit.card).filter(Boolean));
  if (cards.size > 1) return false;
  return !wantedCard || ![...cards].some(card => card !== wantedCard);
}

/** Metadado, valor (com o arredondamento aceito), mês e cartão da vaga para uma parcela futura do banco.
 * @param {SlotRule} rule @param {Debit} debit */
function futureDebitFits(rule, debit) {
  return debit.installment?.number === rule.installmentNumber && debit.installment?.total === rule.installmentTotal
    && debit.amount < 0 && amountFits(rule, -debit.amount) && rule.accepts(debit.date)
    && sameCard(rule.card, debit.card);
}

/** Junta débitos comuns e futuros sem repetir id.
 * @param {Debit[]} debits @param {Debit[]} futureDebits @returns {Debit[]} */
function seriesPoolOf(debits, futureDebits) {
  const pool = new Map();
  for (const debit of [...debits, ...futureDebits]) if (!pool.has(debit.id)) pool.set(debit.id, debit);
  return [...pool.values()];
}

/** Regras das vagas parceladas agrupadas por pagamento, em ordem de número. @param {ReturnType<typeof rulesFor>} rules */
function installmentGroups(rules) {
  const groups = new Map();
  for (const entry of rules) {
    const { rule, credit } = entry;
    if (credit || !rule.installmentNumber || !rule.installmentTotal || rule.installmentTotal < 2) continue;
    const suffix = `.${rule.installmentNumber}`;
    const prefix = rule.key.endsWith(suffix) ? rule.key.slice(0, -suffix.length) : rule.key;
    const group = groups.get(prefix) ?? [];
    group.push(rule);
    groups.set(prefix, group);
  }
  return [...groups.values()].map(group => group.sort((a, b) => a.installmentNumber - b.installmentNumber));
}

/** Parcelas aplicadas desta compra que servem de âncora da série, ainda que já estejam fora dos candidatos por aplicadas.
 * @param {string} purchaseId @param {SlotRule[]} group @param {Debit[]} pool
 * @param {{appliedSlots?: Set<string>}} excluded */
function seriesAnchors(purchaseId, group, pool, excluded) {
  const anchors = [];
  for (const rule of group) {
    for (const debit of pool) {
      if (!appliedHere(excluded.appliedSlots, purchaseId, rule.key, debit.id)) continue;
      if (debit.installment && (debit.installment.number !== rule.installmentNumber
          || debit.installment.total !== rule.installmentTotal)) continue;
      anchors.push({ rule, debit });
    }
  }
  return anchors;
}

/** Candidatos atuais ainda não aplicados do pagamento parcelado, para conferir a identidade (conta e cartão)
 * da série antes de pré-selecionar as parcelas futuras.
 * @param {string} purchaseId @param {SlotRule[]} group @param {Debit[]} debits
 * @param {{resolved: Set<string>, applied: Set<string>, completed: Set<string>}} excluded @param {RegExp} preferredText
 * @returns {Debit[]} */
function currentSeriesCandidates(purchaseId, group, debits, excluded, preferredText) {
  const result = [];
  for (const rule of group) {
    if (excluded.completed.has(`${purchaseId}:${rule.key}`)) continue;
    result.push(...slotCandidates(rule, false, debits, purchaseId, excluded, preferredText));
  }
  return result;
}

/** Vagas futuras de um pagamento parcelado: metadado da parcela, valor, mês e cartão; âncora aplicada, parcelas
 * atuais ainda não aplicadas e demais parcelas do mesmo pagamento precisam concordar em conta e cartão quando
 * informados.
 * @param {string} purchaseId @param {SlotRule[]} group @param {Debit[]} pool @param {Debit[]} debits
 * @param {Debit[]} futureDebits
 * @param {{resolved: Set<string>, applied: Set<string>, completed: Set<string>, appliedSlots?: Set<string>}} excluded
 * @param {RegExp} preferredText
 * @returns {Map<string, Debit[]>} */
function paymentFutureCandidates(purchaseId, group, pool, debits, futureDebits, excluded, preferredText) {
  const result = new Map();
  const wantedCard = group[0]?.card;
  const available = (/** @type {SlotRule} */ rule, /** @type {Debit} */ debit) =>
    !excluded.applied.has(debit.id) && !excluded.resolved.has(`${purchaseId}:${rule.key}:${debit.id}`);
  const anchors = seriesAnchors(purchaseId, group, pool, excluded).map(anchor => anchor.debit);
  const current = currentSeriesCandidates(purchaseId, group, debits, excluded, preferredText);
  const known = [...anchors, ...current];
  if (known.length && !consistentSeries(known, wantedCard)) return result;
  /** @type {Map<string, Debit[]>} */
  const raw = new Map();
  for (const rule of group) {
    const candidates = futureDebits.filter(debit => futureDebitFits(rule, debit) && available(rule, debit)
      && (!known.length || consistentSeries([...known, debit], wantedCard)));
    if (candidates.length) raw.set(rule.key, candidates);
  }
  if (raw.size <= 1) return raw;
  for (const [key, list] of raw) {
    const others = [...raw].filter(([other]) => other !== key).map(([, candidates]) => candidates);
    const viable = list.filter(debit => others.every(candidates =>
      candidates.some(other => consistentSeries([debit, other], wantedCard))));
    if (viable.length) result.set(key, viable);
  }
  return result;
}

/** @param {Purchase} purchase @param {ReturnType<typeof rulesFor>} rules @param {Debit[]} debits
 * @param {Debit[]} futureDebits @param {any} excluded @param {RegExp} preferredText
 * @returns {Map<string, Debit[]>} */
function futureCandidatesForPurchase(purchase, rules, debits, futureDebits, excluded, preferredText) {
  const result = new Map();
  if (!futureDebits.length) return result;
  const pool = seriesPoolOf(debits, futureDebits);
  for (const group of installmentGroups(rules)) {
    const found = paymentFutureCandidates(purchase.id, group, pool, debits, futureDebits, excluded, preferredText);
    for (const [key, list] of found) result.set(key, list);
  }
  return result;
}

/** @param {Debit[]} common @param {Debit[]} future @returns {Debit[]} */
function mergeCandidates(common, future) {
  if (!future.length) return common;
  const merged = new Map(common.map(debit => [debit.id, debit]));
  for (const debit of future) if (!merged.has(debit.id)) merged.set(debit.id, debit);
  return [...merged.values()];
}

/** @param {Purchase} purchase @param {Debit[]} debits @param {{resolved: Set<string>, applied: Set<string>, completed: Set<string>, appliedSlots?: Set<string>}} excluded
 * @param {RegExp} preferredText lançamento com esse texto vence os demais candidatos da mesma vaga
 * @param {MatchOptions} [options]
 * @returns {Slot[]} só os slots que têm candidato; parcelas futuras sem lançamento ainda não contam */
function matchSlots(purchase, debits, excluded, preferredText, options = {}) {
  const seriesPool = [...debits, ...(options.futureDebits ?? [])];
  const rules = rulesFor(purchase, options);
  const futureMap = options.futureInstallments
    ? futureCandidatesForPurchase(purchase, rules, debits, options.futureDebits ?? [], excluded, preferredText) : new Map();
  const slots = [];
  for (const { rule, installments, method, credit } of rules) {
    if (slotCompleted(purchase, rule, excluded)) continue;
    const useSeries = options.series && installments <= 1 && !credit;
    const proven = useSeries
      ? provenSeries({ purchaseId: purchase.id, rule, total: rule.expectedCents, debits: seriesPool, excluded, preferredText }) : [];
    if (useSeries && seriesStarted(purchase, rule, excluded)) {
      if (proven.length === 1) slots.push(...slotsOfSeries(rule.key, proven[0], excluded.completed, purchase.id, method));
      continue;
    }
    const common = slotCandidates(rule, credit, debits, purchase.id, excluded, preferredText);
    const future = !credit && options.futureInstallments ? futureMap.get(rule.key) ?? [] : [];
    const candidates = mergeCandidates(common, future);
    if (proven.length) {
      if (proven.length === 1 && !candidates.length) {
        slots.push(...slotsOfSeries(rule.key, proven[0], excluded.completed, purchase.id, method));
      }
      continue;
    }
    if (!candidates.length) continue;
    slots.push({ key: rule.key, expectedCents: rule.expectedCents, installments,
      credit, method, candidates, pick: candidates.length === 1 ? candidates[0].id : null });
  }
  return slots;
}

/** @param {Slot[]} slots @returns {'unico'|'ambiguo'|'sem_match'} */
function statusOf(slots) {
  if (!slots.length) return 'sem_match';
  return slots.every(slot => slot.pick) ? 'unico' : 'ambiguo';
}

/** Resultado por proposta: `unico`, `ambiguo` (lista de candidatos) ou `sem_match`.
 * @param {{purchases: Purchase[], transactions: Debit[],
 * excluded: {resolved: Set<string>, applied: Set<string>, completed: Set<string>},
 * preferredText?: RegExp, options?: MatchOptions}} input
 * Só produz candidatos: a exclusividade de um lançamento entre vagas e fontes é decidida na leitura global.
 * @returns {Array<{orderId: string, status: 'unico'|'ambiguo'|'sem_match', slots: Slot[]}>} */
function matchPurchases({ purchases, transactions, excluded, preferredText = PREFERRED_TEXT, options = {} }) {
  const results = [];
  for (const purchase of purchases) {
    if (allSlotsCompleted(purchase, excluded)) continue;
    const slots = matchSlots(purchase, transactions, excluded, preferredText, options);
    results.push({ orderId: purchase.id, status: statusOf(slots), slots });
  }
  return results;
}

module.exports = { matchPurchases, briefDescription, legacyCompleted, paymentKeyOf };
