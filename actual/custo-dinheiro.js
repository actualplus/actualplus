'use strict';
// @ts-check
//
// Custo do dinheiro — quanto a dívida e o banco levaram nos últimos 12 meses.
//
// Housel: sobreviver vem antes de crescer, e juro pago é margem de erro que
// saiu pela porta. O número é o que dá para IDENTIFICAR sem inventar a
// separação principal × juros — não é o custo total da dívida.
//
// Duas fontes, ambas conferidas antes de virar código:
//
// A. Categoria da PLUGGY, por igualdade exata, numa allowlist de cinco. As
//    cinco caíram 100% em categorias coerentes do orçamento (Cheque Especial,
//    IOF, Tarifas). `Taxes` fica de fora POR NOME: é larga demais — cobre parcela de
//    financiamento, IPTU, IR e DARF.
//
// B. Juros de parcela de empréstimo, pela ESTRUTURA do split: o filho que não é
//    transferência, cuja irmã é a transferência do Capital para uma conta com
//    `papel: emprestimo`, resolvida por ID. Nunca pelo texto "Juros" da nota,
//    e nunca por "irmã é transferência" sozinho — splits para a Carteira têm a
//    mesma forma e não são dívida.
//
// C. Encargos das prestações PAGAS registradas pelo extrato
//    (`actual/contratos-divida.js`) — a única fonte da CREDORA, consignado que o
//    salário já traz líquido. Só prestação com os JUROS conhecidos: seguro sem
//    juros (Banco Exemplo) seria um custo parcial com cara de total. Data = pagamento.
//    Entram também as prestações dos contratos anteriores da conta (renovação): é a
//    mesma dívida, e o custo da janela inclui o contrato encerrado nela.
//    A precedência sobre o split (B) é por prestação: fica fora só a competência
//    (mês do pagamento) que já tem juros no split; as demais continuam entrando.
//
// D. Correção automática de empréstimo sem extrato nem Pluggy (`actual/correcao-divida-lancamento.js`):
//    lançamentos com `imported_id` `correcao:<conta>:<data-base>` no razão da conta. É juros +
//    índice do contrato, lançado pelo app; o lançamento apagado pelo usuário deixa de contar.
//    Conta cujos juros já entram pelo split (B) não entra de novo.
//
// Fora, declarado no card: cada prestação paga sem juros registrados (não se
// estima), parcela lançada sem split nem extrato, lançamento manual sem payload
// da Pluggy e contas fora do orçamento.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb, SAFE_TXN, _brlAccountSql } = require('./db.js');
const { pluggyCategoryOf } = require('../pluggy/payload.js');
const { debtContractsStore, accountInstallments } = require('./contratos-divida.js');

const WINDOW_DAYS = 365;

/** @typedef {'jurosConta'|'jurosEmprestimo'|'correcao'|'iof'|'seguros'|'tarifas'} CostComponent */

/** Categoria exata da Pluggy → componente. @type {Record<string, CostComponent>} */
const PLUGGY_COST = {
  'Interests charged': 'jurosConta',
  'Late payment and overdraft costs': 'jurosConta',
  'Tax on financial operations': 'iof',
  'Account fees': 'tarifas',
  'Wire transfer fees and ATM fees': 'tarifas',
};

/** Ordem e rótulo de exibição — a mesma em payload, card e teste.
 * @type {{id: CostComponent, label: string}[]} */
const COMPONENTS = [
  { id: 'jurosConta', label: 'Juros de cheque especial e atraso' },
  { id: 'jurosEmprestimo', label: 'Juros de empréstimo' },
  { id: 'correcao', label: 'Correção monetária de empréstimo' },
  { id: 'iof', label: 'IOF' },
  { id: 'seguros', label: 'Seguro e taxas de empréstimo' },
  { id: 'tarifas', label: 'Tarifas' },
];

/** Campo da prestação do extrato → componente. Mora é atraso, como na Pluggy.
 * @type {Array<[string, CostComponent]>} */
const STATEMENT_COST = [
  ['juros', 'jurosEmprestimo'], ['correcao', 'correcao'], ['iof', 'iof'],
  ['seguro', 'seguros'], ['taxas', 'seguros'], ['mora', 'jurosConta'],
];

const DESCRIPTION_SQL = `COALESCE(NULLIF(TRIM(p.name), ''), NULLIF(TRIM(t.notes), ''),
  NULLIF(TRIM(t.imported_description), ''), 'Sem descrição')`;

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{startInt: number, endInt: number, includeOffBudget?: boolean}} window
 *   `includeOffBudget` amplia a leitura às contas fora do orçamento (escopo do crédito de curto prazo).
 */
function readPluggyCostRows(db, window) {
  const offBudgetSql = window.includeOffBudget ? '' : 'AND a.offbudget = 0';
  // Pré-filtro FROUXO de propósito: descarta barato em SQL; quem julga é
  // `pluggyCategoryOf` com igualdade exata.
  return db.prepare(`
    SELECT t.id, t.parent_id AS parentId, t.date, -t.amount AS amount, t.raw_synced_data AS raw,
      t.acct AS accountId, a.name AS account, ${DESCRIPTION_SQL} AS description
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN payees p ON p.id = t.description
    WHERE ${SAFE_TXN} AND ${_brlAccountSql()}
      AND a.tombstone = 0 ${offBudgetSql}
      AND t.amount < 0 AND t.date >= ? AND t.date <= ?
      AND (t.raw_synced_data LIKE '%Interests charged%'
        OR t.raw_synced_data LIKE '%Late payment%'
        OR t.raw_synced_data LIKE '%financial operations%'
        OR t.raw_synced_data LIKE '%Account fees%'
        OR t.raw_synced_data LIKE '%Wire transfer fees%')
  `).all(window.startInt, window.endInt)
    .map(row => ({ ...row, component: PLUGGY_COST[pluggyCategoryOf(row.raw) || ''] }))
    .filter(row => row.component);
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{startInt: number, endInt: number}} window
 * @param {string[]} loanIds
 */
function _loanInterestRows(db, window, loanIds) {
  if (!loanIds.length) return [];
  const placeholders = loanIds.map(() => '?').join(',');
  return db.prepare(`
    SELECT DISTINCT t.id, t.date, -t.amount AS amount, a.name AS account,
      dst.id AS loanId, ${DESCRIPTION_SQL} AS description
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    JOIN transactions sibling ON sibling.parent_id = t.parent_id
      AND sibling.id <> t.id AND sibling.tombstone = 0
    JOIN transactions capital ON capital.id = sibling.transferred_id AND capital.tombstone = 0
    JOIN accounts dst ON dst.id = capital.acct
    LEFT JOIN payees p ON p.id = t.description
    WHERE ${SAFE_TXN} AND ${_brlAccountSql()}
      AND t.isChild = 1 AND a.tombstone = 0 AND a.offbudget = 0
      AND t.amount < 0 AND t.date >= ? AND t.date <= ?
      AND dst.id IN (${placeholders})
  `).all(window.startInt, window.endInt, ...loanIds)
    .map(row => ({ ...row, component: /** @type {CostComponent} */ ('jurosEmprestimo') }));
}

/**
 * Regra D — correções lançadas pelo app no razão da dívida.
 * @param {import('better-sqlite3').Database} db
 * @param {{startInt: number, endInt: number}} window
 * @param {string[]} loanIds
 */
function _correctionRows(db, window, loanIds) {
  if (!loanIds.length) return [];
  const placeholders = loanIds.map(() => '?').join(',');
  return db.prepare(`
    SELECT t.id, t.date, -t.amount AS amount, a.name AS account, t.acct AS loanId,
      ${DESCRIPTION_SQL} AS description
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN payees p ON p.id = t.description
    WHERE ${SAFE_TXN} AND t.financial_id LIKE 'correcao:%'
      AND t.date >= ? AND t.date <= ? AND t.acct IN (${placeholders})
  `).all(window.startInt, window.endInt, ...loanIds)
    .map(row => ({ ...row, component: /** @type {CostComponent} */ ('jurosEmprestimo') }));
}

/**
 * Regra C — encargos das prestações pagas do extrato, uma linha por componente.
 * Prestação paga sem juros registrados fica fora do total e é avisada uma a uma.
 * @param {import('./contratos-divida.js').DebtContractsDocument} contractsDoc
 * @param {{startInt: number, endInt: number}} window
 * @param {string[]} loanIds @param {Map<string, string>} live
 * @param {Map<string, Set<number>>} [splitMonths] competências já cobertas pelo split, por conta
 * @returns {{rows: any[], uncovered: string[], uncoveredDetails: {competencia: string, origem: string, account: string}[]}}
 */
function _statementRows(contractsDoc, window, loanIds, live, splitMonths = new Map()) {
  const rows = [];
  const uncovered = [];
  const uncoveredDetails = [];
  for (const accountId of loanIds) {
    const record = contractsDoc.contas[accountId];
    if (!record) continue;
    const covered = splitMonths.get(accountId) || new Set();
    for (const { contract, current, installment: p } of accountInstallments(record)) {
      const paidInt = p.pagamento ? Number(p.pagamento.replace(/-/g, '')) : 0;
      if (paidInt < window.startInt || paidInt > window.endInt) continue;
      // Competência = mês do pagamento. Se o split já trouxe os juros daquela
      // conta naquele mês, só aquela prestação fica fora; as demais continuam.
      if (covered.has(Math.floor(paidInt / 100))) continue;
      const competencia = `${p.vencimento.slice(0, 4)}-${p.vencimento.slice(5, 7)}`;
      const origem = current ? 'extrato' : 'anterior';
      const description = `Prestação ${p.vencimento.slice(5, 7)}/${p.vencimento.slice(0, 4)}`
        + ` · ${current ? 'extrato' : 'contrato anterior'}`;
      if (p.juros === null) {
        uncovered.push(`${description} · ${live.get(accountId)}`);
        uncoveredDetails.push({ competencia, origem, account: live.get(accountId) });
        continue;
      }
      for (const [field, component] of STATEMENT_COST) {
        const amount = /** @type {any} */ (p)[field];
        if (!amount) continue;
        rows.push({ id: `extrato:${accountId}:${contract}:${p.vencimento}:${field}`, date: paidInt, amount,
          account: live.get(accountId), loanId: accountId, description, competencia, origem, component });
      }
    }
  }
  return { rows, uncovered, uncoveredDetails };
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {Date} [now]
 * @param {{contas?: {id: string, papel?: string}[]}} [ab] `config.actualBudget`
 * @param {import('./contratos-divida.js').DebtContractsDocument} [contractsDoc]
 * @param {number} [days] Dias da janela, incluindo a data de corte.
 */
function readMoneyCost(db, now = new Date(), ab = config.actualBudget, contractsDoc = debtContractsStore.read(), days = WINDOW_DAYS) {
  const window = dates.rollingWindow(now, days);
  const live = new Map(db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0').all()
    .map(row => [row.id, row.name]));
  const loanIds = (ab.contas || [])
    .filter(conta => conta.papel === 'emprestimo' && live.has(conta.id))
    .map(conta => conta.id);

  const splitRows = _loanInterestRows(db, window, loanIds);
  const splitLoans = new Set(splitRows.map(row => row.loanId));
  /** Competências com juros por split, por conta: a exclusão do extrato é por
   * prestação, não pela conta inteira. @type {Map<string, Set<number>>} */
  const splitMonths = new Map();
  for (const row of splitRows) {
    const covered = splitMonths.get(row.loanId) || new Set();
    covered.add(Math.floor(row.date / 100));
    splitMonths.set(row.loanId, covered);
  }
  const correctionRows = _correctionRows(db, window, loanIds.filter(id => !splitLoans.has(id)));
  const corrected = new Set(correctionRows.map(row => row.loanId));
  const loanRows = [...splitRows, ...correctionRows];
  const statement = _statementRows(contractsDoc, window,
    loanIds.filter(id => !corrected.has(id)), live, splitMonths);
  const statementRows = statement.rows;
  const seen = new Set(loanRows.map(row => row.id));
  const rows = [...loanRows, ...statementRows, ...readPluggyCostRows(db, window).filter(row => !seen.has(row.id))]
    .sort((a, b) => b.date - a.date || String(a.id).localeCompare(String(b.id)));

  const totals = new Map(COMPONENTS.map(component => [component.id, 0]));
  for (const row of rows) totals.set(row.component, (totals.get(row.component) || 0) + row.amount);

  return {
    asOf: window.asOf, windowStart: window.start, nextRefreshAt: window.nextRefreshAt,
    total: rows.reduce((sum, row) => sum + row.amount, 0),
    components: COMPONENTS.map(component => ({ ...component, total: totals.get(component.id) || 0 })),
    transactions: rows.map(row => ({
      id: row.id, date: dates.isoDate(dates.parseAbDate(row.date)), description: row.description,
      account: row.account, component: row.component, amount: row.amount,
      // Só as prestações do extrato têm competência/origem; a página monta a
      // descrição traduzida a partir delas.
      competencia: row.competencia || null, origem: row.origem || null,
    })),
    // Conta de empréstimo sem contrato registrado e sem juros por split: continua
    // declarada por conta. Prestação com contrato é declarada uma a uma abaixo.
    loansWithoutSplit: loanIds.filter(id => !splitLoans.has(id) && !corrected.has(id) && !contractsDoc.contas[id])
      .map(id => live.get(id)),
    // O texto fica para as ferramentas que já o consomem; a tela usa os campos
    // estruturados para montar a mesma frase no idioma dela.
    installmentsWithoutCost: statement.uncovered,
    installmentsWithoutCostDetails: statement.uncoveredDetails,
  };
}

/** @returns {ReturnType<typeof readMoneyCost>} */
function fetchMoneyCost() {
  return withDb(db => readMoneyCost(db));
}

module.exports = { fetchMoneyCost, readMoneyCost, readPluggyCostRows, COMPONENTS, PLUGGY_COST };
