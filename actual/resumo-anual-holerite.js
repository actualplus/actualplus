'use strict';
// @ts-check

const { fold } = require('../lib/text.js');
const { baseSalary } = require('./holerite-raio-x.js');
const { figures, figuresByPayment, paymentKey, IRRF_REFUND_RE, hasVacationSettlement } = require('./holerite-figures.js');
const { payslipCreditMonth, REGULAR_PAYSLIP_TYPES } = require('./plano.js');
const { PAYSLIP_TYPES } = require('./holerite.js');
const { indicatorsAsOf } = require('./indicadores.js');
const { addMonths } = require('../lib/dates.js');

const BLOCKS = ['imposto', 'previdencia', 'consignado', 'outro'];
const BASE = 'salario base';
const FIXED = /anuenio|bienio|trienio|quinquenio|tempo de servico|\bgratificacao\b|\badicional\b|\bcomplemento salarial\b|\bvencimento (basico|fixo)\b|\b(fix[ao]|permanente|incorporad[ao])\b/;
const TEMPORARY = /substitui|\bsubst\b|\b(eventual|interin\w*|temporari\w*|variavel|extraordinari\w*|noturno|plantao|abono|bonus|premio|plr|retroativ\w*|natalina)\b|horas? extras?|decimo terceiro|13\s*[º°]/;
const EXEMPT = /\b(auxilio|reemb(?:olso)?|ressarcimento|diarias?)\b/;
const isSalaryEarning = rubric => rubric.tipo === 'vencimento' && rubric.natureza === 'provento'
  && !EXEMPT.test(fold(rubric.descricao)) && !IRRF_REFUND_RE.test(rubric.descricao);
const VACATION = /ferias/;

function salaryPoint(slip, recurring) {
  const base = baseSalary(slip);
  if (base == null) return null;
  const components = new Map();
  let reference = true;
  for (const rubric of slip.rubricas) {
    if (!rubric.valor || !isSalaryEarning(rubric)) continue;
    const label = fold(rubric.descricao);
    if (VACATION.test(label)
      || (label !== BASE && !recurring.has(rubric.codigo) && (TEMPORARY.test(label) || !FIXED.test(label)))) {
      reference = false;
      continue;
    }
    const key = label === BASE ? BASE : rubric.codigo;
    const amount = label === BASE ? base : rubric.valor;
    components.set(key, { code: rubric.codigo, name: rubric.descricao, amount });
  }
  if (!components.has(BASE)) return null;
  const gross = [...components.values()].reduce((total, item) => total + item.amount, 0);
  return { slip, components, month: slip.competencia, base, gross, reference };
}

function salaryPoints(slips, year) {
  const prefix = `${year}-`;
  const vacation = slips.filter(slip => slip.tipo === 'ferias');
  const ordinary = slips.filter(slip => {
    const month = slip.competencia;
    return slip.tipo === 'mensal' && (month.startsWith(prefix) || month === `${year - 1}-12`)
      && !hasVacationSettlement(slip)
      && !vacation.some(item => item.competencia === month
        || (item.periodoFruicao?.inicio?.slice(0, 7) <= month && item.periodoFruicao?.fim?.slice(0, 7) >= month));
  });
  const codes = ordinary.filter(slip => slip.competencia.startsWith(prefix))
    .map(slip => slip.rubricas.filter(isSalaryEarning))
    .filter(rubrics => !rubrics.some(rubric => rubric.valor && VACATION.test(fold(rubric.descricao))))
    .map(rubrics => new Set(rubrics.map(rubric => rubric.codigo)));
  const recurring = new Set(codes.length > 1
    ? [...codes[0]].filter(code => codes.every(set => set.has(code))) : []);
  return ordinary.flatMap(slip => {
    const point = salaryPoint(slip, recurring);
    return point ? [point] : [];
  }).sort((a, b) => a.month.localeCompare(b.month));
}

const sumNet = slips => slips.reduce((sum, slip) => sum + slip.liquido, 0);
const zeroBlocks = () => Object.fromEntries(BLOCKS.map(key => [key, 0]));

function deductionsOf(slips) {
  const deductions = zeroBlocks();
  for (const slip of slips) for (const rubric of slip.rubricas) {
    if (rubric.tipo !== 'desconto' || rubric.natureza === 'compensacao') continue;
    const block = BLOCKS.includes(rubric.natureza) ? rubric.natureza : 'outro';
    deductions[block] += rubric.valor;
  }
  return deductions;
}

const publicPoint = point => point ? { month: point.month, base: point.base, gross: point.gross,
  components: [...point.components.values()], deductions: deductionsOf([point.slip]) } : null;

function changesBetween(previous, current) {
  const keys = new Set([...previous.components.keys(), ...current.components.keys()]);
  return [...keys].flatMap(key => {
    const before = previous.components.get(key);
    const after = current.components.get(key);
    const from = before?.amount ?? 0;
    const to = after?.amount ?? 0;
    return from === to ? [] : [{ month: current.month, previousMonth: previous.month,
      component: (after ?? before).name, code: (after ?? before).code, from, to }];
  });
}

function annualBridge(start, finish, slips, reportOf, earliest, end) {
  const from = start?.month ?? null;
  const to = finish?.month ?? null;
  /** @param {string} reason @param {number|null} [gross] */
  const unavailable = (reason, gross = null) => ({ from, to, gross, destinations: null,
    creditAdjustment: null, cash: null, reason });
  if (!start || !finish || from === to) return unavailable('no_salary_comparison');

  const regular = point => slips.filter(slip => REGULAR_PAYSLIP_TYPES.includes(slip.tipo)
    && slip.competencia === point.month);
  const before = regular(start);
  const after = regular(finish);
  const endpoints = [...before, ...after];
  const gross = finish.gross - start.gross;
  const byPayment = figuresByPayment(slips);
  // Uma base consolidada pode incluir outro tipo de folha. Sem o imposto
  // isolado da folha comum, não há como atribuir a diferença a cada destino.
  const sharedTax = group => group.some(slip => byPayment.get(slip)?.composition
    && slips.some(other => !group.includes(other) && paymentKey(other) === paymentKey(slip)));
  if (sharedTax(before) || sharedTax(after)) return unavailable('shared_payroll_tax', gross);

  const matched = endpoints.every(slip => {
    const month = payslipCreditMonth(slip);
    return earliest && month >= earliest && month <= end.slice(0, 7)
      && reportOf(month).paidPayslips.includes(slip);
  });
  if (!matched) return unavailable('unmatched_payroll_credit', gross);
  const cash = sumNet(after) - sumNet(before);
  const oldDeductions = deductionsOf(before);
  const newDeductions = deductionsOf(after);
  const destinations = Object.fromEntries(BLOCKS.map(key => [key, newDeductions[key] - oldDeductions[key]]));
  // Isentos, compensações e outros créditos podem mudar o depósito sem mudar o bruto fixo.
  const creditAdjustment = gross - Object.values(destinations).reduce((a, b) => a + b, 0) - cash;
  destinations.outro += creditAdjustment;
  return { from, to, gross, destinations, creditAdjustment, cash, reason: null };
}

function receivedByType(paid) {
  let refund = 0;
  const byType = PAYSLIP_TYPES.flatMap(type => {
    const items = paid.filter(slip => slip.tipo === type);
    if (!items.length) return [];
    const refunds = items.reduce((total, slip) => total + figures(slip).irrfRefund, 0);
    refund += refunds;
    return [{ type, amount: sumNet(items) - refunds }];
  });
  if (refund) byType.push({ type: 'taxRefund', amount: refund });
  return byType;
}

function realGain({ indicators, asOf, end, start, finish, hasPayslip }) {
  const ipca = indicators?.series?.ipca12;
  const snapshotDate = indicators?.updatedAt?.slice(0, 10);
  const previousMonth = addMonths(`${asOf.slice(0, 7)}-01`, -1).slice(0, 7);
  const history = (ipca?.history ?? []).filter(point => {
    if (point.refDate.slice(0, 7) > end.slice(0, 7)) return false;
    const observedOn = point.firstSeen ?? (point.refDate === ipca.refDate ? ipca.firstSeen : null);
    if (observedOn) return observedOn <= asOf;
    // No histórico legado sem data de leitura, a competência imediatamente anterior
    // pode ainda não ter sido publicada. A data do documento pode comprovar a leitura.
    return (snapshotDate && snapshotDate <= asOf) || point.refDate.slice(0, 7) < previousMonth;
  });
  const latest = indicatorsAsOf({ ...indicators, series: { ipca12: { ...ipca, history } } }, asOf).series.ipca12;
  const ipcaRate = latest?.value != null && latest.value > -100 ? latest.value / 100 : null;
  const reason = !hasPayslip ? 'no_payslip' : !start || !(start.gross > 0) || !finish || start.month === finish.month
    ? 'no_salary_comparison' : ipcaRate == null ? 'no_ipca' : null;
  return { value: reason == null && ipcaRate != null ? finish.gross / start.gross / (1 + ipcaRate) - 1 : null,
    ipcaRate, ipcaMonth: latest?.refDate?.slice(0, 7) ?? null,
    from: start?.month ?? null, to: finish?.month ?? null, reason };
}

/** @param {any} options */
function annualPayroll({ doc, year, end, asOf, indicators, reports, reportOf, earliest }) {
  const prefix = `${year}-`;
  const slips = Object.values(doc?.holerites ?? {}).filter(slip => slip.competencia <= end.slice(0, 7)
    && (!slip.disponibilidade || slip.disponibilidade <= asOf));
  const paid = reports.flatMap(report => report.paidPayslips);
  const hasPayslip = reports.some(report => report.hasPayslip) || slips.some(slip => slip.competencia.startsWith(prefix));
  const points = salaryPoints(slips, year);
  const thisYear = points.filter(point => point.month.startsWith(prefix));
  const start = thisYear.find(point => point.reference);
  const finish = thisYear.findLast(point => point.reference);
  const december = points.find(point => point.month === `${year - 1}-12`);
  const prior = december?.reference ? december : null;
  const comparison = december ? [december, ...thisYear] : thisYear;
  return {
    start: publicPoint(start), finish: publicPoint(finish),
    raises: thisYear.length ? comparison.slice(1).flatMap((point, i) => changesBetween(comparison[i], point)) : null,
    bridge: annualBridge(start, finish, slips, reportOf, earliest, end),
    receivedByType: paid.length ? receivedByType(paid) : null,
    receivedReason: paid.length ? null : hasPayslip ? 'unmatched_payroll_credit' : 'no_payslip',
    realGain: realGain({ indicators, asOf, end, start: prior ?? start, finish, hasPayslip }),
    reason: !hasPayslip ? 'no_payslip' : start ? null : 'no_salary_reference',
  };
}

module.exports = { annualPayroll };
