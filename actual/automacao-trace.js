'use strict';
// @ts-check
// Produtor tolerante do trace das automações (AUT-01).
//
// A instrumentação real acontece no pipeline: a importação registra o que
// existe (o lançamento criado e a etapa de regra nativa, que o motor do Actual
// não expõe) e a categorização por IA registra o que ela de fato aplicou ou
// pulou. Qualquer falha do trace é engolida com UM aviso sanitizado: a
// importação e a categorização seguem exatamente como antes.

const { warn } = require('../lib/utils.js');
const { identidadeDoOrcamento } = require('./orcamento-auditoria.js');
const {
  createAutomacaoTraceStore, minimizarEstado, ETAPAS,
} = require('./automacao-trace-store.js');
const { sanitizarCodigo } = require('./execucoes-coleta-store.js');

const AVISO = '⚠️  Trace das automações indisponível; a automação seguiu normalmente.';
/** Origens que a etapa publica; qualquer outra (sem resposta) é ausência de origem. */
const ORIGENS_OBSERVADAS = new Set(['provider', 'cache']);

/** @param {unknown} mensagem @returns {string} */
function codigoDoMotivo(mensagem) {
  const texto = String(mensagem ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/confian/.test(texto)) return 'confianca_abaixo_do_minimo';
  if (/ambig/.test(texto)) return 'categoria_ambigua';
  if (/match|correspond|categoria|nome/.test(texto)) return 'categoria_sem_correspondencia';
  if (/erro|falh/.test(texto)) return 'erro_ao_gravar';
  const codigo = texto.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return codigo || 'motivo_nao_informado';
}

/**
 * Erro de gravação não é pulo: o SDK marca `erroGravacao` e mantém o prefixo
 * observável para resultados antigos. Só o pulo por confiança/categoria pode
 * fechar a execução como `ok`.
 * @param {any} pulada
 */
function falhaDeGravacao(pulada) {
  return pulada?.erroGravacao === true
    || /^erro ao gravar\b/i.test(String(pulada?.reason ?? ''));
}

/**
 * Aviso único da execução: a primeira falha do trace vira um aviso sanitizado;
 * falhas seguintes são silenciosas (o tick não repete o mesmo alerta).
 * @param {(mensagem: string) => void} avisar
 */
function criarAvisoDeFalha(avisar) {
  let avisou = false;
  return (/** @param {unknown} erro */ erro) => {
    if (avisou) return;
    avisou = true;
    try { avisar(`${AVISO} (${sanitizarCodigo(erro)})`); }
    catch { /* o aviso também não pode derrubar a automação */ }
  };
}

/**
 * Encerra todas as execuções abertas, preservando só as que fecharam.
 * @param {Map<string, any>} abertas
 * @param {(lancamentoId: string, opcoes: {estado?: string, estadoFinal?: any}) => any} encerrar
 * @param {{estado?: string, estadoFinal?: any}} [opcoes]
 */
function encerrarTodasAbertas(abertas, encerrar, { estado, estadoFinal } = {}) {
  const encerradas = [];
  for (const lancamentoId of abertas.keys()) {
    const resultado = encerrar(lancamentoId, { estado, estadoFinal });
    if (resultado) encerradas.push(resultado);
  }
  return encerradas;
}

/**
 * Consulta tolerante do trace: fonte indisponível vira `unavailable`.
 * @param {any} store @param {() => any} orcamentoDe @param {any} [query]
 */
function consultarTraceDoStore(store, orcamentoDe, query = {}) {
  try {
    return store.consultarTrace({ ...query, orcamentos: [orcamentoDe()] });
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_indisponivel', execucoes: [] };
  }
}

/**
 * Contexto de trace de um tick/fase. `abrir` devolve o id da execução; falha
 * sempre vira `null`, nunca exceção para o chamador.
 * @param {{store?: any, db?: import('better-sqlite3').Database,
 *   orcamento?: string|(() => string), gatilho?: string,
 *   agora?: () => string, id?: () => string, avisar?: (mensagem: string) => void,
 *   habilitado?: boolean}} [options]
 */
function criarTraceAutomacao(options = {}) {
  if (options.habilitado === false) return null;
  const avisar = options.avisar ?? warn;
  const store = options.store ?? createAutomacaoTraceStore({
    db: options.db, agora: options.agora, id: options.id,
  });
  const orcamentoDe = () => (typeof options.orcamento === 'function'
    ? options.orcamento() : options.orcamento);
  /** @type {Map<string, {execucaoId: string, versaoPipeline: string, final: any}>} */
  const abertas = new Map();
  const avisarFalha = criarAvisoDeFalha(avisar);

  /**
   * @param {{lancamentoId: string, versaoPipeline?: string, estadoEntrada?: any,
   *   etapasEsperadas?: string[], execucaoColetaId?: string|null,
   *   gatilho?: string}} opcoes
   */
  function abrir({ lancamentoId, versaoPipeline = 'desconhecida', estadoEntrada = null,
    etapasEsperadas = [...ETAPAS], execucaoColetaId = null, gatilho = options.gatilho ?? 'tick' }) {
    try {
      const execucao = store.abrirExecucao({
        orcamento: orcamentoDe(), lancamentoId, gatilho, versaoPipeline,
        estadoEntrada, etapasEsperadas, execucaoColetaId,
      });
      abertas.set(lancamentoId, { execucaoId: execucao.executionId, versaoPipeline, final: null });
      return execucao.executionId;
    } catch (erro) {
      avisarFalha(erro);
      return null;
    }
  }

  /**
   * @param {{lancamentoId: string, versaoPipeline?: string, estadoEntrada?: any,
   *   etapasEsperadas?: string[], execucaoColetaId?: string|null,
   *   gatilho?: string}} opcoes
   */
  function garantir({ lancamentoId, versaoPipeline = 'desconhecida', estadoEntrada = null,
    etapasEsperadas = [...ETAPAS], execucaoColetaId = null, gatilho }) {
    return abertas.get(lancamentoId)?.execucaoId
      ?? abrir({ lancamentoId, versaoPipeline, estadoEntrada, etapasEsperadas, execucaoColetaId, gatilho });
  }

  function registrar(lancamentoId, etapa) {
    const aberta = abertas.get(lancamentoId);
    if (!aberta) return null;
    try {
      return store.registrarEtapa(aberta.execucaoId, etapa);
    } catch (erro) {
      avisarFalha(erro);
      return null;
    }
  }

  function atualizarFinal(lancamentoId, estadoFinal) {
    const aberta = abertas.get(lancamentoId);
    if (!aberta) return false;
    try {
      // Cada etapa publica só o que observou: campo ausente não apaga o valor
      // já registrado pela importação, que grava o estado final completo.
      aberta.final = minimizarEstado({ ...aberta.final, ...minimizarEstado(estadoFinal) });
      store.atualizarEstadoFinal(aberta.execucaoId, aberta.final);
      return true;
    } catch (erro) {
      avisarFalha(erro);
      return false;
    }
  }

  /** @param {string} lancamentoId @param {{estado?: string, estadoFinal?: any}} [opcoes] */
  function encerrar(lancamentoId, { estado, estadoFinal } = {}) {
    const aberta = abertas.get(lancamentoId);
    if (!aberta) return null;
    abertas.delete(lancamentoId);
    try {
      return store.encerrarExecucao(aberta.execucaoId, {
        estado, estadoFinal: estadoFinal ?? aberta.final,
      });
    } catch (erro) {
      avisarFalha(erro);
      return null;
    }
  }

  /** @param {{estado?: string, estadoFinal?: any}} [opcoes] */
  function encerrarTodos(opcoes = {}) {
    return encerrarTodasAbertas(abertas, encerrar, opcoes);
  }

  function consultar(query = {}) {
    return consultarTraceDoStore(store, orcamentoDe, query);
  }

  function registrarChamadaIa(chamada) {
    return registrarChamadaIaNoTrace(store, orcamentoDe(), avisarFalha, chamada);
  }
  return { abrir, garantir, registrar, atualizarFinal, encerrar, encerrarTodos, consultar,
    registrarChamadaIa,
    get execucaoIds() { return [...abertas.values()].map(item => item.execucaoId); } };
}


/** Chamada real da IA: uma linha por chamada/lote, com o uso informado uma vez.
 * Falha da captura segue a regra do trace: aviso único e fluxo intacto. */
/** @param {any} store @param {any} orcamento @param {(erro: unknown) => void} avisarFalha
 *   @param {any} chamada */
function registrarChamadaIaNoTrace(store, orcamento, avisarFalha, chamada) {
  try {
    return store.registrarChamadaIa({ ...chamada, orcamento });
  } catch (erro) {
    avisarFalha(erro);
    return null;
  }
}

/**
 * Instrumenta os lançamentos novos de uma importação. O estado final observado
 * é o que o banco já mostra depois do motor nativo; a etapa de regra fica
 * indisponível porque o Actual não expõe qual regra avaliou o quê.
 * @param {ReturnType<typeof criarTraceAutomacao>|null} trace @param {any[]} transacoes
 * @param {{versaoPipeline?: string, motivoIaPulado?: string|null}} [options]
 */
function registrarAutomacoesDaImportacao(trace, transacoes, { versaoPipeline = 'desconhecida',
  motivoIaPulado = null } = {}) {
  if (!trace || !Array.isArray(transacoes)) return;
  for (const transacao of transacoes) {
    if (!transacao?.id) continue;
    trace.garantir({ lancamentoId: transacao.id, versaoPipeline,
      estadoEntrada: null, etapasEsperadas: [...ETAPAS] });
    const estado = minimizarEstado(transacao);
    trace.registrar(transacao.id, { etapa: 'importacao', estado: 'executed',
      avaliacao: 'not_applicable', depois: estado, proveniencia: 'import' });
    trace.registrar(transacao.id, { etapa: 'regra_gerenciada', estado: 'unavailable',
      avaliacao: 'inconclusive', motivos: ['avaliacao_nativa_nao_expoe_regra'],
      proveniencia: 'actual_native' });
    if (transacao.categoryId !== undefined && transacao.categoryId !== null) {
      trace.registrar(transacao.id, { etapa: 'categorizacao_ia', estado: 'skipped',
        avaliacao: 'not_applicable', motivos: ['lancamento_ja_categorizado'], proveniencia: 'ai' });
    } else if (motivoIaPulado) {
      trace.registrar(transacao.id, { etapa: 'categorizacao_ia', estado: 'skipped',
        avaliacao: 'not_applicable', motivos: [motivoIaPulado], proveniencia: 'ai' });
    }
    if (estado) trace.atualizarFinal(transacao.id, estado);
  }
}

/** @param {any} transacao @returns {any} */
function categoryIdDe(transacao) {
  return transacao && Object.hasOwn(transacao, 'categoryId') ? transacao.categoryId : null;
}

/**
 * Metadados de IA de um lançamento: só identificadores sanitizados. O uso e o
 * custo ficam na chamada, uma vez, e nunca são copiados para a etapa.
 *
 * A origem só é publicada quando foi observada (`provider` ou `cache`). Quando o
 * provedor não respondeu e não havia cache, a origem não existe — mas a etapa
 * continua ligada à chamada da tentativa (o lote em que o lançamento foi
 * enviado), para a falha ou a omissão não desaparecerem do diagnóstico.
 * @param {any} observacao @param {string} lancamentoId
 * @param {{chamadaId: string|null, modelo: string|null, versaoPrompt: string|null}} tentativa
 */
function metadadosIa(observacao, lancamentoId, tentativa) {
  const origem = observacao?.origens?.[lancamentoId] ?? null;
  const declarada = origem?.origem ?? null;
  const observada = ORIGENS_OBSERVADAS.has(declarada) ? declarada : null;
  // O cache aponta a chamada original; só a tentativa desta execução serve de
  // vínculo quando o lançamento ficou sem resposta.
  const daTentativa = observada === 'cache' ? null : tentativa;
  return {
    iaChamadaId: origem?.chamadaId ?? daTentativa?.chamadaId ?? null,
    iaOrigem: observada,
    iaModelo: origem?.modelo ?? daTentativa?.modelo ?? null,
    iaVersaoPrompt: origem?.versaoPrompt ?? daTentativa?.versaoPrompt ?? null,
  };
}

/** A chamada do lote terminou sem resposta para ninguém. @param {any} observacao */
function chamadaFalhou(observacao) {
  return observacao?.chamada?.estado === 'failed';
}

/** Falha ANTES do POST (backoff total, configuração inválida): etapa com motivo,
 * sem vínculo de chamada — não houve chamada ao provedor. @param {any} observacao */
function motivoSemChamada(observacao) {
  const semChamada = observacao?.semChamada;
  return semChamada?.estado === 'failed' && typeof semChamada.motivo === 'string'
    ? semChamada.motivo : null;
}

/**
 * Origem declarada do lançamento nesta tentativa: `none` é envio comprovado sem
 * resposta; `cache` é resposta de outra chamada. Ausente não prova participação.
 * @param {any} observacao @param {string} lancamentoId
 */
function origemDaTentativa(observacao, lancamentoId) {
  const origem = observacao?.origens?.[lancamentoId]?.origem;
  return typeof origem === 'string' ? origem : null;
}

/**
 * Só participou da chamada quem foi enviado nela. O hit de cache não foi enviado
 * e preserva o próprio estado e motivo, mesmo quando o envio novo falha.
 * @param {string|null} origem
 */
function participouDaChamada(origem) {
  return origem === 'provider' || origem === 'none';
}

/**
 * Instrumenta a categorização por IA de um lote. Aplicada e pulada contam com
 * o motivo observado; sem lote (IA desligada, sem LLM), o motivo é o do gate.
 * A chamada real é gravada UMA vez; cada lançamento só se liga a ela. Sem
 * resposta do provedor, a etapa continua observável (motivo, proveniência e
 * vínculo com a chamada da tentativa), nunca como classificação bem-sucedida.
 * A falha do provedor fecha só os lançamentos enviados na chamada que falhou;
 * o hit de cache mantém o próprio estado e motivo.
 * @param {ReturnType<typeof criarTraceAutomacao>|null} trace
 * @param {{transacoes?: any[], versaoPipeline?: string, resultado?: any,
 *   motivoPulado?: string|null, falha?: string|null, observacao?: any}} [options]
 */
function registrarAutomacoesDaIA(trace, { transacoes = [], versaoPipeline = 'desconhecida',
  resultado = null, motivoPulado = null, falha = null, observacao = null } = {}) {
  if (!trace || !Array.isArray(transacoes)) return;
  const chamadaObservada = observacao?.chamada ?? null;
  const chamada = chamadaObservada ? trace.registrarChamadaIa?.(chamadaObservada) : null;
  const tentativa = {
    chamadaId: chamada?.chamadaId ?? chamadaObservada?.chamadaId ?? chamadaObservada?.id ?? null,
    modelo: chamadaObservada?.modelo ?? null,
    versaoPrompt: chamadaObservada?.versaoPrompt ?? null,
  };
  // Falha do provedor (após despacho) OU falha antes do POST: em ambos os casos a
  // etapa de quem participou fica failed com o motivo; só a primeira tem callId.
  const falhaDaChamada = chamadaFalhou(observacao) ? (chamadaObservada?.motivo ?? null)
    : motivoSemChamada(observacao);
  const aplicadas = new Map((resultado?.applied ?? []).map(item => [item.id, item]));
  const puladas = new Map((resultado?.skipped ?? []).map(item => [item.id, item]));
  for (const transacao of transacoes) {
    if (!transacao?.id) continue;
    const entrada = minimizarEstado(transacao);
    const ia = metadadosIa(observacao, transacao.id, tentativa);
    trace.garantir({ lancamentoId: transacao.id, versaoPipeline, estadoEntrada: entrada,
      etapasEsperadas: ['categorizacao_ia'] });
    const aplicada = aplicadas.get(transacao.id);
    const pulada = puladas.get(transacao.id);
    const origem = origemDaTentativa(observacao, transacao.id);
    // A falha do provedor só fecha a etapa de quem foi enviado nesta tentativa;
    // o hit de cache mantém o próprio estado e motivo.
    const falhaDestaTentativa = falhaDaChamada && participouDaChamada(origem)
      ? falhaDaChamada : null;
    if (falha) {
      trace.registrar(transacao.id, { etapa: 'categorizacao_ia', estado: 'failed',
        avaliacao: 'inconclusive', antes: { categoryId: categoryIdDe(transacao) },
        motivos: [falha], proveniencia: 'ai', ...ia });
      trace.atualizarFinal(transacao.id, entrada);
    } else if (aplicada) {
      trace.registrar(transacao.id, { etapa: 'categorizacao_ia', estado: 'executed',
        avaliacao: 'matched', antes: { categoryId: categoryIdDe(transacao) },
        depois: { categoryId: aplicada.categoryId }, proveniencia: 'ai',
        evidenciaRef: `categorizacao_ia:${aplicada.categoryId}`, ...ia });
      trace.atualizarFinal(transacao.id, { ...entrada, categoryId: aplicada.categoryId });
    } else if (falhaDeGravacao(pulada)) {
      trace.registrar(transacao.id, { etapa: 'categorizacao_ia', estado: 'failed',
        avaliacao: 'inconclusive', antes: { categoryId: categoryIdDe(transacao) },
        motivos: ['erro_ao_gravar'], proveniencia: 'ai', ...ia });
      trace.atualizarFinal(transacao.id, entrada);
    } else {
      // Sem resposta, a etapa não é uma classificação bem-sucedida: a chamada que
      // falhou fecha a etapa como `failed` só para quem participou dela (envio
      // novo); a omissão fica `skipped`/`inconclusive` com o motivo observado,
      // nunca como se a IA tivesse decidido. O cache preserva o motivo do gate.
      const motivo = pulada ? codigoDoMotivo(pulada.reason)
        : (falhaDestaTentativa ?? (origem === 'none'
          ? 'sem_resposta_do_provedor' : (motivoPulado ?? 'sem_sugestao')));
      trace.registrar(transacao.id, { etapa: 'categorizacao_ia',
        estado: falhaDestaTentativa ? 'failed' : 'skipped',
        avaliacao: pulada ? 'not_matched' : 'inconclusive',
        antes: { categoryId: categoryIdDe(transacao) },
        motivos: [motivo], proveniencia: 'ai', ...ia });
      trace.atualizarFinal(transacao.id, entrada);
    }
  }
}

/**
 * Chamada real pedida por uma via sem execução da automação — hoje a tela de
 * revisão de categorias. Grava só a chamada, no mesmo orçamento do produtor e
 * com o `chamadaId` do produtor (idempotente), para o cache poder apontar para
 * ela depois. Não abre execução, etapa, aplicação nem revisão: a tela não
 * categoriza nada. Um pedido respondido só pelo cache não chega aqui (sem
 * `chamada`), e falha antes do POST também não é chamada ao provedor.
 * @param {any} observacao @param {{habilitado?: boolean}} [opcoes]
 */
function registrarChamadaDaRevisao(observacao, { habilitado = true } = {}) {
  if (!habilitado) return null;
  const chamada = observacao?.chamada;
  if (!chamada) return null;
  const trace = criarAuditoriaDaAutomacao({ habilitado });
  if (!trace) return null;
  return trace.registrarChamadaIa(chamada);
}

/**
 * Fábrica usada pelo pipeline. Desligada em dry-run; qualquer falha ao montar a
 * trilha devolve `null` com aviso, porque auditar é observação.
 * @param {{habilitado?: boolean, orcamento?: string|(() => string), gatilho?: string,
 *   store?: any, db?: import('better-sqlite3').Database, agora?: () => string,
 *   id?: () => string, avisar?: (mensagem: string) => void}} [options]
 */
function criarAuditoriaDaAutomacao(options = {}) {
  if (options.habilitado === false) return null;
  try {
    const config = require('../config/config.js');
    return criarTraceAutomacao({
      ...options,
      orcamento: options.orcamento ?? (() => identidadeDoOrcamento(config.actualBudget)),
    });
  } catch (erro) {
    try { (options.avisar ?? warn)(`${AVISO} (${sanitizarCodigo(erro)})`); }
    catch { /* idem */ }
    return null;
  }
}

module.exports = {
  criarTraceAutomacao, criarAuditoriaDaAutomacao, registrarAutomacoesDaImportacao,
  registrarAutomacoesDaIA, registrarChamadaDaRevisao, codigoDoMotivo, AVISO,
};
