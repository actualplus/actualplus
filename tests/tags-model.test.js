'use strict';
// Modelo de apresentação da página de Tags (puro, sem DOM).
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n.js');
const model = require('../web/tags-model.js');

const ctx = createLocaleContext('pt-BR');
const M = model.createForLocale(ctx);

const TAGS = [
  { tag: 'Viagem', id: 'tag-viagem', registered: true, hidden: false, transactionCount: 3 },
  { tag: 'férias-2026', id: null, registered: false, hidden: false, transactionCount: 1 },
  { tag: 'oculta', id: 'tag-oculta', registered: true, hidden: true, transactionCount: 0 },
];

test('período padrão termina no mês escolhido: 12 meses, hoje ou fim do mês fechado', () => {
  assert.deepEqual(M.periodForMonth('2026-06', '2026-06-15'), { from: '2025-07-01', to: '2026-06-15' });
  assert.deepEqual(M.periodForMonth('2026-05', '2026-06-15'), { from: '2025-06-01', to: '2026-05-31' });
  assert.deepEqual(M.periodForMonth('2026-01', '2026-06-15'), { from: '2025-02-01', to: '2026-01-31' });
});

test('rótulo do período usa os meses das pontas no idioma da página', () => {
  assert.equal(M.periodLabel({ from: '2025-07-01', to: '2026-06-30' }), 'Jul/25 a Jun/26');
  assert.equal(M.periodLabel({ from: '2026-06-01', to: '2026-06-15' }), 'Jun/26');
  const enModel = model.createForLocale(createLocaleContext('en'));
  assert.equal(enModel.periodLabel({ from: '2025-07-01', to: '2026-06-30' }), 'Jul/25 to Jun/26');
});

test('busca ignora caixa e acento; ocultas ficam fora salvo quando pedidas', () => {
  assert.deepEqual(M.searchTags(TAGS, 'FERIAS').map(item => item.tag), ['férias-2026']);
  assert.deepEqual(M.searchTags(TAGS, 'viag').map(item => item.tag), ['Viagem']);
  assert.deepEqual(M.visibleTags(TAGS, { showHidden: false }).map(item => item.tag), ['Viagem', 'férias-2026']);
  assert.deepEqual(M.visibleTags(TAGS, { showHidden: true }).map(item => item.tag), ['Viagem', 'férias-2026', 'oculta']);
  assert.deepEqual(M.visibleTags(TAGS, { showHidden: false, term: 'ocu' }).map(item => item.tag), []);
});

test('seleção mantém a tag atual enquanto ela existir e cai na primeira quando não', () => {
  assert.equal(M.selectionOf(TAGS, 'férias-2026').tag, 'férias-2026');
  assert.equal(M.selectionOf(TAGS, 'nao-existe').tag, 'Viagem');
  assert.equal(M.selectionOf([], 'Viagem'), null);
  assert.equal(M.tagKeyOf('#Viagem'), 'viagem');
});

test('custo líquido veste receita em verde com "+" e despesa em vermelho sem sinal', () => {
  assert.deepEqual(M.costView(12345), { text: 'R$\u00a0123,45', cls: 'val-out' });
  assert.deepEqual(M.costView(-5000), { text: '+R$\u00a050,00', cls: 'val-pos' });
  assert.deepEqual(M.costView(0), { text: 'R$\u00a00,00', cls: '' });
  assert.deepEqual(M.costView(null), { text: '—', cls: '' });
  assert.deepEqual(M.amountView('expense', 12345), { text: 'R$\u00a0123,45', cls: 'val-out' });
  assert.deepEqual(M.amountView('income', 12345), { text: 'R$\u00a0123,45', cls: 'val-pos' });
  assert.deepEqual(M.amountView('expense', null), { text: '—', cls: '' });
});

test('cards brutos não repetem o custo líquido quando só há um lado com valor', () => {
  assert.deepEqual(M.grossCards({ expenses: 19000, income: 0 }), { expenses: false, income: true },
    'sem receita, Despesas repetiria o Custo líquido');
  assert.deepEqual(M.grossCards({ expenses: 0, income: 780000 }), { expenses: true, income: false },
    'sem despesa, Receitas repetiria o Custo líquido');
  assert.deepEqual(M.grossCards({ expenses: 19000, income: 5000 }), { expenses: true, income: true });
  assert.deepEqual(M.grossCards({ expenses: null, income: null }), { expenses: true, income: true },
    'ausência de valor não vira zero nem esconde card');
});

test('texto do Líquido de Tags confere com o valor exibido: custo sem sinal, entrada com "+"', () => {
  const cost = M.costView(12345);
  const inflow = M.costView(-5000);
  const tips = ['tags:list.netTip', 'tags:detail.netTip'].map(key => ctx.t(key));
  for (const tip of tips) {
    assert.match(tip, /^Despesas menos receitas com esta tag\. Sem sinal é custo; com \+, entrou mais do que saiu\./);
    assert.doesNotMatch(tip, /Positivo é custo|negativo|\+ = entrou/);
  }
  assert.match(ctx.t('tags:detail.netTip'), /Estornos reduzem a despesa/);
  // O valor de custo aparece em vermelho sem sinal; o de entrada líquida, em
  // verde com "+". O texto é conferido contra o que está exibido em cada caso.
  assert.doesNotMatch(cost.text, /^[+−-]/);
  assert.match(cost.text, /^R\$/);
  assert.equal(cost.cls, 'val-out');
  assert.match(inflow.text, /^\+R\$/);
  assert.equal(inflow.cls, 'val-pos');
  for (const tip of tips) {
    assert.match(tip, new RegExp(cost.text.startsWith('+') ? 'Positivo é custo' : 'Sem sinal é custo'));
    assert.match(tip, new RegExp(inflow.text.startsWith('+') ? 'com \\+, entrou mais do que saiu' : 'negativo'));
  }
});

test('metadados do detalhe: contagem com plural, primeira e última data', () => {
  const one = M.detailMeta({ tag: { transactionCount: 1, firstTransactionDate: '2026-01-02', lastTransactionDate: '2026-01-02' } });
  assert.equal(one.count, '1 lançamento');
  assert.equal(one.dates, '02/01/2026');
  const many = M.detailMeta({ tag: { transactionCount: 3, firstTransactionDate: '2026-01-02', lastTransactionDate: '2026-03-04' } });
  assert.equal(many.count, '3 lançamentos');
  assert.equal(many.dates, '02/01/2026 · 04/03/2026');
  const none = M.detailMeta({ tag: { transactionCount: 0 } });
  assert.equal(none.count, '0 lançamento');
  assert.equal(none.dates, '');
});

test('outras tags resumem a sobreposição em texto', () => {
  const text = M.otherTagsText({ count: 2, tags: [{ tag: 'salario', count: 1 }, { tag: 'trabalho', count: 1 }] });
  assert.match(text, /2/);
  assert.match(text, /salario/);
  assert.match(text, /trabalho/);
  assert.equal(M.otherTagsText({ count: 0, tags: [] }), '—');
});

test('classifica o vazio: sem cadastro nenhum e sem lançamento no período', () => {
  assert.equal(M.emptyKind({ tags: [], untaggedCount: 0 }), 'no-tags');
  assert.equal(M.emptyKind({ tags: [{ tag: 'a', transactionCount: 0 }], untaggedCount: 0 }), 'no-transactions');
  assert.equal(M.emptyKind({ tags: [{ tag: 'a', transactionCount: 1 }], untaggedCount: 2 }), null);
});
