'use strict';
// @ts-check
//
// IRPF: IRRF e INSS mensais e estimativa do ajuste anual pelos holerites (modelo COMPLETO de deduções).
// É uma estimativa, não substitui a declaração. Tudo em centavos inteiros; arredondamento ao centavo
// (meio para cima) sobre o produto base × alíquota.
//
// As tabelas e o cálculo mensal moram em `lib/irpf-monthly.js` (UMD): o servidor
// e o cenário da Projeção usam a MESMA função para converter bruto em líquido.
// Aqui fica o ajuste anual, que só o servidor roda. A composição dos holerites pagos na mesma data (base
// consolidada) está em `holerite-figures.js`; as regras, em `mcp/75-holerite-detalhe.md`.
//
// Tabelas anuais: publicadas pela Receita Federal para o ajuste, e não são a mensal × 12.
//  - Exercício 2026 (ano-calendário 2025):
//    https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas/2025
//  - Exercício 2027 (ano-calendário 2026):
//    https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas/2026
//    A de 2026 difere da mensal × 12 apenas no arredondamento de centavos da publicação oficial.
//  - Previdência complementar (PGBL) dedutível até 12% dos rendimentos tributáveis do ano
//    (Lei 9.250/1995, art. 11).
//  - Limite anual de dedução com instrução por pessoa (titular e cada dependente): `EDUCATION_LIMIT`.
// 13º e PLR têm tributação exclusiva na fonte: ficam fora do ajuste e são mostrados à parte.
// Anos sem tabela própria usam a mais próxima (`approximateTable`).

const holerite = require('./holerite.js');
const monthly = require('../lib/irpf-monthly.js');
const { figures, figuresByPayment, EXCLUSIVE_TYPES } = require('./holerite-figures.js');

const {
  TABLES, DEPENDENT_YEARLY, EDUCATION_LIMIT, PENSION_LIMIT_PERCENT,
  tableYear, bracketTax, reductionFor, monthlyInss, monthlyIrrf, monthlyTax,
} = monthly;

// ─── Ajuste anual ─────────────────────────────────────────────────────────────

// `outro` entra pela natureza das rubricas (isento e restituição de IRRF já ficam fora em `figures`).
const AJUSTE_TYPES = ['mensal', 'ferias', 'adiantamento', 'outro'];
// Folhas avulsas que um desconto de compensação de outra folha pode estar abatendo.
const OFFSETTABLE_TYPES = ['adiantamento', 'outro'];

/** @typedef {{month: string, projected: boolean, income: number, inss: number, pension: number, irrf: number}} MonthLine */
/** @typedef {{line: MonthLine, divergence: {month: string, printed: number, computed: number}|null, advances: number[], compensations: number[]}} MonthEntry */

/** @typedef {import('./holerite-figures.js').PaymentFigures} PaymentFigures */

/** IRRF de um mês recorrente pelo último mensal. Com base consolidada, o retido impresso inclui a parte dos
 * outros holerites da data: vale a tabela mensal sobre a base individual do mensal.
 * @param {string} month @param {PaymentFigures} f */
function recurringIrrf(month, f) {
  if (f.composition !== 'consolidada') return f.irrf;
  return monthlyIrrf({ month, taxable: f.income, inss: f.inss, pension: f.pensionDeducted,
    dependents: f.dependents, other: f.healthDeducted }).irrf;
}

/** Linha do mês para o ajuste, ou a projeção pelo último mensal (`project`).
 * @param {string} month @param {import('./holerite.js').Payslip[]} slips
 * @param {{template: PaymentFigures|null, project: boolean,
 *   of: (p: import('./holerite.js').Payslip) => PaymentFigures}} source
 * @returns {MonthEntry|null} */
function monthLine(month, slips, { template, project, of }) {
  const own = slips.filter(p => AJUSTE_TYPES.includes(p.tipo));
  const real = own.some(p => p.tipo === 'mensal');
  const ownParts = own.map(of);
  const parts = [...ownParts];
  let advancesAbsorbed = false;
  if (!real && (!template || !project)) {
    return own.length ? { line: sumLine(month, project, parts), divergence: null, ...explainedSums(own, ownParts) } : null;
  }
  if (!real) {
    // Sem mensal importado, o template representa o salário do mês inteiro; os adiantamentos já estão em
    // `parts` como renda real do mês. Descontá-los do template conta o salário uma vez, mesmo quando o
    // mensal (e o seu desconto de compensação) ainda não chegou.
    const advances = own.reduce((s, p, i) => p.tipo === 'adiantamento' ? s + ownParts[i].income : s, 0);
    parts.unshift({ ...template, income: Math.max(0, template.income - advances), irrf: recurringIrrf(month, template) });
    advancesAbsorbed = true;
  }
  const mensal = own.find(p => p.tipo === 'mensal');
  const f = mensal && of(mensal);
  const divergence = f && f.diverges ? { month, printed: /** @type {number} */ (f.printed), computed: f.computedBase } : null;
  return { line: sumLine(month, !real, parts), divergence, ...explainedSums(own, ownParts, advancesAbsorbed) };
}

/** Adiantamentos reais do mês (rendimento) e descontos de compensação que abatem outra folha.
 * A projeção pelo template não entra: ela repete o mensal e não traz adiantamento. Na projeção do mês,
 * porém, o adiantamento já foi descontado do template: ele não volta para a conciliação anual, senão
 * seria abatido duas vezes (uma pela projeção, outra por um desconto de compensação de qualquer mês).
 * @param {import('./holerite.js').Payslip[]} own @param {ReturnType<typeof figures>[]} parts
 * @param {boolean} [advancesAbsorbed] o mês foi projetado pelo template e descontou os seus adiantamentos */
function explainedSums(own, parts, advancesAbsorbed = false) {
  return {
    advances: own.flatMap((p, i) => OFFSETTABLE_TYPES.includes(p.tipo) && !(advancesAbsorbed && p.tipo === 'adiantamento')
      ? [parts[i].income] : []),
    compensations: parts.flatMap(f => f.externalOffsets),
  };
}

/** @param {string} month @param {boolean} projected @param {ReturnType<typeof figures>[]} parts @returns {MonthLine} */
function sumLine(month, projected, parts) {
  const add = (/** @type {'income'|'inss'|'pension'|'irrf'} */ k) => parts.reduce((s, f) => s + f[k], 0);
  return { month, projected, income: add('income'), inss: add('inss'), pension: add('pension'), irrf: add('irrf') };
}

/** 13º ou PLR do ano: bruto tributável e IRRF retido. O desconto de compensação só abate o bruto
 * quando a 1ª parcela correspondente está incluída no mesmo ano; sem ela, o bruto é o do holerite final.
 * @param {import('./holerite.js').Payslip[]} slips */
function exclusiveTotals(slips) {
  const parts = slips.map(figures);
  const firsts = slips.flatMap((p, i) => p.parcela === 1 ? [parts[i].earnings] : []);
  const used = new Set();
  let abated = 0;
  for (const f of parts) {
    for (const value of f.externalOffsets) {
      const match = firsts.findIndex((earning, i) => !used.has(i) && earning === value);
      if (match < 0) continue;
      used.add(match);
      abated += value;
    }
  }
  return {
    gross: parts.reduce((s, f) => s + f.earnings, 0) - abated,
    inss: parts.reduce((s, f) => s + f.inss, 0),
    withheld: parts.reduce((s, f) => s + f.irrf, 0),
    projected: false,
  };
}

/** 13º projetado: o último mensal tributado como folha de dezembro. @param {number} year @param {ReturnType<typeof figures>} f */
function projectedThirteenth(year, f) {
  const month = `${year}-12`;
  // A projeção do 13º é um cenário mensal: mesmo cálculo (INSS + IRRF) da função reutilizável.
  const { inss, irrf } = monthlyTax({ month, gross: f.income, dependents: f.dependents });
  return { gross: f.income, inss, withheld: irrf, projected: true };
}

/** @typedef {{outrasRendas?: number, irrfOutrasRendas?: number, despesasMedicas?: number, educacao?: number|number[], dependentes?: number|null}} Manual */

/** Abate cada adiantamento do ano do desconto de compensação de mesmo valor lançado em outra folha.
 * Devolve o total conciliado; descontos internos de férias já foram excluídos por `externalCompensations`.
 * @param {MonthEntry[]} entries */
function reconcileAdvances(entries) {
  const pending = entries.flatMap(e => e.compensations.map(value => ({ value, used: false })));
  let total = 0;
  for (const amount of entries.flatMap(e => e.advances)) {
    const match = pending.find(p => !p.used && p.value === amount);
    if (!match) continue;
    match.used = true;
    total += amount;
  }
  return total;
}

/** Soma a instrução limitada por pessoa (titular e cada dependente). Dado antigo é total do titular.
 * @param {number|number[]|undefined} value @param {number} dependents */
function educationDeduction(value, dependents) {
  const people = Array.isArray(value) ? value : [value ?? 0];
  return people.slice(0, 1 + dependents).reduce((sum, cents) => sum + Math.min(Math.max(0, cents), EDUCATION_LIMIT), 0);
}

/** O que ficou fora do ajuste e por quê: folha de rescisão (regras próprias) e restituição de IRRF paga como
 * vencimento (não é rendimento; o retido não é alterado). @param {import('./holerite.js').Payslip[]} slips */
function leftOut(slips) {
  return slips.filter(p => !EXCLUSIVE_TYPES.includes(p.tipo)).flatMap(p => {
    const { earnings, irrfRefund } = figures(p);
    const item = { type: p.tipo, month: p.competencia };
    if (!AJUSTE_TYPES.includes(p.tipo)) return [{ ...item, reason: 'rescisao', value: earnings }];
    return irrfRefund > 0 ? [{ ...item, reason: 'restituicaoIrrf', value: irrfRefund }] : [];
  });
}

/** @typedef {typeof TABLES[2025]} YearRules */
/** @typedef {'legal_deductions'|'simplified'} FilingMethod */
/** Valores anuais em centavos; `dependents` é a quantidade. `education` já vem limitada por pessoa.
 * @typedef {{income: number, inss: number, pensionPaid: number, dependents: number, medical: number,
 *   education: number, withheld: number}} AnnualFacts */

/** Deduções legais, com a previdência complementar limitada a 12% dos rendimentos.
 * @param {AnnualFacts} facts */
function legalDeductions({ income, inss, pensionPaid, dependents, medical, education }) {
  const limit = Math.floor(income * PENSION_LIMIT_PERCENT / 100);
  const deductible = Math.min(pensionPaid, limit);
  const deductions = {
    inss,
    pension: { paid: pensionPaid, limit, deductible, excess: pensionPaid - deductible },
    dependents: dependents * DEPENDENT_YEARLY,
    medical,
    education,
    total: 0,
  };
  deductions.total = inss + deductible + deductions.dependents + medical + education;
  return deductions;
}

/** Imposto e acerto sobre um total de deduções. O redutor usa os rendimentos tributáveis nos dois métodos.
 * @param {AnnualFacts} facts @param {YearRules} rules @param {number} deducted */
function settle({ income, withheld }, rules, deducted) {
  const base = Math.max(0, income - deducted);
  const tax = bracketTax(base, rules.yearly);
  const reducer = reductionFor(tax, income, rules.reduction?.yearly ?? null);
  const due = tax - reducer;
  return { income, base, tax, reducer, due, withheld, balance: due - withheld };
}

/** Apuração anual pelo método pedido. O desconto simplificado substitui todas as deduções legais.
 * `deductions` vem no método das deduções legais e `discount`, no simplificado.
 * @param {AnnualFacts} facts @param {YearRules} rules @param {FilingMethod} method
 * @returns {ReturnType<typeof settle> & {method: FilingMethod,
 *   deductions: ReturnType<typeof legalDeductions>|null, discount: number|null}} */
function assessAnnual(facts, rules, method) {
  if (method === 'simplified') {
    const { permille, limit } = rules.simplified;
    const discount = Math.min(Math.round(facts.income * permille / 1000), limit);
    return { method, deductions: null, discount, ...settle(facts, rules, discount) };
  }
  const deductions = legalDeductions(facts);
  return { method, deductions, discount: null, ...settle(facts, rules, deductions.total) };
}

/**
 * Estimativa do ajuste anual do ano-calendário a partir dos holerites (todos os tipos). `null` sem holerite no ano.
 * Rendimentos = mensal + férias + adiantamento e `outro` conciliados com o desconto de compensação (+ outras
 * rendas manuais), compostos por data de pagamento (`figuresByPayment`); 13º e PLR ficam em `exclusive`. `balance` > 0: imposto a pagar; < 0: a restituir.
 * `project: false` usa só as folhas do documento, sem mês nem 13º projetado.
 * @param {{doc: import('./holerite.js').PayslipDocument, year: number, manual?: Manual, project?: boolean}} input
 */
function annualAdjustment({ doc, year, manual = {}, project = true }) {
  const slips = holerite.payslipsOfYear(doc, year);
  if (!slips.length) return null;
  const { year: tYear, approximate } = tableYear(year);
  const table = TABLES[/** @type {2025|2026} */ (tYear)];
  const template = holerite.latestMonthly({ ...doc, holerites: Object.fromEntries(Object.entries(doc.holerites)
    .filter(([, p]) => p.competencia <= `${year}-12`)) });
  const composed = figuresByPayment(Object.values(doc.holerites));
  const of = (/** @type {import('./holerite.js').Payslip} */ p) => /** @type {PaymentFigures} */ (composed.get(p));
  const source = { template: template ? of(template) : null, project, of };

  const entries = [];
  const divergences = [];
  for (let m = 1; m <= 12; m++) {
    const month = `${year}-${String(m).padStart(2, '0')}`;
    const entry = monthLine(month, slips.filter(p => p.competencia === month), source);
    if (!entry) continue;
    entries.push(entry);
    if (entry.divergence) divergences.push(entry.divergence);
  }
  const lines = entries.map(e => e.line);
  const sum = (/** @type {'income'|'inss'|'pension'|'irrf'} */ k) => lines.reduce((s, l) => s + l[k], 0);
  const reconciledAdvances = reconcileAdvances(entries);

  const thirteenthSlips = slips.filter(p => p.tipo === 'decimoTerceiro');
  const thirteenth = thirteenthSlips.length ? exclusiveTotals(thirteenthSlips)
    : (project && source.template ? projectedThirteenth(year, source.template) : null);
  const plr = exclusiveTotals(slips.filter(p => p.tipo === 'plr'));

  const mensalDeps = [...slips].reverse().find(p => p.tipo === 'mensal')?.dependentesIrrf ?? template?.dependentesIrrf ?? 0;
  const dependents = manual.dependentes ?? mensalDeps;
  const income = sum('income') - reconciledAdvances + (manual.outrasRendas ?? 0);
  // A participação em plano de saúde descontada em folha (`saude`) fica fora: o lançamento manual
  // de despesas médicas já pode conter o mesmo gasto, e somá-la contaria duas vezes.
  const assessed = assessAnnual({ income, inss: sum('inss'), pensionPaid: sum('pension'), dependents,
    medical: manual.despesasMedicas ?? 0, education: educationDeduction(manual.educacao, dependents),
    withheld: sum('irrf') + (manual.irrfOutrasRendas ?? 0) }, table, 'legal_deductions');
  const { base, tax, reducer, due, withheld, balance } = assessed;
  const deductions = /** @type {ReturnType<typeof legalDeductions>} */ (assessed.deductions);
  const ignored = leftOut(slips);
  const ambiguities = slips.flatMap(p => { const { ambiguity } = of(p); return ambiguity ? [{ month: p.competencia, ...ambiguity }] : []; });
  return {
    year, tableYear: tYear, approximateTable: approximate,
    income, deductions, dependents, base, tax, reducer, due, withheld, balance,
    months: { real: lines.filter(l => !l.projected).length, projected: lines.filter(l => l.projected).length, list: lines },
    exclusive: { thirteenth, plr },
    divergences, ambiguities, ignored,
    ignoredTypes: [...new Set(ignored.filter(i => i.reason === 'rescisao').map(i => i.type))],
  };
}

module.exports = { monthlyInss, monthlyIrrf, monthlyTax, annualAdjustment, assessAnnual };
