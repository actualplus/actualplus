// @ts-check
'use strict';

// O SDK retorna splits com filhos em parent.subtransactions (não top-level).
// Expande de forma que cada filho substitui o pai no array resultante.
function flattenTransactions(txns, accountName) {
  const result = [];
  for (const t of txns) {
    if (t.is_parent) {
      for (const sub of (t.subtransactions || [])) {
        result.push(accountName ? { ...sub, accountName } : sub);
      }
    } else {
      result.push(accountName ? { ...t, accountName } : t);
    }
  }
  return result;
}

module.exports = { flattenTransactions };
