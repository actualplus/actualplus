'use strict';
// Guardião de "um assunto, um número" (PLAN.md de 2026-09-15): receita, despesa,
// resultado, entradas, transferências e aportes têm o MESMO valor em toda tela e
// e-mail que os mostra. Chama as mesmas funções que as páginas usam, via
// `tools/auditoria-valores.js` — a ferramenta que roda contra fixture sintético.
//
// A fixture carrega o schema REAL do Actual (`tests/fixtures/actual-schema.sql`,
// DDL de fixture sintético sem dado) e um caso de cada coisa que já fez as consultas
// divergirem: reembolso, estorno de receita, categoria oculta, sem categoria
// (débito e crédito),
// conta USD (despesa e receita), categoria mesclada, Xfers sem vínculo, transferência vinculada a
// off-budget e a conta fechada, rendimento na conta de investimento e
// lançamento com data futura no mês corrente.
//
// Consumidor novo que calcule um desses assuntos por conta própria quebra aqui.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-um-numero-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;
// Cartão configurado por ID, como em fixture sintético: sem ele "Cartões" não existiria em
// superfície nenhuma e o assunto passaria verde sem ter sido comparado.
config.actualBudget.contas = [...config.actualBudget.contas, { id: 'cartao', rotulo: 'Cartão', papel: 'cartao' }];
config.actualBudget.accounts = [...config.actualBudget.accounts, { id: 'cartao', name: 'Cartão' }];

const { buildFixture, payslipDocFixture } = require('./_um-numero-fixture.js');
const { auditMonth, auditWeek, auditCashHorizon, auditPillars, auditCurrentPillars, findDivergences, monthRange, printedCents, printedResult } = require('../tools/auditoria-valores.js');

// `contas` e `cartoes`: o Executivo imprimia os saldos de hoje enquanto o Orçado vs
// Realizado do mesmo mês e a página Contas imprimiam o fim do mês (fixture sintético, ago/2026).
const SUBJECTS = ['receita', 'despesa', 'resultado', 'entradas', 'saidas', 'transferencias', 'aportes', 'contas', 'cartoes',
  'fixos', 'gasto livre', 'outros'];
// Pilares: o corte "Por pilar" do Dashboard × o Plano Consciente. Os grupos pequenos
// (Encargos, Pessoal) caem no "Outros" por grupo do Dashboard, e o pilar deles não pode.
const PILLARS = ['fixos', 'gasto livre', 'outros'];
config.actualBudget.fixedCategories = ['Moradia', 'Encargos'];
config.actualBudget.guiltFreeCategories = ['Pessoal'];

buildFixture(dbPath, { budgetType: 'tracking' });
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function describeAudit(audit) {
  return Object.entries(audit)
    .map(([subject, surfaces]) => `${subject}: ${Object.entries(surfaces)
      .filter(([, value]) => value != null)
      .map(([surface, value]) => `${surface}=${value}`).join(', ')}`)
    .join('\n');
}

const REGIMES = [
  { label: 'agosto fechado', month: '2026-08', now: new Date(2026, 8, 15, 12) },
  { label: 'setembro, dia 1', month: '2026-09', now: new Date(2026, 8, 1, 12) },
  { label: 'setembro, dia 15', month: '2026-09', now: new Date(2026, 8, 15, 12) },
  { label: 'setembro, dia 25', month: '2026-09', now: new Date(2026, 8, 25, 12) },
  { label: 'setembro, último dia', month: '2026-09', now: new Date(2026, 8, 30, 12) },
  { label: 'setembro fechado', month: '2026-09', now: new Date(2026, 9, 1, 12) },
];

for (const regime of REGIMES) {
  for (const subject of SUBJECTS) {
    test(`${subject} tem um número só — ${regime.label}`, t => {
      t.mock.timers.enable({ apis: ['Date'], now: regime.now });
      const audit = auditMonth(regime.month, { now: regime.now });
      assert.equal(findDivergences(audit).includes(subject), false, describeAudit(audit));
      if (PILLARS.includes(subject)) {
        assert.ok(Object.values(audit[subject]).every(v => v != null), describeAudit(audit));
      }
    });
  }
}

// A folga do Dashboard e a visão "Saldo bancário" dos 60 dias da Projeção partem
// do mesmo dinheiro e tiram as mesmas saídas até o salário. (Até 16/09/2026 a
// manchete ignorava o agendamento atrasado; a regra de então media o fim do mês.)
for (const regime of REGIMES.filter(r => r.month === '2026-09' && r.now.getMonth() === 8)) {
  test(`saldo bancário e saídas até o salário têm um número só — ${regime.label}`, t => {
    t.mock.timers.enable({ apis: ['Date'], now: regime.now });
    const audit = auditCashHorizon({ now: regime.now });
    assert.deepEqual(findDivergences(audit), [], describeAudit(audit));
    for (const subject of ['saldo bancário hoje', 'saídas até o salário']) {
      assert.ok(Object.values(audit[subject]).every(v => v != null), describeAudit(audit));
    }
  });
}

// Previdência de folha extraordinária creditada: fica fora de Investimentos e da
// receita em toda superfície; segue como campo informativo.
test('investimentos e não alocado têm um número só, sem a previdência extraordinária', async t => {
  const { payslipStore } = require('../actual/holerite.js');
  const { fetchMonthlySpendingReport, buildAllocationSummary } = require('../actual/insights.js');
  const { fetchBig4History } = require('../actual/big4.js');
  const { big4Cfg } = require('../config/big4.js');
  const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
  const { runTool } = require('../daemon/mcp-tool-calls.js');
  const { fakeSources } = require('./_mcp-fixture.js');
  const now = new Date(2026, 8, 15, 12);
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.method(payslipStore, 'read', payslipDocFixture);
  const audit = auditMonth('2026-06', { now });
  const spending = fetchMonthlySpendingReport('2026-06', undefined, 0, { budgetSnapshot: null });
  const allocation = buildAllocationSummary(spending, { isCurrentMonth: false });
  const history = await fetchBig4History(3, big4Cfg(), { referenceDate: now });
  const june = history.history.find(month => month.monthKey === '2026-06');
  const mcp = await runTool({ ...fakeSources(), plano: async () => ({ ...spending, allocation }) },
    'plano', { mes: '2026-06' });

  // Mensal (R$ 1.000) entra; PLR (R$ 300) só no campo informativo.
  assert.equal(spending.pillars.investment.amount, 100_000);
  assert.equal(spending.investimento.payrollExtraordinary, 30_000);
  assert.equal(june.investment.amount, 100_000);
  assert.equal(audit.aportes['Relatórios · grade'], 100_000, describeAudit(audit));
  assert.equal(audit.aportes['Plano'], 100_000);
  assert.equal(mcp.pilares.investimentos.valor, 1_000);
  assert.equal(mcp.pilares.investimentos.previdenciaExtraordinaria, 300);
  assert.match(buildMonthlySpendingDocument(spending).text, /Investimentos[^\n]*1\.000,00/);
  assert.equal(june.unallocated.amount, allocation.unallocated);
  assert.equal(audit.receita['Relatórios · grade'],
    allocation.incomeBasis + allocation.extraordinaryIncome, describeAudit(audit));
});

test('findDivergences ignora superfície que não mostra o assunto', () => {
  assert.deepEqual(findDivergences({
    receita: { a: 100, b: null, c: 100 },
    despesa: { a: 50, b: 51 },
    aportes: { a: null, b: null },
  }), ['despesa']);
});

test('monthRange inclui as duas pontas e atravessa o ano', () => {
  assert.deepEqual(monthRange('2025-11', '2026-02'), ['2025-11', '2025-12', '2026-01', '2026-02']);
  assert.deepEqual(monthRange('2026-03', '2026-03'), ['2026-03']);
});

test('contas e cartões são comparados de verdade (não passam vazios)', () => {
  const closed = auditMonth('2026-08', { now: new Date(2026, 8, 15, 12) });
  const current = auditMonth('2026-09', { now: new Date(2026, 8, 15, 12) });
  // Mês fechado: página Contas e e-mail Executivo (o Orçado vs Realizado não
  // imprime mais saldos — o fechamento é do Executivo).
  assert.ok(Object.values(closed.contas).filter(v => v != null).length >= 2, describeAudit(closed));
  assert.ok(Object.values(closed.cartoes).filter(v => v != null).length >= 2, describeAudit(closed));
  assert.ok(Object.values(current.cartoes).filter(v => v != null).length >= 2, describeAudit(current));
});

test('Outras transferências da grade entram na comparação (não passam vazias)', () => {
  const closed = auditMonth('2026-08', { now: new Date(2026, 8, 15, 12) });
  const surface = 'Relatórios · grade · Outras transferências − Aportes líquidos';
  assert.notEqual(closed.transferencias[surface], null, describeAudit(closed));
  assert.notEqual(closed.transferencias[surface], 0, 'a fixture precisa mover o caixa por transferência');
});

test('gasto da semana: impresso, dado, Destino e fonte única têm um número só', t => {
  for (const end of ['2026-08-16', '2026-08-23', '2026-09-13']) {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 8, 15, 12) });
    const audit = auditWeek(end);
    assert.equal(findDivergences(audit).length, 0, describeAudit(audit));
    assert.ok(Object.values(audit['gasto da semana']).every(v => v != null), describeAudit(audit));
    t.mock.timers.reset();
  }
});

test('printedCents e printedResult leem o sinal como o e-mail o imprime', () => {
  assert.equal(printedCents('Despesas: R$\u00a01.234,56.', 'Despesas'), 123456);
  assert.equal(printedCents("Saldo: −R$ 1.000,00", "Saldo"), -100000);
  assert.equal(printedCents('Outra: R$ 1,00', 'Saldo'), null);
  assert.equal(printedResult('Déficit do mês: R$ 26.277,67.'), -2627767);
  assert.equal(printedResult('Déficit do mês: −R$ 26.277,67.'), -2627767);
  assert.equal(printedResult('Resultado do mês: +R$ 10,00.'), 1000);
});

// Alvo de aporte com piso percentual (decisão de 01/10/2026): o alvo que o Plano
// cobra, o do e-mail semanal, o do gráfico "Evolução do plano" e o que a folga
// diária reserva são o MESMO número em todo regime do mês — e no mês fechado o
// Plano, o histórico do Big 4 e o Executivo também.
const APORTE_TARGETS = ['alvo de investimentos R$', 'alvo da reserva R$'];
for (const regime of REGIMES) {
  test(`alvo de aporte com piso tem um número só — ${regime.label}`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: regime.now });
    const orig = [config.actualBudget.investmentRatioMin, config.actualBudget.savingsRatioMin];
    config.actualBudget.investmentRatioMin = 0.05;
    config.actualBudget.savingsRatioMin = 0.05;
    try {
      const closed = regime.now > new Date(Number(regime.month.slice(0, 4)), Number(regime.month.slice(5)), 0, 23);
      const audit = closed
        ? await auditPillars(regime.month, { now: regime.now })
        : await auditCurrentPillars({ now: regime.now });
      for (const subject of APORTE_TARGETS) {
        assert.equal(findDivergences(audit).includes(subject), false, describeAudit(audit));
        const valores = Object.values(audit[subject]).filter(v => v != null);
        assert.ok(valores.length >= 2, describeAudit(audit));
        // No mês em andamento a fixture não tem receita-base (um mês só de
        // histórico, sem referência): sem base não existe piso, e o alvo é o
        // agendado. A igualdade continua valendo; o piso se prova no fechado.
        if (closed) assert.ok(valores[0] > 0, `${subject}: piso de 5% não virou alvo\n${describeAudit(audit)}`);
      }
    } finally {
      [config.actualBudget.investmentRatioMin, config.actualBudget.savingsRatioMin] = orig;
    }
  });
}

// Agendamentos (página nova de 08/10/2026): o pendente do mês em andamento é o mesmo
// da Agenda do Dashboard — as ocorrências de saída que a timeline dá como não pagas,
// pelo vencimento original no mês —, e o custo mensal fecha com a soma dos pilares.
for (const regime of REGIMES) {
  test(`agendamentos: pendente do mês e custo por pilar têm um número só — ${regime.label}`, () => {
    const { fetchSchedulesPage } = require('../actual/agendamentos.js');
    const { _fetchKnownCashTimeline } = require('../actual/cash-events.js');
    const { withDb } = require('../actual/db.js');
    const dates = require('../lib/dates.js');
    const page = fetchSchedulesPage(undefined, regime.now);
    const month = dates.monthKey(regime.now);
    const events = withDb(db => _fetchKnownCashTimeline(db, {
      todayInt: dates.abDateInt(regime.now),
      endInclusiveInt: dates.abDateInt(new Date(regime.now.getFullYear(), regime.now.getMonth() + 1, 10)),
    }).events);
    const agenda = events
      .filter(event => event.kind === 'schedule' && event.amount < 0 && event.originalDueDate.startsWith(month))
      .reduce((sum, event) => sum - event.amount, 0);
    assert.equal(page.months[0].pending, agenda);
    const pillars = Object.values(page.byPillar).reduce((sum, pillar) => sum + pillar.total, 0);
    assert.equal(pillars, page.monthlyCost);
  });
}

// Receita extraordinária creditada (13º, PLR, abono) é fonte na composição do
// Plano sem entrar na receita-base dos pilares. O não alocado e o déficit do
// mesmo mês precisam ser o mesmo número no Plano, no Fluxo do Dashboard e no MCP.
test('receita extraordinária: não alocado e déficit têm um número só entre Plano, Dashboard e MCP', async () => {
  const { buildAllocationSummary } = require('../actual/insights.js');
  const { compositionView } = require('../web/plano-model.js');
  const { moneyFlowView } = require('../web/dashboard-model.js');
  const { runTool } = require('../daemon/mcp-tool-calls.js');
  const { fakeSources } = require('./_mcp-fixture.js');
  const spending = {
    month: '2026-06',
    budgetSemantics: { mode: 'tracking' },
    income: { received: 800_000, pillarBase: 800_000, effective: 800_000,
      resultReceived: 1_100_000, payroll: { state: 'regular', extraordinaryCreditedNet: 300_000 } },
    fixos: { spent: 950_000 }, guiltFree: { spent: 0 }, other: { spent: 0 },
    hiddenExpenses: 0, unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 }, reserva: { netFlow: 0 },
  };
  const summary = buildAllocationSummary(spending, { isCurrentMonth: false });
  const composition = compositionView({ allocation: summary, classification: { enabled: { guiltFree: true } } });
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 1_100_000 }],
    spending: [{ group: 'Moradia', groupKind: 'name', value: 950_000 }],
    totals: { income: 1_100_000, expense: 950_000 },
  };
  const moneyFlow = moneyFlowView(flow, { monthResult: summary.monthResult, allocation: summary });
  const mcp = await runTool({ ...fakeSources(), plano: async () => ({
    ...spending, income: spending.income, expenses: { total: 950_000 },
    pillars: { fixed: { amount: 950_000, pct: 118.75, target: 60, targetAmount: 480_000,
      targetKind: 'ratio', ok: false, state: 'fail', reason: null, partial: false } },
    allocation: summary,
  }) }, 'plano', { mes: '2026-06' });

  assert.equal(summary.extraordinaryIncome, 300_000);
  assert.equal(summary.unallocated, 150_000);
  assert.equal(summary.deficit, 0);
  assert.equal(composition.unallocated, summary.unallocated);
  assert.equal(composition.deficitAmount, summary.deficit);
  assert.equal(moneyFlow.cash, summary.unallocated);
  assert.equal(moneyFlow.deficit, summary.deficit);
  assert.equal(mcp.composicao.naoAlocado, 1_500);
  assert.equal(mcp.composicao.deficit, 0);
  assert.deepEqual(mcp.composicao.receitaExtraordinaria, { valor: 3_000, natureza: 'observed' });
  assert.equal(mcp.pilares.ponte.residual, 0);
});
