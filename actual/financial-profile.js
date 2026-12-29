'use strict';
// @ts-check

// This module deliberately has no I/O.  A profile is a dated fact collected
// from Open Finance; resolving it with a configured account only selects the
// display/alert policy and never writes the current limit into history.

const { toCents } = require('../lib/utils.js');
const { cardTier, overdraftTierFromHistory } = require('../lib/credit-tiers.js');

const PROFILE_SCHEMA_VERSION = 1;
const PROFILE_FRESH_MS = 36 * 60 * 60 * 1000;

/** @param {unknown} value */
function nonNegativeCents(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** @param {number|null} total @param {number|null} available */
function usedFromTotalAndAvailable(total, available) {
  if (total === null || available === null || total < available) return null;
  const used = total - available;
  return Number.isSafeInteger(used) && used >= 0 ? used : null;
}

/** @param {number|null} contracted @param {number|null} used */
function availableOverdraft(contracted, used) {
  if (contracted === null || used === null) return null;
  const available = Math.max(0, contracted - used);
  return Number.isSafeInteger(available) ? available : null;
}

/** @param {unknown} value @param {string} name */
function requiredString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} is required`);
  return value.trim();
}

/** @param {unknown} value @param {string} name */
function validTimestamp(value, name) {
  const text = requiredString(value, name);
  if (!Number.isFinite(Date.parse(text))) throw new TypeError(`${name} must be a timestamp`);
  return text;
}

/** @param {unknown} value */
function validCurrency(value) {
  const currency = requiredString(value, 'currency').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new TypeError('currency must be an ISO code');
  return currency;
}

/** @param {unknown} value */
function optionalCurrency(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const currency = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

/** @param {any} snapshot */
function profileKind(snapshot) {
  if (snapshot.type === 'BANK') return 'bank';
  if (snapshot.type === 'CREDIT' && snapshot.subtype === 'CREDIT_CARD') return 'credit-card';
  throw new TypeError('account type is unsupported');
}

/** @param {unknown} value */
function normalizedLineText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** @param {any} line */
function normalizeCreditLine(line) {
  const source = line && typeof line === 'object' ? line : {};
  return {
    consolidationType: normalizedLineText(source.consolidationType),
    creditLineLimitType: normalizedLineText(source.creditLineLimitType),
    limitAmount: toCents(source.limitAmount),
    usedAmount: toCents(source.usedAmount),
    currencyCode: optionalCurrency(source.currencyCode ?? source.limitAmountCurrency),
  };
}

const CONSOLIDATED_LIMIT_TYPES = new Set(['LIMITE_CREDITO_TOTAL', 'LIMITE_CREDITO_MODALIDADE_OPERACAO']);

/**
 * A linha consolidada que dá o usado da fonte. Linha sem moeda vale como da
 * moeda da conta (há emissor que não manda `currencyCode` nem
 * `limitAmountCurrency`). Uma única `LIMITE_CREDITO_TOTAL` vence as
 * modalidades de operação que vêm junto; sem ela, só uma linha elegível
 * inequívoca. @param {any[]} lines @param {string} currency
 */
function consolidatedCreditLine(lines, currency) {
  const matches = lines.filter(line => line.consolidationType === 'CONSOLIDADO'
    && CONSOLIDATED_LIMIT_TYPES.has(line.creditLineLimitType)
    && (line.currencyCode === currency || line.currencyCode === null));
  const totals = matches.filter(line => line.creditLineLimitType === 'LIMITE_CREDITO_TOTAL');
  if (totals.length === 1) return totals[0];
  return totals.length === 0 && matches.length === 1 ? matches[0] : null;
}

/**
 * Converts one allowlisted Pluggy account snapshot into a persistent domain
 * fact. Monetary values are converted exactly once, at this boundary.
 *
 * @param {{id: string, pluggyId: string, name?: string}} linkedAccount
 * @param {any} snapshot
 * @param {Date} collectedAt
 * @returns {FinancialProfile}
 */
function normalizeFinancialProfile(linkedAccount, snapshot, collectedAt) {
  if (!linkedAccount || typeof linkedAccount !== 'object') throw new TypeError('linked account is required');
  const actualAccountId = requiredString(linkedAccount.id, 'actualAccountId');
  const pluggyAccountId = requiredString(linkedAccount.pluggyId, 'pluggyAccountId');
  if (!snapshot || typeof snapshot !== 'object') throw new TypeError('snapshot is required');
  if (requiredString(snapshot.id, 'snapshot id') !== pluggyAccountId) throw new TypeError('snapshot id does not match linked account');
  if (typeof snapshot.balance !== 'number' || !Number.isFinite(snapshot.balance)) {
    throw new TypeError('balance must be finite');
  }
  if (!(collectedAt instanceof Date) || !Number.isFinite(collectedAt.getTime())) {
    throw new TypeError('collectedAt must be a timestamp');
  }

  const kind = profileKind(snapshot);
  const sourceUpdatedAt = validTimestamp(snapshot.updatedAt, 'updatedAt');
  const currency = validCurrency(snapshot.currencyCode);

  if (kind === 'bank') {
    const bankData = snapshot.bankData && typeof snapshot.bankData === 'object' ? snapshot.bankData : {};
    return {
      schemaVersion: PROFILE_SCHEMA_VERSION,
      actualAccountId,
      pluggyAccountId,
      collectedAt: collectedAt.toISOString(),
      sourceUpdatedAt,
      source: 'pluggy',
      kind,
      currency,
      overdraft: {
        contracted: toCents(bankData.overdraftContractedLimit),
        used: toCents(bankData.overdraftUsedLimit),
        unarranged: toCents(bankData.unarrangedOverdraftAmount),
      },
      creditCard: null,
    };
  }

  /** @type {PluggyCreditData} */
  const creditData = snapshot.creditData && typeof snapshot.creditData === 'object' ? snapshot.creditData : {};
  const lines = Array.isArray(creditData.disaggregatedCreditLimits)
    ? creditData.disaggregatedCreditLimits.map(normalizeCreditLine) : [];
  const consolidated = consolidatedCreditLine(lines, currency);
  const sourceTotal = consolidated?.limitAmount ?? toCents(creditData.creditLimit);
  const availableLimit = toCents(creditData.availableCreditLimit);
  // `usedCreditLimit` do topo conflita com frequência com os dois fatos que
  // compõem a fatura. A ordem é fechada: consolidado inequívoco, derivação
  // válida total-disponível, ou ausência — nunca uma inferência negativa.
  const usedLimit = consolidated?.usedAmount ?? usedFromTotalAndAvailable(sourceTotal, availableLimit);

  return {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    actualAccountId,
    pluggyAccountId,
    collectedAt: collectedAt.toISOString(),
    sourceUpdatedAt,
    source: 'pluggy',
    kind,
    currency,
    overdraft: null,
    creditCard: {
      totalLimit: sourceTotal,
      availableLimit,
      usedLimit,
      flexible: creditData.isLimitFlexible === true,
      customizedLimit: toCents(creditData.customizedCreditLimit ?? creditData.customCreditLimit),
      lines,
    },
  };
}

/** @param {FinancialProfileEntry|null|undefined} entry @param {Date} now
 * @returns {'current'|'stale'|'unavailable'} */
function sourceState(entry, now) {
  if (!entry?.profile) return 'unavailable';
  const updated = Date.parse(entry.profile.sourceUpdatedAt);
  if (entry.lastAttemptState !== 'success' || !Number.isFinite(updated)
      || now.getTime() - updated > PROFILE_FRESH_MS) return 'stale';
  return 'current';
}

/** @param {unknown} value */
function configuredLimit(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return nonNegativeCents(Math.round(value));
}

/** @param {unknown} value */
function ledgerOverdraftUsed(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded)) return null;
  return nonNegativeCents(Math.max(0, -rounded));
}

/** Normaliza a leitura diária (ou o resumo já agregado) dos últimos 30 dias.
 * @param {any} usage @param {number|null} contracted @param {boolean} isCard
 * @returns {{daysNegative: number|null, maxPct: number|null}|null} */
function usageLast30d(usage, contracted, isCard) {
  if (!usage) return null;
  if (Array.isArray(usage)) {
    let daysNegative = 0;
    let maxPct = 0;
    let observed = 0;
    for (const day of usage) {
      const balance = typeof day === 'number' ? day : (day?.balance ?? day?.saldo);
      if (typeof balance !== 'number' || !Number.isFinite(balance)) continue;
      observed++;
      const used = Math.max(0, -balance);
      if (used > 0 && !isCard) daysNegative++;
      if (contracted && contracted > 0 && used / contracted > maxPct) maxPct = used / contracted;
    }
    if (!observed) return null;
    if (!contracted || contracted <= 0) return { daysNegative: isCard ? null : daysNegative, maxPct: null };
    return { daysNegative: isCard ? null : daysNegative, maxPct };
  }
  if (typeof usage !== 'object') return null;
  const daysNegative = typeof usage.daysNegative === 'number' && Number.isFinite(usage.daysNegative)
    ? Math.max(0, Math.trunc(usage.daysNegative)) : null;
  const raw = typeof usage.maxPct === 'number' && Number.isFinite(usage.maxPct) ? usage.maxPct : null;
  const maxPct = raw !== null ? raw : (typeof usage.peakPct === 'number' && Number.isFinite(usage.peakPct) ? usage.peakPct : null);
  return { daysNegative, maxPct };
}

/** @param {number|null} used @param {number|null} contracted @param {number|null} unarranged
 * @param {{daysNegative?: number|null, maxPct?: number|null}|null} [usage]
 * @returns {{pct: number|null, tier: string}} */
function resolvedOverdraftTier(used, contracted, unarranged, usage = null) {
  return overdraftTierFromHistory({
    contracted,
    used,
    unarranged,
    daysNegative: usage?.daysNegative ?? (used === null ? null : Number(used > 0)),
    maxPct: usage?.maxPct ?? (contracted && contracted > 0 && used !== null ? used / contracted : null),
  });
}

/** @param {number|null} used @param {number|null} total @param {number|null} available @param {boolean} flexible
 * @param {{maxPct?: number|null}|null} [usage]
 * @returns {{pct: number|null, tier: string|null, symbolic: boolean}} */
function resolvedCardTier(used, total, available, flexible, usage = null) {
  const result = cardTier({ used, total, available, flexible, peakPct: usage?.maxPct ?? null });
  return { pct: result.pct, tier: result.tier, symbolic: result.symbolic };
}

/** @param {StoredFinancialProfile|null|undefined} profile @param {any} configuredAccount
 * @returns {'bank'|'credit-card'} */
function resolveKind(profile, configuredAccount) {
  if (profile?.kind === 'credit-card' || configuredAccount?.papel === 'cartao') return 'credit-card';
  return 'bank';
}

/** @param {'current'|'stale'|'unavailable'} state
 * @returns {'pluggy-current'|'pluggy-stale'|'unknown'} */
function profileOrigin(state) {
  return state === 'current' ? 'pluggy-current' : state === 'stale' ? 'pluggy-stale' : 'unknown';
}

/**
 * Resolves a stored fact using a configuration policy.  The ledger balance is
 * only an estimate for a missing *bank* usage value, and only once some limit
 * SOURCE exists — an account with neither bank fact nor configured
 * `chequeEspecial` resolves to `overdraft: null`.  Cards never infer a limit or
 * usage from balance, keeping them out of cash/liquidity/drift calculations.
 *
 * @param {{entry: FinancialProfileEntry|null, configuredAccount: any, ledgerBalance: number|null, now: Date,
 *   overdraftUsage?: any, cardUsage?: any}} input
 * @returns {ResolvedFinancialProfile}
 */
function resolveFinancialProfile({
  entry, configuredAccount, ledgerBalance, now, overdraftUsage = null, cardUsage = null,
}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError('now must be a timestamp');
  const configuredId = requiredString(configuredAccount?.id, 'actualAccountId');
  const matchingEntry = entry?.profile?.actualAccountId === configuredId ? entry : null;
  const profile = matchingEntry?.profile || null;
  const state = sourceState(matchingEntry, now);
  const kind = resolveKind(profile, configuredAccount);
  const base = {
    actualAccountId: configuredId,
    kind,
    currency: profile?.currency ?? null,
    sourceState: state,
    sourceUpdatedAt: profile?.sourceUpdatedAt ?? null,
    collectedAt: profile?.collectedAt ?? null,
  };

  if (kind === 'credit-card') {
    const card = profile?.creditCard || null;
    const pluggyTotal = nonNegativeCents(card?.totalLimit);
    const manualLimit = configuredLimit(configuredAccount?.limiteCartao);
    // O limite da Pluggy, quando existe, prevalece sobre o manual. O manual
    // vale para cartão sem limite da Pluggy (inclusive em USD, na moeda da conta).
    const totalLimit = pluggyTotal ?? manualLimit;
    const pluggyAvailable = nonNegativeCents(card?.availableLimit);
    const pluggyUsed = nonNegativeCents(card?.usedLimit);
    const ledgerUsed = ledgerOverdraftUsed(ledgerBalance);
    const usedLimit = pluggyUsed ?? (pluggyTotal === null && manualLimit !== null ? ledgerUsed : null);
    const availableLimit = pluggyAvailable
      ?? (totalLimit !== null && usedLimit !== null ? Math.max(0, totalLimit - usedLimit) : null);
    const flexible = card?.flexible === true;
    const usage = usageLast30d(cardUsage, totalLimit, true);
    const derived = resolvedCardTier(usedLimit, totalLimit, availableLimit, flexible, usage);
    const origin = card ? profileOrigin(state)
      : manualLimit !== null ? 'manual-override' : 'unknown';
    return {
      ...base,
      overdraft: null,
      creditCard: {
        totalLimit,
        availableLimit,
        usedLimit,
        flexible,
        customizedLimit: nonNegativeCents(card?.customizedLimit),
        lines: card?.lines?.map(line => ({ ...line })) || [],
        pct: derived.pct,
        tier: /** @type {ResolvedCreditCard['tier']} */ (derived.tier),
        symbolic: derived.symbolic,
        usageEstimated: pluggyUsed === null && usedLimit !== null,
        limitSource: pluggyTotal !== null ? 'pluggy' : manualLimit !== null ? 'manual' : null,
        usageLast30d: usage,
        origin,
      },
    };
  }

  const overdraft = profile?.overdraft || null;
  const manual = configuredAccount?.chequeEspecialModo === 'manual'
    ? configuredLimit(configuredAccount?.chequeEspecial) : null;
  const automatic = nonNegativeCents(overdraft?.contracted);
  const bankUsed = nonNegativeCents(overdraft?.used);
  const unarranged = nonNegativeCents(overdraft?.unarranged);
  const legacy = configuredLimit(configuredAccount?.chequeEspecial);
  let contracted = null;
  /** @type {ResolvedOverdraft['origin']} */
  let origin = 'unknown';
  if (manual !== null) {
    contracted = manual;
    origin = 'manual-override';
  } else if (automatic !== null) {
    contracted = automatic;
    origin = profileOrigin(state);
  } else if (legacy !== null) {
    contracted = legacy;
    origin = 'legacy-fallback';
  }
  // Sem NENHUMA fonte de limite — nem fato do banco (contratado, usado ou
  // excesso), nem `chequeEspecial` na configuração — a conta não tem cheque
  // especial, e dizer `overdraft: {}` seria inventar o produto. Saldo negativo
  // aqui é financiamento ou empréstimo, não uso de limite: o `used` estimado do
  // razão é DERIVADO e nunca prova que existe limite. Era o que fazia
  // um empréstimo exibir "Limite utilizado R$ 10.000,00" e um selo verde de
  // tier desconhecido.
  const hasLimitSource = automatic !== null || bankUsed !== null || unarranged !== null
    || legacy !== null;
  if (!hasLimitSource) return { ...base, overdraft: null, creditCard: null };

  let used = bankUsed;
  let usageEstimated = false;
  if (used === null) {
    used = ledgerOverdraftUsed(ledgerBalance);
    usageEstimated = used !== null;
  }
  const usage = usageLast30d(overdraftUsage, contracted, false);
  const derived = resolvedOverdraftTier(used, contracted, unarranged, usage);
  return {
    ...base,
    overdraft: {
      contracted,
      // O limite vindo do banco permanece separado do limite resolvido: um
      // override manual muda a política, mas não apaga o fato comparativo que
      // a configuração precisa exibir.
      bankContracted: automatic,
      used,
      available: availableOverdraft(contracted, used),
      unarranged,
      pct: derived.pct,
      tier: /** @type {ResolvedOverdraft['tier']} */ (derived.tier),
      usageEstimated,
      usageLast30d: usage,
      origin,
    },
    creditCard: null,
  };
}

/** @param {any} document */
function entryMap(document) {
  // `accounts` é o shape versionado do store. Os aliases só cobrem documentos
  // efêmeros criados antes do schema e nunca vencem a fonte canônica.
  const entries = document?.accounts ?? document?.financialProfiles ?? document?.profiles ?? {};
  if (entries instanceof Map) return entries;
  if (entries && typeof entries === 'object') return new Map(Object.entries(entries));
  return new Map();
}

/** @param {Map<string, number>|Record<string, number>|undefined|null} balances @param {string} id */
function ledgerBalanceFor(balances, id) {
  if (balances instanceof Map) return balances.get(id) ?? null;
  if (balances && typeof balances === 'object') return balances[id] ?? null;
  return null;
}

/**
 * @param {{document: any, configuredAccounts: any[], ledgerBalances: Map<string,number>|Record<string,number>, now: Date,
 *   overdraftUsageById?: any, cardUsageById?: any}} input
 * @returns {Map<string, ResolvedFinancialProfile>}
 */
function resolveFinancialProfiles({
  document, configuredAccounts, ledgerBalances, now, overdraftUsageById = null, cardUsageById = null,
}) {
  const entries = entryMap(document);
  const resolved = new Map();
  const usageFor = (source, id) => (source instanceof Map ? source.get(id) : source?.[id]) ?? null;
  for (const account of Array.isArray(configuredAccounts) ? configuredAccounts : []) {
    if (!account || typeof account.id !== 'string' || !account.id) continue;
    const id = account.id;
    resolved.set(id, resolveFinancialProfile({
      entry: entries.get(id) || null,
      configuredAccount: account,
      ledgerBalance: ledgerBalanceFor(ledgerBalances, id),
      now,
      overdraftUsage: usageFor(overdraftUsageById, id),
      cardUsage: usageFor(cardUsageById, id),
    }));
  }
  return resolved;
}

/** @param {ResolvedFinancialProfile} profile */
function publicFinancialProfile(profile) {
  const overdraft = profile.overdraft ? {
    contracted: profile.overdraft.contracted,
    bankContracted: profile.overdraft.bankContracted,
    used: profile.overdraft.used,
    available: profile.overdraft.available,
    unarranged: profile.overdraft.unarranged,
    pct: profile.overdraft.pct,
    tier: profile.overdraft.tier,
    usageEstimated: profile.overdraft.usageEstimated,
    usageLast30d: profile.overdraft.usageLast30d ?? null,
    origin: profile.overdraft.origin,
  } : null;
  const creditCard = profile.creditCard ? {
    totalLimit: profile.creditCard.totalLimit,
    availableLimit: profile.creditCard.availableLimit,
    usedLimit: profile.creditCard.usedLimit,
    flexible: profile.creditCard.flexible,
    customizedLimit: profile.creditCard.customizedLimit,
    lines: profile.creditCard.lines.map(line => ({
      consolidationType: line.consolidationType,
      creditLineLimitType: line.creditLineLimitType,
      limitAmount: line.limitAmount,
      usedAmount: line.usedAmount,
      currencyCode: line.currencyCode,
    })),
    pct: profile.creditCard.pct,
    tier: profile.creditCard.tier,
    symbolic: profile.creditCard.symbolic === true,
    usageEstimated: profile.creditCard.usageEstimated === true,
    limitSource: profile.creditCard.limitSource ?? null,
    usageLast30d: profile.creditCard.usageLast30d ?? null,
    origin: profile.creditCard.origin,
  } : null;
  return {
    actualAccountId: profile.actualAccountId,
    kind: profile.kind,
    currency: profile.currency,
    sourceState: profile.sourceState,
    sourceUpdatedAt: profile.sourceUpdatedAt,
    collectedAt: profile.collectedAt ?? null,
    overdraft,
    creditCard,
  };
}

module.exports = {
  normalizeFinancialProfile,
  resolveFinancialProfile,
  resolveFinancialProfiles,
  publicFinancialProfile,
};
