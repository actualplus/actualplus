'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  isFirstBusinessDayOfMonth,
  isFirstCalendarDayOfMonth,
  wantsChannel,
  dueReportPeriod, initPeriodicEmails, markReportPeriodSent,
  shouldSendMorningBriefing,
  markMorningBriefingSent,
  markWeeklyReportSent,
  shouldSendDailyEmail,
  markDailyEmailSent,
  isBankQuietHours,
  isLlmBackingOff,
  isProviderBackingOff, markProviderFailure, markProviderSuccess,
  shouldSendFatalErrorAlert,
  isCrashStorm,
  parseMonthlyOf,
  markPluggySyncSuccess,
  markPluggyConnectionFailure,
  markBudgetDownloadRun,
  markBudgetDownloadFailure,
} = require('../lib/gates.js');
const config = require('../config/config.js');
const state  = require('../lib/state.js');

const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// --- isFirstBusinessDayOfMonth ---

test('isFirstBusinessDay: Jan 1 2026 is holiday (new year)', () => {
  assert.equal(isFirstBusinessDayOfMonth(new Date('2026-01-01T12:00:00')), false);
});

test('isFirstBusinessDay: Jan 2 2026 is Friday, first business day', () => {
  assert.ok(isFirstBusinessDayOfMonth(new Date('2026-01-02T12:00:00')));
});

test('isFirstBusinessDay: May 1 is holiday (labour day)', () => {
  assert.equal(isFirstBusinessDayOfMonth(new Date('2026-05-01T12:00:00')), false);
});

test('isFirstBusinessDay: June 1 2026 is Monday, not holiday', () => {
  assert.ok(isFirstBusinessDayOfMonth(new Date('2026-06-01T12:00:00')));
});

test('isFirstBusinessDay: May 4 2026 (Mon, after holiday) is first business day', () => {
  assert.ok(isFirstBusinessDayOfMonth(new Date('2026-05-04T12:00:00')));
});

// --- isFirstCalendarDayOfMonth ---
// Rotinas de calendário continuam reconhecendo o dia 1 mesmo no fim de semana.

test('isFirstCalendarDay: domingo 01/11/2026 é dia 1', () => {
  assert.ok(isFirstCalendarDayOfMonth(new Date('2026-11-01T07:30:00')));
  assert.equal(isFirstBusinessDayOfMonth(new Date('2026-11-01T07:30:00')), false,
    'o helper de dia útil continua intocado: domingo não é dia útil');
});

test('isFirstCalendarDay: sábado 01/08/2026 é dia 1', () => {
  assert.ok(isFirstCalendarDayOfMonth(new Date('2026-08-01T07:30:00')));
});

test('isFirstCalendarDay: feriados 01/01 e 01/05 são dia 1', () => {
  assert.ok(isFirstCalendarDayOfMonth(new Date('2026-01-01T07:30:00')));
  assert.ok(isFirstCalendarDayOfMonth(new Date('2026-05-01T07:30:00')));
});

test('isFirstCalendarDay: dias 2 e 3 não são dia 1, mesmo quando o 1º dia útil', () => {
  // Agosto/2026: dia 1 é sábado, dia 2 domingo e 03/08 é o 1º dia útil.
  assert.equal(isFirstCalendarDayOfMonth(new Date('2026-08-02T07:30:00')), false);
  assert.equal(isFirstCalendarDayOfMonth(new Date('2026-08-03T07:30:00')), false);
  assert.equal(isFirstBusinessDayOfMonth(new Date('2026-08-03T07:30:00')), true,
    'o helper de dia útil continua reconhecendo 03/08 como 1º dia útil');
});

// --- wantsChannel ---

test('wantsChannel: match exact', () => {
  config.notify.errors = 'pushover';
  assert.ok(wantsChannel('errors', 'pushover'));
  assert.ok(!wantsChannel('errors', 'email'));
});

test('wantsChannel: both → always true', () => {
  config.notify.errors = 'both';
  assert.ok(wantsChannel('errors', 'pushover'));
  assert.ok(wantsChannel('errors', 'email'));
});

test('wantsChannel: off → always false', () => {
  config.notify.errors = 'off';
  assert.ok(!wantsChannel('errors', 'pushover'));
  assert.ok(!wantsChannel('errors', 'email'));
});

// --- shouldSendMorningBriefing ---

test('shouldSendMorningBriefing: true between 07:00-11:59', () => {
  assert.ok(shouldSendMorningBriefing(new Date('2026-06-06T07:00:00')));
  assert.ok(shouldSendMorningBriefing(new Date('2026-06-06T11:59:59')));
});

test('shouldSendMorningBriefing: false before 07:00', () => {
  assert.equal(shouldSendMorningBriefing(new Date('2026-06-06T06:59:59')), false);
});

// Recuperação intradiária: a janela pretendida é de manhã, mas não há teto de
// hora. Uma queda de rede das 7h às 19h descartava a agenda em definitivo — o
// tick que rodava na volta encontrava o gate fechado (apagão de 03–04/08).
test('shouldSendMorningBriefing: true após as 12:00 se ainda não enviou hoje', () => {
  assert.ok(shouldSendMorningBriefing(new Date('2026-06-06T12:00:00')));
  assert.ok(shouldSendMorningBriefing(new Date('2026-06-06T19:06:00')));
});

// --- horário completo nos gates de email (bug: página Sobre mostrava "ontem
// às 21h" porque os gates gravavam só a data, sem hora — ver PLAN.md) ---

test('markMorningBriefingSent: grava timestamp ISO completo, não só a data', () => {
  markMorningBriefingSent();
  assert.match(state.loadState().lastMorningBriefing, ISO_DATETIME_RE);
});

test('markWeeklyReportSent: grava timestamp ISO completo', () => {
  markWeeklyReportSent();
  assert.match(state.loadState().lastWeeklyReport, ISO_DATETIME_RE);
});

test('markDailyEmailSent: grava timestamp ISO completo', () => {
  markDailyEmailSent();
  assert.match(state.loadState().lastDailyEmail, ISO_DATETIME_RE);
});

test('computeMissedReports: dia do último envio é o dia em BRT', () => {
  const { computeMissedReports } = require('../lib/gates.js');
  const prevTz = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    // Último envio 04/06 23:30 BRT = 05/06 02:30Z; agora 06/06 12:00 BRT. Em BRT
    // faltou o dia 05; lido em UTC o envio pareceria do dia 05 e a lacuna sumiria.
    const st = { lastDailyEmail: '2026-06-05T02:30:00.000Z' };
    const missed = computeMissedReports(st, new Date('2026-06-06T15:00:00.000Z'))
      .filter(m => m.key === 'lastDailyEmail');
    assert.deepEqual(missed.map(m => [m.lastSent, m.missedDays]), [['2026-06-04', 1]]);
  } finally {
    process.env.TZ = prevTz;
  }
});

test('shouldSendMorningBriefing: false no mesmo dia após envio, mesmo com timestamp cedo', () => {
  state.saveState({ lastMorningBriefing: new Date('2027-01-15T07:03:00').toISOString() });
  assert.equal(shouldSendMorningBriefing(new Date('2027-01-15T09:00:00')), false);
});

test('shouldSendMorningBriefing: true no dia seguinte após envio no dia anterior', () => {
  state.saveState({ lastMorningBriefing: new Date('2027-01-15T07:03:00').toISOString() });
  assert.ok(shouldSendMorningBriefing(new Date('2027-01-16T07:03:00')));
  // Restaura estado limpo — evita poluir outros testes que dependem de lastMorningBriefing ausente.
  state.saveState({ lastMorningBriefing: null });
});

// --- e-mails de período fechado ---

const MONTHLY_EMAILS = /** @type {const} */ (['monthly', 'big4', 'spending', 'budget']);

function brt(date, time = '22:00') {
  return new Date(`${date}T${time}:00-03:00`);
}

const PERIODIC_STATE = Object.fromEntries(['lastActualSync', 'date', 'periodicEmailsStart',
  'periodicEmailOutages', ...['lastMonthlyEmail', 'lastBig4Email', 'lastMonthlySpendingReport',
    'lastBudgetForecastEmail', 'lastWeeklyEmail'].flatMap(key => [key, key + 'Period'])]
  .map(key => [key, null]));

function configurePeriodicSmtp(t) {
  const smtpHost = config.email.smtpHost;
  config.email.smtpHost = 'smtp.test';
  state.saveState(PERIODIC_STATE);
  t.after(() => {
    config.email.smtpHost = smtpHost;
    state.saveState(PERIODIC_STATE);
  });
}

for (const [period, first, due] of [
  ['2026-05-31', '2026-06-01', '2026-06-01'],
  ['2026-07-31', '2026-08-01', '2026-08-03'],
  ['2026-10-31', '2026-11-01', '2026-11-03'],
  ['2026-12-31', '2027-01-01', '2027-01-04'],
]) {
  test(`mensais de ${period} vencem em ${due} somente na última janela`, t => {
    configurePeriodicSmtp(t);
    state.saveState({ lastActualSync: null, date: null });
    initPeriodicEmails(brt(period));
    for (const report of MONTHLY_EMAILS) {
      assert.equal(dueReportPeriod(report, brt(first, '07:00')), null);
      if (first !== due) assert.equal(dueReportPeriod(report, brt(first)), null);
      assert.equal(dueReportPeriod(report, brt(due, '21:59')), null);
      assert.equal(dueReportPeriod(report, brt(due)), period);
    }
  });
}

test('semanal e mensais pendentes na mesma noite, mesmo com TZ diferente de Brasília', t => {
  const oldTz = process.env.TZ;
  process.env.TZ = 'Pacific/Auckland';
  t.after(() => { process.env.TZ = oldTz; });
  configurePeriodicSmtp(t);
  initPeriodicEmails(brt('2026-10-31', '12:00'));
  for (const report of /** @type {const} */ (['weekly', ...MONTHLY_EMAILS])) {
    assert.equal(dueReportPeriod(report, brt('2026-11-02')), null);
    assert.equal(dueReportPeriod(report, brt('2026-11-03', '21:59')), null);
    assert.equal(dueReportPeriod(report, brt('2026-11-03')), '2026-10-31');
  }
});

test('semanal que cruza o mês espera passar o Carnaval e respeita a janela configurada', t => {
  const { feriadosStore } = require('../lib/feriados.js');
  t.mock.method(feriadosStore, 'officialHolidays', () => new Set(['2027-02-08', '2027-02-09']));
  const oldWindows = config.daemon.syncWindows;
  config.daemon.syncWindows = [6, 14, 23];
  t.after(() => { config.daemon.syncWindows = oldWindows; });

  configurePeriodicSmtp(t);
  initPeriodicEmails(brt('2027-01-31'));
  assert.equal(dueReportPeriod('weekly', brt('2027-02-07')), null);
  assert.equal(dueReportPeriod('weekly', brt('2027-02-09', '23:00')), null);
  assert.equal(dueReportPeriod('weekly', brt('2027-02-10', '22:59')), null);
  assert.equal(dueReportPeriod('weekly', brt('2027-02-10', '23:00')), '2027-02-06');
});

test('instalação nova começa a contar a partir do dia da instalação', t => {
  configurePeriodicSmtp(t);
  state.saveState({ lastActualSync: null, date: null });
  initPeriodicEmails(brt('2026-11-01', '07:00'));
  assert.equal(dueReportPeriod('weekly', brt('2026-11-03')), null);
  assert.equal(dueReportPeriod('monthly', brt('2026-11-03')), null);
  assert.equal(dueReportPeriod('weekly', brt('2026-11-09')), '2026-11-07');
  assert.equal(dueReportPeriod('monthly', brt('2026-12-01')), '2026-11-30');
});

test('migração recupera edições pendentes e pula as que já saíram no domingo ou dia 1', t => {
  configurePeriodicSmtp(t);
  const legacy = {
    lastActualSync: brt('2026-11-01', '07:00').toISOString(),
    lastMonthlyEmail: brt('2026-11-01', '07:30').toISOString(),
    lastBig4Email: brt('2026-10-01', '07:30').toISOString(),
    lastWeeklyEmail: brt('2026-11-01', '23:30').toISOString(),
  };
  t.after(() => state.saveState(Object.fromEntries(Object.keys(legacy).map(key => [key, null]))));
  state.saveState({ periodicEmailsStart: null, ...legacy });
  initPeriodicEmails(brt('2026-11-03'));
  assert.equal(dueReportPeriod('weekly', brt('2026-11-03')), null);
  assert.equal(dueReportPeriod('monthly', brt('2026-11-03')), null);
  assert.equal(dueReportPeriod('big4', brt('2026-11-03')), '2026-10-31');
  assert.equal(dueReportPeriod('spending', brt('2026-11-03')), '2026-10-31');
  assert.equal(dueReportPeriod('budget', brt('2026-11-04', '07:00')), '2026-10-31');
});

test('importação com falha segura a edição só até a última janela do dia seguinte', t => {
  configurePeriodicSmtp(t);
  initPeriodicEmails(brt('2026-10-31'));
  const failed = { importFailed: true };
  for (const report of /** @type {const} */ (['weekly', ...MONTHLY_EMAILS])) {
    assert.equal(dueReportPeriod(report, brt('2026-11-03'), failed), null);
    assert.equal(dueReportPeriod(report, brt('2026-11-04', '21:59'), failed), null);
    assert.equal(dueReportPeriod(report, brt('2026-11-04'), failed), '2026-10-31');
    assert.equal(dueReportPeriod(report, brt('2026-11-03')), '2026-10-31');
  }
});

for (const [label, marks, monthly, weekly] of /** @type {const} */ ([
  ['de cinco meses atrás', ['2026-06-01', '2026-06-07'], '2026-10-31', '2026-10-31'],
  ['de ontem', ['2026-11-03', '2026-11-03'], null, null],
  ['ausente', [null, null], '2026-10-31', '2026-10-31'],
])) {
  test(`atualização com marca ${label} deixa no máximo a última edição vencida`, t => {
    configurePeriodicSmtp(t);
    const [lastMonthlyEmail, lastWeeklyEmail] = marks.map(day => day && brt(day).toISOString());
    state.saveState({
      lastActualSync: brt('2026-06-01').toISOString(), lastMonthlyEmail, lastWeeklyEmail,
    });
    const now = brt('2026-11-04', '12:00');
    initPeriodicEmails(now);
    for (const [report, expected] of /** @type {const} */ ([
      ['monthly', monthly], ['weekly', weekly],
    ])) {
      assert.equal(dueReportPeriod(report, now), expected);
      if (!expected) continue;
      markReportPeriodSent(report, expected, now);
      assert.equal(dueReportPeriod(report, now), null);
    }
  });
}

test('períodos do serviço parado retomam em ordem, sem duplicar edições', t => {
  configurePeriodicSmtp(t);
  initPeriodicEmails(brt('2026-10-31'));
  const retry = brt('2026-11-23', '07:00');
  initPeriodicEmails(retry);
  t.after(() => state.saveState({ lastWeeklyEmail: null, lastWeeklyEmailPeriod: null }));
  for (const period of ['2026-10-31', '2026-11-07', '2026-11-14']) {
    assert.equal(dueReportPeriod('weekly', retry), period);
    markReportPeriodSent('weekly', period, retry);
    assert.equal(state.loadState().lastWeeklyEmail, retry.toISOString());
    assert.equal(state.loadState().lastWeeklyEmailPeriod, period);
  }
  assert.equal(dueReportPeriod('weekly', retry), null);
  assert.equal(dueReportPeriod('weekly', brt('2026-11-23')), '2026-11-21');
});

test('configurar SMTP meses depois da instalação descarta as edições mensais vencidas', t => {
  configurePeriodicSmtp(t);
  config.email.smtpHost = '';
  initPeriodicEmails(brt('2026-07-31'));
  assert.equal(dueReportPeriod('monthly', brt('2026-08-03')), null);

  config.email.smtpHost = 'smtp.test';
  const enabled = brt('2026-10-15');
  initPeriodicEmails(enabled);
  for (const report of MONTHLY_EMAILS) {
    assert.equal(dueReportPeriod(report, enabled), null);
    assert.equal(dueReportPeriod(report, brt('2026-11-03')), '2026-10-31');
  }
  assert.equal(state.loadState().lastMonthlyEmail ?? null, null);
});

for (const [time, expected] of [
  ['21:59', '2026-11-21'], ['22:00', '2026-11-21'], ['22:01', null],
]) {
  test(`semanal religado no dia do envio às ${time} respeita a última janela`, t => {
    configurePeriodicSmtp(t);
    const channel = config.notify.weekly;
    t.after(() => { config.notify.weekly = channel; });
    config.notify.weekly = 'off';
    initPeriodicEmails(brt('2026-10-31'));
    config.notify.weekly = 'email';
    initPeriodicEmails(brt('2026-11-23', time));
    assert.equal(dueReportPeriod('weekly', brt('2026-11-23', time)), time === '22:00' ? expected : null);
    assert.equal(dueReportPeriod('weekly', brt('2026-11-23', '22:02')), expected);
    assert.equal(dueReportPeriod('weekly', brt('2026-11-30')), expected ?? '2026-11-28');
  });
}

// --- isBankQuietHours ---

test('isBankQuietHours: within range 22-06', () => {
  assert.ok(isBankQuietHours(new Date('2026-06-06T23:00:00'), 22, 6));
  assert.ok(isBankQuietHours(new Date('2026-06-06T02:00:00'), 22, 6));
});

test('isBankQuietHours: outside range 22-06', () => {
  assert.equal(isBankQuietHours(new Date('2026-06-06T10:00:00'), 22, 6), false);
  assert.equal(isBankQuietHours(new Date('2026-06-06T18:00:00'), 22, 6), false);
});

test('isBankQuietHours: same start/end disables', () => {
  assert.equal(isBankQuietHours(new Date('2026-06-06T02:00:00'), 0, 0), false);
});

// --- isLlmBackingOff ---

test('isLlmBackingOff: false when no next retry', () => {
  assert.equal(isLlmBackingOff({}, Date.now()), false);
});

test('isLlmBackingOff: true when within backoff window', () => {
  const future = new Date(Date.now() + 3600000).toISOString();
  assert.ok(isLlmBackingOff({ llmNextRetry: future }, Date.now()));
});

test('isLlmBackingOff: false when backoff expired', () => {
  const past = new Date(Date.now() - 1000).toISOString();
  assert.equal(isLlmBackingOff({ llmNextRetry: past }, Date.now()), false);
});

// --- backoff por provedor de LLM ---

test('backoff por provedor: a falha de um não bloqueia o outro', () => {
  state.saveState({ llmProviders: null, llmFailureCount: 0, llmNextRetry: null });
  assert.equal(isProviderBackingOff('anthropic'), false);
  const { count, backoffMin } = markProviderFailure('anthropic');
  assert.deepEqual([count, backoffMin], [1, 60]);
  assert.equal(isProviderBackingOff('anthropic'), true);
  assert.equal(isProviderBackingOff('deepseek'), false);
  assert.equal(markProviderFailure('anthropic').backoffMin, 120, 'exponencial por provedor');
  assert.equal(markProviderFailure('deepseek').count, 1, 'contagem independente');
});

test('backoff por provedor: sucesso zera só o dele e o agregado acompanha', () => {
  state.saveState({ llmProviders: null, llmFailureCount: 0, llmNextRetry: null });
  markProviderFailure('anthropic');
  markProviderFailure('openai');
  markProviderSuccess('anthropic');
  assert.equal(isProviderBackingOff('anthropic'), false);
  assert.equal(isProviderBackingOff('openai'), true);
  assert.equal(isLlmBackingOff(), true, 'o agregado (tela Sobre) segue em backoff enquanto algum provedor está');
  markProviderSuccess('openai');
  assert.equal(isLlmBackingOff(), false);
  assert.equal(state.loadState().llmFailureCount, 0);
});

test('backoff por provedor: expirado deixa de bloquear', () => {
  const past = new Date(Date.now() - 1000).toISOString();
  assert.equal(isProviderBackingOff('custom', { llmProviders: { custom: { failureCount: 2, nextRetry: past } } }), false);
  const future = new Date(Date.now() + 60000).toISOString();
  assert.equal(isProviderBackingOff('custom', { llmProviders: { custom: { failureCount: 2, nextRetry: future } } }), true);
});

test('backoff legado (sem mapa por provedor) vale para o provedor que o gravou ao migrar', () => {
  const future = new Date(Date.now() + 60000).toISOString();
  assert.equal(isProviderBackingOff('anthropic', { llmNextRetry: future }), true);
});

/** Roda com principal/reserva fixos e devolve a configuração como estava. */
function _withPrimaryBackup(primary, backup, fn) {
  const saved = { provider: config.llm.provider, backupProvider: config.llm.backupProvider };
  config.llm.provider = primary;
  config.llm.backupProvider = backup;
  try { fn(); } finally { Object.assign(config.llm, saved); }
}

test('backoff legado de llmNextRetry vale só para o principal, nunca para a reserva', () => {
  const future = new Date(Date.now() + 8 * 3600000).toISOString();
  _withPrimaryBackup('anthropic', 'deepseek', () => {
    const st = { llmNextRetry: future, llmFailureCount: 3 };
    assert.equal(isProviderBackingOff('anthropic', st), true);
    assert.equal(isProviderBackingOff('deepseek', st), false, 'a reserva nunca recebeu 429');
  });
});

test('backoff legado de claudeNextRetry vale só para o principal, nunca para a reserva', () => {
  const future = new Date(Date.now() + 8 * 3600000).toISOString();
  _withPrimaryBackup('anthropic', 'deepseek', () => {
    const st = { claudeNextRetry: future, claudeFailureCount: 2 };
    assert.equal(isProviderBackingOff('anthropic', st), true);
    assert.equal(isProviderBackingOff('deepseek', st), false);
  });
});

test('estado com mapa por provedor segue por provedor, sem herdar o legado', () => {
  const future = new Date(Date.now() + 60000).toISOString();
  _withPrimaryBackup('anthropic', 'deepseek', () => {
    const st = {
      llmProviders: { deepseek: { failureCount: 1, nextRetry: future } },
      llmNextRetry: future, llmFailureCount: 1,
    };
    assert.equal(isProviderBackingOff('deepseek', st), true);
    assert.equal(isProviderBackingOff('anthropic', st), false);
  });
});

test('falha do principal com estado legado migra para o mapa só dele', () => {
  const future = new Date(Date.now() + 60000).toISOString();
  state.saveState({ llmProviders: null, llmNextRetry: future, llmFailureCount: 2, claudeNextRetry: null, claudeFailureCount: null });
  _withPrimaryBackup('anthropic', 'deepseek', () => {
    assert.equal(markProviderFailure('anthropic').count, 3, 'continua a contagem legada');
    assert.equal(state.loadState().llmProviders.anthropic.failureCount, 3);
    assert.equal(isProviderBackingOff('deepseek'), false);
  });
});

// --- Pluggy: sucesso e falha reais da importação ---

const LAST_PLUGGY_OK = '2026-06-12T16:02:00.000Z';

function resetPluggyState() {
  state.saveState({
    lastPluggyImport: LAST_PLUGGY_OK, pluggyImportError: null, pluggyImportErrorAt: null,
  });
}

test('markPluggyConnectionFailure não muda lastPluggyImport e guarda só a primeira linha', () => {
  resetPluggyState();
  markPluggyConnectionFailure('falha ao importar o extrato no Actual\nstack');
  const st = state.loadState();
  assert.equal(st.lastPluggyImport, LAST_PLUGGY_OK);
  assert.equal(st.pluggyImportError, 'falha ao importar o extrato no Actual');
  assert.match(st.pluggyImportErrorAt, ISO_DATETIME_RE);
});

test('markPluggyConnectionFailure sanitiza URL e limita a mensagem', () => {
  resetPluggyState();
  markPluggyConnectionFailure('Falhou em https://actual.example.com/api?token=abc#frag');
  assert.equal(state.loadState().pluggyImportError, 'Falhou em https://actual.example.com/api');
  markPluggyConnectionFailure('x'.repeat(500));
  assert.equal(state.loadState().pluggyImportError.length, 200);
});

test('markPluggySyncSuccess grava lastPluggyImport e limpa a falha anterior', () => {
  resetPluggyState();
  markPluggyConnectionFailure('falha ao importar o extrato no Actual');
  markPluggySyncSuccess();
  const st = state.loadState();
  assert.match(st.lastPluggyImport, ISO_DATETIME_RE);
  assert.notEqual(st.lastPluggyImport, LAST_PLUGGY_OK);
  assert.equal(st.pluggyImportError, null);
  assert.equal(st.pluggyImportErrorAt, null);
});

// --- Download do orçamento: horário e falha para o menu Atualizar ---

test('markBudgetDownloadRun grava o horário e limpa a falha anterior', () => {
  state.saveState({
    budgetDownloadLastError: 'servidor fora',
    budgetDownloadLastErrorAt: '2026-11-03T22:10:00.000Z',
  });
  markBudgetDownloadRun();
  const st = state.loadState();
  assert.match(st.lastBudgetDownload, ISO_DATETIME_RE);
  assert.equal(st.budgetDownloadLastError, null);
  assert.equal(st.budgetDownloadLastErrorAt, null);
});

test('markBudgetDownloadFailure grava a mensagem e o horário sem apagar o último sucesso', () => {
  state.saveState({ lastBudgetDownload: LAST_PLUGGY_OK });
  markBudgetDownloadFailure('servidor fora\nstack irrelevante');
  const st = state.loadState();
  assert.equal(st.lastBudgetDownload, LAST_PLUGGY_OK);
  assert.equal(st.budgetDownloadLastError, 'servidor fora');
  assert.match(st.budgetDownloadLastErrorAt, ISO_DATETIME_RE);
});

test('markBudgetDownloadFailure sanitiza URL e limita a mensagem', () => {
  markBudgetDownloadFailure('Falhou em https://actual.example.com/api?token=abc#frag');
  assert.equal(state.loadState().budgetDownloadLastError, 'Falhou em https://actual.example.com/api');
  markBudgetDownloadFailure('x'.repeat(500));
  assert.equal(state.loadState().budgetDownloadLastError.length, 200);
});

// --- shouldSendFatalErrorAlert ---

test('shouldSendFatalErrorAlert: true on first call', () => {
  assert.ok(shouldSendFatalErrorAlert({}));
});

test('shouldSendFatalErrorAlert: false within cooldown', () => {
  assert.equal(
    shouldSendFatalErrorAlert({ lastFatalErrorAlertAt: new Date().toISOString() }),
    false,
  );
});

test('shouldSendFatalErrorAlert: true after cooldown', () => {
  const old = new Date(Date.now() - 6 * 60 * 1000).toISOString();
  assert.ok(shouldSendFatalErrorAlert({ lastFatalErrorAlertAt: old }));
});

// --- isCrashStorm ---

test('isCrashStorm: < 5 restarts → false', () => {
  assert.equal(isCrashStorm({ lastRestarts: [Date.now()] }), false);
});

test('isCrashStorm: >= 5 restarts → true', () => {
  const now = Date.now();
  assert.ok(isCrashStorm({ lastRestarts: [now, now - 1000, now - 2000, now - 3000, now - 4000] }));
});

test('isCrashStorm: expired restarts not counted', () => {
  const now = Date.now();
  const old = now - 31 * 60 * 1000;
  assert.equal(isCrashStorm({ lastRestarts: [now, old, old, old, old] }), false);
});

// --- parseMonthlyOf ---

test('parseMonthlyOf: valid YYYY-MM', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 15, 12) });
  assert.deepEqual(parseMonthlyOf('2026-05'), { year: 2026, month: 5 });
});

test('parseMonthlyOf: invalid format returns null', () => {
  assert.equal(parseMonthlyOf('2026-5'), null);
  assert.equal(parseMonthlyOf('abc'), null);
  assert.equal(parseMonthlyOf(''), null);
});

// --- recuperação de janela e lacunas de envio (apagão de 03–04/08) ---

test('isLateSend: verdadeiro só depois da hora pretendida', () => {
  const { isLateSend } = require('../lib/gates.js');
  assert.equal(isLateSend(7, new Date('2026-06-06T07:30:00')), false);
  assert.ok(isLateSend(7, new Date('2026-06-06T19:06:00')));
  assert.equal(isLateSend(21, new Date('2026-06-06T21:59:00')), false);
});

test('isReportLate: Agenda pela 1ª janela, Resumo diário pela última', t => {
  const config = require('../config/config.js');
  const { isReportLate } = require('../lib/gates.js');
  const original = config.daemon.syncWindows;
  t.after(() => { config.daemon.syncWindows = original; });
  const at = (/** @type {string} */ hm) => new Date(`2026-09-30T${hm}:00`);

  config.daemon.syncWindows = [7, 13, 19, 22];
  assert.equal(isReportLate('morning', at('07:04')), false, 'Agenda às 07:04 no horário');
  assert.ok(isReportLate('morning', at('08:10')), 'Agenda às 08:10 atrasada');
  assert.equal(isReportLate('night', at('22:10')), false, 'Resumo às 22:10 no horário');
  assert.ok(isReportLate('night', at('23:05')), 'retry às 23:05 é atraso');

  config.daemon.syncWindows = [6, 12, 21];
  assert.ok(isReportLate('morning', at('07:04')), 'janela das 6h: 07:04 é atraso');
  assert.ok(isReportLate('night', at('22:10')), 'janela das 21h: 22:10 é atraso');

  config.daemon.syncWindows = [];
  assert.equal(isReportLate('night', at('22:10')), false, 'sem janelas, vale o default (22h)');
});

test('shouldSendDailyEmail: segue a última janela configurada e sai uma vez por dia', t => {
  const original = config.daemon.syncWindows;
  state.saveState({ lastDailyEmail: null });
  t.after(() => {
    config.daemon.syncWindows = original;
    state.saveState({ lastDailyEmail: null });
    t.mock.timers.reset();
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-30T18:59:00') });
  const at = (/** @type {string} */ iso) => t.mock.timers.setTime(new Date(iso).getTime());

  config.daemon.syncWindows = [7, 13, 19];
  assert.equal(shouldSendDailyEmail(), false, 'antes da última janela (19h) não sai');
  at('2026-09-30T19:00:00');
  assert.equal(shouldSendDailyEmail(), true, 'na última janela configurada (19h) sai');
  markDailyEmailSent();
  at('2026-09-30T19:10:00');
  assert.equal(shouldSendDailyEmail(), false, 'não repete no mesmo dia');
  at('2026-10-01T19:00:00');
  assert.equal(shouldSendDailyEmail(), true, 'volta a sair no dia seguinte');

  // Padrão [7, 13, 19, 22]: continua às 22h, não às 21h.
  state.saveState({ lastDailyEmail: null });
  config.daemon.syncWindows = [7, 13, 19, 22];
  at('2026-10-02T21:59:00');
  assert.equal(shouldSendDailyEmail(), false, 'no padrão, 21:59 ainda não é a última janela');
  at('2026-10-02T22:00:00');
  assert.equal(shouldSendDailyEmail(), true, 'no padrão, sai às 22h');
});

test('computeMissedReports: sem lacuna quando enviou ontem', () => {
  const { computeMissedReports } = require('../lib/gates.js');
  const st = { lastDailyEmail: '2026-06-05T23:00:00.000Z' };
  const missed = computeMissedReports(st, new Date('2026-06-06T22:00:00'));
  assert.deepEqual(missed, []);
});

test('computeMissedReports: conta dias encerrados sem envio', () => {
  const { computeMissedReports } = require('../lib/gates.js');
  // Último diário em 03/06; hoje é 06/06 → 04 e 05 ficaram sem envio.
  const st = { lastDailyEmail: '2026-06-03T23:00:00.000Z' };
  const missed = computeMissedReports(st, new Date('2026-06-06T22:00:00'));
  assert.equal(missed.length, 1);
  assert.equal(missed[0].key, 'lastDailyEmail');
  assert.equal(missed[0].missedDays, 2);
});

test('computeMissedReports: marcador ausente não vira lacuna', () => {
  const { computeMissedReports } = require('../lib/gates.js');
  assert.deepEqual(computeMissedReports({}, new Date('2026-06-06T22:00:00')), []);
});

test('shouldNotifyMissedReports: não repete o mesmo aviso no mesmo dia', () => {
  const {
    shouldNotifyMissedReports, markMissedReportsNotified,
  } = require('../lib/gates.js');
  const now    = new Date('2026-06-06T22:00:00');
  const missed = [{ key: 'lastDailyEmail', label: 'resumo diário', missedDays: 2 }];
  assert.ok(shouldNotifyMissedReports(missed, now));
  markMissedReportsNotified(missed, now);
  assert.equal(shouldNotifyMissedReports(missed, now), false);
  // Lacuna que cresceu volta a avisar.
  const worse = [{ key: 'lastDailyEmail', label: 'resumo diário', missedDays: 3 }];
  assert.ok(shouldNotifyMissedReports(worse, now));
});

test('shouldNotifyMissedReports: lista vazia nunca notifica', () => {
  const { shouldNotifyMissedReports } = require('../lib/gates.js');
  assert.equal(shouldNotifyMissedReports([], new Date('2026-06-06T22:00:00')), false);
});

// --- shouldSendInvestmentDriftAlert ---

test('shouldSendInvestmentDriftAlert: só true quando o MESMO fingerprint já foi visto e ainda não alertado', () => {
  const { shouldSendInvestmentDriftAlert, markInvestmentDriftSeen, markInvestmentDriftAlerted } = require('../lib/gates.js');
  markInvestmentDriftSeen(null); markInvestmentDriftAlerted(null);
  assert.equal(shouldSendInvestmentDriftAlert('acc-1:5000'), false);
  markInvestmentDriftSeen('acc-1:5000');
  assert.equal(shouldSendInvestmentDriftAlert('acc-1:5000'), true);
  markInvestmentDriftAlerted('acc-1:5000');
  assert.equal(shouldSendInvestmentDriftAlert('acc-1:5000'), false);
});

test('shouldSendInvestmentDriftAlert: fingerprint diferente do visto reinicia a contagem', () => {
  const { shouldSendInvestmentDriftAlert, markInvestmentDriftSeen, markInvestmentDriftAlerted } = require('../lib/gates.js');
  markInvestmentDriftSeen('acc-1:5000'); markInvestmentDriftAlerted('acc-1:5000');
  markInvestmentDriftSeen('acc-1:9900');
  assert.equal(shouldSendInvestmentDriftAlert('acc-1:9900'), true);
});

// --- shouldSendCapturaSemParAlert ---

test('aviso de compra da Wallet sem par: um por dia para o mesmo conjunto, outro conjunto avisa na hora', () => {
  const { shouldSendCapturaSemParAlert, markCapturaSemParAlerted } = require('../lib/gates.js');
  const state = require('../lib/state.js');
  state.saveState({ lastCapturaSemParFingerprint: null, lastCapturaSemParAt: null });
  assert.equal(shouldSendCapturaSemParAlert('fp-1'), true);
  markCapturaSemParAlerted('fp-1');
  assert.equal(shouldSendCapturaSemParAlert('fp-1'), false, 'mesmo conjunto, mesmo dia: não repete');
  assert.equal(shouldSendCapturaSemParAlert('fp-2'), true, 'conjunto novo avisa mesmo no mesmo dia');
});
