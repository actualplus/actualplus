'use strict';
// @ts-check
// Ferramenta MCP `irpf_simular` (somente leitura): cenários fiscais anuais hipotéticos sobre o ajuste
// de `actual/irpf.js`. O ponto de partida vem de `annualAdjustment` e toda apuração passa por
// `assessAnnual`; aqui só se somam as hipóteses e se monta a resposta. Centavos até a borda.

const T = require('./ferramentas/comum.js');
const holerite = require('../actual/holerite.js');
const { annualAdjustment, assessAnnual } = require('../actual/irpf.js');
const { TABLES, EDUCATION_LIMIT, tableYear } = require('../lib/irpf-monthly.js');

/** @typedef {import('../actual/irpf.js').FilingMethod} FilingMethod */
/** @typedef {import('../actual/irpf.js').AnnualFacts} AnnualFacts */
/** @typedef {import('../actual/irpf.js').YearRules} YearRules */
/** @typedef {NonNullable<ReturnType<typeof annualAdjustment>>} Adjustment */

const MAX_SCENARIOS = 10;
const METHODS = /** @type {const} */ (['legal_deductions', 'simplified', 'compare']);

/** Acréscimos aceitos no cenário; `outflow` marca o que sai do caixa de quem declara. */
const ADDITIONS = {
  additionalEligiblePensionContribution: { outflow: true,
    description: 'previdência complementar dedutível paga a mais no ano, em reais',
    requirements: ['plano PGBL, FAPI ou de entidade fechada (VGBL não é dedutível)',
      'pagamento dentro do ano-calendário', 'vínculo com o INSS ou com regime próprio de previdência',
      'declaração pelas deduções legais, até 12% dos rendimentos tributáveis'] },
  additionalTaxableIncome: { outflow: false, description: 'rendimento tributável extra no ano, em reais',
    requirements: null },
  additionalWithheldTax: { outflow: false, description: 'IRRF retido extra no ano, em reais', requirements: null },
  additionalEligibleMedicalExpenses: { outflow: true,
    description: 'despesa médica extra dedutível, já líquida de reembolso, em reais',
    requirements: ['despesa própria ou de dependente, com comprovante', 'valor não reembolsado'] },
  additionalEligibleEducationExpenses: { outflow: true,
    description: 'despesa extra com instrução do titular, já líquida de reembolso, em reais',
    requirements: ['ensino regular, técnico ou superior do titular, com comprovante',
      'limite anual individual de instrução'] },
  additionalEligibleSocialSecurityContribution: { outflow: true,
    description: 'previdência oficial paga a mais no ano, em reais',
    requirements: ['recolhimento à previdência oficial dentro do ano, com comprovante'] },
};
const ADDITION_KEYS = /** @type {(keyof typeof ADDITIONS)[]} */ (Object.keys(ADDITIONS));

const INPUT = { type: 'object', properties: {
  ano: { ...T.YEAR, description: 'ano-calendário, YYYY' },
  mode: { type: 'string', enum: ['projected', 'realized'],
    description: 'projected (padrão): como o irpf, com meses e 13º projetados; realized: só folhas até hoje' },
  scenarios: { type: 'array', maxItems: MAX_SCENARIOS, description: `de 1 a ${MAX_SCENARIOS} cenários independentes`,
    items: { type: 'object', additionalProperties: false, required: ['id', 'label'], properties: {
      id: { type: 'string', maxLength: 40 }, label: { type: 'string', maxLength: 80 },
      filingMethod: { type: 'string', enum: METHODS },
      ...Object.fromEntries(ADDITION_KEYS.map(key =>
        [key, { type: 'number', minimum: 0, maximum: 100000000, description: ADDITIONS[key].description }])),
    } } },
}, required: ['ano', 'scenarios'], additionalProperties: false };

/** @param {any} args */
function checkScenarios(args) {
  T.validateArgs(INPUT, args);
  const { scenarios } = args;
  if (!scenarios?.length) throw T.toolError(`invalid_arguments: scenarios deve ter de 1 a ${MAX_SCENARIOS} cenários`);
  if (scenarios.some((/** @type {any} */ s) => !s.id.trim())) throw T.toolError('invalid_arguments: id vazio');
  if (new Set(scenarios.map((/** @type {any} */ s) => s.id)).size !== scenarios.length) {
    throw T.toolError('invalid_arguments: id repetido em scenarios');
  }
}

// ─── Ponto de partida ─────────────────────────────────────────────────────────

/** Só o que já existe na data de corte: o crédito ou, sem data, o fim da competência.
 * @param {import('../actual/holerite.js').PayslipDocument} doc @param {string} cutoff */
const availableUntil = (doc, cutoff) => ({ ...doc, holerites: Object.fromEntries(
  Object.entries(doc.holerites).filter(([, slip]) => holerite.balanceDate(slip) <= cutoff)) });

/** @typedef {{adjustment: Adjustment, realized: Adjustment|null, manual: import('../actual/irpf.js').Manual,
 *   slips: import('../actual/holerite.js').Payslip[], rules: YearRules}} Base */

/** @param {string} reason */
const unavailableBase = reason => ({ base: /** @type {Base|null} */ (null), reason });

/** Ajuste do modo pedido e o mesmo sem projeção (para separar o realizado), ou o motivo de não haver.
 * @param {any} sources @param {number} year @param {'projected'|'realized'} mode
 * @returns {Promise<{base: Base|null, reason: string|null}>} */
async function loadBase(sources, year, mode) {
  if (tableYear(year).approximate) return unavailableBase('regras_do_ano_nao_verificadas');
  const full = await sources.payslips();
  if (!holerite.payslipsOfYear(full, year).length) return unavailableBase('sem_holerite_no_ano');
  const cutoff = availableUntil(full, sources.today());
  const manual = (await sources.irpfManual(year)) ?? {};
  const realized = annualAdjustment({ doc: cutoff, year, manual, project: false });
  if (mode === 'realized') {
    if (!realized) return unavailableBase('sem_holerite_ate_o_corte');
    return { reason: null, base: { adjustment: realized, realized, manual,
      slips: holerite.payslipsOfYear(cutoff, year), rules: TABLES[/** @type {2025|2026} */ (year)] } };
  }
  const adjustment = /** @type {Adjustment} */ (annualAdjustment({ doc: full, year, manual }));
  return { reason: null, base: { adjustment, realized, manual,
    slips: holerite.payslipsOfYear(full, year), rules: TABLES[/** @type {2025|2026} */ (year)] } };
}

/** @param {Adjustment} a @returns {AnnualFacts} */
const factsOf = a => ({ income: a.income, inss: a.deductions.inss, pensionPaid: a.deductions.pension.paid,
  dependents: a.dependents, medical: a.deductions.medical, education: a.deductions.education,
  withheld: a.withheld });

/** Soma as hipóteses (centavos). A instrução extra é do titular, até o limite individual restante.
 * @param {AnnualFacts} facts @param {Record<string, number>} add @param {import('../actual/irpf.js').Manual} manual
 * @returns {AnnualFacts} */
function withAdditions(facts, add, manual) {
  const titular = [manual.educacao ?? 0].flat()[0] ?? 0;
  const remaining = Math.max(0, EDUCATION_LIMIT - titular);
  return {
    ...facts,
    income: facts.income + add.additionalTaxableIncome,
    inss: facts.inss + add.additionalEligibleSocialSecurityContribution,
    pensionPaid: facts.pensionPaid + add.additionalEligiblePensionContribution,
    medical: facts.medical + add.additionalEligibleMedicalExpenses,
    education: facts.education + Math.min(add.additionalEligibleEducationExpenses, remaining),
    withheld: facts.withheld + add.additionalWithheldTax,
  };
}

// ─── Apuração e resposta ──────────────────────────────────────────────────────

/** @param {AnnualFacts} facts @param {YearRules} rules @param {FilingMethod|'compare'} filing */
function evaluate(facts, rules, filing) {
  if (filing !== 'compare') return { winner: assessAnnual(facts, rules, filing), all: [], tie: false };
  const all = [assessAnnual(facts, rules, 'legal_deductions'), assessAnnual(facts, rules, 'simplified')];
  const [legal, simplified] = all;
  // Empate fica com as deduções legais, que é o que o `irpf` calcula.
  return { winner: simplified.due < legal.due ? simplified : legal, all, tie: simplified.due === legal.due };
}

/** @param {ReturnType<typeof assessAnnual>} result */
function deductionsOut(result) {
  const d = result.deductions;
  if (!d) return { simplifiedDiscount: T.reais(result.discount ?? 0) };
  return { socialSecurity: T.reais(d.inss), complementaryPension: T.reais(d.pension.deductible),
    dependents: T.reais(d.dependents), medical: T.reais(d.medical), education: T.reais(d.education) };
}

/** @param {number} balance */
function statusOf(balance) {
  if (balance === 0) return 'even';
  return balance > 0 ? 'to_pay' : 'to_refund';
}

/** @param {ReturnType<typeof assessAnnual>} result */
function assessmentOut(result) {
  const pension = result.deductions?.pension;
  return {
    method: result.method,
    taxableIncome: T.reais(result.income),
    eligibleDeductionsByType: deductionsOut(result),
    pensionDeductionLimit: pension ? T.reais(pension.limit) : null,
    pensionDeductionRemaining: pension ? T.reais(pension.limit - pension.deductible) : null,
    taxBase: T.reais(result.base),
    taxBeforeReduction: T.reais(result.tax),
    taxReduction: T.reais(result.reducer),
    taxDue: T.reais(result.due),
    withheldTax: T.reais(result.withheld),
    settlementBalance: T.reais(result.balance),
    settlementStatus: statusOf(result.balance),
    effectiveTaxRate: result.income > 0 ? Math.round(result.due / result.income * 10000) / 100 : null,
  };
}

/** @param {Adjustment['exclusive']['plr']|null} item */
const exclusiveOut = item => (item ? { gross: T.reais(item.gross), socialSecurity: T.reais(item.inss),
  withheldTax: T.reais(item.withheld), projected: item.projected } : null);

/** @param {Adjustment} adjustment @param {import('../actual/holerite.js').Payslip[]} slips */
const exclusiveTaxation = (adjustment, slips) => ({
  thirteenthSalary: exclusiveOut(adjustment.exclusive.thirteenth),
  plr: slips.some(slip => slip.tipo === 'plr') ? exclusiveOut(adjustment.exclusive.plr) : null,
});

/** @param {ReturnType<typeof evaluate>} evaluated @param {ReturnType<typeof exclusiveTaxation>} exclusive */
const resultOut = ({ winner, all, tie }, exclusive) => ({ available: true, ...assessmentOut(winner),
  methodTie: tie, alternatives: all.map(assessmentOut), exclusiveTaxation: exclusive });

/** Acréscimos do cenário em centavos. @param {any} scenario */
const additionsOf = scenario => Object.fromEntries(ADDITION_KEYS.map(key =>
  [key, Math.round((scenario[key] ?? 0) * 100)]));

/** @param {Record<string, number>} add @param {ReturnType<typeof evaluate>} before
 * @param {ReturnType<typeof evaluate>} after */
function comparisonOut(add, before, after) {
  const outflow = ADDITION_KEYS.filter(key => ADDITIONS[key].outflow).reduce((s, key) => s + add[key], 0);
  const savings = before.winner.due - after.winner.due;
  return { baselineMethod: before.winner.method, scenarioMethod: after.winner.method,
    baselineTaxDue: T.reais(before.winner.due), taxSavingsVsBaseline: T.reais(savings),
    incrementalCashOutflow: T.reais(outflow),
    estimatedNetCashImpact: T.reais(add.additionalTaxableIncome - outflow + savings) };
}

/** @param {any} scenario @param {Base} base */
function scenarioOut(scenario, { adjustment, manual, slips, rules }) {
  const filing = scenario.filingMethod ?? 'legal_deductions';
  const facts = factsOf(adjustment);
  const add = additionsOf(scenario);
  const before = evaluate(facts, rules, filing);
  const after = evaluate(withAdditions(facts, add, manual), rules, filing);
  const hypotheses = ADDITION_KEYS.flatMap(field => {
    const { requirements } = ADDITIONS[field];
    return requirements && add[field] > 0
      ? [{ field, status: 'hipotese_sem_comprovacao', requirements }] : [];
  });
  return { id: scenario.id, label: scenario.label, filingMethod: filing,
    ...resultOut(after, exclusiveTaxation(adjustment, slips)),
    comparison: comparisonOut(add, before, after), hypotheses };
}

// ─── Cobertura e premissas ────────────────────────────────────────────────────

/** @param {Adjustment} adjustment @param {Adjustment|null} realized @param {number} manualIncome centavos */
function payrollCoverage(adjustment, realized, manualIncome) {
  const year = adjustment.year;
  const all = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const listed = new Set(adjustment.months.list.map(line => line.month));
  const realizedMonths = realized ? realized.months.list.map(line => line.month) : [];
  const realizedSet = new Set(realizedMonths);
  const realizedIncome = realized ? realized.income - manualIncome : 0;
  const projectedIncome = adjustment.income - (realized?.income ?? manualIncome);
  return { status: 'included',
    realized: T.reais(realizedIncome),
    projected: T.reais(projectedIncome),
    realizedMonths,
    projectedMonths: adjustment.months.list
      .filter(line => line.projected || !realizedSet.has(line.month)).map(line => line.month),
    missingMonths: all.filter(month => !listed.has(month)) };
}

/** @param {Base} base */
function coverageOut({ adjustment, realized, manual, slips }) {
  const manualIncome = manual.outrasRendas ?? 0;
  const exclusive = exclusiveTaxation(adjustment, slips);
  const exclusiveStatus = (/** @type {unknown} */ item) => ({ status: item ? 'exclusive_taxation' : 'unavailable' });
  return {
    payroll: payrollCoverage(adjustment, realized, manualIncome),
    manualOtherIncome: { status: manualIncome > 0 ? 'included' : 'not_informed',
      amount: manualIncome > 0 ? T.reais(manualIncome) : null },
    thirteenthSalary: exclusiveStatus(exclusive.thirteenthSalary),
    plr: exclusiveStatus(exclusive.plr),
    severance: { status: adjustment.ignoredTypes.includes('rescisao') ? 'excluded' : 'unavailable' },
    capitalGains: { status: 'not_covered' },
    foreignIncome: { status: 'not_covered' },
  };
}

/** @param {'projected'|'realized'} mode */
const assumptionsOf = mode => [
  'Estimativa: não substitui a declaração.',
  mode === 'projected'
    ? 'Meses sem holerite e o 13º ausente são projetados pelo último mensal; sem agenda nem valor mensal informado.'
    : 'Só holerites disponíveis até a data de corte; a tabela anual é aplicada ao acumulado, sem anualizar.',
  'Outros rendimentos, despesas e dependentes manuais entram pelo valor anual informado na página Holerite.',
  'Os valores hipotéticos são tratados como elegíveis e já líquidos de reembolso.',
  '13º e PLR têm tributação exclusiva na fonte e ficam fora da base.',
  'O efeito no acerto do ajuste anual ocorre em data futura, na declaração do ano seguinte.',
  'Ganho de capital, rendimentos do exterior e dependentes hipotéticos não são calculados.',
];

/** Identificação do cálculo: recorte, regras do ano e premissas.
 * @param {{year: number, mode: 'projected'|'realized', today: string, reason: string|null}} input */
function headerOf({ year, mode, today, reason }) {
  const rules = tableYear(year).approximate ? null : TABLES[/** @type {2025|2026} */ (year)];
  return {
    meta: { asOf: today, mode, cutoffDate: mode === 'realized' ? today : null,
      partial: mode === 'realized' ? today <= `${year}-12-31` : null, available: !reason, reason },
    taxYear: year, filingYear: year + 1, estimate: true,
    taxRulesVersion: rules?.version ?? null, officialSources: rules?.sources ?? [],
    assumptions: assumptionsOf(mode),
  };
}

/** irpf_simular: baseline, cenários e comparação entre métodos. Não grava nem consulta a rede. */
async function irpfSimulate(sources, args) {
  checkScenarios(args);
  const year = Number(args.ano);
  const mode = args.mode ?? 'projected';
  const { base, reason } = await loadBase(sources, year, mode);
  const header = headerOf({ year, mode, today: sources.today(), reason });
  if (!base) {
    const unavailable = { available: false, reason };
    return { ...header, baseline: unavailable, coverageByIncomeType: null,
      scenarios: args.scenarios.map((/** @type {any} */ s) => ({ id: s.id, label: s.label,
        filingMethod: s.filingMethod ?? 'legal_deductions', ...unavailable })) };
  }
  const baseline = evaluate(factsOf(base.adjustment), base.rules, 'legal_deductions');
  return { ...header,
    baseline: resultOut(baseline, exclusiveTaxation(base.adjustment, base.slips)),
    scenarios: args.scenarios.map((/** @type {any} */ s) => scenarioOut(s, base)),
    coverageByIncomeType: coverageOut(base) };
}

module.exports = { irpfSimulate, INPUT };
