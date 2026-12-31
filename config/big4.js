'use strict';
// @ts-check
// Config Big 4 Ramit compartilhada entre daemon (web) e pipeline (emails).
// Fonte única: divergência de chaves entre os dois caminhos foi bug real —
// o pipeline não passava investmentCategoryName/savingsCategoryName e o
// Big-4 projetado do forecast caía no fallback de nome de conta.

const config = require('./config.js');

/** Dicionário de configuração dos 4 pilares consumido por actual/big4.js e
 *  actual/forecast.js (_computeBig4Forecast). */
function big4Cfg() {
  const ab = config.actualBudget;
  // Nome VIVO do orçamento, resolvido pelo id configurado. `require` tardio
  // para não inverter a direção da dependência no load do módulo: config/ não
  // deve puxar actual/ só por existir.
  const { aporteAccountNames } = require('../actual/accounts.js');
  const { resolveCategoryNames } = require('../actual/categories.js');
  const vivos = aporteAccountNames();
  // CATEGORIA também é resolvida contra o orçamento vivo, pelo mesmo motivo que
  // a conta: `resolveClassification` compara nome exato, e uma renomeação no app
  // do Actual tirava o grupo do balde sem emitir nada. Ver actual/categories.js.
  const categorias = resolveCategoryNames(ab);
  return {
    investmentAccountName:  vivos.investmentName || ab.investmentAccountName,
    savingsAccountName:     vivos.savingsName || ab.savingsAccountName,
    investmentCategoryName: categorias.investmentName,
    savingsCategoryName:    categorias.savingsName,
    fixedCategories:        categorias.fixedNames,
    // Referências com ID: `computeFixedRatio` compara por elas, para não somar
    // um homônimo de outro grupo à razão de custos fixos.
    fixedCategoryRefs:      categorias.fixedRefs,
    fixedRatioMax:          ab.fixedRatioMax,
    guiltFreeRatioMax:      ab.guiltFreeRatioMax,
    investmentRatioMin:     ab.investmentRatioMin,
    savingsRatioMin:        ab.savingsRatioMin,
    guiltFreeCategories:    categorias.guiltFreeNames,
    recurringIncomeCategories: categorias.recurringIncomeNames,
    contas: ab.contas,
  };
}

module.exports = { big4Cfg };
