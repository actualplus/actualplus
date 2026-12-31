// @ts-check
'use strict';
// pagedata.js — builders de payload JSON por página do frontend web.
// Só montagem de dados: chama funções de actual/* e devolve objetos
// JSON-serializáveis (valores em centavos inteiros). Zero computação de
// domínio aqui — regra de modularização do projeto (ver CLAUDE.md).

const config = require('../config/config.js');
const { llmConfigured } = require('../integrations/llm/providers.js');
const { big4Cfg } = require('../config/big4.js');
const { WARN_MARGIN_PP } = require('../actual/plano.js');
const { aporteAccountNames } = require('../actual/accounts.js');
const { resolveFinancialProfiles, publicFinancialProfile } = require('../actual/financial-profile.js');
const { financialProfileStore } = require('../actual/financial-profile-store.js');
const { billsStore } = require('../actual/bills-store.js');
const { scheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');
const { latestBillBalance } = require('../actual/bills.js');
const { billsFor } = require('../actual/card-numbers-live.js');
const { buildCardNumbers } = require('../actual/card-numbers.js');
const { investmentsStore } = require('../actual/investments-store.js');
const { buildInvestmentsViewLive, publicInvestmentAccountView } = require('../actual/investments.js');
const { resolvePluggyItems } = require('../pluggy/items.js');
const { agruparItens, itensDistintos, itensParaVinculo, nomeDeExibicao } = require('../pluggy/conexoes.js');
const { warn, errMsg, loadState, isUSDAccount, historicalTotalNetWorth, todayStr, scheduleDisplayCategory, loadPreferences } = require('../lib/utils.js');
const { nextMonth, monthRegime } = require('../lib/format-shared.js');
const dates = require('../lib/dates.js');
const { netWorthEntrants } = require('../lib/patrimonio-entradas.js');
const { feriadosStore } = require('../lib/feriados.js');
const { creditEnd: creditEndOf, cashOutlook, accountCash: accountCashView } = require('../web/liquidez-model.js');
const { getDailyQuoteFacts } = require('../email/quotes.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { alertasFacts, recentTransactions } = require('../web/dashboard-model.js');

/** Lê o cache de perfis Open Finance e resolve pelos IDs das contas presentes
 * na página, mapeados para a forma sanitizada (`publicFinancialProfile`) — o
 * único ponto que os dois builders usam, para não duplicar precedência
 * manual/automático/legado em cada página. */
function _resolvedPublicProfiles(ledgerAccounts = [], now = new Date()) {
  // ledgerBalances é Record<id, number> (ledgerOverdraftUsed exige
  // typeof === 'number') — não {name, balance}, que faria a estimativa de uso
  // de cheque especial a partir do saldo falhar sempre em silêncio.
  /** @type {Record<string, number>} */
  const ledgerBalances = Object.fromEntries((ledgerAccounts || []).map(account => [
    account.id, account.balance,
  ]));
  // Uso dos últimos 30 dias: a faixa do cheque especial e do cartão reflete o
  // histórico, não só a foto de hoje. Falha de leitura deixa o resumo null.
  let usageById = new Map();
  try {
    const ids = (ledgerAccounts || []).map(account => account.id)
      .concat((config.actualBudget.contas || []).map(conta => conta.id));
    usageById = require('../actual/credito-curto-prazo.js').fetchLast30dUsage(ids, { now });
  } catch { usageById = new Map(); }
  const resolved = resolveFinancialProfiles({
    document: financialProfileStore.read(),
    configuredAccounts: config.actualBudget.contas,
    ledgerBalances,
    now,
    overdraftUsageById: usageById,
    cardUsageById: usageById,
  });
  return Object.fromEntries([...resolved].map(([id, profile]) => [
    id, publicFinancialProfile(profile),
  ]));
}

/** Retorna o mês corrente no formato YYYY-MM (fuso da aplicação). */
function _currentMonth(now = new Date()) {
  return dates.monthKey(now);
}

/** Carrega um único contexto para todos os consumidores de orçamento de uma
 * página. Falha do SDK é um bloco indisponível, não motivo para perder a
 * página contábil inteira. */
async function _loadBudgetContext(months) {
  const { loadBudgetContext } = require('../actual');
  if (typeof loadBudgetContext !== 'function') return null;
  try { return await loadBudgetContext(months); }
  catch (e) {
    warn(`⚠️  contexto de orçamento indisponível: ${errMsg(e)}`);
    return null;
  }
}

function _budgetSnapshot(context, month) {
  return context?.snapshots?.get?.(month) || context?.budgetByMonth?.get?.(month) || null;
}

/**
 * Delegates to email/quotes.js. Returns `{key, author, ref}` or `null` on any
 * error (the Plano page guards on a falsy quote).
 * @param {string} today YYYY-MM-DD
 * @returns {{key: string, author: string, ref: string|null}|null}
 */
function _quoteOfDay(today) {
  try {
    return getDailyQuoteFacts(today);
  } catch {
    return null;
  }
}

/** Tipo da conta: a regra mora em `actual/account-type.js`, compartilhada com o MCP.
 * O apelido mantém o nome usado pelo resto deste módulo e pelos testes da tela.
 * @param {string} name @param {string|null} [id]
 * @returns {import('../actual/account-type.js').AccountType} */
const _getAccountType = require('../actual/account-type.js').accountType;

/** Leitor dos agendamentos pendentes do mês corrente. Cada leitura monta a linha
 * do tempo inteira, então uma requisição usa UM leitor e o repassa a quem
 * precisa: a primeira chamada lê; as seguintes devolvem o mesmo resultado, ou
 * relançam o mesmo erro (cada consumidor segue degradando do seu jeito).
 * Sem leitor passado, cada função lê por conta própria, como antes.
 */
function _pendingSchedulesReader() {
  /** @type {{rows: ReturnType<typeof import('../actual/index.js').fetchPendingMonthSchedules>}|{error: unknown}|null} */
  let cached = null;
  return () => {
    if (!cached) {
      try { cached = { rows: require('../actual').fetchPendingMonthSchedules() }; }
      catch (error) { cached = { error }; }
    }
    if ('error' in cached) throw cached.error;
    return cached.rows;
  };
}

/** Folga ("Posso gastar hoje?") e o salário da Agenda — só fazem sentido para o
 * mês em andamento: são retratos de hoje, não uma métrica retroativa. */
async function _buildDailyBudget(spending, budgetSnapshot = null, readSchedules = _pendingSchedulesReader()) {
  const {
    fetchBalancesSplit, fetchDailyBudgetTracking, computeDailyBudgetEnvelope,
    dailyBudgetGoals, computeZoneScheduledDebits,
  } = require('../actual');
  let salary = null;
  try {
    const schedules = readSchedules();
    salary = _nextSalary(schedules);
    const isEnvelope = spending?.budgetSemantics?.mode === 'envelope';
    // Tracking: folga até o salário, pela leitura por conta dos 60 dias — sem
    // posição ou eventos legíveis ela lança, e a manchete some em vez de cair
    // numa regra de reserva. Envelope segue com o pool de envelopes.
    const dailyBudget = isEnvelope
      ? computeDailyBudgetEnvelope({
          snapshot: budgetSnapshot,
          schedules,
          categories: config.actualBudget.envelopeDailyCategories,
          onBudgetBalances: /** @type {Record<string, {name?: string, balance?: number|null}>} */ (
            (await fetchBalancesSplit()).onBudget),
        })
      : fetchDailyBudgetTracking(dailyBudgetGoals(spending));
    dailyBudget.scheduledByZone = computeZoneScheduledDebits(schedules);
    return { dailyBudget, salary };
  } catch (e) {
    warn(`⚠️  dailyBudget erro: ${errMsg(e)}`);
    return { dailyBudget: null, salary };
  }
}

/** Salário pendente do mês, para a linha "Até o salário" da Agenda. Falha à
 * parte: sem ela a folga diária continua de pé.
 * @param {any[]} schedules */
function _nextSalary(schedules) {
  const { fetchSalaryCategoryIds, nextSalarySchedule } = require('../actual');
  try {
    return nextSalarySchedule(schedules, fetchSalaryCategoryIds());
  } catch (e) {
    warn(`⚠️  salário da agenda erro: ${errMsg(e)}`);
    return null;
  }
}

/** Receita agendada pendente do mês corrente — só faz sentido para o mês
 * corrente (schedules são sempre "resto deste mês"). Degrada para 0 em
 * qualquer erro; income.effective cai de volta no piso do orçado. */
function _currentMonthScheduledIncome(readSchedules = _pendingSchedulesReader()) {
  const { sumScheduledIncome } = require('../actual');
  try {
    return sumScheduledIncome(readSchedules());
  } catch (e) {
    warn(`⚠️  scheduledIncome erro: ${errMsg(e)}`);
    return 0;
  }
}

/**
 * Nomes vivos das categorias de aporte, para a regra de exibição das linhas de
 * agendamento (`scheduleDisplayCategory`). Leitura que falha deixa o grupo
 * técnico inteiro sem categoria: a linha perde o ícone, nunca ganha um errado.
 * @returns {Set<string>}
 */
function _contributionCategoryIds() {
  try {
    return require('../actual').fetchContributionCategoryIds();
  } catch (e) {
    warn(`⚠️  fetchContributionCategoryIds erro: ${errMsg(e)}`);
    return new Set();
  }
}

/**
 * Saldo previsto do mês futuro. Tracking lê o orçado do banco; Envelope precisa
 * do retrato do mês, e sem ele o bloco sai indisponível. Falha marca a resposta
 * como incompleta, para não ficar em cache.
 * @param {{month: string, events: any[], net: number, transfers: number}} facts
 * @returns {Promise<{forecastBalance: {available: boolean}, incomplete?: true}>}
 */
async function _forecastBalanceBlock(facts) {
  const { fetchForecastBalance } = require('../actual');
  const context = await _loadBudgetContext([facts.month]);
  try {
    const snapshot = _budgetSnapshot(context, facts.month);
    const forecastBalance = fetchForecastBalance({ ...facts, snapshot });
    // Tracking lê o orçado do banco. Retrato ilegível só conta no Envelope; mês
    // sem retrato é mês sem orçamento, não falha.
    const unread = !context || (context.mode === 'envelope' && snapshot?.available === false);
    const failed = unread && !forecastBalance.available;
    return { forecastBalance, ...(failed ? { incomplete: /** @type {const} */ (true) } : {}) };
  } catch (e) {
    warn(`⚠️  saldo previsto erro: ${errMsg(e)}`);
    return { forecastBalance: { available: false }, incomplete: true };
  }
}

/**
 * Dashboard de um mês que ainda não começou. Nele não há realizado, saldo nem
 * pilar a julgar: o payload leva só o que já se sabe — o resultado dos eventos
 * agendados (o mesmo total que `/api/mes` desenha no Fluxo e no Calendário) e a
 * lista deles. Do grupo técnico de transferência só o aporte configurado leva
 * categoria, como na Agenda do mês em andamento.
 * @param {string} month
 */
async function _buildFutureDashboardData(month) {
  const { fetchMonthlyProjection, fetchMonthKnownEvents } = require('../actual');
  const { forecast } = fetchMonthlyProjection(month);
  const contributionIds = _contributionCategoryIds();
  const events = fetchMonthKnownEvents(month);
  const technical = events.flatMap(event => /** @type {Array<{amount: number, transfer: boolean}>} */ (event.parts || [event]))
    .filter(part => part.transfer).reduce((sum, part) => sum + part.amount, 0);
  const upcoming = events.map(event => ({
    id: event.id,
    name: event.name,
    date: event.date,
    amount: event.amount,
    category: scheduleDisplayCategory(event, contributionIds),
    accountName: event.accountName,
    accountType: event.accountName ? _getAccountType(event.accountName) : null,
    kind: event.kind,
    ...(event.installment ? { installment: event.installment } : {}),
    ...(event.source ? { source: event.source, sourceMonth: event.sourceMonth,
      ...(event.sourceDetail ? { sourceDetail: event.sourceDetail } : {}),
      ...(event.sourceAbonoIncluded ? { sourceAbonoIncluded: event.sourceAbonoIncluded } : {}) } : {}),
  }));
  return {
    ...await _forecastBalanceBlock(
      { month, events, net: forecast.net, transfers: technical }),
    regime: /** @type {const} */ ('future'),
    // `forecast.net` já é `income − expense`; somar o técnico de novo
    // duplicaria a transferência. `technical` (total de transferências e
    // aportes) vem separado para o detalhe e não entra no resultado.
    scheduled: {
      income: forecast.income,
      expense: forecast.expense,
      technical,
      net: forecast.net,
    },
    upcoming,
  };
}

/** Receita já conhecida de um mês futuro: agendamentos e lançamentos futuros de
 * receita com data nele. Mesma degradação da receita agendada do mês em
 * andamento: falhou, vale 0 e a base cai no orçado.
 * @param {string} month */
function _futureMonthScheduledIncome(month) {
  const { fetchMonthKnownEvents, sumScheduledIncome } = require('../actual');
  try {
    return sumScheduledIncome(fetchMonthKnownEvents(month));
  } catch (e) {
    warn(`⚠️  scheduledIncome de ${month} erro: ${errMsg(e)}`);
    return 0;
  }
}

/** Chave de uma ocorrência na Agenda: o mesmo id em datas diferentes é outra
 * ocorrência; sem id, nome/data/valor identificam a linha. */
function _scheduleKey(row) {
  if (row?.id) return `${row.id}@${row.date || ''}`;
  return `${row?.kind || ''}|${row?.name || ''}|${row?.date || ''}|${row?.amount ?? ''}`;
}

/** Compõe "Próximos" por ocorrência e tipo. O lançamento futuro (já datado,
 * ainda não compensado) só existe na projeção de 15 dias, nunca nos
 * agendamentos pendentes do mês: entra sempre, mesmo com agendamento pendente.
 * A projeção inteira só completa a lista quando não restou agendamento.
 * @param {Awaited<ReturnType<typeof _buildAgenda>>['restanteMes']} upcoming
 * @param {Set<string>} todayScheduleIds
 * @param {(days: number) => ReturnType<typeof import('../actual/index.js').fetchProjecaoCaixa>} fetchProjection */
function _upcomingWithProjection(upcoming, todayScheduleIds, fetchProjection, todayIso = todayStr()) {
  const wholeProjection = upcoming.length === 0;
  const seen = new Set(upcoming.map(_scheduleKey));
  // Mesma regra de exibição da Agenda: do grupo Xfers só o aporte
  // configurado (Investimentos/Reserva) leva categoria.
  const contributionIds = _contributionCategoryIds();
  const extra = fetchProjection(15)
    .filter(r => r.date !== todayIso && (!r.id || !todayScheduleIds.has(r.id)))
    .filter(r => wholeProjection || r.kind === 'future-transaction')
    .filter(r => !seen.has(_scheduleKey(r)))
    .map(r => ({
      ...r,
      category: scheduleDisplayCategory(r, contributionIds),
      accountType: r.accountName ? _getAccountType(r.accountName) : null,
    }));
  return [...upcoming, ...extra].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

/** Agenda do Dashboard: atrasados + hoje + resto do mês, com o fallback de 15
 * dias. Próximos para no último dia do mês corrente, inclusive — a semana que
 * vira o mês não traz ocorrências do mês seguinte para o card. Fora do mês
 * corrente não há agenda de "hoje".
 * @param {string} month */
async function _dashboardAgenda(month, readSchedules = _pendingSchedulesReader(), today = todayStr()) {
  const { fetchProjecaoCaixa } = require('../actual');
  const monthEnd = dates.isoDate(dates.endOfMonth(dates.parseIso(month + '-01')));
  const todayScheduleIds = new Set();
  let todaySchedules = [];
  let overdueSchedules = [];
  /** @type {ReturnType<typeof _upcomingWithProjection>} */
  let upcoming = [];
  let agendaIncomplete = false;
  try {
    const agenda = await _buildAgenda(readSchedules, today);
    todaySchedules   = agenda.hoje;
    overdueSchedules = agenda.atrasados;
    upcoming         = agenda.restanteMes;
    agendaIncomplete = agenda.incomplete;
    agenda.hoje.forEach(s => { if (s.id) todayScheduleIds.add(s.id); });
    upcoming = _upcomingWithProjection(/** @type {typeof agenda.restanteMes} */ (upcoming), todayScheduleIds, fetchProjecaoCaixa, today)
      .filter(row => !row.date || row.date <= monthEnd);
  } catch (e) {
    warn(`⚠️  dashboard agenda erro: ${errMsg(e)}`);
    agendaIncomplete = true;
  }
  return { todaySchedules, overdueSchedules, upcoming, agendaIncomplete };
}

/** Lazy-require evita quebrar testes sem SQLite real conectado. */
async function _buildDashboardData(month, now = new Date()) {
  const currentMonth = dates.monthKey(now);
  const today = dates.isoDate(now);
  if (monthRegime(month, currentMonth) === 'future') {
    return { currentMonth, today, ...await _buildFutureDashboardData(month) };
  }
  const { fetchMonthlySpendingReport, buildAllocationSummary } = require('../actual');
  const isCurrentMonth   = month === currentMonth;
  const budgetContext    = await _loadBudgetContext([month]);
  const budgetSnapshot   = _budgetSnapshot(budgetContext, month);
  // Uma leitura dos pendentes do mês para a renda agendada, a agenda e a folga.
  const readSchedules    = _pendingSchedulesReader();
  const scheduledIncome  = isCurrentMonth ? _currentMonthScheduledIncome(readSchedules) : 0;
  // O Dashboard só lê a alocação e a semântica orçamentária: sem o
  // dossiê de contas e sem o detalhamento de transações por categoria.
  const spending  = fetchMonthlySpendingReport(month, undefined, scheduledIncome, {
    budgetSnapshot,
    includeAccounts: false,
    includeTransactions: false,
  });

  const { todaySchedules, overdueSchedules, upcoming, agendaIncomplete } = isCurrentMonth
    ? await _dashboardAgenda(month, readSchedules, today)
    : { todaySchedules: [], overdueSchedules: [], upcoming: [], agendaIncomplete: false };

  const { dailyBudget, salary } = isCurrentMonth
    ? await _buildDailyBudget(spending, budgetSnapshot, readSchedules)
    : { dailyBudget: null, salary: null };
  const allocation = buildAllocationSummary(spending, {
    isCurrentMonth,
    scheduledByZone: dailyBudget?.scheduledByZone,
  });
  return {
    // O servidor decide o mês corrente: o relógio do aparelho pode estar em
    // outro fuso e já em outro mês.
    currentMonth,
    today,
    isCurrentMonth,
    allocation,
    budgetSemantics: spending?.budgetSemantics ?? null,
    upcoming,
    todaySchedules,
    overdueSchedules,
    agendaIncomplete,
    dailyBudget,
    salary,
  };
}

/** Dívidas com contrato, para a operação de amortizar ou quitar do cenário da
 * Projeção. `null` = leitura falhou: a operação some do painel, nunca lista vazia fingida. */
function _scenarioDebts() {
  try {
    return require('../actual').fetchScenarioDebts();
  } catch (error) {
    warn(`⚠️  dívidas do cenário indisponíveis: ${errMsg(error)}`);
    return null;
  }
}

/** Agendamento do salário para a folha do cenário: o id vem da linha "Próximo
 * salário" e a categoria, do próprio evento ou da configuração de receitas. */
function _payrollSalary(live, shaped, onFail) {
  const salary = live?.accountCash?.salary;
  if (!salary?.id) return null;
  const scheduleId = salary.scheduleId || salary.id;
  const event = [...((live.accountCash && live.accountCash.events) || []), ...(shaped.projecao || [])]
    .find(candidate => candidate.id === scheduleId || candidate.scheduleId === scheduleId);
  let catId = event?.catId || null;
  if (!catId) {
    try { catId = [...require('../actual').fetchSalaryCategoryIds()][0] || null; }
    catch (error) {
      warn(`⚠️  categoria do salário indisponível: ${errMsg(error)}`);
      onFail();
    }
  }
  return { id: scheduleId, catId };
}

/** Folha para o cenário: só o último `mensal`, com proventos e consignado.
 * Sem holerite, `null` — e as operações antigas seguem sem nenhuma mudança.
 * `onFail` avisa que alguma leitura falhou. */
function _scenarioPayroll(live, shaped, onFail) {
  try {
    const doc = require('../actual/holerite.js').payslipStore.read();
    if (!doc || !Object.keys(doc.holerites).length) return null;
    const payroll = require('../actual/cenario-folha.js').buildScenarioPayroll({
      doc,
      contractsDoc: require('../actual/contratos-divida.js').debtContractsStore.read(),
      salary: _payrollSalary(live, shaped, onFail),
    });
    if (!payroll) return null;
    // "Dívida na renda" é o indicador do mês (todas as dívidas), não só o
    // consignado da folha. A leitura pode não existir (sem categoria de dívida).
    try {
      const debt = require('../actual').fetchDebtService();
      if (debt) payroll.debtService = {
        monthly: debt.debtMonthly, income: debt.incomeMonthly, payrollAddBack: debt.payrollAddBack,
      };
    } catch (error) {
      warn(`⚠️  dívida na renda indisponível para o cenário do holerite: ${errMsg(error)}`);
      onFail();
    }
    return payroll;
  } catch (error) {
    warn(`⚠️  holerite do cenário indisponível: ${errMsg(error)}`);
    onFail();
    return null;
  }
}

/** Resumo vivo, independente do limite da lista recente. Falha não vira zero. */
function _futureInstallments() {
  try {
    return require('../actual').fetchFutureInstallments((config.actualBudget.accounts || []).map(account => account.id));
  } catch (error) {
    warn(`⚠️  parcelas futuras indisponíveis: ${errMsg(error)}`);
    return null;
  }
}

/** Converte netWorthHistory (entradas mistas: número legado ou {balances})
 * para um Record<mês, centavos> com valores totais já resolvidos, para que
 * o frontend consuma números planos (nunca {balances}). */
function _resolveNetWorthHistory(raw, startMonth = null, endMonth = null) {
  if (!raw) return {};
  const out = {};
  for (const [month, entry] of Object.entries(raw)) {
    if (startMonth !== null && month < startMonth) continue;
    if (endMonth !== null && month > endMonth) continue;
    const val = historicalTotalNetWorth(entry);
    if (val != null) out[month] = val;
  }
  return out;
}

/** Cartões com rotativo hoje (fatura vencida além da carência, saldo > 0),
 * por id de conta — o mesmo cálculo do painel de Contas (`billsFor`). Vai ao
 * Dashboard e à faixa de Contas como fatos, traduzidos pelo consumidor.
 * @param {Array<{id: string}>} ledgerAccounts
 * @param {{accounts?: Record<string, any>}} [doc] `bills.json` já lido (uma leitura por payload)
 * @returns {Record<string, {amount: number, dueDate: string}>} */
function _revolvingCards(ledgerAccounts, doc = billsStore.read()) {
  const now = new Date();
  /** @type {Record<string, {amount: number, dueDate: string}>} */
  const out = {};
  for (const account of ledgerAccounts) {
    const balance = latestBillBalance(doc.accounts?.[account.id]?.bills, now);
    if (balance?.revolving) {
      out[account.id] = { amount: balance.amount, dueDate: balance.dueDate };
    }
  }
  return out;
}

/** Seção Dívidas: um cartão por conta de dívida + contratos da Pluggy sem conta
 * (`actual/dividas-cartoes.js`). Estado ATUAL, como financialProfile/bills. Falha
 * mantém o restante da página disponível.
 * @param {Array<{id: string, name: string, balance: number}>} accounts
 * @param {Record<string, any>} freshnessById */
function _buildDebts(accounts, freshnessById) {
  const { fetchDebtSection } = require('../actual');
  try {
    return fetchDebtSection({ accounts, freshnessById });
  } catch (e) {
    warn(`⚠️  seção Dívidas indisponível: ${errMsg(e)}`);
    return null;
  }
}

/** Investimentos/reserva reconciliados, sempre do estado ATUAL (mesma regra
 * de debts/financialProfile/bills). @returns {object[]} */
function _buildInvestments() {
  const conexoes = loadState().pluggyConexoes;
  const itens = resolvePluggyItems();
  const grupos = agruparItens(itens, conexoes);
  const vinculados = (config.actualBudget.contas || []).flatMap(c => c.investimentoItemIds || []);
  const catalogo = itensParaVinculo(itens, conexoes, vinculados)
    .map(item => ({ ...item, institutionName: nomeDeExibicao(item, grupos, conexoes) }));
  const view = buildInvestmentsViewLive(
    config.actualBudget.contas, investmentsStore.read(), dates.abDateInt(), catalogo,
  );
  return view.map(publicInvestmentAccountView);
}

/** Frescor do razão das dívidas sem Pluggy, por ID de conta
 * (`actual/dividas-desatualizadas.js`). Falha não derruba a página: a linha
 * só perde o selo. */
function _debtFreshnessById() {
  const { fetchManualDebtFreshness } = require('../actual');
  try {
    return Object.fromEntries(fetchManualDebtFreshness(config.actualBudget.contas).map(d => [d.id, d]));
  } catch (e) {
    warn(`⚠️  frescor das dívidas indisponível: ${errMsg(e)}`);
    return {};
  }
}

/** Abertura de fatura e cópia de pagamento no razão do cartão
 * (`actual/import-reconciliation.js`), por ID de conta. Allowlist do que a tela
 * mostra — o `financial_id` da Pluggy não sai daqui. Falha não derruba a página:
 * a linha só perde o ícone. */
function _cardArtifactsById() {
  // Direto, não pela fachada: o resto de import-reconciliation.js é interno à
  // fase de integridade. Resolvido por chamada, como os demais desta página.
  const { inspectCardArtifacts } = require('../actual/import-reconciliation.js');
  try {
    /** @type {Record<string, object[]>} */
    const out = {};
    for (const a of inspectCardArtifacts()) {
      const d = String(a.localDate);
      (out[a.accountId] ||= []).push({
        type: a.type, label: a.label, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`,
        amount: a.localAmount, description: a.description, reimportDeleted: a.reimportDeleted,
      });
    }
    return out;
  } catch (e) {
    warn(`⚠️  artefatos de fatura indisponíveis: ${errMsg(e)}`);
    return {};
  }
}

/** PTAX da manchete de Contas. Mês fechado respeita o retrato persistido do mês
 * (mesma regra de `historicalTotalNetWorth`); mês corrente usa a cotação atual.
 * @param {string} month @param {boolean} isCurrentMonth @param {any} history
 * @returns {{value: number, refDate: string|null}|null} */
function _contasPtax(month, isCurrentMonth, history) {
  const { dolarPtax } = require('../actual/indicadores.js');
  if (isCurrentMonth) return dolarPtax({ month });
  const entry = history?.[month];
  const rate = entry && typeof entry === 'object' ? entry.usd?.ptax : null;
  if (!(typeof rate === 'number' && rate > 0)) return null;
  const quote = dolarPtax({ month });
  return { value: rate, refDate: quote && quote.value === rate ? quote.refDate : null };
}

/** @typedef {ReturnType<typeof import('../actual/index.js').fetchAccountsReport>['accounts']} ReportAccounts */

/** Mês fechado com `usd` no retrato: as contas em dólar valem o saldo persistido
 * (`usd.byId`, o mesmo que `historicalTotalNetWorth` converte), não o do livro,
 * que muda com lançamento de data futura ou importado depois do fechamento. Conta
 * USD ausente do retrato fica no livro. Retrato antigo, só com o agregado
 * (`usd.balance`), não atribui o total a conta nenhuma: o agregado vai em
 * `usdSnapshotTotal`, que o total do patrimônio usa; com `byId` o agregado também
 * fica em `usdSnapshotTotal`, pois conta USD encerrada depois não está no relatório. Sem `usd` (ou mês corrente),
 * devolve as contas como vieram.
 * @param {Omit<ReportAccounts, 'illiquid'> & {illiquid?: ReportAccounts['illiquid'], usdSnapshotTotal?: number}} accounts
 * @param {any} entry retrato do mês @param {boolean} isCurrentMonth */
function _withSnapshotUsd(accounts, entry, isCurrentMonth) {
  const snapshot = entry && typeof entry === 'object' ? entry.usd : null;
  if (isCurrentMonth || !snapshot || !Number.isFinite(snapshot.balance)) return accounts;
  const byId = snapshot.byId && typeof snapshot.byId === 'object' ? snapshot.byId : null;
  if (!byId) return { ...accounts, usdSnapshotTotal: snapshot.balance };
  // O agregado vai junto: conta USD encerrada depois do fechamento some do relatório,
  // e só o agregado ainda carrega o saldo dela no total.
  const patch = (/** @type {ReportAccounts['onBudget']} */ list) => list.map(a => {
    const balance = byId[a.id];
    if (!isUSDAccount(a.name) || typeof balance !== 'number' || !Number.isFinite(balance)) return a;
    return { ...a, balance, balanceSource: /** @type {const} */ ('fechamento') };
  });
  return { ...accounts, onBudget: patch(accounts.onBudget), offBudget: patch(accounts.offBudget),
    usdSnapshotTotal: snapshot.balance };
}

/** @typedef {{valor: number|null, formula: string, escopo: string, motivo: string|null}} CreditMonthCell */

/** Linha de crédito da conta no bloco mensal (cartão ou cheque especial).
 * @returns {{contaId: string, encargos?: CreditMonthCell, taxaImplicita?: CreditMonthCell,
 *   faturaSobreReceita?: CreditMonthCell,
 *   parcelasFuturas?: {razao: CreditMonthCell, valorParcelas: CreditMonthCell}}|null} */
function _creditMonthFor(creditShortTerm, id, type, profile) {
  if (!creditShortTerm) return null;
  const isCard = type === 'creditCard' || profile?.kind === 'credit-card';
  return isCard
    ? (creditShortTerm.cartao?.cartoes?.find(card => card.contaId === id) || null)
    : (creditShortTerm.chequeEspecial?.contas?.find(conta => conta.contaId === id) || null);
}

/** Crédito de curto prazo do mês em andamento para a tela; falha vira null. */
function _contasCreditShortTerm(month) {
  try {
    const spending = require('../actual').fetchMonthlySpendingReport(month, undefined, 0,
      { includeAccounts: false, includeTransactions: false });
    const income = spending?.income;
    const natureza = income?.basis === 'received' || income?.pillarBaseKind === 'received' ? 'measured' : 'estimated';
    return require('../actual').fetchCreditShortTermMonth(month, {
      income: { valor: Number.isFinite(income?.effective) ? income.effective : null, natureza,
        motivo: Number.isFinite(income?.effective) ? null : 'receita-base do mês indisponível' },
    });
  } catch { return null; }
}

/** Contratos de dívida registrados, por ID de conta; falha de leitura vira vazio. */
function _debtContractsByAccount() {
  try { return require('../actual/contratos-divida.js').debtContractsStore.read().contas ?? {}; } catch (e) {
    warn(`⚠️  contratos de dívida ilegíveis: ${errMsg(e)}`);
    return {};
  }
}

function _buildContasData(month) {
  const { fetchAccountsReport, listPluggyAccounts } = require('../actual');
  const report = fetchAccountsReport(month);
  const isCurrentMonth = month === _currentMonth();
  const raw = _withSnapshotUsd(report?.accounts ?? { onBudget: [], offBudget: [] },
    loadState().netWorthHistory?.[month], isCurrentMonth);
  const ledgerAccounts = [...raw.onBudget, ...raw.offBudget];
  // Contas elegíveis para o sync seletivo: marcadas `contas[].pluggy` na config
  // E de fato ligadas à Pluggy no orçamento (account_sync_source='pluggyai'
  // com account_id). Só no mês corrente — sync é ação de "agora".
  const configuradasPluggy = new Set(
    (config.actualBudget.contas || []).filter(c => c.pluggy).map(c => c.id),
  );
  let ligadasPluggy = new Set();
  if (isCurrentMonth && configuradasPluggy.size) {
    try { ligadasPluggy = new Set(listPluggyAccounts().map(a => a.id)); }
    catch { ligadasPluggy = new Set(); }
  }
  // Perfil por conta é sempre do estado ATUAL — mês histórico não tem como
  // refletir um limite ou fatura de outra época, então recebe null (não o
  // objeto de hoje maquiado de histórico).
  const profilesById = isCurrentMonth ? _resolvedPublicProfiles(ledgerAccounts) : {};
  // Dívida sem Pluggy com razão velho: estado de AGORA, como o perfil acima.
  const debtFreshnessById = isCurrentMonth ? _debtFreshnessById() : {};
  const cardArtifactsById = isCurrentMonth ? _cardArtifactsById() : {};
  // Rotativo de hoje, para a faixa do topo: a linha do cartão pode estar fora de
  // Favoritas ou recolhida, e é para esta página que o Dashboard e o push levam.
  const billsDoc = isCurrentMonth ? billsStore.read() : null;
  const revolving = billsDoc ? _revolvingCards(ledgerAccounts, billsDoc) : {};
  const creditShortTerm = isCurrentMonth ? _contasCreditShortTerm(month) : null;
  // Empréstimo quitado (saldo 0) não faz mais sentido na página de Contas, salvo se o
  // contrato registrado ainda tem saldo devedor; encerradas já vêm de fora
  // (insights.js filtra a.closed=0).
  const contractsByAccount = _debtContractsByAccount();
  const isPaidOffLoan = a => a.accountType === 'loan' && a.balance === 0
    && !require('../actual/dividas-cartoes.js').hasOpenContract(contractsByAccount[a.id]);
  const paidOffLoans = [];
  const withAccountMeta = (/** @type {typeof raw.onBudget} */ list) => list
    .map(a => {
      const bills = billsDoc ? billsFor(a.id, billsDoc) : null;
      const profile = isCurrentMonth ? (profilesById[a.id] ?? null) : null;
      const type = _getAccountType(a.name, a.id);
      const creditMonth = _creditMonthFor(creditShortTerm, a.id, type, profile);
      return {
        ...a,
        accountType: type,
        financialProfile: profile,
        creditMonth,
        bills,
        cardNumbers: isCurrentMonth && a.isCreditCard ? buildCardNumbers({
          profileCard: profile?.creditCard ?? null,
          sourceState: profile?.sourceState ?? 'unavailable',
          collectedAt: profile?.collectedAt ?? null,
          bills, ledgerBalance: a.ledgerBalance ?? null, now: new Date(),
        }) : null,
        pluggySync: configuradasPluggy.has(a.id) && ligadasPluggy.has(a.id),
        debtFreshness: debtFreshnessById[a.id] ?? null,
        importArtifacts: (cardArtifactsById[a.id] ?? []).map(({ label: _label, ...facts }) => facts),
      };
    })
    .filter(a => {
      if (!isPaidOffLoan(a)) return true;
      paidOffLoans.push({ id: a.id, offBudget: !!a.offbudget });
      return false;
    });
  // netWorthHistory é snapshot mensal (BRL-only, ver lib/state.js) — a tela
  // mostra a soma live das contas (liveNetWorth); a história alimenta só trend/SVG fantasma.
  const state = loadState();
  const debts = isCurrentMonth ? _buildDebts(ledgerAccounts, debtFreshnessById) : { cards: [], unlinked: [] };
  return {
    month, isCurrentMonth,
    accounts: {
      onBudget: withAccountMeta(raw.onBudget),
      offBudget: withAccountMeta(raw.offBudget),
      // Composição ilíquida e referência da folha alimentam o tooltip do cabeçalho.
      illiquid: raw.illiquid ?? [],
      ...(raw.usdSnapshotTotal === undefined ? {} : { usdSnapshotTotal: raw.usdSnapshotTotal }),
    },
    paidOffLoans,
    payrollReference: report?.payrollReference ?? null,
    // PTAX para somar contas em USD ao patrimônio. Mês corrente: cotação atual.
    // Mês fechado: só o que o retrato persistido tem (`usd.ptax`); retrato sem
    // `usd` fica `null` (BRL-only, USD fora do total), igual a Relatórios.
    ptax: _contasPtax(month, isCurrentMonth, state.netWorthHistory),
    scope: report?.scope ?? { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    overdraftAsOf: isCurrentMonth ? 'current' : 'unavailable-historical',
    revolving,
    creditShortTerm,
    netWorthHistory: _resolveNetWorthHistory(state.netWorthHistory),
    // Lista crua: quem descarta favorita ausente neste mês é splitFavorites
    // (web/contas-model.js). Repetir a regra aqui seria a mesma decisão em dois
    // lugares, livre para divergir.
    favorites: loadPreferences().favoriteAccounts,
    debts, ...(debts === null ? { unavailableBlocks: ['debts'] } : {}),
    investments: isCurrentMonth ? _buildInvestments() : [],
    indicadores: isCurrentMonth
      ? require('../actual/indicadores.js').indicatorsForContas()
      : { updatedAt: null, series: {} },
  };
}

/** Leitura do extrato para a página Holerite: a conferência do líquido e as contas do Actual para o
 * mapeamento de bancos. Extrato ilegível degrada para `null`/vazio: o resto da página segue de pé.
 * @param {import('../actual/holerite.js').PayslipDocument} doc */
function _holeriteStatement(doc) {
  try {
    const { withDb } = require('../actual/db.js');
    const { checkPayslipCredits } = require('../actual/holerite-conferencia.js');
    const read = db => ({
      conference: { items: checkPayslipCredits({ doc, db, today: todayStr() }) },
      accounts: db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0 AND closed = 0 ORDER BY name').all(),
    });
    return /** @type {ReturnType<typeof read>} */ (withDb(read));
  } catch (e) {
    warn(`⚠️  holerite: extrato indisponível para a conferência: ${errMsg(e)}`);
    return { conference: null, accounts: [] };
  }
}

/** Página /holerite: o último importado (mês, poupança na folha e saldo do FGTS), o histórico
 * completo por competência + tipo e as seções: raio-x por mês, conferência do líquido, naturezas por
 * código e bancos do crédito. Leitura pelo módulo de domínio — a página nunca lê o documento cru. */
function _buildHoleriteData() {
  const core = require('../actual/holerite.js');
  const { salaryXray } = require('../actual/holerite-raio-x.js');
  const doc = core.payslipStore.read();
  const payslips = Object.values(doc.holerites);
  const months = [...new Set(payslips.map(p => p.competencia))].sort().reverse();
  const banks = [...new Set(payslips.flatMap(p => (p.bancoCredito ? [p.bancoCredito] : [])))].sort()
    .map(banco => ({ banco, conta: doc.bancos[banco]?.conta ?? null }));
  // O botão de lançamentos só aparece com conta fgts/previdencia configurada.
  const depositTargets = (config.actualBudget.contas || []).some(c => c.papel === 'fgts' || c.papel === 'previdencia');
  return {
    latest: core.latestSummary(doc), history: core.historySummary(doc),
    months, xray: Object.fromEntries(months.map(month => [month, salaryXray(doc, month)])),
    natures: core.confirmedNatures(doc),
    loans: core.eligibleLoans(config.actualBudget.contas || [], require('../actual/contratos-divida.js').debtContractsStore.read()),
    banks, depositTargets, ..._holeriteStatement(doc),
    irpf: _buildIrpfData(doc),
  };
}

/** Seção "Imposto de renda do ano" da página Holerite: o ano do holerite mais recente, os campos
 * manuais gravados e a estimativa do ajuste (`null` sem holerite). Estimativa, não a declaração.
 * @param {import('../actual/holerite.js').PayslipDocument} doc */
function _buildIrpfData(doc) {
  const { annualAdjustment } = require('../actual/irpf.js');
  const { irpfManualStore, normalize } = require('../actual/irpf-manual.js');
  const latest = Object.values(doc.holerites).map(p => p.competencia).sort().at(-1);
  if (!latest) return null;
  const year = Number(latest.slice(0, 4));
  const manual = normalize(irpfManualStore.get(year) ?? {});
  return { year, manual, adjustment: annualAdjustment({ doc, year, manual: manual ?? {} }) };
}

/** Último payload do Mercado: a leitura do arquivo de indicadores só muda no
 * tick, mas a rota é revalidada o dia inteiro. A chave é `mtime`+tamanho do
 * arquivo (a escrita é atômica por rename) e o dia de referência do payload.
 * @type {{key: string, data: ReturnType<typeof import('../actual/indicadores.js').buildMercadoData>|null}} */
let _mercadoData = { key: '', data: null };

/** Página /mercado: referência macro pura, sem carregar dados de Contas.
 * @param {string} [today] YYYY-MM-DD do servidor (testes e virada do dia) */
function _buildMercadoData(today = todayStr()) {
  const { readIndicators, buildMercadoData } = require('../actual/indicadores.js');
  const { indicadoresStore } = require('../actual/indicadores-store.js');
  const key = `${today}|${indicadoresStore.stamp()}`;
  if (_mercadoData.data && _mercadoData.key === key) return _mercadoData.data;
  const data = buildMercadoData(readIndicators(), today);
  _mercadoData = { key, data };
  return data;
}

/** Página /agendamentos: o catálogo e o custo mensal vêm prontos de
 * `actual/agendamentos.js`; aqui só entra o tipo da conta, que escolhe o logo.
 * @param {{projectionMs?: number, payloadMs?: number}} [timings] tempos das etapas */
async function _buildAgendamentosData(timings) {
  const { fetchSchedulesPageProjected } = require('../actual/agendamentos.js');
  const page = await fetchSchedulesPageProjected(undefined, undefined, timings);
  /** @param {{id: string, name: string}|null} account */
  const withType = account => (account ? { ...account, type: _getAccountType(account.name, account.id) } : null);
  return {
    ...page,
    items: page.items.map(item => ({ ...item, account: withType(item.account) })),
    completed: page.completed.map(item => ({ ...item, account: withType(item.account) })),
  };
}

/** Página /plano ("Plano Consciente"): fusão de Categorias (execução por
 * categoria) + Plano de Gastos/CSP (alocação vs plano) — uma chamada só a
 * fetchMonthlySpendingReport em vez de duas. */
async function _buildPlanoData(month, { categoriaEvidencias = /** @type {string|null} */ (null), incluirZerosOmitidos = false, liquidez = false } = {}) {
  const { fetchMonthlySpendingReport, buildAllocationSummary } = require('../actual');
  const today = todayStr();
  const regime = monthRegime(month, today.slice(0, 7));
  const isCurrentMonth = regime === 'current';
  const budgetContext = await _loadBudgetContext([month]);
  const budgetSnapshot = _budgetSnapshot(budgetContext, month);
  const readSchedules = _pendingSchedulesReader();
  const scheduledIncome = isCurrentMonth ? _currentMonthScheduledIncome(readSchedules)
    : regime === 'future' ? _futureMonthScheduledIncome(month) : 0;
  const spending = fetchMonthlySpendingReport(month, undefined, scheduledIncome, {
    budgetSnapshot,
    // O Plano não exibe contas: sem isto o relatório monta saldos, transações
    // e parcelas de todas as contas para descartar `accounts` na resposta.
    includeAccounts: false, categoriaEvidencias, incluirZerosOmitidos,
  });
  // Composição da receita-base: o MESMO cálculo que alimenta a barra de
  // Alocação do Dashboard. O Plano remontava as parcelas no cliente a partir de
  // `pillars` + `expenses`, e as duas telas divergiam em Investimentos/Reserva
  // (aqui o líquido, lá `max(0, netFlow)`) e em "Não alocado".
  //
  // Só a fatia RETROSPECTIVA vai no payload. `remainingByZone`/`remainingUses`/
  // `balance` dependem de `scheduledByZone`, que exige `_buildDailyBudget` (duas
  // queries de agendamento) e respondem outra pergunta — a da barra Projetado do
  // Dashboard. Mandá-los pela metade seria plantar aqui a divergência que este
  // commit remove.
  // Mês futuro não tem composição: fontes × usos é leitura do que aconteceu. Os
  // pilares dele avaliam o orçado e o aporte agendado (`fetchMonthlySpendingReport`).
  const allocation = spending && regime !== 'future'
    ? buildAllocationSummary(spending, { isCurrentMonth }) : null;
  // Envelope sem snapshot não tem orçado, capacidade nem saldo a mostrar, em
  // qualquer regime. A resposta sai marcada `incomplete`: a rota não a guarda e
  // a página oferece "tentar de novo".
  const snapshotUnavailable = spending?.budgetSemantics?.mode === 'envelope'
    && spending.budgetSemantics.available === false;
  // A composição conciliada é usada pelo fecho da folha no servidor.
  const { loanPosted: _loanPosted, ...payroll } = spending?.payroll ?? {};
  const payload = {
    regime,
    ...(categoriaEvidencias ? { lancamentosDoRealizado: spending?.lancamentosDoRealizado ?? null } : {}),
    ...(spending?.zerosOmitidosEnvelope ? { zerosOmitidosEnvelope: spending.zerosOmitidosEnvelope } : {}),
    ...(snapshotUnavailable ? { incomplete: true } : {}),
    allocation: !allocation ? null : {
      incomeBasis: allocation.incomeBasis,
      extraordinaryIncome: allocation.extraordinaryIncome ?? 0,
      ...(allocation.payrollPensionExtraordinary ? { payrollPensionExtraordinary: allocation.payrollPensionExtraordinary } : {}),
      parcels: allocation.parcels,
      withdrawals: allocation.withdrawals,
      expenses: allocation.expenses,
      // O MCP lê o mesmo Resultado do mês que o Dashboard já usa; o cálculo segue
      // em `actual/insights.js` (`_monthResultSummary`), sem refazer a conta aqui.
      monthResult: allocation.monthResult,
      signedUses: allocation.signedUses,
      consignadoPrincipal: allocation.consignadoPrincipal,
      consignadoSemComposicao: allocation.consignadoSemComposicao,
      unallocated: allocation.unallocated,
      unallocatedFromIncome: allocation.unallocatedFromIncome,
      deficit: allocation.deficit,
      // O Envelope não compõe a sobra pela receita: o resíduo é o To Budget do
      // snapshot e o déficit é o estouro dele. Sem estes dois campos o cliente
      // não reconhece o modo e recalcula a sobra do Tracking (receita − usos).
      budgetMode: allocation.budgetMode,
      toBudget: allocation.toBudget,
    },
    fixos:             spending?.fixos     ?? { groups: [], spent: 0, budgeted: 0 },
    guiltFree:         spending?.guiltFree ?? { groups: [], spent: 0, budgeted: 0 },
    other:             spending?.other     ?? { groups: [], spent: 0 },
    hiddenExpenses:    spending?.hiddenExpenses ?? 0,
    expenses:          spending?.expenses ?? null,
    classification:    spending?.classification ?? null,
    pillars:           spending?.pillars ?? {},
    unplanned:         spending?.unplanned ?? { total: 0, zeroBudget: [], uncategorized: { total: 0, count: 0 } },
    overBudget:        spending?.overBudget ?? { total: 0, categories: [] },
    attention:         spending?.attention ?? [],
    income:            spending?.income            ?? {},
    payroll:           spending?.payroll ? payroll : null,
    budgetSemantics:   spending?.budgetSemantics ?? null,
    explicitBudget:    spending?.explicitBudget ?? null,
    fixedRatioMax:     spending?.fixedRatioMax     ?? config.actualBudget.fixedRatioMax,
    guiltFreeRatioMax: spending?.guiltFreeRatioMax ?? config.actualBudget.guiltFreeRatioMax,
    investimento:      spending?.investimento      ?? {},
    reserva:           spending?.reserva           ?? {},
    quote:             _quoteOfDay(today),
  };
  const { fechoDaFolha } = require('../actual/grade-folha.js');
  const screen = { ...payload, payslipClosing: fechoDaFolha(spending) };
  if (!liquidez) return screen;
  // Só o MCP lê a liquidez e a ponte da receita-base: a tela não paga os agendamentos delas.
  const { dailyBudget } = isCurrentMonth && payload.pillars.guiltFree && payload.classification?.enabled?.guiltFree !== false
    && payload.budgetSemantics?.mode !== 'envelope'
    ? await _buildDailyBudget(spending, budgetSnapshot, readSchedules) : { dailyBudget: null };
  const { guiltFreeDetails } = require('./mcp-plano-memoria.js');
  return { ...screen, guiltFreeDetails: guiltFreeDetails(payload, dailyBudget, today) };
}

async function _buildMesData(month, now = new Date()) {
  const { fetchDailyTimeline, fetchExpenseFlowForMonth } = require('../actual');
  let timeline    = null;
  let expenseFlow = null;
  let incomplete  = false;
  const currentMonth = dates.monthKey(now);
  const regime = monthRegime(month, currentMonth);
  try {
    const raw = fetchDailyTimeline(month);
    // Feriado do dia pela lista oficial (o navegador não tem o calendário);
    // ano fora do cache fica sem marca — a lista fixa não tem nome. A projeção
    // do mês (`projection`) não vai no payload: a página desenha só `days`.
    if (raw) {
      const { projection: _projection, ...rest } = raw;
      timeline = {
        ...rest,
        days: (raw.days || []).map(day => ({ ...day, holiday: feriadosStore.holidayName(day.date) })),
      };
    }
  } catch (e) {
    warn(`⚠️  fetchDailyTimeline erro: ${errMsg(e)}`);
    timeline = null;
    incomplete = true;
  }
  // "Para onde foi" é do REALIZADO: mês futuro não tem esse recorte, e lê-lo
  // somaria o lançamento futuro como gasto.
  if (regime !== 'future') {
    try {
      expenseFlow = fetchExpenseFlowForMonth(month, { neutral: true, slim: true });
      if (expenseFlow) expenseFlow = { ...expenseFlow, partial: regime === 'current' };
    } catch(e) {
      warn(`⚠️  fetchExpenseFlowForMonth erro: ${errMsg(e)}`);
      expenseFlow = null;
      incomplete = true;
    }
  }
  // A análise preditiva do mês (computePredictiveAlerts) saiu da página com o
  // rearranjo de 2026-09-11 (PLAN.md, revisão 3): segue computada só para a
  // Agenda do dia, em orchestration/pipeline.js — fora do payload de /api/mes.
  // `incomplete` marca falha de um bloco: a rota não guarda a resposta e a
  // página oferece "tentar de novo".
  return {
    currentMonth,
    timeline,
    expenseFlow,
    fixedRatioMax: config.actualBudget.fixedRatioMax,
    ...(incomplete ? { incomplete } : {}),
  };
}

// Monta os dados da revisão manual de transações sem categoria: a lista de
// transações pendentes, o catálogo de categorias (para os <select>) e as
// sugestões do LLM (best-effort — vazias se sem API key ou falha).
async function _reviewAccounts() {
  const { getOnBudgetAccountIds, filterOnBudgetAccounts } = require('../actual');
  const onBudgetIds = await getOnBudgetAccountIds();
  return filterOnBudgetAccounts(config.actualBudget.accounts, onBudgetIds)
    .filter(account => !isUSDAccount(account.name));
}

// Revalidação server-side da revisão, deliberadamente sem LLM. Estes helpers
// rodam dentro do gate de escrita imediatamente antes do writer.
async function _eligibleUncategorizedReviewIds() {
  return new Set((await _reviewUncategorized()).map(transaction => transaction.id));
}

async function _eligiblePayeeReviewIds() {
  return new Set((await _reviewPayeeCandidates()).map(transaction => transaction.id));
}

/**
 * Descarta o que a edição individual recusa (`fetchEditLockCode`: fora do
 * orçamento, transferência, pai/filho de split). O filho de split chega às
 * revisões porque a extração achata os splits, mas gravar nele reconstrói o
 * filho e zera valor, categoria e notas.
 * @template {{id: string}} T
 * @param {T[]} transactions
 * @returns {T[]}
 */
function _withoutEditLock(transactions) {
  const { fetchEditLockCodes } = require('../actual');
  const locks = fetchEditLockCodes(transactions.map(transaction => transaction.id));
  return transactions.filter(transaction => !locks.get(transaction.id));
}

async function _reviewUncategorized() {
  const { fetchCurrentMonthUncategorized } = require('../actual');
  const accounts = await _reviewAccounts();
  return _withoutEditLock(await fetchCurrentMonthUncategorized(accounts));
}

async function _reviewPayeeCandidates() {
  const { extractPayeeCandidates } = require('../actual');
  const accounts = await _reviewAccounts();
  return _withoutEditLock(extractPayeeCandidates(accounts));
}

/**
 * Lê favorecidos e histórico para a revisão. Falha na leitura não derruba a
 * revisão: segue sem favorecido e sem histórico, só com o que a transação traz.
 * @returns {{nomes: Record<string, string>, historico: any[]}}
 */
function _payeeReviewContext() {
  try { return require('../actual').fetchPayeeReviewContext(); }
  catch (e) {
    warn(`⚠️  revisão: favorecidos e histórico indisponíveis: ${errMsg(e)}`);
    return { nomes: {}, historico: [] };
  }
}

/**
 * Transações sem categoria com o favorecido resolvido e a descrição montada
 * (favorecido + nota, sem a nota genérica da carteira).
 * @param {any[]} uncategorized @param {Record<string, string>} nomes @param {string[]} ignorarNotas
 */
function _withPayeeDescription(uncategorized, nomes, ignorarNotas) {
  const { descricaoDoLancamento } = require('../actual/captura.js');
  return uncategorized.map(t => {
    const favorecido = (t.payeeId && nomes[t.payeeId]) || '';
    const description = descricaoDoLancamento({ favorecido, nota: t.notes, favorecidoImportado: t.payee, ignorarNotas });
    return { ...t, favorecido, description };
  });
}

/**
 * Sugestões pelo histórico do favorecido, antes do modelo: o exato (confiança
 * alta) e, sem ele, um único favorecido parecido (média). Só despesa e só
 * categoria que o catálogo da revisão oferece.
 * @param {any[]} txns @param {any[]} historico @param {Array<{id: string, name: string}>} categories
 * @returns {Record<string, {categoryName: string, confidence: string}>}
 */
function _historySuggestions(txns, historico, categories) {
  const { categoriaDoHistorico } = require('../actual/captura.js');
  const offered = new Map(categories.map(c => [c.id, c.name]));
  /** @type {Record<string, {categoryName: string, confidence: string}>} */
  const out = {};
  if (historico.length === 0) return out;
  for (const t of txns) {
    if (t.amount >= 0 || !t.favorecido) continue;
    const achado = categoriaDoHistorico({ favorecido: t.favorecido, payeeId: t.payeeId, historico });
    const categoryName = achado && offered.get(achado.categoria);
    if (achado && categoryName) {
      out[t.id] = { categoryName, confidence: achado.origem === 'exato' ? 'alta' : 'média' };
    }
  }
  return out;
}

async function _buildUncategorizedReview() {
  const { fetchCategoryCatalog } = require('../actual');
  const { suggestCategories } = require('../integrations/llm');
  const { registrarChamadaDaRevisao } = require('../actual/automacao-trace.js');
  const context = createLocaleContext(config.localization.locale);

  const categories    = await fetchCategoryCatalog();
  const { nomes, historico } = _payeeReviewContext();
  const uncategorized = _withPayeeDescription(
    await _reviewUncategorized(), nomes, [context.t('captura:notes.wallet')]);

  const suggestions = _historySuggestions(uncategorized, historico, categories);
  const pending = uncategorized.filter(t => !suggestions[t.id]);
  if (llmConfigured(config.llm) && pending.length > 0) {
    try {
      // A chamada real desta tela é gravada como qualquer chamada do produtor
      // (mesmo orçamento, mesmo chamadaId do cache); sem execução fictícia.
      const items = await suggestCategories(pending, context,
        { onObservacao: registrarChamadaDaRevisao });
      if (items) for (const s of items) suggestions[s.id] = { categoryName: s.categoryName, confidence: s.confidence };
    } catch (e) { warn(`⚠️  suggestCategories (review) falhou: ${errMsg(e)}`); }
  }

  const transactions = uncategorized.map(t => ({
    id: t.id,
    accountName: t.account,
    date: t.date,
    amount: t.amount,
    currency: 'BRL',
    description: t.description,
  }));
  return { transactions, categories, suggestions };
}

// Monta os dados da revisão manual de favorecido (payee): transações de
// cartão sem payee que a regra determinística nativa do Actual (Camada 1, ver
// tools/create-card-payee-rule.js) e o filtro de ruído bancário (Camada 2) não
// resolveram, com sugestão do LLM (Camada 3, best-effort — vazia se
// LLM_SUGGEST_PAYEES=off, sem API key, ou falha). Nunca grava sozinho.
async function _buildPayeeReview() {
  const { suggestPayees } = require('../integrations/llm');
  const context = createLocaleContext(config.localization.locale);

  const candidates = await _reviewPayeeCandidates();

  const suggestions = {};
  if (config.llm.suggestPayees && llmConfigured(config.llm) && candidates.length > 0) {
    try {
      const items = await suggestPayees(candidates, context);
      if (items) for (const s of items) suggestions[s.id] = { payeeName: s.payeeName, confidence: s.confidence };
    } catch (e) { warn(`⚠️  suggestPayees (review) falhou: ${errMsg(e)}`); }
  }

  const transactions = candidates.map(t => ({
    id: t.id,
    accountName: t.account,
    date: t.date,
    amount: t.amount,
    currency: 'BRL',
    description: t.notes || '',
    notes: t.notes,
  }));
  return { transactions, suggestions };
}

/** cfg de Big4/reserva compartilhado entre daemon (aqui) e orchestration/pipeline.js. */
/** Horizonte Big-4: histórico de 12 meses + saúde da reserva + mês à frente — janela
 * fixa, independente do month-nav de /plano (por isso vive num endpoint próprio). */
// Janela do gráfico "Evolução do plano": 6 meses fechados + o corrente, a mesma
// de Relatórios antes da troca para 12. É a ÚNICA definição dessa janela — o
// modelo da página desenha o que o payload traz. Buscava 12 fechados para a
// sequência e a aderência da Constância, que saiu da página em 15/09/2026; com
// 12, a série abria com colunas vazias e o daemon lia seis relatórios mensais
// que ninguém exibia.
const PLANO_HISTORY_CLOSED_MONTHS = 6;

/** Métrica com competência neutra: nomes de mês não entram no cache financeiro.
 * @param {string} currentMonth @param {number} openingBalance @param {number} projectedExpenses */
function _oneMonthAheadFacts(currentMonth, openingBalance, projectedExpenses) {
  const { computeOneMonthAhead } = require('../actual');
  const { currentMonthLabel: _label, ...facts } = computeOneMonthAhead({
    openingBalance, projectedExpenses, currentMonthLabel: '',
  });
  return { ...facts, currentMonth };
}

/** Fim do crédito (60 dias) da leitura ao vivo; `null` sem a leitura por conta.
 * @param {ReturnType<typeof _liveLiquidity>} live */
function _creditEndOf(live) {
  return live.accountCash ? creditEndOf(accountCashView(live.accountCash).bank) : null;
}

/** Fatos da Automação para o sino: propostas novas e conflitos de confiança
 * ALTA e o veredito de integridade. Média e baixa continuam na página, mas não
 * acendem o sino — só a alta é elegível a "Aprovar e aplicar". Cada leitura que
 * falha vira `null` (não conferido), nunca ausência silenciosa; `unavailable`
 * de integridade também não é veredito.
 * @param {() => any} readStatus @param {() => any} inspect */
function _alertAutomationFacts(readStatus, inspect) {
  let status = null;
  try { status = readStatus(); }
  catch (e) { warn(`⚠️  alertas: status da automação indisponível: ${errMsg(e)}`); }
  let integrity = null;
  try { integrity = inspect()?.status ?? null; }
  catch (e) { warn(`⚠️  alertas: integridade da importação indisponível: ${errMsg(e)}`); }
  const count = value => value === undefined ? 0
    : Number.isSafeInteger(value) && value >= 0 ? value : null;
  const high = (/** @type {string} */ statusKey) =>
    count(status?.proposalCountsByConfidence?.[statusKey]?.high);
  return {
    newProposals: status ? high('new') : null,
    conflicts: status ? high('conflict') : null,
    integrity: integrity === 'divergent' ? true : integrity === 'ok' ? false : null,
  };
}

/** O Plano do mês CORRENTE para o sino: os mesmos campos que o bloco Ajustar
 * lê, com a decisão delegada a `PlanoModel.attentionView` em alertasFacts. */
function _alertPlanFacts(spending) {
  if (!spending) return null;
  return {
    budgetSemantics: spending.budgetSemantics ?? null,
    attention: spending.attention ?? [],
    unplanned: spending.unplanned ?? null,
    overBudget: spending.overBudget ?? null,
    classification: spending.classification ?? null,
  };
}

/** Agendamentos atrasados em relação a HOJE — independe do mês aberto na tela.
 * Leitura que falha vira `null` (não conferido).
 * @param {Date} now @param {(db: undefined, now: Date) => Array<{amount: number}>} [fetchOverdue] */
function _alertOverdue(now, fetchOverdue = require('../actual').fetchOverdueSchedules) {
  try { return fetchOverdue(undefined, now); }
  catch (e) { warn(`⚠️  alertas: agendamentos atrasados indisponíveis: ${errMsg(e)}`); return null; }
}

/**
 * Sino de alertas (`GET /api/alertas`): o retrato de HOJE que qualquer página
 * carrega sem o /api/dashboard. Crédito (fim e atenção), pendências, automação,
 * configuração pausada, erro de sincronização e o resumo do Plano do mês
 * corrente saem como fatos já decididos aqui — a regra mora em
 * `DashboardModel.alertasFacts` — e o cliente escreve o texto no idioma da tela.
 * "Sem categoria" é a contagem do mês corrente, a mesma do Dashboard.
 */
async function _buildAlertasData(deps = {}) {
  const { fetchMonthlySpendingReport } = require('../actual');
  const readStatus = deps.readImportRulesStatus
    || (() => require('./import-rules-http.js').readImportRulesStatus());
  const inspect = deps.inspectLocalImports
    || (() => require('../actual/import-reconciliation.js').inspectLocalImports());
  const state = deps.state ?? loadState();
  const month = _currentMonth();
  const budgetContext = await _loadBudgetContext([month]);
  // O relatório alimenta Plano e "sem categoria": se falhar, essas fontes viram
  // "não conferido" — o sino não pode sumir por causa de uma delas.
  let spending = null;
  try {
    spending = fetchMonthlySpendingReport(month, undefined, _currentMonthScheduledIncome(),
      { budgetSnapshot: _budgetSnapshot(budgetContext, month) });
  } catch (e) { warn(`⚠️  alertas: relatório do mês indisponível: ${errMsg(e)}`); }
  const accounts = spending?.accounts;
  const ledgerAccounts = [...(accounts?.onBudget ?? []), ...(accounts?.offBudget ?? [])];
  const now = new Date();
  const overdue = _alertOverdue(now, deps.fetchOverdueSchedules);
  const live = _liveLiquidity(now);
  const creditShortTerm = _contasCreditShortTerm(month);
  const facts = alertasFacts({
    creditEnd: _creditEndOf(live),
    creditShortTerm,
    accounts: { onBudget: (accounts?.onBudget ?? []).map(_alertAccount), offBudget: (accounts?.offBudget ?? []).map(_alertAccount) },
    profiles: _resolvedPublicProfiles(ledgerAccounts),
    revolving: _revolvingCards(ledgerAccounts),
    pendencias: _pendencias(live.accountCash, now),
    uncategorized: spending?.unplanned?.uncategorized ?? null,
    month,
    automation: _alertAutomationFacts(readStatus, inspect),
    configuration: { blocked: config.setupNeeded ? (config.configErrors?.length ?? 0) : 0 },
    sync: state,
    plan: _alertPlanFacts(spending),
    overdue,
  });
  _recordActiveAlerts(facts);
  return {
    ...facts,
    // Leitura de atrasados que falhou: a rota não guarda a resposta no cache.
    ...(overdue === null ? { incomplete: true } : {}),
    generatedAt: now.toISOString(),
  };
}

/** Alimenta o histórico com o retrato que o sino está vendo agora. Lê o mesmo
 * `alertasView` do cliente, no idioma confirmado, e nunca deixa uma falha do
 * histórico derrubar a rota. `unchecked` impede resolver alertas por ausência:
 * a fonte pode apenas não ter respondido neste retrato. */
function _recordActiveAlerts(facts) {
  try {
    const context = createLocaleContext(config.localization.locale);
    const model = require('../web/dashboard-model.js').createForLocale(context);
    const view = model.alertasView(facts);
    const events = view.items
      .map((/** @type {any} */ row) => require('../lib/notification-events.js').alertEventForRow(row, context))
      .filter(Boolean);
    require('../lib/notification-history.js').recordActive(events, { unchecked: Boolean(view.unchecked) });
  } catch (e) { warn(`⚠️  histórico do sino indisponível: ${errMsg(e)}`); }
}

/** Só o que a leitura de crédito usa da conta (sem transações nem saldos).
 * @param {{id: string, name: string, currency?: string}} a */
const _alertAccount = a => ({ id: a.id, name: a.name, ...(a.currency ? { currency: a.currency } : {}) });

/** Reserva da Segurança: cálculo único para o Horizonte completo e o recorte. */
async function _reserveHealthBlock() {
  if (!config.actualBudget.savingsAccountName) return { reserve: null, failed: false, notConfigured: true };
  const { fetchAvgMonthlySpending, computeReserveHealth } = require('../actual');
  try {
    const reserve = await computeReserveHealth({
      savingsAccountName:  aporteAccountNames().savingsName,
      avgSpending:         fetchAvgMonthlySpending(config.limits.avgSpendingMonths),
      reserveTargetMonths: config.actualBudget.reserveTargetMonths,
    });
    return { reserve, failed: false };
  } catch (e) {
    warn(`⚠️  horizonte reserve erro: ${errMsg(e)}`);
    return { reserve: null, failed: true };
  }
}

/** Mês à frente da Segurança: cálculo único para o Horizonte completo e o recorte. */
function _oneMonthAheadBlock(budgetMode, currentMonthStr = _currentMonth()) {
  try {
    const { fetchCashOpeningBalance, fetchMonthlyProjection } = require('../actual');
    const [year, monthNumber] = currentMonthStr.split('-').map(Number);
    const firstDayInt = dates.abDateInt(new Date(year, monthNumber - 1, 1));
    const openingBalance = fetchCashOpeningBalance(undefined, firstDayInt);
    const projection = fetchMonthlyProjection(currentMonthStr);
    const oneMonthAhead = {
      ..._oneMonthAheadFacts(currentMonthStr, openingBalance, projection.total.expense),
      openingBalance,
      projectedExpenses: projection.total.expense,
      // O cálculo continua sendo caixa inicial / despesa projetada. O modo é
      // apenas contexto para o consumidor não rotular a métrica como target
      // Tracking quando a tela está no Envelope.
      budgetMode,
    };
    return { oneMonthAhead, failed: false };
  } catch (e) {
    warn(`⚠️  oneMonthAhead erro: ${errMsg(e)}`);
    return { oneMonthAhead: null, failed: true };
  }
}

/** Recorte de Segurança do Dashboard: só reserva e mês à frente, no mês ativo.
 * Compartilha os cálculos com `_buildHorizonteData`, que preserva o contrato
 * completo para o Plano e os demais consumidores. */
async function _buildSegurancaData(now = new Date()) {
  const currentMonth = dates.monthKey(now);
  const [reserveBlock, budgetContext] = await Promise.all([
    _reserveHealthBlock(),
    _loadBudgetContext([currentMonth]),
  ]);
  const aheadBlock = _oneMonthAheadBlock(budgetContext?.mode || null, currentMonth);
  const incompleteBlocks = [];
  if (reserveBlock.failed) incompleteBlocks.push('reserve');
  if (aheadBlock.failed) incompleteBlocks.push('oneMonthAhead');
  return {
    currentMonth,
    reserve: reserveBlock.reserve,
    ...(reserveBlock.notConfigured ? { reserveNotConfigured: true } : {}),
    oneMonthAhead: aheadBlock.oneMonthAhead,
    ...(incompleteBlocks.length ? { incomplete: true, incompleteBlocks } : {}),
  };
}

/** Histórico do Big4 (seis meses fechados e o corrente), o único bloco que a
 * Evolução do Plano lê.
 * @param {Date} now */
async function _big4HistoryBlock(now) {
  const { fetchBig4History } = require('../actual');
  try {
    const scheduledIncome = _currentMonthScheduledIncome();
    const months = Array.from({ length: PLANO_HISTORY_CLOSED_MONTHS + 1 }, (_, index) =>
      dates.monthKey(new Date(now.getFullYear(),
        now.getMonth() - PLANO_HISTORY_CLOSED_MONTHS + index, 1)));
    const budgetContext = await _loadBudgetContext(months);
    const options = { includeCurrentMonth: true, scheduledIncome };
    if (budgetContext) options.budgetContextByMonth = budgetContext.snapshots;
    return {
      big4: await fetchBig4History(PLANO_HISTORY_CLOSED_MONTHS, big4Cfg(), options),
      budgetMode: budgetContext?.mode || null,
      failed: false,
    };
  } catch (e) {
    warn(`⚠️  horizonte big4 erro: ${errMsg(e)}`);
    return { big4: null, budgetMode: null, failed: true };
  }
}

/** Recorte da Evolução do Plano: só o histórico, sem reserva, dívida ou liquidez. */
async function _buildEvolucaoData(now = new Date()) {
  const { big4, failed } = await _big4HistoryBlock(now);
  return { big4, ...(failed ? { incomplete: true, incompleteBlocks: ['big4'] } : {}) };
}

async function _buildHorizonteData(now = new Date()) {
  const { fetchDebtService } = require('../actual');
  const currentMonth = dates.monthKey(now);

  /** Blocos que falharam nesta leitura: a rota não guarda o payload parcial e a
   * tela sabe qual bloco mostrar como erro em vez de "—" silencioso. */
  const incompleteBlocks = [];
  const history = await _big4HistoryBlock(now);
  const { big4 } = history;
  if (history.failed) incompleteBlocks.push('big4');

  const reserveBlock = await _reserveHealthBlock();
  const reserve = reserveBlock.reserve;
  if (reserveBlock.failed) incompleteBlocks.push('reserve');

  const aheadBlock = _oneMonthAheadBlock(history.budgetMode, currentMonth);
  const oneMonthAhead = aheadBlock.oneMonthAhead;
  if (aheadBlock.failed) incompleteBlocks.push('oneMonthAhead');

  // Dívida na renda: parcelas e juros de hoje ÷ mediana da receita dos 3 meses
  // fechados. `null` sem `categorias.dividas` — a linha some.
  let debtService = null;
  try { debtService = fetchDebtService(); }
  catch (e) {
    warn(`⚠️  horizonte dívida na renda erro: ${errMsg(e)}`);
    incompleteBlocks.push('debtService');
  }

  // Quando o crédito (caixa + cheque especial) acaba nos próximos 60 dias — a
  // mesma data do cabeçalho da Projeção, sem o cenário what-if: a soma das
  // contas bancárias, com as faturas, passando do limite. Sem a leitura por
  // conta não há data a afirmar: `null`.
  const live = _liveLiquidity(now);
  const creditEnd = _creditEndOf(live);

  // Saldo bancário até o salário: o resumo do card Agendamentos, da mesma
  // visão por conta dos 60 dias da Projeção.
  return { big4, reserve, oneMonthAhead, debtService, creditEnd, cashOutlook: cashOutlook(live.accountCash),
    pendencias: _pendencias(live.accountCash, now),
    // Falha de qualquer bloco: a rota não guarda no cache (daemon/http.js)
    // para o "tentar de novo" recalcular em vez de repetir o aviso.
    ...(incompleteBlocks.length ? { incomplete: true, incompleteBlocks } : {}) };
}

/** Status de consentimento dos itens que a descoberta ainda vê, já pela
 * allowlist pública — o que a Configuração lista e o que as pendências resumem.
 * Require TARDIO de `pluggy/items.js`: no topo ele carrega antes de
 * `lib/utils.js` terminar de reexportar `lib/state.js`. */
function _liveConsentStatuses() {
  const { consentHealthStore } = require('../actual/consent-health-store.js');
  const { publicConsentStatus, filterLiveConsentStatuses } = require('../actual/consent-health.js');
  const { resolvePluggyItems } = require('../pluggy/items.js');
  return filterLiveConsentStatuses(
    Object.values(consentHealthStore.read().items).map(entry => entry.status).filter(Boolean),
    itensDistintos(resolvePluggyItems(), loadState().pluggyConexoes),
  ).map(publicConsentStatus);
}

/**
 * Propostas pendentes de uma integração de compras, lidas do SQLite local (sem chamar a API externa).
 * `undefined`: integração não conectada; `null`: falha de leitura numa fonte conectada.
 * @param {'amazon'|'mercado-livre'} source @returns {any[]|null|undefined}
 */
function _purchaseProposals(source) {
  try {
    const { CACHE_DIR } = require('../config/config');
    const stores = require('../integrations/proposal-sources');
    if (source === 'amazon') {
      const { createAmazonManager } = require('../integrations/amazon-settings');
      _amazonManager ||= createAmazonManager(CACHE_DIR);
      return _amazonManager.status().connected ? stores.amazonStore().pending() : undefined;
    }
    const { createSettingsManager } = require('../integrations/mercado-livre-settings');
    _meliManager ||= createSettingsManager(CACHE_DIR);
    return _meliManager.service()?.status().connected ? stores.meliStore().pending() : undefined;
  } catch { return null; }
}
/** @type {any} */ let _amazonManager;
/** @type {any} */ let _meliManager;

/** Situação do secret da Pluggy: calendário da Configuração e falha da /auth gravada pelo ciclo.
 * @param {Date} now */
function _pluggySecretStatus(now) {
  return require('../pluggy/secret.js').statusDoSecret({
    criadoEm: config.pluggy.clientSecretCriadoEm, agora: now, falha: loadState().pluggySecretFalha ?? null,
  });
}

/** Situação do secret para o cartão da Pluggy na Configuração; `null` sem credenciais. */
function _pluggySecretForEditor() {
  if (!config.pluggy.clientId || !config.pluggy.clientSecret) return null;
  return _pluggySecretStatus(new Date());
}

/**
 * Pendências do Dashboard: os produtores que já existem, compostos por
 * `actual/pendencias.js`. Cada um falha sozinho e vira "não conferido".
 * "Sem categoria" não entra aqui: o Dashboard já tem a contagem do mês no
 * payload dele, e a tela junta as duas (`DashboardModel.pendenciasView`).
 * @param {ReturnType<typeof _accountCash>} accountCash @param {Date} now
 */
function _pendencias(accountCash, now) {
  const pend = require('../actual/pendencias.js');
  const names = new Map((config.actualBudget.contas || []).map(conta => [conta.id, conta.rotulo]));
  for (const conta of accountCash?.accounts || []) names.set(conta.id, conta.name);
  return pend.collectPendencias({
    saldo: () => pend.fromBalanceCheck(require('../actual').balanceCheckStore.read(), now),
    importacao: () => pend.fromCardArtifacts(
      require('../actual/import-reconciliation.js').inspectCardArtifacts(), names),
    consentimento: () => pend.fromConsent(_liveConsentStatuses()),
    'pluggy-secret': () => (config.pluggy.clientId && config.pluggy.clientSecret
      ? pend.fromPluggySecret(_pluggySecretStatus(now)) : []),
    divida: () => pend.fromStaleDebts(require('../actual').fetchManualDebtFreshness(config.actualBudget.contas)),
    // Sem a leitura por conta quem avisa é `projecao`; a fatura não repete a falha.
    fatura: () => pend.fromCardBills(accountCash?.cardBills || []),
    projecao: () => pend.fromProjection(accountCash),
    'debito-sem-captura': () => pend.fromUncapturedDebit(
      require('../actual/debito-sem-captura.js').listUncapturedDebits(dates.isoDate(now))),
    'agendamento-sem-categoria': () => pend.fromUncategorizedSchedules(
      require('../actual').fetchScheduleOccurrences(dates.oneYearAfter(dates.isoDate(now)), undefined, now)),
    'conciliacao-amazon': () => pend.fromPurchaseProposals('amazon', _purchaseProposals('amazon')),
    'conciliacao-mercado-livre': () => pend.fromPurchaseProposals('mercado-livre', _purchaseProposals('mercado-livre')),
  });
}

// Janela do histórico de Relatórios, em meses fechados. Fonte única: o rótulo
// "Histórico · N meses fechados" do frontend é preenchido a partir de
// `windowMonths` no payload, para não existir um segundo literal divergindo.
const HISTORICO_MONTHS = 12;

/**
 * Recorta uma série mensal auxiliar para a mesma janela efetiva de `meses`.
 * Essas séries vêm de queries independentes; casar pelo mês evita que o corte
 * dinâmico desloque saldos ou fluxos para a coluna errada.
 * @param {any[]} series
 * @param {string|null} startMonth
 * @param {string|null} endMonth
 */
function _withinHistoricalRange(series, startMonth, endMonth) {
  if (!startMonth || !endMonth) return [];
  return (series || []).filter(item => typeof item?.month === 'string'
    && item.month >= startMonth && item.month <= endMonth);
}

/**
 * Projeção de patrimônio a 10 anos (Housel, juros compostos): alvo de aporte do
 * mês corrente — o `budgeted` que o Plano julga e a folga diária reserva — +
 * retorno real configurável. `null` sem patrimônio positivo, sem aporte ou em
 * erro (o card Patrimônio segue sem a nota).
 * @param {any} state @param {string} currentMonth
 */
function _horizonteLongo(state, currentMonth) {
  try {
    const nwResolved = _resolveNetWorthHistory(state.netWorthHistory);
    const nwVals = Object.values(nwResolved).filter(v => v != null);
    const latestNw = nwVals.length ? Number(nwVals[nwVals.length - 1]) : 0;
    const { computeLongHorizon, fetchMonthlySpendingReport } = require('../actual');
    const atual = fetchMonthlySpendingReport(
      currentMonth, undefined, _currentMonthScheduledIncome(), { includeAccounts: false });
    return computeLongHorizon({
      netWorthCents: latestNw,
      expectedRealReturn: config.actualBudget.expectedRealReturn,
      monthlyAporteCents: (atual.investimento?.budgeted || 0) + (atual.reserva?.budgeted || 0),
    });
  } catch (e) {
    warn(`⚠️  relatorios/historico horizonte longo erro: ${errMsg(e)}`);
    return null;
  }
}

/**
 * Chave canônica do histórico: o último mês fechado. Mês em andamento e mês
 * anterior descrevem a MESMA janela (`_lastNMonths` já corta no último fechado),
 * então o cliente e o cache do servidor usam esta chave para não calcular nem
 * guardar duas vezes o mesmo histórico.
 * @param {string} [month] 'YYYY-MM'
 * @returns {string}
 */
function _canonicalHistoricoMonth(month = _currentMonth()) {
  const now = new Date();
  const currentMonth = dates.monthKey(now);
  if (month < currentMonth) return month;
  return dates.monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
}

/**
 * Séries auxiliares do histórico, cada uma tolerante à falha. O bloco que
 * falhou entra em `unavailableBlocks` (nunca vira vazio legítimo), e a rota
 * recusa cachear a resposta parcial.
 * @param {any} deps
 * @returns {{xfers: any[], saldos: any[], reservaSaldos: any[],
 *   concentracao: any|null, unavailableBlocks: string[]}}
 */
function _historicoAuxSeries(deps) {
  const {
    fetchXfersFlowHistory, fetchCashBalanceHistory, fetchReservaBalanceHistory,
    computeSpendConcentration, anchorMonth, cashClosings,
    historicalStartMonth, historicalEndMonth,
    effectiveWindowMonths, windowEndExclusive,
  } = deps;
  const unavailableBlocks = [];

  let xfers = [];
  try { xfers = fetchXfersFlowHistory(HISTORICO_MONTHS, anchorMonth); }
  catch (e) {
    unavailableBlocks.push('transferencias');
    warn(`⚠️  relatorios/historico transferências erro: ${errMsg(e)}`);
  }
  xfers = _withinHistoricalRange(xfers, historicalStartMonth, historicalEndMonth);

  // Saldo real de fechamento por mês. Tolerante a falha como `xfers`/`agenda`:
  // o card fica vazio, os outros sete continuam de pé.
  let saldos = [];
  try { saldos = fetchCashBalanceHistory(HISTORICO_MONTHS, anchorMonth, undefined, { closings: cashClosings }); }
  catch (e) {
    unavailableBlocks.push('saldos');
    warn(`⚠️  relatorios/historico saldos erro: ${errMsg(e)}`);
  }
  saldos = _withinHistoricalRange(saldos, historicalStartMonth, historicalEndMonth);

  // Mesma tolerância: sem a série, a linha "Reserva acumulada" da grade sai
  // toda em "—" e as outras onze continuam de pé.
  let reservaSaldos = [];
  try { reservaSaldos = fetchReservaBalanceHistory(HISTORICO_MONTHS, anchorMonth); }
  catch (e) {
    unavailableBlocks.push('reservaSaldos');
    warn(`⚠️  relatorios/historico reserva erro: ${errMsg(e)}`);
  }
  reservaSaldos = _withinHistoricalRange(reservaSaldos, historicalStartMonth, historicalEndMonth);

  // Concentração de gastos acompanha a janela efetivamente visível (até 12
  // meses fechados). `null` (janela curta / poucas transações) é estado
  // legítimo — o card mostra o vazio. Tolerante como os anteriores.
  let concentracao = null;
  try {
    if (effectiveWindowMonths > 0) {
      concentracao = computeSpendConcentration({
        months: effectiveWindowMonths,
        referenceDate: windowEndExclusive,
      });
    }
  } catch (e) {
    unavailableBlocks.push('concentracao');
    warn(`⚠️  relatorios/historico concentração erro: ${errMsg(e)}`);
  }

  return { xfers, saldos, reservaSaldos, concentracao, unavailableBlocks };
}

async function _buildHistoricoData(month = _currentMonth()) {
  const { fetchHistoricoCompleto, fetchXfersFlowHistory, fetchCashBalanceHistory,
          fetchReservaBalanceHistory, computeSpendConcentration,
          computeSpendTrend } = require('../actual');
  // Um passo só: `fetchHistorico` chamava o relatório mensal n vezes e
  // descartava o nível de categoria, que é exatamente o que a grade precisa.
  const now = new Date();
  const currentMonth = dates.monthKey(now);
  const anchorMonth = _canonicalHistoricoMonth(month);
  const end = new Date(Number(anchorMonth.slice(0, 4)), Number(anchorMonth.slice(5)) - 1, 1);
  const historyMonths = Array.from({ length: HISTORICO_MONTHS }, (_, index) => {
    const date = new Date(end.getFullYear(), end.getMonth() - (HISTORICO_MONTHS - 1) + index, 1);
    return dates.monthKey(date);
  });
  const budgetContext = await _loadBudgetContext(historyMonths);
  const historyResult = budgetContext
    ? fetchHistoricoCompleto(HISTORICO_MONTHS, anchorMonth, undefined, { budgetContextByMonth: budgetContext.snapshots })
    : fetchHistoricoCompleto(HISTORICO_MONTHS, anchorMonth);
  const { meses, grade, cashClosings } = historyResult;
  const effectiveWindowMonths = meses.length;
  const historicalStartMonth = meses.length > 0 ? meses[0].month : null;
  const historicalEndMonth = meses.length > 0 ? meses[meses.length - 1].month : null;
  // `referenceDate` das janelas de ledger é limite EXCLUSIVO (`date < início do
  // mês da referência`). A grade termina no último mês histórico visível,
  // inclusive; o limite é o 1º dia do mês seguinte a ele. No mês corrente o
  // último visível é o anterior e o limite é o 1º do corrente.
  const windowEndExclusive = new Date(end.getFullYear(), end.getMonth() + 1, 1);
  const state = loadState();

  // Falha numa série auxiliar não vira "sem dados": a resposta nomeia o bloco
  // para a tela mostrar indisponível (distinto de vazio legítimo) e o cache da
  // rota recusa guardar a resposta parcial.
  const { xfers, saldos, reservaSaldos, concentracao, unavailableBlocks } = _historicoAuxSeries({
    fetchXfersFlowHistory, fetchCashBalanceHistory, fetchReservaBalanceHistory,
    computeSpendConcentration, anchorMonth, cashClosings,
    historicalStartMonth, historicalEndMonth,
    effectiveWindowMonths, windowEndExclusive,
  });

  // Tendência de gasto (lifestyle creep) sobre até 18 meses de razão — janela
  // maior que a grade de 12 meses de propósito: inclinação sustentada só aparece
  // no longo. `null` (menos de 6 meses de dado) é estado legítimo.
  let tendencia = null;
  try {
    tendencia = computeSpendTrend({ months: 18, referenceDate: windowEndExclusive });
  } catch (e) { warn(`⚠️  relatorios/historico tendência erro: ${errMsg(e)}`); }

  const horizonteLongo = _horizonteLongo(state, currentMonth);

  return {
    meses,
    grade,
    windowMonths: effectiveWindowMonths,
    budgetSemantics: budgetContext ? {
      mode: budgetContext.mode,
      available: [...budgetContext.snapshots.values()].every(snapshot => snapshot.available),
      reason: [...budgetContext.snapshots.values()].find(snapshot => !snapshot.available)?.unavailableReason || null,
      referenceKind: budgetContext.mode === 'envelope' ? 'funding' : 'target',
    } : null,
    saldos,
    reservaSaldos,
    netWorthHistory: _resolveNetWorthHistory(state.netWorthHistory, historicalStartMonth, historicalEndMonth),
    netWorthEntries: netWorthEntrants(state.netWorthHistory, historicalStartMonth, historicalEndMonth),
    xfers,
    concentracao,
    unavailableBlocks,
    tendencia,
    horizonteLongo,
    fixedRatioMax:        config.actualBudget.fixedRatioMax,
    // A faixa de estouro tolerado da série de rigidez viaja com o teto: ela é
    // regra de domínio (`actual/plano.js`), e a página não pode ter a sua cópia
    // — o `target + 10` daqui e o de `lib/state.js` eram dois literais soltos.
    warnMarginPp:         WARN_MARGIN_PP,
  };
}

/** Executa um fetch de bucket da agenda isoladamente: uma falha individual vira
 * lista vazia (loga warn) em vez de derrubar a agenda inteira via Promise.all.
 * O `failed` viaja até o payload para a tela não vender indisponibilidade como
 * "sem compromissos".
 * @template Row @param {string} label @param {() => Row[]|Promise<Row[]>} fn */
async function _fetchBucket(label, fn) {
  try { return { rows: await fn(), failed: false }; }
  catch (e) { warn(`⚠️  agenda bucket ${label} erro: ${errMsg(e)}`); return { rows: [], failed: true }; }
}

async function _buildAgenda(readSchedules = _pendingSchedulesReader(), today = todayStr()) {
  const { fetchTodaySchedules, fetchOverdueSchedules,
          fetchScheduleCategories, fetchScheduleAccounts } = require('../actual');
  const [hojeBucket, overdueBucket, restanteBucket] = await Promise.all([
    _fetchBucket('hoje', fetchTodaySchedules),
    _fetchBucket('overdue', () => fetchOverdueSchedules(undefined, undefined, readSchedules())),
    _fetchBucket('restanteMes', readSchedules),
  ]);
  const hoje = hojeBucket.rows;
  const overdue = overdueBucket.rows;
  const restanteMes = restanteBucket.rows;
  const incomplete = hojeBucket.failed || overdueBucket.failed || restanteBucket.failed;
  let catMap = {};
  try { catMap = fetchScheduleCategories(); } catch (e) { warn(`⚠️  fetchScheduleCategories erro: ${errMsg(e)}`); }
  let acctMap = {};
  try { acctMap = fetchScheduleAccounts(); } catch (e) { warn(`⚠️  fetchScheduleAccounts erro: ${errMsg(e)}`); }
  // Grupo Xfers é técnico (CLAUDE.md) e não ganha ícone de categoria na linha,
  // menos o aporte configurado (Reserva, Investimentos): `scheduleDisplayCategory`.
  const contributionIds = _contributionCategoryIds();
  // `accountName`/`accountType` alimentam a coluna Conta; conta ausente vira
  // null e a linha renderiza a célula vazia (nunca um "Conta" inventado).
  const withCat = s => {
    const entry = catMap[s.id];
    const group = entry?.group ?? null;
    const accountName = acctMap[s.id]?.name ?? null;
    return {
      category: scheduleDisplayCategory(
        { category: entry?.category, catId: entry?.catId, group }, contributionIds),
      group,
      accountName,
      accountType: accountName ? _getAccountType(accountName) : null,
    };
  };
  // fetchOverdueSchedules (projeção da timeline, actual/cash-events.js) retorna
  // { id, occurrenceId, name, amount, dueDate, daysLate } — `date` vem do vencimento
  // original. fetchTodaySchedules já traz date/amount/paid prontos.
  const occurrenceRecords = scheduleOccurrencesStore.read().schedules;
  // Vencimento que um pagamento deixou para trás: a Agenda ainda oferece "Pagar", também
  // em "Próximos" (o de sábado, visto no domingo, ainda não está em atraso).
  const leftPending = (id, date) => (
    occurrenceRecords[id]?.occurrences[date]?.status === 'pendente' ? { payable: true } : {});
  const atrasados = overdue.map(s => ({
    id: s.id, occurrenceId: s.occurrenceId,
    name: s.name, date: s.adjustedDate ?? s.dueDate, amount: s.amount, daysLate: s.daysLate,
    // Data mostrada é a do dia útil; as ações seguem pelo vencimento do Actual.
    ...(s.adjustedDate ? { originalDueDate: s.dueDate } : {}),
    transfer: s.transfer === true,
    ...(s.parts ? { parts: s.parts } : {}),
    divergence: s.divergence === true,
    ...leftPending(s.id, s.dueDate),
    nextDate: s.nextDate ?? null,
    ...withCat(s),
  }));
  const hojeNormalized = hoje.map(s => ({
    id: s.id, name: s.name, date: s.date, originalDueDate: s.originalDueDate,
    amount: s.amount, transfer: s.transfer === true,
    ...(s.parts ? { parts: s.parts } : {}),
    ...withCat(s),
    status: s.paid ? 'paid' : 'pending',
  }));
  // Os pendentes do mês incluem hoje e os atrasados (datados de hoje) — a agenda
  // mostra cada um em sua própria seção, então "Próximos" descarta os dois pelo
  // flag `overdue` e pela data, sem depender de o atrasado vir datado de hoje.
  const restanteSorted = restanteMes
    .filter(s => !s.overdue && s.date !== today)
    .map(s => ({ ...s, ...withCat(s), ...leftPending(s.id, s.originalDueDate) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { hoje: hojeNormalized, atrasados, restanteMes: restanteSorted, incomplete };
}

/**
 * Caixa de hoje, liquidez, os eventos conhecidos dos próximos 60 dias e a
 * leitura por conta (`accountCash`), que é o insumo de "quando o crédito acaba".
 * Um lugar só para o payload da Projeção e para a Segurança do Dashboard — a
 * data das duas telas sai da mesma regra (`LiquidezModel.creditEnd`) sobre
 * estes mesmos números. Cada leitura degrada
 * sozinha: falhou, o campo fica `null`/indisponível, nunca zero.
 * @param {Date} agora
 */
function _liveLiquidity(agora) {
  const { fetchFinancialPosition, fetchProjecaoCaixa } = require('../actual');
  const tomorrowInt = dates.abDateInt(
    new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1));
  let saldoHoje = null, liquidez = null, saldoIndisponivel = false;
  let position = null;
  try {
    const live = fetchFinancialPosition(tomorrowInt);
    position = live;
    saldoHoje = live.saldoTotal;
    // `contas` não entra em `liquidez`: sai só na visão por conta
    // (`_accountCash`). Os aliases mantêm caches de clientes anteriores legíveis.
    liquidez = {
      caixa: live.caixa,
      limiteTotal: live.limiteTotal,
      limiteUsado: live.limiteUsado,
      limiteLivre: live.limiteLivre,
      liquidezDisponivel: live.liquidezDisponivel,
      disponivel: live.liquidezDisponivel,
      folgaCredito: live.limiteLivre,
    };
  } catch (e) {
    saldoIndisponivel = true;
    warn(`⚠️  posição viva erro: ${errMsg(e)}`);
  }
  let projecao = [], projecaoIndisponivel = false;
  try { projecao = fetchProjecaoCaixa(60, undefined, agora); }
  catch (e) {
    projecaoIndisponivel = true;
    warn(`⚠️  projeção de 60 dias erro: ${errMsg(e)}`);
  }
  return { saldoHoje, liquidez, saldoIndisponivel, projecao, projecaoIndisponivel,
    accountCash: _accountCash(position, agora) };
}

/**
 * A visão por conta dos 60 dias no payload: a leitura de `actual/saldo-bancario.js`
 * com os eventos pela allowlist pública. `null` sem posição ou com leitura
 * falha: indisponível, nunca vazio.
 * @param {ReturnType<import('../actual/position.js')['fetchFinancialPosition']>|null} position
 * @param {Date} now
 */
function _accountCash(position, now) {
  if (!position) return null;
  try {
    const cash = require('../actual/saldo-bancario.js').fetchAccountCash(position, now);
    return { ...cash, events: cash.events.map(_publicCashEvent) };
  } catch (error) {
    warn(`⚠️  saldo bancário por conta erro: ${errMsg(error)}`);
    return null;
  }
}

/** O que a visão por conta lê de cada evento — o resto da timeline não sai no ar.
 * `scheduleId` fica: é por ele que o cenário acha as ocorrências de uma dívida,
 * inclusive as prestações que já viraram lançamento futuro (id da transação).
 * @param {any} event */
function _publicCashEvent(event) {
  return {
    id: event.id, kind: event.kind, name: event.name, date: event.date, amount: event.amount,
    originalDueDate: event.originalDueDate ?? null,
    account: event.account ?? null, transferAccount: event.transferAccount ?? null, peerId: event.peerId ?? null,
    sourceOffbudget: Boolean(event.sourceOffbudget), sourceClosed: Boolean(event.sourceClosed),
    sourceMissing: Boolean(event.sourceMissing),
    catId: event.catId ?? null, category: event.category ?? null,
    scheduleId: event.scheduleId ?? null, overdue: Boolean(event.overdue),
  };
}

async function _buildForecastData() {
  const {
    shapeForecastForWeb,
    computeNetWorthProjection, fetchOffBudgetProjectionInputs,
    fetchCashOpeningBalance, fetchAccountBalanceByRole,
  } = require('../actual');
  // Janela rolante de 12 meses (cruza a virada do ano), com o contexto do
  // orçamento: Envelope ganha capacidade e diagnóstico de financiamento,
  // Tracking ganha o limite explícito do plano — a mesma leitura do e-mail e do
  // registro de projeções emitidas.
  // Qualquer bloco que não deu para ler marca a resposta `incomplete`.
  let leituraFalhou = false;
  /** @param {string} bloco @param {unknown} erro */
  const falhou = (bloco, erro) => { leituraFalhou = true; warn(`⚠️  ${bloco}: ${errMsg(erro)}`); };
  const { data, budgetContext } = await require('../actual/projecao-emitida.js').fetchForecastWithContext(
    e => falhou('contexto de orçamento indisponível', e));

  // Duas âncoras distintas, de propósito:
  //   saldoBase = fechamento do mês anterior → ancora a série mensal, cujo primeiro
  //     mês já é o mês corrente inteiro (realizado + pendente). Ancorar no saldo vivo
  //     contaria o realizado do mês duas vezes (ver doc de shapeForecastForWeb).
  //   saldoHoje = posição viva → rótulo/tooltip e âncora do piso de liquidez.
  const { abDateInt, isoDate, addDays } = require('../lib/dates.js');
  const agora = new Date();
  const y = agora.getFullYear(), m = agora.getMonth(), d = agora.getDate();
  const asOf = isoDate(agora);
  const projecaoFim = addDays(asOf, 60);
  const primeiroDoMes = abDateInt(new Date(y, m, 1));
  const tomorrowInt = abDateInt(new Date(y, m, d + 1));
  const live = _liveLiquidity(agora);
  const { saldoHoje, liquidez, projecao, projecaoIndisponivel } = live;
  let saldoBase = 0, reservaHoje = null;
  let saldoBaseIndisponivel = false, saldoIndisponivel = live.saldoIndisponivel;
  try {
    saldoBase = fetchCashOpeningBalance(undefined, primeiroDoMes) + (data.aberturaNoMes || 0);
  } catch (e) {
    saldoBaseIndisponivel = true;
    saldoIndisponivel = true;
    warn(`⚠️  forecast saldo mensal erro: ${errMsg(e)}`);
  }
  try {
    reservaHoje = fetchAccountBalanceByRole('reserva', tomorrowInt);
  } catch (e) {
    falhou('forecast saldo da reserva erro', e);
  }

  const shaped = shapeForecastForWeb(data, big4Cfg(), saldoBase, saldoHoje);
  shaped.kpis.reservaHoje = reservaHoje;
  // O saldo vivo falhou: `saldoHoje` é o valor de contingência, não uma leitura.
  if (live.saldoIndisponivel) shaped.kpis.saldoHojeIndisponivel = true;
  // O mensal ainda pode ser exibido como resultado do período, mas zero não é
  // uma âncora financeira válida para runway quando a leitura falhou.
  if (saldoBaseIndisponivel) shaped.kpis.saldoBase = null;
  // Sem sinalizar, a página renderizaria a semântica antiga ("resultado do período")
  // sob o rótulo "saldo projetado" — número plausível e errado.
  if (saldoIndisponivel) shaped.kpis.saldoIndisponivel = true;

  // Patrimônio = caixa on-budget projetado + contas off-budget. A âncora
  // off-budget usa o MESMO corte do saldoBase (1º dia do mês corrente): as duas
  // metades precisam ancorar na mesma data para a soma ser patrimônio.
  //
  // Roda DEPOIS do `saldoBase = null` acima de propósito — sem âncora de caixa
  // não há patrimônio, e `computeNetWorthProjection` devolve null em vez de um
  // número plausível que ninguém auditaria.
  let netWorthProjection = null;
  try {
    const offBudget = fetchOffBudgetProjectionInputs(
      primeiroDoMes, data.histMonths || []);
    netWorthProjection = computeNetWorthProjection(shaped, data, offBudget);
  } catch (e) { falhou('forecast projeção patrimônio erro', e); }

  const primeiroMesTotais = data.fcMonths?.[data.inicioTotais];

  const painel = _scenarioBlocks(live, shaped);

  return {
    ...shaped,
    // O ano da visão anual, o mesmo que actual/ano-civil.js escolhe.
    anoCivil: primeiroMesTotais == null ? null : Math.floor(primeiroMesTotais / 100),
    ...painel.blocos,
    netWorthProjection,
    projecao,
    liquidez,
    asOf,
    projecaoFim,
    projecaoIndisponivel,
    // Leitura transitória falhou: a rota não guarda o payload degradado, senão
    // o "saldo indisponível" ficaria servido até o cache vencer.
    ...(leituraFalhou || painel.falhou || saldoIndisponivel || projecaoIndisponivel
      ? { incomplete: true } : {}),
    budgetSemantics: budgetContext ? {
      mode: budgetContext.mode,
      available: [...budgetContext.snapshots.values()].every(snapshot => snapshot.available),
      reason: [...budgetContext.snapshots.values()].find(snapshot => !snapshot.available)?.unavailableReason || null,
      referenceKind: budgetContext.mode === 'envelope' ? 'funding' : 'target',
    } : null,
  };
}

/** Os blocos do painel da Projeção. `falhou` marca leitura que não deu para fazer; ausência
 * legítima (sem dívida, holerite ou parcela) não marca.
 * @param {ReturnType<typeof _liveLiquidity>} live @param {any} shaped */
function _scenarioBlocks(live, shaped) {
  let falhaDaFolha = false;
  const blocos = {
    futureInstallments: _futureInstallments(),
    debts: _scenarioDebts(),
    payroll: _scenarioPayroll(live, shaped, () => { falhaDaFolha = true; }),
    accountCash: live.accountCash,
  };
  // Nos outros três, `null` só sai de leitura que falhou.
  const falhou = falhaDaFolha
    || [blocos.futureInstallments, blocos.debts, blocos.accountCash].includes(null);
  return { blocos, falhou };
}

/** O ano civil da Projeção: realizado dos meses fechados, projetado dos demais e orçado. */
async function _buildForecastAnoData() {
  let semContexto = false;
  const year = await require('../actual/ano-civil.js').fetchAnoCivil({
    big4Cfg: big4Cfg(),
    onContextError: e => {
      semContexto = true;
      warn(`⚠️  contexto de orçamento indisponível: ${errMsg(e)}`);
    },
  });
  return { ...year, temHolerite: _hasPayslip(), ...(semContexto ? { incomplete: true } : {}) };
}

/** Há holerite importado. Leitura falha conta como não: só muda a explicação de um tooltip. */
function _hasPayslip() {
  try {
    const doc = require('../actual/holerite.js').payslipStore.read();
    return !!doc && Object.keys(doc.holerites).length > 0;
  } catch (error) {
    warn(`⚠️  holerite indisponível: ${errMsg(error)}`);
    return false;
  }
}

/** Janela semanal independente do mês navegado: oito finais de semana
 * completos + o atual, com totais por dia, categoria e transação. */
function _buildWeekendSpendingData() {
  return require('../actual').fetchWeekendSpending();
}

/** Juros, IOF e tarifas dos últimos 365 dias — o que dá para identificar sem
 * inventar a separação principal × juros (`actual/custo-dinheiro.js`). */
function _buildMoneyCostData() {
  return require('../actual').fetchMoneyCost();
}

/** Pagamentos mensais ativos e os que pararam, com reajuste (`actual/recorrencias.js`). */
function _buildRecurringData() {
  return require('../actual').fetchRecurring();
}

/** Compras dos últimos 30 dias acima de 4× a mediana da categoria (`actual/fora-do-padrao.js`). */
function _buildOutliersData() {
  return require('../actual').fetchOutliers();
}

/** Dias sem gasto livre em 30 e 90 dias terminando ontem (`actual/dias-sem-gasto.js`). */
function _buildSpendFreeDaysData() {
  return require('../actual').fetchSpendFreeDays();
}

/** Escada do próximo real livre: dívida ou Reserva (`actual/divida-ou-reserva.js`). */
function _buildDebtOrReserveData() {
  return require('../actual').fetchDebtOrReserve();
}

/** Quantos meses à frente uma página de agendamentos navega, no máximo. */
const FUTURE_MONTHS_CAP = 12;

/**
 * Limites de mês navegável pelo seletor do frontend. `min` é o mês mais antigo
 * com transações e `max` o mês em andamento (os dois caem nele com a base
 * vazia). `maxByPage` é o teto de cada página que mostra mês futuro: o último
 * mês em que ELA tem dado, nunca antes do mês em andamento. Página fora do mapa
 * para em `max`.
 *
 * Transações vai até o último lançamento. O Dashboard mostra agendamentos, que
 * se repetem sem fim: o teto dele é o maior entre o último lançamento e o
 * último mês orçado (até onde o usuário planejou). O Plano vai até o último mês
 * orçado. Os dois param em `FUTURE_MONTHS_CAP` meses à frente.
 * @returns {{min: string, max: string,
 *   maxByPage: {transacoes: string, dashboard: string, plano: string}}}
 */
function _buildMonthRangeData() {
  const actual = require('../actual');
  const max = _currentMonth();
  let earliest, latest, budgetedRaw;
  if (typeof actual.fetchMonthRangeBounds === 'function') {
    ({ earliest, latest, budgeted: budgetedRaw } = actual.fetchMonthRangeBounds());
  } else {
    earliest = actual.fetchEarliestTxnMonth();
    latest = actual.fetchLatestTxnMonth();
    budgetedRaw = actual.readLatestBudgetMonth();
  }
  const min = earliest || max;
  const ceiling = month => (month && month > max ? month : max);
  const transacoes = ceiling(latest);
  let cap = max;
  for (let step = 0; step < FUTURE_MONTHS_CAP; step++) cap = nextMonth(cap);
  const capped = month => (month < cap ? month : cap);
  const budgeted = ceiling(budgetedRaw);
  const dashboard = capped(transacoes > budgeted ? transacoes : budgeted);
  return { min, max, maxByPage: { transacoes, dashboard, plano: capped(budgeted) } };
}

/**
 * Quantas pendências cada revisão de Transações tem. As revisões só existem no
 * mês em andamento; fora dele, `null`. Mesma elegibilidade que a escrita confere,
 * sem LLM: o cliente decide por ela se monta a faixa, em vez de montar
 * "Carregando sugestões…" e apagá-la quando a resposta vem vazia — o que fazia a
 * faixa piscar em toda abertura sem pendência. Falha ⇒ `null`: o cliente volta a
 * perguntar às rotas de sugestão, como antes.
 * @param {string} month
 * @returns {Promise<{category: number, payee: number}|null>}
 */
async function _reviewCounts(month, currentMonth = _currentMonth()) {
  if (month !== currentMonth) return null;
  try {
    const [category, payee] = await Promise.all([
      _eligibleUncategorizedReviewIds(), _eligiblePayeeReviewIds(),
    ]);
    return { category: category.size, payee: payee.size };
  } catch (e) {
    warn(`⚠️  contagem das revisões de Transações falhou: ${errMsg(e)}`);
    return null;
  }
}

/** Descontos dos holerites creditados no mês, como `payslipLines` somente leitura; sem holerite,
 * nada. Falha na leitura não derruba a lista: fica sem as linhas, com aviso e marcada `incomplete`
 * para a rota não guardar a resposta. @param {string} month @param {Date} now */
function _payslipLines(month, now) {
  try {
    const { payslipCreditMonth } = require('../actual/plano.js');
    const doc = require('../actual/holerite.js').payslipStore.read();
    const payslips = Object.values(doc?.holerites ?? {})
      .filter(p => payslipCreditMonth(p) === month);
    if (!payslips.length) return {};
    const report = require('../actual').fetchMonthlySpendingReport(month, undefined, 0,
      { includeAccounts: false, includeTransactions: false, referenceDate: now, payslipDoc: doc });
    const lines = require('../actual/holerite-lancamentos.js')
      .payslipLinesFromReport(report, { month, today: dates.isoDate(now), payslips });
    return lines.length ? { payslipLines: lines } : {};
  } catch (e) {
    warn(`⚠️  linhas do holerite indisponíveis em Transações: ${errMsg(e)}`);
    return { incomplete: true };
  }
}

/** @param {string} month @param {boolean} [recent] recorte do card "Últimas
 * transações" do Dashboard: todas as de hoje e o complemento até cinco do mês,
 * sem as contagens de revisão que só a página de Transações usa. */
async function _buildTransacoesData(month, recent = false, now = new Date()) {
  const { fetchMonthTransactions } = require('../actual');
  const currentMonth = dates.monthKey(now);
  const today = dates.isoDate(now);
  if (recent === true && month === currentMonth) {
    // O recorte é aplicado na leitura (SQL) antes de enriquecer: todas as de
    // hoje e o complemento até cinco do mês, sem carregar o mês inteiro.
    // `today` é a data de referência do recorte para o cliente não filtrar
    // pelo relógio do navegador, que pode estar em outro dia do mês.
    const transactions = fetchMonthTransactions(month, { recent: true, today })
      .map(t => ({ ...t, accountType: _getAccountType(t.accountName) }));
    return {
      transactions: recentTransactions(transactions, month, today),
      currentMonth,
      today,
    };
  }
  // `accountType` alimenta o logo/fallback da coluna Conta (`txnAccountHtml`),
  // como no Dashboard e em Contas.
  const transactions = fetchMonthTransactions(month)
    .map(t => ({ ...t, accountType: _getAccountType(t.accountName) }));
  // As linhas do holerite vão à parte: só a página de Transações as junta à lista, e quem lê
  // `transactions` (card do Dashboard, histórico dos gráficos) continua sem elas.
  const payslip = _payslipLines(month, now);
  return {
    transactions, currentMonth, reviewCounts: await _reviewCounts(month, currentMonth), ...payslip,
  };
}

module.exports = {
  _currentMonth, _quoteOfDay, _getAccountType, _resolveNetWorthHistory,
  _buildDashboardData, _buildContasData, _buildPlanoData,
  _buildMesData, _buildAgenda, _dashboardAgenda, _buildUncategorizedReview, _buildPayeeReview,
  _eligibleUncategorizedReviewIds, _eligiblePayeeReviewIds,
  _buildHorizonteData, _buildEvolucaoData, _buildSegurancaData, _buildAlertasData, _recordActiveAlerts, _buildHistoricoData,
  _canonicalHistoricoMonth, _buildForecastData, _buildForecastAnoData, _buildTransacoesData,
  _liveLiquidity, _payrollSalary, _liveConsentStatuses, _pluggySecretForEditor, _pendencias,
  _buildMonthRangeData,
  _buildMercadoData,
  _buildHoleriteData,
  _buildAgendamentosData,
  _buildWeekendSpendingData,
  _buildMoneyCostData,
  _buildRecurringData,
  _buildOutliersData,
  _buildSpendFreeDaysData,
  _buildDebtOrReserveData,
};
