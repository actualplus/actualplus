// @ts-check
'use strict';
const { matchPurchases, briefDescription, legacyCompleted, paymentKeyOf } = require('./mercado-livre-match');
const { monthOf } = require('./compra-serie');
const { readClaims } = require('./proposal-sources');

const LOOKBACK_DAYS = 60;
const DAY_MS = 86400000;
const MAX_APPLY = 50;
const FUTURE_DAYS = 400;
const BACK_DAYS = 5;
const RECOVERY_DAYS = 5;
const MAX_OPEN_MONTHS = 24;
const MAX_OPEN_PURCHASES = 200;
const KNOWN_CODE = /^(?:MELI|AMAZON)_[A-Z_]+$/;
/** Posição do store próprio na avaliação global (`readClaims([proposals, ...others])`). */
const SELF = '0';
/** Fonte de compras: prefixo dos códigos de erro, texto de descrição sem título, texto que marca o lançamento e,
 * na Amazon, a série de parcelas do banco e a janela de até 5 dias antes da cobrança; no Mercado Livre,
 * as parcelas futuras com metadado bancário.
 * @type {Record<string, {prefix: string, fallback: string, preferredText?: RegExp, series?: boolean, lookBack?: boolean,
 * futureInstallments?: boolean}>} */
const SOURCES = {
  'mercado-livre': { prefix: 'MELI', fallback: 'Compra Mercado Livre', futureInstallments: true },
  amazon: { prefix: 'AMAZON', fallback: 'Compra Amazon', preferredText: /AMAZON|AMZN/i, series: true, lookBack: true },
};

/** @param {number} ms */
function isoDate(ms) { return new Date(ms).toISOString().slice(0, 10); }

/** @param {any} purchase @param {any} orderMatch @param {string} fallback */
function rowsFor(purchase, orderMatch, fallback) {
  const title = briefDescription(purchase.titles, undefined, fallback);
  const base = { description: purchase.refund ? `Reembolso: ${title}` : title,
    orderTitle: String(purchase.titles[0] ?? '').slice(0, 240) };
  return orderMatch.slots.flatMap((/** @type {any} */ slot) => slot.candidates.map((/** @type {any} */ debit) =>
    proposalRow(purchase, base, slot, debit)));
}

/** @param {any} purchase @param {any} base @param {any} slot @param {any} debit */
function proposalRow(purchase, base, slot, debit) {
  return { orderId: purchase.id, transactionId: debit.id, slot: slot.key, suggested: slot.pick === debit.id,
    orderTitle: base.orderTitle, description: base.description, refund: purchase.refund === true,
    method: serializeMethod(slot.method), orderDate: purchase.date, expectedCents: slot.expectedCents,
    txDate: debit.date, txAmountCents: slot.credit ? debit.amount : -debit.amount,
    txLabel: String(debit.text ?? '').trim().slice(0, 80), accountName: String(debit.accountName ?? '').slice(0, 80),
    installments: slot.installments || 1, txSignedCents: debit.amount, accountId: String(debit.accountId ?? '') };
}

/** Meio de pagamento estruturado (o cliente formata no idioma da tela); o cartão nunca traz mais que os 4 últimos dígitos.
 * @param {any} method @returns {{kind: 'pix'} | {kind: 'card', brand?: string, last4?: string} | null} */
function describeMethod(method) {
  if (!method) return null;
  if (method.kind === 'pix') return { kind: 'pix' };
  if (method.kind !== 'card') return null;
  const brand = typeof method.brand === 'string' ? method.brand.trim() : '';
  const last4 = typeof method.last4 === 'string' ? method.last4 : '';
  return { kind: 'card', ...(brand ? { brand } : {}), ...(last4 ? { last4 } : {}) };
}

/** Texto gravado na coluna `method` da proposta (JSON do meio estruturado; vazio sem meio).
 * @param {any} method */
function serializeMethod(method) {
  const described = describeMethod(method);
  return described ? JSON.stringify(described) : '';
}

/** Meio gravado na proposta: JSON novo ou o texto antigo ("Visa final 1234", "Pix"), sempre devolvido estruturado.
 * @param {any} stored @returns {{kind: string, brand?: string, last4?: string, text?: string} | null} */
function methodFromStored(stored) {
  const text = typeof stored === 'string' ? stored.trim() : '';
  if (!text) return null;
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') return describeMethod(parsed);
    } catch { /* texto que só começa com "{": segue como texto antigo */ }
  }
  if (/^pix$/i.test(text)) return { kind: 'pix' };
  const card = /^(?:(.+?)\s+)?final\s+(\d{4})$/i.exec(text);
  if (card) return { kind: 'card', ...(card[1] ? { brand: card[1] } : {}), last4: card[2] };
  return { kind: 'text', text };
}

/** @param {any} row @param {any} claims avaliação global (a fonte própria é `SELF`)
 * @param {string} proposalId @param {string} slot vaga de apresentação do grupo ou vaga real do pedido */
function candidateOf(row, claims, proposalId, slot) {
  return { transactionId: row.transactionId, date: row.txDate, amountCents: row.txAmountCents, label: row.txLabel,
    accountName: row.accountName, suggested: claims.pick(SELF, proposalId, slot) === row.transactionId,
    contested: claims.isContested(row.transactionId) };
}

/** Agrupa as linhas pendentes pela proposta (grupo pela chave canônica, pedido individual por si) e pela vaga de
 * apresentação. A pré-seleção e o status vêm da avaliação global das reivindicações, nunca da flag gravada.
 * @param {any[]} rows @param {any} claims */
function groupProposals(rows, claims) {
  /** @type {Map<string, any>} */
  const orders = new Map();
  for (const row of rows) {
    const proposalId = row.groupKey || row.orderId;
    const slotName = row.groupKey ? 'group' : row.slot;
    let order = orders.get(proposalId);
    if (!order) {
      order = { orderId: proposalId, title: row.orderTitle, description: row.description, orderDate: row.orderDate,
        refund: row.groupKey ? false : row.refund === true, ...(row.groupKey ? { groupOrders: row.groupOrders } : {}),
        status: 'unico', slots: [] };
      orders.set(proposalId, order);
    }
    let slot = order.slots.find((/** @type {any} */ item) => item.slot === slotName);
    if (!slot) {
      slot = { slot: slotName, expectedCents: row.expectedCents, installments: row.groupKey ? 0 : row.installments,
        method: row.groupKey ? null : methodFromStored(row.method), refund: !row.groupKey && row.refund === true, candidates: [] };
      order.slots.push(slot);
    }
    if (!slot.candidates.some((/** @type {any} */ candidate) => candidate.transactionId === row.transactionId)) {
      slot.candidates.push(candidateOf(row, claims, proposalId, slotName));
    }
  }
  for (const order of orders.values()) {
    order.batchEligible = claims.proposalEligible(SELF, order.orderId);
    order.status = order.batchEligible ? 'unico' : 'ambiguo';
  }
  return [...orders.values()];
}

/** Vaga de apresentação de cada linha: o grupo é uma só; o pedido individual mantém a vaga real.
 * @param {any} row */
const displaySlot = row => (row.groupKey ? 'group' : row.slot);

/** Liga cada lançamento escolhido a uma vaga de apresentação própria. No grupo, a escolha vale por todas as vagas
 * reais que a proposta cobre; no pedido, vale só pela vaga escolhida.
 * @param {any} transactionIds @param {any[]} rows @param {string} invalid código de erro
 * @returns {Array<{transactionId: string, slot: string, orderId: string}>} */
function validateChoice(transactionIds, rows, invalid) {
  if (!Array.isArray(transactionIds) || !transactionIds.length || transactionIds.length > MAX_APPLY
      || transactionIds.some(id => typeof id !== 'string') || new Set(transactionIds).size !== transactionIds.length) {
    throw new Error(invalid);
  }
  /** @type {Map<string, string>} vaga -> lançamento */
  const owners = new Map();
  /** @param {string} id @param {Set<string>} seen */
  const place = (id, seen) => {
    for (const row of rows) {
      const slot = displaySlot(row);
      if (row.transactionId !== id || seen.has(slot)) continue;
      seen.add(slot);
      const owner = owners.get(slot);
      if (owner === undefined || place(owner, seen)) { owners.set(slot, id); return true; }
    }
    return false;
  };
  for (const id of transactionIds) if (!place(id, new Set())) throw new Error(invalid);
  return expandAssignments(owners, rows);
}

/** @param {Map<string, string>} owners @param {any[]} rows */
function expandAssignments(owners, rows) {
  if (rows.some(row => row.groupKey)) {
    const real = new Map(rows.map(row => [`${row.orderId}:${row.slot}`, row]));
    return [...owners].flatMap(([, transactionId]) => [...real.values()].map(row =>
      ({ transactionId, slot: row.slot, orderId: row.orderId })));
  }
  return [...owners].map(([slot, transactionId]) => {
    const row = rows.find(item => item.slot === slot && item.transactionId === transactionId);
    return { transactionId, slot, orderId: row.orderId };
  });
}

/** Item de gravação com o valor (com sinal) e a conta que a proposta guardou, para o Actual conferir antes de gravar.
 * Linha antiga, sem o valor com sinal guardado, usa o sinal do reembolso.
 * @param {any[]} rows @param {string} id */
function descriptionItem(rows, id) {
  const row = rows.find(item => item.transactionId === id);
  const expectedAmount = row.txSignedCents || (row.refund ? row.txAmountCents : -row.txAmountCents);
  return { id, description: rows[0].description, expectedAmount, accountId: row.accountId };
}

/** Repetir o apply de uma proposta já concluída não escreve de novo nem apaga o histórico.
 * @param {any} proposals @param {string} proposalId @param {any} transactionIds @param {string} notFound */
function repeatedApply(proposals, proposalId, transactionIds, notFound) {
  const applied = proposals.appliedForProposal(proposalId);
  if (!Array.isArray(transactionIds) || !transactionIds.length || !applied.length) throw new Error(notFound);
  const done = new Set(applied.map((/** @type {any} */ row) => row.transactionId));
  if (!transactionIds.every((/** @type {any} */ id) => typeof id === 'string' && done.has(id))) throw new Error(notFound);
  return { applied: [], skipped: transactionIds, dryRun: false };
}

/** Propostas de conciliação: busca compras, casa com lançamentos, guarda e aplica só com confirmação.
 * `others`: stores das outras fontes; um lançamento aplicado em qualquer uma delas nunca vira proposta aqui,
 * e aplicar aqui descarta as sugestões pendentes deles.
 * @param {{source?: string, getService: () => any, proposals: any, actual: any, now?: () => number, others?: any[]}} deps */
function createReconciler({ source = 'mercado-livre', getService, proposals, actual, now = Date.now, others = [] }) {
  const config = SOURCES[source];
  if (!config) throw new Error('RECONCILE_SOURCE_INVALID');
  const code = suffix => `${config.prefix}_${suffix}`;
  let tail = Promise.resolve();
  /** @template T @param {() => Promise<T>} operation @returns {Promise<T>} */
  const queued = operation => {
    const next = tail.then(operation);
    tail = next.then(() => {}, () => {});
    return next;
  };
  /** @param {{orderId: any, transactionIds: any}} input */
  const applyChoice = async ({ orderId, transactionIds }) => {
    const proposalId = String(orderId);
    const rows = proposals.pendingForProposal(proposalId);
    if (!rows.length) return repeatedApply(proposals, proposalId, transactionIds, code('PROPOSAL_NOT_FOUND'));
    const alreadyApplied = proposals.exclusions().applied;
    if (Array.isArray(transactionIds) && transactionIds.some((/** @type {string} */ id) => alreadyApplied.has(id)
        || others.some(other => other.exclusions().applied.has(id)))) {
      throw new Error(code('TRANSACTION_ALREADY_APPLIED'));
    }
    const assignments = validateChoice(transactionIds, rows, code('REQUEST_INVALID'));
    const result = await actual.applyDescriptions(
      transactionIds.map((/** @type {string} */ id) => descriptionItem(rows, id)));
    if (!result.dryRun) {
      const applied = new Set(result.applied);
      proposals.markApplied(proposalId, assignments.filter(item => applied.has(item.transactionId)));
      for (const other of others) other.discardForTransactions(result.applied);
    }
    return result;
  };
  return {
    prefix: config.prefix,
    /** Roda depois das operações em curso e antes das seguintes (o reset apaga o banco aqui, sem corrida).
     * @template T @param {() => Promise<T>} operation */
    exclusive: operation => queued(operation),
    sync: () => queued(() => syncOnce({ getService, proposals, actual, now, config, others })),
    list: () => {
      const { claims, rows } = readClaims([proposals, ...others]);
      return groupProposals(rows[0], claims);
    },
    apply: input => queued(() => applyChoice(input)),
    /** Lote: reavalia o conjunto global e só grava se a proposta ainda for elegível e os ids forem as sugestões atuais. */
    applyBatch: input => queued(async () => {
      const { claims } = readClaims([proposals, ...others]);
      const proposalId = String(input.orderId);
      const pending = proposals.pendingForProposal(proposalId);
      if (!pending.length) throw new Error(code('PROPOSAL_NOT_FOUND'));
      const slots = new Set(pending.map(displaySlot));
      const picks = new Set([...slots].map(slot => claims.pick(SELF, proposalId, slot)));
      const ids = Array.isArray(input.transactionIds) ? input.transactionIds : [];
      if (!claims.proposalEligible(SELF, proposalId) || ids.length !== picks.size
          || ids.some((/** @type {any} */ id) => !picks.has(id))) {
        throw new Error(code('PROPOSAL_CONFLICT'));
      }
      return applyChoice(input);
    }),
    dismiss: ({ orderId }) => queued(async () => {
      const dismissed = proposals.dismiss(String(orderId));
      if (!dismissed) throw new Error(code('PROPOSAL_NOT_FOUND'));
      return { dismissed };
    }),
  };
}

/** @param {{getService: () => any, proposals: any, actual: any, now: () => number, config: any, others: any[]}} deps */
async function syncOnce({ getService, proposals, actual, now, config, others }) {
  const service = getService();
  if (!service || !service.status().connected) return { status: 'skipped' };
  const cursor = proposals.readCursor();
  const today = isoDate(now());
  const recovery = config.futureInstallments === true;
  const ordinary = ordinarySince(cursor, now());
  const closedBefore = recovery ? closedInstallmentsBefore(proposals, today) : [];
  const openBefore = recovery
    ? openInstallmentsBefore(proposals, today, new Set(closedBefore.map(entry => entry.id))) : [];
  const query = purchaseQuery(cursor, ordinary, openBefore);
  const { purchases: returned, ineligibleIds = [], stoppedBy, resumeFrom, ordersCursor } = await service.listPurchases(query);
  const purchases = recovery ? recoveryPurchases(returned, openBefore, ordinary) : returned;
  if (ineligibleIds.length) proposals.discardOrders(ineligibleIds);
  let excluded;
  if (purchases.length) excluded = await saveMatches({ purchases, proposals, actual, now, config, others });
  const updated = updateOpenInstallments({ before: openBefore, closedBefore, purchases, ineligibleIds, excluded, today });
  if (recovery) {
    proposals.writeOpenInstallments(updated.open);
    proposals.writeClosedInstallments(updated.closed);
  }
  proposals.writeCursor(stoppedBy
    ? { resumeFrom, ordersSince: query.ordersSince, ordersCursor, ...(recovery ? { ordinarySince: ordinary } : {}) }
    : { completedAt: now() });
  return { status: 'ok', orders: purchases.length, stoppedBy };
}

/** Corte ordinário da varredura de 60 dias, preservado nas retomadas e após reinício. @param {any} cursor @param {number} now */
function ordinarySince(cursor, now) {
  if (typeof cursor.ordinarySince === 'string' && Number.isFinite(Date.parse(cursor.ordinarySince))) {
    return cursor.ordinarySince;
  }
  const baseline = new Date((cursor.completedAt ?? now) - LOOKBACK_DAYS * DAY_MS).toISOString();
  if (typeof cursor.ordersSince === 'string' && Number.isFinite(Date.parse(cursor.ordersSince))) {
    return Date.parse(cursor.ordersSince) >= Date.parse(baseline) ? cursor.ordersSince : baseline;
  }
  return baseline;
}

/** Compra parcelada? @param {any} purchase */
const hasInstallments = purchase => (purchase.payments ?? []).some((/** @type {any} */ payment) => payment.installments > 1);

/** A janela ampliada serve só para recuperar compras parceladas abertas já conhecidas; compras dentro do corte
 * ordinário continuam entrando normalmente. A data do pagamento é comparada como instante. @param {any[]} purchases
 * @param {any[]} openBefore @param {string} ordinary */
function recoveryPurchases(purchases, openBefore, ordinary) {
  const openIds = new Set(openBefore.map(entry => entry.id));
  const cutoff = Date.parse(ordinary);
  return purchases.filter(purchase => {
    const at = Date.parse(purchase.date);
    if (Number.isFinite(at) && at >= cutoff) return true;
    return openIds.has(String(purchase.id)) && hasInstallments(purchase);
  });
}

/** Mês-limite ainda alcançável: até o fim do próprio mês ou pelos primeiros dias do mês seguinte, para
 * recuperar uma parcela importada com data do mês anterior logo após a virada. @param {string} untilMonth
 * @param {string} today */
function recoverableMonth(untilMonth, today) {
  const current = today.slice(0, 7);
  if (untilMonth >= current) return true;
  return monthOf(`${untilMonth}-01`, 1) === current && Number(today.slice(8, 10)) <= RECOVERY_DAYS;
}

/** Compras encerradas ainda dentro do prazo. @param {any} proposals @param {string} today */
function closedInstallmentsBefore(proposals, today) {
  if (typeof proposals.readClosedInstallments !== 'function') return [];
  return proposals.readClosedInstallments().filter((/** @type {any} */ entry) => recoverableMonth(entry.untilMonth, today))
    .map(openEntry);
}

/** Último mês em que uma parcela pode ter lançamento, limitado ao teto da recuperação. @param {string} date @param {number} installments */
function lastInstallmentMonth(date, installments) {
  if (!Number.isInteger(installments) || installments < 2 || !Number.isFinite(Date.parse(date))) return null;
  return monthOf(date.slice(0, 10), Math.min(installments - 1, MAX_OPEN_MONTHS - 1));
}

/** Compra parcelada que ainda pode receber alguma parcela não concluída. @param {any} purchase @param {Set<string>} completed @param {string} today */
function purchaseOpenUntil(purchase, completed, today) {
  let until = '';
  for (const payment of purchase.payments ?? []) {
    if (!(payment.installments > 1)) continue;
    const last = lastInstallmentMonth(payment.date ?? purchase.date, payment.installments);
    if (!last || !recoverableMonth(last, today)) continue;
    const key = paymentKeyOf(payment);
    const done = Array.from({ length: payment.installments }, (_, number) =>
      completed.has(`${purchase.id}:${key}.${number + 1}`)).every(Boolean);
    if (!done && last > until) until = last;
  }
  return until || null;
}

/** Entrada mínima para reconsultar compras abertas: sem título, ids de pedido ou dados de pagamento. @param {any} entry */
function openEntry(entry) {
  return { id: String(entry.id), date: String(entry.date), untilMonth: String(entry.untilMonth) };
}

/** Junta por id as compras abertas guardadas e as recuperadas das propostas parciais antigas, dentro do prazo.
 * @param {any} proposals @param {string} today @param {Set<string>} closed */
function openInstallmentsBefore(proposals, today, closed) {
  if (typeof proposals.readOpenInstallments !== 'function') return [];
  const entries = new Map();
  for (const entry of proposals.readOpenInstallments()) {
    if (recoverableMonth(entry.untilMonth, today) && !closed.has(entry.id)) entries.set(entry.id, openEntry(entry));
  }
  const rows = typeof proposals.installmentOrders === 'function' ? proposals.installmentOrders() : [];
  if (!rows.length) return capOpen([...entries.values()]);
  const completed = proposals.exclusions().completed;
  const byOrder = new Map();
  for (const row of rows) {
    const list = byOrder.get(row.orderId) ?? [];
    list.push(row);
    byOrder.set(row.orderId, list);
  }
  for (const [orderId, list] of byOrder) {
    if (entries.has(orderId) || closed.has(orderId)) continue;
    let until = '';
    const payments = new Map();
    for (const row of list) {
      const prefix = row.slot.includes('.') ? row.slot.slice(0, row.slot.indexOf('.')) : row.slot;
      const key = `${prefix}|${row.installments}`;
      if (!payments.has(key)) payments.set(key, row);
    }
    for (const row of payments.values()) {
      const last = lastInstallmentMonth(row.orderDate, row.installments);
      if (!last || !recoverableMonth(last, today)) continue;
      const prefix = row.slot.includes('.') ? row.slot.slice(0, row.slot.indexOf('.')) : row.slot;
      const done = Array.from({ length: row.installments }, (_, number) =>
        completed.has(`${orderId}:${prefix}.${number + 1}`)).every(Boolean);
      if (!done && last > until) until = last;
    }
    if (until && Number.isFinite(Date.parse(list[0].orderDate))) {
      entries.set(orderId, { id: orderId, date: list[0].orderDate, untilMonth: until });
    }
  }
  return capOpen([...entries.values()]);
}

/** Teto de entradas abertas: mantém as mais recentes. @param {any[]} entries */
function capOpen(entries) {
  return entries.sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_OPEN_PURCHASES);
}

/** Janela da consulta: a geral de 60 dias, recuada até a compra parcelada aberta mais antiga quando houver. @param {any} cursor @param {string} ordinary @param {any[]} open */
function purchaseQuery(cursor, ordinary, open) {
  const baseOrders = cursor.ordersSince ?? ordinary;
  const baseSince = cursor.resumeFrom ?? baseOrders;
  const dates = open.map(entry => Date.parse(entry.date)).filter(Number.isFinite);
  if (!dates.length) return { since: baseSince, ordersSince: baseOrders, ordersCursor: cursor.ordersCursor };
  const floor = new Date(Math.min(...dates) - BACK_DAYS * DAY_MS).toISOString();
  const earlier = (/** @type {string} */ a, /** @type {string} */ b) => (Date.parse(a) <= Date.parse(b) ? a : b);
  const ordersSince = earlier(baseOrders, floor);
  const widened = Boolean(cursor.ordersSince && Date.parse(ordersSince) < Date.parse(cursor.ordersSince));
  if (widened) return { since: earlier(baseSince, floor), ordersSince, ordersCursor: undefined };
  const since = cursor.resumeFrom ? baseSince : earlier(baseSince, floor);
  return { since, ordersSince, ordersCursor: cursor.ordersCursor };
}

/** Atualiza compras abertas e encerradas: ineligíveis viram encerradas, concluídas saem, devolvidas abertas entram. */
function updateOpenInstallments({ before, closedBefore, purchases, ineligibleIds, excluded, today }) {
  const beforeById = new Map(before.map((/** @type {any} */ entry) => [entry.id, entry]));
  const removed = new Set(ineligibleIds.map(String));
  const returned = new Set(purchases.map((/** @type {any} */ item) => item.id));
  const entries = new Map();
  for (const entry of before) {
    if (!removed.has(entry.id) && !returned.has(entry.id) && recoverableMonth(entry.untilMonth, today)) {
      entries.set(entry.id, entry);
    }
  }
  const closed = new Map(closedBefore.map((/** @type {any} */ entry) => [entry.id, entry]));
  for (const id of removed) {
    const entry = beforeById.get(id);
    if (entry && !closed.has(id)) closed.set(id, entry);
  }
  for (const [id, entry] of closed) if (!recoverableMonth(entry.untilMonth, today)) closed.delete(id);
  const completed = excluded?.completed ?? new Set();
  for (const purchase of purchases) {
    const until = purchaseOpenUntil(purchase, completed, today);
    if (until) entries.set(purchase.id, { id: purchase.id, date: purchase.date, untilMonth: until });
  }
  return { open: capOpen([...entries.values()]), closed: capOpen([...closed.values()]) };
}

/** @param {string} date YYYY-MM-DD @param {number} days */
const shiftDate = (date, days) => isoDate(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) + days * DAY_MS);

/** Débitos até hoje e, quando a fonte usa parcelas futuras, as futuras do banco à parte: só a prova de série as vê;
 * lançamento futuro avulso nunca vira candidato.
 * @param {any} actual @param {string} from @param {string} today @param {boolean} futurePermitted */
async function listDebitsFor(actual, from, today, futurePermitted) {
  const all = await actual.listDebits(from, futurePermitted ? shiftDate(today, FUTURE_DAYS) : today);
  if (!futurePermitted) return { common: all, future: [] };
  const common = all.filter((/** @type {any} */ debit) => debit.date.slice(0, 10) <= today);
  const future = all.filter((/** @type {any} */ debit) => debit.date.slice(0, 10) > today && debit.installment);
  return { common, future };
}

/** @param {{purchases: any[], proposals: any, actual: any, now: () => number, config: any, others: any[]}} input */
async function saveMatches({ purchases, proposals, actual, now, config, others }) {
  const first = purchases.reduce((min, p) => (p.date < min ? p.date : min), purchases[0].date).slice(0, 10);
  const from = config.lookBack ? shiftDate(first, -BACK_DAYS) : first;
  const today = isoDate(now());
  const futurePermitted = config.series === true || config.futureInstallments === true;
  const [{ common: debits, future: futureDebits }, credits] = await Promise.all([
    listDebitsFor(actual, from, today, futurePermitted),
    typeof actual.listCredits === 'function' ? actual.listCredits(first, today) : [],
  ]);
  const transactions = [...debits, ...credits];
  const excluded = proposals.exclusions();
  for (const other of others) for (const id of other.exclusions().applied) excluded.applied.add(id);
  for (const key of legacyCompleted(purchases, proposals.appliedRows())) excluded.completed.add(key);
  const options = { series: config.series === true, lookBack: config.lookBack === true, futureDebits,
    futureInstallments: config.futureInstallments === true };
  const matches = matchPurchases({ purchases, transactions, excluded, preferredText: config.preferredText, options });
  const byId = new Map(purchases.map(purchase => [purchase.id, purchase]));
  const saved = matches.map(match => ({ orderId: match.orderId, rows: rowsFor(byId.get(match.orderId), match, config.fallback) }));
  // Compra sem resultado (todas as vagas concluídas) ainda precisa apagar a proposta pendente antiga.
  const emitted = new Set(saved.map(item => item.orderId));
  for (const purchase of purchases) if (!emitted.has(purchase.id)) saved.push({ orderId: purchase.id, rows: [] });
  proposals.save(saved);
  return excluded;
}

/** A falha de uma fonte só registra o código; nunca interrompe a sincronização.
 * @param {{prefix?: string, sync: () => Promise<any>}} reconciler */
async function syncSafely(reconciler) {
  try { return await reconciler.sync(); }
  catch (error) {
    const code = KNOWN_CODE.test(error?.message ?? '') ? error.message : `${reconciler.prefix ?? 'MELI'}_INTERNAL_ERROR`;
    return { status: 'failed', code };
  }
}

module.exports = { createReconciler, syncSafely, describeMethod, methodFromStored };
