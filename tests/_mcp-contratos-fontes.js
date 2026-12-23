'use strict';
// Variações sintéticas de `fakeSources` para o congelamento dos contratos MCP: contas fora do
// orçamento e em USD, transferências, holerites e os trios zero × null × campo ausente.

const { fakeSources, fonteAlteracoes, fonteCompletude } = require('./_mcp-fixture.js');
const { payload: payloadCenario } = require('./_mcp-cenario-fixture.js');
const HOLERITE = require('./fixtures/holerite/exemplo.json');

/** Fontes pequenas, para a referência caber numa revisão. */
const base = () => ({ ...fakeSources({ transactions: 14, categories: 3 }),
  automacaoTrace: fonteAutomacao(AUTOMACAO), automacaoMetricas: fonteMetricas(METRICAS),
  automacaoIa: fonteAutomacaoIa(EXECUCOES_IA, CHAMADAS_IA) });

/** Objeto com `campo` igual a 0, a null ou sem o campo. @param {string} campo */
const trio = campo => [{ [campo]: 0 }, { [campo]: null }, {}];

const SEM = ['zero', 'nulo', 'ausente'];

const linha = extra => ({ date: '2026-06-05', notes: 'sintético',
  payeeName: 'Padaria', payeeId: 'p2',
  accountName: 'Banco Aurora', accountId: 'a1', categoryId: 'c1', categoryName: 'Mercado',
  flowKind: 'despesa', transferAccount: null, offBudget: 0, ...extra });

const FORA = { accountName: 'Imóvel Exemplo', accountId: 'a2', offBudget: 1 };
const DOLAR = { accountName: 'Conta Exemplo USD', accountId: 'a3' };

const EXTRAS = {
  '2026-06': [
    linha({ id: 'x-transf', amount: -50000, flowKind: 'transferencia', categoryId: null,
      categoryName: null, transferAccount: 'Reserva Exemplo', transferAccountId: 'a4' }),
    linha({ id: 'x-fora', amount: -7000, ...FORA }),
    linha({ id: 'x-usd', amount: -2500, ...DOLAR }),
    linha({ id: 'x-receita', amount: 300000, flowKind: 'receita', cleared: 1, reconciled: 0,
      importedId: 'imp-1' }),
  ],
  '2026-05': [
    linha({ id: 'y-brl', date: '2026-05-05', amount: -4000 }),
    linha({ id: 'y-usd', date: '2026-05-06', amount: -1000, ...DOLAR }),
  ],
};

const CONTAS = [
  { id: 'a1', name: 'Banco Aurora' }, { id: 'a2', name: 'Imóvel Exemplo' },
  { id: 'a3', name: 'Conta Exemplo USD' }, { id: 'a4', name: 'Reserva Exemplo' },
];

/** Contas em BRL, fora do orçamento e em USD, com transferência vinculada. */
function misto() {
  const fontes = base();
  return { ...fontes,
    accounts: () => CONTAS,
    transactions: async month => [...await fontes.transactions(month), ...EXTRAS[month] ?? []],
    accountBalances: async () => [
      { id: 'a1', balance: 1253071, offBudget: false, clearedBalance: 1200000,
        unclearedBalance: 53071, lastTransactionDate: '2026-06-12' },
      { id: 'a2', balance: 30000000, offBudget: true },
      { id: 'a3', balance: 100000, offBudget: false },
      { id: 'a4', balance: 50000, offBudget: false },
    ] };
}

/** `misto` sem a cotação da tela: o bloco USD não pode inventar conversão. */
const mistoSemCotacao = () => ({ ...misto(), ptax: async () => null });

/** Quatro contas: saldo 0, saldo null, linha sem saldo e conta fora da leitura. */
function saldos(rows) {
  const contas = ['zero', 'nulo', 'ausente', 'fora'].map(id => ({ id, name: `Conta ${id}` }));
  return { ...base(), accounts: () => contas, accountBalances: async () => rows };
}
const saldoZero = () => saldos(['zero', 'nulo', 'ausente', 'fora']
  .map(id => ({ id, balance: 0, offBudget: false })));
const saldoTrio = () => saldos(trio('balance')
  .map((saldo, i) => ({ id: SEM[i], offBudget: false, ...saldo })));
const saldoIlegivel = () => ({ ...base(),
  accountBalances: async () => { throw new Error('falha sintética'); } });

/** Holerite sintético do repositório, um PLR derivado e campos manuais. */
function holerites(manual = null) {
  const plr = { ...HOLERITE, competencia: '2026-03', tipo: 'plr', disponibilidade: '2026-03-20',
    baseIrrf: null, baseInss: 0 };
  delete plr.baseFgts;
  const doc = { schemaVersion: 1, naturezas: {}, bancos: {},
    holerites: { '2026-09:mensal': HOLERITE, '2026-03:plr': plr } };
  return { ...base(), payslips: async () => doc, irpfManual: async () => manual };
}
const holeritesComZeros = () => holerites({ outrasRendas: 0, irrfOutrasRendas: null,
  despesasMedicas: undefined, educacao: [0, null], dependentes: 0 });

/** Os holerites sintéticos com um crédito conferido e uma folha sem crédito. */
function conciliacao() {
  const items = [
    { month: '2026-09', tipo: 'mensal', status: 'upcoming', credit: null, difference: null },
    { month: '2026-03', tipo: 'plr', status: 'ok', difference: 0,
      credit: { id: 'x-plr', amount: HOLERITE.liquido } },
  ];
  return { ...holerites(), holerite: async () => ({ history: [], conference: { items } }) };
}
const conciliacaoSemExtrato = () => ({ ...holerites(),
  holerite: async () => ({ history: [], conference: null }) });

/** Folha não regular fechada com caixa sintético, com ou sem composição do consignado. */
function caixaEconomica(composicaoConhecida = true) {
  const fontes = holerites();
  return { ...fontes,
    payslips: async () => {
      const doc = await fontes.payslips();
      const slip = doc.holerites['2026-03:plr'];
      slip.rubricas = slip.rubricas.map(row => row.natureza === 'consignado' ? { ...row, conta: 'emp' } : row);
      return doc;
    },
    payrollEvidence: async () => ({ ...await fontes.payrollEvidence(),
      contractsDoc: composicaoConhecida ? { contas: { emp: { contrato: { numero: '1' }, prestacoes: [
        { vencimento: '2026-03-20', juros: 0 },
      ] } } } : null }),
    cashMonth: async month => (month === '2026-03'
      ? { receita: HOLERITE.liquido, despesa: 0, aportes: 0, motivo: null }
      : null),
  };
}

/** Orçamento do mês com categorias e totais 0, null e ausentes. */
function orcamentoTrio() {
  const categorias = SEM.map((nome, i) => ({ name: nome, hidden: false,
    ...trio('budgeted')[i], ...trio('spent')[i], ...trio('balance')[i] }));
  return { ...base(), budgetMonth: async month => ({ month, totalBudgeted: 0, totalIncome: null,
    categoryGroups: [{ name: 'Casa', is_income: false, hidden: false,
      categories: categorias }] }) };
}

/** Projeção com saldo base 0, null ou ausente e meses com o mesmo trio. @param {number} i */
const projecao = i => () => ({ ...base(), forecast: async () => ({
  kpis: { ...trio('saldoBase')[i], ...trio('saldoHoje')[i], saldoFimAno: 0, saldo12m: null },
  months: SEM.map((_nome, j) => ({ ym: 202606 + j, ...trio('receita')[j], ...trio('despesa')[j],
    ...trio('saldo')[j], ...trio('acumulado')[j] })) }) });

/** Folga e recorrentes com total 0, null ou ausente. @param {number} i */
const totais = i => () => ({ ...base(),
  recurring: async () => ({ active: [{ description: 'Streaming', ...trio('amount')[i] }],
    ...trio('monthlyTotal')[i], asOf: '2026-06-12' }),
  allowance: async () => ({ mode: 'tracking', untilSalary: true, ...trio('available')[i],
    ...trio('perDay')[i], until: '2026-06-24', asOf: '2026-06-12', components: {} }) });

/** Listas de lançamentos, agendamentos e pendências com valor 0, null e ausente. */
function valoresTrio() {
  const linhas = trio('amount').map((valor, i) => linha({ id: `v-${SEM[i]}`, ...valor }));
  const agenda = trio('amount').map((valor, i) => ({ id: `v-${SEM[i]}`, name: 'Exemplo',
    date: '2026-06-20', originalDueDate: '2026-06-20', account: 'a1', overdue: false, ...valor }));
  return { ...base(),
    transactions: async month => (month === '2026-06' ? linhas : []),
    scheduleOccurrences: async () => agenda,
    uncategorized: async () => linhas.map(row => ({ ...row, account: 'Banco Aurora' })) };
}

/** Um lançamento cru cujo valor é 0, null ou ausente. @param {number} i */
const lancamento = i => () => {
  const fontes = base();
  return { ...fontes, rawTransaction: async () => {
    const { amount: _amount, ...raw } = await fontes.rawTransaction('t1');
    return { ...raw, ...trio('amount')[i] };
  } };
};

/** Holerite resumido com líquido e poupança 0, null e ausentes. */
function holeriteTrio() {
  const history = SEM.map((nome, i) => ({ month: `2026-0${i + 1}`, type: 'mensal',
    ...trio('net')[i], savings: trio('total')[i] }));
  return { ...base(), holerite: async () => ({ history, conference: null,
    latest: { month: '2026-01', savings: { total: null }, fgtsBalance: { valor: 0 } } }) };
}

/** Patrimônio e dívidas com saldos e histórico 0, null e ausentes. */
function contasTrio() {
  const onBudget = trio('balance').map((saldo, i) => ({ id: SEM[i], name: `Conta ${SEM[i]}`,
    ...saldo }));
  const cards = trio('balance').map((saldo, i) => ({ accountId: SEM[i], name: SEM[i],
    source: 'razao', ...saldo }));
  const unlinked = trio('outstandingBalance').map(loan => ({ state: 'unlinked', loan }));
  const data = { month: '2026-06', accounts: { onBudget, offBudget: [] }, ptax: null,
    netWorthHistory: { '2026-05': 0, '2026-04': null }, debts: { cards, unlinked } };
  return { ...base(), contas: async () => data, debts: async () => data };
}

/** Plano com receita-base 0, null ou ausente, ou sem despesas calculadas. @param {number} i */
const plano = i => () => ({ ...base(), plano: async () => ({ regime: 'current',
  income: { ...trio('pillarBase')[i], ...trio('budgeted')[i] }, expenses: { total: 0 },
  pillars: { fixed: trio('amount')[i] }, fixos: trio('budgeted')[i], allocation: null }) });

const planoSemCalculo = () => ({ ...base(), plano: async () => ({ regime: 'future' }) });

/** Plano de mês fechado com receita extraordinária creditada e uso acima da base. */
const planoExtraordinarioPayload = () => ({
  regime: 'closed',
  income: { pillarBase: 1000000, effective: 1000000, received: 1000000, receivedRaw: 900000,
    budgeted: 1000000, basis: 'received', pillarBaseKind: 'received', source: 'received-only',
    partial: false, scheduled: 0, referenceSource: 'monthly', referenceSamples: [] },
  expenses: { total: 900000 },
  pillars: {
    fixed: { amount: 900000, pct: 90, target: 60, targetAmount: 600000, targetKind: 'ratio',
      ok: false, state: 'fail', reason: null, partial: false },
    guiltFree: { amount: 0, pct: 0, target: 20, targetAmount: 200000, targetKind: 'ratio',
      ok: true, state: 'ok', reason: null, partial: false },
    investment: { amount: 0, pct: 0, target: 10, targetAmount: 100000, targetKind: 'ratio',
      ok: false, state: 'fail', reason: null, partial: false },
    savings: { amount: 0, pct: 0, target: 5, targetAmount: 50000, targetKind: 'ratio',
      ok: false, state: 'fail', reason: null, partial: false },
  },
  fixos: { budgeted: 0, spent: 900000 }, guiltFree: { budgeted: 0, spent: 0 },
  other: { budgeted: 0, spent: 0 }, hiddenExpenses: 0,
  unplanned: { uncategorized: { total: 0 } },
  investimento: { netFlow: 0 }, reserva: { netFlow: 0 },
  allocation: {
    incomeBasis: 1000000, extraordinaryIncome: 300000,
    parcels: { fixed: 900000, guiltFree: 0, other: 0, investment: 0, savings: 0 },
    withdrawals: { investment: 0, savings: 0, total: 0 },
    expenses: { fixed: 900000, guiltFree: 0, categorizedOther: 0, hidden: 0,
      uncategorized: 0, other: 0, total: 900000 },
    signedUses: 900000, unallocated: 400000, unallocatedFromIncome: 100000, deficit: 0,
    consignadoPrincipal: 0, consignadoSemComposicao: 0,
  },
});
const planoExtraordinario = () => ({ ...base(), plano: async () => planoExtraordinarioPayload() });

/** Plano de mês fechado com previdência descontada da folha extraordinária como fonte e aporte. */
const planoExtraordinarioPrevidencia = () => ({ ...base(), plano: async () => {
  const payload = planoExtraordinarioPayload();
  return { ...payload,
    pillars: { ...payload.pillars,
      investment: { ...payload.pillars.investment, amount: 80000, pct: 8 } },
    investimento: { netFlow: 0, payroll: 0, payrollExtraordinary: 80000 },
    allocation: { ...payload.allocation,
      extraordinaryIncome: 300000,
      parcels: { ...payload.allocation.parcels, investment: 0 },
      signedUses: 900000, unallocated: 400000, unallocatedFromIncome: 100000, deficit: 0 },
  };
} });

/** Indicadores financeiros com um mês fechado, um mês de denominador zero e o mês em andamento. */
function indicadores() {
  const fontes = base();
  const mes = (chave, valores) => ({ month: chave, regime: chave === '2026-06' ? 'current' : 'closed',
    income: { effective: valores.effective, pillarBase: valores.pillarBase, resultReceived: valores.effective,
      receivedRaw: valores.effective, basis: 'received', pillarBaseKind: 'received' },
    expenses: { total: valores.expenses }, fixos: { spent: valores.fixos },
    investimento: { netFlow: valores.aporte }, reserva: { netFlow: 0 },
    payroll: { employerParts: { patrocinadora: 10000, fgts: 5000 }, employer: 15000 } });
  const planos = {
    '2026-04': mes('2026-04', { effective: 1000000, pillarBase: 800000, expenses: 600000, fixos: 400000, aporte: 200000 }),
    '2026-05': mes('2026-05', { effective: 0, pillarBase: 0, expenses: 100000, fixos: 50000, aporte: 10000 }),
    '2026-06': mes('2026-06', { effective: 500000, pillarBase: 400000, expenses: 300000, fixos: 200000, aporte: 50000 }),
  };
  return { ...fontes,
    plano: async month => planos[month] ?? { month, regime: 'future', income: { receivedRaw: 0, resultReceived: 0 }, expenses: null },
    cashMonth: async month => ({ receita: month === '2026-05' ? 0 : 1000000, despesa: 600000,
      aportes: month === '2026-05' ? 10000 : 200000, aportesDisponivel: true, motivo: null }),
    debtService: async month => (month === '2026-05'
      ? { debtMonthly: 50000, debtOutsideCashExpense: 50000, incomeMonthly: 0, ratio: null }
      : { debtMonthly: 100000, debtOutsideCashExpense: 100000, incomeMonthly: 900000, ratio: 100000 / 900000 }),
    contas: async () => ({ month: '2026-06',
      accounts: { onBudget: [{ id: 'a1', name: 'Banco Aurora', balance: 1500000 }], offBudget: [] },
      ptax: null,
      netWorthHistory: { '2026-05': 1400000, '2026-04': 1200000, '2026-03': 1100000 } }) };
}

/** Projeção sintética completa para a simulação de cenário. */
const cenario = () => ({ ...base(), today: () => '2026-10-12', forecast: async () => payloadCenario() });

/** Evento da trilha do razão no formato do store. */
const eventoRazao = over => ({
  id: 'ev-1', orcamento: 'orcamento-sintetico', entidade: 'lancamento', entidadeId: 'x-1',
  contaId: 'a1', operacao: 'update', camposAlterados: ['notes'],
  antes: { amount: 0, category: null, notes: 'nota anterior' },
  depois: { amount: 0, category: null, notes: 'nota nova' },
  antesDesconhecido: false, ator: 'user', proveniencia: 'captura', execucaoId: 'exec-1',
  chaveIdempotencia: 'chave-1', estado: 'committed',
  criadoEm: '2026-06-05T10:00:00.000Z', confirmadoEm: '2026-06-05T10:00:01.000Z', seq: 1,
  ...over,
});

const TRILHA = [
  eventoRazao(),
  eventoRazao({ id: 'ev-2', chaveIdempotencia: 'chave-2', entidadeId: 'x-2', operacao: 'create',
    estado: 'intent', confirmadoEm: null, ator: 'ai', seq: 2, criadoEm: '2026-06-06T10:00:00.000Z' }),
  eventoRazao({ id: 'ev-3', chaveIdempotencia: 'chave-3', entidadeId: 'x-3', operacao: 'delete',
    estado: 'failed', confirmadoEm: null, ator: 'system', seq: 3, criadoEm: '2026-06-07T10:00:00.000Z' }),
  eventoRazao({ id: 'ev-4', chaveIdempotencia: 'chave-4', entidadeId: 'x-4', operacao: 'import',
    estado: 'skipped', seq: 4, criadoEm: '2026-06-08T10:00:00.000Z' }),
];

/** Trilha com cobertura; o parâmetro muda início e motivo. */
const alteracoes = () => ({ ...base(), alteracoesRazao: fonteAlteracoes(TRILHA) });
const alteracoesSemCaptura = () => ({ ...base(),
  alteracoesRazao: fonteAlteracoes([], { estado: 'unavailable', motivo: 'captura_nao_iniciada', inicio: null }) });
const alteracoesParcial = () => ({ ...base(),
  alteracoesRazao: fonteAlteracoes(TRILHA, { inicio: '2026-06-01T00:00:00.000Z' }) });
const alteracoesTrio = () => ({ ...base(), alteracoesRazao: fonteAlteracoes([
  eventoRazao({ antes: { amount: 0, category: null }, depois: { amount: 12345, category: null } }),
]) });

/** Item da coleta no formato publicado pela consulta. */
const itemColeta = over => ({
  id: 'item-1', itemId: 'conexao-1', contaId: 'a1', janelaDe: '2026-06-01', janelaAte: '2026-06-02',
  paginas: 2, completo: true, recebidos: 3, importados: 2, fundidos: 1, ignorados: 0,
  desfecho: 'ok', erroCodigo: null, erroMensagem: null, criadoEm: '2026-06-02T10:00:01.000Z',
  ...over,
});

/** Execução da coleta no formato publicado pela consulta. */
const execucaoColeta = over => ({
  id: 'exec-1', orcamento: 'orcamento-sintetico', gatilho: 'tick',
  iniciadaEm: '2026-06-02T10:00:00.000Z', terminadaEm: '2026-06-02T10:00:10.000Z',
  estado: 'partial', itensNaoRegistrados: 1, motivoIncompleto: null,
  totais: { totalItens: 3, totalOk: 1, totalEmpty: 1, totalPartial: 0, totalFailed: 1,
    totalSkipped: 0, recebidos: 5, importados: 3, fundidos: 1, ignorados: 1 },
  itens: [
    itemColeta(),
    itemColeta({ id: 'item-2', contaId: 'a2', desfecho: 'failed', completo: null,
      erroCodigo: 'ERRO', erroMensagem: 'falha sintética', criadoEm: '2026-06-02T10:00:02.000Z' }),
    itemColeta({ id: 'item-3', contaId: 'a3', desfecho: 'empty', recebidos: 0, importados: 0,
      fundidos: 0, ignorados: 6, criadoEm: '2026-06-02T10:00:03.000Z' }),
  ],
  ...over,
});

const COLETA = [
  execucaoColeta(),
  execucaoColeta({ id: 'exec-2', gatilho: 'manual', estado: 'ok', itensNaoRegistrados: 0,
    iniciadaEm: '2026-06-03T10:00:00.000Z', terminadaEm: '2026-06-03T10:00:05.000Z',
    itens: [itemColeta({ id: 'item-4', desfecho: 'ok', criadoEm: '2026-06-03T10:00:01.000Z' })] }),
];

const completude = () => ({ ...base(), completudeImportacao: fonteCompletude(COLETA) });
const completudeSemCaptura = () => ({ ...base(),
  completudeImportacao: fonteCompletude([], { inicio: null }) });
const completudeParcial = () => ({ ...base(),
  completudeImportacao: fonteCompletude(COLETA, { inicio: '2026-06-02T00:00:00.000Z' }) });

/** Etapa do trace no formato publicado pelo store. */
const etapaAutomacao = over => ({
  sequence: 1, stage: 'categorizacao_ia', status: 'executed',
  ruleId: null, ruleRevision: null, evaluation: 'matched',
  before: { categoryId: null }, after: { categoryId: 'c1' }, reasonCodes: [],
  latencyMs: null, evidenceRef: 'categorizacao_ia:c1', provenance: 'ai', ...over,
});

/** Execução do trace no formato publicado pelo store. */
const execucaoAutomacao = over => ({
  executionId: 'exec-a1', transactionId: 't1', trigger: 'tick',
  startedAt: '2026-06-12T10:00:00.000Z', finishedAt: '2026-06-12T10:00:05.000Z',
  pipelineVersion: '1.0.0', status: 'ok',
  inputState: { categoryId: null }, finalState: { categoryId: 'c1' },
  expectedSteps: ['importacao', 'regra_gerenciada', 'categorizacao_ia'],
  observedSteps: ['importacao', 'regra_gerenciada', 'categorizacao_ia'],
  missingSteps: [], execucaoColetaId: null, winnerRuleId: null,
  steps: [
    etapaAutomacao({ sequence: 1, stage: 'importacao', status: 'executed',
      evaluation: 'not_applicable', before: null, after: { categoryId: null, amount: -1500 },
      evidenceRef: null, provenance: 'import' }),
    etapaAutomacao({ sequence: 2, stage: 'regra_gerenciada', status: 'unavailable',
      evaluation: 'inconclusive', before: null, after: null,
      reasonCodes: ['avaliacao_nativa_nao_expoe_regra'], evidenceRef: null,
      provenance: 'actual_native', winner: false }),
    etapaAutomacao({ sequence: 3 }),
  ],
  ...over,
});

const AUTOMACAO = [
  execucaoAutomacao(),
  execucaoAutomacao({ executionId: 'exec-a0', startedAt: '2026-06-11T10:00:00.000Z',
    finishedAt: '2026-06-11T10:00:03.000Z', status: 'partial', finalState: { categoryId: null },
    observedSteps: ['importacao', 'regra_gerenciada'], missingSteps: ['categorizacao_ia'],
    steps: execucaoAutomacao().steps.slice(0, 2) }),
];

/** Fonte do trace; `estado` diferente de ok simula fonte indisponível. */
/** @param {any[]} lista @param {{estado?: string, motivo?: string}} [opcoes] */
function fonteAutomacao(lista, { estado = 'ok', motivo } = {}) {
  return async query => {
    if (estado !== 'ok') return { estado, motivo, execucoes: [] };
    const todas = lista
      .filter(item => item.transactionId === query.lancamentoId)
      .filter(item => !query.execucaoId || item.executionId === query.execucaoId)
      .slice(0, query.incluirHistorico ? query.limite : 1);
    return { estado: 'ok', execucoes: todas };
  };
}

/** Execução do trace com o valor e a moeda que a fonte de métricas enriquece. */
const execucaoMetrica = over => ({
  ...execucaoAutomacao({ steps: [etapaAutomacao({ sequence: 1, stage: 'regra_gerenciada',
    ruleId: 'r1', ruleRevision: 'rev-1', before: { categoryId: null },
    after: { categoryId: 'c1' }, provenance: 'rule' })] }),
  amountCents: -150000, currency: 'BRL', ...over,
});

const METRICAS = [
  execucaoMetrica(),
  execucaoMetrica({ executionId: 'exec-m2', transactionId: 't2', startedAt: '2026-06-13T10:00:00.000Z',
    amountCents: -2500, currency: 'USD', steps: [etapaAutomacao({ sequence: 1,
      stage: 'regra_gerenciada', ruleId: 'r1', ruleRevision: 'rev-1',
      evaluation: 'not_matched', before: null, after: null, provenance: 'rule' })] }),
];

/** Fonte das métricas; window e estado da trilha, como o store real. */
/** @param {any[]} lista @param {{estado?: string, motivo?: string, inicioTrace?: string}} [opcoes] */
function fonteMetricas(lista, { estado = 'ok', motivo,
  inicioTrace = '2026-06-01T00:00:00.000Z' } = {}) {
  return async query => {
    if (estado !== 'ok') return { estado, motivo, inicioTrace, execucoes: [] };
    return { estado: 'ok', inicioTrace, execucoes: lista
      .filter(item => (!query.de || item.startedAt >= query.de)
        && (!query.ate || item.startedAt <= query.ate)) };
  };
}

/** Chamadas reais e etapas `categorizacao_ia` sintéticas para o congelamento do contrato. */
const CHAMADAS_IA = [
  { chamadaId: 'call-a', loteId: 'lote-1', iniciadaEm: '2026-06-12T10:00:00.000Z',
    terminadaEm: '2026-06-12T10:00:01.200Z', provedor: 'anthropic', modelo: 'modelo-a',
    versaoPrompt: 'classify-categories@aaa111', estado: 'ok', motivo: null,
    latenciaMs: 1200, tokensEntrada: 100, tokensSaida: 20,
    custo: { valor: 0.5, moeda: 'BRL', fonte: 'provedor' } },
  { chamadaId: 'call-b', loteId: 'lote-2', iniciadaEm: '2026-06-13T10:00:00.000Z',
    terminadaEm: '2026-06-13T10:00:01.000Z', provedor: 'openai', modelo: 'modelo-b',
    versaoPrompt: 'classify-categories@bbb222', estado: 'partial', motivo: null,
    latenciaMs: 900, tokensEntrada: 0, tokensSaida: 0, custo: null },
];
const EXECUCOES_IA = [
  execucaoAutomacao({ executionId: 'exec-ia-1', transactionId: 't1',
    steps: [etapaAutomacao({ sequence: 1, iaChamadaId: 'call-a', iaOrigem: 'provider',
      iaModelo: 'modelo-a', iaVersaoPrompt: 'classify-categories@aaa111' })] }),
  execucaoAutomacao({ executionId: 'exec-ia-2', transactionId: 't2',
    startedAt: '2026-06-12T11:00:00.000Z', finishedAt: '2026-06-12T11:00:02.000Z',
    steps: [etapaAutomacao({ sequence: 1, iaChamadaId: 'call-a', iaOrigem: 'cache',
      iaModelo: 'modelo-a', iaVersaoPrompt: 'classify-categories@aaa111',
      after: { categoryId: 'c2' } })] }),
  execucaoAutomacao({ executionId: 'exec-ia-3', transactionId: 't3',
    startedAt: '2026-06-13T10:00:00.000Z', finishedAt: '2026-06-13T10:00:02.000Z',
    status: 'partial', steps: [etapaAutomacao({ sequence: 1, status: 'skipped',
      evaluation: 'not_matched', before: { categoryId: null }, after: null,
      iaChamadaId: 'call-b', iaOrigem: 'provider', iaModelo: 'modelo-b',
      iaVersaoPrompt: 'classify-categories@bbb222' })] }),
];

/** @param {any[]} execucoes @param {any[]} chamadas @param {{estado?: string, motivo?: string,
 *   inicioIa?: string|null}} [opcoes] */
function fonteAutomacaoIa(execucoes, chamadas,
  { estado = 'ok', motivo, inicioIa = '2026-06-12T00:00:00.000Z' } = {}) {
  return async query => {
    if (estado !== 'ok') return { estado, motivo, inicioIa, execucoes: [], chamadas: [] };
    return { estado: 'ok', inicioIa,
      execucoes: execucoes.filter(item => (!query.transactionId
        || item.transactionId === query.transactionId)),
      chamadas, chamadasForaDaJanela: [] };
  };
}

const automacao = () => ({ ...base(), automacaoTrace: fonteAutomacao(AUTOMACAO) });
const simulacao = () => ({ ...base(),
  automacaoContas: async () => CONTAS.map(conta => ({ ...conta,
    offBudget: conta.id === 'a2', currency: /USD/.test(conta.name) ? 'USD' : 'BRL' })) });
const automacaoSemHistorico = () => ({ ...base(),
  automacaoTrace: fonteAutomacao([], { estado: 'unavailable', motivo: 'sem_historico' }) });
const automacaoDuasRegras = () => ({ ...base(), automacaoTrace: fonteAutomacao([
  execucaoAutomacao({ expectedSteps: ['regra_gerenciada'],
    observedSteps: ['regra_gerenciada'], steps: [
      etapaAutomacao({ sequence: 1, stage: 'regra_gerenciada', ruleId: 'r1', ruleRevision: 'rev-1',
        before: { categoryId: null }, after: { categoryId: 'c1' }, provenance: 'rule', winner: false }),
      etapaAutomacao({ sequence: 2, stage: 'regra_gerenciada', ruleId: 'r2', ruleRevision: 'rev-2',
        before: { categoryId: 'c1' }, after: { categoryId: 'c2' }, provenance: 'rule', winner: true }),
    ] }),
]) });

/** IA: variações de agrupamento, filtro e fonte indisponível. */
const iaSemFonte = () => ({ ...base(),
  automacaoIa: fonteAutomacaoIa([], [], { estado: 'unavailable', motivo: 'orcamento_ambiguo' }) });
const iaPorCategoria = () => ({ ...base(), automacaoIa: fonteAutomacaoIa(EXECUCOES_IA, CHAMADAS_IA) });
const iaFiltroModelo = () => ({ ...base(), automacaoIa: fonteAutomacaoIa(EXECUCOES_IA, CHAMADAS_IA) });

/** Métricas: fonte indisponível e regra cadastrada sem uso na janela. */
const metricasSemFonte = () => ({ ...base(),
  automacaoMetricas: fonteMetricas([], { estado: 'unavailable', motivo: 'orcamento_ambiguo' }) });
const metricasSemUso = () => ({ ...base(),
  automacaoMetricas: fonteMetricas([], { inicioTrace: '2026-01-01T00:00:00.000Z' }),
  managedRules: async () => [{ actualRuleId: 'r1', adoptedAt: '2026-05-01T00:00:00.000Z' }] });

/** Contagens e opcionais 0, null e ausentes em três itens da mesma execução. */
const completudeTrio = () => {
  const itens = SEM.map((nome, i) => ({ ...itemColeta({ id: `item-${nome}`, recebidos: 0 }),
    ...trio('importados')[i], ...trio('fundidos')[i], ...trio('ignorados')[i],
    ...trio('paginas')[i], ...trio('completo')[i] }));
  return { ...base(), completudeImportacao: fonteCompletude([
    execucaoColeta({ id: 'exec-trio', estado: 'ok', itensNaoRegistrados: 0, itens,
      totais: { ...execucaoColeta().totais, recebidos: 0, importados: null, fundidos: null,
        ignorados: null } }),
  ]) };
};

/** Conciliação entre fontes: uma conta com divergência de saldo, um par exato e uma ausência. */
const conciliacaoFontes = () => ({ ...base(), conciliacao: async () => ({
  estado: 'ok', motivo: null, inicioCaptura: '2026-06-01T00:00:00.000Z',
  snapshot: { checkedAt: '2026-06-12T12:00:00.000Z', rows: [
    { accountId: 'a1', kind: 'BANK', currency: 'BRL', ledger: 9000, bank: 10000,
      diff: -1000, deferred: false, externalAsOf: null },
  ] },
  accounts: [{ id: 'a1', name: 'Banco Aurora', currency: 'BRL', integrated: true,
    balanceIntegrated: true, accountType: 'checking', offbudget: false, closed: false }],
  sourceItems: [
    { accountId: 'a1', externalId: 'ext-1', date: '2026-06-10', amount: -5000,
      description: 'Pix enviado', status: 'POSTED' },
    { accountId: 'a1', externalId: 'ext-9', date: '2026-06-11', amount: -1500,
      description: 'Compra', status: 'POSTED' },
  ],
  ledgerItems: [
    { id: 't1', accountId: 'a1', date: '2026-06-10', amount: -5000, description: 'Pix enviado',
      financialId: 'ext-1', transferredId: null, manual: false, hasSource: true, isChild: false },
  ],
  collection: [{ contaId: 'a1', janelaDe: '2026-06-01', janelaAte: '2026-06-30',
    completo: true, desfecho: 'ok' }],
}) });

/** Conciliação com uma conta de cartão, mas sem bloco de faturas na fonte. */
const conciliacaoCartaoSemFonte = () => ({ ...base(), conciliacao: async () => ({
  estado: 'ok', motivo: null, inicioCaptura: '2026-06-01T00:00:00.000Z', contaId: null,
  snapshot: null,
  accounts: [{ id: 'cc1', name: 'Cartão Aurora', currency: 'BRL', integrated: true,
    balanceIntegrated: true, accountType: 'creditCard', offbudget: false, closed: false }],
  sourceItems: [], ledgerItems: [], collection: [],
}) });

/** Conciliação entre fontes com uma folha conciliada e uma divergente no razão. */
const conciliacaoHolerite = () => ({ ...base(), conciliacao: async () => ({  estado: 'ok', motivo: null, inicioCaptura: '2026-06-01T00:00:00.000Z', contaId: null,
  snapshot: null,
  accounts: [{ id: 'a1', name: 'Banco Aurora', currency: 'BRL', integrated: true,
    balanceIntegrated: true, accountType: 'checking', offbudget: false, closed: false }],
  sourceItems: [], ledgerItems: [],
  collection: [{ contaId: 'a1', janelaDe: '2026-06-01', janelaAte: '2026-06-30',
    completo: true, desfecho: 'ok' }],
  payroll: { estado: 'ok', motivo: null,
    payslips: [
      { competencia: '2026-06', tipo: 'mensal', parcela: null, disponibilidade: '2026-06-05',
        liquido: 500000, totalVencimentos: 600000, totalDescontos: 100000, bancoCredito: '001' },
      { competencia: '2026-06', tipo: 'plr', parcela: null, disponibilidade: '2026-06-10',
        liquido: 200000, totalVencimentos: 200000, totalDescontos: 0, bancoCredito: '001' },
    ],
    credits: [
      { id: 'c1', date: '2026-06-05', amount: 500000, accountId: 'a1', categoryId: 'sal',
        parentId: null, currency: 'BRL' },
      { id: 'c2', date: '2026-06-10', amount: 210000, accountId: 'a1', categoryId: 'sal',
        parentId: null, currency: 'BRL' },
    ],
    banks: { '001': { conta: 'a1' } }, accountCurrencies: { a1: 'BRL' },
    salaryCategoryIds: ['sal'], toleranceCents: 100, windowDays: 3 },
}) });

/** Tags cadastradas (uma oculta) e notas com hashtags para o catálogo e os filtros por tag. */
const TAGS_CADASTRADAS = [
  { id: 'tag-viagem', tag: 'Viagem', color: '#0af', description: 'Férias', hidden: false },
  { id: 'tag-oculta', tag: 'oculta', color: null, description: null, hidden: true },
];
const TAGS_POR_MES = {
  '2026-06': [
    linha({ id: 'g1', date: '2026-06-02', amount: -20000, notes: '#Viagem #trabalho' }),
    linha({ id: 'g2', date: '2026-06-03', amount: -10000, notes: '#viagem' }),
    linha({ id: 'g3', date: '2026-06-04', amount: -5000, notes: 'sem tag' }),
    linha({ id: 'g4', date: '2026-06-05', amount: -3000, notes: '#férias-2026' }),
    linha({ id: 'g5', date: '2026-06-06', amount: -4000, notes: '#oculta' }),
    linha({ id: 'g6', date: '2026-06-07', amount: -700, notes: '#noronha-2026' }),
    linha({ id: 'g7', date: '2026-06-08', amount: -800, notes: '#noronha-2026-extra' }),
  ],
  '2026-05': [linha({ id: 'g8', date: '2026-05-07', amount: -1000, notes: '#viagem' })],
};
const comTags = () => ({ ...base(), tags: () => TAGS_CADASTRADAS,
  transactions: async month => TAGS_POR_MES[month] ?? [] });

function desviosEvidencias({ historico = false } = {}) {
  return { ...base(), primeiroRegistroDoMes: () => ({ estado: 'ok', registro: {
    budgetId: 'orcamento-sintetico', month: '2026-06', emittedAt: '2026-06-01T12:00:00.000Z', asOf: '2026-06-01',
    origin: 'mid-month', appVersion: '1.0.0', formatVersion: 1, budgetMode: 'tracking', months: [202606], events: [],
    categories: [{ id: 'c1', kind: 'expense', values: [900], budget: [900], source: [''] },
      { id: 'c2', kind: 'expense', values: [0], budget: [500], source: [''] }],
  } }), historicoDoOrcamento: () => ({ estado: 'ok', primeiraCaptura: '2026-06-01T12:00:00.000Z',
    cadastro: [{ id: 'c1', receita: 0, excluida: 0 }], categorias: [{ categoriaId: 'c1', revisoes: [
      { sequencia: 1, valor: 900, observadoEm: '2026-06-01T12:00:00.000Z', origem: 'inicial' },
      { sequencia: 2, valor: 1000, observadoEm: '2026-06-08T12:00:00.000Z', origem: 'alteracao' },
    ] }] }), projecaoDesvios: async () => ({
    referencia: '2026-06-12', semCategoria: 0,
    porCategoria: { c1: { realizadoNoCorte: 1001, agendamentosPendentes: 200, lancamentosFuturos: 0,
      estimativaRestante: 300, projetadoCanonico: 1501, motivo: null } },
  }), plano: async mes => ({
    regime: historico && mes !== '2026-06' ? 'closed' : 'current',
    expenses: { total: 1001 }, budgetSemantics: { mode: 'tracking' },
    other: { spent: 1001, budgeted: 1000, groups: [{ id: 'g1', group: 'Grupo', categories: [
      { id: 'c1', name: 'Mercado', budgeted: 1000, realized: 1001 },
    ] }] },
    lancamentosDoRealizado: [
      { lancamentoId: 't1', data: '2026-06-12', contaId: 'a1', conta: 'Conta exemplo', contribuicaoCentavos: 1001,
        favorecidoId: 'p1', favorecido: 'Mercado exemplo', importado: true },
    ],
  }) };
}

module.exports = { desviosEvidencias,
  base, comTags, misto, mistoSemCotacao, saldoZero, saldoTrio, saldoIlegivel, holerites, holeritesComZeros,
  conciliacao, conciliacaoSemExtrato, caixaEconomica, conciliacaoFontes, conciliacaoHolerite,
  conciliacaoCartaoSemFonte,
  orcamentoTrio, projecao, totais, valoresTrio, lancamento, holeriteTrio, contasTrio, plano,
  planoSemCalculo, planoExtraordinario, planoExtraordinarioPrevidencia, indicadores, cenario,
  alteracoes, alteracoesSemCaptura, alteracoesParcial, alteracoesTrio,
  completude, completudeSemCaptura, completudeParcial, completudeTrio,
  automacao, automacaoSemHistorico, automacaoDuasRegras, simulacao,
  metricasSemFonte, metricasSemUso, iaSemFonte, iaPorCategoria, iaFiltroModelo,
};
