'use strict';
// @ts-check
// Partes de um agendamento cuja regra divide o pagamento. A aritmética é a de
// `execActions`/`execSplitActions` do Actual: ações sem `splitIndex` valem para o pai; cada
// filho herda a categoria do pai e o favorecido do filho anterior; `fixed-amount` grava o valor
// com sinal, `fixed-percent` incide sobre o que sobra dos fixos e `remainder` fecha a diferença.

/** @typedef {{amount: number, categoryId: string|null, payeeId: string|null}} SplitPart */

/** @param {any} actionsRaw JSON ou lista de ações da regra @returns {any[]} */
function _actions(actionsRaw) {
  if (Array.isArray(actionsRaw)) return actionsRaw;
  try {
    const parsed = JSON.parse(actionsRaw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

const _splitIndex = action => Number(action?.options?.splitIndex) || 0;

/** A regra divide o pagamento? Valor por fórmula não é reproduzível aqui: conta como não dividido.
 * @param {any} actionsRaw */
function hasSplit(actionsRaw) {
  const actions = _actions(actionsRaw);
  return actions.some(action => _splitIndex(action) > 0)
    && !actions.some(action => action?.op === 'set-split-amount' && action.options?.method === 'formula');
}

/** @param {{categoryId: string|null, payeeId: string|null}} target @param {any} action */
function _applySet(target, action) {
  if (action?.op !== 'set') return;
  if (action.field === 'category') target.categoryId = action.value ?? null;
  if (action.field === 'payee') target.payeeId = action.value ?? null;
}

/** Filhos com categoria e favorecido, na ordem em que o Actual os cria.
 * @param {any[]} actions @param {{categoryId: string|null, payeeId: string|null}} parent */
function _children(actions, parent) {
  /** @type {SplitPart[]} */
  const children = [];
  for (const action of actions) {
    const index = _splitIndex(action);
    if (!index) continue;
    while (children.length < index) {
      children.push({ amount: 0, categoryId: parent.categoryId,
        payeeId: children.at(-1)?.payeeId ?? parent.payeeId });
    }
    _applySet(children[index - 1], action);
    if (action.op === 'set-split-amount' && action.options.method === 'fixed-amount') {
      children[index - 1].amount = Number(action.value) || 0;
    }
  }
  return children;
}

/** Percentuais e restos sobre os filhos já com os valores fixos.
 * @param {any[]} actions @param {SplitPart[]} children @param {number} total */
function _distribute(actions, children, total) {
  const remaining = () => total - children.reduce((sum, child) => sum + child.amount, 0);
  const byMethod = method => actions.filter(action => action?.op === 'set-split-amount'
    && _splitIndex(action) > 0 && action.options.method === method);
  const afterFixed = remaining();
  for (const action of byMethod('fixed-percent')) {
    children[_splitIndex(action) - 1].amount = Math.round(afterFixed * (Number(action.value) / 100));
  }
  const rest = byMethod('remainder');
  if (!rest.length) return;
  const share = Math.round(remaining() / rest.length);
  for (const action of rest) children[_splitIndex(action) - 1].amount = share;
  children[Math.max(...rest.map(_splitIndex)) - 1].amount += remaining();
}

/** Primeira ação `set category`: a categoria do agendamento não dividido. @param {any[]} actions */
function _firstCategory(actions) {
  return actions.find(action => action?.op === 'set' && action.field === 'category')?.value ?? null;
}

/**
 * Partes do agendamento para um valor. Sem split é uma parte só (a primeira categoria e o
 * favorecido do agendamento). A soma das partes é sempre o valor: o que a regra não distribui
 * fica numa parte com a categoria do pai.
 * @param {any} actionsRaw @param {number} amount centavos com sinal
 * @param {{payeeId?: string|null, isTransferPayee?: (payeeId: string) => boolean}} [context]
 * @returns {Array<SplitPart & {transfer: boolean}>}
 */
function scheduleParts(actionsRaw, amount, { payeeId = null, isTransferPayee = () => false } = {}) {
  const actions = _actions(actionsRaw);
  const flag = part => ({ ...part, transfer: Boolean(part.payeeId && isTransferPayee(part.payeeId)) });
  const single = () => [flag({ amount, categoryId: _firstCategory(actions), payeeId })];
  if (!hasSplit(actions)) return single();
  const parent = { categoryId: null, payeeId };
  for (const action of actions) if (!_splitIndex(action)) _applySet(parent, action);
  const children = _children(actions, parent);
  _distribute(actions, children, amount);
  const leftover = amount - children.reduce((sum, child) => sum + child.amount, 0);
  if (leftover) children.push({ amount: leftover, ...parent });
  const parts = children.filter(child => child.amount !== 0).map(flag);
  return parts.length ? parts : single();
}

/** Categorias que o agendamento grava, independentemente do valor. @param {any} actionsRaw */
function scheduleCategoryIds(actionsRaw) {
  const actions = _actions(actionsRaw);
  if (!hasSplit(actions)) return [_firstCategory(actions)].filter(Boolean);
  const parent = { categoryId: null, payeeId: null };
  for (const action of actions) if (!_splitIndex(action)) _applySet(parent, action);
  return [...new Set(_children(actions, parent).map(child => child.categoryId))].filter(Boolean);
}

/** A parte que representa a linha do pai: a de maior valor entre as que não são transferência.
 * @template {{amount: number}} P @param {P[]} parts @param {(part: P) => boolean} isTransfer @returns {P} */
function mainPart(parts, isTransfer) {
  const operating = parts.filter(part => !isTransfer(part));
  return (operating.length ? operating : parts)
    .reduce((best, part) => (Math.abs(part.amount) > Math.abs(best.amount) ? part : best));
}

module.exports = { hasSplit, scheduleParts, scheduleCategoryIds, mainPart };
