// @ts-check
'use strict';
// Tooltips do Plano: uma explicação curta, sem repetir número nem rótulo da tela.
// Os produtores puros moram em web/plano-model.js; a página só passa o mês e o
// payload. Valor ausente nunca entra numa soma como zero.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/plano-model');

const ptContext = createLocaleContext('pt-BR');
const enContext = createLocaleContext('en');
const pt = model.createForLocale(ptContext);
const en = model.createForLocale(enContext);

/** Sem NBSP, para comparar texto. */
const flat = text => text.replace(/\u00a0/g, ' ');

function planoData(overrides = {}) {
  const allocation = {
    incomeBasis: 1000000,
    parcels: { fixed: 400000, guiltFree: 200000, savings: 50000, investment: 100000, other: 250000 },
    expenses: { categorizedOther: 150000, hidden: 50000, uncategorized: 50000 },
    ...overrides.allocation,
  };
  return {
    regime: 'current',
    income: { effective: 1000000, pillarBase: 1000000, received: 1000000, budgeted: 1000000, ...overrides.income },
    classification: { enabled: { fixed: true, guiltFree: true } },
    expenses: allocation.expenses,
    allocation,
    pillars: {
      fixed: { amount: 400000, pct: 40, target: 70, targetAmount: 700000, targetKind: 'ratio', ok: true, state: 'ok' },
      guiltFree: { amount: 200000, pct: 20, target: 20, targetAmount: 200000, targetKind: 'ratio', ok: true, state: 'warn' },
      savings: { amount: 50000, pct: 5, target: 10, targetAmount: 100000, targetKind: 'ratio', ok: false, state: 'warn' },
      investment: { amount: 100000, pct: 10, target: 5, targetAmount: 50000, targetKind: 'amount', ok: true, state: 'ok' },
      ...overrides.pillars,
    },
  };
}

const segment = (view, key) => view.segments.find(item => item.key === key);

const tipOf = (model_, view, key) => model_.compositionSegmentTip(segment(view, key));

test('composição: pilar diz só o nome; Não alocado, Outros e resgate explicam o que são', () => {
  const data = planoData({ allocation: { incomeBasis: 1000000, parcels: {
    fixed: 400000, guiltFree: 200000, savings: -50000, investment: 100000, other: 250000 } } });
  const view = pt.compositionView(data, 'Jul/26');
  assert.equal(tipOf(pt, view, 'fixed'), 'Fixos');
  assert.match(tipOf(pt, view, 'savings'), /^Dinheiro retirado da Reserva ou dos Investimentos/);
  assert.match(tipOf(pt, view, 'unallocated'), /ainda não foi gasto, guardado/);
  assert.match(tipOf(pt, view, 'other'), /nenhum dos quatro pilares/);
});

const SLIP = { state: 'regular', regularNet: 600000, regularBasis: 800000 };
/** @type {Array<[string, Record<string, any>, RegExp]>} */
const HEAD_CASES = [
  ['com holerite', { kind: 'received', income: { payroll: SLIP }, base: 800000 },
    /^Além do que caiu na conta, soma os descontos do holerite; o 13º e outros pagamentos extras ficam fora\.$/],
  ['com holerite e receita esperada', { kind: 'projected', income: { payroll: SLIP }, base: 800000 },
    /descontos do holerite e a receita ainda esperada/],
  ['salário pendente', { kind: 'projected', income: { payroll: { state: 'forecast' } }, base: 800000 },
    /estimativa tirada do último holerite/],
  ['sem holerite, só o recebido (orçado menor)', { kind: 'projected',
    income: { source: 'received-only', budgeted: 100000, received: 800000 }, base: 800000 },
    /Sem holerite, considera a receita que entra na conta/],
  ['sem holerite, com orçado', { kind: 'projected', income: { source: 'tracking-budget' }, base: 1 },
    /receita esperada na conta/],
  ['mediana', { kind: 'median', income: {}, base: 1200000 },
    /maior entre o valor típico dos meses fechados/],
  ['mês futuro', { kind: 'projected', future: true, income: {}, base: 1000000 },
    /ainda não começou/],
  ['Envelope aberto', { kind: 'projected', mode: 'envelope', income: {}, base: 900000 },
    /No Envelope, considera o que já entrou e o que está agendado/],
  ['Envelope fechado', { kind: 'received', mode: 'envelope', income: {}, base: 900000 },
    /No Envelope, considera o que entrou no mês/],
];
for (const [name, options, expected] of HEAD_CASES) {
  test(`tooltip da receita-base: ${name}, sem repetir número da tela`, () => {
    const tip = flat(pt.headTip({ mode: 'tracking', ...options }));
    assert.match(tip, expected);
    assert.doesNotMatch(tip, /R\$|não tem orçado|sem orçado/i);
    assert.doesNotMatch(tip, /indisponíveis/);
  });
}

test('tooltip da receita-base: sem base, os percentuais são indisponíveis, não 0%', () => {
  for (const base of [0, null]) {
    const tip = pt.headTip({ kind: 'received', mode: 'tracking', income: {}, base });
    assert.match(flat(tip), /percentuais dos pilares ficam indisponíveis — não são 0%/);
  }
});

test('título do Histórico explica o gráfico sem valores', () => {
  assert.match(ptContext.t('plano:history.tooltip'),
    /^Mostra como a receita-base foi usada em cada mês\./);
  assert.match(enContext.t('plano:history.tooltip'), /^Shows how base income was used/);
});

test('inglês: mediana sem receita elegível explica o recebido fora da comparação', () => {
  const view = en.baseFormationView({
    income: {
      effective: 1200000, pillarBase: 1000000, pillarBaseKind: 'median',
      referenceBase: 1000000, referenceMonths: 6,
      received: 1200000, source: 'received-only',
      payroll: { state: 'none' },
    },
  });
  assert.equal(view.total, 1000000);
  assert.deepEqual(view.components.map(row => row.key), ['median']);
  const note = view.note.replace(/\u00a0/g, ' ');
  assert.match(note, /R\$ 12,000\.00/);
  assert.match(note, /outside the comparison|does not count as known income/i);
});

test('inglês: mesmas explicações curtas', () => {
  const view = en.compositionView(planoData(), 'Jul/26');
  assert.match(tipOf(en, view, 'other'), /none of the four pillars/);
  const head = en.headTip({ kind: 'median', mode: 'tracking', income: {}, base: 1200000 });
  assert.match(head, /^Percentages and caps are calculated on this amount\./);
  assert.match(head, /typical closed month/);
});
