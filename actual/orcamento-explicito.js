'use strict';
// @ts-check
// O que foi orçado de fato por pilar, distinguindo ausência de zero. O relatório mensal soma a
// ausência como 0; aqui a linha gravada na tabela de alocação é o que separa os dois casos.

const { readRawAllocations } = require('./budget-semantics.js');

/** @returns {Map<string, number>} Alocações em centavos. Falhas de leitura são propagadas. */
function recordedAmounts(/** @type {any} */ db, /** @type {string} */ mode, /** @type {number} */ month) {
  return new Map(readRawAllocations(db, mode, month).filter(row => row.amount != null).map(row => [row.category, row.amount]));
}

/** @returns {Map<string, number|null>} Alocações em centavos. Null indica valores conflitantes. */
function recordedAmountsForHistory(/** @type {any} */ db, /** @type {string} */ mode, /** @type {number} */ month) {
  const amounts = new Map();
  for (const { category, amount } of readRawAllocations(db, mode, month)) {
    if (amount == null) continue;
    const previous = amounts.get(category);
    amounts.set(category, previous === undefined || previous === amount ? amount : null);
  }
  return amounts;
}

/** Categorias com alocação gravada no mês. Com exigirFonte, tabela ausente propaga a falha de leitura. */
function recordedCategories(/** @type {any} */ db, /** @type {string} */ mode, /** @type {number} */ month,
  { exigirFonte = false } = {}) {
  try {
    return new Set(recordedAmounts(db, mode, month).keys());
  } catch (error) {
    if (exigirFonte || !/no such table/i.test(String(error))) throw error;
    return new Set();
  }
}

/** @param {any[]} rows @param {Set<string>} recorded @returns {{cents: number|null, motivo?: string}} */
function explicitTotal(rows, recorded) {
  if (!rows.length) return { cents: null, motivo: 'sem_categoria' };
  const explicit = rows.filter(row => row.allocated != null && (row.allocated !== 0 || recorded.has(row.id)));
  if (!explicit.length) return { cents: null, motivo: 'sem_orcamento' };
  return { cents: explicit.reduce((sum, row) => sum + row.allocated, 0) };
}

/**
 * Orçamento explícito em centavos de Fixos, Gasto livre, Investimentos, Reserva e receita.
 * `cents: null` traz o motivo. O Envelope não orça receita; sem o retrato dele, nada é conhecido.
 * @param {{db: any, mode: string, month: number, unavailable: boolean, rows: any[],
 *   ids: Record<'fixed'|'guiltFree'|'investment'|'savings'|'income', (string|null)[]>}} input
 */
function explicitBudgets({ db, mode, month, unavailable, rows, ids }) {
  const recorded = unavailable ? new Set() : recordedCategories(db, mode, month);
  const total = (/** @type {(string|null)[]} */ wanted) => {
    if (unavailable) return { cents: null, motivo: 'orcamento_indisponivel' };
    const set = new Set(wanted);
    return explicitTotal(rows.filter(row => set.has(row.id)), recorded);
  };
  return {
    fixed: total(ids.fixed), guiltFree: total(ids.guiltFree), investment: total(ids.investment), savings: total(ids.savings),
    income: mode === 'envelope' && !unavailable ? { cents: null, motivo: 'nao_se_aplica' } : total(ids.income),
  };
}

module.exports = { explicitBudgets, recordedAmounts, recordedAmountsForHistory, recordedCategories };
