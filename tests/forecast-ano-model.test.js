// @ts-check
'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../web/forecast-ano-model.js');
const { anoPayload } = require('./_forecast-ano-fixture.js');

const texto = (/** @type {unknown} */ value) => String(value).replace(/\u00a0/g, ' ');
/** @param {any} payload @returns {any} */
const build = payload => Model.build(payload);

test('cabeçalho: situação antes do ano começar e no meio do ano', () => {
  assert.equal(build(anoPayload()).situation,
    '12 meses projetados · o ano ainda não começou');
  assert.equal(build(anoPayload({ fechados: 3, emCurso: 1 })).situation,
    '3 meses fechados · abril em curso · 8 projetados');
  assert.equal(build(anoPayload({ emCurso: 1 })).situation,
    'janeiro em curso · 11 projetados');
  assert.equal(build(anoPayload({ fechados: 11, emCurso: 1 })).situation,
    '11 meses fechados · dezembro em curso');
});

test('resultado e cards repetem os números do servidor, sem recalcular', () => {
  const data = anoPayload();
  // Números que não fecham entre si: a tela copia o que o servidor publicou.
  data.totais.diferenca.despesa = 111;
  data.totais.projetado.resultado = 222;
  const view = build(data);
  assert.equal(texto(view.head.value), 'R$ 2,22');
  assert.equal(texto(view.head.budget), 'Orçado: R$ 48.000,00');
  const [receita, despesa, caixa] = view.cards;
  assert.equal(texto(receita.value), 'R$ 120.000,00');
  assert.equal(texto(despesa.value), 'R$ 84.000,00');
  assert.equal(texto(despesa.diff), 'R$ 1,11 acima do orçado');
  assert.equal(despesa.diffTone, 'val-neg');
  assert.equal(texto(receita.diff), 'Igual ao orçado');
  assert.equal(texto(caixa.value), 'R$ 50.000,00');
  assert.equal(texto(caixa.budget), 'Orçado: R$ 62.000,00');
  assert.equal(texto(caixa.extra), 'menor em nov: R$ 9.000,00');
});

test('frase de apoio só afirma o que os números mostram', () => {
  const data = anoPayload();
  const phrase = (/** @type {number} */ projetado, /** @type {number|null} */ orcado) => {
    data.totais.projetado.resultado = projetado;
    data.totais.orcado.resultado = orcado;
    data.totais.diferenca.resultado = orcado === null ? null : projetado - orcado;
    return build(data).head.phrase;
  };
  assert.equal(phrase(100, 200), 'O ano fecha no azul, mas o resultado fica abaixo do orçado.');
  assert.equal(phrase(300, 200), 'O ano fecha no azul e acima do orçado.');
  assert.equal(phrase(200, 200), 'O ano fecha no azul, como no orçado.');
  assert.equal(phrase(-100, 200), 'O ano fecha no vermelho e abaixo do orçado.');
  assert.equal(phrase(-100, -200), 'O ano fecha no vermelho, mas acima do orçado.');
  assert.equal(phrase(0, null), 'Receita e despesa do ano se igualam.');
  assert.equal(phrase(100, null), 'O ano fecha no azul.');
  assert.equal(phrase(-100, null), 'O ano fecha no vermelho.');
});

test('sem orçamento e em Envelope, o orçado some com o motivo, nunca como zero', () => {
  const data = anoPayload();
  data.totais.orcado = { receita: null, despesa: null, resultado: null };
  data.totais.diferenca = { receita: null, despesa: null, resultado: null };
  data.totais.motivos.orcado = 'mes_sem_orcamento';
  data.caixa.fimDezembro.orcado = null;
  data.caixa.motivos.orcado = 'mes_sem_orcamento';
  for (const c of data.categorias) Object.assign(c, { orcado: null, diferenca: null });
  const view = build(data);
  assert.equal(view.head.budget, 'Orçado indisponível: há mês sem orçamento no Actual.');
  assert.equal(view.cards[0].budget, view.head.budget);
  assert.equal(view.cards[0].diff, '');
  assert.equal(view.rows.length, 0);
  assert.equal(view.emptyText,
    'Sem orçado para comparar: há mês sem orçamento no Actual.');

  data.budgetMode = 'envelope';
  data.totais.motivos.orcado = 'envelope_sem_orcado';
  assert.equal(build(data).emptyText,
    'Sem orçado para comparar: o modo Envelope não tem orçado para o ano.');
});

test('projetado indisponível mostra travessão e o motivo', () => {
  const data = anoPayload({ fechados: 3, emCurso: 1 });
  data.totais.projetado = { receita: null, despesa: null, resultado: null };
  data.totais.motivos.projetado = 'mes_fechado_sem_dado';
  data.caixa.fimDezembro.projetado = null;
  data.caixa.motivos.projetado = 'caixa_indisponivel';
  data.caixa.menorProjetado = null;
  const view = build(data);
  assert.equal(view.head.value, '—');
  assert.equal(view.head.phrase, 'Resultado indisponível: falta o dado de um mês fechado.');
  assert.equal(view.cards[2].value, '—');
  assert.equal(view.cards[2].extra,
    'Projetado indisponível: o saldo de caixa não pôde ser lido.');
});

test('tabela: até seis que passam do orçado, da maior para a menor', () => {
  const open = build(anoPayload());
  assert.deepEqual(open.rows.map((/** @type {any} */ r) => r.name),
    ['Pet', 'Farmácia', 'Presentes', 'Cinema', 'Combustível', 'Aluguel']);
  assert.deepEqual(open.columns.map((/** @type {any} */ c) => c.label), ['Orçado no ano',
    'Projetado no ano', 'Acima do orçado', 'Orçado por mês', 'Projetado por mês']);
  assert.deepEqual(open.columns.map((/** @type {any} */ c) => c.phone),
    [true, true, true, false, false]);
  assert.equal(texto(open.rows[0].cells[3]), 'R$ 1.000');
  assert.equal(texto(open.rows[0].cells[4]), 'R$ 1.070');

  const mid = build(anoPayload({ fechados: 3, emCurso: 1 }));
  assert.deepEqual(mid.columns.map((/** @type {any} */ c) => c.label), ['Orçado no ano',
    'Gasto até mar', 'Projetado no ano', 'Acima do orçado', 'Pode por mês']);
  assert.deepEqual(mid.columns.map((/** @type {any} */ c) => c.phone),
    [false, false, true, true, true]);
  assert.match(mid.columns[4].tip, /mês ainda aberto/);
});

test('nenhuma categoria acima do orçado e categoria sem nome', () => {
  const data = anoPayload();
  for (const c of data.categorias) c.diferenca = 0;
  assert.equal(build(data).emptyText, 'Nenhuma categoria passa do orçado no ano.');
  Object.assign(data.categorias[0], { categoria: null, tipo: 'sem_categoria', diferenca: 10 });
  assert.equal(build(data).rows[0].name, 'Sem categoria');
});

test('gráfico: séries do servidor; sem mês fechado não há Realizado', () => {
  const open = build(anoPayload()).chart;
  assert.equal(open.projected[11], 3600000);
  assert.equal(open.budget[11], 4800000);
  assert.equal(open.closed, 0);
  assert.deepEqual(open.legend.map((/** @type {any} */ l) => l.kind), ['projected', 'budget']);
  const mid = build(anoPayload({ fechados: 3, emCurso: 1 })).chart;
  assert.deepEqual(mid.legend.map((/** @type {any} */ l) => l.kind),
    ['closed', 'projected', 'budget']);
  const envelope = anoPayload();
  for (const m of envelope.meses) m.orcado.resultadoAcumulado = null;
  assert.deepEqual(build(envelope).chart.legend.map((/** @type {any} */ l) => l.kind),
    ['projected']);
});

test('tooltips para leigo; o de holerite só para quem tem holerite', () => {
  const view = build(anoPayload());
  for (const tip of [view.head.tip, view.cards[2].tip]) {
    assert.ok(tip.length > 40);
    assert.doesNotMatch(tip, /R\$/);
  }
  assert.doesNotMatch(view.cards[0].tip, /holerite/i);
  assert.match(build(anoPayload({ temHolerite: true })).cards[0].tip,
    /holerite.*Relatórios/s);
});

test('leitura incompleta é avisada', () => {
  assert.equal(build(anoPayload()).warning, '');
  assert.match(build({ ...anoPayload(), incomplete: true }).warning, /não puderam ser lidos/);
});

test('sem categoria nenhuma e sem orçamento, não afirma que nada passa do orçado', () => {
  const data = anoPayload();
  data.categorias = [];
  data.totais.motivos.orcado = 'mes_sem_orcamento';
  assert.equal(build(data).emptyText,
    'Sem orçado para comparar: há mês sem orçamento no Actual.');
});
