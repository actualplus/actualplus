'use strict';
// @ts-check
const fs = require('node:fs');
const { withDb } = require('./db.js');
const { billForecastMonthOf, parsePayload, purchaseInstallmentOf } = require('../pluggy/payload.js');
const { installmentsStore } = require('./installments-store.js');
const { billsStore } = require('./bills-store.js');
const { listPluggyAccounts } = require('./balance-check.js');
const dates = require('../lib/dates.js');
const { isUSDAccount, todayStr } = require('../lib/utils.js');
const { t, billMonthOf } = require('../lib/installments-text.js');

function installmentError(key, code = 'INSTALLMENT_LINK') {
  return Object.assign(new Error(t(key)), { code });
}

/** Sem leitura direta da Pluggy nem faturas: só o payload importado.
 * @type {InstallmentContext} */
const NO_CONTEXT = Object.freeze({
  details: () => null,
  dueDate: () => null,
  billMonth: () => null,
  idsForMonth: () => [],
});

/** Mês da fatura revisado pelo banco para uma transação do contexto: vencimento
 * da fatura publicada (`billId` → `bills.json`), senão a previsão atualizada.
 * Sem nenhum dos dois, `null` — o chamador cai no payload congelado e na data.
 * @param {Record<string, InstallmentDetails>} transactions
 * @param {(accountId: string, billId: string|null) => string|null} dueDate
 * @param {string} accountId @param {string} transactionId @returns {string|null} */
function contextBillMonth(transactions, dueDate, accountId, transactionId) {
  const details = transactions[transactionId];
  if (!details) return null;
  const due = details.billId ? dueDate(accountId, details.billId) : null;
  return due?.slice(0, 7) || details.billForecastDate || null;
}

/** Leitura direta da Pluggy (`installments`) e vencimentos (`bills`).
 * Cache ilegível vira contexto vazio, nunca erro.
 * @returns {InstallmentContext} */
function loadInstallmentContext() {
  const accounts = installmentsStore.read().accounts;
  const bills = billsStore.read().accounts;
  const dueDate = (accountId, billId) =>
    bills[accountId]?.bills.find(bill => bill.id === billId)?.dueDate || null;
  const billMonth = (accountId, transactionId) =>
    contextBillMonth(accounts[accountId]?.transactions || {}, dueDate, accountId, transactionId);
  return {
    details: (accountId, transactionId) => accounts[accountId]?.transactions[transactionId] || null,
    dueDate,
    billMonth,
    idsForMonth: (accountId, month) => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return [];
      return Object.keys(accounts[accountId]?.transactions || {})
        .filter(id => billMonth(accountId, id) === month);
    },
  };
}

/** Id da transação na Pluggy, preservado pelo importador do Actual.
 * @param {Record<string, any>|null} raw @returns {string|null} */
function pluggyTransactionId(raw) {
  const id = raw?.id ?? raw?.transactionId;
  return typeof id === 'string' && id ? id : null;
}

/** @param {any} row @param {InstallmentContext} context
 * @returns {{billId: string|null, dateReliable: boolean, installment: PurchaseInstallment}|null} */
function installmentOfRow(row, context) {
  const raw = parsePayload(row.raw_synced_data);
  const id = pluggyTransactionId(raw);
  const imported = purchaseInstallmentOf(raw, id ? context.details(row.accountId, id) : null);
  if (!imported) return null;
  const { billId, purchaseDateReliable: dateReliable, ...installment } = imported;
  return { billId, dateReliable, installment: { ...installment, billDueDate: billId ? context.dueDate(row.accountId, billId) : null } };
}

/** Descrição do banco, quando o Actual não tem nota nem favorecido.
 * @param {any} row @returns {string} */
function descriptionOf(row) {
  const raw = parsePayload(row.raw_synced_data);
  const text = raw?.description || raw?.descriptionRaw;
  return typeof text === 'string' && text.trim() ? text.trim() : '';
}

/** CNPJ do estabelecimento, só dígitos. @param {any} row @returns {string|null} */
function merchantOf(row) {
  const raw = parsePayload(row.raw_synced_data);
  const digits = String(raw?.['merchant.cnpj'] ?? raw?.merchant?.cnpj ?? '').replace(/\D/g, '');
  return digits || null;
}

/** @param {Array<{installment: PurchaseInstallment}>} group */
function isAmbiguous(group) {
  const numbers = new Set(group.map(item => item.installment.number));
  const totals = new Set(group.map(item => item.installment.totalAmount).filter(value => value !== null));
  return group.length !== numbers.size || totals.size > 1;
}

/** Compras iguais no mesmo dia (mesma loja, mesma quantidade) só se separam
 * quando CNPJ, total informado e valor da parcela deixam CADA série
 * inequívoca. Parcelas de uma compra diferem no máximo pelo arredondamento
 * (menos de um centavo por parcela); qualquer sobra mantém tudo ambíguo.
 * @template {{row: any, installment: PurchaseInstallment}} T @param {T[]} group @returns {T[][]} */
function splitAmbiguous(group) {
  const parts = new Map();
  let cluster = 0;
  let previous = null;
  for (const entry of [...group].sort((a, b) => a.row.amount - b.row.amount)) {
    if (previous !== null && entry.row.amount - previous > (entry.installment.total || 1)) cluster++;
    previous = entry.row.amount;
    const key = JSON.stringify([merchantOf(entry.row), entry.installment.totalAmount, cluster]);
    if (!parts.has(key)) parts.set(key, []);
    parts.get(key).push(entry);
  }
  const split = [...parts.values()];
  return split.length > 1 && split.every(part => !isAmbiguous(part)) ? split : [group];
}

/** A identidade usa exclusivamente a importação original, nunca notas/categoria.
 * A Pluggy não garante um ID de compra: só séries completas e inequívocas editam.
 * @param {any} row @param {PurchaseInstallment} installment */
function purchaseKey(row, installment) {
  const raw = parsePayload(row.raw_synced_data);
  const original = raw?.descriptionRaw || raw?.description;
  if (!installment.purchaseDate || !installment.number || !installment.total || typeof original !== 'string' || !original.trim()) return null;
  const suffix = new RegExp('\\s+(?:PARC(?:ELA)?\\.?\\s*)?0*' + installment.number
    + '\\s*(?:/|DE)\\s*0*' + installment.total + '$', 'i');
  const description = original.trim().replace(suffix, '').trim();
  return JSON.stringify([row.accountId, installment.purchaseDate, installment.total, description,
    raw?.['creditCardMetadata.cardNumber'] ?? raw?.creditCardMetadata?.cardNumber ?? null]);
}

/** @param {any[]} rows @param {InstallmentContext} [context] */
function buildInstallmentIndex(rows, context = NO_CONTEXT) {
  const entries = rows.map(row => ({ row, installment: installmentOfRow(row, context)?.installment }))
    .filter(entry => entry.installment);
  const groups = new Map();
  for (const entry of entries) {
    const key = purchaseKey(entry.row, entry.installment);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const seriesOf = new Map();
  for (const group of groups.values()) {
    for (const part of isAmbiguous(group) ? splitAmbiguous(group) : [group]) {
      for (const entry of part) seriesOf.set(entry, part);
    }
  }
  const index = new Map();
  for (const entry of entries) {
    const { installment } = entry;
    const group = seriesOf.get(entry) || [];
    const ambiguous = isAmbiguous(group);
    const complete = !ambiguous && group.length === installment.total;
    const linkState = !seriesOf.has(entry) ? 'unavailable' : ambiguous ? 'ambiguous' : complete ? 'complete' : 'incomplete';
    const transactions = ambiguous ? [] : group.map(item => ({
      id: item.row.id, number: item.installment.number,
      date: item.row.date, amount: item.row.amount,
    })).sort((a, b) => a.number - b.number);
    index.set(entry.row.id, { ...installment, linkState, linkedCount: ambiguous ? 0 : group.length, transactions });
  }
  return index;
}

/** Leitura única, sem corte de mês nem limite de últimas transações.
 * @param {any} db @returns {any[]} */
function readInstallmentRows(db) {
  // Orçamentos/fixtures antigos sem payload continuam legíveis.
  const columns = new Set(db.prepare('PRAGMA table_info(transactions)').all().map(column => column.name));
  if (!columns.has('raw_synced_data')) return [];
  // Nome como a Projeção e Transações mostram: nota, senão o favorecido.
  const payees = columns.has('description')
    && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payees'").get();
  const mapping = payees
    && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payee_mapping'").get();
  const notes = columns.has('notes') ? "NULLIF(t.notes, '')" : 'NULL';
  return db.prepare(`SELECT t.id, t.acct AS accountId, t.date, t.amount, t.raw_synced_data,
    t.isParent, t.isChild, t.transferred_id, a.name AS accountName, a.offbudget,
    a.tombstone AS accountDeleted, a.closed,
    COALESCE(${notes}, ${payees ? "NULLIF(p.name, '')" : 'NULL'}) AS name
    FROM transactions t JOIN accounts a ON a.id = t.acct
    ${mapping ? 'LEFT JOIN payee_mapping pm ON pm.id = t.description' : ''}
    ${payees ? `LEFT JOIN payees p ON p.id = ${mapping ? 'pm.targetId' : 't.description'} AND p.tombstone = 0` : ''}
    WHERE t.tombstone = 0 AND t.raw_synced_data IS NOT NULL`).all()
    .map(row => ({ ...row, date: dates.isoDate(dates.parseAbDate(row.date)) }));
}

/** @template {{id: string|null, editable?: boolean}} T
 * @param {any} db @param {T[]} transactions
 * @param {string|null} [stamp] marca de `installmentStamp`, tirada pelo chamador ANTES da leitura que alimenta o índice; sem ela, não usa o cache
 * @returns {(T & {installment?: LinkedPurchaseInstallment})[]} */
function withInstallments(db, transactions, stamp = null) {
  const index = _installmentIndex(db, stamp, stamp === null ? null : installmentStamp(db));
  return transactions.map(transaction => index.has(transaction.id)
    ? withInstallment(transaction, index.get(transaction.id)) : transaction);
}

/** @template {{editable?: boolean}} T
 * @param {T} transaction @param {LinkedPurchaseInstallment} installment */
function withInstallment(transaction, installment) {
  return { ...transaction, installment,
    ...(transaction.editable !== undefined ? { editable: transaction.editable && installment.linkState === 'complete' } : {}) };
}

/** Marca do estado em disco de que o índice depende: o banco do orçamento (e o WAL, onde o
 * sync comita antes do checkpoint) e os caches de parcelas e faturas. `null` quando o banco
 * não é um arquivo (em memória): sem cache. Deve ser tirada ANTES de abrir a leitura que
 * alimenta o índice — escrita no meio só deixa a marca velha, e o próximo cálculo reconstrói.
 * @param {any} db @returns {string|null} */
function installmentStamp(db) {
  const file = db?.name;
  if (typeof file !== 'string' || !file || file === ':memory:') return null;
  const statOf = path => {
    try { const st = fs.statSync(path); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return 'none'; }
  };
  return [statOf(file), statOf(`${file}-wal`), installmentsStore.stamp(), billsStore.stamp()].join('|');
}

/** Último índice construído, com a marca do estado de que veio. Um só: a página mostra um mês
 * por vez e o histórico inteiro é lido de qualquer jeito.
 * @type {{stamp: string, index: Map<string, any>}|null} */
let _indexCache = null;

/** O cache só vale quando a marca de antes da leitura e a de depois de o snapshot existir
 * coincidem com a guardada: igual nas duas, nada comitou na janela e o snapshot é o estado
 * que a marca descreve. Marca diferente (sync na janela) reconstrói dentro da transação e,
 * sem garantia de que a marca descreve o que foi lido, não guarda o resultado.
 * @param {any} db @param {string|null} stamp tirada antes da transação
 * @param {string|null} snapshotStamp tirada com o snapshot já estabelecido */
function _installmentIndex(db, stamp = null, snapshotStamp = null) {
  const stable = stamp !== null && stamp === snapshotStamp;
  if (stable && _indexCache?.stamp === stamp) return _indexCache.index;
  const index = buildInstallmentIndex(readInstallmentRows(db), loadInstallmentContext());
  _indexCache = stable ? { stamp, index } : null;
  return index;
}

/** O contexto viaja com o grupo: a revalidação no SDK compara a MESMA identidade.
 * @param {any[]} rows @param {string} id @param {InstallmentContext} [context] */
function resolveInstallmentEdit(rows, id, context = NO_CONTEXT) {
  const installment = buildInstallmentIndex(rows, context).get(id);
  if (!installment) return null;
  if (installment.linkState !== 'complete') {
    throw installmentError('ambiguous');
  }
  const selected = new Set(installment.transactions.map(item => item.id));
  const members = rows.filter(row => selected.has(row.id));
  if (members.some(row => row.isParent || row.isChild || row.transferred_id
      || row.offbudget || row.closed || row.accountDeleted || row.amount >= 0)) {
    throw installmentError('locked');
  }
  return { installment, members, context };
}

/** Agrupa pelo mês da fatura: vencimento da fatura fechada, depois o mês
 * previsto pelo banco e, sem nenhum dos dois, o mês do razão (compra + meses).
 * Futura é a parcela ainda não cobrada: data do razão depois de hoje OU fatura
 * informada pelo banco para um mês seguinte ao atual — a compra parcelada de
 * ontem cai na fatura do mês que vem, embora a data do razão já tenha passado.
 * `from`/`to` delimitam as datas do razão que compõem o mês.
 * @param {any[]} rows @param {string} [today] @param {string[]|null} [accountIds]
 * @param {InstallmentContext} [context]
 * @param {(row: any, installment: PurchaseInstallment, billId: string|null,
 *   dateReliable: boolean) => boolean} [isFuture] corte por ciclo, quando informado */
function summarizeFutureInstallments(rows, today = todayStr(), accountIds = null, context = NO_CONTEXT, isFuture) {
  const months = new Map();
  for (const row of rows) {
    if (row.amount >= 0 || row.isParent || row.isChild || row.transferred_id
      || row.offbudget || row.closed || row.accountDeleted || isUSDAccount(row.accountName)
      || (accountIds && !accountIds.includes(row.accountId))) continue;
    const entryOfRow = installmentOfRow(row, context);
    if (!entryOfRow) continue;
    const { installment, billId, dateReliable } = entryOfRow;
    const reportedBill = installment.billDueDate?.slice(0, 7) || installment.billMonth;
    const future = isFuture ? isFuture(row, installment, billId, dateReliable)
      : row.date > today || (reportedBill && reportedBill > today.slice(0, 7));
    if (!future) continue;
    const month = billMonthOf(installment, row.date);
    if (!months.has(month)) months.set(month, { month, amount: 0, count: 0, from: row.date, to: row.date, items: [] });
    const entry = months.get(month);
    entry.amount -= row.amount;
    entry.count++;
    if (row.date < entry.from) entry.from = row.date;
    if (row.date > entry.to) entry.to = row.date;
    entry.items.push({ id: row.id, date: row.date, name: row.name || descriptionOf(row),
      number: installment.number, total: installment.total, amount: -row.amount });
  }
  const items = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
  for (const item of items) item.items.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
  return { amount: items.reduce((sum, item) => sum + item.amount, 0),
    count: items.reduce((sum, item) => sum + item.count, 0), months: items };
}

/** @param {string[]|null} [accountIds] */
function fetchFutureInstallments(accountIds = null) {
  return withDb(db => summarizeFutureInstallments(readInstallmentRows(db), todayStr(), accountIds, loadInstallmentContext()));
}

/** @param {string} id */
function fetchInstallmentEdit(id) {
  return withDb(db => resolveInstallmentEdit(readInstallmentRows(db), id, loadInstallmentContext()));
}

/** Parcelas importadas pela Pluggy e compras à vista de fatura recente (o banco pode movê-las
 * de fatura depois da importação), por conta, para a leitura direta por ids.
 * Só contas abertas e ligadas; da parcela, a leitura não
 * depende do cache que alimenta; da compra à vista, o mês atual guardado a mantém na lista
 * quando a previsão importada envelhece (o lote substitui o cache inteiro da conta).
 * @param {any} [db] handle já aberto @param {InstallmentContext} [context]
 * @returns {Array<{accountId: string, name: string, pluggyAccountId: string, ids: string[]}>} */
function fetchInstallmentSources(db, context = loadInstallmentContext()) {
  return db ? installmentSources(db, context) : withDb(handle => installmentSources(handle, context));
}

/** @param {any} db @param {InstallmentContext} context */
function installmentSources(db, context) {
  const linked = new Map(listPluggyAccounts(db).map(account => [account.id, account]));
  const ids = new Map();
  const [year, month] = todayStr().split('-').map(Number);
  const recentMonth = dates.isoDate(new Date(year, month - 2, 1)).slice(0, 7);
  for (const row of readInstallmentRows(db)) {
    const raw = parsePayload(row.raw_synced_data);
    const id = pluggyTransactionId(raw);
    if (!id || !linked.has(row.accountId)) continue;
    if (!purchaseInstallmentOf(raw)
      && ![billForecastMonthOf(raw), context.billMonth(row.accountId, id)].some(m => (m ?? '') >= recentMonth)) continue;
    if (!ids.has(row.accountId)) ids.set(row.accountId, new Set());
    ids.get(row.accountId).add(id);
  }
  return [...ids].map(([accountId, set]) => ({ accountId, name: linked.get(accountId).name,
    pluggyAccountId: linked.get(accountId).pluggyId, ids: [...set].sort() }));
}

/** Resolve revisão manual inteira antes de escrever; escolhas conflitantes
 * para a mesma compra não podem deixar a última seleção vencer silenciosamente. */
function planCategoryEdits(rows, items, context = NO_CONTEXT) {
  const plan = new Map();
  for (const item of items) {
    if (!item || typeof item.id !== 'string') continue;
    try {
      const group = resolveInstallmentEdit(rows, item.id, context);
      if (group && items.some(other => other && other.categoryId !== item.categoryId
        && group.members.some(member => member.id === other.id))) throw installmentError('conflictingCategories');
      plan.set(item.id, { group });
    } catch (error) { plan.set(item.id, { error }); }
  }
  return plan;
}

function fetchCategoryEditPlan(items) {
  return withDb(db => planCategoryEdits(readInstallmentRows(db), items, loadInstallmentContext()));
}

module.exports = { purchaseKey, buildInstallmentIndex, readInstallmentRows, withInstallments,
  installmentStamp, resolveInstallmentEdit, summarizeFutureInstallments, fetchFutureInstallments, fetchInstallmentEdit,
  installmentError, planCategoryEdits, fetchCategoryEditPlan, loadInstallmentContext, fetchInstallmentSources };
