'use strict';
// @ts-check
// Ponte da receita-base e dos pilares publicada pela ferramenta MCP `plano`: arruma em parcelas o
// que o motor já calculou. Nenhuma regra financeira nova; o que as parcelas não explicam sai em
// `residual`.

const T = require('./ferramentas/comum.js');
const { comNatureza } = require('./ferramentas/natureza.js');

const NATURE_BY_RULE = Object.freeze({ orcamento: 'budgeted', mediana: 'estimated', recebida: 'observed', agendada: 'scheduled' });

/** @param {string} rotulo @param {number|null} cents @param {string} natureza @param {string} [motivo] */
const part = (rotulo, cents, natureza, motivo) => ({ rotulo, ...comNatureza(T.reais(cents), natureza, motivo) });

/** `base − soma das parcelas`, em reais. @param {number} base @param {Array<[string, number, string]>} rows */
const residualOf = (base, rows) => T.reais(rows.reduce((left, [, cents]) => left - cents, base));

/** @param {any} income @returns {number|null} */
function baseCents(income) {
  const base = income.pillarBase ?? income.effective;
  return Number.isFinite(base) && base > 0 ? base : null;
}

/** Agendado que o motor somou ao recebido: o pendente e o ajuste previsto da folha. @param {any} income */
const pendingCents = income => (income.scheduled ?? 0) + (income.payroll?.forecastDelta ?? 0);

/** Qual candidato o motor escolheu como receita-base. @param {any} income */
function winningRule(income) {
  if (baseCents(income) === null) return null;
  if (income.pillarBaseKind === 'median') return 'mediana';
  if (income.source === 'tracking-budget') return 'orcamento';
  return pendingCents(income) > 0 ? 'agendada' : 'recebida';
}

/** Parcelas da folha entre o crédito do banco e a base. @param {any} payroll @returns {Array<[string, number, string]>} */
function payrollRows(payroll) {
  if (payroll?.state !== 'regular') return [];
  const gap = payroll.matchedRegularBasis - payroll.matchedRegularNet;
  const extraordinary = Number.isFinite(payroll.extraordinaryCreditedNet)
    ? -payroll.extraordinaryCreditedNet : payroll.baseAdjustment - gap;
  /** @type {Array<[string, number, string]>} */
  const rows = [['retencoes-folha', payroll.matchedRegularRetentions ?? 0, 'observed'],
    ['compensacoes-folha', payroll.matchedRegularCompensation ?? 0, 'observed'],
    ['extraordinario-fora-da-base', extraordinary, 'observed']];
  return rows.filter(([, cents]) => cents !== 0);
}

/** As parcelas que somam do crédito recebido à base. @param {any} income @param {string} rule @returns {Array<[string, number, string]>} */
function incomeRows(income, rule) {
  /** @type {Array<[string, number, string]>} */
  const rows = [['credito-recebido', income.receivedRaw, 'observed'], ...payrollRows(income.payroll)];
  if (income.scheduled > 0) rows.push(['agendado-pendente', income.scheduled, 'scheduled']);
  const forecast = income.payroll?.forecastDelta ?? 0;
  if (forecast > 0) rows.push(['ajuste-folha-ultimo-mensal', forecast, 'estimated']);
  // Mediana e orçamento substituem o conhecido: a parcela é a distância até o candidato.
  const chosen = rule === 'mediana' ? income.referenceBase : rule === 'orcamento' ? income.budgeted : null;
  if (chosen !== null) rows.push([`diferenca-${rule}`, chosen - income.received - pendingCents(income), NATURE_BY_RULE[rule]]);
  return rows;
}

/** @param {any} income @param {boolean} partial */
function medianCandidate(income, partial) {
  // Sem as amostras (leitura que falhou) não se sabe se a amostra bastaria.
  const reason = !partial ? 'nao_se_aplica' : income.referenceSamples && income.referenceSource !== 'median'
    ? 'amostra_insuficiente' : 'sem_dado';
  return { ...part('mediana', income.referenceBase ?? null, 'estimated', reason),
    meses: (income.referenceSamples ?? []).map((/** @type {any} */ item) => ({ mes: item.month, valor: T.reais(item.amount) })) };
}

/** Os quatro candidatos da base, com ou sem valor. @param {any} income @param {any} budget @param {boolean} partial */
function candidates(income, budget, partial) {
  const pendingNature = income.payroll?.forecastDelta > 0 ? 'estimated' : 'scheduled';
  return [part('orcamento', budget?.cents ?? null, 'budgeted', budget?.motivo),
    medianCandidate(income, partial),
    part('recebida', income.received ?? null, 'observed'),
    part('agendada', partial ? (income.received ?? 0) + pendingCents(income) : null, pendingNature, 'nao_se_aplica')];
}

/** receitaBase.ponte. @param {any} data  payload do montador da tela @param {string|null} budgetMode */
function incomeBridge(data, budgetMode) {
  const income = data.income ?? {};
  const listed = candidates(income, data.explicitBudget?.income, data.regime !== 'closed');
  const base = baseCents(income);
  const reason = base === null ? 'sem_receita_base' : !Number.isFinite(income.receivedRaw) ? 'sem_dado' : null;
  const creditoRecebido = part('credito-recebido', income.receivedRaw ?? null, 'observed');
  if (reason !== null) return { parcelas: null, residual: null, regra: null, candidatos: listed, motivo: reason, creditoRecebido };
  const rule = /** @type {string} */ (winningRule(income));
  const rows = incomeRows(income, rule);
  return { parcelas: rows.map(row => part(...row)), residual: residualOf(/** @type {number} */ (base), rows), regra: rule,
    creditoRecebido, candidatos: listed, motivo: budgetMode === 'envelope' ? 'envelope_sem_orcamento_de_receita' : null };
}

/** Usos do mês na composição da tela. @param {any} allocation @param {string} nature @returns {Array<[string, number, string]>} */
function useRows(allocation, nature) {
  const { parcels } = allocation;
  /** @type {Array<[string, number, string]>} */
  const rows = [['fixos', parcels.fixed, 'observed'], ['gasto-livre', parcels.guiltFree, 'observed'], ['outros', parcels.other, 'observed'],
    ['investimentos', parcels.investment, 'observed'], ['reserva', parcels.savings, 'observed']];
  if (parcels.payrollPension > 0) rows.push(['previdencia-em-folha', parcels.payrollPension, 'observed']);
  if (allocation.consignadoPrincipal) rows.push(['amortizacao-consignado', allocation.consignadoPrincipal, 'observed']);
  if (allocation.consignadoSemComposicao) {
    rows.push(['consignado-composicao-desconhecida', allocation.consignadoSemComposicao, 'observed']);
  }
  // A fonte extraordinária soma dinheiro à base sem fazer parte dela: entra
  // negativa na ponte (base + extraordinária = usos + não alocado) para o
  // residual continuar fechando em zero.
  if (allocation.extraordinaryIncome > 0) {
    rows.push(['receita-extraordinaria', -allocation.extraordinaryIncome, 'observed']);
  }
  if (Number.isFinite(allocation.unallocated)) rows.push(['nao-alocado', allocation.unallocated, nature]);
  return rows;
}

/** @param {any} item */
function isUnconfiguredAporte(item) {
  return item?.reason === 'not_configured' && item.amount === null;
}

/** pilares.ponte: a base dividida nos usos e no não alocado. @param {any} data @param {string|null} budgetMode */
function pillarsBridge(data, budgetMode) {
  const income = data.income ?? {};
  const base = baseCents(income);
  const { allocation } = data;
  if (base === null || !allocation?.parcels) {
    return { base: T.reais(base), parcelas: null, residual: null, motivo: base === null ? 'sem_receita_base' : 'mes_sem_composicao' };
  }
  const rows = useRows(allocation, NATURE_BY_RULE[/** @type {'recebida'} */ (winningRule(income))])
    .filter(([key]) => !(key === 'investimentos' && isUnconfiguredAporte(data.pillars?.investment))
      && !(key === 'reserva' && isUnconfiguredAporte(data.pillars?.savings)));
  const parcelas = rows.map(row => part(...row));
  if (budgetMode !== 'envelope') return { base: T.reais(base), parcelas, residual: residualOf(base, rows), motivo: null };
  return { base: T.reais(base), parcelas: [...parcelas, part('nao-alocado', null, 'observed', 'nao_se_aplica')], residual: null,
    motivo: 'envelope_sem_sobra_pela_receita' };
}

module.exports = { baseCents, incomeBridge, pillarsBridge, isUnconfiguredAporte };
