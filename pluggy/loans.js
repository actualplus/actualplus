'use strict';
// @ts-check
// pluggy/loans.js — contratos de crédito ativos por item, API oficial da
// Pluggy. Greenfield: nenhum cliente lê /loans hoje.
//
// A forma do payload de `GET /loans?itemId=` usada aqui é coberta por fixtures
// sintéticos; exemplos simplificados da API podem omitir estes detalhes:
//   - `id` é o UUID do recurso na Pluggy; o código regulatório do contrato
//     vem em `ipocCode` (não `ipoc`);
//   - `outstandingBalance` NÃO existe no nível raiz — o saldo mora em
//     `payments.contractOutstandingBalance`;
//   - parcelas moram em `installments.{totalNumberOfInstallments,
//     paidInstallments,contractRemainingNumber,pastDueInstallments}`, não em
//     campos soltos;
//   - não existe `interestRate` solto — a taxa vem em `interestRates[0]`
//     (`preFixedRate`/`postFixedRate`, array porque um contrato pode ter mais
//     de uma taxa componente);
//   - `contractAmount`, `CET`, `type`, `contractDate`, `dueDate` batem com a
//     forma assumida, sem ajuste.
// `actual/loans.js` (`normalizeLoan`) lê pelos nomes reais acima.

const { _ensureApiKey, _apiGet } = require('./api.js');

/** @param {string} itemId @returns {Promise<any[]>} */
async function fetchItemLoans(itemId) {
  const apiKey = await _ensureApiKey();
  const resp = await _apiGet(apiKey, `/loans?itemId=${encodeURIComponent(itemId)}`);
  return (resp && Array.isArray(resp.results)) ? resp.results : [];
}

module.exports = { fetchItemLoans };
