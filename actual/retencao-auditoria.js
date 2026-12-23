'use strict';
// @ts-check
// Política única de retenção da trilha de auditoria (AUD-04).
//
// Duas regras, ambas puras e testáveis com relógio injetado:
//   * fatos fiscais (alterações do razão, execuções e itens da coleta, mês fechado, revisões do
//     orçamento) ficam retidos até 31/12 do ano Y+6, quando o fato ocorreu no ano Y. O expurgo
//     começa em 1/1/Y+7 — declaração em Y+1, contagem a partir de 1/1/Y+2,
//     mais cinco anos;
//   * texto diagnóstico (mensagem de erro sanitizada e motivo de incompletude)
//     expira em 90 dias; depois o campo vira null, mantendo código, contagens
//     e desfecho.
//
// O expurgo é uma rotina interna: nunca é acionado por ferramenta MCP nem por
// HTTP público. Ele só roda depois que o backup do dia existe, é idempotente e
// executa tudo numa transação — uma falha no meio não deixa a trilha pela
// metade. O chamador recebe apenas contagens; conteúdo nunca entra no log.

const fs = require('node:fs');
const path = require('node:path');
const { getDb } = require('../lib/db.js');
const { isoDate } = require('../lib/dates.js');
const { expurgarAutomacaoNoBanco } = require('./automacao-trace-store.js');

const DIAS_DIAGNOSTICO = 90;
const ANOS_RETENCAO_FISCAL = 6;
const MS_DIA = 24 * 60 * 60 * 1000;

/** @param {string|Date} valor @returns {Date} */
function dataDe(valor) {
  const data = valor instanceof Date ? valor : new Date(valor);
  if (!Number.isFinite(data.getTime())) throw new TypeError('data de retenção inválida');
  return data;
}

/** @param {number} ano @returns {string} */
function inicioDoAno(ano) {
  return `${String(ano).padStart(4, '0')}-01-01T00:00:00.000Z`;
}

/**
 * Primeiro instante em que o fato deixa de ser retido (exclusivo). Um fato de
 * qualquer dia do ano Y é retido até 31/12/Y+6 e expira em 1/1/Y+7.
 * @param {string|Date} fatoEm
 * @returns {string}
 */
function prazoFiscal(fatoEm) {
  return inicioDoAno(dataDe(fatoEm).getUTCFullYear() + ANOS_RETENCAO_FISCAL + 1);
}

/**
 * Primeiro instante ainda retido do ano corrente. Fatos anteriores ao corte
 * cumpriram o prazo fiscal e podem ser expurgados.
 * @param {string|Date} [agora]
 * @returns {string}
 */
function corteFiscal(agora = new Date()) {
  return inicioDoAno(dataDe(agora).getUTCFullYear() - ANOS_RETENCAO_FISCAL);
}

/**
 * Instante de corte do texto diagnóstico: tudo anterior completa 90 dias.
 * @param {string|Date} [agora]
 * @returns {string}
 */
function corteDiagnostico(agora = new Date()) {
  return new Date(dataDe(agora).getTime() - DIAS_DIAGNOSTICO * MS_DIA).toISOString();
}

/** @param {string|Date} quando @param {string|Date} [agora] */
function expirouFiscal(quando, agora = new Date()) {
  return dataDe(agora).toISOString() >= prazoFiscal(quando);
}

/** @param {string|Date} quando @param {string|Date} [agora] */
function expirouDiagnostico(quando, agora = new Date()) {
  return dataDe(quando).toISOString() < corteDiagnostico(agora);
}

/**
 * Maior data ISO entre as informadas, ignorando nulos. Usado para o marco de
 * retenção nunca retroceder.
 * @param {...(string|null|undefined)} valores
 * @returns {string}
 */
function maiorIso(...valores) {
  const datas = valores.filter((valor) => typeof valor === 'string' && valor !== '');
  if (datas.length === 0) throw new TypeError('data de retenção ausente');
  return datas.reduce((maior, valor) => (valor > maior ? valor : maior));
}

/**
 * Caminho do snapshot do dia que autoriza o expurgo.
 * @param {string} cacheDir @param {Date} agora
 */
function arquivoDeBackup(cacheDir, agora) {
  return path.join(cacheDir, 'backups', isoDate(agora), 'actualplus.sqlite');
}

/** @param {import('better-sqlite3').Database} database */
function orcamentosDaColeta(database) {
  const execucoes = /** @type {{orcamento: string}[]} */ (database.prepare(
    'SELECT DISTINCT orcamento FROM execucoes_coleta').all());
  const coberturas = /** @type {{orcamento: string}[]} */ (database.prepare(
    "SELECT orcamento FROM cobertura_captura WHERE fonte = 'coleta'").all());
  return [...new Set([...execucoes, ...coberturas].map((row) => row.orcamento))];
}

/**
 * Zera o texto diagnóstico expirado, preservando código, contagens e desfecho.
 * A conferência final garante que nenhum texto expirado sobreviva ao expurgo.
 * @param {import('better-sqlite3').Database} database @param {string} corte
 * @param {Date} agora
 */
function expurgarDiagnosticos(database, corte, agora) {
  const itens = database.prepare(`UPDATE itens_coleta SET erro_mensagem = NULL
    WHERE erro_mensagem IS NOT NULL AND criado_em < ?`).run(corte).changes;
  const execucoes = database.prepare(`UPDATE execucoes_coleta SET motivo_incompleto = NULL
    WHERE motivo_incompleto IS NOT NULL AND iniciada_em < ?`).run(corte).changes;
  const restanteItem = /** @type {{inicio: string|null}} */ (database.prepare(
    'SELECT MIN(criado_em) AS inicio FROM itens_coleta WHERE erro_mensagem IS NOT NULL').get()).inicio;
  const restanteExecucao = /** @type {{inicio: string|null}} */ (database.prepare(
    'SELECT MIN(iniciada_em) AS inicio FROM execucoes_coleta WHERE motivo_incompleto IS NOT NULL').get()).inicio;
  if ((restanteItem && expirouDiagnostico(restanteItem, agora))
      || (restanteExecucao && expirouDiagnostico(restanteExecucao, agora))) {
    throw new Error('diagnóstico expirado permaneceu após o expurgo');
  }
  return { itens, execucoes };
}

/**
 * O fato é o mês fechado (`data_corte`): cabeçalho, linhas e configuração saem juntos.
 * @param {import('better-sqlite3').Database} database @param {string} corte
 * @returns {number} fotografias removidas
 */
function expurgarFechamentos(database, corte) {
  const dia = corte.slice(0, 10);
  for (const tabela of ['fechamentos_mes_linhas', 'fechamentos_mes_categorias']) {
    database.prepare(`DELETE FROM ${tabela} WHERE (orcamento, mes) IN
      (SELECT orcamento, mes FROM fechamentos_mes WHERE data_corte < ?)`).run(dia);
  }
  return database.prepare('DELETE FROM fechamentos_mes WHERE data_corte < ?').run(dia).changes;
}

/**
 * O fato é o mês do orçamento, não o instante observado: a série de um mês sai inteira. A marca
 * da primeira captura fica.
 * @param {import('better-sqlite3').Database} database @param {string} corte
 * @returns {number} revisões removidas
 */
function expurgarRevisoesDoOrcamento(database, corte) {
  return database.prepare('DELETE FROM orcamento_revisoes WHERE mes < ?')
    .run(corte.slice(0, 7)).changes;
}

/**
 * Remove a trilha cujo prazo fiscal venceu. Itens saem antes do cabeçalho da
 * execução (a FK não tem cascata), mas só quando o próprio item venceu: uma
 * execução iniciada em 31/12 pode ter item de 01/01 do ano seguinte, e o item
 * ainda retido mantém a execução. A conferência final garante que nenhuma
 * linha vencida sobreviva, aceitando a execução sustentada por item retido.
 * @param {import('better-sqlite3').Database} database @param {string} corte
 * @param {Date} agora
 */
function expurgarFiscal(database, corte, agora) {
  const itens = database.prepare(
    'DELETE FROM itens_coleta WHERE criado_em < ?').run(corte).changes;
  const execucoes = database.prepare(`DELETE FROM execucoes_coleta WHERE iniciada_em < ?
    AND NOT EXISTS (SELECT 1 FROM itens_coleta i WHERE i.execucao_id = execucoes_coleta.id)`)
    .run(corte).changes;
  const eventos = database.prepare(
    'DELETE FROM eventos_razao WHERE criado_em < ?').run(corte).changes;
  const automacao = expurgarAutomacaoNoBanco(database, corte);
  const fechamentos = expurgarFechamentos(database, corte);
  const revisoesOrcamento = expurgarRevisoesDoOrcamento(database, corte);
  const restantes = [
    ['eventos_razao', 'SELECT MIN(criado_em) AS inicio FROM eventos_razao'],
    ['itens_coleta', 'SELECT MIN(criado_em) AS inicio FROM itens_coleta'],
    ['automacao_execucoes', 'SELECT MIN(iniciada_em) AS inicio FROM automacao_execucoes'],
    ['automacao_ia_chamadas', 'SELECT MIN(iniciada_em) AS inicio FROM automacao_ia_chamadas'],
  ].map(([tabela, sql]) => [tabela,
    /** @type {{inicio: string|null}} */ (database.prepare(sql).get()).inicio]);
  for (const [tabela, inicio] of restantes) {
    if (typeof inicio === 'string' && expirouFiscal(inicio, agora)) {
      throw new Error(`prazo fiscal expirado permaneceu em ${tabela} após o expurgo`);
    }
  }
  const execucoesVencidas = /** @type {{n: number}} */ (database.prepare(`SELECT COUNT(*) AS n
    FROM execucoes_coleta e WHERE e.iniciada_em < ?
      AND NOT EXISTS (SELECT 1 FROM itens_coleta i WHERE i.execucao_id = e.id)`).get(corte)).n;
  if (execucoesVencidas > 0) {
    throw new Error('prazo fiscal expirado permaneceu em execucoes_coleta após o expurgo');
  }
  return { eventos, execucoes, itens,
    automacaoExecucoes: automacao.execucoes, automacaoEtapas: automacao.etapas, fechamentos,
    revisoesOrcamento };
}

/**
 * Atualiza o marco da fonte razão para o corte real do expurgo, único para o
 * banco. O primeiro evento ainda retido não serve de piso: um alias que passou
 * a capturar depois teria um marco posterior e truncaria o histórico retido do
 * alias antigo. O corte nunca retrocede.
 * @param {import('better-sqlite3').Database} database @param {string} corte
 */
function atualizarRetencaoRazao(database, corte) {
  const coberturas = /** @type {{orcamento: string, retencao_inicio: string|null}[]} */ (
    database.prepare(
      "SELECT orcamento, retencao_inicio FROM cobertura_captura WHERE fonte = 'razao'").all());
  for (const cobertura of coberturas) {
    const retencao = maiorIso(corte, cobertura.retencao_inicio);
    database.prepare(`UPDATE cobertura_captura SET retencao_inicio = ?
      WHERE fonte = 'razao' AND orcamento = ?`).run(retencao, cobertura.orcamento);
  }
}

/**
 * Atualiza (ou cria) o marco da fonte coleta. Os orçamentos são lidos antes do
 * expurgo para que um orçamento sem execuções restantes continue com o marco.
 * @param {import('better-sqlite3').Database} database @param {string[]} orcamentos
 * @param {string} corte @param {string} atualizadoEm
 */
function atualizarRetencaoColeta(database, orcamentos, corte, atualizadoEm) {
  for (const orcamento of orcamentos) {
    const row = /** @type {{inicio: string|null}} */ (database.prepare(
      'SELECT MIN(iniciada_em) AS inicio FROM execucoes_coleta WHERE orcamento = ?').get(orcamento));
    const anterior = /** @type {{inicio_captura: string, retencao_inicio: string|null}|undefined} */ (
      database.prepare(`SELECT inicio_captura, retencao_inicio FROM cobertura_captura
        WHERE fonte = 'coleta' AND orcamento = ?`).get(orcamento));
    const inicio = row.inicio ?? corte;
    const inicioCaptura = anterior?.inicio_captura ?? inicio;
    const retencao = maiorIso(inicioCaptura, inicio, anterior?.retencao_inicio);
    database.prepare(`INSERT INTO cobertura_captura(
      fonte, orcamento, inicio_captura, atualizado_em, retencao_inicio)
      VALUES ('coleta', ?, ?, ?, ?)
      ON CONFLICT(fonte, orcamento) DO UPDATE SET
        atualizado_em = excluded.atualizado_em,
        retencao_inicio = excluded.retencao_inicio`)
      .run(orcamento, inicioCaptura, atualizadoEm, retencao);
  }
}

/**
 * Expurgo dentro da transação, sem checar backup. Devolve só contagens.
 * @param {import('better-sqlite3').Database} database @param {Date} agora
 */
function expurgarNoBanco(database, agora) {
  const corteF = corteFiscal(agora);
  const corteD = corteDiagnostico(agora);
  const orcamentosColeta = orcamentosDaColeta(database);
  const diagnostico = expurgarDiagnosticos(database, corteD, agora);
  const expurgados = expurgarFiscal(database, corteF, agora);
  if (expurgados.eventos > 0) atualizarRetencaoRazao(database, corteF);
  if (expurgados.execucoes > 0 || expurgados.itens > 0) {
    atualizarRetencaoColeta(database, orcamentosColeta, corteF, agora.toISOString());
  }
  return { diagnostico, expurgados };
}

/**
 * Rotina interna de expurgo. Só executa quando o snapshot do dia já está no
 * disco; falha ou ausência de backup devolve `executado: false` sem tocar no
 * banco. Idempotente: repetir no mesmo dia não remove nem anula nada de novo.
 * @param {{db?: import('better-sqlite3').Database, cacheDir: string,
 *   agora?: Date|string, dia?: string}} options
 * @returns {{executado: boolean, motivo?: string, dia: string,
 *   diagnostico?: {itens: number, execucoes: number},
 *   expurgados?: {eventos: number, execucoes: number, itens: number,
 *     fechamentos: number, revisoesOrcamento: number}}}
 */
function expurgarAuditoria({ db, cacheDir, agora = new Date(), dia } = /** @type {any} */ ({})) {
  if (typeof cacheDir !== 'string' || cacheDir === '') {
    throw new TypeError('cacheDir inválido para a retenção');
  }
  const data = dataDe(agora);
  const hoje = dia ?? isoDate(data);
  const backup = path.join(cacheDir, 'backups', hoje, 'actualplus.sqlite');
  if (!fs.existsSync(backup)) {
    return { executado: false, motivo: 'backup_ausente', dia: hoje };
  }
  const database = db ?? getDb();
  const executar = database.transaction(() => expurgarNoBanco(database, data));
  const resultado = executar.immediate(database);
  return { executado: true, dia: hoje, ...resultado };
}

module.exports = {
  DIAS_DIAGNOSTICO,
  ANOS_RETENCAO_FISCAL,
  prazoFiscal,
  corteFiscal,
  corteDiagnostico,
  expirouFiscal,
  expirouDiagnostico,
  arquivoDeBackup,
  expurgarAuditoria,
};
