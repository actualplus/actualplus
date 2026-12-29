/* cenario-comparacao-model.js — colunas e linhas do card "Comparação" da
 * Projeção. Sem DOM, texto nem cálculo financeiro novo: lê o cenário que a
 * página já monta para cada alternativa e só subtrai da situação atual. */
// @ts-check
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).CenarioComparacaoModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * @typedef {{id: string|null, letter: string|null, name: string|null, view: any, cen: any,
   *   results: any[], live: {disponivel: number}|null}} Column a primeira é a situação atual
   * @typedef {{value: number|null, reason?: string|string[], partial?: string[], date?: string|null,
   *   credit?: any, delta?: {value: number, tone: string}|null}} Cell
   *   `reason` diz por que não há valor; `partial`, o que o valor não cobre (pode ser mais de um)
   */

  /** O veredito de "crédito acaba", o mesmo do cabeçalho da página.
   * @param {any} cen @param {{disponivel: number}|null} [live] liquidez de hoje */
  function creditState(cen, live) {
    const runway = cen.runway;
    if (cen.liquidityUnavailable) return { kind: 'unavailable' };
    if (cen.budgetHorizonIncomplete) {
      return { kind: 'incomplete', through: runway && runway.horizonThrough };
    }
    if (live && live.disponivel <= 0) return { kind: 'exhausted' };
    if (runway && runway.date) return { kind: 'date', date: runway.date };
    if (runway && runway.month) return { kind: 'month', month: runway.month };
    return { kind: runway ? 'none' : 'unknown' };
  }

  /** @param {unknown} value @param {string} reason @returns {Cell} */
  function _cell(value, reason) {
    return Number.isFinite(value) ? { value: Number(value) } : { value: null, reason };
  }

  /** Soma do campo nos meses; um mês sem o campo deixa o total sem valor.
   * @param {any[]} months @param {string} field @returns {number|null} */
  function _sum(months, field) {
    if (!months.length || !months.every(month => Number.isFinite(month[field]))) return null;
    return months.reduce((sum, month) => sum + month[field], 0);
  }

  /** @param {Column} column @returns {Cell} */
  function _cash({ view, cen }) {
    if (view.kpis.saldoIndisponivel) return { value: null, reason: 'balance' };
    if (cen.orc && cen.budgetIncomplete) return { value: null, reason: 'budget' };
    return _cell(cen.saldo12m, 'balance');
  }

  /** O motor avisa em `billUndated` que a compra no cartão ficou fora do saldo.
   * @param {Column} column */
  const _billMissing = ({ results }) => results.some(r => r.billUndated);

  /** Há valor que depende de fatura sem data: saldo devedor ou compra do cenário.
   * @param {Column} column */
  function _cardsUndated(column) {
    const contas = column.cen.contas;
    const owed = contas && contas.undatedCards && contas.undatedCards.length;
    return Boolean(owed) || _billMissing(column);
  }

  /** @param {Column} column @returns {Cell} */
  function _lowest(column) {
    const { view, cen } = column;
    const contas = cen.contas;
    const own = contas && contas.bank && contas.bank.own;
    if (view.projecaoIndisponivel === true || !own) return { value: null, reason: 'accounts' };
    const cell = _cell(own.minimum, 'accounts');
    cell.date = own.minimumEvent ? own.minimumEvent.date : null;
    if (_cardsUndated(column)) cell.partial = ['cards'];
    return cell;
  }

  const CREDIT_REASONS = { unavailable: 'liquidity', incomplete: 'budget', unknown: 'horizon' };

  /** @param {Column} column @returns {Cell} */
  function _credit(column) {
    const { cen, live } = column;
    const state = creditState(cen, live);
    const reason = /** @type {Record<string, string>} */ (CREDIT_REASONS)[state.kind];
    if (reason) return { value: null, reason };
    const cell = /** @type {Cell} */ ({ value: null, credit: state });
    // Esgotado hoje não depende de projeção: nada aqui é parcial.
    if (state.kind === 'exhausted') return cell;
    const partial = [];
    if (cen.runway && cen.runway.precisionReduced) partial.push('monthly');
    if (_cardsUndated(column)) partial.push('cards');
    if (partial.length) cell.partial = partial;
    return cell;
  }

  /** @param {'receitaTotal'|'despesaTotal'} field */
  const _total = field => (/** @type {Column} */ { cen }) => (cen.months.length
    ? _cell(cen[field], cen.orc ? 'budget' : 'data') : { value: null, reason: 'data' });

  /** @param {Column} column @returns {Cell} */
  function _contributions({ cen }) {
    return _cell(_sum(cen.months.slice(cen.inicioTotais || 0), 'aportes'), cen.orc ? 'budget' : 'data');
  }

  /** A linha "Outras transferências" da grade: é onde a amortização aparece.
   * @param {Column} column @returns {Cell} */
  function _transfers({ cen }) {
    return _cell(_sum(cen.months.slice(cen.inicioTotais || 0), 'transferencias'), 'data');
  }

  const INTEREST_REASONS = { payroll: 'payroll', 'no-schedule': 'noSchedule',
    'edited-before': 'editedBefore', 'no-occurrence': 'noOccurrence', 'not-computable': 'contract' };

  /** Por que o motor não dá os juros desta dívida. @param {any} r */
  function _noInterest(r) {
    if (r.partial) return /** @type {Record<string, string>} */ (INTEREST_REASONS)[r.partial];
    return r.op.effect === 'payoff' ? 'payoff' : 'contract';
  }

  /** Quitar antes o consignado é operação da folha, sem plano de juros. Deixar a
   * prestação terminar no prazo não amortiza nada. @param {any} r */
  const _isPayrollPayoff = r => r.op.type === 'payroll' && r.op.kind === 'payoff'
    && Boolean(r.op.payoff);

  /** Juros que o motor calculou para as dívidas aplicadas na alternativa.
   * @param {Column} column @returns {Cell} */
  function _interest({ results }) {
    const applied = results.filter(r => r.op && !r.stale && !r.expired);
    const debts = applied.filter(r => r.op.type === 'debt');
    const payrollPayoff = applied.some(_isPayrollPayoff);
    if (!debts.length) return { value: null, reason: payrollPayoff ? 'payrollPayoff' : 'noDebt' };
    const known = debts.filter(r => !r.partial && r.plan);
    if (!known.length) {
      const reasons = debts.map(_noInterest).concat(payrollPayoff ? ['payrollPayoff'] : []);
      return { value: null, reason: [...new Set(reasons)] };
    }
    const cell = /** @type {Cell} */ (
      { value: known.reduce((sum, r) => sum + r.plan.interestSaved, 0) });
    const partial = [];
    if (known.length < debts.length || payrollPayoff) partial.push('missing');
    if (known.some(r => r.indexed)) partial.push('indexed');
    if (partial.length) cell.partial = partial;
    return cell;
  }

  /** Ordem da tabela. `better`: +1 maior é melhor, −1 menor é melhor, 0 sem juízo,
   * `null` sem diferença. */
  const ROWS = /** @type {Array<{key: string, better: number|null, read: (c: Column) => Cell}>} */ ([
    { key: 'cash', better: 1, read: _cash },
    { key: 'lowest', better: 1, read: _lowest },
    { key: 'credit', better: null, read: _credit },
    { key: 'income', better: 1, read: _total('receitaTotal') },
    { key: 'expense', better: -1, read: _total('despesaTotal') },
    { key: 'contributions', better: 1, read: _contributions },
    { key: 'transfers', better: 0, read: _transfers },
    { key: 'interest', better: null, read: _interest },
  ]);

  /** @param {number} value @param {number} better */
  function _delta(value, better) {
    if (!value) return { value: 0, tone: 'same' };
    if (!better) return { value, tone: 'neutral' };
    return { value, tone: value * better > 0 ? 'good' : 'bad' };
  }

  /** @param {{key: string, better: number|null, read: (c: Column) => Cell}} spec
   * @param {Column[]} columns */
  function _row({ key, better, read }, columns) {
    const cells = columns.map(read);
    const base = cells[0].value;
    cells.forEach((cell, i) => {
      const comparable = i > 0 && better !== null && cell.value !== null && base !== null;
      cell.delta = comparable
        ? _delta(Number(cell.value) - Number(base), Number(better)) : null;
    });
    return { key, cells };
  }

  /** Caixa no fim de cada mês; sem saldo inicial não há posição a desenhar.
   * @param {Column} column */
  function _series({ letter, name, view, cen }) {
    const values = view.kpis.saldoIndisponivel
      ? cen.months.map(() => null)
      : cen.months.map((/** @type {any} */ _month, /** @type {number} */ i) =>
        (Number.isFinite(cen.cumulative[i]) ? Number(cen.cumulative[i]) : null));
    return { letter, name, values };
  }

  /** Por que a série não tem o mês. @param {Column} column */
  function _gapReason({ view, cen }) {
    if (view.kpis.saldoIndisponivel) return 'balance';
    return cen.orc && cen.budgetIncomplete ? 'budget' : 'data';
  }

  /** O caixa das séries, um mês por linha, com a diferença para a situação atual.
   * @param {Column[]} columns @param {Array<{values: Array<number|null>}>} series */
  function _monthly(columns, series) {
    return columns[0].cen.months.map((/** @type {any} */ month, /** @type {number} */ i) => {
      const read = (/** @type {Column} */ column) =>
        _cell(series[columns.indexOf(column)].values[i], _gapReason(column));
      return { ym: month.ym, cells: _row({ key: 'month', better: 1, read }, columns).cells };
    });
  }

  /** Mudanças para rever ou expiradas, que ficaram fora do resultado.
   * @param {Column[]} columns */
  function _warnings(columns) {
    return columns.map(({ letter, name, results }) => ({ letter, name, total: results.length,
      count: results.filter(r => r.stale || r.expired).length })).filter(item => item.count);
  }

  /** @param {Column[]} columns */
  function build(columns) {
    const series = columns.map(_series);
    const drawable = series.some(serie => serie.values.some(value => value !== null));
    return {
      rows: ROWS.map(spec => _row(spec, columns)),
      series,
      /** Por que não há o que desenhar: o mesmo motivo da linha do caixa. */
      gap: drawable ? null : _gapReason(columns[0]),
      monthly: _monthly(columns, series),
      warnings: _warnings(columns),
    };
  }

  /** Alturas dos rótulos no fim das linhas, afastadas ao menos `gap` e mantendo a
   * ordem vertical. @param {number[]} ys
   * @param {{gap: number, min: number, max: number}} area @returns {number[]} */
  function spreadLabels(ys, { gap, min, max }) {
    const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
    let floor = min;
    for (const item of order) {
      item.y = Math.max(item.y, floor);
      floor = item.y + gap;
    }
    let ceiling = max;
    for (const item of [...order].reverse()) {
      item.y = Math.min(item.y, ceiling);
      ceiling = item.y - gap;
    }
    const out = ys.slice();
    for (const item of order) out[item.i] = item.y;
    return out;
  }

  return { build, creditState, spreadLabels };
}));
