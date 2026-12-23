'use strict';
// @ts-check
// Dados da página de Tags: junta o catálogo do Actual, os lançamentos do
// período (mesma fonte das outras páginas) e o motor do Pergunte.
const { validateRange, monthList } = require('../actual/pergunte.js');
const { catalogReport, tagDetail } = require('../actual/tags-report.js');
const { listarTags, criarTag, renomearTag, editarTag, excluirTag } = require('../actual/tags-manage.js');
const { todayStr } = require('../lib/utils.js');

/** Primeiro dia do mês, N meses antes. @param {string} month @param {number} delta */
function shiftMonth(month, delta) {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

/**
 * Período explícito ou os últimos 12 meses terminando hoje. O mesmo limite das
 * consultas do Pergunte: até 12 meses, até hoje.
 * @param {{from?: string, to?: string}} input @param {string} today
 */
function periodRange(input, today) {
  const from = input?.from || `${shiftMonth(today.slice(0, 7), -11)}-01`;
  const to = input?.to || today;
  validateRange({ from, to }, 'transactions', today);
  return { from, to };
}

/** Lançamentos elegíveis dos meses do período (a fonte já entrega só as linhas filhas de divididas). */
function transactionsOf(from, to) {
  const { fetchMonthTransactions } = require('../actual');
  return monthList(from, to).flatMap(month => fetchMonthTransactions(month));
}

/** Catálogo cadastrado, somente leitura. */
async function registeredTags(api) {
  return listarTags(api);
}

/** @param {{loadApi: () => Promise<any>, transactions?: (from: string, to: string) => any[],
 *   today?: () => string, notes?: any}} deps */
function createTagsService(deps) {
  const { loadApi } = deps;
  const transactions = deps.transactions || transactionsOf;
  const today = deps.today || todayStr;
  // Sem injeção, a camada real de notas é carregada só na escrita (SDK lazy).
  const notes = deps.notes || require('../actual/tags-notes.js').tagNotes();
  return {
    async cadastro() {
      const tags = await registeredTags(await loadApi());
      return { tags: tags.map(tag => ({ ...tag, registered: true })) };
    },
    /** @param {any} input */
    async catalogo(input) {
      const range = periodRange(input, today());
      const api = await loadApi();
      return catalogReport(transactions(range.from, range.to), await registeredTags(api), {
        ...range, incluirOcultas: !!input.incluirOcultas, busca: input.busca || '',
      });
    },
    /** @param {any} input */
    async resumo(input) {
      const range = periodRange(input, today());
      const api = await loadApi();
      const detail = tagDetail(transactions(range.from, range.to), await registeredTags(api),
        { ...range, tag: input.tag });
      if (!detail) {
        const error = new Error('tag não encontrada');
        /** @type {any} */ (error).code = 'not_found';
        throw error;
      }
      return detail;
    },
    /** @param {any} input */
    async criar(input) { return criarTag(await loadApi(), input); },
    /** @param {any} input */
    async renomear(input) { return renomearTag(await loadApi(), input, notes); },
    /** @param {any} input */
    async editar(input) { return editarTag(await loadApi(), input); },
    /** @param {any} input */
    async excluir(input) { return excluirTag(await loadApi(), input, notes); },
    /** @param {any} input */
    async contagem(input) { return { count: notes.contar(input.tag) }; },
  };
}

/** Serviço de produção: o SDK do Actual é carregado a cada operação. */
function tagsService() {
  return createTagsService({ loadApi: () => require('../actual').loadActualAPI() });
}

module.exports = { createTagsService, tagsService, periodRange, shiftMonth };
