'use strict';
// @ts-check
// Leitura do histórico de revisões para as consultas: escolhe a chave da série do orçamento
// configurado e lê um mês. Nunca captura nem grava; no escopo somente leitura `lib/db.js` entrega a
// conexão read-only, que não cria nem migra o banco.

const { ReadOnlyUnavailableError } = require('../lib/db.js');
const { resolverOrcamento } = require('./orcamento-auditoria.js');
const { historicoStore } = require('./orcamento-historico-store.js');

/** A mesma chave da captura: o `budgetId`; por nome, o grupo resolvido; sem nenhum, a local.
 * @param {{budgetId?: string, budgetName?: string, dataDir?: string}} actual
 * @returns {{orcamento: string}|{motivo: string}} */
function chaveDaSerie(actual) {
  const { chaves, ambiguo } = resolverOrcamento(actual);
  if (ambiguo) return { motivo: 'orcamento_ambiguo' };
  const porNome = !actual.budgetId?.trim() && Boolean(actual.budgetName?.trim());
  const orcamento = porNome ? chaves[1] : chaves[0];
  return orcamento ? { orcamento } : { motivo: 'orcamento_nao_resolvido' };
}

/** Tipo e exclusão das categorias, para separar as que não têm linha no Plano. */
function lerCadastro() {
  return require('./db.js').withDb(db => db.prepare(
    'SELECT id, is_income AS receita, tombstone AS excluida FROM categories').all());
}

/** @param {unknown} error @returns {string|null} motivo quando o banco do app não serve */
function motivoDoBanco(error) {
  if (error instanceof ReadOnlyUnavailableError) return 'banco_indisponivel';
  return /no such table: orcamento_revisoes/.test(String(error)) ? 'historico_sem_tabela' : null;
}

/**
 * @param {{budgetId?: string, budgetName?: string, dataDir?: string}} actual
 * @param {string} mes `AAAA-MM` @param {import('./orcamento-historico-store.js').Modo} modo
 */
function lerSerieDoOrcamento(actual, mes, modo) {
  const chave = chaveDaSerie(actual);
  if ('motivo' in chave) return { estado: /** @type {const} */ ('unavailable'), ...chave };
  let serie;
  try {
    serie = historicoStore.serie(chave.orcamento, modo, mes);
  } catch (error) {
    const motivo = motivoDoBanco(error);
    if (!motivo) throw error;
    return { estado: /** @type {const} */ ('unavailable'), motivo };
  }
  return { estado: /** @type {const} */ ('ok'), ...serie,
    cadastro: serie.categorias.length ? lerCadastro() : [] };
}

module.exports = { lerSerieDoOrcamento };
