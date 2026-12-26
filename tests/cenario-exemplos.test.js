'use strict';
require('./_setup');

// Exemplos do painel vazio da Projeção: qual dado real preenche cada formulário.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Exemplos = require('../web/cenario-exemplos.js');

const cat = (id, values, extra = {}) => ({ id, cat: id, values, valuesBgt: values, ...extra });
const event = (id, date, amount, extra = {}) =>
  ({ id, kind: 'schedule', name: id, date, originalDueDate: date, amount, ...extra });
const debt = (id, balance, extra = {}) =>
  ({ id, name: id, balance, scheduleId: null, payroll: false, ...extra });

function data(change = {}) {
  return {
    asOf: '2026-12-26',
    months: [{ ym: 202612 }, { ym: 202701 }],
    buckets: [
      { key: 'fixos', groups: [{ grp: 'Casa', cats: [cat('aluguel', [900, 900])] }] },
      { key: 'guilt', groups: [{ grp: 'Lazer', cats: [
        cat('cinema', [100, 100]), cat('restaurante', [300, 100]),
        cat('streaming', [999, 999], { driven: true }),
      ] }] },
    ],
    projecao: [
      event('salario', '2026-12-27', 5000),
      event('aluguel', '2027-01-05', -900),
      event('escola', '2027-01-08', -400),
    ],
    debts: [debt('carro', 8000), debt('pessoal', 2000)],
    ...change,
  };
}

const pick = (input, id, disabled) =>
  Exemplos.build(input, disabled).find(item => item.id === id) || null;

test('os três exemplos, na ordem do painel', () => {
  assert.deepEqual(Exemplos.build(data()).map(item => item.id), ['spend', 'postpone', 'payoff']);
});

test('gasto livre: a categoria ajustável de maior valor, 10% a menos em todo o horizonte', () => {
  assert.deepEqual(pick(data(), 'spend'), { id: 'spend', type: 'category', note: null,
    fields: { cat: 'restaurante', direction: '-1', value: '10', mode: 'percent',
      from: '202612', to: '202701' } });
});

test('gasto livre: empate no valor é decidido pelo nome, em qualquer ordem', () => {
  const guilt = cats => data({ buckets: [{ key: 'guilt', groups: [{ grp: 'L', cats }] }] });
  const a = cat('b-jogos', [50, 50]), b = cat('a-bares', [50, 50]);
  assert.equal(pick(guilt([a, b]), 'spend').fields.cat, 'a-bares');
  assert.equal(pick(guilt([b, a]), 'spend').fields.cat, 'a-bares');
});

test('gasto livre: sem categoria do pilar que o corte mude, o exemplo não aparece', () => {
  const guilt = cats => data({ buckets: [{ key: 'guilt', groups: [{ grp: 'L', cats }] }] });
  assert.equal(pick(data({ buckets: data().buckets.slice(0, 1) }), 'spend'), null);
  assert.equal(pick(guilt([cat('zerada', [0, 0])]), 'spend'), null);
  assert.equal(pick(guilt([cat('paga', [80, 80], { floor: [80, 80] })]), 'spend'), null);
  assert.equal(pick(guilt([cat('agendada', [80, 80], { driven: true })]), 'spend'), null);
  assert.equal(pick(data({ months: [] }), 'spend'), null);
});

test('gasto livre: categoria desligada na grade não é sugerida', () => {
  assert.equal(pick(data(), 'spend', new Set(['restaurante'])).fields.cat, 'cinema');
});

test('adiar: a próxima saída, mesmo valor, 15 dias depois, atravessando o ano', () => {
  const input = data({ projecao: [event('seguro', '2026-12-28', -500)] });
  assert.deepEqual(pick(input, 'postpone'), { id: 'postpone', type: 'event', note: 'postpone',
    fields: { event: 'seguro@2026-12-28', date: '2027-01-12' } });
});

test('adiar: no mesmo dia vale a ordem do nome; entrada fica de fora', () => {
  const rows = [event('zelador', '2027-01-05', -1), event('agua', '2027-01-05', -1),
    event('salario', '2026-12-27', 9)];
  assert.equal(pick(data({ projecao: rows }), 'postpone').fields.event, 'agua@2027-01-05');
  assert.equal(pick(data({ projecao: rows.slice().reverse() }), 'postpone').fields.event,
    'agua@2027-01-05');
});

// A projeção traz a ocorrência vencida movida para hoje e marcada como atrasada.
const overdue = event('atrasado', '2026-12-26', -1,
  { originalDueDate: '2026-12-20', overdue: true });

test('adiar: atrasado nunca é escolhido; vale a próxima saída elegível', () => {
  const input = data({ projecao: [overdue, event('escola', '2027-01-08', -1)] });
  assert.equal(pick(input, 'postpone').fields.event, 'escola@2027-01-08');
  assert.equal(pick(data({ projecao: [overdue] }), 'postpone'), null);
});

test('adiar: pagamento que vence hoje, sem atraso, continua elegível', () => {
  const today = event('luz', '2026-12-26', -1, { overdue: false });
  const input = data({ projecao: [today, event('escola', '2027-01-08', -1)] });
  assert.equal(pick(input, 'postpone').fields.event, 'luz@2026-12-26');
});

test('adiar: parcela de dívida nunca é escolhida', () => {
  const rows = [event('parcela', '2027-01-02', -1), event('escola', '2027-01-08', -1)];
  const chosen = change => pick(data({ projecao: rows, ...change }), 'postpone').fields.event;
  // identificada pelo app
  assert.equal(chosen({ debts: [debt('carro', 10, { scheduleId: 'parcela' })] }), 'escola@2027-01-08');
  // transferência para a conta da dívida, sem agendamento identificado
  assert.equal(chosen({ debts: [debt('carro', 10)], accountCash: { events: [
    { ...rows[0], transferAccount: 'carro' }] } }), 'escola@2027-01-08');
  // dividida com perna de transferência (principal)
  const split = { ...rows[0], parts: [{ classe: 'transferencia' }, { classe: 'despesa' }] };
  assert.equal(pick(data({ projecao: [split, rows[1]] }), 'postpone').fields.event, 'escola@2027-01-08');
});

test('adiar: transferência interna, fora do caixa, não é pagamento', () => {
  const input = data({ projecao: [event('escola', '2027-01-08', -1)],
    accountCash: { events: [event('poupanca', '2027-01-01', -1)] } });
  assert.equal(pick(input, 'postpone').fields.event, 'escola@2027-01-08');
});

test('adiar: sem saída elegível, ou sem saber quais são as dívidas, não aparece', () => {
  assert.equal(pick(data({ projecao: [event('salario', '2027-01-01', 9)] }), 'postpone'), null);
  assert.equal(pick(data({ debts: null }), 'postpone'), null);
  assert.equal(pick(data({ debts: undefined }), 'postpone'), null);
  assert.notEqual(pick(data({ debts: [] }), 'postpone'), null);
});

test('quitar: a dívida de menor saldo positivo, pelo saldo conhecido', () => {
  const input = data({ debts: [debt('zerada', 0), debt('carro', 800000), debt('pessoal', 123456),
    debt('credora', -5), debt('sem-saldo', null)] });
  assert.deepEqual(pick(input, 'payoff'), { id: 'payoff', type: 'debt', note: 'payoff',
    fields: { debt: 'pessoal', effect: 'payoff', amount: '1234,56' } });
});

test('quitar: empate estável e ausência de dívida com saldo', () => {
  const a = debt('b', 100), b = debt('a', 100);
  assert.equal(pick(data({ debts: [a, b] }), 'payoff').fields.debt, 'a');
  assert.equal(pick(data({ debts: [b, a] }), 'payoff').fields.debt, 'a');
  assert.equal(pick(data({ debts: [debt('zerada', 0)] }), 'payoff'), null);
  assert.equal(pick(data({ debts: [] }), 'payoff'), null);
  assert.equal(pick(data({ debts: null }), 'payoff'), null);
});
