'use strict';
// HTML sintético: reproduz só a estrutura relevante. IDs, produtos e valores são inventados.

const IDS = ['702-1111111-2222222', '702-3333333-4444444', '702-5555555-6666666'];

/** Recomendações e ruído que nunca pertencem ao pedido. */
const NOISE = `
  <script>var cfg = {"orderId":"111-9999999-8888888","slot":"amzn1.yourorders.order-card.111-9999999-8888888"};</script>
  <!-- <div data-csa-c-slot-id="amzn1.yourorders.order-card.222-0000000-1111111"></div> -->
  <a href="/your-orders/order-details?orderID=333-0000000-1111111">Pedido recomendado</a>
  <div id="rec"><a href="/dp/B0RECOMEND1">Produto recomendado</a><span>Total</span><span>R$ 999,99</span>
  <span>3 x R$ 333,33</span></div>`;

/** @param {string[]} ids @param {{next?: number|null, noise?: boolean, dates?: Record<string, string>,
 * label?: string, contents?: Record<string, string>}} [opts] `dates`: texto do cartão por ID; `label`: rótulo da data (padrão "Pedido realizado") */
function listPage(ids, opts = {}) {
  const cards = ids.map(id => {
    const date = opts.dates?.[id] ? `<div class="a-column"><span>${opts.label ?? 'Pedido realizado'}</span><span>${opts.dates[id]}</span></div>` : '';
    return `<div class="order-card" data-csa-c-slot-id="amzn1.yourorders.order-card.${id}">
    ${date}${opts.contents?.[id] ?? ''}<span>Pedido efetuado</span><a href="/your-orders/order-details?orderID=${id}">Ver detalhes</a></div>`;
  }).join('\n');
  const next = opts.next == null ? '' : `<ul class="a-pagination"><li class="a-disabled">Anterior</li>
    <li class="a-last"><a href="/gp/your-account/order-history?opt=ab&amp;startIndex=${opts.next}&amp;ref_=pg">Próxima</a></li></ul>`;
  return `<html><body><div id="your-orders-content-container">${cards}${opts.noise === false ? '' : NOISE}${next}</div></body></html>`;
}

const EMPTY_LIST = '<html><body><div id="your-orders-content-container"><p>Você não fez nenhum pedido nos últimos 3 meses.</p></div></body></html>';
const LOGIN_PAGE = '<html><head><title>Amazon Fazer login</title></head><body><form name="signIn" action="https://www.amazon.com.br/ap/signin"><input id="ap_email" name="email"></form></body></html>';
const CAPTCHA_PAGE = '<html><body><form action="/errors/validateCaptcha"><input id="captchacharacters" name="field-keywords"><p>Digite os caracteres que você vê abaixo</p></form></body></html>';
const UNEXPECTED_PAGE = '<html><body><h1>Algo deu errado</h1><p>Tente novamente.</p></body></html>';

/** @param {string} id @param {string} inner @param {{marker?: boolean}} [opts] */
function detailPage(id, inner, opts = {}) {
  const open = opts.marker === false ? '<div id="od">' : `<div id="od" data-csa-c-slot-id="amzn1.yourorders.order-card.${id}">`;
  return `<html><body><link rel="canonical" href="https://www.amazon.com.br/your-orders/order-details?orderID=${id}">
    ${open}<h1>Pedido nº ${id}</h1>${inner}</div>${NOISE}</body></html>`;
}

const product = (asin, title) => `<div class="item"><a href="/dp/${asin}?ref_=ppx">${title}</a></div>`;
const row = (label, value) => `<div class="row"><span>${label}</span><span>${value}</span></div>`;

/** Equivalentes sintéticos aos três casos validados. */
const CASES = {
  cup: { id: IDS[0], html: detailPage(IDS[0], product('B0CUPSTAN1', 'Copo térmico 1,2 L')
    + row('Subtotal dos itens', 'R$ 182,01') + row('Frete e manuseio', 'R$ 0,00')
    + row('Promoção aplicada', '-R$ 28,74') + row('Total do pedido', 'R$ 153,27')) },
  shoe: { id: IDS[1], html: detailPage(IDS[1], product('B0SHOEMIZ1', 'Tênis de corrida')
    + row('Total do pedido', 'R$ 159,90') + '<p>Pagamento em 3 x R$ 53,30 sem juros</p>') },
  sauce: { id: IDS[2], html: detailPage(IDS[2], product('B0SAUCETB1', 'Molho de pimenta')
    + row('Frete e manuseio', 'GRÁTIS') + row('Promoção aplicada', 'R$ -2,75') + row('Total do pedido', 'R$ 24,75')) },
};

module.exports = { IDS, NOISE, listPage, EMPTY_LIST, LOGIN_PAGE, CAPTCHA_PAGE, UNEXPECTED_PAGE, detailPage, CASES, product, row };
