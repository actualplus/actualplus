'use strict';
// @ts-check
// bills.js — domínio puro. Bill publicada e ciclo fechado estimado são fontes
// distintas da mesma obrigação a pagar. A estimativa lê somas do razão por
// injeção e nunca vira Bill nem limite em uso.
// Reconciliação é sempre leitura: nunca cria transação nem schedule.

const dates = require('../lib/dates.js');
const { toCents } = require('../lib/utils.js');

/** A Pluggy manda data como ISO completo (`2026-09-04T00:00:00.000Z`); a Bill
 * guarda só o dia (`2026-09-04`), no fuso da leitura — `parseIso` do ISO
 * completo vira `NaN` e o dia vem deslocado se convertido por `new Date()`.
 * @param {unknown} value @returns {string|null} */
function _dateOnly(value) {
  if (typeof value !== 'string') return null;
  const head = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(head) ? head : null;
}

/**
 * Pagamentos da fatura no formato documentado pela Pluggy:
 * a data vem em `paymentDate` — ler `date`, que não existe, deixava toda data
 * null. O banco informa o mesmo pagamento duas vezes (`FULL_PAYMENT` e
 * `OTHER_PAYMENT`, mesmo dia e valor), então dia + valor é a identidade.
 * `valueType` não entra: `INSTALLMENT_PAYMENT` apareceu num pagamento PARCIAL,
 * não num parcelamento.
 * @param {unknown} rawPayments @returns {Array<{amount: number, date: string|null}>}
 */
function _uniquePayments(rawPayments) {
  if (!Array.isArray(rawPayments)) return [];
  const seen = new Set();
  const out = [];
  for (const p of rawPayments) {
    const payment = { amount: toCents(p?.amount, { negative: true }) ?? 0, date: _dateOnly(p?.paymentDate) };
    const key = `${payment.date}|${payment.amount}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(payment);
  }
  return out;
}

/** @param {any} raw @returns {Bill} */
function normalizeBill(raw) {
  const payments = _uniquePayments(raw?.payments);
  const totalAmount = toCents(raw?.totalAmount, { negative: true }) ?? 0;
  // O campo da Pluggy é `billClosingDate`; `closingDate` é o nome interno
  // e sobrevive só como fallback de documento antigo. Ler o nome errado
  // deixava o fechamento sempre null — e sem ele não há ciclo de fatura.
  const closingDate = _dateOnly(raw?.billClosingDate ?? raw?.closingDate);
  // Pagamento anterior ao fechamento é crédito do ciclo ANTERIOR: a Pluggy o
  // pendura também nesta fatura (pago dias antes do fechamento dela).
  const paidAmount = payments
    .filter(p => !closingDate || !p.date || p.date >= closingDate)
    .reduce((sum, p) => sum + p.amount, 0);
  return {
    id: String(raw?.id || ''),
    dueDate: _dateOnly(raw?.dueDate),
    closingDate,
    totalAmount,
    minimumPaymentAmount: toCents(raw?.minimumPaymentAmount, { negative: true }),
    totalInstallments: typeof raw?.totalInstallments === 'number' ? raw.totalInstallments : null,
    payments,
    paidAmount,
    remainingAmount: Math.max(0, totalAmount - paidAmount),
  };
}

/** @param {string|null|undefined} iso @returns {Date|null} */
function _isoOrNull(iso) {
  const only = _dateOnly(iso);
  if (!only) return null;
  const d = dates.parseIso(only);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Data no mesmo dia `day` do mês deslocado, com clamp para o último dia. */
function _addMonthsClamped(base, months, day) {
  const first = new Date(base.getFullYear(), base.getMonth() + months, 1);
  const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(day, lastDay));
}

/** Primeira ocorrência do dia `day` estritamente depois de `ref`. */
function _firstDayAfter(ref, day) {
  // Dia preso ao fim do mês curto: `new Date(ano, fevereiro, 31)` viraria 3 de março.
  const same = _addMonthsClamped(ref, 0, day);
  return same.getTime() > ref.getTime() ? same : _addMonthsClamped(ref, 1, day);
}

/** Janela de fechamento do ciclo aberto, ancorada no fechamento informado pelo banco.
 * @param {string|null} closingDate @param {Date} now */
function openBillClosingWindow(closingDate, now) {
  const close = _isoOrNull(closingDate);
  if (!close) return null;
  let from = close;
  let to = _addMonthsClamped(close, 1, close.getDate());
  const today = dates.isoDate(now);
  while (dates.isoDate(to) < today) {
    from = to;
    to = _addMonthsClamped(to, 1, close.getDate());
  }
  return { from: dates.isoDate(from), to: dates.isoDate(to) };
}

/**
 * Ciclo aberto até o próximo fechamento, incluindo o vencimento estimado.
 * A janela avança se a fatura mais recente ainda não chegou à store.
 * @param {Bill} latest @param {Date} [now]
 * @returns {{from: string, to: string, due: string}|null}
 */
function openBillWindow(latest, now = new Date()) {
  const window = openBillClosingWindow(latest?.closingDate, now);
  const due = window && billDueAfter(window.to, latest.dueDate);
  return due ? { ...window, due } : null;
}

/**
 * Vencimento estimado de um fechamento: o primeiro dia de vencimento habitual depois dele.
 * @param {string} closingDate @param {string|null} [previousDueDate] de onde vem o dia habitual
 * @returns {string|null}
 */
function billDueAfter(closingDate, previousDueDate) {
  const close = _isoOrNull(closingDate);
  const due = _isoOrNull(previousDueDate);
  return close && due ? dates.isoDate(_firstDayAfter(close, due.getDate())) : null;
}

/** Dias depois do vencimento até saldo não pago virar rotativo: a Pluggy
 * atualiza faturas uma vez por dia, e o pagamento do dia do vencimento pode
 * chegar no dia seguinte. */
const REVOLVING_GRACE_DAYS = 2;

/**
 * Saldo da fatura fechada MAIS RECENTE e se ele já é rotativo. Só a mais
 * recente conta: saldo não pago de fatura antiga rola para o total da seguinte,
 * então somar faturas conta o mesmo dinheiro duas vezes — e ressuscita fatura
 * paga cujo pagamento a Pluggy não devolve (as de 2025 do Cartão MC B).
 *
 * @param {Bill[]|null|undefined} bills @param {Date} [now]
 * @returns {{billId: string, dueDate: string, amount: number, revolving: boolean}|null}
 */
function latestBillBalance(bills, now = new Date()) {
  const dated = (bills || []).filter(b => b?.dueDate);
  if (!dated.length) return null;
  const latest = dated.reduce((a, b) => (b.dueDate > a.dueDate ? b : a));
  const today = dates.isoDate(now);
  const amount = latest.remainingAmount;
  return {
    billId: latest.id,
    dueDate: latest.dueDate,
    amount,
    revolving: amount > 0 && dates.addDays(dates.nextBusinessDayOnOrAfter(latest.dueDate), REVOLVING_GRACE_DAYS) < today,
  };
}

/** Ciclo fechado mais recente, publicado ou estimado. Datas são dias locais.
 * @param {Bill[]} bills @param {Date} [now]
 * @returns {{from:string,to:string,due:string,payBy:string,estimated:boolean,amount:number}|null}
 */
function closedBillWindow(bills, now = new Date()) {
  const dated = bills.filter(b => _isoOrNull(b.closingDate) && _isoOrNull(b.dueDate));
  if (!dated.length) return null;
  const latest = dated.reduce((a, b) => b.closingDate > a.closingDate ? b : a);
  const close = dates.parseIso(latest.closingDate);
  const today = dates.isoDate(now);
  let from = _addMonthsClamped(close, -1, close.getDate());
  let to = close;
  let months = 1;
  while (dates.isoDate(_addMonthsClamped(close, months, close.getDate())) < today) {
    from = to;
    to = _addMonthsClamped(close, months++, close.getDate());
  }
  if (dates.isoDate(to) >= today) return null;
  const estimated = dates.isoDate(to) !== latest.closingDate;
  const due = estimated
    ? dates.isoDate(_firstDayAfter(to, dates.parseIso(latest.dueDate).getDate()))
    : latest.dueDate;
  const payBy = dates.nextBusinessDayOnOrAfter(due);
  if (today > dates.addDays(payBy, REVOLVING_GRACE_DAYS)) return null;
  return { from: dates.isoDate(from), to: dates.isoDate(to), due, payBy,
    estimated, amount: estimated ? 0 : latest.remainingAmount };
}

/** De onde sai o valor de uma fatura ESTIMADA, para a tela mostrar a conta: as
 * partes somam o valor. `start` é o primeiro dia do ciclo (o fechamento
 * anterior fica fora dele).
 * @typedef {{count: number, amount: number}} BillPart centavos positivos
 * @typedef {{state: 'closed', start: string, end: string, purchases: BillPart,
 *   credits: BillPart, payments: number, carriedPayment?: {amount: number}}} ClosedBillDetail compras do ciclo menos
 *   créditos e pagamentos (vinculados ou importados sem categoria)
 * @typedef {{state: 'open', start: string, end: string, posted: BillPart, future: BillPart,
 *   credits: BillPart, futureCredits: BillPart, scheduled: BillPart,
 *   carriedCredit?: {amount: number},
 *   largest: {name: string, amount: number}|null}} OpenBillDetail
 * @typedef {{total: number, posted: BillPart, future: BillPart, credits: BillPart,
 *   futureCredits: BillPart, largest: {name: string, amount: number}|null}} CyclePurchases
 */

/**
 * O que foi pago dentro do ciclo além da fatura anterior: com ela já quitada, o resto
 * é adiantamento da que está fechando. Só com o total PUBLICADO da fatura que fechou em
 * `from`; sem ele não dá para saber quanto do pago era dela.
 * @param {Bill[]} bills @param {string} from @param {number} cyclePayments
 */
function _carriedPayment(bills, from, cyclePayments) {
  const totals = bills.filter(bill => bill.closingDate === from).map(bill => bill.totalAmount);
  return totals.length ? Math.max(0, cyclePayments - Math.max(...totals)) : 0;
}

/** Fonte única de faturas fechadas a pagar; leitura do razão injetada. A
 * estimada leva `detail`; a publicada pelo banco, `detail: null`.
 * @param {Map<string, Bill[]>} billsByAccount
 * @param {Array<{id:string,rotulo:string}>} contas
 * @param {(id:string, from:string, to:string, today:string, db?:any, forecastMonth?:string)=>{purchases:number,purchaseCount:number,payments:number,
 *   credits?:number,creditCount?:number,cyclePayments?:number}} totals
 * @param {Date} [now]
 */
function closedBillCards(billsByAccount, contas, totals, now = new Date()) {
  const out = [];
  for (const conta of contas) {
    const win = closedBillWindow(billsByAccount.get(conta.id) || [], now);
    if (!win) continue;
    /** @type {ClosedBillDetail|null} */
    let detail = null;
    if (win.estimated) {
      // O vencimento estimado cai no mês da fatura para a Pluggy
      // (`billForecastDate`); é por ele que o razão separa o ciclo.
      const sums = totals(conta.id, win.from, win.to, dates.isoDate(now), undefined, win.due.slice(0, 7));
      const credits = sums.credits ?? 0;
      const carried = _carriedPayment(billsByAccount.get(conta.id) || [], win.from, sums.cyclePayments ?? 0);
      win.amount = Math.max(0, sums.purchases - credits - sums.payments - carried);
      detail = { state: 'closed', start: dates.addDays(win.from, 1), end: win.to,
        purchases: { count: sums.purchaseCount, amount: sums.purchases },
        credits: { count: sums.creditCount ?? 0, amount: credits }, payments: sums.payments,
        ...(carried > 0 ? { carriedPayment: { amount: carried } } : {}) };
    }
    if (win.amount > 0) out.push({ id: conta.id, name: conta.rotulo, ...win, detail });
  }
  return out;
}

/**
 * Faturas de um cartão que saem de uma conta bancária até `end`: o rotativo
 * (devido hoje), a fatura fechada a pagar e cada ciclo que fecha e vence dentro
 * da janela. São as mesmas parcelas da "Fatura em aberto" de Contas
 * (`closedBillCards`, `openBillWindow`), aqui datadas pelo prazo útil de
 * pagamento. O ciclo que ainda não fechou é estimativa: compras já lançadas no
 * razão (parcelas de data futura inclusive) mais os agendamentos no cartão.
 * Toda fatura estimada leva `detail`, as partes que somam o valor dela. Saldo
 * positivo do cartão é crédito (`carriedCredit`) e abate os ciclos em ordem.
 * Sem fechamento conhecido não há data a afirmar — o cartão volta em `undated`.
 *
 * @param {{billsByAccount: Map<string, Bill[]>, cards: Array<{id: string, rotulo: string, balance?: number}>,
 *   ledger: {closedTotals: (id: string, from: string, to: string, today: string, db?: any, forecastMonth?: string) => {purchases: number, purchaseCount: number, payments: number, credits?: number, creditCount?: number},
 *     cyclePurchases: (id: string, from: string, to: string, today: string, forecastMonth?: string) => CyclePurchases},
 *   scheduled?: Array<{account?: string|null, date: string, amount: number, name?: string}>,
 *   end: string, now?: Date}} input
 * @returns {{bills: Array<{cardId: string, name: string, date: string, amount: number,
 *   estimated: boolean, cycle: 'revolving'|'closed'|'open',
 *   detail: ClosedBillDetail|OpenBillDetail|null}>, undated: string[],
 *   cycles: Array<{cardId: string, from: string, to: string, start: string, date: string}>}} `cycles` é o
 *   calendário dos ciclos abertos que vencem na janela, com ou sem valor — onde
 *   uma compra hipotética do cenário da Projeção cairia
 */
function upcomingCardBills({ billsByAccount, cards, ledger, scheduled = [], end, now = new Date() }) {
  const today = dates.isoDate(now);
  const bills = [];
  const undated = [];
  const cycles = [];
  for (const card of cards) {
    const known = billsByAccount.get(card.id) || [];
    const dated = known.filter(b => _isoOrNull(b.closingDate) && _isoOrNull(b.dueDate));
    if (!dated.length) { undated.push(card.id); continue; }
    /** @type {Array<{date: string, amount: number, estimated: boolean, cycle: 'revolving'|'closed'|'open',
     *   detail: ClosedBillDetail|OpenBillDetail|null}>} */
    const due = [];
    const balance = latestBillBalance(known, now);
    if (balance?.revolving) {
      due.push({ date: today, amount: balance.amount, estimated: false, cycle: 'revolving', detail: null });
    }
    const closed = closedBillCards(new Map([[card.id, known]]), [card], ledger.closedTotals, now)[0];
    if (closed) {
      due.push({ date: closed.payBy < today ? today : closed.payBy, amount: closed.amount,
        estimated: closed.estimated, cycle: 'closed', detail: closed.detail });
    }
    // Crédito que sobrou do ciclo anterior já está na dívida de hoje: o razão do
    // primeiro ciclo aberto não pode passar do que ainda não está em fatura
    // fechada pendente nem em rotativo. Rotativo (fatura publicada antiga não
    // paga) e fechada ESTIMADA reconstruída do razão são obrigações distintas,
    // ambas dentro de `cardDebt`: somam. Quando a fechada é a mesma fatura
    // publicada do rotativo, é a mesma obrigação e vale o máximo.
    const hasBalance = typeof card.balance === 'number' && Number.isFinite(card.balance);
    const cardDebt = hasBalance ? Math.max(0, -card.balance) : null;
    const closedAmount = closed?.amount || 0;
    const revolvingAmount = balance?.amount || 0;
    const settled = closed?.estimated ? closedAmount + revolvingAmount
      : Math.max(closedAmount, revolvingAmount);
    const firstCycleCap = cardDebt == null ? null : Math.max(0, cardDebt - settled);
    // Saldo POSITIVO é pagamento a maior: crédito a consumir pelos ciclos
    // projetados, em ordem, até acabar. O que já está em fatura fechada
    // pendente ou em rotativo não é crédito livre.
    const carriedCredit = hasBalance && card.balance > 0
      ? Math.max(0, card.balance - settled) : 0;
    const latest = dated.reduce((a, b) => (b.closingDate > a.closingDate ? b : a));
    const cardScheduled = scheduled.filter(event => event.account === card.id && event.amount < 0);
    for (const open of _openCycleBills(latest,
      { ledger, scheduled: cardScheduled, end, now, cap: firstCycleCap, credit: carriedCredit }, card.id)) {
      cycles.push({ cardId: card.id, from: open.from, to: open.to, start: open.detail.start, date: open.date });
      due.push({ date: open.date, amount: open.amount, estimated: true, cycle: 'open', detail: open.detail });
    }
    for (const bill of due) {
      if (bill.amount > 0 && bill.date <= end) bills.push({ cardId: card.id, name: card.rotulo, ...bill });
    }
  }
  bills.sort((a, b) => a.date.localeCompare(b.date) || a.cardId.localeCompare(b.cardId));
  return { bills, undated, cycles };
}

/** Ciclos de `latest` em diante que fecham e vencem até `end`, um por mês.
 * @param {Bill} latest fatura de fechamento mais recente
 * @param {{ledger: {cyclePurchases: (id: string, from: string, to: string, today: string, forecastMonth?: string) => CyclePurchases},
 *   scheduled: Array<{date: string, amount: number, name?: string}>, end: string, now: Date,
 *   cap?: number|null, credit?: number}} window `cap` limita o razão do PRIMEIRO ciclo (o que contém
 *   hoje); `credit` é o saldo a favor do cartão, consumido do total de cada ciclo em ordem
 * @param {string} cardId */
function _openCycleBills(latest, { ledger, scheduled, end, now, cap = null, credit = 0 }, cardId) {
  const closeDay = dates.parseIso(latest.closingDate).getDate();
  const dueDay = dates.parseIso(latest.dueDate).getDate();
  /** @type {Array<{date: string, amount: number, from: string, to: string, detail: OpenBillDetail}>} */
  const out = [];
  let cycle = openBillWindow(latest, now);
  while (cycle) {
    const { from, to } = cycle;
    const dueDate = dates.isoDate(_firstDayAfter(dates.parseIso(to), dueDay));
    const payBy = dates.nextBusinessDayOnOrAfter(dueDate);
    if (payBy > end) break;
    // O mês do vencimento é o da fatura para a Pluggy (`billForecastDate`): o
    // ciclo aberto atribui pelo mesmo critério da fatura fechada estimada.
    const detail = _openCycleDetail(
      ledger.cyclePurchases(cardId, from, to, dates.isoDate(now), dueDate.slice(0, 7)),
      scheduled.filter(event => event.date > from && event.date <= to), from, to, cap);
    const total = detail.posted.amount + detail.future.amount
      - detail.credits.amount - detail.futureCredits.amount + detail.scheduled.amount;
    // O crédito abate o valor total do ciclo; a fatura nunca fica negativa e o
    // que sobrar segue para o ciclo seguinte.
    const applied = Math.min(credit, Math.max(0, total));
    if (applied > 0) detail.carriedCredit = { amount: applied };
    out.push({ date: payBy, amount: Math.max(0, total - applied), from, to, detail });
    credit -= applied;
    cap = null;
    cycle = { from: to, to: dates.isoDate(_addMonthsClamped(dates.parseIso(to), 1, closeDay)), due: payBy };
  }
  return out;
}

/** As partes de um ciclo aberto: o que o razão já tem (compras menos créditos) e
 * o que está agendado no cartão. `cap` só vale para o ciclo que contém hoje e
 * limita o razão à dívida do cartão; os lançamentos futuros e os agendamentos
 * continuam somando por cima. O limite usa só os créditos até hoje: um estorno
 * com data futura ainda não está na dívida de hoje e abate DEPOIS do limite. O
 * maior item é um só, de qualquer das fontes.
 * @param {CyclePurchases} purchases
 * @param {Array<{date: string, amount: number, name?: string}>} scheduled saídas do ciclo (negativas)
 * @param {string} from @param {string} to @param {number|null} [cap] @returns {OpenBillDetail} */
function _openCycleDetail(purchases, scheduled, from, to, cap = null) {
  const credits = purchases.credits || { count: 0, amount: 0 };
  const futureCredits = purchases.futureCredits || { count: 0, amount: 0 };
  let posted = purchases.posted;
  if (cap != null) {
    const netPosted = Math.max(0, posted.amount - credits.amount);
    posted = { count: posted.count, amount: Math.min(posted.amount, Math.min(netPosted, cap) + credits.amount) };
  }
  let largest = purchases.largest;
  for (const event of scheduled) {
    if (!largest || -event.amount > largest.amount) largest = { name: event.name || '', amount: -event.amount };
  }
  return {
    state: 'open', start: dates.addDays(from, 1), end: to,
    posted, future: purchases.future, credits, futureCredits,
    scheduled: { count: scheduled.length, amount: scheduled.reduce((sum, event) => sum - event.amount, 0) },
    largest,
  };
}

/**
 * Cartões configurados com rotativo hoje, na ordem de `contas[]`, para o alerta
 * acionável. O nome é o rótulo configurado (o alerta não lê o orçamento).
 * @param {Map<string, Bill[]>} billsByAccount @param {Array<{id: string, rotulo: string}>} contas
 * @param {Date} [now]
 * @returns {Array<{id: string, name: string, amount: number, dueDate: string, billId: string}>}
 */
function revolvingCards(billsByAccount, contas, now = new Date()) {
  const out = [];
  for (const conta of contas) {
    const balance = latestBillBalance(billsByAccount.get(conta.id), now);
    if (!balance?.revolving) continue;
    out.push({
      id: conta.id, name: conta.rotulo,
      amount: balance.amount, dueDate: balance.dueDate, billId: balance.billId,
    });
  }
  return out;
}

/**
 * @param {Bill} bill
 * @param {Array<{id:string,date:string,amount:number}>} candidateTransactions valores em CENTAVOS
 * @param {{windowDays?: number}} [options]
 * @returns {{reconciled: boolean, transactionId: string|null}}
 */
function reconcileBill(bill, candidateTransactions, { windowDays = 3 } = {}) {
  if (!bill.dueDate) return { reconciled: false, transactionId: null };
  const due = dates.parseIso(bill.dueDate);
  const matches = candidateTransactions.filter(t => {
    if (Math.abs(t.amount) !== bill.totalAmount) return false;
    const delta = Math.abs(dates.parseIso(t.date).getTime() - due.getTime());
    return delta <= windowDays * 24 * 60 * 60 * 1000;
  });
  if (matches.length !== 1) return { reconciled: false, transactionId: null };
  return { reconciled: true, transactionId: matches[0].id };
}

/** Projeção pública (allowlist) para HTTP — mesmo papel de
 * `publicFinancialProfile` (actual/financial-profile.js): mesmo que
 * `billsStore.read()` um dia devolva algo fora do shape normal (bug futuro,
 * leitura corrompida), esta função é quem decide o que sai no ar.
 * @param {Bill} bill @returns {Bill} */
function publicBill(bill) {
  return {
    id: bill.id,
    dueDate: bill.dueDate,
    closingDate: bill.closingDate,
    totalAmount: bill.totalAmount,
    minimumPaymentAmount: bill.minimumPaymentAmount,
    totalInstallments: bill.totalInstallments,
    payments: bill.payments.map(p => ({ amount: p.amount, date: p.date })),
    paidAmount: bill.paidAmount,
    remainingAmount: bill.remainingAmount,
  };
}

module.exports = {
  normalizeBill, openBillWindow, openBillClosingWindow, billDueAfter, reconcileBill, publicBill,
  latestBillBalance, revolvingCards,
  REVOLVING_GRACE_DAYS, closedBillWindow, closedBillCards, upcomingCardBills,
};
