// @ts-check
'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n.js');
const {
  buildAlertNotification, buildAlertNotifications, buildNewTxnsNotification,
  buildServerVersionNotification,
} = require('../integrations/notify.js');
const { buildMacroAlerts } = require('../actual/indicadores.js');
const { buildPushPayload, fitPushBody } = require('../integrations/webpush/index.js');
const { _alertTimestamp, _localizedFailureLines, _localizedMissedReportLines } = require('../orchestration/pipeline.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const en = createLocaleContext('en');
const pt = createLocaleContext('pt-BR');
const ALERTS = {
  overdueSchedules: [{ name: 'Aluguel', daysLate: 3, amount: -120000 }],
  overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: 0.85, balance: -1000000, limit: 1200000 }],
  revolvingCards: [{ id: 'visa', name: 'Cartão Visa A', amount: 777700, dueDate: '2026-09-04', billId: 'set' }],
  closedBillCards: [{ name: 'Cartão Visa A', amount: 777700, payBy: '2026-09-10', estimated: true }],
  negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
  atypicalTxns: [{ category: 'Restaurantes', amount: 50000, ratio: 4.17 }],
  staleDebts: [{ rotulo: 'Empréstimo B', lastEntryDate: '2026-07-25', daysSince: 53 }],
  payslipCredits: [{ month: '2026-09', tipo: 'mensal', status: 'missing', credit: null, difference: null }],
};
const txns = [
  { id: 'a', account: 'Conta B', amount: -3290, notes: 'Uber', date: '2026-08-10' },
  { id: 'b', account: 'Conta B', amount: -1850, notes: 'Padaria', date: '2026-08-10' },
];

test('alert labels, titles and lines follow the English context', () => {
  const out = buildAlertNotifications(ALERTS, en);
  const byType = Object.fromEntries(out.map(n => [n.type, n]));
  assert.equal(byType.overdue.title, '🔴 Overdue bill');
  assert.equal(byType.overdraft.title, '🚨 Critical overdraft');
  assert.equal(byType.revolving.title, '💳 Unpaid card bill');
  assert.equal(byType['closed-bill'].title, '💳 Closed card bill');
  assert.equal(byType.negative.title, '🔴 Negative balance');
  assert.equal(byType.atypical.title, '⚠️ Unusual purchase');
  assert.equal(byType['stale-debt'].title, '⏳ Outdated debt');
  assert.equal(byType.holerite.title, '🧾 Payslip credit');
  assert.match(byType.holerite.body, /^Payslip Sep\/26: credit missing$/);

  const single = buildAlertNotification({ overdueSchedules: ALERTS.overdueSchedules }, en);
  assert.equal(single.title, '🔴 Overdue bill');
  assert.equal(single.body, 'Aluguel — R$\u00A01,200.00 · 3d');
  assert.equal(single.path, '/');

  const aggregate = buildAlertNotification(ALERTS, en);
  assert.equal(aggregate.title, '🚨 8 alerts');
  assert.equal(aggregate.path, '/');
  assert.match(aggregate.body, /overdue 3d/);
  assert.match(aggregate.body, /overdraft/);
  assert.match(aggregate.body, /overdue/);
  assert.match(byType.revolving.body, /due Sep 4/);
  assert.match(aggregate.body, /by Sep 10/);
  assert.match(aggregate.body, /no entry since Jul 25/);
  assert.match(byType['stale-debt'].body, /no entry for 53 days/);
  for (const n of out) {
    for (const line of n.body.split('\n')) {
      assert.ok([...line].length <= 38, `linha inglesa passou do teto: ${line}`);
    }
  }
});

test('new transactions, discreet mode and version notification follow the English context', () => {
  const one = buildNewTxnsNotification([txns[0]], { context: en });
  assert.equal(one?.title, 'Uber -R$\u00A032.90');
  assert.equal(one?.body, 'Conta B');

  const usd = buildNewTxnsNotification([{ ...txns[0], account: 'Cartão Dólar USD', amount: -10000 }], { context: en });
  assert.equal(usd?.title, 'Uber -$100.00', 'USD mantém o formato en-US nos dois idiomas');

  const many = buildNewTxnsNotification(txns, { context: en });
  assert.equal(many?.title, '-R$\u00A051.40 · 2 transactions');
  assert.equal(many?.body, 'Uber -R$\u00A032.90 · Conta B\nPadaria -R$\u00A018.50 · Conta B');

  const discreet = buildNewTxnsNotification(txns, { detail: 'discreet', context: en });
  assert.equal(discreet?.title, '2 new transactions');
  assert.equal(discreet?.body, 'Tap to view');

  const hidden = buildNewTxnsNotification([...txns,
    { id: 'c', account: 'Conta B', amount: -500, notes: 'Café', date: '2026-08-10' },
    { id: 'd', account: 'Conta B', amount: -600, notes: 'Pão', date: '2026-08-10' },
    { id: 'e', account: 'Conta B', amount: -700, notes: 'Leite', date: '2026-08-10' },
  ], { context: en });
  assert.match(String(hidden?.body), /and 2 more$/);

  assert.equal(buildAlertNotification({}, en).title, '🚨 0 alerts');

  assert.deepEqual(buildServerVersionNotification('2.151.0', { context: en }), {
    title: 'Updated to v2.151.0',
    body: 'Reload the app to update.',
    path: '/sobre',
    tag: 'actualplus-version',
  });
});

test('macro alerts use structured facts instead of the Portuguese sentence', () => {
  const macro = buildMacroAlerts(/** @type {any} */ ({ series: {
    selic: { value: 13.75, prevValue: 14, since: '2026-09-17' },
    dolar: { value: 5.3, prevValue: 5.0, refDate: '2026-09-18', alertRef: 5.3, alertFrom: 5.0, alertRefDate: '2026-09-18' },
    ipca12: { value: 4.6, prevValue: 4.4, firstSeen: '2026-09-18' },
  } }), { today: '2026-09-18' });
  const out = buildAlertNotifications({ macroAlerts: macro }, en);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, '📈 Market indicators');
  assert.equal(out[0].body, [
    'Selic 13.75% p.a. (−0.25 p.p.)',
    'IPCA 12m at 4.60% (cap 4.5%)',
    'Dollar R$ 5.30 (+6.0% vs last alert)',
  ].join('\n'));
  assert.equal(buildAlertNotification({ macroAlerts: [macro[1]] }, en).body, 'IPCA 12m at 4.60% (cap 4.5%)');
  assert.equal(buildAlertNotification({ macroAlerts: [macro[2]] }, en).body, 'Dollar R$ 5.30 (+6.0% vs last alert)');
});

test('without a context the builders keep the legacy pt-BR strings', () => {
  const out = buildAlertNotifications(ALERTS);
  assert.equal(out[0].title, '🔴 Conta atrasada');
  assert.equal(out[1].title, '🚨 Cheque especial crítico');
  assert.equal(buildAlertNotification({ overdueSchedules: ALERTS.overdueSchedules }).body, 'Aluguel — R$ 1.200,00 · 3d');
  assert.equal(buildNewTxnsNotification(txns).title, '-R$ 51,40 · 2 transações');
  assert.equal(buildServerVersionNotification('2.151.0').body, 'Recarregue o app para atualizar.');
  assert.equal(buildAlertNotification({ overdueSchedules: ALERTS.overdueSchedules }, pt).body, 'Aluguel — R$ 1.200,00 · 3d');
});

test('pct ausente preserva a linha legada do cheque especial', () => {
  const ctx = { overdraftAccounts: [{ name: 'Conta A', tier: 'critico', pct: null, balance: -5000, limit: 0 }] };
  assert.equal(buildAlertNotification(ctx).body, 'Conta A: R$ 50,00 usados');
  assert.equal(buildAlertNotification(ALERTS).body.split('\n')[1], '🚨 Conta A: cheque especial em 85%');
});

test('macro pt-BR mantém o arredondamento histórico', () => {
  const macro = buildMacroAlerts(/** @type {any} */ ({ series: { ipca12: { value: 4.555, prevValue: 4.4, firstSeen: '2026-09-18' } } }), { today: '2026-09-18' });
  assert.equal(buildAlertNotification({ macroAlerts: macro }, pt).body, 'IPCA 12m em 4,55% (teto 4,5%)');
});

test('contexto dos alertas acompanha a troca de idioma sem reiniciar', () => {
  const config = require('../config/config.js');
  const { _alertContext } = require('../orchestration/pipeline.js');
  const previous = config.localization.locale;
  try {
    config.localization.locale = 'pt-BR';
    const ptContext = _alertContext();
    config.localization.locale = 'en';
    const enContext = _alertContext();
    assert.equal(ptContext.locale, 'pt-BR');
    assert.equal(enContext.locale, 'en');
    assert.notEqual(
      ptContext.t('notifications:errors.autoRepairFailed.title'),
      enContext.t('notifications:errors.autoRepairFailed.title'),
    );
  } finally {
    config.localization.locale = previous;
  }
});

test('alertas operacionais: detalhes e carimbo seguem o idioma capturado', () => {
  assert.deepEqual(_localizedFailureLines([{ name: 'Banco', error: null }], en), ['• Banco — unknown error']);
  assert.deepEqual(_localizedFailureLines([{ name: 'Banco', error: 'falhou' }], en), ['• Banco — falhou']);
  assert.deepEqual(_localizedFailureLines([{ name: 'Banco', error: null }], pt), ['• Banco — erro desconhecido']);
  assert.match(_alertTimestamp(en), /(AM|PM)/);
  assert.match(_alertTimestamp(pt), /\d{2}\/\d{2}\/\d{4}/);
});

test('alertas operacionais: relatórios perdidos usam nome e data do idioma', () => {
  const missed = [{ key: 'lastMorningBriefing', missedDays: 2, lastSent: '2026-08-03' },
    { key: 'lastDailyEmail', missedDays: 1, lastSent: '2026-08-04' }];
  assert.deepEqual(_localizedMissedReportLines(missed, en), [
    '• daily agenda — 2 days without sending (last: Aug 3)',
    '• daily summary — 1 day without sending (last: Aug 4)',
  ]);
  assert.deepEqual(_localizedMissedReportLines(missed, pt), [
    '• agenda do dia — 2 dias sem envio (último: 03/08)',
    '• resumo diário — 1 dia sem envio (último: 04/08)',
  ]);
});

test('o corte de 256 caracteres usa o sufixo do idioma', () => {
  const many = Array.from({ length: 38 }, (_, index) => ({
    name: `Conta ${index + 1}`, daysLate: 3, amount: -120000,
  }));
  const aggregate = buildAlertNotification({ overdueSchedules: many }, en);
  assert.match(aggregate.body, /and \d+ more$/);
  assert.doesNotMatch(aggregate.body, /e mais/);

  const perType = buildAlertNotifications({ overdueSchedules: many }, en)[0];
  const payload = buildPushPayload({ title: perType.title, body: perType.body }, {
    publicUrl: '', more: count => `and ${count} more`,
  });
  assert.match(payload.body, /and \d+ more$/);
  assert.equal(fitPushBody('linha\n'.repeat(100), count => `and ${count} more`).endsWith('more'), true);
});
