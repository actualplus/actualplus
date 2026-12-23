'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cardTier, overdraftTierFromHistory } = require('../lib/credit-tiers.js');
const { computeCreditShortTermMonth } = require('../actual/credito-curto-prazo.js');
const { resolveFinancialProfile } = require('../actual/financial-profile.js');

const NOW = new Date('2026-08-24T12:00:00.000Z');

/** @param {any} profile @returns {any} */
function entry(profile) {
  return {
    profile: {
      schemaVersion: 1, actualAccountId: 'a', pluggyAccountId: 'p',
      collectedAt: '2026-08-24T11:00:00.000Z', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      source: 'pluggy', currency: 'BRL', ...profile,
    },
    lastAttemptAt: '2026-08-24T11:30:00.000Z', lastAttemptState: 'success',
  };
}

function baseInput(over = {}) {
  return {
    mes: '2026-05', parcial: false,
    receitaBase: { valor: 200000, natureza: 'measured', motivo: null },
    chequeEspecial: [], cartoes: [], ...over,
  };
}

const closing = usado => [{ data: '2026-05-10', usado, fatura: 50000 }];

test('agregado do cartão publica a dívida de cartão sem limite e não classifica ok', () => {
  const result = computeCreditShortTermMonth(baseInput({
    cartoes: [
      { contaId: 'a', nome: 'A', moeda: 'BRL', limite: 100000, fechamentos: closing(0) },
      { contaId: 'b', nome: 'B', moeda: 'BRL', limite: null, fechamentos: closing(80000) },
    ],
  }));
  const total = result.cartao.total;
  assert.equal(total.usoNoFechamento.numerador, 800);
  assert.equal(total.usoNoFechamento.denominador, 1000);
  assert.equal(total.usoNoFechamento.valor, null);
  assert.match(total.usoNoFechamento.motivo, /limite/);
  assert.equal(total.faixaUso, 'unknown');
});

test('agregado do cartão só com cartões sem limite mantém o numerador', () => {
  const result = computeCreditShortTermMonth(baseInput({
    cartoes: [{ contaId: 'b', nome: 'B', moeda: 'BRL', limite: null, fechamentos: closing(80000) }],
  }));
  const cell = result.cartao.total.usoNoFechamento;
  assert.equal(cell.numerador, 800);
  assert.equal(cell.denominador, null);
  assert.equal(cell.valor, null);
  assert.equal(result.cartao.total.faixaUso, 'unknown');
});

test('agregado do cartão: limite conhecido crítico continua crítico com cartão sem limite', () => {
  const result = computeCreditShortTermMonth(baseInput({
    cartoes: [
      { contaId: 'a', nome: 'A', moeda: 'BRL', limite: 100000, fechamentos: closing(90000) },
      { contaId: 'b', nome: 'B', moeda: 'BRL', limite: null, fechamentos: closing(10000) },
    ],
  }));
  assert.equal(result.cartao.total.faixaUso, 'critico');
  assert.equal(result.cartao.total.usoNoFechamento.numerador, 1000);
});

test('uso combinado publica o uso de conta sem limite e não classifica ok', () => {
  const dias = saldo => [{ data: '2026-05-10', saldo }];
  const result = computeCreditShortTermMonth(baseInput({
    chequeEspecial: [
      { contaId: 'x', nome: 'X', moeda: 'BRL', limiteContratado: 100000, dias: dias(0) },
      { contaId: 'y', nome: 'Y', moeda: 'BRL', limiteContratado: null, dias: dias(-80000) },
    ],
  }));
  const { pico, faixa } = result.usoCombinado;
  assert.equal(pico.numerador, 800);
  assert.equal(pico.valor, null);
  assert.equal(faixa, 'unknown');
});

test('cartão: pico histórico válido classifica mesmo sem o usado de hoje', () => {
  const result = cardTier({ used: null, total: 1000000, available: null, peakPct: 0.8 });
  assert.equal(result.tier, 'critico');
  assert.equal(result.pct, null);
  assert.equal(result.peakPct, 0.8);
  assert.equal(cardTier({ used: null, total: 1000000, peakPct: 0.4 }).tier, 'atencao');
  assert.equal(cardTier({ used: null, total: 1000000, peakPct: null }).tier, 'unknown');
  assert.equal(cardTier({ used: null, total: null, peakPct: 0.8 }).tier, 'unknown');
});

test('perfil do cartão com limite Pluggy e sem usado de hoje usa o pico dos 30 dias', () => {
  const resolved = resolveFinancialProfile({
    entry: entry({ kind: 'credit-card', overdraft: null,
      creditCard: { totalLimit: 1000000, availableLimit: null, usedLimit: null, flexible: false, lines: [] } }),
    configuredAccount: { id: 'a', name: 'Visa', pluggyId: 'p' },
    ledgerBalance: null, now: NOW,
    cardUsage: [{ saldo: -800000 }, { saldo: 0 }],
  });
  assert.equal(resolved.creditCard.tier, 'critico');
  assert.equal(resolved.creditCard.pct, null);
});

test('cheque especial sem nenhuma observação de uso fica unknown', () => {
  assert.equal(overdraftTierFromHistory({ contracted: 1000000 }).tier, 'unknown');
  assert.equal(overdraftTierFromHistory({ contracted: 1000000, used: null, maxPct: null, daysNegative: null }).tier, 'unknown');
  assert.equal(overdraftTierFromHistory({ contracted: 1000000, used: 0 }).tier, 'ok');
  assert.equal(overdraftTierFromHistory({ contracted: 1000000, daysNegative: 0 }).tier, 'ok');
  assert.equal(overdraftTierFromHistory({ contracted: 1000000, unarranged: 100 }).tier, 'estouro');
});

test('perfil do cheque especial sem uso do banco, saldo nem histórico é unknown', () => {
  const resolved = resolveFinancialProfile({
    entry: entry({ kind: 'bank', creditCard: null,
      overdraft: { contracted: 1000000, used: null, unarranged: null } }),
    configuredAccount: { id: 'a', name: 'Conta Corrente A', pluggyId: 'p' },
    ledgerBalance: null, now: NOW,
  });
  assert.equal(resolved.overdraft.tier, 'unknown');
  assert.equal(resolved.overdraft.pct, null);
});

test('histórico diário sem nenhum saldo válido não vira uso zero', () => {
  const resolved = resolveFinancialProfile({
    entry: entry({ kind: 'bank', creditCard: null,
      overdraft: { contracted: 1000000, used: null, unarranged: null } }),
    configuredAccount: { id: 'a', name: 'Conta Corrente A', pluggyId: 'p' },
    ledgerBalance: null, now: NOW,
    overdraftUsage: [{ saldo: null }, { saldo: 'x' }],
  });
  assert.equal(resolved.overdraft.tier, 'unknown');
  assert.equal(resolved.overdraft.usageLast30d, null);
});

test('resumo de uso sem dias no negativo não vira zero dia', () => {
  const resolved = resolveFinancialProfile({
    entry: entry({ kind: 'bank', creditCard: null,
      overdraft: { contracted: 1000000, used: null, unarranged: null } }),
    configuredAccount: { id: 'a', name: 'Conta Corrente A', pluggyId: 'p' },
    ledgerBalance: null, now: NOW,
    overdraftUsage: { maxPct: null },
  });
  assert.equal(resolved.overdraft.usageLast30d.daysNegative, null);
  assert.equal(resolved.overdraft.tier, 'unknown');
});

test('conta positiva com cheque especial acionável não publica uso ausente como zero', () => {
  const { classifyNegativeAccounts } = require('../lib/utils.js');
  const profiles = new Map([['cef', /** @type {any} */ ({
    actualAccountId: 'cef', kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null,
    creditCard: null,
    overdraft: { contracted: 1000000, bankContracted: 1000000, used: null, available: null, unarranged: 0,
      pct: null, tier: 'critico', usageLast30d: { daysNegative: 18, maxPct: 0.8 }, usageEstimated: false,
      origin: 'pluggy-current' },
  })]]);
  const result = classifyNegativeAccounts({ cef: { name: 'Conta Corrente A', balance: 50000 } }, {}, profiles);
  assert.equal(result.overdraftAccounts[0].used, null);
});

test('sinal de parcelamento indisponível não marca a fonte como lida', () => {
  const { _markCreditSignals } = /** @type {any} */ (require('../orchestration/pipeline.js'));
  const lido = { sinais: { parcelamentoFatura: { ocorreu: null, ocorrencias: [] } } };
  const ctx = {};
  _markCreditSignals(ctx, () => lido);
  assert.equal(ctx.alertChecks?.['bill-installment'], undefined);
  const ok = { sinais: { parcelamentoFatura: { ocorreu: false, ocorrencias: [] } } };
  const ctx2 = {};
  _markCreditSignals(ctx2, () => ok);
  assert.equal(ctx2.alertChecks['bill-installment'], true);
});
