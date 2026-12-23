'use strict';
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

// Set temp cache dir BEFORE requiring state.js — the module captures CACHE_DIR
// at load time. Restore via test.after so other test files aren't affected.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-test-'));
const ORIG_CACHE = process.env.ACTUALPLUS_CACHE_DIR;
process.env.ACTUALPLUS_CACHE_DIR = tmpDir;

const {
  RUN_STATE_FILE,
  loadState,
  saveState,
  buildSyncFingerprint,
  fingerprintChanged,
  buildMonthlyReport,
  buildWeeklyReport,
  buildAlertFingerprint,
  alertTypesChanged,
  alertFingerprintAfterDelivery,
} = require('../lib/state.js');
const dates = require('../lib/dates.js');
const { forget } = require('./_documentos');

test.after(() => {
  process.env.ACTUALPLUS_CACHE_DIR = ORIG_CACHE;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

// --- loadState / saveState ---

test('loadState: returns {} on empty state', () => {
  assert.deepEqual(loadState(), {});
});

test('saveState: writes and reads back', () => {
  saveState({ foo: 'bar' });
  assert.equal(loadState().foo, 'bar');
});

test('saveState: merges with existing state', () => {
  saveState({ x: 1 });
  saveState({ y: 2 });
  assert.deepEqual(loadState(), { foo: 'bar', x: 1, y: 2 });
});

test('saveState: não grava arquivo nenhum de estado', () => {
  saveState({ z: 3 });
  assert.equal(fs.existsSync(RUN_STATE_FILE), false);
  assert.equal(fs.existsSync(`${RUN_STATE_FILE}.bak`), false);
});

test('loadState: antes da importação, legado cortado cai no espelho .bak', () => {
  forget('state');
  fs.writeFileSync(RUN_STATE_FILE, '{broken');
  fs.writeFileSync(`${RUN_STATE_FILE}.bak`, JSON.stringify({ source: 'bak' }));
  assert.deepEqual(loadState(), { source: 'bak' });
  saveState({ novo: 1 });
  assert.deepEqual(loadState(), { source: 'bak', novo: 1 });
});

test('loadState: returns {} when both legacy files are corrupted', () => {
  forget('state');
  fs.writeFileSync(RUN_STATE_FILE, '{broken');
  fs.writeFileSync(`${RUN_STATE_FILE}.bak`, '{broken too');
  assert.deepEqual(loadState(), {});
});

// --- buildSyncFingerprint ---

test('buildSyncFingerprint: includes balances, txnCount, failures', () => {
  const fp = buildSyncFingerprint(
    { acc1: { name: 'Conta A', balance: 150000 } },
    { acc2: { name: 'Off', balance: 50000 } },
    { txnCount: 3 },
    { schedules: [{ name: 'Agua', amount: -5000 }] },
    [],
    [],
    null,
    [],
    [{ name: 'pluggy-error', error: 'timeout' }],
  );
  assert.equal(fp.txnCount, 3);
  assert.ok(typeof fp.balances === 'object');
  assert.ok(Object.keys(fp.balances).includes('Conta A'));
  assert.ok(fp.pluggyFailed.length > 0);
});

test('buildSyncFingerprint: changes when budget mode or Envelope funding changes', () => {
  const base = buildSyncFingerprint({}, {}, null, null, [], [], null, [], [], {
    mode: 'tracking',
    snapshot: null,
    dailyBudget: null,
  });
  const envelope = buildSyncFingerprint({}, {}, null, null, [], [], null, [], [], {
    mode: 'envelope',
    snapshot: {
      mode: 'envelope', available: true, unavailableReason: null,
      totals: { toBudget: 1000, allocated: 2000 },
      groups: [{ categories: [{ overspentAmount: 0 }] }],
    },
    dailyBudget: { mode: 'envelope', available: true, perDay: 100, daysRemaining: 10 },
  });
  assert.notDeepEqual(base.budgetSig, envelope.budgetSig);
  assert.equal(envelope.budgetSig.mode, 'envelope');
  assert.equal(envelope.budgetSig.toBudget, 1000);
});

test('buildSyncFingerprint: handles null daySummary', () => {
  const fp = buildSyncFingerprint({}, {}, null, null, [], [], null, [], []);
  assert.equal(fp.txnCount, 0);
});

test('fingerprints distinguem ocorrências vencidas do mesmo schedule pela data', () => {
  const overdueSchedules = [
    { id: 'sched-1', occurrenceId: 'sched-1@2026-07-15', name: 'Beneficiário Exemplo' },
    { id: 'sched-1', occurrenceId: 'sched-1@2026-08-15', name: 'Beneficiário Exemplo' },
  ];
  const sync = buildSyncFingerprint({}, {}, null, null, [], [], null, overdueSchedules, []);
  const alert = buildAlertFingerprint({ overdueSchedules });
  const expected = ['sched-1@2026-07-15', 'sched-1@2026-08-15'];
  assert.deepEqual(sync.overdueIds, expected);
  assert.deepEqual(alert.overdueIds, expected);
});

// --- fingerprintChanged ---

test('fingerprintChanged: detects missing key', () => {
  assert.ok(fingerprintChanged({ a: 1 }, { a: 1, b: 2 }));
});

test('fingerprintChanged: detects value change', () => {
  assert.ok(fingerprintChanged({ a: 1 }, { a: 2 }));
});

test('fingerprintChanged: no change', () => {
  assert.equal(fingerprintChanged({ a: 1 }, { a: 1 }), false);
});

test('fingerprintChanged: handles null prev', () => {
  assert.ok(fingerprintChanged(null, { a: 1 }));
});

// --- buildMonthlyReport ---

test('buildMonthlyReport: returns netWorthHistory and report when extras provided', () => {
  const result = buildMonthlyReport(
    { a: { name: 'CC', balance: 100000 } },
    { b: { name: 'Inv', balance: 500000 } },
    {
      avgSpending: 80000,
      reserveHealth: { currentBalance: 480000, currentMonths: 6, targetMonths: 6, complete: true },
      big4: {
        fixed: { ok: true, pct: 45, amount: -450000, target: 55, detail: 'OK' },
        investment: { ok: true, pct: 15, amount: -150000, target: 10, detail: 'OK' },
        savings: { ok: true, pct: 20, amount: -200000, target: 10, detail: 'OK' },
        guiltFree: { ok: true, pct: 20, amount: -200000, target: 25, detail: 'OK' },
        overrunCount: 0,
        prevMonth: '2026-05',
      },
      fixedRatio: { ratio: 0.45, tier: 'ok', pct: 45, target: 55 },
      goalProgress: { current: 500000, target: 1000000, pct: 50 },
      savingsGoalProgress: { current: 300000, target: 500000, pct: 60 },
      subscriptions: [],
      achievements: [{ type: 'big4_all_ok', label: 'Big 4 completos' }],
    },
  );
  assert.ok(typeof result === 'object');
  assert.ok(result.netWorthHistory !== undefined);
});

test('buildMonthlyReport: handles null extras gracefully', () => {
  const result = buildMonthlyReport({}, {}, null);
  assert.ok(typeof result === 'object');
  assert.ok(result.report === null);
});

test('buildMonthlyReport: netWorthHistory guarda saldos por conta, não um total reduzido', () => {
  // Histórico por conta (não escalar) é o que permite recalcular qualquer métrica
  // com a regra vigente na LEITURA, não a de quando foi gravado — ver
  // historicalTotalNetWorth em lib/utils.js.
  const curMonthStr = dates.monthKey(new Date());
  const result = buildMonthlyReport(
    { a: { name: 'CC', balance: 100000 } },
    { b: { name: 'Imóvel', balance: 900000 }, c: { name: 'Inv', balance: 50000 } },
    null,
  );
  assert.deepEqual(result.netWorthHistory[curMonthStr], {
    balances: { CC: 100000, 'Imóvel': 900000, Inv: 50000 },
  });
});

test('buildMonthlyReport: netWorthHistory exclui contas USD, mas mantém não-líquidas cruas', () => {
  const curMonthStr = dates.monthKey(new Date());
  const result = buildMonthlyReport(
    { a: { name: 'Conta B', balance: 100000 } },
    { b: { name: 'Conta em Dólar (USD)', balance: 999999 } },
    null,
  );
  assert.deepEqual(result.netWorthHistory[curMonthStr], { balances: { 'Conta B': 100000 } });
});

test('buildMonthlyReport: entrada legada (número) como mês anterior não quebra', () => {
  // Formato de produção pré-fix: netWorthHistory[mês] era um número puro.
  saveState({ netWorthHistory: { '2020-01': 999999 } });
  assert.doesNotThrow(() => {
    buildMonthlyReport(
      { a: { name: 'CC', balance: 100000 } },
      {},
      null,
    );
  });
});

// O guard de emissão segue o dia 1 do calendário: 01/11/2026 é domingo e os
// dados mensais precisam existir mesmo assim. Em 02 e 03/08/2026 (dia 1 sábado,
// 03/08 é o 1º dia útil) já não é dia 1 e o relatório não é gerado.
const MONTHLY_EXTRAS_FIXTURE = {
  reserveHealth: { currentBalance: 480000, currentMonths: 6, targetMonths: 6, complete: true },
  big4: {
    fixed: { ok: true, pct: 45, amount: -450000, target: 55, detail: 'OK' },
    investment: { ok: true, pct: 15, amount: -150000, target: 10, detail: 'OK' },
    savings: { ok: true, pct: 20, amount: -200000, target: 10, detail: 'OK' },
    guiltFree: { ok: true, pct: 20, amount: -200000, target: 25, detail: 'OK' },
    overrunCount: 0,
    prevMonth: '2026-10',
  },
  fixedRatio: { ratio: 0.45, tier: 'ok', pct: 45, target: 55 },
  goalProgress: null,
  savingsGoalProgress: null,
  subscriptions: [],
  achievements: [],
};

test('buildMonthlyReport: gera dados mensais no dia 1 domingo (01/11/2026)', () => {
  const result = buildMonthlyReport(
    { a: { name: 'CC', balance: 100000 } },
    { b: { name: 'Inv', balance: 500000 } },
    MONTHLY_EXTRAS_FIXTURE,
    new Date('2026-11-01T07:30:00'),
  );
  assert.ok(result.report, 'domingo 01/11/2026 continua sendo dia 1');
  assert.equal(result.report.big4, MONTHLY_EXTRAS_FIXTURE.big4);
  assert.equal(result.report.reserveHealth, MONTHLY_EXTRAS_FIXTURE.reserveHealth);
});

test('buildMonthlyReport: não gera dados mensais no dia 2 nem no dia 3, mesmo sendo 1º dia útil', () => {
  for (const iso of ['2026-08-02T07:30:00', '2026-08-03T07:30:00']) {
    const result = buildMonthlyReport(
      { a: { name: 'CC', balance: 100000 } },
      { b: { name: 'Inv', balance: 500000 } },
      MONTHLY_EXTRAS_FIXTURE,
      new Date(iso),
    );
    assert.equal(result.report, null, iso);
  }
});

// --- buildWeeklyReport ---

test('buildWeeklyReport: returns weekly data', () => {
  const report = buildWeeklyReport({
    totalSpent: 50000,
    delta: 10000,
    pct: 25,
    startDate: '2026-05-25',
    endDate: '2026-05-31',
    byCategory: [
      { category: 'Mercado', spent: 30000 },
      { category: 'Lazer', spent: 20000 },
    ],
  });
  assert.ok(typeof report === 'object');
  assert.ok(report.totalSpent === 50000);
});

test('buildWeeklyReport: handles no categories', () => {
  const report = buildWeeklyReport({
    totalSpent: 0,
    delta: 0,
    pct: 0,
    startDate: '2026-05-25',
    endDate: '2026-05-31',
    byCategory: [],
  });
  assert.ok(typeof report === 'object');
  assert.ok(report.totalSpent === 0);
});

// --- buildAlertFingerprint / alertTypesChanged ---

test('buildAlertFingerprint: empty ctx yields empty sets', () => {
  const fp = buildAlertFingerprint({});
  assert.deepEqual(fp, {
    overdueIds: [], overdraftCritical: [], negativeNames: [], atypicalIds: [], revolvingBills: [], closedBills: [],
    billPaidOverdraft: [], billInstallmentInterest: [], staleDebts: [], payslipCredits: [], macroAlerts: [],
  });
});

// Dívida desatualizada avisa uma vez por episódio: o mesmo último lançamento não
// realerta a cada tick; um lançamento novo que não basta para sair do estado, sim.
test('buildAlertFingerprint: dívida desatualizada identificada por conta + último lançamento', () => {
  const debt = { id: 'credora', rotulo: 'Empréstimo B', lastEntryDate: '2026-07-25', daysSince: 53, stale: true };
  const fp = buildAlertFingerprint({ staleDebts: [debt] });
  assert.deepEqual(fp.staleDebts, ['credora:2026-07-25']);
  assert.deepEqual(alertTypesChanged(null, fp), ['stale-debt'], 'dívida desatualizada sozinha é alerta');
  const renamed = buildAlertFingerprint({ staleDebts: [{ ...debt, rotulo: 'CREDORA' }] });
  assert.deepEqual(alertTypesChanged(fp, renamed), [], 'renomear a conta não realerta');
  const newEntry = buildAlertFingerprint({ staleDebts: [{ ...debt, lastEntryDate: '2026-07-30' }] });
  assert.deepEqual(alertTypesChanged(fp, newEntry), ['stale-debt']);
  const never = buildAlertFingerprint({ staleDebts: [{ ...debt, lastEntryDate: null, daysSince: null }] });
  assert.deepEqual(never.staleDebts, ['credora:']);
});

// Crédito do holerite: a chave do episódio (competência, tipo, estado e valor creditado) evita
// realertar o mesmo problema a cada tick; outro valor creditado é um estado novo.
test('buildAlertFingerprint: crédito do holerite identificado por episódio, sem duplicar', () => {
  const alert = { key: '2026-09:mensal:divergent:470000', month: '2026-09', tipo: 'mensal', status: 'divergent' };
  const fp = buildAlertFingerprint({ payslipCredits: [alert] });
  assert.deepEqual(fp.payslipCredits, ['2026-09:mensal:divergent:470000']);
  assert.deepEqual(alertTypesChanged(null, fp), ['holerite']);
  assert.deepEqual(alertTypesChanged(fp, buildAlertFingerprint({ payslipCredits: [alert] })), [], 'mesmo episódio não realerta');
  const other = buildAlertFingerprint({ payslipCredits: [{ ...alert, key: '2026-09:mensal:divergent:470500' }] });
  assert.deepEqual(alertTypesChanged(fp, other), ['holerite']);
  const old = { ...fp }; delete old.payslipCredits;
  assert.deepEqual(alertTypesChanged(old, buildAlertFingerprint({})), [], 'estado antigo sem a chave não vira alerta fantasma');
});

// Indicador macro: o id embute valor e data, então mudar de nível realerta e o
// mesmo nível não repete a cada tick.
test('buildAlertFingerprint inclui macroAlerts', () => {
  const fp = buildAlertFingerprint({ macroAlerts: [{ id: 'selic:13.75', text: 'x' }] });
  assert.deepEqual(fp.macroAlerts, ['selic:13.75']);
});

// O estado gravado antes desta chave existir não pode fazer o deploy realertar
// alertas que já tinham sido enviados.
test('alertTypesChanged: chave ausente no estado antigo equivale a lista vazia', () => {
  const overdue = [{ id: 's1', name: 'Aluguel', daysLate: 3, amount: -120000 }];
  const prev = buildAlertFingerprint({ overdueSchedules: overdue });
  delete prev.staleDebts;
  // Sem dívida no curr, a chave ausente não vira alerta fantasma.
  assert.deepEqual(alertTypesChanged(prev, buildAlertFingerprint({ overdueSchedules: overdue })), []);
  // Dívida nova depois disso é alerta de verdade.
  assert.deepEqual(alertTypesChanged(prev, buildAlertFingerprint({
    overdueSchedules: overdue,
    staleDebts: [{ id: 'credora', rotulo: 'CREDORA', lastEntryDate: '2026-07-25' }],
  })), ['stale-debt']);
});

// Rotativo realerta quando a FATURA ou o VALOR muda (pagamento parcial novo,
// fatura seguinte vencida), não a cada tick com o mesmo saldo.
test('buildAlertFingerprint: rotativo identificado por fatura + centavos', () => {
  const fp = buildAlertFingerprint({
    revolvingCards: [{ id: 'visa', name: 'Cartão Visa A', amount: 777700, dueDate: '2026-09-04', billId: 'set' }],
  });
  assert.deepEqual(fp.revolvingBills, ['set:777700']);
  const same = buildAlertFingerprint({
    revolvingCards: [{ id: 'visa', name: 'Outro nome', amount: 777700, dueDate: '2026-09-04', billId: 'set' }],
  });
  assert.deepEqual(alertTypesChanged(fp, same), [], 'renomear a conta não realerta');
  const paidMore = buildAlertFingerprint({
    revolvingCards: [{ id: 'visa', name: 'Cartão Visa A', amount: 500000, dueDate: '2026-09-04', billId: 'set' }],
  });
  assert.deepEqual(alertTypesChanged(fp, paidMore), ['revolving']);
  assert.deepEqual(alertTypesChanged(null, fp), ['revolving'], 'rotativo sozinho é alerta');
});

test('buildAlertFingerprint: collects overdue ids (by id or name), sorted', () => {
  const fp = buildAlertFingerprint({
    overdueSchedules: [{ name: 'Zebra', id: undefined }, { id: 'sched-1', name: 'Aluguel' }],
  });
  assert.deepEqual(fp.overdueIds, ['Zebra', 'sched-1'].sort());
});

test('buildAlertFingerprint: only overdraft tier "critico" counts, others ignored', () => {
  const fp = buildAlertFingerprint({
    overdraftAccounts: [
      { name: 'Conta Corrente A', tier: 'critico', used: 50000 },
      { name: 'Conta D',  tier: 'atencao', used: 50000 },
      { name: 'X',   tier: 'ok' },
    ],
  });
  assert.deepEqual(fp.overdraftCritical, ['Conta Corrente A']);
});

test('buildAlertFingerprint: conta crítica só pelo histórico e positiva hoje fica fora', () => {
  const fp = buildAlertFingerprint({
    overdraftAccounts: [
      { name: 'Conta Corrente A', tier: 'critico', used: 0, balance: 1000, usageLast30d: { daysNegative: 22, maxPct: 0.4 } },
      { name: 'Conta D',  tier: 'critico', used: null, balance: 0 },
    ],
  });
  assert.deepEqual(fp.overdraftCritical, []);
});

test('buildAlertFingerprint: negativeAccounts and atypicalTxns collected', () => {
  const fp = buildAlertFingerprint({
    negativeAccounts: [{ name: 'Conta D', balance: -50000 }],
    atypicalTxns: [{ id: 'tx-2', category: 'Mercado', amount: 80000, median: 15000, ratio: 5.3, description: 'X' },
      { id: 'tx-1', category: 'Mercado', amount: 80000, median: 15000, ratio: 5.3, description: 'X' }],
  });
  assert.deepEqual(fp.negativeNames, ['Conta D']);
  assert.deepEqual(fp.atypicalIds, ['tx-1', 'tx-2'], 'dois lançamentos iguais no mesmo dia são dois alertas');
});

test('alertTypesChanged: no alerts in curr → [] regardless of prev', () => {
  assert.deepEqual(alertTypesChanged(null, buildAlertFingerprint({})), []);
  const prev = buildAlertFingerprint({ negativeAccounts: [{ name: 'Conta D', balance: -1 }] });
  assert.deepEqual(alertTypesChanged(prev, buildAlertFingerprint({})), []);
});

test('alertTypesChanged: alerts present, no prev → every type present (first occurrence)', () => {
  const curr = buildAlertFingerprint({
    overdueSchedules: [{ id: 's1', name: 'Aluguel' }],
    negativeAccounts: [{ name: 'Conta D', balance: -1 }],
  });
  assert.deepEqual(alertTypesChanged(null, curr), ['overdue', 'negative']);
});

test('alertTypesChanged: same alert set as prev → [] (no re-notify)', () => {
  const ctx  = { negativeAccounts: [{ name: 'Conta D', balance: -1 }] };
  const prev = buildAlertFingerprint(ctx);
  const curr = buildAlertFingerprint(ctx);
  assert.deepEqual(alertTypesChanged(prev, curr), []);
});

test('alertTypesChanged: new account joins the set → only that type', () => {
  const prev = buildAlertFingerprint({ negativeAccounts: [{ name: 'Conta D', balance: -1 }] });
  const curr = buildAlertFingerprint({
    negativeAccounts: [{ name: 'Conta D', balance: -1 }, { name: 'Conta C', balance: -1 }],
  });
  assert.deepEqual(alertTypesChanged(prev, curr), ['negative']);
});

test('alertTypesChanged: conta que sai do saldo negativo não reavisa as que ficaram', () => {
  const bb = { name: 'Conta D', balance: -1 };
  const prev = buildAlertFingerprint({ negativeAccounts: [bb, { name: 'Conta Corrente A', balance: 1 }] });
  const curr = buildAlertFingerprint({ negativeAccounts: [bb] });
  assert.deepEqual(alertTypesChanged(prev, curr), []);
  const next = alertFingerprintAfterDelivery(prev, curr, []);
  assert.deepEqual(next.negativeNames, ['Conta D']);
  assert.deepEqual(alertTypesChanged(next, prev), ['negative'], 'voltar ao conjunto reavisa');
});

// O ponto da separação: um tipo novo não ressuscita os outros que já estavam
// presentes e não mudaram.
test('alertTypesChanged: só o tipo alterado entra, na ordem de urgência', () => {
  const ctx = {
    overdueSchedules:  [{ id: 's1', name: 'Aluguel' }],
    negativeAccounts:  [{ name: 'Conta D', balance: -1 }],
  };
  const prev = buildAlertFingerprint(ctx);
  const curr = buildAlertFingerprint({ ...ctx, atypicalTxns: [{ id: 'tx-1' }] });
  assert.deepEqual(alertTypesChanged(prev, curr), ['atypical']);
});

test('alertTypesChanged: alert clears then reappears → [] then the type', () => {
  const withAlert = buildAlertFingerprint({ overdueSchedules: [{ name: 'Aluguel', id: 's1' }] });
  const cleared    = buildAlertFingerprint({});
  assert.deepEqual(alertTypesChanged(null, withAlert), ['overdue']);
  assert.deepEqual(alertTypesChanged(withAlert, cleared), [], 'cleared state itself is not an alert');
  assert.deepEqual(alertTypesChanged(cleared, withAlert), ['overdue'], 'reappearing after clear re-notifies');
});

// ─── Janela do Open Finance ──────────────────────────────────────────────────
//
// Estas duas funções nunca tiveram teste, e uma delas foi refatorada para
// compartilhar o passeio de meses com a outra. A janela do TICK é a que não pode
// mudar: alargá-la faria o extrator reconferir um ano de arquivo 4×/dia.

test('openFinanceMonthsToExtract: só meses fechados dentro dos 90 dias', () => {
  const { openFinanceMonthsToExtract } = require('../lib/state.js');
  // 17/08/2026: maio fecha em 31/05, a 78 dias — dentro. Abril fecha em 30/04,
  // a 109 dias — fora. A janela para em maio.
  assert.deepEqual(
    openFinanceMonthsToExtract({}, new Date(2026, 7, 17)),
    ['2026-05', '2026-06', '2026-07']);
});

test('openFinanceMonthsToExtract: teto de 4 meses mesmo no começo do mês', () => {
  // 01/03/2026: nov/2025 fecha a 90 dias exatos e cabe na janela, mas o `i <= 4`
  // corta antes. As duas travas são independentes e ambas continuam valendo.
  const { openFinanceMonthsToExtract } = require('../lib/state.js');
  const meses = openFinanceMonthsToExtract({}, new Date(2026, 2, 1));
  assert.ok(meses.length <= 4, `esperava no máximo 4, veio ${meses.length}`);
  assert.equal(meses[meses.length - 1], '2026-02');
});

test('openFinanceMonthsToExtract: vira o ano sem produzir mês 0 ou 13', () => {
  const { openFinanceMonthsToExtract } = require('../lib/state.js');
  // 15/01/2026: dez fecha a 15 dias, nov a 46, out a 76 — os três dentro da
  // janela; set fecha a 107 e corta.
  assert.deepEqual(
    openFinanceMonthsToExtract({}, new Date(2026, 0, 15)),
    ['2025-10', '2025-11', '2025-12']);
});

test('openFinanceMonthsToExtract: a refatoração não mudou um único dia', () => {
  // A função passou a compartilhar o passeio de meses com openFinanceBackfillMonths.
  // Este é o teste que autoriza aquela mudança: o algoritmo ORIGINAL, transcrito,
  // contra o atual, em todos os dias de dois anos. Três exemplos não cobririam
  // as bordas de mês curto, ano bissexto e virada de ano.
  const { openFinanceMonthsToExtract } = require('../lib/state.js');
  const original = (now) => {
    const cutoffMs = now.getTime() - 90 * 24 * 60 * 60 * 1000;
    const curYear  = now.getFullYear();
    const curMonth = now.getMonth() + 1;
    const months = [];
    for (let i = 1; i <= 4; i++) {
      let m = curMonth - i;
      let y = curYear;
      while (m <= 0) { m += 12; y--; }
      const lastDayMs = new Date(y, m, 0).getTime();
      if (lastDayMs < cutoffMs) break;
      months.unshift(`${y}-${String(m).padStart(2, '0')}`);
    }
    return months;
  };

  let dias = 0;
  for (const dia of Array.from({ length: 730 }, (_, i) => new Date(2025, 0, 1 + i))) {
    assert.deepEqual(openFinanceMonthsToExtract({}, dia), original(dia),
      `divergiu em ${dia.toISOString().slice(0, 10)}`);
    dias++;
  }
  assert.equal(dias, 730);
});

test('openFinanceBackfillMonths: N meses fechados, sem o corte de 90 dias', () => {
  // É o ponto inteiro do backfill: a Pluggy guarda muito além de 90 dias
  // (medido: desde 23/01/2025 nas contas deste orçamento) e o corte era nosso.
  const { openFinanceBackfillMonths } = require('../lib/state.js');
  const meses = openFinanceBackfillMonths(24, new Date(2026, 7, 17));
  assert.equal(meses.length, 24);
  assert.equal(meses[0], '2024-08');
  assert.equal(meses[23], '2026-07');
  assert.equal(meses.includes('2026-08'), false, 'o mês corrente não está fechado');
});

test('openFinanceBackfillMonths: ordem cronológica e sem duplicata', () => {
  const { openFinanceBackfillMonths } = require('../lib/state.js');
  const meses = openFinanceBackfillMonths(30, new Date(2026, 7, 17));
  assert.deepEqual(meses, [...meses].sort(), 'do mais antigo para o mais novo');
  assert.equal(new Set(meses).size, meses.length);
});

test('openFinanceBackfillMonths: entrada degenerada não estoura', () => {
  const { openFinanceBackfillMonths } = require('../lib/state.js');
  assert.deepEqual(openFinanceBackfillMonths(0, new Date(2026, 7, 17)), []);
  assert.deepEqual(openFinanceBackfillMonths(-5, new Date(2026, 7, 17)), []);
  assert.equal(openFinanceBackfillMonths(2.9, new Date(2026, 7, 17)).length, 2);
});

test('buildMonthlyReport: com PTAX grava o USD e a série persistida bate com a manchete', () => {
  const { liveNetWorth } = require('../lib/format-shared.js');
  const { historicalTotalNetWorth } = require('../lib/utils.js');
  const on = { a: { name: 'CC', balance: 100000 } };
  const off = { b: { name: 'Wise USD', balance: -20000 } };
  const entry = buildMonthlyReport(on, off, null, new Date(), { ptax: 5.5 }).netWorthHistory[dates.monthKey(new Date())];
  assert.deepEqual(entry, { balances: { CC: 100000 }, usd: { balance: -20000, ptax: 5.5, byId: { b: -20000 } } });
  const manchete = liveNetWorth({
    onBudget: [{ name: 'CC', balance: 100000 }], offBudget: [{ name: 'Wise USD', balance: -20000 }],
  }, 5.5);
  assert.equal(historicalTotalNetWorth(entry), 100000 - 110000);
  assert.equal(historicalTotalNetWorth(entry), manchete);
});

test('buildMonthlyReport: sem cotação a entrada fica como antes e o USD não entra', () => {
  const { historicalTotalNetWorth } = require('../lib/utils.js');
  const entry = buildMonthlyReport({ a: { name: 'CC', balance: 100000 } }, { b: { name: 'Wise USD', balance: 5000 } }, null, new Date(), { ptax: null })
    .netWorthHistory[dates.monthKey(new Date())];
  assert.deepEqual(entry, { balances: { CC: 100000 } });
  assert.equal(historicalTotalNetWorth(entry), 100000);
});

test('buildMonthlyReport: mês fechado já persistido não é recalculado', () => {
  const { historicalTotalNetWorth } = require('../lib/utils.js');
  saveState({ netWorthHistory: { '2020-01': { balances: { CC: 100000 } } } });
  const { netWorthHistory } = buildMonthlyReport({ a: { name: 'CC', balance: 1 } }, { b: { name: 'Wise USD', balance: 5000 } }, null, new Date(), { ptax: 5 });
  assert.equal(historicalTotalNetWorth(netWorthHistory['2020-01']), 100000);
});

test('alerta de fatura paga no cheque especial muda apenas com novo episódio', () => {
  const first = { contaId: 'bank', data: '2026-05-10', valor: 50000 };
  const second = { ...first, data: '2026-05-24' };
  const fingerprint = (...billPaidOverdraft) => buildAlertFingerprint({ billPaidOverdraft });
  const previous = fingerprint(first);
  assert.deepEqual(alertTypesChanged(fingerprint(), previous), ['bill-overdraft']);
  assert.deepEqual(alertTypesChanged(previous, fingerprint(first)), []);
  assert.deepEqual(alertTypesChanged(previous, fingerprint(second)), ['bill-overdraft']);
  const both = fingerprint(first, second);
  assert.deepEqual(alertTypesChanged(previous, both), ['bill-overdraft']);
  assert.deepEqual(alertTypesChanged(both, fingerprint(second, first)), []);
  assert.deepEqual(alertTypesChanged(both, fingerprint(first)), []);
});
