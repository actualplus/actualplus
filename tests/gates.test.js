'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  isFirstBusinessDayOfMonth,
  isFirstCalendarDayOfMonth,
  wantsChannel,
  shouldSendMorningBriefing,
  markMorningBriefingSent,
  shouldSendMonthlyEmail,
  shouldSendMonthlySpendingReport,
  markMonthlySpendingReportSent,
  shouldSendBig4Email,
  shouldSendBudgetForecastEmail,
  markBudgetForecastEmailSent,
  markWeeklyReportSent,
  markMonthlyEmailSent,
  markDailyEmailSent,
  markBig4EmailSent,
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
// Os relatórios mensais seguem o dia 1 do calendário, não o 1º dia útil.
// 01/11/2026 cai no domingo e é o caso que motivou a mudança.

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

test('markMonthlyEmailSent: grava timestamp ISO completo', () => {
  markMonthlyEmailSent();
  assert.match(state.loadState().lastMonthlyEmail, ISO_DATETIME_RE);
});

test('markDailyEmailSent: grava timestamp ISO completo', () => {
  markDailyEmailSent();
  assert.match(state.loadState().lastDailyEmail, ISO_DATETIME_RE);
});

test('markBig4EmailSent: grava timestamp ISO completo', () => {
  markBig4EmailSent();
  assert.match(state.loadState().lastBig4Email, ISO_DATETIME_RE);
});

test('markMonthlySpendingReportSent: grava timestamp ISO completo', () => {
  markMonthlySpendingReportSent(new Date('2026-06-01T07:12:00'));
  assert.equal(state.loadState().lastMonthlySpendingReport, new Date('2026-06-01T07:12:00').toISOString());
  state.saveState({ lastMonthlySpendingReport: null });
});

test('markBudgetForecastEmailSent: grava timestamp ISO completo', () => {
  markBudgetForecastEmailSent(new Date('2026-06-01T07:14:00'));
  assert.equal(state.loadState().lastBudgetForecastEmail, new Date('2026-06-01T07:14:00').toISOString());
  state.saveState({ lastBudgetForecastEmail: null });
});

test('markWeeklyEmailSent: grava timestamp ISO completo', () => {
  const { markWeeklyEmailSent } = require('../lib/gates.js');
  markWeeklyEmailSent(new Date('2026-06-07T07:20:00'));
  assert.equal(state.loadState().lastWeeklyEmail, new Date('2026-06-07T07:20:00').toISOString());
  state.saveState({ lastWeeklyEmail: null });
});

// O dia do carimbo é o dia em BRT, qualquer que seja o TZ do processo. 23:30 de
// 31/05 em BRT é 02:30Z de 01/06: lido no fuso do processo (UTC), o envio da
// véspera contaria como "já enviado hoje" e o dia 1 perderia o e-mail.
test('gates de envio leem o dia do carimbo em BRT mesmo com TZ=UTC', () => {
  const { shouldSendWeeklyEmailReport } = require('../lib/gates.js');
  const prevTz = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const now = new Date('2026-06-01T12:00:00.000Z'); // 09:00 BRT, dia 1
    state.saveState({ lastBudgetForecastEmail: '2026-06-01T02:30:00.000Z' });
    assert.equal(shouldSendBudgetForecastEmail(now), true, 'envio de 31/05 23:30 BRT não é de hoje');
    state.saveState({ lastBudgetForecastEmail: '2026-06-01T10:05:00.000Z' });
    assert.equal(shouldSendBudgetForecastEmail(now), false, '07:05 BRT de hoje já conta');

    // Domingo 07/06, 17:00 BRT. 02:30Z de 07/06 é sábado 23:30 em BRT.
    state.saveState({ lastWeeklyEmail: '2026-06-07T02:30:00.000Z' });
    assert.equal(shouldSendWeeklyEmailReport(new Date('2026-06-07T20:00:00.000Z')), true,
      'o carimbo de sábado à noite em BRT não é o semanal de domingo');
  } finally {
    process.env.TZ = prevTz;
    state.saveState({ lastBudgetForecastEmail: null, lastWeeklyEmail: null });
  }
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

// --- relatórios mensais: dia 1 do calendário ---
// Cadência: dia 1, qualquer dia da semana ou feriado, com o mês anterior
// fechado. O 1º dia útil dos outros fluxos (banco, fatura, sync) não muda.

test('shouldSendMonthlySpendingReport: true no dia 1 quando não enviado', () => {
  state.saveState({ lastMonthlySpendingReport: null });
  // 2026-06-01 é segunda, não-feriado — dia 1 e também 1º dia útil.
  assert.ok(shouldSendMonthlySpendingReport(new Date('2026-06-01T07:30:00')));
});

test('shouldSendMonthlySpendingReport: false no último dia do mês', () => {
  state.saveState({ lastMonthlySpendingReport: null });
  assert.equal(shouldSendMonthlySpendingReport(new Date('2026-06-30T22:00:00')), false);
});

test('shouldSendMonthlySpendingReport: false no dia 2', () => {
  state.saveState({ lastMonthlySpendingReport: null });
  assert.equal(shouldSendMonthlySpendingReport(new Date('2026-06-02T07:30:00')), false);
});

test('shouldSendMonthlySpendingReport: false após markMonthlySpendingReportSent', () => {
  const now = new Date('2026-06-01T07:30:00');
  markMonthlySpendingReportSent(now);
  assert.equal(shouldSendMonthlySpendingReport(now), false);
  state.saveState({ lastMonthlySpendingReport: null });
});

// --- shouldSendBig4Email ---

test('shouldSendBig4Email: true no dia 1 quando não enviado', () => {
  state.saveState({ lastBig4Email: null });
  assert.ok(shouldSendBig4Email(new Date('2026-06-01T07:30:00')));
});

test('shouldSendBig4Email: false no último dia do mês', () => {
  state.saveState({ lastBig4Email: null });
  assert.equal(shouldSendBig4Email(new Date('2026-06-30T22:00:00')), false);
});

test('shouldSendBig4Email: false no dia 2', () => {
  state.saveState({ lastBig4Email: null });
  assert.equal(shouldSendBig4Email(new Date('2026-06-02T07:30:00')), false);
});

test('shouldSendBig4Email: false quando já enviado no mesmo dia', () => {
  state.saveState({ lastBig4Email: new Date('2026-06-01T07:05:00').toISOString() });
  assert.equal(shouldSendBig4Email(new Date('2026-06-01T09:00:00')), false);
  state.saveState({ lastBig4Email: null });
});

// --- shouldSendBudgetForecastEmail ---

test('shouldSendBudgetForecastEmail: false no dia 2', () => {
  // 02/06/2026 é terça e não é dia 1.
  assert.equal(shouldSendBudgetForecastEmail(new Date('2026-06-02T10:00:00')), false);
});

test('shouldSendBudgetForecastEmail: true no dia 1 quando não enviado', () => {
  // Explicitly clear the key so prior runs don't leave stale state
  require('../lib/state.js').saveState({ lastBudgetForecastEmail: null });
  assert.ok(shouldSendBudgetForecastEmail(new Date('2026-06-01T10:00:00')));
});

test('shouldSendBudgetForecastEmail: false após markBudgetForecastEmailSent', () => {
  const now = new Date('2026-06-01T10:00:00');
  markBudgetForecastEmailSent(now);
  assert.equal(shouldSendBudgetForecastEmail(now), false);
});

// --- os quatro gates mensais no dia 1 fora de dia útil ---

/** @type {Array<[string, (now?: Date) => boolean, string]>} */
const MONTHLY_GATES = [
  ['Executivo mensal', shouldSendMonthlyEmail, 'lastMonthlyEmail'],
  ['Plano Consciente', shouldSendBig4Email, 'lastBig4Email'],
  ['Orçado vs Realizado', shouldSendMonthlySpendingReport, 'lastMonthlySpendingReport'],
  ['Orçamento e projeção', shouldSendBudgetForecastEmail, 'lastBudgetForecastEmail'],
];

for (const [nome, gate, field] of MONTHLY_GATES) {
  test(`${nome}: envia no dia 1 domingo (01/11/2026)`, () => {
    state.saveState({ [field]: null });
    assert.ok(gate(new Date('2026-11-01T07:30:00')));
  });

  test(`${nome}: envia no dia 1 sábado (01/08/2026)`, () => {
    state.saveState({ [field]: null });
    assert.ok(gate(new Date('2026-08-01T07:30:00')));
  });

  test(`${nome}: envia no dia 1 feriado (01/01 e 01/05/2026)`, () => {
    state.saveState({ [field]: null });
    assert.ok(gate(new Date('2026-01-01T07:30:00')));
    assert.ok(gate(new Date('2026-05-01T07:30:00')));
  });

  test(`${nome}: não envia no dia 2 nem no dia 3, mesmo sendo 1º dia útil`, () => {
    state.saveState({ [field]: null });
    // Agosto/2026: dia 1 sábado; 03/08 é o 1º dia útil do mês.
    assert.equal(gate(new Date('2026-08-02T07:30:00')), false);
    assert.equal(gate(new Date('2026-08-03T07:30:00')), false);
  });

  test(`${nome}: idempotente depois da marca de envio no dia 1`, () => {
    const now = new Date('2026-11-01T07:30:00');
    state.saveState({ [field]: now.toISOString() });
    assert.equal(gate(new Date('2026-11-01T09:00:00')), false);
    assert.equal(gate(new Date('2026-11-02T07:30:00')), false);
    state.saveState({ [field]: null });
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

test('shouldSendWeeklyEmailReport: domingo à tarde ainda envia se não saiu', () => {
  const { shouldSendWeeklyEmailReport } = require('../lib/gates.js');
  // 2026-06-07 é domingo.
  assert.ok(shouldSendWeeklyEmailReport(new Date('2026-06-07T19:00:00')));
});

test('shouldSendWeeklyEmailReport: segunda-feira não envia, mesmo atrasado', () => {
  const { shouldSendWeeklyEmailReport } = require('../lib/gates.js');
  assert.equal(shouldSendWeeklyEmailReport(new Date('2026-06-08T09:00:00')), false);
});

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
