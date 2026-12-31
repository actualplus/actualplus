'use strict';
// @ts-check
// Vínculo categoria → pilar do Plano num só lugar. Lê o relatório mensal já montado (as categorias
// com saldo nos grupos de Fixos, Gasto livre e Outros); não reclassifica nada. Valores em centavos.

/**
 * @typedef {{id: string|null, nome: string, grupoId: string|null, grupo: string, orcadoGravado: boolean, pilar: 'fixos'|'gastoLivre'|null,
 *   orcado: number, realizado: number|null}} CategoriaDoPilar
 */

const BUCKETS = Object.freeze([['fixos', 'fixos'], ['guiltFree', 'gastoLivre'], ['other', null]]);

/** Categorias de um bucket do relatório, com o pilar a que pertencem. @param {any} bucket @param {'fixos'|'gastoLivre'|null} pilar @returns {CategoriaDoPilar[]} */
function categoriesOf(bucket, pilar) {
  const found = [];
  for (const group of bucket?.groups ?? []) {
    for (const category of group.categories ?? []) {
      const realizado = Number.isFinite(category.realized) ? category.realized : Number.isFinite(category.spent) ? category.spent : null;
      found.push({ id: category.id ?? null, nome: category.name, grupoId: group.id ?? null, grupo: group.group, pilar,
        orcadoGravado: Number.isFinite(category.budgeted),
        orcado: Number.isFinite(category.budgeted) ? category.budgeted : 0, realizado });
    }
  }
  return found;
}

/**
 * As categorias do relatório mensal agrupadas pelo pilar. Fora dos pilares ficam as de `semPilar`.
 * @param {any} report relatório de `fetchMonthlySpendingReport`
 * @returns {{fixos: CategoriaDoPilar[], gastoLivre: CategoriaDoPilar[], semPilar: CategoriaDoPilar[]}}
 */
function categoriasPorPilar(report) {
  const [fixos, gastoLivre, semPilar] = BUCKETS.map(([key, pilar]) => categoriesOf(report?.[key], /** @type {any} */ (pilar)));
  return { fixos: fixos ?? [], gastoLivre: gastoLivre ?? [], semPilar: semPilar ?? [] };
}

/** Soma em centavos do detalhamento compartilhado com os desvios orçamentários.
 * @param {CategoriaDoPilar[]} categories @param {'realizado'|'orcado'} field */
function totalCategorias(categories, field) {
  return categories.every(category => category[field] !== null)
    ? categories.reduce((total, category) => total + (category[field] ?? 0), 0) : null;
}

const finite = (/** @type {any} */ value) => Number.isFinite(value) ? /** @type {number} */ (value) : null;
const difference = (/** @type {number|null} */ total, /** @type {number|null} */ component) =>
  total === null || component === null ? null : total - component;

/** Ponte de Fixos em centavos, restrita aos componentes já aplicados pelo relatório.
 * @param {any} report @param {CategoriaDoPilar[]} categories */
function reconciliarRealizadoFixos(report, categories) {
  const { fixos, explicitBudget, regime } = report;
  const future = regime === 'future';
  const coverage = fixos?.payrollCoverage;
  const payroll = future ? null : fixos?.payroll;
  const categoriesNet = !future && Array.isArray(fixos?.groups) ? totalCategorias(categories, 'realizado') : null;
  const economic = future ? null : finite(report.pillars?.fixed?.amount);
  const budget = finite(explicitBudget?.fixed?.cents);
  const adjusted = future ? null : finite(fixos?.budgetSpent);
  const applied = finite(payroll?.total);
  const adjustments = difference(adjusted, categoriesNet);
  const residual = adjusted === null || applied === null || categoriesNet === null
    ? null : difference(economic, adjusted + applied);
  const payrollReason = future ? 'mes_futuro' : !coverage || applied === null ? 'fonte_da_folha_ausente' : coverage.reason;
  const reasons = [
    payrollReason,
    categoriesNet === null && !future ? 'categorias_indisponiveis' : null,
    economic === null && !future ? 'realizado_economico_indisponivel' : null,
    adjusted === null && !future ? 'subtotal_antes_da_folha_indisponivel' : null,
    payroll?.consignadoSemComposicao || report.payroll?.loanPosted?.unknownExpense ? 'consignado_sem_composicao' : null,
    coverage?.limited ? 'encargos_limitados_a_prestacao' : null,
    residual !== null && residual !== 0 ? 'diferenca_nao_explicada' : null,
  ].filter(Boolean);
  return {
    cut: future ? null : coverage?.cut ?? null,
    categoriesNet, economic, payroll, coverage, payrollReason, applied, adjustments, residual,
    status: future || economic === null || categoriesNet === null ? 'indisponivel' : reasons.length ? 'parcial' : 'completa',
    reasons, balanceCategories: difference(budget, categoriesNet), balanceEconomic: difference(budget, economic),
    budgetReason: budget === null ? explicitBudget?.fixed?.motivo ?? 'sem_orcamento' : null,
  };
}

module.exports = { categoriasPorPilar, totalCategorias, reconciliarRealizadoFixos };
