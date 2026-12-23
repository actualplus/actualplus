'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseTransactionsPage } = require('../integrations/amazon-transactions-parse');
const fx = require('./_amazon-transactions-fixture');

test('cobrança Visa e reembolso Pix com NBSP, loja sem espaço e sinal próprio', () => {
  const html = fx.page({ groups: [{ date: '4 de novembro de 2026', lines: [
    fx.line(), fx.line({ method: 'Pix', amount: fx.REFUND_VALUE, refund: true }),
  ] }] });
  const result = parseTransactionsPage(html);
  assert.equal(result.recognized, true);
  assert.equal(result.next, null);
  assert.deepEqual(result.transactions, [
    { date: '2026-11-04', section: 'Concluído', method: { kind: 'card', brand: 'Visa', last4: '1234' },
      cents: -15327, refund: false, orderId: fx.ORDER.retail, merchant: 'AmazonBRRetail' },
    { date: '2026-11-04', section: 'Concluído', method: { kind: 'pix' },
      cents: 4499, refund: true, orderId: fx.ORDER.refund, merchant: 'AmazonBRMarketplace' },
  ]);
});

test('American Express, cartão sem bandeira e Pix ficam distinguíveis', () => {
  const html = fx.page({ groups: [{ date: '2 de nov. de 2026', lines: [
    fx.line({ method: 'American Express ****9876', amount: '-R$ 1.234,56', orderId: fx.ORDER.amex }),
    fx.line({ method: 'Mastercard ****0000', amount: '-R$ 10,00', orderId: fx.ORDER.amex }),
    fx.line({ method: '****4321', amount: '-R$ 5,00', orderId: fx.ORDER.amex }),
    fx.line({ method: 'Pix', amount: '-R$ 7,00', orderId: fx.ORDER.pix, merchant: 'AmazonBRRetail' }),
  ] }] });
  assert.deepEqual(parseTransactionsPage(html).transactions.map(item => item.method), [
    { kind: 'card', brand: 'American Express', last4: '9876' },
    { kind: 'card', brand: 'Mastercard', last4: '0000' },
    { kind: 'card', last4: '4321' },
    { kind: 'pix' },
  ]);
  assert.equal(parseTransactionsPage(html).transactions[0].cents, -123456);
});

test('seção vira estado da linha, inclusive quando aparece outra seção', () => {
  const html = fx.page({ section: 'Pendente', groups: [{ date: '4 de novembro de 2026', lines: [fx.line()] }] });
  assert.equal(parseTransactionsPage(html).transactions[0].section, 'Pendente');
  const other = fx.page({ section: 'Em análise', groups: [{ date: '4 de novembro de 2026', lines: [fx.line()] }] });
  assert.equal(parseTransactionsPage(other).transactions[0].section, 'Em análise');
});

test('sinal do valor vem do elemento do valor, não do início do bloco', () => {
  const html = fx.page({ groups: [{ date: '4 de novembro de 2026', lines: [
    fx.line({ amount: '+R$ 53,30' }),
    fx.line({ amount: '+R$&nbsp;53,30' }),
    fx.line({ amount: '-R$ 53,30' }),
  ] }] });
  assert.deepEqual(parseTransactionsPage(html).transactions.map(item => [item.cents, item.refund]),
    [[5330, true], [5330, true], [-5330, false]]);
});

test('linha sem pedido ou sem valor é descartada e contada, sem PII no resultado', () => {
  const withoutOrder = fx.line().replace(/<a\b[\s\S]*?<\/a>/, '');
  const withoutValue = fx.line().replace(/-R\$ 153,27/, '');
  const html = fx.page({ groups: [{ date: '4 de novembro de 2026', lines: [withoutOrder, withoutValue, fx.line()] }] });
  const result = parseTransactionsPage(html);
  assert.equal(result.transactions.length, 1);
  assert.equal(result.discarded, 2);
  assert.ok(!JSON.stringify(result).includes(withoutOrder));
});

test('paginação: página 1 com anterior desativada ainda devolve a próxima', () => {
  const html = fx.page({ next: 'PAGE-2', previousDisabled: true });
  assert.deepEqual(parseTransactionsPage(html).next, {
    state: 'STATE-PAGE-2&TOKEN',
    eventName: 'ppw-widgetEvent:DefaultNextPageNavigationEvent:{"nextPageKey":"PAGE-2"}',
  });
});

test('paginação: página do meio tem anterior e próxima; sem próxima devolve null', () => {
  const middle = fx.page({ next: 'PAGE-3', previousDisabled: false });
  assert.equal(parseTransactionsPage(middle).next?.eventName.includes('PAGE-3'), true);
  assert.equal(parseTransactionsPage(fx.page()).next, null);
  const disabledNext = fx.page({ next: 'PAGE-9' })
    .replace(/<input name='ppw-widgetEvent:DefaultNextPageNavigationEvent[^>]*>/, match => match.replace('>', ' disabled>'));
  assert.equal(parseTransactionsPage(disabledNext).next, null);
});

test('página sem linha e sem o título não é reconhecida; só o título reconhece a página vazia', () => {
  const unexpected = '<html><head><title>Algo deu errado</title></head><body><p>Tente novamente.</p></body></html>';
  assert.deepEqual(parseTransactionsPage(unexpected), { transactions: [], next: null, recognized: false, discarded: 0 });
  const empty = '<html><head><title>Seus pagamentos</title></head><body><p>Nenhuma cobrança.</p></body></html>';
  assert.deepEqual(parseTransactionsPage(empty), { transactions: [], next: null, recognized: true, discarded: 0 });
});

test('data inválida não vira dia inventado e o link de outro host não vira pedido', () => {
  const html = fx.page({ groups: [{ date: '31 de fevereiro de 2026', lines: [fx.line()] }] });
  assert.equal(parseTransactionsPage(html).transactions[0].date, null);
  const evil = fx.line().replace('https://www.amazon.com.br/gp/css/summary/edit.html?orderID=', 'https://evil.example/?orderID=');
  const result = parseTransactionsPage(fx.page({ groups: [{ date: '4 de novembro de 2026', lines: [evil] }] }));
  assert.deepEqual(result.transactions, []);
  assert.equal(result.discarded, 1);
});

test('duas cobranças no mesmo dia mantêm a ordem da página', () => {
  const result = parseTransactionsPage(fx.TWO_CHARGES);
  assert.deepEqual(result.transactions.map(item => [item.date, item.cents, item.orderId]),
    [['2026-11-03', -5000, fx.ORDER.two], ['2026-11-03', -990, fx.ORDER.two]]);
});
