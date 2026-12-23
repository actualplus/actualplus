'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const parse = require('../integrations/amazon-parse');
const fx = require('./_amazon-fixtures');

test('dinheiro brasileiro vira centavos inteiros, com sinal', () => {
  assert.deepEqual(parse.parseMoney('R$ 1.234,56'), { cents: 123456, currency: 'BRL' });
  assert.deepEqual(parse.parseMoney('-R$ 28,74'), { cents: -2874, currency: 'BRL' });
  assert.deepEqual(parse.parseMoney('R$ -2,75'), { cents: -275, currency: 'BRL' });
  assert.deepEqual(parse.parseMoney('R$ 0,10'), { cents: 10, currency: 'BRL' });
  assert.equal(parse.parseMoney('R$ 10'), null);
  assert.equal(parse.parseMoney('US$ 10,00'), null);
  assert.equal(parse.parseMoney('sem valor'), null);
  assert.equal(parse.parseMoney('R$ 0,29').cents, 29);
});

test('IDs vêm só do marcador exato dos cartões, sem scripts, comentários ou links', () => {
  const html = fx.listPage([fx.IDS[0], fx.IDS[1], fx.IDS[0]]);
  assert.deepEqual(parse.extractOrderIds(html), [fx.IDS[0], fx.IDS[1]]);
  const malformed = '<div data-csa-c-slot-id="amzn1.yourorders.order-card.702-1111111-22222223"></div>'
    + '<div data-csa-c-slot-id="amzn1.yourorders.order-card.70-1111111-2222222"></div>'
    + '<div data-csa-c-slot-id="x.amzn1.yourorders.order-card.702-1111111-2222222"></div>'
    + '<div data-csa-c-slot-id="amzn1.yourorders.order-card.702-1111111-2222222-x"></div>'
    + '<a href="/your-orders/order-details?orderID=702-1111111-2222222">x</a>';
  assert.deepEqual(parse.extractOrderIds(malformed), []);
});

test('HTML parcial não derruba a extração', () => {
  const html = `<div data-csa-c-slot-id="amzn1.yourorders.order-card.${fx.IDS[0]}"><span`;
  assert.deepEqual(parse.extractOrderIds(html), [fx.IDS[0]]);
  assert.doesNotThrow(() => parse.classifyPage('<html><body><div'));
});

test('classifica lista, vazio com evidência, login, desafio e página inesperada', () => {
  assert.equal(parse.classifyPage(fx.listPage([fx.IDS[0]])), 'orders');
  assert.equal(parse.classifyPage(fx.EMPTY_LIST), 'empty');
  assert.equal(parse.classifyPage(fx.LOGIN_PAGE), 'login');
  assert.equal(parse.classifyPage(fx.CAPTCHA_PAGE), 'challenge');
  assert.equal(parse.classifyPage(fx.UNEXPECTED_PAGE), 'unexpected');
  assert.equal(parse.classifyPage(''), 'unexpected');
});

test('login e desafio vencem cartões e texto de vazio na mesma página', () => {
  assert.equal(parse.classifyPage(fx.LOGIN_PAGE + fx.listPage([fx.IDS[0]])), 'login');
  assert.equal(parse.classifyPage(fx.CAPTCHA_PAGE + fx.EMPTY_LIST), 'challenge');
});

test('próxima página reconhecida vira índice inteiro; link estranho é ignorado', () => {
  assert.equal(parse.nextStartIndex(fx.listPage([fx.IDS[0]], { next: 10 })), 10);
  assert.equal(parse.nextStartIndex(fx.listPage([fx.IDS[0]])), null);
  const evil = '<li class="a-last"><a href="https://evil.example/gp/your-account/order-history?startIndex=10">x</a></li>';
  assert.equal(parse.nextStartIndex(evil), null);
  const bad = '<li class="a-last"><a href="/gp/your-account/order-history?startIndex=abc">x</a></li>';
  assert.equal(parse.nextStartIndex(bad), null);
  const other = '<li class="a-last"><a href="/gp/other?startIndex=10">x</a></li>';
  assert.equal(parse.nextStartIndex(other), null);
});

test('copo: total, frete, subtotal e promoção rotulados, sem recalcular nada', () => {
  const detail = parse.parseOrderDetail(fx.CASES.cup.html, fx.CASES.cup.id);
  assert.equal(detail.id, fx.CASES.cup.id);
  assert.equal(detail.scope, 'order');
  assert.deepEqual(detail.products.map(p => [p.asin, p.title, p.confidence]), [['B0CUPSTAN1', 'Copo térmico 1,2 L', 'confirmed']]);
  const byLabel = Object.fromEntries(detail.values.map(v => [v.label, v]));
  assert.equal(byLabel.total.cents, 15327);
  assert.equal(byLabel.promotion.cents, -2874);
  assert.equal(byLabel.shipping.cents, 0);
  assert.equal(byLabel.subtotal.cents, 18201);
  assert.equal(byLabel.total.currency, 'BRL');
  assert.equal(byLabel.total.confidence, 'confirmed');
  assert.match(byLabel.total.source, /Total do pedido/);
  assert.equal(detail.values.length, 4);
  assert.equal(detail.installments.state, 'not_stated');
  assert.deepEqual(detail.installments.entries, []);
});

test('tênis: parcelas explícitas ficam com origem; recomendação não entra', () => {
  const detail = parse.parseOrderDetail(fx.CASES.shoe.html, fx.CASES.shoe.id);
  assert.equal(detail.installments.state, 'explicit');
  assert.deepEqual(detail.installments.entries.map(e => [e.count, e.amountCents, e.confidence]), [[3, 5330, 'confirmed']]);
  assert.match(detail.installments.entries[0].source, /3 x R\$ 53,30/);
  assert.equal(detail.values.find(v => v.label === 'total').cents, 15990);
  assert.ok(detail.products.every(p => p.asin !== 'B0RECOMEND1'));
});

test('molho: frete grátis zero e promoção com sinal em outra posição; sem parcelas é inconclusivo', () => {
  const detail = parse.parseOrderDetail(fx.CASES.sauce.html, fx.CASES.sauce.id);
  const byLabel = Object.fromEntries(detail.values.map(v => [v.label, v.cents]));
  assert.deepEqual(byLabel, { shipping: 0, promotion: -275, total: 2475 });
  assert.equal(detail.installments.state, 'not_stated');
  assert.equal(detail.paymentMethod, undefined);
});

test('sem bloco do pedido, tudo é candidato; ID ausente ou divergente é recusado', () => {
  const html = fx.detailPage(fx.IDS[0], fx.product('B0CUPSTAN1', 'Copo') + fx.row('Total do pedido', 'R$ 153,27'), { marker: false });
  const detail = parse.parseOrderDetail(html, fx.IDS[0]);
  assert.equal(detail.scope, 'page');
  assert.ok(detail.values.every(v => v.confidence === 'candidate'));
  assert.ok(detail.products.every(p => p.confidence === 'candidate'));
  assert.equal(parse.parseOrderDetail(html, fx.IDS[1]), null);
  assert.equal(parse.parseOrderDetail(fx.CASES.cup.html, fx.IDS[1]), null);
  assert.equal(parse.parseOrderDetail(fx.UNEXPECTED_PAGE, fx.IDS[0]), null);
});

test('bloco sem fechamento não prova escopo', () => {
  const html = `<div data-csa-c-slot-id="amzn1.yourorders.order-card.${fx.IDS[0]}"><a href="/dp/B0CUPSTAN1">Copo</a><span>Total do pedido</span><span>R$ 1,00</span>`;
  const detail = parse.parseOrderDetail(html, fx.IDS[0]);
  assert.equal(detail.scope, 'page');
  assert.equal(detail.values[0].confidence, 'candidate');
});

test('data do pedido: "Pedido realizado" em pt-BR vira ISO, com origem e confiança', () => {
  const html = fx.listPage([fx.IDS[0], fx.IDS[1]], { dates: { [fx.IDS[0]]: '5 de março de 2025', [fx.IDS[1]]: '28 de dezembro de 2024' } });
  assert.deepEqual(parse.extractOrderCards(html), [
    { id: fx.IDS[0], date: { iso: '2025-03-05', source: 'Pedido realizado | 5 de março de 2025', confidence: 'confirmed' },
      titles: [], installmentHint: false },
    { id: fx.IDS[1], date: { iso: '2024-12-28', source: 'Pedido realizado | 28 de dezembro de 2024', confidence: 'confirmed' },
      titles: [], installmentHint: false },
  ]);
});

test('cartão da lista traz os títulos dos produtos e o indício de parcelamento', () => {
  const html = fx.listPage([fx.IDS[0], fx.IDS[1]], { contents: {
    [fx.IDS[0]]: `<a href="/dp/B0CUPSTAN1?ref_=ppx">Copo térmico 1,2 L</a><span>3 x R$ 10,00</span>`,
    [fx.IDS[1]]: '<a href="/dp/B0SHOEMIZ1">Tênis de corrida</a>',
  } });
  const [comParcelas, semParcelas] = parse.extractOrderCards(html);
  assert.deepEqual(comParcelas.titles, ['Copo térmico 1,2 L']);
  assert.equal(comParcelas.installmentHint, true);
  assert.deepEqual(semParcelas.titles, ['Tênis de corrida']);
  assert.equal(semParcelas.installmentHint, false);
});

test('data do pedido: rótulo "Data do pedido" e formato numérico', () => {
  const html = fx.listPage([fx.IDS[0]], { dates: { [fx.IDS[0]]: '07/01/2025' }, label: 'Data do pedido' });
  assert.equal(parse.extractOrderCards(html)[0].date?.iso, '2025-01-07');
});

test('data do pedido: sem data, mês inventado ou dia impossível não viram data', () => {
  assert.equal(parse.extractOrderCards(fx.listPage([fx.IDS[0]]))[0].date, null);
  for (const text of ['5 de marte de 2025', '31 de fevereiro de 2025', '32/01/2025', '00/01/2025', '5 de março']) {
    const html = fx.listPage([fx.IDS[0]], { dates: { [fx.IDS[0]]: text } });
    assert.equal(parse.extractOrderCards(html)[0].date, null, text);
  }
});

test('data do pedido: só vale dentro do cartão, não em ruído nem em outro cartão', () => {
  const html = fx.listPage([fx.IDS[0], fx.IDS[1]], { dates: { [fx.IDS[1]]: '1 de abril de 2025' } })
    .replace('</div></body>', '<span>Pedido realizado</span><span>2 de maio de 2025</span></div></body>');
  const [first, second] = parse.extractOrderCards(html);
  assert.equal(first.date, null);
  assert.equal(second.date?.iso, '2025-04-01');
});

test('data do pedido: mês abreviado e maiúsculas', () => {
  const html = fx.listPage([fx.IDS[0]], { dates: { [fx.IDS[0]]: '9 DE SET. DE 2025' } });
  assert.equal(parse.extractOrderCards(html)[0].date?.iso, '2025-09-09');
});

test('data do pedido: variações de rótulo e de data em pt-BR', () => {
  const cases = [
    ['Pedido feito em', '4 de novembro de 2026'], ['Pedido realizado em', '4 de nov. de 2026'],
    ['PEDIDO REALIZADO', '04/11/2026'], ['Pedido em', '4 DE NOVEMBRO DE 2026'],
    ['Data do pedido', '4 de nov de 2026'], ['PEDIDO FEITO', '4 de março de 2026'],
  ];
  for (const [label, text] of cases) {
    const html = fx.listPage([fx.IDS[0]], { dates: { [fx.IDS[0]]: text }, label });
    const iso = text.includes('março') ? '2026-03-04' : '2026-11-04';
    assert.equal(parse.extractOrderCards(html)[0].date?.iso, iso, `${label} | ${text}`);
  }
});

test('data do pedido: rótulo e valor na mesma linha ou em elementos aninhados separados', () => {
  const card = inner => `<div id="your-orders-content-container"><div data-csa-c-slot-id="amzn1.yourorders.order-card.${fx.IDS[0]}">${inner}</div></div>`;
  const inline = parse.extractOrderCards(card('<span>Pedido feito em 4 de novembro de 2026</span>'));
  assert.equal(inline[0].date?.iso, '2026-11-04');
  const nested = parse.extractOrderCards(card('<div><div><span class="a-color-secondary">PEDIDO REALIZADO</span></div>'
    + '<div><div><span>4 de nov. de 2026</span></div></div></div>'));
  assert.equal(nested[0].date?.iso, '2026-11-04');
});

test('detalhe: a data do pedido vem do bloco provado, com variações de rótulo', () => {
  const html = fx.detailPage(fx.IDS[0], '<span>Pedido feito em</span><span>4 de nov. de 2026</span>'
    + fx.row('Total do pedido', 'R$ 10,00'));
  const detail = parse.parseOrderDetail(html, fx.IDS[0]);
  assert.equal(detail.scope, 'order');
  assert.equal(detail.date.iso, '2026-11-04');
  assert.equal(detail.date.confidence, 'confirmed');
  assert.equal(parse.parseOrderDetail(fx.CASES.cup.html, fx.IDS[0]).date, null);
});

test('detalhe: data fora do bloco do pedido nunca é confirmada', () => {
  const outside = fx.detailPage(fx.IDS[0], fx.row('Total do pedido', 'R$ 10,00'))
    .replace('</body>', '<span>Pedido realizado</span><span>4 de novembro de 2026</span></body>');
  assert.equal(parse.parseOrderDetail(outside, fx.IDS[0]).date, null);
  const page = fx.detailPage(fx.IDS[0], '<span>Pedido feito em 4 de novembro de 2026</span>', { marker: false });
  const detail = parse.parseOrderDetail(page, fx.IDS[0]);
  assert.equal(detail.scope, 'page');
  assert.equal(detail.date.confidence, 'candidate');
});

const real = require('./_amazon-detail-fixture');
const byLabel = detail => Object.fromEntries(detail.values.map(v => [v.label, v.cents]));

test('detalhe real: orderId exato prova o escopo; data, produto e valores ficam confirmados', () => {
  const detail = parse.parseOrderDetail(real.realDetailPage(), real.DETAIL_ID);
  assert.equal(detail.scope, 'order');
  assert.deepEqual(detail.date, { iso: '2026-11-04', source: 'Pedido realizado | 4 de novembro de 2026', confidence: 'confirmed' });
  assert.deepEqual(detail.products.map(p => [p.asin, p.title, p.confidence]), [[real.DETAIL_ASIN, real.DETAIL_TITLE, 'confirmed']]);
  assert.ok(detail.values.every(v => v.confidence === 'confirmed'));
  assert.equal(detail.installments.state, 'not_stated');
});

test('detalhe real: "Total geral:" é o total; "Total:" é só informativo e o ruído não entra', () => {
  const detail = parse.parseOrderDetail(real.realDetailPage(), real.DETAIL_ID);
  assert.deepEqual(byLabel(detail), { subtotal: 10000, shipping: 0, total_antes_promocao: 10000, promotion: -1000, total: 9000 });
});

test('detalhe real: parcelamento preenchido vira parcelas confirmadas', () => {
  const html = real.realDetailPage({ installments: '<span>3 x R$&nbsp;30,00 sem juros</span>' });
  const detail = parse.parseOrderDetail(html, real.DETAIL_ID);
  assert.equal(detail.installments.state, 'explicit');
  assert.deepEqual(detail.installments.entries.map(e => [e.count, e.amountCents, e.confidence]), [[3, 3000, 'confirmed']]);
});

test('detalhe real: ID diferente ou ausente em orderId é recusado', () => {
  assert.equal(parse.parseOrderDetail(real.realDetailPage(), '000-0000000-1111111'), null);
  assert.equal(parse.parseOrderDetail(real.realDetailPage({ id: '000-0000000-1111111' }), real.DETAIL_ID), null);
  const semId = real.realDetailPage().replace(/data-component="orderId"/, 'data-component="outro"');
  assert.equal(parse.parseOrderDetail(semId, real.DETAIL_ID)?.scope === 'order', false);
  const extra = real.realDetailPage().replace(`<span>${real.DETAIL_ID}</span>`, `<span>${real.DETAIL_ID} e mais</span>`);
  assert.equal(parse.parseOrderDetail(extra, real.DETAIL_ID), null);
});

test('detalhe real: sem "Total geral:", "Total:" só vale se não houver promoção', () => {
  const comPromocao = parse.parseOrderDetail(real.realDetailPage({ grandTotal: false }), real.DETAIL_ID);
  assert.equal(byLabel(comPromocao).total, undefined);
  assert.equal(byLabel(comPromocao).total_antes_promocao, 10000);
  const semPromocao = parse.parseOrderDetail(real.realDetailPage({ grandTotal: false, promotion: false }), real.DETAIL_ID);
  assert.equal(byLabel(semPromocao).total, 10000);
});
