'use strict';
// @ts-check
//
// Efeito de cada rubrica da folha em três visões: caixa (o líquido), econômica (receita, despesa,
// poupança, serviço de dívida) e patrimonial (o que vira patrimônio). Usa a conciliação
// de consignado e aportes do Plano e a contrapartida de `payrollSavings`. Valores em centavos.

const { buildPayrollMonth, unrecordedPayrollInvestment, payslipCreditMonth,
  loanChargesFor, REGULAR_PAYSLIP_TYPES: REGULAR } = require('./plano.js');
const { loanPaymentCandidates, matchLoanPayments } = require('./consignado-lancado.js');
const { payrollSavings } = require('./holerite.js');
const { INSS_RE, IRRF_RE, IRRF_REFUND_RE, externalCompensations } = require('./holerite-figures.js');
const { statementDepositCompetence } = require('./holerite-depositos.js');

/** @typedef {import('./holerite.js').Payslip} Payslip */
/** @typedef {import('./holerite.js').Rubric} Rubric */
/**
 * @typedef {{loanPayments?: import('./consignado-lancado.js').LoanPayment[]|null, aportes: number[]|null, investmentAccountId: string|null,
 *   correctionCharges?: Map<string, number>}} MonthEvidence
 * @typedef {{month: string, to: string, openAccountsOnly: boolean}} CashCutoff
 * @typedef {{contas: any[], contractsDoc: any, months: Record<string, MonthEvidence>|null,
 *   fgtsStatement: Record<string, number>|null}} Evidence  `null` = leitura indisponível
 */

const PAYSLIP_FGTS_RE = /^holerite:(\d{4}-\d{2}):\w+:fgts/;

const total = (/** @type {any[]} */ list, /** @type {(item: any) => number} */ pick) =>
  list.reduce((sum, item) => sum + pick(item), 0);

/** @template T @param {() => T} read @returns {T|null} */
function orNull(read) {
  try { return read(); } catch { return null; }
}

/** Total depositado de FGTS por competência, só nas competências que têm linha do extrato.
 * @param {Array<{importedId?: string|null, amount: number}>} ledger @returns {Record<string, number>} */
function fgtsProven(ledger) {
  /** @type {Record<string, number>} */ const sums = {};
  const proven = new Set();
  for (const row of ledger) {
    const fromLine = statementDepositCompetence(row.importedId);
    const competence = fromLine ?? PAYSLIP_FGTS_RE.exec(row.importedId ?? '')?.[1];
    if (!competence) continue;
    if (fromLine) proven.add(competence);
    sums[competence] = (sums[competence] ?? 0) + row.amount;
  }
  return Object.fromEntries(Object.entries(sums).filter(([competence]) => proven.has(competence)));
}

/** Principal e encargos de cada rubrica de consignado. Os encargos da parcela valem UMA vez por
 * conta no mês, a começar pelas folhas regulares (o número do Plano).
 * @param {Payslip[]} ordered @param {any} contractsDoc @param {string} month
 * @param {Map<string, number>} correctionCharges */
function loanCompositions(ordered, contractsDoc, month, correctionCharges) {
  /** @type {Map<Rubric, any>} */ const out = new Map();
  /** @type {Map<string, {charges: number, interest: number, source: string}|null>} */ const left = new Map();
  for (const rubric of ordered.flatMap(slip => slip.rubricas)) {
    if (rubric.tipo !== 'desconto' || rubric.natureza !== 'consignado') continue;
    const key = rubric.conta ?? '';
    if (!left.has(key)) {
      const statement = loanChargesFor(contractsDoc, key, month);
      const correction = correctionCharges.get(key);
      left.set(key, statement
        ? { ...statement, charges: Math.max(0, statement.charges), source: 'extrato_do_contrato' }
        : correction == null ? null : { charges: correction, interest: correction, source: 'correcao_automatica' });
    }
    const remaining = left.get(key);
    if (!remaining) { out.set(rubric, 'desconhecida'); continue; }
    const charges = Math.min(rubric.valor, remaining.charges);
    const interest = Math.min(charges, remaining.interest);
    remaining.charges -= charges;
    remaining.interest -= interest;
    out.set(rubric, { principal: rubric.valor - charges, juros: interest, outrosEncargos: charges - interest,
      fonte: remaining.source });
  }
  return out;
}

/** Quais itens de previdência já estão nos aportes; consome de `pool` o que casou.
 * @param {{valor: number, conta: string|null}[]} items @param {number[]} pool @param {string|null} account */
function matchAportes(items, pool, account) {
  const take = (/** @type {number} */ value) => {
    const at = pool.indexOf(value);
    if (at >= 0) pool.splice(at, 1);
    return at >= 0;
  };
  if (items.length && unrecordedPayrollInvestment(items, pool, account) === 0) {
    if (!take(total(items, item => item.valor))) for (const item of items) take(item.valor);
    return items.map(item => item.valor > 0);
  }
  return items.map(item => {
    const recorded = item.valor > 0 && unrecordedPayrollInvestment([item], pool, account) === 0;
    if (recorded) take(item.valor);
    return recorded;
  });
}

/** O que o mês já reconheceu em outro lugar. As folhas regulares casam primeiro, como no Plano; as
 * demais passam pela mesma regra com o que sobrou.
 * @param {Payslip[]} slips @param {string} month @param {Record<string, any>} naturezas @param {Evidence} evidence */
function recognitions(slips, month, naturezas, evidence) {
  /** @type {Map<Rubric, string>} */ const out = new Map();
  const facts = evidence.months?.[month];
  if (!facts?.aportes) return out;
  const pool = facts.aportes.filter(value => value > 0);
  for (const group of [slips.filter(p => REGULAR.includes(p.tipo)), slips.filter(p => !REGULAR.includes(p.tipo))]) {
    const view = buildPayrollMonth({ payslips: group.map(p => ({ ...p, tipo: 'mensal' })), month,
      pensionLinks: naturezas,
      pensionAccounts: evidence.contas });
    const rubrics = group.flatMap(p => p.rubricas).filter(r => r.tipo === 'desconto');
    const matched = matchAportes(view.investmentItems, pool, facts.investmentAccountId);
    rubrics.filter(r => r.natureza === 'previdencia')
      .forEach((rubric, i) => { if (matched[i]) out.set(rubric, 'aporteLancado'); });
  }
  return out;
}

/**
 * @param {ReturnType<typeof matchLoanPayments>} matches @param {Map<Rubric, any>} compositions
 */
function loanRecognitions(matches, compositions) {
  const out = new Map();
  for (const { payments, rubrics } of matches) {
    const expensed = total(payments.filter(p => p.expenseCategory), p => p.amount);
    // Em despesa, os encargos têm prioridade. Em transferência, o principal tem prioridade.
    for (const expense of [true, false]) {
      let left = expense ? expensed : total(payments, p => p.amount) - expensed;
      for (const usePrincipal of [!expense, expense]) {
        for (const rubric of rubrics) {
          const principal = compositions.get(rubric)?.principal ?? 0;
          const previous = out.get(rubric) ?? { amount: 0, principal: 0, expense: 0 };
          const available = usePrincipal ? principal - previous.principal
            : rubric.valor - principal - (previous.amount - previous.principal);
          const amount = Math.min(left, available);
          if (!amount) continue;
          previous.amount += amount;
          previous.principal += usePrincipal ? amount : 0;
          previous.expense += expense ? amount : 0;
          out.set(rubric, previous);
          left -= amount;
        }
      }
    }
  }
  return out;
}

/** @param {Rubric} r */
function taxOf(r) {
  if (INSS_RE.test(r.descricao)) return 'inss';
  return IRRF_RE.test(r.descricao) ? 'irrf' : 'outro';
}

/** Visões econômica e patrimonial de uma rubrica impressa.
 * @param {Rubric} r @param {any} composition */
function viewsOf(r, composition) {
  if (r.natureza === 'compensacao') return { economic: 'neutro', wealth: 0 };
  if (r.tipo === 'vencimento') {
    return IRRF_REFUND_RE.test(r.descricao)
      ? { economic: 'economicExpense', wealth: 0, tributo: 'irrf', estorno: true }
      : { economic: 'economicIncome', wealth: 0 };
  }
  if (r.natureza === 'imposto') return { economic: 'economicExpense', wealth: 0, tributo: taxOf(r) };
  if (r.natureza === 'previdencia') return { economic: 'savingsContribution', wealth: r.valor };
  if (r.natureza === 'consignado') {
    return { economic: 'debtService', wealth: composition === 'desconhecida' ? null : composition.principal,
      composicao: composition };
  }
  return { economic: 'economicExpense', wealth: 0 };
}

/** @param {Rubric} r @param {Map<Rubric, any>} compositions @param {Map<Rubric, string>} recognized
 * @param {{amount: number, principal: number, expense: number}|undefined} loan */
function printedRow(r, compositions, recognized, loan) {
  const where = recognized.get(r);
  return { rubrica: r.codigo, descricao: r.descricao, tipo: r.tipo, classe: r.natureza, valor: r.valor,
    natureza: 'observed', cash: r.tipo === 'desconto' ? 'retido' : 'noLiquido', ...viewsOf(r, compositions.get(r)),
    ...(where ? { reconhecidoEm: where } : {}),
    ...(loan ? { reconhecidoEm: 'consignadoOrcado', valorReconhecido: loan.amount,
      principalReconhecido: loan.principal, consignadoDespesaCaixa: loan.expense } : {}) };
}

/** FGTS e contrapartida: o empregador paga fora do bruto, nada passa pela conta.
 * @param {Payslip} slip @param {{patrocinadora: number, fgts: number}} savings @param {boolean} fgtsObserved */
function employerRows(slip, savings, fgtsObserved) {
  const row = (/** @type {string} */ id, /** @type {string} */ descricao, /** @type {number} */ valor,
    /** @type {string} */ natureza) => ({ rubrica: id, descricao, tipo: 'empregador', classe: id, valor, natureza,
    cash: 'fora', economic: null, wealth: valor });
  return [
    ...(savings.fgts > 0 ? [row('fgts', 'FGTS', savings.fgts, fgtsObserved ? 'observed' : 'estimated')] : []),
    // Só o percentual configurado: não há extrato de previdência que a comprove.
    ...(savings.patrocinadora > 0
      ? [row('patronal', 'Contrapartida da patrocinadora', savings.patrocinadora, 'estimated')] : []),
  ];
}

/** Descontos de compensação que abatem uma parcela já reconhecida em outro mês, sem contar os
 * pares provento × desconto do próprio holerite (que se anulam, casem ou não a descrição) nem os
 * estornos já fora do bruto. @param {Payslip} slip */
function advanceAdjustment(slip) {
  return total(externalCompensations(slip), value => value);
}

/** Líquido (caixa) + impostos + retenções + compensação = bruto; o que não fecha é o residual.
 * `rendaEconomica` mantém a leitura histórica (bruto − impostos); `rendaEconomicaReconhecida`
 * desconta o ajuste do adiantamento de uma parcela já paga em outro mês, que reaparece no bruto
 * sem ser renda nova do período. O ajuste é subtraído integralmente: um estorno (vencimento de
 * compensação) já ficou fora do bruto e não reduz o abatimento. O líquido e o residual não mudam.
 * @param {Payslip} slip */
function bridgeOf(slip) {
  const sum = (/** @type {(r: Rubric) => boolean} */ test) => total(slip.rubricas.filter(test), r => r.valor);
  const effective = (/** @type {Rubric} */ r) => r.natureza !== 'compensacao';
  const bruto = sum(r => r.tipo === 'vencimento' && effective(r));
  const impostos = sum(r => r.tipo === 'desconto' && r.natureza === 'imposto');
  const retencoes = sum(r => r.tipo === 'desconto' && effective(r) && r.natureza !== 'imposto');
  const compensacao = sum(r => r.tipo === 'desconto' && !effective(r)) - sum(r => r.tipo === 'vencimento' && !effective(r));
  const rendaEconomica = bruto - impostos;
  return { bruto, liquido: slip.liquido, impostos, retencoes, compensacao, rendaEconomica,
    rendaEconomicaReconhecida: rendaEconomica - advanceAdjustment(slip),
    residual: bruto - impostos - retencoes - compensacao - slip.liquido };
}

/** O que a folha leva ao patrimônio; consignado sem composição fica fora do total.
 * @param {any[]} rows @param {boolean} known */
function wealthOf(rows, known) {
  const sum = (/** @type {(r: any) => boolean} */ test) => total(rows.filter(test), r => r.wealth ?? 0);
  const parts = { previdencia: sum(r => r.classe === 'previdencia' && r.tipo === 'desconto'),
    patronal: sum(r => r.classe === 'patronal'), fgts: sum(r => r.classe === 'fgts'),
    principalConsignado: sum(r => r.composicao !== undefined) };
  const all = parts.previdencia + parts.patronal + parts.fgts + parts.principalConsignado;
  const recognized = sum(r => r.reconhecidoEm === 'aporteLancado')
    + total(rows, r => r.principalReconhecido ?? 0);
  return { ...parts, total: all, jaReconhecido: known ? recognized : null, aReconhecer: known ? all - recognized : null,
    composicaoDesconhecida: total(rows.filter(r => r.composicao === 'desconhecida'), r => r.valor),
    natureza: rows.some(r => r.natureza === 'estimated') ? 'estimated' : 'observed' };
}

/** @param {Payslip} slip @param {any[]} rows @param {boolean} known */
function effectsOf(slip, rows, known) {
  const wealthBridge = wealthOf(rows, known);
  const { previdencia, patronal, fgts, natureza } = wealthBridge;
  return { tipoFolha: slip.tipo, reconhecimentoDisponivel: known, rubricas: rows, ponte: bridgeOf(slip),
    savingsContribution: { total: previdencia + patronal + fgts, previdencia, patronal, fgts, tipoFolha: slip.tipo, natureza },
    wealthBridge };
}

/**
 * Efeitos de cada folha creditada em `month`. `payslips` é o acervo inteiro: o reconhecimento é do
 * mês de crédito e o FGTS comprovado, da competência.
 * @param {{payslips: Payslip[], month: string, naturezas: Record<string, any>, evidence: Evidence}} input
 * @returns {Map<Payslip, ReturnType<typeof effectsOf>>}
 */
function effectsOfMonth({ payslips, month, naturezas, evidence }) {
  const slips = payslips.filter(p => payslipCreditMonth(p) === month);
  const ordered = [...slips].sort((a, b) => Number(!REGULAR.includes(a.tipo)) - Number(!REGULAR.includes(b.tipo)));
  const facts = evidence.months?.[month];
  const compositions = loanCompositions(ordered, evidence.contractsDoc, month, facts?.correctionCharges ?? new Map());
  const matches = matchLoanPayments(ordered.filter(p => REGULAR.includes(p.tipo)), month,
    facts?.loanPayments ?? []);
  const recognizedLoans = loanRecognitions(matches, compositions);
  const recognized = recognitions(slips, month, naturezas, evidence);
  const known = facts?.aportes != null;
  const fgtsObserved = (/** @type {string} */ competence) => evidence.fgtsStatement?.[competence]
    === total(payslips.filter(p => p.competencia === competence), p => p.fgtsRecolher ?? 0);
  return new Map(slips.map(slip => {
    const savings = payrollSavings(slip, { contas: evidence.contas.filter(c => c.papel === 'previdencia'), naturezas });
    const rows = [...slip.rubricas.map(r => printedRow(r, compositions, recognized, recognizedLoans.get(r))),
      ...employerRows(slip, /** @type {any} */ (savings), fgtsObserved(slip.competencia))];
    return [slip, effectsOf(slip, rows, known)];
  }));
}

/** Aportes e parcelas com o mesmo corte usado para o realizado.
 * @param {any} db @param {string[]} months @param {any} planConfig
 * @param {CashCutoff|null} cashCutoff @param {any} contractsDoc
 * @returns {Record<string, MonthEvidence>} */
function monthEvidence(db, months, planConfig, cashCutoff, contractsDoc) {
  const { resolveAccounts } = require('./accounts.js');
  const { fetchAporteContributions, monthWindow } = require('./fluxo.js');
  const { _loanCorrectionCharges } = require('./insights.js');
  const investment = orNull(() => {
    const name = resolveAccounts(db, planConfig).investmentName || (planConfig.investmentAccountName ?? 'Investimentos');
    if (!name) return null;
    return { account: db.prepare('SELECT id, name, offbudget FROM accounts WHERE name=? AND tombstone=0').get(name) };
  });
  return Object.fromEntries(months.map(month => {
    const window = monthWindow(month, new Date());
    const cutoff = cashCutoff?.month === month ? cashCutoff : null;
    const cut = cutoff ? { ...window, to: Number(cutoff.to.replaceAll('-', '')),
      openAccountsOnly: cutoff.openAccountsOnly } : window;
    return [month, { loanPayments: orNull(() => loanPaymentCandidates(db, cut)),
      correctionCharges: _loanCorrectionCharges(db, cut, undefined, contractsDoc),
      aportes: investment && orNull(() => fetchAporteContributions(db, investment.account, window)),
      investmentAccountId: investment?.account?.id ?? null }];
  }));
}

/** @param {any} db @param {any[]} contas */
function fgtsLedger(db, contas) {
  const account = contas.find(c => c.papel === 'fgts');
  if (!account) return [];
  return db.prepare(`SELECT amount, financial_id AS importedId FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0`).all(account.id);
}

/** O que os meses de crédito já reconheceram. Leitura que falha fica `null`, nunca vazia.
 * @param {string[]} months @param {CashCutoff|null} [cashCutoff] @returns {Evidence} */
function readPayrollEvidence(months, cashCutoff = null) {
  const planConfig = require('../config/config.js').actualBudget;
  const contas = planConfig.contas || [];
  const { withDb } = require('./db.js');
  const contractsDoc = orNull(() => require('./contratos-divida.js').debtContractsStore.read());
  const facts = orNull(() => withDb(db => monthEvidence(db, months, planConfig, cashCutoff, contractsDoc)));
  return { contas, contractsDoc, months: facts ?? Object.fromEntries(months.map(month =>
    [month, { loanPayments: null, aportes: null, investmentAccountId: null }])),
    fgtsStatement: orNull(() => withDb((/** @type {any} */ db) => fgtsProven(fgtsLedger(db, contas)))) };
}

module.exports = { effectsOfMonth, fgtsProven, readPayrollEvidence };
