'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  buildMonthlySpendingHtml,
  buildMonthlySpendingDocument,
} = require('../email/monthly-spending.js');

// Fixture mínima: receita efetiva R$10.000. O alvo de Investimentos/Reserva é o
// APORTE AGENDADO do mês, que chega em `budgeted` — R$1.000 (10%) e R$500 (5%).
// Investimento aportou R$1.500 (15% ≥ 10% → ok); Reserva aportou R$200
// (2% < 5% → não ok). Valores em centavos.
function makeData() {
  return {
    month:   '2026-05',
    income:  { budgeted: 1000000, received: 1000000, effective: 1000000, categories: [] },
    fixos:     { budgeted: 500000, spent: 500000, groups: [] },
    guiltFree: { budgeted: 200000, spent: 200000, groups: [] },
    other:     { budgeted: 0, spent: 0, groups: [] },
    // Espelha o payload real de fetchMonthlySpendingReport: `expenses.total` é
    // a despesa do mês inteira, e é dela que sai "Despesa total" e o hero.
    expenses:  { fixed: 500000, guiltFree: 200000, categorizedOther: 0, hidden: 0, uncategorized: 0, other: 0, total: 700000 },
    accounts:  { onBudget: [{ name: 'Conta', balance: 100000 }], offBudget: [] },
    fixedRatioMax:      0.55,
    guiltFreeRatioMax:  0.20,
    investimento: { spent: 150000, budgeted: 100000 },
    reserva:      { spent: 20000,  budgeted: 50000 },
  };
}

function makeEnvelopeData() {
  return {
    month: '2026-05',
    budgetSemantics: {
      mode: 'envelope', available: true, reason: null,
      referenceKind: 'funding', toBudget: 25000,
    },
    income: { received: 1000000, effective: 1000000, scheduled: 100000, categories: [
      { name: 'Salário', received: 1000000 },
    ] },
    fixos: { allocated: 100000, carriedIn: 500000, capacity: 600000, available: 200000,
      spent: 400000, overspentAmount: 0, groups: [{ group: 'Casa', categories: [
        { name: 'Aluguel', spent: 400000, allocated: 100000, carriedIn: 500000,
          capacity: 600000, available: 200000, state: 'funded' },
      ] }] },
    guiltFree: { allocated: 0, carriedIn: 200000, capacity: 200000, available: 50000,
      spent: 150000, overspentAmount: 0, groups: [{ group: 'Lazer', categories: [
        { name: 'Restaurantes', spent: 150000, allocated: 0, carriedIn: 200000,
          capacity: 200000, available: 50000, state: 'drawdown' },
      ] }] },
    other: { allocated: 100000, carriedIn: 0, capacity: 100000, available: -50000,
      spent: 150000, overspentAmount: 50000, groups: [{ group: 'Outros', categories: [
        { name: 'Compras', spent: 150000, allocated: 100000, carriedIn: 0,
          capacity: 100000, available: -50000, overspentAmount: 50000, state: 'overspent' },
      ] }] },
    expenses: { fixed: 400000, guiltFree: 150000, categorizedOther: 150000,
      hidden: 0, uncategorized: 0, other: 150000, total: 700000 },
    accounts: { onBudget: [], offBudget: [] },
    fixedRatioMax: 0.55, guiltFreeRatioMax: 0.20,
    investimento: { spent: 0, budgeted: 0 }, reserva: { spent: 0, budgeted: 0 },
    attention: [{ type: 'overspent', name: 'Compras', amount: 50000 }],
  };
}

test('Big 4: cards de investimento/reserva usam o aporte real (não 0)', () => {
  const html = buildMonthlySpendingHtml(makeData());
  assert.ok(html.includes('1.500,00'), 'aporte de investimento real (R$1.500) deve aparecer');
  assert.ok(html.includes('200,00'),   'aporte de reserva real (R$200) deve aparecer');
});

// Os pilares são linhas Realizado · Orçado · Diferença. Percentual, teto e
// selo de "em dia" são do e-mail Plano Consciente, que sai na mesma manhã.
function pillarsSlice(html) {
  const at = html.indexOf('>Plano Consciente</h2>');
  const next = html.indexOf('<h2 ', at + 1);
  return html.slice(at, next === -1 ? html.length : next);
}

test('Big 4: cada pilar traz a diferença com sinal e o realizado de orçado', () => {
  const pillars = pillarsSlice(buildMonthlySpendingHtml(makeData()));
  // Reserva: alvo R$ 500 (aporte agendado), aportou R$ 200 → −R$ 300.
  assert.match(pillars, />Reserva<\/td>[\s\S]*?−R\$\s300,00[\s\S]*?R\$\s200,00 de R\$\s500,00 orçado/);
  // Investimentos: alvo R$ 1.000, aportou R$ 1.500 → +R$ 500.
  assert.match(pillars, />Investimentos<\/td>[\s\S]*?\+R\$\s500,00[\s\S]*?R\$\s1\.500,00 de R\$\s1\.000,00 orçado/);
});

test('Big 4: sem percentual, teto nem selo — isso é do e-mail Plano Consciente', () => {
  const pillars = pillarsSlice(buildMonthlySpendingHtml(makeData()));
  assert.doesNotMatch(pillars, /\d+% [≤≥<>] \d+%/);
  assert.doesNotMatch(pillars, /em dia|até o teto|abaixo do teto|para o alvo/);
});

test('Envelope: e-mail HTML usa capacidade e não linguagem de orçamento', () => {
  const html = buildMonthlySpendingHtml(makeEnvelopeData());
  assert.ok(html.includes('Saldo nos envelopes'));
  assert.ok(html.includes('Capacidade'));
  assert.ok(html.includes('A orçar'));
  assert.ok(html.includes('envelope negativo'));
  assert.ok(!html.includes('Orçado vs Realizado'));
  assert.ok(!html.includes('orçado'));
});

test('Envelope: texto puro e HTML compartilham os estados financeiros', () => {
  const document = buildMonthlySpendingDocument(makeEnvelopeData());
  assert.equal(document.subject, 'Capacidade e gasto — maio/2026');
  assert.match(document.text, /^Resultado\n/m);
  assert.match(document.text, /Capacidade: R\$\s9\.000,00/);
  assert.match(document.text, /A orçar: \+R\$\s250,00/);
  assert.match(document.text, /^Estados dos envelopes\n/m);
  assert.match(document.text, /Compras: gasto R\$\s1\.500,00; capacidade R\$\s1\.000,00; saldo −R\$\s500,00\./);
  assert.doesNotMatch(document.text, /orçado/i);
});

// ─── F4: hero, KPI row (3 cards), display:flex→table, cards por grupo,
// renderBalancesSummary, publicUrl ───────────────────────────────────────────

// Fixture com grupos/categorias reais (a original tinha groups: [] em todos os
// buckets) — necessária para exercitar _buildCategoryGroupHtml/_buildCategoriesSection.
function makeDataWithGroups(overrides = {}) {
  return {
    ...makeData(),
    fixos: {
      budgeted: 500000, spent: 500000,
      groups: [
        { group: 'Moradia', spent: 300000, categories: [
          { name: 'Aluguel', spent: 310000, budgeted: 300000 },
        ] },
        { group: 'Transporte', spent: 200000, categories: [
          { name: 'Combustível', spent: 200000, budgeted: 180000 },
        ] },
      ],
    },
    guiltFree: {
      budgeted: 200000, spent: 200000,
      groups: [
        { group: 'Lazer', spent: 200000, categories: [
          { name: 'Restaurantes', spent: 200000, budgeted: 200000 },
        ] },
      ],
    },
    accounts: {
      onBudget: [{ name: 'Conta Corrente', balance: 150000 }, { name: 'Poupança', balance: 50000 }],
      offBudget: [],
    },
    ...overrides,
  };
}

// A manchete é a despesa contra o orçado do mês. Receita, despesa, resultado e
// poupança são do Executivo, que sai na mesma manhã com os mesmos números.
test('hero: despesa abaixo do orçado diz quanto sobrou do orçado', () => {
  const data = makeData();
  data.expenses.total = 650000; // orçado 700.000
  const html = buildMonthlySpendingHtml(data);
  assert.ok(html.includes('Abaixo do orçado'));
  assert.match(html, /Realizado R\$\s6\.500,00 de R\$\s7\.000,00 orçado \(93%\)/);
  assert.ok(!html.includes('Resultado do mês') && !html.includes('Poupança'), 'sem o topo do Executivo');
});

test('hero: despesa acima do orçado diz o excesso, e mês em andamento fala em restante', () => {
  const over = makeData();
  over.expenses.total = 800000;
  assert.ok(buildMonthlySpendingHtml(over).includes('Acima do orçado'));
  const current = makeData();
  current.expenses.total = 650000;
  current.income = { ...current.income, partial: true };
  assert.ok(buildMonthlySpendingHtml(current).includes('Restante do orçado'));
});

test('Tracking sem linha de indicadores: receita tem seção própria, despesa é a manchete', () => {
  const html = buildMonthlySpendingHtml(makeData());
  const cardCount = (html.match(/border-left:3px solid [^;]+;padding:2px 0 2px 12px/g) || []).length;
  assert.equal(cardCount, 0);
  assert.ok(!html.includes('Despesa total'));
});

test('nenhum display:flex no HTML gerado (bug fix Outlook)', () => {
  const html = buildMonthlySpendingHtml(makeDataWithGroups());
  assert.ok(!html.includes('display:flex'), 'display:flex não deve aparecer em nenhum bloco');
});

test('categorias de vários grupos alimentam uma única síntese por bucket', () => {
  const html = buildMonthlySpendingHtml(makeDataWithGroups());
  assert.ok(html.includes('Aluguel'), 'categoria do primeiro grupo aparece na síntese');
  assert.ok(html.includes('Combustível'), 'categoria do segundo grupo aparece na síntese');
  assert.ok(!html.includes('>Moradia</h2>'), 'grupo não cria um card detalhado próprio');
  assert.ok(!html.includes('>Transporte</h2>'), 'grupo não cria um card detalhado próprio');
});

test('sem Saldos: o saldo de fechamento é do Executivo, que sai na mesma manhã', () => {
  const html = buildMonthlySpendingHtml(makeDataWithGroups());
  assert.ok(!html.includes('>Saldos</h2>'));
});

test('resumo de Contas não compete com o CTA principal do orçamento', () => {
  const withUrl    = buildMonthlySpendingHtml(makeDataWithGroups(), { publicUrl: 'https://ex.com' });
  assert.ok(!withUrl.includes('href="https://ex.com/contas"'), 'resumo não adiciona um CTA secundário');
  assert.ok(!withUrl.includes('Ver saldos e contas →'), 'rótulo antigo não permanece');
  assert.equal((withUrl.match(/href="https:\/\/ex\.com\/plano"/g) || []).length, 1, 'há um único destino principal');
});

test('nome de grupo com HTML é escapado no título do sectionCard', () => {
  // g.group é texto livre do Actual Budget (renomeável pelo usuário) — um
  // grupo com "<"/">"/"&" não pode corromper o markup ao redor.
  const data = makeDataWithGroups();
  data.fixos.groups[0].group = 'Compras <online> & afins';
  const html = buildMonthlySpendingHtml(data);
  assert.ok(!html.includes('Compras <online>'), 'HTML cru do nome do grupo não deve aparecer sem escape');
  assert.ok(html.includes('Compras &lt;online&gt; &amp; afins'),
    'nome do grupo deve aparecer escapado no título do sectionCard');
});

// ─── F4 fix: seção de Receita (income.categories) — makeData()/
// makeDataWithGroups() tinham income.categories:[] em todo teste anterior,
// então _buildIncomeSection nunca era exercitada (short-circuit para '').
function makeDataWithIncomeCategories(overrides = {}) {
  const data = makeDataWithGroups(overrides);
  data.income = {
    ...data.income,
    categories: [
      { name: 'Salário', received: 1000000, budgeted: 1000000 },
      { name: 'Freelance', received: 850000, budgeted: 1000000 },
    ],
  };
  return data;
}

test('seção de Receita renderiza quando há income.categories', () => {
  const html = buildMonthlySpendingHtml(makeDataWithIncomeCategories());
  assert.ok(html.includes('Receita — orçado vs recebido'), 'título da seção de receita presente');
  assert.ok(html.includes('Salário'), 'categoria de receita recebida em cheio aparece');
  assert.ok(html.includes('Freelance'), 'categoria de receita com falta aparece');
  assert.ok(html.includes('faltou'), 'categoria com falta mostra o shortfall');
});

test('seção de Receita não usa display:flex (conversão flex→table)', () => {
  const html = buildMonthlySpendingHtml(makeDataWithIncomeCategories());
  assert.ok(!html.includes('display:flex'), 'display:flex não deve aparecer em nenhum bloco, incluindo Receita');
});

test('categoria de receita recebida em cheio não mostra glifo ✓ redundante (B3)', () => {
  const html = buildMonthlySpendingHtml(makeDataWithIncomeCategories());
  // Isola a linha da categoria "Salário" (100% recebido) e confirma que o
  // lado direito (antigo slot do ✓) está vazio — só "100% recebido" à
  // esquerda transmite a informação.
  const salarioIdx = html.indexOf('Salário');
  assert.ok(salarioIdx !== -1, 'linha do Salário presente');
  const rowSlice = html.slice(salarioIdx, salarioIdx + 1200);
  assert.ok(rowSlice.includes('100% recebido'), 'Salário aparece como 100% recebido');
  assert.ok(!rowSlice.includes('✓'), 'nenhum glifo ✓ redundante na linha do Salário (fully-received)');
});

test('resumo de Receita preserva ordem, limita detalhes a três fontes e sintetiza o restante', () => {
  const data = makeDataWithGroups();
  data.income.categories = [
    { name: 'Primeira fonte', received: 400000, budgeted: 400000 },
    { name: 'Segunda fonte', received: 300000, budgeted: 300000 },
    { name: 'Terceira fonte', received: 200000, budgeted: 200000 },
    { name: 'Quarta fonte', received: 100000, budgeted: 100000 },
  ];

  const html = buildMonthlySpendingHtml(data);
  const incomeHtml = html.slice(
    html.indexOf('Receita — orçado vs recebido'),
    html.indexOf('Plano Consciente'),
  );

  assert.ok(incomeHtml.indexOf('Primeira fonte') < incomeHtml.indexOf('Segunda fonte'));
  assert.ok(incomeHtml.indexOf('Segunda fonte') < incomeHtml.indexOf('Terceira fonte'));
  assert.ok(!incomeHtml.includes('Quarta fonte'), 'quarta fonte não recebe uma linha detalhada');
  assert.ok(incomeHtml.includes('+1 outra fonte'), 'fontes omitidas recebem síntese objetiva');
});

// ─── Redesign: hierarchy, density and EmailDocument ─────────────────────────

function makeDenseData(overrides = {}) {
  const data = makeDataWithIncomeCategories();
  data.fixos = {
    budgeted: 100000,
    spent: 120000,
    groups: [
      { group: 'Casa', budgeted: 70000, spent: 100000, categories: [
        { name: 'Fixo maior', budgeted: 10000, spent: 40000 }, // |+300|
        { name: 'Fixo segundo', budgeted: 20000, spent: 0 },   // |-200|
        { name: 'Fixo empate primeiro', budgeted: 10000, spent: 20000 }, // |+100|
      ] },
      { group: 'Serviços', budgeted: 30000, spent: 20000, categories: [
        { name: 'Fixo empate depois', budgeted: 20000, spent: 10000 }, // |-100|
      ] },
    ],
  };
  data.guiltFree = {
    budgeted: 60000,
    spent: 90000,
    groups: [
      { group: 'Lazer', budgeted: 60000, spent: 90000, categories: [
        { name: 'Livre quarto', budgeted: 10000, spent: 15000 },
        { name: 'Livre primeiro', budgeted: 10000, spent: 40000 },
        { name: 'Livre terceiro', budgeted: 10000, spent: 20000 },
        { name: 'Livre segundo', budgeted: 10000, spent: 25000 },
      ] },
    ],
  };
  data.other = {
    budgeted: 0,
    spent: 0,
    groups: [{ group: 'Vazio', budgeted: 0, spent: 0, categories: [] }],
  };
  return { ...data, ...overrides };
}

test('hierarquia: manchete de orçado × realizado, sem os indicadores do Executivo', () => {
  const html = buildMonthlySpendingHtml(makeDenseData());
  assert.match(html, /(Abaixo|Acima) do orçado|No orçado/);
  for (const label of ['Despesa total', 'Poupança', 'Resultado do mês']) {
    assert.ok(!html.includes(label), `${label} é do Executivo`);
  }
});

// O teto de 3 saiu: alerta gerado é alerta mostrado. Esconder o 4º "sem
// orçamento definido" não deixava o mês mais organizado — deixava o leitor sem
// saber quantas categorias estavam nessa situação.
test('alertas: só categorias que "Maiores desvios" não mostra, sem orçamento em uma linha', () => {
  const data = makeDenseData();
  data.fixos.groups[0].categories.forEach(category => {
    category.budgeted = 0;
    category.spent = 20000;
  });
  data.guiltFree.groups[0].categories.forEach(category => {
    category.budgeted = 0;
    category.spent = 20000;
  });

  const html = buildMonthlySpendingHtml(data, { publicUrl: 'https://ex.com' });
  const alertsHtml = html.slice(html.indexOf('Também fora do orçado'));
  // 7 categorias sem orçamento; 3 de Fixos e 3 de Gasto livre já estão em
  // "Maiores desvios" com realizado e orçado. Sobra uma, de cada lado.
  const semOrcamento = (alertsHtml.match(/sem orçamento definido/g) || []).length;
  assert.equal(semOrcamento, 1, 'uma linha-resumo');
  assert.ok(alertsHtml.includes('1 categoria sem orçamento definido'), 'contando só o que a lista não mostrou');
  assert.ok(html.indexOf('Maiores desvios') < html.indexOf('Também fora do orçado'), 'complementa a lista, depois dela');
});

test('alertas: nada fora da lista, nenhuma seção', () => {
  const html = buildMonthlySpendingHtml(makeDenseData());
  assert.ok(!html.includes('Também fora do orçado'));
  assert.ok(!html.includes('>Alertas<'));
});

test('cada bucket mostra no máximo três categorias por desvio absoluto, com empate estável', () => {
  const html = buildMonthlySpendingHtml(makeDenseData());
  const deviationsHtml = deviationsSlice(html);

  assert.ok(deviationsHtml.indexOf('Fixo maior') < deviationsHtml.indexOf('Fixo segundo'));
  assert.ok(deviationsHtml.indexOf('Fixo segundo') < deviationsHtml.indexOf('Fixo empate primeiro'));
  assert.ok(!deviationsHtml.includes('Fixo empate depois'), 'quarta categoria empatada é omitida');

  assert.ok(deviationsHtml.indexOf('Livre primeiro') < deviationsHtml.indexOf('Livre segundo'));
  assert.ok(deviationsHtml.indexOf('Livre segundo') < deviationsHtml.indexOf('Livre terceiro'));
  assert.ok(!deviationsHtml.includes('Livre quarto'), 'quarta categoria por desvio é omitida');
  assert.ok(!deviationsHtml.includes('Vazio'), 'bucket vazio/zerado é omitido');
});

test('lista completa de categorias dá lugar a uma síntese explícita dos maiores desvios', () => {
  const html = buildMonthlySpendingHtml(makeDenseData());

  assert.ok(html.includes('Maiores desvios'));
  assert.ok(!html.includes('Total do grupo'), 'não há lista completa com total por grupo');
  assert.ok(!html.includes('>Casa</h2>'), 'grupos não viram uma sequência de cards detalhados');
  assert.ok(!html.includes('>Serviços</h2>'), 'grupos não viram uma sequência de cards detalhados');
});

test('CTA abre o orçamento completo e desaparece quando não há URL pública', () => {
  const withUrl = buildMonthlySpendingHtml(makeDenseData(), {
    publicUrl: 'https://actual.example.com',
  });
  const withoutUrl = buildMonthlySpendingHtml(makeDenseData());

  assert.ok(withUrl.includes('Abrir Plano Consciente'));
  assert.ok(withUrl.includes('href="https://actual.example.com/plano"'));
  assert.ok(!withoutUrl.includes('Abrir Plano Consciente'));
});

test('buildMonthlySpendingDocument retorna assunto, preheader, HTML e texto equivalentes', () => {
  const document = buildMonthlySpendingDocument(makeDenseData(), {
    publicUrl: 'https://actual.example.com',
  });

  assert.deepEqual(Object.keys(document), ['subject', 'preheader', 'html', 'text']);
  assert.equal(Object.isFrozen(document), true);
  assert.equal(document.subject, 'Orçado vs Realizado — maio/2026');
  assert.equal(document.preheader, 'Onde o orçamento funcionou e onde houve desvios.');
  assert.ok(document.html.includes(document.preheader), 'HTML contém o mesmo preheader');
  assert.ok(document.html.includes('Abrir Plano Consciente'));
  for (const heading of ['Resultado', 'Receita', 'Plano Consciente', 'Maiores desvios', 'Links']) {
    assert.match(document.text, new RegExp(`(^|\\n)${heading}(\\n|$)`), `${heading} aparece no texto`);
  }
  assert.match(document.text, /Abrir Plano Consciente: https:\/\/actual\.example\.com\/plano/);
  assert.match(document.text, /Fixos — Fixo maior: realizado R\$\s400,00 de R\$\s100,00 orçado; R\$\s300,00 acima\./);
  assert.match(document.text, /Receita recebida: R\$\s10\.000,00 de R\$\s10\.000,00 orçado\./);
  assert.doesNotMatch(document.text, /Fixo empate depois/);
  assert.doesNotMatch(document.text, /Livre quarto/);
});

test('texto dos pilares: orçado, realizado e diferença, como a tabela do HTML', () => {
  const data = makeData();
  data.fixos.spent = 600000;
  const document = buildMonthlySpendingDocument(data);
  assert.match(document.text, /Fixos: orçado R\$\s5\.000,00; realizado R\$\s6\.000,00; diferença \+R\$\s1\.000,00\./);
  assert.match(document.text, /Reserva: orçado R\$\s500,00; realizado R\$\s200,00; diferença −R\$\s300,00\./);
  assert.doesNotMatch(document.text, /em dia|fora do teto|fora do alvo/);
});

test('documento explicita estados sem dados sem renderizar buckets vazios', () => {
  const data = makeData();
  data.income = { budgeted: 0, received: 0, effective: 0, categories: [] };
  data.fixos = { budgeted: 0, spent: 0, groups: [] };
  data.guiltFree = { budgeted: 0, spent: 0, groups: [] };
  data.investimento = { spent: 0, budgeted: 0, ratioMax: 0.10 };
  data.reserva = { spent: 0, budgeted: 0, ratioMax: 0.05 };
  data.accounts = { onBudget: [], offBudget: [] };
  const document = buildMonthlySpendingDocument(data);

  assert.match(document.text, /^Plano Consciente\nSem dados de orçamento para os pilares\.$/m);
  assert.doesNotMatch(document.text, /Alertas|Também fora do orçado/);
  assert.match(document.text, /^Maiores desvios\nSem desvios de categoria neste período\.$/m);
  assert.match(document.text, /^Links\nNenhum link configurado\.$/m);
  assert.ok(!document.html.includes('Total do grupo'));
});

function freshMonthlySpending() {
  delete require.cache[require.resolve('../email/monthly-spending.js')];
  return require('../email/monthly-spending.js');
}

test('sendMonthlySpendingReport envia o EmailDocument completo sem remontar o payload', async () => {
  const transport = require('../email/transport.js');
  const originalSend = transport.send;
  const sent = [];
  transport.send = async (_config, document) => {
    sent.push(document);
  };
  try {
    const { sendMonthlySpendingReport } = freshMonthlySpending();
    await sendMonthlySpendingReport(
      { publicUrl: 'https://actual.example.com' },
      makeDenseData(),
    );
  } finally {
    transport.send = originalSend;
    freshMonthlySpending();
  }

  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]), ['subject', 'preheader', 'html', 'text']);
  assert.equal(Object.isFrozen(sent[0]), true);
  assert.match(sent[0].text, /Abrir Plano Consciente: https:\/\/actual\.example\.com\/plano/);
});

// "Despesa total" somava dois baldes de três: `fixos.spent + guiltFree.spent`,
// deixando `other` inteiro de fora. Num fixture com FIXED_CATEGORIES e
// GUILT_FREE_CATEGORIES vazias, os dois primeiros eram zero e o e-mail
// anunciava despesa zero apesar de o mês fechar em déficit, com o hero exibindo
// o sinal invertido. O payload já trazia `expenses.total` com o valor certo.
//
// O erro NÃO depende de config vazia: o balde `other` fica de fora da soma em
// qualquer configuração, então a fórmula está errada por construção.
function dataComOutros() {
  return {
    ...makeData(),
    fixos:     { budgeted: 0, spent: 0, groups: [] },
    guiltFree: { budgeted: 0, spent: 0, groups: [] },
    other:     { budgeted: 355273, spent: 684528, groups: [] },
    expenses:  { fixed: 0, guiltFree: 0, categorizedOther: 684528, hidden: 0, uncategorized: 0, other: 684528, total: 684528 },
  };
}

test('realizado inclui o balde "other", não só fixos + gasto livre', () => {
  const doc = buildMonthlySpendingDocument(dataComOutros());
  assert.match(doc.text, /^Realizado: R\$\s*6\.845,28 de R\$\s*3\.552,73 orçado \(193%\)\.$/m, 'imprime expenses.total');
});

test('acima do orçado: o topo diz o excesso em reais', () => {
  const doc = buildMonthlySpendingDocument(dataComOutros());
  assert.match(doc.text, /^Acima do orçado: R\$\s*3\.292,55\.$/m);
  assert.ok(doc.html.includes('Acima do orçado'));
});


// ─── Linha de desvio: sinal do realizado, verbo do mês e largura no telefone ──
//
// 🩺 Plano de Saúde Exemplo, set/2026 em fixture sintético: reembolso de R$ 1.200,00 contra gasto de
// R$ 600,00 deixou a categoria em −R$ 600,00. O e-mail imprimia
// "R$ 600,00 de R$ 600,00 orçado · desvio −R$ 1.200,00", porque `fmt()` aplica
// Math.abs, e o desvio só fecha com o realizado negativo.
function dataComReembolso({ partial = false } = {}) {
  const data = makeDataWithGroups();
  data.income = { ...data.income, partial };
  data.fixos = {
    budgeted: 1159830, spent: -60000,
    groups: [
      { group: '💳 Dívidas', spent: 0, categories: [{ name: '📅 Prestações', spent: 0, budgeted: 1019830 }] },
      { group: '❤️ Saúde', spent: -60000, categories: [{ name: '🩺 Plano de Saúde Exemplo', spent: -60000, budgeted: 60000 }] },
      { group: '🚗 Transporte', spent: 90000, categories: [{ name: '⛽ Combustível', spent: 90000, budgeted: 60000 }] },
    ],
  };
  return data;
}

function deviationsSlice(html) {
  const at = html.indexOf('>Maiores desvios</h2>');
  const next = html.indexOf('<h2 ', at + 1);
  return html.slice(at, next === -1 ? html.length : next);
}

test('desvios: realizado negativo (reembolso) mantém o sinal no HTML e no texto', () => {
  const document = buildMonthlySpendingDocument(dataComReembolso());
  const html = deviationsSlice(document.html);
  assert.match(html, /−R\$\s600,00 de R\$\s600,00 orçado/);
  assert.doesNotMatch(html, /[^−]R\$\s600,00 de R\$\s600,00 orçado/, 'sem a magnitude no lugar do valor');
  assert.match(document.text, /🩺 Plano de Saúde Exemplo: realizado −R\$\s600,00 de R\$\s600,00 orçado; R\$\s1\.200,00 abaixo do orçado\./);
});

test('desvios: mês fechado usa veredito assentado, mês corrente usa verbo prospectivo', () => {
  const closed = buildMonthlySpendingDocument(dataComReembolso({ partial: false }));
  const current = buildMonthlySpendingDocument(dataComReembolso({ partial: true }));

  assert.match(deviationsSlice(closed.html), /R\$\s10\.198,30 abaixo do orçado/);
  assert.match(deviationsSlice(current.html), /R\$\s10\.198,30 restantes/);
  assert.doesNotMatch(deviationsSlice(current.html), /abaixo do orçado/, 'mês corrente não dá veredito');
  // Estouro é fato nos dois regimes: o gasto já saiu.
  assert.match(deviationsSlice(closed.html), /R\$\s300,00 acima/);
  assert.match(deviationsSlice(current.html), /R\$\s300,00 acima/);
  for (const doc of [closed, current]) {
    assert.doesNotMatch(deviationsSlice(doc.html), /desvio [+−]/, 'linha não imprime "desvio ±"');
    assert.doesNotMatch(doc.text, /desvio [+−]/);
  }
  assert.match(current.text, /📅 Prestações: realizado R\$\s0,00 de R\$\s10\.198,30 orçado; R\$\s10\.198,30 restantes\./);
});

test('desvios: nenhuma célula de valor presa em largura fixa com nowrap (vazava a 390 px)', () => {
  const html = deviationsSlice(buildMonthlySpendingHtml(dataComReembolso()));
  assert.doesNotMatch(html, /width="168"/);
});


// DE2 (15/09/2026): o semanal e o e-mail Big 4 dividem o mês em andamento pela
// mediana de 6 meses fechados (decisão de 06/09/2026) e dizem isso na nota; aqui
// a base é a receita-base do Plano. Dois números legítimos para Fixos exigem
// que cada um nomeie a própria base, com o mesmo termo da página Plano.


test('cabeçalho separa nome do relatório e período (não quebra o h1 no telefone)', () => {
  const html = buildMonthlySpendingHtml(makeData());
  assert.match(html, /<h1[^>]*>Orçado vs Realizado<\/h1>/);
  assert.match(html, /<p[^>]*>Maio 2026<\/p>/);
});


test('receita: no mês em andamento o que não entrou é "a receber", no fechado é "faltou"', () => {
  const data = makeDataWithIncomeCategories();
  const closed = buildMonthlySpendingHtml(data);
  const current = buildMonthlySpendingHtml({ ...data, income: { ...data.income, partial: true } });
  assert.match(closed, /faltou R\$/);
  assert.doesNotMatch(current, /faltou/);
  assert.match(current, /R\$\s[\d.,]+ a receber/);
});

// ─── Envelope: sinal, repetição e mês anterior ao Envelope ───────────────────

function envelopeWithNegativeBalance() {
  const data = makeEnvelopeData();
  data.other = { ...data.other, available: -400000, overspentAmount: 400000, groups: [{ group: 'Outros', categories: [
    { name: 'Compras', spent: 500000, allocated: 100000, carriedIn: 0,
      capacity: 100000, available: -400000, overspentAmount: 400000, state: 'overspent' },
  ] }] };
  data.budgetSemantics = { ...data.budgetSemantics, toBudget: -30000 };
  data.attention = /** @type {any[]} */ ([
    { type: 'overspent', name: 'Compras', group: 'Outros', amount: 400000 },
    { type: 'overspent', name: 'Padaria', group: 'Casa', amount: 1500 },
    { type: 'overallocated', amount: 30000 },
  ]);
  return data;
}

test('Envelope: saldo negativo dos envelopes sai com sinal no destaque, nos indicadores e no texto', () => {
  // Fails if the hero or the text print the absolute value of a negative balance.
  const document = buildMonthlySpendingDocument(envelopeWithNegativeBalance());
  assert.match(document.text, /^Saldo nos envelopes: −R\$\s1\.500,00\.$/m);
  const hero = document.html.slice(0, document.html.indexOf('Receita recebida'));
  assert.match(hero, /−R\$\s1\.500,00/);
  assert.doesNotMatch(hero, /[^−]R\$\s1\.500,00/);
});

test('Envelope: A orçar negativo aparece uma vez só', () => {
  // Fails if the same to-budget figure is printed again as its own line or alert.
  const document = buildMonthlySpendingDocument(envelopeWithNegativeBalance());
  assert.equal(document.text.match(/A orçar/g).length, 1, document.text);
});

test('Envelope: alerta não repete envelope já listado nos estados', () => {
  // Fails if "Estados dos envelopes" and "Alertas" print the same envelope twice.
  const document = buildMonthlySpendingDocument(envelopeWithNegativeBalance());
  assert.match(document.text, /Compras: gasto R\$\s5\.000,00/);
  assert.doesNotMatch(document.text, /Envelope negativo — Compras/);
  assert.match(document.text, /Envelope negativo — Padaria: R\$\s15,00\./);
});

test('Envelope: mês anterior ao início do Envelope mostra só o realizado', () => {
  // Fails if a pre-Envelope month (read with no allocation) is reported as a
  // month of negative envelopes: every category would "overspend" its whole spend.
  const data = envelopeWithNegativeBalance();
  data.budgetSemantics = { ...data.budgetSemantics, beforeEnvelopeStart: true };
  const document = buildMonthlySpendingDocument(data);
  assert.match(document.text, /anterior ao Envelope/);
  assert.match(document.text, /Despesa total: R\$\s7\.000,00\./);
  assert.match(document.text, /Receita recebida: R\$\s10\.000,00\./);
  // O assunto continua o do e-mail mensal; o corpo não fala de capacidade.
  const body = document.text.replaceAll(document.subject, '');
  assert.doesNotMatch(body, /Saldo nos envelopes|A orçar|Capacidade|Estados dos envelopes|Envelope negativo/);
  assert.doesNotMatch(document.html, /Saldo nos envelopes|Estados dos envelopes|Envelope negativo|Ver envelopes/);
});

test('Envelope: nome de categoria no alerta de saldo negativo sai escapado', () => {
  const data = makeEnvelopeData();
  data.attention = [{ type: 'overspent', name: 'Casa <b> & "sítio"', amount: 50000 }];
  const html = buildMonthlySpendingHtml(data);
  assert.ok(html.includes('Casa &lt;b&gt; &amp; &quot;sítio&quot;'));
  assert.equal(html.includes('Casa <b>'), false);
});
