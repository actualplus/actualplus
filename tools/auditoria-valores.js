'use strict';
// @ts-check
// Auditoria "um assunto, um número": receita, despesa, entradas, saídas,
// transferências, aportes, pilares (% e R$), saldo de fim de mês, gasto do dia
// e da semana e a margem projetada do e-mail "Orçamento e projeção" calculados
// COMO CADA TELA E E-MAIL CALCULA, lado a lado, mês a mês. Um assunto com dois
// valores é divergência.
//
// Uso (só leitura — withDb abre o SQLite em readonly):
//   node tools/auditoria-valores.js [YYYY-MM inicial] [YYYY-MM final]
//   (default: janeiro do ano corrente até o mês corrente)
//
// Contra a produção, no servidor:
//   ssh deploy@example-host "cd /opt/actualplus && node tools/auditoria-valores.js"
//
// Sai com código 1 se algum assunto tiver dois números. PLAN.md de 2026-09-15.
//
// Regra de fidelidade: cada superfície é reproduzida com a MESMA função e o
// mesmo modelo de apresentação que a página usa, inclusive onde a página erra
// (Transações soma o futuro do mês corrente). Auditor que "corrige" a tela
// passaria verde sobre o bug que existe para pegar.

const A = require('../actual');
const { withDb } = require('../actual/db.js');
const { fetchFlowRows, summarizeFlows, monthWindow } = require('../actual/fluxo.js');
const { aporteAccountNames } = require('../actual/accounts.js');
const { PAGE_WINDOW } = require('../actual/forecast.js');
const TransacoesModel = require('../web/transacoes-model.js');
const RelatoriosModel = require('../web/relatorios-model.js');
const dates = require('../lib/dates.js');
const { nextMonth } = require('../lib/format-shared.js');
const { getTheme, balanceTotals, destinoSplit } = require('../email/theme.js');
const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildPeriodEmailDocument } = require('../email/period.js');
const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
const { big4Cfg } = require('../config/big4.js');

/** @param {number} value */
const reaisToCents = value => Math.round(value * 100);

/**
 * Valor em centavos que o e-mail IMPRIME numa linha do texto puro
 * ("Rótulo: −R$ 1.234,56."). A auditoria lê o que sai no e-mail, não o dado que o
 * alimenta: formatação que perde o sinal (o `fmt` absoluto) já divergiu calada.
 * @param {string} text @param {string} label @returns {number|null}
 */
function printedCents(text, label) {
  const line = text.split('\n').find(candidate => candidate.startsWith(`${label}:`));
  const match = line && line.slice(label.length + 1).match(/([+−-]?)R\$\s*([\d.]+,\d{2})/);
  if (!match) return null;
  const cents = Number(match[2].replace(/\./g, '').replace(',', ''));
  return match[1] === '−' || match[1] === '-' ? -cents : cents;
}

/**
 * Resultado do mês impresso como "Resultado do mês: R$ X." ou "Déficit do mês: R$ X." —
 * o sinal sai da palavra, porque um dos e-mails imprime o valor sem sinal.
 * @param {string} text @returns {number|null}
 */
function printedResult(text) {
  const surplus = printedCents(text, 'Resultado do mês');
  if (surplus != null) return Math.abs(surplus);
  const deficit = printedCents(text, 'Déficit do mês');
  return deficit == null ? null : -Math.abs(deficit);
}

/** @param {Array<{amount:number}>} rows */
const sumAmounts = rows => rows.reduce((total, row) => total + row.amount, 0);

/**
 * Soma realizado da timeline diária (Calendário e Fluxo).
 * @param {{days: any[]}} timeline
 */
function _timelineActual(timeline) {
  const total = { income: 0, expense: 0, refund: 0, technical: 0 };
  for (const day of timeline.days) {
    total.income += day.actual.income;
    total.expense += day.actual.expense;
    total.refund += day.actual.refund;
    total.technical += day.actual.technical;
  }
  return total;
}

/**
 * Relatórios: meses fechados só. `fetchHistoricoCompleto(1, mês)` devolve o
 * próprio mês quando ele já fechou — a mesma fonte do payload da página.
 * @param {string} month
 */
function _relatorios(month) {
  const { meses, grade } = A.fetchHistoricoCompleto(1, month);
  const raw = meses.find(m => m.month === month);
  if (!raw) return null;
  const [shaped] = RelatoriosModel.buildHistoryView({ meses: [raw] }).months;
  const gradeMonth = grade.months.find(m => m.month === month) || null;
  const [xfers] = A.fetchXfersFlowHistory(1, month);
  return { raw, shaped, gradeMonth, xfers };
}

/**
 * @param {string} month  'YYYY-MM'
 * @param {{now?: Date}} [opts]
 * @returns {Record<string, Record<string, number|null>>} assunto → superfície → centavos
 */
function auditMonth(month, { now = new Date() } = {}) {
  const [year, monthNumber] = month.split('-').map(Number);
  const isCurrent = month === dates.monthKey(now);
  const spending = A.fetchMonthlySpendingReport(month, undefined, 0, { budgetSnapshot: null });
  const expenseFlow = A.fetchExpenseFlowForMonth(month);
  const actual = _timelineActual(A.fetchDailyTimeline(month));
  const relatorios = isCurrent ? null : _relatorios(month);
  const names = aporteAccountNames();
  const executive = isCurrent ? null : A.fetchExecutiveReportData(year, monthNumber, {
    investmentAccountName: names.investmentName,
    savingsAccountName: names.savingsName,
  });
  const flows = withDb(db => summarizeFlows(fetchFlowRows(db, monthWindow(month, now))));
  const transactions = A.fetchMonthTransactions(month);
  // Mesmo `asOf` que a página passa: no mês corrente o total termina hoje (DV7).
  const transacoes = TransacoesModel.aggregate(transactions, { asOf: dates.isoDate(now) });
  // A página não imprime total de transferências, só a lista filtrada; a soma
  // comparável com o Fluxo é a do realizado — mesmo `asOf` dos totais.
  const transferRows = transactions.filter(t => t.date <= dates.isoDate(now)
    && TransacoesModel.matchesTransaction(t, { kind: 'xfer', scope: 'on', q: '', acct: '', cat: '' }));

  const receitaPlano = spending?.income?.received ?? null;
  const despesaPlano = spending?.expenses?.total ?? null;
  // As duas superfícies da manchete do mês: o Dashboard (e a página Mês, que
  // recebe a mesma summary no payload) e o cabeçalho do Destino. As colunas do
  // card seguem a base da summary (receita ajustada pela folha − despesas com
  // os descontos dela), então a auditoria lê o mesmo número que a tela mostra;
  // o fluxo do banco fica só como fallback de payload antigo.
  const allocation = spending
    ? A.buildAllocationSummary(spending, { isCurrentMonth: isCurrent }) : null;
  const mesResultado = allocation?.monthResult?.result
    ?? (expenseFlow ? expenseFlow.totals.income - expenseFlow.totals.expense : null);
  // E-mails do mês FECHADO, como saem no 1º dia útil: o Orçado vs Realizado e o
  // Executivo são montados de verdade e lidos pelo que imprimem. O resultado e
  // os saldos são só do Executivo; o Orçado imprime receita e realizado.
  const theme = getTheme();
  const spendingText = isCurrent ? null : buildMonthlySpendingDocument(spending).text;
  const executiveText = executive ? buildExecutiveEmailDocument(executive, theme).text : null;
  const spendingBalances = balanceTotals(spending?.accounts?.onBudget);
  const executiveBalances = executive ? balanceTotals(executive.accountBalances) : null;
  // Diário, semanal e Agenda leem os saldos de hoje pela mesma consulta (reports.js);
  // a página Contas do mês corrente é o relatório de contas do mesmo mês.
  const todayBalances = isCurrent ? balanceTotals(A.fetchMorningBriefingData([]).accountBalances) : null;
  return {
    receita: {
      'Plano / Dashboard': receitaPlano,
      'Relatórios · barra': relatorios ? reaisToCents(relatorios.shaped.incomeTotalReais) : null,
      'Relatórios · grade': relatorios?.gradeMonth?.receita ?? null,
      'Dashboard · Para onde foi': allocation?.monthResult?.income ?? expenseFlow.totals.income,
      'Dashboard · Calendário e Fluxo': actual.income,
      'E-mail Executivo': executive?.receita.total ?? null,
      'E-mail Executivo · impresso': executiveText ? printedCents(executiveText, 'Receita') : null,
      'E-mail Orçado vs Realizado · impresso': spendingText ? printedCents(spendingText, 'Receita recebida') : null,
    },
    despesa: {
      'Plano / Dashboard': despesaPlano,
      'Relatórios · barra': relatorios ? reaisToCents(relatorios.shaped.expenseReais) : null,
      'Relatórios · grade': relatorios?.gradeMonth?.despesa ?? null,
      'Dashboard · Para onde foi': allocation?.monthResult?.expense ?? expenseFlow.totals.expense,
      'Dashboard · Calendário e Fluxo': actual.expense,
      'E-mail Executivo e diário/semanal': executive?.despesas.operationalTotal ?? null,
      'E-mail Executivo · impresso': executiveText ? printedCents(executiveText, 'Despesas') : null,
      'E-mail Executivo · Destino': executive ? destinoSplit(executive.despesas.byGroup).net : null,
      'E-mail Orçado vs Realizado · impresso': spendingText ? printedCents(spendingText, 'Realizado') : null,
    },
    resultado: {
      'Plano / Dashboard': receitaPlano == null || despesaPlano == null ? null : receitaPlano - despesaPlano,
      'Dashboard · resultado do mês': allocation?.monthResult?.result ?? null,
      'Mês · resultado do mês': mesResultado,
      'Dashboard · Calendário e Fluxo': actual.income - actual.expense,
      'Transações · entradas − saídas': transacoes.net,
      'E-mail Executivo · impresso': executiveText ? printedResult(executiveText) : null,
    },
    contas: {
      'Contas (página)': spendingBalances?.onBudgetTotal ?? null,
      'E-mail Executivo': executiveBalances?.onBudgetTotal ?? null,
      'E-mails diário, semanal e Agenda': todayBalances?.onBudgetTotal ?? null,
    },
    cartoes: {
      'Contas (página)': spendingBalances?.cardsTotal ?? null,
      'E-mail Executivo': executiveBalances?.cardsTotal ?? null,
      'E-mails diário, semanal e Agenda': todayBalances?.cardsTotal ?? null,
    },
    entradas: {
      'Transações': transacoes.totalIn,
      'fonte única (receita + estorno + reembolso)': flows.receita + flows.estorno + flows.reembolso,
    },
    saidas: {
      'Transações': 0 - transacoes.totalOut,
      'fonte única (despesa bruta + estorno)': flows.despesaBruta + flows.estorno,
    },
    transferencias: {
      'Relatórios · card Transferências': relatorios
        ? Object.values(relatorios.xfers.byCategory)
          .reduce((total, flow) => total + flow.credit - flow.debit, 0)
        : null,
      // A grade separa o aporte (Aportes líquidos, positivo) do resto (Outras
      // transferências); o card soma os dois com o sinal do caixa.
      'Relatórios · grade · Outras transferências − Aportes líquidos':
        relatorios?.gradeMonth?.transferencias == null ? null
          : relatorios.gradeMonth.transferencias - relatorios.gradeMonth.aportes,
      'Dashboard · Fluxo': actual.technical,
      'Transações · filtro Transferências': sumAmounts(transferRows),
    },
    // Corte "Por pilar" do "Para onde foi o dinheiro" × pilares do Plano Consciente.
    fixos: {
      'Plano': spending?.expenses?.fixed ?? null,
      'Dashboard · Para onde foi': expenseFlow.pillars?.fixed.total ?? null,
    },
    'gasto livre': {
      'Plano': spending?.expenses?.guiltFree ?? null,
      'Dashboard · Para onde foi': expenseFlow.pillars?.guiltFree.total ?? null,
    },
    outros: {
      'Plano': spending?.expenses?.other ?? null,
      'Dashboard · Para onde foi': expenseFlow.pillars?.other.total ?? null,
    },
    aportes: {
      'Plano': spending ? (spending.investimento?.spent ?? 0) + (spending.reserva?.spent ?? 0) : null,
      'Relatórios · grade': relatorios?.gradeMonth?.aportes ?? null,
      'E-mail Executivo': executive ? executive.investimentos.net + executive.economias.net : null,
      'Projeção · realizado do mês': isCurrent ? _forecastRealizedAportes() : null,
    },
  };
}

/**
 * Aporte já realizado no mês em andamento, como a grade da Projeção o soma
 * (`curMoRealized` das categorias de Investimentos e Reserva).
 * @returns {number}
 */
function _forecastRealizedAportes() {
  const data = A.fetchBudgetForecastData(PAGE_WINDOW);
  return (data.investSavCats || [])
    .reduce((sum, c) => sum + (data.catData[c.id]?.curMoRealized || 0), 0);
}

/**
 * Gasto da semana do e-mail semanal: o que ele imprime, o total do dado, o total
 * líquido do Destino e a fonte única no MESMO intervalo — e o período que o
 * título anuncia contra o intervalo que a consulta usa.
 * @param {string} endDate  'YYYY-MM-DD', fim exclusivo (como fetchWeeklyReportData)
 */
function auditWeek(endDate) {
  const data = A.fetchWeeklyReportData(endDate, null);
  const document = buildPeriodEmailDocument({ data, theme: getTheme(), variant: 'weekly' });
  const from = Number(data.startDate.replaceAll('-', ''));
  const to = Number(data.endDate.replaceAll('-', ''));
  const flows = withDb(db => summarizeFlows(fetchFlowRows(db, { from, to })));
  return {
    'gasto da semana': {
      'E-mail semanal · impresso': printedCents(document.text, 'Gasto da semana'),
      'E-mail semanal · dado': data.total,
      'E-mail semanal · Destino': destinoSplit(data.byGroup).net,
      'fonte única (despesa)': flows.despesa,
    },
  };
}

/**
 * Gasto do dia do e-mail "Resumo diário": o que ele imprime, o total do dado e
 * a fonte única no MESMO dia. Espelha `auditWeek` no regime de um dia.
 * @param {string} date 'YYYY-MM-DD'
 */
function auditDay(date) {
  const data = A.fetchDailyReportData(date, null);
  const document = buildPeriodEmailDocument({ data, theme: getTheme(), variant: 'daily' });
  const from = dates.abDateInt(dates.parseIso(date));
  const to = dates.abDateInt(dates.parseIso(dates.addDays(date, 1)));
  const flows = withDb(db => summarizeFlows(fetchFlowRows(db, { from, to })));
  return {
    'gasto do dia': {
      'E-mail diário · impresso': printedCents(document.text, 'Gasto de hoje'),
      'E-mail diário · dado': data.total,
      'fonte única (despesa)': flows.despesa,
    },
  };
}

const PILLAR_SUBJECTS = [
  ['fixos %', 'fixed'], ['gasto livre %', 'guiltFree'], ['investimentos %', 'investment'], ['reserva %', 'savings'],
];

/** Alvo dos pilares de aporte, em centavos: o maior entre o piso e o agendado. */
const APORTE_TARGET_SUBJECTS = [
  ['alvo de investimentos R$', 'investment', 'investimento'], ['alvo da reserva R$', 'savings', 'reserva'],
];

/**
 * Percentual de cada pilar num mês FECHADO: Orçado vs Realizado e página Plano
 * (`fetchMonthlySpendingReport().pillars`), histórico do e-mail Big 4 e o Big 4 do
 * Executivo (`checkBig4ForPrevMonth`, só para o mês anterior a `now`). Valores em
 * pontos percentuais inteiros.
 * @param {string} month @param {{now?: Date, big4History?: any}} [opts]
 */
async function auditPillars(month, { now = new Date(), big4History = null } = {}) {
  const spending = A.fetchMonthlySpendingReport(month, undefined, 0, { budgetSnapshot: null });
  const history = big4History || await A.fetchBig4History(12, big4Cfg(), { includeCurrentMonth: false });
  const [year, monthNumber] = month.split('-').map(Number);
  const fromHistory = history.history.find(entry => entry.year === year && entry.month === monthNumber) || null;
  const isPrevMonth = month === dates.monthKey(dates.monthsAgo(now, 1));
  const executiveBig4 = isPrevMonth ? A.checkBig4ForPrevMonth(big4Cfg()) : null;
  const resolved = executiveBig4 && typeof executiveBig4.then === 'function' ? await executiveBig4 : executiveBig4;
  /** @type {Record<string, Record<string, number|null>>} */
  const audit = {};
  for (const [subject, key] of PILLAR_SUBJECTS) {
    audit[subject] = {
      'Orçado vs Realizado / Plano': spending.pillars?.[key]?.pct ?? null,
      'E-mail Big 4 · histórico': fromHistory?.[key]?.pct ?? null,
      'E-mail Executivo · Big 4': resolved?.[key]?.pct ?? null,
    };
    // O mesmo pilar em REAIS: o e-mail e o Executivo imprimem `R$ X` ao lado do
    // `%`, e o `%` bater não garante o valor absoluto (bases e arredondamentos
    // diferentes). Mês fechado é o mesmo período nas três superfícies.
    audit[subject.replace(' %', ' R$')] = {
      'Orçado vs Realizado / Plano': spending.pillars?.[key]?.amount ?? null,
      'E-mail Big 4 · histórico': fromHistory?.[key]?.amount ?? null,
      'E-mail Executivo · Big 4': resolved?.[key]?.amount ?? null,
    };
  }
  for (const [subject, key, zone] of APORTE_TARGET_SUBJECTS) {
    audit[subject] = {
      'Orçado vs Realizado / Plano': spending[zone]?.evaluation?.targetAmount ?? null,
      'E-mail Big 4 · histórico': fromHistory?.[key]?.targetAmount ?? null,
      'E-mail Executivo · Big 4': resolved?.[key]?.targetAmount ?? null,
    };
  }
  return audit;
}

/**
 * Percentuais dos pilares no MÊS EM ANDAMENTO: o mesmo número no scorecard do
 * Plano (relatório), no e-mail semanal (Plano Consciente) e no gráfico "Evolução
 * do plano". Os três têm de usar a MESMA receita de referência (mediana dos meses
 * fechados) — em 17/09/2026 o scorecard usava a projetada e a mesma página
 * mostrava 35% e 43% para setembro.
 * @param {{now?: Date}} [opts]
 */
async function auditCurrentPillars({ now = new Date() } = {}) {
  const month = dates.monthKey(now);
  const cfg = big4Cfg();
  const spending = A.fetchMonthlySpendingReport(month, undefined, 0, { budgetSnapshot: null });
  const snapshot = A.fetchCurrentMonthBig4Snapshot(cfg, { referenceDate: now });
  const history = await A.fetchBig4History(1, cfg, { includeCurrentMonth: true, referenceDate: now });
  const chart = history.history.at(-1) || null;
  /** @type {Record<string, Record<string, number|null>>} */
  const audit = {};
  for (const [subject, key] of PILLAR_SUBJECTS) {
    audit[subject] = {
      'Plano · scorecard': spending.pillars?.[key]?.pct ?? null,
      'E-mail semanal · Plano Consciente': snapshot?.[key]?.pct ?? null,
      'Plano · Evolução do plano': chart?.[key]?.pct ?? null,
    };
  }
  // O alvo de aporte que o Plano cobra é o que a folga diária reserva.
  const goals = A.dailyBudgetGoals(spending);
  const reservado = { investimento: goals.investmentGoal, reserva: goals.savingsGoal };
  for (const [subject, key, zone] of APORTE_TARGET_SUBJECTS) {
    audit[subject] = {
      'Plano · scorecard': spending[zone]?.evaluation?.targetAmount ?? null,
      'E-mail semanal · Plano Consciente': snapshot?.[key]?.targetAmount ?? null,
      'Plano · Evolução do plano': chart?.[key]?.targetAmount ?? null,
      'Dashboard · folga diária': reservado[zone] ?? null,
    };
  }
  return audit;
}

/**
 * E-mail "Orçamento e projeção" × página Projeção: os KPIs que o e-mail anuncia
 * (a manchete "Margem projetada" e a linha dos próximos meses) contra o MESMO
 * `fetchBudgetForecastData` depois de `shapeForecastForWeb`. O e-mail nunca vê o
 * shape — ele monta os meses por conta própria —, então é aqui que uma
 * divergência de soma apareceria.
 *
 * @param {{now?: Date}} [opts]
 */
async function auditForecast({ now = new Date() } = {}) {
  const forecastOpts = PAGE_WINDOW;
  let data = A.fetchBudgetForecastData(forecastOpts);
  const months = [...new Set(data.budgetContextMonths
    || [...(data.histMonths || []), ...(data.fcMonths || [])])]
    .map(ym => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`);
  try {
    const context = await A.loadBudgetContext(months.length ? months : [dates.monthKey(now)]);
    data = A.fetchBudgetForecastData({
      ...forecastOpts,
      budgetMode: context.mode,
      budgetContextByMonth: context.snapshots,
    });
  } catch { /* funding indisponível: os dois lados veem o mesmo estado */ }
  const document = buildBudgetForecastDocument(data, { publicUrl: '' });
  const primeiroDoMes = dates.abDateInt(new Date(now.getFullYear(), now.getMonth(), 1));
  let saldoBase = 0;
  try { saldoBase = A.fetchCashOpeningBalance(undefined, primeiroDoMes); }
  catch { saldoBase = 0; }
  const shaped = A.shapeForecastForWeb(data, big4Cfg(), saldoBase, saldoBase);
  // A manchete do e-mail é o resultado do período: a soma do Não alocado da
  // grade. `saldo12m` é o Caixa, que também carrega as Transferências.
  const pageMargin = shaped.months.length
    ? shaped.months.slice(shaped.inicioTotais).reduce((sum, month) => sum + month.saldo, 0)
    : null;
  return {
    'margem projetada (12 meses completos)': {
      'E-mail Orçamento e projeção · impresso': printedCents(document.text, 'Margem projetada'),
      'Projeção · Σ Não alocado': pageMargin,
    },
  };
}

/**
 * Assuntos com mais de um valor entre as superfícies que o mostram.
 * @param {Record<string, Record<string, number|null>>} audit
 * @returns {string[]}
 */
function findDivergences(audit) {
  return Object.entries(audit)
    .filter(([, surfaces]) => new Set(Object.values(surfaces).filter(v => v != null)).size > 1)
    .map(([subject]) => subject);
}

/** @param {string} from @param {string} to @returns {string[]} */
function monthRange(from, to) {
  const months = [];
  for (let month = from; month <= to; month = nextMonth(month)) months.push(month);
  return months;
}

/** @param {number|null} cents */
function _brl(cents) {
  if (cents == null) return '—';
  return (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Saldo bancário de hoje e saídas até a véspera do salário, como a folga do
 * Dashboard e a visão "Saldo bancário" dos 60 dias da Projeção os mostram. A
 * folga troca o agendamento de aporte do mês pela meta reservada; antes dessa
 * troca, o que sai até a véspera é o mesmo número nas duas telas.
 * @param {{now?: Date}} [opts]
 */
function auditCashHorizon({ now = new Date() } = {}) {
  const { accountCash } = require('../web/liquidez-model.js');
  const month = dates.monthKey(now);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const position = A.fetchFinancialPosition(dates.abDateInt(tomorrow));
  const cash = A.fetchAccountCash(position, now);
  const spending = A.fetchMonthlySpendingReport(month, undefined,
    A.sumScheduledIncome(A.fetchPendingMonthSchedules(undefined, now)), { budgetSnapshot: null });
  const goals = A.dailyBudgetGoals(spending);
  const folga = A.computeDailyBudgetTracking({ cash, goals }, now);
  // A folga corta na véspera do salário; a comparação com a Projeção usa o
  // mesmo último dia incluído.
  const view = accountCash({ ...cash, end: folga.horizonEnd });
  const aporteIds = new Set([goals.aporteCategoryIds.investment, goals.aporteCategoryIds.savings].flat().filter(Boolean));
  const saidas = view.bank.own.points.filter(row => row.amount < 0 && !row.off && !row.late);
  const aportesDoMes = saidas.filter(row => aporteIds.has(row.categoryId) && row.date.slice(0, 7) === month);
  return {
    'saldo bancário hoje': {
      'Dashboard · folga (dinheiro considerado)': folga.components.bankBalance,
      'Projeção · saldo bancário (parte de)': view.bank.opening,
      'Segurança · caixa da liquidez': position.caixa,
    },
    'saídas até o salário': {
      // Com o salário do ciclo pendente o aporte agendado do mês já está em
      // `commitments`; com ele recebido, a folga o deixa na reserva (meta) e
      // não como compromisso — só aí ele é somado a parte.
      'Dashboard · folga (compromissos + faturas + aporte agendado do mês)':
        folga.components.commitments + folga.components.bills
        - (folga.salaryCredited ? sumAmounts(aportesDoMes) : 0),
      'Projeção · saldo bancário (linhas de saída)': -sumAmounts(saidas),
    },
  };
}

async function main() {
  const now = new Date();
  const current = dates.monthKey(now);
  const [from = `${now.getFullYear()}-01`, to = current] = process.argv.slice(2);
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) {
    console.error('Uso: node tools/auditoria-valores.js [YYYY-MM inicial] [YYYY-MM final]');
    process.exitCode = 2;
    return;
  }
  let divergent = 0;
  const big4History = await A.fetchBig4History(12, big4Cfg(), { includeCurrentMonth: false });
  for (const month of monthRange(from, to)) {
    const audit = auditMonth(month, { now });
    const divergences = findDivergences(audit);
    divergent += divergences.length;
    console.log(`\n${month}${month === current ? ' (mês corrente, até hoje)' : ''}`);
    for (const [subject, surfaces] of Object.entries(audit)) {
      const mark = divergences.includes(subject) ? '✗' : '✓';
      const cells = Object.entries(surfaces)
        .filter(([, value]) => value != null)
        .map(([surface, value]) => `${surface} ${_brl(value)}`);
      console.log(`  ${mark} ${subject.padEnd(15)} ${cells.join(' · ')}`);
    }
    if (month === current) continue;
    const pillars = await auditPillars(month, { now, big4History });
    const pillarDivergences = findDivergences(pillars);
    divergent += pillarDivergences.length;
    for (const [subject, surfaces] of Object.entries(pillars)) {
      const isMoney = subject.endsWith('R$');
      const cells = Object.entries(surfaces).filter(([, value]) => value != null)
        .map(([surface, value]) => `${surface} ${isMoney ? _brl(value) : `${value}%`}`);
      if (cells.length > 0) console.log(`  ${pillarDivergences.includes(subject) ? '✗' : '✓'} ${subject.padEnd(15)} ${cells.join(' · ')}`);
    }
  }
  const horizon = auditCashHorizon({ now });
  const horizonDivergences = findDivergences(horizon);
  divergent += horizonDivergences.length;
  console.log('\nfim do mês corrente');
  for (const [subject, surfaces] of Object.entries(horizon)) {
    const cells = Object.entries(surfaces).map(([surface, value]) => `${surface} ${_brl(value)}`);
    console.log(`  ${horizonDivergences.includes(subject) ? '✗' : '✓'} ${subject.padEnd(15)} ${cells.join(' · ')}`);
  }
  const currentPillars = await auditCurrentPillars({ now });
  const currentPillarDivergences = findDivergences(currentPillars);
  divergent += currentPillarDivergences.length;
  console.log(`${current} — pilares`);
  for (const [subject, surfaces] of Object.entries(currentPillars)) {
    const isMoney = subject.endsWith('R$');
    const cells = Object.entries(surfaces).filter(([, value]) => value != null)
      .map(([surface, value]) => `${surface} ${isMoney ? _brl(value) : `${value}%`}`);
    if (cells.length > 0) console.log(`  ${currentPillarDivergences.includes(subject) ? '✗' : '✓'} ${subject.padEnd(15)} ${cells.join(' · ')}`);
  }
  const week = auditWeek(dates.isoDate(now));
  const weekDivergences = findDivergences(week);
  divergent += weekDivergences.length;
  console.log('\nsemana terminando hoje');
  for (const [subject, surfaces] of Object.entries(week)) {
    const cells = Object.entries(surfaces).map(([surface, value]) => `${surface} ${_brl(value)}`);
    console.log(`  ${weekDivergences.includes(subject) ? '✗' : '✓'} ${subject.padEnd(15)} ${cells.join(' · ')}`);
  }
  const forecast = await auditForecast({ now });
  const forecastDivergences = findDivergences(forecast);
  divergent += forecastDivergences.length;
  console.log('\nOrçamento e projeção');
  for (const [subject, surfaces] of Object.entries(forecast)) {
    const cells = Object.entries(surfaces).map(([surface, value]) => `${surface} ${_brl(value)}`);
    console.log(`  ${forecastDivergences.includes(subject) ? '✗' : '✓'} ${subject.padEnd(15)} ${cells.join(' · ')}`);
  }
  const day = auditDay(dates.isoDate(now));
  const dayDivergences = findDivergences(day);
  divergent += dayDivergences.length;
  console.log('\nhoje');
  for (const [subject, surfaces] of Object.entries(day)) {
    const cells = Object.entries(surfaces).map(([surface, value]) => `${surface} ${_brl(value)}`);
    console.log(`  ${dayDivergences.includes(subject) ? '✗' : '✓'} ${subject.padEnd(15)} ${cells.join(' · ')}`);
  }
  console.log(divergent ? `\n${divergent} assunto(s) com dois números.` : '\nUm número por assunto em todos os meses.');
  process.exitCode = divergent ? 1 : 0;
  // `auditForecast` abre a conexão do SDK com o Actual e ela mantém o event loop
  // vivo — sem isto o processo fica pendurado depois de imprimir. O `write` vazio
  // com callback espera o stdout drenar antes do `exit`.
  process.stdout.write('', () => process.exit(divergent ? 1 : 0));
}

if (require.main === module) {
  main().catch(error => { console.error(error); process.exitCode = 2; });
}

module.exports = { auditMonth, auditDay, auditWeek, auditPillars, auditCurrentPillars, auditForecast, auditCashHorizon, findDivergences, monthRange, printedCents, printedResult };
