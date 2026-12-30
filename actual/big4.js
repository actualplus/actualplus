'use strict';
// @ts-check
// Big 4 / Plano Consciente. O relatório mensal de insights é a fonte única dos
// valores; este módulo projeta o contrato para snapshot, email e história e
// calcula a referência histórica dos percentuais do mês em andamento.

const { formatAmount } = require('../lib/utils.js');
const dates = require('../lib/dates.js');
const { withDb } = require('./db.js');
const { fetchMonthlySpendingReport, buildAllocationSummary } = require('./insights.js');
const { referenceIncomeFor } = require('./income-reference.js');
const { aporteTargets } = require('./aportes.js');
const { evaluatePillar, isKnownIncomeBasis } = require('./plano.js');
const { defaultFor } = require('../config/config-schema.js');
const { isNoCommitmentPillar } = require('../lib/format-shared.js');

const PILLAR_KEYS = ['fixed', 'investment', 'savings', 'guiltFree'];

/** Pilar que entra no julgamento de aderência: tem veredito e não é piso sem
 * compromisso. Alvo R$ 0 (piso 0% e nada agendado) com nada aportado é "Sem aporte agendado",
 * neutro em toda tela — contá-lo como acerto afirmava uma meta que não existiu.
 * @param {string} key @param {any} pillar */
function _isJudged(key, pillar) {
  if (pillar == null || pillar.ok == null) return false;
  const mode = key === 'investment' || key === 'savings' ? 'floor' : 'cap';
  return !isNoCommitmentPillar(pillar, mode);
}

/** @param {any} cfg */
function _normalizedCfg(cfg = {}) {
  return {
    investmentAccountName: cfg.investmentAccountName || 'Investimentos',
    savingsAccountName: cfg.savingsAccountName || 'Economias',
    // Os nomes de CATEGORIA precisam sobreviver à normalização: é por eles que
    // `scheduledAportesForMonth` acha o agendamento de aporte que define o alvo
    // dos pilares. Sem repassá-los, todo mês do histórico Big-4 resolveria pelo
    // fallback (o nome da CONTA), não acharia categoria nenhuma e o alvo sairia
    // zerado — sem erro, só um pilar sempre cumprido.
    investmentCategoryName: cfg.investmentCategoryName || cfg.investmentAccountName || 'Investimentos',
    savingsCategoryName: cfg.savingsCategoryName || cfg.savingsAccountName || 'Economias',
    fixedCategories: cfg.fixedCategories || [],
    guiltFreeCategories: cfg.guiltFreeCategories || [],
    // Referências resolvidas com ID: o relatório as usa para classificar por ID
    // em vez de nome e não somar homônimos de grupos diferentes.
    fixedRefs: cfg.fixedRefs || cfg.fixedCategoryRefs || [],
    guiltFreeRefs: cfg.guiltFreeRefs || [],
    // Contas com papel: sem elas o desconto de previdência não acha o aporte já lançado e o
    // histórico mede Investimentos diferente do Plano.
    contas: cfg.contas || [],
    recurringIncomeCategories: cfg.recurringIncomeCategories || [],
    // O default vem do schema, nunca de um literal aqui. Este arquivo já teve a
    // sua cópia de `0.70`/`0.20`, e `actual/forecast.js` tinha uma terceira que
    // dizia `0.5` — divergência que nenhuma tela comparava.
    fixedRatioMax: cfg.fixedRatioMax ?? defaultFor('plano.fixedRatioMax'),
    guiltFreeRatioMax: cfg.guiltFreeRatioMax ?? defaultFor('plano.guiltFreeRatioMax'),
    investmentRatioMin: cfg.investmentRatioMin ?? defaultFor('plano.investmentRatioMin'),
    savingsRatioMin: cfg.savingsRatioMin ?? defaultFor('plano.savingsRatioMin'),
  };
}

/** @param {any} evaluation @param {Record<string, any>} extras */
function _pillar(evaluation, extras = {}) {
  return {
    amount: evaluation.amount,
    pct: evaluation.pct,
    ok: evaluation.ok,
    target: evaluation.target,
    targetAmount: evaluation.targetAmount ?? null,
    targetKind: evaluation.targetKind ?? (evaluation.targetAmount != null ? 'amount' : 'ratio'),
    state: evaluation.state,
    reason: evaluation.reason,
    partial: evaluation.partial,
    ...extras,
  };
}

/** @param {any} zone @param {string} label */
function _flowPillar(zone, label) {
  const detail = zone.available
    ? `${formatAmount(zone.contributed)} aportado, ${formatAmount(zone.withdrawn)} resgatado ${zone.payroll ? ` + ${formatAmount(zone.payroll)} do holerite` : ''} → ${formatAmount(zone.netContribution)} líquido; outros movimentos ${formatAmount(zone.otherFlow)}${zone.reclassified ? `; reclassificações ${formatAmount(zone.reclassified)}` : ''}`
    : zone.reason === 'unsupported_currency'
      ? `${label}: conta em moeda incompatível com a receita BRL`
      : `${label}: conta não encontrada`;
  return _pillar(zone.evaluation, {
    available: zone.available,
    contributed: zone.contributed,
    withdrawn: zone.withdrawn,
    netContribution: zone.netContribution,
    payroll: zone.payroll ?? 0,
    otherFlow: zone.otherFlow,
    reclassified: zone.reclassified,
    detail,
  });
}

/**
 * Pilares de aporte de um mês. Sem referência, o veredito do relatório vale como
 * está. Com referência a base da receita muda, e o alvo (maior entre o piso e o
 * agendado, `aporteTargets`) é refeito sobre ela — a agenda (`scheduled`) é a
 * mesma do relatório.
 * @param {any} report @param {any} cfg
 * @param {{income: number, partial: boolean, reference: any}} ctx
 */
function _aportePillars(report, cfg, { income, partial, reference }) {
  const alvos = aporteTargets({
    investment: report.investimento.scheduled, savings: report.reserva.scheduled,
  }, income, { investment: cfg.investmentRatioMin, savings: cfg.savingsRatioMin });
  const pillar = (zone, label, target) => _flowPillar(reference ? {
    ...zone,
    evaluation: evaluatePillar({
      amount: zone.netContribution, income,
      ...(target.kind === 'ratio'
        ? { targetRatio: target.ratio } : { targetAmount: target.amount }),
      mode: 'floor', configured: zone.available,
      unavailableReason: zone.reason || 'not_configured', partial,
    }),
  } : zone, label);
  return {
    investment: pillar(report.investimento, 'Investimentos', alvos.investment),
    savings: pillar(report.reserva, 'Reserva', alvos.savings),
  };
}

/** @param {any} report @param {any} cfg */
function _monthResultFromReport(report, cfg, reference = null) {
  // Mês em andamento: a base é a MESMA do relatório do Plano e do Dashboard —
  // `income.pillarBase` (maior entre a mediana dos fechados e a receita
  // conhecida). Recalcular aqui repetia a regra e ignorava o orçado atingido,
  // zerando o denominador do Big4 quando `budget-semantics` deixa a receita em
  // `received-only`. Relatórios montados à mão (testes e chamadas antigas)
  // podem não trazer o campo: aí a regra compartilhada refaz o cálculo.
  const effective = report.income.effective || 0;
  const partial = !!report.income.partial;
  const projected = Number.isFinite(report.income.pillarBase)
    ? report.income.pillarBase
    : (isKnownIncomeBasis(report.income) ? effective : 0);
  const income = !partial ? effective
    : reference ? Math.max(reference.amount, projected) : projected;
  const fixedEval = evaluatePillar({
    amount: report.fixos.spent,
    income,
    targetRatio: cfg.fixedRatioMax,
    mode: 'cap',
    configured: report.classification.configured.fixed,
    unavailableReason: 'categories_not_configured',
    partial,
  });
  const guiltFreeEval = report.classification.enabled.guiltFree
    ? evaluatePillar({
        amount: report.guiltFree.spent,
        income,
        targetRatio: cfg.guiltFreeRatioMax,
        mode: 'cap',
        configured: report.classification.configured.guiltFree,
        unavailableReason: 'categories_not_found',
        partial,
      })
    : null;
  const fixed = _pillar(fixedEval, {
    detail: fixedEval.ok == null
      ? 'Fixos indisponíveis'
      : `${formatAmount(report.fixos.spent)} (${fixedEval.pct}% da receita-base) — meta ≤${fixedEval.target}%`,
  });
  const guiltFree = guiltFreeEval ? _pillar(guiltFreeEval, {
    detail: guiltFreeEval.ok == null
      ? 'gasto livre indisponível'
      : `${formatAmount(report.guiltFree.spent)} (${guiltFreeEval.pct}% da receita-base) — meta ≤${guiltFreeEval.target}%`,
  }) : null;
  const aporte = _aportePillars(report, cfg, { income, partial, reference });
  const investment = aporte.investment;
  const otherAmount = report.expenses.other;
  const otherPct = income > 0 ? Math.round(otherAmount / income * 100) : null;
  const envelope = report.budgetSemantics?.mode === 'envelope';
  // Tracking: a MESMA conta da barra do Plano. O Envelope não compõe a sobra pela
  // receita-base e mantém receita − usos.
  const unallocatedAmount = envelope
    ? income - report.expenses.total - report.investimento.netContribution - report.reserva.netContribution
    : buildAllocationSummary(report, { isCurrentMonth: partial }).unallocated;
  const unallocatedPct = income > 0 ? Math.round(unallocatedAmount / income * 100) : null;
  const [year, month] = report.month.split('-').map(Number);

  const spendingSavingsRate = income > 0
    ? Math.round((income - report.expenses.total) / income * 100)
    : null;
  const savings = { ...aporte.savings, rate: spendingSavingsRate };

  return {
    year,
    month,
    monthKey: report.month,
    income,
    receivedIncome: report.income.received,
    budgetedIncome: report.income.budgeted,
    scheduledIncome: report.income.scheduled,
    incomeBasis: report.income.basis,
    incomeReference: reference,
    budgetSemantics: report.budgetSemantics || null,
    partial,
    fixed,
    investment,
    savings,
    guiltFree,
    other: { amount: otherAmount, pct: otherPct },
    unallocated: { amount: unallocatedAmount, pct: unallocatedPct },
    expenses: report.expenses,
    classification: report.classification,
    budgetMode: report.budgetSemantics?.mode || 'tracking',
    // Tracking overrun is target overspend. Envelope overrun is an actually
    // negative envelope balance; spending above this month's allocation can be
    // a valid drawdown from carry-in and must not be counted as a failure.
    overrunCount: envelope
      ? (report.attention || []).filter(item => item.type === 'overspent').length
      : report.overBudget.categories.length,
  };
}

// Historical reference is an analytical denominator, never expected cash.
// Use canonical reports so transfer, currency and income filters stay shared.
// Vive em `income-reference.js` porque o relatório mensal e a página Plano
// precisam da MESMA mediana do mês parcial.
function _incomeReference(db, cfg, referenceDate, currentReport, readReport) {
  // As amostras da mediana só explicam a base no Plano; o período do Big4 não as carrega.
  const { samples: _samples, ...reference } = referenceIncomeFor(db, cfg, referenceDate, currentReport, readReport);
  return reference;
}

function _aggregateBig4(results, hasGF) {
  const valid = results.filter(month => month.income > 0 && !month.partial);
  const wavg = values => values.length > 0
    ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
    : 0;
  const pillarAgg = key => {
    const rows = valid.filter(month => month[key] != null && month[key].ok != null);
    if (!rows.length) return null;
    const judged = rows.filter(month => _isJudged(key, month[key]));
    return {
      pct: wavg(rows.map(month => month[key].pct)),
      amount: wavg(rows.map(month => month[key].amount)),
      // `null` quando nenhum mês teve meta: "0% dos meses na meta" acusaria
      // falha onde não houve compromisso.
      okRate: judged.length
        ? Math.round(judged.filter(month => month[key].ok).length / judged.length * 100)
        : null,
      // Média, não `rows[0]`: o alvo de Investimentos/Reserva vem do aporte
      // agendado e varia de mês a mês, então o do primeiro mês da janela não
      // representa a série.
      target: wavg(rows.map(month => month[key].target)),
    };
  };

  const availablePillars = valid.flatMap(month =>
    PILLAR_KEYS.filter(key => _isJudged(key, month[key])).map(key => month[key]));
  const okCount = availablePillars.filter(pillar => pillar.ok).length;
  const maxOk = availablePillars.length;
  return {
    avgIncome: wavg(valid.map(month => month.income)),
    avgFixed: pillarAgg('fixed'),
    avgInvestment: pillarAgg('investment'),
    avgSavings: pillarAgg('savings'),
    avgGuiltFree: pillarAgg('guiltFree'),
    adherenceScore: maxOk > 0 ? Math.round(okCount / maxOk * 100) : 0,
    streak: _currentStreak(valid),
    okCount,
    maxOk,
    hasGuiltFree: hasGF,
  };
}

// Housel, "razoável > racional": o que sustenta um plano é a repetição, não um
// mês brilhante. `streak` conta os meses fechados consecutivos, terminando no
// último, em que TODOS os pilares com veredito ficaram `ok`. Distinto de
// `adherenceScore`, que é a contagem agregada da janela — dois meses bons e dois
// ruins alternados dão o mesmo score que dois-e-dois seguidos, e não a mesma
// consistência. Mês sem pilar julgado interrompe (não dá para afirmar que o
// sistema funcionou); pilar sem compromisso não sustenta nem quebra (`_isJudged`).
function _currentStreak(validMonths) {
  let streak = 0;
  for (let i = validMonths.length - 1; i >= 0; i--) {
    const pillars = PILLAR_KEYS
      .filter(key => _isJudged(key, validMonths[i][key]))
      .map(key => validMonths[i][key]);
    if (pillars.length === 0 || !pillars.every(pillar => pillar.ok)) break;
    streak++;
  }
  return streak;
}

/** @param {Date} referenceDate @param {number} monthsAgo */
function _monthAt(referenceDate, monthsAgo) {
  return new Date(referenceDate.getFullYear(), referenceDate.getMonth() - monthsAgo, 1);
}

async function fetchBig4History(monthsBack, rawCfg, {
  includeCurrentMonth = false,
  scheduledIncome = 0,
  referenceDate = new Date(),
  budgetContextByMonth = null,
} = {}) {
  const cfg = _normalizedCfg(rawCfg);
  return withDb(db => {
    const results = [];
    const reports = new Map();
    const readReport = monthKey => {
      if (!reports.has(monthKey)) reports.set(monthKey, fetchMonthlySpendingReport(
        monthKey, db, monthKey === dates.monthKey(referenceDate) ? scheduledIncome : 0,
        { includeAccounts: false, includeTransactions: false, planConfig: cfg, referenceDate,
          budgetSnapshot: budgetContextByMonth?.get?.(monthKey) || budgetContextByMonth?.[monthKey] || null,
          readClosedReport: readReport },
      ));
      return reports.get(monthKey);
    };
    for (let i = monthsBack; i >= (includeCurrentMonth ? 0 : 1); i--) {
      const monthKey = dates.monthKey(_monthAt(referenceDate, i));
      const report = readReport(monthKey);
      const reference = i === 0 ? _incomeReference(db, cfg, referenceDate, report, readReport) : null;
      results.push(_monthResultFromReport(report, cfg, reference));
    }
    const hasGF = cfg.guiltFreeCategories.length > 0;
    const snapshots = budgetContextByMonth
      ? [...(budgetContextByMonth.values?.() || Object.values(budgetContextByMonth))]
      : [];
    return {
      history: results,
      ..._aggregateBig4(results, hasGF),
      budgetSemantics: snapshots.length > 0 ? {
        mode: snapshots[0].mode,
        available: snapshots.every(snapshot => snapshot.available),
        reason: snapshots.find(snapshot => !snapshot.available)?.unavailableReason || null,
        referenceKind: snapshots[0].mode === 'envelope' ? 'funding' : 'target',
      } : null,
    };
  });
}

function fetchCurrentMonthBig4Snapshot(rawCfg, {
  scheduledIncome = 0,
  referenceDate = new Date(),
  budgetSnapshot = null,
  monthKey = dates.monthKey(referenceDate),
} = {}) {
  const cfg = _normalizedCfg(rawCfg);
  return withDb(db => {
    const report = fetchMonthlySpendingReport(monthKey, db, scheduledIncome, {
      includeAccounts: false,
      planConfig: cfg,
      referenceDate,
      budgetSnapshot,
    });
    const reference = report.income.partial ? _incomeReference(db, cfg, referenceDate, report, month =>
      fetchMonthlySpendingReport(month, db, 0, { includeAccounts: false, planConfig: cfg, referenceDate })) : null;
    const month = _monthResultFromReport(report, cfg, reference);
    return {
      fixed: month.fixed,
      investment: month.investment,
      savings: month.savings,
      guiltFree: month.guiltFree,
      currentMonth: month.monthKey,
      projectedIncome: month.income,
      incomeMtd: month.receivedIncome,
      incomeBasis: month.incomeBasis,
      incomeReference: month.incomeReference,
      budgetSemantics: report.budgetSemantics || null,
      partial: month.partial,
    };
  });
}

async function checkBig4ForPrevMonth(rawCfg) {
  const referenceDate = rawCfg.referenceDate ?? new Date();
  const cfg = _normalizedCfg(rawCfg);
  const prevMonth = dates.monthKey(_monthAt(referenceDate, 1));
  return withDb(db => {
    const report = fetchMonthlySpendingReport(prevMonth, db, 0, {
      includeAccounts: false,
      planConfig: cfg,
      referenceDate,
      budgetSnapshot: rawCfg.budgetSnapshot
        || rawCfg.budgetContextByMonth?.get?.(prevMonth)
        || rawCfg.budgetContextByMonth?.[prevMonth]
        || null,
    });
    const month = _monthResultFromReport(report, cfg);
    return {
      fixed: month.fixed,
      investment: month.investment,
      savings: month.savings,
      guiltFree: month.guiltFree,
      overrunCount: month.overrunCount,
      // Base dos percentuais do mês fechado: o e-mail Executivo precisa dela para
      // dizer a folga em reais ("R$ X abaixo do limite").
      income: month.income,
      budgetMode: month.budgetMode,
      budgetSemantics: month.budgetSemantics,
      prevMonth,
    };
  });
}

module.exports = {
  checkBig4ForPrevMonth,
  fetchCurrentMonthBig4Snapshot,
  fetchBig4History,
  _aggregateBig4,
  _monthResultFromReport,
};
