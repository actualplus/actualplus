'use strict';
// @ts-check
// Classificação única por lançamento ou evento: o realizado (Fluxo, histórico da
// Projeção) e a linha do tempo de eventos futuros decidem a natureza do dinheiro
// com esta função, e não cada um com a sua regra. A decisão é por ID de
// categoria e pelas marcas do lançamento — nunca pelo nome do grupo ou do balde
// de apresentação —, então categoria oculta ou ausente não muda a natureza.
//
//   Resultado = receita − despesa operacional
//   Δcaixa    = resultado − aportes + transferências  (abertura fica fora do resultado)

const { accountType } = require('./account-type.js');
const { isTransferGroup } = require('../lib/utils.js');

/**
 * @typedef {'abertura'|'aporte'|'transferencia'|'receita'|'despesa'} Classe
 */

/**
 * @param {object} entry
 * @param {boolean} [entry.startingBalance]  lançamento de abertura de conta
 * @param {string|null} [entry.categoryId]   ID real da categoria (não o balde sintético)
 * @param {number|boolean|null} [entry.isIncome]  grupo da categoria é de receita
 * @param {boolean} [entry.transfer]  transferência a conta fora do perímetro ou grupo de transferência
 * @param {Set<string>} [entry.aporteCatIds]  IDs das categorias de aporte
 * @returns {Classe}
 */
function classifyEntry({ startingBalance = false, categoryId = null, isIncome = null,
  transfer = false, aporteCatIds = new Set() }) {
  if (startingBalance) return 'abertura';
  if (categoryId && aporteCatIds.has(categoryId)) return 'aporte';
  if (transfer) return 'transferencia';
  return isIncome === 1 || isIncome === true ? 'receita' : 'despesa';
}

/**
 * Transferência para conta de dívida fora do orçamento com categoria de despesa:
 * como no Actual, é despesa da categoria e não transferência. Sem categoria, ou
 * com categoria do grupo de transferência, segue transferência.
 * @param {object} entry
 * @param {{id?: string|null, name?: string|null, offBudget?: number|boolean|null}} entry.counterparty
 * @param {string|null} [entry.group]  nome do grupo da categoria
 * @param {number|boolean|null} [entry.isIncome]  nulo = sem categoria
 * @returns {boolean}
 */
function isDebtExpense({ counterparty, group = null, isIncome = null }) {
  if (!counterparty.offBudget || isTransferGroup(group)) return false;
  if (isIncome !== 0 && isIncome !== false) return false;
  return accountType(counterparty.name || '', counterparty.id || null) === 'loan';
}

module.exports = { classifyEntry, isDebtExpense };
