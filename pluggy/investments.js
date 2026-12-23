'use strict';
// @ts-check
// pluggy/investments.js — posições de investimento por item, API oficial da
// Pluggy. `pluggy/extract.js` já chama /investments?itemId= hoje, mas só para
// arquivar o JSON bruto em openfinance/ — nenhum código normaliza os campos.
// Ao contrário de Loans/Bills/Consents, este cliente só é chamado para itens
// que alguma conta em contas[] referencia via investimentoItemIds — não há
// consumidor para investimento sem vínculo (ver spec P3, "Cliente").
//
// Nomes de campo verificados em 26/08/2026 (leitura só-leitura, sem
// persistir, sem gastar cota Open Finance) contra os cinco itens de
// produção com investimento: `balance`, `amountWithdrawal`, `dueDate`,
// `rate`, `quantity`, `type`/`subtype` batem com `normalizeInvestment`
// (actual/investments.js). A única divergência real era `gracePeriodDate`
// (não `gracePeriod`/`gracePeriodEnd`), corrigida lá. `type:
// 'TOTAL_WITHDRAWAL'` não apareceu nas 90 posições observadas (só
// FIXED_INCOME/EQUITY) — filtro mantido por ser comportamento documentado da
// Pluggy no roadmap, mas o valor exato do enum segue sem confirmação direta
// nesta conta. `envelope.totalPages` ficou em 1 até 43 posições no mesmo
// item — sem evidência de que paginação seja necessária aqui.

const { _ensureApiKey, _apiGet } = require('./api.js');

/**
 * @param {string} itemId
 * @param {{timeoutMs?:number, noRetry?:boolean}} [options] repassado à leitura HTTP
 * @returns {Promise<any[]>}
 */
async function fetchItemInvestments(itemId, options = {}) {
  const apiKey = await _ensureApiKey();
  const resp = await _apiGet(apiKey, `/investments?itemId=${encodeURIComponent(itemId)}`, options);
  return (resp && Array.isArray(resp.results)) ? resp.results : [];
}

module.exports = { fetchItemInvestments };
