'use strict';
// @ts-check
//
// Números do holerite que importam ao IRPF e ao cenário da Projeção. Helper
// interno de `actual/`: `irpf.js` (ajuste anual) e `cenario-folha.js` (payload
// da folha) importam daqui, sem ampliar a API pública da facade
// (`actual/index.js`).

const { DEPENDENT_MONTHLY } = require('../lib/irpf-monthly.js');

const INSS_RE = /\bINSS\b|PREVID[^ ]* SOCIAL/i;
const IRRF_RE = /\bIRRF\b|\bIR\b|IMPOSTO DE RENDA/i;

/** @param {import('./holerite.js').Payslip} p @param {(r: import('./holerite.js').Rubric) => boolean} test */
const sumRubrics = (p, test) => p.rubricas.filter(test).reduce((s, r) => s + r.valor, 0);

/** Descontos de compensação sem vencimento de compensação de mesmo valor no próprio holerite:
 * são os que abatem um adiantamento importado como folha própria. Os pares internos (reav./adiant.
 * de férias, ambos compensacao) já tiveram o rendimento excluído e não podem ser subtraídos de novo.
 * @param {import('./holerite.js').Payslip} p */
function externalCompensations(p) {
  const discounts = p.rubricas.filter(r => r.tipo === 'desconto' && r.natureza === 'compensacao');
  const used = new Set();
  for (const earning of p.rubricas.filter(r => r.tipo === 'vencimento' && r.natureza === 'compensacao' && r.valor > 0)) {
    const match = discounts.find(r => !used.has(r.codigo) && r.valor === earning.valor);
    if (match) used.add(match.codigo);
  }
  return discounts.filter(r => !used.has(r.codigo)).map(r => r.valor);
}

const FERIAS_RE = /F[EÉ]RIAS/i;
const VACATION_OFFSET_RE = /\bDESC(?:ONTO)?\b|ADIANT|ANTECIP/i;
/** Restituição de IRRF paga como vencimento ("Rest. IRRF Retido"): é imposto que volta, não salário. */
const IRRF_REFUND_RE = /\b(REST(ITUI\S*)?|DEVOL\S*|ESTORNO)(?![A-Z]).*(\bIRRF\b|\bIR\b|IMPOSTO DE RENDA)/i;
/** 13º e PLR: tributação exclusiva na fonte, nunca compõem a base de outro pagamento. */
const EXCLUSIVE_TYPES = ['decimoTerceiro', 'plr'];
// Previdência complementar que o empregador não abate da base mensal do IRRF (plano individual/família):
// só entra no ajuste anual, dentro do teto de 12%. As demais contribuições saem da base impressa.
const PENSION_OUTSIDE_BASE_RE = /\bPGBL\b|\bVGBL\b|\bFAPI\b|FAM[IÍ]LIA|VOLUNT[AÁ]RI/i;
/** Diferença tolerada entre a base impressa e a calculada, em centavos (arredondamento). */
const BASE_TOLERANCE = 1;

/** Previdência que o holerite abate da base mensal do IRRF (a de fora só reduz o líquido).
 * @param {import('./holerite.js').Rubric} r */
const pensionInBase = r => !PENSION_OUTSIDE_BASE_RE.test(r.descricao);

/** Previdência descontada no holerite que fica fora da base mensal do IRRF.
 * @param {import('./holerite.js').Payslip} p */
function pensionOutsideBase(p) {
  return sumRubrics(p, r => r.tipo === 'desconto' && r.natureza === 'previdencia' && !pensionInBase(r));
}

/** Participação/coparticipação em plano de saúde descontada em folha: o empregador a abate da base
 * mensal do IRRF, mas ela não é dedução legal no ajuste anual.
 * @param {import('./holerite.js').Rubric} r */
const healthInBase = r => r.tipo === 'desconto' && r.natureza === 'saude';

/** Números do holerite que importam ao IRPF. @param {import('./holerite.js').Payslip} p */
function figures(p) {
  const refunded = (/** @type {import('./holerite.js').Rubric} */ r) => r.tipo === 'vencimento' && r.natureza !== 'compensacao' && IRRF_REFUND_RE.test(r.descricao);
  const taxable = (/** @type {import('./holerite.js').Rubric} */ r) => r.tipo === 'vencimento' && r.natureza !== 'compensacao' && r.natureza !== 'isento' && !refunded(r);
  const earnings = sumRubrics(p, taxable);
  const tax = (/** @type {RegExp} */ re) => sumRubrics(p, r => r.tipo === 'desconto' && r.natureza === 'imposto' && re.test(r.descricao));
  const inss = tax(INSS_RE);
  const irrf = tax(IRRF_RE);
  const pensionRubrics = p.rubricas.filter(r => r.tipo === 'desconto' && r.natureza === 'previdencia');
  const pension = pensionRubrics.reduce((s, r) => s + r.valor, 0);
  // abatida na base mensal: a previdência que o holerite deduz antes do IRRF
  const pensionDeducted = pensionRubrics.filter(pensionInBase).reduce((s, r) => s + r.valor, 0);
  const healthRubrics = p.rubricas.filter(healthInBase);
  const healthDeducted = healthRubrics.reduce((s, r) => s + r.valor, 0);
  const dependents = p.dependentesIrrf ?? 0;
  const deps = dependents * DEPENDENT_MONTHLY;
  const printed = p.tipo === 'mensal' ? p.baseIrrf : null;
  // A base do mensal não traz as rubricas de férias (têm base própria): ficam fora da conta própria.
  const monthlyEarnings = sumRubrics(p, r => taxable(r) && !FERIAS_RE.test(r.descricao));
  const monthlyPension = pensionRubrics.filter(r => pensionInBase(r) && !FERIAS_RE.test(r.descricao)).reduce((s, r) => s + r.valor, 0);
  // a participação em plano de saúde sai da base mensal como a previdência; as rubricas de férias
  // (base própria) ficam fora da comparação, como na previdência
  const monthlyHealth = healthRubrics.filter(r => !FERIAS_RE.test(r.descricao)).reduce((s, r) => s + r.valor, 0);
  const computedBase = monthlyEarnings - inss - monthlyPension - monthlyHealth - deps;
  // INSS e IRRF do mensal com férias cobrem as duas bases: sem como separar, não há o que comparar
  const comparable = printed != null && p.baseIrrfFerias == null;
  const diverges = comparable && Math.abs(printed - computedBase) > BASE_TOLERANCE;
  // base impressa manda: rubrica isenta já está fora dela, a previdência fora da base nunca saiu dela
  // e a participação em plano de saúde sai da base mensal mas não do rendimento tributável do ano
  const income = printed == null ? earnings : printed + inss + pensionDeducted + healthDeducted + deps;
  return { earnings, externalOffsets: externalCompensations(p), income, healthDeducted, inss, irrf, pension, pensionDeducted,
    dependents, printed, computedBase, diverges, irrfRefund: sumRubrics(p, refunded) };
}

/** Chave do pagamento: a data de disponibilidade; sem ela (ou no 13º e na PLR) o holerite fica sozinho.
 * @param {import('./holerite.js').Payslip} p */
const paymentKey = p => p.disponibilidade && !EXCLUSIVE_TYPES.includes(p.tipo)
  ? p.disponibilidade : `${p.competencia}:${p.tipo}:${p.parcela ?? ''}`;

/** @typedef {ReturnType<typeof figures> & {composition: 'consolidada'|'ambigua'|null,
 *   ambiguity: {printed: number, computedOwn: number, computedAll: number}|null}} PaymentFigures */

/** Compõe os holerites de um mesmo pagamento. A base impressa no mensal é consolidada quando fecha (a menos de
 * 1 centavo) com a soma dos holerites da data; aí cada um vale o tributável das próprias rubricas, e não o
 * reconstruído da base. Quando não fecha nem sozinha nem somada, vale também o das rubricas e a ambiguidade
 * é devolvida para ser mostrada.
 * @param {import('./holerite.js').Payslip[]} slips @returns {PaymentFigures[]} */
function composePayment(slips) {
  const parts = slips.map(figures);
  /** @type {PaymentFigures[]} */
  const asPrinted = parts.map(f => ({ ...f, composition: null, ambiguity: null }));
  const closes = (/** @type {number} */ printed, /** @type {number} */ value) => Math.abs(printed - value) <= BASE_TOLERANCE;
  const holder = parts.find(f => f.printed != null && !closes(f.printed, f.computedBase));
  if (!holder || parts.length < 2) return asPrinted;
  const printed = /** @type {number} */ (holder.printed);
  const dependentsDeduction = Math.max(0, ...parts.map(f => f.dependents)) * DEPENDENT_MONTHLY;
  const total = (/** @type {ReturnType<typeof figures>[]} */ list, /** @type {(f: ReturnType<typeof figures>) => number} */ pick) =>
    list.reduce((s, f) => s + pick(f), 0) - dependentsDeduction;
  // sem o recibo de férias (base própria) e, na outra forma, com todas as rubricas de todos
  const withoutVacation = total(parts.filter((_, i) => slips[i].tipo !== 'ferias'), f => f.computedBase + f.dependents * DEPENDENT_MONTHLY);
  const everything = total(parts, f => f.earnings - f.inss - f.pensionDeducted - f.healthDeducted);
  const consolidated = closes(printed, withoutVacation) || closes(printed, everything);
  // recibo de férias (base própria) e companhia sem rendimento nem dedução não mudam a base: segue valendo a conferência do mensal sozinho
  const matters = parts.some((f, i) => f !== holder && slips[i].tipo !== 'ferias' && f.earnings + f.inss + f.pensionDeducted + f.healthDeducted > 0);
  if (!consolidated && !matters) return asPrinted;
  const composition = consolidated ? 'consolidada' : 'ambigua';
  const ambiguity = { printed, computedOwn: holder.computedBase, computedAll: withoutVacation };
  return parts.map(f => ({ ...f, income: f.earnings, diverges: false, composition,
    ambiguity: !consolidated && f === holder ? ambiguity : null }));
}

/** Composição dos rendimentos por data de pagamento usada no ajuste anual, na Projeção e no MCP.
 * @param {import('./holerite.js').Payslip[]} slips
 * @returns {Map<import('./holerite.js').Payslip, PaymentFigures>} */
function figuresByPayment(slips) {
  /** @type {Map<string, import('./holerite.js').Payslip[]>} */ const payments = new Map();
  for (const slip of slips) payments.set(paymentKey(slip), [...(payments.get(paymentKey(slip)) ?? []), slip]);
  return new Map([...payments.values()].flatMap(list => composePayment(list)
    .map((f, i) => /** @type {[import('./holerite.js').Payslip, PaymentFigures]} */ ([list[i], f]))));
}

/** @param {import('./holerite.js').Payslip} p */
function hasVacationSettlement(p) {
  return p.tipo === 'mensal' && (p.baseIrrfFerias != null || p.rubricas.some(r =>
    FERIAS_RE.test(r.descricao) && (r.natureza === 'compensacao' ||
      r.tipo === 'desconto' && (r.natureza === 'imposto' && IRRF_RE.test(r.descricao) || VACATION_OFFSET_RE.test(r.descricao)))));
}

/** Isola a folha salarial e o acréscimo de férias reapurado no mensal.
 * @param {import('./holerite.js').Payslip} p @param {number} advance */
function vacationSettlementParts(p, advance) {
  const vacation = p.rubricas.filter(r => FERIAS_RE.test(r.descricao));
  // Reavaliações legadas sem classificação confirmada podem duplicar o recibo.
  if (vacation.some(r => r.tipo === 'vencimento' && /REAV|ADIANT|ANTECIP/i.test(r.descricao) && r.natureza !== 'compensacao')) return null;
  const rubricas = vacation.map(r => r.tipo === 'desconto' && r.natureza === 'outro' && VACATION_OFFSET_RE.test(r.descricao)
    ? { ...r, natureza: /** @type {const} */ ('compensacao') } : r);
  const f = figures({ ...p, rubricas });
  const offset = f.externalOffsets.reduce((total, value) => total + value, 0);
  if (offset && (offset !== advance || offset > f.earnings)) return null;
  const salary = figures({ ...p, rubricas: p.rubricas.filter(r => !FERIAS_RE.test(r.descricao)) });
  return { salary, revisedEarnings: advance + f.earnings - offset };
}

module.exports = { INSS_RE, IRRF_RE, IRRF_REFUND_RE, externalCompensations, figures, figuresByPayment, paymentKey,
  pensionOutsideBase, EXCLUSIVE_TYPES, BASE_TOLERANCE, hasVacationSettlement, vacationSettlementParts };
