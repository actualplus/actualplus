'use strict';
// @ts-check
// Memória de cálculo do `livre_ate_salario` (somente leitura): os componentes assinados do cálculo
// de `actual/budget.js` (`components` do Dashboard), a soma deles contra o resultado, o calendário do
// salário e o estado da liquidez. Nenhuma fórmula é refeita aqui: os valores vêm do mesmo cálculo
// que a tela usa. Componente sem evidência fica `null` e marca a cobertura como parcial.

const T = require('./ferramentas/comum.js');

const SOURCES = Object.freeze({ saldo: 'contas-do-orcamento', agendados: 'agendamentos-ate-o-salario',
  faturas: 'faturas-de-cartao', reservas: 'metas-de-aporte', essenciais: 'media-de-essenciais', margem: 'configuracao-margem-de-seguranca' });

/** @param {string} codigo @param {number|null} cents @param {{natureza: string, fonte: string, corte: string|null, motivo?: string|null}} meta */
function item(codigo, cents, { natureza, fonte, corte, motivo = null }) {
  const known = Number.isFinite(cents);
  return { codigo, valor: known ? T.reais(cents) : null, moeda: 'BRL', natureza: known ? natureza : 'unavailable', fonte, corte,
    incluido: known, motivo: known ? motivo : motivo ?? 'sem_dado' };
}

/** Margem: manual não definida é exclusão declarada; automática indisponível é lacuna de evidência. @param {any} parts @param {string|null} cut */
function marginItem(parts, cut) {
  const meta = { natureza: 'estimated', fonte: SOURCES.margem, corte: cut };
  if (Number.isFinite(parts.margin)) return item('margem', 0 - parts.margin, meta);
  const motivo = parts.marginSource && parts.marginSource !== 'manual' ? 'estimativa_indisponivel' : 'margem_nao_definida';
  return item('margem', null, { ...meta, motivo });
}

/** Os componentes do cálculo, na ordem da fórmula. Saída é negativa (0 − x evita -0). @param {any} parts @param {string|null} asOf @param {string|null} cut */
function itemsOf(parts, asOf, cut) {
  const out = (/** @type {number|null} */ cents) => (Number.isFinite(cents) ? 0 - cents : null);
  const items = [
    item('saldo-bancario', parts.bankBalance, { natureza: 'observed', fonte: SOURCES.saldo, corte: asOf }),
    item('agendados', out(parts.commitments), { natureza: 'scheduled', fonte: SOURCES.agendados, corte: cut }),
    item('faturas', out(parts.bills), { natureza: 'scheduled', fonte: SOURCES.faturas, corte: cut }),
    item('reservas-aportes', out(parts.aportes), { natureza: 'target_derived', fonte: SOURCES.reservas, corte: cut }),
    item('essenciais', out(parts.essentials), { natureza: 'estimated', fonte: SOURCES.essenciais, corte: cut, motivo: 'estimativa_indisponivel' }),
    marginItem(parts, cut),
  ];
  if (parts.undatedCards > 0) {
    items.push(item('faturas-sem-data', null, { natureza: 'scheduled', fonte: SOURCES.faturas, corte: cut, motivo: 'fatura_sem_data_de_vencimento' }));
  }
  return items;
}

/** Datas do ciclo: salário nominal, crédito esperado e se o calendário antecipou o crédito. @param {any} budget */
function calendar(budget) {
  const nominal = budget.salaryDate ?? null;
  const expected = budget.payday ?? budget.until ?? null;
  return { salarioNominal: nominal, creditoEsperado: expected,
    ajusteCalendario: nominal && expected && nominal !== expected ? 'antecipado-dia-util' : 'nenhum', ultimoDiaCoberto: budget.horizonEnd ?? null };
}

/** Estado da liquidez: o livre até o salário, sozinho. A margem estratégica positiva não o altera. @param {number} available */
function liquidityState(available) {
  if (available < 0) return { estado: 'negativa', motivo: 'livre_ate_salario_abaixo_de_zero' };
  if (available === 0) return { estado: 'zero', motivo: 'livre_ate_salario_zero' };
  return { estado: 'positiva', motivo: 'livre_ate_salario_positivo' };
}

/**
 * @param {any} budget folga do Dashboard em modo tracking (centavos), com horizonte de salário
 * @returns {{componentes: any, estados: {liquidez: {estado: string, motivo: string}}}}
 */
function allowanceMemory(budget) {
  const parts = budget.components;
  const estados = { liquidez: liquidityState(budget.available) };
  if (!parts || !Number.isFinite(parts.bankBalance)) {
    return { componentes: { resultado: T.reais(budget.available), moeda: 'BRL', soma: null, residual: null, cobertura: 'indisponivel',
      motivo: 'componentes_ausentes', itens: [], calendario: calendar(budget) }, estados };
  }
  const itens = itemsOf(parts, budget.asOf ?? null, budget.horizonEnd ?? null);
  const sum = itens.reduce((total, part) => total + (part.incluido ? Math.round((part.valor ?? 0) * 100) : 0), 0);
  const gap = itens.some(part => !part.incluido && part.motivo !== 'margem_nao_definida');
  return { componentes: { resultado: T.reais(budget.available), moeda: 'BRL', soma: T.reais(sum), residual: T.reais(budget.available - sum),
    cobertura: gap || budget.partial ? 'parcial' : 'completa', itens, calendario: calendar(budget) }, estados };
}

/** Motivo para não mostrar a liquidez até o salário. @param {any} budget @param {string} today */
function salaryLiquidityReason(budget, today) {
  if (budget?.mode === 'envelope') return 'modo_envelope';
  if (!budget || budget.asOf !== today || !Number.isFinite(budget.available)) return 'liquidez_indisponivel';
  return budget.untilSalary ? null : 'salario_indisponivel';
}

module.exports = { allowanceMemory, salaryLiquidityReason };
