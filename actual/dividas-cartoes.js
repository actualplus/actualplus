'use strict';
// @ts-check
//
// Seção Dívidas de Contas — um cartão por CONTA de dívida (PLAN.md, "Dívidas fora da
// Pluggy", §4.2). Antes a seção listava só o Loan da Pluggy: a CREDORA não aparecia, e
// o Financiamento teria o saldo do banco num lugar e o do extrato em outro.
//
// - Conta: `contas[]` com `papel: emprestimo`, presente no relatório de contas (aberta,
//   configurada) e com saldo ≠ 0 — a mesma regra que tira empréstimo quitado da lista.
//   Contrato com saldo devedor no extrato mantém o cartão mesmo com a conta zerada ou
//   ausente do relatório (o saldo da conta é então 0, o do contrato viaja em `reconciliation`).
// - Fonte: extrato registrado > Loan da Pluggy vinculado por `dividaId` > só o razão.
// - Saldo devedor = o RAZÃO, o mesmo número da linha da conta. O saldo do banco
//   (`contractOutstandingBalance`) é saldo para liquidação e viaja separado em `bank`.
// - Loan sem conta vinculada continua em `unlinked`, com a conciliação de sempre.
//
// Tudo o que sai daqui vai para o HTTP: cada campo é escolhido à mão (allowlist).

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb } = require('./db.js');
const {
  installmentCharges, installmentAmortization, installmentCostBreakdown,
  lastPaidBalance, annualCostDetails, debtContractsStore, accountInstallments,
} = require('./contratos-divida.js');
const { installmentInterest } = require('./parcela-extrato.js');
const { buildDebtsView, publicLoan } = require('./loans.js');
const { loansStore } = require('./loans-store.js');
const { balanceDivergences, payslipStore } = require('./holerite.js');
const { conditionsStore, isEligible, extractSplitOption } = require('./condicoes-divida.js');
const { summarizeConditions, knownIndices } = require('./correcao-divida-resumo.js');
const { readIndicators } = require('./indicadores.js');

const MAX_INSTALLMENTS = 12;

/** @param {import('./contratos-divida.js').ContractTerms} c */
function _publicTerms(c) {
  return {
    // O número identifica o contrato e aparece no app autenticado (LAN/Tailscale).
    // Nunca pode vazar para screenshot, fixture ou documentação pública — por isso
    // `tools/screenshots/fixtures.js` monta o cartão sem `numero`.
    numero: c.numero,
    amortizacao: c.amortizacao, indexador: c.indexador, juros: c.juros,
    prestacao: c.prestacao, prazoRemanescente: c.prazoRemanescente, desconto: c.desconto,
    extratoEm: c.extratoEm,
  };
}

/**
 * Prestações pagas da conta, do contrato atual e dos anteriores, mais recente primeiro.
 * A do anterior leva o número dele (`previousContract`) — é ele que a tela cita.
 * @param {import('./contratos-divida.js').DebtAccountRecord} record
 */
function _installments(record) {
  return accountInstallments(record)
    .filter(x => x.installment.pagamento !== null)
    .sort((a, b) => b.installment.vencimento.localeCompare(a.installment.vencimento))
    .slice(0, MAX_INSTALLMENTS)
    .map(({ contract, current, installment: p }) => ({
      dueDate: p.vencimento, paidDate: p.pagamento, amount: p.prestacao,
      charges: installmentCharges(p), amortization: installmentAmortization(p),
      previousContract: current ? null : contract,
      breakdown: installmentCostBreakdown(p),
    }));
}

/**
 * @param {import('./contratos-divida.js').DebtContract} contract
 * @param {string} accountId
 * @param {(accountId: string, date: string) => number|null} ledgerAt
 */
function _reconciliation(contract, accountId, ledgerAt) {
  const paid = lastPaidBalance(contract);
  if (!paid) return null;
  const ledger = ledgerAt(accountId, paid.date);
  if (ledger === null) return null;
  const statement = -paid.balance;
  return { date: paid.date, statement, ledger, difference: ledger - statement };
}

/** Saldo do empréstimo informado no holerite mais recente que o traz para a conta, quando difere
 * do razão do Actual na data do holerite. @param {import('./holerite.js').PayslipDocument|null} doc
 * @param {string} accountId @param {(accountId: string, date: string) => number|null} ledgerAt */
function _payslipBalance(doc, accountId, ledgerAt) {
  const { payslipsOfMonth } = require('./holerite.js');
  const months = [...new Set(Object.values(doc?.holerites ?? {}).map(p => p.competencia))].sort().reverse();
  for (const month of months) {
    const record = payslipsOfMonth(/** @type {import('./holerite.js').PayslipDocument} */ (doc), month)
      .find(p => p.rubricas.some(r => r.natureza === 'consignado' && r.conta === accountId && r.saldoDevedor != null));
    if (!record) continue;
    const [found] = balanceDivergences(record, (id, date) => (id === accountId ? ledgerAt(id, date) : null));
    return found ? { month, informed: found.informado, actual: found.actual, difference: found.diferenca, date: found.data } : null;
  }
  return null;
}

/** @param {Loan|null} loan */
function _bank(loan) {
  if (!loan) return null;
  return {
    cet: loan.cet, installmentsPaid: loan.installmentsPaid, termMonths: loan.termMonths,
    installmentsOverdue: loan.installmentsOverdue, outstandingBalance: loan.outstandingBalance,
  };
}

/** Contrato registrado com saldo devedor após a última prestação paga.
 * @param {import('./contratos-divida.js').DebtContract|null|undefined} contract */
function hasOpenContract(contract) {
  const paid = contract ? lastPaidBalance(contract) : null;
  return paid !== null && paid.balance > 0;
}

/** Divisão de juros e principal da conta com extrato: a opção e se há prestação PAGA com juros
 * para dividir um pagamento antigo. `null` quando o extrato não informa juros.
 * @param {import('./condicoes-divida.js').ConditionsDocument} doc @param {string} accountId
 * @param {import('./contratos-divida.js').DebtAccountRecord|null} contract */
function _statementSplit(doc, accountId, contract) {
  const rows = contract ? accountInstallments(contract).map(x => x.installment) : [];
  if (!contract || !rows.some(p => (p.juros ?? 0) > 0)) return null;
  return {
    enabled: extractSplitOption(doc, accountId, contract).enabled,
    past: rows.some(p => p.pagamento !== null && (installmentInterest(p) ?? 0) > 0),
  };
}

/**
 * @param {{
 *   contas: Array<{id: string, rotulo: string, papel?: string, dividaId?: string|null}>,
 *   accounts: Array<{id: string, name: string, balance: number}>,
 *   loansDoc: LoansDocument,
 *   contractsDoc: import('./contratos-divida.js').DebtContractsDocument,
 *   freshnessById: Record<string, {lastEntryDate: string|null, daysSince: number|null, stale: boolean}>,
 *   ledgerAt: (accountId: string, date: string) => number|null,
 *   today: string,
 *   payslipDoc?: import('./holerite.js').PayslipDocument|null,
 *   conditionsDoc?: import('./condicoes-divida.js').ConditionsDocument,
 *   indicatorsDoc?: any,
 *   movementsBetween?: (accountId: string, from: string, to: string) => Array<{date: string, amount: number}>,
 * }} input
 */
function buildDebtSection({
  contas, accounts, loansDoc, contractsDoc, freshnessById, ledgerAt, today, payslipDoc = null,
  conditionsDoc = { schemaVersion: 1, contas: {} }, indicatorsDoc = null, movementsBetween = () => [],
}) {
  const debtContas = new Map((contas || []).filter(c => c.papel === 'emprestimo').map(c => [c.id, c]));
  const loansById = new Map(Object.values(loansDoc.items || {})
    .flatMap(entry => entry.loans || []).map(l => [l.id, l]));

  const present = new Set(accounts.map(a => a.id));
  const absent = [...debtContas.values()]
    .filter(c => !present.has(c.id) && hasOpenContract(contractsDoc.contas[c.id]))
    .map(c => ({ id: c.id, name: c.rotulo, balance: 0 }));
  const visible = [...accounts, ...absent].filter(a => debtContas.has(a.id)
    && (a.balance !== 0 || hasOpenContract(contractsDoc.contas[a.id])));

  const cards = visible.map(account => {
    const conta = /** @type {any} */ (debtContas.get(account.id));
    const contract = contractsDoc.contas[account.id] ?? null;
    const loan = conta.dividaId ? loansById.get(conta.dividaId) ?? null : null;
    const fresh = freshnessById[account.id];
    const annual = contract ? annualCostDetails(contract, today) : null;
    const editable = isEligible({ conta, contract, loanLinked: !!loan });
    const record = editable ? conditionsDoc.contas[account.id] : undefined;
    const conditions = record ? summarizeConditions({
      record, opening: ledgerAt(account.id, record.ultimoPeriodo ?? record.ativadaEm) ?? 0,
      movements: movementsBetween(account.id, record.ultimoPeriodo ?? record.ativadaEm, today),
      known: knownIndices(indicatorsDoc),
    }) : null;
    return {
      accountId: account.id,
      name: account.name,
      balance: account.balance,
      // A ação "Atualizar pelo extrato" (PDF) só existe em conta `papel: emprestimo`; o filtro
      // acima já garante, e o campo deixa o contrato explícito para a tela.
      statementUpload: conta.papel === 'emprestimo',
      source: contract ? 'extrato' : loan ? 'pluggy' : 'razao',
      institution: contract?.contrato.instituicao ?? loan?.institutionName ?? null,
      freshness: fresh ? { lastEntryDate: fresh.lastEntryDate, daysSince: fresh.daysSince, stale: fresh.stale } : null,
      // Condições do contrato (taxa/índice) só para conta sem extrato e sem Loan da Pluggy.
      conditionsEditable: editable,
      conditions,
      statementSplit: _statementSplit(conditionsDoc, account.id, contract),
      contract: contract ? _publicTerms(contract.contrato) : null,
      reconciliation: contract ? _reconciliation(contract, account.id, ledgerAt) : null,
      installments: contract ? _installments(contract) : [],
      effectiveAnnualCost: annual?.annualRate ?? null,
      annualCostDetails: annual,
      bank: _bank(loan),
      payslipBalance: _payslipBalance(payslipDoc, account.id, ledgerAt),
    };
  });

  const unlinked = buildDebtsView(loansDoc, contas)
    .filter(entry => entry.state !== 'linked')
    .map(entry => ({
      loan: publicLoan(entry.loan), state: entry.state, account: entry.account,
      freeAccounts: entry.freeAccounts || null,
    }));
  return { cards, unlinked };
}

/**
 * A seção com os dados de AGORA: stores em disco e razão pelo SQLite.
 * @param {{accounts: Array<{id: string, name: string, balance: number}>,
 *   freshnessById: Record<string, any>}} input
 */
function fetchDebtSection({ accounts, freshnessById }) {
  return withDb(db => {
    const stmt = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions
      WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date <= ?`);
    const movements = db.prepare(`
      SELECT date, amount FROM transactions
      WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date > ? AND date <= ?`);
    const asInt = (/** @type {string} */ iso) => Number(iso.replace(/-/g, ''));
    return buildDebtSection({
      conditionsDoc: conditionsStore.read(), indicatorsDoc: readIndicators(),
      movementsBetween: (id, from, to) => movements.all(id, asInt(from), asInt(to))
        .map(row => ({ date: dates.isoDate(dates.parseAbDate(row.date)), amount: row.amount })),
      contas: config.actualBudget.contas, accounts, freshnessById,
      loansDoc: loansStore.read(), contractsDoc: debtContractsStore.read(), payslipDoc: payslipStore.read(),
      ledgerAt: (id, date) => /** @type {{balance: number}} */ (stmt.get(id, Number(date.replace(/-/g, '')))).balance,
      today: dates.isoDate(),
    });
  });
}

module.exports = { buildDebtSection, fetchDebtSection, hasOpenContract };
