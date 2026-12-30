'use strict';
// @ts-check

// Pendências do Dashboard: UMA lista, composta dos produtores que já existem.
// Este módulo não detecta nada — cada `from*` traduz a saída de um produtor
// (guarda de saldo, integridade de importação, dívida desatualizada, faturas,
// consentimento, visão por conta, compras a conciliar) para a linha de pendência. Resolver continua
// na tela dona do dado, e a pendência some quando o produtor para de apontá-la:
// não há estado de "resolvido" nem dispensa.
//
// Sem texto: o que a tela escreve mora em `web/dashboard-model.js`.

const dates = require('../lib/dates.js');

/** Checagens seguidas com a mesma divergência antes de ela virar pendência — a
 * regra dos dois ticks do alerta da guarda de saldo. */
const BALANCE_STREAK = 2;
/** Dias sem a guarda concluir até o resultado deixar de valer. */
const BALANCE_MAX_AGE_DAYS = 2;
/** Idade do produto não atualizado que vira pendência: falha de uma sincronização só não vira. */
const PRODUCT_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {{id: string, accountId?: string, name?: string|null, amount?: number, count?: number,
 *   date?: string|null, days?: number|null, estimated?: boolean, presumed?: boolean, state?: string, products?: string[],
 *   entries?: Array<{id: string, name: string, amount: number, date: string}>}} PendingItem
 */

/**
 * Roda cada produtor isolado. `null` ou exceção é "não conferido" — nunca lista
 * vazia: fonte que falhou não pode parecer "tudo certo".
 * @param {Record<string, () => PendingItem[]|null>} producers
 * @returns {{items: Array<PendingItem & {source: string}>, unchecked: string[]}}
 */
function collectPendencias(producers) {
  /** @type {Array<PendingItem & {source: string}>} */
  const items = [];
  const unchecked = [];
  for (const [source, read] of Object.entries(producers)) {
    let found = null;
    try { found = read(); } catch { found = null; }
    if (found === null) unchecked.push(source);
    else for (const item of found) items.push({ source, ...item });
  }
  return { items, unchecked };
}

/**
 * Saldo divergente: só a divergência que se repetiu (`BALANCE_STREAK`). Sem
 * arquivo a guarda nunca rodou — não há o que conferir; resultado velho é
 * "não conferido".
 * @param {{checkedAt: string, streak: number, drifts: Array<{id: string, name: string, diff: number}>}|null} doc
 * @param {Date} now
 * @returns {PendingItem[]|null}
 */
function fromBalanceCheck(doc, now) {
  if (!doc) return [];
  const checked = dates.isoDate(new Date(doc.checkedAt));
  if (dates.daysBetween(checked, dates.isoDate(now)) > BALANCE_MAX_AGE_DAYS) return null;
  if (doc.streak < BALANCE_STREAK) return [];
  return doc.drifts.map(drift => ({
    id: `saldo:${drift.id}`, accountId: drift.id, name: drift.name, amount: drift.diff, date: checked,
  }));
}

/**
 * Artefatos de fatura no razão do cartão (`inspectCardArtifacts`), um por conta.
 * @param {Array<{accountId: string, localAmount: number}>} artifacts
 * @param {Map<string, string>} names nome da conta por id
 * @returns {PendingItem[]}
 */
function fromCardArtifacts(artifacts, names) {
  /** @type {Map<string, {count: number, amount: number}>} */
  const byAccount = new Map();
  for (const artifact of artifacts) {
    const entry = byAccount.get(artifact.accountId) || { count: 0, amount: 0 };
    entry.count++;
    entry.amount += artifact.localAmount;
    byAccount.set(artifact.accountId, entry);
  }
  return [...byAccount].map(([accountId, entry]) => ({
    id: `importacao:${accountId}`, accountId, name: names.get(accountId) ?? null, ...entry,
  }));
}

/**
 * Dívida fora da Pluggy sem lançamento há mais de um ciclo (`fetchManualDebtFreshness`).
 * @param {Array<{id: string, rotulo: string, lastEntryDate: string|null, daysSince: number|null, stale: boolean}>} debts
 * @returns {PendingItem[]}
 */
function fromStaleDebts(debts) {
  return debts.filter(debt => debt.stale).map(debt => ({
    id: `divida:${debt.id}`, accountId: debt.id, name: debt.rotulo, date: debt.lastEntryDate, days: debt.daysSince,
  }));
}

/**
 * Fatura fechada a pagar. O rotativo fica de fora: o card Segurança já o mostra
 * na mesma tela ("Crédito exige atenção").
 * @param {Array<{cardId: string, name: string, date: string, amount: number, estimated: boolean, cycle: string}>} cardBills
 * @returns {PendingItem[]}
 */
function fromCardBills(cardBills) {
  return cardBills.filter(bill => bill.cycle === 'closed').map(bill => ({
    id: `fatura:${bill.cardId}:${bill.date}`, accountId: bill.cardId, name: bill.name,
    amount: bill.amount, date: bill.date, estimated: bill.estimated,
  }));
}

/**
 * Conexão da Pluggy que não está saudável (`normalizeConsentStatus`) ou que segue
 * conectada com produto sem atualizar há mais de um dia.
 * @param {Array<Pick<ConsentStatus, 'itemId'|'institutionName'|'state'|'expiresAt'|'authorizationExpiresAt'|'staleProducts'>>} statuses
 * @param {Date} [now]
 * @returns {PendingItem[]}
 */
function fromConsent(statuses, now = new Date()) {
  return statuses.flatMap(/** @returns {PendingItem[]} */ status => {
    const base = { id: `consentimento:${status.itemId}`, name: status.institutionName };
    if (status.state === 'updating') return [];
    if (status.state !== 'connected') {
      const end = status.state.startsWith('authorization-') ? status.authorizationExpiresAt : status.expiresAt;
      return [{ ...base, state: status.state, date: end ? end.slice(0, 10) : null }];
    }
    const late = (status.staleProducts ?? []).flatMap(({ product, lastUpdatedAt }) => (
      lastUpdatedAt && now.getTime() - Date.parse(lastUpdatedAt) > PRODUCT_STALE_MS ? [{ product, at: Date.parse(lastUpdatedAt) }] : []));
    if (!late.length) return [];
    return [{ ...base, state: 'products-stale', products: late.map(entry => entry.product),
      date: dates.isoDate(new Date(Math.min(...late.map(entry => entry.at)))) }];
  });
}

/**
 * Secret da Pluggy a vencer, vencido ou recusado na /auth (ver pluggy/secret.js).
 * @param {{state: string, daysLeft: number, expiresOn: string, presumido: boolean}} status
 * @returns {PendingItem[]}
 */
function fromPluggySecret(status) {
  if (status.state === 'ok') return [];
  return [{ id: 'pluggy-secret', state: status.state, days: status.daysLeft, date: status.expiresOn,
    presumed: status.presumido }];
}

/**
 * Insumo da projeção que não pôde ser conferido: cartão com dívida e sem data
 * de fatura. Sem a leitura por conta, a própria fonte é "não conferida".
 * @param {{undatedCards: Array<{id: string, name: string}>}|null} accountCash
 * @returns {PendingItem[]|null}
 */
function fromProjection(accountCash) {
  if (!accountCash) return null;
  return accountCash.undatedCards.map(card => ({ id: `projecao:${card.id}`, accountId: card.id, name: card.name }));
}

/**
 * Compras de uma integração (Mercado Livre ou Amazon) aguardando conciliação: UMA pendência por fonte, com a
 * contagem de pedidos (a mesma do aviso de Transações). `undefined` é integração não conectada — nada a conciliar;
 * `null` é leitura que falhou numa fonte conectada — "não conferida", nunca zero.
 * @param {'amazon'|'mercado-livre'} source
 * @param {Array<{orderId: string}>|null|undefined} pending propostas pendentes da fonte
 * @returns {PendingItem[]|null}
 */
function fromPurchaseProposals(source, pending) {
  if (pending === undefined) return [];
  if (pending === null) return null;
  const count = new Set(pending.map(row => row.orderId)).size;
  return count ? [{ id: `conciliacao:${source}`, name: source, count }] : [];
}

/** @typedef {{amount: number, isIncome?: number|boolean|null, transfer?: boolean}} CategoryFact */

/** Valores sem categoria visível no orçamento (`isIncome` nulo: ausente ou apagada) e que não são
 * transferência, somados por direção: entrada e saída do mesmo split não se anulam.
 * @param {CategoryFact & {parts?: CategoryFact[]}} event @returns {number[]} */
function _uncategorizedAmounts(event) {
  let inflow = 0;
  let outflow = 0;
  for (const fact of event.parts || [event]) {
    if (fact.transfer || (fact.isIncome ?? null) !== null) continue;
    if (fact.amount > 0) inflow += fact.amount;
    else outflow += fact.amount;
  }
  return [inflow, outflow].filter(amount => amount !== 0);
}

/**
 * Agendamento sem categoria: a entrada abate a despesa e não conta como receita (a regra de
 * `classifyEntry`); a saída conta como despesa sem descontar do orçado. UMA pendência com todos;
 * cada agendamento uma vez, com a próxima ocorrência, e o dividido com o valor das partes sem
 * categoria (duas linhas quando há parte de entrada e de saída). `null` é leitura que falhou.
 * @param {Array<CategoryFact & {id: string, name: string, date: string, parts?: CategoryFact[]}>|null} events
 *   ocorrências dos próximos 12 meses (`fetchScheduleOccurrences`)
 * @returns {PendingItem[]|null}
 */
function fromUncategorizedSchedules(events) {
  if (!events) return null;
  const found = new Map();
  for (const event of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const amount of _uncategorizedAmounts(event)) {
      const key = `${event.id}:${Math.sign(amount)}`;
      if (found.has(key)) continue;
      found.set(key, { id: event.id, name: event.name || event.id.slice(0, 8), amount, date: event.date });
    }
  }
  const entries = [...found.values()];
  if (!entries.length) return [];
  return [{ id: 'agendamento-sem-categoria', count: new Set(entries.map(entry => entry.id)).size, entries }];
}

/** @param {import('./debito-sem-captura.js').Debit[]|null} debits @returns {PendingItem[]|null} */
function fromUncapturedDebit(debits) {
  if (debits === null) return null;
  return debits.map(row => ({
    id: `debito:${row.id}`, accountId: row.accountId, name: row.accountName, date: row.date, amount: row.amount,
  }));
}

module.exports = {
  fromUncapturedDebit,
  fromUncategorizedSchedules, fromPurchaseProposals, collectPendencias, fromBalanceCheck, fromCardArtifacts, fromStaleDebts, fromCardBills, fromConsent, fromPluggySecret,
  fromProjection, BALANCE_STREAK, BALANCE_MAX_AGE_DAYS,
};
