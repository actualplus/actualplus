'use strict';
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { getTheme, createRenderers, fmtReserveCoverage, FS } = require('../email/theme.js');
const { buildPeriodEmailDocument, weeklyReadingFacts } = require('../email/period.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
const { buildBig4ReportDocument } = require('../email/big4.js');
const { buildBig4ChartsHtml } = require('../email/charts.js');
const { buildMorningBriefingDocument } = require('../email/morning.js');
const fixtures = require('../tools/screenshots/fixtures.js');

const theme = getTheme();
const publicUrl = 'https://actual.example.com';
const clone = value => structuredClone(value);
const plain = text => text.replace(/\u00a0/g, ' ');

test('tokens de texto e de saída do e-mail são os do web/app.css', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.css'), 'utf8');
  const token = name => {
    const match = css.match(new RegExp(`\\n\\s*--${name}:\\s*(#[0-9a-fA-F]{6});`));
    assert.ok(match, `--${name} não está no app.css`);
    return match[1].toLowerCase();
  };
  assert.equal(theme.text.primary, token('text'));
  assert.equal(theme.text.secondary, token('text2'));
  assert.equal(theme.text.tertiary, token('muted'));
  assert.equal(theme.text.muted, token('muted'));
  assert.equal(theme.valOut, token('val-out'));
});

test('signedAmount: saída comum, entrada, transferência e zero', () => {
  const { signedAmount } = createRenderers(theme);
  assert.ok(signedAmount(-100).includes(`color:${theme.valOut}`));
  assert.ok(signedAmount(100).includes(`color:${theme.valPos}`));
  for (const neutral of [signedAmount(0), signedAmount(100, { transfer: true }),
    signedAmount(-100, { transfer: true })]) {
    assert.ok(neutral.includes(`color:${theme.text.primary}`), neutral);
  }
});

test('Executivo: aporte e resgate não têm cor de entrada nem de saída', () => {
  const data = clone(fixtures.executive);
  data.economias = { balance: 100000, grossIn: 0, grossOut: 5000, net: -5000 };
  const { html } = buildExecutiveEmailDocument(data, theme);
  const flow = html.slice(html.indexOf('Aportes brutos'));
  assert.ok(flow.includes(`color:${theme.text.primary};font-weight`));
  for (const color of [theme.valNeg, theme.valOut]) {
    assert.ok(!flow.includes(`color:${color};font-weight:700;white-space:nowrap">−`), color);
  }
});

test('Agenda: agendamento de transferência sem cor e link para /agendamentos', () => {
  const data = clone(fixtures.morning);
  data.schedules = [{ name: 'Aporte', amount: -12345, paid: false, transfer: true }];
  const { html, text } = buildMorningBriefingDocument(data, theme, { publicUrl });
  assert.match(html, new RegExp(`color:${theme.text.primary};font-weight:\\d+;white-space:nowrap">−R`));
  assert.ok(html.includes(`${publicUrl}/agendamentos`));
  assert.ok(text.includes(`${publicUrl}/agendamentos`));
  assert.ok(!html.includes(`${publicUrl}/dashboard`) && !text.includes(`${publicUrl}/dashboard`));
});

/** Gasto em queda com uma categoria em alta e outra zerada na semana. */
function fallData(overrides = {}) {
  return {
    date: '2026-06-12', startDate: '2026-06-06', endDate: '2026-06-13',
    total: 20000, prevTotal: 100000, delta: -80000, pct: -80,
    byGroup: [{ name: 'Mercado', total: 20000 }],
    byCategory: [{ grupo: 'Mercado', categoria: 'Padaria', total: 20000 }],
    buckets: {}, topTransactions: [], txCount: 3,
    prev: { byName: { Padaria: 10000, Viagem: 90000 } },
    accountBalances: [], overdraftInUse: [], big4Snapshot: null,
    ...overrides,
  };
}

test('em queda, HTML, texto, preheader e fatos nomeiam a categoria que mais caiu', () => {
  for (const variant of /** @type {const} */ (['daily', 'weekly'])) {
    const document = buildPeriodEmailDocument({ data: fallData(), theme, variant });
    assert.match(document.html, /queda maior em Viagem/);
    assert.doesNotMatch(document.html + document.text, /puxad[oa]s? por/);
  }
  const daily = buildPeriodEmailDocument({ data: fallData(), theme, variant: 'daily' });
  assert.match(daily.preheader, /diminuíram 80% em relação a ontem, queda maior em Viagem\./);
  assert.match(plain(weeklyReadingFacts(fallData())), /Maior queda vs semana anterior: Viagem \(−R\$ 900,00\)/);
});

test('em alta, a que mais subiu; categoryChanges completo vence o recorte', () => {
  const data = fallData({ delta: 5000, pct: 5,
    categoryChanges: [{ categoria: 'Padaria', delta: 10000 }, { categoria: 'Viagem', delta: -5000 }] });
  const { html, preheader } = buildPeriodEmailDocument({ data, theme, variant: 'daily' });
  assert.match(html, /puxado por Padaria/);
  assert.match(preheader, /puxados por Padaria/);
});

test('categoria sem gasto na semana anterior é dita por extenso, não "novo"', () => {
  const data = fallData({ prev: { byName: {} } });
  const { html, text } = buildPeriodEmailDocument({ data, theme, variant: 'weekly' });
  assert.ok(html.includes('sem gasto na semana anterior'));
  assert.match(plain(text), /Padaria: R\$ 200,00 \(sem gasto na semana anterior\)/);
  assert.doesNotMatch(html + text, />novo<|\(novo\)/);
});

test('percentual do Destino fica em célula própria, separado do valor', () => {
  const { html } = buildPeriodEmailDocument({ data: fallData(), theme, variant: 'weekly' });
  assert.match(html, /R\$(&nbsp;|\s)200,00<\/td>\s*<td width="40"[^>]*padding:7px 0 7px 12px[^>]*>100%</);
});

test('cobertura da Reserva concorda em número', () => {
  assert.equal(fmtReserveCoverage(0, 1), '0,0/1 mês');
  assert.equal(fmtReserveCoverage(1, 6), '1,0/6 meses');
  const { createLocaleContext } = require('../lib/i18n.js');
  const context = createLocaleContext('pt-BR');
  assert.equal(fmtReserveCoverage(0, 1, context), '0,0/1 mês');
  assert.equal(fmtReserveCoverage(1, 6, context), '1,0/6 meses');
});

test('nenhum autor nem produto no título da Reserva', () => {
  const big4 = buildBig4ReportDocument(fixtures.big4, null, theme);
  assert.ok(big4.html.includes('Reserva de emergência'));
  assert.doesNotMatch(big4.html, /hierarquia/);
  const executive = buildExecutiveEmailDocument(fixtures.executive, theme);
  assert.doesNotMatch(executive.html + executive.text, /Tesouro Direto|Ramit/);
});

function withdrawal(net, avgSpending) {
  const data = clone(fixtures.executive);
  data.economias = { balance: 100000, grossIn: 0, grossOut: -net, net };
  data.avgSpending = avgSpending;
  return buildExecutiveEmailDocument(data, theme);
}

test('resgate da Reserva só é Prioridade acima de 5% da despesa média', () => {
  const small = withdrawal(-500, 500000);
  assert.doesNotMatch(small.text, /resgatado no mês/);
  assert.match(plain(small.text), /aporte líquido do mês −R\$ 5,00/);
  assert.ok(small.html.includes('Resgates'), 'continua no bloco da Reserva');
  assert.doesNotMatch(withdrawal(-25000, 500000).text, /resgatado no mês/);
  assert.match(withdrawal(-25001, 500000).text, /resgatado no mês/);
  assert.match(withdrawal(-500, undefined).text, /resgatado no mês/, 'sem média não há piso');
});

test('Maiores desvios omite quem ficou no orçado', () => {
  const data = clone(fixtures.dashboard);
  const { text } = buildMonthlySpendingDocument(data, theme);
  assert.doesNotMatch(text, /(Streaming|Viagem \(fundo\)|Plano dental): realizado/);
  assert.doesNotMatch(text, /no orçado\./);
});

test('receita sem orçado mostra o valor e "sem orçamento", sem percentual nem barra', () => {
  const data = clone(fixtures.dashboard);
  data.income = { ...data.income, budgeted: 0, partial: false,
    categories: [{ name: 'Extra', budgeted: 0, received: 12345 }] };
  const { html, text } = buildMonthlySpendingDocument(data, theme);
  assert.match(plain(html.replace(/&nbsp;/g, ' ')), /R\$ 123,45<\/strong> · sem orçamento/);
  assert.match(plain(text), /Extra: R\$ 123,45; sem orçamento\./);
  assert.match(text, /Receita recebida: [^\n]*; sem orçamento\./);
  assert.doesNotMatch(html + text, /100% recebido/);
});

test('Projeção: abaixo do orçado em lista própria; zero não é divergência', () => {
  const data = clone(fixtures.forecast);
  const row = (cat, delta) => ({ cat, grp: 'Moradia', fcTotal: 1000 + delta, bgtTotal: 1000, delta });
  data.budgetMode = 'tracking';
  data.divergences = [row('Subiu', 500), row('Caiu', -900), row('Igual', 0)];
  const { html, text } = buildBudgetForecastDocument(data, theme);
  for (const surface of [html, text]) {
    const below = surface.indexOf('Abaixo do orçado');
    assert.ok(below > 0);
    assert.ok(surface.indexOf('Subiu') < below);
    assert.ok(surface.lastIndexOf('Caiu') > below);
    assert.ok(!surface.includes('Igual'));
  }
});

test('Projeção explica a base em palavras comuns e não parte palavras', () => {
  const { html, text } = buildBudgetForecastDocument(fixtures.forecast, theme);
  assert.doesNotMatch(html + text, /híbrido|rollback/i);
  assert.match(html, /vale o que está agendado/);
  const cells = html.match(new RegExp(`<td style="[^"]*font-size:${FS.caption}px[^"]*"`, 'g'));
  assert.ok(cells.some(cell => cell.includes('word-break:normal')));
  assert.ok(!cells.some(cell => cell.includes('text-align:left') && cell.includes('anywhere')));
});

test('saída da Projeção usa a cor de saída, não a de problema', () => {
  const { html } = buildBudgetForecastDocument(fixtures.forecast, theme);
  assert.ok(html.includes(`color:${theme.valOut}`));
});

test('gráfico e período do Plano começam no primeiro mês com dado', () => {
  const data = clone(fixtures.big4);
  const empty = clone(data.history[0]);
  Object.assign(empty, { month: 1, year: 2020, income: 0, receivedIncome: 0, partial: false });
  for (const key of ['fixed', 'guiltFree', 'savings', 'investment', 'other']) {
    if (empty[key]) empty[key] = { ...empty[key], amount: 0, pct: 0 };
  }
  data.history = [empty, ...data.history];
  const chart = buildBig4ChartsHtml(data, theme);
  assert.ok(!chart.includes('["jan","20"]') && !chart.includes('["Jan","20"]'));
  const { html, text } = buildBig4ReportDocument(data, null, theme);
  assert.doesNotMatch(html + text, /Jan\/20/i);
});
