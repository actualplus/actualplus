'use strict';
require('./_setup');

/**
 * Alternativas de cenário da Projeção (`web/cenario-alternativas.js`): até três
 * listas de mudanças independentes, cada uma partindo da situação atual.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Alt = require('../web/cenario-alternativas.js');
const Cenario = require('../web/cenario-model.js');

const buy = (id, total) => ({ id, type: 'extra', name: 'Compra', total, direction: 'out',
  date: '2026-10-15', accountId: 'banco', catId: 'rest', count: 1 });

/** Caixa de 1.000 (em centavos), sem outros eventos. */
const payload = () => ({
  asOf: '2026-10-12', projecaoFim: '2026-12-11', kpis: { saldoHoje: 100000, saldoBase: 100000 },
  budgetCoverage: [true],
  months: [{ ym: 202610, label: 'Out', receita: 0, receitaOrcada: 0, transferencias: 0 }],
  buckets: [{ key: 'guilt', groups: [{ grp: 'Lazer', cats: [
    { id: 'rest', cat: 'Restaurante', values: [0], valuesBgt: [0], driven: false, floor: [0] }] }] }],
  incomeSources: [], oneoffs: [], divergences: [], projecao: [],
  accountCash: { asOf: '2026-10-12', end: '2026-12-11', undatedCards: [], salary: null,
    accounts: [{ id: 'banco', name: 'Banco', tipo: 'caixa', balance: 100000, limite: 0 }],
    events: [], cardBills: [], cardCycles: [] },
});

const finalBalance = data => data.projecao.length
  ? data.projecao[data.projecao.length - 1].cumulative : data.kpis.saldoHoje;

test('a primeira mudança cria a alternativa A e a torna ativa', () => {
  const state = Alt.setOps(Alt.create(), [buy('op1', 10000)]);
  assert.deepEqual(state.list.map(a => [a.letter, a.name, a.ops.length]), [['a', null, 1]]);
  assert.equal(Alt.active(state).letter, 'a');
});

test('lista vazia de mudanças não cria alternativa', () => {
  const state = Alt.setOps(Alt.create(), []);
  assert.deepEqual(state.list, []);
  assert.equal(Alt.active(state), null);
  assert.deepEqual(Alt.activeOps(state), []);
});

test('alternativas partem da situação atual e nunca se encadeiam', () => {
  let state = Alt.setOps(Alt.create(), [buy('op1', 10000)]);
  state = Alt.add(state);
  state = Alt.setOps(state, [buy('op2', 20000)]);
  const data = payload();
  const out = Cenario.compare(data, state.list.map(a => ({ id: a.id, ops: a.ops })));
  assert.deepEqual(out.alternatives.map(a => finalBalance(a.data)), [90000, 80000]);
  assert.equal(finalBalance(out.baseline), 100000);
  assert.equal(finalBalance(Cenario.apply(data, Alt.activeOps(state)).data), 80000);
  assert.deepEqual(data, payload(), 'a base não é tocada');
});

test('o limite é três: nova e duplicar não fazem nada', () => {
  let state = Alt.add(Alt.add(Alt.add(Alt.create())));
  assert.equal(Alt.isFull(state), true);
  assert.deepEqual(state.list.map(a => a.letter), ['a', 'b', 'c']);
  assert.equal(Alt.add(state), state);
  assert.equal(Alt.duplicate(state), state);
});

test('letra segue a alternativa; a nova ocupa a letra livre', () => {
  let state = Alt.add(Alt.add(Alt.add(Alt.create())));
  state = Alt.remove(Alt.select(state, state.list[1].id));
  assert.deepEqual(state.list.map(a => a.letter), ['a', 'c']);
  const before = state.list.map(a => a.id);
  state = Alt.add(state);
  assert.deepEqual(state.list.map(a => a.letter), ['a', 'b', 'c']);
  assert.equal(Alt.active(state).letter, 'b');
  assert.equal(before.includes(Alt.active(state).id), false, 'id não se repete');
});

test('excluir a ativa passa para a vizinha; excluir a última volta ao vazio', () => {
  let state = Alt.add(Alt.add(Alt.add(Alt.create())));
  state = Alt.remove(Alt.select(state, state.list[1].id));
  assert.equal(Alt.active(state).letter, 'c', 'a que ocupou o lugar');
  state = Alt.remove(state);
  assert.equal(Alt.active(state).letter, 'a');
  state = Alt.remove(state);
  assert.deepEqual(state.list, []);
  assert.equal(state.activeId, null);
});

test('duplicar copia as mudanças sem compartilhar com a origem', () => {
  let state = Alt.rename(Alt.setOps(Alt.create(), [buy('op1', 10000)]), 'Viagem');
  state = Alt.duplicate(state);
  assert.deepEqual(state.list.map(a => [a.letter, a.name]), [['a', 'Viagem'], ['b', null]]);
  assert.equal(Alt.active(state).letter, 'b');
  assert.deepEqual(Alt.activeOps(state), state.list[0].ops);
  Alt.activeOps(state)[0].total = 1;
  assert.equal(state.list[0].ops[0].total, 10000);
});

test('renomear apara, limita o tamanho sem partir emoji e vazio volta ao padrão', () => {
  const base = Alt.add(Alt.create());
  const named = text => Alt.active(Alt.rename(base, text)).name;
  assert.equal(named('  Carro novo  '), 'Carro novo');
  assert.equal(named('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>', 'escape é na tela');
  assert.equal([...named('🚗'.repeat(60))].length, Alt.NAME_MAX);
  assert.equal(named('   '), null);
  assert.equal(Alt.rename(Alt.create(), 'x').list.length, 0, 'sem ativa não há o que renomear');
});

test('limpar esvazia só a ativa e a mantém', () => {
  let state = Alt.setOps(Alt.create(), [buy('op1', 10000)]);
  state = Alt.setOps(Alt.add(state), [buy('op2', 20000)]);
  state = Alt.setOps(state, []);
  assert.deepEqual(state.list.map(a => a.ops.length), [1, 0]);
});

test('uma mudança por agendamento, por dívida e por quitação de consignado', () => {
  const event = (id, date) => ({ id, type: 'event', scheduleId: 's', originalDueDate: '2026-10-20', date });
  const debt = id => ({ id, type: 'debt', debtId: 'd' });
  const payoff = id => ({ id, type: 'payroll', kind: 'payoff', codigo: '9' });
  const ids = ops => ops.map(op => op.id);
  assert.deepEqual(ids(Alt.withOperation([event('1', 'x'), buy('2', 1)], event('3', 'y'))), ['2', '3']);
  assert.deepEqual(ids(Alt.withOperation([debt('1')], debt('2'))), ['2']);
  assert.deepEqual(ids(Alt.withOperation([payoff('1')], payoff('2'))), ['2']);
  assert.deepEqual(ids(Alt.withOperation([buy('1', 1)], buy('2', 1))), ['1', '2']);
});
