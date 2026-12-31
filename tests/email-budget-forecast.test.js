'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  buildBudgetForecastHtml,
  buildBudgetForecastDocument,
} = require('../email/budget-forecast.js');

// MONTH_ABR real (actual/forecast.js): índice 1–12 → abreviação.
const MONTH_ABR = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun',
  'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** Fixture mínimo com os campos consumidos pelo builder. */
function makeData(overrides = {}) {
  return {
    nMonths: 2,
    histMonths: [202605, 202606],
    fcMonths: [202607, 202608],
    histLabel: 'Mai–Jun/26',
    fcLabel: 'Jul–Ago/26',
    MONTH_ABR,
    avgInc: 500000, medInc: 500000, avgIncBgt: 480000,
    totalAvgExp: 400000, totalMedExp: 400000, totalAvgBgtExp: 420000,
    expGrps: [{ grp: 'Moradia' }],
    expCats: [{ id: 'c1', cat: 'Aluguel', grp: 'Moradia' }],
    catData: { c1: { med: 200000, avgBgt: 210000, isDriven: false } },
    grpHistActual: { Moradia: { 202605: 200000, 202606: 200000 } },
    grpHistBgt:    { Moradia: { 202605: 210000, 202606: 210000 } },
    grpFcBgt:      { Moradia: { 202607: 210000, 202608: 210000 } },
    grpFcSched:    { Moradia: { 202607: 0, 202608: 0 } },
    incFcHybrid: { 202607: 500000, 202608: 500000 },
    incFcBgt:    { 202607: 480000, 202608: 480000 },
    incFcSched:  { 202607: 0, 202608: 0 },
    totExpFcHybrid: { 202607: 400000, 202608: 450000 },
    budgeted: {}, schedAmt: {}, investSavCats: [],
    catById: { c1: { cat: 'Aluguel', grp: 'Moradia' } },
    divergences: [
      {
        cat: 'Aluguel', grp: 'Moradia',
        fcTotal: 400000, bgtTotal: 420000, delta: -20000, isDriven: false,
      },
    ],
    divergLabel: 'Jul–Ago/26',
    divTotals: { fcExp: 800000, bgtExp: 840000, fcInc: 1000000, bgtInc: 960000 },
    fcCrossesYear: false,
    oneoffs: [],
    ...overrides,
  };
}

function denseData() {
  const groups = ['Moradia', 'Alimentação', 'Transporte', 'Lazer'];
  const histActual = {
    Moradia: { 202605: 220000, 202606: 220000 },
    Alimentação: { 202605: 110000, 202606: 110000 },
    Transporte: { 202605: 80000, 202606: 80000 },
    Lazer: { 202605: 50000, 202606: 50000 },
  };
  const histBudget = {
    Moradia: { 202605: 180000, 202606: 180000 },
    Alimentação: { 202605: 100000, 202606: 100000 },
    Transporte: { 202605: 90000, 202606: 90000 },
    Lazer: { 202605: 50000, 202606: 50000 },
  };
  const fcMonths = [202607, 202608, 202609, 202610, 202611];
  const values = Object.fromEntries(fcMonths.map((month, index) => [month, 500000 + index * 10000]));
  const expenses = Object.fromEntries(fcMonths.map((month, index) => [month, 400000 + index * 5000]));
  const emptyForecastByGroup = Object.fromEntries(
    groups.map(group => [group, Object.fromEntries(fcMonths.map(month => [month, 0]))]),
  );
  return makeData({
    fcMonths,
    fcLabel: 'Jul–Nov/26',
    expGrps: groups.map(grp => ({ grp })),
    grpHistActual: histActual,
    grpHistBgt: histBudget,
    grpFcBgt: emptyForecastByGroup,
    grpFcSched: emptyForecastByGroup,
    incFcHybrid: values,
    totExpFcHybrid: expenses,
    divergences: [
      { cat: 'Supermercado crítico', grp: 'Alimentação', fcTotal: 300000, bgtTotal: 180000, delta: 120000, isDriven: false },
      { cat: 'Restaurantes', grp: 'Lazer', fcTotal: 190000, bgtTotal: 120000, delta: 70000, isDriven: false },
      { cat: 'Energia', grp: 'Moradia', fcTotal: 90000, bgtTotal: 50000, delta: 40000, isDriven: true },
      { cat: 'Aplicativos', grp: 'Transporte', fcTotal: 70000, bgtTotal: 50000, delta: 20000, isDriven: false },
      { cat: 'Internet', grp: 'Moradia', fcTotal: 60000, bgtTotal: 50000, delta: 10000, isDriven: false },
      { cat: 'Divergência sexta', grp: 'Lazer', fcTotal: 55000, bgtTotal: 50000, delta: 5000, isDriven: false },
    ],
    oneoffs: Array.from({ length: 6 }, (_, index) => ({
      name: `Avulso ${index + 1}`,
      occ: [fcMonths[index % fcMonths.length]],
      amt: -(10000 + index * 1000),
      catId: 'c1',
    })),
  });
}

function envelopeData() {
  return makeData({
    budgetMode: 'envelope',
    fundingReferenceMonth: 202607,
    fundingDivergLabel: 'Jul',
    fundedExpenses: { 202607: 300000, 202608: null },
    fundingGap: { 202607: 100000, 202608: null },
    fundingReason: { 202607: null, 202608: 'future_funding_not_defined' },
    toBudget: { 202607: 50000, 202608: null },
    fundingDivergences: [
      { cat: 'Aluguel', grp: 'Moradia', forecastTotal: 400000, fundingTotal: 300000, gap: 100000, isDriven: false },
    ],
    fundingDivTotals: { forecast: 400000, funded: 300000, gap: 100000 },
    inactiveTrackingPlan: {
      preserved: true, firstMonth: '2027-01', lastMonth: '2027-08',
      months: 8, rows: 64, reason: 'tracking_plan_inactive_in_envelope',
    },
  });
}

test('buildBudgetForecastHtml preserva o retorno legado e destaca a margem projetada', () => {
  const result = buildBudgetForecastHtml(makeData());

  assert.deepEqual(Object.keys(result), ['html', 'subject']);
  assert.equal(result.subject, 'Orçamento e projeção — jul–ago/26');
  assert.ok(result.html.includes('Margem projetada'));
  // (500000 - 400000) + (500000 - 450000) = 150000 → R$ 1.500,00.
  assert.ok(
    result.html.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ').includes('+R$ 1.500,00'),
  );
});

test('Envelope troca orçamento por capacidade, preserva lacuna e reconcilia HTML/texto', () => {
  const data = envelopeData();
  const htmlResult = buildBudgetForecastHtml(data, { publicUrl: 'https://actual.example.com' });
  const document = buildBudgetForecastDocument(data, { publicUrl: 'https://actual.example.com' });
  const html = htmlResult.html.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');

  assert.equal(htmlResult.subject, 'Envelope e projeção — jul–ago/26');
  assert.match(html, /Margem projetada · Envelope/);
  assert.match(html, />Projetado<.*>Capacidade<.*>Gap</s);
  assert.match(html, /Só o mês em andamento usa a capacidade/);
  assert.match(html, /Maiores gaps de cobertura do mês/);
  assert.match(html, /A orçar/);
  assert.match(html, /Plano Tracking preservado, mas inativo/);
  assert.doesNotMatch(html, /Orçado|orçado/);
  assert.match(document.text, /Gaps de cobertura/);
  assert.match(document.text, /capacidade R\$ 3\.000,00/);
  assert.match(document.text, /gap \+R\$ 1\.000,00/);
  assert.match(document.text, /capacidade definida mês a mês; gap definida mês a mês/);
  assert.match(document.text, /A orçar: \+R\$ 500,00/);
  assert.match(document.text, /2027-01 a 2027-08/);
  assert.match(document.text, /Explorar projeção completa: https:\/\/actual\.example\.com\/forecast/);
  assert.doesNotMatch(document.text, /Orçamento e gasto habitual por grupo/);
});

test('Envelope não chama de indisponível uma cobertura numérica válida', () => {
  const { html: rawHtml } = buildBudgetForecastHtml(envelopeData());
  const html = rawHtml.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');
  const coverage = html.slice(html.indexOf('Cobertura do mês'), html.indexOf('A orçar'));

  assert.match(coverage, /75%/);
  assert.doesNotMatch(coverage, /indisponível|snapshot indisponível/i);
});

test('Envelope distingue os quatro estados de A orçar no HTML e no texto', () => {
  for (const { value, expected } of [
    { value: null, expected: 'snapshot indisponível' },
    { value: 0, expected: 'integralmente alocado' },
    { value: 50000, expected: 'ainda sem envelope' },
    { value: -25000, expected: 'sobrealocado' },
  ]) {
    const data = /** @type {any} */ (envelopeData());
    data.toBudget[202607] = value;
    const document = buildBudgetForecastDocument(data);
    const html = document.html.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');
    const kpi = html.slice(html.indexOf('A orçar'), html.indexOf('Transição para Envelope'));

    assert.match(kpi, new RegExp(expected), `HTML não descreveu A orçar=${value}`);
    assert.match(document.text, new RegExp(`A orçar: .*\\(${expected}\\)`),
      `texto não descreveu A orçar=${value}`);
  }
});

test('Envelope sobrealocado mostra A orçar negativo e não publica cobertura', () => {
  const data = /** @type {any} */ (envelopeData());
  data.fundedExpenses[202607] = null;
  data.fundingGap[202607] = null;
  data.fundingReason[202607] = 'envelope_overallocated';
  data.toBudget[202607] = -25000;
  data.fundingDivergences = [];
  data.fundingDivTotals = { forecast: 0, funded: 0, gap: 0 };

  const document = buildBudgetForecastDocument(data);
  const html = document.html.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');
  assert.match(html, /Cobertura do mês/);
  assert.match(html, /A orçar/);
  assert.match(html, /−R\$ 250,00/);
  assert.match(html, /sobrealocado/);
  assert.match(document.text, /A orçar: −R\$ 250,00 \(sobrealocado\)/);
  assert.match(document.text, /cobertura do mês não é confiável/i);
});

test('a soma das divergências abre a seção delas, não uma Prioridade', () => {
  const document = buildBudgetForecastDocument(denseData());
  const divergences = document.html.slice(document.html.indexOf('Maiores divergências'));
  assert.match(divergences, /categorias projetam gastar acima do orçado/);
  assert.ok(!document.html.includes('>Prioridades<'), 'margem positiva: sem Prioridades');
  assert.match(document.text, /\nDivergências\n\d+ categorias projetam gastar acima do orçado: \+R\$/);
  assert.doesNotMatch(document.text, /(^|\n)Prioridades\n/);
});

test('KPIs do email exibem a quantidade efetiva de meses do forecast', () => {
  const { html } = buildBudgetForecastHtml(makeData({
    nMonths: 8,
    histMonths: [202601, 202602, 202603, 202604, 202605, 202606, 202607, 202608],
    histLabel: 'Jan–Ago 2026',
  }));
  assert.match(html, /Receita média \(8m\)/);
  assert.match(html, /Despesa média \(8m\)/);
  assert.doesNotMatch(html, /média \(12m\)/);
});

// Prioridades sintetiza; não repete a primeira linha da seção vizinha. Antes
// trazia a maior divergência (1ª linha de "Divergências") e a recomendação de
// topo (1ª linha de "Recomendações"), dois ecos da seção dona.
test('prioridades não repetem a maior divergência nem a recomendação de topo', () => {
  const { html } = buildBudgetForecastHtml(makeData());
  const priosStart = html.indexOf('Prioridades');
  const priosEnd = html.indexOf('Orçamento e gasto habitual por grupo');
  const prios = html.slice(priosStart, priosEnd);
  assert.ok(!prios.includes('acima do orçado.</'), 'sem a linha individual da maior divergência');
  assert.ok(!prios.includes('Ajuste prioritário'), 'sem a recomendação, que tem seção própria');
});

test('prioridades resumem TODAS as divergências, que a seção mostra só em parte', () => {
  const { html } = buildBudgetForecastHtml(makeData({
    divergences: [
      { cat: 'A', grp: 'G', fcTotal: 300000, bgtTotal: 100000, delta: 200000, isDriven: false },
      { cat: 'B', grp: 'G', fcTotal: 200000, bgtTotal: 100000, delta: 100000, isDriven: false },
      { cat: 'C', grp: 'G', fcTotal: 150000, bgtTotal: 200000, delta: -50000, isDriven: false },
    ],
  }));
  // Só as de delta positivo contam: 2 categorias, R$ 3.000,00.
  assert.ok(html.includes('2 categorias projetam gastar acima do orçado'), html.slice(html.indexOf('Prioridades'), html.indexOf('Prioridades') + 400));
});

test('sem divergência positiva e com margem positiva, não há prioridade', () => {
  const { html } = buildBudgetForecastHtml(makeData({
    divergences: [
      { cat: 'Aluguel', grp: 'Moradia', fcTotal: 400000, bgtTotal: 420000, delta: -20000, isDriven: false },
    ],
  }));
  assert.ok(!html.includes('Nenhum risco material identificado'), 'placeholder saiu — seção vazia não existe');
});

test('resumo limita recomendações a três grupos e remove as tabelas extensas', () => {
  const { html } = buildBudgetForecastHtml(denseData());

  for (const group of ['Moradia', 'Alimentação', 'Transporte']) {
    assert.ok(html.includes(group), `${group} presente entre recomendações ou divergências`);
  }
  assert.equal((html.match(/data-group-gap=/g) || []).length, 3);
  for (const removed of [
    'Histórico por Grupo',
    'Saldo do mês por cenário',
    'Detalhe por categoria',
    '20 maiores',
  ]) {
    assert.ok(!html.includes(removed), `${removed} foi removido`);
  }
});

test('projeção usa somente os próximos três meses do cenário híbrido', () => {
  const { html } = buildBudgetForecastHtml(denseData());
  const projection = html.slice(html.indexOf('Próximos meses'), html.indexOf('Avulsos'));

  for (const month of ['Jul', 'Ago', 'Set']) assert.ok(projection.includes(month), `${month} presente`);
  for (const month of ['Out', 'Nov']) assert.ok(!projection.includes(month), `${month} ausente`);
  for (const column of ['Mês', 'Receita', 'Despesa', 'Resultado', 'Variação de caixa']) {
    assert.ok(projection.includes(`>${column}</th>`), `coluna ${column}`);
  }
  assert.ok(!projection.includes('Orçado'));
  assert.ok(!projection.includes('Agendado'));
});

test('tabelas analíticas limitam avulsos e divergências e têm redução mobile', () => {
  const { html } = buildBudgetForecastHtml(denseData());

  for (let index = 1; index <= 5; index++) assert.ok(html.includes(`Avulso ${index}`));
  assert.ok(!html.includes('Avulso 6'));
  assert.ok(html.includes('Internet'));
  assert.ok(!html.includes('Divergência sexta'));

  const mobileTables = [...html.matchAll(/<table[^>]*class="email-mobile-only"[\s\S]*?<\/table>/g)]
    .map(match => match[0]);
  assert.equal(mobileTables.length, 3);
  assert.deepEqual(
    mobileTables.map(table => [...table.matchAll(/<th[^>]*>([^<]+)<\/th>/g)].map(match => match[1])),
    [
      ['Mês', 'Resultado', 'Variação de caixa'],
      ['Agendamento', 'Valor'],
      ['Categoria', 'Δ'],
    ],
  );
});

// E-mail e web compartilham a decomposição: despesa operacional, resultado e
// variação de caixa (que inclui aporte e demais transferências). O e-mail não
// calcula a sua própria fórmula.
test('e-mail separa despesa operacional, resultado e variação de caixa', () => {
  const data = makeData({
    fcMonths: [202607],
    fcLabel: 'Jul/26',
    incFcHybrid: { 202607: 100000 },
    totExpFcHybrid: { 202607: 40000 },
    transferencias: { 202607: 20000 },
    investSavCats: [{ id: 'inv', cat: 'Investimentos', grp: 'Xfers' }],
    catData: {
      c1: { med: 200000, avgBgt: 210000, isDriven: false },
      inv: { fc: { 202607: 10000 } },
    },
  });
  const plain = html => html.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');
  const document = buildBudgetForecastDocument(data);
  const html = plain(document.html);
  const projection = html.slice(html.indexOf('Próximos meses'), html.indexOf('Avulsos'));

  assert.match(projection, />Despesa</);
  assert.match(projection, />Resultado</);
  assert.match(projection, />Variação de caixa</);
  assert.match(projection, /R\$ 400,00/, 'despesa é só a operacional');
  assert.match(projection, /\+R\$ 600,00/, 'resultado = 1.000 − 400');
  assert.match(projection, /\+R\$ 700,00/, 'caixa = 600 − aporte 100 + empréstimo 200');
  assert.doesNotMatch(projection, /R\$ 500,00/, 'aporte não entra na despesa');

  assert.match(document.text,
    /receita R\$ 1\.000,00; despesa R\$ 400,00; resultado \+R\$ 600,00; variação de caixa \+R\$ 700,00/);
  assert.match(plain(document.html), /Margem projetada/);
  assert.match(plain(document.html), /\+R\$ 600,00/, 'margem projetada é o resultado');
});

test('aportes não entram na margem; só a variação de caixa os desconta', () => {
  const data = makeData({
    fcMonths: [202607],
    fcLabel: 'Jul/26',
    incFcHybrid: { 202607: 500000 },
    totExpFcHybrid: { 202607: 400000 },
    investSavCats: [{ id: 'inv', cat: 'Investimentos', grp: 'Xfers' }],
    catData: {
      c1: { med: 200000, avgBgt: 210000, isDriven: false },
      inv: { fc: { 202607: 50000 } },
    },
  });
  const plain = buildBudgetForecastHtml(data).html
    .replace(/&nbsp;/g, ' ')
    .replace(/\u00a0/g, ' ');
  const projection = plain.slice(plain.indexOf('Próximos meses'), plain.indexOf('Avulsos'));

  assert.match(projection, /R\$ 4\.000,00/, 'despesa híbrida não inclui aporte');
  assert.match(projection, /\+R\$ 1\.000,00/, 'margem = resultado (5.000 − 4.000)');
  assert.match(projection, /\+R\$ 500,00/, 'caixa desconta o aporte de 500');
});

// Envelope: a coluna "Projetado" tem de cobrir o MESMO conjunto de categorias
// que capacidade e gap — operacional + aportes. Antes ela publicava só a
// operacional, e o gap parecia sair do nada.
test('Envelope: projetado, capacidade e gap usam o mesmo conjunto de categorias', () => {
  const data = makeData({
    budgetMode: 'envelope',
    fcMonths: [202607],
    fcLabel: 'Jul/26',
    fundingReferenceMonth: 202607,
    incFcHybrid: { 202607: 100000 },
    totExpFcHybrid: { 202607: 40000 },
    investSavCats: [{ id: 'inv', cat: 'Investimentos', grp: 'Xfers' }],
    catData: {
      c1: { med: 200000, avgBgt: 210000, isDriven: false },
      inv: { fc: { 202607: 10000 } },
    },
    fundedExpenses: { 202607: 30000 },
    // O gap do servidor pode vir de um snapshot antigo; o e-mail apresenta a
    // mesma conta da tela: projetado − capacidade.
    fundingGap: { 202607: 5000 },
    fundingReason: { 202607: null },
    fundingAvailable: { 202607: true },
    toBudget: { 202607: 0 },
  });
  const plain = html => html.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');
  const document = buildBudgetForecastDocument(data);
  const html = plain(document.html);
  const projection = html.slice(html.indexOf('Próximos meses'), html.indexOf('Avulsos'));

  assert.match(projection, />Projetado</);
  assert.match(projection, /R\$ 500,00/, 'projetado = operacional 400 + aporte 100');
  assert.match(projection, /R\$ 300,00/, 'capacidade');
  assert.match(projection, /\+R\$ 200,00/, 'gap = 500 − 300');
  assert.doesNotMatch(projection, /R\$ 400,00/, 'projetado não publica só a operacional');

  assert.match(document.text,
    /projetado R\$ 500,00; capacidade R\$ 300,00; gap \+R\$ 200,00/);
});

test('fcCrossesYear mantém o sufixo /aa nos meses exibidos', () => {
  const data = makeData({
    fcMonths: [202612, 202701],
    fcLabel: 'Dez/26–Jan/27',
    incFcHybrid: { 202612: 100000, 202701: 100000 },
    totExpFcHybrid: { 202612: 50000, 202701: 50000 },
    fcCrossesYear: true,
  });
  const { html } = buildBudgetForecastHtml(data);

  assert.ok(html.includes('Dez/26'));
  assert.ok(html.includes('Jan/27'));
});

test('CTA aponta para a projeção completa e desaparece sem URL pública', () => {
  const withUrl = buildBudgetForecastHtml(makeData(), {
    publicUrl: 'https://actual.example.com',
  }).html;
  const withoutUrl = buildBudgetForecastHtml(makeData()).html;

  assert.ok(withUrl.includes('Explorar projeção completa'));
  assert.ok(withUrl.includes('href="https://actual.example.com/forecast"'));
  assert.ok(!withoutUrl.includes('Explorar projeção completa'));
});

test('buildBudgetForecastDocument retorna os quatro campos com HTML e texto equivalentes', () => {
  const document = buildBudgetForecastDocument(denseData(), {
    publicUrl: 'https://actual.example.com',
  });

  assert.deepEqual(Object.keys(document), ['subject', 'preheader', 'html', 'text']);
  assert.equal(Object.isFrozen(document), true);
  assert.equal(document.subject, 'Orçamento e projeção — jul–nov/26');
  assert.equal(document.preheader, 'Margem esperada, riscos e comparação com o gasto habitual.');
  assert.ok(document.html.includes(document.preheader));
  assert.ok(document.html.includes('Explorar projeção completa'));
  for (const heading of [
    'Margem',
    'Orçamento de Jul/26 e gasto habitual por grupo',
    'Próximos meses',
    'Avulsos',
    'Divergências',
    'Links',
  ]) {
    assert.match(document.text, new RegExp(`(^|\\n)${heading}(\\n|$)`), `${heading} aparece no texto`);
  }
  assert.match(
    document.text,
    /Explorar projeção completa: https:\/\/actual\.example\.com\/forecast/,
  );
  assert.doesNotMatch(document.text, /Avulso 6/);
  assert.doesNotMatch(document.text, /Divergência sexta/);
});

test('buildBudgetForecastDocument preserva Próximos meses no texto sem projeções', () => {
  const document = buildBudgetForecastDocument(makeData({ fcMonths: [] }));

  assert.match(
    document.text,
    /^Próximos meses\nSem meses de projeção nesta janela\.$/m,
  );
});

function freshBudgetForecast() {
  delete require.cache[require.resolve('../email/budget-forecast.js')];
  return require('../email/budget-forecast.js');
}

test('sendBudgetForecastReport envia o EmailDocument sem remontar o payload', async () => {
  const transport = require('../email/transport.js');
  const originalSend = transport.send;
  /** @type {any} */
  let sentDocument;
  transport.send = async (_config, document) => {
    sentDocument = document;
  };
  try {
    const { sendBudgetForecastReport } = freshBudgetForecast();
    await sendBudgetForecastReport(
      { publicUrl: 'https://actual.example.com' },
      denseData(),
    );
  } finally {
    transport.send = originalSend;
    freshBudgetForecast();
  }

  assert.deepEqual(Object.keys(sentDocument), ['subject', 'preheader', 'html', 'text']);
  assert.equal(Object.isFrozen(sentDocument), true);
  assert.match(sentDocument.text, /Explorar projeção completa/);
});

// P8: "+ R$ 1.234,56" e "− R$ 1.234,56" com espaço destoavam de "−R$ 1.000,00"
// no resto dos e-mails. Sinal colado, U+2212 no negativo.
test('projeção: sinal colado ao valor, sem espaço', () => {
  const html = buildBudgetForecastDocument(makeData()).html;
  assert.doesNotMatch(html, /[+−](&nbsp;|\u00a0| )R\$/, 'nenhum sinal separado do valor');
  assert.match(html, /[+−]R\$/);
});



for (const deficit of [false, true]) {
  test(`gasto habitual por grupo cobre a agenda com ${deficit ? 'déficit' : 'superávit'} projetado`, () => {
    const data = makeData({
      expGrps: [{ grp: 'Moradia' }, { grp: 'Alimentação' }],
      grpHistActual: { Moradia: { 202605: 200000, 202606: 200000 }, Alimentação: { 202605: 99300, 202606: 99300 } },
      grpHistBgt: { Moradia: { 202605: 210000, 202606: 210000 }, Alimentação: { 202605: 120000, 202606: 120000 } },
      grpFcBgt: { Moradia: { 202607: 210000 }, Alimentação: { 202607: 120000 } },
      grpFcSched: { Moradia: { 202607: 255500, 202608: 255500 }, Alimentação: { 202607: 50000, 202608: 60000 } },
      incFcHybrid: deficit ? { 202607: 100000, 202608: 100000 } : { 202607: 500000, 202608: 500000 },
    });
    const { html, text } = buildBudgetForecastDocument(data);
    assert.match(html, /Moradia<\/td>[\s\S]*?2\.555,00[\s\S]*?Orçado R\$.455,00 abaixo da referência/);
    assert.match(text, /Moradia · referência R\$ 2\.555,00\. Orçado R\$ 455,00 abaixo da referência/);
    assert.match(text, /Alimentação · referência R\$ 1\.000,00\. Orçado R\$ 200,00 acima da referência/);
    assert.doesNotMatch(html + text, /\b(?:elevar|reduzir)\b/i);
    assert.equal(text.includes('fecha com déficit'), deficit);
  });
}

test('gasto habitual por grupo usa o valor típico agendado mesmo com um pagamento único', () => {
  const data = makeData({
    fcMonths: [202607, 202608, 202609],
    grpHistActual: { Moradia: { 202605: 60000, 202606: 60000 } },
    grpHistBgt: { Moradia: { 202605: 80000, 202606: 80000 } },
    grpFcBgt: { Moradia: { 202607: 80000 } },
    grpFcSched: { Moradia: { 202607: 4500000, 202608: 80000, 202609: 80000 } },
  });
  const { html, text } = buildBudgetForecastDocument(data);
  assert.match(html, /Moradia<\/td>[\s\S]*?800,00[\s\S]*?Orçado em linha com a referência/);
  assert.match(text, /Moradia · referência R\$ 800,00\. Orçado em linha com a referência/);
  assert.match(text, /O valor típico fica no meio quando os valores são colocados em ordem/);
  assert.doesNotMatch(html + text, /45\.000,00/);
});

test('gasto por grupo compara com o orçamento do mês corrente, não com a média', () => {
  const histMonths = Array.from({ length: 12 }, (_, i) => 202507 + i + (i >= 6 ? 88 : 0));
  const byMonth = value => Object.fromEntries(histMonths.map(month => [month, value(month)]));
  const data = makeData({
    nMonths: 12, histMonths,
    grpHistActual: { Moradia: byMonth(() => 100000) },
    grpHistBgt: { Moradia: byMonth(month => month >= 202604 ? 100000 : 0) },
    grpFcBgt: { Moradia: { 202607: 100000, 202608: 500000 } },
  });
  const { html, text } = buildBudgetForecastDocument(data);
  assert.match(text, /Moradia · referência R\$ 1\.000,00\. Orçado em linha com a referência/);
  assert.doesNotMatch(html + text, /750,00/);
  assert.match(html, /Orçamento de Jul\/26 e gasto habitual por grupo/);
  assert.match(text, /O orçado é o de Jul\/26/);
});
