'use strict';
// @ts-check
// Ferramenta MCP `qualidade_dados` (AUD-04): painel de integridade, completude e
// atualização. Reaproveita as auditorias já publicadas (completude da importação,
// conciliação entre fontes, pendências, insights e as leituras de contas e
// lançamentos) e publica cada métrica com numerador, denominador, cobertura e
// peso. Nada aqui grava, migra, sincroniza ou toca a rede.

const C = require('../comum.js');
const dates = require('../../../lib/dates.js');
const { montarResultado } = require('./99-auditoria-conciliacao.js');

const NAME = 'qualidade_dados';
const SCORE_VERSION = 'qdi-1';
const MIN_SCORE_COVERAGE_PCT = 80;
const EXAMPLE_LIMIT_DEFAULT = 5;
const EXAMPLE_LIMIT_MAX = 10;
const PERIODO_PADRAO_DIAS = 30;
const SLA_DIAS = Object.freeze({ openFinance: 2, manual: 35 });

/** Pesos do índice. Mudança de peso é mudança de versão, não configuração. */
const PESOS = Object.freeze({
  import_completeness: 25,
  reconciliation: 25,
  categorization: 15,
  transfer_integrity: 15,
  freshness: 10,
  debt_cost_coverage: 10,
});

const DEFINICOES = Object.freeze({
  import_completeness: 'itens externos correspondidos ÷ elegíveis da fonte completa; coleta de completude_importacao e conciliação entre fontes',
  reconciliation: 'contas com transações e saldo comparáveis, sem divergência confirmada ÷ comparáveis; auditoria_conciliacao',
  categorization: 'lançamentos elegíveis com categoria ÷ elegíveis; transferências, fora do orçamento e USD dispensam categoria',
  transfer_integrity: 'pares de transferências próprias vinculados ÷ pares vinculados mais pendentes de vínculo; fonte pendencias',
  freshness: 'contas abertas dentro do SLA ÷ contas abertas aplicáveis; SLA 2 dias com Open Finance e 35 dias manual',
  debt_cost_coverage: 'prestações e contas de dívida com juros ou tarifas ÷ operações elegíveis na janela; fonte insights',
});

const METRICAS = Object.freeze([
  { id: 'import_completeness', label: 'Completude da importação', critical: true },
  { id: 'reconciliation', label: 'Conciliação entre fontes', critical: true },
  { id: 'categorization', label: 'Categorização dos lançamentos', critical: false },
  { id: 'transfer_integrity', label: 'Integridade das transferências', critical: false },
  { id: 'freshness', label: 'Atualização das contas', critical: false },
  { id: 'debt_cost_coverage', label: 'Cobertura do custo da dívida', critical: false },
]);
const IDS = METRICAS.map(item => item.id);
const POR_ID = Object.freeze(Object.fromEntries(METRICAS.map(item => [item.id, item])));

/** Dia de hoje injetável; o resto do catálogo usa a mesma convenção síncrona. */
function hojeDe(sources) {
  try {
    const valor = sources.today?.();
    if (typeof valor === 'string' && C.isRealDate(valor)) return valor;
  } catch { /* usa o relógio */ }
  return dates.isoDate();
}

/** Janela pedida ou os últimos 30 dias, sempre em ordem. */
function resolverPeriodo(args, hoje) {
  const { de: pedidoDe, ate: pedidoAte } = C.validarPeriodo(args);
  const ate = pedidoAte ?? hoje;
  const de = pedidoDe ?? dates.addDays(ate, -PERIODO_PADRAO_DIAS);
  if (de > ate) throw C.toolError('invalid_arguments: ate não pode ser anterior a de');
  return { de, ate };
}

/** Métricas selecionadas, na ordem canônica do índice. */
function resolverMetricas(args) {
  if (args.metrics === undefined) return IDS;
  if (args.metrics.length === 0) throw C.toolError('invalid_arguments: metrics deve ter ao menos um item');
  return IDS.filter(id => args.metrics.includes(id));
}

/** `accountIds` vazia vale como "todas"; o resto vira conjunto de ids. */
function resolverContas(args) {
  if (!Array.isArray(args.accountIds) || args.accountIds.length === 0) return null;
  return new Set(args.accountIds.map(String));
}

/** @param {any} ctx @param {unknown} contaId */
const contaNoEscopo = (ctx, contaId) => !ctx.accountIds || ctx.accountIds.has(String(contaId ?? ''));

/** Meses `YYYY-MM` cobertos pela janela. */
function mesesEntre(de, ate) {
  const meses = [];
  let atual = de.slice(0, 7);
  const fim = ate.slice(0, 7);
  while (atual <= fim) {
    meses.push(atual);
    const [ano, mes] = atual.split('-').map(Number);
    atual = mes === 12 ? `${ano + 1}-01` : `${ano}-${String(mes + 1).padStart(2, '0')}`;
  }
  return meses;
}

/** Item da coleta cuja janela se sobrepõe ao período pedido. */
function itemNoPeriodo(item, de, ate) {
  const inicio = item?.janelaDe ?? null;
  const fim = item?.janelaAte ?? null;
  return !((fim && fim < de) || (inicio && inicio > ate));
}

/** Leitura que falha vira `ok: false`; nenhuma métrica derruba o painel inteiro. */
async function lerSeguro(read) {
  try { return { ok: true, value: await read() }; } catch { return { ok: false, value: undefined }; }
}

/** Conciliação já executada: uma leitura serve à própria métrica e ao fallback da importação. */
function prepararConciliacao(leitura, ctx) {
  if (!leitura.ok) return { resultado: null, motivo: 'fonte_indisponivel' };
  if (leitura.value?.estado !== 'ok') return { resultado: null, motivo: leitura.value?.motivo ?? 'fonte_indisponivel' };
  try {
    return { resultado: montarResultado(leitura.value, { ...ctx, asOf: ctx.hoje,
      checks: ['balances', 'transactions', 'transfers'], includeMatched: false, issueTypes: [] }), motivo: null };
  } catch { return { resultado: null, motivo: 'falha_na_conciliacao' }; }
}

/** Todas as leituras em paralelo, incluindo os meses de lançamentos do período. */
async function coletarLeituras(sources, ctx) {
  const meses = mesesEntre(ctx.de, ctx.ate);
  const [completude, conciliacao, contas, saldos, transferencias, custo, ...transacoes] = await Promise.all([
    lerSeguro(() => sources.completudeImportacao({ desde: `${ctx.de}T00:00:00.000Z`,
      ate: `${ctx.ate}T23:59:59.999Z`, contaId: ctx.accountIdUnico })),
    lerSeguro(() => sources.conciliacao({ de: ctx.de, ate: ctx.ate, asOf: ctx.hoje })),
    lerSeguro(() => sources.contas()),
    lerSeguro(() => sources.accountBalances()),
    // A fonte de pendências tem janela própria (curta por padrão); sem pedir o
    // período, uma janela histórica ficaria só com os pares e pareceria 100%.
    lerSeguro(() => sources.unlinkedTransferList({ de: ctx.de, ate: ctx.ate })),
    lerSeguro(() => sources.moneyCost()),
    ...meses.map(mes => lerSeguro(() => sources.transactions(mes))),
  ]);
  const { resultado, motivo } = prepararConciliacao(conciliacao, ctx);
  return {
    completude, conciliacao, resultadoConciliacao: resultado, motivoConciliacao: motivo,
    contas, saldos, transferencias, custo,
    transacoes: { rows: transacoes.filter(item => item.ok).flatMap(item => item.value ?? []),
      falhas: transacoes.filter(item => !item.ok).length },
  };
}

/** Percentual arredondado, nunca divisão por zero. */
function percentual(numerador, denominador) {
  if (!denominador || !Number.isFinite(numerador) || !Number.isFinite(denominador)) return null;
  return Math.round((numerador / denominador) * 1000) / 10;
}

/** Métrica sem população aplicável: zero não vira 100%. */
function semAplicacao(id, motivo, refs) {
  return { id, numerator: 0, denominator: 0, coverageState: 'not_applicable',
    coverageReason: motivo, byCurrency: [], issuesCount: 0, evidenceRefs: refs, exemplos: [] };
}

/** Métrica que não pôde ser medida: null, nunca zero — inclusive nas listas e contagens. */
function indisponivel(id, motivo, refs) {
  return { id, numerator: null, denominator: null, coverageState: 'unavailable',
    coverageReason: motivo, byCurrency: null, issuesCount: null, evidenceRefs: refs, exemplos: [] };
}

/** Agrupa contagens por moeda; cada grupo leva o próprio percentual. */
function porMoeda(rows, moedaDe, contaOk) {
  const mapa = new Map();
  for (const row of rows) {
    const currency = moedaDe(row);
    const atual = mapa.get(currency) ?? { currency, numerator: 0, denominator: 0 };
    atual.denominator += 1;
    if (contaOk(row)) atual.numerator += 1;
    mapa.set(currency, atual);
  }
  return [...mapa.values()].sort((a, b) => a.currency.localeCompare(b.currency))
    .map(item => ({ ...item, valuePct: percentual(item.numerator, item.denominator) }));
}

/** Monta a métrica já com cobertura, problemas e exemplos opcionais. */
function criarMetrica(id, { numerator, denominator, coverageState, coverageReason = null,
  byCurrency = [], issuesCount = 0, evidenceRefs, exemplos = [] }) {
  return { id, numerator, denominator, coverageState, coverageReason, byCurrency,
    issuesCount, evidenceRefs, exemplos };
}

/** Exemplos limitados pelo pedido; sem `includeExamples` não há lista. */
function limitarExemplos(lista, ctx) {
  return ctx.exampleLimit > 0 ? lista.slice(0, ctx.exampleLimit) : [];
}

/** Itens da coleta no período e no escopo de contas. */
function itensDaColeta(leituras, ctx) {
  const leitura = leituras.completude.value;
  return (leitura?.execucoes ?? [])
    .flatMap(execucao => execucao.itens ?? [])
    .filter(item => itemNoPeriodo(item, ctx.de, ctx.ate))
    .filter(item => contaNoEscopo(ctx, item.contaId));
}

const somar = (lista, campo) => lista.reduce((total, item) => total + (Number(item[campo]) || 0), 0);

/** Importação medida pelas contagens gravadas no item de coleta. */
function importacaoPorContagens(itens, ctx) {
  const refs = [{ tool: 'completude_importacao', de: ctx.de, ate: ctx.ate }];
  const completos = itens.filter(item => item.completo === true);
  const contagens = completos.filter(item => [item.importados, item.fundidos, item.ignorados]
    .some(valor => Number.isFinite(valor)));
  const numerator = somar(contagens, 'importados') + somar(contagens, 'fundidos') + somar(contagens, 'ignorados');
  const denominator = somar(contagens, 'recebidos');
  if (denominator === 0) return semAplicacao('import_completeness', 'sem_item_externo_elegivel', refs);
  return criarMetrica('import_completeness', {
    numerator, denominator,
    coverageState: completos.length === itens.length ? 'complete' : 'partial',
    coverageReason: completos.length === itens.length ? null : 'coleta_parcial_no_periodo',
    byCurrency: [{ currency: 'BRL', numerator, denominator, valuePct: percentual(numerator, denominator) }],
    issuesCount: Math.max(denominator - numerator, 0),
    evidenceRefs: refs,
    exemplos: [],
  });
}

/** Fallback: sem contagens no item, usa a correspondência da conciliação nas contas com fonte completa. */
function importacaoPorConciliacao(leituras, ctx, coberturaColeta,
  motivoParcial = 'cobertura_parcial_no_periodo') {
  const refs = [{ tool: 'completude_importacao', de: ctx.de, ate: ctx.ate },
    { tool: 'auditoria_conciliacao', de: ctx.de, ate: ctx.ate, asOf: ctx.hoje }];
  if (!leituras.resultadoConciliacao) {
    return indisponivel('import_completeness', leituras.motivoConciliacao ?? 'fonte_de_conciliacao_indisponivel', refs);
  }
  const contas = leituras.resultadoConciliacao.contas
    .filter(conta => contaNoEscopo(ctx, conta.accountId));
  const comparaveis = contas.filter(conta => ['complete', 'partial'].includes(conta.transactionCoverage));
  if (comparaveis.length === 0) {
    return indisponivel('import_completeness', 'sem_fonte_comparavel_no_periodo', refs);
  }
  let numerator = 0;
  let denominator = 0;
  for (const conta of comparaveis) {
    numerator += conta.matchedCount;
    denominator += conta.matchedCount + conta.unmatchedSourceCount + conta.ambiguousCount;
  }
  if (denominator === 0) return semAplicacao('import_completeness', 'sem_item_externo_elegivel', refs);
  const completa = coberturaColeta === 'complete' && comparaveis.every(conta => conta.transactionCoverage === 'complete');
  return criarMetrica('import_completeness', {
    numerator, denominator,
    coverageState: completa ? 'complete' : 'partial',
    coverageReason: completa ? null : motivoParcial,
    byCurrency: contasPorMoeda(comparaveis, conta => conta.matchedCount,
      conta => conta.matchedCount + conta.unmatchedSourceCount + conta.ambiguousCount),
    issuesCount: denominator - numerator,
    evidenceRefs: refs,
    exemplos: [],
  });
}

/** Contagens por moeda para as contas publicadas pela conciliação. */
function contasPorMoeda(contas, numeradorDe, denominadorDe) {
  const mapa = new Map();
  for (const conta of contas) {
    const currency = conta.currency || 'BRL';
    const atual = mapa.get(currency) ?? { currency, numerator: 0, denominator: 0 };
    atual.numerator += numeradorDe(conta);
    atual.denominator += denominadorDe(conta);
    mapa.set(currency, atual);
  }
  return [...mapa.values()].sort((a, b) => a.currency.localeCompare(b.currency))
    .map(item => ({ ...item, valuePct: percentual(item.numerator, item.denominator) }));
}

/** Métrica de importação, com as contagens do módulo 89 e o fallback da conciliação. */
function metricaImportacao(leituras, ctx) {
  const refs = [{ tool: 'completude_importacao', de: ctx.de, ate: ctx.ate }];
  if (!leituras.completude.ok) return indisponivel('import_completeness', 'fonte_indisponivel', refs);
  if (leituras.completude.value?.estado !== 'ok') {
    return indisponivel('import_completeness', leituras.completude.value?.motivo ?? 'fonte_indisponivel', refs);
  }
  const itens = itensDaColeta(leituras, ctx);
  if (itens.length === 0) return semAplicacao('import_completeness', 'sem_item_de_coleta_no_periodo', refs);
  const completos = itens.filter(item => item.completo === true);
  if (completos.length === 0) return indisponivel('import_completeness', 'sem_fonte_completa_no_periodo', refs);
  // A coleta avisa quando o período começa antes do início da captura: o que está
  // fora dela não foi medido, então a métrica nunca pode sair como completa.
  const capturaParcial = leituras.completude.value?.parcial === true;
  const cobertura = capturaParcial || completos.length !== itens.length ? 'partial' : 'complete';
  const motivoParcial = capturaParcial
    ? 'captura_iniciada_depois_do_inicio_do_periodo' : 'coleta_parcial_no_periodo';
  // Sem as contagens em todos os itens, a correspondência vem da conciliação: meia
  // contagem misturada com item sem contagem inventaria um total.
  const temContagens = completos.every(item => [item.importados, item.fundidos, item.ignorados]
    .some(valor => Number.isFinite(valor)));
  if (!temContagens) return importacaoPorConciliacao(leituras, ctx, cobertura, motivoParcial);
  const metrica = importacaoPorContagens(itens, ctx);
  if (metrica.coverageState === 'complete' && cobertura !== 'complete') {
    metrica.coverageState = 'partial';
    metrica.coverageReason = motivoParcial;
  } else if (capturaParcial) {
    metrica.coverageState = 'partial';
    metrica.coverageReason = motivoParcial;
  }
  return metrica;
}

/** Conta da leitura da conciliação, para saber integração e comparação de saldo. */
function contaDaLeitura(leitura, accountId) {
  return (leitura?.accounts ?? []).find(conta => (conta.id ?? conta.accountId) === accountId) ?? null;
}

/** Status de saldo comparável: só estes medem; sem fotografia, defasado ou adiado não é falha. */
const STATUS_SALDO_COMPARAVEIS = new Set(['matched', 'divergent']);

/** Métrica de conciliação: conta aplicável com fonte comparável e sem divergência confirmada. */
function metricaConciliacao(leituras, ctx) {
  const refs = [{ tool: 'auditoria_conciliacao', de: ctx.de, ate: ctx.ate, asOf: ctx.hoje }];
  if (!leituras.resultadoConciliacao) {
    return indisponivel('reconciliation', leituras.motivoConciliacao ?? 'fonte_indisponivel', refs);
  }
  const leitura = leituras.conciliacao.value;
  const contas = leituras.resultadoConciliacao.contas.filter(conta => contaNoEscopo(ctx, conta.accountId));
  const integradas = contas.filter(conta => contaDaLeitura(leitura, conta.accountId)?.integrated === true);
  if (integradas.length === 0) return semAplicacao('reconciliation', 'sem_conta_integrada_no_periodo', refs);
  const comparaveis = integradas.filter(conta => ['complete', 'partial'].includes(conta.transactionCoverage));
  if (comparaveis.length === 0) return indisponivel('reconciliation', 'sem_fonte_comparavel_no_periodo', refs);
  const ocorrencias = leituras.resultadoConciliacao.ocorrencias
    .filter(item => contaNoEscopo(ctx, item.accountId) && item.confidence === 'confirmed');
  const divergentes = new Set(ocorrencias.map(item => item.accountId));
  // Saldo sem evidência comparável não é divergência: sai do numerador E do
  // denominador e rebaixa a métrica para parcial, em vez de virar falha medida.
  const comSaldoComparavel = comparaveis.filter(conta => {
    const integrado = contaDaLeitura(leitura, conta.accountId)?.balanceIntegrated === true;
    return !integrado || STATUS_SALDO_COMPARAVEIS.has(conta.status);
  });
  const saldoSemEvidencia = comSaldoComparavel.length !== comparaveis.length;
  const exemplos = limitarExemplos(ocorrencias.map(item => ({ id: item.issueId, accountId: item.accountId,
    kind: item.kind, date: item.date, amount: item.amount })), ctx);
  if (comSaldoComparavel.length === 0) {
    return criarMetrica('reconciliation', {
      numerator: 0, denominator: 0,
      coverageState: 'partial', coverageReason: 'saldo_sem_evidencia_comparavel',
      byCurrency: [], issuesCount: ocorrencias.length, evidenceRefs: refs, exemplos,
    });
  }
  const verificadas = comSaldoComparavel.filter(conta => conta.transactionCoverage === 'complete'
    && !divergentes.has(conta.accountId)
    && (contaDaLeitura(leitura, conta.accountId)?.balanceIntegrated !== true || conta.status === 'matched'));
  const completa = !saldoSemEvidencia && comSaldoComparavel.length === integradas.length
    && comSaldoComparavel.every(conta => conta.transactionCoverage === 'complete');
  return criarMetrica('reconciliation', {
    numerator: verificadas.length,
    denominator: comSaldoComparavel.length,
    coverageState: completa ? 'complete' : 'partial',
    coverageReason: completa ? null
      : (saldoSemEvidencia ? 'saldo_sem_evidencia_comparavel' : 'cobertura_parcial_no_periodo'),
    byCurrency: porMoeda(comSaldoComparavel, conta => conta.currency || 'BRL',
      conta => verificadas.includes(conta)),
    issuesCount: ocorrencias.length,
    evidenceRefs: refs,
    exemplos,
  });
}

/** Lançamento elegível para o denominador da categorização. */
function elegivelParaCategoria(row) {
  if (row.flowKind) return row.flowKind === 'receita' || row.flowKind === 'despesa';
  return !row.transferAccount && !row.offBudget && !/USD/i.test(row.accountName ?? '');
}

/** Moeda da linha de lançamento, sem inventar símbolo: BRL é o padrão do orçamento. */
const moedaDaLinha = row => row.currency || (/USD/i.test(row.accountName ?? '') ? 'USD' : 'BRL');

/** Métrica de categorização: elegíveis com categoria ÷ elegíveis. */
function metricaCategorizacao(leituras, ctx) {
  const refs = [{ tool: 'buscar_transacoes', de: ctx.de, ate: ctx.ate }];
  const { rows, falhas } = leituras.transacoes;
  if (falhas > 0 && rows.length === 0) return indisponivel('categorization', 'fonte_indisponivel', refs);
  const elegiveis = rows.filter(row => row.date >= ctx.de && row.date <= ctx.ate)
    .filter(row => contaNoEscopo(ctx, row.accountId))
    .filter(elegivelParaCategoria);
  if (elegiveis.length === 0) return semAplicacao('categorization', 'sem_lancamentos_elegiveis_no_periodo', refs);
  const semCategoria = elegiveis.filter(row => !row.categoryId);
  return criarMetrica('categorization', {
    numerator: elegiveis.length - semCategoria.length,
    denominator: elegiveis.length,
    coverageState: falhas > 0 ? 'partial' : 'complete',
    coverageReason: falhas > 0 ? 'leitura_parcial_de_lancamentos' : null,
    byCurrency: porMoeda(elegiveis, moedaDaLinha, row => Boolean(row.categoryId)),
    issuesCount: semCategoria.length,
    evidenceRefs: refs,
    exemplos: limitarExemplos(semCategoria.map(row => ({ id: row.id, date: row.date,
      accountId: row.accountId, amount: C.reais(row.amount), reason: 'sem_categoria' })), ctx),
  });
}

/**
 * Chave estável de um par de transferência: a identidade do vínculo, com o id do
 * lançamento e o da contraparte (`transferId`). Duas transferências idênticas no
 * mesmo dia têm ids distintos. Sem o `transferId` (fonte antiga), cai na chave de
 * data, valor e contas.
 */
function chaveDoPar(row) {
  if (row.transferId) {
    return [row.id, row.transferId].map(String).sort().join('>');
  }
  const contas = [row.accountId, row.transferAccountId].filter(Boolean).map(String).sort().join('>');
  return `${row.date}|${Math.abs(row.amount)}|${contas}`;
}

/** Contas do orçamento, incluindo as fora dele: o mesmo perímetro da fonte de pendências. */
function contasDoOrcamento(leituras) {
  if (!leituras.contas.ok) return null;
  const lista = leituras.contas.value?.accounts;
  return lista ? [...(lista.onBudget ?? []), ...(lista.offBudget ?? [])] : null;
}

/** Ids das contas do orçamento, para provar que as duas pernas de um par são próprias. */
function idsDoOrcamento(leituras) {
  const contas = contasDoOrcamento(leituras);
  return contas
    ? new Set(contas.map(conta => conta.id).filter(Boolean).map(String))
    : null;
}

/**
 * Perna própria de uma transferência vinculada. `interna` já prova as duas contas
 * do perímetro; fora dela, o vínculo (`transferId`) e as duas contas do orçamento
 * identificam o par — inclusive entre conta no orçamento e conta fora dele, que a
 * classificação do fluxo de caixa separa em `transferencia`/`fora`.
 */
function pernaVinculadaPropria(row, ids) {
  if (row.flowKind === 'interna') return Boolean(row.transferAccount || row.transferAccountId);
  if (!row.transferId || !row.transferAccountId) return false;
  // Sem a leitura de contas, o próprio vínculo já prova que as duas pernas vieram
  // do mesmo orçamento; com ela, as duas precisam estar no perímetro das pendências.
  return ids === null
    || (ids.has(String(row.accountId)) && ids.has(String(row.transferAccountId)));
}

/** Pares já vinculados entre contas próprias, sem contar a mesma perna duas vezes. */
function paresVinculados(rows, ids) {
  const pares = new Map();
  for (const row of rows) {
    if (!pernaVinculadaPropria(row, ids)) continue;
    pares.set(chaveDoPar(row), true);
  }
  return pares;
}

/** Nome de conta → id, para aplicar `accountIds` ao texto do módulo de pendências. */
function idsPorNome(leituras) {
  const mapa = new Map();
  for (const conta of contasDoOrcamento(leituras) ?? []) {
    if (conta?.name) mapa.set(conta.name, conta.id);
  }
  return mapa;
}

const MOTIVO_PAR_PENDENTE = 'par encontrado, aguardando vínculo';

/**
 * Pendências na mesma unidade dos pares vinculados: as duas pernas de um par
 * reconhecido contam uma vez; perna reconhecida sem contraparte conta sozinha.
 */
function contarPendentes(itens) {
  const reconhecidas = new Map();
  let avulsas = 0;
  for (const item of itens) {
    if (item.reason !== MOTIVO_PAR_PENDENTE) { avulsas += 1; continue; }
    const chave = `${item.date}|${Math.abs(Number(item.amount) || 0)}`;
    const grupo = reconhecidas.get(chave) ?? { debitos: 0, creditos: 0 };
    if (Number(item.amount) < 0) grupo.debitos += 1;
    else grupo.creditos += 1;
    reconhecidas.set(chave, grupo);
  }
  let pares = 0;
  for (const { debitos, creditos } of reconhecidas.values()) pares += Math.max(debitos, creditos);
  return avulsas + pares;
}

/** Transferência pendente considerada no período e no escopo. */
function pendenteNoEscopo(item, ctx, ids) {
  if (item.date < ctx.de || item.date > ctx.ate) return false;
  if (!ctx.accountIds) return true;
  const id = ids.get(item.account);
  return id !== undefined && ctx.accountIds.has(String(id));
}

/** Métrica de integridade das transferências próprias. */
function metricaTransferencias(leituras, ctx) {
  const refs = [{ tool: 'pendencias' }, { tool: 'buscar_transacoes', de: ctx.de, ate: ctx.ate }];
  const { rows, falhas } = leituras.transacoes;
  const leitura = leituras.transferencias;
  if (falhas > 0) return indisponivel('transfer_integrity', 'fonte_de_lancamentos_indisponivel', refs);
  if (!leitura.ok || !Array.isArray(leitura.value)) {
    return indisponivel('transfer_integrity', 'fonte_de_pendencias_indisponivel', refs);
  }
  // `transactions(mes)` devolve o mês inteiro; o par vale só se as duas pernas
  // caem na janela pedida, então o filtro de data vem antes de montar os pares.
  const vinculados = paresVinculados(rows
    .filter(row => row.date >= ctx.de && row.date <= ctx.ate)
    .filter(row => contaNoEscopo(ctx, row.accountId)), idsDoOrcamento(leituras));
  const ids = idsPorNome(leituras);
  const semVinculo = leitura.value.filter(item => pendenteNoEscopo(item, ctx, ids));
  // A lista de pendências traz as duas pernas de um par reconhecido; contar cada
  // perna dobraria o denominador diante dos pares vinculados.
  const denominator = vinculados.size + contarPendentes(semVinculo);
  if (denominator === 0) return semAplicacao('transfer_integrity', 'sem_transferencia_propria_no_periodo', refs);
  return criarMetrica('transfer_integrity', {
    numerator: vinculados.size,
    denominator,
    coverageState: 'complete',
    coverageReason: null,
    byCurrency: [{ currency: 'BRL', numerator: vinculados.size, denominator,
      valuePct: percentual(vinculados.size, denominator) }],
    issuesCount: semVinculo.length,
    evidenceRefs: refs,
    exemplos: limitarExemplos(semVinculo.map(item => ({ id: item.id, date: item.date,
      account: item.account, amount: C.reais(item.amount), reason: item.reason })), ctx),
  });
}

/** Contas da leitura de contas; sem ela, os saldos ainda dão nome e última atividade. */
function listarContas(leituras) {
  if (leituras.contas.ok) {
    const dados = leituras.contas.value;
    const lista = dados?.accounts
      ? [...(dados.accounts.onBudget ?? []), ...(dados.accounts.offBudget ?? [])]
      : Array.isArray(dados) ? dados : [];
    if (lista.length > 0) return lista;
  }
  if (leituras.saldos.ok && Array.isArray(leituras.saldos.value) && leituras.saldos.value.length > 0) {
    return leituras.saldos.value;
  }
  return null;
}

/** Conta com Open Finance: perfil financeiro ou sync da Pluggy declarado. */
function temOpenFinance(conta) {
  if (conta.integrated === true || conta.pluggySync === true) return true;
  const estado = conta.financialProfile?.sourceState;
  return Boolean(estado && estado !== 'unavailable');
}

/** Carimbo de atualização da conta: sync do Open Finance ou última atividade do razão. */
function atualizacaoDaConta(conta, saldo, integrada) {
  if (integrada) {
    return conta.financialProfile?.sourceUpdatedAt ?? conta.sourceUpdatedAt
      ?? conta.updatedAt ?? saldo?.lastTransactionDate ?? null;
  }
  return conta.lastTransactionDate ?? saldo?.lastTransactionDate ?? null;
}

/** Dias corridos entre duas datas YYYY-MM-DD, nunca negativos. */
function diasAte(hoje, dia) {
  if (typeof dia !== 'string' || !C.isRealDate(dia.slice(0, 10))) return null;
  const [ano, mes, diaNumero] = dia.slice(0, 10).split('-').map(Number);
  const [anoHoje, mesHoje, diaHoje] = hoje.split('-').map(Number);
  const diff = Math.round((Date.UTC(anoHoje, mesHoje - 1, diaHoje) - Date.UTC(ano, mes - 1, diaNumero)) / 86400000);
  return Math.max(0, diff);
}

/** Conta aplicável ao frescor: aberta e no escopo. */
function contaAplicavel(conta, ctx) {
  return !(conta.closed === true || conta.closed === 1) && contaNoEscopo(ctx, conta.id ?? conta.accountId);
}

/** Sem a leitura de contas, os saldos dão a data, mas não provam Open Finance × manual. */
function contasDerivadasDosSaldos(leituras) {
  if (!leituras.contas.ok) return true;
  const dados = leituras.contas.value;
  const lista = dados?.accounts
    ? [...(dados.accounts.onBudget ?? []), ...(dados.accounts.offBudget ?? [])]
    : Array.isArray(dados) ? dados : [];
  return lista.length === 0;
}

/** Métrica de atualização: dentro do SLA por tipo de conta, com contas sem data como parciais. */
function metricaFrescor(leituras, ctx) {
  const refs = [{ tool: 'listar_contas' }, { tool: 'pendencias' }];
  const contas = listarContas(leituras);
  if (!contas) return indisponivel('freshness', 'fonte_de_contas_indisponivel', refs);
  const aplicaveis = contas.filter(conta => contaAplicavel(conta, ctx));
  if (aplicaveis.length === 0) return semAplicacao('freshness', 'sem_conta_aplicavel_no_escopo', refs);
  const saldos = new Map((leituras.saldos.ok ? leituras.saldos.value ?? [] : [])
    .map(item => [item.id ?? item.accountId, item]));
  const avaliadas = aplicaveis.map(conta => {
    const integrada = temOpenFinance(conta);
    const dia = atualizacaoDaConta(conta, saldos.get(conta.id ?? conta.accountId), integrada);
    const dias = diasAte(ctx.hoje, dia);
    const sla = integrada ? SLA_DIAS.openFinance : SLA_DIAS.manual;
    return { conta, integrada, dia, dias, sla, dentro: dias !== null && dias <= sla };
  });
  const semData = avaliadas.filter(item => item.dias === null);
  const fora = avaliadas.filter(item => item.dias !== null && !item.dentro);
  const derivada = contasDerivadasDosSaldos(leituras);
  const cobertura = semData.length > 0 || derivada ? 'partial' : 'complete';
  return criarMetrica('freshness', {
    numerator: avaliadas.filter(item => item.dentro).length,
    denominator: avaliadas.length,
    coverageState: cobertura,
    coverageReason: cobertura === 'partial'
      ? (derivada ? 'fonte_de_contas_indisponivel' : 'conta_sem_data_comparavel') : null,
    byCurrency: porMoeda(avaliadas, item => item.conta.currency
      || (/USD/i.test(item.conta.name ?? '') ? 'USD' : 'BRL'), item => item.dentro),
    issuesCount: fora.length + semData.length,
    evidenceRefs: refs,
    exemplos: limitarExemplos([...fora, ...semData].map(item => ({ accountId: item.conta.id ?? item.conta.accountId,
      name: item.conta.name ?? null, days: item.dias, slaDays: item.sla, reason: item.dias === null
        ? 'sem_data_comparavel' : 'fora_do_sla' })), ctx),
  });
}

/**
 * Operações com custo identificado. Prestação do extrato conta uma vez por
 * competência/origem/conta (os componentes dela não inflam o numerador); juros
 * por split e correção automática não têm esses campos e contam por lançamento.
 */
function prestacoesCobertas(data) {
  const chaves = new Set();
  for (const row of data?.transactions ?? []) {
    const chave = row.origem && row.competencia
      ? `${row.competencia}|${row.origem}|${row.account}`
      : `${row.account ?? ''}|${row.date ?? ''}|${row.id ?? ''}`;
    chaves.add(chave);
  }
  return chaves.size;
}

/** Competência `YYYY-MM` (ou data) dentro da janela pedida. */
function competenciaNoPeriodo(competencia, de, ate) {
  if (typeof competencia !== 'string' || competencia.length < 7) return false;
  const mes = competencia.slice(0, 7);
  return mes >= de.slice(0, 7) && mes <= ate.slice(0, 7);
}

/** Rótulo de um item de pendência que pode vir como texto ou objeto. */
const rotuloDoItem = item => (typeof item === 'string' ? item : (item?.name ?? null));

/**
 * Métrica do custo da dívida: cobertura declarada pela mesma fonte dos Insights,
 * recortada pelo período e pelas contas pedidos. A fonte usa janela fixa de 365
 * dias; quando o pedido não cabe nela (ou a pendência não tem data), a métrica
 * fica parcial em vez de misturar períodos.
 */
function metricaDivida(leituras, ctx) {
  const refs = [{ tool: 'insights', section: 'custoDoDinheiro' }];
  if (!leituras.custo.ok || !leituras.custo.value || typeof leituras.custo.value !== 'object') {
    return indisponivel('debt_cost_coverage', 'fonte_indisponivel', refs);
  }
  const data = leituras.custo.value;
  const ids = idsPorNome(leituras);
  const noEscopo = nome => !ctx.accountIds
    || (ids.has(nome) && ctx.accountIds.has(String(ids.get(nome))));
  const noDia = row => (!row.date ? null
    : row.date.slice(0, 10) >= ctx.de && row.date.slice(0, 10) <= ctx.ate);

  const transacoes = (data.transactions ?? []).filter(row => noEscopo(row.account));
  const cobertasNoPeriodo = transacoes.filter(row => noDia(row) !== false);
  const semData = transacoes.filter(row => noDia(row) === null).length;
  const cobertas = prestacoesCobertas({ transactions: cobertasNoPeriodo });

  const detalhes = Array.isArray(data.installmentsWithoutCostDetails);
  const semCustoBruto = detalhes ? data.installmentsWithoutCostDetails
    : (data.installmentsWithoutCost ?? []);
  const semCusto = detalhes
    ? semCustoBruto.filter(item => noEscopo(item.account) && competenciaNoPeriodo(item.competencia, ctx.de, ctx.ate))
    : semCustoBruto;
  const semSplit = (data.loansWithoutSplit ?? []).filter(item => noEscopo(rotuloDoItem(item)));

  const razoes = [];
  if (typeof data.windowStart === 'string' && ctx.de < data.windowStart) {
    razoes.push('fonte_nao_cobre_o_inicio_do_periodo');
  }
  if (typeof data.asOf === 'string' && ctx.ate > data.asOf) {
    razoes.push('fonte_nao_cobre_o_fim_do_periodo');
  }
  // Itens sem data só são comparáveis na janela inteira da fonte; numa janela
  // recortada ou no escopo de contas, a cobertura é declarada parcial.
  const janelaInteiraDaFonte = typeof data.windowStart === 'string' && typeof data.asOf === 'string'
    && ctx.de <= data.windowStart && ctx.ate >= data.asOf;
  const semDataIndefinida = semData > 0 || (!detalhes && semCusto.length > 0)
    || (semSplit.length > 0 && !janelaInteiraDaFonte);
  if (semDataIndefinida) razoes.push('pendencia_sem_data_no_escopo_do_periodo');

  const denominator = cobertas + semCusto.length + semSplit.length;
  if (denominator === 0) return semAplicacao('debt_cost_coverage', 'sem_operacao_de_divida_no_periodo', refs);
  const incompleta = semCusto.length > 0 || semSplit.length > 0 || data.coverageComplete === false;
  const completa = !incompleta && razoes.length === 0;
  const exemplos = [
    ...semCusto.map(item => ({ type: 'prestacao', label: typeof item === 'string' ? item
      : `${item.competencia ?? ''} ${item.origem ?? ''} ${item.account ?? ''}`.trim(), reason: 'sem_juros_identificados' })),
    ...semSplit.map(item => ({ type: 'conta', label: rotuloDoItem(item),
      reason: 'sem_juros_por_split_ou_contrato' })),
  ];
  return criarMetrica('debt_cost_coverage', {
    numerator: cobertas,
    denominator,
    coverageState: completa ? 'complete' : 'partial',
    coverageReason: completa ? null : (incompleta ? 'cobertura_incompleta_no_custo_da_divida' : razoes[0]),
    byCurrency: [{ currency: 'BRL', numerator: cobertas, denominator,
      valuePct: percentual(cobertas, denominator) }],
    issuesCount: semCusto.length + semSplit.length,
    evidenceRefs: refs,
    exemplos: limitarExemplos(exemplos, ctx),
  });
}

/** Construtores por id, na ordem do índice. */
const CONSTRUTORES = Object.freeze({
  import_completeness: metricaImportacao,
  reconciliation: metricaConciliacao,
  categorization: metricaCategorizacao,
  transfer_integrity: metricaTransferencias,
  freshness: metricaFrescor,
  debt_cost_coverage: metricaDivida,
});

/** Publica a métrica com rótulo, peso, definição e percentual calculado uma vez. */
function publicarMetrica(interna, ctx) {
  const definicao = POR_ID[interna.id];
  const valuePct = percentual(interna.numerator, interna.denominator);
  return {
    id: interna.id, label: definicao.label,
    numerator: interna.numerator, denominator: interna.denominator, valuePct,
    weight: PESOS[interna.id], coverageState: interna.coverageState,
    coverageReason: interna.coverageReason, definition: DEFINICOES[interna.id],
    byCurrency: interna.byCurrency, issuesCount: interna.issuesCount,
    evidenceRefs: interna.evidenceRefs,
    ...(ctx.exampleLimit > 0 ? { examples: interna.exemplos } : {}),
  };
}

/** Média ponderada só das métricas completas, com os critérios do índice. */
function calcularScore(metricas) {
  const aplicaveis = metricas.filter(item => item.coverageState !== 'not_applicable');
  // Sem percentual medido não há média nem peso medido: denominador zero nunca
  // entra como zero na conta.
  const completas = aplicaveis.filter(item => item.coverageState === 'complete' && Number.isFinite(item.valuePct));
  const pesoAplicavel = aplicaveis.reduce((total, item) => total + item.weight, 0);
  const pesoCompleto = completas.reduce((total, item) => total + item.weight, 0);
  const coveragePct = pesoAplicavel === 0 ? 0 : Math.round((pesoCompleto / pesoAplicavel) * 1000) / 10;
  const criticasIndisponiveis = aplicaveis.filter(item => POR_ID[item.id].critical
    && item.coverageState === 'unavailable').map(item => item.id);
  const unmet = [];
  let status;
  if (pesoAplicavel === 0) {
    status = 'not_applicable';
    unmet.push('nenhuma métrica aplicável no período');
  } else if (criticasIndisponiveis.length > 0) {
    status = 'critical_unavailable';
    unmet.push(`métrica crítica aplicável indisponível: ${criticasIndisponiveis.join(', ')}`);
  } else if (coveragePct < MIN_SCORE_COVERAGE_PCT) {
    status = 'insufficient_coverage';
    unmet.push(`cobertura medida ${coveragePct}% abaixo do mínimo de ${MIN_SCORE_COVERAGE_PCT}%`);
  } else if (coveragePct < 100) {
    // Publica a média das métricas completas, mas não a rotula como comparável ao índice inteiro.
    status = 'partial';
    unmet.push(`cobertura medida ${coveragePct}%, abaixo de 100%; o score não é comparável ao completo`);
  } else {
    status = 'comparable';
  }
  const ponderado = completas.reduce((total, item) => total + item.valuePct * item.weight, 0);
  const publica = status === 'comparable' || status === 'partial';
  const score = publica && pesoCompleto > 0 ? Math.round((ponderado / pesoCompleto) * 10) / 10 : null;
  return { score, coveragePct, status, unmet, criticasIndisponiveis,
    aplicaveis: aplicaveis.map(item => item.id), completas: completas.map(item => item.id) };
}

/** Monta o `meta` com a versão e os critérios do score. */
function montarMeta(metricas, score, ctx) {
  const pesos = Object.fromEntries(metricas.map(item => [item.id, item.weight]));
  return { asOf: ctx.hoje, de: ctx.de, ate: ctx.ate,
    accountIds: ctx.accountIds ? [...ctx.accountIds].sort() : [],
    metrics: metricas.map(item => item.id), scoreVersion: SCORE_VERSION, weights: pesos,
    scoreCriteria: { minCoveragePct: MIN_SCORE_COVERAGE_PCT, coveragePct: score.coveragePct,
      coverageMet: score.coveragePct >= MIN_SCORE_COVERAGE_PCT && score.aplicaveis.length > 0,
      applicableMetrics: score.aplicaveis, completeMetrics: score.completas,
      criticalMetricsUnavailable: score.criticasIndisponiveis, unmet: score.unmet } };
}

/** Ocorrências críticas: só as métricas críticas, com estado, motivo e contagem. */
function montarCriticos(metricas, ctx) {
  return metricas.filter(item => POR_ID[item.id].critical).map(item => ({
    metricId: item.id, label: item.label, coverageState: item.coverageState,
    coverageReason: item.coverageReason, issuesCount: item.issuesCount,
    examples: ctx.exampleLimit > 0 ? item.examples : [],
  }));
}

/** Executor da ferramenta; `createExecutor` é injetável para os testes de contrato. */
function createExecutor() {
  return async function qualidadeDados(sources, args = {}) {
    const hoje = hojeDe(sources);
    const { de, ate } = resolverPeriodo(args, hoje);
    const accountIds = resolverContas(args);
    const ctx = { de, ate, hoje, accountIds, accountIdUnico: accountIds?.size === 1 ? [...accountIds][0] : undefined,
      includeExamples: args.includeExamples === true,
      exampleLimit: args.includeExamples === true ? (args.exampleLimit ?? EXAMPLE_LIMIT_DEFAULT) : 0 };
    const ids = resolverMetricas(args);
    const leituras = await coletarLeituras(sources, ctx);
    const metricas = ids.map(id => publicarMetrica(CONSTRUTORES[id](leituras, ctx), ctx));
    const score = calcularScore(metricas);
    return { meta: montarMeta(metricas, score, ctx), metrics: metricas,
      score: score.score, scoreVersion: SCORE_VERSION, scoreCoverage: score.coveragePct,
      scoreStatus: score.status, criticalIssues: montarCriticos(metricas, ctx) };
  };
}

const definicoes = [
  { name: NAME, title: 'Qualidade dos dados',
    description: 'Painel somente leitura de integridade, completude e atualização, com métricas explicáveis e '
      + 'índice ponderado versionado. Cada métrica traz id, label, numerator, denominator, valuePct, weight, '
      + 'coverageState (complete, partial, unavailable ou not_applicable), coverageReason, definition, '
      + 'byCurrency, issuesCount e evidenceRefs; os pesos são import_completeness 25, reconciliation 25, '
      + 'categorization 15, transfer_integrity 15, freshness 10 e debt_cost_coverage 10. Denominador zero '
      + 'vira not_applicable com motivo, nunca 100%; fonte indisponível vira unavailable, nunca zero. '
      + 'scoreCoverage é o peso com medição completa sobre o peso aplicável; score é a média ponderada só '
      + 'das métricas completas e fica null se a cobertura for menor que 80% ou se uma métrica crítica '
      + 'aplicável estiver indisponível, com o critério não atendido em meta.scoreCriteria. Com cobertura '
      + 'entre 80% e 100% o score sai como partial e não é comparável ao índice completo. A atualização '
      + 'usa SLA de 2 dias para conta com Open Finance e 35 dias para conta manual. Coleta iniciada depois '
      + 'do começo do período rebaixa a importação para partial; transferências e custo da dívida respeitam '
      + 'de/ate e accountIds, e ficam parciais quando a fonte não cobre o período. Na conciliação, conta com '
      + 'transações completas mas saldo sem fotografia comparável sai da população e deixa a métrica '
      + 'parcial; só divergência confirmada conta como falha. Pares de transferência vinculados incluem as '
      + 'contas no orçamento e as fora dele. includeExamples '
      + 'acrescenta exemplos limitados por exampleLimit (máximo 10) e evidenceRefs apontam a ferramenta de '
      + 'origem. O escopo é o orçamento da sessão e a leitura não sincroniza nem grava nada.',
    inputSchema: { type: 'object', properties: {
      de: { ...C.DATE, description: 'YYYY-MM-DD inicial do período (inclusive); padrão: 30 dias antes de ate' },
      ate: { ...C.DATE, description: 'YYYY-MM-DD final do período (inclusive); padrão: hoje' },
      accountIds: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 100,
        description: 'ids das contas; padrão: todas as contas do orçamento' },
      metrics: { type: 'array', items: { type: 'string', enum: IDS }, maxItems: IDS.length,
        description: 'métricas a publicar; padrão: todas, na ordem do índice' },
      includeExamples: { type: 'boolean',
        description: 'true inclui exemplos dos problemas; padrão false' },
      exampleLimit: { type: 'integer', minimum: 1, maximum: EXAMPLE_LIMIT_MAX,
        description: 'máximo de exemplos por métrica; padrão 5' },
    }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({
      meta: { type: 'object' },
      metrics: { type: 'array', items: { type: 'object' } },
      score: { type: ['number', 'null'] },
      scoreVersion: { type: 'string' },
      scoreCoverage: { type: 'number' },
      scoreStatus: { type: 'string', enum: ['comparable', 'partial',
        'insufficient_coverage', 'critical_unavailable', 'not_applicable'] },
      criticalIssues: { type: 'array', items: { type: 'object' } },
    }, ['currency', 'meta', 'metrics', 'score', 'scoreVersion', 'scoreCoverage', 'scoreStatus',
      'criticalIssues']) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: {} },
  createExecutor,
  PESOS, SCORE_VERSION, MIN_SCORE_COVERAGE_PCT, SLA_DIAS, percentual, calcularScore,
  resolverPeriodo, resolverMetricas, mesesEntre, itemNoPeriodo, elegivelParaCategoria,
};
