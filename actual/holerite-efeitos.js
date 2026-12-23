'use strict';
// @ts-check
//
// Efeito de cada rubrica da folha em três visões: caixa (o líquido), econômica (receita, despesa,
// poupança, serviço de dívida) e patrimonial (o que vira patrimônio). Só classifica: o consignado
// descartado e o destino da previdência saem de `buildPayrollMonth`, o casamento com o aporte é o
// do Plano e a contrapartida é a de `payrollSavings`. Valores em centavos.

const { buildPayrollMonth, unrecordedPayrollInvestment, payslipCreditMonth } = require('./plano.js');
const { payrollSavings } = require('./holerite.js');
const { INSS_RE, IRRF_RE, IRRF_REFUND_RE, externalCompensations } = require('./holerite-figures.js');
const { accountInstallments, installmentCharges } = require('./contratos-divida.js');
const { statementDepositCompetence } = require('./holerite-depositos.js');

/** @typedef {import('./holerite.js').Payslip} Payslip */
/** @typedef {import('./holerite.js').Rubric} Rubric */
/**
 * @typedef {{budgetedLoanAccounts: Iterable<string>, aportes: number[], investmentAccountId: string|null,
 *   cashLoanPayments?: Map<string, number>|null}} MonthEvidence
 * @typedef {{month: string, to: string, openAccountsOnly: boolean}} CashCutoff
 * @typedef {{contas: any[], contractsDoc: any, months: Record<string, MonthEvidence>|null,
 *   fgtsStatement: Record<string, number>|null}} Evidence  `null` = leitura indisponível
 */

const REGULAR = ['mensal', 'adiantamento'];
const PAYSLIP_FGTS_RE = /^holerite:(\d{4}-\d{2}):\w+:fgts/;

const total = (/** @type {any[]} */ list, /** @type {(item: any) => number} */ pick) =>
  list.reduce((sum, item) => sum + pick(item), 0);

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

/** A mesma prestação que o Plano usa no mês: a que vence nele; sem ela, a paga nele.
 * @param {any} contractsDoc @param {string|undefined} accountId @param {string} month */
function installmentOf(contractsDoc, accountId, month) {
  const record = accountId ? contractsDoc?.contas?.[accountId] : null;
  if (!record) return null;
  const inMonth = (/** @type {unknown} */ date) => String(date || '').slice(0, 7) === month;
  const rows = accountInstallments(record).map(item => item.installment)
    .filter(p => inMonth(p.vencimento) || inMonth(p.pagamento))
    .sort((a, b) => String(b.vencimento).localeCompare(String(a.vencimento)));
  return rows.find(p => inMonth(p.vencimento)) ?? rows[0] ?? null;
}

/** Principal e encargos de cada rubrica de consignado. Os encargos da parcela valem UMA vez por
 * conta no mês, a começar pelas folhas regulares (o número do Plano).
 * @param {Payslip[]} ordered @param {any} contractsDoc @param {string} month */
function loanCompositions(ordered, contractsDoc, month) {
  /** @type {Map<Rubric, any>} */ const out = new Map();
  /** @type {Map<string, {charges: number, interest: number}|null>} */ const left = new Map();
  for (const rubric of ordered.flatMap(slip => slip.rubricas)) {
    if (rubric.tipo !== 'desconto' || rubric.natureza !== 'consignado') continue;
    const key = rubric.conta ?? '';
    if (!left.has(key)) {
      const row = installmentOf(contractsDoc, rubric.conta, month);
      const charges = row ? installmentCharges(row) : null;
      left.set(key, charges === null ? null : { charges: Math.max(0, charges), interest: row?.juros ?? 0 });
    }
    const remaining = left.get(key);
    if (!remaining) { out.set(rubric, 'desconhecida'); continue; }
    const charges = Math.min(rubric.valor, remaining.charges);
    const interest = Math.min(charges, remaining.interest);
    remaining.charges -= charges;
    remaining.interest -= interest;
    out.set(rubric, { principal: rubric.valor - charges, juros: interest, outrosEncargos: charges - interest,
      fonte: 'extrato_do_contrato' });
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
  if (!facts) return out;
  const pool = facts.aportes.filter(value => value > 0);
  for (const group of [slips.filter(p => REGULAR.includes(p.tipo)), slips.filter(p => !REGULAR.includes(p.tipo))]) {
    const view = buildPayrollMonth({ payslips: group.map(p => ({ ...p, tipo: 'mensal' })), month,
      budgetedLoanAccounts: new Set(facts.budgetedLoanAccounts), pensionLinks: naturezas,
      pensionAccounts: evidence.contas });
    const rubrics = group.flatMap(p => p.rubricas).filter(r => r.tipo === 'desconto');
    const matched = matchAportes(view.investmentItems, pool, facts.investmentAccountId);
    rubrics.filter(r => r.natureza === 'previdencia')
      .forEach((rubric, i) => { if (matched[i]) out.set(rubric, 'aporteLancado'); });
    for (const rubric of rubrics) {
      if (rubric.natureza === 'consignado' && view.skippedLoanAccounts.includes(rubric.conta ?? '')) {
        out.set(rubric, 'consignadoOrcado');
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

/** @param {Rubric} r @param {Map<Rubric, any>} compositions @param {Map<Rubric, string>} recognized */
function printedRow(r, compositions, recognized) {
  const where = recognized.get(r);
  return { rubrica: r.codigo, descricao: r.descricao, tipo: r.tipo, classe: r.natureza, valor: r.valor,
    natureza: 'observed', cash: r.tipo === 'desconto' ? 'retido' : 'noLiquido', ...viewsOf(r, compositions.get(r)),
    ...(where ? { reconhecidoEm: where } : {}) };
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
  const recognized = sum(r => r.reconhecidoEm !== undefined);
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
  const compositions = loanCompositions(ordered, evidence.contractsDoc, month);
  const recognized = recognitions(slips, month, naturezas, evidence);
  const known = Boolean(evidence.months?.[month]);
  const fgtsObserved = (/** @type {string} */ competence) => evidence.fgtsStatement?.[competence]
    === total(payslips.filter(p => p.competencia === competence), p => p.fgtsRecolher ?? 0);
  return new Map(slips.map(slip => {
    const savings = payrollSavings(slip, { contas: evidence.contas.filter(c => c.papel === 'previdencia'), naturezas });
    const rows = [...slip.rubricas.map(r => printedRow(r, compositions, recognized)),
      ...employerRows(slip, /** @type {any} */ (savings), fgtsObserved(slip.competencia))];
    return [slip, effectsOf(slip, rows, known)];
  }));
}

/** Pagamentos vinculados a dívida que entraram como despesa operacional no corte do caixa.
 * @param {any} db @param {{from: number, to: number, openAccountsOnly: boolean}} window */
function cashLoanPayments(db, { from, to, openAccountsOnly }) {
  const { flowPerimeterSql } = require('./fluxo.js');
  const { joins, where } = flowPerimeterSql(db, { openAccountsOnly });
  const { investment, savings } = require('./aportes.js').resolveAporteCategoryIds(db);
  return new Map(db.prepare(`
    SELECT peer.acct AS accountId, -SUM(t.amount) AS amount FROM transactions t
    ${joins}
    JOIN transactions peer ON peer.id = t.transferred_id
    WHERE ${where} AND g.is_income = 0
      AND COALESCE(t.starting_balance_flag, 0) = 0 AND c.id IS NOT ? AND c.id IS NOT ?
      AND t.date >= ? AND t.date < ?
    GROUP BY peer.acct
  `).all(investment ?? '', savings ?? '', from, to).map(row => [row.accountId, row.amount]));
}

/** Aportes e consignado orçado como o Plano os lê, com o corte operacional quando solicitado.
 * @param {any} db @param {string[]} months @param {any} planConfig
 * @param {CashCutoff|null} cashCutoff @returns {Record<string, MonthEvidence>} */
function monthEvidence(db, months, planConfig, cashCutoff) {
  const { resolveAccounts } = require('./accounts.js');
  const { fetchAporteContributions, monthWindow } = require('./fluxo.js');
  const { _budgetedLoanAccounts } = require('./insights.js');
  const name = resolveAccounts(db, planConfig).investmentName || planConfig.investmentAccountName || 'Investimentos';
  const account = db.prepare('SELECT id, name, offbudget FROM accounts WHERE name=? AND tombstone=0').get(name);
  return Object.fromEntries(months.map(month => {
    const window = monthWindow(month, new Date());
    const facts = { budgetedLoanAccounts: _budgetedLoanAccounts(db, window.from, window.to),
      aportes: fetchAporteContributions(db, account, window), investmentAccountId: account?.id ?? null };
    if (!cashCutoff) return [month, facts];
    const current = month === cashCutoff.month;
    const to = current ? Number(cashCutoff.to.replaceAll('-', '')) : window.to;
    let payments = null;
    try {
      payments = cashLoanPayments(db, { from: window.from, to, openAccountsOnly: current && cashCutoff.openAccountsOnly });
    } catch { /* A leitura dos aportes e do reconhecimento continua disponível. */ }
    return [month, { ...facts, cashLoanPayments: payments }];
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
  const orNull = (/** @type {() => any} */ read) => {
    try { return read(); } catch { return null; }
  };
  const { withDb } = require('./db.js');
  return { contas,
    contractsDoc: orNull(() => require('./contratos-divida.js').debtContractsStore.read()),
    months: orNull(() => withDb((/** @type {any} */ db) => monthEvidence(db, months, planConfig, cashCutoff))),
    fgtsStatement: orNull(() => withDb((/** @type {any} */ db) => fgtsProven(fgtsLedger(db, contas)))) };
}

module.exports = { effectsOfMonth, fgtsProven, readPayrollEvidence, cashLoanPayments };
