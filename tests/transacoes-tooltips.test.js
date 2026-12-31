// @ts-check
'use strict';
// Tooltips de Transações: composição, resultado e notas em blocos separados.
// Os produtores puros moram em web/transacoes-model.js; a página só passa os
// fatos que já calcula, e nenhum valor ausente vira zero.
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/transacoes-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const pt = model.createForLocale(createLocaleContext('pt-BR'));
const en = model.createForLocale(createLocaleContext('en'));

/** Blocos visíveis, sem NBSP, para comparar texto. */
const blocks = text => text.replace(/\u00a0/g, ' ').split('\n\n');
const flat = text => text.replace(/\u00a0/g, ' ');

// ─── RESULTADO / ESCOPO DO FLUXO (CABEÇALHO) ─────────────────────────────────

const ELIGIBLE = [
  { date: '2026-09-05', amount: 100000, flowKind: 'receita' },
  { date: '2026-09-06', amount: -25000, flowKind: 'despesa' },
];
const FLOW = {
  month: '2026-09', future: false,
  eligible: ELIGIBLE, net: 75000,
  asOf: '2026-09-23',
};

test('fluxo do mês: receita e despesa em linhas próprias, sem repetir período nem resultado', () => {
  const text = pt.flowScopeTip(FLOW);
  const [composition, notes] = blocks(text);
  assert.equal(composition, [
    'Receita: +R$ 1.000,00',
    'Despesa: −R$ 250,00',
  ].join('\n'));
  assert.doesNotMatch(flat(text), /Período:|Resultado do mês:/);
  assert.match(notes, /Transferências, contas fora do orçamento e lançamentos em outra moeda ficam fora do total\./);
  assert.match(notes, /O realizado termina hoje \(23\/09\): lançamentos com data futura não entram no total\./);
  assert.match(notes, /os filtros e o recorte da lista não mudam este número/);
  assert.match(notes, /Os descontos do holerite ficam de fora/);
});

test('fluxo do mês: abatimento em categoria de despesa abate a despesa, não vira receita', () => {
  const [composition] = blocks(pt.flowScopeTip({
    ...FLOW,
    eligible: [
      ELIGIBLE[0],
      { date: '2026-09-06', amount: -30000, flowKind: 'despesa' },
      { date: '2026-09-07', amount: 5000, flowKind: 'despesa' },
    ],
  }));
  assert.match(composition, /Receita: \+R\$ 1\.000,00\n/);
  assert.match(composition, /Despesa: −R\$ 250,00/);
});

test('fluxo do mês com receita zero: zero é dado explícito, não indisponível', () => {
  const [composition] = blocks(pt.flowScopeTip({
    ...FLOW,
    eligible: [{ date: '2026-09-06', amount: 0, flowKind: 'receita' }, ELIGIBLE[1]],
    net: -25000,
  }));
  assert.match(composition, /Receita: R\$ 0,00\n/);
  assert.match(composition, /Despesa: −R\$ 250,00/);
});

test('fluxo do mês futuro: mantém receita e despesa e não leva nota de realizado até hoje', () => {
  const text = pt.flowScopeTip({
    ...FLOW, month: '2026-11', future: true, asOf: null,
  });
  const [composition, notes] = blocks(text);
  assert.equal(composition, [
    'Receita: +R$ 1.000,00',
    'Despesa: −R$ 250,00',
  ].join('\n'));
  assert.doesNotMatch(flat(text), /Período:|Resultado dos lançamentos futuros:/);
  assert.doesNotMatch(notes, /realizado termina hoje/i);
});

test('fluxo do mês sem valores: explica o motivo nas notas, nunca em R$ 0,00', () => {
  const text = pt.flowScopeTip({
    ...FLOW, eligible: null, net: null,
  });
  const [notes] = blocks(text);
  assert.match(notes, /Há lançamento sem valor no recorte\./);
  assert.match(notes, /Transferências, contas fora do orçamento/);
  assert.doesNotMatch(flat(text), /Resultado do mês|Período:|R\$ 0,00/);
});

test('fluxo do mês em inglês usa o formato e o vocabulário do shell', () => {
  const text = en.flowScopeTip(FLOW);
  const [composition, notes] = blocks(text);
  assert.equal(composition, [
    'Income: +R$ 1,000.00',
    'Expense: −R$ 250.00',
  ].join('\n'));
  assert.doesNotMatch(flat(text), /Period:|Monthly result:/);
  assert.match(notes, /Transfers, off-budget accounts and entries in another currency stay out of the total\./);
  assert.match(notes, /The realized amount ends today \(Sep 23\)/);
});

// ─── SEM TOTAL (CABEÇALHO DO DIA E RESUMO DA LISTA) ──────────────────────────

const base = {
  date: '2026-07-29', currency: 'BRL', offBudget: false,
  transferAccount: null, accountName: 'Conta B',
};

const TRANSFER = {
  ...base, id: 'xfer', amount: -50000, description: 'Para a reserva',
  transferAccount: 'Reserva', flowKind: 'transferencia',
};
const OFF_BUDGET = {
  ...base, id: 'off', amount: -70000, description: 'Custódia',
  accountName: 'Corretora', offBudget: true, flowKind: 'fora',
};
const USD = {
  ...base, id: 'usd', amount: -1999, description: 'Coffee',
  accountName: 'Conta em Dólar (USD)', currency: 'USD', flowKind: 'fora',
};
const FUTURE = {
  ...base, id: 'future', date: '2026-08-02', amount: -3000,
  description: 'Parcela', flowKind: 'despesa',
};

test('sem total do dia: recorte na composição, indisponível no resultado, uma nota por causa', () => {
  const [composition, result, notes] = blocks(pt.noTotalTip(
    [TRANSFER, OFF_BUDGET, USD], { scope: 'qua, 29/07' }));
  assert.equal(composition, 'Recorte: qua, 29/07\nLançamentos: 3');
  assert.equal(result, 'Total: indisponível');
  assert.equal(notes, [
    '1 transferência fica fora do total: não é receita nem despesa.',
    '1 lançamento em conta fora do orçamento fica fora do total.',
    '1 lançamento em outra moeda fica fora do total.',
  ].join('\n'));
});

test('sem total da lista: lançamento futuro excluído pelo corte de hoje também vira nota', () => {
  const text = pt.noTotalTip(
    [TRANSFER, TRANSFER, OFF_BUDGET, USD, FUTURE], { asOf: '2026-07-29' });
  const [composition, result, notes] = blocks(text);
  assert.equal(composition, 'Lançamentos: 5');
  assert.equal(result, 'Total: indisponível');
  assert.equal(notes, [
    '1 lançamento futuro fica fora do total do mês em andamento.',
    '2 transferências ficam fora do total: não são receita nem despesa.',
    '1 lançamento em conta fora do orçamento fica fora do total.',
    '1 lançamento em outra moeda fica fora do total.',
  ].join('\n'));
  assert.doesNotMatch(flat(text), /R\$ 0,00/);
});

test('sem total em inglês: recorte, resultado e notas no idioma do shell', () => {
  const [composition, result, notes] = blocks(en.noTotalTip(
    [TRANSFER, TRANSFER], { scope: 'Jul 29' }));
  assert.equal(composition, 'Scope: Jul 29\nEntries: 2');
  assert.equal(result, 'Total: unavailable');
  assert.equal(notes, '2 transfers stay out of the total: they are neither income nor expense.');
});

test('sem total sem lançamentos: nota própria e nenhuma causa inventada', () => {
  const [composition, result, notes] = blocks(pt.noTotalTip([], {}));
  assert.equal(composition, 'Lançamentos: 0');
  assert.equal(result, 'Total: indisponível');
  assert.equal(notes, 'Nenhum lançamento no recorte.');
});

// ─── RESUMO DA LISTA (ENTRADAS / SAÍDAS) ────────────────────────────────────

test('resumo da lista: totais por sinal usam Entradas/Saídas, inclusive estorno de despesa e reversão de receita', () => {
  // `aggregate` soma `totalIn` pelos valores positivos e `totalOut` pelos
  // negativos. O estorno de despesa (+5.000) entra nas entradas e a reversão de
  // receita (−3.000), nas saídas; o tooltip não pode chamá-los de receita e
  // despesa, que são a classificação por `flowKind` do `flowScopeTip`.
  const total = pt.aggregate([
    { date: '2026-09-05', amount: 100000, flowKind: 'receita' },
    { date: '2026-09-06', amount: -25000, flowKind: 'despesa' },
    { date: '2026-09-07', amount: 5000, flowKind: 'despesa' },
    { date: '2026-09-08', amount: -3000, flowKind: 'receita' },
  ]);
  assert.equal(total.totalIn, 105000);
  assert.equal(total.totalOut, -28000);
  const [composition, , notes] = blocks(pt.listTotalsTip({
    future: false, income: total.totalIn, expense: total.totalOut, net: total.net, asOf: '2026-09-30',
  }));
  assert.equal(composition, [
    'Recorte: os lançamentos da lista, com os filtros e a busca ativos.',
    'Entradas no recorte: +R$ 1.050,00',
    'Saídas no recorte: −R$ 280,00',
  ].join('\n'));
  assert.match(notes, /somam pelo sinal do valor: estorno de despesa entra nas entradas e reversão de receita, nas saídas/);
  assert.doesNotMatch(composition, /Receita|Despesa/);
});

test('resumo da lista em inglês: Inflows/Outflows e o mesmo critério por sinal', () => {
  const [composition, , notes] = blocks(en.listTotalsTip({
    future: false, income: 105000, expense: -28000, net: 77000, asOf: '2026-09-30',
  }));
  assert.equal(composition, [
    'Scope: the entries in the list, with filters and search applied.',
    'Inflows in the scope: +R$ 1,050.00',
    'Outflows in the scope: −R$ 280.00',
  ].join('\n'));
  assert.match(notes, /add up by the sign of the amount: an expense refund counts as an inflow and an income reversal as an outflow/);
});
