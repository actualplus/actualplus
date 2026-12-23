'use strict';
// @ts-check
// Trilha de auditoria da coleta Open Finance (AUD-03).
//
// Duas tabelas, sempre escritas na mesma transação:
//   * `execucoes_coleta` — cabeçalho do gatilho, com estado agregado;
//   * `itens_coleta` — desfecho exclusivo de cada item/conta e as contagens.
//
// Regra de ouro herdada da trilha do razão: falha de auditoria NUNCA muda a
// coleta, o watermark nem a importação. O produtor (`execucoes-coleta.js`)
// engole o erro e avisa de forma sanitizada.
//
// Idempotência: a chave de cada item deriva de orçamento + execução + item +
// conta. Repetir a mesma execução/item devolve a linha já gravada — a primeira
// escrita vence, porque a trilha é evidência, não um cache mutável.

const crypto = require('node:crypto');
const { getDb } = require('../lib/db.js');
const { redigirSegredos } = require('../lib/segredos.js');

const GATILHOS = new Set(['tick', 'manual', 'conta', 'extrato']);
const ESTADOS = new Set(['running', 'ok', 'partial', 'failed']);
const DESFECHOS = new Set(['ok', 'empty', 'partial', 'failed', 'skipped']);
const LIMITE_ERRO = 400;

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
    throw new TypeError('data da coleta inválida');
  }
  return new Date(value).toISOString();
}

/** @param {unknown} value @returns {string|null} */
function textoOuNulo(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TypeError('texto da coleta inválido');
  return value;
}

/** @param {unknown} value @param {string} campo @returns {number|null} */
function inteiroOuNulo(value, campo) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`${campo} inválido`);
  }
  return value;
}

/** @param {unknown} value @param {string} campo @returns {number} */
function inteiroObrigatorio(value, campo) {
  return inteiroOuNulo(value, campo) ?? 0;
}

/**
 * Remove de uma mensagem de erro tudo o que pode ser credencial usando o
 * redator comum do projeto (`lib/segredos.js`). Trunca no fim para o log não
 * crescer sem limite.
 * @param {unknown} mensagem @param {number} [limite]
 * @returns {string|null}
 */
function sanitizarErro(mensagem, limite = LIMITE_ERRO) {
  if (mensagem === undefined || mensagem === null) return null;
  return redigirSegredos(mensagem).slice(0, limite);
}

/**
 * Código curto e estável para o erro, sem mensagem nem segredo.
 * @param {unknown} erro @param {string} [padrao] @returns {string}
 */
function sanitizarCodigo(erro, padrao = 'ERRO') {
  const candidato = typeof erro === 'string'
    ? erro
    : isRecord(erro) ? erro.code ?? erro.name : null;
  const limpo = String(candidato ?? padrao)
    .toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return limpo || padrao;
}

/**
 * Chave determinística da ocorrência. O orçamento entra para não misturar
 * bancos; a conta separa dois itens do mesmo provedor na mesma execução.
 * @param {{orcamento: string, execucaoId: string, itemId?: string|null, contaId?: string|null}} args
 * @returns {string}
 */
function chaveDeItem({ orcamento, execucaoId, itemId = null, contaId = null }) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(['coleta', orcamento, execucaoId, itemId ?? null, contaId ?? null]))
    .digest('hex');
}

/** @param {any} row */
function linhaParaExecucao(row) {
  return {
    id: row.id,
    orcamento: row.orcamento,
    gatilho: row.gatilho,
    iniciadaEm: row.iniciada_em,
    terminadaEm: row.terminada_em,
    estado: row.estado,
    itensNaoRegistrados: row.itens_nao_registrados,
    motivoIncompleto: row.motivo_incompleto,
    totais: {
      totalItens: row.total_itens,
      totalOk: row.total_ok,
      totalEmpty: row.total_empty,
      totalPartial: row.total_partial,
      totalFailed: row.total_failed,
      totalSkipped: row.total_skipped,
      recebidos: row.recebidos,
      importados: row.importados,
      fundidos: row.fundidos,
      ignorados: row.ignorados,
    },
  };
}

/** @param {any} row */
function linhaParaItem(row) {
  return {
    id: row.id,
    execucaoId: row.execucao_id,
    orcamento: row.orcamento,
    itemId: row.item_id,
    contaId: row.conta_id,
    janelaDe: row.janela_de,
    janelaAte: row.janela_ate,
    paginas: row.paginas,
    completo: row.completo === null ? null : row.completo === 1,
    recebidos: row.recebidos,
    importados: row.importados,
    fundidos: row.fundidos,
    ignorados: row.ignorados,
    desfecho: row.desfecho,
    erroCodigo: row.erro_codigo,
    erroMensagem: row.erro_mensagem,
    chaveIdempotencia: row.chave_idempotencia,
    criadoEm: row.criado_em,
  };
}

/**
 * Valida o cabeçalho e devolve o registro pronto para inserir.
 * @param {any} execucao @param {string} iniciadaEm @param {string} execucaoId
 */
function validarExecucao(execucao, iniciadaEm, execucaoId) {
  if (!isRecord(execucao)) throw new TypeError('execução de coleta inválida');
  if (!textoObrigatorio(execucao.orcamento)) throw new TypeError('orçamento inválido');
  if (!GATILHOS.has(execucao.gatilho)) throw new TypeError('gatilho inválido');
  return {
    id: execucaoId, orcamento: execucao.orcamento, gatilho: execucao.gatilho,
    iniciadaEm, terminadaEm: null, estado: 'running',
  };
}

/**
 * @param {any} item @param {{execucaoId: string, orcamento: string, criadoEm: string,
 *   chaveIdempotencia: string}} contexto
 */
function validarItem(item, { execucaoId, orcamento, criadoEm, chaveIdempotencia }) {
  if (!isRecord(item)) throw new TypeError('item de coleta inválido');
  if (!DESFECHOS.has(item.desfecho)) throw new TypeError('desfecho inválido');
  const completo = item.completo === undefined || item.completo === null
    ? (item.desfecho === 'ok' || item.desfecho === 'empty' ? true
      : item.desfecho === 'partial' ? false : null)
    : item.completo;
  if (completo !== null && typeof completo !== 'boolean') throw new TypeError('completo inválido');
  const semErro = item.desfecho === 'ok' || item.desfecho === 'empty';
  const erroCodigo = semErro ? null : (item.erroCodigo == null ? null : sanitizarCodigo(item.erroCodigo));
  const erroMensagem = semErro ? null : sanitizarErro(item.erroMensagem);
  return {
    execucaoId, orcamento,
    itemId: textoOuNulo(item.itemId), contaId: textoOuNulo(item.contaId),
    janelaDe: textoOuNulo(item.janelaDe), janelaAte: textoOuNulo(item.janelaAte),
    paginas: inteiroOuNulo(item.paginas, 'paginas'),
    completo,
    recebidos: inteiroObrigatorio(item.recebidos, 'recebidos'),
    importados: inteiroOuNulo(item.importados, 'importados'),
    fundidos: inteiroOuNulo(item.fundidos, 'fundidos'),
    ignorados: inteiroOuNulo(item.ignorados, 'ignorados'),
    desfecho: item.desfecho,
    erroCodigo: erroCodigo ?? (item.desfecho === 'failed' ? 'ERRO' : null),
    erroMensagem,
    chaveIdempotencia, criadoEm,
  };
}

/**
 * @param {import('better-sqlite3').Database} database @param {any} registro
 * @returns {{row: any, nova: boolean}}
 */
function inserirExecucao(database, registro) {
  const resultado = database.prepare(`INSERT INTO execucoes_coleta(
    id, orcamento, gatilho, iniciada_em, terminada_em, estado)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).run(
    registro.id, registro.orcamento, registro.gatilho, registro.iniciadaEm,
    registro.terminadaEm, registro.estado);
  const row = database.prepare('SELECT * FROM execucoes_coleta WHERE id = ?').get(registro.id);
  return { row, nova: resultado.changes > 0 };
}

/**
 * @param {import('better-sqlite3').Database} database @param {any} registro
 * @returns {{row: any, nova: boolean}}
 */
function inserirItem(database, registro) {
  const resultado = database.prepare(`INSERT INTO itens_coleta(
    id, execucao_id, orcamento, item_id, conta_id, janela_de, janela_ate, paginas,
    completo, recebidos, importados, fundidos, ignorados, desfecho, erro_codigo,
    erro_mensagem, chave_idempotencia, criado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chave_idempotencia) DO NOTHING`).run(
    registro.id, registro.execucaoId, registro.orcamento, registro.itemId, registro.contaId,
    registro.janelaDe, registro.janelaAte, registro.paginas,
    registro.completo === null ? null : (registro.completo ? 1 : 0),
    registro.recebidos, registro.importados, registro.fundidos, registro.ignorados,
    registro.desfecho, registro.erroCodigo, registro.erroMensagem,
    registro.chaveIdempotencia, registro.criadoEm);
  const row = database.prepare('SELECT * FROM itens_coleta WHERE chave_idempotencia = ?')
    .get(registro.chaveIdempotencia);
  return { row, nova: resultado.changes > 0 };
}

/** @param {{total_ok:number,total_empty:number,total_partial:number,total_failed:number,total_skipped:number,total_itens:number}} totais */
function estadoAgregado(totais) {
  if (totais.total_itens === 0) return 'ok';
  if (totais.total_failed === totais.total_itens) return 'failed';
  if (totais.total_failed > 0 || totais.total_partial > 0 || totais.total_skipped > 0) return 'partial';
  return 'ok';
}

/**
 * @param {import('better-sqlite3').Database} database @param {string} execucaoId
 * @param {string} terminadaEm @param {string|null} estadoExplicito
 * @param {{naoRegistrados?: number, motivo?: string|null}} [incompleta]
 */
function encerrarNoBanco(database, execucaoId, terminadaEm, estadoExplicito, incompleta = {}) {
  const porDesfecho = /** @type {any[]} */ (database.prepare(`SELECT desfecho, COUNT(*) AS n,
      COALESCE(SUM(recebidos), 0) AS recebidos, COALESCE(SUM(importados), 0) AS importados,
      COALESCE(SUM(fundidos), 0) AS fundidos, COALESCE(SUM(ignorados), 0) AS ignorados
    FROM itens_coleta WHERE execucao_id = ? GROUP BY desfecho`).all(execucaoId));
  const contar = /** @param {string} desfecho */ desfecho =>
    Number(porDesfecho.find(row => row.desfecho === desfecho)?.n ?? 0);
  const somar = /** @param {string} campo */ campo =>
    porDesfecho.reduce((total, row) => total + Number(row[campo] ?? 0), 0);
  const totais = {
    total_itens: porDesfecho.reduce((total, row) => total + Number(row.n), 0),
    total_ok: contar('ok'), total_empty: contar('empty'), total_partial: contar('partial'),
    total_failed: contar('failed'), total_skipped: contar('skipped'),
    recebidos: somar('recebidos'), importados: somar('importados'),
    fundidos: somar('fundidos'), ignorados: somar('ignorados'),
  };
  const estado = estadoExplicito ?? estadoAgregado(totais);
  const naoRegistrados = inteiroObrigatorio(incompleta.naoRegistrados, 'itens não registrados');
  const motivo = incompleta.motivo == null ? null : sanitizarErro(incompleta.motivo);
  // Falha de registro torna a evidência incompleta: nunca fecha como `ok`.
  // `failed`/`partial` pedidos explicitamente permanecem como estão.
  const estadoFinal = naoRegistrados > 0 && estado === 'ok' ? 'partial' : estado;
  if (!ESTADOS.has(estadoFinal) || estadoFinal === 'running') throw new TypeError('estado final inválido');
  const resultado = database.prepare(`UPDATE execucoes_coleta SET
    terminada_em = COALESCE(terminada_em, ?), estado = ?,
    total_itens = ?, total_ok = ?, total_empty = ?, total_partial = ?,
    total_failed = ?, total_skipped = ?, recebidos = ?, importados = ?,
    fundidos = ?, ignorados = ?, itens_nao_registrados = ?, motivo_incompleto = ?
    WHERE id = ?`).run(
    terminadaEm, estadoFinal, totais.total_itens, totais.total_ok, totais.total_empty,
    totais.total_partial, totais.total_failed, totais.total_skipped,
    totais.recebidos, totais.importados, totais.fundidos, totais.ignorados,
    naoRegistrados, motivo, execucaoId);
  if (resultado.changes === 0) throw new Error('execução de coleta não encontrada');
  return database.prepare('SELECT * FROM execucoes_coleta WHERE id = ?').get(execucaoId);
}

/**
 * Transação de registro: resolve o orçamento da execução, gera a chave
 * determinística e insere o item idempotente.
 * @param {import('better-sqlite3').Database} database
 * @param {any} item @param {string} criadoEm @param {() => string} id
 */
function registrarItemNoBanco(database, item, criadoEm, id) {
  const execucao = /** @type {any} */ (database.prepare(
    'SELECT * FROM execucoes_coleta WHERE id = ?').get(item.execucaoId));
  if (!execucao) throw new Error('execução de coleta não encontrada');
  const orcamento = item.orcamento ?? execucao.orcamento;
  if (orcamento !== execucao.orcamento) throw new TypeError('orçamento do item difere da execução');
  const chave = item.chaveIdempotencia ?? chaveDeItem({
    orcamento, execucaoId: item.execucaoId, itemId: item.itemId, contaId: item.contaId,
  });
  if (!textoObrigatorio(chave)) throw new TypeError('chave de idempotência inválida');
  const registro = validarItem(item, {
    execucaoId: item.execucaoId, orcamento, criadoEm, chaveIdempotencia: String(chave),
  });
  const { row, nova } = inserirItem(database, { ...registro, id: id() });
  return { ...linhaParaItem(row), nova };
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

/** Início da captura do conjunto de chaves, ou null quando nunca houve execução.
 * @param {import('better-sqlite3').Database} database @param {string[]} chaves */
function inicioDaCaptura(database, chaves) {
  const marcadores = chaves.map(() => '?').join(', ');
  const row = /** @type {{inicio: string|null}|undefined} */ (database.prepare(
    `SELECT MIN(iniciada_em) AS inicio FROM execucoes_coleta WHERE orcamento IN (${marcadores})`)
    .get(...chaves));
  return row?.inicio ?? null;
}

/** Execução publicada na consulta, sem a chave interna do orçamento. @param {any} row */
function execucaoDaConsulta(row) {
  const { orcamento: _orcamento, ...execucao } = linhaParaExecucao(row);
  return { ...execucao, itens: /** @type {any[]} */ ([]) };
}

/** Item publicado, sem orçamento, execução e chave de idempotência: o cabeçalho já os dá. @param {any} row */
function itemDaConsulta(row) {
  const item = linhaParaItem(row);
  return {
    id: item.id, itemId: item.itemId, contaId: item.contaId, janelaDe: item.janelaDe,
    janelaAte: item.janelaAte, paginas: item.paginas, completo: item.completo,
    recebidos: item.recebidos, importados: item.importados, fundidos: item.fundidos,
    ignorados: item.ignorados, desfecho: item.desfecho, erroCodigo: item.erroCodigo,
    erroMensagem: item.erroMensagem, criadoEm: item.criadoEm,
  };
}

/**
 * Conjunto das execuções e itens da coleta no orçamento e na janela, com a
 * cobertura da captura (início da primeira execução registrada). Janela que
 * termina antes do início é `unavailable`; janela que só começa antes dele é
 * `partial`. A leitura é só SELECT: nenhuma linha é criada ou alterada aqui.
 *
 * Filtros de execução: período (`iniciada_em`), gatilho e `somenteProblemas`
 * (estado `partial` ou `failed`). Filtros de item: conta e desfecho; quando
 * presentes, execuções sem item correspondente ficam de fora. Os totais do
 * cabeçalho são os gravados pelo produtor; o resumo da ferramenta conta itens.
 * @param {import('better-sqlite3').Database} database
 * @param {{orcamento?: string, orcamentos?: string[], desde?: string, ate?: string,
 *   contaId?: string, gatilho?: string, desfecho?: string, somenteProblemas?: boolean}} [query]
 */
function consultarCompletude(database, query = {}) {
  const chaves = escopoDaConsulta(query.orcamento, query.orcamentos);
  const desdeIso = query.desde === undefined ? null : isoDe(query.desde);
  const ateIso = query.ate === undefined ? null : isoDe(query.ate);
  if (query.gatilho !== undefined && !GATILHOS.has(query.gatilho)) throw new TypeError('gatilho inválido');
  if (query.desfecho !== undefined && !DESFECHOS.has(query.desfecho)) {
    throw new TypeError('desfecho inválido');
  }
  const filtrarItens = query.contaId !== undefined || query.desfecho !== undefined;

  const inicio = inicioDaCaptura(database, chaves);
  if (inicio === null) {
    return { estado: 'unavailable', motivo: 'captura_nao_iniciada', inicioCaptura: null,
      parcial: false, execucoes: [] };
  }
  if (ateIso && ateIso < inicio) {
    return { estado: 'unavailable', motivo: 'janela_anterior_ao_inicio', inicioCaptura: inicio,
      parcial: false, execucoes: [] };
  }
  const parcial = Boolean(desdeIso && desdeIso < inicio);
  const de = parcial ? inicio : desdeIso;

  const where = [`e.orcamento IN (${chaves.map(() => '?').join(', ')})`];
  const valores = /** @type {any[]} */ ([...chaves]);
  const adicionar = (/** @type {string} */ condicao, /** @type {any} */ valor) => {
    where.push(condicao);
    valores.push(valor);
  };
  if (de) adicionar('e.iniciada_em >= ?', de);
  if (ateIso) adicionar('e.iniciada_em <= ?', ateIso);
  if (query.gatilho !== undefined) adicionar('e.gatilho = ?', query.gatilho);
  if (query.somenteProblemas === true) where.push("e.estado IN ('partial', 'failed')");

  const execucoes = /** @type {any[]} */ (database.prepare(`SELECT e.* FROM execucoes_coleta e
    WHERE ${where.join(' AND ')} ORDER BY e.iniciada_em ASC, e.id ASC`).all(...valores));

  const whereItens = [...where];
  const valoresItens = [...valores];
  if (query.contaId !== undefined) {
    whereItens.push('i.conta_id = ?');
    valoresItens.push(query.contaId);
  }
  if (query.desfecho !== undefined) {
    whereItens.push('i.desfecho = ?');
    valoresItens.push(query.desfecho);
  }
  const itens = /** @type {any[]} */ (database.prepare(`SELECT i.* FROM itens_coleta i
    JOIN execucoes_coleta e ON e.id = i.execucao_id
    WHERE ${whereItens.join(' AND ')} ORDER BY i.criado_em ASC, i.id ASC`).all(...valoresItens));

  const porExecucao = new Map();
  for (const row of itens) {
    const lista = porExecucao.get(row.execucao_id) ?? [];
    lista.push(itemDaConsulta(row));
    porExecucao.set(row.execucao_id, lista);
  }
  const resultado = execucoes
    .map(row => ({ ...execucaoDaConsulta(row), itens: porExecucao.get(row.id) ?? [] }))
    .filter(execucao => !filtrarItens || execucao.itens.length > 0);

  return { estado: 'ok', inicioCaptura: inicio, parcial, execucoes: resultado };
}

/**
 * @param {{db?: import('better-sqlite3').Database, agora?: () => string,
 *   id?: () => string}} [options]
 */
function createExecucoesColetaStore({ db, agora = () => new Date().toISOString(), id = () => crypto.randomUUID() } = {}) {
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
   * @param {{orcamento: string, gatilho: string, iniciadaEm?: string, id?: string}} execucao
   */
  function abrirExecucao(execucao) {
    if (!isRecord(execucao)) throw new TypeError('execução de coleta inválida');
    const iniciadaEm = isoDe(execucao.iniciadaEm ?? agora());
    const registro = validarExecucao(execucao, iniciadaEm, execucao.id ?? id());
    return emTransacao(database => {
      const { row, nova } = inserirExecucao(database, registro);
      return { ...linhaParaExecucao(row), nova };
    });
  }

  /**
   * @param {{execucaoId: string, orcamento?: string, itemId?: string|null, contaId?: string|null,
   *   janelaDe?: string|null, janelaAte?: string|null, paginas?: number|null,
   *   completo?: boolean|null, recebidos?: number, importados?: number|null,
   *   fundidos?: number|null, ignorados?: number|null, desfecho: string,
   *   erroCodigo?: string|null, erroMensagem?: string|null,
   *   chaveIdempotencia?: string, criadoEm?: string}} item
   */
  function registrarItem(item) {
    if (!isRecord(item) || !textoObrigatorio(item.execucaoId)) {
      throw new TypeError('item de coleta inválido');
    }
    const criadoEm = isoDe(item.criadoEm ?? agora());
    return emTransacao(database => registrarItemNoBanco(database, item, criadoEm, id));
  }

  /**
   * @param {string} execucaoId
   * @param {{terminadaEm?: string, estado?: string, itensNaoRegistrados?: number,
   *   motivoIncompleto?: string|null}} [fechamento]
   */
  function encerrarExecucao(execucaoId, {
    terminadaEm = agora(), estado, itensNaoRegistrados = 0, motivoIncompleto = null,
  } = {}) {
    if (!textoObrigatorio(execucaoId)) throw new TypeError('execução inválida');
    const terminada = isoDe(terminadaEm);
    const explicito = estado ?? null;
    if (explicito !== null && (!ESTADOS.has(explicito) || explicito === 'running')) {
      throw new TypeError('estado final inválido');
    }
    return emTransacao(database => linhaParaExecucao(
      encerrarNoBanco(database, execucaoId, terminada, explicito, {
        naoRegistrados: itensNaoRegistrados, motivo: motivoIncompleto,
      })));
  }

  /** @param {string} execucaoId */
  function lerExecucao(execucaoId) {
    if (!textoObrigatorio(execucaoId)) throw new TypeError('execução inválida');
    const row = conexao().prepare('SELECT * FROM execucoes_coleta WHERE id = ?').get(execucaoId);
    return row ? linhaParaExecucao(row) : null;
  }

  return { abrirExecucao, registrarItem, encerrarExecucao, lerExecucao,
    consultarCompletude: query => consultarCompletude(conexao(), query) };
}

const execucoesColetaStore = createExecucoesColetaStore();

module.exports = {
  createExecucoesColetaStore, execucoesColetaStore, consultarCompletude,
  sanitizarErro, sanitizarCodigo, chaveDeItem, estadoAgregado,
  GATILHOS, ESTADOS, DESFECHOS,
};
