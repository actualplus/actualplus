// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const M = require('../web/sobre-model');

const NOW = new Date('2026-08-12T16:00:00-03:00');
const ago = ms => new Date(NOW.getTime() - ms).toISOString();
const H = 3600000;

function contexts() {
  return {
    en: M.createForLocale(createLocaleContext('en')),
    pt: M.createForLocale(createLocaleContext('pt-BR')),
  };
}

const DIAG = {
  abServerUrl: 'https://actual.example.com',
  actualProbe: { ok: true, ms: 912, at: ago(10 * 60000) },
  lastPluggyImport: ago(2 * H),
  lastOpenFinanceExtract: '2026-08',
  llmFailureCount: 0,
  budgetName: 'Casa',
  budgetMode: 'envelope',
  ...Object.fromEntries(M.EMAILS.map(e => [e.field, ago(H)])),
};

test('Sobre: rótulos dos e-mails e tempo relativo seguem o idioma', () => {
  const { en, pt } = contexts();
  assert.deepEqual(en.EMAILS.map(e => e.label), [
    'Daily agenda', 'Daily summary', 'Weekly summary', 'Monthly executive',
    'Conscious Spending Plan', 'Budgeted vs actual', 'Budget and projection', 'Annual review',
  ]);
  assert.deepEqual(pt.EMAILS.map(e => e.label), [
    'Agenda do dia', 'Resumo diário', 'Resumo semanal', 'Executivo mensal',
    'Plano Consciente', 'Orçado vs Realizado', 'Orçamento e projeção', 'Revisão anual',
  ]);
  assert.deepEqual(en.fmtRel(ago(20 * 1000), NOW), { text: 'just now', dim: '' });
  assert.deepEqual(en.fmtRel(ago(5 * 60000), NOW), { text: '5 min ago', dim: '', title: '15:55' });
  assert.equal(en.fmtRel('2026-08-12T07:04:00-03:00', NOW).text, 'today at 07:04');
  assert.equal(en.fmtRel('2026-08-11T22:02:00-03:00', NOW).text, 'yesterday at 22:02');
  assert.equal(en.fmtRel('2026-07-31T10:00:00-03:00', NOW).text, '12 days ago');
  assert.equal(en.fmtRel('2026-07-31T10:00:00-03:00', NOW).dim, '');
  assert.match(en.fmtRel('2026-07-31T10:00:00-03:00', NOW).title, /Jul 31/);
  assert.equal(pt.fmtRel('2026-07-31T10:00:00-03:00', NOW).text, 'há 12 dias');
});

test('Sobre: Open Finance, IA e latência mudam apresentação, não o estado', () => {
  const { en, pt } = contexts();
  assert.deepEqual(en.fmtOpenFinance('2026-08', NOW), { text: 'this month', dim: '', title: 'August 2026', level: 'ok' });
  assert.deepEqual(pt.fmtOpenFinance('2026-08', NOW), { text: 'este mês', dim: '', title: 'agosto de 2026', level: 'ok' });
  assert.deepEqual(en.fmtOpenFinance('2026-05', NOW), { text: '3 months ago', dim: '', title: 'May 2026', level: 'bad' });
  assert.deepEqual(pt.fmtOpenFinance('2026-05', NOW), { text: '3 meses atrás', dim: '', title: 'maio de 2026', level: 'bad' });
  assert.deepEqual(en.llmStatus({ llmFailureCount: 1 }), { text: 'degraded', dim: '(1 failure)', level: 'warn' });
  assert.deepEqual(pt.llmStatus({ llmFailureCount: 1 }), { text: 'degradado', dim: '(1 falha)', level: 'warn' });
  assert.equal(en.llmStatus({ llmFailureCount: 2 }).dim, '(2 failures)');
  assert.equal(en.fmtLatency(1234), '1.2 s');
  assert.equal(pt.fmtLatency(1234), '1,2 s');
  assert.equal(en.fmtUptime(90000), '1d 1h');
  assert.equal(en.fmtDuration(60000), '1 min');
  assert.equal(en.fmtDuration(5400000), '1.5 h');
});

test('Sobre: agenda e sincronização leve são localizadas a partir dos mesmos índices', () => {
  const { en, pt } = contexts();
  const planEn = en.windowPlan([22, 7, 13, 19], '2026-08-12T19:00:00-03:00', NOW);
  const planPt = pt.windowPlan([22, 7, 13, 19], '2026-08-12T19:00:00-03:00', NOW);
  assert.deepEqual(planEn.map(w => w.short), ['Daily agenda', 'Alerts', 'Alerts', 'Daily summary']);
  assert.deepEqual(planPt.map(w => w.short), ['Agenda do dia', 'Alertas', 'Alertas', 'Resumo diário']);
  assert.equal(planEn[2].inText, 'in 3h 0min');
  assert.equal(planPt[2].inText, 'em 3h 0min');
  assert.match(planEn[0].long, /^Statement import from Actual Budget → Daily agenda/);
  assert.match(planPt[0].long, /^Importação do extrato do Actual Budget → Agenda do dia/);
  const lightEn = en.lightSyncNote([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  const lightPt = pt.lightSyncNote([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.match(lightEn.short, /^Quick updates: 8h–18h$/);
  assert.match(lightPt.short, /^Atualizações rápidas: 8h–18h$/);
  assert.doesNotMatch(lightEn.long, /transação|sincroniza/);
});

test('Sobre: faixa de estado localiza serviços e frases sem mudar o pior nível', () => {
  const { en, pt } = contexts();
  const a = en.systemState(DIAG, NOW);
  const b = pt.systemState(DIAG, NOW);
  assert.deepEqual(a.services.map(s => s.label), ['Actual', 'Pluggy', 'Emails', 'AI', 'Open Finance']);
  assert.deepEqual(b.services.map(s => s.label), ['Actual', 'Pluggy', 'E-mails', 'IA', 'Open Finance']);
  assert.equal(a.services.find(s => s.id === 'emails').text, '8 of 8 up to date');
  assert.equal(b.services.find(s => s.id === 'emails').text, '8 de 8 em dia');
  assert.equal(a.services.find(s => s.id === 'actual').text, 'connected · 912 ms');
  assert.equal(b.services.find(s => s.id === 'actual').text, 'conectado · 912 ms');
  assert.equal(a.level, b.level);
  assert.equal(a.services.find(s => s.id === 'pluggy').text, 'last import: today at 14:00');
  assert.equal(b.services.find(s => s.id === 'pluggy').text, 'última importação hoje 14:00');
  assert.equal(en.budgetLine(DIAG), 'Casa · Envelope');
  assert.deepEqual(en.sdkLine({ abApiVersion: '26.9.0', abServerVersion: '26.9.1', sdkCompat: false }),
    { text: '26.9.0 × 26.9.1 · incompatible', level: 'bad' });
  assert.deepEqual(pt.sdkLine({ abApiVersion: '26.9.0', abServerVersion: '26.9.1', sdkCompat: false }),
    { text: '26.9.0 × 26.9.1 · incompatíveis', level: 'bad' });
});

test('Sobre: desempenho localiza telas, aparelho e fatos', () => {
  const { en, pt } = contexts();
  const telemetry = {
    server: [{ route: '/api/dashboard', p50Ms: 120 }, { route: '/api/insights/fora-do-padrao', p50Ms: 220 }],
    days: [{}, {}, {}],
    devices: {
      iphone: {
        routes: [{ route: '/api/dashboard', p50Ms: 180, cacheHitPct: 40, n: 3 }],
        net: { p50Ms: 90, p95Ms: 150 }, newConnPct: 25, protocols: { h2: 3 },
        probe: { n: 2, newConnPct: 50, connect: { p50Ms: 60 } },
        paint: { cache: { p50Ms: 80, p95Ms: 110 }, net: { p50Ms: 200, p95Ms: 260 } },
        reach: { outages: 1, outageMs: 120000, maxOutageMs: 90000 },
      },
    },
  };
  const a = en.performanceView(telemetry, 'iphone');
  const b = pt.performanceView(telemetry, 'iphone');
  assert.equal(a.period, 'over the last 3 days');
  assert.equal(b.period, 'dos últimos 3 dias');
  assert.equal(a.deviceLabel, 'iPhone');
  assert.equal(b.deviceLabel, 'iPhone');
  assert.equal(a.rows[0].label, 'Dashboard');
  assert.equal(a.rows[1].label, 'Insights · atypical purchases');
  assert.equal(b.rows[1].label, 'Insights · fora do padrão');
  assert.deepEqual(a.facts.map(f => f.label).slice(0, 3),
    ['Network, round trip (median)', 'Requests with a new connection', 'Protocol']);
  assert.deepEqual(b.facts.map(f => f.label).slice(0, 3),
    ['Rede, ida e volta (mediana)', 'Pedidos com conexão nova', 'Protocolo']);
  assert.equal(a.facts.find(f => f.label === 'Server unreachable').value, '1 time · 2 min total · longest 2 min');
  assert.equal(en.performanceView({ ...telemetry, days: [] }, 'iphone').period, 'over the last 0 days');
  assert.equal(pt.performanceView({ ...telemetry, days: [] }, 'iphone').period, 'dos últimos 0 dias');
  assert.equal(en.routeLabel('/api/transacoes'), 'Transactions');
  assert.equal(en.routeLabel('/api/insights/recorrencias · outro mês'), 'Insights · recurring (other months)');
});

test('Sobre: a dica da última importação explica o que é o Passport', () => {
  const en = createLocaleContext('en');
  const pt = createLocaleContext('pt-BR');
  assert.match(pt.t('sobre:home.lastPluggyHint'), /Passport/);
  assert.match(pt.t('sobre:home.lastPluggyHint'), /passport\.pluggy\.ai|portal da Pluggy/);
  assert.match(en.t('sobre:home.lastPluggyHint'), /Passport/);
  assert.match(en.t('sobre:home.lastPluggyHint'), /passport\.pluggy\.ai|Pluggy portal/);
});

test('Sobre: a confirmação de revogação avisa que aparelho offline pode manter dados guardados', () => {
  const en = createLocaleContext('en');
  const pt = createLocaleContext('pt-BR');
  assert.match(pt.t('sobre:session.confirmBody'), /offline/i);
  assert.match(pt.t('sobre:session.confirmBody'), /dados guardados/i);
  assert.match(pt.t('sobre:session.hint'), /offline/i);
  assert.match(pt.t('sobre:session.hint'), /dados guardados/i);
  assert.match(en.t('sobre:session.confirmBody'), /offline/i);
  assert.match(en.t('sobre:session.confirmBody'), /stored on it|cached data/i);
  assert.match(en.t('sobre:session.hint'), /offline/i);
  assert.match(en.t('sobre:session.hint'), /stored data/i);
});

test('Sobre: exportação sem contexto continua em pt-BR', () => {
  assert.equal(M.EMAILS[0].label, 'Agenda do dia');
  assert.equal(M.fmtRel(ago(20 * 1000), NOW).text, 'agora mesmo');
  assert.equal(M.systemState(DIAG, NOW).services.find(s => s.id === 'emails').text, '8 de 8 em dia');
  assert.equal(M.routeLabel('/api/transacoes'), 'Transações');
});
