'use strict';
// @ts-check
// Fonte única de RECEITA e DESPESA realizadas (PLAN.md de 2026-09-15, "um
// assunto, um número"). Toda tela e e-mail que imprime receita ou despesa do
// período lê daqui: Plano, Relatórios, "Para onde foi o dinheiro", Calendário e
// Fluxo, e-mails diário, semanal e Executivo.
//
// Uma auditoria achou várias consultas independentes para "despesa", cada uma
// com o seu perímetro: umas líquidas de reembolso, outras brutas; umas com conta
// USD, outras sem; categoria oculta, sem categoria e mesclada tratadas de jeitos
// diferentes. A mesma despesa do mês chegava a sair com dois valores.
//
// A regra é por LANÇAMENTO, e por isso soma igual por dia, por categoria e por
// mês:
//   • perímetro: conta on-budget em BRL, `isParent = 0`, sem transferência
//     vinculada — salvo a categorizada como despesa para uma dívida fora do
//     orçamento (`_budgetTxnSql`) —, fora do grupo de transferência, categoria mesclada
//     resolvida por `category_mapping`;
//   • categoria de RECEITA → receita, com sinal: o estorno (débito) abate;
//   • todo o resto → despesa, com sinal: o reembolso (crédito em categoria de
//     despesa) abate. Categoria oculta, sem categoria e categoria apagada entram.
//
// Nada aqui é clamp por categoria: um reembolso que supera o gasto do mês deixa
// a categoria negativa (🩺 Plano de Saúde Exemplo, jan e set/2026), e o total continua
// sendo a soma.

const dates = require('../lib/dates.js');
const { isTransferGroup, isUSDAccount } = require('../lib/utils.js');
const { _budgetTxnSql, _debtExpenseSql, _brlAccountSql, _transferExclusionSql } = require('./db.js');
const { classifyEntry, isDebtExpense } = require('./classificacao.js');
const { buildAccountFlow, aporteContributions } = require('./plano.js');

const UNCATEGORIZED = 'Sem categoria';
const UNCATEGORIZED_TRANSFER = 'Transferência sem categoria';

/** Filtro de conta do fluxo, inclusive para lançamentos fora da despesa por categoria.
 * @param {string} alias @param {{openAccountsOnly?: boolean}} [opts] */
function flowAccountSql(alias, { openAccountsOnly = false } = {}) {
  return `${alias}.tombstone = 0 AND ${alias}.offbudget = 0 AND ${_brlAccountSql(alias)}
    ${openAccountsOnly ? `AND ${alias}.closed = 0` : ''}`;
}

/**
 * JOINs e WHERE do perímetro, para consultas por lançamento que precisam do
 * mesmo universo (lista de maiores despesas dos e-mails). Aliases: t, a, cm, c, g.
 * `openAccountsOnly` acrescenta a restrição de conta aberta — quem compara com
 * uma leitura que já exclui conta fechada (Projeção) usa o mesmo recorte sem
 * mudar o perímetro canônico dos demais consumidores.
 * @param {import('better-sqlite3').Database} db
 * @param {{openAccountsOnly?: boolean}} [opts]
 * @returns {{joins: string, where: string}}
 */
function flowPerimeterSql(db, { openAccountsOnly = false } = {}) {
  return {
    joins: `
      JOIN accounts a ON a.id = t.acct
      LEFT JOIN category_mapping cm ON cm.id = t.category
      LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, t.category) AND c.tombstone = 0
      LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0`,
    where: `${_budgetTxnSql(db)}
      AND ${flowAccountSql('a', { openAccountsOnly })}
      AND (g.id IS NULL OR ${_transferExclusionSql('g')})`,
  };
}

/**
 * @typedef {object} FlowRow
 * @property {number} date          YYYYMMDD
 * @property {string} accountId
 * @property {string} account
 * @property {string|null} categoryId  id resolvido; null sem categoria
 * @property {string} category
 * @property {string|null} groupId
 * @property {string} group
 * @property {boolean} hidden
 * @property {boolean} uncategorized
 * @property {boolean} startingBalance  lançamento de abertura de conta
 * @property {number|null} isIncome      grupo da categoria é de receita
 * @property {'abertura'|'aporte'|'transferencia'|'receita'|'despesa'} classe
 * @property {'receita'|'despesa'} kind  compatibilidade: abertura segue o grupo
 * @property {number} credit        Σ créditos, centavos ≥ 0
 * @property {number} debit         Σ débitos, centavos ≥ 0
 * @property {number} debitCount
 */

/**
 * Bancos antigos e fixtures parciais podem não ter `starting_balance_flag`;
 * sem a coluna, nenhum lançamento é abertura.
 * @param {import('better-sqlite3').Database} db
 * @returns {boolean}
 */
function _hasStartingBalanceColumn(db) {
  return db.prepare('PRAGMA table_info(transactions)').all()
    .some((/** @type {any} */ row) => row.name === 'starting_balance_flag');
}

/**
 * Despesa de caixa dos lançamentos selecionados, incluindo os filhos de splits.
 * O vínculo por ID evita confundir dois pagamentos da mesma categoria e data.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number, aporteCatIds: Set<string>}} window
 * @param {Set<string>} ids
 */
function sumCashExpensesForTransactions(db, { from, to, aporteCatIds }, ids) {
  if (!ids.size) return 0;
  const { joins, where } = flowPerimeterSql(db);
  const startingExpr = _hasStartingBalanceColumn(db) ? 't.starting_balance_flag' : '0';
  const rows = db.prepare(`
    WITH selected AS (SELECT value AS id FROM json_each(?))
    SELECT -t.amount AS expense, ${startingExpr} AS startingBalance,
      CASE WHEN g.id IS NULL THEN NULL ELSE c.id END AS categoryId, g.is_income AS isIncome
    FROM transactions t
    ${joins}
    WHERE ${where}
      AND t.date >= ? AND t.date < ?
      AND (t.id IN selected OR t.parent_id IN selected)
  `).all(JSON.stringify([...ids]), from, to);
  return rows.reduce((total, row) => classifyEntry({ ...row, aporteCatIds }) === 'despesa'
    ? total + row.expense : total, 0);
}

/**
 * Linhas por (dia, conta, categoria, abertura) do perímetro, já classificadas.
 * A abertura é uma dimensão própria: no mesmo dia/conta/categoria, o saldo
 * inicial não se mistura com o fluxo (senão excluir a abertura excluiria o
 * lançamento comum junto).
 * `aporteCatIds` só classifica (`classe`); nenhum total daqui muda por causa
 * dele — quem consome o realizado operacional filtra pela classe.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number, openAccountsOnly?: boolean,
 *   aporteCatIds?: Set<string>}} window  YYYYMMDD; `to` EXCLUSIVO
 * @returns {FlowRow[]}
 */
function fetchFlowRows(db, { from, to, openAccountsOnly = false, aporteCatIds = new Set() }) {
  const { joins, where } = flowPerimeterSql(db, { openAccountsOnly });
  const startingExpr = _hasStartingBalanceColumn(db) ? 't.starting_balance_flag' : '0';
  return db.prepare(`
    SELECT t.date AS date, a.id AS accountId, a.name AS account,
      c.id AS categoryId, c.name AS category, c.hidden AS categoryHidden,
      g.id AS groupId, g.name AS grp, g.hidden AS groupHidden, g.is_income AS isIncome,
      ${startingExpr} AS startingBalance,
      SUM(CASE WHEN t.amount > 0 THEN t.amount ELSE 0 END) AS credit,
      SUM(CASE WHEN t.amount < 0 THEN -t.amount ELSE 0 END) AS debit,
      SUM(CASE WHEN t.amount < 0 THEN 1 ELSE 0 END) AS debitCount
    FROM transactions t
    ${joins}
    WHERE ${where}
      AND t.date >= ? AND t.date < ?
    GROUP BY t.date, a.id, c.id, startingBalance
  `).all(from, to).map((/** @type {any} */ row) => {
    const uncategorized = row.groupId == null;
    const categoryId = uncategorized ? null : row.categoryId;
    const startingBalance = Boolean(row.startingBalance);
    return {
      date: row.date,
      accountId: row.accountId,
      account: row.account,
      categoryId,
      category: uncategorized ? UNCATEGORIZED : row.category,
      groupId: uncategorized ? null : row.groupId,
      group: uncategorized ? UNCATEGORIZED : row.grp,
      hidden: Boolean(row.categoryHidden || row.groupHidden),
      uncategorized,
      startingBalance,
      isIncome: row.isIncome,
      classe: classifyEntry({ startingBalance, categoryId, isIncome: row.isIncome, aporteCatIds }),
      kind: classifyEntry({ isIncome: row.isIncome }) === 'receita' ? 'receita' : 'despesa',
      credit: row.credit,
      debit: row.debit,
      debitCount: row.debitCount,
    };
  });
}

/**
 * Saldo inicial de conta por categoria na janela, com sinal: o lançamento que o
 * Actual marca com `starting_balance_flag` ao criar a conta. Ele cai numa
 * categoria de receita — a chamada "starting balances" ou, sem ela, a primeira
 * que o Actual achar — e por isso `fetchFlowRows` o soma como receita. Quem
 * separa a receita por natureza desconta daqui, sem depender do nome da categoria.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number, openAccountsOnly?: boolean}} window  YYYYMMDD; `to` EXCLUSIVO
 * @returns {Map<string, number>} nome vivo da categoria → centavos
 */
function fetchStartingBalanceByCategory(db, { from, to, openAccountsOnly = false }) {
  const { joins, where } = flowPerimeterSql(db, { openAccountsOnly });
  const rows = db.prepare(`
    SELECT c.name AS category, SUM(t.amount) AS amount
    FROM transactions t
    ${joins}
    WHERE ${where}
      AND t.starting_balance_flag = 1 AND c.id IS NOT NULL
      AND t.date >= ? AND t.date < ?
    GROUP BY c.id
  `).all(from, to);
  return new Map(rows.map((/** @type {any} */ row) => [row.category, row.amount]));
}

/**
 * @typedef {object} FlowTotals
 * @property {number} receita      líquida de estorno
 * @property {number} estorno      débitos em categoria de receita, ≥ 0
 * @property {number} despesa      líquida de reembolso
 * @property {number} reembolso    créditos em categoria de despesa, ≥ 0
 * @property {number} despesaBruta débitos em categoria de despesa, ≥ 0
 * @property {number} despesaCount lançamentos de débito em despesa
 */

/**
 * @param {FlowRow[]} rows
 * @returns {FlowTotals}
 */
function summarizeFlows(rows) {
  const totals = { receita: 0, estorno: 0, despesa: 0, reembolso: 0, despesaBruta: 0, despesaCount: 0 };
  for (const row of rows) {
    if (row.kind === 'receita') {
      totals.receita += row.credit - row.debit;
      totals.estorno += row.debit;
    } else {
      totals.despesa += row.debit - row.credit;
      totals.reembolso += row.credit;
      totals.despesaBruta += row.debit;
      totals.despesaCount += row.debitCount;
    }
  }
  return totals;
}

/**
 * Soma líquida por chave, só de um `kind`. Despesa sai positiva (débito −
 * crédito); receita, crédito − débito.
 * @template {string} K
 * @param {FlowRow[]} rows
 * @param {'receita'|'despesa'} kind
 * @param {(row: FlowRow) => K} keyOf
 * @returns {Map<K, {net: number, rows: FlowRow[]}>}
 */
function groupNet(rows, kind, keyOf) {
  /** @type {Map<K, {net: number, rows: FlowRow[]}>} */
  const out = new Map();
  for (const row of rows) {
    if (row.kind !== kind) continue;
    const key = keyOf(row);
    const entry = out.get(key) || { net: 0, rows: [] };
    entry.net += kind === 'despesa' ? row.debit - row.credit : row.credit - row.debit;
    entry.rows.push(row);
    out.set(key, entry);
  }
  return out;
}

/**
 * Janela do realizado de um mês: no mês corrente termina HOJE (inclusive).
 * @param {string} month  'YYYY-MM'
 * @param {Date} now
 * @returns {{from: number, to: number, partial: boolean}}
 */
function monthWindow(month, now) {
  const [year, monthNumber] = month.split('-').map(Number);
  const from = dates.abDateInt(new Date(year, monthNumber - 1, 1));
  const monthEnd = dates.abDateInt(new Date(year, monthNumber, 1));
  const partial = dates.monthKey(now) === month;
  const tomorrow = dates.abDateInt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  return { from, to: partial ? tomorrow : monthEnd, partial };
}

// ─── TRANSFERÊNCIAS, ENTRADAS/SAÍDAS E APORTES (Fase 3) ──────────────────────
//
// Transferência é o que move o saldo das contas do orçamento (on-budget, abertas,
// BRL) sem ser receita nem despesa (DV4): transferência vinculada a conta FORA
// desse perímetro (off-budget, fechada, USD) e lançamento no grupo Xfers sem
// vínculo (o PIX de empréstimo do Pessoa C, set/2026). Transferência entre duas
// contas do perímetro é `interna`: soma zero e não entra em nenhum total.

/**
 * Tipo de fluxo de UM lançamento já lido — a mesma regra de `fetchFlowRows` e de
 * `fetchTransferRows`, para quem lista lançamento a lançamento (Transações).
 * @param {{offBudget: boolean, accountClosed?: boolean, accountName: string,
 *   counterparty: null | {id?: string|null, offBudget: boolean, closed: boolean, name: string},
 *   groupName: string|null, isIncome: number|null}} txn
 * @returns {'receita'|'despesa'|'transferencia'|'interna'|'fora'}
 */
function classifyTransaction(txn) {
  if (txn.offBudget || isUSDAccount(txn.accountName)) return 'fora';
  // Conta encerrada só sai das transferências (perímetro de `fetchTransferRows`);
  // receita e despesa, inclusive o pagamento de dívida, seguem `flowPerimeterSql`,
  // que não filtra `closed`.
  const closed = Boolean(txn.accountClosed);
  if (txn.counterparty) {
    const peer = txn.counterparty;
    if (isDebtExpense({ counterparty: peer, group: txn.groupName, isIncome: txn.isIncome })) {
      return 'despesa';
    }
    if (closed) return 'fora';
    return !peer.offBudget && !peer.closed && !isUSDAccount(peer.name) ? 'interna' : 'transferencia';
  }
  if (txn.groupName && isTransferGroup(txn.groupName)) return closed ? 'fora' : 'transferencia';
  return classifyEntry({ isIncome: txn.isIncome }) === 'receita' ? 'receita' : 'despesa';
}

/**
 * SQL da conta CONTRAPARTE de uma transferência dentro do perímetro aberto de
 * caixa: viva, on-budget, aberta e BRL. É o que separa transferência interna de
 * transferência externa (empréstimo, aporte). Espera o alias da conta par
 * (`pa` por padrão) já no escopo da consulta.
 * @param {string} [alias]
 * @returns {string}
 */
function _peerInsideSql(alias = 'pa') {
  return `(${alias}.id IS NOT NULL AND ${alias}.tombstone = 0 AND ${alias}.offbudget = 0
    AND ${alias}.closed = 0 AND ${_brlAccountSql(alias)})`;
}

/**
 * Transferências por (dia, categoria) do lado do orçamento. Categoria fora do
 * grupo Xfers (transferência vinculada sem categoria) vira
 * `UNCATEGORIZED_TRANSFER`, para que o total do card "Transferências" seja o
 * mesmo "Transferências e empréstimos" do Fluxo. Crédito e débito saem separados,
 * como em `fetchFlowRows`: somar o dia anularia dois movimentos opostos na mesma
 * categoria (renovação que quita outro empréstimo no mesmo dia).
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number}} window  `to` EXCLUSIVO
 * @returns {Array<{date: number, category: string, credit: number, debit: number}>}
 */
function fetchTransferRows(db, { from, to }) {
  const isXfer = `(g.id IS NOT NULL AND NOT ${_transferExclusionSql('g')})`;
  const linked = `(t.transferred_id IS NOT NULL AND t.transferred_id <> '')`;
  const peerInside = _peerInsideSql('pa');
  return db.prepare(`
    SELECT t.date AS date, CASE WHEN ${isXfer} THEN c.name ELSE NULL END AS xferCategory,
      SUM(CASE WHEN t.amount > 0 THEN t.amount ELSE 0 END) AS credit,
      SUM(CASE WHEN t.amount < 0 THEN -t.amount ELSE 0 END) AS debit
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN category_mapping cm ON cm.id = t.category
    LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, t.category) AND c.tombstone = 0
    LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0
    LEFT JOIN transactions peer ON peer.id = t.transferred_id
    LEFT JOIN accounts pa ON pa.id = peer.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0 AND ${_brlAccountSql('a')}
      AND t.date >= ? AND t.date < ?
      AND ((${linked} AND NOT ${peerInside}) OR (NOT ${linked} AND ${isXfer}))
      AND NOT ${_debtExpenseSql(db)}
    GROUP BY t.date, xferCategory
  `).all(from, to).map((/** @type {any} */ row) => ({
    date: row.date,
    category: row.xferCategory ?? UNCATEGORIZED_TRANSFER,
    credit: row.credit,
    debit: row.debit,
  }));
}

/**
 * Os lançamentos que formam a transferência realizada do caixa, um por linha: o
 * universo de `fetchTransferRows` mais a abertura de conta. O aporte fica de
 * fora, porque tem pilar próprio.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number,
 *   aporteAccounts: Set<string>, aporteCatIds: Set<string>}} window  `to` INCLUSIVO
 * @returns {Array<{id: string, date: number, amount: number, label: string|null}>}
 */
function fetchTransferItems(db, { from, to, aporteAccounts, aporteCatIds }) {
  const isXfer = `(g.id IS NOT NULL AND NOT ${_transferExclusionSql('g')})`;
  const linked = `(t.transferred_id IS NOT NULL AND t.transferred_id <> '')`;
  const opening = _hasStartingBalanceColumn(db) ? 't.starting_balance_flag = 1' : '0';
  return db.prepare(`
    SELECT t.id, t.date, t.amount, ${linked} AS linked, pa.name AS peerAccount,
      c.id AS categoryId, c.name AS category, p.name AS payee, t.notes
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN category_mapping cm ON cm.id = t.category
    LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, t.category) AND c.tombstone = 0
    LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0
    LEFT JOIN transactions peer ON peer.id = t.transferred_id
    LEFT JOIN accounts pa ON pa.id = peer.acct
    LEFT JOIN payees p ON p.id = t.description AND p.tombstone = 0
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
      AND ${_brlAccountSql('a')}
      AND t.date >= ? AND t.date <= ?
      AND ((${linked} AND NOT ${_peerInsideSql('pa')} AND NOT ${_debtExpenseSql(db)})
        OR (NOT ${linked} AND ${isXfer}) OR ${opening})
    ORDER BY t.date, t.amount
  `).all(from, to)
    .filter((/** @type {any} */ row) => row.linked
      ? !aporteAccounts.has(row.peerAccount) : !aporteCatIds.has(row.categoryId))
    .map((/** @type {any} */ row) => ({
      id: row.id, date: row.date, amount: row.amount,
      label: row.peerAccount || row.payee || row.notes || row.category || null,
    }));
}

/**
 * Aporte e resgate de UMA conta de Investimentos/Reserva, do lado do orçamento
 * (DV5): só transferência vinculada com contraparte on-budget em BRL. Rendimento,
 * tarifa e rebalanceamento ficam em `otherFlow` — a conta de investimento mexe
 * sem que o orçamento tenha aportado. Fonte do Plano e do e-mail Executivo.
 * @param {import('better-sqlite3').Database} db
 * @param {{id: string, name: string}|null|undefined} account
 * @param {{from: number, to: number}} window  `to` EXCLUSIVO
 */
function fetchAporteFlow(db, account, { from, to }) {
  if (!account) return buildAccountFlow([], { available: false, reason: 'account_missing' });
  if (isUSDAccount(account.name)) return buildAccountFlow([], { available: false, reason: 'unsupported_currency' });
  return buildAccountFlow(_aporteRows(db, account, { from, to }), { available: true, reason: null });
}

/** Linhas de aporte/resgate da conta, com a contraparte resolvida para a classificação comum.
 * @param {import('better-sqlite3').Database} db
 * @param {{id: string, name: string}} account
 * @param {{from: number, to: number}} window */
function _aporteRows(db, account, { from, to }) {
  return db.prepare(`
    SELECT t.amount, t.transferred_id AS transferredId,
           counterparty.offbudget AS counterpartyOffbudget,
           CASE
             WHEN counterparty.id IS NULL THEN NULL
             WHEN ${_brlAccountSql('counterparty')} THEN 1
             ELSE 0
           END AS counterpartyBrl
    FROM transactions t
    LEFT JOIN transactions paired ON paired.id = t.transferred_id
    LEFT JOIN accounts counterparty ON counterparty.id = paired.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND t.acct = ? AND t.date >= ? AND t.date < ?
  `).all(account.id, from, to);
}

/** Valores dos aportes confirmados na conta no período, um por lançamento. Quem precisa saber se um
 * aporte específico já está registrado (a previdência do holerite) compara valor a valor.
 * @param {import('better-sqlite3').Database} db
 * @param {{id: string, name: string}|null|undefined} account
 * @param {{from: number, to: number}} window
 * @returns {number[]} centavos */
function fetchAporteContributions(db, account, { from, to }) {
  if (!account || isUSDAccount(account.name)) return [];
  return aporteContributions(_aporteRows(db, account, { from, to }));
}

module.exports = {
  UNCATEGORIZED,
  UNCATEGORIZED_TRANSFER,
  _peerInsideSql,
  classifyTransaction,
  fetchTransferRows,
  fetchTransferItems,
  fetchAporteFlow,
  fetchAporteContributions,
  flowAccountSql,
  flowPerimeterSql,
  fetchFlowRows,
  sumCashExpensesForTransactions,
  fetchStartingBalanceByCategory,
  summarizeFlows,
  groupNet,
  monthWindow,
};
