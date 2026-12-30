'use strict';
// @ts-check
// Adaptador de apresentação do Pergunte para as ferramentas que não têm bloco
// próprio: o mesmo resultado do catálogo (reais) vira um bloco genérico em centavos,
// com rótulos, valores e a fonte da tela. O modelo recebe esse bloco já formatado, e
// a conferência de números do texto continua valendo sobre os mesmos valores.

const { REAIS_KEYS, brl, usd, percentual } = require('./pergunte-facts.js');

const MAX_LINHAS = 20;
const MAX_FATOS = 50;

/** Reais do catálogo → centavos inteiros do bloco; ausente vira null (não zero). */
const centavos = value => (Number.isFinite(value) ? Math.round(value * 100) : null);
const valor = (amount, currency = 'BRL') => ({ amount: centavos(amount), ...(currency !== 'BRL' ? { currency } : {}) });

/** Chaves de dinheiro do resultado do catálogo (reais). Percentuais, taxas e contagens ficam de fora. */
const CHAVES_DINHEIRO = new Set(['amount', 'total', 'budgeted', 'spent', 'balance', 'receita', 'despesa', 'saldo', 'acumulado',
  'income', 'saldoHoje', 'saldoFimAno', 'saldo12m', 'net', 'savings', 'fgts', 'fgtsBalance', 'credit', 'difference', 'average', 'median',
  'valor', 'value', 'change', 'perDay', 'owed', 'installment', 'bankPayoff', 'liquido', 'totalVencimentos', 'totalDescontos', 'baseIrrf', 'baseIrrfFerias',
  'baseInss', 'baseFgts', 'basePrevidencia', 'fgtsRecolher', 'atual', 'anterior', 'diferenca', 'rendimentosTributaveis', 'baseCalculo',
  'impostoTabela', 'redutorLei15270', 'impostoDevido', 'irrfRetido', 'irrfCalculado', 'irrf', 'previdencia', 'inss',
  'deducaoDependentes', 'deducoes', 'saude', 'instrucao', 'informed', 'actual', 'statement', 'ledger', 'paid', 'remaining',
  'minimumPayment', 'toPay', 'revolving', 'used', 'available', 'recebida', 'agendada', 'orcada', 'mediana', 'alvoValor',
  'orcado', 'realizado', 'usoLiquido', 'resgates', 'naoAlocado', 'deficit', 'amortizacaoConsignado', 'aOrcar', 'investimentos',
  'reserva', 'outros', 'fixos', 'gastoLivre', 'bruto', 'entregue', 'descontos',
  // IRPF manual, ajuste anual, pagamentos e simulação (todos em reais).
  'liquidoEstimado', 'outrasRendas', 'irrfOutrasRendas', 'despesasMedicas', 'educacao', 'previdenciaPaga', 'previdenciaLimite12',
  'previdenciaDedutivel', 'previdenciaExcedente', 'outrasDeducoes', 'parcelaADeduzir',
  // Saldos e totais de listar_contas/patrimonio (na moeda da linha ou em reais, quando declarado).
  'assets', 'liabilities', 'netWorth', 'balanceTotalBrl', 'clearedBalance', 'unclearedBalance', 'convertedBrl',
  // Fluxo do período de historico_saldo/fluxo_caixa_diario (os dois lados são magnitudes positivas).
  'entradas', 'saidas', 'saldoAoVivo', 'saldoNoSalario',
  // conciliacao_remuneracao.
  'vencimentos', 'residual', 'creditoComprovado',
  // Decomposição da projeção de saldo, mês a mês nas duas bases.
  'abertura', 'aportes', 'transferencias', 'variacao', 'fechamento', 'pendente',
  // Comparação orçado × projetado × realizado (resultado do mês em cada coluna).
  'resultado',
  // Indicadores financeiros: numerador e denominador sempre em reais; valorização e câmbio
  // também são dinheiro quando houver fonte.
  'numerador', 'denominador', 'valorizacao', 'cambio',
  // Componentes das capacidades de caixa e econômica.
  'receitaResultado', 'despesaResultado', 'ajusteFolhaRegular', 'caixaDoDashboard',
  'receitaDeCaixa', 'despesaDeCaixa', 'retencoesElegiveis', 'rendaEconomica', 'despesaDaFolha',
  'principalConsignado', 'jurosEEncargosConsignado',
  // simular_cenario: 60 dias, ajuste de categoria e plano da dívida.
  'menorSaldo', 'diferencaMenorSaldo', 'valorPedido', 'valorAplicado', 'desembolso', 'parcelaAntes',
  'parcelaDepois', 'jurosEconomizados',
  // irpf_simular: apuração, comparação e cobertura.
  'taxableIncome', 'socialSecurity', 'complementaryPension', 'medical', 'education', 'simplifiedDiscount',
  'pensionDeductionLimit', 'pensionDeductionRemaining', 'taxBase', 'taxBeforeReduction', 'taxReduction', 'taxDue',
  'withheldTax', 'settlementBalance', 'gross', 'baselineTaxDue', 'taxSavingsVsBaseline',
  'incrementalCashOutflow', 'estimatedNetCashImpact',
  // irpf_deducoes: resumo por tipo e itens.
  'grossCandidateAmount', 'knownReimbursements', 'netCandidateAmount', 'documentedAmount',
  'verifiedEligibleAmount', 'pendingVerificationAmount', 'ineligibleAmount', 'manualAmount',
  'overlapConfirmedAmount', 'grossAmount', 'netAmount',
  // Memória de cálculo do plano e do livre_ate_salario: limiares, saldo orçamentário, receita-base e soma dos componentes.
  'atencaoValor', 'tetoValor', 'saldoOrcamentario', 'receitaBase', ...REAIS_KEYS]);

/** Chaves ambíguas que só são dinheiro em um caminho (a contagem de dependentes não é). */
const CAMINHOS_DINHEIRO = new Set(['deducoes.dependentes', 'eligibleDeductionsByType.dependents',
  'manualOtherIncome.amount',
  'payroll.realized', 'payroll.projected',
  // conciliacao_remuneracao com efeitos.
  'rubricas.wealth', 'composicao.principal', 'composicao.juros', 'composicao.outrosEncargos', 'ponte.impostos',
  'ponte.retencoes', 'ponte.compensacao', 'ponte.rendaEconomica', 'savingsContribution.patronal', 'wealthBridge.patronal',
  'wealthBridge.principalConsignado', 'wealthBridge.jaReconhecido', 'wealthBridge.aReconhecer',
  'wealthBridge.composicaoDesconhecida',
  // Reconciliação da memória do plano: soma das categorias e total do pilar (`pilar` também é texto em outros blocos).
  'reconciliacao.realizado.categorias', 'reconciliacao.realizado.pilar', 'reconciliacao.orcado.categorias', 'reconciliacao.orcado.pilar']);

/** Chaves de dinheiro que nesse caminho são outra unidade (dias no card de gasto livre). */
const CAMINHOS_NAO_DINHEIRO = new Set(['diasSemGasto.current']);

/** Indicadores e taxas cujo valor é razão decimal, não reais: nos fatos vira percentual. */
const CAMINHOS_PERCENTUAL = new Set(['taxaDeAportes.valor', 'poupancaEconomica.valor',
  'pesoDosFixos.valor', 'servicoDaDividaNaRenda.valor', 'progresso.valor',
  // Cobertura do ensaio de regras (meta.coverage): taxas nullable, preservadas no MCP.
  'coverage.rules.baseline.supportedRate', 'coverage.rules.candidate.supportedRate',
  'coverage.rules.baseline.nonSchedule.supportedRate',
  'coverage.rules.candidate.nonSchedule.supportedRate',
  'coverage.transactions.completeRate']);

/** O caminho termina no ramo indicado (`ajusteAnual.deducoes.dependentes` casa com `deducoes.dependentes`). */
const noCaminho = (caminhos, path) => [...caminhos].some(caminho => path === caminho || path.endsWith(`.${caminho}`));

/** Chaves que são sempre em reais, mesmo dentro de um bloco em outra moeda (conversões declaradas). */
const CHAVES_BRL = new Set(['balanceTotalBrl', 'convertedBrl']);

/** Chaves que não são dinheiro mesmo com nome de valor (ex.: total de regras é contagem). */
const CHAVES_CONTAGEM = { regras: new Set(['total']), listar_contas: new Set(['total']) };

/**
 * Resultado completo do catálogo com os valores de dinheiro formatados para o modelo na
 * moeda da linha (BRL ou USD): o bloco genérico só recorta o que a tela mostra, mas o
 * modelo recebe todos os campos da ferramenta.
 * @param {any} value @param {string} tool @param {string} [key] @param {'BRL'|'USD'} [currency] @param {string} [path]
 * @returns {any}
 */
function fatosReais(value, tool, key = '', currency = 'BRL', path = '') {
  if (Array.isArray(value)) return value.slice(0, MAX_FATOS).map(item => fatosReais(item, tool, key, currency, path));
  if (value && typeof value === 'object') {
    // A moeda da linha manda: linha de conta/dívida em USD não pode virar R$ no fato.
    const moeda = value.currency === 'USD' ? 'USD' : value.currency === 'BRL' ? 'BRL' : currency;
    return Object.fromEntries(Object.entries(value).map(([name, item]) =>
      [name, fatosReais(item, tool, name, CHAVES_BRL.has(name) ? 'BRL' : moeda, path ? `${path}.${name}` : name)]));
  }
  const contagem = CHAVES_CONTAGEM[tool]?.has(key) && currency === 'BRL';
  if (noCaminho(CAMINHOS_PERCENTUAL, path)) return Number.isFinite(value) ? percentual(value) : value;
  const dinheiro = CHAVES_DINHEIRO.has(key) || noCaminho(CAMINHOS_DINHEIRO, path);
  if (contagem || noCaminho(CAMINHOS_NAO_DINHEIRO, path) || !dinheiro || !Number.isFinite(value)) return value;
  return currency === 'USD' ? usd(Math.round(value * 100)) : brl(Math.round(value * 100));
}

/** Fonte da tela de cada ferramenta: href, tipo e chave de texto do link. */
const FONTES = {
  resumo_mes: { href: '/plano', labelKey: 'planoSource' },
  previsao_saldo: { href: '/forecast', labelKey: 'forecastSource' },
  insights: { href: '/insights', labelKey: 'insightsPageSource' },
  holerite: { href: '/holerite', labelKey: 'holeriteSource' },
  holerite_detalhe: { href: '/holerite', labelKey: 'holeriteSource' },
  irpf: { href: '/holerite', labelKey: 'holeriteSource' },
  irpf_simular: { href: '/holerite', labelKey: 'holeriteSource' },
  irpf_deducoes: { href: '/transacoes', labelKey: 'transacoesPageSource' },
  auditoria_fechamento: { href: '/transacoes', labelKey: 'transacoesPageSource' },
  conciliacao_remuneracao: { href: '/holerite', labelKey: 'holeriteSource' },
  agendamentos: { href: '/agendamentos', labelKey: 'agendamentosSource' },
  pendencias: { href: '/contas', labelKey: 'contasSource' },
  plano: { href: '/plano', labelKey: 'planoSource' },
  lancamento_origem: { href: '/transacoes', labelKey: 'transacoesPageSource' },
  regras: { href: '/automacao', labelKey: 'automacaoSource' },
  dividas: { href: '/contas', labelKey: 'contasSource' },
  patrimonio: { href: '/contas', labelKey: 'contasSource' },
  historico_saldo: { href: '/contas', labelKey: 'contasSource' },
  fluxo_caixa_diario: { href: '/forecast', labelKey: 'forecastSource' },
  indicadores_financeiros: { href: '/plano', labelKey: 'planoSource' },
  independencia_financeira: { href: '/contas', labelKey: 'contasSource' },
  simular_cenario: { href: '/forecast', labelKey: 'forecastSource' },
};

/** Colunas do fluxo do período, iguais nas duas ferramentas de saldo. */
const COLUNAS_FLUXO = ['entradas', 'saidas', 'saldo'];

const COLUNAS = {
  resumo_mes: ['orcado', 'realizado', 'saldo'],
  previsao_saldo: ['receita', 'despesa', 'saldo', 'acumulado'],
  insights: ['valor'],
  holerite: ['liquido', 'poupanca', 'credito', 'diferenca'],
  agendamentos: ['valor'],
  pendencias: ['valor'],
  holerite_detalhe: ['valor'],
  irpf: ['valor'],
  irpf_simular: ['impostoDevido', 'saldo', 'economia'],
  irpf_deducoes: ['candidatoLiquido', 'reembolsos', 'valorManual'],
  auditoria_fechamento: ['receita', 'despesa'],
  conciliacao_remuneracao: ['liquido', 'credito', 'diferenca'],
  plano: ['valor', 'alvo'],
  lancamento_origem: ['valor'],
  regras: [],
  listar_tags: [],
  dividas: ['saldo', 'limite', 'parcela'],
  patrimonio: ['valor'],
  historico_saldo: COLUNAS_FLUXO,
  fluxo_caixa_diario: COLUNAS_FLUXO,
  indicadores_financeiros: ['valor'],
  independencia_financeira: ['valor'],
  simular_cenario: ['antes', 'depois', 'diferenca'],
};

/** Linha do bloco: rótulo do dado ou chave traduzida (`labelKey`), detalhe (ou `detailKey`) e valores em centavos. */
const linha = (label, valores, detail, labelKey, detailKey) => ({ ...(labelKey ? { labelKey } : { label }), ...(detailKey ? { detailKey } : detail ? { detail } : {}), valores });

/** @param {any[]} list @param {number} [limit] */
const linhasAte = (list, limit = MAX_LINHAS) => ({ linhas: list.slice(0, limit), ...(list.length > limit ? { truncado: list.length } : {}) });

/** @param {any} result */
function resumoMes(result) {
  const rows = (result.rows || []).map(row => linha(row.category, [valor(row.budgeted), valor(row.spent), valor(row.balance)], row.group));
  const totals = result.totals || {};
  return { ...linhasAte(rows), rodape: { labelKey: 'total', valores: [valor(totals.budgeted), valor(totals.spent), valor(totals.balance)] } };
}

/** @param {any} result */
function previsaoSaldo(result) {
  const rows = (result.rows || []).map(row => linha(row.month, [valor(row.receita), valor(row.despesa), valor(row.saldo), valor(row.acumulado)]));
  return linhasAte(rows);
}

/** @param {any} result */
function insights(result) {
  const rows = [];
  const fora = result.foraDaCurva || {};
  if (fora.unavailable) {
    rows.push(linha(undefined, [], undefined, 'foraDaCurva', 'unavailable'));
  } else {
    for (const item of (fora.items || []).slice(0, 10)) {
      rows.push(linha(`${item.date} · ${item.description || item.category || ''}`, [valor(item.amount)], item.category));
    }
  }
  const custo = result.custoDoDinheiro || {};
  rows.push(linha(undefined, custo.unavailable ? [] : [valor(custo.total)], undefined, 'custoDoDinheiro', custo.unavailable ? 'unavailable' : undefined));
  // Seção sem configuração ou indisponível não vira zero observado: a célula fica vazia e o estado
  // aparece no detalhe.
  const estado = secao => (secao?.unavailable ? 'unavailable' : secao?.state === 'unconfigured' ? 'unconfigured' : null);
  const fim = result.fimDeSemana || {};
  const fimEstado = estado(fim);
  const fimDetalhe = Number.isFinite(fim.completeCount) ? `${fim.completeCount} fins de semana` : undefined;
  rows.push(linha(undefined, fimEstado || !Number.isFinite(fim.average) ? [] : [valor(fim.average)], fimEstado ? undefined : fimDetalhe,
    'fimDeSemana', fimEstado ?? (fimDetalhe ? undefined : 'unavailable')));
  const dias = result.diasSemGasto || {};
  const diasEstado = estado(dias);
  const diasDetalhe = Number.isFinite(dias.last30?.free) && Number.isFinite(dias.last30?.days) ? `${dias.last30.free} de ${dias.last30.days} dias` : undefined;
  rows.push(linha(undefined, [], diasEstado ? undefined : diasDetalhe, 'diasSemGasto', diasEstado ?? (diasDetalhe ? undefined : 'unavailable')));
  return linhasAte(rows, 15);
}

/** @param {any} result */
function holerite(result) {
  const rows = (result.rows || []).map(row => linha(`${row.month} · ${row.type}`,
    [valor(row.net), valor(row.savings), valor(row.credit), valor(row.difference)], row.disponibilidade || undefined, undefined, row.status || undefined));
  const latest = result.latest;
  return { ...linhasAte(rows), ...(latest ? { rodape: { labelKey: 'ultimo', valores: [valor(latest.net), valor(latest.savings)] } } : {}) };
}

/** @param {any} result */
function conciliacaoRemuneracao(result) {
  return linhasAte((result.rows || []).map(row => linha(`${row.competencia} · ${row.tipo}`,
    [valor(row.liquido), valor(row.credit), valor(row.difference)], row.disponibilidade || undefined, undefined, row.status || undefined)));
}

/** @param {any} result */
function agendamentos(result) {
  const rows = (result.rows || []).map(row => linha(`${row.date} · ${row.payee || '—'}`,
    [valor(row.amount)], [row.category, row.account].filter(Boolean).join(' · ')));
  return linhasAte(rows);
}

/** @param {any} result */
function pendencias(result) {
  const sem = result.semCategoria?.rows || [];
  const transfer = result.transferenciasPendentes?.rows || [];
  const conexoes = result.openFinance || [];
  const agendamentos = result.agendamentosSemCategoria?.rows || [];
  const rows = [
    ...sem.map(row => linha(`${row.date || ''} · ${row.payee || '—'}`, [valor(row.amount)], undefined, undefined, 'semCategoria')),
    ...transfer.map(row => linha(`${row.date || ''} · ${row.description || '—'}`, [valor(row.amount)], row.reason || 'transferencia')),
    ...agendamentos.map(row => linha(`${row.nextDate || ''} · ${row.name || '—'}`, [valor(row.amount)], undefined, undefined, 'semCategoria')),
    // Só conexão com problema ou atrasada: o bloco não pode dizer "sem dados" quando é essa a pendência.
    ...conexoes.map(item => linha(item.institution || 'Open Finance', [],
      [item.state, item.stale ? 'sincronização atrasada' : null].filter(Boolean).join(' · ') || undefined)),
  ];
  return linhasAte(rows, 15);
}

/** @param {any} result */
function holeriteDetalhe(result) {
  const rows = [];
  for (const slip of (result.holerites || [])) {
    if (Number.isFinite(slip.liquido)) rows.push(linha(`${slip.competencia} · ${slip.tipo}`, [valor(slip.liquido)], undefined, undefined, 'liquido'));
    for (const rubric of (slip.rubricas || [])) rows.push(linha(rubric.descricao, [valor(rubric.valor)], undefined, undefined, rubric.tipo));
  }
  return linhasAte(rows);
}

const IRPF_ROWS = [['rendimentosTributaveis', 'rendimentos'], ['baseCalculo', 'base'], ['impostoDevido', 'impostoDevido'],
  ['irrfRetido', 'irrfRetido'], ['saldo', 'saldo']];

/** Campos monetários da simulação do bruto (a mesma função do cenário da Projeção). */
const IRPF_SIMULACAO_ROWS = [['bruto', 'bruto'], ['inss', 'inss'], ['previdencia', 'previdencia'], ['baseIrrf', 'baseIrrf'],
  ['impostoTabela', 'impostoTabela'], ['redutorLei15270', 'redutor'], ['irrf', 'irrf'], ['liquidoEstimado', 'liquidoEstimado']];

/** @param {any} result */
function irpf(result) {
  const ajuste = result.ajusteAnual || {};
  const rows = IRPF_ROWS.map(([key, labelKey]) => linha(undefined, [valor(ajuste[key])], undefined, labelKey));
  if (Number.isFinite(ajuste.deducoes?.total)) rows.splice(2, 0, linha(undefined, [valor(ajuste.deducoes.total)], undefined, 'deducoes'));
  for (const [key, labelKey] of IRPF_SIMULACAO_ROWS) {
    if (Number.isFinite(result.simulacao?.[key])) rows.push(linha(undefined, [valor(result.simulacao[key])], undefined, labelKey));
  }
  return { linhas: rows };
}

/** Baseline e cenários: imposto, acerto e economia; o indisponível aparece com o motivo.
 * @param {any} result */
function irpfSimular(result) {
  const row = (/** @type {string|undefined} */ label, /** @type {any} */ item, /** @type {string|undefined} */ labelKey) =>
    linha(label, item?.available ? [valor(item.taxDue), valor(item.settlementBalance),
      valor(item.comparison?.taxSavingsVsBaseline)] : [], item?.available ? undefined : item?.reason, labelKey);
  return linhasAte([row(undefined, result.baseline, 'cenarioBase'),
    ...(result.scenarios || []).map((/** @type {any} */ item) => row(item.label, item, undefined))]);
}

const ROTULOS_DEDUCAO = { medical: 'deducaoSaude', education: 'deducaoInstrucao',
  eligible_pension: 'deducaoPrevidencia', social_security: 'deducaoInss', other: 'deducaoDemais' };

/** Candidatas por tipo e moeda; tipo sem fonte ou mapeamento aparece com o motivo, sem zero.
 * @param {any} result */
function irpfDeducoes(result) {
  return linhasAte((result.summaryByType || []).map((/** @type {any} */ row) => {
    const { reason } = row.coverage || {};
    return linha(undefined, reason ? [] : [valor(row.netCandidateAmount, row.currency),
      valor(row.knownReimbursements, row.currency), valor(row.manualAmount)], reason || undefined,
    ROTULOS_DEDUCAO[/** @type {keyof typeof ROTULOS_DEDUCAO} */ (row.candidateType)]);
  }));
}

/** Fotografia, atual e diferença; sem comparação fica só o motivo, sem zero.
 * @param {any} result */
function auditoriaFechamento(result) {
  if (result.status === 'unavailable') {
    return { linhas: [linha(result.mes, [], result.motivo)] };
  }
  const row = (/** @type {string} */ labelKey, /** @type {any} */ totais) =>
    linha(undefined, [valor(totais?.receita), valor(totais?.despesa)], undefined, labelKey);
  return { linhas: [row('fotografia', result.fotografia?.totais),
    row('razaoAtual', result.atual?.totais), row('diferencaTotal', result.diferenca),
    row('naoAtribuida', result.naoAtribuida)] };
}

/** @param {any} result */
function plano(result) {
  const rows = [];
  if (Number.isFinite(result.receitaBase?.valor)) rows.push(linha(undefined, [valor(result.receitaBase.valor)], result.receitaBase.tipo || undefined, 'receitaBase'));
  for (const [key, pillar] of Object.entries(result.pilares || {})) {
    rows.push(linha(undefined, [valor(pillar.valor), valor(pillar.alvoValor)], pillar.estado || undefined, `pilar.${key}`));
  }
  return { linhas: rows };
}

/** @param {any} result */
function lancamentoOrigem(result) {
  // A moeda é a da conta do lançamento: um débito na conta em USD não vira R$ no painel nem nos fatos.
  const moeda = result.banco?.currency === 'USD' ? 'USD' : 'BRL';
  const rows = [linha(undefined, [valor(result.banco?.valor, moeda)], [result.banco?.conta, result.banco?.nota].filter(Boolean).join(' · '), 'banco')];
  if (result.captura) rows.push(linha(undefined, [valor(result.captura.valor)], result.captura.estabelecimento, 'captura'));
  return { linhas: rows };
}

/** @param {any} result */
function listarTags(result) {
  const rows = (result.rows || []).map(row => linha(`#${row.tag}`, [], `${row.transactionCount} lançamento(s)`));
  return linhasAte(rows);
}

/** @param {any} result */
function regras(result) {
  const rows = (result.rows || []).map(rule => linha(rule.categoria || rule.favorecido || rule.id, [],
    [rule.stage || 'sem etapa', rule.condicoes?.length ? `${rule.condicoes.length} condição(ões)` : null].filter(Boolean).join(' · ')));
  return { ...linhasAte(rows, 15), rodape: { labelKey: 'totalRegras', valores: [{ count: result.total }] } };
}

/** @param {any} result */
function dividas(result) {
  const rows = (result.rows || []).map(row => {
    const moeda = row.currency === 'USD' ? 'USD' : 'BRL';
    return linha(row.name, [valor(row.balance, moeda), valor(row.limit?.total, moeda), valor(row.installment, moeda)],
      [row.kind, row.currency].filter(Boolean).join(' · '));
  });
  return linhasAte(rows);
}

const PATRIMONIO_ROWS = [['netWorth', 'patrimonioLiquido'], ['assets', 'ativos'], ['liabilities', 'passivos']];
const PATRIMONIO_VARIACOES = [['changePreviousMonth', 'variacaoMes'], ['change12Months', 'variacao12Meses']];

/** @param {any} result */
function patrimonio(result) {
  if (result.unavailable) return { linhas: [linha(undefined, [], undefined, 'patrimonioLiquido', 'unavailable')] };
  const rows = PATRIMONIO_ROWS.filter(([key]) => Number.isFinite(result[key])).map(([key, labelKey]) =>
    linha(undefined, [valor(result[key])], undefined, labelKey));
  for (const [key, labelKey] of PATRIMONIO_VARIACOES) {
    const variacao = result[key] || {};
    rows.push(linha(undefined, [valor(variacao.change)], variacao.month || undefined, labelKey));
  }
  return { linhas: rows };
}

/** @param {any} result */
function historicoSaldo(result) {
  const rows = (result.rows || []).map(row => {
    const moeda = row.currency === 'USD' ? 'USD' : 'BRL';
    return linha(`${row.period} · ${row.account}`, [valor(row.entradas, moeda), valor(row.saidas, moeda), valor(row.saldo, moeda)]);
  });
  return linhasAte(rows);
}

/** @param {any} result */
function fluxoCaixaDiario(result) {
  const rows = (result.rows || []).map(row => linha(row.data, [valor(row.entradas), valor(row.saidas), valor(row.saldo)]));
  return linhasAte(rows);
}

const ROTULOS_INDICADOR = Object.freeze({
  capacidadeAntesDeAportes: 'Capacidade antes de aportes',
  capacidadeDeCaixa: 'Capacidade de caixa',
  capacidadeEconomica: 'Capacidade econômica',
  taxaDeAportes: 'Taxa de aporte',
  poupancaEconomica: 'Poupança econômica',
  pesoDosFixos: 'Peso dos Fixos',
  servicoDaDividaNaRenda: 'Serviço da dívida na renda',
  variacaoPatrimonial: 'Variação patrimonial',
  fluxoLivreDeCaixa: 'Fluxo livre de caixa',
});

/** @param {any} result */
function indicadoresFinanceiros(result) {
  const rows = [];
  for (const mes of result.rows || []) {
    for (const [chave, item] of Object.entries(mes.indicadores || {})) {
      // creditoCurtoPrazo é bloco composto (objeto), não célula escalar de indicador.
      if (chave === 'creditoCurtoPrazo') continue;
      const celula = Number.isFinite(item?.valor)
        ? (item.unidade === 'razao' ? { percent: item.valor } : valor(item.valor))
        : {};
      rows.push(linha(`${mes.mes} · ${ROTULOS_INDICADOR[chave] ?? chave}`, [celula], item?.motivo || undefined));
    }
  }
  const linhas = rows.slice(-30);
  return { linhas, ...(rows.length > linhas.length ? { truncado: rows.length } : {}) };
}

/** Medidas e simulação, cada uma com o motivo quando falta; o prazo vai no detalhe.
 * @param {any} result */
function independenciaFinanceira(result) {
  const dinheiro = (labelKey, item) => linha(undefined,
    [Number.isFinite(item.valor) ? valor(item.valor) : {}], item.motivo || undefined, labelKey);
  const { meta, progresso, retiradaMensalPotencial, prazo } = result.simulacao;
  return { linhas: [
    dinheiro('custoDeVidaAnual', result.custoDeVidaAnual),
    dinheiro('patrimonioElegivel', result.patrimonio.elegivel),
    dinheiro('aporteAnual', result.aporteAnual),
    dinheiro('aporteElegivelAnual', result.aporteElegivelAnual),
    dinheiro('metaSimulada', meta),
    linha(undefined, [Number.isFinite(progresso.valor) ? { percent: progresso.valor } : {}],
      progresso.motivo || undefined, 'progressoSimulado'),
    dinheiro('retiradaMensalSimulada', retiradaMensalPotencial),
    linha(undefined, [], Number.isFinite(prazo.anos) ? `${String(prazo.anos).replace('.', ',')} anos` : prazo.motivo,
      'prazoSimulado'),
  ] };
}

/** Caixa de fechamento antes e depois; operação que ficou de fora aparece com o motivo.
 * @param {any} result */
function simularCenario(result) {
  const fora = (result.operacoes || []).filter(op => !op.aplicada)
    .map(op => linha(`Operação ${op.operacao} não aplicada`, [], op.motivo));
  const meses = (result.meses || []).map(row => linha(row.mes,
    [valor(row.antes.fechamento), valor(row.depois.fechamento), valor(row.diferenca.fechamento)], row.motivo || undefined));
  const semBase = result.motivo ? [linha(result.baseRotulo, [], result.motivo)] : [];
  return linhasAte([...fora, ...semBase, ...meses]);
}

const PROJECOES = { resumo_mes: resumoMes, previsao_saldo: previsaoSaldo, insights, holerite, agendamentos, pendencias,
  holerite_detalhe: holeriteDetalhe, irpf, irpf_simular: irpfSimular, irpf_deducoes: irpfDeducoes, auditoria_fechamento: auditoriaFechamento, plano, lancamento_origem: lancamentoOrigem, regras, listar_tags: listarTags, dividas, patrimonio,
  historico_saldo: historicoSaldo, fluxo_caixa_diario: fluxoCaixaDiario, conciliacao_remuneracao: conciliacaoRemuneracao,
  indicadores_financeiros: indicadoresFinanceiros, independencia_financeira: independenciaFinanceira,
  simular_cenario: simularCenario };

/**
 * Bloco genérico de uma ferramenta sem bloco próprio. `titleKey` e as colunas são
 * chaves traduzidas no navegador; os valores vão em centavos.
 * @param {string} tool @param {any} result
 */
function blocoGenerico(tool, result) {
  const projecao = PROJECOES[tool];
  const corpo = projecao ? projecao(result) : linhasAte((result.rows || []).map(row => linha(row.name || row.label || row.id || '', [valor(row.amount, row.currency)])));
  const fonte = FONTES[tool] || { href: '/transacoes', labelKey: 'transacoesPageSource' };
  return { currency: 'BRL', tool, kind: 'generic', titleKey: tool, colunas: COLUNAS[tool] || ['valor'], ...corpo,
    source: { href: fonte.href, type: 'page', labelKey: fonte.labelKey } };
}

module.exports = { blocoGenerico, fatosReais, centavos, FONTES, COLUNAS, MAX_LINHAS };
