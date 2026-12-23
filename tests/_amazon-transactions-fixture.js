'use strict';
// Página "Seus pagamentos" sintética: só a estrutura relevante, com valores e IDs inventados.

const ORDER = {
  retail: '702-0000000-0000001',
  refund: '702-0000000-0000002',
  amex: '702-0000000-0000003',
  pix: '702-0000000-0000004',
  two: '702-0000000-0000005',
};

const REFUND_VALUE = '+R$&nbsp;44,99';

/** @param {{method?: string, amount?: string, refund?: boolean, orderId?: string,
 * merchant?: string, linkText?: string}} [line] */
function line(line = {}) {
  const method = line.method ?? 'Visa ****1234';
  const amount = line.amount ?? '-R$ 153,27';
  const refund = line.refund ?? false;
  const orderId = line.orderId ?? (refund ? ORDER.refund : ORDER.retail);
  const merchant = line.merchant ?? (refund ? 'AmazonBRMarketplace' : 'Amazon BR Retail');
  const valueClass = refund ? 'a-size-base-plus a-color-success a-text-bold' : 'a-size-base-plus a-text-bold';
  const linkText = line.linkText ?? `${refund ? 'Reembolso: ' : ''}Número do pedido ${orderId}`;
  return `<div class="a-section a-spacing-base apx-transactions-line-item-component-container">
    <div class="a-row pmts-portal-component"><div class="a-column a-span9"><span class="a-size-base a-text-bold">${method}</span></div>
      <div class="a-column a-span3 a-text-right a-span-last"><span class="${valueClass}">${amount}</span></div></div>
    <div class="a-section a-spacing-none a-spacing-top-mini pmts-portal-component"><div class="a-row"><div class="a-column a-span12">
      <a class="a-link-normal" href="https://www.amazon.com.br/gp/css/summary/edit.html?orderID=${orderId}">${linkText}</a></div></div></div>
    <div class="a-section a-spacing-none a-spacing-top-mini pmts-portal-component"><div class="a-row"><div class="a-column a-span12"><span class="a-size-base">${merchant}</span></div></div></div>
  </div>`;
}

/** @param {{date: string, lines?: string[]}} group */
function dateGroup(group) {
  return `<div class="a-section a-spacing-base a-padding-base apx-transaction-date-container pmts-portal-component"><span>${group.date}</span></div>
    <div class="a-section a-spacing-base pmts-portal-component">${(group.lines ?? []).join('\n')}</div>`;
}

const NEXT = (key, previousDisabled = false) => `<form method="post" action="https://www.amazon.com.br:443/cpe/yourpayments/transactions">
  <input type="hidden" name="ppw-widgetState" value="STATE-${key}&amp;TOKEN">
  ${previousDisabled ? '' : `<input name='ppw-widgetEvent:DefaultPreviousPageNavigationEvent:{&quot;previousPageKey&quot;:&quot;PREV-${key}&quot;}' type="submit" value="Página anterior">`}
  <input name='ppw-widgetEvent:DefaultNextPageNavigationEvent:{&quot;nextPageKey&quot;:&quot;${key}&quot;}' type="submit" value="Próxima">
</form>`;

const PREVIOUS_DISABLED = `<form method="post" action="https://www.amazon.com.br:443/cpe/yourpayments/transactions">
  <input name='ppw-widgetEvent:DefaultPreviousPageNavigationEvent:{&quot;previousPageKey&quot;:&quot;PREV&quot;}' type="submit" value="Página anterior" disabled>
</form>`;

/** @param {{groups?: Array<{date: string, lines?: string[]}>, section?: string, next?: string|null,
 * previousDisabled?: boolean, title?: string, form?: boolean}} [options] */
function page(options = {}) {
  const groups = options.groups ?? [{ date: '4 de novembro de 2026', lines: [line()] }];
  const section = options.section === undefined ? 'Concluído' : options.section;
  const head = section ? `<div class="a-box-inner a-padding-base"><span class="a-size-base a-text-bold">${section}</span></div>` : '';
  const pagination = options.form === false ? '' : options.next ? NEXT(options.next, options.previousDisabled ?? true)
    : (options.previousDisabled === false ? PREVIOUS_DISABLED.replace(' disabled>', '>') : PREVIOUS_DISABLED);
  return `<html><head><title>${options.title ?? 'Seus pagamentos'}</title></head><body>
    ${head}${groups.map(dateGroup).join('\n')}${pagination}</body></html>`;
}

/** Duas cobranças no mesmo pedido (entregas separadas). */
const TWO_CHARGES = page({ groups: [{ date: '3 de novembro de 2026', lines: [
  line({ amount: '-R$ 50,00', orderId: ORDER.two }),
  line({ amount: '-R$ 9,90', orderId: ORDER.two }),
] }] });

module.exports = { ORDER, REFUND_VALUE, line, page, NEXT, PREVIOUS_DISABLED, TWO_CHARGES };
