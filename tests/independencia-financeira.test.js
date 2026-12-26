'use strict';
// Cálculo puro de independência financeira: casos de referência, estados e premissas ausentes.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { METODOLOGIA, simular } = require('../actual/independencia-financeira.js');

/** Valores em centavos; renda líquida de R$ 20.000 por mês. */
const caso = (over = {}) => ({ despesaAnual: 21600000, patrimonioElegivel: 0, aporteAnual: 2400000,
  taxaRetirada: 0.04, retornoReal: 0.05, ...over });

/** Ano (fim do ano) em que a meta é atingida, aporte no fim de cada ano. */
function anoQueAtinge({ patrimonioElegivel, aporteAnual, retornoReal }, meta) {
  let saldo = patrimonioElegivel;
  for (let ano = 1; ano <= 200; ano += 1) {
    saldo = saldo * (1 + retornoReal) + aporteAnual;
    if (saldo >= meta) return ano;
  }
  return null;
}

for (const { nome, despesaAnual, aporteAnual, meta, anos, ano } of [
  { nome: 'aportes de 10%', despesaAnual: 21600000, aporteAnual: 2400000, meta: 540000000, anos: 51.35, ano: 52 },
  { nome: 'aportes de 20%', despesaAnual: 19200000, aporteAnual: 4800000, meta: 480000000, anos: 36.72, ano: 37 },
]) {
  test(`referência, ${nome}: meta e prazo conferidos por simulação ano a ano`, () => {
    const entrada = caso({ despesaAnual, aporteAnual });
    const r = simular(entrada);
    assert.equal(r.meta.valor, meta);
    assert.equal(r.progresso.valor, 0);
    assert.equal(r.retiradaMensal.valor, 0);
    assert.equal(r.prazo.estado, 'calculado');
    assert.ok(Math.abs(r.prazo.anos - anos) <= 0.01, String(r.prazo.anos));
    assert.equal(anoQueAtinge(entrada, r.meta.valor), ano);
  });
}

test('progresso e retirada mensal potencial', () => {
  const r = simular(caso({ patrimonioElegivel: 135000000 }));
  assert.equal(r.progresso.valor, 0.25);
  assert.equal(r.retiradaMensal.valor, 450000);
});

for (const { nome, entrada, estado, anos } of [
  { nome: 'meta já atingida', entrada: { patrimonioElegivel: 540000000 }, estado: 'meta_atingida', anos: 0 },
  { nome: 'atingida mesmo sem retorno informado', entrada: { patrimonioElegivel: 600000000, retornoReal: null },
    estado: 'meta_atingida', anos: 0 },
  { nome: 'aporte zero com retorno sobre o patrimônio', entrada: { aporteAnual: 0, patrimonioElegivel: 270000000 },
    estado: 'aporte_zero', anos: Math.log(2) / Math.log(1.05) },
  { nome: 'aporte zero sem patrimônio', entrada: { aporteAnual: 0 }, estado: 'inalcancavel', anos: null },
  { nome: 'retorno zero', entrada: { retornoReal: 0 }, estado: 'retorno_zero', anos: 225 },
  { nome: 'retorno zero e aporte zero', entrada: { retornoReal: 0, aporteAnual: 0, patrimonioElegivel: 100 },
    estado: 'inalcancavel', anos: null },
  { nome: 'retorno negativo alcançável', entrada: { retornoReal: -0.01, aporteAnual: 10800000 },
    estado: 'retorno_negativo', anos: Math.log(1 - 0.5) / Math.log(0.99) },
  { nome: 'retorno negativo com teto abaixo da meta', entrada: { retornoReal: -0.01 },
    estado: 'inalcancavel', anos: null },
  { nome: 'resgate líquido maior que o rendimento', entrada: { aporteAnual: -100, patrimonioElegivel: 1000 },
    estado: 'inalcancavel', anos: null },
  { nome: 'patrimônio elegível negativo', entrada: { patrimonioElegivel: -100 },
    estado: 'patrimonio_negativo', anos: null },
]) {
  test(`estado do prazo: ${nome}`, () => {
    const { prazo } = simular(caso(entrada));
    assert.equal(prazo.estado, estado);
    if (anos === null) {
      assert.equal(prazo.anos, null);
      assert.ok(prazo.motivo);
    } else assert.ok(Math.abs(prazo.anos - anos) <= 0.01, String(prazo.anos));
  });
}

test('sem taxa de retirada, tudo o que depende dela é null com motivo', () => {
  const r = simular(caso({ taxaRetirada: null }));
  for (const item of [r.meta, r.progresso, r.retiradaMensal]) {
    assert.equal(item.valor, null);
    assert.match(item.motivo, /taxaRetirada/);
  }
  assert.equal(r.prazo.anos, null);
  assert.equal(r.prazo.estado, 'indisponivel');
});

test('sem retorno, só o prazo fica null', () => {
  const r = simular(caso({ retornoReal: null }));
  assert.equal(r.meta.valor, 540000000);
  assert.equal(r.progresso.valor, 0);
  assert.equal(r.prazo.anos, null);
  assert.match(r.prazo.motivo, /retornoReal/);
});

test('medida ausente não vira zero', () => {
  const semDespesa = simular(caso({ despesaAnual: null }));
  assert.equal(semDespesa.meta.valor, null);
  assert.equal(semDespesa.prazo.estado, 'indisponivel');
  const semPatrimonio = simular(caso({ patrimonioElegivel: null }));
  assert.equal(semPatrimonio.meta.valor, 540000000);
  assert.equal(semPatrimonio.progresso.valor, null);
  assert.equal(semPatrimonio.retiradaMensal.valor, null);
  assert.equal(semPatrimonio.prazo.anos, null);
  const semAporte = simular(caso({ aporteAnual: null }));
  assert.equal(semAporte.progresso.valor, 0);
  assert.equal(semAporte.prazo.anos, null);
});

test('custo de vida não positivo não produz meta', () => {
  const r = simular(caso({ despesaAnual: 0 }));
  assert.equal(r.meta.valor, null);
  assert.equal(r.prazo.anos, null);
});

test('o prazo nunca é infinito, NaN ou negativo', () => {
  for (const retornoReal of [-0.5, -0.01, -1e-12, 0, 1e-12, 0.05, 0.5]) {
    for (const aporteAnual of [-1e7, 0, 1, 1e9]) {
      for (const patrimonioElegivel of [0, 1, 1e8, 1e12]) {
        const { anos } = simular(caso({ retornoReal, aporteAnual, patrimonioElegivel })).prazo;
        assert.ok(anos === null || (Number.isFinite(anos) && anos >= 0), `${retornoReal} ${aporteAnual} ${anos}`);
      }
    }
  }
});

test('a metodologia é versionada', () => {
  assert.equal(METODOLOGIA, 'independencia-financeira/1');
});
