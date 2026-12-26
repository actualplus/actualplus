'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { buildPeriodEmailHtml, buildPeriodEmailDocument, weeklyReadingFacts, _topDriver, _importIntegrityLines, _hasImportIntegrityFindings, IMPORT_INTEGRITY_MAX_LINES } = require('../email/period.js');
const { getTheme, fmt } = require('../email/theme.js');

const theme = getTheme();

const weeklyData = () => ({
  total: 80000,
  prevTotal: 100000,
  delta: -20000,
  pct: -20,
  startDate: '2026-05-31',
  endDate: '2026-06-06',
  byGroup: [
    { name: 'Mercado', total: 50000 },
    { name: 'Lazer', total: 30000 },
  ],
  byCategory: [
    { grupo: 'Mercado', categoria: 'Supermercado', total: 50000 },
    { grupo: 'Lazer', categoria: 'Cinema', total: 30000 },
  ],
  buckets: { Mercado: 'fixed', Lazer: 'guiltFree' },
  topTransactions: [
    { date: '20260605', payee: 'Mercado X', notes: '', categoria: 'Supermercado', valor: 20000 },
  ],
  prev: { byName: { Supermercado: 40000, Cinema: 35000 } },
  overdraftInUse: [
    { name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 },
  ],
  onBudgetBalances: [
    { name: 'Conta Corrente', balance: 150000, isCreditCard: false, isLoan: false },
  ], accountBalances: [...[
    { name: 'Conta Corrente', balance: 150000, isCreditCard: false, isLoan: false },
  ].filter(a => !a.isCreditCard), ...[
    { name: 'Conta B', balance: -30000, isCreditCard: true },
  ].map(a => ({ ...a, isCreditCard: true }))],
  creditCardBalances: [
    { name: 'Conta B', balance: -30000, isCreditCard: true },
  ],
  loanBalances: [{ name: 'Dívida Imóvel', balance: -500000 }],
  foreignBalances: [],
  big4Snapshot: {
    currentMonth: '2026-06',
    guiltFree: { pct: 40, target: 30, amount: 40000, ok: false },
    fixed: { pct: 25, target: 30, amount: 25000, ok: true },
    investment: { pct: 10, target: 10, amount: 10000, ok: true },
    savings: { pct: 5, target: 10, amount: 5000, ok: false },
    projectedIncome: 1000000,
    incomeMtd: 900000,
  },
});

const dailyData = () => ({
  date: '2026-06-06',
  total: 15000,
  prevTotal: 10000,
  delta: 5000,
  pct: 50,
  byGroup: [{ name: 'Mercado', total: 15000 }],
  byCategory: [
    { grupo: 'Mercado', categoria: 'Supermercado', total: 10000 },
    { grupo: 'Lazer', categoria: 'Cinema', total: 5000 },
  ],
  buckets: { Mercado: 'fixed', Lazer: 'guiltFree' },
  topTransactions: [
    { date: '20260606', payee: 'Mercado X', notes: '', categoria: 'Supermercado', valor: 10000 },
  ],
  prev: { byName: { Supermercado: 3000, Cinema: 7000 } },
  overdraftInUse: [],
  onBudgetBalances: [{ name: 'Conta Corrente', balance: 150000 }], accountBalances: [...[{ name: 'Conta Corrente', balance: 150000 }].filter(a => !a.isCreditCard), ...[{ name: 'Conta B', balance: -30000 }].map(a => ({ ...a, isCreditCard: true }))],
  creditCardBalances: [{ name: 'Conta B', balance: -30000 }],
  loanBalances: [],
  foreignBalances: [],
  big4Snapshot: null,
});

function buildWeekly(overrides = {}) {
  return buildPeriodEmailHtml({
    data: weeklyData(), kicker: 'Resumo semanal', title: '31/05/2026 → 06/06/2026',
    labelCurr: 'Semana', labelPrev: 'Sem. anterior', theme,
    variant: 'weekly', ...overrides,
  });
}

function buildDaily(dataOverrides = {}, buildOverrides = {}) {
  return buildPeriodEmailHtml({
    data: { ...dailyData(), ...dataOverrides }, kicker: 'Resumo diário', title: '06/06/2026',
    labelCurr: 'Hoje', labelPrev: 'Ontem', theme,
    variant: 'daily', ...buildOverrides,
  });
}

test('Resumo diário traz o bloco de indicadores quando há dado', () => {
  const html = buildDaily({ date: '2026-09-17', mercado: { series: {
    dolar: { value: 5.16, prevValue: 5.1, refDate: '2026-09-17' },
    selic: { value: 13.75, prevValue: 14, refDate: '2026-09-17', since: '2026-09-17' },
    cdi: { value: 13.65, prevValue: 13.9, refDate: '2026-09-17', since: '2026-09-17' },
    ipca12: { value: 4.22, prevValue: 4.1, refDate: '2026-08-01', firstSeen: '2026-09-17' },
  } } });
  assert.match(html, /Indicadores/);
  assert.match(html, /Dólar/);
  assert.match(html, /R\$\s?5,16/);
  assert.match(html, /Selic/);
});

const MERCADO_FIXTURE = { series: {
  dolar: { value: 5.16, prevValue: 5.14, refDate: '2026-09-18' },
  selic: { value: 13.75, prevValue: 14, refDate: '2026-09-17', since: '2026-09-17' },
  cdi: { value: 13.65, prevValue: 13.9, refDate: '2026-09-17', since: '2026-09-17' },
  ipca12: { value: 4.22, prevValue: 4.10, refDate: '2026-08-01', firstSeen: '2026-09-17' },
} };

test('indicadores do e-mail saem pela MESMA apresentação da página Mercado', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const catalog = Object.fromEntries(require('../integrations/bcb/series.js').catalog().map(e => [e.key, e]));
  const html = buildDaily({ mercado: MERCADO_FIXTURE, date: '2026-09-17' });
  for (const key of ['dolar', 'selic', 'cdi', 'ipca12']) {
    const view = presentIndicator(key, MERCADO_FIXTURE.series[key], catalog[key], { businessDay: true, today: '2026-09-17' });
    assert.ok(view.delta.text, `${key}: no dia da fixture toda linha tem variação`);
    assert.ok(html.includes(view.label), `${key}: rótulo da página (${view.label})`);
    assert.ok(html.includes(view.valueWithUnit), `${key}: valor com unidade (${view.valueWithUnit})`);
    assert.ok(html.includes(view.delta.text), `${key}: variação (${view.delta.text})`);
    assert.ok(html.includes(view.ref.short), `${key}: referência (${view.ref.short})`);
  }
  assert.match(html, /Selic \(meta\)/);
  assert.match(html, /13,75% a\.a\./, 'unidade como na página');
  assert.match(html, /Ago\/26/, 'série mensal mostra a competência, não o dia 01');
  assert.match(html, /desde 17\/09/, 'Selic diz desde quando vale');
  assert.match(html, /▼0,25 p\.p\./, 'taxa varia em pontos percentuais');
  assert.doesNotMatch(html, /▼1,8%/);
  assert.doesNotMatch(html, /01\/08\/2026/);
});

test('indicadores do diário em inglês: rótulo, unidade, número e referência seguem o contexto', () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const html = buildDaily(
    { date: '2026-09-17', mercado: MERCADO_FIXTURE },
    { context: createLocaleContext('en') },
  );
  assert.match(html, /Indicators<\/h2>/);
  const secao = html.slice(html.indexOf('Indicators</h2>'));
  assert.match(secao, /Dollar PTAX/);
  assert.match(secao, /R\$\u00A05\.16/);
  assert.match(secao, /Selic \(target\)/);
  assert.match(secao, /13\.75% p\.a\./);
  assert.match(secao, /▼0\.25 p\.p\./);
  assert.match(secao, /Sep 18/);
  assert.match(secao, /since Sep 17/);
  assert.match(secao, /IPCA · 12 months/);
  assert.match(secao, /Aug\/26/);
  assert.doesNotMatch(secao, /Dólar PTAX|Selic \(meta\)|IPCA · 12 meses/);
  assert.doesNotMatch(secao, /13,75|0,25 p\.p\.|18\/09|desde 17\/09/);
});

test('indicadores: Selic parada desde o Copom não aparece, nem com a queda de semanas atrás', () => {
  const html = buildDaily({ date: '2026-10-05', mercado: { series: {
    selic: { value: 13.75, prevValue: 14, refDate: '2026-10-05', since: '2026-09-17' },
    cdi: { value: 13.65, prevValue: 13.9, refDate: '2026-10-02', since: '2026-09-17' },
  } } });
  assert.equal(secaoIndicadores(html), '');
});

test('indicadores: IPCA 12m só traz a variação no dia em que a competência foi lida', () => {
  const series = { ipca12: { value: 4.58, prevValue: 4.22, refDate: '2026-09-01', firstSeen: '2026-10-09' } };
  const secao = date => secaoIndicadores(buildDaily({ date, mercado: { series } }));
  assert.match(secao('2026-10-09'), /▲0,36 p\.p\./, 'dia da leitura nova');
  for (const date of ['2026-10-10', '2026-10-13']) {
    assert.equal(secao(date), '', `${date}: a variação de 09/10 não se repete e não há "sem novidade"`);
  }
});

test('indicadores: no fim de semana e no feriado nenhuma série diária varia', () => {
  const series = {
    dolar: { value: 4.9859, prevValue: 5.2238, refDate: '2026-10-02' },
    cdi: { value: 13.65, prevValue: 13.9, refDate: '2026-10-02', since: '2026-10-02' },
  };
  for (const date of ['2026-10-03', '2026-10-04', '2026-11-02']) {
    const html = buildDaily({ date, mercado: { series } });
    const secao = html.slice(html.indexOf('Indicadores'));
    assert.doesNotMatch(secao, /4,6%/, `${date}: dólar de sexta não varia de novo`);
    assert.doesNotMatch(secao, /0,25 p\.p\./, `${date}: CDI de sexta não varia de novo`);
  }
  const util = buildDaily({ date: '2026-10-05', mercado: { series } });
  assert.match(util.slice(util.indexOf('Indicadores')), /▼4,6%/, 'dia útil mostra a variação');
});

test('indicadores: tabela do e-mail, sem faixa de KPI nem rótulo em caixa alta', () => {
  const html = buildDaily({ date: '2026-09-17', mercado: MERCADO_FIXTURE });
  const secao = secaoIndicadores(html);
  assert.match(secao, /<th scope="col"[^>]*>Variação<\/th>/);
  assert.doesNotMatch(secao.slice(0, secao.indexOf('</table>')), /text-transform:uppercase/);
  assert.doesNotMatch(secao.slice(0, secao.indexOf('</table>')), /border-left:3px/);
});

test('indicadores: sem leitura anterior não há o que comparar, a linha não entra', () => {
  const html = buildDaily({ date: '2026-11-04', mercado: { series: { selic: { value: 13.75, prevValue: null, refDate: '2026-11-04' } } } });
  assert.equal(secaoIndicadores(html), '');
});

test('indicadores: versão texto no mesmo formato e link para a página Mercado', () => {
  const { buildPeriodEmailDocument } = require('../email/period.js');
  const document = buildPeriodEmailDocument({
    data: { ...dailyData(), date: '2026-09-17', mercado: MERCADO_FIXTURE }, theme, variant: 'daily', publicUrl: 'https://a.example',
  });
  assert.match(document.text, /Dólar PTAX: R\$\s?5,16 \(▲0,4%, 18\/09\)/);
  assert.match(document.text, /IPCA · 12 meses: 4,22% em 12 meses \(▲0,12 p\.p\., Ago\/26\)/);
  assert.match(document.html, /href="https:\/\/a\.example\/mercado"[^>]*>Ver indicadores</);
  const semMercado = buildPeriodEmailDocument({ data: dailyData(), theme, variant: 'daily', publicUrl: 'https://a.example' });
  assert.doesNotMatch(semMercado.html, /Ver indicadores/);
});

// ─── indicadores só quando mudam ───────────────────────────────────────────

const secaoIndicadores = html => (html.includes('Indicadores</h2>') ? html.slice(html.indexOf('Indicadores</h2>')) : '');

test('indicadores do diário: dia útil com só o dólar mudando lista só o dólar', () => {
  const html = buildDaily({ date: '2026-10-09', mercado: { series: {
    dolar: { value: 5.2, prevValue: 5.1, refDate: '2026-10-09' },
    selic: { value: 13.75, prevValue: 14, refDate: '2026-10-09', since: '2026-09-17' },
    cdi: { value: 13.65, prevValue: 13.9, refDate: '2026-10-09', since: '2026-09-17' },
    ipca12: { value: 4.58, prevValue: 4.22, refDate: '2026-09-01', firstSeen: '2026-10-01' },
  } } });
  const secao = secaoIndicadores(html);
  assert.match(secao, /Dólar/);
  assert.doesNotMatch(secao, /Selic/);
  assert.doesNotMatch(secao, /CDI/);
  assert.doesNotMatch(secao, /IPCA/);
  assert.doesNotMatch(secao, /sem novidade/);
});

test('indicadores do diário: no dia em que a Selic muda ela entra (e o CDI parado não)', () => {
  const html = buildDaily({ date: '2026-09-17', mercado: { series: {
    dolar: { value: 5.1, prevValue: 5.1, refDate: '2026-09-17' },
    selic: { value: 13.75, prevValue: 14, refDate: '2026-09-17', since: '2026-09-17' },
    cdi: { value: 13.9, prevValue: 13.9, refDate: '2026-09-17', since: '2026-08-01' },
  } } });
  const secao = secaoIndicadores(html);
  assert.match(secao, /Selic/);
  assert.match(secao, /▼0,25 p\.p\./);
  assert.doesNotMatch(secao, /Dólar/);
  assert.doesNotMatch(secao, /CDI/);
});

test('indicadores do diário: nada mudou, a seção e o link somem (HTML e texto)', () => {
  const { buildPeriodEmailDocument } = require('../email/period.js');
  const mercado = { series: {
    dolar: { value: 5.1, prevValue: 5.1, refDate: '2026-10-09' },
    selic: { value: 13.75, prevValue: 14, refDate: '2026-10-09', since: '2026-09-17' },
    ipca12: { value: 4.58, prevValue: 4.22, refDate: '2026-09-01', firstSeen: '2026-10-01' },
  } };
  const document = buildPeriodEmailDocument({
    data: { ...dailyData(), date: '2026-10-09', mercado }, theme, variant: 'daily', publicUrl: 'https://a.example',
  });
  assert.doesNotMatch(document.html, /Indicadores<\/h2>/);
  assert.doesNotMatch(document.html, /Ver indicadores/);
  assert.doesNotMatch(document.text, /Indicadores|Dólar|Selic|IPCA/);
});

test('indicadores do diário: IPCA no dia da competência nova entra só se o valor mudou', () => {
  const ipca = prevValue => buildDaily({ date: '2026-10-09', mercado: { series: {
    ipca12: { value: 4.58, prevValue, refDate: '2026-09-01', firstSeen: '2026-10-09' },
  } } });
  assert.match(secaoIndicadores(ipca(4.22)), /IPCA[\s\S]*▲0,36 p\.p\./);
  assert.equal(secaoIndicadores(ipca(4.58)), '', 'mesmo valor: nada a dizer');
});

test('Resumo diário sem mercado não imprime a seção', () => {
  assert.doesNotMatch(buildDaily(), /Indicadores<\/h2>/);
});

test('Resumo semanal NÃO traz indicadores (o recorte é da semana)', () => {
  const html = buildWeekly({ data: { ...weeklyData(), mercado: { series: { dolar: { value: 5.16, refDate: '2026-09-18' } } } } });
  assert.doesNotMatch(html, /Dólar/);
});

// ─── documentos distintos: contratos diário e semanal ──────────────────────

test('buildPeriodEmailDocument: daily derives labels and returns a self-contained daily document', () => {
  const document = buildPeriodEmailDocument({
    data: {
      ...dailyData(),
      overdraftInUse: [
        { name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 },
      ],
    },
    theme,
    variant: 'daily',
    publicUrl: 'https://actual.example.com',
  });

  assert.equal(document.subject, 'Resumo diário — 06/06');
  assert.doesNotMatch(document.subject, /^Relatório Diário —/);
  assert.match(document.preheader, /aumentaram 50%/i);
  assert.match(document.preheader, /Supermercado/);
  assert.ok(document.html.includes(document.preheader), 'HTML exposes the derived preheader');
  assert.match(document.html, /<h1\b[^>]*>Resumo diário<\/h1>/);
  assert.ok(document.html.includes('Gasto de hoje'));
  assert.ok(document.html.includes('puxado por Supermercado'));
  // Cheque especial é da Agenda do dia (7h) e do alerta por push.
  assert.ok(!document.html.includes('Cheque especial'), 'daily does not repeat the overdraft');
  assert.ok(!document.text.includes('Cheque especial'), 'nem na versão texto');
  assert.ok(document.html.includes('Onde foi o dinheiro'));
  assert.ok(document.html.includes('Maiores transações'));
  assert.ok(document.html.includes('Saldos'));
  assert.match(document.html, /href="https:\/\/actual\.example\.com\/transacoes\?de=\d{4}-\d{2}-\d{2}/);
  assert.match(document.html, /Ver transações d[ae] (?:hoje|semana)/);
  assert.ok(!document.html.includes('Plano Consciente'));
  assert.ok(!document.html.includes('Destino da despesa'));

  // Rótulos do texto espelham os do HTML — eram "Categorias"/"Transações"
  // enquanto o HTML dizia "Onde foi o dinheiro"/"Maiores transações".
  for (const heading of ['Resultado', 'Onde foi o dinheiro', 'Maiores transações', 'Saldos', 'Links']) {
    assert.match(document.text, new RegExp(`(^|\\n)${heading}(\\n|$)`), `plain text contains ${heading}`);
  }
  assert.match(document.text, /Ver transações d[ae] (?:hoje|semana): https:\/\/actual\.example\.com\/transacoes\?de=\d{4}-\d{2}-\d{2}/);
});

test('buildPeriodEmailDocument: weekly keeps weekly analysis sections and links', () => {
  const document = buildPeriodEmailDocument({
    data: weeklyData(),
    theme,
    variant: 'weekly',
    publicUrl: 'https://actual.example.com',
  });

  assert.equal(document.subject, 'Resumo semanal — 31/05–05/06');
  assert.doesNotMatch(document.subject, /^Relatório Semanal —/);
  assert.equal(document.preheader, 'Tendência da semana, desvios e próximos ajustes.');
  assert.ok(document.html.includes(document.preheader), 'HTML exposes the weekly preheader');
  assert.match(document.html, /<h1\b[^>]*>Resumo semanal<\/h1>/);
  assert.ok(document.html.includes('Gasto da semana'));
  assert.ok(document.html.includes('−20% vs sem. anterior'));
  assert.ok(document.html.includes('Plano Consciente'));
  assert.ok(document.html.includes('Destino da despesa'));
  assert.ok(document.html.includes('Maiores categorias'));
  assert.ok(document.html.includes('Maiores transações'));
  // Saldos e cheque especial são da Agenda do dia, que sai no mesmo domingo.
  assert.ok(!document.html.includes('Saldos'), 'weekly does not repeat balances');
  assert.ok(!document.html.includes('Cheque especial'), 'weekly does not repeat the overdraft');
  assert.ok(document.html.includes('href="https://actual.example.com/relatorios"'));
  assert.ok(document.html.includes('Abrir Relatórios'));
  assert.match(document.html, /href="https:\/\/actual\.example\.com\/transacoes\?de=\d{4}-\d{2}-\d{2}/);
  assert.match(document.html, /Ver transações d[ae] (?:hoje|semana)/);

  for (const heading of ['Resultado', 'Plano Consciente', 'Maiores categorias', 'Maiores transações', 'Links']) {
    assert.match(document.text, new RegExp(`(^|\\n)${heading}(\\n|$)`), `plain text contains ${heading}`);
  }
  // −20% não é alta: sem bullet, a seção não existe em NENHUMA das superfícies.
  // O texto imprimia "Nenhuma prioridade de tendência." enquanto o HTML já
  // omitia a seção — as duas discordavam sobre a existência dela.
  assert.doesNotMatch(document.text, /(^|\n)Prioridades(\n|$)/, 'sem bullet, sem seção no texto');
  assert.ok(!document.html.includes('>Prioridades<'), 'sem bullet, sem seção no HTML');
  assert.match(document.text, /Abrir Relatórios: https:\/\/actual\.example\.com\/relatorios/);
  assert.match(document.text, /Ver transações d[ae] (?:hoje|semana): https:\/\/actual\.example\.com\/transacoes\?de=\d{4}-\d{2}-\d{2}/);
});

test('buildPeriodEmailDocument: weekly desenha Destino e Maiores categorias em HTML, sem PNG', () => {
  const document = buildPeriodEmailDocument({ data: weeklyData(), theme, variant: 'weekly' });

  assert.doesNotMatch(document.html, /alt="(Despesa dividida por grupo|Comparação por categoria)"/, 'nenhum gráfico rasterizado');
  assert.match(document.html, /role="img" aria-label="Despesa de R\$\s800,00 dividida por grupo: Mercado 63%, Lazer 38%"/);
  const categories = document.html.slice(document.html.indexOf('Maiores categorias'));
  assert.ok(categories.indexOf('Supermercado') < categories.indexOf('Cinema'), 'ordem por gasto');
  assert.match(categories, /R\$\s500,00/);
  assert.match(categories, /R\$\s400,00/, 'valor da semana anterior impresso');
});

test('buildPeriodEmailDocument: weekly não lista categoria negativa como "maior" (vai para a nota do Destino)', () => {
  const data = weeklyData();
  data.byGroup = [...data.byGroup, { name: '❤️ Saúde', total: -20000 }];
  data.byCategory = [...data.byCategory, { grupo: '❤️ Saúde', categoria: '🩺 Plano', total: -20000 }];
  data.total = 60000;
  const document = buildPeriodEmailDocument({ data, theme, variant: 'weekly' });
  const categories = document.html.slice(document.html.indexOf('Maiores categorias'), document.html.indexOf('Maiores transações'));

  assert.ok(!categories.includes('🩺 Plano'));
  assert.doesNotMatch(document.text.slice(document.text.indexOf('Maiores categorias')), /🩺 Plano/);
  assert.match(document.html, /abatimento maior que o gasto na semana: ❤️ Saúde −R\$\s200,00/);
});

test('weekly: cheque especial sai do e-mail; nos fatos da Leitura entra só a mudança na semana', () => {
  const document = buildPeriodEmailDocument({ data: weeklyData(), theme, variant: 'weekly' });
  assert.doesNotMatch(document.text, /Cheque especial/);
  const cef = (/** @type {number} */ balance, /** @type {string} */ tier) => [{ name: 'Conta Corrente A', balance, tier, pct: 0, limit: 100000 }];

  const entrou = weeklyReadingFacts({ ...weeklyData(), overdraftAtStart: [] });
  assert.match(entrou, /Cheque especial \(mudança na semana\):\n- Cheque especial entrou em uso em Conta Corrente A — saldo −R\$\s500,00\./);

  const mesmaFaixa = weeklyReadingFacts({ ...weeklyData(), overdraftAtStart: cef(-40000, 'atencao') });
  assert.doesNotMatch(mesmaFaixa, /Cheque especial/, 'uso crônico na mesma faixa não vira fato');

  const subiu = weeklyReadingFacts({ ...weeklyData(), overdraftAtStart: cef(-20000, 'ok') });
  assert.match(subiu, /Cheque especial em Conta Corrente A subiu de menos de 30% para 30% a 70% do limite — saldo −R\$\s500,00\./);

  const saiu = weeklyReadingFacts({ ...weeklyData(), overdraftInUse: [], overdraftAtStart: cef(-50000, 'atencao') });
  assert.match(saiu, /Cheque especial saiu do uso em Conta Corrente A\./);
});

test('buildPeriodEmailDocument: rejects missing and unsupported variants', () => {
  assert.throws(
    () => buildPeriodEmailDocument({ data: dailyData(), theme, publicUrl: '' }),
    /variant must be "daily" or "weekly"/,
  );
  assert.throws(
    () => buildPeriodEmailDocument({ data: dailyData(), theme, variant: 'monthly', publicUrl: '' }),
    /variant must be "daily" or "weekly"/,
  );
});

// ─── weekly: conteúdo editorial F3 ───────────────────────────────────────────
// F3 upgrada weekly para o mesmo padrão editorial do daily (hero + whatMatters
// + overdraftAlert + saldos resumidos), mantendo o que só weekly ainda gera
// (PNGs de destino/imagem e o grid Big4 completo).

test('buildPeriodEmailHtml: weekly produces hero + Big4 grid + destino/imagem, sem KPI row', () => {
  const html = buildWeekly();
  assert.ok(html.includes('DOCTYPE html'));
  assert.ok(html.includes('31/05/2026 → 06/06/2026'));
  assert.ok(html.includes('Resumo semanal'));
  assert.ok(!html.includes('Relatório Semanal'));
  assert.ok(html.includes('Gasto da semana'), 'hero eyebrow do weekly');
  assert.ok(!html.includes('Gasto de hoje'), 'hero eyebrow do daily não vaza pro weekly');
  // KPI row (renderKpiRow) foi removido — hero + Big4 grid já cobrem os números.
  assert.ok(!html.includes('Variação'), 'KPI row removido em weekly');
  // Big4SnapshotHtml: grid de cards com pilar/pct/meta — mantido inalterado.
  assert.ok(html.includes('Plano Consciente'), 'grid Big4 presente (sectionCard)');
  assert.ok(html.includes('Gasto livre') && html.includes('/ 30%'), 'card por pilar com pct/target');
  // "Onde foi o dinheiro" (categoryBars) NUNCA aparece em weekly — ela mantém PNGs.
  assert.ok(!html.includes('Onde foi o dinheiro'), 'categoryBars não substitui destino/imagem em weekly');
  assert.ok(!html.includes('Saldos'), 'saldos são da Agenda do dia');
});

test('buildPeriodEmailHtml: weekly sem categorias mantém comparação no hero sem "puxado por"', () => {
  const html = buildWeekly({
    data: {
      ...weeklyData(),
      byCategory: [],
      prev: { byName: {} },
    },
  });

  assert.ok(html.includes('−20% vs sem. anterior'));
  assert.ok(!html.includes('puxado por'));
});

test('buildPeriodEmailHtml: weekly não tem bullets por pilar Big4 (evitaria duplicar o grid)', () => {
  const html = buildWeekly();
  assert.ok(!html.includes('Gasto livre em 40% (teto 30%)'), 'sem bullet Big4 — grid já mostra status por pilar');
});

test('buildPeriodEmailHtml: weekly com publicUrl usa os dois CTAs explícitos do período', () => {
  const html = buildWeekly({ publicUrl: 'https://x.ts.net:8765' });
  assert.ok(html.includes('href="https://x.ts.net:8765/relatorios"'));
  assert.ok(html.includes('Abrir Relatórios'));
  assert.match(html, /href="https:\/\/x\.ts\.net:8765\/transacoes\?de=\d{4}-\d{2}-\d{2}/);
  assert.match(html, /Ver transações d[ae] (?:hoje|semana)/);
});

test('buildPeriodEmailHtml: weekly sem publicUrl, sem dashLink algum', () => {
  const html = buildWeekly();
  assert.ok(!html.includes('Detalhe no dashboard'));
});

test('buildPeriodEmailHtml: default variant (omitido) se comporta como weekly', () => {
  const html = buildPeriodEmailHtml({
    data: weeklyData(), kicker: 'Resumo semanal', title: 'x',
    labelCurr: 'Semana', labelPrev: 'Sem. anterior', theme,
  });
  assert.ok(html.includes('Plano Consciente'));
  assert.ok(html.includes('Gasto da semana'));
  assert.ok(!html.includes('Gasto de hoje'));
});

// ─── daily: conteúdo editorial novo (F2) ─────────────────────────────────────

test('buildPeriodEmailHtml: daily produces hero + bullets + categoryBars, sem KPI row nem grid Big4', () => {
  const html = buildDaily();
  assert.ok(html.includes('DOCTYPE html'));
  assert.ok(html.includes('Gasto de hoje'), 'hero eyebrow');
  assert.ok(!html.includes('Variação'), 'KPI row (renderKpiRow) removido em daily');
  assert.ok(!html.includes('Plano Consciente'), 'grid Big4 removido em daily');
  assert.ok(html.includes('Onde foi o dinheiro'), 'categoryBars card presente');
  assert.ok(html.includes('Supermercado') && html.includes('Cinema'), 'categorias no categoryBars');
});

test('buildPeriodEmailHtml: daily hero context "puxado por" usa _topDriver (maior delta positivo)', () => {
  const html = buildDaily();
  // Supermercado: 10000-3000=+7000; Cinema: 5000-7000=-2000 → Supermercado vence.
  assert.ok(html.includes('puxado por Supermercado'));
});

test('buildPeriodEmailHtml: daily com pct===null (sem despesas ontem) mas top driver válido usa fallback "sem comparação"', () => {
  const html = buildDaily({
    pct: null,
    prevTotal: 0,
    prev: { byName: {} }, // nenhuma categoria no dia anterior → todo delta é positivo vs 0
  });
  assert.ok(html.includes('sem comparação vs ontem · puxado por Supermercado'));
});

test('buildPeriodEmailHtml: daily sem categoria com delta positivo não mostra "puxado por"', () => {
  const html = buildDaily({
    byCategory: [{ grupo: 'Mercado', categoria: 'Supermercado', total: 1000 }],
    prev: { byName: { Supermercado: 5000 } },
  });
  assert.ok(html.includes('+50% vs ontem'));
  assert.ok(!html.includes('puxado por'));
});

// A alta contra ontem sai UMA vez: percentual e reais juntos no topo. Era
// também uma Prioridade ("Despesa R$ X acima de ontem"), a mesma comparação
// logo abaixo — e a versão texto a imprimia três vezes.
test('buildPeriodEmailHtml: daily diz a alta no topo, com o valor em reais, e não em Prioridades', () => {
  const spike = buildDaily({ pct: 50, prevTotal: 10000, delta: 5000 });
  // Regex e não includes: o HTML usa espaço não-quebrável entre símbolo e número.
  assert.match(spike, /\+50% vs ontem \(\+R\$\s*50,00\)/, 'topo traz percentual e reais');
  assert.ok(!spike.includes('acima de ontem'), 'sem Prioridade repetindo a alta');
  assert.ok(!spike.includes('>Prioridades<'), 'o diário não tem seção de Prioridades');
});

test('buildPeriodEmailHtml: daily não repete o cheque especial da Agenda do dia', () => {
  const html = buildDaily({
    overdraftInUse: [{ name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }],
  });
  assert.ok(!html.includes('Cheque especial'));
});

test('buildPeriodEmailHtml: pilar do Big 4 fora da meta NÃO vira prioridade do dia', () => {
  const html = buildDaily({
    big4Snapshot: {
      currentMonth: '2026-06',
      guiltFree: { pct: 40, target: 30, amount: 40000, ok: false },
      fixed: { pct: 25, target: 30, amount: 25000, ok: true },
      investment: { pct: 10, target: 10, amount: 10000, ok: true },
      savings: { pct: 12, target: 10, amount: 5000, ok: false },
      projectedIncome: 1000000,
      incomeMtd: 900000,
    },
  });
  assert.ok(!html.includes('Gasto livre em 40%'), 'pilar mensal não é pauta do dia');
  assert.ok(!html.includes('Economias em 12%'), 'nem o segundo pilar furado');
  assert.ok(!html.includes('Fixos em 25%'), 'pilar ok segue sem bullet');
});

test('buildPeriodEmailHtml: daily categoryBars mapeia cor por bucket (fixed/guiltFree/other/undefined)', () => {
  const html = buildDaily({
    byCategory: [
      { grupo: 'Fixo', categoria: 'Aluguel', total: 4000 },
      { grupo: 'Livre', categoria: 'Cinema', total: 3000 },
      { grupo: 'Outro', categoria: 'Diversos', total: 2000 },
      { grupo: 'SemBucket', categoria: 'Misc', total: 1000 },
    ],
    buckets: { Fixo: 'fixed', Livre: 'guiltFree', Outro: 'other' },
  });
  assert.ok(html.includes(theme.seg.fixos), 'fixed usa seg.fixos');
  assert.ok(html.includes(theme.seg.guilt), 'guiltFree usa seg.guilt');
  assert.ok(html.includes(theme.seg.free), 'other/undefined usa seg.free (de-emphasis)');
});

test('buildPeriodEmailHtml: daily sem byCategory não renderiza "Onde foi o dinheiro"', () => {
  const html = buildDaily({ byCategory: [] });
  assert.ok(!html.includes('Onde foi o dinheiro'));
});

test('buildPeriodEmailHtml: daily sem publicUrl, top transações sem dashLink', () => {
  const html = buildDaily();
  assert.ok(html.includes('Maiores transações'));
  assert.ok(!html.includes('Detalhe no dashboard'));
});

test('buildPeriodEmailHtml: daily com publicUrl usa CTA explícito para transações', () => {
  const html = buildDaily({}, { publicUrl: 'https://x.ts.net:8765' });
  assert.match(html, /href="https:\/\/x\.ts\.net:8765\/transacoes\?de=\d{4}-\d{2}-\d{2}/);
  assert.match(html, /Ver transações d[ae] (?:hoje|semana)/);
});

test('buildPeriodEmailHtml: daily saldos usa renderBalancesSummary (agregado), não a lista por conta', () => {
  const html = buildDaily();
  assert.ok(html.includes('Contas'));
  assert.ok(html.includes('Cartões'));
  assert.ok(!html.includes('Conta Corrente'), 'sem lista de contas por nome (isso é renderBalancesSection)');
});

test('buildPeriodEmailHtml: daily cartão on-budget não é somado em Contas (sem duplo-cont)', () => {
  const html = buildDaily({
    onBudgetBalances: [
      { name: 'Conta Corrente', balance: 300000 },
      { name: 'Conta B', balance: -40000, isCreditCard: true },
    ], accountBalances: [...[
      { name: 'Conta Corrente', balance: 300000 },
      { name: 'Conta B', balance: -40000, isCreditCard: true },
    ].filter(a => !a.isCreditCard), ...[{ name: 'Conta B', balance: -40000 }].map(a => ({ ...a, isCreditCard: true }))],
    creditCardBalances: [{ name: 'Conta B', balance: -40000 }],
  });
  assert.ok(html.includes(fmt(300000)), 'Contas soma apenas contas não-cartão');
  assert.ok(!html.includes(fmt(260000)), 'cartão on-budget não entra no total de Contas');
});

// ─── daily: regressão pós-refactor compartilhado com weekly (F3) ────────────
// F3 extrai helpers compartilhados por daily/weekly (_periodHeroHtml,
// _withOverdraftBullet) para upgradar weekly — esta asserção trava que o
// daily não regride como efeito colateral, reunindo num único teste os
// markers que os testes daily de cima já cobrem individualmente (mesmo
// padrão do "weekly não muda com publicUrl" que F2 usava para o inverso).
test('buildPeriodEmailHtml: daily regressão — hero/bullets/categoryBars/saldos inalterados após refactor compartilhado com weekly', () => {
  const html = buildDaily({
    overdraftInUse: [{ name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }],
    big4Snapshot: {
      currentMonth: '2026-06',
      guiltFree: { pct: 40, target: 30, amount: 40000, ok: false },
      fixed: { pct: 25, target: 30, amount: 25000, ok: true },
      investment: { pct: 10, target: 10, amount: 10000, ok: true },
      savings: { pct: 12, target: 10, amount: 5000, ok: false },
      projectedIncome: 1000000,
      incomeMtd: 900000,
    },
  }, { publicUrl: 'https://x.ts.net:8765' });

  assert.ok(html.includes('Gasto de hoje'), 'hero eyebrow inalterado');
  assert.ok(html.includes('puxado por Supermercado'), 'contexto do hero (_topDriver) inalterado');
  assert.ok(!html.includes('Cheque especial'), 'cheque especial é da Agenda do dia');
  assert.ok(!html.includes('Gasto livre em 40%'), 'pilar do Big 4 saiu das prioridades do dia');
  assert.ok(!html.includes('Economias em 12%'), 'idem para o segundo pilar furado');
  assert.ok(!/\bde 4\b/.test(html), 'sem escopo de corte — não há corte');
  assert.ok(!html.includes('Fixos em 25%'), 'pilar ok segue sem bullet');
  assert.ok(html.includes('Onde foi o dinheiro'), 'card categoryBars inalterado');
  assert.ok(!html.includes('Plano Consciente'), 'grid Big4 continua ausente em daily');
  assert.ok(!html.includes('Variação'), 'KPI row continua ausente em daily');
  assert.match(html, /href="https:\/\/x\.ts\.net:8765\/transacoes\?de=\d{4}-\d{2}-\d{2}/, 'dashLink do diário leva o dia');
  assert.match(html, /Ver transações de hoje/, 'o diário mantém um destino explícito');
  assert.ok(html.includes('Contas') && html.includes('Cartões'), 'renderBalancesSummary inalterado');
  assert.ok(!html.includes('Conta Corrente'), 'sem lista de contas por nome em daily');
});

// ─── _topDriver (helper puro) ────────────────────────────────────────────────

test('_topDriver: categoria com maior delta positivo vence', () => {
  const byCategory = [
    { grupo: 'A', categoria: 'X', total: 100 },
    { grupo: 'A', categoria: 'Y', total: 200 },
  ];
  const prevByName = { X: 90, Y: 50 }; // deltaX=10, deltaY=150
  const result = _topDriver(byCategory, prevByName);
  assert.deepEqual(result, { categoria: 'Y', delta: 150 });
});

test('_topDriver: nenhuma categoria com delta positivo → null', () => {
  const byCategory = [
    { grupo: 'A', categoria: 'X', total: 50 },
    { grupo: 'A', categoria: 'Y', total: 20 },
  ];
  const prevByName = { X: 100, Y: 100 };
  assert.equal(_topDriver(byCategory, prevByName), null);
});

test('_topDriver: byCategory vazio → null', () => {
  /** @type {Record<string, number>} */
  const empty = {};
  assert.equal(_topDriver([], empty), null);
  assert.equal(_topDriver(undefined, empty), null);
});

test('_topDriver: empate mantém a primeira na ordem de entrada', () => {
  const byCategory = [
    { grupo: 'A', categoria: 'First', total: 100 },
    { grupo: 'A', categoria: 'Second', total: 100 },
  ];
  /** @type {Record<string, number>} */
  const prevByName = {}; // ambos delta=100
  const result = _topDriver(byCategory, prevByName);
  assert.equal(result.categoria, 'First');
});

test('_topDriver: categoria sem entrada em prevByName trata anterior como 0', () => {
  const byCategory = [{ grupo: 'A', categoria: 'Nova', total: 50 }];
  const result = _topDriver(byCategory, {});
  assert.deepEqual(result, { categoria: 'Nova', delta: 50 });
});

// ─── _sendPeriodReport ────────────────────────────────────────────────────────
// `send` é mutado in-place no módulo real (mesmo
// padrão de tests/pluggy.test.js "freshApi") — period.js precisa ser
// recarregado a fresh depois da mutação, pois destructura `send`
// no topo do arquivo (o binding local não acompanha reatribuições tardias).

function freshPeriod() {
  delete require.cache[require.resolve('../email/period.js')];
  return require('../email/period.js');
}

test('_sendPeriodReport: diário e semanal enviam o documento completo sem gerar PNG', async () => {
  const transport = require('../email/transport.js');
  const original  = transport.send;
  /** @type {any[]} */
  const sent = [];
  transport.send = async (_config, document) => { sent.push(document); };
  try {
    const { sendDailyReport, sendWeeklyReport } = freshPeriod();
    await sendDailyReport({ publicUrl: '' }, dailyData());
    await sendWeeklyReport({ publicUrl: '' }, weeklyData());
  } finally {
    transport.send = original;
    freshPeriod(); // restaura o binding para os módulos originais
  }
  assert.equal(sent.length, 2);
  assert.equal(sent[0].subject, 'Resumo diário — 06/06');
  assert.ok(sent[0].html.includes('Resumo diário'));
  assert.match(sent[0].text, /Resultado/);
  assert.equal(sent[1].subject, 'Resumo semanal — 31/05–05/06');
  assert.equal(sent[1].preheader, 'Tendência da semana, desvios e próximos ajustes.');
  assert.match(sent[1].text, /Plano Consciente/);
  for (const document of sent) {
    assert.doesNotMatch(document.html, /alt="(Despesa dividida por grupo|Comparação por categoria)"/);
  }
});

// ─── achados de 10/08/2026: seções que afirmam o que o cálculo não sustenta ───

// S1. `ok === null` é pilar NÃO-MENSURÁVEL, não meta furada. O snapshot marca
// `state:'unavailable'` quando FIXED_CATEGORIES está vazio, e `item.ok ? … : …`
// transformava "não sei" em "você falhou": em produção o card acusava Fixos com
// pill vermelha, `null%` e R$ 0,00. `guiltFree`, igualmente desconfigurado, já
// saía limpo — a assimetria era o descuido.
const unavailableFixed = {
  currentMonth: '2026-06',
  guiltFree: null,
  fixed: { amount: 0, pct: null, ok: null, target: 70, state: 'unavailable',
           reason: 'categories_not_configured', detail: 'custos fixos indisponíveis' },
  investment: { pct: -3, target: 5, amount: -62025, ok: false },
  savings: { pct: -1, target: 5, amount: -36451, ok: false },
  projectedIncome: 2468000,
  incomeMtd: 303300,
};

test('semanal: pilar indisponível não é acusado de meta furada', () => {
  const html = buildWeekly({ data: { ...weeklyData(), big4Snapshot: unavailableFixed } });
  const card = html.slice(html.indexOf('Plano Consciente'));
  const fixedBlock = card.slice(card.indexOf('>Fixos<'), card.indexOf('>Fixos<') + 900);

  assert.ok(!fixedBlock.includes('null%'), 'nunca imprime null%');
  assert.ok(!/(Excedeu|abaixo d|Faltam)/.test(fixedBlock), 'não acusa falha no que não mediu');
  assert.ok(/aria-hidden="true">–<\/span> Não configurado</.test(fixedBlock), 'estado explícito de indisponível, neutro');
  assert.ok(fixedBlock.includes('custos fixos indisponíveis'), 'diz o motivo, que o snapshot já carregava');
  assert.ok(!fixedBlock.includes('R$ 0,00'), 'R$ 0,00 sugeriria medição, não ausência dela');

  // O pilar medido ao lado segue com o tratamento normal — a correção é sobre
  // `ok === null`, não sobre percentual negativo (resgate líquido é real).
  const invBlock = card.slice(card.indexOf('>Investimentos<'), card.indexOf('>Investimentos<') + 900);
  assert.ok(/aria-hidden="true">✕<\/span> Resgate líquido</.test(invBlock), 'pilar medido e furado segue acusado');
  assert.ok(invBlock.includes('−3%'), 'e mantém o percentual, com o menos tipográfico');
});

test('semanal: texto do pilar indisponível não imprime null nem meta', () => {
  const doc = buildPeriodEmailDocument({
    data: { ...weeklyData(), big4Snapshot: unavailableFixed }, theme, variant: 'weekly',
  });
  assert.ok(!doc.text.includes('null'), 'nenhum null no texto');
  assert.match(doc.text, /Fixos: custos fixos indisponíveis/);
  assert.ok(!/Fixos:.*(teto|alvo) 70%/.test(doc.text), 'imprimir a meta sugeriria que houve medição');
  assert.match(doc.text, /Investimentos: −3% \(alvo 5%\)/, 'pilar medido inalterado');
});

// D2. Agregar por categoria só informa quando ALGUMA categoria junta mais de
// uma transação. Num dia 1:1 o card é a lista de transações relabelada.
test('diário: card de categorias some quando não há agregação', () => {
  const umPorCategoria = buildDaily({
    txCount: 2,
    byCategory: [
      { grupo: 'Mercado', categoria: 'Supermercado', total: 10000 },
      { grupo: 'Lazer', categoria: 'Cinema', total: 5000 },
    ],
  });
  assert.ok(!umPorCategoria.includes('Onde foi o dinheiro'), '2 tx em 2 categorias: nada a agregar');
  assert.ok(umPorCategoria.includes('Maiores transações'), 'quem fica é a lista, que traz o favorecido');

  // O gate vale nas DUAS superfícies: aplicá-lo só no card faria o texto listar
  // categorias que o HTML escondeu — trocaria uma duplicação por uma divergência.
  const doc = buildPeriodEmailDocument({
    data: {
      ...dailyData(),
      txCount: 2,
      byCategory: [
        { grupo: 'Mercado', categoria: 'Supermercado', total: 10000 },
        { grupo: 'Lazer', categoria: 'Cinema', total: 5000 },
      ],
    },
    theme, variant: 'daily',
  });
  assert.doesNotMatch(doc.text, /(^|\n)Onde foi o dinheiro(\n|$)/, 'texto omite junto com o HTML');
  assert.ok(!doc.text.includes('Supermercado: '), 'e não lista as categorias por outro caminho');
});

test('diário: card de categorias aparece quando alguma agrega mais de uma transação', () => {
  const html = buildDaily({
    txCount: 3,
    byCategory: [
      { grupo: 'Mercado', categoria: 'Supermercado', total: 10000 },
      { grupo: 'Lazer', categoria: 'Cinema', total: 5000 },
    ],
  });
  assert.ok(html.includes('Onde foi o dinheiro'), '3 tx em 2 categorias: a agregação informa');
});

// D3. 24% das despesas operacionais não têm payee vinculado. O HTML já dava
// "—" (via esc(null)); o texto interpolava cru e imprimia a string "null".
test('diário: transação sem favorecido não imprime a string null', () => {
  const doc = buildPeriodEmailDocument({
    data: {
      ...dailyData(),
      topTransactions: [{ date: '20260606', payee: null, notes: 'RESTAURANTE BETA', categoria: 'Restaurante', valor: 45000 }],
    },
    theme, variant: 'daily',
  });
  assert.ok(!doc.text.includes('null'), 'nem no texto');
  assert.ok(doc.text.includes(`06/06 — —: ${fmt(45000)}`), 'cai no mesmo travessão do HTML');
});

// D4. Dia sem gasto é rotina, e o hero já imprime R$ 0,00 e −100%. Semana sem
// gasto é anomalia (sinal de sync quebrado). E o texto saía de
// `labelCurr.toLowerCase()`, produzindo "em hoje" / "em semana".
test('diário sem gasto não repete o hero num bullet', () => {
  const html = buildDaily({ total: 0, prevTotal: 10000, delta: -10000, pct: -100, byCategory: [], topTransactions: [], txCount: 0 });
  assert.ok(!html.includes('Sem despesas registradas'), 'o hero já diz R$ 0,00 e −100%');
  assert.ok(!html.includes('em hoje'), 'e a frase nunca existiu em português');
});

test('semana sem gasto vira bullet, com concordância', () => {
  const html = buildWeekly({ data: { ...weeklyData(), total: 0, prevTotal: 100000, delta: -100000, pct: -100 } });
  assert.ok(html.includes('Sem despesas registradas na semana.'), 'semana zerada é anomalia');
  assert.ok(!html.includes('em semana'), 'rótulo de eixo não é complemento de frase');
});

// S4. Sem gasto na semana anterior, a diferença É o total e o parêntese vira eco.
test('semanal: categoria nova diz "novo" em vez de repetir o próprio total', () => {
  const doc = buildPeriodEmailDocument({
    data: {
      ...weeklyData(),
      byCategory: [{ grupo: 'Compras', categoria: 'Presentes', total: 296629 }],
      prev: { byName: {} },
    },
    theme, variant: 'weekly',
  });
  assert.ok(doc.text.includes(`Presentes: ${fmt(296629)} (novo)`));
  assert.ok(!doc.text.includes(`+${fmt(296629)} vs semana anterior`), 'não ecoa o próprio número');
});

// T1. HTML e texto montavam a lista de prioridades por caminhos independentes.
test('diário: nem HTML nem texto têm Prioridades — a alta mora no topo das duas superfícies', () => {
  const data = { ...dailyData(), overdraftInUse: [{ name: 'Conta Corrente A', balance: -50000, tier: 'atencao', pct: 0.5, limit: 100000 }] };
  const doc = buildPeriodEmailDocument({ data, theme, variant: 'daily' });
  assert.doesNotMatch(doc.text, /(^|\n)Prioridades(\n|$)/);
  assert.ok(!doc.html.includes('>Prioridades<'));
  assert.match(doc.text, /\+50% vs ontem \(\+R\$\s50,00\)\./);
  assert.match(doc.html, /\+50% vs ontem \(\+R\$\s*50,00\)/);
});

test('delta positivo é assinado, como o negativo', () => {
  const doc = buildPeriodEmailDocument({ data: dailyData(), theme, variant: 'daily' });
  assert.ok(doc.text.includes(`+50% vs ontem (+${fmt(5000)}).`));
});

// A primeira rodada real da reconciliação em fixture sintético devolveu 2085 anomalias e o
// e-mail diário renderizou 2085 linhas, uma por anomalia. Lista que ninguém lê
// é o mesmo que lista nenhuma — e ainda esconde o achado verdadeiro no meio.
test('Integridade da importação: a seção só existe quando há divergência', () => {
  const anomaly = {
    accountName: 'Conta C', type: 'misplaced',
    localDate: '2026-09-01', externalDate: '2026-08-20', externalId: 'ext-1',
  };

  // Estados sem nada a fazer não rendem seção: linha diária dizendo "tudo bem"
  // treina o olho a pular o bloco no dia em que ele importa.
  assert.equal(_hasImportIntegrityFindings(undefined), false);
  assert.equal(_hasImportIntegrityFindings({ status: 'ok' }), false);
  assert.equal(_hasImportIntegrityFindings({ status: 'unavailable' }), false);
  assert.equal(_hasImportIntegrityFindings({ status: 'divergent', anomalies: [] }), false);
  assert.equal(_hasImportIntegrityFindings({ status: 'divergent', anomalies: [anomaly] }), true);

  // Com divergência, a lista tem teto e diz quantas ficaram de fora.
  const muitas = Array.from({ length: 2085 }, (_, i) => ({ ...anomaly, externalId: `ext-${i}` }));
  const linhas = _importIntegrityLines({ status: 'divergent', anomalies: muitas });
  assert.equal(linhas.length, IMPORT_INTEGRITY_MAX_LINES + 1);
  assert.match(linhas.at(-1), /e mais 2075/);

  const poucas = _importIntegrityLines({ status: 'divergent', anomalies: muitas.slice(0, 3) });
  assert.equal(poucas.length, 3);
  assert.ok(!poucas.some(l => /e mais/.test(l)));
});

test('semanal: pilar de piso sem aporte agendado não veste "ok" (0% de 0%)', () => {
  const data = weeklyData();
  data.big4Snapshot = {
    ...data.big4Snapshot,
    investment: { pct: 0, target: 0, amount: 0, ok: true, targetKind: 'amount', targetAmount: 0 },
    savings: { pct: 0, target: 0, amount: 0, ok: true, targetKind: 'amount', targetAmount: 0 },
  };
  const document = buildPeriodEmailDocument({ data, theme, variant: 'weekly' });
  const big4 = document.html.slice(document.html.indexOf('Plano Consciente'), document.html.indexOf('Destino da despesa'));
  assert.equal((big4.match(/> Sem aporte agendado</g) || []).length, 2);
  assert.doesNotMatch(big4, /0%<span[^>]*> \/ 0%/, 'sem "0% / 0%"');
  assert.match(document.text, /Investimentos: Sem aporte agendado — R\$\s0,00/);
  assert.match(document.text, /Reserva: Sem aporte agendado — R\$\s0,00/);
});

test('período: variação negativa usa o menos tipográfico no hero e no texto', () => {
  const document = buildPeriodEmailDocument({ data: weeklyData(), theme, variant: 'weekly' });
  assert.ok(document.html.includes('−20% vs sem. anterior'), 'hero com U+2212');
  assert.doesNotMatch(document.html, /-20%/);
  assert.match(document.text, /^−20% vs sem\. anterior/m);
});

test('semanal: os dois destinos ficam numa lista só, no fim', () => {
  const document = buildPeriodEmailDocument({ data: weeklyData(), theme, variant: 'weekly', publicUrl: 'https://a.example' });
  const first = document.html.indexOf('Abrir Relatórios');
  const second = document.html.indexOf('Ver transações da semana');
  const between = document.html.slice(first, second);
  assert.ok(first > 0 && second > first);
  assert.doesNotMatch(between, /<\/td><\/tr><tr><td style="padding:22px/, 'sem virar dois blocos da folha');
});

// fetchWeeklyReportData soma [endDate − 7, endDate): o fim é EXCLUSIVO. O e-mail de
// domingo 13/09/2026 somava 06/09 a 12/09 e anunciava "06/09–13/09" — o período
// nomeado não era o período somado.
test('semanal: o período impresso é o intervalo somado, com o último dia incluído', () => {
  const document = buildPeriodEmailDocument({
    data: { ...weeklyData(), startDate: '2026-09-06', endDate: '2026-09-13' }, theme, variant: 'weekly',
  });
  assert.equal(document.subject, 'Resumo semanal — 06/09–12/09');
  assert.ok(document.html.includes('06/09/2026–12/09/2026'));
  assert.ok(!document.html.includes('13/09/2026'));
});

// ─── Leitura da semana (LLM) ─────────────────────────────────────────────────

test('semanal: Leitura da semana aparece no HTML e no texto, logo depois do resultado', () => {
  const data = { ...weeklyData(), reading: 'Semana puxada por <Supermercado> & cia.' };
  const document = buildPeriodEmailDocument({ data, theme, variant: 'weekly', publicUrl: 'https://a.example' });
  assert.match(document.html, /Leitura da semana/);
  assert.match(document.html, /Semana puxada por &lt;Supermercado&gt; &amp; cia\./, 'texto do LLM entra escapado');
  assert.doesNotMatch(document.html, /<Supermercado>/);
  assert.ok(document.html.indexOf('Leitura da semana') < document.html.indexOf('Plano Consciente'));
  const text = document.text;
  assert.ok(text.indexOf('Resultado') < text.indexOf('Leitura da semana'));
  assert.ok(text.indexOf('Leitura da semana') < text.indexOf('Plano Consciente'));
  assert.match(text, /Semana puxada por <Supermercado> & cia\./, 'a versão texto não escapa HTML');
});

test('semanal: sem leitura, a seção não existe em nenhuma superfície', () => {
  const document = buildPeriodEmailDocument({ data: weeklyData(), theme, variant: 'weekly', publicUrl: 'https://a.example' });
  assert.doesNotMatch(document.html, /Leitura da semana/);
  assert.doesNotMatch(document.text, /Leitura da semana/);
});

test('diário: leitura no payload não vira seção — o bloco é do semanal', () => {
  const document = buildPeriodEmailDocument({
    data: { ...dailyData(), reading: 'x' }, theme, variant: 'daily', publicUrl: 'https://a.example',
  });
  assert.doesNotMatch(document.html + document.text, /Leitura da semana/);
});

test('fatos da leitura: as linhas do e-mail, sem a própria leitura', () => {
  const data = { ...weeklyData(), reading: 'texto antigo' };
  const facts = weeklyReadingFacts(data);
  const text = buildPeriodEmailDocument({ data: weeklyData(), theme, variant: 'weekly', publicUrl: 'https://a.example' }).text;
  for (const line of ['Gasto da semana', 'Plano Consciente', 'Maiores categorias', 'Maiores transações']) {
    assert.match(facts, new RegExp(line));
  }
  assert.match(facts, /31\/05\/2026–05\/06\/2026/, 'período com o último dia inclusivo, como o cabeçalho');
  assert.doesNotMatch(facts, /texto antigo/);
  assert.ok(text.includes('Gasto da semana: R$\u00a0800,00'), 'sanidade: mesma linha no texto do e-mail');
  assert.ok(facts.includes('Gasto da semana: R$\u00a0800,00'));
});

test('fatos da leitura: Compras fora do padrão só da semana, endDate exclusivo', () => {
  const base = weeklyData();
  const outlier = (date, description) => ({ date, description, amount: 90000, category: 'Lazer', median: 15000 });
  const facts = weeklyReadingFacts({
    ...base,
    outliers: [outlier('2026-05-30', 'Antes'), outlier('2026-05-31', 'Primeiro dia'),
      outlier('2026-06-05', 'Último dia'), outlier('2026-06-06', 'Fim exclusivo')],
  });
  assert.match(facts, /Compras fora do padrão/);
  assert.match(facts, /31\/05 — Primeiro dia: R\$\u00a0900,00 em Lazer \(mediana da categoria: R\$\u00a0150,00\)/);
  assert.match(facts, /Último dia/);
  assert.doesNotMatch(facts, /Antes|Fim exclusivo/);
  assert.doesNotMatch(weeklyReadingFacts({ ...base, outliers: [outlier('2026-05-01', 'Velha')] }),
    /Compras fora do padrão/, 'sem compra na semana, sem seção');
});

test('fatos da leitura: folga até o salário — teto diário só com folga; sem folga, o que falta', () => {
  const base = weeklyData();
  const folga = { mode: 'tracking', until: '2026-06-30', untilSalary: true, salaryOverdue: false, daysRemaining: 25 };
  const positive = weeklyReadingFacts({ ...base, dailyBudget: { ...folga, available: 120000, perDay: 4800 } })
    .replace(/ /g, ' ');
  assert.match(positive, /R\$ 48,00\/dia pelos próximos 25 dias \(R\$ 1\.200,00 até o salário, em 30\/06; não conta receita a receber nem cheque especial\)/);
  const negative = weeklyReadingFacts({ ...base, dailyBudget: { ...folga, available: -50000, perDay: null } })
    .replace(/ /g, ' ');
  assert.match(negative, /Sem folga até o salário, em 30\/06: faltam R\$ 500,00 no saldo bancário/);
  assert.doesNotMatch(negative, /\/dia/);
  const semSalario = weeklyReadingFacts({ ...base,
    dailyBudget: { ...folga, untilSalary: false, until: '2026-08-04', available: -50000, perDay: null } });
  assert.match(semSalario, /Sem folga até 04\/08, sem salário agendado antes/);
  assert.doesNotMatch(weeklyReadingFacts({ ...base, dailyBudget: null }), /Folga diária/);
  // Envelope não entra por aqui: `available` é booleano, a folga dele é a do pool.
  assert.doesNotMatch(weeklyReadingFacts({ ...base,
    dailyBudget: { mode: 'envelope', available: true, perDay: 1000, daysRemaining: 3 } }), /Folga diária/);
});

test('fatos da leitura: trazem o "puxado por" do topo do e-mail', () => {
  // weeklyData: Supermercado +R$ 100,00, Cinema −R$ 50,00 ⇒ a alta é Supermercado.
  assert.match(weeklyReadingFacts(weeklyData()), /Maior alta vs semana anterior: Supermercado \(\+R\$\u00a0100,00\)/);
  const semAlta = { ...weeklyData(), prev: { byName: { Supermercado: 90000, Cinema: 90000 } } };
  assert.doesNotMatch(weeklyReadingFacts(semAlta), /Maior alta/, 'nenhuma categoria subiu, nenhuma linha');
});

test('semanal: "R$" da leitura não se separa do valor na quebra de linha', () => {
  const data = { ...weeklyData(), reading: 'Semana de R$ 800,00.' };
  const { html } = buildPeriodEmailDocument({ data, theme, variant: 'weekly', publicUrl: 'https://a.example' });
  assert.match(html, /Semana de R\$(\u00a0|&nbsp;)800,00\./);
});

test('fatos da leitura: agenda com atrasados e a próxima receita do mês', () => {
  const facts = weeklyReadingFacts({
    ...weeklyData(),
    overdueSchedules: [{ name: 'Internet', amount: -9990, dueDate: '2026-06-03', daysLate: 3 }],
    nextIncome: { name: 'Salário', amount: 1200000, date: '2026-06-25' },
  });
  assert.match(facts, /Agenda:/);
  assert.match(facts, /Atrasado: Internet — −R\$ 99,90, venceu em 03\/06/);
  assert.match(facts, /Próxima receita agendada: Salário — R\$ 12\.000,00 em 25\/06/);
  assert.doesNotMatch(weeklyReadingFacts(weeklyData()), /Agenda:/, 'sem atrasado nem receita, sem seção');
});

test('resumo de período preserva a dívida de cartão sem dados coletados', () => {
  const html = buildDaily({ accountBalances: [
    { name: 'Conta Corrente', balance: 150000 },
    { name: 'Cartão Visa B', balance: -720035, isCreditCard: true, cardNumbers: {
      currentBill: { amount: 904595, due: '2026-11-05', closing: '2026-10-29', source: 'estimated' },
      used: { amount: 1033356 },
      available: { amount: 226644, stale: false, collectedAt: '2026-11-04T02:29:00.000Z' },
      reconciliation: null,
    } },
    { name: 'Cartão Manual', balance: -639117, isCreditCard: true,
      cardNumbers: { currentBill: null, used: null, available: null, reconciliation: null } },
  ] });
  assert.ok(html.includes(fmt(904595)), 'fatura do cartão com dados');
  assert.ok(html.includes(fmt(639117)), 'dívida do razão aparece no resumo de saldos');
  assert.ok(html.includes('sem fatura nem limite coletados'));
});

test('fatos da leitura: salário no mês seguinte traz a parte do mês na folga', () => {
  const folga = { mode: 'tracking', asOf: '2026-10-27', until: '2026-11-25', untilSalary: true, salaryOverdue: false,
    daysRemaining: 29, available: 290000, perDay: 10000 };
  const facts = weeklyReadingFacts({ ...weeklyData(), dailyBudget: folga }).replace(/\u00a0/g, ' ');
  assert.match(facts, /R\$ 100,00\/dia pelos próximos 29 dias \(R\$ 2\.900,00 até o salário, em 25\/11; R\$ 500,00 até 31\/10 e R\$ 2\.400,00 reservados até o salário;/);
  const noMes = weeklyReadingFacts({ ...weeklyData(),
    dailyBudget: { ...folga, asOf: '2026-10-12', until: '2026-10-25', daysRemaining: 13, available: 130000 } });
  assert.doesNotMatch(noMes, /reservados/);
});

// ─── Selo de aumento do salário base ─────────────────────────────────────────

const RAISE = Object.freeze({
  month: '2026-09', from: 1000000, to: 1050000, ratio: 0.05, diff: 50000, previousMonth: '2026-08',
});

test('buildPeriodEmailHtml: diário mostra o selo dourado de aumento antes do hero', () => {
  const html = buildDaily({ raise: RAISE });
  assert.ok(html.includes('Aumento!'), 'selo presente');
  assert.ok(html.includes('+5,0%'), 'percentual do selo com uma casa');
  assert.ok(html.includes(`${fmt(RAISE.from)} → ${fmt(RAISE.to)}`), 'frase mostra de → para');
  assert.ok(html.includes(fmt(RAISE.diff)), 'frase mostra a diferença em BRL');
  assert.ok(html.includes(`background:${theme.raise.bg}`), 'dourado do selo');
  assert.ok(html.indexOf('Aumento!') < html.indexOf('Gasto de hoje'), 'perto do topo, antes do hero');
});

test('buildPeriodEmailHtml: semanal mostra o selo quando a semana tem o crédito com aumento', () => {
  const html = buildWeekly({ data: { ...weeklyData(), raise: RAISE } });
  assert.ok(html.includes('Aumento!'));
  assert.ok(html.indexOf('Aumento!') < html.indexOf('Gasto da semana'));
});

test('buildPeriodEmailHtml: sem aumento, nenhum dos dois períodos mostra o selo', () => {
  assert.doesNotMatch(buildDaily(), /Aumento!/);
  assert.doesNotMatch(buildWeekly(), /Aumento!/);
});

test('weekly: conta positiva na lista não vira uso de cheque especial nos fatos', () => {
  const facts = weeklyReadingFacts({ ...weeklyData(), overdraftAtStart: [],
    overdraftInUse: [{ name: 'Conta Corrente A', balance: 100000, tier: 'critico', pct: 0, limit: 100000 }] });

  assert.doesNotMatch(facts, /Cheque especial/);
});
