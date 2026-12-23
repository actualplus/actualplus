'use strict';
// @ts-check

// A projeção que o app EMITE — a da página Projeção e do e-mail Orçamento e
// projeção — e o registro dela por mês (`projecao-emitida-store.js`). Um lugar só para
// a janela e para a leitura com o contexto do orçamento: página, e-mail e
// registro mostram e guardam o mesmo cálculo.

const dates = require('../lib/dates.js');
const { forecastWindowMonths } = require('./forecast.js');
const { emittedForecastStore } = require('./projecao-emitida-store.js');
const { chavesDoRegistro, primeiroRegistroDoOrcamento } = require('./projecao-emitida-orcamento.js');

/** Janela rolante de 12 meses, com 12 meses de histórico. */
const EMITTED_WINDOW = { horizonMonths: 12, nMonths: 12 };
/** Dias de eventos conhecidos guardados com a projeção: a janela de "Saldo nos próximos 60 dias". */
const EVENT_DAYS = 60;
/** Sobe quando a forma do registro muda. */
const FORMAT_VERSION = 1;

/**
 * A projeção com o contexto do orçamento. Os meses vêm da janela declarada
 * (`forecastWindowMonths`, a mesma função que o `_compute` usa), então há uma
 * única passagem completa: pede-se o contexto e só então se calcula, já com o
 * modo e os retratos. Sem contexto, a passagem sem ele é a única e o resultado
 * é o de sempre; quem chama decide o que avisar.
 * @param {(error: unknown) => void} [onContextError]
 * @param {{incluirDesvios?: boolean}} [options]
 * @returns {Promise<{data: any, budgetContext: any}>}
 */
async function fetchForecastWithContext(onContextError = () => {}, options = {}) {
  // Tardio: a fachada reexporta este módulo.
  const actual = require('./index.js');
  const window = forecastWindowMonths(EMITTED_WINDOW);
  let months = _windowMonthKeys(window);
  const loadContext = async list => {
    if (typeof actual.loadBudgetContext !== 'function') return null;
    try { return await actual.loadBudgetContext(list.length ? list : [dates.monthKey()]); }
    catch (error) { onContextError(error); return null; }
  };
  const forecastOptions = { ...EMITTED_WINDOW, ...options };
  const read = context => actual.fetchBudgetForecastData(context
    ? { ...forecastOptions, budgetMode: context.mode, budgetContextByMonth: context.snapshots }
    : forecastOptions);
  let budgetContext = await loadContext(months);
  let data = read(budgetContext);
  // O teto de snapshots é contrato da própria leitura. Se ele passar do que foi
  // pedido (virada de mês entre o cálculo da janela e a consulta), completa a
  // carga pelo teto efetivo e refaz a leitura — uma vez, não um laço. Na janela
  // normal as duas listas são iguais e a leitura continua única.
  const ceiling = Array.isArray(data?.budgetContextMonths)
    ? data.budgetContextMonths.map(_monthKey) : null;
  if (ceiling && ceiling.some(month => !months.includes(month))) {
    const reloaded = await loadContext(ceiling);
    if (reloaded) {
      budgetContext = reloaded;
      data = read(reloaded);
    }
  }
  return { data, budgetContext: budgetContext || null };
}

/** @param {number} ym */
function _monthKey(ym) {
  return `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;
}

/** @param {{requestedHistMonths: number[], fcMonths: number[]}} window */
function _windowMonthKeys(window) {
  return [...window.requestedHistMonths, ...window.fcMonths].map(_monthKey);
}

/** Emitida até o primeiro dia útil do mês é projeção de abertura; depois disso
 * já viu parte do mês e não pode ser chamada assim.
 * @param {Date} now @returns {'opening'|'mid-month'} */
function forecastOrigin(now) {
  for (let day = 1; day < now.getDate(); day++) {
    if (dates.isBusinessDay(new Date(now.getFullYear(), now.getMonth(), day))) return 'mid-month';
  }
  return 'opening';
}

/**
 * @param {{now: Date, budgetId: string, appVersion: string}} context
 * @returns {import('./projecao-emitida-store.js').ForecastHeader}
 */
function _header({ now, budgetId, appVersion }) {
  return {
    budgetId, month: dates.monthKey(now), emittedAt: now.toISOString(), asOf: dates.isoDate(now),
    origin: forecastOrigin(now), appVersion, formatVersion: FORMAT_VERSION,
  };
}

/**
 * O que fica guardado de uma projeção: por categoria com valor, o projetado, o
 * orçado (`null` em mês sem orçamento — não é "orçou zero") e o ramo do
 * estimador de cada mês; e os eventos conhecidos dos próximos dias, por ID.
 * Sem meses de projeção não há projeção: devolve o registro de ausência.
 * @param {{data: any, events: Array<any>, now: Date, budgetId: string, appVersion: string}} input
 *   `data` é a saída de `fetchBudgetForecastData`
 * @returns {import('./projecao-emitida-store.js').EmittedForecast|import('./projecao-emitida-store.js').AbsentForecast}
 */
function buildForecastRecord({ data, events, now, budgetId, appVersion }) {
  const header = _header({ now, budgetId, appVersion });
  const months = data.fcMonths || [];
  if (!months.length) return { ...header, absent: 'projeção sem meses' };
  const planned = data.budgetMode !== 'envelope';
  const covered = data.budgetedMoSet instanceof Set ? data.budgetedMoSet : new Set();
  /** @param {Array<{id: string}>} list @param {'expense'|'contribution'|'income'} kind */
  const shape = (list, kind) => list.map(category => {
    const cat = data.catData?.[category.id] || {};
    return {
      id: category.id, kind,
      values: months.map((/** @type {number} */ ym) => cat.fc?.[ym] || 0),
      budget: months.map((/** @type {number} */ ym) =>
        (planned && covered.has(ym) ? data.budgeted?.[category.id]?.[ym] || 0 : null)),
      source: months.map((/** @type {number} */ ym) => cat.fcFonte?.[ym] || ''),
    };
  }).filter(category => category.values.some(Boolean) || category.budget.some(Boolean));
  return {
    ...header,
    budgetMode: data.budgetMode || 'tracking',
    months,
    categories: [
      ...shape(data.expCats || [], 'expense'),
      ...shape(data.investSavCats || [], 'contribution'),
      ...shape(data.incCats || [], 'income'),
    ],
    events: events.map(event => ({
      kind: event.kind, id: event.id, originalDueDate: event.originalDueDate,
      date: event.date, amount: event.amount, categoryId: event.catId || null,
    })),
  };
}

/** A projeção de agora no formato do registro. Lança se a leitura falhar.
 * @param {{now: Date, budgetId: string, appVersion: string}} context */
async function _emitir({ now, budgetId, appVersion }) {
  const actual = require('./index.js');
  const { data } = await fetchForecastWithContext();
  const events = require('./cash-events.js')._expandEventParts(
    actual.fetchKnownCashEvents(EVENT_DAYS, undefined, now));
  return buildForecastRecord({ data, events, now, budgetId, appVersion });
}

/**
 * Grava a projeção do mês em andamento, uma vez. Mês que já tem projeção
 * válida do orçamento não relê nada. Leitura que falha vira registro de
 * ausência com o motivo — nunca uma projeção zerada — e a próxima execução
 * tenta de novo. Orçamento ambíguo ou sem grupo resolvido não grava.
 * @param {{now?: Date, actualBudget: {budgetId?: string, budgetName?: string, dataDir?: string},
 *   appVersion: string,
 *   store?: ReturnType<import('./projecao-emitida-store.js')['createEmittedForecastStore']>}} input
 * @returns {Promise<{status: 'kept'|'recorded'|'absent'|'ambiguous'|'unresolved', month: string,
 *   reason?: string}>}
 */
async function recordEmittedForecast({ now = new Date(), actualBudget, appVersion,
  store = emittedForecastStore }) {
  const month = dates.monthKey(now);
  const { ambiguo, gravacao } = chavesDoRegistro(actualBudget);
  if (ambiguo) {
    return { status: 'ambiguous', month, reason: 'o nome configurado é de mais de um orçamento' };
  }
  const context = { now, budgetId: gravacao ?? '', appVersion };
  /** @type {ReturnType<typeof buildForecastRecord>} */
  let record;
  try {
    const previous = primeiroRegistroDoOrcamento(actualBudget, month, store);
    if (previous.registro && !('absent' in previous.registro)) return { status: 'kept', month };
    if (gravacao === null) {
      return { status: 'unresolved', month, reason: 'grupo do orçamento não resolvido' };
    }
    record = await _emitir(context);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (gravacao === null) return { status: 'unresolved', month, reason };
    record = { ..._header(context), absent: reason };
  }
  store.record(record);
  return 'absent' in record ? { status: 'absent', month, reason: record.absent } : { status: 'recorded', month };
}

module.exports = {
  EMITTED_WINDOW, fetchForecastWithContext, forecastOrigin, buildForecastRecord, recordEmittedForecast,
};
