'use strict';
// Relatório da página de Tags: catálogo e detalhe da tag, com os mesmos
// números do motor do Pergunte (`summarizeSpending` por tag).
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const tags = require('../actual/tags.js');
const { summarizeSpending } = require('../actual/pergunte.js');
const { catalogReport, tagDetail } = require('../actual/tags-report.js');

const row = (id, date, amount, notes, extra = {}) => ({
  id, date, amount, notes, payeeName: 'Loja', payeeId: 'p1', categoryId: 'c1', categoryName: 'Lazer',
  accountId: 'a1', accountName: 'Conta B', flowKind: amount < 0 ? 'despesa' : 'receita', currency: 'BRL', offBudget: false,
  transferAccount: null, ...extra,
});

const TX = [
  row('t1', '2026-06-02', -20000, '#viagem #trabalho'),
  row('t2', '2026-06-03', -10000, '#viagem'),
  row('t3', '2026-06-04', -5000, 'sem tag'),
  row('t4', '2026-06-05', -3000, '#Viagem'),
  row('t5', '2026-06-06', -4000, '##escape #trabalho'),
  row('t6', '2026-06-07', -1000, '#férias-2026'),
  row('t7', '2026-06-08', -700, '#noronha-2026'),
  row('t8', '2026-06-09', -800, '#noronha-2026-extra'),
  row('t9', '2026-06-10', -900, '#viagem', { flowKind: 'transferencia', transferAccount: 'Poupança' }),
  row('t10', '2026-06-11', -1000, '#viagem', { offBudget: true }),
  row('t11', '2026-06-12', -1100, '#viagem', { currency: 'USD', accountName: 'Conta Global (USD)' }),
  row('t12', '2026-06-12', 50000, '#salario #viagem'),
  row('t13', '2026-06-13', 2000, '#viagem'),
  row('t14', '2026-06-14', -6000, '', { parentNotes: '#viagem' }),
];

const REGISTERED = [
  { id: 'tag-viagem', tag: 'Viagem', color: '#f00', description: 'Férias', hidden: false },
  { id: 'tag-trabalho', tag: 'trabalho', color: null, description: null, hidden: false },
  { id: 'tag-oculta', tag: 'oculta', color: '#000', description: null, hidden: true },
];

const RANGE = { from: '2026-06-01', to: '2026-06-30' };

test('catálogo usa os mesmos números do agregar por tag do motor', () => {
  const report = catalogReport(TX, REGISTERED, RANGE);
  const agregado = summarizeSpending(TX, { ...RANGE, flow: 'ambos', groupBy: 'tag' });
  const porTag = new Map(agregado.rows.filter(item => item.label !== '(sem tag)')
    .map(item => [tags.tagKey(item.label), item.amount === null ? null : -item.amount]));

  assert.deepEqual(report.coverage, RANGE);
  assert.deepEqual(report.tags.map(item => [item.tag, item.registered, item.transactionCount]), [
    ['férias-2026', false, 1], ['noronha-2026', false, 1], ['noronha-2026-extra', false, 1],
    ['salario', false, 1], ['trabalho', true, 2], ['Viagem', true, 5],
  ]);
  for (const item of report.tags.filter(tag => tag.transactionCount > 0)) {
    assert.equal(item.net, porTag.get(tags.tagKey(item.tag)), item.tag);
  }
  assert.equal(report.unregisteredCount, 4);
  assert.equal(report.untaggedCount, 2);
  assert.equal(report.tags.find(item => item.tag === 'Viagem').net, -19000, 'receita com a tag reduz o custo');
  assert.equal(report.tags.some(item => item.tag === 'oculta'), false);
  assert.equal(report.tags.some(item => item.partial), false);
});

test('catálogo não trunca o líquido das tags quando o período passa de 20 grupos', () => {
  const rows = [row('sem-tag', '2026-06-01', -5000, '')];
  for (let i = 1; i <= 21; i += 1) {
    rows.push(row('g' + i, '2026-06-02', -(i * 100), '#tag-' + String(i).padStart(2, '0')));
  }
  const truncado = summarizeSpending(rows, { ...RANGE, flow: 'ambos', groupBy: 'tag' });
  assert.equal(truncado.rows.length, 20, 'o padrão do motor limita a 20 grupos');
  assert.equal(truncado.rows.some(item => tags.tagKey(item.label) === 'tag-21'), false, 'a 21ª tag some do agregado padrão');

  const report = catalogReport(rows, [], RANGE);
  assert.equal(report.tags.length, 21);
  for (let i = 1; i <= 21; i += 1) {
    const item = report.tags.find(tag => tag.tag === 'tag-' + String(i).padStart(2, '0'));
    assert.equal(item.net, i * 100, item.tag + ' mantém o custo líquido, sem cair para zero');
  }
});

test('catálogo declara transferências, fora do orçamento e USD, sem somar moedas', () => {
  const report = catalogReport(TX, REGISTERED, RANGE);
  const grupos = new Map(report.excluded.groups.map(item => [item.reason + '|' + item.currency, item]));
  assert.equal(report.excluded.count, 3);
  assert.equal(report.tags.find(item => item.tag === 'Viagem').transactionCount, 5, 't9/t10/t11 ficam fora');
  assert.deepEqual(grupos.get('transferencias|BRL').count, 1);
  assert.deepEqual(grupos.get('fora-do-orcamento|BRL').count, 1);
  assert.deepEqual([grupos.get('usd|USD').count, grupos.get('usd|USD').total], [1, -1100]);
});

test('detalhe da tag reaproveita o motor e decompõe despesa, receita, categoria e mês', () => {
  const detail = tagDetail(TX, REGISTERED, { ...RANGE, tag: 'viagem' });
  const agregado = summarizeSpending(TX, { ...RANGE, flow: 'ambos', groupBy: 'tag', tags: ['viagem'], tagMatch: 'any' });
  const grupo = agregado.rows.find(item => tags.tagKey(item.label) === 'viagem');
  assert.equal(detail.net, -grupo.amount);
  assert.equal(detail.net, -19000);
  assert.equal(detail.expenses, 33000);
  assert.equal(detail.income, 52000);
  assert.equal(detail.tag.transactionCount, 5);
  assert.deepEqual([detail.tag.firstTransactionDate, detail.tag.lastTransactionDate], ['2026-06-02', '2026-06-13']);
  assert.deepEqual(detail.otherTags, { count: 2, tags: [{ tag: 'salario', count: 1 }, { tag: 'trabalho', count: 1 }] });
  assert.deepEqual(detail.byCategory, [{ label: 'Lazer', amount: -19000 }]);
  assert.deepEqual(detail.byMonth, [{ label: '2026-06', amount: -19000 }]);
});

test('sobreposição: cada tag tem o seu total e a soma dos grupos passa do total', () => {
  const report = catalogReport(TX, REGISTERED, RANGE);
  const viagem = report.tags.find(item => item.tag === 'Viagem');
  const trabalho = report.tags.find(item => item.tag === 'trabalho');
  const agregado = summarizeSpending(TX, { ...RANGE, flow: 'ambos', groupBy: 'tag' });
  assert.equal(agregado.overlappingGroups, true);
  assert.equal(report.overlapping, true);
  assert.ok(Math.abs(viagem.net) + Math.abs(trabalho.net) > Math.abs(agregado.total));
});

test('lançamento sem valor entra na contagem e nas datas, vira parcial e nunca zero', () => {
  const rows = [
    row('v1', '2026-06-02', -20000, '#viagem'),
    row('v2', '2026-06-20', null, '#viagem #nova-tag', { flowKind: 'despesa' }),
    row('v3', '2026-06-25', null, '#nova-tag', { flowKind: 'despesa' }),
  ];
  const report = catalogReport(rows, [], RANGE);
  const viagem = report.tags.find(item => item.tag === 'viagem');
  assert.deepEqual([viagem.transactionCount, viagem.firstTransactionDate, viagem.lastTransactionDate], [2, '2026-06-02', '2026-06-20']);
  assert.deepEqual([viagem.net, viagem.partial, viagem.missingAmount], [20000, true, 1]);
  const nova = report.tags.find(item => item.tag === 'nova-tag');
  assert.deepEqual([nova.net, nova.partial, nova.missingAmount], [null, true, 2]);

  const detail = tagDetail(rows, [], { ...RANGE, tag: 'nova-tag' });
  assert.equal(detail.net, null, 'só sem valor: desconhecido, nunca 0');
  assert.equal(detail.expenses, null);
  assert.equal(detail.income, null);
  assert.deepEqual([detail.partial, detail.missingAmount], [true, 2]);
  assert.equal(detail.tag.transactionCount, 2);
  assert.deepEqual(detail.byCategory, [], 'sem valor conhecido não inventa categoria');
  assert.deepEqual(detail.byMonth, [], 'sem valor conhecido não inventa série mensal');
});

test('dividida lê só as filhas do período; a nota do pai não é herdada', () => {
  const rows = [
    row('child1', '2026-06-02', -10000, '#viagem', { isChild: true }),
    row('child2', '2026-06-02', -5000, '#viagem', { isChild: true }),
    row('sem-tag', '2026-06-03', -2000, '', { parentNotes: '#viagem' }),
  ];
  const report = catalogReport(rows, [], RANGE);
  assert.equal(report.tags.find(item => item.tag === 'viagem').transactionCount, 2, 'as duas filhas contam uma vez cada');
  assert.equal(report.tags.find(item => item.tag === 'viagem').net, 15000);
  assert.equal(report.untaggedCount, 1);

  const detail = tagDetail(rows, [], { ...RANGE, tag: 'viagem' });
  assert.equal(detail.tag.transactionCount, 2);
  assert.equal(detail.net, 15000);
});

test('ocultas, busca e tag desconhecida seguem o contrato do catálogo', () => {
  const comOcultas = catalogReport(TX, REGISTERED, { ...RANGE, incluirOcultas: true });
  assert.equal(comOcultas.tags.find(item => item.tag === 'oculta').transactionCount, 0);
  const busca = catalogReport(TX, REGISTERED, { ...RANGE, busca: 'FERIAS' });
  assert.deepEqual(busca.tags.map(item => item.tag), ['férias-2026']);
  assert.equal(tagDetail(TX, REGISTERED, { ...RANGE, tag: 'nao-existe' }), null);
  assert.equal(tagDetail(TX, REGISTERED, { ...RANGE, tag: '#Viagem' }).tag.tag, 'Viagem');
});
