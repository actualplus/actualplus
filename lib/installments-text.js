/* Textos e mês de fatura do parcelamento, compartilhados pelo servidor e pelo navegador. */
(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).InstallmentText = api;
}(function () {
  'use strict';
  const messages = {
  "filter": "Parceladas",
  "invalidValue": "Valor inválido.",
  "invalidCategory": "Categoria inválida.",
  "invalidPayee": "Favorecido inválido.",
  "conflictingCategories": "Escolha a mesma categoria para todas as parcelas desta compra.",
  "label": "Parcela {{number}} de {{total}}",
  "unknownLabel": "Compra em {{total}} parcelas",
  "unknownTotalLabel": "Compra parcelada",
  "unknownCoverage": "Quantidade de parcelas não informada",
  "purchaseDate": "Compra em {{date}}",
  "purchaseTotal": "Total informado: {{amount}}",
  "billDue": "Fatura com vencimento em {{date}}",
  "billMonth": "Fatura projetada para {{month}}",
  "coverage": "{{known}} de {{total}} parcelas identificadas",
  "ambiguous": "Não foi possível identificar todas as parcelas desta compra.",
  "editAll": "Editar categoria, favorecido ou descrição altera as {{count}} parcelas desta compra.",
  "edited": "{{count}} parcelas alteradas.",
  "syncPending": "{{count}} parcelas alteradas. Sincronização pendente.",
  "futureTitle": "Parcelas futuras",
  "futureNote": "Parcelas já lançadas pelo banco em contas do orçamento em BRL.",
  "futureTimingNote": "Data depois de hoje ou fatura de um mês seguinte.",
  "futureMonthNote": "Mês da fatura quando informado pelo banco; senão, mês do lançamento.",
  "futureMissingNote": "Parcelas que o banco ainda não enviou ficam fora.",
  "billMonthHeader": "Mês",
  "countHeader": "Parcelas",
  "amountHeader": "Valor",
  "total": "Total",
  "unavailable": "Não foi possível consultar as parcelas futuras.",
  "locked": "Uma parcela vinculada não pode ser editada. Altere no Actual.",
  "changed": "As parcelas mudaram. Atualize a página antes de editar.",
  "pagesAria": "Páginas das parcelas futuras por mês",
  "previous": "Anterior",
  "next": "Próxima",
  "pageStatus": "{{from}}–{{to}} de {{total}}",
  "showAll": "Mostrar todas (mais {{rest}})"
};

  function t(key, values = {}) {
    const name = String(key).replace(/^installments:/, '');
    const plural = values.count === 1 ? '_one' : '_other';
    const text = messages[name + plural] || messages[name] || name;
    return text.replace(/\{\{(\w+)\}\}/g, (_, value) => String(values[value] ?? ''));
  }

  /** Mês da fatura de uma parcela: vencimento da fatura fechada, depois o mês
   * previsto pelo banco e, sem nenhum dos dois, o mês do razão. A Projeção
   * agrupa e o extrato filtra pela MESMA regra.
   * @param {{billDueDate?: string|null, billMonth?: string|null}} installment
   * @param {string} date data do razão (YYYY-MM-DD) */
  function billMonthOf(installment, date) {
    return installment.billDueDate?.slice(0, 7) || installment.billMonth || String(date).slice(0, 7);
  }

  return { t, billMonthOf };
}));
