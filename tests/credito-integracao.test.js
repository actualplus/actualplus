'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { creditoCurtoPrazoView, creditAttentionView, creditAttentionFacts } = require('../web/dashboard-model.js');
const { createForLocale, accountFinancialSummary } = require('../web/contas-model.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources, CONTAS_DIVIDAS } = require('./_mcp-fixture.js');
const { computeCreditShortTermMonth, dailyBalances, fetchLast30dUsage } = require('../actual/credito-curto-prazo.js');

const pt = createForLocale(createLocaleContext('pt-BR'));
const en = createForLocale(createLocaleContext('en'));

function cell(valor, over = {}) {
  return { valor, unidade: 'razao', numerador: valor, denominador: 1, formula: 'f', escopo: 'e', natureza: 'measured', motivo: null, ...over };
}

test('dashboard: creditoCurtoPrazoView marca atenção pelo motivo mais grave e não cria card', () => {
  const block = {
    mes: '2026-05', parcial: false,
    chequeEspecial: { total: { faixa: 'atencao', diasNegativo: { valor: 18 }, picoUso: { valor: 0.4 } } },
    cartao: { cartoes: [{ nome: 'Cartão A', faixaUso: 'critico', usoNoFechamento: cell(0.75), faixaFatura: 'atencao', faturaSobreReceita: cell(0.3) }],
      total: { faixaUso: 'critico', usoNoFechamento: cell(0.75), faixaFatura: 'atencao', faturaSobreReceita: cell(0.3) } },
    sinais: { parcelamentoFatura: { ocorreu: true } },
    usoCombinado: { faixa: 'atencao', pico: cell(0.5) },
  };
  const view = creditoCurtoPrazoView(block);
  assert.equal(view.requerAtencao, true);
  assert.equal(view.faixa, 'critico');
  assert.match(view.motivo, /Cartão A: 75% do limite/);
  assert.equal(view.mes, '2026-05');
  const calm = creditoCurtoPrazoView({
    mes: '2026-05', chequeEspecial: { total: { faixa: 'ok' } },
    cartao: { cartoes: [{ nome: 'C', faixaUso: 'ok', faixaFatura: 'ok' }], total: { faixaUso: 'ok', faixaFatura: 'ok' } },
    sinais: { parcelamentoFatura: { ocorreu: false } },
    usoCombinado: { faixa: 'ok' },
  });
  assert.equal(calm.requerAtencao, false);
  assert.equal(calm.motivo, null);
  assert.equal(creditoCurtoPrazoView(null), null);
});

test('dashboard: creditAttention usa as faixas novas e inclui os sinais de atenção', () => {
  const accounts = { onBudget: [{ id: 'a' }, { id: 'c' }], offBudget: [] };
  const view = creditAttentionView({
    accounts,
    profiles: {
      a: { actualAccountId: 'a', overdraft: { tier: 'atencao' } },
      c: { actualAccountId: 'c', creditCard: { tier: 'simbolico' } },
    },
    creditShortTerm: {
      sinais: { parcelamentoFatura: { ocorreu: true } },
    },
  });
  assert.equal(view.count, 2);
  assert.equal(view.tone, 'warn');
  assert.match(view.tooltip, /parcelamento de fatura/);
  const facts = creditAttentionFacts({ accounts, profiles: { c: { actualAccountId: 'c', creditCard: { tier: 'simbolico' } } } });
  assert.equal(facts, null, 'limite simbólico não exige atenção');
});

test('contas: selo reflete últimos 30 dias, cartão simbólico e cartão sem limite', () => {
  const checking = accountFinancialSummary({
    id: 'cef', name: 'Conta Corrente A', balance: 10000,
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null,
      creditCard: null,
      overdraft: {
        contracted: 1000000, used: 0, available: 1000000, unarranged: 0, pct: 0, tier: 'critico',
        usageLast30d: { daysNegative: 18, maxPct: 0.4 }, origin: 'pluggy-current',
      },
    },
  });
  assert.equal(checking.badge, 'Negativo 18 dos últimos 30 dias · hoje sem uso');
  assert.match(checking.badgeTooltip, /O percentual é o uso de hoje sobre o limite contratado\. A cor considera também os últimos 30 dias\./);
  assert.doesNotMatch(checking.badgeTooltip, /maior uso diário/);

  const symbolic = accountFinancialSummary({
    id: 'c', name: 'Cartão', financialProfile: {
      kind: 'credit-card', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null, overdraft: null,
      creditCard: { totalLimit: 20000, usedLimit: 15000, availableLimit: 5000, flexible: false, lines: [],
        pct: 0.75, tier: 'simbolico', symbolic: true, origin: 'pluggy-current' },
    },
  });
  assert.equal(symbolic.badge, 'limite simbólico');
  assert.equal(symbolic.meterPct, null);

  const noLimit = accountFinancialSummary({
    id: 'c2', name: 'Cartão USD', financialProfile: {
      kind: 'credit-card', currency: 'USD', sourceState: 'current', sourceUpdatedAt: null, overdraft: null,
      creditCard: { totalLimit: null, usedLimit: null, availableLimit: null, flexible: false, lines: [],
        pct: null, tier: 'unknown', origin: 'unknown' },
    },
  });
  assert.equal(noLimit.badge, 'limite não informado');
  assert.equal(noLimit.meterPct, null);
});

test('contas: linhas de crédito levam fórmula e base no tooltip; inglês traduz', () => {
  const account = {
    id: 'cef', name: 'Conta Corrente A', creditMonth: {
      encargos: { valor: 12, formula: 'juros + IOF debitados no mês', escopo: 'lançamentos da conta no mês', motivo: null },
      taxaImplicita: { valor: 0.05, motivo: null },
    },
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null, creditCard: null,
      overdraft: { contracted: 100000, used: 0, available: 100000, unarranged: 0, pct: 0, tier: 'ok', origin: 'pluggy-current' },
    },
  };
  const summary = accountFinancialSummary(account);
  assert.equal(summary.credit.encargos.valor, 12);
  const card = accountFinancialSummary({
    id: 'card', name: 'Cartão', creditMonth: {
      faturaSobreReceita: { valor: 0.3, formula: 'fatura ÷ receita', escopo: 'income.effective', motivo: null },
    },
    financialProfile: {
      kind: 'credit-card', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null, overdraft: null,
      creditCard: { totalLimit: 100000, usedLimit: 30000, availableLimit: 70000, flexible: false, lines: [],
        pct: 0.3, tier: 'atencao', origin: 'pluggy-current' },
    },
  });
  assert.equal(card.credit.faturaSobreReceita.valor, 0.3);
  assert.equal(pt.accountFinancialSummary(account).badge, '0% do cheque especial');
  assert.equal(en.accountFinancialSummary(account).badge, '0% of the overdraft limit');
});

test('MCP dividas: cartão e cheque especial trazem usoUltimos30d e faixa', async () => {
  const data = structuredClone(CONTAS_DIVIDAS);
  const checking = data.accounts.onBudget.find(a => a.id === 'cr1');
  checking.financialProfile.overdraft.usageLast30d = { daysNegative: 18, maxPct: 0.4 };
  checking.financialProfile.overdraft.tier = 'critico';
  const card = data.accounts.onBudget.find(a => a.id === 'cc1');
  card.financialProfile.creditCard.usageLast30d = { daysNegative: null, maxPct: 0.85 };
  card.financialProfile.creditCard.tier = 'critico';
  const result = await runTool({ ...fakeSources({ transactions: 0 }), debts: async () => data }, 'dividas', {});
  const cardRow = result.rows.find(r => r.kind === 'cartao');
  assert.deepEqual(cardRow.usoUltimos30d, { diasNoNegativo: null, pico: 0.85 });
  assert.equal(cardRow.faixa, 'critico');
  const odRow = result.rows.find(r => r.kind === 'cheque-especial');
  assert.deepEqual(odRow.usoUltimos30d, { diasNoNegativo: 18, pico: 0.4 });
  assert.equal(odRow.faixa, 'critico');
});

test('MCP indicadores_financeiros publica valor e saldos do pagamento em reais', async () => {
  const base = fakeSources({ transactions: 0 });
  const pagamentoFaturaChequeEspecial = { ocorreu: true, natureza: 'measured', motivo: null,
    ocorrencias: [{ id: 'tx-1', contaId: 'bank', cartaoId: null, data: '2026-05-10',
      valor: 1500.01, saldoAntes: 100, saldoDepois: -1400.01 }] };
  const sources = {
    ...base,
    plano: async month => ({
      month, regime: 'closed',
      income: { effective: 100000, pillarBase: 100000, pillarBaseKind: 'received', basis: 'received', resultReceived: 100000, receivedRaw: 100000 },
      expenses: { total: 0 }, fixos: { spent: 0 }, investimento: { netFlow: 0 }, reserva: { netFlow: 0 }, payroll: null,
    }),
    creditShortTerm: async (month, income) => ({
      mes: month, parcial: false, receitaBase: { valor: income.valor, natureza: income.natureza, motivo: null },
      chequeEspecial: { contas: [], total: { diasNegativo: { valor: 18 }, encargos: { valor: 12, numerador: 12, denominador: null, natureza: 'measured', motivo: null } } },
      cartao: { cartoes: [], total: { usoNoFechamento: { valor: null, numerador: null, denominador: null, natureza: 'measured', motivo: 'sem cartão' } } },
      usoCombinado: { pico: { valor: 0.2, numerador: 20, denominador: 100, natureza: 'measured', motivo: null }, faixa: 'ok' },
      pagamentoFaturaChequeEspecial: computeCreditShortTermMonth({
        pagamentosFatura: [{ id: 'tx-1', contaId: 'bank', cartaoId: null, data: '2026-05-10',
          valor: 150001, saldoAntes: 10000, saldoDepois: -140001 }],
      }).pagamentoFaturaChequeEspecial,
      sinais: { parcelamentoFatura: { ocorreu: false, ocorrencias: [] } },
    }),
  };
  const result = await runTool(sources, 'indicadores_financeiros', { de: '2026-05', ate: '2026-05' });
  const block = result.rows[0].indicadores.creditoCurtoPrazo;
  assert.deepEqual(block.pagamentoFaturaChequeEspecial, pagamentoFaturaChequeEspecial);
  assert.equal(block.mes, '2026-05');
  assert.equal(block.chequeEspecial.total.diasNegativo.valor, 18);
  assert.equal(block.chequeEspecial.total.encargos.valor, 12);
  assert.equal(block.cartao.total.usoNoFechamento.valor, null);
  assert.equal(block.cartao.total.usoNoFechamento.motivo, 'sem cartão');
  assert.equal(block.usoCombinado.pico.valor, 0.2);
});

test('saldos diários: dailyBalances e últimos 30 dias leem o razão sem pular transferências', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE transactions (id TEXT, acct TEXT, date INTEGER, amount INTEGER,
    tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0)`);
  db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, 0, 0)').run('o', 'a', 20260430, 50000);
  db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, 0, 0)').run('t1', 'a', 20260502, -70000);
  db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, 0, 0)').run('t2', 'a', 20260503, 30000);
  const daily = dailyBalances(db, 'a', '2026-05-01', '2026-05-04');
  assert.deepEqual(daily.days.map(d => d.saldo), [50000, -20000, 10000, 10000]);
  const usage = fetchLast30dUsage(['a'], { now: new Date(2026, 4, 4, 12), db });
  assert.equal(usage.get('a').length, 30);
  assert.equal(usage.get('a').at(-2).saldo, 10000);
  db.close();
});

/** @param {number} balance */
function cefEstourada(balance) {
  const { classifyNegativeAccounts } = require('../lib/utils.js');
  const profiles = new Map([['cef', /** @type {any} */ ({
    actualAccountId: 'cef', kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null,
    creditCard: null,
    overdraft: { contracted: 100000, bankContracted: 100000, used: 0, available: 100000, unarranged: 0,
      pct: 0, tier: 'estouro', usageLast30d: { daysNegative: 3, maxPct: 1 }, usageEstimated: false,
      origin: 'pluggy-current' },
  })]]);
  return classifyNegativeAccounts({ cef: { name: 'Conta Corrente A', balance } }, {}, profiles);
}

/** @param {any} accounts @returns {string[]} linhas `BALANCE_NEGATIVE:` do sync */
function linhasSaldoNegativo(accounts) {
  const { doStructuredOutput } = require('../orchestration/pipeline.js');
  const { outputLines } = require('../lib/utils.js');
  const inicio = outputLines.length;
  doStructuredOutput(/** @type {any} */ ({ ...accounts, warnings: [], abFailed: [], staleAccounts: [],
    overdueSchedules: [], atypicalTxns: [], debtTimeline: [], cashFlowPivots: [] }));
  return outputLines.slice(inicio).filter(line => line.startsWith('BALANCE_NEGATIVE:'));
}

test('conta positiva com faixa estouro pelo histórico não é saldo negativo', () => {
  const { buildAlertFingerprint } = require('../lib/state.js');
  const { alertConditionSnapshot } = require('../lib/notification-events.js');
  const { buildAlertNotifications } = require('../integrations/notify.js');
  const result = cefEstourada(50000);
  assert.deepEqual(result.negativeAccounts, []);
  assert.deepEqual(result.overdraftAccounts, []);
  assert.deepEqual(buildAlertFingerprint(result).negativeNames, []);
  const ctx = { ...result, alertChecks: { negative: true } };
  assert.deepEqual(alertConditionSnapshot(ctx), { active: [], checked: ['negative'] });
  assert.deepEqual(buildAlertNotifications(ctx, createLocaleContext('pt-BR')), []);
  assert.deepEqual(linhasSaldoNegativo(result), []);
});

test('conta negativa acima do limite segue em saldo negativo com a marca de estouro', () => {
  const result = cefEstourada(-150000);
  assert.deepEqual(result.negativeAccounts.map(a => [a.name, a.tier]), [['Conta Corrente A', 'estouro']]);
  assert.equal(linhasSaldoNegativo(result).length, 1);
});

test('limite manual de cartão: schema aceita, projeta e recusa valor inválido', () => {
  const { baseParameters } = require('./_setup');
  const { validateParameters } = require('../config/config-schema.js');
  const config = require('../config/config.js');
  const p = baseParameters();
  p.contas[0].limiteCartao = 250000;
  assert.equal(validateParameters(p).some(e => e.path === 'contas[0].limiteCartao'), false);
  const bad = baseParameters();
  bad.contas[0].limiteCartao = -1;
  assert.equal(validateParameters(bad).some(e => e.path === 'contas[0].limiteCartao'), true);
  const projected = config._project({ contas: [{ id: 'c', rotulo: 'Cartão USD', papel: 'cartao', limiteCartao: 250000 }] });
  assert.equal(projected.actualBudget.contas[0].limiteCartao, 250000);
});

test('alerta de cheque especial inclui conta positiva hoje com uso histórico em faixa acionável', () => {
  const { classifyNegativeAccounts } = require('../lib/utils.js');
  const profiles = new Map([['cef', /** @type {any} */ ({
    actualAccountId: 'cef', kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null,
    creditCard: null,
    overdraft: { contracted: 1000000, bankContracted: 1000000, used: 0, available: 1000000, unarranged: 0,
      pct: 0, tier: 'critico', usageLast30d: { daysNegative: 18, maxPct: 0.4 }, usageEstimated: false, origin: 'pluggy-current' },
  })]]);
  const result = classifyNegativeAccounts({ cef: { name: 'Conta Corrente A', balance: 50000 } }, {}, profiles);
  assert.equal(result.overdraftAccounts.length, 1);
  assert.equal(result.overdraftAccounts[0].name, 'Conta Corrente A');
  assert.equal(result.overdraftAccounts[0].tier, 'critico');
  assert.deepEqual(result.overdraftAccounts[0].usageLast30d, { daysNegative: 18, maxPct: 0.4 });
  const { buildAlertFingerprint } = require('../lib/state.js');
  assert.deepEqual(buildAlertFingerprint(result).overdraftCritical, []);
});

test('alert-types publica o alerta de parcelamento de fatura com rótulo', () => {
  const { ALERT_TYPES } = require('../lib/alert-types.js');
  const byType = Object.fromEntries(ALERT_TYPES.map(a => [a.type, a]));
  assert.equal(byType['bill-installment'].label, 'Parcelamento de fatura');
  assert.equal(byType['bill-installment'].path, '/contas');
});

test('fatura paga com cheque especial aparece como atenção e registra cada episódio', () => {
  const { _markCreditSignals } = /** @type {any} */ (require('../orchestration/pipeline.js'));
  const { alertConditionSnapshot, alertDeliveryEvents } = require('../lib/notification-events.js');
  const { buildAlertNotifications } = require('../integrations/notify.js');
  const context = createLocaleContext('pt-BR');
  const ctx = {};
  const ocorrencias = [
    { id: 'tx-1', contaId: 'bank', data: '2026-05-10' },
    { id: 'tx-2', contaId: 'bank', data: '2026-05-24' },
  ];
  const creditShortTerm = { pagamentoFaturaChequeEspecial: { ocorreu: true, ocorrencias } };
  const attention = creditAttentionView({ creditShortTerm });
  assert.equal(attention.count, 1);
  assert.equal(attention.tone, 'warn');
  assert.match(attention.tooltip, /fatura paga com cheque especial/);
  assert.equal(creditoCurtoPrazoView(creditShortTerm).faixa, 'atencao');
  _markCreditSignals(ctx, month => month === '2026-05' ? creditShortTerm
    : { pagamentoFaturaChequeEspecial: { ocorreu: false } }, new Date(2026, 4, 25));
  assert.deepEqual(ctx.billPaidOverdraft, ocorrencias);
  const events = alertDeliveryEvents('bill-overdraft', ctx, context);
  assert.equal(new Set(events.map(event => event.key)).size, 2);
  assert.deepEqual(alertConditionSnapshot(ctx).active, events.map(event => event.key));
  assert.equal(buildAlertNotifications(ctx, context)[0].type, 'bill-overdraft');

  const unknown = {};
  _markCreditSignals(unknown, () => ({ pagamentoFaturaChequeEspecial: { ocorreu: null } }));
  assert.deepEqual(alertConditionSnapshot(unknown).checked, []);
});
