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
const isVacationEarning = rubric => rubric.valor && isSalaryEarning(rubric) && VACATION.test(fold(rubric.descricao));
const isTemporaryEarning = rubric => rubric.valor && isSalaryEarning(rubric) && TEMPORARY.test(fold(rubric.descricao));
const isVacationMonth = (vacation, month) => vacation.some(item => item.competencia === month
  || (item.periodoFruicao?.inicio?.slice(0, 7) <= month && item.periodoFruicao?.fim?.slice(0, 7) >= month));

function salaryPoint(slip, recurring) {
  const base = baseSalary(slip);
  if (base == null) return null;
  const components = new Map();
  let temporary = false;
  let reason = null;
  for (const rubric of slip.rubricas) {
    if (!rubric.valor || !isSalaryEarning(rubric)) continue;
    const label = fold(rubric.descricao);
    if (isVacationEarning(rubric)) return null;
    if (isTemporaryEarning(rubric)) {
      temporary = true;
      continue;
    }
    if (label !== BASE && !recurring.has(rubric.codigo) && !FIXED.test(label)) {
      reason = 'variable_pay';
      continue;
    }
    const key = label === BASE ? BASE : rubric.codigo;
    const amount = label === BASE ? base : rubric.valor;
    components.set(key, { code: rubric.codigo, name: rubric.descricao, amount, printedAmount: rubric.valor });
  }
  if (!components.has(BASE)) return null;
  const gross = [...components.values()].reduce((total, item) => total + item.amount, 0);
  return { slip, components, month: slip.competencia, base, gross, temporary, reason };
}

function temporaryPayReason(point, neighbors) {
  // Compare também o valor impresso: normalizar o salário-base pode esconder uma redução.
  const matches = neighbors.some(({ components }) => components.size === point.components.size
    && [...components].every(([key, item]) => {
      const fixed = point.components.get(key);
      return fixed?.amount === item.amount && fixed.printedAmount === item.printedAmount;
    }));
  if (matches) return null;
  if (neighbors.length && neighbors.every(({ components }) => [...components.keys()].some(key => !point.components.has(key)))) {
    return 'incomplete_fixed_pay';
  }
  return 'variable_pay';
}

function salaryPoints(slips, year) {
  const prefix = `${year}-`;
  const vacation = slips.filter(slip => slip.tipo === 'ferias');
  const ordinary = slips.filter(slip => {
    const month = slip.competencia;
    return slip.tipo === 'mensal' && (month.startsWith(prefix) || month === `${year - 1}-12`)
      && !hasVacationSettlement(slip)
      && !isVacationMonth(vacation, month);
  });
  const codes = ordinary.filter(slip => slip.competencia.startsWith(prefix))
    .map(slip => slip.rubricas.filter(rubric => rubric.valor && isSalaryEarning(rubric)))
    .filter(rubrics => !rubrics.some(isVacationEarning));
  const clean = codes.filter(rubrics => !rubrics.some(isTemporaryEarning));
  const regularCodes = (clean.length > 1 ? clean : codes)
    .map(rubrics => new Set(rubrics.filter(rubric => !isTemporaryEarning(rubric)).map(rubric => rubric.codigo)));
  const recurring = new Set(regularCodes.length > 1
    ? [...regularCodes[0]].filter(code => regularCodes.every(set => set.has(code))) : []);
  const points = ordinary.flatMap(slip => {
    const point = salaryPoint(slip, recurring);
    return point ? [point] : [];
  }).sort((a, b) => a.month.localeCompare(b.month));
  const ordinaryPoints = points.filter(point => !point.temporary && !point.reason);
  return points.map(point => {
    if (!point.temporary || point.reason) return point;
    const neighbors = [ordinaryPoints.findLast(other => other.month < point.month),
      ordinaryPoints.find(other => other.month > point.month)].filter(Boolean);
    return { ...point, reason: temporaryPayReason(point, neighbors) };
  });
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
  components: [...point.components.values()].map(({ code, name, amount }) => ({ code, name, amount })),
  deductions: point.temporary ? null : deductionsOf([point.slip]) } : null;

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

function annualBridge(points, slips, reportOf, earliest, end) {
  const regular = point => slips.filter(slip => REGULAR_PAYSLIP_TYPES.includes(slip.tipo)
    && slip.competencia === point.month);
  const excludedMonths = [];
  // Os descontos e os créditos disponíveis são do pagamento inteiro.
  const candidates = points.filter(point => {
    if (!regular(point).some(slip => slip.rubricas.some(isTemporaryEarning))) return true;
    excludedMonths.push({ month: point.month, reason: 'temporary_payroll_unseparated' });
    return false;
  });
  const start = candidates[0];
  const finish = candidates.at(-1);
  const from = start?.month ?? null;
  const to = finish?.month ?? null;
  const exclusions = excludedMonths.length ? { excludedMonths } : {};
  /** @param {string} reason @param {number|null} [gross] */
  const unavailable = (reason, gross = null) => ({ from, to, gross, destinations: null,
    creditAdjustment: null, cash: null, reason, ...exclusions });
  if (!start || !finish || from === to) return unavailable(points.length > 1 && excludedMonths.length
    ? 'temporary_payroll_unseparated' : 'no_salary_comparison');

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
  return { from, to, gross, destinations, creditAdjustment, cash, reason: null, ...exclusions };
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
  const ipcaMonth = latest?.refDate?.slice(0, 7) ?? null;
  // A série móvel de 12 meses só mede a inflação entre as mesmas competências.
  const aligned = ipcaMonth === finish?.month && ipcaMonth != null
    && start?.month === addMonths(`${ipcaMonth}-01`, -12).slice(0, 7);
  const reason = !hasPayslip ? 'no_payslip' : !start || !(start.gross > 0) || !finish || start.month === finish.month
    ? 'no_salary_comparison' : ipcaRate == null ? 'no_ipca' : !aligned ? 'ipca_window_mismatch' : null;
  return { value: reason == null && ipcaRate != null ? finish.gross / start.gross / (1 + ipcaRate) - 1 : null,
    ipcaRate, ipcaMonth,
    from: start?.month ?? null, to: finish?.month ?? null, reason };
}

/** @param {any} options */
function annualPayroll({ doc, year, end, asOf, indicators, reports, reportOf, earliest, months }) {
  const prefix = `${year}-`;
  const slips = Object.values(doc?.holerites ?? {}).filter(slip => slip.competencia <= end.slice(0, 7)
    && (!slip.disponibilidade || slip.disponibilidade <= asOf));
  const paid = reports.flatMap(report => report.paidPayslips);
  const hasPayslip = reports.some(report => report.hasPayslip) || slips.some(slip => slip.competencia.startsWith(prefix));
  const points = salaryPoints(slips, year);
  const thisYear = points.filter(point => point.month.startsWith(prefix));
  const comparable = thisYear.filter(point => !point.reason);
  const start = comparable[0];
  const finish = comparable.at(-1);
  const december = points.find(point => point.month === `${year - 1}-12`);
  const prior = december && !december.reason ? december : null;
  const comparison = prior ? [prior, ...comparable] : comparable;
  const vacation = slips.filter(slip => slip.tipo === 'ferias');
  const salaryMonths = months.filter(month => month <= end.slice(0, 7)).map(month => {
    const regular = slips.find(slip => slip.tipo === 'mensal' && slip.competencia === month);
    const point = thisYear.find(point => point.month === month);
    const hasVacation = isVacationMonth(vacation, month)
      || (regular && (hasVacationSettlement(regular) || regular.rubricas.some(isVacationEarning)));
    const reason = hasVacation ? 'vacation' : !regular ? 'no_monthly_payslip'
      : point ? point.reason : 'no_base_salary';
    return { month, reason };
  });
  return {
    salaryMonths, start: publicPoint(start), finish: publicPoint(finish),
    raises: comparable.length ? comparison.slice(1).flatMap((point, i) => changesBetween(comparison[i], point)) : null,
    bridge: annualBridge(comparable, slips, reportOf, earliest, end),
    receivedByType: paid.length ? receivedByType(paid) : null,
    receivedReason: paid.length ? null : hasPayslip ? 'unmatched_payroll_credit' : 'no_payslip',
    realGain: realGain({ indicators, asOf, end, start: prior ?? start, finish, hasPayslip }),
    reason: !hasPayslip ? 'no_payslip' : start ? null : 'no_salary_reference',
  };
}

module.exports = { annualPayroll };
