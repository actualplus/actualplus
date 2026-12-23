'use strict';
// @ts-check
// Ferramentas MCP `holerite_detalhe` e `irpf` (somente leitura). Leem o documento de holerites e os
// campos manuais do IRPF pelas fontes (`sources.payslips`, `sources.irpfManual`) e reaproveitam
// `actual/irpf.js` e `lib/irpf-monthly.js`: aqui não há cálculo de imposto novo, só montagem e
// conversão de centavos em reais.

const T = require('./ferramentas/comum.js');
const holerite = require('../actual/holerite.js');
const { figures, figuresByPayment, paymentKey, pensionOutsideBase, EXCLUSIVE_TYPES,
  BASE_TOLERANCE, hasVacationSettlement, vacationSettlementParts } = require('../actual/holerite-figures.js');
const { annualAdjustment } = require('../actual/irpf.js');
const monthly = require('../lib/irpf-monthly.js');

const BASE_FIELDS = ['totalVencimentos', 'totalDescontos', 'liquido', 'baseIrrf', 'baseIrrfFerias', 'baseInss', 'baseFgts', 'basePrevidencia',
  'fgtsRecolher'];

const sum = (/** @type {any[]} */ list, /** @type {(item: any) => number} */ pick) => list.reduce((total, item) => total + pick(item), 0);

/** Soma em centavos de campos que podem ser null; `null` quando nenhum veio. @param {(number|null|undefined)[]} values */
function sumOptional(values) {
  const present = values.filter(value => Number.isFinite(value));
  return present.length ? sum(present, value => value) : null;
}

/** @param {import('../actual/holerite.js').Rubric} rubric */
const rubricOut = rubric => ({ codigo: rubric.codigo, descricao: rubric.descricao, referencia: rubric.referencia ?? null,
  tipo: rubric.tipo, natureza: rubric.natureza, valor: T.reais(rubric.valor) });

/** @param {import('../actual/holerite.js').Payslip} slip */
function slipOut(slip) {
  /** @type {Record<string, any>} */ const bases = {};
  for (const field of BASE_FIELDS) bases[field] = T.reais(/** @type {any} */ (slip)[field]);
  return { competencia: slip.competencia, tipo: slip.tipo, parcela: slip.parcela ?? null, ...bases,
    aliquotaIrrf: slip.aliquotaIrrf ?? null, dependentesIrrf: slip.dependentesIrrf ?? null,
    disponibilidade: slip.disponibilidade ?? null, rubricas: slip.rubricas.map(rubricOut) };
}

// ─── Regime de caixa: holerites pagos na mesma data somam a base do mês ──────────────────────────

/** Imposto do mês de um conjunto de holerites pagos juntos, pela função mensal do ajuste.
 * @param {import('../actual/holerite.js').Payslip[]} slips @param {string} month */
function groupTax(slips, month) {
  const composed = figuresByPayment(slips);
  const parts = slips.map(slip => ({ slip, fig: /** @type {import('../actual/holerite-figures.js').PaymentFigures} */ (composed.get(slip)) }));
  const taxable = sum(parts, part => part.fig.income);
  const inss = sum(parts, part => part.fig.inss);
  const pension = sum(parts, part => part.fig.pension - pensionOutsideBase(part.slip));
  const other = sum(parts, part => part.fig.healthDeducted);
  const dependents = Math.max(0, ...parts.map(part => part.fig.dependents));
  const result = monthly.monthlyIrrf({ month, taxable, inss, pension, dependents, other });
  return { taxable, inss, pension, other, dependents,
    composition: parts[0]?.fig.composition ?? null, printed: parts.find(part => part.fig.ambiguity)?.fig.ambiguity?.printed ?? null,
    ...result };
}

/** Agrupa por data de disponibilidade (mês do crédito); sem data, cada holerite fica sozinho. 13º e PLR
 * têm tributação exclusiva na fonte e nunca entram na base do mês.
 * @param {import('../actual/holerite.js').Payslip[]} slips */
function cashGroups(slips) {
  /** @type {Map<string, import('../actual/holerite.js').Payslip[]>} */ const groups = new Map();
  for (const slip of slips) {
    const key = paymentKey(slip);
    groups.set(key, [...(groups.get(key) ?? []), slip]);
  }
  return [...groups.entries()].map(([key, list]) => {
    const exclusive = EXCLUSIVE_TYPES.includes(list[0].tipo);
    const date = exclusive ? null : (list[0].disponibilidade ?? null);
    return { date, month: date ? date.slice(0, 7) : list[0].competencia, exclusive, slips: list, key };
  });
}

// ─── holerite_detalhe ────────────────────────────────────────────────────────────────────────────

/** @param {import('../actual/holerite.js').Payslip[]} slips @param {string} month */
function monthBaseIrrf(slips, month) {
  const groups = cashGroups(slips).filter(group => !group.exclusive && group.slips.some(slip => slip.competencia === month));
  return groups.length ? sum(groups, group => groupTax(group.slips, group.month).base) : null;
}

/** @param {import('../actual/holerite.js').Payslip[]} slips */
function rubricTotals(slips) {
  /** @type {Map<string, {descricao: string, tipo: string, valor: number}>} */ const byCode = new Map();
  for (const rubric of slips.flatMap(slip => slip.rubricas)) {
    const key = `${rubric.tipo}:${rubric.codigo}`;
    const current = byCode.get(key) ?? { descricao: rubric.descricao, tipo: rubric.tipo, valor: 0 };
    byCode.set(key, { ...current, valor: current.valor + rubric.valor });
  }
  return byCode;
}

/** @param {number|null} current @param {number|null} previous */
const difference = (current, previous) => (current === null && previous === null ? null : T.reais((current ?? 0) - (previous ?? 0)));

/** Valor dos dois meses e diferença, por rubrica (código) e por base. baseIrrfCaixa soma os holerites
 * pagos na mesma data de disponibilidade, como o IRRF é apurado.
 * @param {import('../actual/holerite.js').Payslip[]} all @param {import('../actual/holerite.js').Payslip[]} current
 * @param {import('../actual/holerite.js').Payslip[]} previous @param {string} month @param {string} other */
function comparison(all, current, previous, month, other) {
  const now = rubricTotals(current);
  const before = rubricTotals(previous);
  const rubricas = [...new Set([...now.keys(), ...before.keys()])].sort().map(key => {
    const a = now.get(key);
    const b = before.get(key);
    const valorAtual = a ? a.valor : null;
    const valorAnterior = b ? b.valor : null;
    return { codigo: key.slice(key.indexOf(':') + 1), descricao: (a ?? b)?.descricao ?? '', tipo: (a ?? b)?.tipo ?? '',
      atual: T.reais(valorAtual ?? NaN), anterior: T.reais(valorAnterior ?? NaN), diferenca: difference(valorAtual, valorAnterior) };
  });
  const baseRow = (/** @type {string} */ name, /** @type {number|null} */ a, /** @type {number|null} */ b) =>
    ({ base: name, atual: T.reais(a ?? NaN), anterior: T.reais(b ?? NaN), diferenca: difference(a, b) });
  const bases = [
    ...BASE_FIELDS.map(field => baseRow(field, sumOptional(current.map(slip => /** @type {any} */ (slip)[field])),
      sumOptional(previous.map(slip => /** @type {any} */ (slip)[field])))),
    baseRow('baseIrrfCaixa', monthBaseIrrf(all, month), monthBaseIrrf(all, other)),
  ];
  return { mes: month, compararCom: other, rubricas, bases };
}

/** holerite_detalhe: totais, bases e rubricas dos holerites da competência. */
async function payslipDetail(sources, args) {
  const doc = await sources.payslips();
  const select = (/** @type {string} */ month) => holerite.payslipsOfMonth(doc, month).filter(slip => !args.tipo || slip.tipo === args.tipo);
  const current = select(args.mes);
  const all = Object.values(doc.holerites);
  return { mes: args.mes, ...(args.tipo ? { tipo: args.tipo } : {}), found: current.length > 0, holerites: current.map(slipOut),
    ...(args.compararCom ? { comparacao: comparison(all, current, select(args.compararCom), args.mes, args.compararCom) } : {}) };
}

// ─── irpf ────────────────────────────────────────────────────────────────────────────────────────

/** @param {any} manual */
function manualOut(manual) {
  if (!manual) return null;
  return { outrasRendas: T.reais(manual.outrasRendas), irrfOutrasRendas: T.reais(manual.irrfOutrasRendas),
    despesasMedicas: T.reais(manual.despesasMedicas), educacao: manual.educacao.map(T.reais), dependentes: manual.dependentes };
}

/** @param {ReturnType<typeof annualAdjustment>} adjustment */
function adjustmentOut(adjustment) {
  if (!adjustment) return null;
  const { deductions: d, exclusive } = adjustment;
  const exclusiveOut = (/** @type {any} */ item) => (item ? { bruto: T.reais(item.gross), inss: T.reais(item.inss),
    irrfRetido: T.reais(item.withheld), projetado: item.projected } : null);
  return {
    tabelaAno: adjustment.tableYear, tabelaAproximada: adjustment.approximateTable,
    rendimentosTributaveis: T.reais(adjustment.income),
    deducoes: { inss: T.reais(d.inss), previdenciaPaga: T.reais(d.pension.paid), previdenciaLimite12: T.reais(d.pension.limit),
      previdenciaDedutivel: T.reais(d.pension.deductible), previdenciaExcedente: T.reais(d.pension.excess),
      dependentes: T.reais(d.dependents), saude: T.reais(d.medical), instrucao: T.reais(d.education), total: T.reais(d.total) },
    dependentes: adjustment.dependents, baseCalculo: T.reais(adjustment.base), impostoTabela: T.reais(adjustment.tax),
    redutorLei15270: T.reais(adjustment.reducer), impostoDevido: T.reais(adjustment.due), irrfRetido: T.reais(adjustment.withheld),
    saldo: T.reais(adjustment.balance), situacao: adjustment.balance < 0 ? 'restituir' : 'pagar',
    meses: { reais: adjustment.months.real, projetados: adjustment.months.projected },
    tributacaoExclusiva: { decimoTerceiro: exclusiveOut(exclusive.thirteenth), plr: exclusiveOut(exclusive.plr) },
    tiposIgnorados: adjustment.ignoredTypes,
    ignorados: adjustment.ignored.map(i => ({ tipo: i.type, mes: i.month, motivo: i.reason, valor: T.reais(i.value) })),
    basesAmbiguas: adjustment.ambiguities.map(a => ({ mes: a.month, baseImpressa: T.reais(a.printed),
      baseSoMensal: T.reais(a.computedOwn), baseTodos: T.reais(a.computedAll) })),
  };
}

/** @typedef {ReturnType<typeof cashGroups>[number]} CashGroup */
/** @typedef {import('../actual/holerite.js').Payslip} Payslip */

/** Usa a base impressa como referência. Deduções sem rubrica identificável ficam em outrasDeducoes.
 * @param {ReturnType<typeof figures>} f @param {string} month @param {number|null} printed */
function taxFromFigures(f, month, printed) {
  const { earnings: taxable, inss, pensionDeducted: pension, dependents, healthDeducted } = f;
  const knownBase = taxable - inss - pension - dependents * monthly.DEPENDENT_MONTHLY - healthDeducted;
  if (printed != null && printed > Math.max(0, knownBase + BASE_TOLERANCE)) return null;
  const other = healthDeducted + (printed == null ? 0 : Math.max(0, knownBase) - printed);
  // O arredondamento pode elevar a base impressa em um centavo.
  return { taxable, inss, pension, other: Math.max(healthDeducted, other), dependents, printed, composition: null,
    ...monthly.monthlyIrrf({ month, taxable, inss, pension, dependents, other }) };
}

/** @param {Payslip} p */
const receiptBase = p => p.baseIrrfFerias ?? p.baseIrrf ?? null;

/** @param {Payslip} p @param {ReturnType<typeof figures>} f */
const hasReceiptBase = (p, f) => receiptBase(p) != null || f.inss + f.pensionDeducted + f.healthDeducted + f.dependents > 0;

/** @param {Payslip} salary @param {Payslip} receipt @param {CashGroup} group */
function vacationComplement(salary, receipt, group) {
  const received = figures(receipt);
  const printed = salary.baseIrrfFerias;
  if (printed == null || !hasReceiptBase(receipt, received)
    || !taxFromFigures(received, receipt.disponibilidade?.slice(0, 7) ?? receipt.competencia, receiptBase(receipt))) return null;
  const parts = vacationSettlementParts(salary, received.earnings);
  if (!parts || parts.revisedEarnings < printed || salary.baseIrrf == null) return null;
  const tax = taxFromFigures(parts.salary, group.month, salary.baseIrrf);
  if (!tax || tax.other - parts.salary.healthDeducted > BASE_TOLERANCE) return null;
  const revised = monthly.monthlyIrrf({ month: group.month, taxable: parts.revisedEarnings, other: parts.revisedEarnings - printed });
  // O valor antecipado é crédito do recibo. O retido do mensal serve para conferir o resultado.
  const complement = revised.irrf - received.irrf;
  return complement < 0 ? null : { ...tax, complement, irrf: tax.irrf + complement };
}

/** @param {CashGroup} group @param {CashGroup[]} groups */
function paymentTax(group, groups) {
  const salary = group.slips.find(hasVacationSettlement);
  if (salary) {
    const receipt = groups.filter(g => g.date && group.date && g.date < group.date)
      .flatMap(g => g.slips)
      .filter(p => p.tipo === 'ferias' && p.competencia === salary.competencia);
    return group.slips.length === 1 && receipt.length === 1 ? vacationComplement(salary, receipt[0], group) : null;
  }
  const receipt = group.slips.find(p => p.tipo === 'ferias');
  if (receipt) {
    const settles = groups.some(g => g.slips.some(p => p.competencia === receipt.competencia && hasVacationSettlement(p)));
    const printed = receiptBase(receipt);
    if (printed != null || settles) {
      const f = figures(receipt);
      return group.slips.length === 1 && hasReceiptBase(receipt, f) ? taxFromFigures(f, group.month, printed) : null;
    }
  }
  return groupTax(group.slips, group.month);
}

/** @param {CashGroup} group @param {CashGroup[]} groups */
function groupOut(group, groups) {
  const parts = group.slips.map(slip => ({ slip, fig: figures(slip) }));
  const holerites = parts.map(({ slip, fig }) => ({ competencia: slip.competencia, tipo: slip.tipo, parcela: slip.parcela ?? null,
    irrfRetido: T.reais(fig.irrf) }));
  const base = { disponibilidade: group.date, mes: group.month, holerites };
  const withheld = T.reais(sum(parts, part => part.fig.irrf));
  if (group.exclusive) return { ...base, tributacaoExclusiva: true, irrfRetido: withheld };
  const tax = paymentTax(group, groups);
  const refund = sum(parts, part => part.fig.irrfRefund);
  const payment = { ...base, tributacaoExclusiva: false, irrfRetido: withheld,
    ...(refund > 0 ? { restituicaoIrrf: T.reais(refund) } : {}) };
  if (!tax) return { ...payment, composicaoBase: 'ferias-compensada', baseIrrf: null, irrfCalculado: null };
  return { ...payment, rendimentosTributaveis: T.reais(tax.taxable), inss: T.reais(tax.inss),
    previdenciaDedutivel: T.reais(tax.pension), outrasDeducoes: T.reais(tax.other), dependentes: tax.dependents,
    deducaoDependentes: T.reais(tax.dependents * monthly.DEPENDENT_MONTHLY), baseIrrf: T.reais(tax.base),
    faixaAliquota: tax.rate / 10, parcelaADeduzir: T.reais(tax.deduction), impostoTabela: T.reais(tax.tax),
    redutorLei15270: T.reais(tax.reducer), irrfCalculado: T.reais(tax.irrf),
    aliquotaEfetiva: tax.taxable > 0 ? Math.round(tax.irrf / tax.taxable * 10000) / 100 : null,
    ...(tax.composition ? { composicaoBase: tax.composition } : {}),
    ...(tax.printed === null ? {} : { baseIrrfImpressa: T.reais(tax.printed) }),
    ...('complement' in tax ? { irrfComplementarFerias: T.reais(tax.complement) } : {}) };
}

/** Líquido de um mês com o bruto tributável informado, pela mesma função do cenário da Projeção.
 * @param {import('../actual/holerite.js').Payslip[]} slips @param {number} year @param {number} gross reais */
function simulation(slips, year, gross) {
  const latest = [...slips].reverse().find(slip => slip.tipo === 'mensal');
  const month = latest ? latest.competencia : `${year}-12`;
  const fig = latest ? figuresByPayment(slips).get(latest) ?? null : null;
  // O cenário converte a partir da base tributável do holerite; aqui o bruto pedido é essa base.
  const result = monthly.monthlyFor({
    month, taxable: Math.round(gross * 100),
    original: fig ? (fig.printed == null ? fig.earnings : fig.income) : 0,
    pension: fig?.pension ?? 0,
    pensionOutside: latest ? pensionOutsideBase(latest) : 0,
    dependents: fig?.dependents ?? 0,
    healthDeducted: fig?.healthDeducted ?? 0,
  });
  return { mes: month, bruto: gross, inss: T.reais(result.inss), previdencia: T.reais(result.pension),
    baseIrrf: T.reais(result.base), impostoTabela: T.reais(result.tax), redutorLei15270: T.reais(result.reducer),
    irrf: T.reais(result.irrf), liquidoEstimado: T.reais(result.net) };
}

/** irpf: estimativa do ajuste anual e do IRRF mensal pelos holerites. Não é a declaração. */
async function irpfEstimate(sources, args) {
  const doc = await sources.payslips();
  const year = Number(args.ano);
  const manual = await sources.irpfManual(year);
  const slips = holerite.payslipsOfYear(doc, year);
  const groups = cashGroups(slips);
  return { ano: year, estimativa: true, camposManuais: manualOut(manual),
    ajusteAnual: adjustmentOut(annualAdjustment({ doc, year, manual: manual ?? {} })),
    pagamentos: groups.map(group => groupOut(group, groups)),
    ...(args.simularBruto === undefined || args.simularBruto === null ? {} : { simulacao: simulation(slips, year, args.simularBruto) }) };
}

module.exports = { payslipDetail, irpfEstimate };
