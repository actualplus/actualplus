'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeFinancialProfile,
  resolveFinancialProfile,
  resolveFinancialProfiles,
  publicFinancialProfile,
} = require('../actual/financial-profile.js');

const NOW = new Date('2026-08-24T12:00:00.000Z');
const linkedBank = { id: 'actual-bank', name: 'Conta Corrente A', pluggyId: 'pluggy-bank' };
const linkedCard = { id: 'actual-card', name: 'Visa', pluggyId: 'pluggy-card' };
const bankSnapshot = {
  id: 'pluggy-bank', balance: -500, type: 'BANK', subtype: 'CHECKING_ACCOUNT',
  currencyCode: 'BRL', updatedAt: '2026-08-24T10:00:00.000Z',
  bankData: {}, creditData: null,
};
const cardSnapshot = {
  id: 'pluggy-card', balance: 3500, type: 'CREDIT', subtype: 'CREDIT_CARD',
  currencyCode: 'BRL', updatedAt: '2026-08-24T10:00:00.000Z',
  bankData: null, creditData: {},
};
function bankProfile({
  sourceUpdatedAt = '2026-08-24T10:00:00.000Z',
  contracted = 1000000, used = 500000, unarranged = 0,
} = {}) {
  return {
    schemaVersion: 1, actualAccountId: 'actual-bank', pluggyAccountId: 'pluggy-bank',
    collectedAt: '2026-08-24T11:00:00.000Z', sourceUpdatedAt,
    source: 'pluggy', kind: 'bank', currency: 'BRL',
    overdraft: { contracted, used, unarranged }, creditCard: null,
  };
}
function cardProfile({
  totalLimit = 1000000, availableLimit = 650000, usedLimit = 350000,
  flexible = false, customizedLimit = null, lines = [],
} = {}) {
  return {
    schemaVersion: 1, actualAccountId: 'actual-card', pluggyAccountId: 'pluggy-card',
    collectedAt: '2026-08-24T11:00:00.000Z',
    sourceUpdatedAt: '2026-08-24T10:00:00.000Z', source: 'pluggy',
    kind: 'credit-card', currency: 'BRL', overdraft: null,
    creditCard: { totalLimit, availableLimit, usedLimit, flexible, customizedLimit, lines },
  };
}
/** @param {any} profile @returns {FinancialProfileEntry} */
const successfulEntry = profile => ({
  profile, lastAttemptAt: '2026-08-24T11:00:00.000Z', lastAttemptState: 'success',
});
/** @param {any} profile @returns {FinancialProfileEntry} */
const failedEntry = profile => ({
  profile, lastAttemptAt: '2026-08-24T11:30:00.000Z', lastAttemptState: 'unavailable',
});

test('normaliza cheque especial em centavos sem confundir ausente com zero', () => {
  const profile = normalizeFinancialProfile(
    { id: 'actual-bank', name: 'Conta Corrente A', pluggyId: 'pluggy-bank' },
    {
      id: 'pluggy-bank', balance: -500, type: 'BANK', subtype: 'CHECKING_ACCOUNT',
      currencyCode: 'BRL', updatedAt: '2026-08-24T10:00:00.000Z',
      bankData: {
        overdraftContractedLimit: 10000,
        overdraftUsedLimit: 500,
        unarrangedOverdraftAmount: 0,
      }, creditData: null,
    },
    new Date('2026-08-24T11:00:00.000Z'),
  );
  assert.deepEqual(profile.overdraft, { contracted: 1000000, used: 50000, unarranged: 0 });
  assert.equal(profile.creditCard, null);
  assert.equal(profile.currency, 'BRL');
});

test('campo ausente permanece null e float é arredondado uma única vez', () => {
  const profile = normalizeFinancialProfile(linkedBank, {
    ...bankSnapshot,
    bankData: { overdraftContractedLimit: 10.005 },
  }, NOW);
  assert.deepEqual(profile.overdraft, { contracted: 1001, used: null, unarranged: null });
});

test('cartão usa total menos disponível quando não há usado consolidado', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: {
      creditLimit: 10000,
      availableCreditLimit: 6500,
      isLimitFlexible: false,
      disaggregatedCreditLimits: [],
    },
  }, NOW);
  assert.deepEqual(profile.creditCard, {
    totalLimit: 1000000,
    availableLimit: 650000,
    usedLimit: 350000,
    flexible: false,
    customizedLimit: null,
    lines: [],
  });
});

test('linha consolidada vence individuais e moedas diferentes não são somadas', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: {
      creditLimit: 10000, availableCreditLimit: 6000, isLimitFlexible: false,
      disaggregatedCreditLimits: [
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 10000, usedAmount: 4000, currencyCode: 'BRL' },
        { consolidationType: 'INDIVIDUAL', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 7000, usedAmount: 3000, currencyCode: 'BRL' },
        { consolidationType: 'INDIVIDUAL', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 1000, usedAmount: 500, currencyCode: 'USD' },
      ],
    },
  }, NOW);
  assert.equal(profile.creditCard.usedLimit, 400000);
  assert.equal(profile.creditCard.lines.length, 3);
});

test('topo + consolidado + individuais conflitantes: usedLimit é o consolidado, nunca a soma de todas as linhas', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: {
      creditLimit: 10000, availableCreditLimit: 6000,
      usedCreditLimit: 7500, // topo diverge de propósito de qualquer soma das linhas
      disaggregatedCreditLimits: [
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 10000, usedAmount: 4000, currencyCode: 'BRL' },
        { consolidationType: 'INDIVIDUAL', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 6000, usedAmount: 3000, currencyCode: 'BRL' },
        { consolidationType: 'INDIVIDUAL', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 4000, usedAmount: 3000, currencyCode: 'BRL' },
      ],
    },
  }, NOW);
  // Consolidado: 4000. Soma de todas as linhas (consolidado+individuais):
  // 4000+3000+3000=10000. Topo: 7500. Nenhum dos dois errados bate por acaso
  // com o valor certo.
  assert.equal(profile.creditCard.usedLimit, 400000);
  assert.equal(profile.creditCard.lines.length, 3);
});

test('seleciona somente o consolidado de limite de crédito total, não o saque anterior', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: {
      creditLimit: 10000, availableCreditLimit: 6000,
      disaggregatedCreditLimits: [
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_SAQUE',
          limitAmount: 2000, usedAmount: 200, currencyCode: 'BRL' },
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 10000, usedAmount: 4000, currencyCode: 'BRL' },
      ],
    },
  }, NOW);
  assert.equal(profile.creditCard.totalLimit, 1000000);
  assert.equal(profile.creditCard.usedLimit, 400000);
});

test('linha consolidada sem moeda vale como da conta e o total vence as modalidades', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: {
      creditLimit: 100, availableCreditLimit: 0,
      disaggregatedCreditLimits: [
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 100, usedAmount: 103.39 },
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_MODALIDADE_OPERACAO',
          limitAmount: 200, usedAmount: 0 },
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_MODALIDADE_OPERACAO',
          limitAmount: 100, usedAmount: 0 },
      ],
    },
  }, NOW);
  assert.equal(profile.creditCard.totalLimit, 10000);
  assert.equal(profile.creditCard.usedLimit, 10339, 'o usado do banco, não total menos disponível');
});

test('consolidados ambíguos preservam linhas e usam somente o total de topo', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: {
      creditLimit: 10000, availableCreditLimit: 6000,
      disaggregatedCreditLimits: [
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 11000, usedAmount: 1000, currencyCode: 'BRL' },
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
          limitAmount: 12000, usedAmount: 2000, currencyCode: 'BRL' },
      ],
    },
  }, NOW);
  assert.equal(profile.creditCard.totalLimit, 1000000);
  assert.equal(profile.creditCard.usedLimit, 400000);
  assert.equal(profile.creditCard.lines.length, 2);
});

test('uso de cartão deriva do total menos disponível mesmo se o topo disser outro usado', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: { creditLimit: 10000, availableCreditLimit: 6500, usedCreditLimit: 9900 },
  }, NOW);
  assert.equal(profile.creditCard.usedLimit, 350000);
});

test('disponível acima do total não inventa uso negativo do cartão', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: { creditLimit: 10000, availableCreditLimit: 10001 },
  }, NOW);
  assert.equal(profile.creditCard.usedLimit, null);
});

test('manual explícito vence automático, mas não esconde excesso não contratado', () => {
  const resolved = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ contracted: 1000000, used: 500000, unarranged: 12000 })),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'manual', chequeEspecial: 2000000 },
    ledgerBalance: -480000,
    now: new Date('2026-08-24T12:00:00.000Z'),
  });
  assert.equal(resolved.overdraft.contracted, 2000000);
  assert.equal(resolved.overdraft.bankContracted, 1000000);
  assert.equal(resolved.overdraft.origin, 'manual-override');
  assert.equal(resolved.overdraft.unarranged, 12000);
  assert.equal(resolved.overdraft.tier, 'estouro');
});

test('automático stale vence fallback legado e carrega a origem stale', () => {
  const resolved = resolveFinancialProfile({
    entry: failedEntry(bankProfile({ contracted: 1000000, used: null, unarranged: 0 })),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto', chequeEspecial: 1200000 },
    ledgerBalance: -510000,
    now: new Date('2026-08-24T12:00:00.000Z'),
  });
  assert.equal(resolved.overdraft.contracted, 1000000);
  assert.equal(resolved.overdraft.used, 510000);
  assert.equal(resolved.overdraft.usageEstimated, true);
  assert.equal(resolved.overdraft.origin, 'pluggy-stale');
});

test('perfil com mais de 36 horas é stale mesmo com última tentativa bem-sucedida', () => {
  const resolved = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ sourceUpdatedAt: '2026-08-22T23:59:59.000Z' })),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto', chequeEspecial: null },
    ledgerBalance: 0,
    now: new Date('2026-08-24T12:00:00.000Z'),
  });
  assert.equal(resolved.sourceState, 'stale');
});

test('freshness é current em 36h exatas e stale um milissegundo depois', () => {
  const current = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ sourceUpdatedAt: '2026-08-23T00:00:00.000Z' })),
    configuredAccount: { id: 'actual-bank' }, ledgerBalance: 0, now: NOW,
  });
  const stale = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ sourceUpdatedAt: '2026-08-22T23:59:59.999Z' })),
    configuredAccount: { id: 'actual-bank' }, ledgerBalance: 0, now: NOW,
  });
  assert.equal(current.sourceState, 'current');
  assert.equal(stale.sourceState, 'stale');
});

test('cartão flexível não recebe percentual nem tier', () => {
  const resolved = resolveFinancialProfile({
    entry: successfulEntry(cardProfile({ flexible: true, totalLimit: null, availableLimit: 650000 })),
    configuredAccount: { id: 'actual-card', papel: 'cartao' }, ledgerBalance: -350000, now: NOW,
  });
  assert.equal(resolved.creditCard.pct, null);
  assert.equal(resolved.creditCard.tier, null);
});

test('tiers de cartão usam 30%, 70%, disponível zero e limite simbólico pela fonte única', () => {
  const at = (used, total = 1000000, available = total - used) => resolveFinancialProfile({
    entry: successfulEntry(cardProfile({ totalLimit: total, availableLimit: available, usedLimit: used })),
    configuredAccount: { id: 'actual-card', papel: 'cartao' }, ledgerBalance: -used, now: NOW,
  }).creditCard;
  assert.equal(at(299999).tier, 'ok');
  assert.equal(at(300000).tier, 'atencao');
  assert.equal(at(699999).tier, 'atencao');
  assert.equal(at(700000).tier, 'critico');
  assert.equal(at(950000).tier, 'critico');
  assert.equal(resolveFinancialProfile({
    entry: successfulEntry(cardProfile({ totalLimit: null, availableLimit: 0, usedLimit: null })),
    configuredAccount: { id: 'actual-card', papel: 'cartao' }, ledgerBalance: 0, now: NOW,
  }).creditCard.tier, 'critico');
  const symbolic = at(15000, 20000, 5000);
  assert.equal(symbolic.tier, 'simbolico');
  assert.equal(symbolic.symbolic, true);
});

test('limite manual do cartão vale sem Pluggy; o limite da Pluggy prevalece e o cartão sem limite não recebe percentual', () => {
  const manual = resolveFinancialProfile({
    entry: null, configuredAccount: { id: 'actual-card', papel: 'cartao', limiteCartao: 100000 },
    ledgerBalance: -75000, now: NOW,
  });
  assert.equal(manual.creditCard.totalLimit, 100000);
  assert.equal(manual.creditCard.usedLimit, 75000);
  assert.equal(manual.creditCard.availableLimit, 25000);
  assert.equal(manual.creditCard.limitSource, 'manual');
  assert.equal(manual.creditCard.tier, 'critico');
  const pluggy = resolveFinancialProfile({
    entry: successfulEntry(cardProfile({ totalLimit: 500000, availableLimit: 400000, usedLimit: 100000 })),
    configuredAccount: { id: 'actual-card', papel: 'cartao', limiteCartao: 100000 },
    ledgerBalance: -100000, now: NOW,
  });
  assert.equal(pluggy.creditCard.totalLimit, 500000);
  assert.equal(pluggy.creditCard.limitSource, 'pluggy');
  const none = resolveFinancialProfile({
    entry: null, configuredAccount: { id: 'actual-card', papel: 'cartao' }, ledgerBalance: -75000, now: NOW,
  });
  assert.equal(none.creditCard.totalLimit, null);
  assert.equal(none.creditCard.pct, null);
  assert.equal(none.creditCard.tier, 'unknown');
});

test('uso dos últimos 30 dias eleva o cheque especial: 18 dias no negativo aparece mesmo com saldo positivo hoje', () => {
  const resolved = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ contracted: 1000000, used: 0, unarranged: 0 })),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto' },
    ledgerBalance: 100000, now: NOW,
    overdraftUsage: { daysNegative: 18, maxPct: 0.6 },
  });
  assert.equal(resolved.overdraft.tier, 'critico');
  assert.equal(resolved.overdraft.usageLast30d.daysNegative, 18);
  assert.equal(resolved.overdraft.usageLast30d.maxPct, 0.6);
});

test('timestamp, moeda e números inválidos recusam o perfil em vez de inventar valores', () => {
  assert.throws(() => normalizeFinancialProfile(linkedBank,
    { ...bankSnapshot, updatedAt: 'ontem' }, NOW), /updatedAt/);
  assert.throws(() => normalizeFinancialProfile(linkedBank,
    { ...bankSnapshot, currencyCode: '' }, NOW), /currency/);
  const profile = normalizeFinancialProfile(linkedBank, {
    ...bankSnapshot,
    bankData: { overdraftContractedLimit: -1, overdraftUsedLimit: Infinity,
      unarrangedOverdraftAmount: null },
  }, NOW);
  assert.deepEqual(profile.overdraft, { contracted: null, used: null, unarranged: null });
});

test('saldo inválido recusa o snapshot em vez de persistir um fato incompleto', () => {
  assert.throws(() => normalizeFinancialProfile(linkedBank,
    { ...bankSnapshot, balance: NaN }, NOW), /balance/);
});

test('valores monetários cujo arredondamento deixa de ser inteiro seguro viram null', () => {
  const profile = normalizeFinancialProfile(linkedBank, {
    ...bankSnapshot,
    bankData: {
      overdraftContractedLimit: Number.MAX_SAFE_INTEGER,
      overdraftUsedLimit: Number.MAX_VALUE,
      unarrangedOverdraftAmount: 0,
    },
  }, NOW);
  assert.deepEqual(profile.overdraft, { contracted: null, used: null, unarranged: 0 });
});

test('zero legado continua conta com cheque especial sem denominador', () => {
  const resolved = resolveFinancialProfile({
    entry: null,
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto', chequeEspecial: 0 },
    ledgerBalance: -10000, now: NOW,
  });
  assert.equal(resolved.overdraft.contracted, 0);
  assert.equal(resolved.overdraft.pct, null);
  assert.equal(resolved.overdraft.available, 0);
  assert.equal(resolved.overdraft.origin, 'legacy-fallback');
});

test('conta sem fonte de limite não ganha cheque especial inventado do saldo', () => {
  // Financiamento/empréstimo: nenhum perfil do Open Finance e nenhum
  // `chequeEspecial` configurado. O saldo negativo é principal devedor, não uso
  // de limite — devolver um objeto com `used` estimado fazia a página exibir
  // "Limite utilizado R$ 12.500,00" numa conta que não tem limite nenhum.
  const resolved = resolveFinancialProfile({
    entry: null,
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto' },
    ledgerBalance: -1250000, now: NOW,
  });
  assert.equal(resolved.overdraft, null);
  assert.equal(resolved.creditCard, null);
  assert.equal(resolved.kind, 'bank');
});

test('perfil do banco sem nenhum dado de cheque especial também não vira limite', () => {
  const resolved = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ contracted: null, used: null, unarranged: null })),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto' },
    ledgerBalance: -1250000, now: NOW,
  });
  assert.equal(resolved.overdraft, null);
  // O fato coletado continua descrevendo a conta: só o produto é que não existe.
  assert.equal(resolved.sourceState, 'current');
});

test('excesso não contratado sozinho é fonte de limite suficiente', () => {
  const resolved = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ contracted: null, used: null, unarranged: 250000 })),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto' },
    ledgerBalance: -250000, now: NOW,
  });
  assert.equal(resolved.overdraft.unarranged, 250000);
  assert.equal(resolved.overdraft.tier, 'estouro');
});

test('disponibilidade de cheque especial nunca fica negativa', () => {
  const resolved = resolveFinancialProfile({
    entry: successfulEntry(bankProfile({ contracted: 10000, used: 20000 })),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto' },
    ledgerBalance: -20000, now: NOW,
  });
  assert.equal(resolved.overdraft.available, 0);
});

test('resolve perfis lê o documento versionado canônico e indexa por ID Actual', () => {
  const profiles = resolveFinancialProfiles({
    document: {
      schemaVersion: 1,
      accounts: { 'actual-bank': successfulEntry(bankProfile()) },
    },
    configuredAccounts: [{ id: 'actual-bank', chequeEspecialModo: 'auto', chequeEspecial: null }],
    ledgerBalances: new Map([['actual-bank', -500000]]), now: NOW,
  });
  assert.equal(profiles.get('actual-bank').actualAccountId, 'actual-bank');
  assert.equal(profiles.get('actual-bank').sourceState, 'current');
  assert.equal(profiles.get('actual-bank').overdraft.origin, 'pluggy-current');
  assert.equal(profiles.has('pluggy-bank'), false);
});

test('projeção pública usa allowlist e nunca expõe PII nem UUID Pluggy', () => {
  const publicProfile = publicFinancialProfile(resolveFinancialProfile({
    entry: successfulEntry({ ...bankProfile(), owner: 'Pessoa Exemplo', taxNumber: '000', accountNumber: '123', cardNumber: '456' }),
    configuredAccount: { id: 'actual-bank', chequeEspecialModo: 'auto', chequeEspecial: null },
    ledgerBalance: -500000, now: NOW,
  }));
  const json = JSON.stringify(publicProfile);
  for (const forbidden of ['pluggyAccountId', 'owner', 'taxNumber', 'accountNumber', 'cardNumber']) {
    assert.equal(json.includes(forbidden), false, `${forbidden} não pode chegar ao HTTP`);
  }
  assert.equal(publicProfile.actualAccountId, 'actual-bank');
  assert.equal(publicProfile.overdraft.bankContracted, 1000000);
});

test('a facade expõe somente as quatro operações públicas do perfil financeiro', () => {
  const actual = require('../actual/index.js');
  assert.equal(actual.normalizeFinancialProfile, normalizeFinancialProfile);
  assert.equal(actual.resolveFinancialProfile, resolveFinancialProfile);
  assert.equal(actual.resolveFinancialProfiles, resolveFinancialProfiles);
  assert.equal(actual.publicFinancialProfile, publicFinancialProfile);
});

test('payload real da Pluggy: disaggregatedCreditLimits com modalidade de operação fornece o usado da fonte', () => {
  const profile = normalizeFinancialProfile(linkedCard, {
    ...cardSnapshot,
    creditData: {
      creditLimit: 12600, availableCreditLimit: 2266.44,
      disaggregatedCreditLimits: [
        { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_MODALIDADE_OPERACAO',
          limitAmount: 12600, limitAmountCurrency: 'BRL', usedAmount: 10300, usedAmountCurrency: 'BRL',
          availableAmount: 2300, availableAmountCurrency: 'BRL' },
      ],
    },
  }, NOW);
  assert.equal(profile.creditCard.usedLimit, 1030000);
  assert.equal(profile.creditCard.totalLimit, 1260000);
  assert.equal(profile.creditCard.lines.length, 1);
});
