'use strict';
// @ts-check
// Ferramenta MCP `automacao_trace`: leitura somente da trilha de execuções das
// automações aplicadas a um lançamento (`automacao_execucoes`/`automacao_etapas`,
// migração 015). Lê o que foi observado no pipeline real; nunca reexecuta uma
// regra, uma categorização ou a importação.

const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const { GATILHOS, ETAPAS, ESTADOS_ETAPA, AVALIACOES } =
  require('../../../actual/automacao-trace-store.js');
const C = require('../comum.js');

const NAME = 'automacao_trace';
const LIMITE_PADRAO = 5;
const LIMITE_MAX = 50;
const GATILHO_NAMES = [...GATILHOS];
const ETAPA_NAMES = [...ETAPAS];
const ESTADO_ETAPA_NAMES = [...ESTADOS_ETAPA];
const AVALIACAO_NAMES = [...AVALIACOES];
/** `iniciada_em` ordena no tempo; `id` desempata e é único. */
/** @type {import('../cursor.js').Order} */
const ORDER = [['startedAt', 'desc'], ['executionId', 'desc']];

/** Execução publicada sem as etapas (elas saem no array `steps`). */
function publicarExecucao(execucao) {
  return {
    executionId: execucao.executionId,
    transactionId: execucao.transactionId,
    trigger: execucao.trigger,
    startedAt: execucao.startedAt,
    finishedAt: execucao.finishedAt,
    pipelineVersion: execucao.pipelineVersion,
    status: execucao.status,
    inputState: execucao.inputState,
    finalState: execucao.finalState,
    expectedSteps: execucao.expectedSteps,
    observedSteps: execucao.observedSteps,
    missingSteps: execucao.missingSteps,
    execucaoColetaId: execucao.execucaoColetaId,
    winnerRuleId: execucao.winnerRuleId,
  };
}

/** Etapa publicada: antes/depois só com os campos alterados, já filtrados no store. */
function publicarEtapa(step) {
  return {
    sequence: step.sequence,
    stage: step.stage,
    status: step.status,
    ruleId: step.ruleId,
    ruleRevision: step.ruleRevision,
    evaluation: step.evaluation,
    before: step.before,
    after: step.after,
    reasonCodes: step.reasonCodes,
    latencyMs: step.latencyMs,
    evidenceRef: step.evidenceRef,
    provenance: step.provenance,
    ...(step.stage === 'regra_gerenciada' ? { winner: step.winner === true } : {}),
  };
}

/**
 * Status publicado: `unavailable` sem história, `failed`/`partial` para a
 * execução incompleta e `ok` só quando todas as etapas esperadas foram vistas.
 * @param {{estado?: string, motivo?: string}|null|undefined} leitura
 * @param {any} execucao
 */
function statusDe(leitura, execucao) {
  if (!execucao) {
    return { status: 'unavailable', motivo: leitura?.motivo ?? 'sem_historico' };
  }
  if (execucao.status === 'failed') return { status: 'failed', motivo: 'execucao_falhou' };
  if (execucao.status === 'running') return { status: 'partial', motivo: 'execucao_em_andamento' };
  if (execucao.status === 'partial' || execucao.missingSteps.length > 0) {
    return { status: 'partial', motivo: 'etapas_faltantes' };
  }
  return { status: 'ok' };
}

/** Links lógicos para as consultas vizinhas; não executam nada por si. */
function relacionadosDe(transactionId) {
  return {
    alteracoes_lancamentos: { ferramenta: 'alteracoes_lancamentos',
      argumentos: { lancamentoId: transactionId } },
    lancamento_origem: { ferramenta: 'lancamento_origem', argumentos: { id: transactionId } },
  };
}

/** Leitura da fonte; falha de conexão ou tabela ausente vira unavailable. */
async function lerTrace(sources, query) {
  try {
    return await sources.automacaoTrace(query);
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', execucoes: [] };
  }
}

/**
 * Executor da ferramenta. `paginate` e `size` entram por parâmetro para os
 * testes do cursor exercitarem prazo e página pequena.
 * @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options]
 */
function createExecutor({ paginate = createPager(), size } = {}) {
  return async function automacaoTrace(sources, args = {}) {
    const limite = size ?? args.limit ?? LIMITE_PADRAO;
    const incluirHistorico = args.includeHistory === true || args.cursor !== undefined;
    const leitura = await lerTrace(sources, {
      lancamentoId: args.transactionId,
      execucaoId: args.executionId,
      incluirHistorico,
      // O paginador por cursor precisa do conjunto inteiro; pedir só a página
      // truncada esconderia o histórico mais antigo (51ª execução em diante).
      historicoCompleto: incluirHistorico,
      limite: incluirHistorico ? limite : 1,
    });
    const execucoes = leitura.execucoes ?? [];
    const selecionada = leitura.execucaoSelecionada ?? execucoes[0] ?? null;
    const meta = statusDe(leitura, selecionada);
    const base = {
      meta: { ...meta, replay: false, executionId: selecionada?.executionId ?? null,
        executionCount: execucoes.length },
      transactionId: args.transactionId,
      execution: selecionada ? publicarExecucao(selecionada) : null,
      steps: (selecionada?.steps ?? []).map(publicarEtapa),
      ...(selecionada ? { relacionados: relacionadosDe(args.transactionId) } : {}),
    };
    if (!incluirHistorico) return base;
    const page = paginate({
      rows: execucoes.map(publicarExecucao), order: ORDER, size: limite, cursor: args.cursor,
      scope: { contract: NAME, budgetId: sources.budgetId(),
        filters: { transactionId: args.transactionId, executionId: args.executionId ?? null,
          includeHistory: true, limit: limite } },
    });
    const porId = new Map(execucoes.map(execucao => [execucao.executionId, execucao]));
    const history = page.rows.map(row => ({ ...row,
      steps: (porId.get(row.executionId)?.steps ?? []).map(publicarEtapa) }));
    return { ...base, history, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      ...(page.aviso ? { aviso: page.aviso } : {}) };
  };
}

const definicoes = [
  { name: NAME, title: 'Trace das automações',
    description: 'Trace real das automações aplicadas a um lançamento: as etapas observadas no'
      + ' pipeline (importação, regra gerenciada e categorização por IA), com estado antes/depois'
      + ' minimizado, avaliação, motivo da etapa pulada e a regra/revisão do momento da execução.'
      + ' Devolve a última execução observada do lançamento ou a execução pedida em executionId.'
      + ' meta.status é unavailable quando não há histórico; partial quando alguma etapa esperada'
      + ' não foi observada ou a execução ainda está em andamento; failed quando a execução falhou;'
      + ' ok quando está inteira. Etapa cujo motor não expõe avaliação (regra nativa do Actual) vem'
      + ' unavailable/inconclusive e nunca é atribuída pelo resultado final. before/after trazem só'
      + ' os campos alterados; ruleRevision é a revisão lida no momento da execução e não muda'
      + ' depois. includeHistory lista as execuções anteriores do lançamento, paginadas por cursor;'
      + ' limit vale só para o histórico (1 a 50, padrão 5). A leitura não reexecuta o pipeline nem'
      + ' grava nada (sem replay): devolve o que foi observado. relacionados aponta as consultas'
      + ' alteracoes_lancamentos e lancamento_origem do mesmo lançamento, quando há trace.'
      + ' Pagina o histórico com nextCursor.',
    inputSchema: { type: 'object', properties: {
      transactionId: { type: 'string', maxLength: 64,
        description: 'id do lançamento no orçamento' },
      executionId: { type: 'string', maxLength: 128,
        description: 'id da execução; padrão: última execução observada do lançamento' },
      includeHistory: { type: 'boolean',
        description: 'true devolve também as execuções anteriores do lançamento' },
      limit: { type: 'integer', minimum: 1, maximum: LIMITE_MAX,
        description: 'tamanho da página do histórico; padrão 5' },
      cursor: SIGNED_CURSOR,
    }, required: ['transactionId'], additionalProperties: false },
    outputSchema: C.objectOut({
      meta: { type: 'object', properties: {
        status: { type: 'string', enum: ['ok', 'partial', 'failed', 'unavailable'] },
        motivo: { type: 'string' },
        replay: { type: 'boolean' },
        executionId: { type: ['string', 'null'] },
        executionCount: { type: 'integer' } } },
      transactionId: { type: 'string' },
      execution: { type: ['object', 'null'] },
      steps: { type: 'array', items: { type: 'object' } },
      history: { type: 'array', items: { type: 'object' } },
      relacionados: { type: 'object' },
      nextCursor: { type: 'string' },
      aviso: { type: 'object' },
    }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: { transactionId: 't1' } },
  createExecutor,
  ETAPA_NAMES, ESTADO_ETAPA_NAMES, AVALIACAO_NAMES, GATILHO_NAMES,
};
