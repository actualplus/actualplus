'use strict';
// Página de detalhe sintética no formato real (blocos `data-component`, linhas `od-line-item-row`, NBSP,
// ícone separador na data). ID, produto e valores são inventados.

const DETAIL_ID = '000-0000000-0000000';
const DETAIL_ASIN = 'B0FAKEITEM';
const DETAIL_TITLE = 'Garrafa térmica fictícia 1 L';

const NAV = `<header id="nav-main"><a href="/gp/css/homepage.html">Sua conta</a><span>Total</span><span>R$&nbsp;999,99</span></header>
  <script>window.ue_ctx = {"orderId":"111-9999999-8888888","total":"R$ 999,99"};</script>
  <style>.a-row { margin: 0 }</style>`;

const line = (label, value, sign = '') => `<div class="a-row od-line-item-row"><div class="a-column a-span7 od-line-item-row-label"><span class="a-size-base"><span>${label}</span></span></div><div class="a-column a-span5 od-line-item-row-content a-span-last"><span class="a-size-base">${sign}R$&nbsp;${value}</span></div></div>`;

/** @param {{id?: string, installments?: string, promotion?: boolean, grandTotal?: boolean}} [opts] `installments`: conteúdo de paidInInstallmentsInformation; `promotion`/`grandTotal`: false omite a linha */
function realDetailPage(opts = {}) {
  const id = opts.id ?? DETAIL_ID;
  return `<html><head><link rel="stylesheet" href="/x.css"></head><body>${NAV}
  <div id="a-page"><div data-component="orderDetailsTitle"><h1>Detalhes do pedido</h1></div>
  <div class="" data-component="orderIdLabel"><span>Nº do pedido</span></div> <div class="" data-component="orderId"> <span>${id}</span> </div>
  <div class="" data-component="orderDateLabel"> <span>Pedido realizado</span> </div> <div class="" data-component="orderDate"> <span>4 de novembro de 2026 <i class="a-icon a-icon-text-separator" role="presentation"></i></span> </div>
  <div data-component="orderSummary"><a href="/gp/css/summary/print.html?orderID=${id}">Imprimir fatura</a></div>
  <div data-component="aapiPaymentMethods"><span>Pagamento</span></div>
  <div data-component="chargeSummary"><div class="a-box-inner">
    ${line('Subtotal do(s) item(ns):', '100,00')}${line('Frete e manuseio:', '0,00')}${line('Total:', '100,00')}
    ${opts.promotion === false ? '' : line('Promoção aplicada:', '10,00', '-')}${opts.grandTotal === false ? '' : line('Total geral:', '90,00')}
  </div></div>
  <div data-component="orderCard"><div data-component="purchasedItems"><div data-component="itemTitle"><a href="/dp/${DETAIL_ASIN}?ref_=ppx"><span>${DETAIL_TITLE}</span></a></div>
    <div data-component="unitPrice"><span class="a-price"><span class="a-offscreen">R$100,00</span></span></div>
    <div data-component="paidInInstallmentsInformation">${opts.installments ?? ''}</div></div></div>
  <footer><a href="/gp/help">Ajuda</a><a href="/pay/history?orderIds=${id}">Histórico de pagamentos</a></footer></div></body></html>`;
}

module.exports = { DETAIL_ID, DETAIL_ASIN, DETAIL_TITLE, realDetailPage };
