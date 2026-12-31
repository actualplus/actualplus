'use strict';
// @ts-check
// Orçamento mensal, agendamentos e cálculos de fluxo derivado (folga, savings rate).

const config = require('../config/config.js');
const { warn, errMsg, todayStr, isUSDAccount, isTransferGroup } = require('../lib/utils.js');
const { accountCash, salaryHorizon } = require('../web/liquidez-model.js');
const dates  = require('../lib/dates.js');
const { classifyEntry, aporteCategoryIds, aberturaSql } = require('./classificacao.js');
const { fetchTransactions } = require('./sdk.js');
const { withDb, _transferExclusionSql } = require('./db.js');
const { fetchFlowRows, monthWindow } = require('./fluxo.js');
const { _bucketizeRow, _bucketSets } = require('./insights.js');
const { resolveAporteCategoryIds } = require('./aportes.js');
const { loadBudgetContext, readBudgetMode, readRawAllocations, buildIncomeExpectation } = require('./budget-semantics.js');
const { recordDailyBudgetUnavailable } = require('./budget-observability.js');

async function fetchBudgetMonth(month = dates.monthKey()) {
  const requestedMonth = String(month);
  const context = await loadBudgetContext([requestedMonth]);
  const raw = context.rawByMonth.get(requestedMonth);
  if (raw) return raw;
  if (context.missingMonths.includes(requestedMonth)) {
    throw new Error(`Actual Budget month does not exist: ${requestedMonth}`);
  }
  throw new Error(`Actual Budget month is unavailable: ${requestedMonth}`);
}

/**
 * Realizado do mês por categoria, da mesma fonte e com o mesmo corte da tela
 * Plano: o mês em andamento termina HOJE (inclusive) e o fechado vai até o fim
 * do mês. O valor mantém o sinal do Actual (despesa negativa, receita positiva),
 * para ser aplicado direto sobre o snapshot de `getBudgetMonth`.
 *
 * @param {string} month  'YYYY-MM'
 * @param {Date} [now]
 * @param {import('better-sqlite3').Database} [db]  banco já aberto (testes)
 * @returns {{partial: boolean, income: number, spent: number, byCategory: Map<string, number>}}
 */
function fetchMonthActivity(month, now = new Date(), db = null) {
  const run = database => {
    const { from, to, partial } = monthWindow(month, now);
    const byCategory = new Map();
    let income = 0;
    let spent = 0;
    for (const row of fetchFlowRows(database, { from, to })) {
      if (row.kind === 'abertura') continue;
      const net = row.credit - row.debit;
      if (row.categoryId) byCategory.set(row.categoryId, (byCategory.get(row.categoryId) || 0) + net);
      if (row.kind === 'receita') income += net;
      else if (row.kind === 'despesa') spent += net;
    }
    return { partial, income, spent, byCategory };
  };
  return db ? run(db) : withDb(run);
}

/**
 * O que o total do Actual soma e não é receita nem despesa: o saldo inicial, por
 * categoria, e as categorias de aporte. Para quem parte do snapshot do Actual.
 * @param {string} month  'YYYY-MM'
 * @param {Date} [now]
 * @param {import('better-sqlite3').Database} [db]
 * @returns {{aporteCategoryIds: Set<string>, openings: Map<string, number>}}
 */
function fetchMonthExclusions(month, now = new Date(), db = null) {
  const run = database => {
    const openings = new Map();
    for (const row of fetchFlowRows(database, monthWindow(month, now))) {
      if (row.kind !== 'abertura' || !row.categoryId) continue;
      openings.set(row.categoryId, (openings.get(row.categoryId) || 0) + row.credit - row.debit);
    }
    return { aporteCategoryIds: aporteCategoryIds(database), openings };
  };
  return db ? run(db) : withDb(run);
}

// Retorna receita prevista vs recebida por categoria. Quando o snapshot já foi
// carregado na borda, ele é a fonte dos valores; o caminho sem snapshot existe
// apenas para consumidores legados de Tracking.
function fetchIncomeBreakdown(month, snapshotOrOptions = null, schedules = []) {
  const options = snapshotOrOptions && snapshotOrOptions.snapshot
    ? snapshotOrOptions
    : { snapshot: snapshotOrOptions, schedules };
  const snapshot = options.snapshot;
  if (snapshot && !snapshot.available) return [];
  if (snapshot?.available) {
    const rows = snapshot.groups
      // Grupo técnico (Xfers) é transferência, não receita: se ele estiver
      // marcado como renda por engano, o orçamento dele não pode alimentar a
      // receita prevista. Mesmo contrato de `actual/fluxo.js`.
      .filter(group => group.isIncome && !isTransferGroup(group.name))
      .flatMap(group => group.categories.map(category => {
        // O Actual soma o saldo inicial no recebido; ele não é receita.
        const received = category.received - (options.openings?.get(category.id) ?? 0);
        return {
          name: category.name,
          budgeted: snapshot.mode === 'tracking' ? (category.allocated ?? 0) : 0,
          received,
          remaining: snapshot.mode === 'tracking'
            ? Math.max(0, (category.allocated ?? 0) - received)
            : 0,
        };
      }))
      .filter(row => row.budgeted > 0 || row.received > 0);
    return rows;
  }
  return withDb(db => {
    const mode = readBudgetMode(db);
    const budgetByCategory = new Map(
      readRawAllocations(db, mode, month).map(row => [row.category, row.amount]));
    const [year, mon] = month.split('-').map(Number);
    const startDate = dates.abDateInt(new Date(year, mon - 1, 1));
    const nextMonth = dates.abDateInt(new Date(year, mon));  // 1st of next month

    const rows = db.prepare(`
      SELECT c.id, c.name,
        COALESCE(SUM(CASE WHEN t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
                          THEN t.amount ELSE 0 END), 0) AS received
      FROM categories c
      JOIN category_groups g ON c.cat_group = g.id
      LEFT JOIN transactions t ON t.category = c.id
                              AND t.date >= ? AND t.date < ?
                              AND t.tombstone = 0
                              AND (t.isParent IS NULL OR t.isParent = 0)
                              AND (t.transferred_id IS NULL OR t.transferred_id = '')
                              AND NOT ${aberturaSql(db)}
      WHERE c.tombstone = 0 AND g.is_income = 1 AND g.tombstone = 0
        AND ${_transferExclusionSql('g')}
      GROUP BY c.id
      ORDER BY COALESCE(received, 0) DESC
    `).all(startDate, nextMonth).map(row => ({
      ...row,
      budgeted: mode === 'tracking' ? (budgetByCategory.get(row.id) ?? 0) : 0,
    })).filter(row => row.budgeted > 0 || row.received > 0);

    return rows.map(r => ({
      name:      r.name,
      budgeted:  r.budgeted,
      received:  r.received,
      remaining: r.budgeted > r.received ? r.budgeted - r.received : 0,
    }));
  });
}

/**
 * Compatibility helper for callers that need the aggregate contract rather
 * than the per-category legacy array.
 * @param {{mode?: 'tracking'|'envelope', received?: number, budgeted?: number,
 *   partial?: boolean, schedules?: Array<{amount?: number|{num1?: number}, completed?: boolean, tombstone?: boolean,
 *     isIncome?: number|boolean|null, transfer?: boolean, categoryId?: string|null}>}} input
 */
function incomeExpectation(input = {}) {
  const scheduled = (input.schedules || []).reduce((sum, row) => {
    if (!row || row.completed || row.tombstone) return sum;
    const amount = _scheduleSign({ amount: row.amount ?? 0 });
    // A mesma decisão de `classifyEntry`/`sumScheduledIncome`: transferência
    // identificada vence `isIncome`; crédito em categoria de despesa/sem
    // categoria é reembolso, não receita prevista.
    if (amount <= 0 || classifyEntry(/** @type {any} */ (row)) !== 'receita') return sum;
    return sum + amount;
  }, 0);
  return buildIncomeExpectation({ ...input, scheduled });
}


// Extrai o valor numérico de um schedule cru do SDK — `amount` pode chegar como
// número simples ou como range `{num1, num2}`. Usado no desempate
// receita-antes-de-despesa das agendas (todo "quadro de agendamento" lista crédito
// primeiro em caso de empate na mesma data — sem campo `type` dedicado, o sinal de
// `amount` é a única fonte).
/** @param {{amount: number|{num1?: number}}} s @returns {number} */
function _scheduleSign(s) {
  return typeof s.amount === 'number' ? s.amount : (s.amount?.num1 || 0);
}


async function fetchMonthCategorizationRate(accounts) {
  const startOfMonth = dates.isoDate(dates.startOfMonth());
  let total = 0, uncategorized = 0;
  for (const acct of accounts) {
    try {
      const txns = _flattenTxnsForRate(await fetchTransactions(acct.id, startOfMonth, todayStr()));
      for (const t of txns) {
        if (t.transfer_id) continue;
        total++;
        if (!t.category) uncategorized++;
      }
    } catch (e) {
      warn(`  ⚠️  taxa de categorização de ${acct.name} falhou: ${errMsg(e)}`);
    }
  }
  return total > 0 ? { total, uncategorized, rate: uncategorized / total } : null;
}

// Local minimal flatten — evita dependência circular com insights.js.
// Não anexa accountName (não usado nesta função).
function _flattenTxnsForRate(txns) {
  const result = [];
  for (const t of txns) {
    if (t.is_parent) {
      for (const sub of (t.subtransactions || [])) result.push(sub);
    } else {
      result.push(t);
    }
  }
  return result;
}

// Folga até o salário (semântica Tracking).
// Em Tracking, `cat.balance` é só "espaço restante na meta" — não dinheiro
// reservado. A folga parte do dinheiro que EXISTE e tira o que já tem destino:
//   folga = saldo bancário somado (contas bancárias, sem cartão nem empréstimo)
//         − compromissos conhecidos até a VÉSPERA do salário
//           (agendamentos e lançamentos futuros que saem de banco)
//         − faturas de cartão que vencem até lá (com ou sem conta pagadora)
//         − alvo de aporte do mês ainda não realizado (`aporteTargets`)
//         − resíduo projetado dos essenciais sem agendamento (`essentialResidual`)
//         − margem de segurança, quando definida
// Conservadora de propósito: receita ainda não recebida (salário, reembolso,
// abatimento agendado) e limite de cheque especial NÃO entram — a Projeção
// mostra os dois, a folga não os gasta. Por isso não há o que validar dia a
// dia: tudo que sai até o horizonte já foi tirado, e gastar o teto diário todo
// dia nunca cruza o que ficou separado.
// O horizonte é `LiquidezModel.salaryHorizon`: o próximo salário, que pode
// estar no mês seguinte; sem salário na janela, o fim dela. O dia do salário
// fica FORA da conta (`folgaEnd`): nele o dinheiro chega e as saídas são pagas
// com ele. `until` é o dia efetivo do crédito (dia útil), para exibição;
// `salaryDate` guarda a data da agenda.
/**
 * Horizonte da folga em dias: a véspera e o dia efetivo do salário. O banco
 * ANTECIPA o crédito quando a data da agenda cai em feriado ou fim de semana:
 * o salário efetivo é o último dia útil na data ou antes dela (`salaryPayday`),
 * nunca antes de hoje. Só o salário antecipa; faturas e boletos seguem o
 * próximo dia útil. O evento do salário mantém a data da agenda, posterior ao
 * dia efetivo; o que vence entre os dois fica fora da folga. A antecipação parte
 * de `salary.originalDueDate`: salário vencido em dia não útil já vem deslocado
 * para o dia útil seguinte (`_placePastDue`), e dele o crédito não se acharia.
 * Quando o feriado já moveu a data pela regra do agendamento, vale a ajustada.
 * Sem salário (ou atrasado) os dois são o fim da janela.
 * @param {any} cash leitura de `fetchAccountCash`
 * @returns {{until: string, payday: string, salaryDate: string|null}} `until` é
 *   o último dia incluído; `payday` o dia efetivo do crédito; `salaryDate` a
 *   data da agenda (exibição), ou `null` sem salário
 */
function folgaHorizon(cash) {
  const horizon = salaryHorizon(cash);
  if (!horizon.untilSalary) return { until: horizon.until, payday: horizon.until, salaryDate: null };
  const payday = dates.salaryPayday(
    cash.salary.adjustedDueDate ?? cash.salary.originalDueDate ?? horizon.until, cash.asOf);
  return { until: dates.addDays(payday, -1), payday, salaryDate: horizon.until };
}
/**
 * Último dia que a folga reserva: a véspera do salário efetivo. O dia do
 * salário não entra, nem o crédito nem as saídas dele. Salário hoje deixa a
 * véspera no passado: a folga não reserva nada do dia, e `until` (a data
 * exibida) segue sendo hoje — nenhum horizonte invertido chega à tela.
 * @param {any} cash leitura de `fetchAccountCash`
 * @returns {string} ISO do último dia incluído
 */
function folgaEnd(cash) {
  return folgaHorizon(cash).until;
}
/**
 * O dia efetivo do salário, fora da folga: o crédito previsto e as saídas
 * agendadas nele (sem o aporte do mês, que a meta já representa) e a soma desse
 * aporte agendado (o aporte do dia exibido é o maior entre ele e a meta
 * restante, contado uma vez). O crédito vem do evento do salário na agenda; `null` quando
 * ele não está lá.
 * @param {any} cash @param {string} payday @param {Set<string>} aporteCats @param {string} thisMonth
 * @returns {{income: number|null, outflows: number, aportes: number}}
 */
function paydayFigures(cash, payday, aporteCats, thisMonth) {
  const events = cash.events;
  const credit = events.find(e => e.id === cash.salary?.id && e.date === cash.salary?.date);
  const view = accountCash({ ...cash, end: payday, events, cardBills: cash.cardBills });
  let outflows = 0;
  let aportes = 0;
  for (const row of view.bank.own?.points ?? []) {
    if (row.date !== payday || row.off || row.late || row.amount >= 0) continue;
    if (row.categoryId && aporteCats.has(row.categoryId) && row.date.slice(0, 7) === thisMonth) {
      aportes -= row.amount;
      continue;
    }
    outflows -= row.amount;
  }
  return { income: credit && credit.amount > 0 ? credit.amount : null, outflows, aportes };
}
/**
 * Receitas agendadas em conta bancária do orçamento, pendentes e com data de
 * hoje até a véspera do salário efetivo. Fora: o salário do ciclo, transferência
 * (muda o caixa, não a receita), atrasada (não se presume que chegará) e conta
 * fora do perímetro bancário. Crédito em categoria de despesa (reembolso) entra:
 * é dinheiro previsto. É informação à parte — a folga continua sem receita futura.
 * @param {any} cash leitura de `fetchAccountCash` @param {string} horizonEnd véspera do salário
 * @returns {{total: number, items: Array<{date: string, name: string, amount: number}>}}
 */
function forecastIncomeBefore(cash, horizonEnd) {
  const bankIds = new Set(cash.accounts.filter(account => account.tipo === 'caixa').map(account => account.id));
  const salaryId = cash.salary?.id;
  const items = [];
  for (const event of cash.events) {
    if (!(event.amount > 0) || event.overdue || event.transfer || event.transferAccount) continue;
    if (event.sourceOffbudget || !bankIds.has(event.account)) continue;
    if (event.date < cash.asOf || event.date > horizonEnd) continue;
    if (salaryId && (event.id === salaryId || event.scheduleId === salaryId)) continue;
    items.push({ date: event.date, name: event.name ?? '', amount: event.amount });
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
  return { total: items.reduce((sum, item) => sum + item.amount, 0), items };
}
/**
 * A previdência em folha (realizada ou prevista) abate só o alvo de Investimentos,
 * nunca a Reserva, e nunca abaixo de zero.
 * @param {any} goals saída de `dailyBudgetGoals`
 */
function payrollAportes(goals) {
  const { investmentGoal = 0, savingsGoal = 0, investmentContributed = 0, savingsContributed = 0,
    investmentPayroll = 0, investmentPayrollForecast = 0 } = goals;
  const payroll = Math.max(0, investmentPayroll);
  const aportesPayroll = Math.min(Math.max(0, investmentGoal - investmentContributed), payroll);
  return {
    aportesPayroll,
    aportesPayrollForecast: Math.min(aportesPayroll, Math.max(0, investmentPayrollForecast)),
    remainingGoals: {
      investment: Math.max(0, investmentGoal - investmentContributed - payroll),
      savings: Math.max(0, savingsGoal - savingsContributed),
    },
  };
}
/**
 * @param {{cash: any, goals?: any, essentials?: {amount: number, categories: number}|null,
 *   margin?: number|null}} input `cash` é a leitura de `fetchAccountCash`; `essentials`
 *   `null` é estimativa indisponível (a folga sai parcial, não menor); `margin`
 *   em centavos, `null` = não definida
 * @param {Date} [_now]
 */
function computeDailyBudgetTracking({ cash, goals = {}, essentials = null, margin = null }, _now = new Date()) {
  const { aporteCategoryIds = {} } = goals;
  const horizon = salaryHorizon(cash);
  const { until: horizonEnd, payday, salaryDate } = folgaHorizon(cash);
  const view = accountCash({ ...cash, end: horizonEnd,
    events: cash.events, cardBills: cash.cardBills });
  const own = view.bank.own;
  if (!own) throw new TypeError('saldo bancário ilegível: sem trajetória não há folga');

  // O aporte segue o salário que o paga. Parte dele sai em folha (holerite): o
  // salário previsto já é o líquido, então descontar do saldo contaria duas
  // vezes. O restante só é reservado se o salário que financia este ciclo já
  // foi creditado (o próximo cai em outro mês); senão fica para o dia do salário,
  // que está fora da folga. O agendamento de aporte do mês é descontado UMA vez:
  // como meta reservada (salário recebido; a meta abate o aporte feito à mão,
  // sem FK para o agendamento) ou, com o salário pendente, como compromisso na
  // data dele. O do mês seguinte não tem meta que o cubra: compromisso comum.
  const aporteCats = new Set(
    [aporteCategoryIds.investment, aporteCategoryIds.savings].flat().filter(Boolean));
  const thisMonth = cash.asOf.slice(0, 7);
  // O mês é o do dia EFETIVO: salário de 1º/01 antecipado para 31/12 financia dezembro.
  const salaryCredited = !horizon.untilSalary || payday.slice(0, 7) > thisMonth;
  let commitments = 0;
  let bills = 0;
  let aportesScheduled = 0;
  for (const row of own.points) {
    if (row.off || row.late || row.amount >= 0) continue;
    if (row.kind === 'card-bill') { bills -= row.amount; continue; }
    if (row.categoryId && aporteCats.has(row.categoryId) && row.date.slice(0, 7) === thisMonth) {
      if (salaryCredited) continue;
      aportesScheduled -= row.amount;
    }
    commitments -= row.amount;
  }

  const { aportesPayroll, aportesPayrollForecast, remainingGoals } = payrollAportes(goals);
  const aportesDue = remainingGoals.investment + remainingGoals.savings;
  const reserved = salaryCredited ? aportesDue : 0;
  const forecastIncome = forecastIncomeBefore(cash, horizonEnd);
  const paydayFigs = salaryDate ? paydayFigures(cash, payday, aporteCats, thisMonth) : null;
  const aportesOnPayday = salaryCredited ? 0 : Math.max(0, aportesDue - aportesScheduled, paydayFigs?.aportes ?? 0);
  const marginDefined = typeof margin === 'number' && Number.isFinite(margin);
  const available = view.bank.opening - commitments - bills - reserved
    - (essentials ? essentials.amount : 0) - (marginDefined ? margin : 0);
  // Dias de hoje até a véspera do salário efetivo; salário hoje ainda é um
  // dia. A diferença de datas até o dia efetivo JÁ conta a véspera
  // (12→22/10 = 10 dias, 12 a 21): não subtrair um dia de novo.
  const daysRemaining = Math.max(1, dates.daysBetween(cash.asOf, payday));

  return {
    mode: 'tracking',
    // Hoje: a manchete se enquadra no mês quando o salário cai depois dele.
    asOf: cash.asOf,
    // Sem folga não há teto diário: dividir um buraco por dias não diz nada.
    perDay: available > 0 ? Math.floor(available / daysRemaining) : null,
    available,
    reserved,
    salaryCredited,
    payday,
    remainingGoals,
    daysRemaining,
    ...horizon,
    // `until` é o dia efetivo do crédito (o que a tela e os e-mails exibem);
    // `salaryDate` guarda a data da agenda, que pode ser um dia não útil.
    until: payday,
    salaryDate,
    // Salário previsto pelo holerite (líquido e dia do último mensal): a tela cita a fonte.
    salarySource: cash.salary?.source ? { source: cash.salary.source, month: cash.salary.sourceMonth } : null,
    // Último dia incluído na conta (a véspera); `until` é o dia do salário.
    horizonEnd,
    // Parcial: falta um insumo que só poderia deixar a folga MENOR.
    partial: view.undatedCards.length > 0 || !essentials,
    components: {
      bankBalance: view.bank.opening,
      commitments,
      bills,
      aportes: reserved,
      aportesOnPayday,
      aportesPayroll,
      aportesPayrollForecast,
      forecastIncomeTotal: forecastIncome.total,
      forecastIncomeItems: forecastIncome.items,
      paydayIncome: paydayFigs ? paydayFigs.income : null,
      paydayOutflows: paydayFigs ? paydayFigs.outflows : null,
      essentials: essentials ? essentials.amount : null,
      margin: marginDefined ? margin : null,
      creditLimit: view.bank.limite,
      undatedCards: view.undatedCards.length,
    },
  };
}

/**
 * Lê os insumos e calcula a folga até o salário — o ponto único do Dashboard e
 * do tick (e-mails, logs). Lança se a posição ou os eventos não puderem ser
 * lidos: não existe folga "de reserva" pela regra antiga. Estimativas de
 * essenciais e margem automática degradam para folga parcial.
 * @param {any} goals saída de `dailyBudgetGoals` @param {Date} [now]
 */
function fetchDailyBudgetTracking(goals, now = new Date()) {
  // Tardio: a fachada reexporta este módulo.
  const actual = require('./index.js');
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const cash = actual.fetchAccountCash(actual.fetchFinancialPosition(dates.abDateInt(tomorrow)), now);
  let essentials = null;
  try {
    essentials = actual.fetchEssentialResidual({ asOf: cash.asOf, until: folgaEnd(cash) });
  } catch (e) {
    warn(`  ⚠️  essenciais projetados indisponíveis para a folga: ${errMsg(e)}`);
  }
  const marginSource = config.actualBudget.safetyMarginModo;
  const margin = resolveSafetyMargin(actual, marginSource, now);
  const result = computeDailyBudgetTracking({ cash, goals, essentials, margin }, now);
  Object.assign(result.components, { marginSource });
  if (marginSource !== 'manual' && margin === null) result.partial = true;
  return result;
}

/** Resolve a margem em centavos; ausência automática nunca usa o valor manual. */
function resolveSafetyMargin(actual, source, now) {
  if (source === 'manual') {
    const margin = config.actualBudget.safetyMargin;
    return typeof margin === 'number' && Number.isFinite(margin) ? margin : null;
  }
  try {
    const margin = source === 'agendado'
      ? require('./agendamentos.js').fetchSchedulesPage(undefined, now).monthlyCost
      : actual.fetchAvgMonthlySpending(3, now);
    if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0) {
      throw new TypeError('margem automática inválida');
    }
    return margin;
  } catch (e) {
    warn(`  ⚠️  margem de segurança (${source}) indisponível para a folga: ${errMsg(e)}`);
    return null;
  }
}

/**
 * Calcula a folga diária a partir de um pool explícito de envelopes.
 *
 * `available` é booleano neste contrato discriminado (e não o valor em
 * centavos): os centavos ficam em `amount` e `components.available`. Isso
 * evita que um número de caixa seja confundido com um cálculo que foi
 * bloqueado. Tracking continua no contrato legado de `computeDailyBudget`.
 *
 * @param {{snapshot?: any, schedules?: any[], categories?: any[],
 *   onBudgetBalances?: Record<string, {name?: string, balance?: number|null}>}} options
 * @param {Date} [_now]
 * @returns {any}
 */
function computeDailyBudgetEnvelope(options = {}, _now = new Date()) {
  const snapshot = options.snapshot;
  const schedules = Array.isArray(options.schedules) ? options.schedules : [];
  const configured = Array.isArray(options.categories) ? options.categories : [];
  const components = {
    poolBalance: 0,
    pendingPoolSchedules: 0,
    available: null,
    toBudget: null,
    categories: [],
    uncategorizedSchedules: [],
  };
  const diagnostics = { uncategorizedSchedules: [] };
  const unavailable = (reason, extra = {}) => {
    recordDailyBudgetUnavailable(reason);
    return { available: false,
    mode: 'envelope',
    reason,
    components: { ...components, ...extra },
    };
  };

  if (configured.length === 0) return unavailable('envelope_pool_not_configured');
  if (!snapshot || snapshot.available !== true || snapshot.mode !== 'envelope') {
    return unavailable(snapshot?.unavailableReason || 'snapshot_unavailable');
  }
  const toBudget = snapshot.totals?.toBudget;
  components.toBudget = Number.isInteger(toBudget) ? toBudget : null;
  if (!Number.isInteger(toBudget)) return unavailable('snapshot_invalid');
  if (toBudget < 0) return unavailable('envelope_overallocated');

  const balances = options.onBudgetBalances || {};
  const usd = Object.values(balances).find(account => account && isUSDAccount(account.name));
  if (usd) return unavailable('mixed_currency_on_budget');

  const byId = new Map();
  for (const group of snapshot.groups || []) {
    if (group.isIncome) continue;
    for (const category of group.categories || []) byId.set(category.id, category);
  }
  const pool = new Set();
  for (const entry of configured) {
    const id = typeof entry === 'string' ? entry : entry?.id;
    const category = byId.get(id);
    if (!category) return unavailable('envelope_category_missing', {
      missingCategories: configured.filter(item => !byId.has(typeof item === 'string' ? item : item?.id))
        .map(item => typeof item === 'string' ? { id: item, rotulo: item } : item),
    });
    pool.add(id);
    const balance = Number.isInteger(category.balance) ? category.balance : null;
    if (balance === null) return unavailable('snapshot_invalid', { invalidCategory: id });
    components.poolBalance += balance;
    components.categories.push({ id, name: category.name, balance, capacity: category.capacity ?? null });
  }

  for (const schedule of schedules) {
    const amount = _scheduleSign(schedule);
    if (amount >= 0) continue;
    if (!schedule.categoryId) {
      const diagnostic = { id: schedule.id || null, name: schedule.name || null, amount: -amount };
      components.uncategorizedSchedules.push(diagnostic);
      diagnostics.uncategorizedSchedules.push(diagnostic);
      continue;
    }
    if (pool.has(schedule.categoryId)) components.pendingPoolSchedules += -amount;
  }

  const availableAmount = components.poolBalance - components.pendingPoolSchedules;
  components.available = availableAmount;
  const daysInMonth = new Date(_now.getFullYear(), _now.getMonth() + 1, 0).getDate();
  const daysRemaining = daysInMonth - _now.getDate() + 1;
  const amount = daysRemaining > 0 ? Math.floor(availableAmount / daysRemaining) : 0;
  return {
    available: true,
    mode: 'envelope',
    perDay: amount,
    amount,
    daysRemaining,
    daysInMonth,
    reserved: 0,
    diagnostics,
    components,
  };
}

/**
 * Metas do caixa diário a partir do relatório mensal. O compromisso de aporte e
 * o quanto dele já foi cumprido saem do MESMO relatório que alimenta o alvo dos
 * pilares no Plano — pipeline e frontend montavam este objeto à mão, cada um do
 * seu jeito, que é exatamente como duas telas passam a discordar do mesmo número.
 *
 * @param {any} spending  Retorno de fetchMonthlySpendingReport()
 * @returns {{investmentGoal:number, savingsGoal:number, investmentPayroll:number, investmentPayrollForecast:number,
 *            investmentContributed:number, savingsContributed:number, aporteCategoryIds:object}}
 */
/**
 * Metas de aporte do mês para `computeDailyBudgetTracking`: o alvo, o que já foi
 * aportado e as categorias de aporte (para o agendamento delas não contar duas
 * vezes). Sai do relatório do mês, a fonte do Plano.
 * @param {any} spending
 */
function dailyBudgetGoals(spending) {
  const inv = spending?.investimento ?? {};
  // Folha realizada mais a prevista (holerite do mês ainda não chegou): só a folga usa a previsão.
  const payroll = inv.payroll ?? 0;
  const payrollForecast = inv.payrollForecast ?? 0;
  // `budgetNet` é o fluxo LÍQUIDO da conta no mês — resgate entra negativo. A
  // `contribution` já soma a folha e zera no piso, então separar a folha por
  // ela perderia o resgate; `netFlow`/`spent` guardam o total com sinal e
  // permitem recompor a conta nos relatórios sem `budgetNet`.
  const totalContribution = inv.netFlow ?? inv.spent ?? inv.contribution ?? 0;
  return {
    investmentGoal: inv.budgeted ?? 0,
    savingsGoal: spending?.reserva?.budgeted ?? 0,
    investmentPayroll: payroll + payrollForecast,
    investmentPayrollForecast: payrollForecast,
    investmentContributed: inv.budgetNet ?? (totalContribution - payroll),
    // Líquido assinado, como o investimento: `contribution` zera no piso e o resgate sumiria.
    savingsContributed: spending?.reserva?.budgetNet ?? spending?.reserva?.netFlow
      ?? spending?.reserva?.spent ?? spending?.reserva?.contribution ?? 0,
    aporteCategoryIds: spending?.aporteCategoryIds ?? {},
  };
}

// Soma a parte de RECEITA dos schedules pendentes do mês, pela mesma decisão do
// Calendário e do Fluxo (`classifyEntry`): só categoria de RECEITA (`isIncome`
// 1/true) é receita. Crédito em categoria de DESPESA (`isIncome === 0`) ou SEM
// categoria (`isIncome` nulo) é abatimento e abate a despesa — o caso
// "🩺 Plano de Saúde Exemplo" +R$ 600 em set/2026 virava receita agendada e inflava a
// base. Transferência (`transfer: true`: aporte, resgate, empréstimo) também
// fica fora: ela muda o caixa, não a receita.
// Usado para `computeEffectiveIncome` enxergar receita agendada que ainda não
// chegou, mesmo quando o já recebido já supera o orçado (bônus + pagamento
// pendente).
// @param {Array<{amount: number, isIncome?: number|boolean|null, transfer?: boolean}>} monthSchedules
// @returns {number}
function sumScheduledIncome(monthSchedules) {
  return _byPart(monthSchedules).reduce(
    (sum, s) => sum + (s.amount > 0 && classifyEntry(s) === 'receita' ? s.amount : 0), 0);
}

/** Agendamento dividido soma por parte, cada uma com a sua categoria e classe.
 * @param {any[]|null|undefined} schedules @returns {any[]} */
function _byPart(schedules) {
  return (schedules || []).flatMap(s => (s.parts ? s.parts.map(part => ({ ...s, ...part })) : [s]));
}

// Bucketiza schedules pendentes (formato de fetchPendingMonthSchedules, com
// `account`/`categoryId`) nas zonas do relatório mensal
// (actual/insights.js `_bucketizeRow`): fixos/guiltFree por categoria
// (FIXED_CATEGORIES/GUILT_FREE_CATEGORIES), investimento/reserva pela conta de
// destino (INVESTMENT_ACCOUNT_NAME/SAVINGS_ACCOUNT_NAME) e demais despesas em
// `other`. Usado para saber
// quanto de despesa já certo (agendado) falta em cada zona, mesmo que o espaço
// de orçamento (`budgeted − spent`) da zona já esteja esgotado.
// @param {Array<{amount: number, account: string|null, categoryId: string|null}>} monthSchedules
// @returns {{fixos: number, guiltFree: number, other: number, investimento: number, reserva: number}}
function computeZoneScheduledDebits(monthSchedules) {
  const { fixedSet, guiltFreeSet } = _bucketSets();
  const invName  = config.actualBudget.investmentAccountName;
  const savName  = config.actualBudget.savingsAccountName;

  const { catZone, acctZone } = withDb(db => {
    const catZone = new Map();
    for (const r of db.prepare(
      `SELECT c.id, c.name AS cat, g.name AS grp FROM categories c
       JOIN category_groups g ON c.cat_group = g.id WHERE c.tombstone = 0`
    ).all()) {
      const bucket = _bucketizeRow(r, fixedSet, guiltFreeSet);
      if (bucket === 'fixed') catZone.set(r.id, 'fixos');
      else if (bucket === 'guiltFree') catZone.set(r.id, 'guiltFree');
      else catZone.set(r.id, 'other');
    }
    // A categoria de aporte manda sobre o balde do `_bucketizeRow`: 📈 Investimentos
    // e 🐷 Reserva vivem no grupo técnico Xfers e não estão em FIXED/GUILT_FREE,
    // então cairiam em `other` — o agendamento de aporte apareceria como despesa
    // operacional agendada, na zona errada.
    const { investment, savings } = resolveAporteCategoryIds(db);
    for (const id of investment) catZone.set(id, invName ? 'investimento' : null);
    for (const id of savings) catZone.set(id, savName ? 'reserva' : null);
    const acctZone = new Map();
    for (const r of db.prepare('SELECT id, name FROM accounts WHERE tombstone = 0').all()) {
      if (invName && r.name === invName) acctZone.set(r.id, 'investimento');
      else if (savName && r.name === savName) acctZone.set(r.id, 'reserva');
    }
    return { catZone, acctZone };
  });

  const totals = { fixos: 0, guiltFree: 0, other: 0, investimento: 0, reserva: 0 };
  for (const s of _byPart(monthSchedules)) {
    if (s.amount >= 0) continue;
    const zone = (s.account && acctZone.get(s.account)) || (s.categoryId && catZone.get(s.categoryId));
    if (!zone) continue;
    totals[zone] += -s.amount;
  }
  return totals;
}

/**
 * Principal receita restante do mês: a de MAIOR valor (o salário domina
 * reembolsos e rendimentos menores); empate de valor → a mais próxima.
 * Alimenta o chip "salário em N dias" do dashboard — o que interessa é
 * quando chega o alívio de caixa relevante, não qualquer entrada miúda.
 * Receita atrasada não é "próxima": entra na folga, mas não vira "em 0 dias".
 * @param {Array<{name: string, date: string, amount: number, isIncome?: number|boolean|null, transfer?: boolean, overdue?: boolean}>} monthSchedules
 * @returns {{name: string, date: string, amount: number} | null}
 */
function nextIncomeSchedule(monthSchedules) {
  const income = (monthSchedules || []).filter(
    s => s.amount > 0 && classifyEntry(s) === 'receita' && !s.overdue);
  if (income.length === 0) return null;
  income.sort((a, b) => b.amount - a.amount || a.date.localeCompare(b.date));
  return income[0];
}

/**
 * IDs das categorias de "O que é salário?" (`categorias.receitaRecorrente`), pelo
 * nome VIVO de cada referência — renomear a categoria no Actual não tira o
 * salário da Agenda. Referência que não acha alvo fica fora.
 * @param {import('better-sqlite3').Database} db
 * @param {any} [ab]
 * @returns {Set<string>}
 */
function resolveSalaryCategoryIds(db, ab = config.actualBudget) {
  const { resolveCategories } = require('./categories.js');
  const names = resolveCategories(db, ab).recurringIncomeNames;
  if (names.length === 0) return new Set();
  const rows = db.prepare(
    `SELECT id FROM categories WHERE tombstone = 0 AND name IN (${names.map(() => '?').join(', ')})`,
  ).all(...names);
  return new Set(rows.map(row => row.id));
}

/** @returns {Set<string>} */
function fetchSalaryCategoryIds() {
  return withDb(db => resolveSalaryCategoryIds(db));
}

/**
 * O salário que ainda não caiu neste mês: o agendamento de receita PENDENTE mais
 * próximo cuja categoria é salário. Pendente segue a regra do Actual — lançado e
 * vinculado, sai da lista, e a linha "Até o salário" some até o mês seguinte.
 * Atrasado continua valendo, datado de hoje como na timeline.
 *
 * Não confundir com `nextIncomeSchedule` (a MAIOR receita): aqui a pergunta é
 * qual agendamento É o salário, e quem responde é a Configuração.
 * @param {Array<{id: string, name: string, date: string, amount: number,
 *   categoryId?: string|null, overdue?: boolean, source?: string, sourceMonth?: string,
 *   kind?: string, scheduleId?: string|null}>} monthSchedules
 * @param {Set<string>} salaryCategoryIds
 * @returns {{id: string, scheduleId?: string, name: string, date: string, overdue: boolean, source?: string, sourceMonth?: string} | null}
 */
function nextSalarySchedule(monthSchedules, salaryCategoryIds) {
  const salaries = (monthSchedules || [])
    .filter(s => s.amount > 0 && _byPart([s]).some(part => salaryCategoryIds.has(part.categoryId)))
    .sort((a, b) => a.date.localeCompare(b.date));
  const next = salaries[0];
  if (!next) return null;
  // `id` é o do evento (lançamento futuro vinculado tem id de transação);
  // `scheduleId` guarda a identidade do agendamento, que a folha usa.
  return { id: next.id, ...(next.kind === 'future-transaction' && next.scheduleId ? { scheduleId: next.scheduleId } : {}), name: next.name, date: next.date, overdue: Boolean(next.overdue),
    ...(next.source ? { source: next.source, sourceMonth: next.sourceMonth } : {}) };
}

module.exports = {
  fetchBudgetMonth,
  fetchMonthActivity,
  fetchMonthExclusions,
  fetchIncomeBreakdown,
  incomeExpectation,
  fetchMonthCategorizationRate,
  computeDailyBudgetTracking,
  fetchDailyBudgetTracking,
  folgaEnd,
  computeDailyBudgetEnvelope,
  dailyBudgetGoals,
  computeZoneScheduledDebits,
  sumScheduledIncome,
  nextIncomeSchedule,
  resolveSalaryCategoryIds,
  fetchSalaryCategoryIds,
  nextSalarySchedule,
};
