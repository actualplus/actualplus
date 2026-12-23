'use strict';
// @ts-check
// pluggy-links.js — qual conta do orçamento corresponde a qual conta da Pluggy.
// Domínio puro, sem I/O. O vínculo gravado no Actual+ (`pluggy.vinculos`, mapa conta
// Pluggy → conta do orçamento) vale primeiro; o vínculo do Actual (`account_id` com
// `account_sync_source = 'pluggyai'`) é a reserva para quem ainda não vinculou. As
// leituras complementares (saldo, faturas, dívidas, investimentos) usam o resultado
// daqui; nada escreve no Actual.

/**
 * Mapa só com entradas válidas (id Pluggy → id do orçamento, ambos texto não vazio).
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function normalizeVinculos(value) {
  /** @type {Record<string, string>} */
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [pluggyId, budgetId] of Object.entries(value)) {
    if (pluggyId && typeof budgetId === 'string' && budgetId) result[pluggyId] = budgetId;
  }
  return result;
}

/**
 * Ligações efetivas das contas abertas do orçamento. Por conta do orçamento, o vínculo
 * do Actual+ substitui o do Actual; vínculo para conta ausente ou fechada é ignorado.
 * Conta Pluggy vinculada no Actual+ a uma conta aberta não volta pelo vínculo do Actual.
 * @param {Array<{id:string, name:string, syncSource?:string|null, pluggyAccountId?:string|null}>} openAccounts
 * @param {Record<string, string>} vinculos
 * @returns {Array<{id:string, name:string, pluggyId:string, origin:'actualplus'|'actual'}>}
 */
function mergeLinks(openAccounts, vinculos) {
  const open = new Set(openAccounts.map(account => account.id));
  const ownByBudget = new Map();
  const assigned = new Set();
  for (const [pluggyId, budgetId] of Object.entries(normalizeVinculos(vinculos))) {
    if (open.has(budgetId)) assigned.add(pluggyId);
    if (!ownByBudget.has(budgetId)) ownByBudget.set(budgetId, pluggyId);
  }
  /** @type {Array<{id:string, name:string, pluggyId:string, origin:'actualplus'|'actual'}>} */
  const links = [];
  for (const account of openAccounts) {
    const own = ownByBudget.get(account.id);
    if (own) { links.push({ id: account.id, name: account.name, pluggyId: own, origin: 'actualplus' }); continue; }
    if (account.syncSource === 'pluggyai' && account.pluggyAccountId && !assigned.has(account.pluggyAccountId)) {
      links.push({ id: account.id, name: account.name, pluggyId: account.pluggyAccountId, origin: 'actual' });
    }
  }
  return links.sort((a, b) => a.name.localeCompare(b.name));
}

/** @param {string} text @returns {string} */
function _fold(text) {
  return String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/** @param {'BANK'|'CREDIT'|string} type @returns {'bank'|'credit-card'|'unknown'} */
function _kindOf(type) {
  return type === 'BANK' ? 'bank' : type === 'CREDIT' ? 'credit-card' : 'unknown';
}

/**
 * Candidata única do orçamento para uma conta Pluggy, por instituição + tipo + final.
 * @param {{institution:string, type:string, last4?:string|null}} account
 * @param {Array<{id:string, name:string, kind:string}>} budget
 * @returns {string|null}
 */
function _heuristicMatch(account, budget) {
  const institution = _fold(account.institution);
  if (!institution) return null;
  const kind = _kindOf(account.type);
  let candidates = budget.filter(b => _fold(b.name).includes(institution));
  candidates = candidates.filter(b => b.kind === 'unknown' || kind === 'unknown' || b.kind === kind);
  if (candidates.length > 1 && account.last4) {
    candidates = candidates.filter(b => b.name.includes(String(account.last4)));
  }
  return candidates.length === 1 && candidates[0] ? candidates[0].id : null;
}

/**
 * Sugestão por conta Pluggy: vínculo já gravado no Actual+, o do Actual ou a heurística.
 * É só sugestão (o usuário confirma). Uma conta do orçamento nunca é sugerida a duas
 * contas Pluggy: o empate fica sem sugestão.
 * @param {{
 *   pluggyAccounts: Array<{id:string, institution:string, type:string, last4?:string|null}>,
 *   budgetAccounts: Array<{id:string, name:string, kind:string}>,
 *   vinculos: Record<string, string>,
 *   actualLinks: Array<{id:string, pluggyId:string}>,
 * }} input
 * @returns {Record<string, {budgetAccountId:string, origin:'saved'|'actual'|'heuristic'}>}
 */
function suggestLinks({ pluggyAccounts, budgetAccounts, vinculos, actualLinks }) {
  const saved = normalizeVinculos(vinculos);
  const actualByPluggy = new Map(actualLinks.map(l => [l.pluggyId, l.id]));
  const known = new Set(budgetAccounts.map(b => b.id));
  /** @type {Record<string, {budgetAccountId:string, origin:'saved'|'actual'|'heuristic'}>} */
  const result = {};
  /** @type {Map<string, string[]>} */
  const heuristicByBudget = new Map();
  for (const account of pluggyAccounts) {
    const own = saved[account.id];
    const fromActual = actualByPluggy.get(account.id);
    if (own && known.has(own)) result[account.id] = { budgetAccountId: own, origin: 'saved' };
    else if (fromActual && known.has(fromActual)) result[account.id] = { budgetAccountId: fromActual, origin: 'actual' };
    else {
      const match = _heuristicMatch(account, budgetAccounts);
      if (match) heuristicByBudget.set(match, [...(heuristicByBudget.get(match) ?? []), account.id]);
    }
  }
  const taken = new Set(Object.values(result).map(s => s.budgetAccountId));
  for (const [budgetId, pluggyIds] of heuristicByBudget) {
    const [only] = pluggyIds;
    if (pluggyIds.length === 1 && only && !taken.has(budgetId)) {
      result[only] = { budgetAccountId: budgetId, origin: 'heuristic' };
    }
  }
  return result;
}

/**
 * Contas do orçamento ligadas a mais de uma conta Pluggy.
 * @param {Record<string, string>} vinculos
 * @returns {Array<{budgetAccountId:string, pluggyIds:string[]}>}
 */
function findConflicts(vinculos) {
  /** @type {Map<string, string[]>} */
  const byBudget = new Map();
  for (const [pluggyId, budgetId] of Object.entries(normalizeVinculos(vinculos))) {
    byBudget.set(budgetId, [...(byBudget.get(budgetId) ?? []), pluggyId]);
  }
  return [...byBudget].filter(([, ids]) => ids.length > 1).map(([budgetAccountId, pluggyIds]) => ({ budgetAccountId, pluggyIds }));
}

module.exports = { normalizeVinculos, mergeLinks, suggestLinks, findConflicts };
