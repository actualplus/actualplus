'use strict';
// @ts-check
// Coleta de dados para relatórios por email (diário, semanal, executivo mensal)
// e helpers de saldos por nome — fluxo de período, Destino da Despesa, taxa de
// categorização, drain operacional/dívida e snapshots de saldos.

const config = require('../config/config.js');
const { todayStr, isUSDAccount } = require('../lib/utils.js');
const { overdraftTier } = require('../lib/credit-tiers.js');
const dates  = require('../lib/dates.js');
const { monthRegime } = require('../lib/format-shared.js');
const { withDb, SAFE_TXN, _budgetTxnSql, _dateStrToInt, _addDays } = require('./db.js');
const {
  fetchFlowRows, summarizeFlows, groupNet, flowPerimeterSql, monthWindow, fetchAporteFlow,
  fetchTransferRows,
} = require('./fluxo.js');
const { aberturaSql, aporteSql, aporteCategoryIds } = require('./classificacao.js');
const { resolveAccounts, overdraftLimitsByName } = require('./accounts.js');
const { resolveCurrentFinancialProfiles } = require('./position.js');
const { checkBig4ForPrevMonth, fetchCurrentMonthBig4Snapshot } = require('./big4.js');
const { _fetchMonthlyProjection, fetchCashOpeningBalance } = require('./historico.js');
const {
  fetchAvgMonthlySpending, computeFixedRatio, computeGoalProgress,
  computeSavingsGoalProgress, computeReserveHealth,
  detectAchievements, _bucketizeRow, _bucketSets, fetchAccountsReport,
} = require('./insights.js');
const { fetchRecurring } = require('./recorrencias.js');
const { monthlyWorkTrips } = require('./viagens.js');
const { cardNumbersFor } = require('./card-numbers-live.js');

// Extras do relatório mensal: agrega P2/P3/P4/P5/P6/P7. Sempre computa — o gate
// de emissão (dia 1 do mês) fica em buildMonthlyReport. Permite reuso pelo email
// executivo quando forçado via --force-monthly-email fora do dia 1.
//
// Em modo retroativo (year/month informados), o `referenceDate` é o primeiro dia
// do mês **seguinte** ao reportado (ex: year=2025, month=8 → setembro 1, 2025).
// Isso faz fetchAvgMonthlySpending/computeFixedRatio cobrirem
// [refMonth-N .. refMonth-1] = [reportado-N+1 .. reportado], e checkBig4 calcular
// "prevMonth = referenceDate-1" = mês reportado. Em edição agendada, through
// corta os saldos no fechamento; o retroativo manual omite os saldos auxiliares.
/**
 * @param {object} cfg
 * @param {string} [cfg.investmentAccountName]
 * @param {string} [cfg.investmentCategoryName]
 * @param {number} [cfg.investmentTarget]
 * @param {string[]} [cfg.fixedCategories]
 * @param {{id: string, tipo: string, name: string}[]} [cfg.fixedCategoryRefs]
 *   Referências com ID para `computeFixedRatio`; ausente cai nos nomes.
 * @param {string} [cfg.savingsAccountName]
 * @param {string} [cfg.savingsCategoryName]
 * @param {number} [cfg.savingsTarget]
 * @param {number} [cfg.fixedRatioMax]
 * @param {number} [cfg.guiltFreeRatioMax]
 * @param {string[]} [cfg.guiltFreeCategories]
 * @param {number} [cfg.reserveTargetMonths]
 * @param {Map<string, BudgetMonthSnapshot>|null} [cfg.budgetContextByMonth]
 * @param {number} [cfg.year]  Mês reportado retroativo (omitido = mês corrente).
 * @param {number} [cfg.month]
 * @param {Date} [cfg.through] Corte dos saldos em uma edição agendada.
 */
async function fetchMonthlyReportExtras({
  investmentTarget, savingsTarget, reserveTargetMonths,
  budgetContextByMonth,
  year, month, through,
  ...pillarCfg
}) {
  const {
    investmentAccountName, fixedCategories, fixedCategoryRefs,
    savingsAccountName, fixedRatioMax,
  } = pillarCfg;
  const retroactive = year != null && month != null;
  // JS Date interpreta `month` como 0-indexed; passando `month` (1-indexed do
  // mês reportado) já produz o mês seguinte. Ex: new Date(2025, 8, 1) = setembro 1.
  const referenceDate = retroactive ? new Date(year, month, 1) : new Date();

  const avgSpending  = fetchAvgMonthlySpending(config.limits.avgSpendingMonths, referenceDate);
  // A configuração inteira dos pilares segue para o Big 4, como no Plano Consciente:
  // campo novo em `big4Cfg()` chega aos dois sem precisar ser listado aqui.
  const big4         = await checkBig4ForPrevMonth({
    ...pillarCfg,
    referenceDate,
    budgetContextByMonth,
  });
  const fixedRatio   = computeFixedRatio(fixedCategoryRefs || fixedCategories, 3, referenceDate, fixedRatioMax);
  const noBalance = retroactive && !through;
  const goalProgress = noBalance
    ? null
    : await computeGoalProgress({ investmentAccountName, investmentTarget, through });
  const savingsGoalProgress = noBalance
    ? null
    : await computeSavingsGoalProgress({ savingsAccountName, savingsTarget, through });
  // Reserva de emergência só faz sentido com saldo "agora" — em retroativo,
  // o saldo da Economias não reflete o fim do mês reportado, então omitimos.
  const reserveHealth = noBalance
    ? null
    : await computeReserveHealth({ savingsAccountName, avgSpending, reserveTargetMonths, through });
  // Cobranças recorrentes na mesma regra do card de Insights, com a janela
  // terminando no último dia do mês reportado (dia 0 do mês de referência).
  const recurring     = fetchRecurring(new Date(referenceDate.getFullYear(), referenceDate.getMonth(), 0, 12));
  // A série de aportes termina no mês RELATADO, mesmo em edição atrasada: o
  // referenceDate é o mês seguinte ao relatado, e passá-lo à âncora inclusiva
  // de _lastNMonths fazia uma edição enviada depois do previsto deslocar
  // atual/anterior/máximo. Sem mês informado, segue o último fechado de hoje.
  const anchorMonth = dates.monthKey(new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1));
  const hasContributionAccounts = investmentAccountName !== '' || savingsAccountName !== '';
  const aportes = noBalance ? null : _aportesComparison(anchorMonth, budgetContextByMonth, hasContributionAccounts);
  const achievements  = detectAchievements(big4, reserveHealth, aportes);
  return { avgSpending, big4, fixedRatio, goalProgress, savingsGoalProgress, reserveHealth, recurring, aportes, achievements };
}

// Aportes líquidos do mês reportado vs histórico, para
// os marcos record_aporte/aporte_up de detectAchievements. Mesma série do card
// Aportes do frontend (fetchHistorico → _summarizeMonth), para o email nunca
// divergir do gráfico. O relatório mensal roda no mês seguinte ao reportado,
// então o mês reportado é o último mês completo da série; 13 meses = reportado
// + 12 de base de comparação do recorde.
/** @param {Map<string, BudgetMonthSnapshot>|null} [budgetContextByMonth] */
function _aportesComparison(anchorMonth, budgetContextByMonth = null, hasContributionAccounts = true) {
  const { fetchHistorico } = require('./historico.js');
  const months = fetchHistorico(13, anchorMonth, { budgetContextByMonth });
  if (!months.length || (!hasContributionAccounts && !months.some(m => m.previdenciaEmFolha))) return null;
  const flows = months.map(m => (m.investSpent ?? 0) + (m.reservaSpent ?? 0) + (m.previdenciaEmFolha ?? 0));
  return {
    current: flows[flows.length - 1],
    prev:    flows.length >= 2 ? flows[flows.length - 2] : null,
    max:     flows.length >= 2 ? Math.max(...flows.slice(0, -1)) : null,
  };
}

// Retorna { grossIn, grossOut, net, balance } para uma conta no período [start, end).
// `asOfDate` (YYYYMMDD, opcional): se null, balance = saldo atual (todas as txns).
// Se setado, balance = soma de txns com t.date < asOfDate — usado por relatórios
// retroativos para refletir o saldo no instante de corte. grossIn/grossOut/net
// sempre respeitam [start, end) — o filtro de asOfDate afeta apenas balance.
/** @param {any} db @param {string} accountId @param {number} start @param {number} end
 * @param {number|null} [asOfDate] */
function _fetchAccountFlow(db, accountId, start, end, asOfDate = null) {
  const flowRow = db.prepare(`
    SELECT
      SUM(CASE WHEN t.amount > 0 THEN  t.amount ELSE 0 END) AS gross_in,
      SUM(CASE WHEN t.amount < 0 THEN -t.amount ELSE 0 END) AS gross_out
    FROM transactions t
    WHERE t.acct = ? AND t.tombstone = 0
      AND (t.isParent IS NULL OR t.isParent = 0)
      AND t.date >= ? AND t.date < ?
  `).get(accountId, start, end);
  const dateFilter = asOfDate != null ? 'AND t.date < ?' : '';
  const params     = asOfDate != null ? [accountId, asOfDate] : [accountId];
  const balRow = db.prepare(`
    SELECT COALESCE(SUM(t.amount), 0) AS balance FROM transactions t
    WHERE t.acct = ? AND t.tombstone = 0
      AND (t.isParent IS NULL OR t.isParent = 0)
      ${dateFilter}
  `).get(...params);
  return {
    grossIn:  flowRow?.gross_in  || 0,
    grossOut: flowRow?.gross_out || 0,
    net:      (flowRow?.gross_in || 0) - (flowRow?.gross_out || 0),
    balance:  balRow?.balance || 0,
  };
}

// ─── RELATÓRIOS DIÁRIO/SEMANAL/EXECUTIVO POR EMAIL ───────────────────────────
// Helper: despesa de um intervalo [startInt, endInt) em centavos, da fonte única
// (`actual/fluxo.js`) — a mesma despesa líquida de reembolso de toda tela.
// Retorna { total, txCount, byGroup, byCategory, topTransactions, buckets }.
// Compartilhado pelos relatórios diário, semanal e executivo mensal para garantir
// filtros idênticos em todas as janelas de tempo.
//
// Até a v2.199.2 esta consulta tinha perímetro próprio (`_operationalSpendSql`):
// bruta, com conta USD, sem categoria oculta, sem lançamento sem categoria e sem
// resolver categoria mesclada. O e-mail Executivo chegou a dizer um valor
// de despesa diferente do que o Plano dizia.
function _fetchPeriodSpending(db, startInt, endInt, { catLimit = 15, txLimit = 10 } = {}) {
  const rows = fetchFlowRows(db, { from: startInt, to: endInt });
  const totals = summarizeFlows(rows);

  const byGroup = [...groupNet(rows, 'despesa', row => row.groupId).values()]
    .filter(entry => entry.net !== 0)
    .map(entry => ({ name: entry.rows[0].group, total: entry.net }))
    .sort((a, b) => b.total - a.total);

  const netByCategory = groupNet(rows, 'despesa', row => `${row.categoryId}|${row.groupId}`);
  const allCategories = [...netByCategory.values()]
    .filter(entry => entry.net !== 0)
    .map(entry => ({ grupo: entry.rows[0].group, categoria: entry.rows[0].category, total: entry.net }))
    .sort((a, b) => b.total - a.total);
  const allCategoryNet = new Map([...netByCategory].map(([key, entry]) =>
    [key, { categoria: entry.rows[0].category, total: entry.net }]));

  // Cadeia de fallback do beneficiário. Há despesas sem payee vinculado cujas
  // `notes` trazem o nome do comerciante ("RESTAURANTE BETA"). Sem a cadeia, o texto do e-mail imprimia
  // a string literal "null" e o HTML imprimia "—" com o nome real rebaixado a
  // cinza 12px na linha de baixo.
  //
  // Ordem: payee vinculado > nota > descrição importada. `t.description` é a FK
  // de payee, não texto — o texto importado mora em `imported_description`.
  const { joins, where } = flowPerimeterSql(db);
  // Bancos antigos e fixtures parciais podem não ter `parent_id`.
  const hasParent = db.prepare('PRAGMA table_info(transactions)').all()
    .map((/** @type {any} */ column) => column.name).includes('parent_id');
  const parentId = hasParent ? 't.parent_id' : 'NULL';
  const topTransactions = txLimit > 0 ? db.prepare(`
    SELECT t.date,
           COALESCE(NULLIF(TRIM(p.name),''), NULLIF(TRIM(pp.name),''), NULLIF(TRIM(t.notes),''),
                    NULLIF(TRIM(t.imported_description),'')) AS payee,
           t.notes AS notes, COALESCE(c.name, 'Sem categoria') AS categoria, -t.amount AS valor
    FROM transactions t
    ${joins}
    LEFT JOIN payees p ON t.description = p.id
    -- Parte de divisão sem favorecido próprio herda o do lançamento pai.
    LEFT JOIN transactions parent ON parent.id = ${parentId} AND parent.tombstone = 0
    LEFT JOIN payees pp ON parent.description = pp.id
    WHERE ${where}
      AND (g.id IS NULL OR g.is_income = 0)
      AND NOT ${aberturaSql(db)} AND NOT ${aporteSql(aporteCategoryIds(db))}
      AND t.amount < 0
      AND t.date >= ? AND t.date < ?
    ORDER BY valor DESC LIMIT ?
  `).all(startInt, endInt, txLimit) : [];

  // Bucket por grupo (fixed/guiltFree/other) sobre TODAS as categorias do
  // período — byCategory abaixo é truncado por catLimit e enviesaria grupos
  // mistos. Mesma classificação que o web usa no Destino da Despesa.
  const { fixedSet, guiltFreeSet } = _bucketSets();
  const buckets = _classifyGroupBuckets(
    allCategories.map(r => ({ group: r.grupo, category: r.categoria, value: r.total })),
    fixedSet, guiltFreeSet);

  return {
    total: totals.despesa,
    txCount: totals.despesaCount,
    byGroup,
    byCategory: allCategories.slice(0, catLimit),
    topTransactions,
    buckets,
    categoryNet: allCategoryNet,
  };
}

// Variação por categoria (id estável) sobre os dois períodos inteiros: a que
// caiu a zero também entra, e o corte de `byCategory` não inventa queda.
/** @param {Map<string, {categoria:string, total:number}>} current
 * @param {Map<string, {categoria:string, total:number}>} previous */
function _categoryChanges(current, previous) {
  return [...new Set([...current.keys(), ...previous.keys()])].map(key => ({
    categoria: /** @type {{categoria:string}} */ (current.get(key) || previous.get(key)).categoria,
    delta: (current.get(key)?.total || 0) - (previous.get(key)?.total || 0),
  })).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

// Coleta todos os dados financeiros de um mês específico para o relatório executivo.
// Saída líquida de caixa no perímetro canônico: despesa operacional líquida
// (abatimento já descontado, sem receita) + saídas de transferência − entradas
// de transferência. Aporte, resgate, empréstimo e amortização só aparecem aqui;
// a receita é publicada separada, no hero. Reconciliar com `fetchFlowRows` +
// `fetchTransferRows` evita o perímetro híbrido que somava débito sem o crédito
// do abatimento e compensava só parte das transferências.
function _fetchCashDrain(db, start, end) {
  const rows = fetchFlowRows(db, { from: start, to: end });
  const operational = summarizeFlows(rows).despesa;
  const transfers = fetchTransferRows(db, { from: start, to: end });
  const netTransferOut = transfers.reduce((sum, row) => sum + row.debit - row.credit, 0);
  return operational + netTransferOut;
}

// Taxa de categorização de contas on-budget em um período.
// Retorna { total, categorized, rate }.
function _fetchCategorizationRate(db, start, end) {
  const semCat = db.prepare(`
    SELECT COUNT(*) AS n FROM transactions t
    JOIN accounts a ON t.acct=a.id
    WHERE ${SAFE_TXN}
      AND (t.category IS NULL OR t.category='') AND t.amount<>0
      AND a.offbudget=0 AND t.date>=? AND t.date<?
  `).get(start, end);
  const totalTx = db.prepare(`
    SELECT COUNT(*) AS n FROM transactions t
    JOIN accounts a ON t.acct=a.id
    WHERE ${SAFE_TXN}
      AND t.amount<>0 AND a.offbudget=0 AND t.date>=? AND t.date<?
  `).get(start, end);
  const rate = totalTx.n > 0 ? Math.round((totalTx.n - semCat.n) / totalTx.n * 100) : 100;
  return { total: totalTx.n, categorized: totalTx.n - semCat.n, rate };
}

/** Taxa com a poupança da folha do mês (holerite importado); sem holerite, null. O ajuste
 * extraordinário e o empregador vêm de `report.payroll` (mês de crédito e corte de atividade),
 * o mesmo recorte do Plano e do MCP; sem folha no relatório, cai na leitura por competência.
 * @param {any} report @param {string} month AAAA-MM */
function _savingsRateWithPayroll(report, month) {
  const { computeSavingsRateWithPayroll, _payrollSavingsFromReport } = require('./insights.js');
  const { payslipStore, payrollSavingsFor } = require('./holerite.js');
  return computeSavingsRateWithPayroll(report,
    _payrollSavingsFromReport(report, payrollSavingsFor(payslipStore.read(), month)));
}

/** Selo de aumento do salário base do e-mail. Mensal usa a competência; diário e semanal
 * exigem o crédito real de salário dentro do período (`email-raise.js`). */
function _emailRaise(db, period) {
  const { payslipStore } = require('./holerite.js');
  const { raiseForPeriod } = require('./email-raise.js');
  return raiseForPeriod({ doc: payslipStore.read(), db, ...period });
}

/** Receita e despesa do mês como o Dashboard as mostra, e quanto de cada uma veio do holerite.
 * @param {any} report saída de `fetchMonthlySpendingReport` */
function _monthFigures(report) {
  const { buildAllocationSummary } = require('./insights.js');
  const { income, expense } = buildAllocationSummary(report,
    { isCurrentMonth: report.regime === 'current' }).monthResult;
  return {
    income,
    expense,
    holerite: {
      receita: income - (report.income?.receivedRaw ?? income),
      despesa: report.fixos?.payroll?.total ?? 0,
    },
  };
}

/** Aporte e resgate das contas de Investimentos e Reserva, do lado do orçamento (DV5), da mesma
 * fonte do Plano (`fetchAporteFlow`); o saldo é o da conta. Investimentos soma o aporte
 * descontado no holerite, como o pilar; a previdência do 13º, férias ou PLR fica à parte.
 * @param {import('better-sqlite3').Database} db @param {any} report
 * @param {{investmentAccountName?: string, savingsAccountName?: string, start: number,
 *   end: number, asOfDate: number|null}} options */
function _executiveContributions(db, report, options) {
  const { start, end, asOfDate } = options;
  const aporteDaConta = (/** @type {string|undefined} */ name) => {
    if (name === '') return null;
    const acct = name
      ? db.prepare('SELECT id, name FROM accounts WHERE name=? AND tombstone=0').get(name)
      : null;
    if (!acct) return { grossIn: 0, grossOut: 0, net: 0, balance: 0 };
    const flow = fetchAporteFlow(db, acct, { from: start, to: end });
    return {
      grossIn: flow.contributed,
      grossOut: flow.withdrawn,
      net: flow.netContribution,
      balance: _fetchAccountFlow(db, acct.id, start, end, asOfDate).balance,
    };
  };
  const conta = aporteDaConta(options.investmentAccountName);
  const payroll = report.investimento?.payroll ?? 0;
  return {
    investimentos: conta && { ...conta, net: conta.net + payroll, payroll,
      extraordinary: report.investimento?.payrollExtraordinary ?? 0 },
    economias: aporteDaConta(options.savingsAccountName),
  };
}

// year/month referem-se ao mês reportado (ex: 2026, 4 = abril). Retorna objeto rico
// com receita, despesas, comparação com mês anterior, investimentos, poupança e transações.
/**
 * @param {number} year
 * @param {number} month
 * @param {object} [opts]
 * @param {string} [opts.investmentAccountName]
 * @param {string} [opts.savingsAccountName]
 * @param {number|null} [opts.asOfDate]  YYYYMMDD; null = saldo atual.
 * @param {BudgetMonthSnapshot|null} [opts.budgetSnapshot]
 */
function fetchExecutiveReportData(year, month, options = {}) {
  const { investmentAccountName, savingsAccountName, asOfDate = null, budgetSnapshot = null } = options;
  const MONTH_NAMES = ['janeiro','fevereiro','março','abril','maio','junho',
                       'julho','agosto','setembro','outubro','novembro','dezembro'];
  const start  = dates.abDateInt(new Date(year, month - 1, 1));
  const end    = dates.abDateInt(new Date(year, month));          // 1st of next month
  const pm     = month === 1 ? 12 : month - 1;
  const py     = month === 1 ? year - 1 : year;
  const pStart = dates.abDateInt(new Date(py, pm - 1, 1));

  return withDb(db => {
    // Receita da fonte única (`actual/fluxo.js`): BRL, on-budget, estorno abate.
    // A consulta própria que existia aqui somava conta USD como se fosse real.
    const incomeRows = fetchFlowRows(db, { from: start, to: end });
    const recSrc = [...groupNet(incomeRows, 'receita', row => row.categoryId).values()]
      .map(entry => ({ name: entry.rows[0].category, total: entry.net }))
      .sort((a, b) => b.total - a.total);
    const cur  = _fetchPeriodSpending(db, start, end, { catLimit: 15, txLimit: 10 });
    const prev = _fetchPeriodSpending(db, pStart, start, { catLimit: 500, txLimit: 0 });

    const byGroupPct       = cur.byGroup.map(g => ({ ...g, pct: Math.round(g.total / (cur.total || 1) * 100) }));
    const prevTotal        = prev.total;
    const prevByName       = Object.fromEntries(prev.byCategory.map(c => [c.categoria, c.total]));
    const cashDrain        = _fetchCashDrain(db, start, end);

    const categorizacao = _fetchCategorizationRate(db, start, end);

    // Receita, despesa e resultado são os do Dashboard (`monthResult`, com o holerite), e a
    // taxa de aporte é a de toda superfície, as duas sobre o mesmo relatório mensal.
    // Require tardio: reports → insights só existe aqui.
    const { fetchMonthlySpendingReport, computeSavingsRate, computeSavingsRateTarget } = require('./insights.js');
    const monthStr = `${year}-${String(month).padStart(2, '0')}`;
    const monthlyReport = fetchMonthlySpendingReport(monthStr, db, 0, { includeAccounts: false, budgetSnapshot });
    const figures = _monthFigures(monthlyReport);
    const { investimentos, economias } = _executiveContributions(db, monthlyReport,
      { investmentAccountName, savingsAccountName, start, end, asOfDate });

    return {
      year,
      month,
      savingsRate: computeSavingsRate(monthlyReport),
      savingsRateTarget: computeSavingsRateTarget(monthlyReport),
      savingsRateWithPayroll: _savingsRateWithPayroll(monthlyReport, monthStr),
      monthName:     MONTH_NAMES[month - 1],
      prevMonthName: MONTH_NAMES[pm - 1],
      receita: {
        total:   figures.income,
        sources: recSrc,
      },
      holerite: figures.holerite,
      workTrips: monthlyWorkTrips(db, { from: start, to: end }),
      despesas: {
        operationalTotal: figures.expense,
        cashDrain,
        byGroup:           byGroupPct,
        byCategory:        cur.byCategory,
        buckets:           cur.buckets,
      },
      prevMonth: {
        total:      prevTotal,
        byCategory: prev.byCategory,
        byName:     prevByName,
      },
      investimentos,
      economias,
      topTransactions: cur.topTransactions,
      categorizacao,
      raise: _emailRaise(db, { month: monthStr }),
      big4: null, // preenchido pelo chamador via monthlyExtras.big4
      ..._overdraftInUseAndAtStart(db, asOfDate, start),
      creditCardInUse:     _fetchCreditCardInUse(db, asOfDate),
      onBudgetBalances:    _fetchOnBudgetBalances(db, asOfDate),
      creditCardBalances:  _fetchCreditCardBalances(db, asOfDate),
      accountBalances:     _accountBalances(db, monthStr),
      loanBalances:        _fetchLoanBalances(db, asOfDate),
      foreignBalances:     _fetchForeignBalances(db, asOfDate),
      budgetSemantics:     monthlyReport?.budgetSemantics || null,
      budgetMode:          monthlyReport?.budgetSemantics?.mode || 'tracking',
    };
  });
}

// Um fluxo "vale a pena" mostrar como nó próprio no Destino da Despesa se
// passar do valor absoluto configurado (expenseFlowThresholdPct × total, com
// piso de R$50) OU representar ao menos 2% do total de despesas — o que for
// mais permissivo. Usado para categoria (já existia), grupo e conta
// (bucketing abaixo).
function _isMajorFlow(value, expenseTotal, threshold) {
  return value >= threshold || (expenseTotal > 0 && value / expenseTotal >= 0.02);
}

// Agrupa contas com despesa total abaixo do threshold em uma conta "Outros",
// preservando o total por grupo. Linhas que colidem após o rename (ex: duas
// contas pequenas gastando no mesmo grupo) são mescladas — senão o Destino da
// Despesa receberia duas entradas duplicadas para o mesmo par conta/grupo.
function _bucketMinorAccounts(spending, expenseTotal, threshold, neutral = false) {
  const totalByAccount = new Map();
  for (const s of spending) totalByAccount.set(s.account, (totalByAccount.get(s.account) || 0) + s.value);

  const merged = new Map();
  for (const s of spending) {
    const accountTotal = totalByAccount.get(s.account) || 0;
    const minor = !(accountTotal < 0 || _isMajorFlow(accountTotal, expenseTotal, threshold));
    const account = minor ? (neutral ? null : 'Outros') : s.account;
    const key = JSON.stringify([account, s.grp, s.groupKind]);
    const prev = merged.get(key);
    const groupId = s.groupId ?? prev?.groupId;
    merged.set(key, { account, grp: s.grp, ...(groupId != null ? { groupId } : {}), value: (prev?.value || 0) + s.value,
      ...(neutral ? { accountKind: minor ? 'other' : 'name', groupKind: s.groupKind || 'name' } : {}) });
  }
  return [...merged.values()];
}

// Agrupa grupos com despesa total abaixo do threshold em um grupo "Outros",
// tanto nas linhas conta→grupo (spending) quanto grupo→categoria (categories).
// Grupo pequeno nunca esconde uma categoria "grande": o total do grupo é a
// soma de suas categorias, então se o grupo já é minor toda categoria dele
// também é — seguro rodar depois do bucketing de categoria existente.
function _bucketMinorGroups(spending, categories, expenseTotal, threshold, neutral = false) {
  const totalByGroup = new Map();
  for (const s of spending) totalByGroup.set(s.grp, (totalByGroup.get(s.grp) || 0) + s.value);
  const identityGroups = new Set(categories
    .filter(c => c.hidden || c.uncategorized)
    .map(c => c.group ?? c.grp));
  const keepsGroup = grp => identityGroups.has(grp)
    || (totalByGroup.get(grp) || 0) < 0
    || _isMajorFlow(totalByGroup.get(grp) || 0, expenseTotal, threshold);
  const groupFacts = (grp, uncategorized) => {
    const groupKind = uncategorized ? 'uncategorized' : keepsGroup(grp) ? 'name' : 'other';
    return { grp: groupKind === 'name' ? grp : neutral ? null : groupKind === 'other' ? 'Outros' : grp,
      ...(neutral ? { groupKind } : {}) };
  };

  const mergedSpending = new Map();
  for (const s of spending) {
    const facts = groupFacts(s.grp, s.uncategorized);
    const key = JSON.stringify([s.account, facts.grp, facts.groupKind]);
    const prev = mergedSpending.get(key);
    // "Outros" agrupa vários grupos: não tem id único. Sem id conhecido (fixture
    // sem groupId), a chave fica ausente em vez de vazar `undefined`.
    const grouped = (facts.groupKind || (facts.grp !== s.grp ? 'other' : 'name')) === 'other';
    const groupId = grouped ? null : s.groupId;
    mergedSpending.set(key, { account: s.account, ...facts, ...(groupId != null ? { groupId } : {}), value: (prev?.value || 0) + s.value });
  }

  const mergedCategories = new Map();
  for (const c of categories) {
    const facts = groupFacts(c.group ?? c.grp, c.uncategorized);
    const key = JSON.stringify([facts.grp, facts.groupKind, c.category, neutral ? c.categoryKind : null]);
    const prev = mergedCategories.get(key);
    /** @type {{grp:any,groupKind?:string,category:any,categoryKind?:string,value:number,hidden?:boolean,uncategorized?:boolean}} */
    const merged = { ...facts, category: c.category, value: (prev?.value || 0) + c.value,
      ...(neutral ? { categoryKind: c.categoryKind || (c.uncategorized ? 'uncategorized' : 'name') } : {}) };
    if ('hidden' in c || (prev && 'hidden' in prev)) merged.hidden = Boolean(prev?.hidden || c.hidden);
    if ('uncategorized' in c || (prev && 'uncategorized' in prev)) merged.uncategorized = Boolean(prev?.uncategorized || c.uncategorized);
    mergedCategories.set(key, merged);
  }
  return { spending: [...mergedSpending.values()], categories: [...mergedCategories.values()] };
}

// "Para onde foi o dinheiro" (Dashboard): receita e despesa da fonte única
// (`actual/fluxo.js`), líquidas — o reembolso abate a categoria, o estorno abate a
// fonte de receita. Valor negativo (reembolso maior que o gasto do mês, 🩺 Plano
// da Pessoa Exemplo em jan e set/2026) nunca vai para "Outros": sumiria dentro de uma
// soma e a barra deixaria de explicar o total.
// Pilar da categoria pela regra do Plano Consciente (`fetchMonthlySpendingReport`):
// oculta e sem categoria contam em Outros; o resto, pelo nome do grupo ou da categoria.
function _pillarOf(row, fixedSet, guiltFreeSet) {
  if (row.hidden || row.uncategorized) return 'other';
  return _bucketizeRow({ grp: row.group, cat: row.category }, fixedSet, guiltFreeSet);
}

// Corte "Por pilar" do "Para onde foi o dinheiro", somado por CATEGORIA antes da
// fusão dos grupos pequenos: o grupo sintético "Outros" mistura pilares, e classificá-lo
// pelo nome jogava grupos pequenos de Fixos e Gasto livre em Outros, divergindo do Plano.
// As categorias pequenas somam por GRUPO dentro do pilar — um "Outros" único por pilar
// não dizia de onde vinha o dinheiro. O rótulo é o grupo, ou "<grupo> · outras" quando
// o pilar já lista outra categoria dele (senão a linha pareceria o total do grupo).
function _pillarCut(allCats, expenseTotal, threshold, neutral = false) {
  const pillars = {
    fixed:     { total: 0, categories: [] },
    guiltFree: { total: 0, categories: [] },
    other:     { total: 0, categories: [] },
  };
  const listedGroups = { fixed: new Set(), guiltFree: new Set(), other: new Set() };
  const minorByGroup = new Map();
  for (const c of allCats) {
    const pillar = pillars[c.bucket];
    pillar.total += c.value;
    if (c.value < 0 || c.hidden || c.uncategorized || _isMajorFlow(c.value, expenseTotal, threshold)) {
      pillar.categories.push({ category: neutral && c.uncategorized ? null : c.category, value: c.value,
        ...(neutral ? { categoryKind: c.uncategorized ? 'uncategorized' : 'name' } : {}),
        hidden: Boolean(c.hidden), uncategorized: Boolean(c.uncategorized) });
      listedGroups[c.bucket].add(c.group);
    } else {
      const key = c.bucket + '|' + c.group;
      const prev = minorByGroup.get(key) || { bucket: c.bucket, group: c.group, value: 0 };
      minorByGroup.set(key, { ...prev, value: prev.value + c.value });
    }
  }
  for (const { bucket, group, value } of minorByGroup.values()) {
    if (value === 0) continue;
    const category = listedGroups[bucket].has(group) ? `${group} · outras` : group;
    pillars[bucket].categories.push({ category: neutral ? null : category, value, hidden: false, uncategorized: false,
      ...(neutral ? { group, categoryKind: listedGroups[bucket].has(group) ? 'groupOther' : 'group' } : {}) });
  }
  for (const pillar of Object.values(pillars)) pillar.categories.sort((a, b) => b.value - a.value);
  return pillars;
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {number} startInt
 * @param {number} endInt
 * @param {{fixedSet: Set<string>, guiltFreeSet: Set<string>, neutral?: boolean,
 *   salaryIds?: Set<string>|null, slim?: boolean}} options `salaryIds` marca a linha de receita da
 *   categoria configurada como salário ("O que é salário?"); o Dashboard usa a
 *   marca para o salário bruto absorver o ajuste da folha. `slim` devolve só
 *   `income`, `spending` e `totals`: não classifica pilar nem monta `category` e `pillars`.
 */
function _fetchExpenseFlow(db, startInt, endInt, { fixedSet, guiltFreeSet, neutral = false, salaryIds = null, slim = false }) {
  const rows = fetchFlowRows(db, { from: startInt, to: endInt });
  const { receita, despesa } = summarizeFlows(rows);
  const salarySet = salaryIds || new Set();

  const income = [...groupNet(rows, 'receita', row => `${row.categoryId}|${row.accountId}`).values()]
    .filter(entry => entry.net !== 0)
    .map(entry => ({
      source: entry.rows[0].category, account: entry.rows[0].account, value: entry.net,
      ...(salarySet.has(entry.rows[0].categoryId) ? { salary: true } : {}),
    }))
    .sort((a, b) => b.value - a.value);

  const spending = [...groupNet(rows, 'despesa', row => `${row.accountId}|${row.groupId}`).values()]
    .filter(entry => entry.net !== 0)
    .map(entry => ({ account: entry.rows[0].account, grp: entry.rows[0].group, groupId: entry.rows[0].groupId, value: entry.net,
      ...(neutral ? { uncategorized: entry.rows[0].uncategorized } : {}) }))
    .sort((a, b) => b.value - a.value);

  const allCats = [...groupNet(rows, 'despesa', row => `${row.categoryId}|${row.groupId}`).values()]
    .filter(entry => entry.net !== 0)
    .map(entry => ({
      group: entry.rows[0].group,
      category: entry.rows[0].category,
      value: entry.net,
      hidden: entry.rows[0].hidden,
      uncategorized: entry.rows[0].uncategorized,
      ...(slim ? {} : { bucket: _pillarOf(entry.rows[0], fixedSet, guiltFreeSet) }),
    }))
    .sort((a, b) => b.value - a.value);

  const expenseTotal = despesa;
  const threshold    = Math.max(config.limits.expenseFlowThresholdPct * expenseTotal, 5000);
  const othersByGrp  = new Map();
  const majorCats    = [];

  for (const c of allCats) {
    if (c.value < 0 || c.hidden || c.uncategorized || _isMajorFlow(c.value, expenseTotal, threshold)) {
      majorCats.push(c);
    } else {
      const prev = othersByGrp.get(c.group) || { value: 0, hidden: false, uncategorized: false };
      othersByGrp.set(c.group, {
        value: prev.value + c.value,
        hidden: prev.hidden || c.hidden,
        uncategorized: prev.uncategorized || c.uncategorized,
      });
    }
  }
  for (const [group, row] of othersByGrp) {
    if (row.value !== 0) majorCats.push({ group, category: neutral ? null : 'Outros', value: Math.round(row.value),
      hidden: row.hidden, uncategorized: row.uncategorized, ...(neutral ? { categoryKind: 'other' } : {}) });
  }

  const { spending: spendingByGroup, categories: categoriesBucketed } =
    _bucketMinorGroups(spending, majorCats, expenseTotal, threshold, neutral);
  const spendingBucketed = _bucketMinorAccounts(spendingByGroup, expenseTotal, threshold, neutral);

  const result = {
    income:   income.map(i => ({ source: i.source, account: i.account, value: i.value,
      ...(i.salary ? { salary: true } : {}) })),
    spending: spendingBucketed.map(s => ({ account: s.account, group: s.grp, groupId: s.groupId ?? null, value: s.value,
      ...(neutral ? { accountKind: s.accountKind, groupKind: s.groupKind } : {}) }))
      .sort((a, b) => b.value - a.value),
    totals:   { income: receita, expense: expenseTotal },
  };
  if (slim) return result;
  return {
    ...result,
    category: categoriesBucketed.map(c => ({ group: c.grp, category: neutral && c.uncategorized ? null : c.category, value: c.value,
      ...(neutral ? { groupKind: c.groupKind, categoryKind: c.categoryKind } : {}),
      hidden: Boolean(c.hidden), uncategorized: Boolean(c.uncategorized) }))
      .sort((a, b) => b.value - a.value),
    pillars:  _pillarCut(allCats, expenseTotal, threshold, neutral),
  };
}

// Classifica cada grupo em 'fixed'/'guiltFree'/'other' agregando a
// classificação POR LINHA de _bucketizeRow (insights.js — o mesmo bucketizer
// de email e web). Quando categorias de um mesmo grupo caem em buckets
// diferentes (grupo "misto", sem match direto no próprio nome do grupo), o
// bucket do grupo é o de maior soma de valor.
function _classifyGroupBuckets(categoryRows, fixedGroups, guiltFreeGroups, neutral = false) {
  const sums = {};
  for (const row of categoryRows) {
    const key = neutral ? JSON.stringify([row.groupKind || 'name', row.group]) : row.group;
    const bucket = neutral && row.groupKind !== 'name' ? 'other'
      : _bucketizeRow({ grp: row.group, cat: row.category }, fixedGroups, guiltFreeGroups);
    if (!sums[key]) sums[key] = { fixed: 0, guiltFree: 0, other: 0 };
    sums[key][bucket] += row.value;
  }
  const buckets = {};
  for (const [group, s] of Object.entries(sums)) {
    buckets[group] = s.fixed >= s.guiltFree && s.fixed >= s.other ? 'fixed'
      : s.guiltFree >= s.other ? 'guiltFree' : 'other';
  }
  return buckets;
}

// Fluxo de despesa do mês (Destino da Despesa) para a web — reusa
// _fetchExpenseFlow e anexa a classificação de bucket por grupo, usada pelo
// front para colorir por semântica (fixo/guilt/livre).
// `slim` (página Mês): só `income`, `spending` e `totals`, sem `category`,
// `pillars` nem `buckets`; os três campos saem idênticos aos do formato completo.
function fetchExpenseFlowForMonth(month, { neutral = false, slim = false } = {}) {
  // No mês corrente o realizado termina HOJE (DV7): a parcela lançada com data
  // futura e o salário que só cai no dia 5 não são "para onde foi".
  const { from, to } = monthWindow(month, new Date());
  const { fixedSet, guiltFreeSet } = _bucketSets();
  return withDb(db => {
    const { resolveSalaryCategoryIds } = require('./budget.js');
    const flow    = _fetchExpenseFlow(db, from, to, {
      fixedSet, guiltFreeSet, neutral, slim, salaryIds: resolveSalaryCategoryIds(db),
    });
    if (slim) return flow;
    const buckets = _classifyGroupBuckets(flow.category, fixedSet, guiltFreeSet, neutral);
    return { ...flow, buckets };
  });
}

// Saldos atuais de todas as contas on-budget (offbudget=0, closed=0). Usado
// na seção de saldos dos relatórios por email. Soma transações vivas (não-pai)
// por conta, ordena por sort_order do Actual Budget para manter a mesma
// ordem visual da app.
// Saldos das contas on-budget. Sem `asOfDate`, soma todas as transações vivas
// (= saldo atual). Com `asOfDate` (YYYYMMDD), soma apenas transações **antes
// dessa data** — ou seja, saldo no instante asOfDate. Usado pelo relatório
// retroativo para refletir saldo no fim do mês reportado.
/** @param {number|null} [asOfDate] */
function _fetchOnBudgetBalances(db, asOfDate = null) {
  const dateFilter = asOfDate != null ? 'AND t.date < ?' : '';
  const params     = asOfDate != null ? [asOfDate] : [];
  const resolvido  = resolveAccounts(db);
  const ccNames    = new Set(resolvido.creditCardNames);
  const loanNames  = new Set(resolvido.loanNames);
  return db.prepare(`
    SELECT a.name, COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t
      ON t.acct = a.id AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      ${dateFilter}
    WHERE a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
    GROUP BY a.id
    ORDER BY a.sort_order, a.name
  `).all(...params).map(r => ({
    name: r.name,
    balance: r.balance,
    isCreditCard: ccNames.has(r.name),
    isLoan: loanNames.has(r.name),
  }));
}

// Saldos de todas as contas no exterior (nome termina em " USD"/"(USD)",
// isUSDAccount), on ou off-budget — diferente de _fetchOnBudgetBalances, que
// só olha on-budget. `asOfDate` (YYYYMMDD): se nulo, saldo atual; se setado,
// saldo no instante (transações com t.date < asOfDate).
/** @param {number|null} [asOfDate] */
function _fetchForeignBalances(db, asOfDate = null) {
  const dateFilter = asOfDate != null ? 'AND t.date < ?' : '';
  const params     = asOfDate != null ? [asOfDate] : [];
  const resolvido  = resolveAccounts(db);
  const ccNames    = new Set(resolvido.creditCardNames);
  const loanNames  = new Set(resolvido.loanNames);
  return db.prepare(`
    SELECT a.name, COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t
      ON t.acct = a.id AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      ${dateFilter}
    WHERE a.tombstone = 0 AND a.closed = 0
    GROUP BY a.id
    ORDER BY a.sort_order, a.name
  `).all(...params)
    .filter(r => isUSDAccount(r.name))
    .map(r => ({
      name: r.name,
      balance: r.balance,
      isCreditCard: ccNames.has(r.name),
      isLoan: loanNames.has(r.name),
    }));
}

// Saldos das contas marcadas como favoritas na página Contas, lidos do MESMO
// relatório da página (`fetchAccountsReport` do mês corrente) — só se marca
// favorita numa conta que a página lista. A chave é o ID (preferences.json), nunca
// o nome: renomear a conta no Actual não apaga a marcação ("Conta tem DOIS nomes"
// no CLAUDE.md). Ordem da página (`sort_order`). Favorita que saiu da configuração
// some da lista sem erro. `isCreditCard` vem do relatório: o e-mail exibe a
// bandeira do cartão, como a página.
/**
 * @param {{accounts: {onBudget: any[], offBudget: any[]}}} accountsReport
 * @param {string[]|null|undefined} favoriteIds
 */
function _favoriteBalances(accountsReport, favoriteIds) {
  if (!Array.isArray(favoriteIds) || favoriteIds.length === 0) return [];
  const wanted = new Set(favoriteIds);
  return [...accountsReport.accounts.onBudget, ...accountsReport.accounts.offBudget]
    .filter(account => wanted.has(account.id))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map(account => ({ id: account.id, name: account.name, balance: account.balance, isCreditCard: !!account.isCreditCard }));
}

// Saldos negativos das contas em uma lista de nomes — base compartilhada por
// _overdraftInUseAndAtStart e _fetchCreditCardInUse. `asOfDate` (YYYYMMDD): se nulo,
// saldo atual; se setado, saldo no instante (transações com t.date < asOfDate).
/** @param {number|null} [asOfDate] */
function _fetchNegativeBalancesByName(db, names, asOfDate = null) {
  if (!names || names.length === 0) return [];
  const placeholders = names.map(() => '?').join(',');
  const dateFilter   = asOfDate != null ? 'AND t.date < ?' : '';
  const params       = asOfDate != null ? [asOfDate, ...names] : names;
  const rows = db.prepare(`
    SELECT a.name, COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t
      ON t.acct = a.id AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      ${dateFilter}
    WHERE a.tombstone = 0 AND a.name IN (${placeholders})
    GROUP BY a.id
  `).all(...params);
  return rows.filter(r => r.balance < 0).map(r => ({ name: r.name, balance: r.balance }));
}

/**
 * Cheque especial em uso no fim do período e no início dele: a Leitura cita só
 * a mudança entre os dois (`overdraftChanges`), nunca o uso crônico. Contas e
 * limites de `overdraftLimitsByName` (perfil Open Finance + configuração, o
 * mesmo critério da posição financeira); a faixa das duas pontas sai do saldo
 * do razão com o MESMO limite, para a comparação não mudar de régua. O limite
 * é o de hoje também no retroativo — o perfil não guarda histórico.
 * @param {any} db @param {number|null} asOfDate @param {number} periodStart YYYYMMDD
 */
function _overdraftInUseAndAtStart(db, asOfDate, periodStart) {
  const limits = overdraftLimitsByName(resolveAccounts(db), resolveCurrentFinancialProfiles());
  const inUse = (/** @type {number|null} */ date) => _fetchNegativeBalancesByName(db, [...limits.keys()], date)
    .map(r => {
      const limit = limits.get(r.name) ?? null;
      return { ...r, limit, ...overdraftTier(r.balance, limit) };
    });
  return { overdraftInUse: inUse(asOfDate), overdraftAtStart: inUse(periodStart) };
}

/** @param {number|null} [asOfDate] */
function _fetchCreditCardInUse(db, asOfDate = null) {
  return _fetchNegativeBalancesByName(db, resolveAccounts(db).creditCardNames, asOfDate);
}

// Saldos de contas arbitrárias por nome (on ou off-budget). Inclui contas com
// saldo zero. Usado para popular as seções de cartões e empréstimos nos emails.
/** @param {number|null} [asOfDate] */
function _fetchBalancesByNames(db, names, asOfDate = null) {
  if (!names || names.length === 0) return [];
  const placeholders = names.map(() => '?').join(',');
  const dateFilter   = asOfDate != null ? 'AND t.date < ?' : '';
  const params       = asOfDate != null ? [asOfDate, ...names] : [...names];
  const ccNames      = new Set(resolveAccounts(db).creditCardNames);
  return db.prepare(`
    SELECT a.name, a.closed AS closed, COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t
      ON t.acct = a.id AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      ${dateFilter}
    WHERE a.tombstone = 0 AND a.name IN (${placeholders})
    GROUP BY a.id
    ORDER BY a.sort_order, a.name
  `).all(...params).map(r => ({
    name: r.name, balance: r.balance, closed: !!r.closed, isCreditCard: ccNames.has(r.name),
  }));
}

// Saldos de todos os cartões de crédito configurados (on e off-budget).
/** @param {number|null} [asOfDate] */
function _fetchCreditCardBalances(db, asOfDate = null) {
  return _fetchBalancesByNames(db, resolveAccounts(db).creditCardNames, asOfDate);
}

// Saldos das contas de empréstimo configuradas. Omite contas encerradas
// (closed=1) ou já quitadas (saldo zero) — não fazem mais sentido na
// seção de empréstimos dos emails.
/** @param {number|null} [asOfDate] */
function _fetchLoanBalances(db, asOfDate = null) {
  return _fetchBalancesByNames(db, resolveAccounts(db).loanNames, asOfDate)
    .filter(r => !r.closed && r.balance !== 0);
}

// Saldos do resumo "Contas"/"Cartões" dos e-mails: a MESMA fonte da página Contas
// para o mês que o e-mail cobre (`fetchAccountsReport`) — contas configuradas,
// cartão marcado por ID, corte no fim do mês e razão inteiro do cartão só no mês
// corrente. O Executivo de um mês fechado imprimia os saldos de HOJE enquanto o
// Orçado vs Realizado do mesmo mês e a página imprimiam o fim do mês: mesmo
// rótulo, dois números.
/** @param {{month?: string, accounts: {onBudget: any[]}}} accountsReport */
function _accountBalancesFrom(accountsReport) {
  const cards = accountsReport.month === dates.monthKey()
    ? accountsReport.accounts.onBudget.filter(account => account.isCreditCard) : [];
  const numbers = cardNumbersFor(cards);
  return accountsReport.accounts.onBudget.map(account => ({
    name: account.name,
    balance: account.balance,
    isCreditCard: account.isCreditCard,
    ...(numbers.has(account.id) ? { cardNumbers: numbers.get(account.id) } : {}),
  }));
}

/** @param {any} db @param {string} monthStr 'YYYY-MM' */
function _accountBalances(db, monthStr) {
  return _accountBalancesFrom(fetchAccountsReport(monthStr, db));
}

// Consolida as leituras do morning briefing em um único open/close de DB.
// `favoriteIds` (opcional): IDs das contas favoritas da página Contas —
// `favorites` volta vazio quando a lista é vazia, sem query extra.
function fetchMorningBriefingData(favoriteIds = []) {
  return withDb(db => {
    const accountsReport = fetchAccountsReport(dates.monthKey(), db);
    return {
      onBudget:    _fetchOnBudgetBalances(db),
      creditCards: _fetchCreditCardBalances(db),
      loans:       _fetchLoanBalances(db),
      foreign:     _fetchForeignBalances(db),
      favorites:   _favoriteBalances(accountsReport, favoriteIds),
      accountBalances: _accountBalancesFrom(accountsReport),
    };
  });
}

// Relatório diário: despesas do dia `date` (YYYY-MM-DD) vs. dia anterior.
// Retorna totais, byGroup/byCategory do dia + comparação com prev day, top transações.
// big4Config opcional: quando fornecido, inclui snapshot do Big 4 do mês do último dia da semana, até aquele dia.
//
// `budgetSnapshot` é o snapshot canônico do mês corrente, e não é opcional por
// preguiça: sem ele, em Envelope o Big-4 embutido cai no caminho degradado de
// snapshot ausente (alocações vazias) e o e-mail diverge da web no mesmo dia. O
// chamador é quem tem o contexto do tick; a assinatura de um argumento continua
// válida para quem só quer o corpo transacional.
function fetchDailyReportData(date, big4Config = null, { budgetSnapshot = null } = {}) {
  const dateInt    = _dateStrToInt(date);
  const nextInt    = _dateStrToInt(_addDays(date, 1));
  const prevDate   = _addDays(date, -1);
  const prevInt    = _dateStrToInt(prevDate);

  return withDb(db => {
    const cur  = _fetchPeriodSpending(db, dateInt, nextInt, { catLimit: 15, txLimit: 10 });
    const prev = _fetchPeriodSpending(db, prevInt, dateInt, { catLimit: 50, txLimit: 0 });
    const prevByName = Object.fromEntries(prev.byCategory.map(c => [c.categoria, c.total]));

    const delta = cur.total - prev.total;
    const pct   = prev.total > 0 ? Math.round(delta / prev.total * 100) : null;

    return {
      date,
      prevDate,
      total:           cur.total,
      prevTotal:       prev.total,
      txCount:         cur.txCount,
      delta,
      pct,
      byGroup:         cur.byGroup,
      byCategory:      cur.byCategory,
      buckets:         cur.buckets,
      topTransactions: cur.topTransactions,
      prev: { byCategory: prev.byCategory, byName: prevByName },
      categoryChanges: _categoryChanges(cur.categoryNet, prev.categoryNet),
      creditCardInUse:    _fetchCreditCardInUse(db),
      onBudgetBalances:   _fetchOnBudgetBalances(db),
      creditCardBalances: _fetchCreditCardBalances(db),
      loanBalances:       _fetchLoanBalances(db),
      foreignBalances:    _fetchForeignBalances(db),
      accountBalances:    _accountBalances(db, dates.monthKey()),
      big4Snapshot:       big4Config ? fetchCurrentMonthBig4Snapshot(big4Config, { budgetSnapshot }) : null,
      raise:              _emailRaise(db, { from: date, to: _addDays(date, 1) }),
    };
  });
}

// Relatório semanal: últimos 7 dias terminando em `endDate` (exclusivo) vs. 7 anteriores.
// endDate omitido = hoje. Retorna estrutura análoga ao diário com janela de 7 dias.
// big4Config opcional: quando fornecido, inclui snapshot do Big 4 do mês do último dia da semana, até aquele dia.
// `budgetSnapshot`: mesma razão descrita em fetchDailyReportData.
function fetchWeeklyReportData(endDate, big4Config = null, { budgetSnapshot = null } = {}) {
  const end = endDate || todayStr();
  const saturday  = _addDays(end, -1);
  const planMonth = saturday.slice(0, 7);
  const referenceDate = dates.parseIso(end.startsWith(planMonth) ? saturday : end);
  const start     = _addDays(end, -7);
  const prevStart = _addDays(start, -7);
  const endInt       = _dateStrToInt(end);
  const startInt     = _dateStrToInt(start);
  const prevStartInt = _dateStrToInt(prevStart);

  return withDb(db => {
    const cur  = _fetchPeriodSpending(db, startInt, endInt, { catLimit: 15, txLimit: 10 });
    const prev = _fetchPeriodSpending(db, prevStartInt, startInt, { catLimit: 50, txLimit: 0 });
    const prevByName = Object.fromEntries(prev.byCategory.map(c => [c.categoria, c.total]));

    const delta = cur.total - prev.total;
    const pct   = prev.total > 0 ? Math.round(delta / prev.total * 100) : null;

    return {
      startDate:       start,
      endDate:         end,
      prevStartDate:   prevStart,
      total:           cur.total,
      prevTotal:       prev.total,
      txCount:         cur.txCount,
      delta,
      pct,
      byGroup:         cur.byGroup,
      byCategory:      cur.byCategory,
      buckets:         cur.buckets,
      topTransactions: cur.topTransactions,
      prev: { byCategory: prev.byCategory, byName: prevByName },
      categoryChanges: _categoryChanges(cur.categoryNet, prev.categoryNet),
      ..._overdraftInUseAndAtStart(db, endInt, startInt),
      creditCardInUse:    _fetchCreditCardInUse(db, endInt),
      onBudgetBalances:   _fetchOnBudgetBalances(db, endInt),
      creditCardBalances: _fetchCreditCardBalances(db, endInt),
      loanBalances:       _fetchLoanBalances(db, endInt),
      foreignBalances:    _fetchForeignBalances(db, endInt),
      big4Snapshot:       big4Config ? fetchCurrentMonthBig4Snapshot(big4Config, { budgetSnapshot, referenceDate, monthKey: planMonth }) : null,
      raise:              _emailRaise(db, { from: start, to: end }),
    };
  });
}

// P8: Revisão semanal — despesas dos últimos 7 dias vs. 7 anteriores.
// Janela: [today-7, today) vs. [today-14, today-7). Retorna totais, delta e top categorias.
function fetchWeeklyReport() {
  const now          = new Date();
  const endInt       = dates.abDateInt(now);
  const startInt     = dates.abDateInt(dates.parseIso(dates.addDays(dates.isoDate(now), -7)));
  const prevStartInt = dates.abDateInt(dates.parseIso(dates.addDays(dates.isoDate(now), -14)));

  return withDb(db => {
    const byCategory = db.prepare(`
      SELECT c.name AS category, SUM(-t.amount) AS spent, MAX(t.date) AS last_date
      FROM transactions t
      JOIN categories c ON t.category = c.id
      JOIN category_groups g ON c.cat_group = g.id
      WHERE t.date >= ? AND t.date < ?
        AND ${_budgetTxnSql(db)}
        AND t.amount < 0
        AND g.is_income = 0
      GROUP BY c.id
      ORDER BY spent DESC
    `).all(startInt, endInt);

    const totalQuery = `
      SELECT SUM(-t.amount) AS total
      FROM transactions t
      JOIN categories c ON t.category = c.id
      JOIN category_groups g ON c.cat_group = g.id
      WHERE t.date >= ? AND t.date < ?
        AND ${_budgetTxnSql(db)}
        AND t.amount < 0
        AND g.is_income = 0
    `;
    const currentRow = db.prepare(totalQuery).get(startInt, endInt);
    const prevRow    = db.prepare(totalQuery).get(prevStartInt, startInt);

    const totalSpent     = currentRow?.total || 0;
    const prevTotalSpent = prevRow?.total    || 0;
    const delta = totalSpent - prevTotalSpent;
    const pct   = prevTotalSpent > 0 ? Math.round(delta / prevTotalSpent * 100) : null;

    return {
      startDate:      dates.isoDate(dates.parseAbDate(startInt)),
      endDate:        dates.isoDate(dates.parseAbDate(endInt)),
      totalSpent,
      prevTotalSpent,
      delta,
      pct,
      byCategory: byCategory.map(r => ({
        category: r.category,
        spent:    r.spent,
        lastDate: dates.isoDate(dates.parseAbDate(r.last_date)),
      })),
    };
  });
}

// ─── LINHA DE TEMPO MENSAL (dashboard) ───────────────────────────────────────
// Receita e despesa por dia do mês (1 → último dia) — alimenta o gráfico de
// barras divergentes do dashboard. Despesa inclui toda saída externa BRL,
// inclusive ocultas e sem categoria, mas exclui transferências.
// Receita = grupos is_income=1. Valores em centavos, ambos positivos. Retorna
// array DENSO (um ponto por dia, zeros incluídos) para o front consumir direto.
function fetchDailyTimeline(monthStr) {
  const now      = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  return withDb(db => {
    const projection = _fetchMonthlyProjection(db, monthStr, now);
    // Âncora da série: saldo das contas on-budget BRL no INÍCIO do mês (corte
    // exclusivo no dia 1). Sem ela o acumulado partia de zero e a linha ficava
    // negativa todo começo de mês só porque as contas vencem antes de o salário
    // cair — dizia "no vermelho" sobre um mês perfeitamente saudável. Ancorada,
    // o cruzamento do zero passa a significar caixa no vermelho de verdade, que
    // é a pergunta que faz alguém agir.
    // Mesma fonte que o forecast usa para ancorar a série mensal
    // (`fetchCashOpeningBalance` em daemon/pagedata.js) — um assunto, um número.
    const [year, month] = monthStr.split('-').map(Number);
    const somInt = dates.abDateInt(new Date(year, month - 1, 1));
    return {
      ..._buildDenseTimeline([], monthStr, projection.byDay, now),
      // Mês futuro abre com o razão até a véspera MAIS o que os agendamentos
      // ainda movem até lá; nos outros regimes `scheduledBefore` é zero.
      saldoInicial: fetchCashOpeningBalance(db, somInt) + projection.scheduledBefore,
      projection: monthRegime(monthStr, currentMonth) === 'closed' ? null : projection,
    };
  });
}

// Helper puro (sem DB): normaliza linhas agregadas por dia (`day` em YYYYMMDD)
// num array denso de 1..últimoDia e preserva os componentes realizado/previsto.
// Extraído para permitir teste unitário sem banco.
// Retorna { month, days, totals, todayIndex }.
// todayIndex: índice 0-based do dia de hoje (null se não for mês corrente).
// O previsto só existe no mês em andamento e em mês futuro; em mês fechado é zero.
// totals: apenas o componente realizado; a projeção completa segue no contrato
// canônico retornado ao lado da timeline.
function _buildDenseTimeline(rows, monthStr, forecastByDay = new Map(), now = new Date()) {
  const [year, month] = monthStr.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const byDay = new Map();
  for (const r of rows) {
    const dom = Number(r.day) % 100; // YYYYMMDD → dia do mês
    byDay.set(dom, { income: r.income || 0, expense: r.expense || 0 });
  }

  const curMonth   = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const isCurMonth = monthStr === curMonth;
  const todayDom   = isCurMonth ? now.getDate() : null;
  const todayIndex = isCurMonth ? todayDom - 1 : null;
  const hasForecastRegime = monthRegime(monthStr, curMonth) !== 'closed';

  const days = [];
  let totalIncome = 0, totalExpense = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const rowActual = byDay.get(d) || { income: 0, expense: 0 };
    const projected = forecastByDay.get(d) || null;
    const projectedActual = projected?.actual || { income: 0, expense: 0 };
    const actual = {
      income: rowActual.income + projectedActual.income,
      expense: rowActual.expense + projectedActual.expense,
      refund: projectedActual.refund || 0,
      estorno: projectedActual.estorno || 0,
      technical: projectedActual.technical || 0,
      ...(projectedActual.opening ? { opening: projectedActual.opening } : {}),
    };
    const legacyForecast = projected && !projected.actual && !projected.forecast
      ? projected
      : { income: 0, expense: 0 };
    const projectedForecast = projected?.forecast || legacyForecast;
    const forecast = hasForecastRegime
      ? {
        income: projectedForecast.income || 0,
        expense: projectedForecast.expense || 0,
        refund: projectedForecast.refund || 0,
        estorno: projectedForecast.estorno || 0,
        overdue: projectedForecast.overdue || 0,
        technical: projectedForecast.technical || 0,
      }
      : { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 };
    // `expense` é LÍQUIDA de reembolso e `technical` é o que move o saldo sem ser
    // receita nem despesa (actual/historico.js): dia só com um dos dois aconteceu.
    const hasActual = actual.income !== 0 || actual.expense !== 0
      || actual.refund !== 0 || actual.estorno !== 0 || actual.technical !== 0
      || Boolean(actual.opening);
    const hasForecast = forecast.income !== 0 || forecast.expense !== 0
      || forecast.refund !== 0 || forecast.estorno !== 0 || forecast.technical !== 0;
    const isForecast = !hasActual && hasForecast;
    const v = {
      income: actual.income + forecast.income,
      expense: actual.expense + forecast.expense,
    };
    totalIncome  += actual.income;
    totalExpense += actual.expense;
    days.push({
      day:       d,
      date:      `${monthStr}-${String(d).padStart(2, '0')}`,
      income:    v.income,
      expense:   v.expense,
      // O único número que a linha do Fluxo acumula: o saldo medido do dia.
      cash:      v.income - v.expense + actual.technical + forecast.technical
        + (actual.opening || 0),
      actual,
      forecast,
      isForecast,
      isHybrid:  hasActual && hasForecast,
    });
  }
  return {
    month:      monthStr,
    days,
    totals:     { income: totalIncome, expense: totalExpense, net: totalIncome - totalExpense },
    todayIndex,
  };
}

module.exports = {
  fetchExecutiveReportData,
  fetchDailyReportData,
  fetchWeeklyReportData,
  fetchWeeklyReport,
  fetchMorningBriefingData,
  fetchMonthlyReportExtras,
  fetchDailyTimeline,
  fetchExpenseFlowForMonth,
  _buildDenseTimeline,
  _fetchAccountFlow,
  _fetchCashDrain,
  _favoriteBalances,
  _savingsRateWithPayroll,
  _isMajorFlow,
  _bucketMinorAccounts,
  _bucketMinorGroups,
};
