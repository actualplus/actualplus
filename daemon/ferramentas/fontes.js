'use strict';
// @ts-check
// Fontes de produção das ferramentas que leem as telas. As consultas de plano usam
// as fontes do Pergunte (transações, recorrências, folga); estas são as demais e
// valem para os dois canais.

const { planoSources } = require('../mcp-plano.js');
const { identidadeDoOrcamento, resolverOrcamento } =
  require('../../actual/orcamento-auditoria.js');

/** Execuções observadas na janela, com valor e moeda do lançamento para o volume. */
function automacaoMetricasSource(query) {
  const actualBudget = require('../../config/config.js').actualBudget;
  const { chaves, ambiguo } = resolverOrcamento(actualBudget);
  if (ambiguo) {
    return { estado: 'unavailable', motivo: 'orcamento_ambiguo', inicioTrace: null,
      execucoes: [] };
  }
  const leitura = require('../../actual/automacao-trace-store.js').automacaoTraceStore
    .consultarMetricas({ ...query, orcamentos: chaves });
  if (leitura.estado !== 'ok') return leitura;
  const fatos = require('../../actual/lancamento-bruto.js')
    .fetchTransactionFacts(leitura.execucoes.map(execucao => execucao.transactionId));
  return { ...leitura, execucoes: leitura.execucoes.map(execucao => ({
    ...execucao, ...fatos.get(execucao.transactionId) })) };
}


/** Chamadas reais e etapas da categorização por IA, no mesmo escopo de orçamento. */
/** @param {any} query */
function automacaoIaSource(query) {
  const actualBudget = require('../../config/config.js').actualBudget;
  const { chaves, ambiguo } = resolverOrcamento(actualBudget);
  if (ambiguo) {
    return { estado: 'unavailable', motivo: 'orcamento_ambiguo', inicioIa: null,
      execucoes: [], chamadas: [] };
  }
  return require('../../actual/automacao-trace-store.js').automacaoTraceStore
    .consultarIa({ ...query, orcamentos: chaves });
}

/** Contas do orçamento com o estado de orçamento, para o ensaio da automação. */
function automacaoContasSource() {
  // `lib/db.js` abre o banco de domínio (actualplus.sqlite); a tabela de contas
  // (inclusive fechadas) vem do banco do orçamento do Actual, como nas demais
  // ferramentas. Sem orçamento legível a leitura falha para o ensaio declarar
  // `partial` em vez de cair num catálogo parcial em silêncio.
  const { withDb } = require('../../actual/db.js');
  const { accountCurrency } = require('../../lib/format-shared.js');
  return withDb(db => db.prepare(
    'SELECT id, name, offbudget, closed FROM accounts WHERE tombstone = 0 ORDER BY id').all())
    .map(row => ({ id: row.id, name: row.name, offBudget: row.offbudget === 1,
      closed: row.closed === 1, currency: accountCurrency(row.name) }));
}

/** Candidatas à dedução: categorias da Configuração resolvidas no orçamento vivo.
 * @param {{from: string, to: string}} window */
function irpfLancamentosSource({ from, to }) {
  const ab = require('../../config/config.js').actualBudget;
  const refs = { medical: ab.irpfHealthCategories, education: ab.irpfEducationCategories,
    eligible_pension: ab.irpfPensionCategories };
  return require('../../actual/db.js').withDb(db =>
    require('../../actual/irpf-deducoes.js').readDeductionLedger(db, { from, to, refs }));
}

/** Fotografia do mês fechado, no orçamento da sessão. @param {string} mes */
function fechamentoFotoSource(mes) {
  const actualBudget = require('../../config/config.js').actualBudget;
  if (resolverOrcamento(actualBudget).ambiguo) {
    return { estado: 'unavailable', motivo: 'orcamento_ambiguo' };
  }
  return { estado: 'ok', foto: require('../../actual/fechamento-mes-store.js').fechamentoStore
    .consultar(identidadeDoOrcamento(actualBudget), mes) };
}

/** O mês no razão atual e o estado dos lançamentos fotografados.
 * @param {string} mes @param {string[]} ids */
function fechamentoRazaoSource(mes, ids) {
  const leitura = require('../../actual/fechamento-mes-leitura.js');
  return require('../../actual/db.js').withDb(db => ({
    ...leitura.lerFotografia(db, mes), estados: leitura.lerEstados(db, ids),
    categorias: leitura.lerNomesDeCategorias(db),
    favorecidos: leitura.lerFavorecidos(db) }));
}

const fontesDeFechamento = {
  fechamentoFoto: fechamentoFotoSource, fechamentoRazao: fechamentoRazaoSource,
};

/** Contas encerradas com o saldo do livro; a tela Contas não as traz. */
async function closedAccountsSource() {
  return require('../../actual/account-balances.js').fetchClosedAccounts();
}

const fontesDePendencias = {
  uncapturedDebits: today => require('../../actual/debito-sem-captura.js').listUncapturedDebits(today),
  unlinkedTransfers: () => require('../../actual/transfers.js').hasUnlinkedSelfTransfers(),
  unlinkedTransferList: query => require('../../actual/transfers.js').listUnlinkedTransfers(query ?? {}),
};

/** Primeiro registro do mês do orçamento configurado. O store não grava em consulta somente leitura.
 * @param {string} month */
function primeiroRegistroDoMesSource(month) {
  const { primeiroRegistroDoOrcamento } = require('../../actual/projecao-emitida-orcamento.js');
  return primeiroRegistroDoOrcamento(require('../../config/config.js').actualBudget, month);
}

/** Série de revisões do orçamento configurado, só em leitura.
 * @param {string} month @param {'tracking'|'envelope'} mode */
function historicoDoOrcamentoSource(month, mode) {
  const { lerSerieDoOrcamento } = require('../../actual/orcamento-historico-leitura.js');
  return lerSerieDoOrcamento(require('../../config/config.js').actualBudget, month, mode);
}

const fontesDeDesvios = {
  primeiroRegistroDoMes: primeiroRegistroDoMesSource,
  historicoDoOrcamento: historicoDoOrcamentoSource,
  projecaoDesvios: async () => {
    const { data } = await require('../../actual/projecao-emitida.js').fetchForecastWithContext(undefined, { incluirDesvios: true });
    return data.decomposicaoDesvios;
  },
  orcamentosGravados: (month, mode, options = {}) => require('../../actual/db.js').withDb(db =>
    require('../../actual/orcamento-explicito.js').recordedCategories(db, mode, Number(month.replace('-', '')), options)),
  valoresOrcamentosGravados: (month, mode) => require('../../actual/db.js').withDb(db =>
    require('../../actual/orcamento-explicito.js').recordedAmountsForHistory(db, mode, Number(month.replace('-', '')))),
};

// Diagnóstico de agendamentos: definição atual e histórico, em leitura. O calendário do SDK
// só vale com o orçamento já aberto; fechado, o escopo de leitura recusa conectar e o
// histórico usa o cálculo local.
const fontesDeAgendamentos = {
  definicoesAgendamentos: () =>
    require('../../actual/schedule-definitions.js').fetchScheduleDefinitions(),
  historicoAgendamentos: (range, now) => require('../../actual/schedule-history.js')
    .fetchScheduleHistoryProjected(range, undefined, now),
  seriesRecorrentes: now => require('../../actual').fetchRecurringEvidence(now),
};

/** Saldos da tela Contas com compensado, pendente e data do último lançamento. */
async function accountBalancesSource() {
  const pagedata = require('../pagedata.js');
  const data = await pagedata._buildContasData(pagedata._currentMonth());
  // Em caso de falha na leitura do razão, essas três colunas ficam null.
  let details = null;
  try {
    const offBudgetIds = new Set((data.accounts?.offBudget || []).map(row => row.id));
    details = require('../../actual/account-balances.js').fetchAccountFlowDetails({ offBudgetIds });
  } catch { details = null; }
  const shown = [...(data.accounts?.onBudget || []), ...(data.accounts?.offBudget || [])]
    .map(row => ({ id: row.id, balance: row.balance, offBudget: !!row.offbudget,
      clearedBalance: details?.get(row.id)?.clearedBalance ?? null,
      unclearedBalance: details?.get(row.id)?.unclearedBalance ?? null,
      lastTransactionDate: details?.get(row.id)?.lastTransactionDate ?? null }));
  return [...shown, ...(data.paidOffLoans || []).map(loan => ({ ...loan, balance: 0 }))];
}

/** Leituras das telas e do orçamento, sem as quatro fontes do Pergunte. */
function fontesExtras() {
  const pagedata = () => require('../pagedata.js'), actual = () => require('../../actual');
  return {
    ...planoSources(), ...fontesDeDesvios, ...fontesDeAgendamentos, payeeDuplicates: () => require('../../actual/payee-duplicates.js').fetchPayeeDuplicates(),
    accountBalances: accountBalancesSource,
    contas: async () => pagedata()._buildContasData(pagedata()._currentMonth()),
    ptax: async () => (await pagedata()._buildContasData(pagedata()._currentMonth())).ptax,
    annualSummary: (year, asOf) => actual().fetchAnnualSummary(year, { asOf }),
    budgetMonth: async month => ({ ...(await require('../../actual/budget.js').fetchBudgetMonth(month)),
      budgetMode: require('../../actual/budget-semantics.js').readBudgetMode() }),
    monthActivity: async month => require('../../actual/budget.js').fetchMonthActivity(month),
    cashMonth: month => require('../../actual/cash-month.js').fetchCashMonth(month),
    monthExclusions: async month => require('../../actual/budget.js').fetchMonthExclusions(month),
    debtService: (month, incomeOf) => require('../../actual/comprometimento.js').fetchDebtServiceForMonth(month, incomeOf), creditShortTerm: (month, income) => require('../../actual/credito-curto-prazo.js').fetchCreditShortTermMonth(month, { income }),
    forecast: () => pagedata()._buildForecastData(),
    outliers: () => pagedata()._buildOutliersData(),
    moneyCost: () => pagedata()._buildMoneyCostData(),
    spendFree: () => pagedata()._buildSpendFreeDaysData(),
    weekend: () => pagedata()._buildWeekendSpendingData(),
    holerite: () => pagedata()._buildHoleriteData(),
    payslips: () => require('../../actual/holerite.js').payslipStore.read(),
    payrollEvidence: (months, cashCutoff) => require('../../actual/holerite-efeitos.js').readPayrollEvidence(months, cashCutoff),
    realizedPayslipCredits: input => require('../../actual/db.js').withDb(db =>
      require('../../actual/holerite-conferencia.js').checkRealizedPayslipCredits({ ...input, db })),
    // Mesma identidade do produtor; estável antes/depois de o SDK resolver o sync id.
    budgetId: () => identidadeDoOrcamento(require('../../config/config.js').actualBudget),
    // Trilha do razão por orçamento; o próprio store aplica o escopo, sem SQL vindo do cliente.
    // As chaves antigas (sync id) só ampliam a leitura de eventos já gravados pelo mesmo orçamento.
    alteracoesRazao: query => {
      const actualBudget = require('../../config/config.js').actualBudget;
      const { chaves, ambiguo } = resolverOrcamento(actualBudget);
      // Mesmo nome em grupos diferentes não prova que são o mesmo orçamento;
      // juntar as trilhas misturaria eventos e cobertura. Fica indisponível.
      if (ambiguo) {
        return { estado: 'unavailable', motivo: 'orcamento_ambiguo',
          inicioCaptura: null, parcial: false, eventos: [] };
      }
      return require('../../actual/eventos-razao-store.js').eventosRazaoStore
        .consultarAlteracoes({ ...query, orcamentos: chaves });
    },
    // Execuções e itens da coleta Open Finance, no mesmo escopo de orçamento.
    completudeImportacao: query => {
      const actualBudget = require('../../config/config.js').actualBudget;
      const { chaves, ambiguo } = resolverOrcamento(actualBudget);
      if (ambiguo) {
        return { estado: 'unavailable', motivo: 'orcamento_ambiguo',
          inicioCaptura: null, parcial: false, execucoes: [] };
      }
      return require('../../actual/execucoes-coleta-store.js').execucoesColetaStore
        .consultarCompletude({ ...query, orcamentos: chaves });
    },
    // Trace das automações por lançamento, no mesmo escopo de orçamento.
    automacaoTrace: query => {
      const actualBudget = require('../../config/config.js').actualBudget;
      const { chaves, ambiguo } = resolverOrcamento(actualBudget);
      if (ambiguo) {
        return { estado: 'unavailable', motivo: 'orcamento_ambiguo', execucoes: [] };
      }
      return require('../../actual/automacao-trace-store.js').automacaoTraceStore
        .consultarTrace({ ...query, orcamentos: chaves });
    },
    automacaoIa: automacaoIaSource, automacaoMetricas: automacaoMetricasSource,
    automacaoContas: automacaoContasSource, closedAccounts: closedAccountsSource, irpfLancamentos: irpfLancamentosSource, ...fontesDeFechamento,
    // Conciliação entre fontes (AUD-02): o mesmo escopo de orçamento da trilha.
    conciliacao: query => {
      const actualBudget = require('../../config/config.js').actualBudget;
      const { chaves, ambiguo } = resolverOrcamento(actualBudget);
      if (ambiguo) {
        return { estado: 'unavailable', motivo: 'orcamento_ambiguo', inicioCaptura: null,
          snapshot: null, accounts: [], sourceItems: [], ledgerItems: [], collection: [] };
      }
      return require('../../actual/conciliacao.js').consultarConciliacao({ ...query, orcamentos: chaves });
    },
    irpfManual: year => {
      const { irpfManualStore, normalize } = require('../../actual/irpf-manual.js');
      return normalize(irpfManualStore.get(year) ?? {});
    },
    scheduleOccurrences: async toIso => require('../../actual/cash-events.js').fetchScheduleOccurrences(toIso),
    nextSalary: async () => require('../mcp-tool-calls.js').nextSalaryInHorizon(require('../../lib/dates.js').isoDate()),
    uncategorized: () => actual().fetchCurrentMonthUncategorized(),
    captureIds: () => require('../../actual/captura-store.js').capturaStore().listGravadas().map(item => item.txId),
    ...fontesDePendencias,
    consents: () => pagedata()._liveConsentStatuses(),
    debts: async () => pagedata()._buildContasData(pagedata()._currentMonth()),
  };
}

module.exports = { fontesExtras };
