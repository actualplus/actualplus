/* cenario-alternativas.js — até três listas de mudanças independentes do cenário
 * da Projeção e qual delas está ativa. Sem DOM nem cálculo: cada lista é
 * aplicada sozinha sobre a situação atual por `CenarioModel`. */
// @ts-check
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).CenarioAlternativas = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** A letra identifica a alternativa (e a cor) enquanto ela existir. */
  const LETTERS = ['a', 'b', 'c'];
  const NAME_MAX = 40;

  /** @typedef {{id: string, letter: string, name: string|null, ops: any[]}} Alternative
   * `name` nulo é o nome padrão, escrito pela tela no idioma do usuário. */
  /** @typedef {{list: Alternative[], activeId: string|null, seq: number}} State */

  /** @returns {State} */
  function create() {
    return { list: [], activeId: null, seq: 0 };
  }

  /** @param {State} state */
  function active(state) {
    return state.list.find(item => item.id === state.activeId) || null;
  }

  /** @param {State} state */
  function activeOps(state) {
    const current = active(state);
    return current ? current.ops : [];
  }

  /** @param {State} state */
  function isFull(state) {
    return state.list.length >= LETTERS.length;
  }

  /** Nova alternativa na primeira letra livre, já ativa. Cheio: o mesmo estado.
   * @param {State} state @param {any[]} [ops] @returns {State} */
  function add(state, ops = []) {
    if (isFull(state)) return state;
    const letter = /** @type {string} */ (LETTERS.find(l => !state.list.some(item => item.letter === l)));
    const seq = state.seq + 1;
    const item = { id: `alt${seq}`, letter, name: null, ops };
    const list = [...state.list, item].sort((a, b) => a.letter.localeCompare(b.letter));
    return { list, activeId: item.id, seq };
  }

  /** @param {State} state @param {Partial<Alternative>} change @returns {State} */
  function _updateActive(state, change) {
    if (!active(state)) return state;
    return { ...state, list: state.list.map(item => item.id === state.activeId ? { ...item, ...change } : item) };
  }

  /** Mudanças da ativa; sem nenhuma alternativa, a primeira mudança cria a A.
   * @param {State} state @param {any[]} ops @returns {State} */
  function setOps(state, ops) {
    if (active(state)) return _updateActive(state, { ops });
    return ops.length ? add(state, ops) : state;
  }

  /** @param {State} state @returns {State} */
  function duplicate(state) {
    const current = active(state);
    return current ? add(state, current.ops.map(op => ({ ...op }))) : state;
  }

  /** @param {State} state @param {string} id @returns {State} */
  function select(state, id) {
    return state.list.some(item => item.id === id) ? { ...state, activeId: id } : state;
  }

  /** Exclui a ativa; passa a valer a que ocupou o lugar, ou a anterior.
   * @param {State} state @returns {State} */
  function remove(state) {
    const at = state.list.findIndex(item => item.id === state.activeId);
    if (at < 0) return state;
    const list = state.list.filter((_, i) => i !== at);
    const next = list[at] || list[at - 1];
    return { ...state, list, activeId: next ? next.id : null };
  }

  /** Vazio volta ao nome padrão. O corte é por caractere, para não partir emoji.
   * @param {State} state @param {string} text @returns {State} */
  function rename(state, text) {
    const name = [...text.trim()].slice(0, NAME_MAX).join('').trim();
    return _updateActive(state, { name: name || null });
  }

  /** O alvo que só aceita uma mudança: o agendamento, a dívida ou a quitação do
   * consignado. Nulo quando a operação sempre se soma. @param {any} op */
  function _target(op) {
    if (op.type === 'event') return `event:${op.scheduleId}@${op.originalDueDate}`;
    if (op.type === 'debt') return `debt:${op.debtId}`;
    return op.type === 'payroll' && op.kind === 'payoff' ? `payoff:${op.codigo}` : null;
  }

  /** A lista com a operação nova, que substitui a anterior do mesmo alvo.
   * @param {any[]} ops @param {any} op */
  function withOperation(ops, op) {
    const target = _target(op);
    return ops.filter(other => !target || _target(other) !== target).concat(op);
  }

  return { NAME_MAX, create, active, activeOps, isFull, add, setOps, duplicate, select, remove, rename,
    withOperation };
}));
