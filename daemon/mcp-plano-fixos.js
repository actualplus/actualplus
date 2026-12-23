'use strict';
// @ts-check

const T = require('./ferramentas/comum.js');
const { comNatureza } = require('./ferramentas/natureza.js');
const { reconciliarRealizadoFixos } = require('../actual/categoria-pilar.js');

const CATEGORIES = 'plano:categoria-pilar';
const REPORT = 'plano:relatorio_mensal';
const PAYROLL = 'plano:folha_regular';
const BUDGET = 'plano:orcamento_explicito';

/** @param {number|null|undefined} cents @param {string} fonte @param {string} [motivo] */
function observed(cents, fonte, motivo) {
  return { ...comNatureza(T.reais(cents), 'observed', motivo), fonte };
}

/** Os valores vêm do mesmo cálculo que compôs o relatório. @param {ReturnType<typeof reconciliarRealizadoFixos>} bridge */
function payrollParts({ payroll, coverage, payrollReason, applied }) {
  const loan = coverage?.loanCharges;
  const contract = `${PAYROLL}:extrato_consignado`;
  const correction = `${PAYROLL}:correcao_automatica`;
  const regular = [
    ['juros-consignado', loan?.jurosExtrato, contract],
    ['demais-encargos-consignado', loan?.demaisEncargosExtrato, contract],
    ['juros-correcao-consignado', loan?.jurosCorrecao, correction],
    ['encargos-extrato-limitados', loan?.extratoLimitado, contract],
    ['encargos-correcao-limitados', loan?.correcaoLimitada, correction],
    ['contribuicao', payroll?.contribuicao, PAYROLL], ['saude', payroll?.saude, PAYROLL], ['outro', payroll?.outro, PAYROLL],
  ];
  return { ...observed(payrollReason ? null : applied, PAYROLL, payrollReason), aplicado: T.reais(applied),
    parcelas: payrollReason ? null : regular.filter(([, cents]) => cents)
      .map(([rotulo, cents, fonte]) => ({ rotulo, ...observed(cents, fonte) })) };
}

/** @param {any} report @param {Parameters<typeof reconciliarRealizadoFixos>[1]} categories */
function fixedBridge(report, categories) {
  const bridge = reconciliarRealizadoFixos(report, categories);
  const { payroll, payrollReason, coverage, adjustments, residual, budgetReason } = bridge;
  const future = report.regime === 'future' ? 'mes_futuro' : null;
  return {
    dataCorte: bridge.cut,
    cobertura: { estado: bridge.status, motivos: bridge.reasons },
    categoriasLiquidas: observed(bridge.categoriesNet, CATEGORIES, future ?? 'categorias_indisponiveis'),
    realizadoEconomico: observed(bridge.economic, REPORT, future ?? 'realizado_economico_indisponivel'),
    retencoes: payrollParts(bridge),
    ajustes: { ...observed(adjustments, REPORT, future ?? 'subtotal_ou_categorias_indisponiveis'),
      parcelas: adjustments === null ? null : adjustments === 0 ? [] : [
        { rotulo: 'diferenca_entre_subtotal_e_categorias', ...observed(adjustments, REPORT) },
      ] },
    residual: observed(residual, REPORT, future ?? 'parcelas_ou_realizado_indisponiveis'),
    consignado: {
      principal: observed(payrollReason ? null : payroll.consignadoPrincipal, PAYROLL, payrollReason),
      semComposicao: observed(payrollReason ? null : payroll.consignadoSemComposicao, PAYROLL, payrollReason),
      contasJaReconhecidas: payrollReason ? null : coverage.skippedCount,
    },
    saldoPorCategorias: observed(bridge.balanceCategories, `${BUDGET} - ${CATEGORIES}`, future ?? budgetReason ?? 'categorias_indisponiveis'),
    comparacaoEconomica: observed(bridge.balanceEconomic, `${BUDGET} - ${REPORT}`, future ?? budgetReason ?? 'realizado_economico_indisponivel'),
  };
}

module.exports = { fixedBridge };
