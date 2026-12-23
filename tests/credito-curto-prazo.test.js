'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeCreditShortTermMonth } = require('../actual/credito-curto-prazo.js');

/** Dias do mês com um saldo repetido (centavos). */
function days(count, balance) {
  return Array.from({ length: count }, (_, i) => ({
    data: `2026-05-${String(i + 1).padStart(2, '0')}`, saldo: balance,
  }));
}

function baseInput(over = {}) {
  return {
    mes: '2026-05', parcial: false,
    receitaBase: { valor: 200000, natureza: 'measured', motivo: null },
    chequeEspecial: [],
    cartoes: [],
    ...over,
  };
}

test('cheque especial: dias no negativo, uso médio e pico, encargos e taxa implícita', () => {
  const balances = [
    ...days(3, 10000),
    ...days(4, -20000),
    ...days(3, 10000),
  ];
  const result = computeCreditShortTermMonth(baseInput({
    chequeEspecial: [
      { contaId: 'a', nome: 'Conta A', moeda: 'BRL', limiteContratado: 100000,
        dias: balances, encargos: { juros: 3000, iof: 200 } },
      { contaId: 'b', nome: 'Conta B', moeda: 'BRL', limiteContratado: 50000,
        dias: days(10, 10000), encargos: { juros: 0, iof: 0 } },
    ],
  }));
  const a = result.chequeEspecial.contas.find(c => c.contaId === 'a');
  assert.equal(a.diasNegativo.valor, 4);
  assert.equal(a.picoUso.valor, 0.2);
  assert.equal(a.usoMedio.valor, 0.08);
  assert.equal(a.encargos.valor, 32);
  assert.equal(a.encargos.numerador, 32);
  assert.equal(a.taxaImplicita.valor, 3200 / 8000);
  assert.equal(a.taxaImplicita.numerador, 32);
  assert.equal(a.taxaImplicita.denominador, 80);
  assert.equal(a.taxaImplicita.natureza, 'measured');

  const b = result.chequeEspecial.contas.find(c => c.contaId === 'b');
  assert.equal(b.diasNegativo.valor, 0);
  assert.equal(b.taxaImplicita.valor, null);
  assert.match(b.taxaImplicita.motivo, /sem uso/);
  assert.equal(b.taxaImplicita.numerador, 0, 'encargos zerados continuam publicados');

  assert.equal(result.chequeEspecial.total.diasNegativo.valor, 4);
  assert.equal(result.chequeEspecial.total.encargos.valor, 32);
  assert.equal(result.chequeEspecial.total.taxaImplicita.valor, 0.4);
  assert.equal(result.chequeEspecial.total.usoMedio.valor, Math.round((80000 / 10 / 150000) * 1e6) / 1e6);
  assert.equal(result.chequeEspecial.total.picoUso.valor, Math.round((20000 / 150000) * 1e6) / 1e6);
});

test('cheque especial: encargos ausentes ficam null com motivo, nunca zero', () => {
  const result = computeCreditShortTermMonth(baseInput({
    chequeEspecial: [{ contaId: 'a', nome: 'A', moeda: 'BRL', limiteContratado: 100000,
      dias: days(5, -50000), encargos: null, encargosMotivo: 'fonte de juros indisponível' }],
  }));
  const a = result.chequeEspecial.contas[0];
  assert.equal(a.encargos.valor, null);
  assert.equal(a.encargos.motivo, 'fonte de juros indisponível');
  assert.equal(a.taxaImplicita.valor, null);
  assert.equal(a.taxaImplicita.motivo, 'fonte de juros indisponível');
});

test('cartão: maior uso no fechamento e fatura ÷ receita-base', () => {
  const result = computeCreditShortTermMonth(baseInput({
    cartoes: [{
      contaId: 'card', nome: 'Cartão', moeda: 'BRL', limite: 100000,
      fechamentos: [
        { data: '2026-05-10', usado: 75000, fatura: 50000 },
        { data: '2026-05-25', usado: 60000, fatura: 40000 },
      ],
      dias: days(10, -75000),
    }],
  }));
  const card = result.cartao.cartoes[0];
  assert.equal(card.usoNoFechamento.valor, 0.75);
  assert.equal(card.faixaUso, 'critico', '75% já é crítico na fonte única');
  assert.equal(card.faturaFechada.valor, 900);
  assert.equal(card.faturaSobreReceita.valor, 90000 / 200000);
  assert.equal(card.faixaFatura, 'critico', '45% está acima de 35%');
});

test('fatura ÷ receita: bordas de 25% e 35% usam a fonte única', () => {
  const at = (fatura) => computeCreditShortTermMonth(baseInput({
    cartoes: [{ contaId: 'c', nome: 'C', moeda: 'BRL', limite: 1000000,
      fechamentos: [{ data: '2026-05-10', usado: 100000, fatura }] }],
  })).cartao.cartoes[0];
  assert.equal(at(50000).faixaFatura, 'ok');
  assert.equal(at(50001).faixaFatura, 'atencao');
  assert.equal(at(70000).faixaFatura, 'atencao');
  assert.equal(at(70001).faixaFatura, 'critico');
});

test('uso combinado: cartões + cheque especial no pico do mês, só em BRL', () => {
  const result = computeCreditShortTermMonth(baseInput({
    chequeEspecial: [{ contaId: 'a', nome: 'Conta', moeda: 'BRL', limiteContratado: 100000,
      dias: days(5, -20000), encargos: { juros: 0, iof: 0 } }],
    cartoes: [
      { contaId: 'c1', nome: 'Cartão BRL', moeda: 'BRL', limite: 100000,
        fechamentos: [{ data: '2026-05-10', usado: 75000, fatura: 50000 }], dias: days(5, -75000) },
      { contaId: 'c2', nome: 'Cartão USD', moeda: 'USD', limite: 100000,
        fechamentos: [{ data: '2026-05-10', usado: 90000, fatura: 90000 }], dias: days(5, -90000) },
    ],
  }));
  assert.equal(result.usoCombinado.pico.valor, 95000 / 200000);
  assert.equal(result.usoCombinado.pico.numerador, 950);
  assert.equal(result.usoCombinado.pico.denominador, 2000);
  const usd = result.cartao.cartoes.find(c => c.contaId === 'c2');
  assert.equal(usd.usoNoFechamento.valor, 0.9, 'percentual calculado na moeda nativa');
  assert.equal(usd.faturaSobreReceita.valor, null);
  assert.match(usd.faturaSobreReceita.motivo, /USD/);
  assert.equal(result.cartao.total.usoNoFechamento.valor, 0.75);
});

test('mês em andamento marca parcial e ausência de dados vira null com motivo', () => {
  const result = computeCreditShortTermMonth({
    mes: '2026-05', parcial: true,
    receitaBase: { valor: null, natureza: 'estimated', motivo: 'receita-base indisponível' },
    chequeEspecial: [],
    cartoes: [],
  });
  assert.equal(result.parcial, true);
  assert.equal(result.mes, '2026-05');
  assert.equal(result.cartao.total.usoNoFechamento.valor, null);
  assert.ok(result.cartao.total.usoNoFechamento.motivo);
  assert.equal(result.usoCombinado.pico.valor, null);
  assert.ok(result.usoCombinado.pico.motivo);
});
