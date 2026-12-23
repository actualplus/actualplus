'use strict';
// @ts-check
// Ferramenta MCP `automacao_metricas` (AUT-02): métricas de execução REAL das
// automações por regra, etapa ou revisão. Lê o trace observado (AUT-01) e os
// eventos do razão; nunca reexecuta uma regra, uma importação ou a IA, e não
// estima o que não foi observado.

const { isDeepStrictEqual } = require('node:util');
const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const C = require('../comum.js');

const NAME = 'automacao_metricas';
const LIMITE_PADRAO = 25;
const LIMITE_MAX = 50;
const GRUPOS = ['rule', 'stage', 'revision'];
/** `key` é único por grupo e ordena a página; o cursor assinado usa esta ordem. */
/** @type {import('../cursor.js').Order} */
const ORDER = [['key', 'asc']];
const NOTA_VOLUME = 'Um lançamento pode aparecer em várias regras; o resumo conta cada '
  + 'lançamento uma vez e não soma os volumes das regras entre si.';

/** Campo do trace → nomes que o mesmo campo recebe nos eventos do razão. */
const CAMPOS_RAZAO = Object.freeze({
  categoryId: ['category', 'categoryId'],
  payeeId: ['payee', 'payeeId', 'description'],
  importedPayee: ['imported_payee', 'importedPayee', 'imported_description'],
  notes: ['notes'],
  accountId: ['acct', 'account', 'accountId'],
  amount: ['amount'],
  date: ['date'],
  cleared: ['cleared'],
  transferId: ['transfer_id', 'transferred_id', 'transferId'],
});

/** @param {any} step */
function temMudanca(step) {
  if (!step.after) return false;
  return Object.entries(step.after).some(([campo, valor]) => !step.before
    || !Object.hasOwn(step.before, campo) || !isDeepStrictEqual(step.before[campo], valor));
}

/** Taxa como fração (0,4 = 40%); denominador zero vira null com motivo, nunca 0. */
function taxa(numerador, denominador, motivo) {
  if (!Number.isFinite(numerador) || !Number.isFinite(denominador) || denominador <= 0) {
    return { valor: null, motivo };
  }
  return { valor: Math.round((numerador / denominador) * 10000) / 10000, motivo: null };
}

/** @param {string} campo */
function aliasesDoCampo(campo) {
  return new Set(CAMPOS_RAZAO[/** @type {keyof typeof CAMPOS_RAZAO} */ (campo)] ?? [campo]);
}

/** Cobertura da janela: início do trace e execuções que não fecharam `ok`. */
function coberturaDe(leitura, de) {
  const execucoes = leitura?.execucoes ?? [];
  const parciais = execucoes.filter(item => item.status === 'partial'
    || item.status === 'running').length;
  const falhas = execucoes.filter(item => item.status === 'failed').length;
  const inicio = leitura?.inicioTrace ?? null;
  let motivo = null;
  if (inicio === null) motivo = 'sem_trace_registrado';
  else if (`${de}T00:00:00.000Z` < inicio) motivo = 'janela_anterior_ao_primeiro_trace';
  else if (parciais > 0) motivo = 'execucoes_parciais_na_janela';
  else if (falhas > 0) motivo = 'execucoes_falhas_na_janela';
  return { state: motivo === null ? 'complete' : (inicio === null ? 'empty' : 'partial'),
    reason: motivo, complete: motivo === null, traceStart: inicio,
    partialExecutions: parciais, failedExecutions: falhas };
}

/** @param {string} [motivo] */
function coberturaIndisponivel(motivo) {
  return { state: 'unavailable', reason: motivo ?? 'fonte_indisponivel', complete: false,
    traceStart: null, partialExecutions: null, failedExecutions: null };
}

/** Etapa `unavailable`/`inconclusive` não é avaliação observada. */
function semAvaliacao(step) {
  return step.status === 'unavailable' || step.evaluation === 'inconclusive';
}

/** Marcador da etapa de regra que o motor nativo executou sem expor a regra. */
function marcadorNativoAnonimo(step) {
  return step.stage === 'regra_gerenciada' && !step.ruleId && semAvaliacao(step);
}

/** Piso efetivo da trilha do razão: a retenção só corta depois do início capturado. */
function pisoDasCorrecoes(leitura) {
  const inicio = leitura?.inicioCaptura ?? null;
  const retencao = leitura?.retencaoInicio ?? null;
  return retencao && inicio && retencao > inicio ? retencao : inicio;
}

/** Cobertura das correções humanas (trilha do razão), separada da cobertura do trace. */
function coberturaDeCorrecoes(leitura) {
  if (leitura?.estado !== 'ok') {
    return { state: 'unavailable', reason: leitura?.motivo ?? 'fonte_indisponivel' };
  }
  if (leitura.parcial) {
    return { state: 'partial', reason: leitura.motivo ?? 'janela_anterior_ao_inicio' };
  }
  return { state: 'ok', reason: null };
}

/** @param {any} step @param {string} groupBy */
function chaveDoGrupo(step, groupBy) {
  if (groupBy === 'stage') return `stage:${step.stage}`;
  if (groupBy === 'rule') {
    return step.stage === 'regra_gerenciada' && step.ruleId
      ? `rule:${step.ruleId}` : `stage:${step.stage}`;
  }
  const alvo = step.ruleId ?? `stage:${step.stage}`;
  return `revision:${alvo}@${step.ruleRevision ?? ''}`;
}

/**
 * Cada etapa observada entra no grupo da regra, da etapa ou da revisão.
 * `ruleIds` filtra a ETAPA antes de agrupar: no agrupamento por etapa o grupo
 * mistura regras, então filtrar o grupo pelo `ruleId` do primeiro passo erraria
 * as contagens e o resumo.
 * @param {any[]} execucoes @param {string} groupBy @param {Set<string>|null} [ruleIds]
 */
function agrupar(execucoes, groupBy, ruleIds = null) {
  const mapa = new Map();
  for (const execucao of execucoes) {
    for (const step of execucao.steps ?? []) {
      if (ruleIds && !(step.ruleId && ruleIds.has(step.ruleId))) continue;
      const key = chaveDoGrupo(step, groupBy);
      const grupo = mapa.get(key) ?? { key, groupBy, ruleId: step.ruleId ?? null,
        stage: step.stage, ruleRevision: step.ruleRevision ?? null, observed: true, steps: [] };
      grupo.steps.push({ step, execucao });
      mapa.set(key, grupo);
    }
  }
  return [...mapa.values()];
}

/** Regras cadastradas sem nenhuma avaliação na janela entram como não observadas. */
function adicionarCatalogo(grupos, regras, gerenciadas, groupBy) {
  if (groupBy === 'stage') return grupos;
  const existentes = new Set(grupos.map(grupo => grupo.ruleId).filter(Boolean));
  for (const rule of regras) {
    if (!rule?.id || existentes.has(rule.id)) continue;
    existentes.add(rule.id);
    grupos.push({ key: groupBy === 'rule' ? `rule:${rule.id}` : `revision:${rule.id}@`,
      groupBy, ruleId: rule.id, stage: 'regra_gerenciada', ruleRevision: null,
      observed: false, managed: gerenciadas.has(rule.id), steps: [] });
  }
  return grupos;
}

/** @param {any[]} execucoes */
function indexarPassos(execucoes) {
  const mapa = new Map();
  for (const execucao of execucoes) {
    mapa.set(execucao.executionId,
      [...(execucao.steps ?? [])].sort((a, b) => a.sequence - b.sequence));
  }
  return mapa;
}

/**
 * Revisão humana observada: só eventos `user` confirmados depois da execução.
 * Quando a trilha do razão é parcial, a execução encerrada antes do piso não
 * entra: as correções dela podem ter caído fora da captura/retenção.
 */
function revisoesPorExecucao(execucoes, leitura) {
  if (leitura?.estado !== 'ok') return null;
  const eventos = (leitura.eventos ?? []).filter(evento => evento.estado === 'committed'
    && evento.ator === 'user' && evento.entidade === 'lancamento');
  const piso = leitura.parcial ? pisoDasCorrecoes(leitura) : null;
  const mapa = new Map();
  for (const execucao of execucoes) {
    const fim = Date.parse(execucao.finishedAt ?? execucao.startedAt);
    if (leitura.parcial && piso !== null && Number.isFinite(fim)
      && fim < Date.parse(piso)) continue;
    mapa.set(execucao.executionId, eventos.filter(evento =>
      evento.entidadeId === execucao.transactionId && Date.parse(evento.criadoEm) > fim));
  }
  return mapa;
}

/**
 * Revisões e correções de um grupo. Revisado = execução com mudança aplicada e
 * evento humano posterior; corrigido = esse evento mudou um campo atribuído.
 * @param {any[]} entradas @param {Map<string, any[]>|null} porExecucao
 */
function revisaoDoGrupo(entradas, porExecucao) {
  if (porExecucao === null) {
    return { reviewedCount: null, manualCorrectionCount: null, motivo: 'revisao_nao_observada' };
  }
  const camposPorExecucao = new Map();
  for (const { step, execucao } of entradas) {
    if (step.evaluation !== 'matched' || !temMudanca(step)) continue;
    const campos = camposPorExecucao.get(execucao.executionId) ?? new Set();
    for (const campo of Object.keys(step.after ?? {})) {
      for (const alias of aliasesDoCampo(campo)) campos.add(alias);
    }
    camposPorExecucao.set(execucao.executionId, campos);
  }
  const revisados = new Set();
  const corrigidos = new Set();
  for (const [execucaoId, campos] of camposPorExecucao) {
    const eventos = porExecucao.get(execucaoId) ?? [];
    if (eventos.length === 0) continue;
    revisados.add(execucaoId);
    if (eventos.some(evento => (evento.camposAlterados ?? []).some(campo => campos.has(campo)))) {
      corrigidos.add(execucaoId);
    }
  }
  return { reviewedCount: revisados.size, manualCorrectionCount: corrigidos.size, motivo: null };
}

/** Volumes por moeda de transações distintas; valor ausente não vira zero. */
function volumeDeTransacoes(execucoes) {
  const porMoeda = new Map();
  for (const execucao of execucoes) {
    if (!Number.isFinite(execucao.amountCents)) continue;
    const currency = execucao.currency || 'BRL';
    const atual = porMoeda.get(currency) ?? { currency, transactionCount: 0, volume: 0 };
    atual.transactionCount += 1;
    atual.volume += Math.abs(C.reais(execucao.amountCents));
    porMoeda.set(currency, atual);
  }
  return [...porMoeda.values()].map(item => ({ ...item,
    volume: Math.round(item.volume * 100) / 100 }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

/** @param {any[]} entradas */
function transacoesDistintas(entradas) {
  const txs = new Map();
  for (const { execucao } of entradas) {
    const atual = txs.get(execucao.transactionId);
    if (!atual || (!Number.isFinite(atual.amountCents) && Number.isFinite(execucao.amountCents))) {
      txs.set(execucao.transactionId, execucao);
    }
  }
  return [...txs.values()];
}

/** @param {any} entrada @param {Map<string, any[]>} porExecucao */
function foiSobreposta(entrada, porExecucao) {
  const passos = porExecucao.get(entrada.execucao.executionId) ?? [];
  return Object.entries(entrada.step.after ?? {}).some(([campo, valor]) => passos.some(step =>
    step.sequence > entrada.step.sequence && step.after && Object.hasOwn(step.after, campo)
      && !isDeepStrictEqual(step.after[campo], valor)));
}

/** @param {any} grupo @param {any} ctx */
function coberturaDoGrupo(grupo, ctx) {
  if (!ctx.traceOk) return { state: 'unavailable', reason: ctx.cobertura.reason };
  if (grupo.steps.length === 0) {
    if (!grupo.managed) return { state: 'unavailable', reason: 'regra_nativa_sem_hook' };
    if (!ctx.cobertura.complete) {
      return { state: 'not_observed', reason: ctx.cobertura.reason };
    }
    // O motor nativo do Actual pode ter executado a regra sem expor qual foi:
    // `never_used` exige prova de que a captura alcança o nível de regra.
    return ctx.marcadorNativo ? { state: 'unavailable', reason: 'regra_nativa_sem_hook' }
      : { state: 'never_used', reason: null };
  }
  const avaliadas = grupo.steps.filter(({ step }) => !semAvaliacao(step));
  if (avaliadas.length === 0) {
    const deRegra = grupo.steps.some(({ step }) => step.stage === 'regra_gerenciada');
    return { state: 'unavailable',
      reason: grupo.ruleId || !deRegra ? 'avaliacao_inconclusiva' : 'regra_nativa_sem_hook' };
  }
  return ctx.cobertura.complete ? { state: 'complete', reason: null }
    : { state: 'partial', reason: ctx.cobertura.reason };
}

/** Uma linha publicada por grupo, com as taxas e o motivo de cada denominador zero. */
function contarGrupo(grupo, ctx) {
  const entradas = grupo.steps;
  if (!ctx.traceOk) {
    return { key: grupo.key, groupBy: grupo.groupBy, ruleId: grupo.ruleId, stage: grupo.stage,
      ruleRevision: grupo.ruleRevision, evaluationCount: null, matchCount: null,
      appliedCount: null, noOpCount: null, overrideCount: null, reviewedCount: null,
      manualCorrectionCount: null, lastEvaluatedAt: null, lastMatchedAt: null,
      lastAppliedAt: null, distinctTransactionCount: null, volumeByCurrency: [],
      coverageState: 'unavailable', coverageReason: ctx.cobertura.reason,
      matchRate: null, applicationRate: null, correctionRate: null,
      rateReasons: { matchRate: 'fonte_indisponivel', applicationRate: 'fonte_indisponivel',
        correctionRate: 'fonte_indisponivel' } };
  }
  const avaliadas = entradas.filter(entrada => !semAvaliacao(entrada.step));
  const matches = avaliadas.filter(entrada => entrada.step.evaluation === 'matched');
  const aplicadas = matches.filter(entrada => temMudanca(entrada.step));
  const ultimo = lista => lista.reduce((max, entrada) =>
    (entrada.execucao.startedAt > (max ?? '') ? entrada.execucao.startedAt : max), null);
  const revisao = revisaoDoGrupo(avaliadas, ctx.revisoes);
  const cobertura = coberturaDoGrupo(grupo, ctx);
  const matchRate = taxa(matches.length, avaliadas.length, 'sem_avaliacao');
  const applicationRate = taxa(aplicadas.length, matches.length, 'sem_match');
  const correctionRate = taxa(revisao.manualCorrectionCount, revisao.reviewedCount,
    revisao.reviewedCount === null ? 'revisao_nao_observada' : 'sem_revisao');
  return {
    key: grupo.key, groupBy: grupo.groupBy, ruleId: grupo.ruleId, stage: grupo.stage,
    ruleRevision: grupo.ruleRevision,
    evaluationCount: avaliadas.length, matchCount: matches.length,
    appliedCount: aplicadas.length, noOpCount: matches.length - aplicadas.length,
    overrideCount: aplicadas.filter(entrada => foiSobreposta(entrada, ctx.porExecucao)).length,
    reviewedCount: revisao.reviewedCount, manualCorrectionCount: revisao.manualCorrectionCount,
    lastEvaluatedAt: ultimo(avaliadas), lastMatchedAt: ultimo(matches),
    lastAppliedAt: ultimo(aplicadas),
    distinctTransactionCount: transacoesDistintas(entradas).length,
    volumeByCurrency: volumeDeTransacoes(transacoesDistintas(entradas)),
    coverageState: cobertura.state, coverageReason: cobertura.reason,
    matchRate: matchRate.valor, applicationRate: applicationRate.valor,
    correctionRate: correctionRate.valor,
    rateReasons: { matchRate: matchRate.motivo, applicationRate: applicationRate.motivo,
      correctionRate: correctionRate.motivo },
  };
}

/**
 * Conflito confirmado: duas AÇÕES observadas na MESMA execução atribuíram
 * valores diferentes ao MESMO campo. Valor igual é repetição, não conflito.
 * Retrato inicial (etapa sem `before`) e etapa `not_applicable` não são ação:
 * a importação grava o estado observado, não uma atribuição de categoria.
 * Com `ruleIds`, só entra o conflito que envolve ao menos uma regra pedida;
 * dentro dele, as demais atribuições ficam para explicar o conflito.
 * @param {any[]} execucoes @param {Set<string> | null} [ruleIds]
 */
function conflitosDe(execucoes, ruleIds = null) {
  const encontrados = [];
  for (const execucao of execucoes) {
    const porCampo = new Map();
    for (const step of [...(execucao.steps ?? [])].sort((a, b) => a.sequence - b.sequence)) {
      if (step.evaluation === 'not_applicable') continue;
      if (!step.before || typeof step.before !== 'object') continue;
      for (const [campo, valor] of Object.entries(step.after ?? {})) {
        if (Object.hasOwn(step.before, campo) && isDeepStrictEqual(step.before[campo], valor)) {
          continue;
        }
        const lista = porCampo.get(campo) ?? [];
        lista.push({ sequence: step.sequence, stage: step.stage, ruleId: step.ruleId ?? null,
          ruleRevision: step.ruleRevision ?? null, value: valor });
        porCampo.set(campo, lista);
      }
    }
    for (const [campo, atribuicoes] of porCampo) {
      if (new Set(atribuicoes.map(item => JSON.stringify(item.value))).size <= 1) continue;
      const regras = [...new Set(atribuicoes.map(item => item.ruleId).filter(Boolean))];
      if (ruleIds && !regras.some(ruleId => ruleIds.has(ruleId))) continue;
      encontrados.push({ state: 'confirmed', field: campo,
        executionId: execucao.executionId, transactionId: execucao.transactionId,
        occurredAt: execucao.startedAt,
        ruleIds: regras,
        assignments: atribuicoes });
    }
  }
  return encontrados;
}

/** Revisões do resumo, deduplicadas por execução para não contar duas regras duas vezes. */
function revisoesDoResumo(grupos, porExecucao) {
  if (porExecucao === null) return { reviewedCount: null, manualCorrectionCount: null };
  const camposPorExecucao = new Map();
  for (const grupo of grupos) {
    for (const { step, execucao } of grupo.steps) {
      if (step.evaluation !== 'matched' || !temMudanca(step)) continue;
      const campos = camposPorExecucao.get(execucao.executionId) ?? new Set();
      for (const campo of Object.keys(step.after ?? {})) {
        for (const alias of aliasesDoCampo(campo)) campos.add(alias);
      }
      camposPorExecucao.set(execucao.executionId, campos);
    }
  }
  const revisados = new Set();
  const corrigidos = new Set();
  for (const [execucaoId, campos] of camposPorExecucao) {
    const eventos = porExecucao.get(execucaoId) ?? [];
    if (eventos.length === 0) continue;
    revisados.add(execucaoId);
    if (eventos.some(evento => (evento.camposAlterados ?? []).some(campo => campos.has(campo)))) {
      corrigidos.add(execucaoId);
    }
  }
  return { reviewedCount: revisados.size, manualCorrectionCount: corrigidos.size };
}

/** @param {any[]} grupos @param {any} ctx @param {any[]} rows */
function resumoDe(grupos, ctx, rows) {
  const soma = campo => rows.reduce((total, row) => total + row[campo], 0);
  if (!ctx.traceOk) {
    return { evaluationCount: null, matchCount: null, appliedCount: null, noOpCount: null,
      overrideCount: null, reviewedCount: null, manualCorrectionCount: null,
      distinctTransactionCount: null, volumeByCurrency: [], note: NOTA_VOLUME,
      matchRate: null, applicationRate: null, correctionRate: null,
      rateReasons: { matchRate: 'fonte_indisponivel', applicationRate: 'fonte_indisponivel',
        correctionRate: 'fonte_indisponivel' } };
  }
  const revisao = revisoesDoResumo(grupos, ctx.revisoes);
  const txs = new Map();
  for (const grupo of grupos) {
    for (const execucao of transacoesDistintas(grupo.steps)) {
      const atual = txs.get(execucao.transactionId);
      if (!atual || (!Number.isFinite(atual.amountCents) && Number.isFinite(execucao.amountCents))) {
        txs.set(execucao.transactionId, execucao);
      }
    }
  }
  const matchRate = taxa(soma('matchCount'), soma('evaluationCount'), 'sem_avaliacao');
  const applicationRate = taxa(soma('appliedCount'), soma('matchCount'), 'sem_match');
  const correctionRate = taxa(revisao.manualCorrectionCount, revisao.reviewedCount,
    revisao.reviewedCount === null ? 'revisao_nao_observada' : 'sem_revisao');
  return {
    evaluationCount: soma('evaluationCount'), matchCount: soma('matchCount'),
    appliedCount: soma('appliedCount'), noOpCount: soma('noOpCount'),
    overrideCount: soma('overrideCount'), reviewedCount: revisao.reviewedCount,
    manualCorrectionCount: revisao.manualCorrectionCount,
    distinctTransactionCount: txs.size,
    volumeByCurrency: volumeDeTransacoes([...txs.values()]), note: NOTA_VOLUME,
    matchRate: matchRate.valor, applicationRate: applicationRate.valor,
    correctionRate: correctionRate.valor,
    rateReasons: { matchRate: matchRate.motivo, applicationRate: applicationRate.motivo,
      correctionRate: correctionRate.motivo },
  };
}

/** @param {any} sources @param {{de: string, ate: string}} janela */
async function lerMetricas(sources, { de, ate }) {
  try {
    return await sources.automacaoMetricas({ de: `${de}T00:00:00.000Z`,
      ate: `${ate}T23:59:59.999Z` });
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', inicioTrace: null,
      execucoes: [] };
  }
}

/** @param {any} sources */
async function lerCatalogo(sources) {
  try {
    const [regras, gerenciadas] = await Promise.all([
      sources.rules(), sources.managedRules ? sources.managedRules() : []]);
    return { estado: 'ok', regras: Array.isArray(regras) ? regras : [],
      gerenciadas: (Array.isArray(gerenciadas) ? gerenciadas : [])
        .map(item => item.actualRuleId ?? item) };
  } catch {
    return { estado: 'unavailable', regras: [], gerenciadas: [] };
  }
}

/** Correções humanas podem acontecer depois do fim da janela: a leitura não a corta. */
async function lerRevisoes(sources, de) {
  try {
    return await sources.alteracoesRazao({ entidade: 'lancamento', ator: 'user',
      estados: ['committed'], desde: `${de}T00:00:00.000Z` });
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', eventos: [] };
  }
}

/** @param {any[]} grupos @param {any} args */
function filtrarGrupos(grupos, args) {
  const ruleIds = Array.isArray(args.ruleIds) && args.ruleIds.length > 0
    ? new Set(args.ruleIds) : null;
  const includeInactive = args.includeInactive !== false;
  return grupos.filter(grupo => (includeInactive || grupo.steps.length > 0)
    && (!ruleIds || (grupo.ruleId !== null && ruleIds.has(grupo.ruleId))));
}

/**
 * Executor da ferramenta. `paginate`/`size` entram por parâmetro para os testes
 * do cursor exercitarem página pequena e prazo.
 * @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options]
 */
function createExecutor({ paginate = createPager(), size } = {}) {
  return async function automacaoMetricas(sources, args = {}) {
    const { de, ate } = C.validarPeriodo(args);
    if (!de || !ate) throw C.toolError('invalid_arguments: de e ate são obrigatórios');
    const groupBy = args.groupBy ?? 'rule';
    if (!GRUPOS.includes(groupBy)) throw C.toolError('invalid_arguments: groupBy inválido');
    const limite = size ?? args.limit ?? LIMITE_PADRAO;
    if (!Number.isInteger(limite) || limite < 1 || limite > LIMITE_MAX) {
      throw C.toolError(`invalid_arguments: limit deve ser inteiro de 1 a ${LIMITE_MAX}`);
    }
    const [leitura, catalogo, revisoesLidas] = await Promise.all([
      lerMetricas(sources, { de, ate }), lerCatalogo(sources), lerRevisoes(sources, de)]);
    const execucoes = leitura?.estado === 'ok' ? leitura.execucoes ?? [] : [];
    // Sem catálogo e sem trace não há o que medir: erro explícito é melhor que
    // uma página vazia que passaria por "nenhuma regra usada".
    if (catalogo.estado !== 'ok' && execucoes.length === 0) {
      throw C.toolError('unavailable: catálogo de regras indisponível e sem trace na janela');
    }
    const cobertura = leitura?.estado === 'ok'
      ? coberturaDe(leitura, de) : coberturaIndisponivel(leitura?.motivo);
    const ctx = { traceOk: leitura?.estado === 'ok', cobertura,
      porExecucao: indexarPassos(execucoes),
      revisoes: revisoesPorExecucao(execucoes, revisoesLidas),
      correcoes: coberturaDeCorrecoes(revisoesLidas),
      marcadorNativo: execucoes.some(execucao =>
        (execucao.steps ?? []).some(marcadorNativoAnonimo)) };
    const ruleIds = Array.isArray(args.ruleIds) && args.ruleIds.length > 0
      ? new Set(args.ruleIds) : null;
    let grupos = agrupar(execucoes, groupBy, ruleIds);
    grupos = adicionarCatalogo(grupos, catalogo.regras,
      new Set(catalogo.gerenciadas), groupBy);
    grupos = filtrarGrupos(grupos, args)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const rows = grupos.map(grupo => contarGrupo(grupo, ctx));
    const resumo = resumoDe(grupos, ctx, rows);
    const page = paginate({ rows, order: ORDER, size: limite, cursor: args.cursor,
      scope: { contract: NAME, budgetId: sources.budgetId(),
        filters: { de, ate, groupBy, ruleIds: args.ruleIds ?? [],
          includeInactive: args.includeInactive !== false, limit: limite } } });
    return {
      meta: { de, ate, groupBy, ruleIds: args.ruleIds ?? [],
        includeInactive: args.includeInactive !== false, limit: limite,
        source: 'observed', replay: false,
        coverage: { ...cobertura, corrections: ctx.correcoes.state,
          ...(ctx.correcoes.reason ? { correctionsReason: ctx.correcoes.reason } : {}) },
        rulesCatalog: { state: catalogo.estado,
          count: catalogo.estado === 'ok' ? catalogo.regras.length : null } },
      rows: page.rows,
      summary: resumo,
      potentialConflicts: conflitosDe(execucoes, ruleIds),
      potentialRedundancies: { state: 'not_implemented', rows: [] },
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      ...(page.aviso ? { aviso: page.aviso } : {}),
    };
  };
}

const definicoes = [
  { name: NAME, title: 'Métricas das automações',
    description: 'Métricas de execução REAL das automações no período, por regra (padrão), etapa'
      + ' (rule, stage) ou revisão (rule, stage, revision). Lê só o trace observado'
      + ' (automacao_execucoes/automacao_etapas): não reexecuta regra, importação ou IA e não'
      + ' estima o que não foi observado. Cada linha traz a chave do grupo, ruleId, stage,'
      + ' ruleRevision, evaluationCount, matchCount, appliedCount, noOpCount, overrideCount,'
      + ' reviewedCount, manualCorrectionCount, lastEvaluatedAt, lastMatchedAt, lastAppliedAt,'
      + ' distinctTransactionCount, volumeByCurrency e coverageState (complete, partial,'
      + ' not_observed, never_used ou unavailable). As taxas são frações: matchRate ='
      + ' matchCount/evaluationCount, applicationRate = appliedCount/matchCount e correctionRate ='
      + ' manualCorrectionCount/reviewedCount; denominador zero devolve null com o motivo em'
      + ' rateReasons, nunca 0 nem 100%. appliedCount exige mudança real de campo; noOpCount é o'
      + ' match sem mudança; overrideCount só conta etapa POSTERIOR da mesma execução que altera o'
      + ' MESMO campo. reviewedCount/manualCorrectionCount vêm só de evento humano observado no'
      + ' razão depois da execução; sem evento, a execução não é revisada. volumeByCurrency conta'
      + ' transações distintas por moeda, e o summary conta cada lançamento uma vez (um lançamento'
      + ' pode aparecer em várias regras; os volumes das regras não são somados). Etapa unavailable ou'
      + ' inconclusive não é avaliação: não entra em evaluationCount/matchCount nem nas taxas, e o'
      + ' grupo só com marcador inconclusivo fica unavailable com taxas null. Regra cadastrada sem'
      + ' avaliação fica not_observed quando a janela começa antes do primeiro trace ou há execução'
      + ' partial/failed; never_used só com cobertura completa e sem marcador de regra nativa, pois'
      + ' regra adotada que o motor nativo executou sem expor a regra fica unavailable'
      + ' (regra_nativa_sem_hook). Regra apagada continua listada pela revisão histórica do trace.'
      + ' meta publica a cobertura (início do trace, janela, execuções partial/failed) e, em'
      + ' meta.coverage.corrections, o estado da trilha do razão: partial quando o período começa'
      + ' antes da captura/retenção, com o motivo em correctionsReason e sem contar execuções'
      + ' anteriores ao piso em reviewedCount/manualCorrectionCount.'
      + ' potentialConflicts traz só conflito confirmado (ações incompatíveis no mesmo campo da'
      + ' mesma execução); potentialRedundancies vem vazio com state not_implemented (sem análise'
      + ' estática). includeInactive=false omite regra sem uso na janela; ruleIds filtra; limit vai'
      + ' de 1 a 50. Pagina com nextCursor.',
    inputSchema: { type: 'object', properties: {
      de: { ...C.DATE, description: 'YYYY-MM-DD inicial da janela (inclusive)' },
      ate: { ...C.DATE, description: 'YYYY-MM-DD final da janela (inclusive)' },
      ruleIds: { type: 'array', items: { type: 'string', maxLength: 128 }, maxItems: 200,
        description: 'ids das regras a incluir; padrão: todas as regras e etapas observadas' },
      groupBy: { type: 'string', enum: GRUPOS,
        description: 'agrupamento: rule (padrão), stage ou revision' },
      includeInactive: { type: 'boolean',
        description: 'true inclui regra cadastrada sem uso na janela; padrão true' },
      limit: { type: 'integer', minimum: 1, maximum: LIMITE_MAX,
        description: 'grupos por página (padrão 25)' },
      cursor: SIGNED_CURSOR,
    }, required: ['de', 'ate'], additionalProperties: false },
    outputSchema: C.objectOut({
      meta: { type: 'object', properties: {
        de: { type: 'string' }, ate: { type: 'string' }, groupBy: { type: 'string' },
        ruleIds: { type: 'array', items: { type: 'string' } },
        includeInactive: { type: 'boolean' }, limit: { type: 'integer' },
        source: { type: 'string' }, replay: { type: 'boolean' },
        coverage: { type: 'object' }, rulesCatalog: { type: 'object', properties: {
          state: { type: 'string' }, count: { type: ['integer', 'null'] } } } } },
      rows: { type: 'array', items: { type: 'object', properties: {
        key: { type: 'string' }, groupBy: { type: 'string' },
        ruleId: { type: ['string', 'null'] }, stage: { type: 'string' },
        ruleRevision: { type: ['string', 'null'] },
        evaluationCount: { type: ['integer', 'null'] },
        matchCount: { type: ['integer', 'null'] },
        appliedCount: { type: ['integer', 'null'] },
        noOpCount: { type: ['integer', 'null'] },
        overrideCount: { type: ['integer', 'null'] },
        reviewedCount: { type: ['integer', 'null'] },
        manualCorrectionCount: { type: ['integer', 'null'] },
        lastEvaluatedAt: { type: ['string', 'null'] },
        lastMatchedAt: { type: ['string', 'null'] },
        lastAppliedAt: { type: ['string', 'null'] },
        distinctTransactionCount: { type: ['integer', 'null'] },
        volumeByCurrency: { type: 'array', items: { type: 'object', properties: {
          currency: { type: 'string' }, transactionCount: { type: 'integer' },
          volume: { type: 'number' } }, required: ['currency', 'transactionCount', 'volume'] } },
        coverageState: { type: 'string', enum: ['complete', 'partial', 'not_observed',
          'never_used', 'unavailable'] },
        coverageReason: { type: ['string', 'null'] },
        matchRate: { type: ['number', 'null'] },
        applicationRate: { type: ['number', 'null'] },
        correctionRate: { type: ['number', 'null'] },
        rateReasons: { type: 'object' } } } },
      summary: { type: 'object' },
      potentialConflicts: { type: 'array', items: { type: 'object' } },
      potentialRedundancies: { type: 'object', properties: {
        state: { type: 'string' }, rows: { type: 'array', items: { type: 'object' } } } },
      nextCursor: { type: 'string' },
      aviso: { type: 'object' },
    }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: { de: '2026-06-01', ate: '2026-06-30' } },
  createExecutor,
  GRUPOS, LIMITE_MAX, LIMITE_PADRAO, CAMPOS_RAZAO, taxa,
};
