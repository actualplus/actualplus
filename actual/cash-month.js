'use strict';
// @ts-check
// Realizado de caixa de um mês fechado: receita e despesa pelos fluxos
// classificados do razão (`fetchFlowRows`), sem abertura, transferência nem
// aporte, e aportes líquidos pelas contas de Investimentos/Reserva
// (`fetchAporteFlow`). A receita já é o que entrou na conta: nenhuma retenção da
// folha é somada de novo. Valores em centavos.

const dates = require('../lib/dates.js');
const { withDb } = require('./db.js');
const {
  fetchAporteFlow, fetchFlowRows, groupNet, monthWindow, summarizeFlows,
} = require('./fluxo.js');
const { resolveAccounts } = require('./accounts.js');
const { resolveAporteCategoryIds } = require('./aportes.js');

/** Primeiro dia do mês e do mês seguinte, em YYYYMMDD. @param {string} month */
function janelaDoMes(month) {
  const [ano, mes] = month.split('-').map(Number);
  return { from: dates.abDateInt(new Date(ano, mes - 1, 1)), to: dates.abDateInt(new Date(ano, mes)) };
}

/** Aportes líquidos das contas de Investimentos e Reserva: aporte soma, resgate reduz. */
function aportesDoMes(db, janela) {
  const contas = resolveAccounts(db);
  const nomes = [contas.investmentName, contas.savingsName].filter(Boolean);
  if (!nomes.length) return { total: null, disponivel: false, motivo: 'sem conta de Investimentos ou Reserva configurada' };
  let total = 0;
  for (const nome of nomes) {
    const conta = db.prepare('SELECT id, name FROM accounts WHERE name = ? AND tombstone = 0').get(nome);
    if (!conta) return { total: null, disponivel: false, motivo: 'conta de Investimentos ou Reserva não encontrada no orçamento' };
    const fluxo = fetchAporteFlow(db, conta, janela);
    if (!fluxo.available) return { total: null, disponivel: false, motivo: 'conta de Investimentos ou Reserva em moeda não suportada' };
    total += fluxo.netContribution;
  }
  return { total, disponivel: true, motivo: null };
}

/**
 * Receita e despesa operacionais do mês fechado: os fluxos classificados,
 * filtrando a `classe` — abertura de conta é patrimônio, transferência move
 * caixa e aporte tem pilar próprio. É a mesma regra da parte operacional da
 * Projeção (`actual/forecast.js`). Aportes continuam vindo da fonte de contas
 * (`aportesDoMes`), nunca daqui.
 * @param {any} db
 * @param {string} month YYYY-MM
 * @param {Date} now
 * @returns {{receita: number, despesa: number}}
 */
function atividadeOperacional(db, month, now) {
  const totals = summarizeFlows(linhasOperacionais(db, month, now));
  return { receita: totals.receita, despesa: totals.despesa };
}

/** Os fluxos do mês que são receita ou despesa.
 * @param {any} db @param {string} month YYYY-MM @param {Date} now */
function linhasOperacionais(db, month, now) {
  const { from, to } = monthWindow(month, now);
  const { investment, savings } = resolveAporteCategoryIds(db);
  const aporteCatIds = new Set();
  if (investment) aporteCatIds.add(investment);
  if (savings) aporteCatIds.add(savings);
  return fetchFlowRows(db, { from, to, aporteCatIds })
    .filter(row => row.classe === 'receita' || row.classe === 'despesa');
}

/**
 * A mesma receita e despesa de `fetchCashMonth`, com a despesa aberta por categoria. Oculto e
 * sem categoria saem juntos, com `categoryId` nulo; a soma das categorias é a despesa.
 * @param {any} db @param {string} month YYYY-MM @param {Date} now
 */
function fetchCashMonthByCategory(db, month, now) {
  const rows = linhasOperacionais(db, month, now);
  const { receita, despesa } = summarizeFlows(rows);
  const visivel = row => (row.hidden || row.uncategorized ? null : row.categoryId);
  const categorias = [...groupNet(rows, 'despesa', visivel)].map(([categoryId, grupo]) => ({
    categoryId,
    category: categoryId === null ? null : grupo.rows[0].category,
    group: categoryId === null ? null : grupo.rows[0].group,
    despesa: grupo.net,
  }));
  return { receita, despesa, categorias };
}

/** @param {string} month YYYY-MM @param {Date} [now] @param {any} [db] banco já aberto (testes) */
function fetchCashMonth(month, now = new Date(), db = null) {
  const run = database => {
    const janela = janelaDoMes(month);
    const atividade = atividadeOperacional(database, month, now);
    const aportes = aportesDoMes(database, janela);
    return {
      receita: atividade.receita,
      despesa: atividade.despesa,
      aportes: aportes.total,
      aportesDisponivel: aportes.disponivel,
      motivo: aportes.motivo,
    };
  };
  return db ? run(db) : withDb(run);
}

module.exports = { fetchCashMonth, fetchCashMonthByCategory, janelaDoMes, aportesDoMes };
