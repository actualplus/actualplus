'use strict';
// @ts-check

const dates  = require('../lib/dates.js');
const { monthRegime } = require('../lib/format-shared.js');
const { isTransferGroup, warn, errMsg } = require('../lib/utils.js');
const {
  withDb, _parseScheduleAmount, scheduleCategory, _brlAccountSql, SAFE_TXN,
} = require('./db.js');
const { hasSplit, scheduleParts, mainPart } = require('./schedule-split.js');
const { resolveCategoryNames } = require('./categories.js');
const { receitaDoMes } = require('./grade-folha.js');
const { _fetchFinancialPosition } = require('./position.js');
const {
  _fetchKnownCashTimeline, _expandEventParts, _fetchAccountNames, fetchKnownCashEvents, fetchAccountCashEvents, fetchPendingMonthSchedules,
  fetchOverdueSchedules, fetchTodaySchedules, _occurrencesInWindow, _expandScheduleRows,
} = require('./cash-events.js');
const {
  fetchFlowRows, fetchTransferRows, fetchStartingBalanceByCategory, monthWindow,
} = require('./fluxo.js');


const MONTH_LABELS = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];

/** @param {Date} date @returns {string} */
function _monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * @param {number} n
 * @param {string} [anchorMonth]
 * @returns {string[]}
 */
function _lastNMonths(n, anchorMonth = _monthKey(new Date())) {
  const result = [];
  const now = new Date();
  const currentMonth = _monthKey(now);
  const lastClosedMonth = _monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const endMonth = anchorMonth < currentMonth ? anchorMonth : lastClosedMonth;
  const [endYear, endNumber] = endMonth.split('-').map(Number);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(endYear, endNumber - 1 - i, 1);
    result.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return result;
}

/** @param {string} monthStr @returns {string} */
function _monthLabel(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  return `${MONTH_LABELS[m - 1]}/${String(y).slice(2)}`;
}

/** @param {number} abDate @returns {string} */
function _abDateToIso(abDate) {
  const s = String(abDate);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** Aportes do mês: os dois pilares e a previdência de folha extraordinária, que a taxa conta à parte.
 * @param {any} report */
function _contributionsSummary(report) {
  return {
    investSpent: report?.investimento?.spent ?? 0,
    reservaSpent: report?.reserva?.spent ?? 0,
    previdenciaExtraordinaria: report?.investimento?.payrollExtraordinary ?? 0,
    // Sem conta classificada como Investimentos nem Reserva, `spent` é 0 por falta
    // de conta, não por falta de aporte; o indicador de aportes precisa distinguir.
    contributionsAvailable: Boolean(report?.investimento?.available || report?.reserva?.available),
  };
}

/** Ficou em caixa do mês, o mesmo do Dashboard e do Mês. Sem relatório ou sem receita legível
 * (Envelope) é `null`: ausência não é zero. @param {any} report */
function _leftInCash(report) {
  if (!report) return null;
  const summary = require('./insights.js').buildAllocationSummary(report);
  return summary.result === null ? null : summary.monthResult.cash;
}

/**
 * @param {string} monthStr
 * @param {object|null} report  result of fetchMonthlySpendingReport
 * @param {Map<string, number>} [startingBalance]  saldo inicial de conta somado em
 *   cada categoria de receita do mês (`fetchStartingBalanceByCategory`)
 * @param {import('./holerite.js').PayslipDocument|null} [payslipDoc]  holerites importados;
 *   o do mês gera `savingsRateWithPayroll` (sem holerite: null, a linha não existe)
 * @returns {object}
 */
function _summarizeMonth(monthStr, report, startingBalance = new Map(), payslipDoc = null) {
  const incomeEffective   = report?.income?.effective    ?? 0;
  const fixedSpent        = report?.fixos?.spent         ?? 0;
  const fixedBudgeted     = report?.fixos?.budgeted      ?? 0;
  const guiltFreeSpent    = report?.guiltFree?.spent     ?? 0;
  const guiltFreeBudgeted = report?.guiltFree?.budgeted  ?? 0;
  const otherSpent        = report?.other?.spent         ?? 0;
  const totalOperational  = fixedSpent + guiltFreeSpent + otherSpent;
  // Despesa COMPLETA do mês: soma a `totalOperational` o gasto oculto e o
  // não-categorizado (insights.js monta `expenses.total`). São dois campos
  // distintos de propósito — `totalOperational` é a base das RAZÕES (taxa de
  // poupança, rigidez), que comparam contra a receita usando só a despesa
  // visível; `totalExpenses` é a base do gráfico de FLUXO, onde deixar gasto
  // real de fora faria o líquido do mês sair melhor do que foi.
  const totalExpenses     = report?.expenses?.total      ?? 0;
  // Taxa de poupança vem de insights.computeSavingsRate — a MESMA função que o
  // pipeline usa para e-mail e Pushover. A fórmula estava escrita aqui também, e
  // corrigir uma não corrigia a outra: o hero de Relatórios e o e-mail diário
  // podiam divergir sem que nada acusasse.
  const { computeSavingsRate, computeSavingsRateTarget, computeSavingsRateWithPayroll, _payrollSavingsFromReport } = require('./insights.js');
  const { payrollSavingsFor } = require('./holerite.js');
  const savingsRate = computeSavingsRate(report);
  // Outra medida, ao lado da taxa: soma ao numerador e ao denominador a poupança da folha. O
  // ajuste extraordinário e o empregador vêm do mesmo recorte do relatório (mês de crédito e corte
  // de atividade), como no Plano e no MCP; sem relatório de folha, cai na leitura por competência.
  const savingsRateWithPayroll = computeSavingsRateWithPayroll(
    report, _payrollSavingsFromReport(report, payslipDoc ? payrollSavingsFor(payslipDoc, monthStr) : null));
  // fixos/receita (não fixos/despesa-operacional) — mesma base do pilar "fixos" do
  // CSP e do Big4, para "Rigidez" não divergir dessas duas telas.
  const fixedRatioPct = incomeEffective > 0
    ? Math.round(fixedSpent / incomeEffective * 100)
    : null;
  const fixedRatioMax = report?.fixedRatioMax ?? null;
  // Meta de poupança = investimento + reserva (somas dos ratios configurados).
  // Default conservador: 5% + 5% = 10%. Canônico Ramit: 20%. Mesma base do gráfico
  // "Taxa de Poupança" em relatorios.js — alvo é o configurado, não o canônico.
  const savingsRateTarget = computeSavingsRateTarget(report);
  const fixosGroups = (report?.fixos?.groups ?? []).map(
    g => ({ group: g.group, spent: g.spent, budgeted: g.budgeted }),
  );
  const guiltFreeGroups = (report?.guiltFree?.groups ?? []).map(
    g => ({ group: g.group, spent: g.spent, budgeted: g.budgeted }),
  );
  // Receita recorrente (salário, RECURRING_INCOME_CATEGORIES) vs variável (13º/
  // bônus/reembolsos/depósitos avulsos) — alimenta o card "Receita" de Relatórios.
  // Saldo inicial de conta é técnico (criação de conta) e não entra em nenhum dos
  // dois. Sai pelo valor que o Actual marcou, nunca pelo nome da categoria: ele
  // pode cair na categoria do salário, e a categoria pode ser renomeada.
  // Nome VIVO: a configuração pode referenciar a categoria por ID, e comparar
  // com o rótulo guardado deixaria toda receita cair em "variável" depois de uma
  // renomeação no Actual — sem erro, só um card mentindo. Ver actual/categories.js.
  const recurringSet = new Set(resolveCategoryNames().recurringIncomeNames);
  let incomeRecurring = 0, incomeVariable = 0;
  for (const c of (report?.income?.categories ?? [])) {
    const received = c.received - (startingBalance.get(c.name) ?? 0);
    if (recurringSet.has(c.name)) incomeRecurring += received;
    else incomeVariable += received;
  }
  // Mês com dado (orçamento já existia) versus mês anterior ao orçamento. Fonte
  // única é a MESMA checagem da grade (`grade-historica.temDadoReport`), para o
  // gap dos gráficos não divergir do "—" das células. Sem isso, meses pré-
  // orçamento (janela de 12 rumo a ago/2026 inclui set–nov/2025) apareceriam
  // como R$ 0 em Receita × Despesa, como se tivesse havido um mês sem gasto.
  const { temDadoReport } = require('./grade-historica.js');
  return {
    month: monthStr,
    label: _monthLabel(monthStr),
    hasData: temDadoReport(report),
    incomeEffective,
    // Mês inteiro, com os descontos em folha; os percentuais seguem em `incomeEffective`.
    incomeTotal: receitaDoMes(report),
    incomeReceived: report?.income?.receivedRaw ?? report?.income?.received ?? 0,
    partial: !!report?.income?.partial,
    fixedSpent,
    fixedBudgeted,
    guiltFreeSpent,
    guiltFreeBudgeted,
    otherSpent,
    ..._contributionsSummary(report),
    incomeRecurring,
    incomeVariable,
    totalOperational,
    totalExpenses,
    savingsRate,
    savingsRateWithPayroll,
    leftInCash: _leftInCash(report),
    fixedRatioPct,
    fixedRatioMax,
    savingsRateTarget,
    budgetSemantics: report?.budgetSemantics || null,
    fixosGroups,
    guiltFreeGroups,
  };
}

/**
 * Resumo do mês com o saldo inicial de conta lido do banco, na janela do
 * realizado (no mês em andamento, até hoje). Mês sem categoria de receita não
 * tem o que descontar e não consulta.
 * @param {import('better-sqlite3').Database} db
 * @param {string} monthStr 'YYYY-MM'
 * @param {object|null} report  result of fetchMonthlySpendingReport
 * @returns {object}
 */
function _summarizeMonthFromDb(db, monthStr, report) {
  const startingBalance = report?.income?.categories?.length
    ? fetchStartingBalanceByCategory(db, monthWindow(monthStr, new Date()))
    : new Map();
  return _summarizeMonth(monthStr, report, startingBalance, require('./holerite.js').payslipStore.read());
}

/**
 * Returns a summary of the last n complete months.
 * @param {number} n
 * @param {string} [anchorMonth]
 * @returns {object[]}
 */
function fetchHistorico(n = 6, anchorMonth = _monthKey(new Date()), { budgetContextByMonth = null } = {}) {
  const { fetchMonthlySpendingReport } = require('./insights.js');
  const { withDb } = require('./db.js');
  return withDb(db => _lastNMonths(n, anchorMonth).map(m => {
    try { return _summarizeMonthFromDb(db, m, fetchMonthlySpendingReport(m, db, 0, {
      budgetSnapshot: budgetContextByMonth?.get?.(m) || budgetContextByMonth?.[m] || null,
    })); }
    catch { return _summarizeMonth(m, null); }
  }));
}

/** YYYYMMDD do 1º dia do mês seguinte a 'YYYY-MM': o corte exclusivo que fecha o mês.
 * @param {string} month */
function _closingCut(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  // `monthNumber` é 1-based e o construtor é 0-based: passar `monthNumber`
  // como índice já aponta para o mês SEGUINTE.
  return dates.abDateInt(new Date(year, monthNumber, 1));
}

/** YYYYMMDD do 1º dia de 'YYYY-MM': o corte que fecha o mês anterior.
 * @param {string} month */
function _openingCut(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return dates.abDateInt(new Date(year, monthNumber - 1, 1));
}

/**
 * Lê UMA vez o caixa em cada corte distinto da janela (n meses → n+1 cortes:
 * a abertura do primeiro mês e o fechamento de cada um). Grade e série de
 * caixa derivam daqui; antes cada uma relia os mesmos cortes. Falha de leitura
 * fica registrada por corte, para cada consumidor manter o seu tratamento.
 * @param {object} db
 * @param {string[]} months 'YYYY-MM' consecutivos
 * @returns {Map<number, {value: number}|{error: unknown}>}
 */
function _readCashClosings(db, months) {
  /** @type {Map<number, {value: number}|{error: unknown}>} */
  const closings = new Map();
  const cuts = months.length ? [_openingCut(months[0]), ...months.map(_closingCut)] : [];
  for (const cut of cuts) {
    if (closings.has(cut)) continue;
    try { closings.set(cut, { value: _fetchCashOpeningBalance(db, cut) }); }
    catch (error) { closings.set(cut, { error }); }
  }
  return closings;
}

/**
 * Variação do caixa no mês: o Caixa no fechamento dele menos o do anterior, a
 * partir dos mesmos fechamentos da linha Caixa no fechamento. Falha de leitura
 * de qualquer ponta é `null` — a linha Outras transferências da grade sai em "—".
 * @param {Map<number, {value: number}|{error: unknown}>} closings
 * @param {string} month 'YYYY-MM'
 * @returns {number|null} centavos, com sinal
 */
function _cashChangeInMonth(closings, month) {
  const end = closings.get(_closingCut(month));
  const start = closings.get(_openingCut(month));
  if (!end || !start || 'error' in end || 'error' in start) {
    const failed = end && 'error' in end ? end : start;
    warn(`⚠️  grade: variação do caixa de ${month} ilegível: ${errMsg(failed && 'error' in failed ? failed.error : 'sem leitura')}`);
    return null;
  }
  return end.value - start.value;
}

/**
 * Saldo inicial registra uma posição, não atividade do mês. Não pode iniciar
 * a série, mesmo quando caiu numa categoria de receita/despesa. O saldo segue
 * nos fechamentos e na abertura dos meses seguintes; empréstimos e demais
 * lançamentos reais continuam elegíveis, mesmo sem receita ou despesa.
 * @param {import('better-sqlite3').Database} db
 * @param {string} month
 * @returns {boolean}
 */
function _onlyStartingBalances(db, month) {
  const row = db.prepare(`
    SELECT COUNT(*) > 0
      AND MIN(CASE WHEN t.starting_balance_flag = 1 THEN 1 ELSE 0 END) = 1 AS onlyStarting
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 AND a.offbudget = 0 AND ${_brlAccountSql('a')}
      AND t.date >= ? AND t.date < ?
  `).get(_openingCut(month), _closingCut(month));
  return row.onlyStarting === 1;
}

/**
 * Resumo mensal E grade mês a mês, num passo só.
 *
 * Existe porque `fetchMonthlySpendingReport` é a fonte das DUAS saídas e é
 * caro: `fetchHistorico` já o chamava n vezes e descartava o nível de
 * categoria. Chamar as duas funções à parte dobraria o custo e — pior —
 * abriria espaço para as duas lerem janelas diferentes.
 *
 * `fetchHistorico` continua existindo e intacto: `actual/reports.js` o chama
 * com janela própria (13 meses, série de aportes do e-mail) e não quer a grade.
 *
 * Chama `insights.fetchMonthlySpendingReport` por acesso de propriedade (não
 * destructuring): os testes stubam a função atribuindo diretamente à
 * propriedade do módulo, e só um acesso de propriedade em runtime enxerga
 * esse stub.
 *
 * @param {number} [n]
 * @param {string} [anchorMonth] 'YYYY-MM'
 * @param {object} [db] handle SQLite pré-aberto — testes injetam `:memory:`
 * @returns {{meses: object[], grade: object, cashClosings: Map<number, any>,
 *   leituraFalhou: boolean}}
 *   `leituraFalhou`: algum relatório mensal ou corte de caixa não foi lido (não é mês sem dado).
 *   `cashClosings`: caixa lido em cada corte da janela, reaproveitável por
 *   `fetchCashBalanceHistory` (opção `closings`) sem reler.
 */
function fetchHistoricoCompleto(n = 6, anchorMonth = _monthKey(new Date()), db, { budgetContextByMonth = null } = {}) {
  const insights = require('./insights.js');
  const { buildHistoricalGrade, temDadoReport } = require('./grade-historica.js');
  const compute = (_db) => {
    const windowMonths = _lastNMonths(n, anchorMonth);
    const cashClosings = _readCashClosings(_db, windowMonths);
    let leituraFalhou = [...cashClosings.values()].some(entry => 'error' in entry);
    const monthReports = windowMonths.map(month => {
      let report = null;
      try { report = insights.fetchMonthlySpendingReport(month, _db, 0, {
        // O resumo e a grade leem só os grupos/totais do mês; o relatório por
        // conta (saldos, transações e parcelas) seria montado 12 vezes e
        // descartado aqui.
        includeAccounts: false,
        // O drill-down por categoria é do /api/plano; a grade e o resumo leem
        // só agregados. Sem isto a consulta histórica montava as transações de
        // até 12 meses para descartá-las em seguida.
        includeTransactions: false,
        budgetSnapshot: budgetContextByMonth?.get?.(month) || budgetContextByMonth?.[month] || null,
      }); }
      catch (error) {
        leituraFalhou = true;
        warn(`⚠️  grade: relatório de ${month} ilegível: ${errMsg(error)}`);
      }
      return {
        month,
        label: _monthLabel(month),
        report,
        cashChange: _cashChangeInMonth(cashClosings, month),
        // A grade Envelope needs the same canonical snapshot fields that the
        // monthly report aggregates. Keep the raw snapshot inside this local
        // handoff only; it never crosses the HTTP boundary.
        budgetSnapshot: budgetContextByMonth?.get?.(month) || budgetContextByMonth?.[month] || null,
      };
    });
    // `n` é o teto da janela, não uma afirmação de que todo esse período
    // existe no orçamento. Remove somente o prefixo anterior ao primeiro mês
    // vivo; lacunas internas e finais continuam na série para preservar a
    // continuidade temporal e a diferença entre ausência (`null`) e zero.
    // A variação medida do caixa também prova que o mês existe no orçamento:
    // um mês só com empréstimo/amortização não pode ser cortado da série.
    const firstAvailableIndex = monthReports.findIndex(
      ({ month, report, cashChange }) => temDadoReport(report, cashChange)
        && !_onlyStartingBalances(_db, month));
    const availableMonthReports = firstAvailableIndex === -1
      ? []
      : monthReports.slice(firstAvailableIndex);
    return {
      meses: availableMonthReports.map(m => _summarizeMonthFromDb(_db, m.month, m.report)),
      grade: buildHistoricalGrade(availableMonthReports),
      // Só viaja entre módulos Node (daemon → `fetchCashBalanceHistory`).
      cashClosings,
      leituraFalhou,
    };
  };
  return db ? compute(db) : withDb(compute);
}

/**
 * Saldo REAL da conta com `papel: reserva` no fechamento de cada mês da janela
 * — a linha "Reserva acumulada" da grade.
 *
 * Mesma janela (`_lastNMonths`) e mesmo corte exclusivo no 1º dia do mês
 * seguinte que `fetchCashBalanceHistory`. A primitiva
 * (`_fetchAccountBalanceByRole`) casa a conta por **ID**, nunca por nome — foi
 * uma renomeação de conta no app que ensinou isso.
 *
 * Conta não configurada devolve `null` por mês, não `0`: zero afirmaria uma
 * reserva vazia.
 *
 * @param {number} [n]
 * @param {string} [anchorMonth] 'YYYY-MM'
 * @param {object} [db]
 * @returns {Array<{month: string, label: string, saldo: number|null}>}
 */
function fetchReservaBalanceHistory(n = 6, anchorMonth = _monthKey(new Date()), db) {
  const { _fetchAccountBalanceByRole } = require('./position.js');
  const compute = (_db) => _lastNMonths(n, anchorMonth).map(month => {
    const [year, monthNumber] = month.split('-').map(Number);
    const nextMonthInt = dates.abDateInt(new Date(year, monthNumber, 1));
    return {
      month,
      label: _monthLabel(month),
      saldo: _fetchAccountBalanceByRole(_db, 'reserva', nextMonthInt),
    };
  });
  return db ? compute(db) : withDb(compute);
}

/**
 * Resumo Big-4 de um único mês (mesma forma de cada item de fetchHistorico).
 * @param {string} monthStr 'YYYY-MM'
 * @returns {object}
 */
function fetchMonthSummary(monthStr, { budgetSnapshot = null } = {}) {
  const { fetchMonthlySpendingReport } = require('./insights.js');
  const { withDb } = require('./db.js');
  return withDb(db => _summarizeMonthFromDb(
    db, monthStr, fetchMonthlySpendingReport(monthStr, db, 0, { budgetSnapshot }),
  ));
}

/**
 * Transferências do lado do orçamento, por categoria, nos últimos n meses fechados
 * — o card "Transferências" de Relatórios. Fonte: `fetchTransferRows`
 * (`actual/fluxo.js`), a mesma regra do "Transferências e empréstimos" do Fluxo:
 * transferência vinculada a conta fora do perímetro e lançamento em Xfers sem
 * vínculo. A transferência vinculada sem categoria de Xfers vira a fatia
 * "Transferência sem categoria", para o total do card fechar com o Fluxo.
 *
 * Até a v2.200.0 a soma pegava as categorias de Xfers em TODAS as contas,
 * inclusive off-budget: um aporte categorizado dos dois lados somava zero, e o
 * card divergia do Fluxo.
 * Cada categoria traz os dois sentidos, em centavos ≥ 0: `credit` entrou no caixa
 * (ex: empréstimo recebido), `debit` saiu (ex: transferência para a conta de
 * investimento). O líquido é `credit − debit`; só o líquido escondia o crédito de
 * uma renovação que quitou outro empréstimo no mesmo mês.
 * @param {number} n
 * @param {string} [anchorMonth]
 * @returns {Array<{month:string, label:string,
 *   byCategory:{[cat:string]:{credit:number, debit:number}}}>}
 */
function fetchXfersFlowHistory(n = 6, anchorMonth = _monthKey(new Date())) {
  return withDb(db => _lastNMonths(n, anchorMonth).map(monthStr => {
    const [year, month] = monthStr.split('-').map(Number);
    const from = dates.abDateInt(new Date(year, month - 1, 1));
    const to   = dates.abDateInt(new Date(year, month, 1));
    /** @type {Map<string, {credit: number, debit: number}>} */
    const byCategory = new Map();
    for (const row of fetchTransferRows(db, { from, to })) {
      const total = byCategory.get(row.category) ?? { credit: 0, debit: 0 };
      total.credit += row.credit;
      total.debit += row.debit;
      byCategory.set(row.category, total);
    }
    // Map evita que um nome herdado ("constructor", "__proto__") colida com o
    // protótipo do objeto; a conversão cria chaves próprias, inclusive para
    // "__proto__", sem perder o movimento do total.
    return { month: monthStr, label: _monthLabel(monthStr), byCategory: Object.fromEntries(byCategory) };
  }));
}

/**
 * Sorts and accumulates raw schedule rows into projection entries.
 * Within the same day, income is applied before expenses — every "quadro de
 * agendamento" lists the credit first on a same-day tie. This DOES change the
 * displayed `cumulative` for tied rows (income lands first, so the running
 * total is higher going into the expense) — accepted deliberately.
 *
 * The runway/liquidity-floor calculation (`_runway`/`_liquiditySnapshot` in
 * web/forecast.js) intentionally does NOT follow this — it re-sorts the same
 * rows itself, keeping expense-before-income, because that's the conservative
 * order that exposes the honest intra-day low for the "posso gastar hoje"
 * headline. The two orders diverging on a same-day tie is not a bug to fix —
 * see the comment there.
 *
 * @param {Array<{id?: string|null, name?: string|null, next_date?: number, _amount?: number|string,
 *                _actions?: string|null, catId?: string|null, date?: string, amount?: number,
 *                category?: string|null, group?: string|null, kind?: string, accountName?: string|null,
 *                scheduleId?: string|null, overdue?: boolean, originalDueDate?: string|null, parts?: object[]}>} rows
 *   `catId` já resolvido tem precedência sobre `_actions` — transações reais de data
 *   futura entram por aqui, sem regra de schedule para interpretar.
 * @param {{[catId:string]: {cat: string, grp: string}}} [catById]
 * @param {number} [saldoAbertura] Saldo em caixa (centavos) antes da 1ª ocorrência —
 *   sem isso o acumulado é só o líquido dos agendamentos, não um saldo projetado.
 */
function _buildProjecao(rows, catById = {}, saldoAbertura = 0) {
  const mapped = rows.map(r => {
    const catId = r.catId ?? scheduleCategory(r._actions);
    const cat = catId ? catById[catId] : null;
    const dateInt = r.next_date ?? dates.abDateInt(dates.parseIso(r.date));
    return {
      dateInt,
      date:     r.date ?? _abDateToIso(dateInt),
      name:     r.name || '',
      amount:   r.amount ?? _parseScheduleAmount(r._amount),
      id:       r.id || null,
      // catId além do nome: é a chave do cenário what-if da página de Projeção.
      catId:    catId ?? null,
      category: r.category ?? cat?.cat ?? null,
      group:    r.group ?? cat?.grp ?? null,
      kind: r.kind,
      accountName: r.accountName ?? null,
      scheduleId: r.scheduleId ?? null,
      overdue: r.overdue ?? false,
      originalDueDate: r.originalDueDate ?? null,
      parts: r.parts,
    };
  });
  // Stable sort: primary key = date, tie-break = income before expenses.
  mapped.sort((a, b) => {
    if (a.dateInt !== b.dateInt) return a.dateInt - b.dateInt;
    return (a.amount < 0 ? 1 : 0) - (b.amount < 0 ? 1 : 0);
  });
  let cumulative = saldoAbertura;
  return mapped.map(({ date, name, amount, id, catId, category, group,
    kind, accountName, scheduleId, overdue, originalDueDate, parts }) => {
    cumulative += amount;
    const result = { date, name, amount, cumulative, id, catId, category, group };
    if (kind !== undefined) {
      Object.assign(result, { kind, accountName, scheduleId, overdue, originalDueDate });
    }
    if (parts) Object.assign(result, { parts });
    return (/** @type {typeof result & Partial<Pick<typeof mapped[number],
     *   'kind' | 'accountName' | 'scheduleId' | 'overdue' | 'originalDueDate' | 'parts'>>} */ (result));
  });
}

/**
 * Categoria/grupo por id de categoria — não filtra ocultas: um schedule pode apontar
 * para uma categoria oculta e ainda queremos exibir o nome dela.
 * @param {object} db
 * @returns {{[catId:string]: {cat:string, grp:string, isIncome:number}}}
 */
function _fetchCatById(db) {
  const result = Object.fromEntries(db.prepare(`
    SELECT c.id, c.name AS cat, g.name AS grp, g.is_income AS isIncome
    FROM categories c
    JOIN category_groups g ON c.cat_group = g.id
    WHERE c.tombstone = 0 AND g.tombstone = 0
  `).all().map(c => [c.id, c]));
  for (const mapped of db.prepare(`
    SELECT cm.id, c.name AS cat, g.name AS grp, g.is_income AS isIncome
    FROM category_mapping cm
    JOIN categories c ON c.id = cm.transferId
    JOIN category_groups g ON g.id = c.cat_group
    WHERE c.tombstone = 0 AND g.tombstone = 0
  `).all()) {
    result[mapped.id] = mapped;
  }
  return result;
}

/**
 * Saldo em caixa (centavos) das contas on-budget em BRL, não encerradas — o
 * perímetro de `_fetchFinancialPosition`. Ponto de partida do acumulado
 * de fetchProjecaoCaixa: sem isso a coluna soma só o líquido dos agendamentos,
 * não um saldo projetado (ver _buildProjecao).
 *
 * `asOfInt` (exclusivo) é o que impede dupla contagem quando o consumidor também
 * projeta fluxo: sem corte, esta soma inclui o que já foi realizado no mês
 * corrente e as transações de data futura já lançadas — que o forecast projeta de
 * novo. Cada chamador passa o corte que casa com o próprio fluxo (ver
 * fetchProjecaoCaixa e daemon/pagedata.js).
 *
 * @param {object} db
 * @param {number} [asOfInt]  YYYYMMDD exclusivo — só transações com `date < asOfInt`.
 * @returns {number}
 */
function _fetchCashOpeningBalance(db, asOfInt) {
  if (asOfInt !== undefined) {
    return _fetchFinancialPosition(db, asOfInt).saldoTotal;
  }
  const bound = typeof asOfInt === 'number' ? 'AND t.date < ?' : '';
  const row = db.prepare(`
    SELECT COALESCE(SUM(t.amount), 0) AS balance
    FROM accounts a
    LEFT JOIN transactions t
      ON t.acct = a.id AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      ${bound}
    WHERE a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
      AND ${_brlAccountSql('a')}
  `).get(...(bound ? [asOfInt] : []));
  return row ? row.balance : 0;
}

/**
 * Saldo em caixa (centavos) — API pública de _fetchCashOpeningBalance.
 * Mesma fonte usada internamente por fetchProjecaoCaixa, exposta para o
 * chamador ancorar `shapeForecastForWeb` no mesmo número (daemon/pagedata.js).
 * @param {object} [db]  handle pré-aberto — testes injetam `:memory:`.
 * @param {number} [asOfInt]  YYYYMMDD exclusivo; sem ele, saldo vivo (todas as datas).
 * @returns {number}
 */
function fetchCashOpeningBalance(db, asOfInt) {
  return db
    ? _fetchCashOpeningBalance(db, asOfInt)
    : withDb(_db => _fetchCashOpeningBalance(_db, asOfInt));
}

/**
 * Saldo REAL das contas on-budget BRL no fechamento de cada um dos últimos n
 * meses — a série histórica que o card "Saldo acumulado" de Relatórios desenha.
 *
 * Duas escolhas que a implementação não pode perder:
 *
 * 1. **A janela é `_lastNMonths`, a MESMA de `fetchHistorico`.** Os cards da
 *    seção "Histórico · 12 meses fechados" precisam falar dos mesmos meses; duas
 *    janelas livres para divergir dariam dois períodos sob um rótulo só.
 *
 * 2. **O saldo é MEDIDO, não derivado das barras de receita−despesa.** O corte
 *    exclusivo no 1º dia do mês seguinte faz o último ponto desta série ser
 *    exatamente o `saldoBase` com que `daemon/pagedata.js` ancora a Projeção
 *    (`fetchCashOpeningBalance` no 1º do mês corrente) — as duas páginas emendam
 *    no mesmo centavo, sem reconciliação manual. Acumular
 *    `âncora + Σ(receita−despesa)` fecharia com o card ao lado, mas derivaria do
 *    extrato mês a mês, e cruzar o zero deixaria de significar caixa negativo de
 *    verdade — o mesmo motivo pelo qual a série do "Fluxo do mês" parte do saldo
 *    e não de zero.
 *
 * Perímetro e primitiva vêm de `_fetchCashOpeningBalance` → `_fetchFinancialPosition`
 * (contas `tombstone=0 AND closed=0 AND offbudget=0`, BRL), a mesma do forecast e
 * da timeline diária.
 *
 * @param {number} [n]
 * @param {string} [anchorMonth] 'YYYY-MM'
 * @param {object} [db] handle SQLite pré-aberto — testes injetam `:memory:`
 * @param {{closings?: Map<number, any>|null}} [opts] fechamentos já lidos por
 *   `fetchHistoricoCompleto`; sem eles, lê cada corte.
 * @returns {Array<{month: string, label: string, saldo: number}>} saldo em centavos
 */
function fetchCashBalanceHistory(n = 6, anchorMonth = _monthKey(new Date()), db, { closings = null } = {}) {
  const compute = (_db) => {
    const windowMonths = _lastNMonths(n, anchorMonth);
    // Corte já lido (grade) é reaproveitado; um ausente é lido agora. Falha
    // guardada é relançada: o chamador decide (a página esvazia o card).
    const read = closings ?? new Map();
    return windowMonths.map(month => {
      const cut = _closingCut(month);
      let entry = read.get(cut);
      if (!entry) {
        entry = { value: _fetchCashOpeningBalance(_db, cut) };
        read.set(cut, entry);
      }
      if ('error' in entry) throw entry.error;
      return { month, label: _monthLabel(month), saldo: entry.value };
    });
  };
  const covered = closings && _lastNMonths(n, anchorMonth).every(month => closings.has(_closingCut(month)));
  return db || covered ? compute(db) : withDb(compute);
}

/** Fração do saldo da conta (no fim do mês) a partir da qual um lançamento isolado
 * é tratado como acerto de saldo, não como deriva — ver regra 2b abaixo. */
const SETTLEMENT_SHARE = 0.2;

/** Prefixo do `financial_id` gravado pela importação do holerite (`actual/holerite-depositos.js`). */
const HOLERITE_MARK = 'holerite:';

/** Mediana inteira de uma lista de centavos. Lista vazia é 0 — conta sem
 * histórico não deriva, e devolver null obrigaria todo chamador a tratar. */
function _medianCents(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Insumos MEDIDOS da projeção de patrimônio: o saldo off-budget de partida e a
 * deriva mensal **intrínseca** de cada conta.
 *
 * O patrimônio é caixa on-budget + contas off-budget. A Projeção já projeta a
 * primeira metade (`cumulative`); esta função entrega a segunda.
 *
 * Quatro escolhas que a implementação não pode perder:
 *
 * 1. **A deriva é o delta NÃO-TRANSFERÊNCIA** (`transferred_id IS NULL`). É essa
 *    cláusula que separa o que muda o patrimônio (amortização de principal,
 *    rendimento, valorização) do que só o move de bolso (aporte, resgate). Sem
 *    ela, um aporte de R$ 1.000/mês viraria "rendimento" e a projeção contaria o
 *    mesmo dinheiro duas vezes — uma no caixa que ele deixou, outra aqui.
 *
 * 2. **Saldo inicial fica fora da deriva, mas dentro da âncora.** Contratar um
 *    empréstimo é evento, não tendência. A mediana neutraliza o caso de uma
 *    janela longa por acaso; numa janela curta, em que o saldo inicial é metade
 *    das observações, ela devolveria metade da dívida como deriva mensal. O
 *    filtro é explícito para não depender do tamanho da janela.
 *
 * 2b. **Acerto de saldo também é evento.** Lançamento comum que registra o saldo
 *    da conta (previdência, FGTS: o saldo do plano entra como movimento, não como
 *    saldo inicial) ficaria na mediana e, multiplicado por 12 meses, viraria
 *    milhões fictícios. Fica fora da deriva, mas dentro da âncora, todo
 *    lançamento não-transferência com |valor| ≥ 20% do saldo absoluto que a conta
 *    tinha ANTES dele (`SETTLEMENT_SHARE`). Rendimento e amortização mensais ficam
 *    muito abaixo disso; um acerto isolado é da ordem do próprio saldo. O mês
 *    sem outro movimento conta como delta zero (e a conta para de derivar).
 *    Dois ajustes evitam falso positivo: (a) o saldo de referência exclui o
 *    próprio lançamento; "anterior" é a data estritamente menor MAIS o saldo
 *    inicial lançado no mesmo dia (outros lançamentos do mesmo dia ficam de fora,
 *    pois não há ordem confiável entre eles) — conta sem saldo anterior (saldo inicial zero, primeiro
 *    depósito) não tem o que acertar e o depósito deriva; antes, o depósito valia
 *    100% do saldo que ele mesmo formava e a deriva ia a zero; (b) lançamento
 *    gerado pela importação do holerite (`financial_id` com prefixo `holerite:`)
 *    é depósito recorrente por definição e nunca é acerto.
 *
 * 3. **Mediana por conta, somada — nunca mediana do total.** Cada conta tem o seu
 *    evento isolado em mês diferente; agregando primeiro, um único lançamento
 *    contamina a mediana do conjunto inteiro.
 *
 * 3b. **A mediana começa na PRIMEIRA transação da conta** — mesma regra de
 *    `_buildCatData` (`actual/forecast.js`), e pelo mesmo motivo. Mês anterior à
 *    existência da conta no razão devolve delta zero, e esse zero não significa
 *    "não amortizou": significa "não havia conta". Com o orçamento mais novo que a
 *    janela de 12 meses, os zeros artificiais derrubam a amortização estimada do
 *    financiamento. Numa conta criada há poucos meses o erro é total: a mediana
 *    vira zero e a conta simplesmente para de derivar.
 *
 *    O que NÃO se porta de lá é o guarda de "regularidade" (`ativos/janela`, que
 *    troca mediana por run rate em categoria esporádica). Ele existe porque
 *    gasto é episódico — uma viagem por ano —, e amortização/rendimento não:
 *    são processos MENSAIS, que acontecem todo mês ou não acontecem. Com uma
 *    única observação, ela é a melhor estimativa que existe.
 *
 * 4. **Perímetro espelha `_fetchCashOpeningBalance` com `offbudget` invertido**,
 *    e usa o MESMO `_brlAccountSql` — as duas metades precisam concordar sobre o
 *    que é patrimônio, senão a Projeção e o Dashboard divergem sob um rótulo só.
 *    `isParent` fora da soma: com o pai, o split conta em dobro com os filhos.
 *
 * @param {number} anchorInt  YYYYMMDD exclusivo — o mesmo corte do `saldoBase`
 *   (1º dia do mês corrente), senão as duas metades ancoram em datas diferentes.
 * @param {number[]} histMonths  meses fechados no formato YYYYMM — o dialeto do
 *   forecast (`data.histMonths`), que é o único consumidor. Converter no call
 *   site só abriria espaço para um off-by-one.
 * @param {object} [db]  handle SQLite pré-aberto — testes injetam `:memory:`.
 * @returns {{anchor: number, drift: number,
 *   accounts: Array<{name: string, balance: number, drift: number}>}}
 */
function fetchOffBudgetProjectionInputs(anchorInt, histMonths, db) {
  const compute = (/** @type {any} */ _db) => {
    const accounts = _db.prepare(`
      SELECT a.id AS id, a.name AS name
      FROM accounts a
      WHERE a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 1
        AND ${_brlAccountSql('a')}
      ORDER BY a.name
    `).all();

    const balanceOf = _db.prepare(`
      SELECT COALESCE(SUM(t.amount), 0) AS balance
      FROM transactions t
      WHERE t.acct = ? AND t.tombstone = 0
        AND (t.isParent IS NULL OR t.isParent = 0)
        AND t.date < ?
    `);
    // Regra 2b em SQL: `prior` é o saldo da conta ANTES do lançamento (date < t.date),
    // nunca um saldo formado por ele mesmo; sem saldo anterior não há acerto. Do mesmo
    // dia entra só o saldo inicial (starting_balance_flag = 1): é determinístico (não
    // depende da ordem de outros lançamentos do dia) e o candidato nunca é saldo inicial.
    const intrinsicOf = _db.prepare(`
      SELECT COALESCE(SUM(m.amount), 0) AS delta
      FROM (
        SELECT t.amount AS amount, t.financial_id AS mark,
          (SELECT COALESCE(SUM(p.amount), 0) FROM transactions p
            WHERE p.acct = t.acct AND p.tombstone = 0
              AND (p.isParent IS NULL OR p.isParent = 0)
              AND (p.date < t.date
                OR (p.date = t.date AND p.starting_balance_flag = 1))) AS prior
        FROM transactions t
        WHERE t.acct = ? AND t.tombstone = 0
          AND (t.isParent IS NULL OR t.isParent = 0)
          AND t.transferred_id IS NULL
          AND (t.starting_balance_flag IS NULL OR t.starting_balance_flag = 0)
          AND t.date >= ? AND t.date < ?
      ) m
      WHERE COALESCE(m.mark, '') LIKE '${HOLERITE_MARK}%'
        OR m.prior = 0
        OR ABS(m.amount) < ABS(m.prior) * ${SETTLEMENT_SHARE}
    `);
    // Nascimento da conta no razão. Inclui o saldo inicial de propósito: ele não
    // é deriva (fica fora de `intrinsicOf`), mas É a data em que a conta passou
    // a existir, que é o que define o início da janela.
    const bornOf = _db.prepare(`
      SELECT MIN(t.date) AS first
      FROM transactions t
      WHERE t.acct = ? AND t.tombstone = 0
        AND (t.isParent IS NULL OR t.isParent = 0)
    `);

    const windows = (histMonths || []).map((ym) => {
      const year = Math.floor(ym / 100);
      const month = ym % 100;
      return [
        dates.abDateInt(new Date(year, month - 1, 1)),
        dates.abDateInt(new Date(year, month, 1)),
      ];
    });

    const rows = accounts.map((/** @type {{id: string, name: string}} */ a) => {
      const deltas = windows.map(([from, to]) => {
        return intrinsicOf.get(a.id, from, to).delta;
      });
      const born = bornOf.get(a.id).first;
      const activeIdx = born == null
        ? -1
        : windows.findIndex(([, to]) => born < to);
      return {
        name: a.name,
        balance: balanceOf.get(a.id, anchorInt).balance,
        drift: _medianCents(activeIdx >= 0 ? deltas.slice(activeIdx) : deltas),
      };
    });

    return {
      anchor: rows.reduce((/** @type {number} */ s, r) => s + r.balance, 0),
      drift:  rows.reduce((/** @type {number} */ s, r) => s + r.drift, 0),
      accounts: rows,
    };
  };
  return db ? compute(db) : withDb(compute);
}

/**
 * Known cash events from today through `today + days`, both inclusive. Combines
 * schedules and future-dated transactions under the same cash-boundary rules;
 * the cumulative starts from the real balance through today.
 * @param {number} days
 * @param {object} [db]  handle SQLite pré-aberto — testes injetam `:memory:`;
 *   sem isso, abre a base de produção via withDb.
 * @param {Date} [now]
 * @returns {Array<ReturnType<typeof _buildProjecao>[number] & {installment?: LinkedPurchaseInstallment}>}
 */
function fetchProjecaoCaixa(days = 60, db, now = new Date()) {
  const compute = (_db) => {
    const { withInstallments, installmentStamp } = require('./parcelas.js');
    // Marca antes da leitura da timeline: se um sync comitar na janela, o
    // índice do snapshot antigo não fica guardado sob a marca nova.
    const installmentsStamp = installmentStamp(_db);
    const todayInt = dates.abDateInt(now);
    const endInclusiveInt = dates.abDateInt(
      dates.parseIso(dates.addDays(dates.isoDate(now), days)));
    const { events, eventNames } = _fetchKnownCashTimeline(_db, { todayInt, endInclusiveInt });
    const nextDayInt = dates.abDateInt(
      dates.parseIso(dates.addDays(dates.isoDate(now), 1)));
    const accountNames = _fetchAccountNames(_db);
    const projecao = _buildProjecao(events.map(event => ({
      ...event,
      name: eventNames.get(event.id) || '',
      accountName: accountNames.get(event.account) || null,
    })), {}, _fetchCashOpeningBalance(_db, nextDayInt));
    // Parcela de cartão já lançada leva o parcelamento, como em Transações; o id
    // do agendamento nunca é id de transação, então só o lançamento futuro casa.
    const futuras = projecao.filter(p => p.kind === 'future-transaction');
    if (!futuras.length) return projecao;
    const comParcela = new Map(withInstallments(_db, futuras, installmentsStamp)
      .filter(p => p.installment).map(p => [p.id, p.installment]));
    return projecao.map(p => p.kind === 'future-transaction' && comParcela.has(p.id)
      ? { ...p, installment: comParcela.get(p.id) } : p);
  };
  return db ? compute(db) : /** @type {ReturnType<typeof compute>} */ (withDb(compute));
}

/**
 * Transações reais com data futura dentro da janela — parcelamentos e lançamentos
 * pós-datados que já estão na base. Não são agendamentos, então `_expandScheduleRows`
 * não as enxerga; sem elas a projeção de 60 dias perde saída de caixa já conhecida.
 *
 * Mesmo perímetro dos schedules em fetchProjecaoCaixa: conta on-budget BRL, sem
 * transferência (nativa via SAFE_TXN/`transfer_acct`, ou categoria do grupo Xfers).
 *
 * @param {object} db
 * @param {number} todayInt  YYYYMMDD de hoje (exclusivo — só datas futuras)
 * @param {number} endInt    YYYYMMDD do fim da janela (exclusivo, helper legado)
 * @param {{[catId:string]: {cat: string, grp: string}}} catById
 * @param {Array<{id?: string|null, next_date: number}>} occurrences  ocorrências que
 *   sobreviveram ao filtro de já-pago. Transação futura na mesma (schedule, data) de
 *   uma dessas seria o mesmo evento contado duas vezes — rede de segurança para
 *   quando a heurística de já-pago (`_fetchPaidOccurrenceKeys`, actual/cash-events.js) não casa.
 * @returns {Array<{id: null, name: string, next_date: number, _amount: number, catId: string|null}>}
 */
function _fetchFutureTxnRows(db, todayInt, endInt, catById, occurrences) {
  const rows = db.prepare(`
    SELECT t.id, t.date, t.amount, t.category, t.schedule,
           COALESCE(NULLIF(t.notes, ''), NULLIF(p.name, ''), '') AS name
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN payees p ON p.id = t.description AND p.tombstone = 0
    WHERE ${SAFE_TXN}
      AND a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
      AND ${_brlAccountSql('a')}
      AND p.transfer_acct IS NULL
      AND t.date > ? AND t.date < ?
    ORDER BY t.date
  `).all(todayInt, endInt);

  const scheduled = new Set(occurrences.map(o => `${o.id}:${o.next_date}`));
  return rows
    .filter(r => !isTransferGroup((catById[r.category] || {}).grp))
    .filter(r => !(r.schedule && scheduled.has(`${r.schedule}:${r.date}`)))
    .map(r => ({
      id: null,
      name: r.name || 'Lançamento futuro',
      next_date: r.date,
      _amount: r.amount,
      catId: r.category || null,
    }));
}

/**
 * Resolves category/group for a set of schedule rows via their `_actions` rule
 * ("set category"), keyed by schedule id.
 * @param {Array<{id:string, _actions?:string|null, _amount?:number|string}>} rows
 * @param {{[catId:string]: {cat:string, grp:string}}} catById
 * @returns {{[scheduleId:string]: {category:string|null, group:string|null}}}
 */
function _buildScheduleCategoryMap(rows, catById) {
  /** @type {{[scheduleId:string]: {category:string|null, group:string|null}}} */
  const result = {};
  for (const r of rows) {
    // Dividido: a linha leva a categoria da parte principal, como na linha do tempo.
    const catId = hasSplit(r._actions)
      ? mainPart(scheduleParts(r._actions, _parseScheduleAmount(r._amount)),
        part => isTransferGroup(catById[part.categoryId]?.grp)).categoryId
      : scheduleCategory(r._actions);
    const cat = catId ? catById[catId] : null;
    result[r.id] = { category: cat?.cat ?? null, group: cat?.grp ?? null };
  }
  return result;
}

/**
 * Category/group for every non-tombstoned schedule, keyed by schedule id — used to
 * enrich schedule lists fetched via the Actual SDK (which does not expose `_actions`).
 * @returns {{[scheduleId:string]: {category:string|null, group:string|null}}}
 */
function fetchScheduleCategories() {
  return withDb(db => {
    const rows = db.prepare(`SELECT id, _amount, _actions FROM v_schedules WHERE tombstone = 0`).all();
    return _buildScheduleCategoryMap(rows, _fetchCatById(db));
  });
}

/**
 * Nome VIVO da conta de cada schedule ativo, chaveado pelo id — irmão de
 * `fetchScheduleCategories` para quem precisa exibir onde o lançamento
 * agendado vai cair. A conta pode ser QUALQUER conta do orçamento (não só as
 * configuradas), então o nome sai da tabela, nunca da config; conta apagada
 * resolve para `null` em vez de sumir a chave e o schedule sem nome.
 * @returns {{[scheduleId:string]: {name:string|null}}}
 */
function fetchScheduleAccounts() {
  return withDb(db => {
    const rows = db.prepare(`
      SELECT s.id AS id, a.name AS name
      FROM v_schedules s
      LEFT JOIN accounts a ON a.id = s._account AND a.tombstone = 0
      WHERE s.tombstone = 0
    `).all();
    /** @type {{[scheduleId:string]: {name:string|null}}} */
    const result = {};
    for (const r of rows) result[r.id] = { name: r.name ?? null };
    return result;
  });
}

/**
 * Projeção mensal canônica do Calendário e do Fluxo do Dashboard: realizado BRL
 * + eventos conhecidos até o fim do mês.
 *
 * Quatro regras que a implementação não pode perder:
 *
 * 1. **Crédito em categoria de DESPESA é reembolso, não receita.** Rateio de
 *    churrasco e a parte do plano de saúde que outra pessoa paga abatem a
 *    despesa (`expense` é LÍQUIDA e `refund` guarda o abatido). Lançar em receita
 *    inflaria quanto se recebe; ignorar deixaria o dinheiro fora do Calendário e
 *    do Fluxo. Vale igual
 *    para o evento previsto positivo em categoria de despesa. O dia só com
 *    reembolso tem `expense` negativa.
 *
 * 2. **A linha do Fluxo é o SALDO MEDIDO; receita × despesa é outra leitura.**
 *    `cash` soma todo movimento do perímetro de `_fetchFinancialPosition` (o
 *    mesmo de `fetchCashOpeningBalance`), e `technical` é o que muda o saldo sem
 *    ser receita nem despesa: empréstimo recebido, amortização, aporte, PIX em
 *    Xfers sem vínculo. Acumular só `income − expense` errava o saldo em
 *    dezenas de milhares de reais. O RESULTADO, porém, é só `income − expense`:
 *    empréstimo recebido e devolvido, aporte e transferência entre contas
 *    próprias mudam o caixa, não o resultado. As colunas de receita e despesa
 *    seguem operacionais e a linha "Transferências" dá nome ao técnico.
 *
 * 3. **O previsto vem de `_fetchKnownCashTimeline`**, com a atribuição de
 *    pagamentos da página Agendamentos, vencidos em HOJE (`overdue`) e parcelas
 *    lançadas com data futura. Dashboard e Projeção mostram o mesmo previsto.
 *
 * 4. **Os totais (`actual`, `forecast`, `total`) separam receita e despesa
 *    operacionais, e o `net` é `income − expense`** — o "Mês à frente" lê
 *    `total.expense` como despesa projetada e `total.net` como o resultado, sem
 *    empréstimo nem aporte. `technical` fica disponível para o caixa do dia.
 *
 * 5. **Mês futuro não tem realizado.** O que já está lançado nele é lançamento
 *    futuro e entra como previsto, pelos mesmos eventos da regra 3; somar o
 *    razão do mês como "aconteceu" daria gasto a um mês que não começou.
 *    `scheduledBefore` é o que os agendamentos ainda movem ANTES do mês — o que
 *    falta ao razão para dar o saldo com que o mês deve abrir.
 *
 * @param {object} db
 * @param {string} month - 'YYYY-MM'
 * @param {Date} [now]
 * @returns {{actual:{income:number,expense:number,technical:number,net:number},
 * forecast:{income:number,expense:number,technical:number,net:number},
 * total:{income:number,expense:number,technical:number,net:number},
 * byDay:Map<number,{income:number,expense:number,
 *   actual:{income:number,expense:number,refund:number,technical:number},
 *   forecast:{income:number,expense:number,refund:number,overdue:number,technical:number}}>,
 * entradas:number,saidas:number,liquido:number,scheduledBefore:number}}
 */
function _fetchMonthlyProjection(db, month, now = new Date()) {
  const [year, monthNumber] = month.split('-').map(Number);
  const somInt = dates.abDateInt(new Date(year, monthNumber - 1, 1));
  const eomInt = dates.abDateInt(new Date(year, monthNumber, 0));
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const regime = monthRegime(month, currentMonth);
  const todayInt = Math.min(eomInt, dates.abDateInt(now));

  const byDay = new Map();
  const actual = regime === 'future'
    ? { income: 0, expense: 0, technical: 0, net: 0 }
    : _addActualByDay(db, byDay, somInt, regime === 'current' ? todayInt : eomInt);
  const { scheduledBefore, ...forecast } = regime === 'closed'
    ? { income: 0, expense: 0, technical: 0, net: 0, scheduledBefore: 0 }
    : _addForecastByDay(db, byDay, { somInt, eomInt, todayInt });

  const total = {
    income: actual.income + forecast.income,
    expense: actual.expense + forecast.expense,
    technical: actual.technical + forecast.technical,
    net: actual.net + forecast.net,
  };
  return {
    actual,
    forecast,
    total,
    byDay,
    entradas: total.income,
    saidas: total.expense,
    liquido: total.net,
    scheduledBefore,
  };
}

/** Dia vazio da projeção: realizado e previsto com o mesmo formato em todo dia. */
function _emptyProjectionDay() {
  return {
    income: 0, expense: 0,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
    forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
  };
}

/**
 * Realizado por dia (regras 1 e 2 de `_fetchMonthlyProjection`). Crédito sem
 * categoria fica fora de receita e despesa e cai em `technical`.
 * @param {object} db
 * @param {Map<number, any>} byDay
 * @param {number} somInt
 * @param {number} actualThroughInt
 * @returns {{income:number, expense:number, technical:number, net:number}}
 */
function _addActualByDay(db, byDay, somInt, actualThroughInt) {
  const throughDate = dates.parseAbDate(actualThroughInt);
  const to = dates.abDateInt(new Date(
    throughDate.getFullYear(), throughDate.getMonth(), throughDate.getDate() + 1));
  /** @type {Map<number, {receita:number, estorno:number, despesa:number, reembolso:number}>} */
  const flowByDate = new Map();
  for (const row of fetchFlowRows(db, { from: somInt, to })) {
    const day = flowByDate.get(row.date) || { receita: 0, estorno: 0, despesa: 0, reembolso: 0 };
    if (row.kind === 'receita') {
      day.receita += row.credit - row.debit;
      day.estorno += row.debit;
    } else {
      day.despesa += row.debit - row.credit;
      day.reembolso += row.credit;
    }
    flowByDate.set(row.date, day);
  }
  // Mesma data contábil e mesmo perímetro do saldo das contas. As pernas de
  // uma transferência interna se anulam naturalmente quando têm a mesma data;
  // em datas distintas cada uma precisa mover o caixa em seu próprio dia.
  // Neutralizar o par pelo mês inteiro reescreveria os saldos dos dias passados.
  const cashByDate = new Map(db.prepare(`
    SELECT t.date AS day, COALESCE(SUM(t.amount), 0) AS cash
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 AND a.closed = 0 AND a.offbudget = 0
      AND ${_brlAccountSql('a')}
      AND t.date >= ? AND t.date <= ?
    GROUP BY t.date
  `).all(somInt, actualThroughInt).map(row => [row.day, row.cash]));

  let income = 0, expense = 0, technical = 0;
  for (const date of new Set([...flowByDate.keys(), ...cashByDate.keys()])) {
    const flow = flowByDate.get(date) || { receita: 0, estorno: 0, despesa: 0, reembolso: 0 };
    const daily = _emptyProjectionDay();
    daily.income = flow.receita;
    daily.expense = flow.despesa;
    daily.actual = {
      income: flow.receita,
      expense: flow.despesa,
      refund: flow.reembolso,
      estorno: flow.estorno,
      technical: (cashByDate.get(date) || 0) - (flow.receita - flow.despesa),
    };
    byDay.set(date % 100, daily);
    income += flow.receita;
    expense += flow.despesa;
    technical += daily.actual.technical;
  }
  // O resultado é receita − despesa. Empréstimo recebido/devolvido e aporte
  // ficam no `technical` (caixa do dia), fora do resultado.
  return { income, expense, technical, net: income - expense };
}

/**
 * Previsto por dia do mês (regras 1–3 e 5 de `_fetchMonthlyProjection`). Os
 * eventos vêm de hoje até o fim do mês; num mês futuro os que caem antes dele
 * não entram em dia nenhum — só os de agendamento somam em `scheduledBefore`
 * (lançamento futuro já está no razão).
 * @param {object} db
 * @param {Map<number, any>} byDay
 * @param {{somInt:number, eomInt:number, todayInt:number}} window
 * @returns {{income:number, expense:number, technical:number, net:number, scheduledBefore:number}}
 */
function _addForecastByDay(db, byDay, { somInt, eomInt, todayInt }) {
  const { events } = _fetchKnownCashTimeline(db, { todayInt, endInclusiveInt: eomInt });
  const monthStart = dates.isoDate(dates.parseAbDate(somInt));
  let income = 0, expense = 0, technical = 0, scheduledBefore = 0;
  for (const event of _expandEventParts(events)) {
    const amount = event.amount;
    if (event.date < monthStart) {
      if (event.kind === 'schedule') scheduledBefore += amount;
      continue;
    }
    const day = Number(event.date.slice(8, 10));
    const daily = byDay.get(day) || _emptyProjectionDay();
    const part = daily.forecast;
    if (event.transfer) {
      part.technical += amount;
      technical += amount;
    } else if (amount > 0 && event.isIncome !== 1) {
      // Receita só com evidência de grupo de receita (`isIncome === 1`). Crédito
      // em despesa OU sem categoria é abatimento, a mesma natureza que
      // `fetchFlowRows` dá ao realizado — antes, o desconhecido virava receita.
      part.refund += amount;
      part.expense -= amount;
      daily.expense -= amount;
      expense -= amount;
    } else if (amount > 0) {
      part.income += amount;
      daily.income += amount;
      income += amount;
    } else if (event.isIncome === 1) {
      // Estorno previsto em categoria de receita abate a receita, como no realizado.
      part.estorno -= amount;
      part.income += amount;
      daily.income += amount;
      income += amount;
    } else {
      part.expense -= amount;
      daily.expense -= amount;
      expense -= amount;
      if (event.overdue) part.overdue -= amount;
    }
    byDay.set(day, daily);
  }
  return { income, expense, technical, net: income - expense, scheduledBefore };
}

/** @param {string} month */
function fetchMonthlyProjection(month) {
  return withDb(db => _fetchMonthlyProjection(db, month));
}

/**
 * Compatibilidade do endpoint legado: fora do mês corrente continua null;
 * no mês corrente devolve a projeção canônica (incluindo entradas/saídas/líquido).
 * @param {string} month
 */
function fetchProjecaoMes(month) {
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  if (month !== currentMonth) return null;
  return withDb(db => _fetchMonthlyProjection(db, month, now));
}

module.exports = {
  fetchHistorico, fetchHistoricoCompleto, fetchReservaBalanceHistory,
  fetchMonthSummary, fetchProjecaoCaixa, fetchKnownCashEvents, fetchAccountCashEvents,
  fetchPendingMonthSchedules, fetchOverdueSchedules, fetchTodaySchedules, fetchMonthlyProjection, fetchProjecaoMes,
  fetchScheduleCategories, fetchScheduleAccounts, fetchXfersFlowHistory, fetchCashOpeningBalance,
  fetchCashBalanceHistory, fetchOffBudgetProjectionInputs,
  _buildProjecao, _occurrencesInWindow, _expandScheduleRows, _buildScheduleCategoryMap,
  _fetchFutureTxnRows,
  _abDateToIso, _lastNMonths, _monthLabel, _summarizeMonth, _medianCents,
  _fetchMonthlyProjection,
};
