'use strict';
// Reproduz o caminho real até `transactions.raw_synced_data` no Actual 26.10.0:
// o pluggy-sdk revive instantes ISO completos como `Date`
// (`deserializeJSONWithDates`) e o handler `app-pluggyai.js` achata o objeto
// com `flattenObject`, que percorre o `Date` como objeto vazio — a chave some.
// Fixture que escreve `creditCardMetadata.purchaseDate` à mão testa um payload
// que a produção não grava.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function flattenObject(obj, prefix = '') {
  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (value === null) continue;
    if (typeof value === 'object' && !Array.isArray(value)) Object.assign(result, flattenObject(value, name));
    else result[name] = value;
  }
  return result;
}

/** Transação de cartão da API (formato JSON da Pluggy) → `raw_synced_data`.
 * @param {Record<string, any>} transaction */
function importedPayload(transaction) {
  const trans = JSON.parse(JSON.stringify(transaction),
    (_key, value) => typeof value === 'string' && ISO_DATE.test(value) ? new Date(value) : value);
  const originalDate = trans.date.toISOString().split('T')[0];
  delete trans.amount;
  return { ...flattenObject(trans), transactionId: trans.id, originalDate };
}

module.exports = { importedPayload };
