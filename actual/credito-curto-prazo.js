'use strict';
// @ts-check
/*
 * Crédito de curto prazo — cálculo mensal puro e leitura do razão.
 *
 * O núcleo (`computeCreditShortTermMonth`) não lê banco, relógio nem config:
 * recebe saldos diários, fechamentos de fatura, encargos e receita-base. A
 * leitura ao vivo (`fetchCreditShortTermMonth`) só monta essa entrada a partir
 * do SQLite, do perfil financeiro e das lojas de faturas e parcelas.
 *
 * Faixas: fonte única em `lib/credit-tiers.js`. Ausência é null com motivo,
 * nunca zero; percentual carrega numerador, denominador, natureza e fórmula.
 */

const dates = require('../lib/dates.js');
const { withDb } = require('./db.js');
const { cardTier, billIncomeTier, overdraftTierFromHistory, tierNeedsAttention } = require('../lib/credit-tiers.js');

const MOTIVO_DADO = 'dado ausente para o cálculo';
const MOTIVO_DENOMINADOR = 'denominador zero ou ausente: sem percentual; o numerador continua publicado';
const MOTIVO_CICLO = 'ciclo do cartão desconhecido';
const MOTIVO_PARCELAS = 'sem dados de parcelas futuras de cartão';
const MOTIVO_DATA_COMPRA = 'data da compra sem confirmação';
const MOTIVO_RECEITA = 'receita-base do mês indisponível';
const MOTIVO_SEM_LIMITE = 'limite não informado';
const MOTIVO_SO_FLEXIVEL = 'somente cartão flexível com limite: fora do percentual e da faixa agregados';
const MOTIVO_AGREGADO_SEM_LIMITE = 'cartão com fechamento sem limite informado: percentual agregado indisponível; o numerador inclui todos os cartões';
const MOTIVO_FATURA_SEM_TOTAL = 'fatura fechada sem valor total informado';
const MOTIVO_SEM_FECHAMENTO = 'sem fechamento de fatura no mês';
const FOLGA_FECHAMENTO_DIAS = 3;

/** @param {number} value @returns {number} */
function round6(value) { return Math.round(value * 1e6) / 1e6; }

/** @param {unknown} value @returns {number|null} */
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** @param {unknown} value @returns {number|null} */
function nonNegative(value) {
  const n = finite(value);
  return n !== null && n >= 0 ? n : null;
}

/** Célula de razão decimal (numerador/denominador em centavos, valor em fração; saída em reais). */
function ratioCell(numerator, denominator, {
  natureza = 'measured', motivo = null, formula = '', escopo = '', motivoDenominador = MOTIVO_DENOMINADOR,
} = {}) {
  const num = finite(numerator);
  const den = finite(denominator);
  const base = {
    valor: null, unidade: 'razao',
    numerador: num === null ? null : num / 100,
    denominador: den === null ? null : den / 100,
    formula, escopo, natureza, motivo,
  };
  if (num === null || den === null) return { ...base, motivo: motivo || MOTIVO_DADO };
  if (den <= 0) return { ...base, motivo: motivo || motivoDenominador };
  return { ...base, valor: round6(num / den), motivo: null };
}

/** Célula monetária em reais. */
function moneyCell(cents, { natureza = 'measured', motivo = null, formula = '', escopo = '' } = {}) {
  const value = finite(cents);
  return {
    valor: value === null ? null : value / 100,
    unidade: 'reais',
    numerador: value === null ? null : value / 100,
    denominador: null,
    formula, escopo, natureza,
    motivo: value === null ? (motivo || MOTIVO_DADO) : null,
  };
}

/** Célula de contagem de dias. */
function daysCell(days, { motivo = null, formula = '', escopo = '' } = {}) {
  const value = finite(days);
  return {
    valor: value === null ? null : Math.trunc(value),
    unidade: 'dias',
    numerador: value === null ? null : Math.trunc(value),
    denominador: null,
    formula, escopo, natureza: 'measured',
    motivo: value === null ? (motivo || MOTIVO_DADO) : null,
  };
}

/** @param {any[]|null|undefined} dias @returns {Array<{data:string, saldo:number}>|null} */
function normalizeDays(dias) {
  if (!Array.isArray(dias)) return null;
  const valid = dias
    .filter(day => day && typeof day.data === 'string' && finite(day.saldo) !== null)
    .map(day => ({ data: day.data, saldo: /** @type {number} */ (day.saldo) }))
    .sort((a, b) => a.data.localeCompare(b.data));
  return valid.length ? valid : null;
}

/** @param {any} account */
function computeOverdraftAccount(account) {
  const dias = normalizeDays(account?.dias);
  const limit = nonNegative(account?.limiteContratado);
  const used = dias ? dias.map(day => Math.max(0, -day.saldo)) : null;
  const dayCount = dias?.length ?? null;
  const daysNegative = used ? used.filter(value => value > 0).length : null;
  const avgUsed = used && dayCount ? used.reduce((sum, value) => sum + value, 0) / dayCount : null;
  const peakUsed = used && dayCount ? Math.max(...used) : null;
  const missingLimit = limit === null || limit <= 0;
  const limitMotivo = missingLimit ? MOTIVO_SEM_LIMITE : null;

  const encargosInput = account?.encargos;
  let juros = null;
  let iof = null;
  let encargosMotivo = account?.encargosMotivo || null;
  if (encargosInput && typeof encargosInput === 'object') {
    juros = nonNegative(encargosInput.juros);
    iof = nonNegative(encargosInput.iof);
    if (juros === null || iof === null) encargosMotivo = encargosMotivo || 'encargos incompletos: juros ou IOF ausente';
  } else if (finite(encargosInput) !== null && /** @type {number} */ (finite(encargosInput)) >= 0) {
    juros = /** @type {number} */ (finite(encargosInput));
    iof = 0;
  } else {
    encargosMotivo = encargosMotivo || 'encargos do mês indisponíveis';
  }
  const chargesKnown = juros !== null && iof !== null;
  const charges = chargesKnown ? /** @type {number} */ (juros) + /** @type {number} */ (iof) : null;

  const usoMedio = ratioCell(avgUsed, limit, {
    motivo: dias ? limitMotivo : 'saldo diário indisponível', motivoDenominador: limitMotivo || MOTIVO_DENOMINADOR,
    formula: 'saldo devedor médio no mês ÷ limite contratado', escopo: 'dias com saldo no mês',
  });
  const picoUso = ratioCell(peakUsed, limit, {
    motivo: dias ? limitMotivo : 'saldo diário indisponível', motivoDenominador: limitMotivo || MOTIVO_DENOMINADOR,
    formula: 'maior saldo devedor diário ÷ limite contratado', escopo: 'pico diário no mês',
  });
  const daysNegativeCell = daysCell(daysNegative, {
    motivo: dias ? null : 'saldo diário indisponível',
    formula: 'dias com saldo negativo', escopo: 'dias do mês',
  });
  const jurosCell = moneyCell(juros, { motivo: encargosMotivo || MOTIVO_DADO, formula: 'juros debitados no mês (jurosConta)', escopo: 'lançamentos da conta no mês' });
  const iofCell = moneyCell(iof, { motivo: encargosMotivo || MOTIVO_DADO, formula: 'IOF debitado no mês', escopo: 'lançamentos da conta no mês' });
  const encargosCell = moneyCell(charges, { motivo: encargosMotivo || MOTIVO_DADO, formula: 'juros + IOF debitados no mês', escopo: 'lançamentos da conta no mês' });
  const saldoMedioCell = moneyCell(avgUsed, { motivo: dias ? null : 'saldo diário indisponível', formula: 'média do saldo devedor diário', escopo: 'dias do mês' });
  const noUsage = !avgUsed || avgUsed <= 0;
  const taxaImplicita = ratioCell(charges, avgUsed, {
    motivo: !chargesKnown ? (encargosMotivo || MOTIVO_DADO)
      : dias ? (noUsage ? 'sem uso no mês: taxa implícita não se aplica' : null) : 'saldo diário indisponível',
    formula: 'encargos do mês ÷ saldo devedor médio', escopo: 'mês; null sem uso',
  });

  const peakRatio = limit !== null && limit > 0 && peakUsed !== null ? peakUsed / limit : null;
  const faixa = dias ? overdraftTierFromHistory({ contracted: limit, used: peakUsed, maxPct: peakRatio, daysNegative }).tier : 'unknown';
  return {
    contaId: account?.contaId ?? null,
    nome: account?.nome ?? '',
    moeda: account?.moeda || 'BRL',
    faixa,
    limiteContratado: moneyCell(limit, { motivo: MOTIVO_SEM_LIMITE, formula: 'limite contratado', escopo: 'condições da conta' }),
    diasNegativo: daysNegativeCell,
    usoMedio,
    picoUso,
    juros: jurosCell,
    iof: iofCell,
    encargos: encargosCell,
    saldoDevedorMedio: saldoMedioCell,
    taxaImplicita,
    // Campos internos para o total (não são células públicas de percentual).
    _limit: limit,
    _dias: dias,
    _charges: charges,
    _chargesKnown: chargesKnown,
    _juros: juros,
    _iof: iof,
    _avgUsed: avgUsed,
    _encargosMotivo: encargosMotivo,
  };
}

/** @param {Array<ReturnType<typeof computeOverdraftAccount>>} accounts */
function overdraftTotal(accounts) {
  const base = accounts.filter(account => account.moeda === 'BRL');
  if (!base.length) {
    const empty = (formula, escopo) => ratioCell(null, null, { motivo: 'nenhuma conta com cheque especial', formula, escopo });
    return {
      diasNegativo: daysCell(null, { motivo: 'nenhuma conta com cheque especial' }),
      usoMedio: empty('saldo devedor médio ÷ limites contratados', 'contas em BRL'),
      picoUso: empty('maior saldo devedor diário ÷ limites contratados', 'contas em BRL'),
      juros: moneyCell(null, { motivo: 'nenhuma conta com cheque especial' }),
      iof: moneyCell(null, { motivo: 'nenhuma conta com cheque especial' }),
      encargos: moneyCell(null, { motivo: 'nenhuma conta com cheque especial' }),
      saldoDevedorMedio: moneyCell(null, { motivo: 'nenhuma conta com cheque especial' }),
      taxaImplicita: empty('encargos do mês ÷ saldo devedor médio', 'contas em BRL'),
    };
  }
  const withLimit = base.filter(account => account._limit !== null && account._limit > 0);
  const totalLimit = withLimit.reduce((sum, account) => sum + /** @type {number} */ (account._limit), 0);
  const dateMap = new Map();
  for (const account of base) {
    for (const day of account._dias || []) {
      const entry = dateMap.get(day.data) || { used: 0, any: false };
      entry.used += Math.max(0, -day.saldo);
      entry.any = true;
      dateMap.set(day.data, entry);
    }
  }
  const days = [...dateMap.values()].filter(entry => entry.any);
  const daysNegative = days.length ? days.filter(entry => entry.used > 0).length : null;
  const avgUsed = days.length ? days.reduce((sum, entry) => sum + entry.used, 0) / days.length : null;
  const peakUsed = days.length ? Math.max(...days.map(entry => entry.used)) : null;
  const chargesKnown = base.every(account => account._chargesKnown);
  const charges = chargesKnown ? base.reduce((sum, account) => sum + /** @type {number} */ (account._charges), 0) : null;
  const chargesMotivo = chargesKnown ? null : (base.find(account => !account._chargesKnown)?._encargosMotivo || 'encargos de alguma conta indisponíveis');
  const juros = chargesKnown ? base.reduce((sum, account) => sum + /** @type {number} */ (account._juros), 0) : null;
  const iof = chargesKnown ? base.reduce((sum, account) => sum + /** @type {number} */ (account._iof), 0) : null;
  const hasLimit = totalLimit > 0;
  const limitMotivo = hasLimit ? null : MOTIVO_SEM_LIMITE;
  const faixa = days.length ? overdraftTierFromHistory({ contracted: totalLimit > 0 ? totalLimit : null, used: peakUsed, maxPct: hasLimit && peakUsed !== null ? peakUsed / totalLimit : null, daysNegative }).tier : 'unknown';
  return {
    faixa,
    diasNegativo: daysCell(daysNegative, {
      motivo: days.length ? null : 'saldo diário indisponível',
      formula: 'dias com uso no total', escopo: 'contas em BRL',
    }),
    usoMedio: ratioCell(avgUsed, hasLimit ? totalLimit : null, {
      motivo: days.length ? limitMotivo : 'saldo diário indisponível', motivoDenominador: limitMotivo || MOTIVO_DENOMINADOR,
      formula: 'saldo devedor médio ÷ limites contratados', escopo: 'contas em BRL',
    }),
    picoUso: ratioCell(peakUsed, hasLimit ? totalLimit : null, {
      motivo: days.length ? limitMotivo : 'saldo diário indisponível', motivoDenominador: limitMotivo || MOTIVO_DENOMINADOR,
      formula: 'maior saldo devedor diário ÷ limites contratados', escopo: 'contas em BRL',
    }),
    juros: moneyCell(juros, { motivo: chargesMotivo || MOTIVO_DADO, formula: 'juros debitados no mês', escopo: 'contas em BRL' }),
    iof: moneyCell(iof, { motivo: chargesMotivo || MOTIVO_DADO, formula: 'IOF debitado no mês', escopo: 'contas em BRL' }),
    encargos: moneyCell(charges, { motivo: chargesMotivo || MOTIVO_DADO, formula: 'juros + IOF debitados no mês', escopo: 'contas em BRL' }),
    saldoDevedorMedio: moneyCell(avgUsed, { motivo: days.length ? null : 'saldo diário indisponível', formula: 'média do saldo devedor diário', escopo: 'contas em BRL' }),
    taxaImplicita: ratioCell(charges, avgUsed, {
      motivo: !chargesKnown ? (chargesMotivo || MOTIVO_DADO)
        : days.length ? (!avgUsed ? 'sem uso no mês: taxa implícita não se aplica' : null) : 'saldo diário indisponível',
      formula: 'encargos do mês ÷ saldo devedor médio', escopo: 'contas em BRL; null sem uso',
    }),
  };
}

/** Publica a dívida medida e a razão na mesma base de renda do restante do bloco. */
function futureInstallmentCells(parcelas, income, baseNatureza, incomeReason) {
  const valor = finite(parcelas?.valor);
  const motivo = parcelas?.motivo || MOTIVO_PARCELAS;
  return {
    valorParcelas: moneyCell(valor, {
      motivo, formula: 'soma das parcelas de cartão em faturas posteriores à fatura aberta',
      escopo: 'faturas posteriores à fatura aberta; BRL',
    }),
    razao: ratioCell(valor, income, {
      natureza: baseNatureza,
      motivo: valor === null ? motivo : income === null ? (incomeReason || MOTIVO_RECEITA) : null,
      formula: 'parcelas futuras de cartão ÷ receita-base do mês (income.effective)',
      escopo: 'faturas posteriores à fatura aberta; receita-base do mês; BRL',
    }),
  };
}

/** @param {any} card @param {number|null} income @param {'measured'|'estimated'} baseNatureza */
function computeCard(card, income, baseNatureza) {
  const moeda = card?.moeda || 'BRL';
  const limit = nonNegative(card?.limite);
  const hasLimit = limit !== null && limit > 0;
  const fechamentos = Array.isArray(card?.fechamentos)
    ? card.fechamentos.filter(item => item && finite(item.usado) !== null)
    : null;
  const peak = fechamentos && fechamentos.length
    ? fechamentos.reduce((a, b) => (/** @type {number} */ (b.usado) > /** @type {number} */ (a.usado) ? b : a))
    : null;
  const hasClosing = !!fechamentos && fechamentos.length > 0;
  const faturaMissing = hasClosing && fechamentos.some(item => finite(item.fatura) === null);
  const hasFatura = hasClosing && !faturaMissing;
  const fatura = hasFatura
    ? fechamentos.reduce((sum, item) => sum + /** @type {number} */ (item.fatura), 0)
    : null;
  const motivoFatura = hasClosing ? MOTIVO_FATURA_SEM_TOTAL : MOTIVO_SEM_FECHAMENTO;

  const motivoUso = !hasLimit ? MOTIVO_SEM_LIMITE
    : !peak ? MOTIVO_SEM_FECHAMENTO
      : null;
  const usoNoFechamento = ratioCell(peak ? peak.usado : null, hasLimit ? limit : null, {
    motivo: motivoUso, motivoDenominador: MOTIVO_SEM_LIMITE,
    formula: 'maior saldo devedor no fechamento ÷ limite do cartão', escopo: 'fechamentos do mês',
  });
  const faturaCell = moneyCell(fatura, {
    motivo: hasFatura ? null : motivoFatura,
    formula: 'fatura fechada no mês', escopo: 'faturas com fechamento no mês',
  });
  const moedaDiferente = moeda !== 'BRL';
  const faturaSobreReceita = moedaDiferente
    ? ratioCell(null, null, {
      natureza: baseNatureza, motivo: `cartão em ${moeda}: percentual na moeda nativa, sem converter para a receita-base em BRL`,
      formula: 'fatura fechada ÷ receita-base do mês', escopo: 'fatura do mês; moeda nativa',
    })
    : ratioCell(fatura, income, {
      natureza: baseNatureza,
      motivo: !hasFatura ? motivoFatura : income === null ? MOTIVO_RECEITA : null,
      formula: 'fatura fechada ÷ receita-base do mês (income.effective)', escopo: 'faturas com fechamento no mês',
    });
  const flexible = card?.flexible === true;
  const tier = hasLimit && peak
    ? cardTier({ used: peak.usado, total: limit, flexible, available: Math.max(0, /** @type {number} */ (limit) - peak.usado) }).tier
    : !hasLimit ? 'unknown' : null;
  const faixaFatura = moedaDiferente ? null : billIncomeTier(fatura, income).tier;

  return {
    contaId: card?.contaId ?? null,
    nome: card?.nome ?? '',
    moeda,
    limite: moneyCell(limit, { motivo: MOTIVO_SEM_LIMITE, formula: 'limite do cartão (Pluggy ou manual)', escopo: 'na moeda da conta' }),
    limiteFonte: card?.limiteFonte ?? null,
    usoNoFechamento,
    faturaFechada: faturaCell,
    faturaSobreReceita,
    faixaUso: tier,
    faixaFatura,
    _limit: limit,
    _peakUsed: peak ? peak.usado : null,
    _hasLimit: hasLimit,
    _fatura: fatura,
    _hasFatura: hasFatura,
    _faturaMissing: faturaMissing,
    _flexible: flexible,
    _dias: normalizeDays(card?.dias),
  };
}

/** @param {Array<ReturnType<typeof computeCard>>} cards @param {number|null} income @param {'measured'|'estimated'} baseNatureza */
function cardTotal(cards, income, baseNatureza) {
  const brl = cards.filter(card => card.moeda === 'BRL');
  const withLimit = brl.filter(card => card._hasLimit);
  const measured = brl.filter(card => card._peakUsed !== null);
  const unlimitedMeasured = measured.filter(card => !card._hasLimit);
  const limitedMeasured = withLimit.filter(card => card._peakUsed !== null && !card._flexible);
  const sumUsed = limitedMeasured.reduce((sum, card) => sum + /** @type {number} */ (card._peakUsed), 0);
  const sumLimit = limitedMeasured.reduce((sum, card) => sum + /** @type {number} */ (card._limit), 0);
  const foraDoUso = {
    semFechamento: withLimit.filter(card => card._peakUsed === null).length,
    flexiveis: withLimit.filter(card => card._peakUsed !== null && card._flexible).length,
  };
  const hasUsage = limitedMeasured.length > 0;
  const bills = brl.filter(card => card._hasFatura);
  const billsMissing = brl.some(card => card._faturaMissing);
  const fatura = bills.length && !billsMissing ? bills.reduce((sum, card) => sum + /** @type {number} */ (card._fatura), 0) : null;
  const motivoUso = !cards.length ? 'nenhum cartão configurado'
    : unlimitedMeasured.length ? MOTIVO_AGREGADO_SEM_LIMITE
      : !withLimit.length ? MOTIVO_SEM_LIMITE
        : !hasUsage ? (foraDoUso.flexiveis && !foraDoUso.semFechamento ? MOTIVO_SO_FLEXIVEL : MOTIVO_SEM_FECHAMENTO) : null;
  const unlimitedUsed = unlimitedMeasured.reduce((sum, card) => sum + /** @type {number} */ (card._peakUsed), 0);
  const usoCell = ratioCell(hasUsage || unlimitedMeasured.length ? sumUsed + unlimitedUsed : null, sumLimit > 0 ? sumLimit : null, {
    motivo: motivoUso, motivoDenominador: sumLimit > 0 ? MOTIVO_DENOMINADOR : MOTIVO_SEM_LIMITE,
    formula: 'maior uso somado no fechamento ÷ limites somados', escopo: 'cartões em BRL com limite, sem flexível e com fechamento no mês',
  });
  const usoNoFechamento = unlimitedMeasured.length ? { ...usoCell, valor: null, motivo: MOTIVO_AGREGADO_SEM_LIMITE } : usoCell;
  const faturaCell = moneyCell(fatura, {
    motivo: billsMissing ? MOTIVO_FATURA_SEM_TOTAL : bills.length ? null : (cards.length ? MOTIVO_SEM_FECHAMENTO : 'nenhum cartão configurado'),
    formula: 'faturas fechadas no mês', escopo: 'cartões em BRL',
  });
  const faturaSobreReceita = ratioCell(fatura, income, {
    natureza: baseNatureza,
    motivo: billsMissing ? MOTIVO_FATURA_SEM_TOTAL
      : !bills.length ? (cards.length ? MOTIVO_SEM_FECHAMENTO : 'nenhum cartão configurado') : income === null ? MOTIVO_RECEITA : null,
    formula: 'fatura fechada ÷ receita-base do mês (income.effective)', escopo: 'cartões em BRL',
  });
  const faixaLimitada = sumLimit > 0
    ? cardTier({ used: sumUsed, total: sumLimit, available: Math.max(0, sumLimit - sumUsed) }).tier
    : null;
  const faixaUso = unlimitedMeasured.length
    ? (tierNeedsAttention(faixaLimitada) ? faixaLimitada : 'unknown')
    : faixaLimitada;
  return {
    usoNoFechamento,
    foraDoUso,
    faturaFechada: faturaCell,
    faturaSobreReceita,
    faixaUso,
    faixaFatura: billIncomeTier(fatura, income).tier,
  };
}

/** Uso combinado: (cartões usados + cheque especial usado) ÷ limites somados, no pico do mês. */
function combinedUsage(overdrafts, cards) {
  const od = overdrafts.filter(account => account.moeda === 'BRL');
  const cardList = cards.filter(card => card.moeda === 'BRL' && !card._flexible);
  const sources = [...od, ...cardList].map(item => ({
    hasLimit: item._limit !== null && item._limit > 0,
    limit: item._limit, dias: item._dias || [],
  }));
  const totalLimit = sources.reduce((sum, item) => sum + (item.hasLimit ? item.limit : 0), 0);
  const formula = '(cartões usados + cheque especial usado) ÷ limites somados';
  const escopo = 'pico diário do mês; BRL';
  /** @type {Map<string, {all:number, limited:number}>} */
  const byDate = new Map();
  let unlimitedUsed = false;
  for (const item of sources) {
    for (const day of item.dias) {
      const entry = byDate.get(day.data) || { all: 0, limited: 0 };
      const used = Math.max(0, -day.saldo);
      entry.all += used;
      if (item.hasLimit) entry.limited += used;
      else if (used > 0) unlimitedUsed = true;
      byDate.set(day.data, entry);
    }
  }
  const entries = [...byDate.values()];
  if (!entries.length) {
    return { pico: ratioCell(null, totalLimit > 0 ? totalLimit : null, {
      motivo: totalLimit > 0 ? 'sem saldo diário para o uso combinado' : 'nenhum limite informado em BRL para uso combinado',
      formula, escopo,
    }), faixa: 'unknown' };
  }
  const peakAll = Math.max(...entries.map(entry => entry.all));
  const peakLimited = Math.max(...entries.map(entry => entry.limited));
  const cell = ratioCell(peakAll, totalLimit > 0 ? totalLimit : null, {
    motivo: totalLimit > 0 ? null : 'nenhum limite informado em BRL para uso combinado', formula,
    escopo: 'pico diário do mês; somente contas e cartões em BRL',
  });
  const faixaLimitada = totalLimit > 0
    ? cardTier({ used: peakLimited, total: totalLimit, available: Math.max(0, totalLimit - peakLimited) }).tier : 'unknown';
  if (!unlimitedUsed) return { pico: cell, faixa: faixaLimitada };
  return {
    pico: { ...cell, valor: null, motivo: 'conta ou cartão com uso e sem limite informado: percentual indisponível; o numerador inclui todos' },
    faixa: tierNeedsAttention(faixaLimitada) ? faixaLimitada : 'unknown',
  };
}

/**
 * Débito de fatura em centavos no razão. Em um dia sem ordem conhecida,
 * os saldos exatos podem faltar mesmo quando o uso é confirmado.
 * @typedef {{id: string, contaId: string, cartaoId: string|null, data: string,
 *   valor: number, saldoAntes: number|null, saldoDepois: number|null, ocorreu?: boolean}} BillPayment
 */

/** @param {Array<BillPayment|{motivo: string}>|null|undefined} payments */
function computeBillOverdraft(payments) {
  const confirmed = [];
  let motivo = Array.isArray(payments) ? null : 'sem dados de pagamento de fatura no mês';
  for (const payment of Array.isArray(payments) ? payments : []) {
    if ('motivo' in payment) {
      motivo ||= payment.motivo;
      continue;
    }
    const { saldoAntes, saldoDepois } = payment;
    if (payment.ocorreu === true || (saldoDepois !== null && saldoDepois < 0)) {
      confirmed.push({ id: payment.id, contaId: payment.contaId, cartaoId: payment.cartaoId,
        data: payment.data, valor: payment.valor / 100,
        saldoAntes: saldoAntes === null ? null : saldoAntes / 100,
        saldoDepois: saldoDepois === null ? null : saldoDepois / 100 });
    } else if (saldoDepois === null) {
      motivo ||= 'saldo da conta indisponível no pagamento da fatura';
    }
  }
  return { ocorreu: confirmed.length ? true : motivo ? null : false,
    natureza: 'measured', motivo, ocorrencias: confirmed };
}

/**
 * Núcleo puro do Crédito de curto prazo para um mês.
 * @param {any} input
 */
function computeCreditShortTermMonth(input) {
  const base = input?.receitaBase || {};
  const income = finite(base.valor);
  const baseNatureza = base.natureza === 'estimated' ? 'estimated' : 'measured';
  const overdraftAccounts = (input?.chequeEspecial || []).map(account => computeOverdraftAccount(account));
  const cards = (input?.cartoes || []).map(card => computeCard(card, income, baseNatureza));

  const parcelas = input?.parcelasFuturas;
  const parcelasPorCartao = parcelas ? [...parcelas.values()] : [];
  const indeterminada = parcelasPorCartao.find(item => item.valor === null);
  const totalParcelas = indeterminada || (parcelasPorCartao.length
    ? { valor: parcelasPorCartao.reduce((sum, item) => sum + item.valor, 0) } : null);

  const parcelamento = input?.sinais?.parcelamentoFatura;
  const parcelamentoFatura = parcelamento && typeof parcelamento === 'object'
    ? { ocorreu: parcelamento.ocorreu === true ? true : parcelamento.ocorreu === false ? false : null,
      natureza: 'measured', motivo: parcelamento.motivo || null, ocorrencias: Array.isArray(parcelamento.ocorrencias) ? parcelamento.ocorrencias : [] }
    : { ocorreu: null, natureza: 'measured', motivo: 'sem dados de parcelamento de fatura no mês', ocorrencias: [] };
  return {
    mes: input?.mes ?? null,
    parcial: input?.parcial === true,
    sinais: { parcelamentoFatura },
    pagamentoFaturaChequeEspecial: computeBillOverdraft(input?.pagamentosFatura),
    receitaBase: moneyCell(income, {
      natureza: baseNatureza, motivo: base.motivo || MOTIVO_RECEITA,
      formula: 'income.effective do mês', escopo: 'mesma receita-base de indicadores_financeiros',
    }),
    chequeEspecial: {
      contas: overdraftAccounts.map(({ _limit, _dias, _charges, _chargesKnown, _juros, _iof, _avgUsed, _encargosMotivo, ...rest }) => rest),
      total: overdraftTotal(overdraftAccounts),
    },
    cartao: {
      cartoes: cards.map(({ _limit, _peakUsed, _hasLimit, _fatura, _hasFatura, _dias, ...rest }) => ({
        ...rest,
        ...(parcelas?.has(rest.contaId) && {
          parcelasFuturas: futureInstallmentCells(parcelas.get(rest.contaId), income, baseNatureza, base.motivo),
        }),
      })),
      total: cardTotal(cards, income, baseNatureza),
    },
    parcelasFuturas: futureInstallmentCells(totalParcelas, income, baseNatureza, base.motivo),
    usoCombinado: {
      ...combinedUsage(overdraftAccounts, cards),
      foraDoUso: { flexiveis: cards.filter(card => card.moeda === 'BRL' && card._flexible).length },
    },
  };
}

// ─── LEITURA AO VIVO ─────────────────────────────────────────────────────────

/** A conta tem algum lançamento no razão até a data? Sem nenhum, o saldo zero não é leitura. */
function hasLedgerRows(db, accountId, toInt) {
  return db.prepare(`SELECT 1 FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date <= ? LIMIT 1`)
    .get(accountId, toInt) !== undefined;
}

/** Saldo diário de uma conta no intervalo inclusivo. @param {any} db @param {string} accountId @param {string} fromIso @param {string} toIso */
function dailyBalances(db, accountId, fromIso, toIso) {
  const fromInt = dates.abDateInt(dates.parseIso(fromIso));
  const toInt = dates.abDateInt(dates.parseIso(toIso));
  const opening = /** @type {{balance: number}} */ (db.prepare(`SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date < ?`).get(accountId, fromInt)).balance;
  const observed = hasLedgerRows(db, accountId, toInt);
  const deltas = new Map(db.prepare(`SELECT date, SUM(amount) AS delta FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date >= ? AND date <= ? GROUP BY date`)
    .all(accountId, fromInt, toInt).map(row => [row.date, row.delta]));
  const out = [];
  let balance = opening;
  for (let cursor = fromIso; cursor <= toIso; cursor = dates.addDays(cursor, 1)) {
    const int = dates.abDateInt(dates.parseIso(cursor));
    balance += deltas.get(int) || 0;
    out.push({ data: cursor, saldo: balance });
  }
  return { opening, days: out, deltas, observed };
}

/** Uso dos últimos 30 dias (hoje incluso) por conta: lista de saldos diários. */
function fetchLast30dUsage(accountIds, { now = new Date(), db = null } = {}) {
  const ids = Array.isArray(accountIds)
    ? [...new Set(accountIds.filter(id => typeof id === 'string' && id))] : [];
  if (!ids.length) return new Map();
  const today = dates.isoDate(now);
  const from = dates.addDays(today, -29);
  const run = database => {
    const out = new Map();
    for (const id of ids) {
      try {
        const daily = dailyBalances(database, id, from, today);
        out.set(id, daily.observed ? daily.days : null);
      }
      catch { out.set(id, null); }
    }
    return out;
  };
  try { return db ? run(db) : withDb(run); }
  catch { return new Map(); }
}

/** @param {string} month */
function monthEndIso(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return dates.isoDate(new Date(year, monthNumber, 0));
}

/** @param {any} db @param {string} month @param {string} todayIso @param {any} actualModule */
function readCardData(db, month, todayIso, actualModule, accounts, profiles, contasConfig, billsDoc) {
  const startIso = `${month}-01`;
  const endOfMonth = monthEndIso(month);
  const endIso = todayIso.slice(0, 7) === month && todayIso < endOfMonth ? todayIso : endOfMonth;
  const cards = [];
  for (const row of accounts) {
    const configEntry = contasConfig.find(c => c.id === row.id);
    const isCard = configEntry?.papel === 'cartao' || actualModule.accountType(row.name, row.id) === 'creditCard';
    if (!isCard) continue;
    const resolved = profiles.get(row.id);
    const card = resolved?.creditCard || null;
    const limit = card?.totalLimit ?? null;
    const balances = dailyBalances(db, row.id, startIso, endIso);
    const balanceByDate = new Map(balances.days.map(day => [day.data, day.saldo]));
    const bills = billsDoc?.accounts?.[row.id]?.bills || [];
    const closed = bills.filter(bill => typeof bill.closingDate === 'string'
      && bill.closingDate.startsWith(month) && bill.closingDate <= todayIso);
    const fechamentos = closed.map(bill => {
      const balance = balanceByDate.has(bill.closingDate) ? balanceByDate.get(bill.closingDate) : null;
      return {
        data: bill.closingDate,
        usado: balance === null ? null : Math.max(0, -balance),
        fatura: nonNegative(bill.totalAmount),
      };
    }).filter(item => item.usado !== null);
    const currency = profileCurrency(row, resolved);
    cards.push({
      contaId: row.id, nome: row.name, moeda: currency, limite: limit,
      limiteFonte: card?.limitSource ?? null,
      flexible: card?.flexible === true,
      fechamentos: closed.length ? fechamentos : null,
      dias: balances.observed ? balances.days : null,
    });
  }
  return { cards, todayIso };
}

/** @param {any} row @param {any} resolved */
function profileCurrency(row, resolved) {
  const code = resolved?.currency;
  if (code === 'BRL' || code === 'USD') return code;
  const { accountCurrency } = require('../lib/format-shared.js');
  return accountCurrency(row?.name);
}

/** @param {any} db @param {string} month @param {string} endIso */
function readCharges(db, month, endIso) {
  try {
    const { readPluggyCostRows } = require('./custo-dinheiro.js');
    const startInt = dates.abDateInt(dates.parseIso(`${month}-01`));
    const endInt = dates.abDateInt(dates.parseIso(endIso));
    const rows = readPluggyCostRows(db, { startInt, endInt, includeOffBudget: true })
      .filter(row => row.component === 'jurosConta' || row.component === 'iof');
    const byAccount = new Map();
    for (const row of rows) {
      const entry = byAccount.get(row.accountId) || { juros: 0, iof: 0 };
      if (row.component === 'jurosConta') entry.juros += row.amount;
      else entry.iof += row.amount;
      byAccount.set(row.accountId, entry);
    }
    return { available: true, byAccount };
  } catch {
    return { available: false, byAccount: new Map() };
  }
}

/**
 * Encargos de uma conta do escopo mensal. O leitor só cobre contas em BRL; para as demais
 * (moeda ou nome em USD) o encargo é indisponível, nunca zero medido.
 * @param {{available: boolean, byAccount: Map<string, {juros: number, iof: number}>}} charges
 * @param {{id: string, name: string}} row @param {string} currency
 */
function chargesOf(charges, row, currency) {
  const { accountCurrency } = require('../lib/format-shared.js');
  if (!charges.available) return { charge: null, chargesMotivo: 'fonte de encargos indisponível' };
  if (currency !== 'BRL' || accountCurrency(row.name) !== 'BRL') {
    return { charge: null, chargesMotivo: 'encargos de conta em moeda diferente de BRL não são lidos' };
  }
  return { charge: charges.byAccount.get(row.id) || { juros: 0, iof: 0 }, chargesMotivo: null };
}

/** Agrupa as partes cujo pai tem o payload de pagamento. O saldo usa a soma dos filhos. */
function mergeBillPaymentSplits(rows) {
  const { isInvoicePaymentDebitPayload } = require('../pluggy/payload.js');
  const movements = new Map();
  for (const row of rows) {
    if (!isInvoicePaymentDebitPayload(row.parentRaw)) {
      movements.set(row.id, row);
      continue;
    }
    const split = movements.get(row.parentId) ?? {
      ...row, id: row.parentId, raw: row.parentRaw, amount: 0,
    };
    split.amount = split.amount === null || row.amount === null ? null : split.amount + row.amount;
    split.peerAccount ??= row.peerAccount;
    movements.set(split.id, split);
  }
  return [...movements.values()];
}

/** @param {any[]} rows @param {number|null} opening @param {Set<string>} cardIds */
function billPaymentsFromLedger(rows, opening, cardIds) {
  const days = new Map();
  for (const row of mergeBillPaymentSplits(rows)) {
    if (!days.has(row.date)) days.set(row.date, []);
    days.get(row.date).push(row);
  }
  const payments = [];
  let balance = opening;
  for (const day of days.values()) {
    payments.push(...billPaymentsOnDay(day, balance, cardIds));
    balance = balance === null || day.some(row => row.amount === null)
      ? null : day.reduce((sum, row) => sum + row.amount, balance);
  }
  return payments;
}

/** @param {any[]} rows @param {number|null} opening @param {Set<string>} cardIds */
function billPaymentsOnDay(rows, opening, cardIds) {
  const { isInvoicePaymentDebitPayload } = require('../pluggy/payload.js');
  const credits = rows.reduce((sum, row) => sum + Math.max(0, row.amount), 0);
  const debits = rows.reduce((sum, row) => sum + Math.min(0, row.amount), 0);
  const balanceKnown = opening !== null && rows.every(row => row.amount !== null);
  const payments = [];
  for (const row of rows) {
    const cardId = cardIds.has(row.peerAccount) ? row.peerAccount : null;
    if (row.amount >= 0 && row.amount !== null) continue;
    if (!cardId && !isInvoicePaymentDebitPayload(row.raw)) continue;
    if (!balanceKnown) {
      payments.push({ motivo: 'saldo da conta indisponível no pagamento da fatura' });
      continue;
    }
    // Considera qualquer ordem no dia. O menor saldo após o pagamento inclui
    // todos os débitos e o maior inclui todos os créditos antes do pagamento.
    const minAfter = opening + debits;
    const maxAfter = opening + credits + row.amount;
    if (minAfter >= 0) continue;
    if (maxAfter >= 0) {
      payments.push({ motivo: 'ordem dos lançamentos no mesmo dia indisponível' });
      continue;
    }
    const exact = minAfter === maxAfter;
    payments.push({ id: row.id, cartaoId: cardId, contaId: row.acct,
      data: dates.isoDate(dates.parseAbDate(row.date)), ocorreu: true,
      valor: -row.amount, saldoAntes: exact ? opening : null, saldoDepois: exact ? minAfter : null });
  }
  return payments;
}

/** Lê débitos e saldos no razão por data. */
function readBillPayments(db, startIso, endIso, bankIds, cardIds) {
  if (!bankIds.length) return null;
  const from = dates.abDateInt(dates.parseIso(startIso));
  const to = dates.abDateInt(dates.parseIso(endIso));
  const payments = [];
  for (const id of bankIds) {
    try {
      const opening = db.prepare(`SELECT CASE WHEN COUNT(amount) = COUNT(*) THEN COALESCE(SUM(amount), 0) END AS balance
        FROM transactions WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date < ?`).get(id, from);
      const rows = db.prepare(`
        SELECT t.id, t.acct, t.date, t.amount, t.raw_synced_data AS raw, peer.acct AS peerAccount,
          parent.id AS parentId, parent.raw_synced_data AS parentRaw
        FROM transactions t
        LEFT JOIN transactions parent ON parent.id = t.parent_id AND t.isChild = 1
          AND parent.isParent = 1 AND parent.tombstone = 0
        LEFT JOIN transactions peer ON peer.id = t.transferred_id AND peer.tombstone = 0 AND peer.amount > 0
        WHERE t.acct = ? AND t.tombstone = 0 AND COALESCE(t.isParent, 0) = 0 AND t.date BETWEEN ? AND ?
        ORDER BY t.date, t.id
      `).all(id, from, to);
      payments.push(...billPaymentsFromLedger(rows, finite(opening?.balance), cardIds));
    } catch {
      payments.push({ motivo: 'razão da conta indisponível para a leitura de pagamentos' });
    }
  }
  return payments;
}

/** Lançamentos com juros de parcelamento de fatura (parcelamento de fatura) no mês. */
function readBillInstallmentSignal(db, month, endIso) {
  try {
    const { parsePayload } = require('../pluggy/payload.js');
    const startInt = dates.abDateInt(dates.parseIso(`${month}-01`));
    const endInt = dates.abDateInt(dates.parseIso(endIso));
    const rows = db.prepare(`
      SELECT t.id, t.date, t.amount, t.acct, t.raw_synced_data AS raw,
        COALESCE(NULLIF(TRIM(p.name), ''), NULLIF(TRIM(t.notes), ''), NULLIF(TRIM(t.imported_description), ''), '') AS description
      FROM transactions t
      LEFT JOIN payees p ON p.id = t.description
      WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
        AND t.date >= ? AND t.date <= ?
    `).all(startInt, endInt);
    const ocorrencias = [];
    for (const row of rows) {
      const raw = parsePayload(row.raw);
      const type = raw?.['creditCardMetadata.otherCreditsType'] ?? raw?.creditCardMetadata?.otherCreditsType;
      const text = String(row.description || '');
      if (type !== 'BILL_INSTALLMENT' && !/parcelamento\s+(?:d[ae]\s+)?fatura/i.test(text)) continue;
      ocorrencias.push({
        id: row.id, contaId: row.acct, data: dates.isoDate(dates.parseAbDate(row.date)),
        valor: -row.amount / 100, descricao: text || null,
      });
    }
    return { ocorreu: ocorrencias.length > 0, ocorrencias };
  } catch {
    return { ocorreu: null, motivo: 'fonte de parcelamento de fatura indisponível', ocorrencias: [] };
  }
}

/**
 * Diz se a parcela cai em fatura posterior à aberta. Em mês fechado, a data
 * derivada pode ter sido avançada pelo banco conforme o número da parcela.
 * Se o recuo até a primeira parcela alcança o corte, a data fica indeterminada.
 * @param {{date: string}} row @param {PurchaseInstallment} installment
 * @param {{cutoff: string, closesOn: string, dueMonth: string|undefined,
 *   closing: string|null|undefined, dateReliable: boolean, monthClosed: boolean}} cycle
 * @returns {boolean|null}
 */
function isAfterOpenBill(row, installment, { cutoff, closesOn, dueMonth, closing, dateReliable, monthClosed }) {
  const { purchaseDate, number } = installment;
  const dateAfterCutoff = purchaseDate !== null && purchaseDate > cutoff;
  if (dateReliable && dateAfterCutoff) return false;
  const unconfirmedAtCutoff = monthClosed && dateAfterCutoff;
  if (unconfirmedAtCutoff && number && dates.addMonths(purchaseDate, 1 - number) > cutoff) return false;

  const reportedMonth = installment.billDueDate?.slice(0, 7) || installment.billMonth;
  const later = closing ? closing > closesOn
    : dueMonth && reportedMonth ? reportedMonth > dueMonth : row.date > closesOn;
  const billIdentified = closing || (installment.billDueDate && dueMonth);
  return later && dateAfterCutoff && (monthClosed || !billIdentified) ? null : later;
}

/** Mede por cartão em BRL usando a fatura aberta na data de corte. */
function readFutureInstallments(db, cutoff, cardIds, billsDoc, monthClosed) {
  const { openBillClosingWindow, billDueAfter } = require('./bills.js');
  const { readInstallmentRows, loadInstallmentContext, summarizeFutureInstallments } = require('./parcelas.js');
  const cutoffDate = dates.parseIso(cutoff);
  const closingLimit = dates.addDays(dates.addMonths(cutoff, 1), FOLGA_FECHAMENTO_DIAS);
  let source;
  return new Map(cardIds.map(accountId => {
    const bills = billsDoc.accounts[accountId]?.bills || [];
    // A fatura permanece aberta no próprio dia do fechamento.
    const latest = bills.reduce((previous, bill) => bill.closingDate && bill.closingDate < cutoff
      && (!previous || bill.closingDate > previous.closingDate) ? bill : previous, null);
    const next = bills.reduce((nearest, bill) => bill.closingDate >= cutoff
      && (!nearest || bill.closingDate < nearest.closingDate) ? bill : nearest, null);
    const projected = latest && openBillClosingWindow(latest.closingDate, cutoffDate)?.to;
    const open = next && (next.closingDate <= closingLimit || next.closingDate === projected) ? next : null;
    const closesOn = open?.closingDate || projected;
    if (!closesOn) return [accountId, { valor: null, motivo: MOTIVO_CICLO }];
    const dueMonth = (open?.dueDate || billDueAfter(closesOn, latest?.dueDate))?.slice(0, 7);
    const closingsById = new Map(bills.map(bill => [bill.id, bill.closingDate]));
    try {
      source ??= { rows: readInstallmentRows(db), context: loadInstallmentContext() };
      let unconfirmed = false;
      const summary = summarizeFutureInstallments(source.rows, cutoff, [accountId], source.context,
        (row, installment, billId, dateReliable) => {
          const future = isAfterOpenBill(row, installment,
            { cutoff, closesOn, dueMonth, closing: closingsById.get(billId), dateReliable, monthClosed });
          if (future === null) unconfirmed = true;
          return future === true;
        });
      if (unconfirmed) return [accountId, { valor: null, motivo: MOTIVO_DATA_COMPRA }];
      return [accountId, { valor: summary.amount, motivo: null }];
    } catch {
      return [accountId, { valor: null, motivo: MOTIVO_PARCELAS }];
    }
  }));
}

/**
 * Crédito de curto prazo de um mês, lido do razão e das lojas.
 * @param {string} month YYYY-MM
 * @param {{now?: Date, db?: any, income?: {valor: number|null, natureza?: string, motivo?: string|null}|null}} [options]
 */
function fetchCreditShortTermMonth(month, { now = new Date(), db = null, income = null } = {}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new TypeError('month must be YYYY-MM');
  const currentMonth = dates.monthKey(now);
  const parcial = month >= currentMonth;
  const todayIso = dates.isoDate(now);
  const startIso = `${month}-01`;
  const endIso = month === currentMonth && todayIso < monthEndIso(month) ? todayIso : monthEndIso(month);

  const run = database => {
    const config = require('../config/config.js');
    const { accountType } = require('./account-type.js');
    const actualModule = { accountType };
    const { resolveFinancialProfiles } = require('./financial-profile.js');
    const { financialProfileStore } = require('./financial-profile-store.js');

    const contasConfig = Array.isArray(config.actualBudget.contas) ? [...config.actualBudget.contas] : [];
    const rows = database.prepare('SELECT id, name, closed, offbudget FROM accounts WHERE tombstone = 0 ORDER BY sort_order, name').all();
    const accountById = new Map(rows.map(row => [row.id, row]));
    const tryAccountType = (row) => {
      try { return actualModule.accountType(row.name, row.id); } catch { return null; }
    };
    const configuredIds = new Set(contasConfig.map(c => c.id));
    for (const row of rows) {
      if (!configuredIds.has(row.id) && tryAccountType(row) !== 'creditCard') continue;
      if (!contasConfig.some(c => c.id === row.id) && tryAccountType(row) === 'creditCard') {
        contasConfig.push({ id: row.id, rotulo: row.name, papel: 'cartao' });
      }
    }
    /** @type {Record<string, number>} */
    const ledgerBalances = {};
    for (const row of rows) {
      const balance = database.prepare(`SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions
        WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date <= ?`)
        .get(row.id, dates.abDateInt(dates.parseIso(endIso)));
      if (hasLedgerRows(database, row.id, dates.abDateInt(dates.parseIso(endIso)))) ledgerBalances[row.id] = balance.balance;
    }
    const profiles = resolveFinancialProfiles({
      document: financialProfileStore.read(),
      configuredAccounts: contasConfig,
      ledgerBalances, now,
    });
    const charges = readCharges(database, month, endIso);

    const overdrafts = [];
    const paymentBankIds = [];
    for (const configEntry of contasConfig) {
      const row = accountById.get(configEntry.id);
      if (!row) continue;
      const isCard = configEntry.papel === 'cartao' || tryAccountType(row) === 'creditCard';
      if (isCard) continue;
      const resolved = profiles.get(row.id);
      const overdraft = resolved?.overdraft;
      if ((configEntry.papel === 'corrente' || overdraft) && profileCurrency(row, resolved) === 'BRL') paymentBankIds.push(row.id);
      if (!overdraft) continue;
      const balances = dailyBalances(database, row.id, startIso, endIso);
      const currency = profileCurrency(row, resolved);
      const { charge, chargesMotivo } = chargesOf(charges, row, currency);
      overdrafts.push({
        contaId: row.id, nome: row.name, moeda: currency,
        limiteContratado: overdraft.contracted,
        dias: balances.observed ? balances.days : null,
        encargos: charge,
        encargosMotivo: chargesMotivo,
      });
    }

    const billsDoc = require('./bills-store.js').billsStore.read();
    const { cards } = readCardData(database, month, todayIso, actualModule, rows, profiles, contasConfig, billsDoc);
    const cardIds = cards.filter(card => {
      const account = accountById.get(card.contaId);
      return card.moeda === 'BRL' && !account.closed && !account.offbudget;
    }).map(card => card.contaId);
    const parcelasFuturas = readFutureInstallments(database, endIso, cardIds, billsDoc, !parcial);
    const parcelamentoFatura = readBillInstallmentSignal(database, month, endIso);

    const input = {
      mes: month,
      parcial,
      receitaBase: {
        valor: finite(income?.valor),
        natureza: income?.natureza === 'estimated' ? 'estimated' : 'measured',
        motivo: income?.motivo ?? (finite(income?.valor) === null ? MOTIVO_RECEITA : null),
      },
      chequeEspecial: overdrafts,
      cartoes: cards,
      parcelasFuturas,
      pagamentosFatura: readBillPayments(database, startIso, endIso, paymentBankIds, new Set(cards.map(card => card.contaId))),
      sinais: { parcelamentoFatura },
    };
    return computeCreditShortTermMonth(input);
  };
  return db ? run(db) : withDb(run);
}

module.exports = {
  computeCreditShortTermMonth,
  fetchCreditShortTermMonth,
  fetchLast30dUsage,
  dailyBalances,
};
