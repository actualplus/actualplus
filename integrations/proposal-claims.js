// @ts-check
'use strict';
// Avaliador puro das reivindicações pendentes entre fontes. Uma reivindicação é `(fonte, proposta, vaga, lançamento)`;
// um lançamento reivindicado por mais de uma proposta é disputado e nunca é pré-selecionado. No grupo, as linhas
// cobrem várias vagas reais, mas formam uma única proposta: o lançamento compartilhado não disputa consigo mesmo.

/** @typedef {{orderId: string, slot: string, transactionId: string, groupKey?: string}} ClaimRow */

/** @param {string} source @param {string} proposalId @param {string} slot */
const slotKey = (source, proposalId, slot) => JSON.stringify([source, proposalId, slot]);

/** Identidade de apresentação: o grupo pela chave canônica; o pedido individual por si mesmo.
 * @param {ClaimRow} row */
const proposalOf = row => row.groupKey || row.orderId;

/** Vaga de apresentação: o grupo tem uma só; o pedido individual mantém a vaga real.
 * @param {ClaimRow} row */
const displaySlot = row => (row.groupKey ? 'group' : row.slot);

/** @param {Array<{source: string, rows: ClaimRow[]}>} groups linhas pendentes de cada fonte (só `pendente` conta)
 * @returns {{pick: (source: string, proposalId: string, slot: string) => string|null,
 * proposalEligible: (source: string, proposalId: string) => boolean,
 * orderEligible: (source: string, proposalId: string) => boolean,
 * isContested: (transactionId: string) => boolean}} */
function evaluateClaims(groups) {
  /** @type {Map<string, Set<string>>} lançamento -> vagas de apresentação que o reivindicam */
  const claimants = new Map();
  /** @type {Map<string, Set<string>>} vaga de apresentação -> lançamentos candidatos */
  const candidates = new Map();
  /** @type {Map<string, Set<string>>} proposta -> vagas de apresentação */
  const proposals = new Map();
  for (const { source, rows } of groups) {
    for (const row of rows) {
      const proposal = proposalOf(row);
      const key = slotKey(source, proposal, displaySlot(row));
      add(claimants, row.transactionId, key);
      add(candidates, key, row.transactionId);
      add(proposals, JSON.stringify([source, proposal]), key);
    }
  }
  /** @type {(transactionId: string) => boolean} */
  const isContested = transactionId => (claimants.get(transactionId)?.size ?? 0) > 1;
  /** @type {(source: string, proposalId: string, slot: string) => string|null} */
  const pick = (source, proposalId, slot) => {
    const ids = candidates.get(slotKey(source, proposalId, slot));
    if (!ids || ids.size !== 1) return null;
    const [only] = ids;
    return isContested(only) ? null : only;
  };
  /** @type {(source: string, proposalId: string) => boolean} */
  const proposalEligible = (source, proposalId) => {
    const slots = proposals.get(JSON.stringify([source, proposalId]));
    if (!slots?.size) return false;
    for (const key of slots) {
      const [, , slot] = JSON.parse(key);
      if (!pick(source, proposalId, slot)) return false;
    }
    return true;
  };
  return { pick, proposalEligible, orderEligible: proposalEligible, isContested };
}

/** @param {Map<string, Set<string>>} map @param {string} key @param {string} value */
function add(map, key, value) {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}

module.exports = { evaluateClaims };
