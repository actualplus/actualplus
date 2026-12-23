'use strict';
// @ts-check
// loans.js — domínio puro. Dívida ativa vem da entidade Loan da Pluggy
// (contratos de crédito). Cheque especial modelado como Loan é filtrado aqui
// — o P0 já trata cheque especial via contas[].chequeEspecial/perfil
// financeiro (actual/financial-profile.js), e duas superfícies mostrando o
// mesmo limite duplicaria a mesma informação. Contrato QUITADO (saldo para
// liquidação zero ou ausente) nunca chega ao store — ver filterActiveLoans.
//
// Os nomes de campo abaixo seguem a resposta documentada de
// `GET /loans?itemId=` e são cobertos por fixtures sintéticos.

const { _connectorMatches } = require('../pluggy/connections.js');
const { toCents } = require('../lib/utils.js');

/** @param {unknown} value @returns {number|null} */
function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** @param {unknown} value @returns {number|null} */
function int(value) {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/** @param {unknown} value @returns {string|null} */
function isoDateOrNull(value) {
  return typeof value === 'string' && value ? value : null;
}

/**
 * A API devolve parcelas e saldo aninhados (`installments.*`/`payments.*`),
 * não os campos planos que exemplos simplificados podem sugerir.
 * `outstandingBalance`
 * em especial: lido do lugar errado, `filterActiveLoans` via
 * `outstandingBalance === null` descartaria toda dívida do payload.
 *
 * **`cet` e `interestRate` são RAZÃO ANUAL, não percentual mensal**.
 * `interestRates[].taxPeriodicity` informa `"YEARLY"`; portanto uma razão de
 * exemplo `0.24` representa 24% ao ano, não 0,24% ao mês.
 *
 * `CET` não tem periodicidade própria no payload: é anual pela spec do Open
 * Finance Brasil e pela medição acima. `taxPeriodicity`/`taxType` de
 * `interestRates[]` não são guardados porque ninguém os exibe hoje — se algum
 * banco vier com `MONTHLY`, é aqui que a conversão entra, e não no consumidor.
 *
 * **Consequência para quem exibe:** a razão é exatamente o que
 * `Fmt.fmtPercent` espera (ela multiplica por 100). Concatenar
 * `String(cet) + '%'` imprime "1.752443%" — taxa que parece trivial num
 * contrato que custa 64% do principal em 12 meses. Era o que a página Contas
 * fazia até a correção.
 *
 * @param {{raw: any, itemId: string, institutionName: string}} input
 * @returns {Loan}
 */
function normalizeLoan({ raw, itemId, institutionName }) {
  const installments = raw?.installments || {};
  const rate = Array.isArray(raw?.interestRates) ? raw.interestRates[0] : null;
  return {
    id: String(raw?.ipocCode || raw?.providerId || raw?.id || ''),
    itemId,
    institutionName,
    type: typeof raw?.type === 'string' ? raw.type : '',
    originalAmount: toCents(raw?.contractAmount, { negative: true }),
    outstandingBalance: toCents(raw?.payments?.contractOutstandingBalance, { negative: true }),
    cet: num(raw?.CET ?? raw?.cet),
    interestRate: num(rate?.preFixedRate ?? rate?.postFixedRate),
    termMonths: int(installments.totalNumberOfInstallments),
    installmentsPaid: int(installments.paidInstallments),
    installmentsRemaining: int(installments.contractRemainingNumber),
    installmentsOverdue: int(installments.pastDueInstallments),
    contractDate: isoDateOrNull(raw?.contractDate),
    dueDate: isoDateOrNull(raw?.dueDate),
  };
}

/**
 * Dívida ativa: saldo para liquidação positivo, não cheque especial,
 * deduplicada por id (IPOC/providerId — mesmo contrato reportado duas vezes
 * por reconexão vira uma entrada). Entrada sem id nunca entra (não há como
 * deduplicar nem linkar algo sem identidade estável).
 * @param {Loan[]} loans @returns {Loan[]}
 */
function filterActiveLoans(loans) {
  const seen = new Set();
  const out = [];
  for (const loan of loans) {
    if (!loan.id) continue;
    if (loan.type === 'CHEQUE_ESPECIAL') continue;
    if (loan.outstandingBalance === null || loan.outstandingBalance <= 0) continue;
    if (seen.has(loan.id)) continue;
    seen.add(loan.id);
    out.push(loan);
  }
  return out;
}

/**
 * Sugere uma conta candidata para vincular a uma dívida, por nome fuzzy da
 * instituição contra o rótulo — reaproveita o mesmo comparador de
 * do cadastro (substring/palavra/iniciais). Nunca autoconfirma: é
 * sugestão, o vínculo exige clique. Zero ou 2+ candidatas (ambíguo) devolve
 * null — melhor não sugerir do que sugerir errado.
 * @param {string} institutionName
 * @param {Array<{id: string, rotulo: string}>} freeContas
 * @returns {{id: string, rotulo: string}|null}
 */
function suggestLoanMatch(institutionName, freeContas) {
  if (!institutionName) return null;
  const matches = freeContas.filter(c => _connectorMatches(institutionName, new Set([c.rotulo])));
  return matches.length === 1 ? matches[0] : null;
}

/** @param {LoansDocument} loansDoc @param {string|null} id @returns {boolean} */
function isKnownLoanId(loansDoc, id) {
  if (!id) return false;
  return Object.values(loansDoc.items || {}).some(entry => (entry.loans || []).some(l => l.id === id));
}

/**
 * View combinada para a página Contas: cada dívida ativa ganha um estado —
 * `linked` (uma conta papel:emprestimo já tem dividaId igual ao id da
 * dívida), `suggested` (nenhuma vinculada, mas uma conta LIVRE bate por nome)
 * ou `unmatched` (nenhuma das duas, lista as contas livres para seleção
 * manual). Só lê `contas[]` — nunca escreve.
 * @param {LoansDocument} loansDoc
 * @param {Array<{id:string, rotulo:string, papel?:string, dividaId?:string|null}>} contas
 * @returns {Array<{loan: Loan, state: 'linked'|'suggested'|'unmatched', account: {id:string,rotulo:string}|null, freeAccounts?: Array<{id:string,rotulo:string}>}>}
 */
function buildDebtsView(loansDoc, contas) {
  const contasEmprestimo = (contas || []).filter(c => c.papel === 'emprestimo');
  const byDividaId = new Map(contasEmprestimo.filter(c => c.dividaId).map(c => [c.dividaId, c]));
  const freeContas = contasEmprestimo.filter(c => !c.dividaId).map(c => ({ id: c.id, rotulo: c.rotulo }));
  const allLoans = Object.values(loansDoc.items || {}).flatMap(entry => entry.loans || []);

  return allLoans.map(loan => {
    const linked = byDividaId.get(loan.id);
    if (linked) return { loan, state: 'linked', account: { id: linked.id, rotulo: linked.rotulo } };
    const suggestion = suggestLoanMatch(loan.institutionName, freeContas);
    if (suggestion) return { loan, state: 'suggested', account: suggestion };
    return { loan, state: 'unmatched', account: null, freeAccounts: freeContas };
  });
}

/** Projeção pública (allowlist) para HTTP — mesmo papel de `publicBill`/
 * `publicConsentStatus`: mesmo que `loansStore.read()` um dia devolva algo
 * fora do shape normal, esta função decide o que sai no ar.
 * @param {Loan} loan @returns {Loan} */
function publicLoan(loan) {
  return {
    id: loan.id, itemId: loan.itemId, institutionName: loan.institutionName, type: loan.type,
    originalAmount: loan.originalAmount, outstandingBalance: loan.outstandingBalance,
    cet: loan.cet, interestRate: loan.interestRate, termMonths: loan.termMonths,
    installmentsPaid: loan.installmentsPaid, installmentsRemaining: loan.installmentsRemaining,
    installmentsOverdue: loan.installmentsOverdue, contractDate: loan.contractDate, dueDate: loan.dueDate,
  };
}

module.exports = {
  normalizeLoan, filterActiveLoans, suggestLoanMatch, isKnownLoanId, buildDebtsView, publicLoan,
};
