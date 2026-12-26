/* cenario-exemplos.js — os exemplos do painel vazio da Projeção: qual dado real
 * preenche cada formulário. Sem DOM, texto nem cálculo financeiro: devolve os
 * valores dos campos, que a tela aplica e a pessoa ajusta antes de confirmar. */
// @ts-check
(function (root, factory) {
  const cenario = typeof module === 'object' && module.exports
    ? require('./cenario-model.js') : /** @type {any} */ (root).CenarioModel;
  const api = factory(cenario);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).CenarioExemplos = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Cenario) {
  'use strict';

  /** Chave do pilar "Gastos livres" na grade. */
  const FREE_BUCKET = 'guilt';
  const CUT_PERCENT = '10';
  const POSTPONE_DAYS = 15;

  /**
   * @typedef {{id: 'spend'|'postpone'|'payoff', type: 'category'|'event'|'debt',
   *   note: 'postpone'|'payoff'|null, fields: Record<string, string>}} Example
   *   `fields` usa os nomes dos campos do formulário do tipo
   */

  /** Há mês em que o corte muda algo: valor acima do que já é fato. @param {any} cat */
  const _canCut = cat => (cat.values || []).some(
    (/** @type {number} */ value, /** @type {number} */ i) => value > Math.max(0, cat.floor?.[i] || 0));

  /** @param {any} cat */
  const _horizonTotal = cat => cat.values.reduce(
    (/** @type {number} */ sum, /** @type {number|null} */ value) => sum + (value || 0), 0);

  /** Categorias do pilar, com os valores de cada uma. @param {any} data */
  function _freeCategories(data) {
    const bucket = (data.buckets || []).find((/** @type {any} */ b) => b.key === FREE_BUCKET);
    const adjustable = new Set(Cenario.adjustableCategories(data).map(c => c.id));
    return (bucket?.groups || []).flatMap((/** @type {any} */ group) => group.cats || [])
      .filter((/** @type {any} */ cat) => adjustable.has(cat.id));
  }

  /** @param {any} data @param {Set<string>} disabled @returns {Example|null} */
  function _spend(data, disabled) {
    const months = data.months || [];
    const [top] = _freeCategories(data)
      .filter((/** @type {any} */ cat) => !disabled.has(cat.id) && _canCut(cat))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => _horizonTotal(b) - _horizonTotal(a)
        || a.cat.localeCompare(b.cat) || a.id.localeCompare(b.id));
    if (!top || !months.length) return null;
    return { id: 'spend', type: 'category', note: null, fields: { cat: top.id, direction: '-1',
      value: CUT_PERCENT, mode: 'percent', from: String(months[0].ym),
      to: String(months[months.length - 1].ym) } };
  }

  /** Agendamentos que pagam dívida: o identificado pelo app, a transferência para
   * a conta da dívida e o dividido com perna de transferência (principal).
   * @param {any} data @returns {Set<string>} */
  function _installmentIds(data) {
    const debts = new Set(data.debts.map((/** @type {any} */ d) => d.id));
    const known = data.debts.map((/** @type {any} */ d) => d.scheduleId).filter(Boolean);
    const rows = (data.projecao || []).concat(data.accountCash?.events || []);
    const paying = rows.filter((/** @type {any} */ row) => debts.has(row.transferAccount)
      || (row.parts || []).some((/** @type {any} */ part) => part.classe === 'transferencia'));
    return new Set(known.concat(paying.map((/** @type {any} */ row) => row.id)));
  }

  /** @param {string} iso @param {number} days */
  function _addDays(iso, days) {
    const date = new Date(`${iso}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  /** Só a saída do caixa consolidado e ainda a vencer: transferência interna não é
   * pagamento, e o atrasado chega com a data de hoje, marcado por `overdue`. Sem
   * a lista de dívidas não dá para saber o que é parcela, então não há exemplo.
   * @param {any} data @param {Set<string>} disabled @returns {Example|null} */
  function _postpone(data, disabled) {
    if (!Array.isArray(data.debts)) return null;
    const perimeter = new Set((data.projecao || []).map(Cenario.eventKey));
    const installments = _installmentIds(data);
    const next = Cenario.schedulableEvents(data).find((/** @type {any} */ row) => row.amount < 0
      && !row.overdue && row.date >= data.asOf && perimeter.has(Cenario.eventKey(row))
      && !installments.has(row.id) && !disabled.has(row.catId));
    if (!next) return null;
    return { id: 'postpone', type: 'event', note: 'postpone',
      fields: { event: Cenario.eventKey(next), date: _addDays(next.date, POSTPONE_DAYS) } };
  }

  /** @param {any} data @returns {Example|null} */
  function _payoff(data) {
    const [smallest] = (data.debts || [])
      .filter((/** @type {any} */ d) => Number.isFinite(d.balance) && d.balance > 0)
      .sort((/** @type {any} */ a, /** @type {any} */ b) => a.balance - b.balance
        || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (!smallest) return null;
    return { id: 'payoff', type: 'debt', note: 'payoff', fields: { debt: smallest.id,
      effect: 'payoff', amount: Cenario.amountText(smallest.balance) } };
  }

  /** Só os exemplos que o orçamento sustenta, na ordem do painel.
   * @param {any} data @param {Set<string>} [disabled] categorias fora do cenário
   * @returns {Example[]} */
  function build(data, disabled = new Set()) {
    return /** @type {Example[]} */ (
      [_spend(data, disabled), _postpone(data, disabled), _payoff(data)].filter(Boolean));
  }

  return { build };
}));
