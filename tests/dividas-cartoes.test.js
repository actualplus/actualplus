'use strict';
// Seção Dívidas de Contas: um cartão por conta de dívida (PLAN.md, "Dívidas fora da
// Pluggy", §4.2). Extrato > Loan da Pluggy vinculado > só o razão.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildDebtSection } = require('../actual/dividas-cartoes.js');

const fixture = name => JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'contratos', name), 'utf8'));

const CONTAS = [
  { id: 'fin', rotulo: 'Dívida Imóvel', papel: 'emprestimo', dividaId: 'IPOC-CEF' },
  { id: 'credora', rotulo: 'Empréstimo B', papel: 'emprestimo', dividaId: null },
  { id: 'mp', rotulo: 'Empréstimo A', papel: 'emprestimo', dividaId: 'IPOC-MP' },
  { id: 'quitado', rotulo: 'Quitado', papel: 'emprestimo', dividaId: null },
  { id: 'cc', rotulo: 'Conta Corrente A', papel: 'corrente' },
];
const ACCOUNTS = [
  { id: 'cc', name: 'Conta Corrente A', balance: 100000 },
  { id: 'fin', name: 'Dívida Imóvel', balance: -210000000 },
  { id: 'credora', name: 'Empréstimo B', balance: -180350000 },
  { id: 'mp', name: 'Empréstimo A', balance: -3030000 },
  { id: 'quitado', name: 'Quitado', balance: 0 },
];
const loan = (id, institutionName, extra = {}) => ({
  id, itemId: `item-${id}`, institutionName, type: 'LOAN', originalAmount: 60000000,
  outstandingBalance: 52000000, cet: 0.08, interestRate: 0.047, termMonths: 240,
  installmentsPaid: 50, installmentsRemaining: 190, installmentsOverdue: 0,
  contractDate: '2022-07-01', dueDate: '2046-07-01', ...extra,
});
const LOANS = /** @type {any} */ ({
  schemaVersion: 1,
  items: {
    'item-cef': { loans: [loan('IPOC-CEF', 'Caixa')], lastAttemptAt: null, lastAttemptState: 'success' },
    'item-mp': { loans: [loan('IPOC-MP', 'Mercado Pago', { cet: 1.752443, installmentsOverdue: 1 })],
      lastAttemptAt: null, lastAttemptState: 'success' },
    'item-x': { loans: [loan('IPOC-SOLTO', 'Banco Solto')], lastAttemptAt: null, lastAttemptState: 'success' },
  },
});
const CONTRACTS = {
  schemaVersion: 1,
  contas: { fin: fixture('banco-exemplo.json'), credora: fixture('credora-exemplo.json') },
};

function build(overrides = {}) {
  return buildDebtSection({
    contas: CONTAS, accounts: ACCOUNTS, loansDoc: LOANS, contractsDoc: CONTRACTS,
    freshnessById: {}, ledgerAt: (id, _date) => ({ fin: -210000000, credora: -180350000 })[id] ?? null,
    today: '2026-09-16', ...overrides,
  });
}

test('um cartão por conta de dívida com saldo, na ordem das contas; quitada e outro papel ficam fora', () => {
  assert.deepEqual(build().cards.map(c => c.accountId), ['fin', 'credora', 'mp']);
});

test('fonte: extrato vence o Loan vinculado; Loan sem extrato; nenhum dos dois = razão', () => {
  const { cards } = build({ contractsDoc: { schemaVersion: 1, contas: { fin: CONTRACTS.contas.fin } } });
  const by = Object.fromEntries(cards.map(c => [c.accountId, c]));
  assert.equal(by.fin.source, 'extrato');
  assert.equal(by.fin.institution, 'Banco Exemplo');
  assert.equal(by.mp.source, 'pluggy');
  assert.equal(by.mp.institution, 'Mercado Pago');
  assert.equal(by.credora.source, 'razao');
  assert.equal(by.credora.institution, null);
});

test('saldo devedor do cartão é o razão; o do banco vem separado e só com Loan vinculado', () => {
  const by = Object.fromEntries(build().cards.map(c => [c.accountId, c]));
  assert.equal(by.credora.balance, -180350000);
  assert.equal(by.credora.bank, null);
  assert.deepEqual(by.fin.bank, {
    cet: 0.08, installmentsPaid: 50, termMonths: 240, installmentsOverdue: 0, outstandingBalance: 52000000,
  });
});

test('conferência: diferença com sinal entre o razão e o extrato na data da última prestação paga', () => {
  const ok = build().cards.find(c => c.accountId === 'credora');
  assert.deepEqual(ok.reconciliation, { date: '2026-08-25', statement: -180350000, ledger: -180350000, difference: 0 });
  const off = build({ ledgerAt: () => -180000000 }).cards.find(c => c.accountId === 'credora');
  assert.equal(off.reconciliation.difference, 350000);
  const unreadable = build({ ledgerAt: () => null }).cards.find(c => c.accountId === 'credora');
  assert.equal(unreadable.reconciliation, null);
});

test('prestações: só as pagas, mais recente primeiro, até 12, com encargos e amortização derivados', () => {
  const by = Object.fromEntries(build().cards.map(c => [c.accountId, c]));
  assert.deepEqual(by.credora.installments, [
    { dueDate: '2026-08-25', paidDate: '2026-08-25', amount: 2600000, charges: 2950000, amortization: -350000,
      previousContract: null,
      breakdown: {
        balanceBefore: 180000000, balanceAfter: 180350000,
        interest: 1600000, correction: 900000, iof: 300000, insurance: null,
        fees: 150000, lateFees: null, charges: 2950000, amortization: -350000,
        interestRate: 1600000 / 180000000, correctionRate: 900000 / 180000000,
        costRate: 2950000 / 180000000,
      } },
  ]);
  assert.equal(by.fin.installments.length, 12);
  assert.equal(by.fin.installments[0].dueDate, '2026-09-01');
  assert.equal(by.fin.installments[0].charges, null);
  assert.equal(by.fin.installments.at(-1).dueDate, '2025-10-01');
});

test('contrato anterior: prestações dos dois por vencimento, as dele marcadas, e o custo anual com elas', () => {
  const credora = { ...fixture('credora-exemplo.json'), anteriores: [fixture('credora-anterior-exemplo.json')] };
  const card = build({ contractsDoc: { schemaVersion: 1, contas: { ...CONTRACTS.contas, credora } } })
    .cards.find(c => c.accountId === 'credora');
  const anterior = 'CONTRATO-TESTE-CREDORA-ANTERIOR';
  assert.deepEqual(card.installments.map(p => [p.dueDate, p.previousContract]), [
    ['2026-08-25', null], ['2026-07-25', anterior], ['2026-06-25', anterior], ['2026-05-25', anterior],
  ]);
  assert.equal(card.contract.numero, 'CONTRATO-TESTE-CREDORA');
  assert.deepEqual(card.reconciliation, { date: '2026-08-25', statement: -180350000, ledger: -180350000, difference: 0 });
  // Mesmo caso do teste de contratos-divida: (1 + 1,44638%)^12 − 1.
  assert.ok(Math.abs(card.effectiveAnnualCost - 0.1880607779375434) < 1e-12);
});

test('contrato projetado por allowlist; custo efetivo nulo com menos de três prestações', () => {
  const credora = build().cards.find(c => c.accountId === 'credora');
  assert.deepEqual(credora.contract, {
    numero: 'CONTRATO-TESTE-CREDORA',
    amortizacao: 'percentual-fixo', indexador: 'INPC',
    juros: { taxa: 0.0091, periodo: 'mensal' }, prestacao: 2600000, prazoRemanescente: null,
    desconto: 'folha', extratoEm: '2026-09-16',
  });
  assert.equal(credora.effectiveAnnualCost, null);
});

test('frescor da Parte A viaja no cartão', () => {
  const fresh = { id: 'mp', rotulo: 'Empréstimo A', lastEntryDate: '2026-07-28', daysSince: 50, stale: true };
  const mp = build({ freshnessById: { mp: fresh } }).cards.find(c => c.accountId === 'mp');
  assert.deepEqual(mp.freshness, { lastEntryDate: '2026-07-28', daysSince: 50, stale: true });
});

test('Loan sem conta vinculada continua na lista de conciliação; vinculado não aparece lá', () => {
  const { unlinked } = build();
  assert.deepEqual(unlinked.map(u => u.loan.id), ['IPOC-SOLTO']);
  assert.equal(unlinked[0].state, 'unmatched');
  assert.deepEqual(unlinked[0].freeAccounts, [
    { id: 'credora', rotulo: 'Empréstimo B' }, { id: 'quitado', rotulo: 'Quitado' },
  ]);
});

test('ação "atualizar pelo extrato": só nos cartões de conta papel emprestimo', () => {
  const { cards } = build();
  assert.ok(cards.length > 0);
  assert.deepEqual(cards.map(c => c.statementUpload), cards.map(() => true));
  // Conta de outro papel não ganha cartão (e, portanto, nem a ação), mesmo com saldo devedor.
  const outro = build({
    contas: [...CONTAS, { id: 'cartao', rotulo: 'Cartão', papel: 'cartao' }],
    accounts: [...ACCOUNTS, { id: 'cartao', name: 'Cartão', balance: -500000 }],
  });
  assert.equal(outro.cards.some(c => c.accountId === 'cartao'), false);
});

// Saldo do empréstimo no holerite ≠ saldo da conta no Actual: aviso no cartão da dívida, com a
// diferença e a data. Holerite mais recente com saldo para a conta; sem divergência, sem aviso.
const payslips = (saldo, month = '2026-09') => ({
  schemaVersion: 2, naturezas: {},
  holerites: { [`${month}:mensal`]: { competencia: month, tipo: 'mensal', disponibilidade: `${month}-30`, rubricas: [
    { codigo: '4001', descricao: 'CONSIGNADO', referencia: null, tipo: 'desconto', valor: 100, natureza: 'consignado',
      saldoDevedor: saldo, conta: 'credora' }] } },
});

test('holerite com saldo diferente do razão: o cartão traz o aviso com diferença e data', () => {
  const credora = build({ payslipDoc: payslips(170000000) }).cards.find(c => c.accountId === 'credora');
  assert.deepEqual(credora.payslipBalance,
    { month: '2026-09', informed: 170000000, actual: 180350000, difference: -10350000, date: '2026-09-30' });
});

test('holerite que bate com o razão, ou sem holerite, não gera aviso', () => {
  assert.equal(build({ payslipDoc: payslips(180350000) }).cards.find(c => c.accountId === 'credora').payslipBalance, null);
  assert.equal(build().cards.find(c => c.accountId === 'credora').payslipBalance, null);
  assert.equal(build({ payslipDoc: payslips(1) }).cards.find(c => c.accountId === 'mp').payslipBalance, null);
});


test('cartão publica a memória da amostra completa usada no custo anual', () => {
  const { annualCostDetails } = require('../actual/contratos-divida.js');
  const doc = { ...fixture('credora-exemplo.json'), anteriores: [fixture('credora-anterior-exemplo.json')] };
  const result = build({ contractsDoc: { schemaVersion: 1, contas: { credora: doc } } });
  const card = result.cards.find(c => c.accountId === 'credora');
  assert.equal(card.annualCostDetails.count, 4);
  assert.equal(card.annualCostDetails.firstDate, '2026-05-25');
  assert.equal(card.annualCostDetails.lastDate, '2026-08-25');
  assert.equal(card.annualCostDetails.annualRate, card.effectiveAnnualCost);
  assert.deepEqual(card.annualCostDetails, annualCostDetails(doc, '2026-09-16'));
});

test('contrato com saldo em aberto segue visível com a conta zerada ou ausente; sem contrato, zerada some', () => {
  const zeroed = ACCOUNTS.map(a => (a.id === 'credora' ? { ...a, balance: 0 } : a));
  assert.deepEqual(build({ accounts: zeroed }).cards.map(c => c.accountId), ['fin', 'credora', 'mp']);
  const absent = ACCOUNTS.filter(a => a.id !== 'credora');
  const cards = build({ accounts: absent }).cards;
  const credora = cards.find(c => c.accountId === 'credora');
  assert.equal(credora.name, 'Empréstimo B');
  assert.equal(credora.balance, 0);
  assert.equal(credora.source, 'extrato');
  assert.ok(!cards.some(c => c.accountId === 'quitado'));
});

// ─── Condições do contrato (empréstimo sem extrato nem Pluggy) ───────────────
const { applyTerms } = require('../actual/condicoes-divida.js');

const SEM_EXTRATO = [
  { id: 'livre', rotulo: 'Empréstimo Livre', papel: 'emprestimo', dividaId: null },
  { id: 'fin', rotulo: 'Dívida Imóvel', papel: 'emprestimo', dividaId: null },
  { id: 'mp', rotulo: 'Empréstimo A', papel: 'emprestimo', dividaId: 'IPOC-MP' },
];
const PRE_2 = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };

function buildConditions(terms, extra = {}) {
  const conditionsDoc = ['livre', 'fin', 'mp'].reduce((doc, id) => applyTerms(doc, id, terms, '2026-09-10'),
    { schemaVersion: 1, contas: {} });
  return buildDebtSection({
    contas: SEM_EXTRATO,
    accounts: [{ id: 'livre', name: 'Empréstimo Livre', balance: -100000 }, { id: 'fin', name: 'Dívida Imóvel', balance: -200000 },
      { id: 'mp', name: 'Empréstimo A', balance: -300000 }],
    loansDoc: LOANS, contractsDoc: { schemaVersion: 1, contas: { fin: fixture('banco-exemplo.json') } },
    freshnessById: {}, ledgerAt: (id) => ({ livre: -100000 })[id] ?? -1, today: '2026-09-16',
    conditionsDoc, indicatorsDoc: { series: { ipca: { value: 0.4, available: true } } }, ...extra,
  });
}

test('condições: só conta sem extrato e sem Loan vinculado é editável e traz a próxima correção', () => {
  const by = Object.fromEntries(buildConditions(PRE_2).cards.map(c => [c.accountId, c]));
  assert.equal(by.livre.conditionsEditable, true);
  assert.equal(by.fin.conditionsEditable, false);
  assert.equal(by.mp.conditionsEditable, false);
  assert.equal(by.fin.conditions, null);
  assert.equal(by.mp.conditions, null);
  assert.equal(by.livre.conditions.next.date, '2026-10-07');
  assert.equal(by.livre.conditions.next.from, '2026-09-10');
  assert.equal(by.livre.conditions.next.estimate, Math.round(100000 * (1.02 ** (27 / 30) - 1)));
  assert.ok(Math.abs(by.livre.conditions.annualCost - (1.02 ** 12 - 1)) < 1e-12);
  assert.equal(by.livre.source, 'razao');
});

test('condições: sem condições salvas, a conta elegível aparece editável e sem estimativa', () => {
  const card = buildConditions(PRE_2, { conditionsDoc: { schemaVersion: 1, contas: {} } })
    .cards.find(c => c.accountId === 'livre');
  assert.equal(card.conditionsEditable, true);
  assert.equal(card.conditions, null);
});

test('condições: estimativa com índice usa o último valor conhecido; sem o índice não estima', () => {
  const indexed = { ...PRE_2, tipo: 'indice-taxa', indice: { chave: 'ipca', percentualCdi: null } };
  const withKnown = buildConditions(indexed).cards.find(c => c.accountId === 'livre');
  assert.equal(withKnown.conditions.next.estimate,
    Math.round(100000 * ((1.02 * 1.004) ** (27 / 30) - 1)));
  const unknown = buildConditions(indexed, { indicatorsDoc: { series: {} } }).cards.find(c => c.accountId === 'livre');
  assert.equal(unknown.conditions.next.estimate, null);
  assert.equal(unknown.conditions.annualCost, null);
});

test('conta com extrato traz a opção de separar juros e se há pagamento antigo a dividir', () => {
  const { priceStatement } = require('./_extrato-price.js');
  const contractsDoc = { schemaVersion: 1, contas: { ...CONTRACTS.contas, credora: priceStatement() } };
  const by = overrides => Object.fromEntries(build({ contractsDoc, ...overrides }).cards.map(c => [c.accountId, c]));
  assert.deepEqual(by().credora.statementSplit, { enabled: true, past: true });
  assert.equal(by().mp.statementSplit, null, 'sem extrato');
  assert.deepEqual(by().fin.statementSplit, { enabled: false, past: false }, 'só os juros da próxima prestação');
  const off = by({ conditionsDoc: { schemaVersion: 1, contas: {}, extratos: { credora: { separarJuros: false } } } });
  assert.deepEqual(off.credora.statementSplit, { enabled: false, past: true });
});
