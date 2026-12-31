'use strict';
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const {
  transactionCountText,
  transactionPager,
  plural,
  splitFavorites,
  accountFinancialSummary,
  billSummary,
  openBillSummary,
  debtFreshnessBadge,
  importArtifactFlag,
  cardAttentionBanner,
  debtCardView,
  debtIndicatorChip,
} = require('../web/contas-model.js');

test('debtIndicatorChip só devolve chip para indexador conhecido e com valor', () => {
  const serie = (value, refDate = '2026-08-01', available = true) => ({ value, refDate, available });
  const ind = { series: { tr: serie(0.1687), inpc: serie(0.26), cdi: serie(13.65) } };
  assert.match(debtIndicatorChip({ contract: { indexador: 'TR' } }, ind), /TR 0,17%/);
  assert.match(debtIndicatorChip({ contract: { indexador: 'INPC' } }, ind), /INPC 0,26%/);
  assert.match(debtIndicatorChip({ contract: { indexador: 'TR' } }, ind), /href="\/mercado#indicador-tr"/);
  assert.equal(debtIndicatorChip({ contract: { indexador: 'IGP-M' } }, ind), '');
  assert.equal(debtIndicatorChip({ contract: null }, ind), '');
  assert.equal(debtIndicatorChip({ contract: { indexador: 'TR' } }, /** @type {any} */ ({ series: { tr: null } })), '');
  assert.equal(debtIndicatorChip({ contract: { indexador: 'TR' } }, null), '');
});

test('debtIndicatorChip leva competência e fonte no tooltip — o indicador vive só no chip', () => {
  const ind = { series: { inpc: {
    value: 0.26, refDate: '2026-08-01', available: true, source: 'IBGE via BCB SGS 188',
  } } };
  const html = debtIndicatorChip({ contract: { indexador: 'INPC' } }, ind);
  assert.match(html, /data-tooltip="Indicador: INPC\nCompetência: Ago\/26/);
  assert.match(html, /\n\nValor: 0,26% no mês · IBGE via BCB SGS 188\n\n/);
  const stale = debtIndicatorChip({ contract: { indexador: 'INPC' } },
    { series: { inpc: { value: 0.26, refDate: '2026-08-01', available: false } } });
  assert.match(stale, /Indicador desatualizado/);
});

test('transactionCountText distingue total mensal de prévia limitada', () => {
  assert.equal(transactionCountText(0, 0), '0 lançamentos no mês');
  assert.equal(transactionCountText(1, 1), '1 lançamento no mês');
  assert.equal(transactionCountText(20, 20), '20 lançamentos no mês');
  assert.equal(transactionCountText(28, 20), '20 de 28 lançamentos no mês');
});

test('transactionPager diz o que falta e quando o botão some', () => {
  const first = transactionPager(28, 20);
  assert.equal(first.hasMore, true);
  assert.equal(first.remaining, 8);
  assert.equal(first.label, 'Carregar mais');
  // A última página pode passar do total (payload com mais linhas do que o mês
  // conta): o "shown" nunca promete mais do que o total.
  const last = transactionPager(28, 28);
  assert.equal(last.hasMore, false);
  assert.equal(last.remaining, 0);
  assert.equal(last.doneLabel, 'Todas as transações do mês estão na tela.');
  assert.equal(transactionPager(28, 40).shown, 28);
  assert.equal(transactionPager(28, 40).hasMore, false);
  assert.equal(transactionPager(0, 0).hasMore, false);
  assert.equal(transactionPager(0, 0).label, 'Carregar mais', 'o rótulo não é HTML nem some');
});

test('plural aplica singular somente a uma unidade', () => {
  assert.equal(plural(0, 'conta', 'contas'), 'contas');
  assert.equal(plural(1, 'conta', 'contas'), 'conta');
  assert.equal(plural(2, 'conta', 'contas'), 'contas');
});

// ─── FAVORITAS ───────────────────────────────────────────────────────────────

function accountsFixture() {
  return {
    onBudget: [
      { id: 'cef',    name: 'Conta Corrente A',         balance: -421280 },
      { id: 'nubank', name: 'Conta B',      balance: 128410 },
      { id: 'mpvisa', name: 'Cartão Visa A',  balance: -184735 },
    ],
    offBudget: [
      { id: 'reserva', name: 'Reserva',    balance: 4820315 },
    ],
  };
}

test('splitFavorites preserva a ordem natural das contas, não a ordem da marcação', () => {
  // Ordenar pela ordem em que o usuário marcou criaria um segundo conceito de
  // ordem competindo com o sort_order que o Actual já define.
  const { favorites } = splitFavorites(accountsFixture(), ['mpvisa', 'cef']);
  assert.deepEqual(favorites.map(a => a.id), ['cef', 'mpvisa']);
});

test('splitFavorites enxerga contas fora do orçamento', () => {
  const { favorites } = splitFavorites(accountsFixture(), ['reserva']);
  assert.deepEqual(favorites.map(a => a.id), ['reserva']);
});

test('splitFavorites descarta favorita ausente no mês navegado', () => {
  // Conta criada depois do mês que está na tela não vira linha fantasma.
  const { favorites, hasFavorites } = splitFavorites(accountsFixture(), ['cef', 'conta-inexistente']);
  assert.deepEqual(favorites.map(a => a.id), ['cef']);
  assert.equal(hasFavorites, true);
});

test('splitFavorites sem marcação devolve vazio — a página cai na vista Todas', () => {
  const { favorites, hasFavorites } = splitFavorites(accountsFixture(), []);
  assert.deepEqual(favorites, []);
  assert.equal(hasFavorites, false);
});

test('splitFavorites tolera payload sem contas e lista ausente', () => {
  assert.deepEqual(splitFavorites(null, null), { favorites: [], hasFavorites: false });
  assert.deepEqual(splitFavorites({}, ['cef']), { favorites: [], hasFavorites: false });
});

// ─── PERFIL FINANCEIRO (accountFinancialSummary) ───────────────────────────

test('accountFinancialSummary descreve cheque especial automático e recência', () => {
  const summary = accountFinancialSummary({
    id: 'cef', balance: -500000,
    financialProfile: {
      kind: 'bank', sourceState: 'current', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      overdraft: {
        contracted: 1000000, used: 500000, available: 500000, unarranged: 0,
        pct: 500000 / 1000000, tier: 'ok', usageEstimated: false, origin: 'pluggy-current',
      }, creditCard: null,
    },
  });
  assert.equal(summary.kind, 'overdraft');
  assert.equal(summary.badge, '50% do cheque especial');
  assert.equal(summary.details.limit, 1000000);
  assert.equal(summary.details.available, 500000);
  assert.equal(summary.originLabel, 'Banco');
});

test('selo de limite nomeia o tipo de conta e o tooltip mostra usado/limite', () => {
  const overdraft = accountFinancialSummary({
    id: 'cef', name: 'Conta Corrente A', balance: -93400,
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      overdraft: { contracted: 100000, used: 93400, available: 6600, unarranged: 0,
        pct: 0.934, tier: 'critico', usageEstimated: false, origin: 'pluggy-current' },
      creditCard: null,
    },
  });
  assert.equal(overdraft.badge, '93,4% do cheque especial');
  const odTip = overdraft.badgeTooltip.replace(/\u00a0/g, ' ');
  assert.match(odTip, /Usado: R\$ 934,00/);
  assert.match(odTip, /Limite do cheque especial: R\$ 1\.000,00/);
  assert.doesNotMatch(odTip, /Fórmula|Uso do cheque especial:|93,4%/);

  const card = accountFinancialSummary({
    id: 'visa', name: 'Cartão Visa', balance: -999000,
    financialProfile: {
      kind: 'credit-card', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      overdraft: null,
      creditCard: { totalLimit: 1000000, usedLimit: 999000, availableLimit: 1000,
        flexible: false, customizedLimit: null, lines: [], pct: 0.999, tier: 'critico', origin: 'pluggy-current' },
    },
  });
  assert.equal(card.badge, '99,9% do limite do cartão');
  const cardTip = card.badgeTooltip.replace(/\u00a0/g, ' ');
  assert.match(cardTip, /Limite do cartão: R\$ 10\.000,00/);
  assert.doesNotMatch(cardTip, /Fórmula|Uso do limite do cartão:|99,9%/);
});

test('selos de crédito de 30 dias explicam a base com percentual inteiro e tooltip preciso', () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const Model = require('../web/contas-model.js');
  const pt = Model.createForLocale(createLocaleContext('pt-BR'));
  const en = Model.createForLocale(createLocaleContext('en'));
  const cardProfile = extra => ({
    kind: 'credit-card', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null, overdraft: null,
    creditCard: { totalLimit: 1000000, usedLimit: 778000, availableLimit: 222000, flexible: false,
      customizedLimit: null, lines: [], pct: 0.778, tier: 'critico', origin: 'pluggy-current', ...extra },
  });
  const odProfile = (overdraft) => ({
    kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null, creditCard: null,
    overdraft: { contracted: 1000000, used: 0, available: 1000000, unarranged: 0, pct: 0,
      tier: 'critico', usageEstimated: false, origin: 'pluggy-current', ...overdraft },
  });
  const badge = (model, profile) => model.accountFinancialSummary({ financialProfile: profile });

  const card = badge(pt, cardProfile({ usageLast30d: { daysNegative: null, maxPct: 0.892 } }));
  assert.equal(card.badge, '78% do limite · chegou a 89% em 30 dias');
  assert.match(card.badgeTooltip.replace(/\u00a0/g, ' '), /Limite do cartão: R\$ 10\.000,00/);
  assert.match(card.badgeTooltip.replace(/\u00a0/g, ' '), /Usado: R\$ 7\.780,00/);
  assert.match(card.badgeTooltip, /Considera o limite total do cartão\./);
  assert.doesNotMatch(card.badgeTooltip, /Fórmula|Uso do limite do cartão:|77,8%/);
  assert.equal(badge(en, cardProfile({ usageLast30d: { daysNegative: null, maxPct: 0.892 } })).badge,
    '78% of limit · reached 89% in 30 days');

  const inUse = { pct: 0.404, used: 404000, usageLast30d: { daysNegative: 22, maxPct: 0.404 } };
  const ptInUse = badge(pt, odProfile(inUse));
  assert.equal(ptInUse.badge, '40% usado · negativo 22 dos últimos 30 dias');
  assert.match(ptInUse.badgeTooltip.replace(/\u00a0/g, ' '), /Usado: R\$ 4\.040,00/);
  assert.match(ptInUse.badgeTooltip.replace(/\u00a0/g, ' '), /Limite do cheque especial: R\$ 10\.000,00/);
  assert.match(ptInUse.badgeTooltip, /O percentual é o uso de hoje sobre o limite contratado\. A cor considera também os últimos 30 dias\./);
  assert.doesNotMatch(ptInUse.badgeTooltip, /maior uso diário|Fórmula|Uso do cheque especial:|40,4%/);
  assert.equal(badge(en, odProfile(inUse)).badge, '40% of overdraft · negative 22 of 30 days');

  const noUseToday = { pct: 0, used: 0, usageLast30d: { daysNegative: 22, maxPct: 0.4 } };
  assert.equal(badge(pt, odProfile(noUseToday)).badge, 'Negativo 22 dos últimos 30 dias · hoje sem uso');
  assert.equal(badge(en, odProfile(noUseToday)).badge, 'In overdraft 22 of 30 days · not in use today');

  const zeroDays = { pct: 0, used: 0, usageLast30d: { daysNegative: 0, maxPct: 0 } };
  assert.equal(badge(pt, odProfile(zeroDays)).badge, '0% do cheque especial');
  assert.equal(badge(en, odProfile(zeroDays)).badge, '0% of the overdraft limit');
  const noHistory = { pct: null, used: null, usageLast30d: null, tier: 'unknown' };
  assert.equal(badge(pt, odProfile(noHistory)).badge, 'sem dado de uso do limite');
  assert.equal(badge(en, odProfile(noHistory)).badge, 'limit usage unavailable');
});

test('cartão flexível mostra disponível sem inventar percentual', () => {
  const summary = accountFinancialSummary({
    id: 'card', balance: -350000,
    financialProfile: {
      kind: 'credit-card', sourceState: 'current', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      overdraft: null,
      creditCard: {
        totalLimit: null, availableLimit: 650000, usedLimit: null,
        flexible: true, customizedLimit: null, lines: [], pct: null, tier: null,
      },
    },
  });
  assert.equal(summary.badge, 'limite flexível');
  assert.equal(summary.meterPct, null);
  assert.equal(summary.details.available, 650000);
});

test('perfil stale é visível e excesso não contratado domina o tier', () => {
  const summary = accountFinancialSummary({
    id: 'cef', name: 'Conta Corrente A', balance: -200000,
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'stale',
      sourceUpdatedAt: '2026-08-22T10:00:00.000Z', creditCard: null,
      overdraft: { contracted: 1000000, used: 200000, available: 800000,
        unarranged: 10000, pct: 0.2, tier: 'estouro', usageEstimated: false,
        origin: 'pluggy-stale' },
    },
  });
  assert.equal(summary.stale, true);
  assert.equal(summary.tier, 'estouro');
  assert.match(summary.badge, /excesso não contratado/);
});

test('conta positiva com estouro no período mantém o uso na página Contas', () => {
  const summary = accountFinancialSummary({
    id: 'cef', name: 'Conta Corrente A', balance: 50000,
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'current', sourceUpdatedAt: null, creditCard: null,
      overdraft: { contracted: 100000, used: 0, available: 100000, unarranged: 0, pct: 0,
        tier: 'estouro', usageLast30d: { daysNegative: 3, maxPct: 1 }, usageEstimated: false,
        origin: 'pluggy-current' },
    },
  });
  assert.equal(summary.kind, 'overdraft');
  assert.equal(summary.tier, 'estouro');
  assert.deepEqual(summary.usageLast30d, { daysNegative: 3, maxPct: 1 });
});

test('accountFinancialSummary degrada para "none" sem perfil financeiro', () => {
  const summary = accountFinancialSummary({ id: 'sem-perfil', balance: 0, financialProfile: null });
  assert.equal(summary.kind, 'none');
  assert.equal(summary.badge, '');
  assert.equal(summary.meterPct, null);
});

test('conta bancária sem cheque especial resolvido não vira selo de limite', () => {
  // `overdraft: null` é o veredito do backend (actual/financial-profile.js):
  // não há fonte de limite. A página não reabre o julgamento pelos derivados —
  // era assim que "Dívida Imóvel" ganhava um selo "sem dado de uso do limite" e
  // um painel "Limite utilizado R$ 12.500,00".
  const summary = accountFinancialSummary({
    id: 'financiamento', balance: -1250000,
    financialProfile: {
      kind: 'bank', currency: 'BRL', sourceState: 'unavailable', sourceUpdatedAt: null,
      overdraft: null, creditCard: null,
    },
  });
  assert.equal(summary.kind, 'none');
  assert.equal(summary.badge, '');
  assert.equal(summary.details.used, null);
});

test('accountFinancialSummary calcula recência relativa em pt-BR', () => {
  const base = {
    id: 'cef',
    financialProfile: {
      kind: 'bank', sourceState: 'current', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      overdraft: { contracted: 100000, used: 30000, available: 70000, unarranged: 0,
        pct: 0.3, tier: 'atencao', usageEstimated: false, origin: 'pluggy-current' },
      creditCard: null,
    },
  };
  const now = new Date('2026-08-24T10:00:00.000Z');
  assert.equal(accountFinancialSummary(base, now).relativeUpdatedAt, 'atualizado agora');
  assert.equal(
    accountFinancialSummary(base, new Date('2026-08-24T10:03:00.000Z')).relativeUpdatedAt,
    'atualizado há 3 min',
  );
  assert.equal(
    accountFinancialSummary(base, new Date('2026-08-24T13:00:00.000Z')).relativeUpdatedAt,
    'atualizado há 3 h',
  );
  assert.equal(
    accountFinancialSummary(base, new Date('2026-08-26T10:00:00.000Z')).relativeUpdatedAt,
    'atualizado há 2 dias',
  );
});

test('accountFinancialSummary repassa as linhas desagregadas do cartão sem somá-las', () => {
  const lines = [
    { consolidationType: 'INDIVIDUAL', creditLineLimitType: 'LIMIT', limitAmount: 500000, usedAmount: 120000, currencyCode: 'BRL' },
    { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL', limitAmount: 650000, usedAmount: null, currencyCode: 'BRL' },
  ];
  const summary = accountFinancialSummary({
    id: 'card',
    financialProfile: {
      kind: 'credit-card', sourceState: 'current', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      overdraft: null,
      creditCard: {
        totalLimit: 650000, availableLimit: 530000, usedLimit: 120000,
        flexible: false, customizedLimit: null, lines, pct: 120000 / 650000, tier: 'ok',
        origin: 'pluggy-current',
      },
    },
  });
  assert.equal(summary.kind, 'credit-card');
  assert.deepEqual(summary.lines, lines);
  // Cheque especial nunca carrega linhas de cartão — passar [] é o contrato.
  const bankSummary = accountFinancialSummary({
    id: 'cef',
    financialProfile: {
      kind: 'bank', sourceState: 'current', sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
      overdraft: { contracted: 100000, used: 30000, available: 70000, unarranged: 0,
        pct: 0.3, tier: 'atencao', usageEstimated: false, origin: 'pluggy-current' },
      creditCard: null,
    },
  });
  assert.deepEqual(bankSummary.lines, []);
});


// ─── FATURA (billSummary) ───────────────────────────────────────────────────

test('billSummary descreve fatura fechada com pago e restante', () => {
  const summary = billSummary({
    bills: { latest: { id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10',
      totalAmount: 20678, minimumPaymentAmount: 4000, totalInstallments: 1,
      payments: [{ amount: 5000, date: '2026-08-15' }], paidAmount: 5000, remainingAmount: 15678 },
      openEstimate: null, reconciled: null },
  });
  assert.equal(summary.kind, 'bill');
  assert.equal(summary.total, 20678);
  assert.equal(summary.paid, 5000);
  assert.equal(summary.remaining, 15678);
});

test('sem fatura o resumo é null, e a página não desenha um card vazio', () => {
  assert.equal(billSummary({ bills: null }), null);
});

// ─── FATURA EM ABERTO (openBillSummary) ─────────────────────────────────────

test('openBillSummary expõe total, ciclo, fatura fechada a pagar, rotativo e datas', () => {
  const summary = openBillSummary({
    bills: { openEstimate: { cycle: 333300, toPay: 0, revolving: 777700, total: 1111000,
      from: '2026-08-29', to: '2026-09-29', due: '2026-10-04' } },
  });
  assert.deepEqual(summary, { total: 1111000, cycle: 333300, toPay: 0, revolving: 777700,
    from: '2026-08-29', to: '2026-09-29', due: '2026-10-04', toPayEstimated: false, toPayDue: null,
    toPayClosing: null, toPayDueDate: null });
});

test('openBillSummary sem estimativa é null — nada é desenhado', () => {
  assert.equal(openBillSummary({ bills: { openEstimate: null } }), null);
  assert.equal(openBillSummary({ bills: null }), null);
});

// ─── DÍVIDA DESATUALIZADA ────────────────────────────────────────────────────

test('debtFreshnessBadge: dívida em dia não tem selo; sem o dado, também não', () => {
  assert.equal(debtFreshnessBadge({ debtFreshness: { lastEntryDate: '2026-09-01', daysSince: 15, stale: false } }), null);
  assert.equal(debtFreshnessBadge({ debtFreshness: null }), null);
  assert.equal(debtFreshnessBadge({}), null);
});

test('debtFreshnessBadge: data e dias no bloco próprio, saldo no resultado', () => {
  const badge = debtFreshnessBadge({
    balance: -180350000,
    debtFreshness: { lastEntryDate: '2026-07-25', daysSince: 53, stale: true },
  });
  assert.equal(badge?.badge, 'desatualizada');
  const [when, result, notes] = String(badge?.detail || '').replace(/\u00a0/g, ' ').split('\n\n');
  assert.equal(when, 'Último lançamento: 25/07/2026\nDias sem lançamento: 53');
  assert.equal(result, 'Saldo devedor: −R$ 1.803.500,00 · último lançamento em 25/07/2026');
  assert.equal(notes, 'Atualize a dívida no Actual com os lançamentos desde 25/07/2026.');

  const semData = debtFreshnessBadge({ debtFreshness: { lastEntryDate: null, daysSince: null, stale: true } });
  assert.match(String(semData?.detail || ''), /^Último lançamento: nenhum registro\n\nSaldo devedor indisponível/);

  const semSaldoComData = debtFreshnessBadge({ balance: -5000,
    debtFreshness: { lastEntryDate: '2026-09-01', daysSince: 40, stale: true } });
  assert.match(String(semSaldoComData?.detail || '').replace(/\u00a0/g, ' '), /Saldo devedor: −R\$ 50,00 · último lançamento em 01\/09\/2026/);
});

// ─── ARTEFATO DE FATURA NO RAZÃO DO CARTÃO ────────────────────────────────────

test('importArtifactFlag: conta sem artefato não tem ícone', () => {
  assert.equal(importArtifactFlag({ importArtifacts: [] }), null);
  assert.equal(importArtifactFlag({}), null);
});

test('importArtifactFlag: linhas na composição, efeito no resultado e correção nas notas', () => {
  const flag = importArtifactFlag({ name: 'Cartão A', balance: -8000, importArtifacts: [
    { type: 'invoice-carryover', label: 'abertura de fatura que repete a anterior', date: '2026-08-14', amount: -8000, description: 'TOTAL DA FATURA ANTERIOR', reimportDeleted: true },
    { type: 'payment-copy', label: 'cópia do pagamento da fatura', date: '2026-08-20', amount: 8000, description: 'Pagamento recebido', reimportDeleted: true },
  ] });
  assert.equal(flag?.summary, '2 linhas a apagar no Actual');
  assert.equal(flag?.label, 'Importação do cartão com problema. 2 linhas a apagar no Actual');
  const [composition, result, notes] = String(flag?.detail || '').split('\n\n');
  assert.equal(composition,
    'Linhas afetadas no cartão: 2\n'
    + 'abertura de fatura que repete a anterior em 14/08 (−R$\u00a080,00) "TOTAL DA FATURA ANTERIOR"\n'
    + 'cópia do pagamento da fatura em 20/08 (R$\u00a080,00) "Pagamento recebido"');
  assert.equal(result, 'Efeito líquido no saldo: R$\u00a00,00');
  assert.equal(notes, 'Apague estas linhas no Actual para corrigir o saldo.\nAntes, desligue a reimportação de apagadas.');
});

test('importArtifactFlag: uma linha, reimportação já desligada', () => {
  const flag = importArtifactFlag({ name: 'Cartão A', importArtifacts: [
    { type: 'payment-copy', label: 'cópia do pagamento da fatura', date: '2026-09-25', amount: 5692, description: null, reimportDeleted: false },
  ] });
  assert.equal(flag?.summary, '1 linha a apagar no Actual');
  assert.equal(String(flag?.detail || '').replace(/\u00a0/g, ' '),
    'Linhas afetadas no cartão: 1\ncópia do pagamento da fatura em 25/09 (R$ 56,92)\n\n'
    + 'Efeito líquido no saldo: R$ 56,92\n\nApague estas linhas no Actual para corrigir o saldo.');
});

const COPIA = { type: 'payment-copy', label: 'cópia do pagamento da fatura', date: '2026-09-25', amount: 5692,
  description: null, reimportDeleted: false };
const ROTATIVO = { amount: 781928, dueDate: '2026-09-04',
  text: 'R$\u00a07.819,28 de fatura atrasada em 04/09 sem pagar (rotativo)' };

test('cardAttentionBanner: sem rotativo nem linha a apagar não há faixa', () => {
  assert.equal(cardAttentionBanner({ onBudget: [{ id: 'a', importArtifacts: [] }], offBudget: [] }, {}), null);
  assert.equal(cardAttentionBanner(undefined, undefined), null);
  // Valor zerado não é rotativo, mesmo que o mapa traga a conta.
  assert.equal(cardAttentionBanner({ onBudget: [{ id: 'a', name: 'A' }] }, { a: { ...ROTATIVO, amount: 0 } }), null);
});

test('cardAttentionBanner: só linhas a apagar — accent, detalhe do ícone da linha, dois grupos', () => {
  const a = { id: 'a', name: 'Cartão A', importArtifacts: [COPIA, { ...COPIA, date: '2026-09-26' }] };
  const b = { id: 'b', name: 'Cartão B', importArtifacts: [COPIA] };
  const banner = cardAttentionBanner({ onBudget: [a, { id: 'c', name: 'Conta C', importArtifacts: [] }], offBudget: [b] }, {});
  assert.equal(banner.title, '2 cartões exigem atenção');
  assert.equal(banner.summary, 'linhas a apagar no Actual');
  assert.equal(banner.tone, 'action');
  assert.deepEqual(banner.cards, [
    { id: 'a', name: 'Cartão A', revolving: false, reasons: [{ kind: 'import', text: importArtifactFlag(a).summary }] },
    { id: 'b', name: 'Cartão B', revolving: false, reasons: [{ kind: 'import', text: importArtifactFlag(b).summary }] },
  ]);
});

test('cardAttentionBanner: rotativo é crítico e usa a frase do servidor; o nome do cartão abre o título', () => {
  const banner = cardAttentionBanner({ onBudget: [{ id: 'mp', name: 'Cartão Visa A' }] }, { mp: ROTATIVO });
  assert.equal(banner.title, 'Cartão Visa A exige atenção');
  assert.equal(banner.summary, 'rotativo');
  assert.equal(banner.tone, 'bad');
  assert.deepEqual(banner.cards, [{ id: 'mp', name: 'Cartão Visa A', revolving: true,
    reasons: [{ kind: 'revolving', text: ROTATIVO.text }] }]);
});

test('cardAttentionBanner: rotativo e linhas a apagar — no mesmo cartão e em cartões diferentes', () => {
  const mesmo = cardAttentionBanner({ onBudget: [{ id: 'mp', name: 'MP', importArtifacts: [COPIA] }] }, { mp: ROTATIVO });
  assert.deepEqual(mesmo.cards[0].reasons.map(r => r.kind), ['revolving', 'import']);
  assert.equal(mesmo.cards[0].revolving, true);
  assert.equal(mesmo.summary, 'rotativo · linhas a apagar no Actual');

  const separados = cardAttentionBanner({
    onBudget: [{ id: 'cx', name: 'Caixa', importArtifacts: [COPIA] }, { id: 'mp', name: 'MP' }],
  }, { mp: ROTATIVO });
  assert.equal(separados.title, '2 cartões exigem atenção');
  assert.equal(separados.tone, 'bad', 'um rotativo basta para a faixa ser crítica');
  assert.deepEqual(separados.cards.map(c => [c.id, c.revolving]), [['cx', false], ['mp', true]]);
});

// ─── SEÇÃO DÍVIDAS: um cartão por conta ───────────────────────────────────────

const CREDORA_CARD = {
  accountId: 'credora', name: 'Empréstimo B', balance: -180350000, source: 'extrato', institution: 'Credora Exemplo',
  freshness: { lastEntryDate: '2026-08-25', daysSince: 22, stale: false },
  contract: { numero: '0001234', amortizacao: 'percentual-fixo', indexador: 'INPC',
    juros: { taxa: 0.0091, periodo: 'mensal' }, prestacao: 2600000, prazoRemanescente: null,
    desconto: 'folha', extratoEm: '2026-09-16' },
  reconciliation: { date: '2026-08-25', statement: -180350000, ledger: -180350000, difference: 0 },
  installments: [{ dueDate: '2026-08-25', paidDate: '2026-08-25', amount: 2600000, charges: 2950000, amortization: -350000,
    breakdown: { balanceBefore: 180000000, balanceAfter: 180350000,
      interest: 1600000, correction: 900000, iof: 300000, insurance: null, fees: 150000,
      lateFees: null, charges: 2950000, amortization: -350000,
      interestRate: 1600000 / 180000000, correctionRate: 900000 / 180000000,
      costRate: 2950000 / 180000000 } }],
  effectiveAnnualCost: null, bank: null,
};

const labels = view => Object.fromEntries(view.metrics.map(m => [m.label, m.value]));

test('debtCardView: cartão do extrato — saldo positivo, juros com período, desconto e amortização com sinal', () => {
  const view = debtCardView(CREDORA_CARD);
  assert.equal(view.title, 'Empréstimo B');
  assert.equal(view.subtitle, 'Credora Exemplo · contrato 0001234');
  assert.equal(view.sourceLabel, 'Extrato de 16/09');
  assert.deepEqual(labels(view), {
    'Saldo devedor': 'R$\u00A01.803.500,00',
    Juros: '0,91% a.m. + INPC',
    Prestação: 'R$\u00A026.000,00',
    Amortização: 'Percentual fixo',
    Pagamento: 'Descontado do salário',
  });
  assert.equal(view.reconciliationNote, null);
  assert.deepEqual(view.flags, []);
  assert.deepEqual(view.installments, [
    { monthLabel: 'Ago/26', charges: 'R$\u00A029.500,00', amount: 'R$\u00A026.000,00', amortization: '−R$\u00A03.500,00' },
  ]);
  assert.equal(view.latestInstallment.rates.correction, '0,5%');
  assert.equal(view.latestInstallment.rates.interest, '0,89%');
  assert.equal(view.latestInstallment.rates.cost, '1,64%');
  assert.deepEqual(view.latestInstallment.effect, { direction: 'up', label: 'Saldo aumentou', value: 'R$\u00A03.500,00' });
  assert.deepEqual(view.effectBadge, { kind: 'warn', text: 'saldo ↑ R$\u00A03.500,00 em Ago/26' });
});

test('debtCardView: juros e CET levam tooltip com o que a taxa inclui', () => {
  const view = debtCardView(CREDORA_CARD);
  const juros = view.metrics.find(m => m.label === 'Juros');
  assert.match(juros?.tooltip || '', /Taxa contratada de 0,91% a\.m\. \+ INPC/);
  assert.match(juros?.tooltip || '', /sem correção nem outros encargos/);

  const cet = debtCardView({
    accountId: 'mp', name: 'Empréstimo A', balance: -3030000, source: 'pluggy', institution: 'Mercado Pago',
    freshness: null, contract: null, reconciliation: null, installments: [], effectiveAnnualCost: null,
    bank: { cet: 1.752443, installmentsPaid: 1, termMonths: 12, installmentsOverdue: 0, outstandingBalance: 3100000 },
  });
  assert.match(cet.metrics.find(m => m.label === 'CET')?.tooltip || '', /Custo total ao ano/);
});

test('debtCardView: prestações do contrato anterior ganham nota; o selo é sempre da última do atual', () => {
  const anterior = (dueDate, previousContract) => ({ dueDate, paidDate: dueDate, amount: 2400000, charges: 1950000,
    amortization: 450000, previousContract,
    breakdown: { balanceBefore: 149460000, balanceAfter: 149010000, interest: 1280000, correction: 300000,
      iof: 230000, insurance: null, fees: 140000, lateFees: null, charges: 1950000, amortization: 450000,
      interestRate: 1280000 / 149460000, correctionRate: 300000 / 149460000, costRate: 1950000 / 149460000 } });
  const atual = { ...CREDORA_CARD.installments[0], previousContract: null };

  const view = debtCardView({ ...CREDORA_CARD, installments: [atual, anterior('2026-07-25', '0000999')] });
  assert.equal(view.installmentsNote, 'Inclui 1 prestação do contrato anterior nº 0000999');
  assert.deepEqual(view.effectBadge, { kind: 'warn', text: 'saldo ↑ R$\u00A03.500,00 em Ago/26' });
  assert.equal(view.installments.length, 2);

  const dois = debtCardView({ ...CREDORA_CARD,
    installments: [atual, anterior('2026-07-25', '0000999'), anterior('2026-06-25', '0000888')] });
  assert.equal(dois.installmentsNote, 'Inclui 2 prestações dos contratos anteriores nº 0000999 e 0000888');

  // Contrato novo ainda sem prestação paga: o efeito do encerrado não é o da dívida de hoje.
  const soAnterior = debtCardView({ ...CREDORA_CARD, installments: [anterior('2026-07-25', '0000999')] });
  assert.equal(soAnterior.latestInstallment, null);
  assert.equal(soAnterior.effectBadge, null);

  assert.equal(debtCardView(CREDORA_CARD).installmentsNote, null);
});

test('debtCardView: contrato sem número (fixture pública) não imprime "contrato undefined"', () => {
  const semNumero = { ...CREDORA_CARD.contract };
  delete semNumero.numero;
  const view = debtCardView({ ...CREDORA_CARD, contract: semNumero });
  assert.equal(view.subtitle, 'Credora Exemplo');
});

test('debtCardView: conferência divergente vira nota com a diferença com sinal', () => {
  const view = debtCardView({ ...CREDORA_CARD,
    reconciliation: { date: '2026-08-25', statement: -180350000, ledger: -180000000, difference: 350000 } });
  assert.equal(view.reconciliationNote, 'O razão difere do extrato em +R$\u00A03.500,00 em 25/08');
});

test('debtCardView: prazo, custo efetivo e encargo desconhecido', () => {
  const view = debtCardView({ ...CREDORA_CARD,
    contract: { ...CREDORA_CARD.contract, amortizacao: 'SAC', indexador: 'TR', juros: { taxa: 0.047, periodo: 'anual' },
      prazoRemanescente: 190, desconto: 'conta' },
    effectiveAnnualCost: 0.18523,
    installments: [{ dueDate: '2026-09-01', paidDate: '2026-09-01', amount: 4114516, charges: null, amortization: null,
      breakdown: { balanceBefore: 52058121, balanceAfter: 210000000, interest: null, correction: null,
        iof: null, insurance: 0, fees: 0, lateFees: null, charges: null, amortization: 1100000,
        interestRate: null, correctionRate: null, costRate: null } }] });
  const m = labels(view);
  assert.equal(m.Juros, '4,7% a.a. + TR');
  assert.equal(m['Prazo restante'], '190 meses');
  assert.equal(m.Pagamento, 'Débito em conta');
  assert.equal(m['Custo anual (12 meses)'], '18,52% a.a.');
  assert.deepEqual(view.installments[0], { monthLabel: 'Set/26', charges: '—', amount: 'R$\u00A041.145,16', amortization: '—' });
  assert.equal(view.latestInstallment.rateAvailable.cost, false);
});

test('debtCardView: Loan da Pluggy — CET anual, parcelas, saldo do banco com nome próprio e vencidas como selo', () => {
  const view = debtCardView({
    accountId: 'mp', name: 'Empréstimo A', balance: -3030000, source: 'pluggy', institution: 'Mercado Pago',
    freshness: { lastEntryDate: '2026-07-28', daysSince: 50, stale: true }, contract: null,
    reconciliation: null, installments: [], effectiveAnnualCost: null,
    bank: { cet: 1.752443, installmentsPaid: 1, termMonths: 12, installmentsOverdue: 2, outstandingBalance: 3100000 },
  });
  assert.equal(view.subtitle, 'Mercado Pago');
  assert.equal(view.sourceLabel, 'Open Finance');
  assert.deepEqual(labels(view), {
    'Saldo devedor': 'R$\u00A030.300,00', CET: '175,24% a.a.', Parcelas: '1/12',
    'Para quitar hoje (banco)': 'R$\u00A031.000,00',
  });
  assert.deepEqual(view.flags.map(f => f.text), ['desatualizada', '2 parcelas atrasadas']);
  assert.equal(view.effectBadge, null, 'sem parcela paga não há efeito a selar');
});

test('debtCardView: só o razão declara a ausência de extrato', () => {
  const view = debtCardView({ ...CREDORA_CARD, source: 'razao', institution: null, contract: null,
    reconciliation: null, installments: [], bank: null });
  assert.equal(view.subtitle, '');
  assert.equal(view.sourceLabel, 'Sem extrato registrado');
  assert.deepEqual(labels(view), { 'Saldo devedor': 'R$\u00A01.803.500,00' });
  assert.deepEqual(view.installments, []);
});

 test('openBillSummary preserva estimativa e prazo útil da fonte do servidor', () => {
  const summary = openBillSummary({ bills: { openEstimate: { total: 50000, cycle: 10000,
    toPay: 40000, revolving: 0, toPayEstimated: true, toPayDue: '2026-10-05',
    toPayClosing: '2026-09-28', toPayDueDate: '2026-10-04' } } });
  assert.equal(summary.toPayEstimated, true);
  assert.equal(summary.toPayDue, '2026-10-05');
  assert.equal(summary.toPayClosing, '2026-09-28');
  assert.equal(summary.toPayDueDate, '2026-10-04');
  assert.equal(summary.toPay, 40000);
});


test('limite contratado zero é conhecido; ausência de dados continua desconhecida', () => {
  const profile = {
    kind: 'bank', sourceState: 'current', sourceUpdatedAt: null,
    overdraft: { contracted: 0, used: 0, available: 0, unarranged: 0, pct: null, tier: 'unknown' },
  };
  const known = accountFinancialSummary({ financialProfile: profile });
  assert.equal(known.badge, 'sem limite contratado');
  assert.deepEqual(known.details, { limit: 0, used: 0, available: 0 });
  const unknown = accountFinancialSummary({ financialProfile: {
    ...profile, overdraft: { ...profile.overdraft, contracted: null, used: null, available: null },
  } });
  assert.equal(unknown.badge, 'sem dado de uso do limite');
  assert.deepEqual(unknown.details, { limit: null, used: null, available: null });
});

test('statementPreviewView: contrato, prestações, alvo, razão e lançamento em texto pronto', () => {
  const { statementPreviewView } = require('../web/contas-model.js');
  const plan = {
    contract: { institution: 'Credora Exemplo', number: 'CONTRATO-TESTE-CREDORA', statementDate: '2026-09-16' },
    installments: { total: 2, paid: 1 },
    action: 'post', date: '2026-08-25', target: -180350000, ledger: -180000000, amount: -350000,
    notes: 'Saldo do extrato de 16/09/2026 (prestação de 08/2026)',
  };
  const view = statementPreviewView(plan);
  assert.equal(view.contract, 'Credora Exemplo · CONTRATO-TESTE-CREDORA');
  assert.equal(view.installments, '1 pagas de 2 prestações no registro');
  assert.deepEqual(view.rows.map(r => r.label), ['Saldo do extrato em 25/08', 'Razão até essa data', 'Lançamento']);
  assert.match(view.rows[0].value, /1\.803\.500,00/);
  assert.match(view.rows[2].value, /3\.500,00.* em 25\/08/);
  assert.equal(view.notes, plan.notes);

  assert.equal(statementPreviewView({ ...plan, action: 'none', amount: 0 }).rows[2].value, 'Nenhum: o razão já bate com o extrato.');
  const noTarget = statementPreviewView({ ...plan, action: 'no-target', date: null, target: null, ledger: null });
  assert.deepEqual(noTarget.rows, []);
  assert.match(noTarget.message, /só o contrato será registrado/);
});

test('statementErrorView: mensagem do servidor, linhas do validador e o JSON lido', () => {
  const { statementErrorView } = require('../web/contas-model.js');
  const view = statementErrorView({ error: 'o extrato lido não passou na validação; nada foi gravado',
    errors: ['prestação 2026-09-25: saldo após não fecha'], statement: { contrato: {} } });
  assert.equal(view.title, 'Nada foi gravado');
  assert.equal(view.message, 'o extrato lido não passou na validação; nada foi gravado');
  assert.deepEqual(view.lines, ['prestação 2026-09-25: saldo após não fecha']);
  assert.match(view.json, /"contrato"/);
  assert.equal(statementErrorView({ error: 'x' }).json, null);
});

// Cartão "Holerite": o aviso de saldo continua em Contas; a prévia e o resumo
// da página própria são testados em tests/holerite-model.test.js.
const { createLocaleContext } = require('../lib/i18n');
const { createForLocale: contasModelFor } = require('../web/contas-model.js');

test('cartão da dívida: aviso de saldo do holerite com diferença e data', () => {
  const note = contasModelFor(createLocaleContext('pt-BR')).payslipBalanceNote(
    { month: '2026-09', informed: 3000000, actual: 2900000, difference: 100000, date: '2026-09-30' });
  assert.match(note.replace(/ /g, ' '), /holerite de.*R\$ 30\.000,00.*R\$ 29\.000,00.*R\$ 1\.000,00/);
  assert.equal(contasModelFor(createLocaleContext('pt-BR')).payslipBalanceNote(null), null);
});

test('cartão do FGTS: saldo, data do extrato e defasagem', () => {
  const model = contasModelFor(createLocaleContext('pt-BR'));
  const card = model.fgtsCardView({ name: 'FGTS Caixa', balance: 323477, lastStatement: '2026-10-20',
    lastEntry: '2026-10-20', stale: true });
  assert.match(card.balance, /R\$\s*3\.234,77/);
  assert.match(card.statement, /20\/10/);
  assert.doesNotMatch(card.statement, /Atualizado pelo extrato/,
    'o rótulo "Último ajuste" já diz a origem; o valor não repete "Atualizado pelo extrato"');
  assert.match(card.stale, /Mais de 90 dias/);
  assert.equal(model.fgtsCardView({ name: 'FGTS', balance: 0, lastStatement: null, stale: null }).stale, null);
});

test('prévia do FGTS: dois saldos, diferença, pendência e transferência marcada por padrão', () => {
  const model = contasModelFor(createLocaleContext('pt-BR'));
  const plan = {
    emission: '2026-10-20', statementBalance: 226688, accountBalance: 323477, projectedBalance: 323477,
    pendingBalance: 96789, expectedBalance: 323477, difference: 96789, reconciledDifference: 0,
    appBalance: null, appDifference: null,
    opening: { date: '2026-01-01', target: 1000000, ledger: 0, amount: 1000000 },
    entries: [{ key: 'k', kind: 'deposito', date: '2026-10-07', amount: 100000, notes: 'x' }],
    pending: [{ competence: '2026-08', amount: 96789, date: '2026-08-30' }],
    transfers: [{ key: 's', date: '2026-09-08', amount: -1000000, accountName: 'Dívida Imóvel', transferConfirmed: null }],
    appAdjustment: null, unreconciled: null, canApply: true,
  };
  const view = model.fgtsPreviewView(plan);
  assert.match(view.balances[0].value, /2\.266,88/);
  assert.match(view.balances[5].value, /\+R\$\s*967,89/);
  assert.match(view.opening.rows[0].value, /10\.000,00/);
  assert.match(view.pending[0], /Ago\/26/);
  assert.equal(view.transfers[0].checked, false);
  assert.match(view.transfers[0].label, /Dívida Imóvel/);
  assert.equal(view.appBalanceText, '');
  assert.equal(view.unreconciled, null);
  // Razão divergente do extrato sem saldo do app: a prévia avisa e não deixa confirmar.
  const diverged = model.fgtsPreviewView({ ...plan, reconciledDifference: 1234, unreconciled: { difference: 1234 }, canApply: false });
  assert.equal(diverged.canApply, false);
  assert.match(diverged.unreconciled, /12,34/);
  assert.match(diverged.unreconciled, /não fecha com o extrato|diferença/i);
  const money = model.parseMoneyInput('1.234,56');
  assert.equal(money.ok && money.cents, 123456);
  assert.deepEqual(model.parseMoneyInput(''), { ok: true, cents: null });
  assert.equal(model.parseMoneyInput('abc').ok, false);
  for (const bad of ['100,,50', '100..50', '1.2.3', '1,234,5', '1.23.456,78', '12.34.56', '1,,', '1.23,456', '.5', '1.2345.678'])
    assert.equal(model.parseMoneyInput(bad).ok, false, bad);
  assert.deepEqual(model.parseMoneyInput('1.234,56'), { ok: true, cents: 123456 });
  assert.deepEqual(model.parseMoneyInput('1,234.56'), { ok: true, cents: 123456 });
  assert.deepEqual(model.parseMoneyInput('1.234.567,89'), { ok: true, cents: 123456789 });
  assert.deepEqual(model.parseMoneyInput('1.234'), { ok: true, cents: 123400 });
  assert.deepEqual(model.parseMoneyInput('1234,5'), { ok: true, cents: 123450 });
});


test('parcela: falta de saldo anterior explica taxas indisponíveis sem ocultar juros conhecidos', () => {
  const raw = CREDORA_CARD.installments[0];
  const view = debtCardView({ ...CREDORA_CARD, installments: [{ ...raw,
    breakdown: { ...raw.breakdown, balanceBefore: null, correction: null,
      correctionRate: null, interestRate: null, costRate: null } }] });
  const detail = view.latestInstallment;
  assert.match(detail.rateNotes.interest, /saldo anterior/i);
  assert.match(detail.rateNotes.correction, /saldo anterior.*correção/i);
  assert.match(detail.rateNotes.cost, /saldo anterior/i);
  assert.ok(detail.rows.some(row => row.label === 'Juros' && row.value.includes('16.000,00')));
  assert.equal(detail.rateAvailable.interest, false);
  assert.equal(view.installmentDetails[0], detail);
});

test('parcela: fórmula usa valores da própria parcela, zero é taxa conhecida', () => {
  const raw = CREDORA_CARD.installments[0];
  const detail = debtCardView({ ...CREDORA_CARD, installments: [{ ...raw,
    breakdown: { ...raw.breakdown, correction: 0, correctionRate: 0 } }] }).latestInstallment;
  assert.equal(detail.rateAvailable.correction, true);
  assert.match(detail.rateNotes.cost.replace(/\u00a0/g, ' '), /29\.500,00.*÷.*1\.800\.000,00/);
  assert.match(detail.rateNotes.interest.replace(/\u00a0/g, ' '), /16\.000,00.*÷.*1\.800\.000,00/);
});

// ─── Condições do contrato (empréstimo sem extrato nem Pluggy) ───────────────
const CONDITIONS_CARD = {
  accountId: 'livre', name: 'Empréstimo Livre', balance: -100000, source: 'razao', institution: null,
  freshness: null, contract: null, reconciliation: null, installments: [], bank: null, payslipBalance: null,
  effectiveAnnualCost: null, annualCostDetails: null, conditionsEditable: true,
  conditions: {
    terms: { tipo: 'indice-taxa', taxa: { valor: 0.02, periodo: 'mensal' }, indice: { chave: 'inpc', percentualCdi: null }, diaBase: 7, deflacao: false },
    activatedOn: '2026-12-02', monthlyRate: 0.02, annualCost: 0.2824,
    next: { date: '2027-01-07', from: '2026-12-07', estimate: 2418 },
  },
};

test('debtCardView: condições, custo anual estimado e próxima correção com tooltip de estimativa', () => {
  const view = debtCardView(CONDITIONS_CARD);
  assert.equal(view.conditionsEditable, true);
  const by = Object.fromEntries(view.metrics.map(m => [m.label, m]));
  assert.equal(by['Condições'].value, 'INPC + 2% a.m.');
  assert.match(by['Condições'].tooltip, /sem retroatividade/);
  assert.equal(by['Custo anual aproximado'].value, '28,24% a.a.');
  assert.equal(by['Próxima correção'].value, '07/01/2027: ~');
  assert.match(by['Próxima correção'].money, /24,18/);
  assert.match(by['Próxima correção'].tooltip, /Estimativa/);
  assert.equal(view.conditionsHint, null);
});

test('debtCardView: sem estimativa mostra só a data e explica no tooltip', () => {
  const card = { ...CONDITIONS_CARD, conditions: { ...CONDITIONS_CARD.conditions, annualCost: null,
    next: { date: '2027-01-07', from: '2026-12-07', estimate: null } } };
  const next = debtCardView(card).metrics.find(m => m.label === 'Próxima correção');
  assert.equal(next.value, '07/01/2027');
  assert.equal(next.money, undefined);
  assert.match(next.tooltip, /indisponível/);
});

test('debtCardView: conta elegível sem condições mostra a dica; conta não elegível não mostra botão', () => {
  const empty = debtCardView({ ...CONDITIONS_CARD, conditions: null });
  assert.equal(empty.conditionsEditable, true);
  assert.match(empty.conditionsHint, /Sem condições cadastradas/);
  const withStatement = debtCardView({ ...CONDITIONS_CARD, conditionsEditable: false, conditions: null });
  assert.equal(withStatement.conditionsEditable, false);
  assert.equal(withStatement.conditionsHint, null);
});

test('debtCardView: resumos por tipo, taxa anual, taxa Price com 4 casas e % do CDI', () => {
  const summary = terms => debtCardView({ ...CONDITIONS_CARD, conditions: { ...CONDITIONS_CARD.conditions, terms } })
    .metrics.find(m => m.label === 'Condições').value;
  const base = { diaBase: 7, deflacao: false };
  assert.equal(summary({ ...base, tipo: 'sem-correcao', taxa: null, indice: null }), 'Sem correção');
  assert.equal(summary({ ...base, tipo: 'prefixado', taxa: { valor: 0.016676, periodo: 'mensal' }, indice: null }), '1,6676% a.m.');
  assert.equal(summary({ ...base, tipo: 'prefixado', taxa: { valor: 0.24, periodo: 'anual' }, indice: null }), '24% a.a.');
  assert.equal(summary({ ...base, tipo: 'indice', taxa: null, indice: { chave: 'cdi', percentualCdi: 110 } }), '110% do CDI');
  assert.equal(summary({ ...base, tipo: 'indice', taxa: null, indice: { chave: 'cdi', percentualCdi: 100 } }), 'CDI');
  assert.equal(summary({ ...base, tipo: 'indice', taxa: null, indice: { chave: 'poupanca', percentualCdi: null } }), 'Poupança');
});

test('resumo das seções: quantidade e total, com o que ficou de fora declarado', () => {
  const { fgtsSectionSummary, debtSectionSummary, investmentSectionSummary } = require('../web/contas-model.js');
  assert.deepEqual(fgtsSectionSummary([{ name: 'FGTS A', balance: 100000 }, { name: 'FGTS B', balance: null }]),
    { count: '2 contas', total: 'R$\u00A01.000,00', partial: 'parcial: 1 sem saldo no total' });
  // Saldo credor não abate o que se deve; contrato sem conta não tem saldo no razão.
  assert.deepEqual(debtSectionSummary([{ name: 'A', balance: -5000 }, { name: 'B', balance: 2000 }], [{}]),
    { count: '3 contas', total: 'R$\u00A050,00', partial: 'parcial: 1 sem saldo no total' });
  assert.deepEqual(debtSectionSummary([], [{}]),
    { count: '1 conta', total: null, partial: 'parcial: 1 sem saldo no total' });
  assert.deepEqual(investmentSectionSummary([
    { collectionComplete: true, subtotalCents: 278 }, { collectionComplete: false, subtotalCents: 100 },
    { collectionComplete: false, subtotalCents: null }]),
  { count: '3 contas', total: 'R$\u00A03,78', partial: 'parcial: 2 sem coleta completa' });
  assert.equal(investmentSectionSummary([{ collectionComplete: false, subtotalCents: null }]).total, null,
    'sem coleta não há total zero');
});

test('resumo de investimentos: coleta parcial sem razão continua declarada como parcial', () => {
  const { investmentSectionSummary } = require('../web/contas-model.js');
  const { buildInvestmentsView, publicInvestmentAccountView } = require('../actual/investments.js');
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento',
    investimentoItemIds: ['item-1', 'item-2'] }];
  const item = { positions: [], lastAttemptAt: null, lastAttemptState: 'success',
    lastSuccessAt: '2026-08-20T12:00:00Z' };
  const summarize = items => investmentSectionSummary(
    buildInvestmentsView(contas, { schemaVersion: 1, items }, null, 20260825)
      .map(publicInvestmentAccountView));
  assert.equal(summarize({ 'item-1': item }).partial, 'parcial: 1 sem coleta completa');
  assert.equal(summarize({ 'item-1': item, 'item-2': item }).partial, null,
    'razão indisponível não torna parcial uma coleta completa');
});

test('nome do banco sem acento é corrigido só na exibição', () => {
  const { institutionName } = require('../web/contas-model.js');
  assert.equal(institutionName('Caixa Economica Federal'), 'Caixa Econômica Federal');
  assert.equal(institutionName('Banco Inter'), 'Banco Inter');
});
