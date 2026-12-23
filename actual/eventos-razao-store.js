'use strict';
// @ts-check
// Trilha de auditoria do razão: intenção idempotente + confirmação, cobertura
// por fonte e leitura por keyset de `seq` dentro do orçamento.
//
// O banco do Actual+ é separado do SQLite do SDK do Actual Budget. Por isso a
// mutação registra a intenção ANTES de chamar o SDK e confirma DEPOIS que ele
// responde: um processo que morra entre os dois deixa um evento `intent` com
// `confirmado_em` nulo, identificável como lacuna. Campo ausente e campo null
// são diferentes: o JSON guardado preserva a presença (`{ "category": null }`
// não é `{}`).

const crypto = require('node:crypto');
const { getDb } = require('../lib/db.js');

const OPERACOES = new Set(['create', 'update', 'delete', 'import']);
const ATORES = new Set(['system', 'import', 'rule', 'ai', 'user', 'unknown']);
const ESTADOS = new Set(['intent', 'committed', 'failed', 'skipped']);
const FONTE_RAZAO = 'razao';
const LIMITE_PADRAO = 100;
const LIMITE_MAX = 500;

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function textoObrigatorio(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/** @param {unknown} value @returns {string} */
function isoDe(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new TypeError('data de auditoria inválida');
  }
  return new Date(value).toISOString();
}

/** @param {unknown} value @returns {string|null} */
function jsonOuNulo(value) {
  if (value === undefined || value === null) return null;
  return JSON.stringify(value);
}

/** @param {unknown} value */
function listaDeCampos(value) {
  if (!Array.isArray(value) || value.some(campo => typeof campo !== 'string')) {
    throw new TypeError('campos alterados inválidos');
  }
  return value;
}

/** @param {string} texto @returns {any} */
function parseJson(texto) {
  return JSON.parse(texto);
}

/** @param {any} row */
function linhaParaEvento(row) {
  return {
    id: row.id,
    orcamento: row.orcamento,
    entidade: row.entidade,
    entidadeId: row.entidade_id,
    contaId: row.conta_id ?? null,
    operacao: row.operacao,
    camposAlterados: parseJson(row.campos_alterados),
    antes: row.antes_json === null ? null : parseJson(row.antes_json),
    depois: row.depois_json === null ? null : parseJson(row.depois_json),
    antesDesconhecido: row.antes_desconhecido === 1,
    ator: row.ator,
    proveniencia: row.proveniencia,
    execucaoId: row.execucao_id,
    chaveIdempotencia: row.chave_idempotencia,
    estado: row.estado,
    criadoEm: row.criado_em,
    confirmadoEm: row.confirmado_em,
    seq: row.seq,
  };
}

/**
 * Valida a intenção e devolve o registro pronto para inserir (sem `id`/`seq`).
 * Função de topo para o limite de tamanho valer também aqui.
 * @param {any} evento @param {string} criadoEm
 * @returns {any}
 */
function validarEvento(evento, criadoEm) {
  if (!isRecord(evento)) throw new TypeError('evento de auditoria inválido');
  if (!textoObrigatorio(evento.orcamento)) throw new TypeError('orçamento inválido');
  if (!textoObrigatorio(evento.entidade)) throw new TypeError('entidade inválida');
  if (!OPERACOES.has(evento.operacao)) throw new TypeError('operação inválida');
  if (!textoObrigatorio(evento.chaveIdempotencia)) throw new TypeError('chave de idempotência inválida');
  const ator = evento.ator ?? 'system';
  if (!ATORES.has(ator)) throw new TypeError('ator inválido');
  const campos = listaDeCampos(evento.camposAlterados);
  const entidadeId = evento.entidadeId ?? null;
  if (entidadeId !== null && !textoObrigatorio(entidadeId)) throw new TypeError('entidade_id inválido');
  const contaId = evento.contaId ?? null;
  if (contaId !== null && !textoObrigatorio(contaId)) throw new TypeError('conta_id inválido');
  const proveniencia = evento.proveniencia ?? null;
  if (proveniencia !== null && typeof proveniencia !== 'string') throw new TypeError('proveniência inválida');
  const execucaoId = evento.execucaoId ?? null;
  if (execucaoId !== null && typeof execucaoId !== 'string') throw new TypeError('execução inválida');

  return {
    orcamento: evento.orcamento, entidade: evento.entidade, entidadeId, contaId,
    operacao: evento.operacao, campos, antes: evento.antes ?? null, depois: evento.depois ?? null,
    antesDesconhecido: evento.antesDesconhecido === true,
    ator, proveniencia, execucaoId, chaveIdempotencia: evento.chaveIdempotencia,
    estado: 'intent', criadoEm, confirmadoEm: null,
  };
}

/**
 * Marca o início da captura (ou só avança `atualizado_em`) no orçamento.
 * @param {import('better-sqlite3').Database} database @param {string} orcamento
 * @param {string} criadoEm
 */
function marcarCobertura(database, orcamento, criadoEm) {
  database.prepare(`INSERT INTO cobertura_captura(fonte, orcamento, inicio_captura, atualizado_em)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(fonte, orcamento) DO UPDATE SET atualizado_em = excluded.atualizado_em`)
    .run(FONTE_RAZAO, orcamento, criadoEm, criadoEm);
}

/**
 * Insere o registro com o próximo `seq` e devolve o registro com o campo. A
 * marca d'água fica numa linha de controle que o expurgo não apaga: contar as
 * linhas restantes reemitiria números já entregues a quem pagina por `seq`.
 * @param {import('better-sqlite3').Database} database @param {any} registro
 * @returns {any}
 */
function inserirEvento(database, registro) {
  const seq = /** @type {{ultimo_seq: number}} */ (database.prepare(`UPDATE sequencias_auditoria
    SET ultimo_seq = ultimo_seq + 1 WHERE nome = 'eventos_razao'
    RETURNING ultimo_seq`).get()).ultimo_seq;
  database.prepare(`INSERT INTO eventos_razao(
    id, orcamento, entidade, entidade_id, conta_id, operacao, campos_alterados, antes_json,
    depois_json, antes_desconhecido, ator, proveniencia, execucao_id, chave_idempotencia,
    estado, criado_em, confirmado_em, seq)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    registro.id, registro.orcamento, registro.entidade, registro.entidadeId, registro.contaId,
    registro.operacao, JSON.stringify(registro.campos), jsonOuNulo(registro.antes),
    jsonOuNulo(registro.depois), registro.antesDesconhecido ? 1 : 0, registro.ator,
    registro.proveniencia, registro.execucaoId, registro.chaveIdempotencia, registro.estado,
    registro.criadoEm, registro.confirmadoEm, seq);
  return { ...registro, seq };
}

/**
 * Marca a intenção como commitada e, quando o SDK devolveu o id criado,
 * atualiza o vínculo do evento na mesma confirmação.
 * @param {import('better-sqlite3').Database} database
 * @param {string} chaveIdempotencia @param {string} confirmadoEm
 * @param {string|null} entidadeId
 */
function confirmarEvento(database, chaveIdempotencia, confirmadoEm, entidadeId) {
  if (entidadeId === null) {
    return database.prepare(`UPDATE eventos_razao
      SET estado = 'committed', confirmado_em = COALESCE(confirmado_em, ?)
      WHERE chave_idempotencia = ?`).run(confirmadoEm, chaveIdempotencia);
  }
  return database.prepare(`UPDATE eventos_razao
    SET estado = 'committed', confirmado_em = COALESCE(confirmado_em, ?), entidade_id = ?
    WHERE chave_idempotencia = ?`).run(confirmadoEm, entidadeId, chaveIdempotencia);
}

/**
 * Marca a intenção como resolvida sem mutação (no-op da reconciliação). Não é
 * `committed`: nada mudou no razão. Um evento já confirmado não é rebaixado —
 * um retry depois do sucesso continua sendo a mesma alteração.
 * @param {import('better-sqlite3').Database} database @param {string} chaveIdempotencia
 * @param {string} confirmadoEm
 */
function ignorarEvento(database, chaveIdempotencia, confirmadoEm) {
  return database.prepare(`UPDATE eventos_razao
    SET estado = 'skipped', confirmado_em = COALESCE(confirmado_em, ?)
    WHERE chave_idempotencia = ? AND estado NOT IN ('committed', 'skipped')`)
    .run(confirmadoEm, chaveIdempotencia);
}

/**
 * Resolve a intenção como no-op (a importação não alterou o razão).
 * @param {string} chaveIdempotencia @param {string|undefined} quando
 * @param {() => string} agora
 * @param {(fn: (database: import('better-sqlite3').Database) => any) => any} emTransacao
 */
function ignorarIntencao(chaveIdempotencia, quando, agora, emTransacao) {
  if (!textoObrigatorio(chaveIdempotencia)) throw new TypeError('chave de idempotência inválida');
  const confirmadoEm = isoDe(quando ?? agora());
  return emTransacao(database => ignorarEvento(database, chaveIdempotencia, confirmadoEm).changes > 0);
}

/**
 * @param {import('better-sqlite3').Database} database @param {string} chaveIdempotencia
 */
function marcarFalhaEvento(database, chaveIdempotencia) {
  return database.prepare(`UPDATE eventos_razao
    SET estado = 'failed'
    WHERE chave_idempotencia = ? AND estado = 'intent'`).run(chaveIdempotencia);
}

/**
 * @param {import('better-sqlite3').Database} database @param {string} fonte
 * @param {string} orcamento
 * @returns {{fonte: string, orcamento: string, estado: 'ok'|'unavailable',
 *   inicioCaptura: string|null, retencaoInicio: string|null, atualizadoEm?: string|null}}
 */
function coberturaDe(database, fonte, orcamento) {
  if (!textoObrigatorio(fonte) || !textoObrigatorio(orcamento)) {
    throw new TypeError('fonte/orçamento inválidos');
  }
  const row = /** @type {{inicio_captura: string, atualizado_em: string,
    retencao_inicio: string|null}|undefined} */ (database.prepare(
    `SELECT inicio_captura, atualizado_em, retencao_inicio FROM cobertura_captura
    WHERE fonte = ? AND orcamento = ?`).get(fonte, orcamento));
  if (!row) {
    return { fonte, orcamento, estado: 'unavailable', inicioCaptura: null, retencaoInicio: null };
  }
  return {
    fonte, orcamento, estado: 'ok', inicioCaptura: row.inicio_captura,
    retencaoInicio: row.retencao_inicio ?? null, atualizadoEm: row.atualizado_em,
  };
}

/**
 * Piso efetivo da consulta: a retenção só trunca quando avançou além do início
 * da captura. Sem expurgo, `retencao_inicio` é nulo e vale o início capturado.
 * @param {string} inicioCaptura @param {string|null} retencaoInicio
 */
function pisoDaConsulta(inicioCaptura, retencaoInicio) {
  return retencaoInicio && retencaoInicio > inicioCaptura ? retencaoInicio : inicioCaptura;
}

/**
 * Motivo de uma janela que começa antes do piso. `fora_da_retencao` só aparece
 * quando o expurgo de fato avançou além do início da captura.
 * @param {string} inicioCaptura @param {string|null} retencaoInicio @param {string} limite
 */
function motivoDaJanela(inicioCaptura, retencaoInicio, limite) {
  return retencaoInicio && retencaoInicio > inicioCaptura && limite < retencaoInicio
    ? 'fora_da_retencao' : 'janela_anterior_ao_inicio';
}

/**
 * @param {{entidade?: string, lancamentoId?: string, contaId?: string,
 *   operacao?: string, ator?: string, estados?: string[]}} [filtros]
 */
function validarFiltros({ entidade, lancamentoId, contaId, operacao, ator, estados } = {}) {
  for (const [nome, valor] of Object.entries({ entidade, lancamentoId, contaId })) {
    if (valor !== undefined && !textoObrigatorio(valor)) throw new TypeError(`${nome} inválido`);
  }
  if (operacao !== undefined && !OPERACOES.has(operacao)) throw new TypeError('operação inválida');
  if (ator !== undefined && !ATORES.has(ator)) throw new TypeError('ator inválido');
  if (estados !== undefined && (!Array.isArray(estados) || estados.length === 0
      || estados.some(estado => !ESTADOS.has(estado)))) {
    throw new TypeError('estados inválidos');
  }
}

/**
 * Condições comuns da consulta, todas com valor ligado — nada de entrada virando SQL.
 * @param {{entidade?: string, lancamentoId?: string, contaId?: string,
 *   operacao?: string, ator?: string, desdeIso?: string|null, ateIso?: string|null,
 *   estados?: string[]|null}} [filtros]
 * @returns {{where: string[], valores: any[]}}
 */
function filtrosDeEventos({ entidade, lancamentoId, contaId, operacao, ator,
  desdeIso = null, ateIso = null, estados = null } = {}) {
  const where = [];
  const valores = /** @type {any[]} */ ([]);
  const adicionar = (/** @type {string} */ condicao, /** @type {any} */ valor) => {
    where.push(condicao);
    valores.push(valor);
  };
  if (entidade !== undefined) adicionar('entidade = ?', entidade);
  if (lancamentoId !== undefined) adicionar('entidade_id = ?', lancamentoId);
  if (contaId !== undefined) adicionar('conta_id = ?', contaId);
  if (operacao !== undefined) adicionar('operacao = ?', operacao);
  if (ator !== undefined) adicionar('ator = ?', ator);
  if (desdeIso) adicionar('criado_em >= ?', desdeIso);
  if (ateIso) adicionar('criado_em <= ?', ateIso);
  if (estados) {
    where.push(`estado IN (${estados.map(() => '?').join(', ')})`);
    valores.push(...estados);
  }
  return { where, valores };
}

/**
 * Orçamentos da consulta: a chave única ou o conjunto de aliases do MESMO
 * orçamento (nome atual + sync ids antigos). Alias nunca mistura orçamentos.
 * @param {string|undefined} orcamento @param {string[]|undefined} orcamentos
 * @returns {string[]}
 */
function escopoDaConsulta(orcamento, orcamentos) {
  const lista = orcamentos === undefined ? [orcamento] : orcamentos;
  if (!Array.isArray(lista) || lista.length === 0 || lista.some(item => !textoObrigatorio(item))) {
    throw new TypeError('orçamento inválido');
  }
  return [...new Set(lista)];
}

/**
 * Cobertura mais antiga entre as chaves do mesmo orçamento. O produtor antigo
 * gravava o nome antes da resolução e o sync id depois, cada um com seu marco;
 * a trilha só está completa a partir do primeiro deles.
 *
 * A retenção combinada é o MAIOR corte de expurgo entre as chaves que já
 * expurgaram; o expurgo é único para o banco, então o início de captura de um
 * alias posterior não trunca o histórico ainda retido do alias antigo. Sem
 * nenhum expurgo, o piso continua sendo o início capturado do conjunto.
 * @param {import('better-sqlite3').Database} database @param {string[]} orcamentos
 */
function coberturaDaConsulta(database, orcamentos) {
  const marcos = orcamentos.map(item => coberturaDe(database, FONTE_RAZAO, item))
    .filter(marco => marco.estado === 'ok');
  const maisAntigo = marcos.reduce((anterior, marco) =>
    marco.inicioCaptura < anterior.inicioCaptura ? marco : anterior, marcos[0] ?? null);
  if (!maisAntigo) return null;
  const pisos = marcos.map(marco => marco.retencaoInicio).filter(piso => piso !== null);
  const retencaoInicio = pisos.length === 0
    ? null
    : pisos.reduce((maior, piso) => (piso > maior ? piso : maior));
  return { ...maisAntigo, retencaoInicio };
}

/**
 * Keyset por `seq` dentro de um orçamento. Uma janela que comece antes do
 * início capturado é `unavailable`: devolver só o pedaço conhecido passaria a
 * impressão de trilha completa.
 * @param {import('better-sqlite3').Database} database
 * @param {{orcamento: string, depoisSeq?: number, limite?: number,
 *   desde?: string, ate?: string, incluirIgnorados?: boolean, entidade?: string,
 *   lancamentoId?: string, contaId?: string, operacao?: string, ator?: string,
 *   estados?: string[]}} query
 */
function listarEventos(database, { orcamento, depoisSeq = 0, limite = LIMITE_PADRAO, desde, ate,
  incluirIgnorados = false, entidade, lancamentoId, contaId, operacao, ator, estados
} = /** @type {any} */ ({})) {
  if (!textoObrigatorio(orcamento)) throw new TypeError('orçamento inválido');
  if (!Number.isInteger(depoisSeq) || depoisSeq < 0) throw new TypeError('depoisSeq inválido');
  if (!Number.isInteger(limite) || limite < 1 || limite > LIMITE_MAX) throw new TypeError('limite inválido');
  validarFiltros({ entidade, lancamentoId, contaId, operacao, ator, estados });
  const desdeIso = desde === undefined ? null : isoDe(desde);
  const ateIso = ate === undefined ? null : isoDe(ate);

  const marco = coberturaDe(database, FONTE_RAZAO, orcamento);
  if (marco.estado !== 'ok') {
    return { estado: 'unavailable', motivo: 'captura_nao_iniciada', inicioCaptura: null,
      retencaoInicio: null, eventos: [], proximoSeq: depoisSeq, temMais: false };
  }
  const inicio = /** @type {string} */ (marco.inicioCaptura);
  const retencaoInicio = marco.retencaoInicio ?? null;
  const piso = pisoDaConsulta(inicio, retencaoInicio);
  if ((desdeIso && desdeIso < piso) || (ateIso && ateIso < piso)) {
    const limite = desdeIso && desdeIso < piso ? desdeIso : /** @type {string} */ (ateIso);
    return { estado: 'unavailable', motivo: motivoDaJanela(inicio, retencaoInicio, limite),
      inicioCaptura: inicio, retencaoInicio, eventos: [], proximoSeq: depoisSeq, temMais: false };
  }

  const conjunto = estados ?? (incluirIgnorados ? null : ['committed', 'intent', 'failed']);
  const { where, valores } = filtrosDeEventos({ entidade, lancamentoId, contaId, operacao, ator,
    desdeIso, ateIso, estados: conjunto });
  const rows = /** @type {any[]} */ (database.prepare(`SELECT * FROM eventos_razao
    WHERE ${['orcamento = ?', 'seq > ?', ...where].join(' AND ')} ORDER BY seq ASC LIMIT ?`)
    .all(orcamento, depoisSeq, ...valores, limite));
  const eventos = rows.map(linhaParaEvento);
  return {
    estado: 'ok', inicioCaptura: inicio, retencaoInicio, eventos,
    proximoSeq: eventos.at(-1)?.seq ?? depoisSeq,
    temMais: eventos.length === limite,
  };
}

/**
 * Conjunto inteiro das alterações do orçamento na janela, com a cobertura da
 * captura. Janela que termina antes do início é `unavailable`; janela que só
 * começa antes dele é `partial` (o que existe foi capturado a partir do início).
 * A janela inteira é entregue de uma vez porque o cursor assinado recalcula a
 * marca d'água sobre o conjunto, como em `conciliacao_remuneracao`.
 * @param {import('better-sqlite3').Database} database
 * @param {{orcamento?: string, orcamentos?: string[], desde?: string, ate?: string,
 *   entidade?: string, lancamentoId?: string, contaId?: string, operacao?: string,
 *   ator?: string, estados?: string[]}} query
 */
function consultarAlteracoes(database, query) {
  const { orcamento, orcamentos, desde, ate, entidade, lancamentoId, contaId, operacao, ator,
    estados } = query ?? {};
  const chaves = escopoDaConsulta(orcamento, orcamentos);
  validarFiltros({ entidade, lancamentoId, contaId, operacao, ator, estados });
  const desdeIso = desde === undefined ? null : isoDe(desde);
  const ateIso = ate === undefined ? null : isoDe(ate);

  const marco = coberturaDaConsulta(database, chaves);
  if (!marco) {
    return { estado: 'unavailable', motivo: 'captura_nao_iniciada', inicioCaptura: null,
      retencaoInicio: null, parcial: false, eventos: [] };
  }
  const inicio = /** @type {string} */ (marco.inicioCaptura);
  const retencaoInicio = marco.retencaoInicio ?? null;
  const piso = pisoDaConsulta(inicio, retencaoInicio);
  if (ateIso && ateIso < piso) {
    return { estado: 'unavailable', motivo: motivoDaJanela(inicio, retencaoInicio, ateIso),
      inicioCaptura: inicio, retencaoInicio, parcial: false, eventos: [] };
  }
  const parcial = Boolean(desdeIso && desdeIso < piso);
  const foraDaRetencao = Boolean(parcial && desdeIso && retencaoInicio
    && retencaoInicio > inicio && desdeIso < retencaoInicio);
  const { where, valores } = filtrosDeEventos({ entidade, lancamentoId, contaId, operacao, ator,
    desdeIso: parcial ? piso : desdeIso, ateIso,
    estados: estados ?? ['committed', 'intent', 'failed'] });
  const marcadores = chaves.map(() => '?').join(', ');
  const rows = /** @type {any[]} */ (database.prepare(`SELECT * FROM eventos_razao
    WHERE ${[`orcamento IN (${marcadores})`, ...where].join(' AND ')} ORDER BY seq ASC`)
    .all(...chaves, ...valores));
  return {
    estado: 'ok', inicioCaptura: inicio, retencaoInicio, parcial,
    ...(foraDaRetencao ? { motivo: 'fora_da_retencao' } : {}),
    eventos: rows.map(linhaParaEvento),
  };
}

/**
 * @param {{db?: import('better-sqlite3').Database, agora?: () => string,
 *   id?: () => string}} [options]
 */
function createEventosRazaoStore({ db, agora = () => new Date().toISOString(), id = () => crypto.randomUUID() } = {}) {
  /** @returns {import('better-sqlite3').Database} */
  function conexao() {
    return db ?? getDb();
  }

  /** @param {(database: import('better-sqlite3').Database) => any} fn */
  function emTransacao(fn) {
    const database = conexao();
    return database.transaction(fn).immediate(database);
  }
  /**
   * @param {{orcamento: string, entidade: string, entidadeId?: string|null,
   *   contaId?: string|null, operacao: string, camposAlterados: string[],
   *   antes?: unknown, depois?: unknown, antesDesconhecido?: boolean,
   *   ator?: string, proveniencia?: string|null, execucaoId?: string|null,
   *   chaveIdempotencia: string, criadoEm?: string}} evento
   */
  function registrarIntencao(evento) {
    if (!isRecord(evento)) throw new TypeError('evento de auditoria inválido');
    const criadoEm = isoDe(evento.criadoEm ?? agora());
    const registro = validarEvento(evento, criadoEm);

    return emTransacao(database => {
      const existente = database.prepare(
        'SELECT * FROM eventos_razao WHERE chave_idempotencia = ?').get(registro.chaveIdempotencia);
      if (existente) return { ...linhaParaEvento(existente), nova: false };

      marcarCobertura(database, registro.orcamento, registro.criadoEm);
      return { ...inserirEvento(database, { ...registro, id: id() }), nova: true };
    });
  }

  /**
   * Confirma a intenção. `entidadeId` (quando informado) troca o vínculo do
   * evento pelo id que o SDK devolveu ao criar o lançamento; sem ele o
   * `entidade_id` gravado na intenção é preservado.
   * @param {string} chaveIdempotencia @param {string} [quando]
   * @param {string|null} [entidadeId]
   */
  function confirmar(chaveIdempotencia, quando = agora(), entidadeId = null) {
    const confirmadoEm = isoDe(quando);
    if (!textoObrigatorio(chaveIdempotencia)) throw new TypeError('chave de idempotência inválida');
    if (entidadeId !== null && !textoObrigatorio(entidadeId)) throw new TypeError('entidade_id inválido');
    return emTransacao(database => {
      const resultado = confirmarEvento(database, chaveIdempotencia, confirmadoEm, entidadeId);
      return resultado.changes > 0;
    });
  }

  /** @param {string} chaveIdempotencia */
  function marcarFalha(chaveIdempotencia) {
    if (!textoObrigatorio(chaveIdempotencia)) throw new TypeError('chave de idempotência inválida');
    return emTransacao(database => marcarFalhaEvento(database, chaveIdempotencia).changes > 0);
  }

  const ignorar = (chaveIdempotencia, quando) => ignorarIntencao(chaveIdempotencia, quando, agora, emTransacao);

  /**
   * Fecha a intenção de importação com o desfecho real do SDK. `antes` fica null
   * quando `antesDesconhecido` marca a fusão que sobrescreveu o lançamento sem
   * cópia do valor anterior; depois é o lançamento relido do razão.
   * @param {string} chaveIdempotencia
   * @param {{operacao: string, entidadeId?: string|null, camposAlterados: string[],
   *   depois?: unknown, antesDesconhecido?: boolean}} desfecho
   * @param {string} [quando]
   */
  function finalizar(chaveIdempotencia, desfecho, quando = agora()) {
    if (!textoObrigatorio(chaveIdempotencia)) throw new TypeError('chave de idempotência inválida');
    if (!isRecord(desfecho) || !OPERACOES.has(desfecho.operacao)) throw new TypeError('desfecho inválido');
    const entidadeId = desfecho.entidadeId ?? null;
    if (entidadeId !== null && !textoObrigatorio(entidadeId)) throw new TypeError('entidade_id inválido');
    const campos = listaDeCampos(desfecho.camposAlterados);
    const confirmadoEm = isoDe(quando);
    return emTransacao(() => {
      const resultado = conexao().prepare(`UPDATE eventos_razao
        SET operacao = ?, entidade_id = ?, campos_alterados = ?, depois_json = ?,
            antes_desconhecido = ?, estado = 'committed',
            confirmado_em = COALESCE(confirmado_em, ?)
        WHERE chave_idempotencia = ? AND estado <> 'committed'`).run(
        desfecho.operacao, entidadeId, JSON.stringify(campos), jsonOuNulo(desfecho.depois),
        desfecho.antesDesconhecido === true ? 1 : 0, confirmadoEm, chaveIdempotencia);
      return resultado.changes > 0;
    });
  }

  /** @param {string} fonte @param {string} orcamento */
  function cobertura(fonte, orcamento) {
    return coberturaDe(conexao(), fonte, orcamento);
  }

  /** @param {{orcamento: string, depoisSeq?: number, limite?: number,
   *   desde?: string, ate?: string, incluirIgnorados?: boolean}} [query] */
  function listar(query) {
    return listarEventos(conexao(), query);
  }

  return { registrarIntencao, confirmar, marcarFalha, ignorar, finalizar, cobertura, listar,
    consultarAlteracoes: query => consultarAlteracoes(conexao(), query) };
}

const eventosRazaoStore = createEventosRazaoStore();

module.exports = {
  createEventosRazaoStore, eventosRazaoStore,
  FONTE_RAZAO, OPERACOES, ATORES, ESTADOS,
};
