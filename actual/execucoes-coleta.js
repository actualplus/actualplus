'use strict';
// @ts-check
// Produtor da auditoria da coleta Open Finance (AUD-03).
//
// O caminho da coleta chama `criarAuditoriaDaColeta(options)` quando quer a
// trilha. A fábrica e o objeto devolvido são deliberadamente tolerantes: abrir,
// registrar ou encerrar nunca lança para o chamador. Um banco de auditoria
// indisponível vira UM aviso sanitizado e a coleta segue exatamente como antes.

const { warn } = require('../lib/utils.js');
const {
  createExecucoesColetaStore, sanitizarCodigo, sanitizarErro,
} = require('./execucoes-coleta-store.js');
const {
  identidadeDoOrcamento, resolverOrcamento,
} = require('./orcamento-auditoria.js');

const AVISO = '⚠️  Auditoria da coleta indisponível; a coleta seguiu normalmente.';

/**
 * Desfecho exclusivo de um item a partir do resultado de
 * `pluggy/transactions.js` (ou do erro/ignorado). Página interrompida nunca
 * vira sucesso; coleta vazia e completa é `empty`, não falha.
 * @param {{resultado?: any, erro?: unknown, ignorado?: boolean}} args
 * @returns {'ok'|'empty'|'partial'|'failed'|'skipped'}
 */
function desfechoDaColeta({ resultado, erro, ignorado = false } = {}) {
  if (ignorado) return 'skipped';
  if (erro) return 'failed';
  if (!resultado || resultado.complete !== true) return 'partial';
  return Array.isArray(resultado.transactions) && resultado.transactions.length === 0 ? 'empty' : 'ok';
}

/**
 * @param {{store?: any, db?: import('better-sqlite3').Database,
 *   orcamento: string | (() => string), gatilho?: string,
 *   agora?: () => string, id?: () => string, avisar?: (mensagem: string) => void}} options
 */
function criarColetaAuditoria(options) {
  const avisar = options.avisar ?? warn;
  const store = options.store ?? createExecucoesColetaStore({ db: options.db, agora: options.agora, id: options.id });
  const resolverOrcamento = () => typeof options.orcamento === 'function' ? options.orcamento() : options.orcamento;
  let execucaoId = null;
  let orcamentoAtual = null;
  let avisou = false;
  let falhasRegistro = 0;
  let motivoFalha = null;

  /** @param {unknown} erro */
  function avisarFalha(erro) {
    if (avisou) return;
    avisou = true;
    try { avisar(`${AVISO} (${sanitizarCodigo(erro)})`); }
    catch { /* o aviso da auditoria também não pode derrubar a coleta */ }
  }

  function abrir() {
    try {
      orcamentoAtual = resolverOrcamento();
      execucaoId = store.abrirExecucao({
        orcamento: orcamentoAtual,
        gatilho: options.gatilho ?? 'tick',
        iniciadaEm: options.agora?.(),
      }).id;
    } catch (erro) {
      execucaoId = null;
      avisarFalha(erro);
    }
    return execucaoId;
  }

  /** @param {any} item */
  function registrar(item) {
    if (execucaoId === null || orcamentoAtual === null) return null;
    try {
      return store.registrarItem({ ...item, execucaoId, orcamento: orcamentoAtual });
    } catch (erro) {
      // A falha fica contada: o encerramento não pode agregar só as linhas
      // sobreviventes e marcar `ok` com itens faltando.
      falhasRegistro += 1;
      motivoFalha ??= sanitizarErro(erro instanceof Error ? erro.message : erro);
      avisarFalha(erro);
      return null;
    }
  }

  /** @param {{agora?: () => string, estado?: string, itensNaoRegistrados?: number,
   *   motivoIncompleto?: string|null}} [opcoes] */
  function encerrar(opcoes = {}) {
    if (execucaoId === null) return null;
    /** @type {{terminadaEm?: string, estado?: string, itensNaoRegistrados?: number,
     *   motivoIncompleto?: string|null}} */
    const fechamento = { terminadaEm: options.agora?.(), ...opcoes };
    if (falhasRegistro > 0) {
      fechamento.itensNaoRegistrados = (fechamento.itensNaoRegistrados ?? 0) + falhasRegistro;
      fechamento.motivoIncompleto ??= motivoFalha;
    }
    try {
      return store.encerrarExecucao(execucaoId, fechamento);
    } catch (erro) {
      avisarFalha(erro);
      return null;
    }
  }

  return {
    abrir, registrar, encerrar,
    get execucaoId() { return execucaoId; },
  };
}

/**
 * Chave de orçamento da coleta: a mesma identidade estável do produtor do
 * razão (`actual/sdk.js`), derivada só da configuração. Quando o nome aponta
 * para orçamentos diferentes, não há dono único: a execução fica num balde
 * próprio e explícito, sem entrar no histórico de nenhum deles nem em `local`.
 * @param {{budgetId?: string, budgetName?: string, dataDir?: string}} [actual]
 * @returns {string}
 */
function orcamentoDaColeta(actual = {}) {
  if (resolverOrcamento(actual).ambiguo) return `ambiguo:${identidadeDoOrcamento(actual)}`;
  return identidadeDoOrcamento(actual);
}

/**
 * Fábrica usada pela coleta. `auditoria` desligada/ausente devolve `null`;
 * qualquer falha ao montar a trilha também devolve `null` (com aviso), porque
 * auditar é observação, nunca pré-condição da coleta.
 * @param {{auditoria?: boolean|{store?: any, db?: import('better-sqlite3').Database,
 *   orcamento?: string|(() => string), gatilho?: string, agora?: () => string,
 *   id?: () => string, avisar?: (mensagem: string) => void}}} options
 */
function criarAuditoriaDaColeta(options = {}) {
  if (!options.auditoria) return null;
  const detalhes = options.auditoria === true ? {} : options.auditoria;
  try {
    const config = require('../config/config.js');
    return criarColetaAuditoria({
      store: detalhes.store,
      db: detalhes.db,
      orcamento: detalhes.orcamento ?? orcamentoDaColeta(config.actualBudget),
      gatilho: detalhes.gatilho ?? 'tick',
      agora: detalhes.agora,
      id: detalhes.id,
      avisar: detalhes.avisar,
    });
  } catch (erro) {
    try { (detalhes.avisar ?? warn)(`${AVISO} (${sanitizarCodigo(erro)})`); }
    catch { /* idem */ }
    return null;
  }
}

module.exports = {
  criarColetaAuditoria, criarAuditoriaDaColeta, desfechoDaColeta,
  orcamentoDaColeta, AVISO,
};
