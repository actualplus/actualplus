'use strict';
// @ts-check
// Trace das automações aplicadas a um lançamento (AUT-01): store do banco único.
//
// Uma execução é UMA observação do pipeline para UM lançamento. O produtor abre
// a execução, registra as etapas na ordem em que aconteceram e encerra quando
// termina. A leitura devolve a última execução (ou todas, com histórico) e o que
// faltou observar. Regra nativa que não expõe a avaliação fica
// `unavailable`/`inconclusive`: o resultado final do lançamento nunca é usado
// para atribuir a regra vencedora.

const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { getDb } = require('../lib/db.js');

const GATILHOS = new Set(['tick', 'manual', 'conta', 'extrato', 'reprocessamento']);
const ETAPAS = new Set(['importacao', 'regra_gerenciada', 'categorizacao_ia']);
const ESTADOS_ETAPA = new Set(['executed', 'skipped', 'failed', 'unavailable']);
const AVALIACOES = new Set(['matched', 'not_matched', 'inconclusive', 'not_applicable']);
const ESTADOS_EXECUCAO = new Set(['running', 'ok', 'partial', 'failed']);
const ORIGENS_IA = new Set(['provider', 'cache']);
const ESTADOS_CHAMADA_IA = new Set(['ok', 'partial', 'failed']);
const CAMPOS_ESTADO = new Set(['accountId', 'amount', 'categoryId', 'cleared', 'date',
  'importedPayee', 'notes', 'payeeId', 'transferId']);
const LIMITE_HISTORICO = 200;
/** Identificador observado (modelo, versão do prompt, provedor): nunca o texto do prompt. */
const LIMITE_IDENTIFICADOR = 120;

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function textoObrigatorio(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/** @param {unknown} value @returns {string|null} */
function textoOuNulo(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TypeError('texto do trace inválido');
  return value;
}

/** Identificador sanitizado: sem caractere de controle, no máximo 120 caracteres. */
/** @param {unknown} value @returns {string|null} */
function identificadorOuNulo(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TypeError('identificador da chamada inválido');
  const limpo = value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (limpo === '') return null;
  return limpo.length > LIMITE_IDENTIFICADOR ? limpo.slice(0, LIMITE_IDENTIFICADOR) : limpo;
}

/** @param {unknown} value @returns {string} */
function isoDe(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new TypeError('data do trace inválida');
  }
  return new Date(value).toISOString();
}

/** @param {unknown} value @returns {any} */
function parseJson(value) {
  return value === null ? null : JSON.parse(String(value));
}

/**
 * Mantém só os campos minimizados do lançamento, na ordem canônica. Campo
 * ausente e campo null continuam diferentes (o null é presença explícita).
 * @param {unknown} value
 * @returns {Record<string, any>|null}
 */
function minimizarEstado(value) {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new TypeError('estado do trace inválido');
  const estado = {};
  for (const campo of CAMPOS_ESTADO) {
    if (Object.hasOwn(value, campo)) estado[campo] = value[campo];
  }
  return Object.keys(estado).length ? estado : null;
}

/**
 * Antes/depois publicados só com os campos que mudaram. Valor igual não entra;
 * campo que só existe de um lado entra só daquele lado.
 * @param {unknown} antes @param {unknown} depois
 * @returns {{before: Record<string, any>|null, after: Record<string, any>|null}}
 */
function somenteAlterados(antes, depois) {
  if (antes === undefined) antes = null;
  if (depois === undefined) depois = null;
  for (const [nome, value] of Object.entries({ antes, depois })) {
    if (value !== null && !isRecord(value)) throw new TypeError(`${nome} do trace inválido`);
  }
  const a = /** @type {Record<string, any>|null} */ (antes);
  const d = /** @type {Record<string, any>|null} */ (depois);
  const before = {};
  const after = {};
  const campos = new Set([...Object.keys(a ?? {}), ...Object.keys(d ?? {})]);
  for (const campo of campos) {
    const temAntes = a !== null && Object.hasOwn(a, campo);
    const temDepois = d !== null && Object.hasOwn(d, campo);
    if (temAntes && temDepois && isDeepStrictEqual(a[campo], d[campo])) continue;
    if (temAntes) before[campo] = a[campo];
    if (temDepois) after[campo] = d[campo];
  }
  return {
    before: Object.keys(before).length ? before : null,
    after: Object.keys(after).length ? after : null,
  };
}

/** @param {unknown} value */
function listarEtapasEsperadas(value) {
  const lista = value === undefined ? [...ETAPAS] : value;
  if (!Array.isArray(lista) || lista.length === 0 || lista.some(item => !ETAPAS.has(item))) {
    throw new TypeError('etapas esperadas inválidas');
  }
  if (new Set(lista).size !== lista.length) throw new TypeError('etapa esperada repetida');
  return lista;
}

/**
 * @param {any} row
 * @param {any[]} [steps]
 */
function linhaParaExecucao(row, steps = []) {
  const esperadas = parseJson(row.etapas_esperadas_json);
  const observadas = [...new Set(steps.map(step => step.stage))];
  const marcadas = marcarVencedoras(steps);
  const vencedora = marcadas.find(step => step.winner === true) ?? null;
  return {
    id: row.id,
    executionId: row.id,
    transactionId: row.lancamento_id,
    trigger: row.gatilho,
    startedAt: row.iniciada_em,
    finishedAt: row.terminada_em ?? null,
    pipelineVersion: row.versao_pipeline,
    status: row.estado,
    estado: row.estado,
    inputState: parseJson(row.estado_entrada_json),
    finalState: parseJson(row.estado_final_json),
    expectedSteps: esperadas,
    observedSteps: observadas,
    missingSteps: esperadas.filter(etapa => !observadas.includes(etapa)),
    execucaoColetaId: row.execucao_coleta_id ?? null,
    winnerRuleId: vencedora?.ruleId ?? null,
    steps: marcadas,
  };
}

/** @param {any} row */
function linhaParaEtapa(row) {
  /** @type {any} */
  const step = {
    sequence: row.sequencia,
    stage: row.etapa,
    status: row.estado,
    ruleId: row.regra_id ?? null,
    ruleRevision: row.regra_revisao ?? null,
    evaluation: row.avaliacao,
    before: parseJson(row.antes_json),
    after: parseJson(row.depois_json),
    reasonCodes: parseJson(row.motivos_json),
    latencyMs: row.latencia_ms ?? null,
    evidenceRef: row.evidencia_ref ?? null,
    provenance: row.proveniencia,
    ...(row.ia_chamada_id === null || row.ia_chamada_id === undefined ? {}
      : { iaChamadaId: row.ia_chamada_id }),
    ...(row.ia_origem === null || row.ia_origem === undefined ? {}
      : { iaOrigem: row.ia_origem }),
    ...(row.ia_modelo === null || row.ia_modelo === undefined ? {}
      : { iaModelo: row.ia_modelo }),
    ...(row.ia_versao_prompt === null || row.ia_versao_prompt === undefined ? {}
      : { iaVersaoPrompt: row.ia_versao_prompt }),
  };
  if (step.stage === 'regra_gerenciada') step.winner = false;
  return step;
}

/**
 * A vencedora sai da última transição observada no mesmo campo, nunca do
 * resultado final do lançamento. Sem transição observada, ninguém é vencedor.
 * @param {any[]} steps
 */
function marcarVencedoras(steps) {
  const ultimos = new Map();
  steps.forEach((step, index) => {
    if (step.stage !== 'regra_gerenciada' || step.evaluation !== 'matched') return;
    for (const campo of Object.keys(step.after ?? {})) {
      if (isDeepStrictEqual(step.after[campo], step.before?.[campo])) continue;
      ultimos.set(campo, index);
    }
  });
  const vencedores = new Set(ultimos.values());
  return steps.map((step, index) => (step.stage === 'regra_gerenciada'
    ? { ...step, winner: vencedores.has(index) } : step));
}

/** @param {unknown} value @param {string} campo @returns {number|null} */
function inteiroOuNulo(value, campo) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`${campo} inválido`);
  }
  return value;
}

/**
 * Origem só é publicada quando foi observada. O produtor marca `none` quando o
 * provedor não respondeu e não havia cache: isso não é origem, mas também não
 * pode descartar a etapa inteira — o estado, o motivo e a proveniência valem.
 * @param {unknown} value @returns {string|null}
 */
function normalizarOrigemIa(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TypeError('origem da IA inválida');
  return ORIGENS_IA.has(value) ? value : null;
}

/**
 * Valida a etapa informada e devolve o registro pronto para inserir.
 * @param {any} etapa @param {number} sequencia
 */
function validarEtapa(etapa, sequencia) {
  if (!isRecord(etapa)) throw new TypeError('etapa do trace inválida');
  if (!ETAPAS.has(etapa.etapa)) throw new TypeError('etapa do trace inválida');
  if (!ESTADOS_ETAPA.has(etapa.estado)) throw new TypeError('estado da etapa inválido');
  const avaliacao = etapa.avaliacao ?? (etapa.estado === 'executed' ? 'matched'
    : etapa.estado === 'failed' ? 'inconclusive' : 'not_applicable');
  if (!AVALIACOES.has(avaliacao)) throw new TypeError('avaliação da etapa inválida');
  const motivos = etapa.motivos ?? [];
  if (!Array.isArray(motivos) || motivos.some(item => typeof item !== 'string')) {
    throw new TypeError('motivos da etapa inválidos');
  }
  const origemIa = normalizarOrigemIa(etapa.iaOrigem);
  const { before, after } = somenteAlterados(etapa.antes, etapa.depois);
  return {
    sequencia,
    etapa: etapa.etapa,
    estado: etapa.estado,
    regraId: textoOuNulo(etapa.regraId),
    regraRevisao: textoOuNulo(etapa.regraRevisao),
    avaliacao,
    before,
    after,
    motivos,
    latenciaMs: inteiroOuNulo(etapa.latenciaMs, 'latência'),
    evidenciaRef: textoOuNulo(etapa.evidenciaRef),
    proveniencia: textoObrigatorio(etapa.proveniencia) ? etapa.proveniencia : 'automacao',
    iaChamadaId: identificadorOuNulo(etapa.iaChamadaId),
    iaOrigem: origemIa,
    iaModelo: identificadorOuNulo(etapa.iaModelo),
    iaVersaoPrompt: identificadorOuNulo(etapa.iaVersaoPrompt),
  };
}

/** @param {import('better-sqlite3').Database} db @param {any} registro */
function inserirEtapa(db, registro) {
  db.prepare(`INSERT INTO automacao_etapas(
    execucao_id, sequencia, etapa, estado, regra_id, regra_revisao, avaliacao,
    antes_json, depois_json, motivos_json, latencia_ms, evidencia_ref, proveniencia,
    ia_chamada_id, ia_origem, ia_modelo, ia_versao_prompt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    registro.execucaoId, registro.sequencia, registro.etapa, registro.estado,
    registro.regraId, registro.regraRevisao, registro.avaliacao,
    registro.before === null ? null : JSON.stringify(registro.before),
    registro.after === null ? null : JSON.stringify(registro.after),
    JSON.stringify(registro.motivos), registro.latenciaMs, registro.evidenciaRef,
    registro.proveniencia, registro.iaChamadaId, registro.iaOrigem,
    registro.iaModelo, registro.iaVersaoPrompt);
  return db.prepare('SELECT * FROM automacao_etapas WHERE execucao_id = ? AND sequencia = ?')
    .get(registro.execucaoId, registro.sequencia);
}

/** @param {any[]} steps @param {string[]} esperadas */
function estadoCalculado(steps, esperadas) {
  if (steps.some(step => step.status === 'failed')) return 'failed';
  const observadas = new Set(steps.map(step => step.stage));
  return esperadas.every(etapa => observadas.has(etapa)) ? 'ok' : 'partial';
}

/**
 * Lê o trace de um lançamento direto do banco informado.
 * @param {import('better-sqlite3').Database} database @param {any} [query]
 */
function consultarTraceNoBanco(database, query = {}) {
  const chaves = query.orcamentos ?? (query.orcamento === undefined ? [] : [query.orcamento]);
  if (!Array.isArray(chaves) || chaves.length === 0 || chaves.some(item => !textoObrigatorio(item))) {
    throw new TypeError('orçamento inválido');
  }
  if (!textoObrigatorio(query.lancamentoId)) throw new TypeError('lançamento inválido');
  const limite = query.limite ?? 5;
  if (!Number.isInteger(limite) || limite < 1 || limite > LIMITE_HISTORICO) {
    throw new TypeError('limite inválido');
  }
  const marcadores = chaves.map(() => '?').join(', ');
  const todas = /** @type {any[]} */ (database.prepare(`SELECT * FROM automacao_execucoes
    WHERE orcamento IN (${marcadores}) AND lancamento_id = ?
    ORDER BY iniciada_em DESC, id DESC`).all(...chaves, query.lancamentoId));
  const selecionada = query.execucaoId === undefined ? todas[0]
    : todas.find(row => row.id === query.execucaoId);
  if (!selecionada) return { estado: 'unavailable', motivo: 'sem_historico', execucoes: [] };
  // `historicoCompleto` entrega o conjunto inteiro ao paginador com cursor; o
  // `limite` continua valendo para leituras diretas do store.
  const lista = query.incluirHistorico
    ? (query.historicoCompleto === true ? todas : todas.slice(0, limite))
    : [selecionada];
  const porId = new Map();
  const montarExecucao = row => {
    if (!porId.has(row.id)) {
      porId.set(row.id, linhaParaExecucao(row,
        /** @type {any[]} */ (database.prepare(`SELECT * FROM automacao_etapas
          WHERE execucao_id = ? ORDER BY sequencia`).all(row.id)).map(linhaParaEtapa)));
    }
    return porId.get(row.id);
  };
  return {
    estado: 'ok',
    execucoes: lista.map(montarExecucao),
    // A execução pedida fica separada do histórico paginado: um `executionId`
    // antigo não pode ser trocado pela execução mais nova da primeira página.
    execucaoSelecionada: montarExecucao(selecionada),
  };
}

/**
 * Etapas de várias execuções numa leitura só, agrupadas por execução. O lote
 * evita o teto de parâmetros do SQLite em janelas longas.
 * @param {import('better-sqlite3').Database} database @param {string[]} ids
 */
function etapasPorExecucao(database, ids) {
  const porExecucao = new Map();
  for (let inicio = 0; inicio < ids.length; inicio += 500) {
    const lote = ids.slice(inicio, inicio + 500);
    if (lote.length === 0) continue;
    const marcadores = lote.map(() => '?').join(', ');
    const rows = /** @type {any[]} */ (database.prepare(`SELECT * FROM automacao_etapas
      WHERE execucao_id IN (${marcadores}) ORDER BY execucao_id, sequencia`).all(...lote));
    for (const row of rows) {
      const lista = porExecucao.get(row.execucao_id) ?? [];
      lista.push(linhaParaEtapa(row));
      porExecucao.set(row.execucao_id, lista);
    }
  }
  return porExecucao;
}

/**
 * Execuções observadas na janela, com as etapas, e o primeiro trace do
 * orçamento (mesmo anterior à janela). Nunca reexecuta regra nem lê outra
 * fonte: só o que o produtor do trace gravou.
 * @param {import('better-sqlite3').Database} database
 * @param {{orcamento?: string, orcamentos?: string[], de?: string, ate?: string}} query
 */
function consultarMetricasNoBanco(database, query = {}) {
  const chaves = query.orcamentos ?? (query.orcamento === undefined ? [] : [query.orcamento]);
  if (!Array.isArray(chaves) || chaves.length === 0 || chaves.some(item => !textoObrigatorio(item))) {
    throw new TypeError('orçamento inválido');
  }
  if (!textoObrigatorio(query.de) || !textoObrigatorio(query.ate)) {
    throw new TypeError('janela inválida');
  }
  const de = isoDe(query.de);
  const ate = isoDe(query.ate);
  if (de > ate) throw new TypeError('janela inválida');
  const marcadores = chaves.map(() => '?').join(', ');
  const inicio = /** @type {{inicio: string|null}|undefined} */ (database.prepare(`SELECT
    MIN(iniciada_em) AS inicio FROM automacao_execucoes
    WHERE orcamento IN (${marcadores})`).get(...chaves));
  const rows = /** @type {any[]} */ (database.prepare(`SELECT * FROM automacao_execucoes
    WHERE orcamento IN (${marcadores}) AND iniciada_em >= ? AND iniciada_em <= ?
    ORDER BY iniciada_em ASC, id ASC`).all(...chaves, de, ate));
  const etapas = etapasPorExecucao(database, rows.map(row => row.id));
  return {
    estado: 'ok',
    inicioTrace: inicio?.inicio ?? null,
    execucoes: rows.map(row => linhaParaExecucao(row, etapas.get(row.id) ?? [])),
  };
}

/**
 * Cria o store. `db`/`agora`/`id` entram por parâmetro nos testes; produção usa
 * a conexão do processo e UUID por execução.
 * @param {{db?: import('better-sqlite3').Database, agora?: () => string,
 *   id?: () => string}} [options]
 */
function createAutomacaoTraceStore({ db, agora = () => new Date().toISOString(),
  id = () => crypto.randomUUID() } = {}) {
  const banco = () => db ?? getDb();

  function abrirExecucao(execucao) {
    if (!isRecord(execucao)) throw new TypeError('execução do trace inválida');
    if (!textoObrigatorio(execucao.orcamento)) throw new TypeError('orçamento inválido');
    if (!textoObrigatorio(execucao.lancamentoId)) throw new TypeError('lançamento inválido');
    if (!GATILHOS.has(execucao.gatilho ?? 'tick')) throw new TypeError('gatilho inválido');
    if (!textoObrigatorio(execucao.versaoPipeline)) throw new TypeError('versão do pipeline inválida');
    const iniciadaEm = isoDe(execucao.iniciadaEm ?? agora());
    const etapasEsperadas = listarEtapasEsperadas(execucao.etapasEsperadas);
    const execucaoId = execucao.id ?? id();
    if (!textoObrigatorio(execucaoId)) throw new TypeError('id da execução inválido');
    banco().prepare(`INSERT INTO automacao_execucoes(
      id, orcamento, lancamento_id, gatilho, iniciada_em, terminada_em, versao_pipeline,
      estado, estado_entrada_json, estado_final_json, etapas_esperadas_json,
      execucao_coleta_id, criado_em)
      VALUES (?, ?, ?, ?, ?, NULL, ?, 'running', ?, NULL, ?, ?, ?)`).run(
      execucaoId, execucao.orcamento, execucao.lancamentoId, execucao.gatilho ?? 'tick',
      iniciadaEm, execucao.versaoPipeline,
      JSON.stringify(minimizarEstado(execucao.estadoEntrada)),
      JSON.stringify(etapasEsperadas), textoOuNulo(execucao.execucaoColetaId), iniciadaEm);
    return linhaParaExecucao(banco().prepare('SELECT * FROM automacao_execucoes WHERE id = ?')
      .get(execucaoId));
  }

  function registrarEtapa(execucaoIdOuEtapa, etapaInformada) {
    const entrada = typeof execucaoIdOuEtapa === 'string'
      ? { ...etapaInformada, execucaoId: execucaoIdOuEtapa } : execucaoIdOuEtapa;
    if (!isRecord(entrada) || !textoObrigatorio(entrada.execucaoId)) {
      throw new TypeError('execução da etapa inválida');
    }
    const gravar = banco().transaction(() => {
      const execucao = banco().prepare('SELECT * FROM automacao_execucoes WHERE id = ?')
        .get(entrada.execucaoId);
      if (!execucao) throw new Error('execução do trace não encontrada');
      const proxima = Number(banco().prepare(`SELECT COALESCE(MAX(sequencia), 0) + 1 AS n
        FROM automacao_etapas WHERE execucao_id = ?`).get(entrada.execucaoId).n);
      const sequencia = entrada.sequencia ?? proxima;
      if (!Number.isInteger(sequencia) || sequencia < 1) throw new TypeError('sequência inválida');
      const row = inserirEtapa(banco(), {
        ...validarEtapa(entrada, sequencia), execucaoId: entrada.execucaoId,
      });
      return linhaParaEtapa(row);
    });
    return gravar.immediate();
  }

  function encerrarExecucao(execucaoId, opcoes = {}) {
    if (!textoObrigatorio(execucaoId)) throw new TypeError('execução inválida');
    const execucao = banco().prepare('SELECT * FROM automacao_execucoes WHERE id = ?').get(execucaoId);
    if (!execucao) throw new Error('execução do trace não encontrada');
    const steps = banco().prepare('SELECT * FROM automacao_etapas WHERE execucao_id = ? ORDER BY sequencia')
      .all(execucaoId).map(linhaParaEtapa);
    const esperadas = parseJson(execucao.etapas_esperadas_json);
    const estado = opcoes.estado ?? estadoCalculado(steps, esperadas);
    if (!['ok', 'partial', 'failed'].includes(estado)) throw new TypeError('estado final inválido');
    const final = opcoes.estadoFinal === undefined ? parseJson(execucao.estado_final_json)
      : minimizarEstado(opcoes.estadoFinal);
    const terminadaEm = isoDe(opcoes.terminadaEm ?? agora());
    banco().prepare(`UPDATE automacao_execucoes SET
      terminada_em = COALESCE(terminada_em, ?), estado = ?, estado_final_json = ?
      WHERE id = ?`).run(terminadaEm, estado,
      final === null ? null : JSON.stringify(final), execucaoId);
    const row = banco().prepare('SELECT * FROM automacao_execucoes WHERE id = ?').get(execucaoId);
    return linhaParaExecucao(row, steps);
  }

  function atualizarEstadoFinal(execucaoId, estadoFinal) {
    if (!textoObrigatorio(execucaoId)) throw new TypeError('execução inválida');
    const final = minimizarEstado(estadoFinal);
    const resultado = banco().prepare(`UPDATE automacao_execucoes SET estado_final_json = ?
      WHERE id = ?`).run(final === null ? null : JSON.stringify(final), execucaoId);
    if (resultado.changes === 0) throw new Error('execução do trace não encontrada');
  }

  function consultarTrace(query = {}) {
    return consultarTraceNoBanco(banco(), query);
  }

  function registrarChamadaIa(chamada) {
    return registrarChamadaIaNoStore({ banco, agora, id }, chamada);
  }

  function consultarMetricas(query = {}) {
    return consultarMetricasNoBanco(banco(), query);
  }

  function consultarIa(query = {}) {
    return consultarIaNoBanco(banco(), query);
  }

  return {
    abrirExecucao, registrarEtapa, encerrarExecucao, atualizarEstadoFinal, consultarTrace,
    consultarMetricas, registrarChamadaIa, consultarIa,
  };
}

/**
 * Expurgo fiscal do trace: etapas primeiro (a FK não tem cascata no banco
 * antigo), depois os cabeçalhos vencidos. Devolve só contagens.
 * @param {import('better-sqlite3').Database} database @param {string} corte
 */
function expurgarAutomacaoNoBanco(database, corte) {
  const etapas = database.prepare(`DELETE FROM automacao_etapas WHERE execucao_id IN (
    SELECT id FROM automacao_execucoes WHERE iniciada_em < ?)`).run(corte).changes;
  const chamadas = database.prepare(
    'DELETE FROM automacao_ia_chamadas WHERE iniciada_em < ?').run(corte).changes;
  const execucoes = database.prepare(
    'DELETE FROM automacao_execucoes WHERE iniciada_em < ?').run(corte).changes;
  return { execucoes, etapas, chamadas };
}

/** @param {unknown} value @param {string} campo @returns {number|null} */
function numeroOuNulo(value, campo) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${campo} inválido`);
  }
  return value;
}

/** @param {unknown} value @returns {{valor: number, moeda: string, fonte: string}|null} */
function custoInformado(value) {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new TypeError('custo da chamada inválido');
  const valor = numeroOuNulo(value.valor, 'custo');
  const moeda = identificadorOuNulo(value.moeda);
  const fonte = identificadorOuNulo(value.fonte);
  // Sem valor, moeda e fonte não há custo observado: nada é estimado.
  if (valor === null || moeda === null || fonte === null) return null;
  if (!/^[A-Z]{3}$/.test(moeda)) throw new TypeError('moeda do custo inválida');
  return { valor, moeda, fonte };
}

/** @param {any} chamada @returns {any} */
function validarChamadaIa(chamada) {
  if (!isRecord(chamada)) throw new TypeError('chamada da IA inválida');
  if (!ESTADOS_CHAMADA_IA.has(chamada.estado)) throw new TypeError('estado da chamada inválido');
  const custo = custoInformado(chamada.custo);
  return {
    id: chamada.id,
    orcamento: chamada.orcamento,
    loteId: chamada.loteId,
    iniciadaEm: chamada.iniciadaEm,
    terminadaEm: chamada.terminadaEm ?? null,
    provedor: identificadorOuNulo(chamada.provedor),
    modelo: identificadorOuNulo(chamada.modelo),
    versaoPrompt: identificadorOuNulo(chamada.versaoPrompt),
    estado: chamada.estado,
    motivo: identificadorOuNulo(chamada.motivo),
    latenciaMs: chamada.latenciaMs === undefined || chamada.latenciaMs === null
      ? null : inteiroOuNulo(chamada.latenciaMs, 'latência'),
    tokensEntrada: inteiroOuNulo(chamada.tokensEntrada, 'tokens de entrada'),
    tokensSaida: inteiroOuNulo(chamada.tokensSaida, 'tokens de saída'),
    custo,
  };
}

/** @param {any} row */
function linhaParaChamada(row) {
  return {
    chamadaId: row.id,
    loteId: row.lote_id,
    iniciadaEm: row.iniciada_em,
    terminadaEm: row.terminada_em ?? null,
    provedor: row.provedor ?? null,
    modelo: row.modelo ?? null,
    versaoPrompt: row.versao_prompt ?? null,
    estado: row.estado,
    motivo: row.motivo ?? null,
    latenciaMs: row.latencia_ms ?? null,
    tokensEntrada: row.tokens_entrada ?? null,
    tokensSaida: row.tokens_saida ?? null,
    custo: row.custo_valor === null || row.custo_valor === undefined ? null : {
      valor: row.custo_valor, moeda: row.custo_moeda, fonte: row.custo_fonte },
  };
}

/** @param {import('better-sqlite3').Database} db @param {any} registro */
function inserirChamadaIa(db, registro) {
  // Uma chamada é uma linha: reenviar a mesma observação (reprocessamento ou
  // retry do lote) não duplica chamada, uso nem custo.
  db.prepare(`INSERT INTO automacao_ia_chamadas(
    id, orcamento, lote_id, iniciada_em, terminada_em, provedor, modelo, versao_prompt,
    estado, motivo, latencia_ms, tokens_entrada, tokens_saida,
    custo_valor, custo_moeda, custo_fonte, criado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING`).run(
    registro.id, registro.orcamento, registro.loteId, registro.iniciadaEm,
    registro.terminadaEm, registro.provedor, registro.modelo, registro.versaoPrompt,
    registro.estado, registro.motivo, registro.latenciaMs, registro.tokensEntrada,
    registro.tokensSaida, registro.custo?.valor ?? null, registro.custo?.moeda ?? null,
    registro.custo?.fonte ?? null, registro.iniciadaEm);
  return linhaParaChamada(db.prepare('SELECT * FROM automacao_ia_chamadas WHERE id = ?')
    .get(registro.id));
}

/**
 * Início da próxima categorização por IA de cada lançamento depois da janela.
 * O limite encerra a janela de revisão da última aplicação da consulta sem
 * trazer a execução posterior ao universo consultado: ela não vira etapa,
 * chamada, uso nem custo publicados.
 * @param {import('better-sqlite3').Database} database
 * @param {string[]} chaves @param {string[]} lancamentos @param {string} depoisDe
 */
function proximasCategorizacoesNoBanco(database, chaves, lancamentos, depoisDe) {
  const porLancamento = new Map();
  const marcadores = chaves.map(() => '?').join(', ');
  for (let inicio = 0; inicio < lancamentos.length; inicio += 500) {
    const lote = lancamentos.slice(inicio, inicio + 500);
    if (lote.length === 0) continue;
    const daLista = lote.map(() => '?').join(', ');
    // Índice (orcamento, lancamento_id, iniciada_em): o lote é o lançamento e a
    // janela é a coluna de tempo. A etapa filtra a execução que recategorizou.
    const rows = /** @type {any[]} */ (database.prepare(`SELECT
      e.lancamento_id AS lancamento_id, MIN(e.iniciada_em) AS iniciada_em
      FROM automacao_execucoes e
      WHERE e.orcamento IN (${marcadores}) AND e.lancamento_id IN (${daLista})
        AND e.iniciada_em > ?
        AND EXISTS (SELECT 1 FROM automacao_etapas x
          WHERE x.execucao_id = e.id AND x.etapa = 'categorizacao_ia')
      GROUP BY e.lancamento_id`).all(...chaves, ...lote, depoisDe));
    for (const row of rows) porLancamento.set(row.lancamento_id, row.iniciada_em);
  }
  return [...porLancamento.entries()]
    .map(([lancamentoId, iniciadaEm]) => ({ lancamentoId, iniciadaEm }))
    .sort((a, b) => (a.lancamentoId < b.lancamentoId ? -1 : 1));
}

/**
 * Chamadas referenciadas pelas etapas da janela que existem no histórico, mas
 * fora da janela consultada. Devolve só identificador e início: a linha não
 * entra no uso, no custo nem no detalhe desta consulta, mas o vínculo deixa de
 * ser confundido com chamada nunca gravada ou expurgada.
 * @param {import('better-sqlite3').Database} database @param {string[]} chaves
 * @param {Map<string, any[]>} etapas @param {Set<string>} naJanela
 */
function chamadasReferenciadasForaDaJanela(database, chaves, etapas, naJanela) {
  const ids = new Set();
  for (const lista of etapas.values()) {
    for (const step of lista) if (textoObrigatorio(step.iaChamadaId)) ids.add(step.iaChamadaId);
  }
  for (const id of naJanela) ids.delete(id);
  if (ids.size === 0) return [];
  const marcadoresOrcamento = chaves.map(() => '?').join(', ');
  const encontradas = new Map();
  const referenciadas = [...ids];
  for (let inicio = 0; inicio < referenciadas.length; inicio += 500) {
    const lote = referenciadas.slice(inicio, inicio + 500);
    const marcadores = lote.map(() => '?').join(', ');
    const rows = /** @type {any[]} */ (database.prepare(`SELECT id, iniciada_em
      FROM automacao_ia_chamadas WHERE orcamento IN (${marcadoresOrcamento})
        AND id IN (${marcadores})`).all(...chaves, ...lote));
    for (const row of rows) encontradas.set(row.id, row.iniciada_em);
  }
  return referenciadas.filter(id => encontradas.has(id))
    .map(id => ({ chamadaId: id, iniciadaEm: encontradas.get(id) }));
}

/**
 * Chamadas reais e execuções da janela, para a consulta de diagnóstico da IA.
 * `transactionId` restringe as execuções; as chamadas ligadas a elas continuam
 * disponíveis. O uso continua sendo da chamada, nunca do lançamento.
 * `proximasCategorizacoes` publica só o limite de revisão por lançamento depois
 * de `ate`; não é uma observação e não entra nos totais. `chamadasForaDaJanela`
 * publica só identificador e início das chamadas referenciadas pelas etapas que
 * existem no histórico, mas fora da janela: o vínculo é distinguido de chamada
 * nunca gravada ou expurgada, sem somar uso, custo ou latência aqui.
 * @param {import('better-sqlite3').Database} database
 * @param {{orcamentos?: string[], orcamento?: string, de?: string, ate?: string,
 *   transactionId?: string}} query
 */
function consultarIaNoBanco(database, query = {}) {
  const chaves = query.orcamentos ?? (query.orcamento === undefined ? [] : [query.orcamento]);
  if (!Array.isArray(chaves) || chaves.length === 0 || chaves.some(item => !textoObrigatorio(item))) {
    throw new TypeError('orçamento inválido');
  }
  if (!textoObrigatorio(query.de) || !textoObrigatorio(query.ate)) {
    throw new TypeError('janela inválida');
  }
  const de = isoDe(query.de);
  const ate = isoDe(query.ate);
  if (de > ate) throw new TypeError('janela inválida');
  if (query.transactionId !== undefined && !textoObrigatorio(query.transactionId)) {
    throw new TypeError('lançamento inválido');
  }
  const marcadores = chaves.map(() => '?').join(', ');
  const filtroLancamento = query.transactionId === undefined ? '' : ' AND lancamento_id = ?';
  const parametros = query.transactionId === undefined ? [] : [query.transactionId];
  const inicio = /** @type {{inicio: string|null}|undefined} */ (database.prepare(`SELECT
    MIN(iniciada_em) AS inicio FROM automacao_execucoes
    WHERE orcamento IN (${marcadores})
      AND id IN (SELECT execucao_id FROM automacao_etapas WHERE etapa = 'categorizacao_ia')`)
    .get(...chaves));
  const rows = /** @type {any[]} */ (database.prepare(`SELECT * FROM automacao_execucoes
    WHERE orcamento IN (${marcadores})${filtroLancamento} AND iniciada_em >= ? AND iniciada_em <= ?
    ORDER BY iniciada_em ASC, id ASC`).all(...chaves, ...parametros, de, ate));
  const etapas = etapasPorExecucao(database, rows.map(row => row.id));
  const chamadas = /** @type {any[]} */ (database.prepare(`SELECT * FROM automacao_ia_chamadas
    WHERE orcamento IN (${marcadores}) AND iniciada_em >= ? AND iniciada_em <= ?
    ORDER BY iniciada_em ASC, id ASC`).all(...chaves, de, ate));
  const lancamentos = [...new Set(rows.filter(row => (etapas.get(row.id) ?? [])
    .some(step => step.stage === 'categorizacao_ia')).map(row => row.lancamento_id))];
  return {
    estado: 'ok',
    inicioIa: inicio?.inicio ?? null,
    execucoes: rows.map(row => linhaParaExecucao(row, etapas.get(row.id) ?? [])),
    chamadas: chamadas.map(linhaParaChamada),
    chamadasForaDaJanela: chamadasReferenciadasForaDaJanela(database, chaves, etapas,
      new Set(chamadas.map(row => row.id))),
    proximasCategorizacoes: proximasCategorizacoesNoBanco(database, chaves, lancamentos, ate),
  };
}


/** Identidade observada da chamada: o produtor emite `chamadaId`; usos antigos
 * do store informam `id`. É a mesma chamada, então a linha persistida precisa
 * usar o mesmo identificador que a etapa e o cache guardam.
 * @param {any} chamada @param {() => string} id */
function identidadeDaChamada(chamada, id) {
  if (textoObrigatorio(chamada.id)) return chamada.id;
  if (textoObrigatorio(chamada.chamadaId)) return chamada.chamadaId;
  return id();
}

/** @param {{banco: () => import('better-sqlite3').Database, agora: () => string,
 *   id: () => string}} ctx @param {any} chamada */
function registrarChamadaIaNoStore({ banco, agora, id }, chamada) {
  if (!isRecord(chamada)) throw new TypeError('chamada da IA inválida');
  const orcamento = chamada.orcamento;
  if (!textoObrigatorio(orcamento)) throw new TypeError('orçamento inválido');
  const loteId = textoObrigatorio(chamada.loteId) ? chamada.loteId : null;
  if (!loteId) throw new TypeError('lote da chamada inválido');
  const registro = validarChamadaIa({
    ...chamada,
    id: identidadeDaChamada(chamada, id),
    iniciadaEm: isoDe(chamada.iniciadaEm ?? agora()),
    loteId,
  });
  if (!textoObrigatorio(registro.id)) throw new TypeError('id da chamada inválido');
  return inserirChamadaIa(banco(), registro);
}

const automacaoTraceStore = createAutomacaoTraceStore();
module.exports = {
  createAutomacaoTraceStore, automacaoTraceStore, expurgarAutomacaoNoBanco,
  minimizarEstado, somenteAlterados,
  GATILHOS, ETAPAS, ESTADOS_ETAPA, AVALIACOES, ESTADOS_EXECUCAO,
  ORIGENS_IA, ESTADOS_CHAMADA_IA, CAMPOS_ESTADO,
};
