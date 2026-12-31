'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { PHASES, LIGHT_PHASES, runPhases } = require('../orchestration/pipeline.js');
const { esquecerDocumentos } = require('./_documentos.js');

test('PHASES: is an array of phase definitions', () => {
  assert.ok(Array.isArray(PHASES));
  assert.ok(PHASES.length > 0);
  for (const p of PHASES) {
    assert.ok(typeof p.name === 'string', `phase missing name`);
    assert.ok(typeof p.fn === 'function', `phase ${p.name} missing fn`);
    assert.ok(Array.isArray(p.requires), `phase ${p.name} missing requires`);
    assert.ok(Array.isArray(p.provides), `phase ${p.name} missing provides`);
  }
});

test('PHASES: no duplicate names', () => {
  const names = PHASES.map(p => p.name);
  assert.equal(new Set(names).size, names.length);
});

test('PHASES: required keys exist before provider runs', () => {
  const available = new Set();
  for (const p of PHASES) {
    for (const req of p.requires) {
      assert.ok(available.has(req), `phase "${p.name}" requires "${req}" but not yet provided`);
    }
    for (const prov of p.provides) {
      available.add(prov);
    }
  }
});

test('PHASES: feriados roda primeiro e fica fora do tick leve', () => {
  // As fases seguintes leem dia útil (gates de fatura e saldo) e dia 1 do mês
  // (relatórios mensais); o tick leve não escreve estado nem busca fonte externa.
  assert.equal(PHASES[0].name, 'feriados');
  assert.ok(!LIGHT_PHASES.some(phase => phase.name === 'feriados'));
});

test('PHASES: bancosBcb roda antes do bankSync e fica fora do tick leve', () => {
  const names = PHASES.map(phase => phase.name);
  assert.ok(names.includes('bancosBcb'));
  assert.ok(names.indexOf('bancosBcb') < names.indexOf('bankSync'));
  assert.ok(!LIGHT_PHASES.some(phase => phase.name === 'bancosBcb'));
});

test('PHASES: budgetContext alimenta o relatório mensal antes de sua execução', () => {
  const names = PHASES.map(phase => phase.name);
  const monthlyReport = PHASES.find(phase => phase.name === 'monthlyReport');

  assert.ok(monthlyReport);
  assert.ok(monthlyReport.requires.includes('budgetContext'));
  assert.ok(names.indexOf('budgetContext') < names.indexOf('monthlyReport'));
});

// ─── LIGHT_PHASES (tick horário) ─────────────────────────────────────────────
// O tick leve roda de hora em hora entre 8h e 18h só para o Web Push chegar
// perto do fato. Ele NÃO pode carimbar nenhum estado que as janelas cheias
// consomem — a regra do CLAUDE.md sobre não envenenar estado agendado.

test('LIGHT_PHASES: contrato de dependência igual ao das fases cheias', () => {
  const available = new Set();
  for (const p of LIGHT_PHASES) {
    assert.ok(typeof p.name === 'string' && p.name.length > 0);
    assert.ok(typeof p.fn === 'function');
    for (const req of p.requires) {
      assert.ok(available.has(req), `fase leve "${p.name}" exige "${req}" que ninguém proveu antes`);
    }
    for (const prov of p.provides) available.add(prov);
  }
});

test('LIGHT_PHASES: consulta Pluggy, bank sync, vínculo e push — nada que escreva gate agendado', () => {
  // Lista fechada, e cada ausência tem motivo. syncFingerprint carimbaria o
  // fingerprint e a janela cheia seguinte veria "nada mudou";
  // scheduleCheck consome o primeiro-run-do-dia; as fases de e-mail marcam
  // envio; bankSync completo mexe nos gates da Pluggy e no retrato de lacunas.
  assert.deepEqual(LIGHT_PHASES.map(p => p.name),
    ['lightBankSync', 'selfTransferLink', 'webPushNewTxns', 'historicoOrcamento',
      'automacaoTraceClose']);
});

test('balanceCheck é fase do tick completo e NÃO do tick leve', () => {
  // A guarda de saldo escreve gate (`lastBalanceDriftSeen`), e a regra dela é
  // "duas janelas COMPLETAS seguidas". No tick leve ela envenenaria a contagem
  // de duas formas: carimbaria a observação de hora em hora, e compararia o
  // razão contra um saldo da Pluggy que o tick leve nem foi buscar atualizar —
  // o tick leve pede sync ao servidor do Actual, não à automação do Pluggy.
  assert.ok(PHASES.some(p => p.name === 'balanceCheck'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'balanceCheck'));

  // E precisa vir DEPOIS de selfTransferLink: aquela fase apaga a duplicata do
  // par de autotransferência, e comparar antes acusaria uma divergência que a
  // própria pipeline estava prestes a resolver.
  const ordem = PHASES.map(p => p.name);
  assert.ok(ordem.indexOf('balanceCheck') > ordem.indexOf('selfTransferLink'));
});

// A conferência do crédito do holerite alimenta o alerta acionável, que só o tick completo envia.
test('PHASES: payslipCreditCheck existe, roda fora do LIGHT_PHASES e fornece payslipCredits', () => {
  const phase = PHASES.find(p => p.name === 'payslipCreditCheck');
  assert.ok(phase);
  assert.deepEqual(phase.provides, ['payslipCredits']);
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'payslipCreditCheck'));
});

// Dívida desatualizada alimenta o alerta acionável, que só o tick completo envia.
test('PHASES: staleDebtCheck existe, roda fora do LIGHT_PHASES e fornece staleDebts', () => {
  const phase = PHASES.find(p => p.name === 'staleDebtCheck');
  assert.ok(phase);
  assert.deepEqual(phase.provides, ['staleDebts']);
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'staleDebtCheck'));
});

// A projeção emitida escreve store próprio e relê a projeção: só o tick completo.
test('PHASES: forecastSnapshot existe e roda fora do LIGHT_PHASES', () => {
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  assert.ok(PHASES.some(p => p.name === 'forecastSnapshot'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'forecastSnapshot'));
});

test('PHASES tem indicadores fora de LIGHT_PHASES', () => {
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  assert.ok(PHASES.some(p => p.name === 'indicadores'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'indicadores'));
});

test('PHASES: consentHealthCheck existe, roda fora do LIGHT_PHASES', () => {
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  assert.ok(PHASES.some(p => p.name === 'consentHealthCheck'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'consentHealthCheck'));
});

test('PHASES: billsCheck existe, roda fora do LIGHT_PHASES', () => {
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  assert.ok(PHASES.some(p => p.name === 'billsCheck'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'billsCheck'));
});

// O rotativo sai do cache mesmo sem credencial Pluggy: a fatura vencida não
// deixa de existir porque a coleta não rodou neste tick.
test('billsCheck: rotativo do cache chega ao ctx mesmo sem credencial Pluggy', async () => {
  const config = require('../config/config.js');
  const { billsStore } = require('../actual/bills-store.js');
  const { PHASES } = require('../orchestration/pipeline.js');
  const phase = PHASES.find(p => p.name === 'billsCheck');
  assert.deepEqual(phase.provides, ['bills', 'revolvingCards', 'closedBillCards']);
  const prev = { contas: config.actualBudget.contas, id: config.pluggy.clientId, secret: config.pluggy.clientSecret };
  config.actualBudget.contas = [{ id: 'visa', rotulo: 'Cartão Visa A', papel: 'cartao', pluggy: true }];
  config.pluggy.clientId = '';
  config.pluggy.clientSecret = '';
  billsStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['visa', [{ id: 'set', dueDate: '2026-09-04', closingDate: '2026-08-29',
      totalAmount: 999900, minimumPaymentAmount: 111100, totalInstallments: null,
      payments: [{ amount: 222200, date: '2026-09-04' }], paidAmount: 222200, remainingAmount: 777700 }]]]),
    failures: new Map(),
  });
  try {
    /** @type {any} */ const ctx = {};
    await phase.fn(ctx);
    assert.deepEqual(ctx.revolvingCards, [
      { id: 'visa', name: 'Cartão Visa A', amount: 777700, dueDate: '2026-09-04', billId: 'set' },
    ]);
  } finally {
    config.actualBudget.contas = prev.contas;
    config.pluggy.clientId = prev.id;
    config.pluggy.clientSecret = prev.secret;
    billsStore.recordBatch({ attemptedAt: new Date().toISOString(), successes: new Map([['visa', []]]), failures: new Map() });
  }
});

test('PHASES: installmentsCheck existe, roda fora do LIGHT_PHASES e sem credencial não escreve', async () => {
  const config = require('../config/config.js');
  const { installmentsStore } = require('../actual/installments-store.js');
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  const phase = PHASES.find(p => p.name === 'installmentsCheck');
  assert.ok(phase);
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'installmentsCheck'));
  const prev = { id: config.pluggy.clientId, secret: config.pluggy.clientSecret };
  config.pluggy.clientId = '';
  config.pluggy.clientSecret = '';
  try {
    const before = JSON.stringify(installmentsStore.read());
    await phase.fn({});
    assert.equal(JSON.stringify(installmentsStore.read()), before);
  } finally {
    config.pluggy.clientId = prev.id;
    config.pluggy.clientSecret = prev.secret;
  }
});

test('PHASES: loansCheck existe, roda fora do LIGHT_PHASES', () => {
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  assert.ok(PHASES.some(p => p.name === 'loansCheck'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'loansCheck'));
});

test('PHASES: investmentsCheck existe, roda fora do LIGHT_PHASES', () => {
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  assert.ok(PHASES.some(p => p.name === 'investmentsCheck'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'investmentsCheck'));
});

/**
 * Roda `fn(phase, alerts)` com a fase `investmentsCheck` isolada: '../actual',
 * '../pluggy/investments.js', '../pluggy/items.js' e '../integrations/notify.js'
 * substituídos no require cache; contas e credenciais Pluggy injetadas em
 * config; e o gate de drift (`lastInvestmentDriftSeen`/`lastInvestmentDriftAlert`,
 * em state.json) zerado ANTES e DEPOIS — ele é estado persistente de processo e
 * vazaria de um teste para o seguinte, fazendo o segundo alertar já na primeira
 * observação. O cache de investimentos em disco também é removido no fim, pela
 * mesma razão.
 * @param {{
 *   contas: any[],
 *   fetchItemInvestments: (itemId: string) => Promise<any[]>,
 *   actualOverrides?: Record<string, any>,
 *   catalog?: Array<{id: string, institutionName: string|null}>,
 * }} opts
 * @param {(phase: any, alerts: Array<{title: string, message: string}>) => Promise<any>} fn
 */
async function withInvestmentsPhase(opts, fn) {
  const paths = {
    pipeline:  require.resolve('../orchestration/pipeline.js'),
    actual:    require.resolve('../actual'),
    pluggyInv: require.resolve('../pluggy/investments.js'),
    items:     require.resolve('../pluggy/items.js'),
    notify:    require.resolve('../integrations/notify.js'),
  };
  const cached = new Map(Object.values(paths).map(p => [p, require.cache[p]]));
  const cacheEntry = (filename, exports) => ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });

  const actual = require('../actual');
  const notify = require('../integrations/notify.js');
  const items = require('../pluggy/items.js');
  const gates = require('../lib/gates.js');
  const config = require('../config/config.js');
  const originalContas = config.actualBudget.contas;
  const originalClientId = config.pluggy.clientId;
  const originalClientSecret = config.pluggy.clientSecret;
  const limparGate = () => { gates.markInvestmentDriftSeen(null); gates.markInvestmentDriftAlerted(null); };

  /** @type {Array<{title: string, message: string}>} */
  const alerts = [];

  require.cache[paths.actual] = /** @type {any} */ (cacheEntry(paths.actual, { ...actual, ...opts.actualOverrides }));
  require.cache[paths.pluggyInv] = /** @type {any} */ (cacheEntry(paths.pluggyInv, { fetchItemInvestments: opts.fetchItemInvestments }));
  if (opts.catalog) {
    require.cache[paths.items] = /** @type {any} */ (cacheEntry(paths.items, { ...items, resolvePluggyItems: () => opts.catalog }));
  }
  require.cache[paths.notify] = /** @type {any} */ (cacheEntry(paths.notify, {
    ...notify,
    sendErrorAlert: async (title, message) => { alerts.push({ title, message }); return true; },
  }));
  delete require.cache[paths.pipeline];

  config.actualBudget.contas = opts.contas;
  config.pluggy.clientId = 'test-client-id';
  config.pluggy.clientSecret = 'test-client-secret';
  limparGate();

  try {
    const pipeline = require('../orchestration/pipeline.js');
    const phase = pipeline.PHASES.find(p => p.name === 'investmentsCheck');
    assert.ok(phase);
    return await fn(phase, alerts);
  } finally {
    config.actualBudget.contas = originalContas;
    config.pluggy.clientId = originalClientId;
    config.pluggy.clientSecret = originalClientSecret;
    limparGate();
    esquecerDocumentos('investments');
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

test('investmentsCheck: divergência que volta a bater limpa o gate — a mesma divergência reaparecendo volta a alertar', async () => {
  // Sem este clear, uma divergência que se resolve e depois REAPARECE
  // idêntica (mesma conta, mesmo diffCents) nunca mais alertaria: o gate
  // ficaria travado em lastSeen===lastAlert===fingerprint para sempre.
  const divergentView = [{
    accountId: 'inv001', rotulo: 'Investimentos', papel: 'investimento',
    linkedItemIds: ['item-1'], linkedItems: [{ id: 'item-1', institutionName: 'Toro' }], candidateItems: [],
    state: 'divergent',
    summary: {
      subtotal: 500000, positionCount: 1, availableTodayCents: 500000,
      lockedCents: 0, lockedUntil: null, unknownLiquidityCents: 0,
      updatedAt: '2026-08-26T00:00:00.000Z',
    },
    ledgerCents: 495000, diffCents: 5000,
    driftFingerprint: 'inv001:5000',
  }];
  // 'reconciled', não 'ok': `AccountInvestmentView.state` não tem esse valor, e
  // um estado inventado passaria por engano — `doInvestmentsCheck` filtra por
  // `=== 'divergent'`, então qualquer string serviria e o teste não provaria o
  // estado que a recuperação de fato produz.
  const cleanView = [{ ...divergentView[0], state: 'reconciled', diffCents: 0, driftFingerprint: null }];

  /** @type {any[]} */
  const viewQueue = [];
  await withInvestmentsPhase({
    contas: [{ id: 'inv001', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }],
    fetchItemInvestments: async () => [],
    actualOverrides: { buildInvestmentsViewLive: () => viewQueue.shift() },
  }, async (phase, alerts) => {
    // Tick 1: primeira vez que vê a divergência — só observa, não alerta.
    viewQueue.push(divergentView);
    await phase.fn({ warnings: [] });
    assert.equal(alerts.length, 0);

    // Tick 2: mesma divergência de novo — persistiu por dois syncs, alerta.
    viewQueue.push(divergentView);
    await phase.fn({ warnings: [] });
    assert.equal(alerts.length, 1);

    // Tick 3: recupera. O fix é este clear acontecer aqui.
    viewQueue.push(cleanView);
    await phase.fn({ warnings: [] });
    assert.equal(alerts.length, 1);

    // Tick 4: a MESMA divergência recorre — primeira observação pós-clear,
    // ainda não alerta (mesma regra dos dois ticks de antes).
    viewQueue.push(divergentView);
    await phase.fn({ warnings: [] });
    assert.equal(alerts.length, 1);

    // Tick 5: segunda vez seguida — alerta de novo. Sem o clear do tick 3,
    // isto teria ficado silencioso para sempre.
    viewQueue.push(divergentView);
    await phase.fn({ warnings: [] });
    assert.equal(alerts.length, 2);
  });
});

test('investmentsCheck: busca só os itens que alguma conta vinculou, nunca o catálogo inteiro', async () => {
  // O recorte de escopo é a única razão de `pluggy/investments.js` não ser
  // chamado como Loans/Bills/Consents (que varrem o catálogo): investimento
  // sem vínculo não tem consumidor. Sem esta asserção, alguém trocaria a fonte
  // do loop por `resolvePluggyItems()` — que a fase JÁ chama para a view — e
  // multiplicaria as chamadas à Pluggy por item conectado, em silêncio.
  /** @type {string[]} */
  const buscados = [];
  await withInvestmentsPhase({
    contas: [
      { id: 'inv001', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] },
      { id: 'res001', rotulo: 'Reserva', papel: 'reserva', investimentoItemIds: ['item-3'] },
      { id: 'cc001', rotulo: 'Conta corrente', papel: 'corrente' },
    ],
    catalog: [
      { id: 'item-1', institutionName: 'Toro' }, { id: 'item-2', institutionName: 'CEF' },
      { id: 'item-3', institutionName: 'Mercado Pago' }, { id: 'item-4', institutionName: 'Santander' },
    ],
    fetchItemInvestments: async itemId => { buscados.push(itemId); return []; },
    actualOverrides: { buildInvestmentsViewLive: () => [] },
  }, async phase => {
    await phase.fn({ warnings: [] });
  });
  assert.deepEqual([...buscados].sort(), ['item-1', 'item-3']);
});

test('investmentsCheck: queda total de rede preserva o último cache válido de cada item', async () => {
  // Mesma disciplina do P0/P1/P2a: ausência de dado novo nunca vira zero nem
  // "sem posição". A conta continua reconciliando com a última leitura boa; o
  // que muda é só o carimbo da tentativa.
  const { investmentsStore } = require('../actual/investments-store.js');
  const pos = {
    id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: 'CDB', netValue: 500000,
    amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null,
    updatedAt: '2026-08-24',
  };
  investmentsStore.recordBatch({
    attemptedAt: '2026-08-24T10:00:00.000Z',
    successes: new Map([['item-1', [pos]]]),
    failures: new Map(),
  });

  await withInvestmentsPhase({
    contas: [{ id: 'inv001', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }],
    fetchItemInvestments: async () => { throw new Error('ENETUNREACH'); },
    actualOverrides: { buildInvestmentsViewLive: () => [] },
  }, async phase => {
    await phase.fn({ warnings: [] });
    const entrada = investmentsStore.read().items['item-1'];
    assert.deepEqual(entrada.positions, [pos], 'as posições da última leitura boa foram perdidas');
    assert.equal(entrada.lastSuccessAt, '2026-08-24T10:00:00.000Z');
    assert.equal(entrada.lastAttemptState, 'unavailable');
    assert.notEqual(entrada.lastAttemptAt, '2026-08-24T10:00:00.000Z');
  });
});

test('PHASES: identityCheck existe, roda fora do LIGHT_PHASES', () => {
  const { PHASES, LIGHT_PHASES } = require('../orchestration/pipeline.js');
  assert.ok(PHASES.some(p => p.name === 'identityCheck'));
  assert.ok(!LIGHT_PHASES.some(p => p.name === 'identityCheck'));
});

test('LIGHT_PHASES: reusa as funções das fases cheias onde o nome coincide', () => {
  // selfTransferLink e webPushNewTxns não podem ganhar uma segunda
  // implementação — divergir aqui recriaria a classe de bug que o CLAUDE.md
  // registra em "um assunto, um número".
  const cheias = new Map(PHASES.map(p => [p.name, p.fn]));
  for (const p of LIGHT_PHASES) {
    if (!cheias.has(p.name)) continue;
    assert.equal(p.fn, cheias.get(p.name),
      `fase "${p.name}" tem implementação diferente entre PHASES e LIGHT_PHASES`);
  }
});

test('dailyBudget phase passa o compromisso agendado e o já aportado', async () => {
  // A meta sai do relatório do mês (`investimento.budgeted` = aporte agendado),
  // nunca de config — e os ids de categoria vão junto, para o caixa diário não
  // descontar o mesmo agendamento duas vezes.
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath = require.resolve('../actual');
  const previousPipeline = require.cache[pipelinePath];
  const previousActual = require.cache[actualPath];
  const actual = require('../actual');
  let capturedGoals;

  require.cache[actualPath] = /** @type {any} */ ({
    id: actualPath,
    filename: actualPath,
    loaded: true,
    exports: {
      ...actual,
      fetchBudgetMonth: async () => ({}),
      fetchPendingMonthSchedules: () => [],
      sumScheduledIncome: () => 0,
      fetchMonthlySpendingReport: () => ({
        investimento: { budgeted: 50000, contribution: 20000 },
        reserva: { budgeted: 30000, contribution: 10000 },
        aporteCategoryIds: { investment: 'cat-inv', savings: 'cat-res' },
        // O conjunto sem piso que o matinal passa a espelhar, do mesmo relatório
        // que o Plano usa no banner "Despesas excedidas".
        overBudget: { total: 1196, categories: [{ name: 'Manutenção Residencial', group: 'Moradia', budgeted: 20000, excess: 1196 }] },
      }),
      fetchDailyBudgetTracking: goals => {
        capturedGoals = goals;
        return { mode: 'tracking', perDay: 1000, daysRemaining: 1, available: 1000, until: '2026-10-23' };
      },
    },
  });
  delete require.cache[pipelinePath];

  try {
    const pipeline = require('../orchestration/pipeline.js');
    const phase = pipeline.PHASES.find(candidate => candidate.name === 'dailyBudget');
    assert.ok(phase);
    const ctx = { warnings: [], onBudgetBalances: {} };
    await phase.fn(ctx);
    assert.deepEqual(ctx.overBudget, {
      total: 1196,
      categories: [{ name: 'Manutenção Residencial', group: 'Moradia', budgeted: 20000, excess: 1196 }],
    }, 'o matinal lê o overBudget do relatório, sem piso');
    assert.deepEqual(capturedGoals, {
      investmentGoal: 50000,
      savingsGoal: 30000,
      // A folha sai separada da conta (relatório sem `payroll` ⇒ zero) e a
      // contribuição da conta segue com o sinal do relatório.
      investmentPayroll: 0,
      investmentPayrollForecast: 0,
      investmentContributed: 20000,
      savingsContributed: 10000,
      aporteCategoryIds: { investment: 'cat-inv', savings: 'cat-res' },
    });
    assert.equal(ctx.dailyBudget.perDay, 1000, 'a fase publica a folga que o Dashboard também lê');
  } finally {
    if (previousPipeline) require.cache[pipelinePath] = previousPipeline;
    else delete require.cache[pipelinePath];
    if (previousActual) require.cache[actualPath] = previousActual;
    else delete require.cache[actualPath];
  }
});

test('runPhases: runs phases in order', async () => {
  const ctx = { warnings: [], executed: [] };
  /** @type {Record<string, string>} */
  const pt = {};
  const testPhases = [
    { name: 'A', requires: [], provides: ['a'], fn: (c) => { c.executed.push('A'); c.a = 1; } },
    { name: 'B', requires: ['a'], provides: ['b'], fn: (c) => { c.executed.push('B'); c.b = 2; } },
  ];
  await runPhases(testPhases, ctx, pt);
  assert.deepEqual(ctx.executed, ['A', 'B']);
  assert.equal(ctx.a, 1);
  assert.equal(ctx.b, 2);
});

test('runPhases: skips phase when requirement missing', async () => {
  const ctx = { warnings: [], executed: [] };
  /** @type {Record<string, string>} */
  const pt = {};
  const testPhases = [
    { name: 'A', requires: ['missing_key'], provides: [], fn: (c) => { c.executed.push('A'); } },
  ];
  await runPhases(testPhases, ctx, pt);
  assert.deepEqual(ctx.executed, []);
  assert.ok(ctx.warnings.length > 0);
});

test('runPhases: handles async phase functions', async () => {
  const ctx = { warnings: [], executed: [] };
  /** @type {Record<string, string>} */
  const pt = {};
  const testPhases = [
    {
      name: 'Async',
      requires: [],
      provides: ['result'],
      fn: async (c) => {
        await new Promise(r => setTimeout(r, 10));
        c.executed.push('Async');
        c.result = 'done';
      },
    },
  ];
  await runPhases(testPhases, ctx, pt);
  assert.deepEqual(ctx.executed, ['Async']);
  assert.equal(ctx.result, 'done');
});

test('runPhases: relança erro crítico Pluggy e interrompe fases seguintes', async () => {
  const critical = Object.assign(new Error('retry crítico'), { criticalPluggy: true });
  let afterRan = false;
  const phases = [
    { name: 'bankSync', requires: [], provides: [], fn: async () => { throw critical; } },
    { name: 'after', requires: [], provides: [], fn: async () => { afterRan = true; } },
  ];

  await assert.rejects(runPhases(phases, { warnings: [] }, {}), error => error === critical);
  assert.equal(afterRan, false);
});

test('runPhases: erro comum vira warning e permite fases seguintes', async () => {
  let afterRan = false;
  const ctx = { warnings: [] };
  const phases = [
    { name: 'ordinary', requires: [], provides: [], fn: async () => { throw new Error('falha comum'); } },
    { name: 'after', requires: [], provides: [], fn: async () => { afterRan = true; } },
  ];

  await runPhases(phases, ctx, {});
  assert.equal(afterRan, true);
  assert.equal(ctx.warnings.length, 1);
});

async function runBankSyncIsolationCase({
  phaseName = 'bankSync', phases = 'PHASES', force = true, quiet = false,
  actual: actualOverrides = {}, utils: utilsOverrides = {},
} = {}) {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath = require.resolve('../actual');
  const utilsPath = require.resolve('../lib/utils.js');
  const cached = new Map([pipelinePath, actualPath, utilsPath].map(p => [p, require.cache[p]]));
  const actual = require('../actual');
  const utils = require('../lib/utils.js');
  const config = require('../config/config.js');
  const original = { ...config.pluggy };
  const cacheEntry = (filename, exports) => ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });
  const records = [];
  const syncCalls = [];
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    loadState: () => ({}),
    saveState: () => {},
    isBankQuietHours: () => quiet,
    markPluggySyncSuccess: () => records.push(['extrato', true]),
    markPluggyConnectionFailure: message => records.push(['extrato', false, message]),
    markBudgetDownloadRun: () => records.push(['orcamento', true]),
    markBudgetDownloadFailure: message => records.push(['orcamento', false, message]),
    ...utilsOverrides,
  }));
  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    checkServerCompat: async () => ({ ok: false, mismatch: false, apiVersion: 'test' }),
    refreshBudget: async () => { syncCalls.push('refreshBudget'); },
    runPluggyBankSync: async () => { syncCalls.push('pluggy'); return { failed: [], newTransactions: [], attempted: ['Conta'] }; },
    runNonPluggyBankSync: async () => { syncCalls.push('non-pluggy'); return { failed: [], newTransactions: [], attempted: [] }; },
    runBankSync: async () => { syncCalls.push('bank'); return { failed: [], newTransactions: [] }; },
    listPluggyAccounts: () => [],
    ...actualOverrides,
  }));
  delete require.cache[pipelinePath];
  // Instalação antiga pode ainda ter credenciais do navegador em memória: o
  // pipeline não pode consultá-las nem pedir coleta.
  Object.assign(config.pluggy, {
    githubUser: 'legado', githubPassword: 'legado', githubTotpSecret: 'legado',
    clientId: 'test-client', clientSecret: 'test-secret', itemIds: [],
  });
  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, FORCE: force, SKIP_SYNC: false });
    const ctx = { warnings: [] };
    const phase = pipeline[phases].find(candidate => candidate.name === phaseName);
    assert.ok(phase);
    await phase.fn(ctx);
    return { ctx, records, syncCalls };
  } finally {
    Object.assign(config.pluggy, original);
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

test('bankSync: ciclo completo importa pelo Actual sem catálogo nem credenciais antigas', async () => {
  const { ctx, records, syncCalls } = await runBankSyncIsolationCase();
  assert.deepEqual(syncCalls, ['refreshBudget', 'pluggy', 'non-pluggy']);
  assert.equal(ctx.bankSync.importCompleted, true);
  assert.deepEqual(records.filter(r => r[0] === 'extrato'), [['extrato', true]]);
  assert.equal(ctx.pluggyStale, undefined, 'sem estado de pedido do navegador');
  assert.equal(ctx.pluggyPending, undefined);
});

test('bankSync: instalação nova sem contas configuradas não acusa falta de catálogo/GitHub', async () => {
  const { ctx, records } = await runBankSyncIsolationCase({
    actual: {
      listPluggyAccounts: () => [],
      runPluggyBankSync: async () => ({ failed: [], newTransactions: [], attempted: [] }),
      runNonPluggyBankSync: async () => ({ failed: [], newTransactions: [], attempted: [] }),
    },
  });
  assert.deepEqual(ctx.pluggyFailed, []);
  assert.deepEqual(ctx.abFailed, []);
  assert.deepEqual(records.filter(r => r[0] === 'extrato'), [['extrato', true]]);
});

test('bankSync: silêncio noturno pula a importação; FORCE ignora o silêncio', async () => {
  const skipped = await runBankSyncIsolationCase({ force: false, quiet: true });
  assert.deepEqual(skipped.syncCalls, []);
  const forced = await runBankSyncIsolationCase({ force: true, quiet: true });
  assert.ok(forced.syncCalls.includes('pluggy'));
});

test('bankSync: falha real de importação marca o extrato como falha', async () => {
  const { ctx, records } = await runBankSyncIsolationCase({
    actual: {
      runPluggyBankSync: async () => ({ failed: [{ name: 'Conta' }], newTransactions: [], attempted: ['Conta'] }),
    },
  });
  assert.equal(ctx.bankSync.importCompleted, false);
  assert.ok(records.some(r => r[0] === 'extrato' && r[1] === false));
});

test('bankSync: todas as contas falhando também contam como importação com falha', async () => {
  const failing = async () => ({ failed: [{ name: 'Conta' }], newTransactions: [], attempted: ['Conta'] });
  const { ctx } = await runBankSyncIsolationCase({
    actual: { runPluggyBankSync: failing, runNonPluggyBankSync: failing },
  });
  assert.equal(ctx.bankSync.importCompleted, false);
});

test('bankSync: falha no refresh do orçamento marca orçamento e extrato', async () => {
  const records = [];
  await assert.rejects(() => runBankSyncIsolationCase({
    utils: {
      markBudgetDownloadFailure: message => records.push({ fonte: 'orcamento', ok: false, message }),
      markPluggyConnectionFailure: message => records.push({ fonte: 'extrato', ok: false, message }),
    },
    actual: { refreshBudget: async () => { throw new Error('servidor fora'); } },
  }), /servidor fora/);
  assert.deepEqual(records.map(r => [r.fonte, r.ok]), [
    ['orcamento', false],
    ['extrato', false],
  ]);
});

test('lightBankSync: lê o orçamento e roda runBankSync sem Pluggy nem estado agendado', async () => {
  const { ctx, records, syncCalls } = await runBankSyncIsolationCase({
    phaseName: 'lightBankSync', phases: 'LIGHT_PHASES',
  });
  assert.deepEqual(syncCalls, ['refreshBudget', 'bank']);
  assert.equal(ctx.abFailed.length, 0);
  assert.ok(!records.some(r => r[0] === 'extrato'), 'tick leve não carimba resultado de Pluggy');
  assert.deepEqual(records, [['orcamento', true]], 'só a releitura do orçamento é registrada');
});

test('runPluggyImportOnly: importa só o que já foi coletado, sem credenciais antigas nem catálogo', async () => {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath = require.resolve('../actual');
  const utilsPath = require.resolve('../lib/utils.js');
  const cached = new Map([pipelinePath, actualPath, utilsPath].map(p => [p, require.cache[p]]));
  const actual = require('../actual');
  const utils = require('../lib/utils.js');
  const config = require('../config/config.js');
  const original = { ...config.pluggy };
  const cacheEntry = (filename, exports) => ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });
  const records = [];
  const outs = [];
  const logs = [];
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    out: line => outs.push(line), log: line => logs.push(line), warn: () => {},
    markPluggySyncSuccess: () => records.push(['extrato', true]),
    markPluggyConnectionFailure: message => records.push(['extrato', false, message]),
    markBudgetDownloadRun: () => records.push(['orcamento', true]),
    markBudgetDownloadFailure: message => records.push(['orcamento', false, message]),
  }));
  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    refreshBudget: async () => {},
    runPluggyBankSync: async () => ({ failed: [], newTransactions: [], attempted: ['Conta'] }),
    shutdown: async () => {},
  }));
  delete require.cache[pipelinePath];
  // Sem github/API/catálogo: só o caminho do Actual importa o coletado.
  Object.assign(config.pluggy, { clientId: '', clientSecret: '', accounts: [], itemIds: [] });
  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, FORCE: false, SKIP_SYNC: false });
    const prevExit = process.exitCode;
    process.exitCode = undefined;
    await pipeline.runPluggyImportOnly();
    const exitCode = process.exitCode;
    process.exitCode = prevExit;
    assert.equal(exitCode, undefined);
    assert.ok(outs.includes('STATUS:OK'));
    assert.ok(!outs.some(l => l.includes('PLUGGY_DISPATCH')));
    assert.deepEqual(records.filter(r => r[0] === 'extrato'), [['extrato', true]]);
  } finally {
    Object.assign(config.pluggy, original);
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
});

async function runAccountImportCase(bankResult = { failed: [], newTransactions: [] }) {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath = require.resolve('../actual');
  const utilsPath = require.resolve('../lib/utils.js');
  const balancesPath = require.resolve('../pluggy/balances.js');
  const cached = new Map([pipelinePath, actualPath, utilsPath, balancesPath].map(p => [p, require.cache[p]]));
  const actual = require('../actual');
  const utils = require('../lib/utils.js');
  const balances = require('../pluggy/balances.js');
  const config = require('../config/config.js');
  const original = { ...config.pluggy };
  const cacheEntry = (filename, exports) => ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });
  const records = [];
  const outs = [];
  const logs = [];
  let bankSyncCalledWith = null;
  let resolveCalled = false;
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    out: line => outs.push(line), log: line => logs.push(line), warn: () => {},
    markPluggySyncSuccess: () => records.push(['extrato', true]),
    markPluggyConnectionFailure: message => records.push(['extrato', false, message]),
    markBudgetDownloadRun: () => records.push(['orcamento', true]),
    markBudgetDownloadFailure: message => records.push(['orcamento', false, message]),
  }));
  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    listPluggyAccounts: () => [{ id: 'acc-1', name: 'Conta B', pluggyId: 'p-1' }],
    refreshBudget: async () => {},
    runBankSyncForAccountId: async (id) => { bankSyncCalledWith = id; return bankResult; },
    shutdown: async () => {},
  }));
  require.cache[balancesPath] = /** @type {any} */ (cacheEntry(balancesPath, {
    ...balances,
    resolveCatalogItemForAccount: async () => { resolveCalled = true; return null; },
  }));
  delete require.cache[pipelinePath];
  Object.assign(config.pluggy, { clientId: '', clientSecret: '', accounts: [], itemIds: [] });
  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, FORCE: false, SKIP_SYNC: false });
    const prevExit = process.exitCode;
    process.exitCode = undefined;
    await pipeline.runAccountImportOnly('acc-1');
    const exitCode = process.exitCode;
    process.exitCode = prevExit;
    return { bankSyncCalledWith, resolveCalled, records, outs, logs, exitCode };
  } finally {
    Object.assign(config.pluggy, original);
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

test('importAccount: importa a conta sem catálogo, sem pedir coleta e sem tocar gates globais', async () => {
  const r = await runAccountImportCase({ failed: [], newTransactions: [] });
  assert.equal(r.bankSyncCalledWith, 'acc-1');
  assert.equal(r.resolveCalled, false, 'não resolve conexão por catálogo');
  assert.ok(r.outs.includes('STATUS:OK'));
  assert.ok(!r.exitCode);
  assert.deepEqual(r.records.filter(x => x[0] === 'extrato'), [['extrato', true]]);
});

test('importAccount: falha no import do banco ⇒ STATUS:FAIL:AB_FAIL e saída ≠ 0', async () => {
  const r = await runAccountImportCase({ failed: [{ name: 'Conta B' }], newTransactions: [] });
  assert.ok(r.outs.includes('AB_FAIL:Conta B'));
  assert.ok(r.outs.includes('STATUS:FAIL:AB_FAIL'));
  assert.ok(!r.outs.includes('STATUS:OK'));
  assert.equal(r.exitCode, 1);
  assert.ok(r.records.some(x => x[0] === 'extrato' && x[1] === false));
});

test('importAccount: o log não lista dados das transações novas', async () => {
  const r = await runAccountImportCase({
    failed: [],
    newTransactions: [{ account: 'Conta B', date: '2026-10-01', amount: -12345, notes: 'PADARIA SECRETA' }],
  });
  const text = r.logs.join('\n');
  assert.match(text, /1 transação/);
  assert.doesNotMatch(text, /PADARIA|2026-10-01|123,45|Conta B \|/);
});

async function runForcedEmailIsolationCase(forceFlag, captureForecast = false, captureMorning = false) {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath   = require.resolve('../actual');
  const utilsPath    = require.resolve('../lib/utils.js');
  const big4Path     = require.resolve('../config/big4.js');
  const emailPath    = require.resolve('../email');
  const cached = new Map([
    [pipelinePath, require.cache[pipelinePath]],
    [actualPath, require.cache[actualPath]],
    [utilsPath, require.cache[utilsPath]],
    [big4Path, require.cache[big4Path]],
    [emailPath, require.cache[emailPath]],
  ]);

  const actual = require('../actual');
  const utils  = require('../lib/utils.js');
  const email  = require('../email');
  const config = require('../config/config.js');
  const originalSmtpHost = config.email.smtpHost;
  const sent = [];
  const evaluated = [];
  const marked = [];
  const morningFetchArgs = [];
  const morningPayloads = [];
  const forecastSnapshots = new Map([['2026-08', { mode: 'envelope', available: true }]]);
  /** @type {any[]} */
  const forecastCalls = [];
  const cacheEntry = (filename, exports) => ({
    id: filename, filename, loaded: true, exports, children: [], paths: [],
  });
  const dueGate = name => () => {
    evaluated.push(name);
    return true;
  };
  const markGate = name => () => { marked.push(name); };

  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    fetchMorningBriefingData: favoriteIds => {
      morningFetchArgs.push(favoriteIds);
      return {
        onBudget: [], creditCards: [], loans: [], foreign: [],
        favorites: [{ id: 'fav-1', name: 'Conta B', balance: 12345, isCreditCard: false }],
      };
    },
    fetchExecutiveReportData: () => ({}),
    fetchBudgetForecastData: opts => {
      forecastCalls.push(opts);
      return { histMonths: [202607], fcMonths: [202608] };
    },
    loadBudgetContext: async months => ({
      mode: 'envelope', snapshots: forecastSnapshots, requestedMonths: months,
    }),
    fetchDailyReportData: () => ({}),
    fetchWeeklyReportData: () => ({}),
    fetchBig4History: async () => ({}),
    fetchAvgMonthlySpending: () => 0,
    computeReserveHealth: async () => null,
    fetchPendingMonthSchedules: () => [],
    sumScheduledIncome: () => 0,
    fetchMonthlySpendingReport: () => ({}),
  }));
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    shouldSendMorningBriefing: dueGate('morning'),
    shouldSendDailyEmail: dueGate('daily'),
    dueReportPeriod: name => { evaluated.push(name); return '2026-07-31'; },
    markReportPeriodSent: name => { marked.push(name); },
    markMorningBriefingSent: markGate('morning'),
    markDailyEmailSent: markGate('daily'),
    loadPreferences: () => ({ favoriteAccounts: ['fav-1'] }),
    wantsChannel: () => true,
    todayStr: () => '2026-07-28',
  }));
  require.cache[big4Path] = /** @type {any} */ (cacheEntry(big4Path, {
    big4Cfg: () => ({}),
  }));
  require.cache[emailPath] = /** @type {any} */ (cacheEntry(emailPath, {
    ...email,
    sendMorningBriefing: async (_emailConfig, data) => { sent.push('morning'); morningPayloads.push(data); },
    sendExecutiveReport: async () => { sent.push('monthly'); },
    sendBudgetForecastReport: async () => { sent.push('budget'); },
    sendDailyReport: async () => { sent.push('daily'); },
    sendWeeklyReport: async () => { sent.push('weekly'); },
    sendBig4Report: async () => { sent.push('big4'); },
    sendMonthlySpendingReport: async () => { sent.push('spending'); },
  }));
  delete require.cache[pipelinePath];
  config.email.smtpHost = 'smtp.test';

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({
      DRY_RUN: false,
      SKIP_SYNC: true,
      FORCE: false,
      FORCE_MORNING: false,
      FORCE_MONTHLY: false,
      FORCE_BUDGET: false,
      FORCE_DAILY: false,
      FORCE_WEEKLY: false,
      NO_NOTIFY: false,
      SETUP_PLUGGY: false,
      ANY_EMAIL_FLAG: true,
      MORNING_ONLY: forceFlag === 'FORCE_MORNING',
      [forceFlag]: true,
    });

    const ctx = {
      warnings: [],
      scheduleInfo: { schedules: [] },
      overdueSchedules: [],
      overdraftAccounts: captureMorning
        ? [{ name: 'Positiva', balance: 100000 }, { name: 'Negativa', balance: -50000 }]
        : [],
      creditCardAccounts: [],
      predictiveAlerts: [],
      overBudget: { total: 1196, categories: [{ name: 'Manutenção Residencial', group: 'Moradia', budgeted: 20000, excess: 1196 }] },
      dailyBudget: null,
      monthlyExtras: null,
      onBudgetBalances: {},
      offBudgetBalances: {},
      netWorthHistory: {},
    };
    for (const name of ['morningBriefing', 'executiveReport', 'weeklyReview']) {
      const phase = pipeline.PHASES.find(candidate => candidate.name === name);
      assert.ok(phase, `missing phase ${name}`);
      await phase.fn(ctx);
    }
    if (captureForecast) return { sent, evaluated, marked, forecastCalls, forecastSnapshots };
    if (captureMorning) return { sent, evaluated, marked, morningFetchArgs, morningPayloads };
    return { sent, evaluated, marked };
  } finally {
    config.email.smtpHost = originalSmtpHost;
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

test('doMorningBriefing: resolve IDs favoritos e entrega os saldos ao e-mail', async () => {
  const result = await runForcedEmailIsolationCase('FORCE_MORNING', false, true);
  assert.deepEqual(result.morningFetchArgs, [['fav-1']]);
  assert.deepEqual(result.morningPayloads[0].overdraftInUse.map(a => a.name), ['Negativa']);
  assert.deepEqual(result.morningPayloads[0].favoriteBalances, [
    { id: 'fav-1', name: 'Conta B', balance: 12345, isCreditCard: false },
  ]);
  // O resumo do matinal lê `overBudget` (sem piso), não os alertas preditivos.
  assert.deepEqual(result.morningPayloads[0].overBudget, {
    total: 1196,
    categories: [{ name: 'Manutenção Residencial', group: 'Moradia', budgeted: 20000, excess: 1196 }],
  });
});

test('--force-budget-email: envia o forecast com os snapshots Envelope em uma única leitura', async () => {
  const result = await runForcedEmailIsolationCase('FORCE_BUDGET', true);
  assert.deepEqual(result.sent, ['budget']);
  assert.equal(result.forecastCalls.length, 1, 'a janela vem de forecastWindowMonths, sem primeira passagem');
  assert.equal(result.forecastCalls[0].budgetMode, 'envelope');
  assert.equal(result.forecastCalls[0].budgetContextByMonth, result.forecastSnapshots);
});

for (const spec of [
  {
    name: '--force-morning-email',
    flag: 'FORCE_MORNING',
    want: { sent: ['morning'], evaluated: [], marked: [] },
  },
  {
    name: '--force-monthly-email',
    flag: 'FORCE_MONTHLY',
    want: { sent: ['monthly'], evaluated: [], marked: [] },
  },
  {
    name: '--force-budget-email',
    flag: 'FORCE_BUDGET',
    want: { sent: ['budget'], evaluated: [], marked: [] },
  },
  {
    name: '--force-daily-email',
    flag: 'FORCE_DAILY',
    want: { sent: ['daily'], evaluated: [], marked: [] },
  },
  {
    name: '--force-weekly-email',
    flag: 'FORCE_WEEKLY',
    want: { sent: ['weekly'], evaluated: [], marked: [] },
  },
]) {
  test(`${spec.name}: envia apenas o alvo e não avalia nem marca gates adjacentes`, async () => {
    assert.deepEqual(await runForcedEmailIsolationCase(spec.flag), spec.want);
  });
}

test('doWeeklyReview: entrega big4Cfg e o snapshot do ctx ao produtor do relatório semanal', async () => {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath   = require.resolve('../actual');
  const utilsPath    = require.resolve('../lib/utils.js');
  const big4Path     = require.resolve('../config/big4.js');
  const emailPath    = require.resolve('../email');
  const cached = new Map([
    [pipelinePath, require.cache[pipelinePath]],
    [actualPath, require.cache[actualPath]],
    [utilsPath, require.cache[utilsPath]],
    [big4Path, require.cache[big4Path]],
    [emailPath, require.cache[emailPath]],
  ]);

  const actual = require('../actual');
  const utils  = require('../lib/utils.js');
  const email  = require('../email');
  const config = require('../config/config.js');
  const originalSmtpHost = config.email.smtpHost;
  const big4Config = { fixedCategories: ['Moradia'] };
  const weeklyPayload = { total: 123, big4Snapshot: { currentMonth: '2026-07' } };
  /** @type {any[]} */
  let fetchArgs = [];
  /** @type {any} */
  let sentPayload;
  const cacheEntry = (filename, exports) => ({
    id: filename, filename, loaded: true, exports, children: [], paths: [],
  });

  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    loadBudgetContext: async () => ({ snapshots: new Map() }),
    fetchWeeklyReportData: (...args) => {
      fetchArgs = args;
      return weeklyPayload;
    },
  }));
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    shouldSendDailyEmail: () => false,
    dueReportPeriod: () => '2026-07-25',
    markReportPeriodSent: () => {},
    wantsChannel: () => true,
  }));
  require.cache[big4Path] = /** @type {any} */ (cacheEntry(big4Path, {
    big4Cfg: () => big4Config,
  }));
  require.cache[emailPath] = /** @type {any} */ (cacheEntry(emailPath, {
    ...email,
    sendWeeklyReport: async (_emailConfig, data) => { sentPayload = data; },
  }));
  delete require.cache[pipelinePath];
  config.email.smtpHost = 'smtp.test';

  try {
    const { PHASES: freshPhases } = require('../orchestration/pipeline.js');
    const weeklyReview = freshPhases.find(phase => phase.name === 'weeklyReview');
    assert.ok(weeklyReview);
    const ctx = { bankSync: { importCompleted: true } };
    await weeklyReview.fn(ctx);

    assert.deepEqual(fetchArgs, ['2026-07-26', big4Config, { budgetSnapshot: null }],
      'sem contexto de orçamento o snapshot é null explícito, não ausente');
    assert.equal(sentPayload, weeklyPayload);

    // O mês do último dia da semana seleciona o snapshot Envelope.
    const monthKey = '2026-07';
    const snapshot = { mode: 'envelope', available: true, month: monthKey };
    await weeklyReview.fn({ ...ctx, budgetContext: { snapshots: new Map([[monthKey, snapshot]]) } });
    assert.equal(/** @type {any} */ (fetchArgs[2]).budgetSnapshot, snapshot);
  } finally {
    config.email.smtpHost = originalSmtpHost;
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
});

// A lacuna é fotografada no início do tick, não no fim. As fases de e-mail
// carimbam os marcadores com hoje e doErrorNotifications roda depois delas —
// calcular lá zerava a lacuna e o aviso nunca saía (visto em fixture sintético na v2.69.0).
test('bankSync: fotografa lacunas de envio antes de qualquer e-mail', async () => {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const utilsPath    = require.resolve('../lib/utils.js');
  const previousPipeline = require.cache[pipelinePath];
  const previousUtils    = require.cache[utilsPath];
  const utils = require('../lib/utils.js');

  require.cache[utilsPath] = /** @type {any} */ ({
    id: utilsPath,
    filename: utilsPath,
    loaded: true,
    // Último diário há 3 dias → 2 dias encerrados sem envio.
    exports: { ...utils, loadState: () => ({ lastDailyEmail: '2026-06-03T23:00:00.000Z' }) },
  });
  delete require.cache[pipelinePath];

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DAEMON: false, SKIP_SYNC: true, DRY_RUN: true });
    const phase = pipeline.PHASES.find(p => p.name === 'bankSync');
    const ctx = { warnings: [] };
    await phase.fn(ctx);
    assert.ok(Array.isArray(ctx.missedReports), 'bankSync deve expor missedReports');
    assert.ok(
      pipeline.PHASES.find(p => p.name === 'bankSync').provides.includes('missedReports'),
      'missedReports deve estar declarado em provides',
    );
  } finally {
    if (previousPipeline) require.cache[pipelinePath] = previousPipeline;
    else delete require.cache[pipelinePath];
    if (previousUtils) require.cache[utilsPath] = previousUtils;
    else delete require.cache[utilsPath];
  }
});

// ─── Auto-reparo do SDK ──────────────────────────────────────────────────────
// O restart só pode ser pedido quando o pacote em disco REALMENTE virou a versão
// alvo. Reiniciar em cima de um reparo que não pegou troca um sistema degradado
// por um loop de restart.

function withAutoRepairPipeline(actualOverrides, fn) {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath   = require.resolve('../actual');
  const previousPipeline = require.cache[pipelinePath];
  const previousActual   = require.cache[actualPath];
  const actual = require('../actual');
  require.cache[actualPath] = /** @type {any} */ ({
    id: actualPath, filename: actualPath, loaded: true,
    exports: { ...actual, ...actualOverrides },
  });
  delete require.cache[pipelinePath];
  require('../lib/state.js').saveState({ lastSdkAutoRepair: null });
  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ NO_NOTIFY: true, DRY_RUN: false });
    return fn(pipeline);
  } finally {
    if (previousActual) require.cache[actualPath] = previousActual;
    else delete require.cache[actualPath];
    delete require.cache[pipelinePath];
    if (previousPipeline) require.cache[pipelinePath] = previousPipeline;
  }
}

test('_autoRepairSdk: reparo bem-sucedido pede restart', async () => {
  await withAutoRepairPipeline({
    isApiVersionPublished: async () => true,
    repairSdkVersion: async () => ({ ok: true, installedVersion: '26.8.1', error: null }),
  }, async (pipeline) => {
    const ctx = { warnings: [] };
    await pipeline._autoRepairSdk(ctx, { apiVersion: '26.8.0', serverVersion: '26.8.1' }, '26.8.0→26.8.1');
    assert.ok(ctx.restartRequested, 'deveria pedir restart');
    assert.match(ctx.restartRequested.reason, /26\.8\.0.*26\.8\.1/);
  });
});

test('_autoRepairSdk: reparo que falha não pede restart', async () => {
  await withAutoRepairPipeline({
    isApiVersionPublished: async () => true,
    repairSdkVersion: async () => ({ ok: false, installedVersion: '26.8.0', error: 'instalado 26.8.0, esperado 26.8.1' }),
  }, async (pipeline) => {
    const ctx = { warnings: [] };
    await pipeline._autoRepairSdk(ctx, { apiVersion: '26.8.0', serverVersion: '26.8.1' }, '26.8.0→26.8.1');
    assert.equal(ctx.restartRequested, undefined);
  });
});

test('_autoRepairSdk: versão não publicada no npm nem tenta instalar', async () => {
  let installTried = false;
  await withAutoRepairPipeline({
    isApiVersionPublished: async () => false,
    repairSdkVersion: async () => { installTried = true; return { ok: true, installedVersion: 'x', error: null }; },
  }, async (pipeline) => {
    const ctx = { warnings: [] };
    await pipeline._autoRepairSdk(ctx, { apiVersion: '26.8.0', serverVersion: '26.9.0-nightly.20260807' }, 'p');
    assert.equal(installTried, false);
    assert.equal(ctx.restartRequested, undefined);
  });
});

// Nightly não consome a tentativa: quando a versão estável sair, o reparo ainda
// tem a sua chance.
test('_autoRepairSdk: versão não publicada não gasta a tentativa do par', async () => {
  await withAutoRepairPipeline({
    isApiVersionPublished: async () => false,
    repairSdkVersion: async () => ({ ok: true, installedVersion: 'x', error: null }),
  }, async (pipeline) => {
    await pipeline._autoRepairSdk({ warnings: [] }, { apiVersion: '26.8.0', serverVersion: '26.9.0-nightly.1' }, 'par');
    const { shouldAutoRepairSdk } = require('../lib/gates.js');
    assert.equal(shouldAutoRepairSdk('par'), true);
  });
});

test('_autoRepairSdk: tentativa é marcada antes do install (morte no meio não repete)', async () => {
  await withAutoRepairPipeline({
    isApiVersionPublished: async () => true,
    repairSdkVersion: async () => {
      const { shouldAutoRepairSdk } = require('../lib/gates.js');
      assert.equal(shouldAutoRepairSdk('26.8.0→26.8.1'), false,
        'o par já deve estar marcado quando o install começa');
      return { ok: true, installedVersion: '26.8.1', error: null };
    },
  }, async (pipeline) => {
    await pipeline._autoRepairSdk({ warnings: [] }, { apiVersion: '26.8.0', serverVersion: '26.8.1' }, '26.8.0→26.8.1');
  });
});

// O estouro projetado é conteúdo do e-mail matinal, que lê
// ctx.predictiveAlerts: a fase entrega o que calculou, sem gate de anúncio.
test('alertas preditivos: a fase entrega o dado que o e-mail matinal lê', async () => {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath   = require.resolve('../actual');
  const cached = new Map([
    [pipelinePath, require.cache[pipelinePath]],
    [actualPath, require.cache[actualPath]],
  ]);
  const actual = require('../actual');
  const cacheEntry = (filename, exports) => ({
    id: filename, filename, loaded: true, exports, children: [], paths: [],
  });
  const alerts = [
    { category: 'Restaurante', groupName: 'Alimentação', kind: 'estourado', overrun: 145030,
      spent: 205030, budgeted: 60000, projectedMonthEnd: 261674, projectedOverrun: 201674,
      realizedOverrun: 145030, pctUsed: 3.42, remainingTxCount: 7 },
  ];

  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    fetchCategoryHistoryForPrediction: () => new Map(),
    computePredictiveAlerts: () => alerts,
  }));
  delete require.cache[pipelinePath];

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, FORCE: false });
    const ctx = { warnings: [], budgetMonth: { categoryGroups: [] } };
    const phase = pipeline.PHASES.find(candidate => candidate.name === 'predictiveAlerts');
    assert.ok(phase, 'missing phase predictiveAlerts');
    await phase.fn(ctx);
    assert.deepEqual(ctx.predictiveAlerts, alerts);
  } finally {
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
});

// ─── DRY_RUN não carimba gates de e-mail de 1×/mês ───────────────────────────
// sendBig4ReportEmail/sendMonthlySpendingReportEmail suprimem o ENVIO sob
// DRY_RUN, mas as marcações dos dois relatórios
// rodavam sem guarda — diferente dos blocos monthly/budget, que têm
// `if (!DRY_RUN)`. Um `--dry-run` no último dia do mês ≥20h carimbava os dois
// gates e o tick das 22h os encontrava fechados: os dois e-mails que só
// existem 1×/mês nunca saíam, sem erro nem alerta.

async function runExecutiveReportEmailCase({ dryRun, run = null }) {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath   = require.resolve('../actual');
  const emailPath    = require.resolve('../email');
  const utilsPath    = require.resolve('../lib/utils.js');
  const cached = new Map([
    [pipelinePath, require.cache[pipelinePath]],
    [actualPath, require.cache[actualPath]],
    [emailPath, require.cache[emailPath]],
    [utilsPath, require.cache[utilsPath]],
  ]);
  const actual = require('../actual');
  const email  = require('../email');
  const utils  = require('../lib/utils.js');
  const { writeParameters } = require('./_setup');
  const cacheEntry = (filename, exports) => ({
    id: filename, filename, loaded: true, exports, children: [], paths: [],
  });

  const marks = { big4: 0, spending: 0 };
  const sends = { big4: 0, spending: 0 };
  const deliveries = [];
  let smtpFailure = false;

  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    loadBudgetContext: async () => ({ snapshots: new Map() }),
    fetchBig4History: async (_months, _cfg, { referenceDate }) => ({ referenceDate }),
    fetchMonthlyReportExtras: async ({ through }) => ({ goalProgress: { cutoff: through.getDate() } }),
    fetchExecutiveReportData: (year, month, { asOfDate }) => ({ year, month, asOfDate }),
    buildClosedNetWorthSnapshot: (history, month) => {
      assert.deepEqual(history, { '2026-10': 9000000, '2026-09': 10000000 });
      assert.equal(month, '2026-10');
      return { current: 8800000, delta: -15000 };
    },
    fetchWeeklyReportData: endDate => ({ startDate: '2026-10-25', endDate }),
    fetchBudgetForecastData: ({ referenceDate }) => ({ referenceDate }),
    fetchAvgMonthlySpending: () => 0,
    computeReserveHealth: async () => null,
    fetchPendingMonthSchedules: () => [],
    sumScheduledIncome: () => 0,
    fetchMonthlySpendingReport: month => ({ month }),
  }));
  require.cache[emailPath] = /** @type {any} */ (cacheEntry(emailPath, {
    ...email,
    sendBig4Report: async (_cfg, { referenceDate }) => {
      sends.big4++;
      deliveries.push(['big4', referenceDate.getMonth() + 1]);
    },
    sendMonthlySpendingReport: async (_cfg, { month }) => {
      sends.spending++;
      if (smtpFailure) throw new Error('SMTP indisponível');
      deliveries.push(['spending', month]);
    },
    sendExecutiveReport: async (_cfg, { year, month, asOfDate, goalProgress, netWorth }) => {
      deliveries.push(['monthly', year, month, asOfDate, goalProgress.cutoff, netWorth.current, netWorth.delta]);
    },
    sendWeeklyReport: async (_cfg, { endDate, dataNotice }) => {
      deliveries.push(['weekly', endDate, ...(dataNotice?.pluggyStale ? ['desatualizado'] : [])]);
    },
    // Sem data de referência: a mesma leitura da página Projeção.
    sendBudgetForecastReport: async (_cfg, { referenceDate }) => {
      deliveries.push(['budget', referenceDate]);
    },
  }));
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    dueReportPeriod: run ? utils.dueReportPeriod : name => ['big4', 'spending'].includes(name) ? '2026-07-31' : null,
    wantsChannel: () => true,
    shouldSendDailyEmail: () => false,
    markReportPeriodSent: run ? utils.markReportPeriodSent : name => { marks[name]++; },
  }));
  writeParameters({
    email: { smtpHost: 'smtp.test', smtpPort: 587, smtpUser: 'u', smtpPass: 'p', from: 'a@b.c', to: 'd@e.f' },
  });
  delete require.cache[pipelinePath];

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({
      DRY_RUN: dryRun, ANY_EMAIL_FLAG: false, MORNING_ONLY: false,
      FORCE_MONTHLY: false, FORCE_BUDGET: false, NO_NOTIFY: true,
    });
    const phase = pipeline.PHASES.find(candidate => candidate.name === 'executiveReport');
    assert.ok(phase, 'missing phase executiveReport');
    if (run) {
      const weekly = pipeline.PHASES.find(candidate => candidate.name === 'weeklyReview');
      assert.ok(weekly);
      await run(deliveries, async (iso, { imported = true, failSmtp = false } = {}) => {
        smtpFailure = failSmtp;
        const ctx = {
          warnings: [], bankSync: { importCompleted: imported }, periodicEmailTickAt: new Date(iso),
          netWorthHistory: { '2026-10': 9000000, '2026-09': 10000000 },
        };
        if (!dryRun) utils.initPeriodicEmails(ctx.periodicEmailTickAt);
        await phase.fn(ctx);
        await weekly.fn(ctx);
      });
    } else {
      await phase.fn({ warnings: [], bankSync: { importCompleted: true } });
    }
    return { marks, sends };
  } finally {
    writeParameters();
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

test('executiveReport: dry-run não carimba os gates de Big 4 e Orçado vs Realizado', async () => {
  const { marks, sends } = await runExecutiveReportEmailCase({ dryRun: true });
  assert.equal(sends.big4, 0, 'dry-run não envia Big 4');
  assert.equal(sends.spending, 0, 'dry-run não envia Orçado vs Realizado');
  assert.equal(marks.big4, 0, 'dry-run não carimba a edição do Plano Consciente');
  assert.equal(marks.spending, 0, 'dry-run não carimba a edição de Orçado vs Realizado');
});

test('executiveReport: envio real carimba os gates de Big 4 e Orçado vs Realizado', async () => {
  const { marks, sends } = await runExecutiveReportEmailCase({ dryRun: false });
  assert.equal(sends.big4, 1, 'envio real envia Big 4');
  assert.equal(sends.spending, 1, 'envio real envia Orçado vs Realizado');
  assert.equal(marks.big4, 1, 'envio real carimba a edição do Plano Consciente');
  assert.equal(marks.spending, 1, 'envio real carimba a edição de Orçado vs Realizado');
});

function isolatePeriodicState(t) {
  const { saveState, loadState } = require('../lib/state.js');
  const keys = ['lastActualSync', 'date', 'lastMonthlyEmail', 'lastWeeklyEmail', 'lastBig4Email',
    'lastMonthlySpendingReport', 'lastBudgetForecastEmail', 'periodicEmailsStart', 'periodicEmailOutages'];
  const saved = loadState();
  const fields = keys.flatMap(key => [key, key + 'Period']);
  saveState(Object.fromEntries(fields.map(key => [key, null])));
  t.after(() => saveState(Object.fromEntries(fields.map(key => [key, saved[key] ?? null]))));
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-03T22:05:00-03:00') });
}

test('banco com falha segura um dia; depois semanal e mensais saem uma vez só', async t => {
  const { initPeriodicEmails } = require('../lib/gates.js');
  isolatePeriodicState(t);

  await runExecutiveReportEmailCase({
    dryRun: false,
    run: async (deliveries, tick) => {
      const failingTick = iso => {
        t.mock.timers.setTime(Date.parse(iso));
        return tick(iso, { imported: false });
      };
      initPeriodicEmails(new Date('2026-10-31T22:00:00-03:00'));
      await failingTick('2026-11-03T22:05:00-03:00');
      await failingTick('2026-11-04T19:05:00-03:00');
      assert.deepEqual(deliveries, []);

      await failingTick('2026-11-04T22:05:00-03:00');
      assert.deepEqual(deliveries.map(item => item[0]),
        ['monthly', 'big4', 'spending', 'budget', 'weekly']);
      assert.deepEqual(deliveries.at(-1), ['weekly', '2026-11-01', 'desatualizado']);

      await failingTick('2026-11-05T22:05:00-03:00');
      await failingTick('2026-11-09T22:05:00-03:00');
      assert.equal(deliveries.length, 5);
      await failingTick('2026-11-10T22:05:00-03:00');
      await failingTick('2026-11-11T22:05:00-03:00');
      assert.equal(deliveries.length, 6);
      assert.deepEqual(deliveries.at(-1), ['weekly', '2026-11-08', 'desatualizado']);
    },
  });
});

test('relatórios da mesma noite retomam só a edição pendente após falha de importação ou SMTP', async t => {
  const { loadState } = require('../lib/state.js');
  const { initPeriodicEmails } = require('../lib/gates.js');
  isolatePeriodicState(t);

  await runExecutiveReportEmailCase({
    dryRun: false,
    run: async (deliveries, tick) => {
      initPeriodicEmails(new Date('2026-10-31T22:00:00-03:00'));
      await tick('2026-11-03T21:59:00-03:00');
      await tick('2026-11-03T22:05:00-03:00', { imported: false });
      assert.deepEqual(deliveries, []);

      // O serviço perdeu a janela. Pela manhã o SMTP aceita todos menos um.
      t.mock.timers.setTime(Date.parse('2026-11-04T07:10:00-03:00'));
      await tick('2026-11-04T07:10:00-03:00', { failSmtp: true });
      assert.deepEqual(deliveries, [
        ['monthly', 2026, 10, 20261101, 31, 8800000, -15000], ['big4', 11], ['budget', undefined], ['weekly', '2026-11-01'],
      ]);
      assert.equal(loadState().lastMonthlySpendingReportPeriod, null);
      assert.equal(loadState().lastWeeklyEmailPeriod, '2026-10-31');

      t.mock.timers.setTime(Date.parse('2026-11-05T07:10:00-03:00'));
      await tick('2026-11-05T07:10:00-03:00');
      await tick('2026-11-05T13:10:00-03:00');
      assert.equal(deliveries.length, 5);
      assert.deepEqual(deliveries.at(-1), ['spending', '2026-10']);
      assert.equal(loadState().lastMonthlySpendingReportPeriod, '2026-10-31');
    },
  });
});

// ─── syncFingerprint: sem LLM ────────────────────────────────────────────────

test('syncFingerprint não chama o LLM, calcula hasChanged e salva o fingerprint', async () => {
  const { loadState, saveState } = require('../lib/state.js');
  const pipeline = require('../orchestration/pipeline.js');
  const phase = pipeline.PHASES.find(p => p.name === 'syncFingerprint');
  assert.ok(phase);
  assert.deepEqual(phase.provides, ['hasChanged', 'currFingerprint']);
  assert.equal(PHASES.some(p => p.name === 'claudeSummary'), false, 'o resumo do sync pelo LLM saiu');
  const src = require('node:fs').readFileSync(require.resolve('../orchestration/pipeline.js'), 'utf8');
  assert.doesNotMatch(src, /claudeSummarize|ctx\.summary/);

  saveState({ fingerprint: null });
  pipeline.setFlags({ FORCE: true, DRY_RUN: false });
  try {
    const ctx = {
      warnings: [], onBudgetBalances: {}, offBudgetBalances: {}, daySummary: null, scheduleInfo: null,
      abFailed: [], negativeAccounts: [], overdraftAccounts: [], creditCardAccounts: [], loanAccounts: [],
      monthlyExtras: null, overdueSchedules: [], pluggyFailed: [], budgetContext: null,
    };
    await phase.fn(ctx);
    assert.equal(ctx.hasChanged, true);
    assert.ok(loadState().fingerprint, 'fingerprint salvo');
  } finally {
    pipeline.setFlags({ FORCE: false });
    saveState({ fingerprint: null });
  }
});

// ─── daySummary: origem das categorias da IA ─────────────────────────────────

/**
 * @param {(result: any) => number} record
 * @param {(ctx: any) => Promise<void>} fn
 */
async function withDaySummaryAutoCategorize(record, fn) {
  const paths = {
    pipeline: require.resolve('../orchestration/pipeline.js'),
    actual: require.resolve('../actual'),
    llm: require.resolve('../integrations/llm'),
    importRules: require.resolve('../actual/import-rules/index.js'),
  };
  const cached = new Map(Object.values(paths).map(p => [p, require.cache[p]]));
  const cacheEntry = (filename, exports) => ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });
  const actual = require('../actual');
  const llm = require('../integrations/llm');
  const importRules = require('../actual/import-rules/index.js');
  const config = require('../config/config.js');
  const originalLlm = { apiKey: config.llm.apiKey, autoCategorize: config.llm.autoCategorize };
  const txn = { id: 'tx-1', account: 'Conta', amount: -1000, notes: 'LOJA', payee: 'Loja' };
  const suggestion = { id: 'tx-1', description: 'LOJA', categoryName: 'Comida', confidence: 'alta' };

  require.cache[paths.actual] = /** @type {any} */ (cacheEntry(paths.actual, {
    ...actual,
    fetchTodayTransactions: async () => [txn],
    buildDaySummary: () => ({ txnCount: 1, totalIncome: 0, totalSpent: 1000, byCategory: [] }),
    extractUncategorized: () => [txn],
    applyCategorizations: async () => ({ applied: [{ ...suggestion, categoryId: 'c-food' }], skipped: [], dryRun: false }),
    fetchOutliers: () => ({ items: [] }),
    fetchMonthCategorizationRate: async () => null,
  }));
  require.cache[paths.llm] = /** @type {any} */ (cacheEntry(paths.llm, { ...llm, suggestCategories: async () => [suggestion] }));
  require.cache[paths.importRules] = /** @type {any} */ (cacheEntry(paths.importRules, { ...importRules, recordAiCategorizations: record }));
  delete require.cache[paths.pipeline];
  config.llm.apiKey = 'test-key';
  config.llm.autoCategorize = 'apply';
  try {
    const pipeline = require('../orchestration/pipeline.js');
    const phase = pipeline.PHASES.find(p => p.name === 'daySummary');
    assert.ok(phase);
    const ctx = { warnings: [], reportAccounts: [] };
    await phase.fn(ctx);
    await fn(ctx);
  } finally {
    Object.assign(config.llm, originalLlm);
    for (const [filename, entry] of cached) {
      if (entry) require.cache[filename] = entry;
      else delete require.cache[filename];
    }
  }
}

test('daySummary registra a origem das categorias que a IA gravou', async () => {
  // Fails if AI-written categories never reach the import-rule sidecar.
  const recorded = [];
  await withDaySummaryAutoCategorize(result => { recorded.push(result); return result.applied.length; }, async ctx => {
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0], ctx.categorizedApplied);
    assert.deepEqual(ctx.warnings, []);
  });
});

test('daySummary: falha ao registrar a origem avisa e não derruba a categorização', async () => {
  // Fails if a sidecar error aborts the day summary or goes unreported.
  await withDaySummaryAutoCategorize(() => { throw new Error('database is locked'); }, async ctx => {
    assert.equal(ctx.categorizedApplied.applied.length, 1);
    assert.ok(ctx.daySummary);
    assert.deepEqual(ctx.warnings.map(w => w.phase), ['aiCategorizationOrigin']);
    assert.match(ctx.warnings[0].msg, /database is locked/);
  });
});

// ─── patrimônio com USD: PTAX atual em todos os consumidores ─────────────────

test('PHASES: indicadores roda antes de monthlyReport e executiveReport (PTAX atual na série)', () => {
  const names = PHASES.map(phase => phase.name);
  assert.ok(names.indexOf('indicadores') < names.indexOf('monthlyReport'));
  assert.ok(names.indexOf('indicadores') < names.indexOf('executiveReport'));
  assert.ok(PHASES.find(phase => phase.name === 'indicadores').provides.includes('indicadores'));
});

async function runExecutiveJanuaryFirst(t, readNetWorth, indicadores) {
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const actualPath   = require.resolve('../actual');
  const emailPath    = require.resolve('../email');
  const cached = new Map([[pipelinePath, require.cache[pipelinePath]], [actualPath, require.cache[actualPath]], [emailPath, require.cache[emailPath]]]);
  const actual = require('../actual');
  const email  = require('../email');
  const { writeParameters } = require('./_setup');
  const entry = (filename, exports) => ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });
  const sent = [];
  const calls = [];
  const history = {
    '2026-11': 10000000,
    '2026-12': { balances: { Conta: 8500000 }, usd: { balance: 100000, ptax: 5 } },
    '2027-01': 9005000,
  };
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T10:00:00-03:00') });

  require.cache[actualPath] = /** @type {any} */ (entry(actualPath, {
    ...actual,
    fetchExecutiveReportData: () => ({}),
    buildClosedNetWorthSnapshot: (historyArg, month, ptax) => {
      calls.push({ history: historyArg, month, ptax });
      return readNetWorth(historyArg, month);
    },
  }));
  require.cache[emailPath] = /** @type {any} */ (entry(emailPath, { ...email, sendExecutiveReport: async (_c, data) => { sent.push(data); } }));
  writeParameters({ email: { smtpHost: 'smtp.test', smtpPort: 587, smtpUser: 'u', smtpPass: 'p', from: 'a@b.c', to: 'd@e.f' } });
  delete require.cache[pipelinePath];

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, ANY_EMAIL_FLAG: false, MORNING_ONLY: false, FORCE_MONTHLY: true, FORCE_BUDGET: false, NO_NOTIFY: true });
    const phase = pipeline.PHASES.find(p => p.name === 'executiveReport');
    await phase.fn({ warnings: [], monthlyExtras: {}, netWorthHistory: history, indicadores });
    return { sent, calls, history };
  } finally {
    writeParameters();
    for (const [filename, e] of cached) {
      if (e) require.cache[filename] = e; else delete require.cache[filename];
    }
  }
}

test('Executivo no dia 1 usa o fechamento de dezembro na virada do ano', async t => {
  const snapshot = { current: 9000000, prev: 10000000, delta: -1000000, pct: 10, prevMonth: '2026-11' };
  const { sent, calls, history } = await runExecutiveJanuaryFirst(t, () => snapshot);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.month, '2026-12');
  assert.deepEqual(calls[0]?.history, history);
  assert.deepEqual(sent[0]?.netWorth, snapshot);
});

test('Executivo no dia 1 sai mesmo quando a leitura do patrimônio falha', async t => {
  const { sent, calls } = await runExecutiveJanuaryFirst(t, () => {
    throw new Error('banco indisponível');
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.month, '2026-12');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.netWorth, null);
});

test('Executivo leva a cotação do envio à leitura do patrimônio', async t => {
  const dolar = { value: 5.4, refDate: '2026-12-31', available: true };
  const { calls } = await runExecutiveJanuaryFirst(t, () => null, { series: { dolar } });
  assert.equal(calls[0]?.ptax, 5.4);
});
