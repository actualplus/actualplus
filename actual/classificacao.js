'use strict';
// @ts-check
// Natureza de todo valor do sistema: lançamento, agendamento, parte de divisão e
// valor orçado ou projetado. Quem precisa saber se algo é receita, despesa,
// transferência ou abertura pergunta aqui; a norma e a tabela de casos estão em
// docs/PRODUCT.md. A decisão é por ID de categoria e pelas marcas do
// lançamento, nunca pelo nome do balde de apresentação.
//
//   Resultado = receita − despesa
//   Δcaixa    = resultado + transferências que cruzam o orçamento (+ abertura)

const { accountType } = require('./account-type.js');
const { isTransferGroup } = require('../lib/utils.js');
const config = require('../config/config.js');

/**
 * @typedef {'abertura'|'aporte'|'transferencia'|'receita'|'despesa'} Classe
 * @typedef {'receita'|'despesa'|'transferencia'|'abertura'} Natureza
 * @typedef {'emprestimo'|'aporte'|'resgate'|'interna'|'outra'} Subtipo
 * @typedef {object} Fato
 * @property {boolean} [startingBalance]  lançamento de abertura de conta
 * @property {string|null} [categoryId]   ID real da categoria (não o balde sintético)
 * @property {number|boolean|null} [isIncome]  grupo da categoria é de receita; nulo = sem categoria
 * @property {string|null} [group]        nome do grupo da categoria
 * @property {{id?: string|null, name?: string|null, offBudget?: number|boolean|null}|null}
 *   [counterparty]  conta do outro lado, na transferência vinculada
 * @property {boolean} [inside]    a contraparte está no mesmo caixa (viva, aberta, no orçamento, BRL)
 * @property {boolean} [transfer]  marca já decidida por quem leu o lançamento
 * @property {number|null} [amount]  centavos; separa aporte (saída) de resgate (entrada)
 * @property {Set<string>} [aporteCatIds]  IDs das categorias de aporte
 */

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
  return _isLoanAccount(counterparty);
}

/** @param {{id?: string|null, name?: string|null}} account */
function _isLoanAccount(account) {
  return accountType(account.name || '', account.id || null) === 'loan';
}

/** @param {Fato} fato @returns {Subtipo} */
function _subtipo({ categoryId = null, counterparty = null, inside = false, amount = null,
  aporteCatIds = new Set() }) {
  if (categoryId && aporteCatIds.has(categoryId)) return (amount ?? 0) > 0 ? 'resgate' : 'aporte';
  if (counterparty && inside) return 'interna';
  if (counterparty && _isLoanAccount(counterparty)) return 'emprestimo';
  const debts = config.actualBudget.debtCategories || [];
  const isDebt = debts.some(ref => (typeof ref === 'string' ? ref : ref?.id) === categoryId);
  return categoryId && isDebt ? 'emprestimo' : 'outra';
}

/** @param {Fato} fato @returns {boolean} */
function _isTransfer({ categoryId = null, isIncome = null, group = null, counterparty = null,
  transfer = false, aporteCatIds = new Set() }) {
  if (categoryId && aporteCatIds.has(categoryId)) return true;
  if (counterparty) return !isDebtExpense({ counterparty, group, isIncome });
  return transfer || (group !== null && isTransferGroup(group));
}

/**
 * A função central. Abertura vence tudo; transferência (com subtipo) vence o
 * grupo da categoria; o resto é receita só com grupo de receita.
 * @param {Fato} fato
 * @returns {{natureza: Natureza, subtipo: Subtipo|null}}
 */
function naturezaDe(fato) {
  if (fato.startingBalance) return { natureza: 'abertura', subtipo: null };
  if (_isTransfer(fato)) return { natureza: 'transferencia', subtipo: _subtipo(fato) };
  const receita = fato.isIncome === 1 || fato.isIncome === true;
  return { natureza: receita ? 'receita' : 'despesa', subtipo: null };
}

/**
 * A natureza com o pilar de aporte à parte (aporte e resgate), para quem o soma
 * fora das demais transferências.
 * @param {Fato} fato
 * @returns {Classe}
 */
function classifyEntry(fato) {
  const { natureza, subtipo } = naturezaDe(fato);
  return subtipo === 'aporte' || subtipo === 'resgate' ? 'aporte' : natureza;
}

/**
 * IDs que UMA referência configurada marca. Referência por ID vale só para aquele
 * ID e, se a categoria foi fundida, para o destino; ID que não existe mais não
 * marca nada, nem a homônima do rótulo. Só a configuração em texto casa por nome,
 * sem diferenciar maiúsculas (em JS: o `LOWER` do SQLite ignora acento).
 * @param {import('better-sqlite3').Database} db
 * @param {import('./categories.js').CategoryRef|undefined} ref
 * @param {Array<{id: string, name: string}>} vivas
 * @returns {string[]}
 */
function _aporteRefIds(db, ref, vivas) {
  const id = typeof ref === 'object' ? String(ref?.id || '').trim() : '';
  if (!id) {
    const texto = typeof ref === 'string' ? ref : (ref?.rotulo || ref?.name || '');
    const nome = texto.trim().toLowerCase();
    return nome ? vivas.filter(c => String(c.name).toLowerCase() === nome).map(c => c.id) : [];
  }
  const viva = (/** @type {string} */ alvo) => vivas.some(c => c.id === alvo);
  if (viva(id)) return [id];
  const fusao = /** @type {{transferId: string}|undefined} */ (
    db.prepare('SELECT transferId FROM category_mapping WHERE id = ?').get(id));
  // O ID antigo fica: agendamento gravado antes da fusão ainda aponta para ele.
  return fusao && viva(fusao.transferId) ? [fusao.transferId, id] : [];
}

/**
 * Os IDs das categorias de aporte, por pilar. É o único lugar que resolve a
 * configuração de Investimentos e Reserva em categorias.
 * @param {import('better-sqlite3').Database} db
 * @param {{investmentCategoryName?: any, savingsCategoryName?: any}} [planConfig]
 * @returns {{investment: string[], savings: string[]}}
 */
function resolveAporteCategoryIds(db, planConfig = config.actualBudget) {
  const vivas = /** @type {Array<{id: string, name: string}>} */ (
    db.prepare('SELECT id, name FROM categories WHERE tombstone = 0').all());
  return {
    investment: _aporteRefIds(db, planConfig.investmentCategoryName, vivas),
    savings: _aporteRefIds(db, planConfig.savingsCategoryName, vivas),
  };
}

/**
 * Os dois pilares num conjunto só.
 * @param {import('better-sqlite3').Database} db
 * @returns {Set<string>}
 */
function aporteCategoryIds(db) {
  const { investment, savings } = resolveAporteCategoryIds(db);
  return new Set([...investment, ...savings]);
}

/** Bancos antigos e fixtures parciais podem não ter a coluna: nada é abertura.
 * @param {import('better-sqlite3').Database} db
 * @param {string} [alias] */
function aberturaSql(db, alias = 't') {
  const has = db.prepare('PRAGMA table_info(transactions)').all()
    .some((/** @type {any} */ row) => row.name === 'starting_balance_flag');
  return has ? `COALESCE(${alias}.starting_balance_flag, 0) = 1` : '0';
}

/** A categoria resolvida (`categoryExpr`) é de aporte, em SQL. Nunca devolve NULL.
 * @param {Set<string>} ids @param {string} [categoryExpr] */
function aporteSql(ids, categoryExpr = 'c.id') {
  if (!ids.size) return '0';
  const list = [...ids].map(id => `'${String(id).replace(/'/g, "''")}'`).join(',');
  return `COALESCE(${categoryExpr} IN (${list}), 0)`;
}

module.exports = {
  naturezaDe, classifyEntry, isDebtExpense, resolveAporteCategoryIds,
  aporteCategoryIds, aberturaSql, aporteSql,
};
