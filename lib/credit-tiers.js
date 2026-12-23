// @ts-check
'use strict';
/*
 * credit-tiers.js — FONTE ÚNICA das faixas de crédito de curto prazo.
 *
 * Não duplique cortes em outro módulo: `actual/financial-profile.js`,
 * `lib/utils.js`, `email/theme.js`, `actual/reports.js`,
 * `web/dashboard-model.js` e `web/contas-model.js` importam daqui.
 *
 * Faixas documentadas:
 * - Cartão (uso do limite): ok < 30%; atenção 30–70%; crítico ≥ 70% ou
 *   disponível = 0. Limite total ≤ R$ 200 é simbólico: nunca crítico e selo
 *   neutro "limite simbólico". A faixa considera o pico dos últimos 30 dias
 *   quando ele existe, além do uso de hoje.
 * - Cheque especial (últimos 30 dias): atenção quando houve qualquer uso por
 *   mais de 3 dias (4+ dias no negativo); crítico com ≥ 70% de uso em algum
 *   dia ou mais de 10 dias no negativo (11+); estouro ≥ 100% ou valor não
 *   autorizado (`unarranged`), mantendo a regra anterior. Sem limite
 *   contratado positivo ou sem nenhuma observação de uso (hoje, pico ou dias no
 *   negativo), a faixa é `unknown`; o pico histórico classifica o cartão mesmo
 *   sem o uso de hoje.
 * - Fatura ÷ receita-base: ok ≤ 25%; atenção 25–35%; crítico > 35%.
 *
 * UMD-lite (como `lib/format-shared.js`): `require()` no Node e global
 * `CreditTiers` no browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else /** @type {any} */ (root).CreditTiers = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory() {
  'use strict';

  const CARD_ATTENTION = 0.30;
  const CARD_CRITICAL = 0.70;
  const CARD_SYMBOLIC_LIMIT_CENTS = 20000;
  const OVERDRAFT_ATTENTION_DAYS = 3;
  const OVERDRAFT_CRITICAL_DAYS = 10;
  const OVERDRAFT_CRITICAL_PCT = 0.70;
  const OVERDRAFT_OVER_PCT = 1;
  const BILL_INCOME_OK_MAX = 0.25;
  const BILL_INCOME_CRITICAL = 0.35;

  const TIER_ORDER = Object.freeze({ unknown: -1, simbolico: 0, ok: 1, atencao: 2, critico: 3, estouro: 4 });
  const OVERDRAFT_TIER_ORDER = Object.freeze(['ok', 'atencao', 'critico', 'estouro']);

  /** @param {unknown} value @returns {number} */
  function _num(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  /** @param {unknown} tier @returns {boolean} */
  function tierNeedsAttention(tier) {
    return tier === 'atencao' || tier === 'critico' || tier === 'estouro';
  }

  /** @param {string[]} tiers @returns {string} */
  function worstTier(tiers) {
    let worst = 'ok';
    for (const tier of tiers || []) {
      if (tier === null || tier === undefined) continue;
      if (tier === 'simbolico') continue;
      if ((TIER_ORDER[tier] ?? 0) > (TIER_ORDER[worst] ?? 0)) worst = tier;
    }
    return worst;
  }

  /**
   * Faixa do cartão pelo uso do limite. `peakPct` é o pico do período
   * observado (fração, ex.: 0.75); quando informado, a pior faixa entre hoje
   * e o pico vale.
   * @param {{used?: number|null, total?: number|null, available?: number|null,
   *   flexible?: boolean, peakPct?: number|null}} [input]
   * @returns {{pct: number|null, peakPct: number|null, tier: string|null, symbolic: boolean}}
   */
  function cardTier(input = {}) {
    const used = _num(input.used);
    const total = _num(input.total);
    const available = _num(input.available);
    const peak = _num(input.peakPct);
    const flexible = input.flexible === true;
    if (flexible) return { pct: null, peakPct: null, tier: null, symbolic: false };
    const pct = total !== null && total > 0 && used !== null && used >= 0 ? used / total : null;
    const peakPct = pct === null && peak === null ? null : Math.max(pct ?? 0, peak ?? 0);
    const symbolic = total !== null && total > 0 && total <= CARD_SYMBOLIC_LIMIT_CENTS;
    if (symbolic) return { pct, peakPct, tier: 'simbolico', symbolic: true };
    if (available === 0) return { pct, peakPct, tier: 'critico', symbolic: false };
    if (total === null || total <= 0 || (used === null && peak === null)) {
      return { pct: null, peakPct, tier: 'unknown', symbolic: false };
    }
    const effective = Math.max(pct ?? 0, peak ?? 0);
    if (effective >= CARD_CRITICAL) return { pct, peakPct, tier: 'critico', symbolic: false };
    if (effective >= CARD_ATTENTION) return { pct, peakPct, tier: 'atencao', symbolic: false };
    return { pct, peakPct, tier: 'ok', symbolic: false };
  }

  /**
   * Faixa do cheque especial pelos últimos 30 dias.
   * `used` e `maxPct` são opcionais; `daysNegative` conta dias com saldo < 0.
   * @param {{contracted?: number|null, used?: number|null, unarranged?: number|null,
   *   maxPct?: number|null, daysNegative?: number|null}} [input]
   * @returns {{pct: number|null, tier: string}}
   */
  function overdraftTierFromHistory(input = {}) {
    const contracted = _num(input.contracted);
    const used = _num(input.used);
    const unarranged = _num(input.unarranged);
    const maxPct = _num(input.maxPct);
    const daysNegative = Number.isFinite(input.daysNegative) && /** @type {number} */ (input.daysNegative) > 0
      ? Math.trunc(/** @type {number} */ (input.daysNegative)) : 0;
    const pct = contracted !== null && contracted > 0 && used !== null && used >= 0 ? used / contracted : null;
    if (unarranged !== null && unarranged > 0) return { pct, tier: 'estouro' };
    if (contracted === null || contracted <= 0) return { pct: null, tier: 'unknown' };
    const observed = used !== null || maxPct !== null || Number.isFinite(input.daysNegative);
    if (!observed) return { pct: null, tier: 'unknown' };
    const effectiveMax = Math.max(maxPct ?? 0, pct ?? 0);
    if (effectiveMax >= OVERDRAFT_OVER_PCT) return { pct, tier: 'estouro' };
    if (effectiveMax >= OVERDRAFT_CRITICAL_PCT || daysNegative > OVERDRAFT_CRITICAL_DAYS) {
      return { pct, tier: 'critico' };
    }
    if (daysNegative > OVERDRAFT_ATTENTION_DAYS) return { pct, tier: 'atencao' };
    return { pct, tier: 'ok' };
  }

  /**
   * Assinatura legada de saldo atual (saldo negativo em centavos e limite
   * positivo em centavos), preservada para os consumidores de foto do
   * momento. As faixas históricas de 30 dias usam `overdraftTierFromHistory`.
   * @param {number} balance @param {number|null|undefined} limit
   * @returns {{pct: number|null, tier: string}}
   */
  function overdraftTier(balance, limit) {
    if (!limit || limit <= 0) return { tier: 'unknown', pct: null };
    const pct = Math.abs(balance) / limit;
    if (pct >= 1.00) return { tier: 'estouro', pct };
    if (pct >= 0.70) return { tier: 'critico', pct };
    if (pct >= 0.30) return { tier: 'atencao', pct };
    return { tier: 'ok', pct };
  }

  /**
   * Fatura ÷ receita-base: ok ≤ 25%; atenção 25–35%; crítico > 35%.
   * @param {number|null|undefined} bill @param {number|null|undefined} income
   * @returns {{pct: number|null, tier: string}}
   */
  function billIncomeTier(bill, income) {
    const b = _num(bill);
    const i = _num(income);
    if (b === null || i === null || i <= 0) return { pct: null, tier: 'unknown' };
    const pct = b / i;
    if (pct > BILL_INCOME_CRITICAL) return { pct, tier: 'critico' };
    if (pct > BILL_INCOME_OK_MAX) return { pct, tier: 'atencao' };
    return { pct, tier: 'ok' };
  }

  return {
    CARD_ATTENTION, CARD_CRITICAL, CARD_SYMBOLIC_LIMIT_CENTS, SYMBOLIC_LIMIT_CENTS: CARD_SYMBOLIC_LIMIT_CENTS,
    OVERDRAFT_ATTENTION_DAYS, OVERDRAFT_CRITICAL_DAYS, OVERDRAFT_CRITICAL_PCT,
    BILL_INCOME_OK_MAX, BILL_INCOME_CRITICAL,
    TIER_ORDER, OVERDRAFT_TIER_ORDER, tierNeedsAttention, worstTier,
    cardTier, overdraftTierFromHistory, overdraftTier, billIncomeTier,
  };
}));
