'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { normalizeLoan, filterActiveLoans } = require('../actual/loans.js');

/** Saldo/parcelas/taxa no formato aninhado real da API (achado em produção,
 * 25/08/2026 — ver o comentário de `normalizeLoan`).
 * @param {{id?: string, type?: string, outstandingBalance?: number, [key: string]: any}} [opts] */
function rawLoan({ id = 'IPOC-1', type = 'FINANCING', outstandingBalance, ...rest } = {}) {
  return {
    ipocCode: id, type, contractAmount: 25000050, CET: 1.752443,
    interestRates: [{ preFixedRate: 1.6235, postFixedRate: 0, taxPeriodicity: 'YEARLY', taxType: 'EFFECTIVE' }],
    payments: { contractOutstandingBalance: outstandingBalance },
    installments: {
      totalNumberOfInstallments: 360, paidInstallments: 24,
      contractRemainingNumber: 336, pastDueInstallments: 0,
    },
    contractDate: '2024-01-15', dueDate: '2026-09-10',
    ...rest,
  };
}

test('normalizeLoan mapeia os campos aninhados reais e converte valores para centavos', () => {
  const loan = normalizeLoan({
    raw: rawLoan({ outstandingBalance: 180000 }),
    itemId: 'item-1', institutionName: 'CEF',
  });
  assert.deepEqual(loan, {
    id: 'IPOC-1', itemId: 'item-1', institutionName: 'CEF', type: 'FINANCING',
    originalAmount: 2500005000, outstandingBalance: 18000000, cet: 1.752443, interestRate: 1.6235,
    termMonths: 360, installmentsPaid: 24, installmentsRemaining: 336, installmentsOverdue: 0,
    contractDate: '2024-01-15', dueDate: '2026-09-10',
  });
});

test('normalizeLoan: campo ausente vira null, nunca zero', () => {
  const loan = normalizeLoan({ raw: { ipocCode: 'IPOC-2', type: 'PERSONAL_CREDIT' }, itemId: 'item-1', institutionName: 'CEF' });
  assert.equal(loan.originalAmount, null);
  assert.equal(loan.outstandingBalance, null);
  assert.equal(loan.cet, null);
  assert.equal(loan.termMonths, null);
  assert.equal(loan.installmentsRemaining, null);
});

test('normalizeLoan: taxa cai para postFixedRate quando preFixedRate ausente', () => {
  const loan = normalizeLoan({
    raw: { ipocCode: 'IPOC-2', type: 'PERSONAL_CREDIT', interestRates: [{ postFixedRate: 1.2 }] },
    itemId: 'item-1', institutionName: 'CEF',
  });
  assert.equal(loan.interestRate, 1.2);
});

test('normalizeLoan: id cai para providerId, depois id cru, quando ipocCode ausente', () => {
  assert.equal(normalizeLoan({ raw: { providerId: 'PROV-1' }, itemId: 'i', institutionName: '' }).id, 'PROV-1');
  assert.equal(normalizeLoan({ raw: { id: 'RAW-1' }, itemId: 'i', institutionName: '' }).id, 'RAW-1');
  assert.equal(normalizeLoan({ raw: {}, itemId: 'i', institutionName: '' }).id, '');
});

const financiamento = normalizeLoan({
  raw: rawLoan({ id: 'IPOC-1', type: 'FINANCING', outstandingBalance: 180000 }),
  itemId: 'item-1', institutionName: 'CEF',
});
const chequeEspecialComoLoan = normalizeLoan({
  raw: rawLoan({ id: 'IPOC-CE', type: 'CHEQUE_ESPECIAL', outstandingBalance: 500 }),
  itemId: 'item-1', institutionName: 'CEF',
});
const creditoPessoalAtivo = normalizeLoan({
  raw: rawLoan({ id: 'IPOC-2', type: 'PERSONAL_CREDIT', outstandingBalance: 3000 }),
  itemId: 'item-2', institutionName: 'Nubank',
});
const contratoQuitado = normalizeLoan({
  raw: rawLoan({ id: 'IPOC-3', type: 'PERSONAL_CREDIT', outstandingBalance: 0 }),
  itemId: 'item-2', institutionName: 'Nubank',
});

test('filterActiveLoans: exclui CHEQUE_ESPECIAL — o P0 já trata cheque especial', () => {
  const out = filterActiveLoans([financiamento, chequeEspecialComoLoan]);
  assert.deepEqual(out.map(l => l.id), ['IPOC-1']);
});

test('filterActiveLoans: exclui contrato quitado (saldo zero)', () => {
  const out = filterActiveLoans([creditoPessoalAtivo, contratoQuitado]);
  assert.deepEqual(out.map(l => l.id), ['IPOC-2']);
});

test('filterActiveLoans: exclui saldo ausente (null) — nunca trata ausência como ativo', () => {
  const semSaldo = normalizeLoan({ raw: { ipocCode: 'IPOC-4', type: 'FINANCING' }, itemId: 'item-1', institutionName: 'CEF' });
  assert.deepEqual(filterActiveLoans([semSaldo]), []);
});

test('filterActiveLoans: deduplica por id (IPOC/providerId), mantém a primeira ocorrência', () => {
  const duplicado = normalizeLoan({
    raw: rawLoan({ id: 'IPOC-1', type: 'FINANCING', outstandingBalance: 175000 }),
    itemId: 'item-1', institutionName: 'CEF',
  });
  const out = filterActiveLoans([financiamento, duplicado]);
  assert.equal(out.length, 1);
  assert.equal(out[0].outstandingBalance, 18000000);
});

test('filterActiveLoans: descarta entradas sem id', () => {
  const semId = normalizeLoan({ raw: { type: 'FINANCING', outstandingBalance: 100000 }, itemId: 'item-1', institutionName: 'CEF' });
  assert.deepEqual(filterActiveLoans([semId]), []);
});

const { suggestLoanMatch, isKnownLoanId, buildDebtsView, publicLoan } = require('../actual/loans.js');

test('suggestLoanMatch: casa por nome fuzzy da instituição contra o rótulo da conta livre', () => {
  const contas = [{ id: 'a1', rotulo: 'Banco Exemplo Financiamento' }, { id: 'a2', rotulo: 'Empréstimo Digital' }];
  assert.deepEqual(suggestLoanMatch('Banco Exemplo', contas), { id: 'a1', rotulo: 'Banco Exemplo Financiamento' });
});

test('suggestLoanMatch: sem candidata quando nenhum rótulo bate', () => {
  const contas = [{ id: 'a1', rotulo: 'Dívida Banco Exemplo' }];
  assert.equal(suggestLoanMatch('Conta Corrente A', contas), null);
});

test('suggestLoanMatch: ambíguo (2+ candidatas) não sugere nada', () => {
  const contas = [{ id: 'a1', rotulo: 'Banco Exemplo Imóvel' }, { id: 'a2', rotulo: 'Banco Exemplo Consignado' }];
  assert.equal(suggestLoanMatch('Banco Exemplo', contas), null);
});

test('suggestLoanMatch: institutionName vazio nunca sugere', () => {
  assert.equal(suggestLoanMatch('', [{ id: 'a1', rotulo: 'Financiamento Exemplo' }]), null);
});

/** @type {LoansDocument} */
const LOANS_DOC = {
  schemaVersion: 1,
  items: {
    'item-1': { loans: [{ ...financiamento }], lastAttemptAt: null, lastAttemptState: 'success' },
    'item-2': { loans: [{ ...creditoPessoalAtivo }], lastAttemptAt: null, lastAttemptState: 'success' },
  },
};

test('isKnownLoanId: true para dívida ativa conhecida, false para desconhecida ou null', () => {
  assert.equal(isKnownLoanId(LOANS_DOC, 'IPOC-1'), true);
  assert.equal(isKnownLoanId(LOANS_DOC, 'IPOC-desconhecido'), false);
  assert.equal(isKnownLoanId(LOANS_DOC, null), false);
});

test('buildDebtsView: conta com dividaId batendo aparece como linked', () => {
  const contas = [{ id: 'a1', rotulo: 'Financiamento Exemplo', papel: 'emprestimo', dividaId: 'IPOC-1' }];
  const view = buildDebtsView(LOANS_DOC, contas);
  const entry = view.find(e => e.loan.id === 'IPOC-1');
  assert.equal(entry.state, 'linked');
  assert.deepEqual(entry.account, { id: 'a1', rotulo: 'Financiamento Exemplo' });
});

test('buildDebtsView: conta livre com nome batendo vira suggested', () => {
  const contas = [{ id: 'a1', rotulo: 'CEF Imóvel', papel: 'emprestimo', dividaId: null }];
  const view = buildDebtsView(LOANS_DOC, contas);
  const entry = view.find(e => e.loan.id === 'IPOC-1');
  assert.equal(entry.state, 'suggested');
  assert.deepEqual(entry.account, { id: 'a1', rotulo: 'CEF Imóvel' });
});

test('buildDebtsView: sem candidata vira unmatched, com a lista de contas livres', () => {
  const contas = [{ id: 'a1', rotulo: 'Empréstimo Banco', papel: 'emprestimo', dividaId: null }];
  const view = buildDebtsView(LOANS_DOC, contas);
  const entry = view.find(e => e.loan.id === 'IPOC-1');
  assert.equal(entry.state, 'unmatched');
  assert.equal(entry.account, null);
  assert.deepEqual(entry.freeAccounts, [{ id: 'a1', rotulo: 'Empréstimo Banco' }]);
});

test('buildDebtsView: conta vinculada a OUTRA dívida nunca aparece como livre/sugerida', () => {
  const contas = [{ id: 'a1', rotulo: 'Conta Corrente A', papel: 'emprestimo', dividaId: 'IPOC-2' }];
  const view = buildDebtsView(LOANS_DOC, contas);
  const entry = view.find(e => e.loan.id === 'IPOC-1');
  assert.equal(entry.state, 'unmatched');
  assert.deepEqual(entry.freeAccounts, []);
});

test('buildDebtsView: contas de outros papéis nunca entram na conciliação', () => {
  const contas = [{ id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente', dividaId: null }];
  const view = buildDebtsView(LOANS_DOC, contas);
  assert.equal(view.find(e => e.loan.id === 'IPOC-1').state, 'unmatched');
});

test('publicLoan: allowlist exata dos campos do domínio', () => {
  assert.deepEqual(Object.keys(publicLoan(financiamento)).sort(), Object.keys(financiamento).sort());
});
