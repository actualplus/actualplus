'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  buildExecutiveEmailHtml,
  buildExecutiveEmailDocument,
  executiveReadingFacts,
} = require('../email/executive.js');
const { getTheme, fmt } = require('../email/theme.js');

const theme = getTheme();

// Fixture completa (F3): saldo positivo, fixedRatio/reserveHealth/goals/
// achievements todos presentes — cobre o caminho "tudo aparece".
function fullData(overrides = {}) {
  return {
    month: 6,
    year: 2026,
    // Vem pronta de fetchExecutiveReportData (computeSavingsRate) — o e-mail
    // consome, não recalcula. 17% = aportes 1.700 sobre receita 10.000.
    savingsRate: 17,
    despesas: {
      operationalTotal: 450000,
      cashDrain: 450000,
      byGroup: [
        { name: 'Moradia', total: 300000, pct: 67 },
        { name: 'Estilo de vida', total: 150000, pct: 33 },
      ],
      byCategory: [
        { grupo: 'Moradia', categoria: 'Aluguel', total: 300000 },
        { grupo: 'Estilo de vida', categoria: 'Restaurantes', total: 150000 },
      ],
      buckets: { Moradia: 'fixed', 'Estilo de vida': 'guiltFree' },
    },
    receita: {
      total: 600000,
      sources: [
        { name: 'Salário', total: 600000 },
      ],
    },
    investimentos: { balance: 500000, grossIn: 150000, grossOut: 0, net: 150000 },
    economias: { balance: 600000, grossIn: 200000, grossOut: 0, net: 200000 },
    categorizacao: { total: 50, categorized: 48, rate: 96 },
    // Forma real de `checkBig4ForPrevMonth`: valor gasto/aportado positivo, alvo em
    // reais nos quatro pilares e a receita-base do mês.
    big4: {
      fixed: { ok: true, pct: 45, amount: 450000, target: 55, targetAmount: 550000, detail: 'OK' },
      investment: { ok: true, pct: 15, amount: 150000, target: 10, targetAmount: 100000, targetKind: 'amount', detail: 'OK' },
      savings: { ok: true, pct: 20, amount: 200000, target: 10, targetAmount: 100000, targetKind: 'amount', detail: 'OK', rate: 20 },
      guiltFree: { ok: true, pct: 20, amount: 200000, target: 25, targetAmount: 250000, detail: 'OK', limit: 250000, overflow: 50000 },
      income: 1000000,
      overrunCount: 1,
      prevMonth: '2026-05',
    },
    reserveHealth: {
      currentBalance: 600000, currentMonths: 6, targetMonths: 6,
      targetAmount: 600000, gapAmount: 0, gapMonths: 0, pct: 100,
      complete: true,
    },
    fixedRatio: { ratio: 0.45, pct: 45, tier: 'ok', target: 55, targetPct: 55, fixedMonthly: 450000, incomeMonthly: 1000000 },
    goalProgress: { name: 'Viagem', current: 500000, target: 1000000, pct: 50 },
    savingsGoalProgress: { name: 'Tesouro', current: 600000, target: 600000, pct: 100 },
    recurring: { monthlyTotal: 0, active: [], stopped: [] },
    achievements: [{ type: 'big4_all_ok', label: 'Big 4 Completos' }],
    netWorth: { current: 1200000, delta: 150000, pct: 14.3, prev: 1050000, prevMonth: 'Maio 2026' },
    onBudgetBalances: [{ name: 'Conta Corrente', balance: 150000 }], accountBalances: [...[{ name: 'Conta Corrente', balance: 150000 }].filter(a => !a.isCreditCard), ...[{ name: 'Conta B', balance: -30000 }].map(a => ({ ...a, isCreditCard: true }))],
    offBudgetBalances: [{ name: 'Investimentos', balance: 500000 }],
    creditCardBalances: [{ name: 'Conta B', balance: -30000 }],
    loanBalances: [{ name: 'Dívida Imóvel', balance: -500000 }],
    overdraftInUse: [],
    topTransactions: [],
    prevMonth: { total: 400000, byCategory: [], byName: {} },
    retroactive: false,
    ...overrides,
  };
}

test('viagens a trabalho vêm após o Destino da despesa no HTML e no texto', () => {
  const workTrips = { allowance: 300000, reimbursement: 40000, grossExpense: 120000,
    balance: 220000, yearToDate: 219997 };
  const { html, text } = buildExecutiveEmailDocument(fullData({ workTrips }), theme);
  const labels = ['Destino da despesa', 'Viagens a trabalho', 'Diárias recebidas', 'Reembolso de transporte',
    'Gasto nas viagens (bruto)', 'Sobrou para você', 'No ano até aqui'];
  for (const output of [html, text]) {
    const positions = labels.map(label => output.indexOf(label));
    assert.ok(positions.every(position => position >= 0));
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  }
  for (const [label, amount] of labels.slice(2).map((label, i) =>
    [label, [300000, 40000, 120000, 220000, 219997][i]])) {
    assert.ok(text.includes(`${label}: ${fmt(amount)}`));
    assert.ok(html.includes(fmt(amount)));
  }
});

test('viagem com déficit troca o rótulo, saldo anual negativo tem sinal e mês sem bloco o omite', () => {
  const workTrips = { allowance: 0, reimbursement: 0, grossExpense: 12346,
    balance: -12346, yearToDate: -23457 };
  const { html, text } = buildExecutiveEmailDocument(fullData({ workTrips }), theme);
  for (const output of [html, text]) {
    assert.match(output, /Saiu do seu bolso/);
    assert.doesNotMatch(output, /Sobrou para você/);
    assert.ok(output.includes(`−${fmt(23457)}`));
  }
  const empty = buildExecutiveEmailDocument(fullData({ workTrips: null }), theme);
  for (const output of [empty.html, empty.text]) assert.doesNotMatch(output, /Viagens a trabalho/);
});

test('buildExecutiveEmailHtml: presents the executive first viewport before priorities', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.ok(html.includes('DOCTYPE html'));
  const positions = [
    html.indexOf('Executivo mensal'),
    html.indexOf('Superávit do mês'),
    html.indexOf('Taxa de aporte'),
    html.indexOf('Patrimônio'),
    html.indexOf('Prioridades'),
  ];
  assert.ok(positions.every(position => position >= 0), 'todos os elementos do primeiro viewport aparecem');
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'hierarquia executiva precede prioridades');
  const firstViewport = html.slice(positions[1], positions[4]);
  assert.ok(firstViewport.includes('Receita') && firstViewport.includes('Despesas'), 'detalhe de resultado fica sob o hero');
});

test('buildExecutiveEmailHtml: cartão on-budget não é somado em Contas (sem duplo-cont)', () => {
  const html = buildExecutiveEmailHtml(fullData({
    onBudgetBalances: [
      { name: 'Conta Corrente', balance: 300000 },
      { name: 'Conta B', balance: -40000, isCreditCard: true },
    ], accountBalances: [...[
      { name: 'Conta Corrente', balance: 300000 },
      { name: 'Conta B', balance: -40000, isCreditCard: true },
    ].filter(a => !a.isCreditCard), ...[{ name: 'Conta B', balance: -40000 }].map(a => ({ ...a, isCreditCard: true }))],
    creditCardBalances: [{ name: 'Conta B', balance: -40000 }],
  }), theme);
  assert.ok(html.includes(fmt(300000)), 'Contas soma apenas contas não-cartão');
  assert.ok(!html.includes(fmt(260000)), 'cartão on-budget não entra no total de Contas');
});

// ─── Hero "Resultado do mês" ──────────────────────────────────────────────────────

test('buildExecutiveEmailHtml: hero presente, tom pos quando saldo positivo', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.ok(html.includes('Superávit do mês'), 'hero eyebrow diz a polaridade em palavras');
  // saldo = 600000 - 450000 = 150000 (+R$1.500,00). Sinal impresso + eyebrow
  // são a codificação — sinal aritmético não colore (ver renderHero).
  assert.ok(html.includes('+') , 'valor com sinal positivo');
});

test('buildExecutiveEmailHtml: hero tom neg quando saldo negativo', () => {
  const html = buildExecutiveEmailHtml(fullData({
    receita: { total: 300000, sources: [{ name: 'Salário', total: 300000 }] },
    despesas: { operationalTotal: 450000, cashDrain: 450000, byGroup: [], byCategory: [] },
  }), theme);
  assert.ok(html.includes('Déficit do mês'), 'eyebrow explicita o déficit');
  assert.ok(html.includes('−'), 'valor carrega o sinal negativo impresso');
});

// O Fôlego saiu em v2.197.0 (patrimônio líquido ÷ gasto médio, preso em zero
// com dívida de longo prazo): nem KPI, nem alerta, nem rodapé, nem texto.
test('buildExecutiveEmailHtml: KPI row resume aporte e patrimônio, sem fôlego', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.ok(html.includes('Taxa de aporte') && html.includes('Patrimônio'));
  assert.doesNotMatch(html, /f[oô]lego/i);
  assert.ok(html.includes('17%'), 'taxa de aporte calculada permanece visível');
});

test('sem receita, a taxa de aporte fica indefinida no HTML e no texto', () => {
  // "Sem receita" chega como savingsRate null: quem decide é computeSavingsRate
  // (`effective <= 0 → null`), não mais uma divisão por receita.total feita aqui
  // dentro. O e-mail consome o veredito, não o redescobre.
  const document = buildExecutiveEmailDocument(fullData({
    receita: { total: 0, sources: [] },
    savingsRate: null,
  }), theme);
  const savingsCard = document.html.slice(
    document.html.indexOf('>Taxa de aporte<'),
    document.html.indexOf('>Patrimônio<'),
  );
  assert.ok(savingsCard.includes('>—</p>'), 'KPI não inventa percentual');
  assert.ok(savingsCard.includes('sem receita no mês'));
  // `>0%<` e não `0%`: com dois KPIs a célula vizinha leva `width:50%`.
  assert.doesNotMatch(savingsCard, />\s*0%\s*</);
  assert.match(document.text, /^Taxa de aporte: sem receita no mês\.$/m);
  assert.doesNotMatch(document.text, /^Taxa de aporte: 0%/m);
});

test('buildExecutiveEmailHtml: período anterior do patrimônio continua escapado no KPI', () => {
  const html = buildExecutiveEmailHtml(fullData({
    netWorth: {
      current: 1200000,
      delta: 150000,
      pct: 14.3,
      prev: 1050000,
      prevMonth: '<img src=x onerror=alert(1)>',
    },
  }), theme);
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'entrada não vira HTML');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'rótulo permanece visível e escapado');
});

test('buildExecutiveEmailHtml: cheque especial fica fora do e-mail; a Leitura recebe só a mudança no mês', () => {
  const agora = [{ name: 'Conta Corrente A', balance: -80000, tier: 'critico', pct: 0.8, limit: 100000 }];
  const data = fullData({
    overdraftInUse: agora,
    overdraftAtStart: [{ name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }],
  });
  const document = buildExecutiveEmailDocument(data, theme);
  assert.ok(!document.html.includes('Cheque especial'), 'é da Agenda do dia, que sai na mesma manhã');
  assert.ok(!document.text.includes('Cheque especial'));
  assert.match(executiveReadingFacts(data),
    /Cheque especial \(mudança no mês\):\n- Cheque especial em Conta Corrente A subiu de 30% a 70% para 70% a 100% do limite — saldo −R\$\s800,00\./);
  assert.doesNotMatch(executiveReadingFacts(fullData({ overdraftInUse: agora, overdraftAtStart: agora })), /Cheque especial/,
    'mesma faixa no início e no fim do mês: nada a dizer');
});

test('fatos da Leitura: cheque especial USD preserva conta e moeda', () => {
  const facts = executiveReadingFacts(fullData({
    overdraftInUse: [{ name: 'Cartão Dólar USD', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }],
  }));
  assert.ok(facts.includes('Cheque especial entrou em uso em Cartão Dólar USD — saldo −$500.00.'));
});

test('fatos da Leitura: cheque especial em moedas diferentes nunca é somado', () => {
  const facts = executiveReadingFacts(fullData({
    overdraftInUse: [
      { name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 },
      { name: 'Cartão Dólar USD', balance: -25000, tier: 'atencao', pct: 0.25, limit: 100000 },
    ],
  }));
  assert.match(facts, /Cheque especial entrou em uso em Conta Corrente A — saldo −R\$\s500,00\./);
  assert.match(facts, /Cheque especial entrou em uso em Cartão Dólar USD — saldo −\$250\.00\./);
  assert.ok(!facts.includes('750'), 'moedas incompatíveis não são somadas');
});

test('fatos da Leitura: saldo positivo nunca ganha sinal de menos; no máximo saiu do uso', () => {
  const positiva = [{ name: 'Conta Corrente A', balance: 100000, tier: 'critico', pct: 0, limit: 100000 }];
  const facts = executiveReadingFacts(fullData({
    overdraftInUse: positiva,
    overdraftAtStart: [{ name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }],
  }));

  assert.ok(facts.includes('Cheque especial saiu do uso em Conta Corrente A.'));
  assert.doesNotMatch(facts, /saldo −/);
  assert.doesNotMatch(executiveReadingFacts(fullData({ overdraftInUse: positiva, overdraftAtStart: [] })),
    /Cheque especial/);
});

// ─── Achievements viram bullets, não badges ──────────────────────────────────

// Conteúdo de uma seção: do título dela até o título da próxima.
function _sectionBlock(html, label) {
  const at = html.indexOf(`>${label}</h2>`);
  if (at === -1) return '';
  const rest = html.slice(at);
  const next = rest.indexOf('<h2 ', 1);
  return next === -1 ? rest : rest.slice(0, next);
}

// Cor do traço que abre a seção — emitido antes do <h2>, então a busca é para
// trás a partir do título.
function _sectionTickColor(html, label) {
  const at = html.indexOf(`>${label}</h2>`);
  if (at === -1) return null;
  const ticks = [...html.slice(0, at).matchAll(/height:3px;background:(#[0-9a-fA-F]{3,8})/g)];
  return ticks.length > 0 ? ticks[ticks.length - 1][1] : null;
}

test('buildExecutiveEmailHtml: achievements renderizam como bullets (severidade ok), sem emoji 🎉, sem card standalone', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.ok(html.includes('Big 4 Completos'), 'achievement aparece');
  assert.ok(!html.includes('🎉'), 'emoji removido — severidade é a codificação visual agora');
  assert.ok(!html.includes('Conquistas —'), 'card standalone de conquistas removido');
});

// Conquista não é prioridade. Elas eram bullets `ok` no fim da lista de
// prioridades, e o teto de 3 as escondia por acidente de posição; quando o teto
// saiu (v2.91.0), "Big 4 Completos" apareceu sob o título "Prioridades".
test('buildExecutiveEmailHtml: conquistas têm seção própria, fora de Prioridades', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);

  const prioridades = _sectionBlock(html, 'Prioridades');
  const conquistas  = _sectionBlock(html, 'Conquistas do mês');

  assert.ok(prioridades, 'seção Prioridades presente');
  assert.ok(conquistas, 'seção Conquistas do mês presente');
  assert.ok(!prioridades.includes('Big 4 Completos'), 'conquista não vive em Prioridades');
  assert.ok(conquistas.includes('Big 4 Completos'), 'conquista vive na seção dela');
  assert.ok(html.indexOf('>Prioridades</h2>') < html.indexOf('>Conquistas do mês</h2>'),
    'ação antes de comemoração');

  // Protagonista é UMA por e-mail: Prioridades leva o traço --accent,
  // Conquistas fica neutra. O traço é emitido ANTES do <h2>, então a busca é
  // para trás a partir do título (mesmo helper de email-morning).
  assert.equal(_sectionTickColor(html, 'Prioridades'), theme.accent.blue, 'Prioridades é a protagonista');
  assert.equal(_sectionTickColor(html, 'Conquistas do mês'), theme.text.muted, 'Conquistas fica neutra');
});

test('buildExecutiveEmailDocument: texto tem a mesma separação do HTML', () => {
  const document = buildExecutiveEmailDocument(fullData(), theme);
  assert.match(document.text, /^Conquistas do mês$/m, 'heading próprio no texto');
  const prioridadesText = document.text.slice(
    document.text.indexOf('\nPrioridades\n'),
    document.text.indexOf('\nConquistas do mês\n'),
  );
  assert.ok(!prioridadesText.includes('Big 4 Completos'), 'conquista fora de Prioridades no texto');
});

test('buildExecutiveEmailHtml: sem achievements, sem menção a conquistas', () => {
  const html = buildExecutiveEmailHtml(fullData({ achievements: [] }), theme);
  assert.ok(!html.includes('Conquistas'));
});

test('prioridades vazias mantêm seção saudável equivalente no HTML e no texto', () => {
  const document = buildExecutiveEmailDocument(fullData({ achievements: [] }), theme);
  assert.ok(document.html.includes('Prioridades'), 'seção HTML permanece');
  assert.ok(document.html.includes('Nenhuma prioridade crítica neste fechamento.'));
  assert.match(
    document.text,
    /^Prioridades\nNenhuma prioridade crítica neste fechamento\.$/m,
  );
});

// ─── Metas: cards standalone removidos, seção única de barras ───────────────

test('buildExecutiveEmailHtml: fixedRatioHtml/reserveHealthHtml/goalHtml/savingsGoalHtml (cards ricos) removidos', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.ok(!html.includes('Razão fixos / receita (média 3 meses)'), 'card fixedRatio antigo removido');
  assert.ok(!html.includes('Reserva de emergência — prioridade Ramit'), 'card reserveHealth antigo removido');
  assert.ok(!html.includes('reserva pronta — pode escalar investimentos'), 'prosa antiga da reserva removida');
  // As 2 metas (Viagem/Tesouro) não têm mais card individual "Meta — X" fora do bloco Metas.
  assert.ok(html.includes('Patrimônio-alvo'), 'seção única "Metas" presente (renderProgressBars)');
});

test('buildExecutiveEmailHtml: pilares viram uma linha que aponta para o e-mail Plano Consciente', () => {
  // O dono dos pilares é o e-mail Plano Consciente, que sai na mesma manhã.
  // A grade de quatro cartões aqui repetia os mesmos percentuais.
  const html = buildExecutiveEmailHtml(fullData(), theme, { publicUrl: 'https://x.ts.net:8765' });
  const block = _sectionBlock(html, 'Plano Consciente');
  assert.match(block, /4\/4 pilares em dia\./);
  assert.ok(!block.includes('/ 55%'), 'sem cartão de pilar com alvo');
  assert.ok(!html.includes('Fixos / receita'));
  assert.ok(block.includes('href="https://x.ts.net:8765/plano"'), 'link para o Plano Consciente');
});

test('linha de pilares nunca imprime NaN quando falta o valor', () => {
  const data = fullData();
  for (const k of ['fixed', 'guiltFree', 'investment', 'savings']) delete data.big4[k].amount;
  const html = buildExecutiveEmailHtml(data, theme);
  assert.ok(!/NaN/.test(html), 'NaN vazou para o HTML do e-mail');
  assert.match(html, /4\/4 pilares em dia/);
});

test('poupança negativa usa o menos tipográfico, como o resto do e-mail', () => {
  // Receita menor que despesa deixa a taxa
  // abaixo de −100%, e o hífen ASCII do Number destoava dos "−R$" ao lado. A fixture
  // tinha poupança positiva, então nunca apareceu.
  const data = fullData();
  data.receita.total = 100000;
  data.despesas.operationalTotal = 300000;
  // A taxa agora vem pronta de fetchExecutiveReportData (computeSavingsRate, a
  // mesma função da web) em vez de ser recalculada aqui como saldo/receita.
  // Poupança negativa é resgate líquido de Investimentos/Reserva.
  data.savingsRate = -167;
  const html = buildExecutiveEmailHtml(data, theme);
  assert.match(html, /−\d+%/, 'a taxa negativa precisa aparecer com o menos tipográfico');
  assert.ok(!/>-\d+%</.test(html), 'hífen ASCII em percentual negativo');
});

test('e-mail executivo: alvo de poupança vem do relatório, não de budgeted ambíguo', () => {
  const html = buildExecutiveEmailHtml(fullData({
    budgetSemantics: { mode: 'envelope', available: true, referenceKind: 'funding' },
    savingsRateTarget: 12,
  }), theme);
  assert.match(html, /alvo 12%/);
  assert.doesNotMatch(html, /alvo null%/);
});

test('a razão fixos/receita nomeia a janela de 3 meses', () => {
  // O card de Fixos do Big 4 mostra a razão DO MÊS. Sem "média 3m" no rótulo,
  // o e-mail exibe dois números para o mesmo assunto sem distingui-los.
  const data = fullData();
  data.fixedRatio = { ...data.fixedRatio, ratio: 1.14, targetPct: 70 };
  const html = buildExecutiveEmailHtml(data, theme);
  assert.ok(!/Razão fixos\/receita em/.test(html), 'rótulo sem janela não pode voltar');
  assert.match(html, /Razão fixos\/receita \(média 3m\)/);
});

test('buildExecutiveEmailHtml: Metas mantém o que o Big 4 NÃO mede', () => {
  // Reserva é medida em MESES e as metas de Investimentos/Economias são % de um
  // valor-alvo — o Big 4 mede % da receita. Apagar a seção inteira, como o plano
  // original supunha, teria perdido três métricas distintas.
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.ok(html.includes('Reserva de emergência'), 'barra de reserva (meses) permanece');
  assert.ok(html.includes('Patrimônio-alvo — '), 'barras de meta de valor permanecem');
});

test('buildExecutiveEmailHtml: barras Big4 NÃO duplicam no bloco Metas (grid já mostra os 4 pilares)', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  // Nenhum rótulo de barra "Fixos"/"Investimentos"/"Economias"/"Gasto Livre" sozinho
  // (o grid Big4 usa esses rótulos em cards, não em barras — distinguimos pela
  // ausência do padrão "label — X%" que _extractExecProgressBars usava para Big4).
  assert.ok(!html.includes('Reserva (6.0 / 6 meses)'), 'formato antigo de barra Big4/reserva não aparece mais');
});

test('buildExecutiveEmailHtml: reserva incompleta fica como Prioridade, sem barra nem gap em Metas', () => {
  const html = buildExecutiveEmailHtml(fullData({
    reserveHealth: {
      currentBalance: 420000, currentMonths: 4.2, targetMonths: 6,
      targetAmount: 600000, gapAmount: 180000, gapMonths: 1.8, pct: 70,
      complete: false,
    },
  }), theme);
  assert.ok(html.includes('Reserva de emergência em 4,2/6 meses'), 'prioridade, com vírgula pt-BR');
  assert.ok(!html.includes('4.2'), 'nunca ponto decimal');
  assert.ok(!_sectionBlock(html, 'Patrimônio-alvo').includes('Reserva de emergência'), 'Metas não repete a reserva');
  assert.ok(!html.includes('falta'), 'o gap em reais é do e-mail Plano Consciente');
});

// ─── Subscriptions: cap executivo em 5 ────────────────────────────────────────

/** @param {object[]} active */
const recurringOf = active => ({ monthlyTotal: active.reduce((sum, s) => sum + s.amount, 0), active, stopped: [] });
const series = (description, amount, extra = {}) => ({ key: description, description, category: null,
  account: 'Banco', amount, since: '2026-01-10', lastDate: '2026-06-10', occurrences: 6, isNew: false, change: null, ...extra });

test('buildExecutiveEmailHtml: recorrentes limitados a 5', () => {
  const recurring = recurringOf(Array.from({ length: 12 }, (_, i) => series(`Serviço ${i + 1}`, 1000)));
  const html = buildExecutiveEmailHtml(fullData({ recurring }), theme);
  assert.ok(html.includes('Serviço 5'), '5ª linha presente');
  assert.ok(!html.includes('Serviço 6'), '6ª linha ausente — cap em 5');
});

// Regressão: sectionTitle() escapa título E escopo (F5 fix), então o NBSP
// embutido por fmt() não pode ser a entidade '&nbsp;' — senão vira texto
// visível "&amp;nbsp;" (regressão observada em produção: "Pagamentos recorrentes —
// 8 (R$&nbsp;2.942,74/mês)"). O total saiu do título para o escopo, mas o
// escopo passa pelo mesmo esc() — a regressão continua possível no mesmo ponto.
test('buildExecutiveEmailHtml: escopo de "Pagamentos recorrentes" não double-encoda o separador de fmt()', () => {
  const recurring = recurringOf([series('Serviço 1', 294274)]);
  const html = buildExecutiveEmailHtml(fullData({ recurring }), theme);
  assert.ok(!html.includes('&amp;nbsp;'), 'sem double-encode do separador');
  assert.ok(html.includes('Pagamentos recorrentes'), 'título presente');
  assert.ok(/1 · R\$.2\.942,74\/mês/.test(html), 'contagem e total vivem no escopo');
});

test('buildExecutiveEmailHtml: recorrente mostra desde quando e o reajuste com o valor anterior', () => {
  const recurring = recurringOf([series('OPERADORA <BR>', 13380, {
    since: '2026-01-26', change: { from: 12000, to: 13380, since: '2026-05-26', ratio: (13380 - 12000) / 12000 },
  })]);
  const document = buildExecutiveEmailDocument(fullData({ recurring }), theme);
  assert.ok(document.html.includes('OPERADORA &lt;BR&gt;'), 'descrição do banco é escapada');
  assert.ok(document.html.includes('Jan/26'), 'mês de início');
  assert.match(document.html, /reajuste de R\$.120,00 para R\$.133,80 \(\+11,5%\)/);
  assert.match(document.text, /OPERADORA <BR>: R\$.133,80\/mês, reajuste de R\$.120,00 para R\$.133,80 \(\+11,5%\)\./);
});

// ─── Balances condensados ─────────────────────────────────────────────────────

test('buildExecutiveEmailHtml: saldos usam renderBalancesSummary (agregado), não a lista detalhada por conta', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.ok(html.includes('Contas') && html.includes('Cartões'), 'renderBalancesSummary presente');
  assert.ok(!html.includes('Conta Corrente'), 'sem lista de contas por nome (renderBalancesSection removido)');
  assert.ok(!html.includes('Dívida Imóvel'), 'renderLoanSection removido (empréstimos saem do resumo)');
});

test('buildExecutiveEmailHtml: usa somente a CTA do fechamento mensal', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme, { publicUrl: 'https://x.ts.net:8765' });
  assert.ok(html.includes('href="https://x.ts.net:8765/relatorios"'), 'CTA aponta para relatórios');
  assert.ok(html.includes('Abrir fechamento mensal'), 'rótulo executivo específico');
  assert.ok(html.includes('href="https://x.ts.net:8765/plano"'), 'a linha de pilares aponta para o Plano Consciente');
  assert.ok(!html.includes('Ver saldos e contas'), 'CTA secundária antiga removida');
});

test('buildExecutiveEmailHtml: economias sem atividade não renderiza bloco', () => {
  const html = buildExecutiveEmailHtml(fullData({
    economias: { balance: 0, grossIn: 0, grossOut: 0, net: 0 },
  }), theme);
  assert.ok(!html.includes('Reserva — colchão de emergência'));
});

test('buildExecutiveEmailHtml: mantém seções executivas', () => {
  const html = buildExecutiveEmailHtml(fullData({
    recurring: recurringOf([series('Energia', 12000)]),
  }), theme);
  for (const label of [
    'Plano Consciente',
    'Patrimônio-alvo',
    'Destino da despesa',
    'Saldos',
    'Investimentos',
    'Reserva de emergência',
    'Pagamentos recorrentes',
  ]) {
    assert.ok(html.includes(label), `${label} permanece no documento`);
  }
  assert.ok(!html.includes('Composição da receita'), 'a receita por fonte é do Orçado vs Realizado');
});

test('destino: HTML e texto contam a mesma divisão, sem PNG', () => {
  const document = buildExecutiveEmailDocument(fullData(), theme);
  assert.doesNotMatch(document.html, /alt="Despesa dividida por grupo"/, 'sem gráfico rasterizado');
  assert.match(document.html, /role="img" aria-label="Despesa de R\$\s[\d.,]+ dividida por grupo: Moradia \d+%/);
  assert.match(document.text, /^Destino da despesa$/m);
  assert.match(document.text, /^Moradia: R\$\s3\.000,00 \(\d+%\)$/m);
});

test('destino: grupo com abatimento maior que o gasto vira nota "no mês" no HTML e no texto', () => {
  const data = fullData();
  data.despesas.byGroup = [...data.despesas.byGroup, { name: '❤️ Saúde', total: -60000, pct: 0 }];
  const document = buildExecutiveEmailDocument(data, theme);
  assert.match(document.html, /abatimento maior que o gasto no mês: ❤️ Saúde −R\$\s600,00/);
  assert.match(document.text, /Abatimento maior que o gasto no mês: ❤️ Saúde −R\$\s600,00\./);
});

test('buildExecutiveEmailHtml: omite comparação completa e top 10 mesmo quando há dados', () => {
  const html = buildExecutiveEmailHtml(fullData({
    topTransactions: [{
      date: 20260612,
      payee: 'Compra muito grande',
      notes: '',
      categoria: 'Extraordinário',
      valor: 100000,
    }],
  }), theme);
  assert.ok(html.includes('Destino da despesa'), 'resumo de destino permanece');
  assert.ok(!html.includes('Maiores categorias'), 'comparação completa por categoria foi removida');
  assert.ok(!html.includes('10 maiores transações'), 'tabela top 10 foi removida');
  assert.ok(!html.includes('Compra muito grande'), 'linhas da tabela também não vazam');
});

// ─── Barras de progresso HTML/CSS (substituíram Chart.js — ver PLAN.md) ─────────
// `margin-bottom:12px` é a marca única da linha de barra em renderProgressBars
// (email/theme.js); contá-la prova que TODAS as barras aparecem, não só a
// primeira (bug antigo de `pbImages['pb-0']`).

const _barCount = html => (html.match(/margin-bottom:12px/g) || []).length;

test('buildExecutiveEmailHtml: Metas tem só as metas de patrimônio — a Reserva em meses é do Plano Consciente', () => {
  const html = buildExecutiveEmailHtml(fullData(), theme);
  assert.equal(_barCount(html), 2);
});

test('buildExecutiveEmailHtml: handles null big4/fixedRatio/reserveHealth/goals', () => {
  const theme2 = getTheme();
  const data = {
    month: 6,
    year: 2026,
    despesas: {
      operationalTotal: 200000,
      byGroup: [],
      byCategory: [],
    },
    receita: {
      total: 300000,
      sources: [{ name: 'Salário', total: 300000 }],
    },
    investimentos: { balance: 0, grossIn: 0, grossOut: 0, net: 0 },
    economias: { balance: 0, grossIn: 0, grossOut: 0, net: 0 },
    categorizacao: { total: 0, categorized: 0, rate: 100 },
    big4: null,
    reserveHealth: null,
    fixedRatio: null,
    goalProgress: null,
    savingsGoalProgress: null,
    recurring: { monthlyTotal: 0, active: [], stopped: [] },
    achievements: [],
    netWorth: null,
    onBudgetBalances: [], accountBalances: [...[].filter(a => !a.isCreditCard), ...[].map(a => ({ ...a, isCreditCard: true }))],
    offBudgetBalances: [],
    creditCardBalances: [],
    loanBalances: [],
    overdraftInUse: [],
    topTransactions: [],
    retroactive: false,
  };
  const html = buildExecutiveEmailHtml(data, theme2);
  assert.ok(html.includes('DOCTYPE html'));
  assert.equal(_barCount(html), 0);
});

test('buildExecutiveEmailDocument: returns the required executive document fields', () => {
  const document = buildExecutiveEmailDocument(fullData({
    recurring: recurringOf([series('Energia', 12000)]),
  }), theme, { publicUrl: 'https://x.ts.net:8765' });

  assert.deepEqual(Object.keys(document), ['subject', 'preheader', 'html', 'text']);
  assert.equal(document.subject, 'Executivo mensal — junho/2026');
  assert.equal(document.preheader, 'Resultado, aportes, patrimônio e reserva.');
  assert.doesNotMatch(document.text, /f[oô]lego/i);
  assert.ok(document.html.includes(document.preheader), 'HTML expõe o preheader');
  for (const heading of [
    'Resultado',
    'Prioridades',
    'Plano Consciente',
    'Patrimônio-alvo',
    'Patrimônio e reserva',
    'Recorrentes',
    'Links',
  ]) {
    assert.match(document.text, new RegExp(`(^|\\n)${heading}(\\n|$)`), `${heading} aparece no texto`);
  }
  assert.match(document.text, /Abrir fechamento mensal: https:\/\/x\.ts\.net:8765\/relatorios/);
});

test('buildExecutiveEmailDocument: retroactive subject keeps the explicit suffix', () => {
  const document = buildExecutiveEmailDocument(fullData({ retroactive: true }), theme);
  assert.equal(document.subject, 'Executivo mensal — junho/2026 (retroativo)');
});

function freshExecutive() {
  delete require.cache[require.resolve('../email/executive.js')];
  return require('../email/executive.js');
}

test('sendExecutiveReport: envia o EmailDocument retroativo completo', async () => {
  const transport = require('../email/transport.js');
  const original = transport.send;
  /** @type {any} */
  let sentDocument;
  transport.send = async (_config, document) => { sentDocument = document; };
  try {
    const { sendExecutiveReport } = freshExecutive();
    await sendExecutiveReport(
      { publicUrl: 'https://x.ts.net:8765' },
      fullData({ retroactive: true }),
    );
  } finally {
    transport.send = original;
    freshExecutive();
  }

  assert.deepEqual(Object.keys(sentDocument), ['subject', 'preheader', 'html', 'text']);
  assert.equal(sentDocument.subject, 'Executivo mensal — junho/2026 (retroativo)');
  assert.match(sentDocument.text, /Patrimônio e reserva/);
});

// FIXED_CATEGORIES vazio faz o snapshot marcar `state:'unavailable'`, e o
// executivo imprimia `Fixos: null% (meta 70%)` — um número que não existe ao
// lado de uma meta que ninguém avaliou. É o mesmo bug que o #711 corrigiu no
// semanal; sobrevivia aqui porque havia quatro renderizadores de pilar.
test('executivo: pilar indisponível é declarado, não some da conta nem imprime null', () => {
  const document = buildExecutiveEmailDocument(fullData({
    big4: {
      fixed: { ok: null, pct: null, amount: 0, target: 70, state: 'unavailable',
               reason: 'categories_not_configured', detail: 'custos fixos indisponíveis' },
      investment: { ok: false, pct: 1, amount: -28000, target: 5, detail: 'R$ 280,00 aportado' },
      savings: { ok: false, pct: 1, amount: -32973, target: 5, detail: 'R$ 329,73 líquido', rate: 1 },
      guiltFree: null,
      overrunCount: 0,
      prevMonth: '2026-06',
    },
  }), theme);

  assert.ok(!document.text.includes('null'), 'nenhum null no texto');
  assert.match(document.text, /0\/2 pilares em dia — fora: Reserva, Investimentos · sem medição: Fixos\./);
});

test('executivo: pilar de piso sem aporte agendado fica fora da contagem', () => {
  const data = fullData();
  data.big4 = { ...data.big4, savings: { ok: true, pct: 0, amount: 0, target: 0, targetKind: 'amount', targetAmount: 0, detail: 'nada', rate: 0 } };
  const document = buildExecutiveEmailDocument(data, theme);
  assert.match(document.text, /Plano Consciente\n3\/3 pilares em dia\./);
});

// ─── Leitura do mês (LLM) ────────────────────────────────────────────────────

test('Leitura do mês aparece no HTML e no texto, depois do resultado e antes das prioridades', () => {
  const document = buildExecutiveEmailDocument(
    fullData({ reading: 'Mês fechou <bem> & sem susto: R$ 1.500,00 de sobra.' }), theme, { publicUrl: 'https://a.example' });
  assert.match(document.html, /Leitura do mês/);
  assert.match(document.html, /Mês fechou &lt;bem&gt; &amp; sem susto: R\$(\u00a0|&nbsp;)1\.500,00 de sobra\./,
    'texto do LLM entra escapado, com o R$ grudado no valor');
  assert.ok(document.html.indexOf('Leitura do mês') < document.html.indexOf('Plano Consciente'));
  const text = document.text;
  assert.ok(text.indexOf('Resultado') < text.indexOf('Leitura do mês'));
  assert.ok(text.indexOf('Leitura do mês') < text.indexOf('Prioridades'));
});

test('sem leitura, a seção não existe em nenhuma superfície', () => {
  const document = buildExecutiveEmailDocument(fullData(), theme, { publicUrl: 'https://a.example' });
  assert.doesNotMatch(document.html + document.text, /Leitura do mês/);
});

test('fatos da leitura do mês: as linhas do e-mail, o que só o HTML mostra, e nunca a própria leitura', () => {
  const data = fullData({
    reading: 'texto antigo',
    netWorth: { current: 9000000, prev: 8800000, delta: 200000, pct: 2, prevMonth: 'Maio' },
    receita: { total: 600000, sources: [{ name: 'Salário', total: 550000 }, { name: 'Freela', total: 50000 }, { name: 'Zerada', total: 0 }] },
    despesas: { ...fullData().despesas, cashDrain: 600000 },
  });
  const facts = executiveReadingFacts(data, theme);
  assert.match(facts, /Junho 2026 \(fechado\)/);
  for (const heading of ['Resultado:', 'Prioridades:', 'Plano Consciente:', 'Patrimônio-alvo:', 'Destino da despesa:', 'Recorrentes:']) {
    assert.ok(facts.includes(heading), `faltou a seção ${heading}`);
  }
  assert.match(facts, /Variação do patrimônio: \+R\$\u00a02\.000,00 \(\+2% vs Maio\)/, 'variação do KPI');
  assert.match(facts, /Receita de Freela: R\$\u00a0500,00/);
  assert.doesNotMatch(facts, /Zerada/, 'fonte zerada o HTML também não mostra');
  assert.match(facts, /Saída de caixa do mês: R\$\u00a06\.000,00/);
  assert.doesNotMatch(facts, /texto antigo/);
});

test('fatos da leitura do mês: sem histórico de patrimônio nem saída de caixa relevante, sem complemento inventado', () => {
  const facts = executiveReadingFacts(fullData({
    receita: { total: 600000, sources: [] },
    netWorth: { current: 1200000, prev: null, delta: null, pct: null, prevMonth: null },
  }), theme);
  assert.doesNotMatch(facts, /Complemento|Saída de caixa|vs /);
});

test('versão texto: Reserva com vírgula decimal, só como Prioridade', () => {
  const data = fullData({
    reserveHealth: {
      currentBalance: 420000, currentMonths: 4.2, targetMonths: 6,
      targetAmount: 600000, gapAmount: 180000, gapMonths: 1.8, pct: 70, complete: false,
    },
  });
  const { text } = buildExecutiveEmailDocument(data, theme, { publicUrl: 'https://a.example' });
  assert.match(text, /Reserva de emergência em 4,2\/6 meses/, 'prioridade');
  assert.doesNotMatch(text, /Reserva de emergência: 4,2\/6 meses/, 'Metas não repete');
  assert.doesNotMatch(text, /4\.2/);
});

// Reserva (T4): com o saldo cobrindo o alvo, a prioridade deixa de ser "foco
// aqui" e passa a ser confirmar que dá para resgatar.
test('Executivo: Reserva coberta pelo saldo sem liquidez confirmada pede confirmação, não aporte', () => {
  const reserva = over => ({ currentBalance: 600000, currentMonths: 6, targetMonths: 6, targetAmount: 600000,
    gapAmount: 0, gapMonths: 0, pct: 100, avgSpending: 100000, ...over });
  const html = reserveHealth => buildExecutiveEmailHtml(fullData({ reserveHealth }), theme).replace(/ |&nbsp;/g, ' ');
  const coberta = html(reserva({ complete: false, coveredByBalance: true,
    liquidity: { state: 'partial', reason: 'stale', availableToday: 600000, locked: 0, lockedUntil: null, unknown: 0 } }));
  assert.match(coberta, /meses de despesa, com liquidez não confirmada: posições desatualizadas · resgatável hoje R\$ 6\.000,00 — confirme antes de escalar Investimentos/);
  assert.doesNotMatch(coberta, /foco aqui antes de escalar/);
  const incompleta = html(reserva({ currentMonths: 2, complete: false, coveredByBalance: false, liquidity: { state: 'unknown', reason: 'no-link' } }));
  assert.match(incompleta, /foco aqui antes de escalar Investimentos/);
  const pronta = html(reserva({ complete: true, coveredByBalance: true, liquidity: { state: 'confirmed', availableToday: 600000 } }));
  assert.doesNotMatch(pronta, /Reserva de emergência em/);
});

// ─── indicadores no executivo mensal ───────────────────────────────────────

const MERCADO_MENSAL = { series: {
  dolar: { value: 5.2, prevValue: 5.1, refDate: '2026-07-01' },
  selic: { value: 13.75, prevValue: 14, refDate: '2026-07-01', since: '2026-06-17' },
  cdi: { value: 13.65, prevValue: 13.9, refDate: '2026-07-01', since: '2026-06-17' },
  ipca12: { value: 4.58, prevValue: 4.22, refDate: '2026-06-01', firstSeen: '2026-07-02' },
} };

test('executivo mensal: traz os quatro indicadores sempre, mesmo os que não mudaram hoje', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const catalog = Object.fromEntries(require('../integrations/bcb/series.js').catalog().map(e => [e.key, e]));
  const document = buildExecutiveEmailDocument(fullData({ mercado: MERCADO_MENSAL }), theme, { publicUrl: 'https://a.example' });
  for (const key of ['dolar', 'selic', 'cdi', 'ipca12']) {
    const view = presentIndicator(key, MERCADO_MENSAL.series[key], catalog[key], { businessDay: true, today: MERCADO_MENSAL.series[key].firstSeen || '2026-07-01' });
    assert.ok(document.html.includes(view.label), `${key}: rótulo no HTML`);
    assert.ok(document.html.includes(view.valueWithUnit), `${key}: valor no HTML`);
    assert.ok(document.text.includes(view.label), `${key}: rótulo no texto`);
  }
  assert.match(document.html, /Indicadores<\/h2>/);
  assert.match(document.html, /▲0,36 p\.p\./, 'IPCA com a variação da competência do mês');
});

test('executivo mensal em inglês: indicadores seguem o locale do contexto', () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const document = buildExecutiveEmailDocument(fullData({ mercado: MERCADO_MENSAL }), theme, {
    context: createLocaleContext('en'), publicUrl: 'https://a.example',
  });
  assert.match(document.html, /Indicators<\/h2>/);
  const secao = document.html.slice(document.html.indexOf('Indicators</h2>'));
  assert.match(secao, /Dollar PTAX/);
  assert.match(secao, /R\$\u00A05\.20/);
  assert.match(secao, /Selic \(target\)/);
  assert.match(secao, /▲0\.36 p\.p\./);
  assert.match(secao, /since Jun 17/);
  assert.doesNotMatch(secao, /Dólar PTAX|Selic \(meta\)/);
  assert.doesNotMatch(secao, /0,36 p\.p\.|desde 17\/06|R\$\u00A05,20/);
});

test('executivo retroativo: indicadores da leitura do fechamento, nunca posterior ao mês', () => {
  const { indicatorsAsOf } = require('../actual/indicadores.js');
  const mercado = indicatorsAsOf({
    schemaVersion: 1, updatedAt: 'x', lastAttemptAt: 'x', lastAttemptState: 'success',
    series: {
      dolar: {
        value: 5.6, refDate: '2026-10-27', prevValue: 5.58, prevRefDate: '2026-10-24', available: true,
        history: [
          { refDate: '2026-05-29', value: 5.2 },
          { refDate: '2026-06-30', value: 5.3 },
          { refDate: '2026-10-27', value: 5.6 },
        ],
      },
    },
  }, '2026-06-30');
  const document = buildExecutiveEmailDocument(
    fullData({ retroactive: { year: 2026, month: 6 }, mercado }), theme, {},
  );
  assert.match(document.html, /R\$\u00A05,30/);
  assert.doesNotMatch(document.html, /R\$\u00A05,60/);
});

test('executivo mensal: sem dado de mercado a seção não existe', () => {
  const document = buildExecutiveEmailDocument(fullData(), theme, {});
  assert.doesNotMatch(document.html, /Indicadores<\/h2>/);
  assert.doesNotMatch(document.text, /Indicadores/);
});

test('executivo mensal: cartão sem dados coletados preserva a dívida no resumo de saldos', () => {
  const html = buildExecutiveEmailHtml(fullData({ accountBalances: [
    { name: 'Conta Corrente', balance: 150000 },
    { name: 'Cartão Visa B', balance: -720035, isCreditCard: true, cardNumbers: {
      currentBill: { amount: 904595, due: '2026-11-05', closing: '2026-10-29', source: 'estimated' },
      used: { amount: 1033356 },
      available: { amount: 226644, stale: false, collectedAt: '2026-11-04T02:29:00.000Z' },
      reconciliation: null,
    } },
    { name: 'Cartão Manual', balance: -639117, isCreditCard: true,
      cardNumbers: { currentBill: null, used: null, available: null, reconciliation: null } },
  ] }), theme);
  assert.ok(html.includes(fmt(904595)), 'fatura do cartão com dados');
  assert.ok(html.includes(fmt(639117)), 'dívida do razão aparece no resumo de saldos');
  assert.ok(html.includes('sem fatura nem limite coletados'));
});

test('executivo mensal: selo de aumento da competência aparece antes do hero', () => {
  const raise = { month: '2026-06', from: 1000000, to: 1050000, ratio: 0.05, diff: 50000, previousMonth: '2026-05' };
  const html = buildExecutiveEmailHtml(fullData({ raise }), theme);
  assert.ok(html.includes('Aumento!'));
  assert.ok(html.includes('+5,0%'));
  assert.ok(html.includes(`${fmt(raise.from)} → ${fmt(raise.to)}`));
  assert.ok(html.includes(`background:${theme.raise.bg}`), 'dourado do selo');
  assert.ok(html.indexOf('Aumento!') < html.indexOf('Superávit do mês'), 'perto do cabeçalho');
});

test('executivo mensal: mês sem aumento não mostra o selo', () => {
  assert.doesNotMatch(buildExecutiveEmailHtml(fullData(), theme), /Aumento!/);
});


test('Executivo mostra a variação pequena sem sinal no percentual arredondado a zero', () => {
  const netWorth = { current: 9995000, delta: -5000, pct: 0, prevMonth: '2025-12' };
  const doc = buildExecutiveEmailDocument(fullData({ netWorth }), theme);
  for (const output of [doc.html, doc.text]) {
    assert.match(output, /−R\$.50,00 \(0% vs Dez\/25\)/i);
    assert.doesNotMatch(output, /−0%/);
  }
});

test('Executivo indica histórico ausente em HTML e texto para cada fechamento faltante', () => {
  for (const current of [null, 9000000]) {
    const netWorth = { current, delta: null, pct: null, prevMonth: '2025-12' };
    const doc = buildExecutiveEmailDocument(fullData({ netWorth }), theme);
    for (const output of [doc.html, doc.text]) {
      assert.match(output, /sem histórico para comparar/);
      assert.doesNotMatch(output, /0% vs Dez\/25/i);
      assert.equal(output.includes('90.000,00'), netWorth.current != null);
    }
  }
});

test('Executivo mostra a variação sem percentual e explica os saldos iniciais quando entram contas', () => {
  const netWorth = { current: 180500000, delta: -29500000, pct: null, prevMonth: '2026-06', entrants: true };
  const doc = buildExecutiveEmailDocument(fullData({ netWorth }), theme);
  for (const output of [doc.html, doc.text]) {
    assert.match(output, /−R\$.295\.000,00 \(vs Jun\/26\)/i);
    assert.match(output, /A variação desconta os saldos iniciais de novos ativos\. Dívidas novas partem de zero/);
    assert.doesNotMatch(output, /% vs Jun\/26/i);
  }
});

test('Executivo sem cotação do dólar avisa em vez de mostrar patrimônio parcial', () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const data = fullData({
    netWorth: { current: null, unquoted: true, delta: 150000, pct: null, prevMonth: '2026-05' },
  });
  const warnings = { 'pt-BR': /há conta em dólar sem cotação/i, en: /dollar account without an exchange rate/i };
  for (const [locale, warning] of Object.entries(warnings)) {
    const { html, text } = buildExecutiveEmailDocument(data, theme, {
      context: createLocaleContext(locale), publicUrl: 'https://a.example',
    });
    assert.match(html, warning);
    assert.match(text, warning);
    assert.doesNotMatch(text, /(Patrimônio|Net worth): R\$/);
  }
  assert.match(buildExecutiveEmailDocument(data, theme).text, /há conta em dólar sem cotação/i);
});
