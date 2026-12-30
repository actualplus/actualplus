'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildHistoricalGrade, temDadoReport } = require('../actual/grade-historica.js');

/** Relatório mínimo no formato de fetchMonthlySpendingReport. */
function makeReport(over = {}) {
  return {
    income: { effective: 2500000, budgeted: 2400000, received: 2500000, categories: [
      { name: 'Salário', budgeted: 2400000, received: 2400000 },
      { name: 'Reembolsos', budgeted: 0, received: 100000 },
    ] },
    fixos: { budgeted: 900000, spent: 920000, groups: [
      { group: '🏠 Moradia', budgeted: 500000, spent: 500000, categories: [
        { name: 'Aluguel', budgeted: 500000, spent: 500000 },
      ] },
      { group: '🚕 Transporte Urbano e Apps', budgeted: 400000, spent: 420000, categories: [
        { name: '⛽ Combustível', budgeted: 400000, spent: 420000 },
      ] },
    ] },
    guiltFree: { budgeted: 400000, spent: 410000, groups: [
      { group: '🍿 Lazer', budgeted: 400000, spent: 410000, categories: [
        { name: 'Cinema/Shows', budgeted: 400000, spent: 410000 },
      ] },
    ] },
    other: { budgeted: 0, spent: 50000, groups: [
      { group: '🧾 Diversos', budgeted: 0, spent: 50000, categories: [
        { name: 'Avulsos', budgeted: 0, spent: 50000 },
      ] },
    ] },
    hiddenExpenses: 30000,
    unplanned: { uncategorized: { total: 20000, count: 2 } },
    expenses: { total: 1430000 },  // 920000 + 410000 + 50000 + 30000 + 20000
    investimento: { spent: 100000, budgeted: 100000 },
    reserva: { spent: 30000, budgeted: 50000 },
    ...over,
  };
}

const UM_MES = [{ month: '2026-07', label: 'jul/26', report: makeReport() }];

function makeEnvelopeReport(over = {}) {
  return makeReport({
    budgetSemantics: { mode: 'envelope', available: true },
    fixos: { allocated: 600000, carriedIn: 100000, capacity: 700000,
      available: 250000, overspentAmount: 0, spent: 450000, groups: [] },
    guiltFree: { allocated: 200000, carriedIn: 50000, capacity: 250000,
      available: 75000, overspentAmount: 0, spent: 100000, groups: [] },
    other: { allocated: 0, carriedIn: 0, capacity: 0,
      available: 0, overspentAmount: 0, spent: 0, groups: [] },
    expenses: { total: 550000 },
    ...over,
  });
}

test('GRADE HIST: Σ buckets fecha com expenses.total + aportes', () => {
  const g = buildHistoricalGrade(UM_MES);
  const somaDespesa = ['fixos', 'guilt', 'outros']
    .map(k => g.buckets.find(b => b.key === k).values[0])
    .reduce((s, v) => s + v, 0);
  assert.equal(somaDespesa, 1430000, 'os três buckets de despesa somam expenses.total');
  assert.equal(g.months[0].despesa, 1430000);
  assert.equal(g.months[0].aportes, 130000);
  assert.equal(g.months[0].destinado, 1560000);
  assert.equal(g.months[0].saldo, 2500000 - 1560000);
});

test('GRADE HIST: Outros carrega as folhas sintéticas de oculto e sem categoria', () => {
  const g = buildHistoricalGrade(UM_MES);
  const outros = g.buckets.find(b => b.key === 'outros');
  const nomes = outros.groups.flatMap(gr => gr.cats.map(c => c.cat));
  assert.ok(nomes.includes('Gasto oculto'), 'sem essa folha, Σ buckets < expenses.total');
  assert.ok(nomes.includes('Sem categoria'));
  assert.equal(outros.values[0], 50000 + 30000 + 20000);
});

test('GRADE HIST: folhas sintéticas entram no grupo real Outros em toda a janela', () => {
  const grade = buildHistoricalGrade([...UM_MES, {
    month: '2026-08', label: 'ago/26', report: makeReport({
      other: { spent: 50000, groups: [{ id: 'g1', group: 'Outros', categories: [
        { id: 'c1', name: 'Avulsos', spent: 50000 },
      ] }] },
    }),
  }]);
  const outros = grade.buckets.find(b => b.key === 'outros');
  const groups = outros.groups.filter(g => g.grp === 'Outros');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'id:g1');
  assert.deepEqual(Object.fromEntries(groups[0].cats.map(c => [c.cat, c.values])), {
    Avulsos: [0, 50000], 'Gasto oculto': [30000, 30000], 'Sem categoria': [20000, 20000],
  });
  assert.deepEqual(outros.values, [100000, 100000]);
});

test('GRADE HIST: Outros real sem categorias mantém o ID em mês só com gasto sem categoria', () => {
  const grade = buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report: {
    other: { groups: [{ id: 'g1', group: 'Outros' }] }, expenses: { total: 200, uncategorized: 200 },
  } }]);
  const [outros] = grade.buckets;
  assert.deepEqual(outros.groups.map(g => [g.key, g.grp, g.values]), [['id:g1', 'Outros', [200]]]);
});

test('GRADE HIST: resgate em Reserva preserva o sinal negativo', () => {
  const g = buildHistoricalGrade([{
    month: '2026-07', label: 'jul/26',
    report: makeReport({ reserva: { spent: -80000, budgeted: 50000 } }),
  }]);
  assert.equal(g.buckets.find(b => b.key === 'res').values[0], -80000);
  assert.equal(g.months[0].aportes, 100000 - 80000);
});

test('GRADE HIST: mês sem relatório vira null em toda célula, nunca zero', () => {
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: null },
    { month: '2026-07', label: 'jul/26', report: makeReport() },
  ]);
  assert.equal(g.months[0].receita, null);
  assert.equal(g.months[0].despesa, null);
  assert.equal(g.months[0].saldo, null);
  assert.equal(g.buckets.find(b => b.key === 'fixos').values[0], null);
  assert.equal(g.buckets.find(b => b.key === 'fixos').groups[0].cats[0].values[0], null);
  assert.equal(g.buckets.find(b => b.key === 'fixos').values[1], 920000);
});

test('GRADE HIST: mês sem receita, despesa e orçamento é tratado como sem dado', () => {
  const vazio = {
    income: { effective: 0, budgeted: 0, received: 0, categories: [] },
    fixos: { budgeted: 0, spent: 0, groups: [] },
    guiltFree: { budgeted: 0, spent: 0, groups: [] },
    other: { budgeted: 0, spent: 0, groups: [] },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0, count: 0 } },
    expenses: { total: 0 },
    investimento: { spent: 0, budgeted: 0 },
    reserva: { spent: 0, budgeted: 0 },
  };
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: vazio },
    { month: '2026-07', label: 'jul/26', report: makeReport() },
  ]);
  assert.equal(g.months[0].receita, null, 'zero afirmaria "não gastou nada"');
});

/** Relatório sem receita, despesa nem orçamento, como o de um mês só com empréstimo. */
const semMovimento = {
  income: { effective: 0, budgeted: 0, received: 0, categories: [] },
  fixos: { budgeted: 0, spent: 0, groups: [] },
  guiltFree: { budgeted: 0, spent: 0, groups: [] },
  other: { budgeted: 0, spent: 0, groups: [] },
  hiddenExpenses: 0,
  unplanned: { uncategorized: { total: 0, count: 0 } },
  expenses: { total: 0 },
  investimento: { spent: 0, budgeted: 0 },
  reserva: { spent: 0, budgeted: 0 },
};

test('GRADE HIST: variação de caixa é dado mesmo sem receita, despesa ou aporte', () => {
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: semMovimento, cashChange: -50000 },
    { month: '2026-07', label: 'jul/26', report: makeReport() },
  ]);
  assert.equal(g.months[0].receita, 0, 'mês com caixa medido não é tratado como sem dado');
  assert.equal(g.months[0].despesa, 0);
  assert.equal(g.months[0].saldo, 0);
  assert.equal(g.months[0].transferencias, -50000,
    'o empréstimo/amortização aparece em Outras transferências, não como —');
});

test('GRADE HIST: cobertura histórica inclui a variação de caixa medida', () => {
  assert.equal(temDadoReport(semMovimento, -50000), true,
    'só empréstimo/amortização movimenta o caixa: o mês tem dado');
  assert.equal(temDadoReport(semMovimento, 0), false,
    'zero medido sem relatório não afirma que houve mês de orçamento');
  assert.equal(temDadoReport(null, -50000), true,
    'a evidência de caixa sobrevive a um relatório ausente');
});

test('GRADE HIST: saldoOrcado é null sem cobertura de orçamento', () => {
  const semOrcamento = makeReport({
    income: { effective: 2500000, budgeted: 0, received: 2500000, categories: [
      { name: 'Salário', budgeted: 0, received: 2500000 },
    ] },
    fixos: { budgeted: 0, spent: 920000, groups: [
      { group: '🏠 Moradia', budgeted: 0, spent: 920000, categories: [
        { name: 'Aluguel', budgeted: 0, spent: 920000 },
      ] },
    ] },
    guiltFree: { budgeted: 0, spent: 410000, groups: [] },
    other: { budgeted: 0, spent: 50000, groups: [] },
    investimento: { spent: 100000, budgeted: 0 },
    reserva: { spent: 30000, budgeted: 0 },
  });
  const g = buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report: semOrcamento }]);
  assert.equal(g.months[0].saldoOrcado, null, 'orçamento todo zerado não é "orçou zero"');
});

test('GRADE HIST: saldoOrcado desconta despesa orçada e aporte agendado', () => {
  const g = buildHistoricalGrade(UM_MES);
  // 2400000 − (900000 + 400000 + 0 + 100000 + 50000)
  assert.equal(g.months[0].saldoOrcado, 2400000 - 1450000);
});

test('GRADE HIST: fontes de receita saem alinhadas com as colunas', () => {
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: makeReport({
      income: { effective: 2400000, budgeted: 2400000, received: 2400000,
                categories: [{ name: 'Salário', budgeted: 2400000, received: 2400000 }] },
    }) },
    { month: '2026-07', label: 'jul/26', report: makeReport() },
  ]);
  const salario = g.incomeSources.find(s => s.cat === 'Salário');
  const reembolsos = g.incomeSources.find(s => s.cat === 'Reembolsos');
  assert.deepEqual(salario.values, [2400000, 2400000]);
  assert.deepEqual(reembolsos.values, [0, 100000], 'fonte ausente num mês com dado é 0, não null');
});

test('GRADE HIST: buckets saem na ordem canônica e sem os vazios', () => {
  const g = buildHistoricalGrade(UM_MES);
  assert.deepEqual(g.buckets.map(b => b.key), ['fixos', 'guilt', 'res', 'inv', 'outros']);
});

test('GRADE HIST: todo bloco sai em ordem alfabética — grupos e categorias, sem olhar o emoji', () => {
  // A ordem de chegada (a do relatório, por gasto) punha Transporte antes de
  // Casa e Seguro antes de Água. O emoji do começo não conta: "💡 Água" é A.
  const fixos = { budgeted: 0, spent: 0, groups: [
    { group: '🚕 Transporte', categories: [{ name: '🛡️ Seguro', spent: 100 }, { name: 'Estacionamento', spent: 50 }] },
    { group: '🏠 Casa', categories: [{ name: 'Condomínio', spent: 300 }, { name: '💡 Água', spent: 80 }, { name: 'aluguel', spent: 900 }] },
    { group: 'Dívidas', categories: [{ name: 'Prestação', spent: 400 }] },
  ] };
  const g = buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report: makeReport({ fixos }) }]);
  const b = g.buckets.find(x => x.key === 'fixos');
  assert.deepEqual(b.groups.map(gr => gr.grp), ['🏠 Casa', 'Dívidas', '🚕 Transporte']);
  assert.deepEqual(b.groups[0].cats.map(c => c.cat), ['💡 Água', 'aluguel', 'Condomínio']);
  assert.deepEqual(b.groups[2].cats.map(c => c.cat), ['Estacionamento', '🛡️ Seguro']);

  // Gasto livre e Outros seguem a mesma regra (Outros inclui as folhas sintéticas).
  const guiltFree = { budgeted: 0, spent: 0, groups: [
    { group: '🍿 Lazer', categories: [{ name: 'Streaming', spent: 50 }, { name: 'Cinema', spent: 40 }] },
    { group: '🍽️ Alimentação', categories: [{ name: 'Restaurante', spent: 90 }] },
  ] };
  const g2 = buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report: makeReport({ guiltFree }) }]);
  const livre = g2.buckets.find(x => x.key === 'guilt');
  assert.deepEqual(livre.groups.map(gr => gr.grp), ['🍽️ Alimentação', '🍿 Lazer']);
  assert.deepEqual(livre.groups[1].cats.map(c => c.cat), ['Cinema', 'Streaming']);
  const outros = g2.buckets.find(x => x.key === 'outros');
  assert.deepEqual(outros.groups.map(gr => gr.grp), ['🧾 Diversos', 'Outros']);
  assert.deepEqual(outros.groups[1].cats.map(c => c.cat), ['Gasto oculto', 'Sem categoria']);
});

test('GRADE HIST: label cobre o período inteiro', () => {
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: makeReport() },
    { month: '2026-07', label: 'jul/26', report: makeReport() },
  ]);
  assert.equal(g.label, 'jun/26–jul/26');
});

test('GRADE HIST: categoria some do relatório em mês vivo vira 0; em mês sem relatório continua null', () => {
  // "Presente pontual" só existe em jun/26. jul/26 usa o makeReport() padrão,
  // que não tem essa categoria — mas TEM dado (receita, outras categorias).
  const comCategoriaExtra = makeReport({ other: { budgeted: 0, spent: 65000, groups: [
    { group: '🧾 Diversos', budgeted: 0, spent: 65000, categories: [
      { name: 'Avulsos', budgeted: 0, spent: 50000 },
      { name: 'Presente pontual', budgeted: 0, spent: 15000 },
    ] },
  ] } });
  const g = buildHistoricalGrade([
    { month: '2026-05', label: 'mai/26', report: null },
    { month: '2026-06', label: 'jun/26', report: comCategoriaExtra },
    { month: '2026-07', label: 'jul/26', report: makeReport() },
  ]);
  const presente = g.buckets.find(b => b.key === 'outros').groups
    .find(gr => gr.grp === '🧾 Diversos').cats.find(c => c.cat === 'Presente pontual');
  assert.deepEqual(presente.values, [null, 15000, 0],
    'mai/26 não tem relatório (null); jun/26 tem a categoria; jul/26 não tem a categoria mas TEM dado — 0, nunca null');
});

test('GRADE HIST: aporte e resgate opostos no mesmo mês não podem se cancelar e apagar o mês', () => {
  // investimento.spent + reserva.spent = 0, e nenhum outro campo do relatório
  // tem valor — se _temDado somasse os dois fluxos em vez de testá-los
  // independente, o mês inteiro sairia null, apagando os dois valores reais.
  const soDoisFluxosOpostos = {
    income: { effective: 0, budgeted: 0, received: 0, categories: [] },
    fixos: { budgeted: 0, spent: 0, groups: [] },
    guiltFree: { budgeted: 0, spent: 0, groups: [] },
    other: { budgeted: 0, spent: 0, groups: [] },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0, count: 0 } },
    expenses: { total: 0 },
    investimento: { spent: 50000, budgeted: 0 },
    reserva: { spent: -50000, budgeted: 0 },
  };
  const g = buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report: soDoisFluxosOpostos }]);
  assert.equal(g.months[0].receita, 0, 'o mês TEM dado (aporte e resgate reais) — receita é 0, não null');
  assert.equal(g.buckets.find(b => b.key === 'inv').values[0], 50000,
    'o aporte de R$500 não pode sumir só porque o resgate igual e oposto zerou a soma');
  assert.equal(g.buckets.find(b => b.key === 'res').values[0], -50000,
    'o resgate de R$500 precisa sobreviver com o sinal negativo');
});

test('GRADE HIST: Envelope expõe capacidade sem misturar com saldo orçado', () => {
  const g = buildHistoricalGrade([{
    month: '2026-07', label: 'jul/26', report: makeEnvelopeReport(),
  }]);
  assert.equal(g.budgetMode, 'envelope');
  assert.deepEqual({
    allocated: g.months[0].fundingAllocated,
    carryIn: g.months[0].fundingCarryIn,
    capacity: g.months[0].fundingCapacity,
    balance: g.months[0].fundingBalance,
  }, { allocated: 800000, carryIn: 150000, capacity: 950000, balance: 325000 });
});

test('GRADE HIST: Envelope não computa saldoOrcado — é conceito de Tracking', () => {
  // `makeEnvelopeReport` herda os `budgeted` do fixture Tracking, exatamente como
  // um relatório real herda a alocação Envelope no mesmo campo. Sem a guarda de
  // modo, `receita orçada (0, porque income não tem alocação) − despesa orçada`
  // sai fortemente negativo e afirma que o mês foi planejado no vermelho.
  const g = buildHistoricalGrade([{
    month: '2026-07', label: 'jul/26', report: makeEnvelopeReport(),
  }]);
  assert.equal(g.months[0].saldoOrcado, null);
});

test('GRADE HIST: Envelope sem snapshot fica indisponível, não zerado', () => {
  const g = buildHistoricalGrade([{
    month: '2026-06', label: 'jun/26',
    report: makeEnvelopeReport({
      budgetSemantics: { mode: 'envelope', available: false, reason: 'snapshot_missing' },
      fixos: { spent: 450000, groups: [] },
      guiltFree: { spent: 100000, groups: [] },
      other: { spent: 0, groups: [] },
    }),
  }]);
  assert.equal(g.budgetMode, 'envelope');
  assert.equal(g.months[0].fundingAllocated, null);
  assert.equal(g.months[0].fundingCapacity, null);
  assert.equal(g.months[0].fundingBalance, null);
});

test('GRADE HIST: histórico Tracking preservado não é exibido como Envelope', () => {
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: makeReport({
      budgetSemantics: { mode: 'tracking', available: true },
    }) },
    { month: '2026-07', label: 'jul/26', report: makeEnvelopeReport() },
  ]);
  assert.equal(g.budgetMode, undefined);
  assert.equal(g.months[0].fundingAllocated, undefined);
  assert.equal(g.months[1].fundingCapacity, undefined);
  assert.equal(g.months[0].saldoOrcado, 2400000 - 1450000);
});

// Outras transferências: o que o caixa mexeu no mês sem ser receita, despesa nem
// aporte. Com ela, Caixa(m) = Caixa(m−1) + Não alocado(m) + Outras transferências(m).
test('GRADE HIST: Outras transferências = variação do caixa − Não alocado', () => {
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: makeReport(), cashChange: 5000000 },
    { month: '2026-07', label: 'jul/26', report: makeReport(), cashChange: 940000 },
  ]);
  // Não alocado = 2.500.000 − 1.560.000 = 940.000 nos dois meses.
  assert.equal(g.months[0].transferencias, 5000000 - 940000, 'empréstimo recebido em junho');
  assert.equal(g.months[1].transferencias, 0, 'julho só teve receita, despesa e aporte');
});

test('GRADE HIST: relatório indisponível com caixa medido não vira zero nem transferência inventada', () => {
  // O relatório falhou, mas o caixa foi medido: o mês continua na série para
  // não abrir um buraco na coluna, porém NADA derivado do relatório é
  // conhecido. Antes desta correção, `m.report || {}` zerava receita,
  // despesa e aportes e jogava toda a variação do caixa em Outras
  // transferências — R$ 500 de despesa viravam −R$ 500 "transferidos".
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: null, cashChange: -50000 },
    { month: '2026-07', label: 'jul/26', report: makeReport(), cashChange: 940000 },
  ]);
  const falho = g.months[0];
  assert.equal(falho.month, '2026-06', 'o mês medido continua na série');
  for (const campo of ['receita', 'despesa', 'aportes', 'destinado', 'saldo',
    'saldoOrcado', 'transferencias']) {
    assert.equal(falho[campo], null, `${campo} é desconhecido, não zero`);
  }
  // A falha de um mês não contamina o seguinte.
  assert.equal(g.months[1].receita, 2500000);
  assert.equal(g.months[1].despesa, 1430000);
  assert.equal(g.months[1].transferencias, 0);
  // Células, fontes e aportes do mês sem relatório também ficam null: zero
  // afirmaria que a categoria existia e não teve movimento.
  assert.equal(g.buckets.find(b => b.key === 'fixos').values[0], null);
  assert.equal(g.buckets.find(b => b.key === 'fixos').values[1], 920000);
  assert.equal(g.buckets.find(b => b.key === 'inv').values[0], null);
  assert.equal(g.buckets.find(b => b.key === 'res').values[0], null);
  assert.deepEqual(g.incomeSources.find(s => s.cat === 'Salário').values, [null, 2400000]);
});

test('GRADE HIST: relatório disponível e vazio com caixa medido mantém zeros e a transferência real', () => {
  // Distinção central: relatório AUSENTE é desconhecido; relatório LIDO e
  // vazio é um mês real só com empréstimo/amortização. Neste segundo caso os
  // zeros são verdade e o resíduo do caixa É a transferência.
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: semMovimento, cashChange: -50000 },
  ]);
  assert.equal(g.months[0].receita, 0);
  assert.equal(g.months[0].despesa, 0);
  assert.equal(g.months[0].saldo, 0);
  assert.equal(g.months[0].transferencias, -50000);
});

test('GRADE HIST: sem variação medida do caixa, Outras transferências é null, não 0', () => {
  const g = buildHistoricalGrade([
    { month: '2026-06', label: 'jun/26', report: null, cashChange: null },
    { month: '2026-07', label: 'jul/26', report: makeReport(), cashChange: null },
    { month: '2026-08', label: 'ago/26', report: makeReport() },
  ]);
  assert.deepEqual(g.months.map(m => m.transferencias), [null, null, null]);
});

test('GRADE HIST: categorias com valores opostos sobrevivem num bucket de soma zero', () => {
  const report = makeReport({ fixos: { spent: 0, groups: [{ group: 'Moradia', categories: [
    { name: 'Aluguel', spent: 500 }, { name: 'Estorno', spent: -500 },
  ] }] } });
  const grade = buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report }]);
  const bucket = grade.buckets.find(b => b.key === 'fixos');
  assert.deepEqual(bucket.values, [0]);
  assert.deepEqual(bucket.groups[0].cats.map(c => c.values), [[500], [-500]]);
});
