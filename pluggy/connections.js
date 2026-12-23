'use strict';
// @ts-check
// Comparador aproximado entre nome de instituição/conexão e rótulos de conta.
// Era usado pelo runner do Meu Pluggy e continua sendo consumido pelas
// sugestões de vínculo de empréstimos e investimentos.

/**
 * @param {string} connectorName
 * @param {Set<string>} connectionSet
 * @returns {boolean}
 */
function _connectorMatches(connectorName, connectionSet) {
  if (connectionSet.size === 0) return true;
  const lower = connectorName.toLowerCase();
  for (const name of connectionSet) {
    const lowerName = name.toLowerCase();
    if (lower.includes(lowerName) || lowerName.includes(lower)) return true;
    const nameWords = lowerName.split(/\s+/);
    const connWords = lower.split(/\s+/);
    if (nameWords.some(nw => connWords.includes(nw))) return true;
    const nameInit = nameWords.map(w => w[0]).join('');
    const connInit = connWords.map(w => w[0]).join('');
    if (nameInit && connInit && (nameInit === connInit || nameInit.includes(connInit) || connInit.includes(nameInit))) return true;
  }
  return false;
}

module.exports = { _connectorMatches };
