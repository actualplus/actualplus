// @ts-check
'use strict';
// O ano civil (janeiro a dezembro) na base de caixa: meses fechados pelo realizado de caixa
// (`cash-month.js`) e os demais pela Projeção. Nenhum número de mês é recalculado aqui; o módulo
// junta as duas fontes e soma. A grade de Relatórios só diz quais meses fechados têm dado.
// Valores em centavos. `null` é "indisponível", com o motivo ao lado, e nunca zero.

const dates = require('../lib/dates.js');
const { warn, errMsg } = require('../lib/utils.js');
const { withDb } = require('./db.js');
const { fetchCashMonthByCategory } = require('./cash-month.js');
const { forecastMonthBreakdown, shapeForecastForWeb } = require('./forecast.js');
const { UNALLOCATED_CASH_CATEGORY_ID } = require('./cash-events.js');
const { fetchForecastWithContext } = require('./projecao-emitida.js');

const SEM_DADO = /** @type {const} */ ('mes_fechado_sem_dado');
const SEM_CAIXA = /** @type {const} */ ('caixa_indisponivel');
const SEM_ORCAMENTO = /** @type {const} */ ('mes_sem_orcamento');
const ENVELOPE = /** @type {const} */ ('envelope_sem_orcado');

/**
 * @typedef {typeof SEM_DADO|typeof SEM_CAIXA|typeof SEM_ORCAMENTO|typeof ENVELOPE} Motivo
 * @typedef {'orcado'|'projetado'} Lado
 * @typedef {{receita: number|null, despesa: number|null, resultado: number|null}} Leitura
 * @typedef {Leitura & {resultadoAcumulado: number|null}} LeituraDoMes
 * @typedef {{ym: number, estado: 'realizado'|'em_curso'|'projetado', orcado: Leitura,
 *   projetado: Leitura, motivos: Record<Lado, Motivo|null>}} MesCalculado
 * @typedef {MesCalculado & Record<Lado, LeituraDoMes>} MesDoAno
 * @typedef {{orcado: Leitura, projetado: Leitura, diferenca: Leitura,
 *   motivos: Record<Lado, Motivo|null>}} Totais
 * @typedef {{fimDezembro: Record<Lado, number|null>,
 *   menorProjetado: {ym: number, valor: number|null}|null,
 *   motivos: Record<Lado|'menorProjetado', Motivo|null>}} Caixa
 * @typedef {{id: string, categoria: string|null, grupo: string|null,
 *   tipo: 'categoria'|'sem_categoria'}} Categoria
 * @typedef {Categoria & {fechado: number, futuro: number}} LinhaDeGasto
 * @typedef {Categoria & {orcado: number|null, gastoFechado: number|null, projetado: number|null,
 *   diferenca: number|null, disponivelPorMes: number|null, projetadoPorMes: number|null,
 *   excedente: number|null}} CategoriaDoAno
 * @typedef {{ano: number, asOf: string, budgetMode: import('./budget-semantics.js').BudgetMode,
 *   mesesRestantes: number, meses: MesDoAno[], totais: Totais, caixa: Caixa,
 *   categorias: CategoriaDoAno[], incomplete?: boolean}} AnoCivil
 */

/** @param {number} ym */
const monthKey = ym => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;

/** Soma que não completa o que falta: um `null` torna o total `null`.
 * @param {Array<number|null>} values */
const total = values => values.reduce(
  (/** @type {number|null} */ sum, value) => (sum === null || value === null ? null : sum + value), 0);

/** @param {number|null} a @param {number|null} b */
const difference = (a, b) => (a === null || b === null ? null : a - b);

/** @param {number|null} income @param {number|null} expense @returns {Leitura} */
function reading(income, expense) {
  const known = income !== null && expense !== null;
  return {
    receita: income, despesa: expense,
    resultado: known ? forecastMonthBreakdown({ income, expense }).saldo : null,
  };
}

/** Orçado de um mês, do plano que a Projeção já leu (cobre também os meses fechados).
 * @param {any} data @param {number} ym */
function budgetedMonth(data, ym) {
  const motivo = data.budgetMode === 'envelope' ? ENVELOPE
    : data.budgetedMoSet.has(ym) ? null : SEM_ORCAMENTO;
  if (motivo) return { values: reading(null, null), motivo };
  const sum = (/** @type {any[]} */ cats) => cats.reduce(
    (s, c) => s + (data.planByCategory[c.id]?.[ym] || 0), 0);
  return { values: reading(sum(data.incCats), sum(data.expCats)), motivo: null };
}

/** @param {any} ctx @param {number} ym @returns {MesCalculado} */
function yearMonth(ctx, ym) {
  const { data, shaped, cashMonths } = ctx;
  const closed = ym < data.currentMo;
  const source = closed
    ? cashMonths.get(monthKey(ym)) : shaped.months.find((/** @type {any} */ m) => m.ym === ym);
  const forecast = reading(source?.receita ?? null, source?.despesa ?? null);
  const budget = budgetedMonth(data, ym);
  return {
    ym,
    estado: closed ? 'realizado' : ym === data.currentMo ? 'em_curso' : 'projetado',
    orcado: budget.values,
    projetado: forecast,
    motivos: { orcado: budget.motivo, projetado: forecast.resultado === null ? SEM_DADO : null },
  };
}

/** @param {MesCalculado[]} months @returns {MesDoAno[]} */
function accumulate(months) {
  for (const side of /** @type {const} */ (['orcado', 'projetado'])) {
    let running = /** @type {number|null} */ (0);
    for (const month of months) {
      running = total([running, month[side].resultado]);
      month[side] = /** @type {LeituraDoMes} */ (
        { ...month[side], resultadoAcumulado: running });
    }
  }
  return /** @type {MesDoAno[]} */ (months);
}

/** @param {MesDoAno[]} months @returns {Totais} */
function yearTotals(months) {
  const side = (/** @type {Lado} */ key) => ({
    receita: total(months.map(m => m[key].receita)),
    despesa: total(months.map(m => m[key].despesa)),
    resultado: total(months.map(m => m[key].resultado)),
  });
  const orcado = side('orcado'), projetado = side('projetado');
  const reason = (/** @type {Lado} */ key) =>
    months.find(m => m.motivos[key])?.motivos[key] ?? null;
  return {
    orcado, projetado,
    diferenca: {
      receita: difference(projetado.receita, orcado.receita),
      despesa: difference(projetado.despesa, orcado.despesa),
      resultado: difference(projetado.resultado, orcado.resultado),
    },
    motivos: { orcado: reason('orcado'), projetado: reason('projetado') },
  };
}

/** Caixa no fechamento de cada mês do ano; mês fechado sem dado não tem caixa conhecido.
 * @param {any} ctx @param {MesDoAno[]} months
 * @returns {Array<{ym: number, valor: number|null, motivo: Motivo}>} */
function cashByMonth(ctx, months) {
  return months.map(month => {
    if (month.estado === 'realizado') {
      const known = month.projetado.resultado !== null;
      return { ym: month.ym, valor: known ? ctx.closings.get(monthKey(month.ym)) ?? null : null,
        motivo: known ? SEM_CAIXA : SEM_DADO };
    }
    const row = ctx.shaped.months.find((/** @type {any} */ m) => m.ym === month.ym);
    return { ym: month.ym, valor: ctx.openingKnown ? row.acumulado : null, motivo: SEM_CAIXA };
  });
}

/** Mesma conta do modo "Orçado" da Projeção: o caixa de partida mais o não alocado orçado e as
 * transferências, do mês em curso até dezembro. @param {any} ctx */
function budgetedCash(ctx) {
  if (ctx.data.budgetMode === 'envelope') return { valor: null, motivo: ENVELOPE };
  if (!ctx.openingKnown) return { valor: null, motivo: SEM_CAIXA };
  const path = ctx.shaped.months.filter((/** @type {any} */ m) => m.ym <= ctx.year * 100 + 12);
  const valor = total([ctx.openingCash, ...path.map((/** @type {any} */ m) =>
    total([m.saldoOrcado, m.transferencias]))]);
  return { valor, motivo: valor === null ? SEM_ORCAMENTO : null };
}

/** @param {any} ctx @param {MesDoAno[]} months @returns {Caixa} */
function cashSummary(ctx, months) {
  const cash = cashByMonth(ctx, months);
  const december = cash[11];
  const missing = cash.find(c => c.valor === null);
  const lowest = missing ? null
    : cash.reduce((low, c) => (Number(c.valor) < Number(low.valor) ? c : low));
  const budgeted = budgetedCash(ctx);
  return {
    fimDezembro: { projetado: december.valor, orcado: budgeted.valor },
    menorProjetado: lowest ? { ym: lowest.ym, valor: lowest.valor } : null,
    motivos: {
      projetado: december.valor === null ? december.motivo : null,
      orcado: budgeted.motivo,
      menorProjetado: missing ? missing.motivo : null,
    },
  };
}

/** @param {Map<string, LinhaDeGasto>} rows
 * @param {{id: string, nome: string|null, grupo: string|null, tipo?: Categoria['tipo']}} category
 * @returns {LinhaDeGasto} */
function categoryRow(rows, { id, nome, grupo, tipo = 'categoria' }) {
  let row = rows.get(id);
  if (!row) {
    row = { id, categoria: nome, grupo, tipo, fechado: 0, futuro: 0 };
    rows.set(id, row);
  }
  return row;
}

/** Realizado de caixa por categoria de um mês fechado; oculto e sem categoria viram uma linha.
 * @param {Map<string, LinhaDeGasto>} rows @param {any[]} closed `categorias` de um mês fechado */
function addClosedExpenses(rows, closed) {
  for (const c of closed) {
    const hidden = c.categoryId === null;
    categoryRow(rows, { id: hidden ? UNALLOCATED_CASH_CATEGORY_ID : c.categoryId,
      nome: c.category, grupo: c.group, tipo: hidden ? 'sem_categoria' : 'categoria',
    }).fechado += c.despesa;
  }
}

/** @param {any} ctx @param {MesDoAno[]} months @returns {LinhaDeGasto[]} */
function expenseRows(ctx, months) {
  /** @type {Map<string, LinhaDeGasto>} */
  const rows = new Map();
  for (const c of ctx.data.expCats) {
    const synthetic = c.id === UNALLOCATED_CASH_CATEGORY_ID;
    const row = categoryRow(rows, { id: c.id, nome: synthetic ? null : c.cat,
      grupo: synthetic ? null : c.grp, tipo: synthetic ? 'sem_categoria' : 'categoria' });
    for (const month of months.filter(m => m.estado !== 'realizado')) {
      row.futuro += ctx.data.catData[c.id].fc[month.ym] || 0;
    }
  }
  for (const month of months.filter(m => m.estado === 'realizado')) {
    const cash = ctx.cashMonths.get(monthKey(month.ym));
    if (cash) addClosedExpenses(rows, cash.categorias);
  }
  return [...rows.values()];
}

/** @param {any} ctx @param {MesDoAno[]} months @param {number} remaining
 * @returns {CategoriaDoAno[]} */
function categories(ctx, months, remaining) {
  const budgetKnown = months.every(m => m.orcado.despesa !== null);
  const closedKnown = months.every(m => m.estado !== 'realizado' || m.projetado.despesa !== null);
  // Orçado de despesa só das categorias que entram no orçado do mês.
  const expenseIds = new Set(ctx.data.expCats.map((/** @type {any} */ c) => c.id));
  const planned = (/** @type {string} */ id, /** @type {number} */ ym) =>
    (expenseIds.has(id) ? ctx.data.planByCategory[id]?.[ym] || 0 : 0);
  // Fica quem tem movimento ou orçado em algum mês, mesmo que o total do ano seja indisponível.
  const relevant = expenseRows(ctx, months).filter(row => row.fechado || row.futuro
    || months.some(m => planned(row.id, m.ym)));
  return relevant.map(({ fechado, futuro, ...row }) => {
    const orcado = budgetKnown
      ? months.reduce((s, m) => s + planned(row.id, m.ym), 0) : null;
    const gastoFechado = closedKnown ? fechado : null;
    const projetado = closedKnown ? fechado + futuro : null;
    const left = difference(orcado, gastoFechado);
    return {
      ...row, orcado, gastoFechado, projetado,
      diferenca: difference(projetado, orcado),
      disponivelPorMes: left === null ? null : Math.max(0, Math.floor(left / remaining)),
      // Média do ano civil inteiro, não dos meses restantes.
      projetadoPorMes: projetado === null ? null : Math.round(projetado / 12),
      excedente: left === null ? null : Math.max(0, -left),
    };
  });
}

/** Meses fechados do ano: o realizado de caixa dos que têm dado e o caixa no fechamento de cada
 * um. Linha da grade sem dado (ou não lida) fica fora, no começo ou no meio, para não virar zero.
 * @param {number} count meses fechados do ano @param {number} year @param {any} budgetContext
 * @param {Date} now */
function closedMonths(count, year, budgetContext, now) {
  const cashMonths = new Map(), closings = new Map();
  if (!count) return { cashMonths, closings, failed: false };
  const actual = require('./index.js');
  const anchor = monthKey(year * 100 + count);
  const history = actual.fetchHistoricoCompleto(count, anchor, undefined,
    { budgetContextByMonth: budgetContext?.snapshots ?? null });
  withDb(db => {
    for (const { month, receita } of history.grade.months) {
      if (receita === null) continue;
      cashMonths.set(month, fetchCashMonthByCategory(db, month, now));
    }
  });
  let failed = history.leituraFalhou;
  try {
    for (const cash of actual.fetchCashBalanceHistory(count, anchor, undefined,
      { closings: history.cashClosings })) closings.set(cash.month, cash.saldo);
  } catch (error) {
    warn(`⚠️  ano civil: caixa dos meses fechados: ${errMsg(error)}`);
    failed = true;
  }
  return { cashMonths, closings, failed };
}

/** A Projeção com o contexto do orçamento. Contexto ou retrato de mês que não pôde ser lido é
 * falha; mês sem orçamento não gera retrato e não é.
 * @param {((error: unknown) => void)|undefined} onContextError */
async function readForecast(onContextError) {
  let failed = false;
  const { data, budgetContext } = await fetchForecastWithContext(error => {
    failed = true;
    onContextError?.(error);
  });
  const snapshots = [...(budgetContext?.snapshots?.values() ?? [])];
  return { data, budgetContext, failed: failed || snapshots.some(s => !s.available) };
}

/** Caixa no fechamento do mês anterior, a âncora da Projeção. Falha é `null`. */
/** @param {Date} now */
function openingCash(now) {
  try {
    return require('./index.js').fetchCashOpeningBalance(
      undefined, dates.abDateInt(new Date(now.getFullYear(), now.getMonth(), 1)));
  } catch (error) {
    warn(`⚠️  ano civil: caixa de partida: ${errMsg(error)}`);
    return null;
  }
}

/**
 * O ano exibido é o do primeiro mês que entra nos totais da janela viva.
 * @param {{big4Cfg?: any, onContextError?: (error: unknown) => void, now?: Date}} [options]
 * @returns {Promise<AnoCivil>}
 */
async function fetchAnoCivil({ big4Cfg = null, onContextError, now = new Date() } = {}) {
  const { data, budgetContext, failed: contextFailed } = await readForecast(onContextError);
  const year = Math.floor(data.fcMonths[data.inicioTotais] / 100);
  const closed = Math.floor(data.currentMo / 100) === year ? (data.currentMo % 100) - 1 : 0;
  const closing = openingCash(now);
  // O saldo inicial de conta aberta no mês entra na base, como na Projeção.
  const opening = closing === null ? null : closing + (data.aberturaNoMes || 0);
  const history = closedMonths(closed, year, budgetContext, now);
  const ctx = {
    data, year, openingKnown: opening !== null, openingCash: opening,
    shaped: shapeForecastForWeb(data, big4Cfg, opening ?? 0),
    cashMonths: history.cashMonths, closings: history.closings,
  };
  const months = accumulate(Array.from({ length: 12 }, (_, i) => yearMonth(ctx, year * 100 + i + 1)));
  const remaining = 12 - closed;
  const cash = cashSummary(ctx, months);
  return {
    ano: year,
    asOf: dates.isoDate(now),
    budgetMode: data.budgetMode,
    mesesRestantes: remaining,
    meses: months,
    totais: yearTotals(months),
    caixa: cash,
    categorias: categories(ctx, months, remaining),
    ...(opening === null || contextFailed || history.failed ? { incomplete: true } : {}),
  };
}

module.exports = { fetchAnoCivil };
