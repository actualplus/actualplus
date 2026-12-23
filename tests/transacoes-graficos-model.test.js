'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  spendingByGroup, topPayees, cumulativeByDay, averageCumulative, monthComparison,
  chartsSummary, groupKeyOf, NO_GROUP, matchesTransaction, validGroupParam,
} = require('../web/transacoes-model.js');

const tx = (over) => ({
  id: String(Math.random()), date: '2026-09-05', amount: -1000, flowKind: 'despesa', offBudget: false,
  transferAccount: null, accountName: 'Conta B', groupId: 'g1', groupName: 'Casa', payeeName: 'Mercado', ...over,
});

test('spendingByGroup soma só despesas, líquidas de reembolso, ordenadas e com %', () => {
  const list = [
    tx({ groupId: 'g1', groupName: 'Casa', amount: -6000 }),
    tx({ groupId: 'g1', groupName: 'Casa', amount: 1000 }), // reembolso abate
    tx({ groupId: 'g2', groupName: 'Lazer', amount: -5000 }),
    tx({ groupId: null, groupName: null, amount: -1000 }),
    tx({ flowKind: 'receita', amount: 90000 }),
    tx({ flowKind: 'transferencia', amount: -40000 }),
    tx({ flowKind: 'fora', amount: -40000 }),
    tx({ groupId: 'g3', groupName: 'Saúde', amount: 3000 }), // líquido negativo: não desenha
  ];
  const r = spendingByGroup(list);
  assert.equal(r.total, 11000);
  assert.deepEqual(r.groups.map(g => [g.id, g.name, g.value]),
    [['g1', 'Casa', 5000], ['g2', 'Lazer', 5000], [NO_GROUP, null, 1000]]);
  assert.equal(Math.round(r.groups[0].pct), 45);
});

test('spendingByGroup respeita asOf e lista vazia', () => {
  const list = [tx({ date: '2026-09-10', amount: -100 }), tx({ date: '2026-09-20', amount: -900 })];
  assert.equal(spendingByGroup(list, { asOf: '2026-09-15' }).total, 100);
  assert.deepEqual(spendingByGroup([]), { total: 0, groups: [] });
  assert.deepEqual(spendingByGroup(null), { total: 0, groups: [] });
});

test('topPayees: top 5, favorecido vazio vira grupo único, desempate estável', () => {
  const list = [];
  ['A', 'B', 'C', 'D', 'E', 'F'].forEach((p, i) => list.push(tx({ payeeName: p, amount: -(1000 + i * 100) })));
  list.push(tx({ payeeName: '', amount: -300 }), tx({ payeeName: '  ', amount: -300 }), tx({ payeeName: null, amount: -100 }));
  list.push(tx({ payeeName: 'A', flowKind: 'transferencia', amount: -99999 }));
  const r = topPayees(list);
  assert.deepEqual(r.items.map(i => i.name), ['F', 'E', 'D', 'C', 'B']);
  const all = topPayees(list, { limit: 10 });
  assert.equal(all.items.find(i => i.name === '').value, 700);
  assert.equal(all.total, list.filter(t => t.flowKind === 'despesa').reduce((s, t) => s - t.amount, 0));
});

test('cumulativeByDay acumula dia a dia e carrega o último valor', () => {
  const list = [tx({ date: '2026-09-01', amount: -100 }), tx({ date: '2026-09-03', amount: -200 }), tx({ date: '2026-09-03', amount: 50 }),
    tx({ date: '2026-09-09', amount: -999 })];
  assert.deepEqual(cumulativeByDay(list, 5), [100, 100, 250, 250, 250]);
  assert.deepEqual(cumulativeByDay([], 3), [0, 0, 0]);
  assert.deepEqual(cumulativeByDay(list, 0), []);
});

test('averageCumulative: meses de tamanhos diferentes usam o fim do mês curto', () => {
  const feb = [10, 20, 30]; // mês curto de 3 dias para o teste
  const mar = [100, 100, 100, 400, 400];
  assert.deepEqual(averageCumulative([feb, mar], 5), [55, 60, 65, 215, 215]);
  assert.equal(averageCumulative([], 3), null);
});

test('monthComparison: mês corrente vai até hoje e a média usa 3 meses', () => {
  const cur = [tx({ date: '2026-10-02', amount: -1000 }), tx({ date: '2026-10-04', amount: -500 }), tx({ date: '2026-10-20', amount: -9999 })];
  const hist = ['2026-09', '2026-08', '2026-07'].map((m, i) => ({
    month: m, transactions: [tx({ date: m + '-01', amount: -(i + 1) * 100 }), tx({ date: m + '-30', amount: -100 })],
  }));
  const r = monthComparison({ month: '2026-10', today: '2026-10-05', current: cur, history: hist });
  assert.equal(r.days, 5);
  assert.deepEqual(r.current, [0, 1000, 1000, 1500, 1500]);
  assert.equal(r.historyCount, 3);
  assert.deepEqual(r.average, [200, 200, 200, 200, 200]);
  assert.equal(r.partial, true);
});

test('monthComparison: mês passado inteiro, histórico parcial e sem histórico', () => {
  const cur = [tx({ date: '2026-02-28', amount: -100 })];
  const r = monthComparison({ month: '2026-02', today: '2026-10-05', current: cur,
    history: [{ month: '2026-01', transactions: [tx({ date: '2026-01-15', amount: -3100 })] },
      { month: '2025-12', transactions: [] }, { month: '2025-11', transactions: [] }] });
  assert.equal(r.days, 28);
  assert.equal(r.partial, false);
  assert.equal(r.historyCount, 1); // meses sem nenhum lançamento não contam
  assert.equal(r.average[27], 3100);
  assert.equal(r.current[27], 100);
  const none = monthComparison({ month: '2026-02', today: '2026-10-05', current: cur, history: [] });
  assert.equal(none.average, null);
  assert.equal(none.historyCount, 0);
});

test('monthComparison: filtros valem para o histórico, que conta pelo payload cru', () => {
  const raw = [tx({ date: '2026-09-02', amount: -100, groupId: 'g2' })];
  const r = monthComparison({ month: '2026-10', today: '2026-10-03', current: [],
    history: [{ month: '2026-09', transactions: [], rawCount: raw.length }] });
  assert.equal(r.historyCount, 1);
  assert.deepEqual(r.average, [0, 0, 0]);
});

test('monthComparison: mês futuro não tem dias', () => {
  const r = monthComparison({ month: '2026-12', today: '2026-10-05', current: [], history: [] });
  assert.equal(r.days, 0);
});

test('chartsSummary: maior grupo, acumulado vs média e maior favorecido', () => {
  const s = chartsSummary({
    groups: { total: 1000, groups: [{ id: 'g1', name: 'Casa', value: 600, pct: 60 }] },
    comparison: { days: 3, current: [1, 2, 300], average: [1, 2, 200], historyCount: 3, partial: true },
    payees: { total: 1000, items: [{ name: 'Mercado', value: 400, pct: 40 }] },
  });
  assert.deepEqual(s, { topGroup: { name: 'Casa', pct: 60 }, accumulated: 300, average: 200, topPayee: { name: 'Mercado', value: 400 } });
  const empty = chartsSummary({ groups: { total: 0, groups: [] }, comparison: { days: 0, current: [], average: null, historyCount: 0 }, payees: { total: 0, items: [] } });
  assert.deepEqual(empty, { topGroup: null, accumulated: null, average: null, topPayee: null });
});

test('filtro de grupo: id, sem grupo e valor inválido', () => {
  assert.equal(groupKeyOf(tx({ groupId: null })), NO_GROUP);
  assert.equal(matchesTransaction(tx({ groupId: 'g1' }), { kind: 'all', scope: 'all', q: '', grupo: 'g1' }), true);
  assert.equal(matchesTransaction(tx({ groupId: 'g2' }), { kind: 'all', scope: 'all', q: '', grupo: 'g1' }), false);
  assert.equal(matchesTransaction(tx({ groupId: null }), { kind: 'all', scope: 'all', q: '', grupo: NO_GROUP }), true);
  const list = [tx({ groupId: 'g1' }), tx({ groupId: null })];
  assert.equal(validGroupParam('g1', list), 'g1');
  assert.equal(validGroupParam(NO_GROUP, list), NO_GROUP);
  assert.equal(validGroupParam('nope', list), '');
  assert.equal(validGroupParam('', list), '');
});
