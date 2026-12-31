'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  buildBig4ReportHtml,
  buildBig4ReportDocument,
} = require('../email/big4.js');
const { getTheme } = require('../email/theme.js');
const { createLocaleContext } = require('../lib/i18n.js');

// Formato plano — espelha o retorno real de actual/big4.js `_computeMonthResult`
// (fixed/investment/savings/guiltFree são irmãos de month/year/income, não
// aninhados sob uma chave `big4`).
const monthBase = n => ({
  month: n,
  year: 2026,
  partial: n === 6,
  income: 600000,
  receivedIncome: 600000,
  fixed: { ok: true, pct: 45, amount: -450000, target: 55 },
  investment: { ok: true, pct: 15, amount: -150000, target: 10 },
  savings: { ok: true, pct: 20, amount: -200000, target: 10 },
  guiltFree: { ok: true, pct: 20, amount: -200000, target: 25 },
  overrunCount: 0,
  prevMonth: `2026-0${n - 1}`,
});

test('buildBig4ReportHtml: produces Big 4 history HTML', () => {
  const theme = getTheme();
  const charts = {};
  const data = {
    history: [
      { ...monthBase(5), monthLabel: 'Maio' },
    ],
    hasGuiltFree: true,
    adherenceScore: 85,
    okCount: 4,
    maxOk: 5,
    avgIncome: 500000,
    reserveHealth: {
      currentBalance: 600000, currentMonths: 6, targetMonths: 6,
      targetAmount: 600000, gapAmount: 0, gapMonths: 0, pct: 100, complete: true,
    },
  };
  const html = buildBig4ReportHtml(data, charts, theme);
  assert.ok(html.includes('DOCTYPE html'));
  assert.ok(html.includes('Maio'));
});

test('buildBig4ReportHtml: handles empty months', () => {
  const theme = getTheme();
  const charts = {};
  const data = {
    history: [],
    hasGuiltFree: false,
    adherenceScore: 0,
    okCount: 0,
    maxOk: 0,
    avgIncome: 0,
    reserveHealth: null,
  };
  const html = buildBig4ReportHtml(data, charts, theme);
  assert.ok(html.includes('DOCTYPE html'));
});

// ─── Barras de progresso HTML/CSS (substituíram Chart.js — ver PLAN.md) ─────────
// Cada barra renderiza uma linha própria via renderProgressBars (email/theme.js);
// `margin-bottom:12px` é a marca única dessa linha, então contá-la prova que TODAS
// as barras aparecem — o bug antigo só mostrava a primeira (`pbImages['pb-0']`).

const _barCount = html => (html.match(/margin-bottom:12px/g) || []).length;

// "Progresso vs metas" saiu: as 4 barras de pilar repetiam o grid de comparação
// e a barra de reserva repetia a seção "Reserva de emergência", que é mais rica.
// `_barCount` conta o markup de renderProgressBars — a seção de reserva desenha
// a própria barra, então o esperado passa a ser zero.
test('buildBig4ReportHtml: nenhuma barra de renderProgressBars sobra', () => {
  const theme = getTheme();
  const data = {
    history: [monthBase(6)],
    hasGuiltFree: true,
    adherenceScore: 85, okCount: 4, maxOk: 5, avgIncome: 500000,
    reserveHealth: {
      currentBalance: 600000, currentMonths: 6, targetMonths: 6,
      targetAmount: 600000, gapAmount: 0, gapMonths: 0, pct: 100, complete: true,
    },
  };
  const html = buildBig4ReportHtml(data, {}, theme);
  assert.equal(_barCount(html), 0);
  assert.ok(!html.includes('Progresso vs metas'), 'o bloco duplicado não pode voltar');
  assert.ok(html.includes('Reserva de emergência'), 'a seção própria de reserva permanece');
});

test('buildBig4ReportHtml: sem reserva não sobra barra nenhuma', () => {
  const theme = getTheme();
  const data = {
    history: [monthBase(6)],
    hasGuiltFree: false,
    adherenceScore: 85, okCount: 3, maxOk: 4, avgIncome: 500000,
    reserveHealth: null,
  };
  const html = buildBig4ReportHtml(data, {}, theme);
  assert.equal(_barCount(html), 0);
});

// ─── F4: hero "Pilares OK" + remoção dos ícones de PILLAR_DEF ───────────────────

test('buildBig4ReportHtml: hero "Pilares OK" presente com tom correto', () => {
  const theme = getTheme();
  const data = {
    history: [{ ...monthBase(5), monthLabel: 'Maio' }],
    hasGuiltFree: true,
    adherenceScore: 85, okCount: 4, maxOk: 5, avgIncome: 500000,
    reserveHealth: {
      currentBalance: 600000, currentMonths: 6, targetMonths: 6,
      targetAmount: 600000, gapAmount: 0, gapMonths: 0, pct: 100, complete: true,
    },
  };
  const html = buildBig4ReportHtml(data, {}, theme);
  // Todos os 4 pilares (fixed/investment/savings/guiltFree) ok=true → 4/4.
  assert.ok(html.includes('Pilares em dia'), 'eyebrow do hero presente');
  assert.ok(html.includes('4/4'), 'valor do hero (currOk/totalPillars)');
  // A contagem impressa é a codificação — o hero não veste cor por juízo
  // aritmético (ver renderHero).
  assert.ok(!html.includes('Todos os pilares em dia'), '"4/4" já diz isso; a frase repetia o valor do topo');
  assert.ok(html.includes('Sem sequência ativa · 85% de aderência no período'), 'contextHtml com a linha de aderência (sem streak → fallback)');
});

test('buildBig4ReportHtml: hero usa tom neg quando nem todos os pilares estão ok', () => {
  const theme = getTheme();
  const month = { ...monthBase(6), fixed: { ...monthBase(6).fixed, ok: false } };
  const data = {
    history: [month],
    hasGuiltFree: true,
    adherenceScore: 60, okCount: 3, maxOk: 4, avgIncome: 500000,
    reserveHealth: null,
  };
  const html = buildBig4ReportHtml(data, {}, theme);
  assert.ok(html.includes('3/4'), 'currOk/totalPillars reflete o pilar fora da meta');
  // Sem chrome no hero: quem carrega o desvio é o próprio "3/4" e o texto de
  // contexto logo abaixo.
  assert.ok(!/<div style="border-left/.test(html.slice(0, html.indexOf('3/4'))), 'hero sem trilho');
});

test('buildBig4ReportHtml: PILLAR_DEF sem ícones — card/barra/tabela usam só o label', () => {
  const theme = getTheme();
  const data = {
    history: [
      { ...monthBase(5), monthLabel: 'Maio' },
      { ...monthBase(6), monthLabel: 'Junho' },
    ],
    hasGuiltFree: true,
    adherenceScore: 85, okCount: 4, maxOk: 5, avgIncome: 500000,
    reserveHealth: {
      currentBalance: 600000, currentMonths: 6, targetMonths: 6,
      targetAmount: 600000, gapAmount: 0, gapMonths: 0, pct: 100, complete: true,
    },
  };
  const html = buildBig4ReportHtml(data, {}, theme);
  // Ícones removidos do PILLAR_DEF (_buildBig4CompCard, _extractBig4CompBars, _buildBig4YtdTable).
  for (const icon of ['🏠', '📈', '🛡️', '🎯']) {
    assert.ok(!html.includes(icon), `ícone ${icon} não deve aparecer em nenhum label de pilar`);
  }
  // Labels textuais continuam presentes (card, barra e cabeçalho da tabela YTD).
  for (const label of ['Fixos', 'Investimentos', 'Reserva', 'Gasto livre']) {
    assert.ok(html.includes(label), `label "${label}" presente`);
  }
});

function reportData(overrides = {}) {
  return {
    history: [
      { ...monthBase(1), partial: false },
      { ...monthBase(2), partial: false },
      { ...monthBase(3), partial: false },
      { ...monthBase(4), partial: false },
      { ...monthBase(5), partial: false },
      {
        ...monthBase(6),
        fixed: { ok: false, pct: 65, amount: -390000, target: 55 },
      },
    ],
    hasGuiltFree: true,
    adherenceScore: 75,
    streak: 3,
    okCount: 15,
    maxOk: 20,
    avgIncome: 550000,
    avgFixed: { pct: 48, target: 55, okRate: 80 },
    avgInvestment: { pct: 14, target: 10, okRate: 90 },
    avgSavings: { pct: 18, target: 10, okRate: 85 },
    avgGuiltFree: { pct: 20, target: 25, okRate: 95 },
    reserveHealth: {
      name: 'Economias',
      currentBalance: 420000,
      currentMonths: 4.2,
      targetMonths: 6,
      targetAmount: 600000,
      avgSpending: 100000,
      gapAmount: 180000,
      gapMonths: 1.8,
      pct: 70,
      complete: false,
    },
    ...overrides,
  };
}

test('buildBig4ReportHtml: abre com pilares em dia, pontuação e maior desvio antes dos KPIs', () => {
  const html = buildBig4ReportHtml(reportData(), null, getTheme());
  const heroStart = html.indexOf('Pilares em dia');
  const score = html.indexOf('3 meses seguidos com o Plano Consciente em dia', heroStart);
  const miss = html.indexOf('Maior desvio: Fixos, 10 p.p. acima do teto.', heroStart);
  const kpiStart = html.indexOf('class="email-kpi-cell"');

  assert.ok(heroStart >= 0, 'hero explicita quantos pilares estão na meta');
  assert.ok(score > heroStart, 'hero inclui a sequência');
  assert.ok(miss > score, 'hero inclui o principal desvio');
  assert.ok(kpiStart > miss, 'hero precede os KPIs');
  // Dois KPIs, não quatro: "Pilares OK" repetia o `X/N` do hero e "Pontuação Nm"
  // repetia a pontuação do hero e o `okCount/maxOk` do texto sob o gráfico.
  // Sobram as duas receitas, que não aparecem em nenhum outro lugar.
  assert.equal((html.match(/class="email-kpi-cell"/g) || []).length, 2, 'só os dois KPIs de receita');
});

test('Big 4: período sem receita não inventa desvio percentual no HTML ou texto', () => {
  const noIncome = {
    ...monthBase(6),
    income: 0,
    receivedIncome: 0,
    fixed: { ...monthBase(6).fixed, ok: false, pct: 0 },
    investment: { ...monthBase(6).investment, ok: false, pct: 0 },
    savings: { ...monthBase(6).savings, ok: false, pct: 0 },
    guiltFree: { ...monthBase(6).guiltFree, ok: false, pct: 0 },
  };
  const data = reportData({ history: [{ ...monthBase(5), partial: false }, noIncome] });
  const document = buildBig4ReportDocument(data, null, getTheme());

  for (const output of [document.html, document.text]) {
    assert.ok(output.includes('Sem receita no período para avaliar os pilares.'));
    assert.ok(!output.includes('p.p. acima da meta'));
    assert.ok(!output.includes('p.p. abaixo do alvo'));
  }
});

test('Big 4: período atual sem receita fica não avaliável em HTML e texto', () => {
  const noIncome = {
    ...monthBase(6),
    income: 0,
    receivedIncome: 0,
    fixed: { ...monthBase(6).fixed, ok: false, pct: 0 },
    investment: { ...monthBase(6).investment, ok: false, pct: 0 },
    savings: { ...monthBase(6).savings, ok: false, pct: 0 },
    guiltFree: { ...monthBase(6).guiltFree, ok: false, pct: 0 },
  };
  const data = reportData({ history: [{ ...monthBase(5), partial: false }, noIncome] });
  const document = buildBig4ReportDocument(data, null, getTheme());

  const hero = document.html.slice(
    document.html.indexOf('Pilares em dia'),
    document.html.indexOf('class="email-kpi-cell"'),
  );
  assert.ok(hero.includes('>—</p>'), 'hero troca a contagem por indisponível');
  assert.ok(!hero.includes('>0/4</p>'), 'hero não classifica quatro reprovações sem receita');

  // O KPI "Pilares OK" saiu (repetia o X/N do hero) e o bloco "Progresso vs
  // metas" também (repetia o grid de comparação). Quem sinaliza a
  // indisponibilidade agora é o hero, que já dizia a mesma coisa.
  assert.ok(hero.includes('Sem receita no período'), 'hero explica a indisponibilidade');
  assert.ok(!document.html.includes('Jun/26 vs Mai/26'), 'HTML não compara período não avaliável');
  assert.ok(document.html.includes('Sem dois períodos comparáveis.'));
  assert.ok(!document.html.includes('Progresso vs metas'), 'bloco duplicado não pode voltar');
  assert.ok(!document.html.includes('margin-bottom:12px'), 'nenhuma barra de pilar sem receita');

  const history = document.html.slice(
    document.html.indexOf('Últimos 4 períodos'),
    document.html.indexOf('Reserva de emergência'),
  );
  assert.ok(history.includes('Jun/26'));
  assert.ok((history.match(/>—</g) || []).length >= 4, 'histórico mantém os quatro pilares em —');

  assert.ok(document.text.includes('Pilares em dia: —.'));
  assert.ok(document.text.includes('Sem dois períodos comparáveis.'));
  assert.ok(document.text.includes('Sem receita no período para avaliar os tetos e alvos dos pilares.'));
  assert.ok(!document.text.includes('Fixos: 0% em Jun/26'));
  assert.ok(!document.text.includes('Fixos: 0% (meta'));
});

test('Big 4: comparação exige que o período anterior também tenha receita', () => {
  const previousNoIncome = {
    ...monthBase(5),
    partial: false,
    income: 0,
    receivedIncome: 0,
  };
  const data = reportData({ history: [previousNoIncome, monthBase(6)] });
  const document = buildBig4ReportDocument(data, null, getTheme());

  for (const output of [document.html, document.text]) {
    assert.ok(output.includes('Sem dois períodos comparáveis.'));
    assert.ok(!output.includes('Jun/26 vs Mai/26'));
  }
});

test('Big 4: gate absoluto fora da meta não vira desvio fictício de 0pp', () => {
  const absoluteGoalMiss = {
    ...monthBase(6),
    investment: { ...monthBase(6).investment, ok: false, pct: 15, target: 10 },
  };
  const data = reportData({ history: [{ ...monthBase(5), partial: false }, absoluteGoalMiss] });
  const document = buildBig4ReportDocument(data, null, getTheme());

  for (const output of [document.html, document.text]) {
    assert.ok(output.includes('Investimentos fora do alvo configurado.'));
    assert.ok(!output.includes('Investimentos, 0 p.p.'));
    assert.ok(!output.includes('Investimentos, −5 p.p.'));
  }
});

test('Big 4: investimento reprovado usa gate configurado e target apenas como referência percentual', () => {
  for (const pct of [5, 15]) {
    // Mês fechado: é o que o e-mail de fixture sintético manda (12 meses fechados), e mês em
    // andamento não recebe veredito na comparação.
    const investmentMiss = {
      ...monthBase(6),
      partial: false,
      investment: { ...monthBase(6).investment, ok: false, pct, target: 10 },
    };
    const data = reportData({ history: [{ ...monthBase(5), partial: false }, investmentMiss] });
    const document = buildBig4ReportDocument(data, null, getTheme());

    assert.ok(
      document.html.includes('Investimentos fora do alvo configurado.'),
      `HTML trata ${pct}% como falha do gate configurado`,
    );
    assert.ok(
      document.text.includes('Investimentos fora do alvo configurado.'),
      `texto trata ${pct}% como falha do gate configurado`,
    );
    // A frase exata era da barra de "Progresso vs metas", removida por
    // duplicar o grid de comparação. Referência e status seguem no HTML — o
    // card traz a referência percentual e o pill de status.
    assert.ok(
      document.html.includes('Alvo configurado: ≥10%'),
      `card HTML traz o alvo configurado para ${pct}%`,
    );
    assert.ok(/fora/i.test(document.html), `card HTML marca o status de falha para ${pct}%`);
    assert.ok(
      (document.html.match(/Alvo configurado: ≥10%/g) || []).length === 1,
      'o rótulo conservador aparece UMA vez — a segunda era a barra removida',
    );
    const investmentCardStart = document.html.indexOf('>Investimentos</p>');
    const investmentCard = document.html.slice(
      investmentCardStart,
      document.html.indexOf('</div>', investmentCardStart),
    );
    assert.match(investmentCard, /Jun\/26[\s\S]*> Fora do alvo configurado</,
      `card deriva o status atual de item.ok para ${pct}%`);
    assert.match(investmentCard, /Mai\/26[\s\S]*> Em dia</,
      'card deriva o status anterior de item.ok');
    assert.ok(
      document.text.includes(
        `Investimentos: ${pct}% (alvo configurado ≥10%) — fora do alvo configurado.`,
      ),
      `texto separa referência e status para ${pct}%`,
    );
    assert.ok(
      !document.text.includes(`Investimentos: ${pct}% (meta`),
      'texto não chama a referência auxiliar de investimento de meta',
    );
    assert.ok(!document.html.includes('Maior desvio: Investimentos'));
    assert.ok(!document.text.includes('Maior desvio: Investimentos'));
  }
});

test('buildBig4ReportDocument: HTML explicita comparação e reserva indisponíveis sem grids vazios', () => {
  const document = buildBig4ReportDocument(
    reportData({ history: [], reserveHealth: null, avgIncome: 0 }),
    null,
    getTheme(),
  );

  for (const output of [document.html, document.text]) {
    assert.ok(output.includes('Sem dois períodos comparáveis.'));
    assert.ok(output.includes('Sem dados de reserva para este período.'));
  }
  assert.ok(document.html.includes('>Comparação</h2>'), 'HTML mantém a seção Comparação');
  assert.ok(document.html.includes('>Reserva</h2>'), 'HTML mantém a seção Reserva');
  assert.ok(!document.html.includes('— vs —'));
});

test('buildBig4ReportHtml: mantém comparação, fallback anual, reserva e limita o histórico a quatro períodos', () => {
  const html = buildBig4ReportHtml(reportData(), null, getTheme());

  for (const label of ['Jun/26', 'Mai/26', 'Reserva de emergência']) {
    assert.ok(html.includes(label), `${label} permanece visível`);
  }
  assert.ok(html.includes('Evolução anual'), 'fallback anual tem seção identificável');
  assert.ok(html.includes('Aderência no período: 75%'), 'fallback anual traz uma conclusão útil');

  const history = html.slice(html.indexOf('Últimos 4 períodos'), html.indexOf('Reserva de emergência'));
  for (const period of ['Mar/26', 'Abr/26', 'Mai/26', 'Jun/26']) {
    assert.ok(history.includes(period), `${period} aparece no histórico recente`);
  }
  for (const period of ['Jan/26', 'Fev/26']) {
    assert.ok(!history.includes(period), `${period} não aparece na tabela limitada`);
  }
});

test('buildBig4ReportHtml: histórico identifica referências percentuais e status sem depender de cor', () => {
  const html = buildBig4ReportHtml(closedHistoryData(), null, getTheme());
  // Só a matriz desktop: é nela que cada célula é um pilar contra a referência.
  // A lista do telefone conta pilares com veredito ("3 de 4 em dia"), o mesmo
  // juízo que o hero "Pilares em dia" já faz.
  const history = html.slice(
    html.indexOf('Últimos 4 períodos'),
    html.indexOf('class="email-mobile-only"'),
  );

  assert.match(
    history,
    /Investimentos<br><span[^>]*>alvo configurado ≥10%<\/span>/,
    'cabeçalho explicita que o target de investimentos é só referência',
  );
  assert.match(history, /15%\s*<span[^>]*>✓<\/span>/, 'célula aprovada inclui glifo derivado de item.ok');
  assert.match(history, /65%\s*<span[^>]*>✕<\/span>/, 'célula reprovada inclui glifo derivado de item.ok');
  assert.doesNotMatch(history, /meta/i, 'tabela não interpreta referências como metas');
});

test('buildBig4ReportHtml: fallback anual conta períodos completos pela história, mesmo com pilares opcionais', () => {
  const data = reportData({
    history: [
      { ...monthBase(1), partial: false, guiltFree: null },
      { ...monthBase(2), partial: false },
      { ...monthBase(3), partial: false },
      { ...monthBase(4), partial: false },
      { ...monthBase(5), partial: false },
      monthBase(6),
    ],
    maxOk: 19,
  });
  const html = buildBig4ReportHtml(data, null, getTheme());

  assert.ok(html.includes('5 períodos completos analisados.'));
  assert.ok(!html.includes('4.75 períodos completos'), 'não deriva meses dividindo oportunidades por pilares');
});

test('buildBig4ReportDocument: imagem complementa síntese anual completa no HTML e no texto', () => {
  const document = buildBig4ReportDocument(
    reportData(),
    { bar: Buffer.from('grafico') },
    getTheme(),
  );
  const requiredConclusions = [
    'Aderência no período: 75% (15/20 meses-pilar em dia).',
    'ano 2026 · 5 períodos completos analisados.',
    'Fixos: média 48% · teto ≤55% · 80% dos períodos em dia.',
    'Investimentos: média 14% · alvo configurado ≥10% · 90% dos períodos em dia no alvo configurado.',
    'Reserva: média 18% · alvo ≥10% · 85% dos períodos em dia.',
    'Gasto livre: média 20% · teto ≤25% · 95% dos períodos em dia.',
  ];

  assert.ok(document.html.includes('data:image/png;base64,'), 'imagem anual continua presente');
  // O HTML fica com a linha-resumo e o período: a linha de cada pilar repetiria
  // o cabeçalho do cartão dele. O texto, que não tem cartões, mantém todas.
  for (const conclusion of requiredConclusions) {
    assert.ok(document.text.includes(conclusion), `texto contém: ${conclusion}`);
  }
  for (const conclusion of requiredConclusions.slice(0, 2)) {
    assert.ok(document.html.includes(conclusion), `HTML contém: ${conclusion}`);
  }
  for (const conclusion of requiredConclusions.slice(2)) {
    assert.ok(!document.html.includes(conclusion), `HTML não repete: ${conclusion}`);
  }
  assert.ok(
    document.html.indexOf('data:image/png;base64,') < document.html.indexOf(requiredConclusions[0]),
    'síntese acompanha a imagem no mesmo fluxo visual',
  );
});

test('buildBig4ReportHtml: score, fallback e footer ignoram mês completo sem receita', () => {
  const history = reportData().history.map((month, index) => index === 4
    ? { ...month, income: 0, receivedIncome: 0 }
    : month);
  const html = buildBig4ReportHtml(reportData({ history }), null, getTheme());

  // O KPI "Pontuação Nm" saiu (repetia a pontuação do hero e o okCount/maxOk do
  // texto sob o gráfico). A contagem válida segue nos dois lugares que sobraram.
  assert.ok(html.includes('4 períodos completos analisados.'), 'fallback usa a contagem válida');
  assert.ok(html.includes('4 meses completos'), 'footer usa a mesma contagem válida');
  assert.ok(!html.includes('5 períodos completos analisados.'));
  assert.ok(!html.includes('5 meses completos'));
});

test('buildBig4ReportDocument: retorna assunto sóbrio, preheader, texto equivalente e CTA do Plano Consciente', () => {
  const document = buildBig4ReportDocument(
    reportData(),
    null,
    getTheme(),
    { publicUrl: 'https://actual.example.com' },
  );

  assert.deepEqual(Object.keys(document), ['subject', 'preheader', 'html', 'text']);
  assert.equal(document.subject, 'Plano Consciente — junho/2026');
  assert.doesNotMatch(document.subject, /Big 4/, 'o assunto não volta ao nome antigo');
  assert.doesNotMatch(document.subject, /R\$|\d+%|pontuação/i, 'assunto não expõe valor ou score');
  assert.equal(document.preheader, 'Pilares, pontuação e evolução da reserva.');
  assert.ok(document.html.includes(document.preheader), 'HTML inclui o mesmo preheader');
  assert.ok(document.html.includes('Abrir Plano Consciente'));
  assert.ok(document.html.includes('href="https://actual.example.com/plano"'));
  assert.match(document.html, /—\s+(Morgan Housel|Ramit Sethi)</, 'Big 4 traz a citação com atribuição no rodapé');

  for (const heading of ['Resultado', 'Comparação', 'Tetos e alvos', 'Reserva', 'Links']) {
    assert.match(document.text, new RegExp(`(^|\\n)${heading}(\\n|$)`), `${heading} aparece no texto`);
  }
  assert.match(document.text, /Pilares em dia: 3\/4\./);
  assert.match(document.text, /Maior desvio: Fixos, 10 p\.p\. acima do teto\./);
  assert.match(document.text, /Abrir Plano Consciente: https:\/\/actual\.example\.com\/plano/);
});

test('buildBig4ReportDocument: sem gráfico preserva fallback anual e sem publicUrl explicita ausência de link', () => {
  const document = buildBig4ReportDocument(reportData(), null, getTheme());

  assert.ok(document.html.includes('Evolução anual'));
  assert.match(document.text, /Aderência no período: 75%/);
  assert.match(document.text, /^Links\nNenhum link configurado\.$/m);
  assert.ok(!document.html.includes('Abrir Plano Consciente'));
});

function freshBig4() {
  delete require.cache[require.resolve('../email/big4.js')];
  return require('../email/big4.js');
}

test('sendBig4Report: preserva fallback de gráfico e envia documento com publicUrl', async () => {
  const charts = require('../email/charts.js');
  const transport = require('../email/transport.js');
  const original = {
    generateBig4ChartImages: charts.generateBig4ChartImages,
    send: transport.send,
  };
  const events = [];
  /** @type {any} */
  let sentDocument;
  charts.generateBig4ChartImages = async () => {
    events.push('charts');
    throw new Error('renderer indisponível');
  };
  transport.send = async (_config, document) => {
    events.push('send');
    sentDocument = document;
  };
  try {
    const { sendBig4Report } = freshBig4();
    await sendBig4Report(
      { publicUrl: 'https://actual.example.com' },
      reportData(),
    );
  } finally {
    charts.generateBig4ChartImages = original.generateBig4ChartImages;
    transport.send = original.send;
    freshBig4();
  }

  assert.deepEqual(events, ['charts', 'send']);
  assert.deepEqual(Object.keys(sentDocument), ['subject', 'preheader', 'html', 'text']);
  assert.equal(sentDocument.subject, 'Plano Consciente — junho/2026');
  assert.ok(sentDocument.html.includes('Evolução anual'));
  assert.match(sentDocument.text, /Abrir Plano Consciente: https:\/\/actual\.example\.com\/plano/);
});

// ─── Grade "Últimos 4 períodos": matriz, não chips ───────────────────────────
// A grade foi o único lugar que manteve preenchimento colorido depois do
// redesign "sem caixas". O preenchimento é a marca do dado (varredura por
// coluna: qual pilar falha há meses), mas isso só se sustenta se ela ler como
// matriz — chip com raio e calha seria a caixa de nível 3 de volta com outro
// nome.

// Isola a tabela desktop da grade, que é onde vivem as células da matriz.
function _gradeTable(html) {
  const at = html.indexOf('<table width="100%" class="email-desktop-only"');
  if (at === -1) return '';
  const start = at;
  return html.slice(start, html.indexOf('</table>', start));
}

// Histórico só de meses FECHADOS (forma do e-mail de fixture sintético), com um pilar fora.
const closedHistoryData = () => reportData({
  history: [
    ...[1, 2, 3, 4, 5].map(n => ({ ...monthBase(n), partial: false })),
    { ...monthBase(6), partial: false, fixed: { ok: false, pct: 65, amount: -390000, target: 55 } },
  ],
});

test('Big 4 grade: matriz contígua, valor em --text e status no glifo colorido', () => {
  const t = getTheme();
  const grade = _gradeTable(buildBig4ReportHtml(closedHistoryData(), null, t));

  assert.ok(!grade.includes(`background:${t.success.bg}`) && !grade.includes(`background:${t.danger.bg}`),
    'célula sem preenchimento (1,07–1,18:1 contra a folha não fazia varredura)');
  assert.match(grade, new RegExp(`color:${t.text.primary}">\\d+%\\s*<span[^>]*color:${t.success.text}">✓</span>`), 'na meta: ✓ verde');
  assert.match(grade, new RegExp(`color:${t.text.primary}">\\d+%\\s*<span[^>]*color:${t.danger.text}">✕</span>`), 'fora: ✕ vermelho');
  // O que separa matriz de chip:
  assert.ok(!grade.includes('border-radius'), 'nenhuma célula arredondada');
  assert.ok(!/border-spacing|cellspacing="[1-9]/.test(grade), 'sem calha entre células');
  assert.ok(grade.includes('border-collapse:collapse'), 'campo contíguo');
  assert.ok(grade.includes(`border:2px solid ${t.card}`), 'gap de 2px na cor da folha, como as barras empilhadas do web');
});

test('Big 4 grade: linha "Meses ✓" é agregado neutro, separada por espaço', () => {
  const t = getTheme();
  const grade = _gradeTable(buildBig4ReportHtml(reportData(), null, t));

  assert.ok(grade.includes('>Meses ✓<') && !grade.includes('% OK'), 'rótulo "Meses ✓", sem "% OK"');
  const okRow = grade.slice(grade.indexOf('>Meses ✓<'));
  assert.ok(!okRow.includes('background:'), 'agregado não veste preenchimento');
  // Sem régua: o Fastmail no iPhone recolore fio de 1px para claro.
  assert.ok(!okRow.includes('border-top:1px solid'), 'sem régua');
  assert.ok(okRow.includes('padding:14px'), 'o espaço acima separa o agregado da matriz');
  assert.ok(!okRow.includes(`color:${t.success.text}`) && !okRow.includes(`color:${t.danger.text}`), 'taxa em --text, sem segunda gramática de cor');
});

test('Big 4 evolução: nota do "*" só aparece com mês em andamento', () => {
  const closed = reportData({ history: [{ ...monthBase(5), partial: false }, { ...monthBase(6), partial: false }] });
  const open = reportData();
  const chart = Buffer.from('png');
  assert.ok(!buildBig4ReportHtml(closed, { bar: chart }, getTheme()).includes('mês em andamento (dados parciais)'));
  assert.ok(buildBig4ReportHtml(open, { bar: chart }, getTheme()).includes('mês em andamento (dados parciais)'));
});

test('Big 4 grade: variante mobile usa a pílula canônica', () => {
  const t = getTheme();
  const r = require('../email/theme.js').createRenderers(t);
  const html = buildBig4ReportHtml(reportData(), null, t);
  const mobileAt = html.indexOf('class="email-mobile-only"');
  const mobile = html.slice(mobileAt, html.indexOf('</table>', mobileAt));

  // Lista (uma linha, um status) é onde pílula é a forma certa — mas pela
  // primitiva compartilhada, não remontada à mão no builder.
  assert.ok(mobile.includes(r.pill('5/5 OK', 'ok')) || mobile.includes('border-radius:999px'),
    'usa o markup de r.pill, não um span com radius:4px próprio');
  assert.ok(!mobile.includes('border-radius:4px'), 'nenhuma pílula feita à mão sobrou');
});

// --- renderDataNotice: procedência do dado nos e-mails ---
// Linha muda (não caixa — caixa é do callout de ação, ver sectionCard) que
// explica por que o número pode divergir: envio atrasado ou Pluggy sem sync.

test('renderDataNotice: sem aviso não emite markup', () => {
  const r = require('../email/theme.js').createRenderers(getTheme());
  assert.equal(r.renderDataNotice(undefined), '');
  assert.equal(r.renderDataNotice({}), '');
  assert.equal(r.renderDataNotice({ late: false, pluggyStale: false }), '');
});

test('renderDataNotice: descreve atraso e Pluggy dessincronizado', () => {
  const r = require('../email/theme.js').createRenderers(getTheme());
  const late = r.renderDataNotice({ late: true });
  assert.match(late, /fora do horário habitual/);

  const stale = r.renderDataNotice({ pluggyStale: true });
  assert.match(stale, /Open Finance não sincronizou/);

  const both = r.renderDataNotice({ late: true, pluggyStale: true });
  assert.match(both, /fora do horário habitual · Open Finance/);
});

// Mesma razão do teste de rodapé em tests/email-theme.test.js: a nota de dados
// parciais era o único outro lugar do documento que lia o relógio direto, e por
// isso o screenshot do Big 4 mudava de altura a cada regeneração quando a data
// quebrava a linha em outro ponto.
test('buildBig4ReportHtml: nota de dados parciais usa o instante do tema', () => {
  const theme = getTheme({ generatedAt: new Date('2026-06-12T14:00:00') });
  const data = reportData();

  const html = buildBig4ReportHtml(data, {}, theme);

  assert.match(html, /dados parciais até 12\/06\/2026/);
  assert.ok(
    !html.includes(`dados parciais até ${new Date().toLocaleDateString('pt-BR')}`)
    || new Date().toLocaleDateString('pt-BR') === '12/06/2026',
    'a data de hoje não pode vazar para o documento',
  );
});

// Pilar com `ok == null` não falhou — não foi medido. Em fixture sintético, FIXED_CATEGORIES
// vazio faz o snapshot marcar `state:'unavailable'`, e o e-mail acusava:
// "Pilares em dia: 0/3", "Fixos fora do alvo configurado", "Fixos: null%
// (meta ≤70%) — fora da meta" e — o pior — "Fixos: null% em Ago/26 vs null% em
// Jul/26 (+0pp)", um delta inventado entre duas ausências de dado.
const unavailableFixed = {
  ok: null, pct: null, amount: 0, target: 70,
  state: 'unavailable', reason: 'categories_not_configured',
  detail: 'custos fixos indisponíveis',
};

function historyComFixosIndisponivel() {
  return {
    history: [5, 6].map(n => ({ ...monthBase(n), fixed: { ...unavailableFixed } })),
    adherenceScore: 50, okCount: 2, maxOk: 4, hasGuiltFree: true,
    avgIncome: 600000, avgFixed: 0, avgInvestment: 150000, avgSavings: 200000, avgGuiltFree: 200000,
  };
}

test('Big 4: pilar indisponível não é contado como meta furada', () => {
  const doc = buildBig4ReportDocument(historyComFixosIndisponivel(), {}, getTheme());
  assert.ok(!doc.text.includes('null'), 'nenhum null no documento');
  assert.match(doc.text, /Fixos: custos fixos indisponíveis/, 'diz o motivo que o snapshot carrega');
  assert.ok(!/Fixos.*fora da meta/.test(doc.text), 'não acusa o que não mediu');
});

test('Big 4: denominador de "Pilares em dia" exclui o indisponível', () => {
  const doc = buildBig4ReportDocument(historyComFixosIndisponivel(), {}, getTheme());
  // 4 pilares definidos, 1 indisponível → 3 mensuráveis. Dizer "/4" contaria o
  // não medido como reprovado, contradizendo o denominador do agregado.
  assert.match(doc.text, /Pilares em dia: \d+\/3\./);
});

test('Big 4: comparação entre períodos pula o pilar não medido', () => {
  const doc = buildBig4ReportDocument(historyComFixosIndisponivel(), {}, getTheme());
  assert.ok(!/Fixos:.*vs.*p\.p\./.test(doc.text), 'sem delta entre duas ausências de dado');
  assert.match(doc.text, /Investimentos:.*vs.*p\.p\./, 'os pilares medidos seguem comparados');
});

test('Big 4: pilar de piso sem aporte agendado fica neutro na comparação e na tabela', () => {
  const noCommitment = { ok: true, pct: 0, amount: 0, target: 0, targetKind: 'amount', targetAmount: 0 };
  const data = {
    history: [
      { ...monthBase(5), savings: { ok: true, pct: 3, amount: -18000, target: 0, targetKind: 'amount', targetAmount: 0 } },
      { ...monthBase(6), savings: noCommitment },
    ],
    hasGuiltFree: true, adherenceScore: 85, okCount: 4, maxOk: 5, avgIncome: 500000, reserveHealth: null,
  };
  const document = buildBig4ReportDocument(data, {}, getTheme());
  assert.match(document.html, /sem aporte agendado/);
  assert.doesNotMatch(document.html, />0%\s*<span[^>]*>✓<\/span>/, 'comparação não marca ✓ num 0% sem alvo');
  assert.doesNotMatch(document.html, />0% ✓</, 'tabela não marca ✓ num 0% sem alvo');
  assert.match(document.text, /Reserva: 0% — sem aporte agendado\./);
});

test('Big 4 telefone: rótulo concorda com a cor e o mês parcial não recebe veredito', () => {
  const failing = { ok: false, pct: 90, amount: -540000, target: 55 };
  const data = {
    history: [
      { ...monthBase(3), partial: false, fixed: failing, guiltFree: { ...failing, target: 25 } },
      { ...monthBase(4), partial: false },
      { ...monthBase(5), partial: false, fixed: failing },
      { ...monthBase(6), partial: true },
    ],
    hasGuiltFree: true, adherenceScore: 50, okCount: 2, maxOk: 4, avgIncome: 500000, reserveHealth: null,
  };
  const html = buildBig4ReportDocument(data, {}, getTheme()).html;
  const mobile = html.slice(html.indexOf('class="email-mobile-only"'));
  assert.match(mobile, /> 2 de 4 em dia</);
  assert.match(mobile, /> 3 de 4 em dia</);
  assert.match(mobile, /> 4 de 4 em dia</);
  assert.match(mobile, />Parcial</);
  assert.doesNotMatch(mobile, /\d\/\d OK/, 'nenhum "N/M OK"');
});

test('Big 4: pilar sem meta no período não vira "null%" nem entra no "N de M"', () => {
  const noCommitment = { ok: true, pct: 0, amount: 0, target: 0, targetKind: 'amount', targetAmount: 0 };
  const data = {
    history: [
      { ...monthBase(4), partial: false, savings: noCommitment },
      { ...monthBase(5), partial: false, savings: noCommitment },
    ],
    hasGuiltFree: true, adherenceScore: 100, okCount: 6, maxOk: 6, avgIncome: 600000, reserveHealth: null,
    avgFixed: { pct: 45, target: 55, okRate: 100 },
    avgInvestment: { pct: 15, target: 10, okRate: 100 },
    avgSavings: { pct: 0, target: 0, okRate: null },
    avgGuiltFree: { pct: 20, target: 25, okRate: 100 },
  };
  const document = buildBig4ReportDocument(data, {}, getTheme());
  assert.doesNotMatch(document.html, /null%/);
  assert.doesNotMatch(document.text, /null%/);
  assert.match(document.text, /Reserva: média 0% · alvo ≥0% · sem aporte agendado no período\./);
  assert.match(document.html, /sem aporte agendado no período/);
  const mobile = document.html.slice(document.html.indexOf('class="email-mobile-only"'));
  assert.match(mobile, /> 3 de 3 em dia</, 'Reserva sem aporte agendado fica fora da contagem do mês');
  assert.doesNotMatch(mobile, /de 4 em dia/);
});

test('Big 4: percentual e delta negativos usam o menos tipográfico e "p.p."', () => {
  const data = {
    history: [
      { ...monthBase(5), partial: false, investment: { ok: false, pct: -3, amount: -18000, target: 10 } },
      { ...monthBase(6), investment: { ok: true, pct: 0, amount: 0, target: 10 } },
    ],
    hasGuiltFree: true, adherenceScore: 50, okCount: 3, maxOk: 4, avgIncome: 600000, reserveHealth: null,
  };
  const document = buildBig4ReportDocument(data, {}, getTheme());
  assert.match(document.html, /−3%/);
  assert.doesNotMatch(document.html, /[>\s(]-\d+(%|pp)/, 'nenhum hífen ASCII como sinal');
  assert.match(document.html, /\+3 p\.p\./);
  assert.match(document.text, /−3%/);
  assert.doesNotMatch(document.text, /(^|[\s(])-\d+(%|pp)/m);
});

// P5 (prova de 15/09/2026): a comparação punha o mês atual à esquerda, o anterior
// à direita e um triângulo que codificava "melhorou" e não a direção — "▼ +3pp".
// Agora lê da esquerda (anterior) para a direita (atual), valor em tinta neutra,
// veredito no badge e a variação em texto neutro.
test('Big 4 comparação: anterior antes do atual, valor neutro, badge de veredito e delta sem triângulo', () => {
  const t = getTheme();
  const data = {
    history: [
      { ...monthBase(5), partial: false, fixed: { ok: false, pct: 152, amount: 912000, target: 70 } },
      { ...monthBase(6), partial: false, fixed: { ok: false, pct: 138, amount: 828000, target: 70 } },
    ],
    hasGuiltFree: true, adherenceScore: 44, okCount: 3, maxOk: 4, avgIncome: 600000, reserveHealth: null,
    avgFixed: { pct: 102, target: 70, okRate: 25 },
  };
  const html = buildBig4ReportDocument(data, {}, t).html;
  const start = html.indexOf('>Fixos</p>');
  const card = html.slice(start, html.indexOf('</div>', start));
  assert.ok(card.indexOf('Mai/26') < card.indexOf('Jun/26'), 'anterior antes do atual');
  assert.doesNotMatch(card, /[▼▲]|melhorando|piorando|estável/);
  assert.match(card, /−14 p\.p\. desde Mai\/26/);
  assert.equal((card.match(/> Fora do teto</g) || []).length, 2);
  assert.match(card, new RegExp(`color:${t.text.primary};[^"]*">152%`), 'valor anterior em --text');
  assert.match(card, new RegExp(`color:${t.text.primary};[^"]*">138%`), 'valor atual em --text');
  assert.doesNotMatch(card, /OK em \d+%/, '"OK em" virou "na meta em"');
});

// Reserva (T4): o selo segue o que dá para resgatar hoje. Saldo que cobre o alvo
// sem liquidez confirmada é um terceiro estado, com a frase única de liquidez.
test('Plano Consciente: Reserva com saldo que cobre e liquidez por confirmar não sai como pronta', () => {
  const base = { currentBalance: 600000, currentMonths: 6, targetMonths: 6, targetAmount: 600000, gapAmount: 0,
    gapMonths: 0, pct: 100, avgSpending: 100000, name: 'Reserva' };
  const html = reserveHealth => buildBig4ReportHtml(reportData({ reserveHealth }), {}, getTheme())
    .replace(/ |&nbsp;/g, ' ');
  const pronta = html({ ...base, complete: true, coveredByBalance: true,
    liquidity: { state: 'confirmed', reason: null, availableToday: 600000, locked: 0, lockedUntil: null, unknown: 0 } });
  assert.match(pronta, /Pronta/);
  assert.match(pronta, /reserva pronta — pode escalar investimentos/);

  const proximoAno = new Date().getFullYear() + 1;
  const bloqueada = html({ ...base, complete: false, coveredByBalance: true,
    liquidity: { state: 'confirmed', reason: null, availableToday: 200000, locked: 400000, lockedUntil: `${proximoAno}-03-01`, unknown: 0 } });
  assert.match(bloqueada, /Liquidez a confirmar/);
  assert.match(bloqueada, new RegExp(`o saldo cobre o alvo; resgatável hoje R\\$ 2\\.000,00 · bloqueado R\\$ 4\\.000,00 até 01/03/${proximoAno} — confirme antes de escalar investimentos`));
  assert.doesNotMatch(bloqueada, /reserva pronta|Em construção/);

  const semVinculo = html({ ...base, complete: false, coveredByBalance: true,
    liquidity: { state: 'unknown', reason: 'no-link', availableToday: null, locked: null, lockedUntil: null, unknown: null } });
  assert.match(semVinculo, /o saldo cobre o alvo; liquidez não confirmada: conta sem posições vinculadas/);

  const construcao = html({ ...base, currentBalance: 300000, currentMonths: 3, gapAmount: 300000, gapMonths: 3, pct: 50,
    complete: false, coveredByBalance: false, liquidity: { state: 'unknown', reason: 'no-link' } });
  assert.match(construcao, /Em construção/);
  assert.match(construcao, /falta R\$ 3\.000,00/);
});

test('Plano Consciente: nome da reserva com <, > e & sai escapado uma única vez, sem e com tradução', () => {
  const name = 'Reserva <casa> & cia';
  const data = reportData({ reserveHealth: { ...reportData().reserveHealth, name } });
  for (const context of [null, createLocaleContext('pt-BR'), createLocaleContext('en')]) {
    const html = buildBig4ReportHtml(data, {}, getTheme(), { context });
    const label = context ? context.locale : 'legado';
    assert.equal((html.match(/Reserva &lt;casa&gt; &amp; cia/g) || []).length, 1,
      `${label}: nome escapado aparece uma vez no HTML`);
    assert.ok(!html.includes(name), `${label}: nome cru não aparece no HTML`);
    assert.ok(!html.includes('&amp;lt;'), `${label}: nome não é escapado duas vezes`);
  }
});

test('Plano Consciente: a Reserva diz a janela da despesa média', () => {
  const html = buildBig4ReportHtml(reportData(), {}, getTheme());
  assert.match(html.replace(/\u00a0/g, ' '), /6× despesa média · 3 meses: R\$ 1\.000,00\/mês/);
});


test('Reserva neutra, aporte e resgate conservam a contagem no Executivo, Plano e sino', () => {
  const { _aggregateBig4 } = require('../actual/big4.js');
  const { reportEvent } = require('../lib/notification-events.js');
  const { executiveReadingFacts } = require('../email/executive.js');
  const context = createLocaleContext('pt-BR');
  for (const [amount, targetAmount, savingsOk, ok, total] of [
    [0, 0, true, 1, 3], [10000, 10000, true, 2, 4], [-10000, 0, false, 1, 4],
  ]) {
    const month = monthBase(5);
    month.fixed.ok = month.guiltFree.ok = false;
    Object.assign(month.savings, { amount, targetAmount, targetKind: 'amount', ok: savingsOk });
    const history = [month];
    const aggregate = _aggregateBig4(history, true);
    assert.deepEqual([aggregate.okCount, aggregate.maxOk], [ok, total]);
    const doc = buildBig4ReportDocument({ history, ...aggregate }, {}, getTheme(), { context });
    assert.ok(doc.html.includes(`>${ok}/${total}<`), 'topo');
    assert.equal(doc.html.split(`${ok} de ${total} em dia`).length - 1, 2, 'tabelas desktop e mobile');
    assert.ok(doc.text.includes(`Pilares em dia: ${ok}/${total}.`));
    const executive = executiveReadingFacts({
      month: 5, year: 2026, big4: month, despesas: { operationalTotal: 0, byGroup: [] },
      receita: { total: month.income }, investimentos: { balance: 0, net: 0 }, categorizacao: { rate: 100 },
    }, getTheme(), context);
    assert.ok(executive.includes(`${ok}/${total} pilares em dia`));
    assert.equal(reportEvent('big4', { context, date: '2026-05', pillars: month }).detail, `${ok} de ${total} pilares em dia`);
  }
});
