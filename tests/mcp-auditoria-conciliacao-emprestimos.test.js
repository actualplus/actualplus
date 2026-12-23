'use strict';
// Ferramenta MCP `auditoria_conciliacao` (AUD-02), check `loans`: conciliação
// somente leitura entre o extrato contratual já gravado e o razão na data
// efetiva do saldo. Fixtures sintéticas, sem rede, sem credenciais e sem dados
// pessoais. O caminho real usa banco do orçamento em memória + `consultarConciliacao`.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { consultarConciliacao } = require('../actual/conciliacao.js');
const MODULO = require('../daemon/ferramentas/modulos/99-auditoria-conciliacao.js');

const TOOL = 'auditoria_conciliacao';
const DE = '2026-06-01';
const ATE = '2026-06-30';
const AS_OF = '2026-06-20';
const EMPRESTIMO = 'Empréstimo Aurora';

// O nome/rótulo é o papel configurado; sem isto `accountType` trataria a conta
// como corrente. Cada arquivo de teste roda em processo próprio.
config.actualBudget.contas = [{ id: 'e1', rotulo: EMPRESTIMO, papel: 'emprestimo', dividaId: 'd1' }];

const SCHEMA_REAL = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');
const SCHEMA_COLETA = fs.readFileSync(
  path.join(__dirname, '..', 'db', 'migrations', '010-execucoes-coleta.sql'), 'utf8');

/** Banco em memória com o schema real do orçamento e da auditoria da coleta. */
function bancoReal() {
  const db = new Database(':memory:');
  db.exec(SCHEMA_REAL);
  db.exec(SCHEMA_COLETA);
  return db;
}

/** Conta de empréstimo no formato do banco (sem integração por padrão). */
function contaEmprestimo({ id = 'e1', nome = EMPRESTIMO, sync = null, externalId = null } = {}) {
  return { id, nome, sync, externalId };
}

/** Transação sintética no razão. */
function tx(over = {}) {
  return { id: 't1', acct: 'e1', amount: -100000, date: '2026-06-10',
    isParent: 0, isChild: 0, parentId: null, transferredId: null, financialId: null,
    category: null, notes: null, importedDescription: null, raw: null, tombstone: 0, ...over };
}

/** Prestação sintética no formato do extrato contratual. */
function prestacao(over = {}) {
  return { vencimento: '2026-06-10', pagamento: '2026-06-10', saldoAnterior: 120000,
    juros: 2000, correcao: null, iof: null, seguro: null, taxas: null, mora: null,
    amortizacao: null, amortizacaoJuros: null, fgts: null, prestacao: 20000,
    saldoApos: 100000, ...over };
}

/** Registro da conta no store de contratos: contrato atual e, opcionalmente, anteriores.
 * @param {{extratoEm?: string, prestacoes?: any[], anteriores?: any[]}} [over] */
function registro({ extratoEm = '2026-06-15', prestacoes = [prestacao()], anteriores } = {}) {
  return { contrato: { numero: 'C-1', extratoEm }, prestacoes,
    ...(anteriores ? { anteriores } : {}) };
}

/** Documento com um registro por conta. @param {Record<string, any>} [contas] */
function contratosDoc(contas = { e1: registro() }) {
  return { schemaVersion: 1, contas };
}

/** Documento de empréstimos Pluggy por item. */
function loansDoc(outstanding = 120000) {
  return { schemaVersion: 1, items: { item1: { loans: [{ id: 'd1', itemId: 'item1',
    institutionName: 'Banco Exemplo', type: 'LOAN', originalAmount: 120000,
    outstandingBalance: outstanding, cet: null, interestRate: null, termMonths: null,
    installmentsPaid: null, installmentsRemaining: null, installmentsOverdue: null,
    contractDate: null, dueDate: null }], lastAttemptAt: '2026-06-20T12:00:00.000Z',
  lastAttemptState: 'success' } } };
}

/** Banco real com contas e transações. */
function bancoDeEmprestimo({ contas = [contaEmprestimo()], transacoes = [tx()] } = {}) {
  const db = bancoReal();
  const inserirConta = db.prepare(`INSERT INTO accounts
    (id, name, account_sync_source, account_id) VALUES (?, ?, ?, ?)`);
  for (const conta of contas) inserirConta.run(conta.id, conta.nome, conta.sync, conta.externalId);
  const inserirTx = db.prepare(`INSERT INTO transactions
    (id, acct, amount, date, isParent, isChild, parent_id, tombstone, transferred_id,
     financial_id, category, notes, imported_description, raw_synced_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const item of transacoes) {
    inserirTx.run(item.id, item.acct, item.amount, Number(item.date.replaceAll('-', '')),
      item.isParent, item.isChild, item.parentId, item.tombstone, item.transferredId,
      item.financialId, item.category, item.notes, item.importedDescription, item.raw);
  }
  return db;
}

/** Fonte MCP real: banco em memória e caches de contrato/Pluggy injetados. */
function fontesDoBanco(db, { contracts = contratosDoc(), loans = loansDoc(),
  snapshot = null } = {}) {
  const sources = fakeSources();
  sources.conciliacao = async query => consultarConciliacao({ ...query, orcamentos: ['b'] },
    { db, auditDb: db, balanceSnapshot: snapshot, contractsDoc: contracts, loansDoc: loans });
  return sources;
}

const ask = (sources, args = {}) => runTool(sources, TOOL,
  { de: DE, ate: ATE, asOf: AS_OF, checks: ['loans'], ...args });

/** Executa um cenário real e fecha o banco. */
async function comBanco(opcoes, fn, docs = {}) {
  const db = bancoDeEmprestimo(opcoes);
  try {
    return await fn(fontesDoBanco(db, docs), db);
  } finally {
    db.close();
  }
}

/** Leitura sintética da fonte, para cenários de contrato sem banco. */
function itemEmprestimo(over = {}) {
  return { accountId: 'e1', name: EMPRESTIMO, accountType: 'loan', currency: 'BRL',
    contractFound: true, ledgerCoverage: 'ok', ledgerBalance: -100000, ledgerEntries: 3,
    pluggyOutstanding: null,
    balance: { status: 'ok', dueDate: '2026-06-10', paidDate: '2026-06-10',
      balanceDate: '2026-06-10', balanceAfter: 100000, extractDate: '2026-06-15' }, ...over };
}

/** Fonte sintética com contas e bloco de empréstimos.
 * @param {{contas?: any[], itens?: any[], loans?: any}} [opcoes] */
function fonteSintetica({ contas = [contaEmprestimo()], itens = [itemEmprestimo()],
  loans = { estado: 'ok', motivo: null, accounts: itens } } = {}) {
  const sources = fakeSources();
  sources.conciliacao = async () => ({ estado: 'ok', motivo: null,
    inicioCaptura: '2026-06-01T00:00:00.000Z', contaId: null, snapshot: null,
    accounts: contas.map(conta => ({ id: conta.id, name: conta.nome, currency: 'BRL',
      integrated: false, balanceIntegrated: false, accountType: 'loan', offbudget: false,
      closed: false })), sourceItems: [], ledgerItems: [], collection: [],
    ...(loans === undefined ? {} : { loans }) });
  return sources;
}

test('LOAN.1: saldo após a prestação paga bate com o razão na data do pagamento', async () => {
  await comBanco({}, async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.meta.checks.loans.status, 'ok');
    assert.equal(out.meta.checks.loans.conferidas, 1);
    assert.equal(out.meta.checks.loans.semDivergencia, 1);
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.confidence, 'confirmed');
    assert.equal(issue.amount, 1000);
    assert.equal(issue.date, '2026-06-10');
    assert.equal(issue.evidence.statementBalance, 1000);
    assert.equal(issue.evidence.ledgerBalance, -1000);
    assert.equal(issue.evidence.expectedLedger, -1000);
    assert.equal(issue.evidence.difference, 0);
    assert.equal(issue.evidence.dueDate, '2026-06-10');
    assert.equal(issue.evidence.paidDate, '2026-06-10');
    assert.equal(issue.evidence.pluggyOutstanding, 5000);
    assert.equal(issue.sourceRefs[0].source, 'extrato_contratual');
    assert.equal(JSON.stringify(out).includes('C-1'), false);
  }, { loans: loansDoc(500000) });
});

test('LOAN.2: divergência confirmada usa a convenção do razão (passivo negativo)', async () => {
  await comBanco({ transacoes: [tx({ amount: -90000 })] }, async sources => {
    const out = await ask(sources);
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'loan_balance_mismatch');
    assert.equal(issue.confidence, 'confirmed');
    assert.equal(issue.amount, 100);
    assert.equal(issue.evidence.difference, 100);
    assert.equal(issue.evidence.ledgerBalance, -900);
    assert.equal(issue.evidence.statementBalance, 1000);
    assert.equal(out.meta.checks.loans.status, 'ok');
    assert.equal(out.meta.checks.loans.divergentes, 1);
    assert.equal(out.resumo.porMoeda[0].total, 1);
    assert.equal(out.resumo.porMoeda[0].magnitude, 100);
  });
});

test('LOAN.3: natureza divergente não compara valor e deixa a diferença indisponível', async () => {
  await comBanco({
    contas: [contaEmprestimo({ id: 'e2', nome: 'Conta Corrente Aurora' })],
    transacoes: [tx({ acct: 'e2' })],
  }, async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.loans.status, 'partial');
    assert.equal(out.meta.checks.loans.motivo, 'natureza_divergente');
    assert.equal(out.meta.checks.loans.naturezaIncompativel, 1);
    assert.deepEqual(out.ocorrencias, []);
    assert.equal(out.contas[0].loan.difference, null);
    assert.equal(out.contas[0].loan.statementBalance, null);
  }, { contracts: contratosDoc({ e2: registro() }) });
});

test('LOAN.4: moeda incompatível não compara valor nominal', async () => {
  await comBanco({ contas: [contaEmprestimo({ nome: 'Empréstimo Aurora USD' })] }, async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.loans.status, 'partial');
    assert.equal(out.meta.checks.loans.motivo, 'moeda_incomparavel');
    assert.equal(out.meta.checks.loans.moedaIncomparavel, 1);
    assert.deepEqual(out.ocorrencias, []);
    assert.equal(out.contas[0].loan.difference, null);
  });
});

test('LOAN.5: conta de empréstimo sem extrato fica partial com diferença nula', async () => {
  const out = await ask(fonteSintetica({ itens: [itemEmprestimo({ contractFound: false,
    balance: null, ledgerCoverage: null, ledgerBalance: null, ledgerEntries: null })] }));
  assert.equal(out.meta.checks.loans.status, 'partial');
  assert.equal(out.meta.checks.loans.motivo, 'sem_extrato_do_contrato');
  assert.equal(out.meta.checks.loans.semContrato, 1);
  assert.deepEqual(out.ocorrencias, []);
  assert.equal(out.contas[0].loan.difference, null);
});

test('LOAN.6: contrato sem conta vinculada não inventa comparação', async () => {
  const out = await ask(fonteSintetica({ contas: [], itens: [itemEmprestimo({
    accountType: null, currency: null })] }));
  assert.equal(out.meta.checks.loans.status, 'partial');
  assert.equal(out.meta.checks.loans.motivo, 'vinculo_incompleto');
  assert.equal(out.meta.checks.loans.semVinculo, 1);
  assert.deepEqual(out.ocorrencias, []);
});

test('LOAN.7: zero é válido e concilia quando os dois lados são zero', async () => {
  const out = await ask(fonteSintetica({ itens: [itemEmprestimo({ ledgerBalance: 0,
    balance: { status: 'ok', dueDate: '2026-06-10', paidDate: '2026-06-10',
      balanceDate: '2026-06-10', balanceAfter: 0, extractDate: '2026-06-15' } })] }),
  { includeMatched: true });
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'matched');
  assert.equal(issue.amount, 0);
  assert.equal(issue.evidence.difference, 0);
  assert.equal(out.meta.checks.loans.semDivergencia, 1);
});

test('LOAN.8: razão sem cobertura devolve unavailable e não confirma divergência', async () => {
  await comBanco({ transacoes: [] }, async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.loans.status, 'partial');
    assert.equal(out.meta.checks.loans.motivo, 'sem_cobertura_do_razao');
    assert.equal(out.meta.checks.loans.semCoberturaRazao, 1);
    assert.deepEqual(out.ocorrencias, []);
    assert.equal(out.contas[0].loan.status, 'unavailable');
    assert.equal(out.contas[0].loan.difference, null);
  });
});

test('LOAN.9: sem fonte de empréstimos a checagem fica unavailable', async () => {
  const out = await ask(fonteSintetica({ loans: null }));
  assert.equal(out.meta.checks.loans.status, 'unavailable');
  assert.equal(out.meta.checks.loans.motivo, 'fonte_emprestimos_indisponivel');
  const indisponivel = await ask(fonteSintetica({ loans: { estado: 'unavailable',
    motivo: 'fonte_emprestimos_indisponivel', accounts: [] } }));
  assert.equal(indisponivel.meta.checks.loans.status, 'unavailable');
  assert.deepEqual(indisponivel.ocorrencias, []);
});

test('LOAN.10: corte antes da emissão do extrato não usa evidência futura', async () => {
  await comBanco({}, async sources => {
    const antes = await ask(sources, { asOf: '2026-06-14' });
    assert.equal(antes.meta.checks.loans.status, 'partial');
    assert.equal(antes.meta.checks.loans.motivo, 'evidencia_posterior_ao_corte');
    assert.deepEqual(antes.ocorrencias, []);
    assert.equal(antes.contas[0].loan.statementBalance, null);
    assert.equal(antes.contas[0].loan.difference, null);
    const depois = await ask(sources, { asOf: '2026-06-15', includeMatched: true });
    assert.equal(depois.meta.checks.loans.status, 'ok');
    assert.equal(depois.ocorrencias[0].kind, 'matched');
  });
});

test('LOAN.11: pagamento antecipado compara na data do pagamento, não no vencimento', async () => {
  await comBanco({ transacoes: [
    tx({ id: 'abertura', amount: -120000, date: '2026-06-01' }),
    tx({ id: 'pagamento', amount: 20000, date: '2026-06-05' }),
    tx({ id: 'encargo', amount: -5000, date: '2026-06-08' }),
  ] }, async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.ocorrencias[0].kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(out.ocorrencias[0].date, '2026-06-05');
    assert.equal(out.ocorrencias[0].evidence.paidDate, '2026-06-05');
    assert.equal(out.ocorrencias[0].evidence.dueDate, '2026-06-10');
  }, { contracts: contratosDoc({ e1: registro({ prestacoes: [
    prestacao({ vencimento: '2026-06-10', pagamento: '2026-06-05', saldoApos: 100000 }),
  ] }) }) });
});

test('LOAN.12: pagamento atrasado também compara na data do pagamento', async () => {
  await comBanco({ transacoes: [
    tx({ id: 'abertura', amount: -120000, date: '2026-06-01' }),
    tx({ id: 'pagamento', amount: 30000, date: '2026-06-15' }),
  ] }, async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.ocorrencias[0].kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(out.ocorrencias[0].date, '2026-06-15');
  }, { contracts: contratosDoc({ e1: registro({ extratoEm: '2026-06-20', prestacoes: [
    prestacao({ vencimento: '2026-06-10', pagamento: '2026-06-15', saldoApos: 90000 }),
  ] }) }) });
});

test('LOAN.13: contrato atual manda no refinanciamento; anterior não completa saldo ausente', async () => {
  const anteriores = [{ contrato: { numero: 'C-0', extratoEm: '2026-05-30' }, prestacoes: [
    prestacao({ vencimento: '2026-05-10', pagamento: '2026-05-10', saldoApos: 120000 }),
  ] }];
  await comBanco({}, async sources => {
    const semAtual = await ask(sources);
    assert.equal(semAtual.meta.checks.loans.status, 'partial');
    assert.equal(semAtual.meta.checks.loans.motivo, 'sem_saldo_no_extrato');
    assert.deepEqual(semAtual.ocorrencias, []);
  }, { contracts: contratosDoc({ e1: registro({ anteriores, prestacoes: [
    prestacao({ vencimento: '2026-07-10', pagamento: null, saldoApos: null }),
  ] }) }) });
  await comBanco({}, async sources => {
    const comAtual = await ask(sources, { includeMatched: true });
    assert.equal(comAtual.ocorrencias[0].kind, 'matched');
    assert.equal(comAtual.ocorrencias[0].evidence.statementBalance, 1000);
  }, { contracts: contratosDoc({ e1: registro({ anteriores }) }) });
});

test('LOAN.14: empate de data de pagamento desempata pelo vencimento mais recente', async () => {
  await comBanco({ transacoes: [
    tx({ id: 'abertura', amount: -120000, date: '2026-06-01' }),
    tx({ id: 'pagamento', amount: 20000, date: '2026-06-05' }),
  ] }, async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.ocorrencias[0].kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(out.ocorrencias[0].evidence.statementBalance, 1000);
    assert.equal(out.ocorrencias[0].evidence.dueDate, '2026-06-10');
  }, { contracts: contratosDoc({ e1: registro({ prestacoes: [
    prestacao({ vencimento: '2026-06-01', pagamento: '2026-06-05', saldoApos: 110000 }),
    prestacao({ vencimento: '2026-06-10', pagamento: '2026-06-05', saldoApos: 100000 }),
  ] }) }) });
});

test('LOAN.15: igual valor absoluto em datas diferentes não é o mesmo fato', async () => {
  const snapshot = { checkedAt: '2026-06-20T12:00:00.000Z', rows: [
    { accountId: 'e1', kind: 'BANK', currency: 'BRL', ledger: -90000, bank: -100000,
      diff: 10000, deferred: false, externalAsOf: null },
  ] };
  await comBanco({
    contas: [contaEmprestimo({ sync: 'pluggyai', externalId: 'p-e1' })],
    transacoes: [tx({ amount: -90000 })],
  }, async sources => {
    const out = await ask(sources, { checks: ['balances', 'loans'] });
    const kinds = out.ocorrencias.map(item => item.kind).sort();
    assert.deepEqual(kinds, ['balance_divergent', 'loan_balance_mismatch']);
    const emprestimo = out.ocorrencias.find(item => item.kind === 'loan_balance_mismatch');
    const saldo = out.ocorrencias.find(item => item.kind === 'balance_divergent');
    assert.equal(emprestimo.date, '2026-06-10');
    assert.equal(saldo.date, '2026-06-20');
    assert.equal(out.resumo.total, 2);
    assert.equal(out.resumo.fatosCompartilhados.length, 0);
    assert.equal(out.resumo.porMoeda[0].magnitudeSaldo, 100);
    assert.equal(out.resumo.porMoeda[0].magnitudeLancamentos, 100);
    assert.equal(out.resumo.porMoeda[0].magnitude, 200);
  }, { snapshot });
});

test('LOAN.15b: sinais opostos na mesma data não são o mesmo fato', async () => {
  const snapshot = { checkedAt: '2026-06-20T12:00:00.000Z', rows: [
    { accountId: 'e1', kind: 'BANK', currency: 'BRL', ledger: -90000, bank: -80000,
      diff: -10000, deferred: false, externalAsOf: null },
  ] };
  await comBanco({
    contas: [contaEmprestimo({ sync: 'pluggyai', externalId: 'p-e1' })],
    transacoes: [tx({ amount: -90000 })],
  }, async sources => {
    const out = await ask(sources, { checks: ['balances', 'loans'] });
    const emprestimo = out.ocorrencias.find(item => item.kind === 'loan_balance_mismatch');
    const saldo = out.ocorrencias.find(item => item.kind === 'balance_divergent');
    assert.equal(emprestimo.date, saldo.date);
    assert.equal(emprestimo.amount, 100);
    assert.equal(saldo.amount, -100);
    assert.equal(out.resumo.total, 2);
    assert.equal(out.resumo.fatosCompartilhados.length, 0);
    assert.equal(out.resumo.porMoeda[0].magnitudeSaldo, 100);
    assert.equal(out.resumo.porMoeda[0].magnitudeLancamentos, 100);
    assert.equal(out.resumo.porMoeda[0].magnitude, 200);
  }, { snapshot, contracts: contratosDoc({ e1: registro({ extratoEm: '2026-06-20',
    prestacoes: [prestacao({ pagamento: '2026-06-20', saldoApos: 100000 })] }) }) });
});

test('LOAN.15c: mesma data e valor com contrapartes diferentes não deduplica', async () => {
  const snapshot = { checkedAt: '2026-06-20T12:00:00.000Z', rows: [
    { accountId: 'e1', kind: 'BANK', currency: 'BRL', ledger: -90000, bank: -100000,
      diff: 10000, deferred: false, externalAsOf: null },
  ] };
  await comBanco({
    contas: [contaEmprestimo({ sync: 'pluggyai', externalId: 'p-e1' })],
    transacoes: [tx({ amount: -95000 })],
  }, async sources => {
    const out = await ask(sources, { checks: ['balances', 'loans'] });
    const emprestimo = out.ocorrencias.find(item => item.kind === 'loan_balance_mismatch');
    const saldo = out.ocorrencias.find(item => item.kind === 'balance_divergent');
    assert.equal(emprestimo.date, saldo.date);
    assert.equal(emprestimo.amount, saldo.amount);
    assert.equal(emprestimo.evidence.ledgerBalance, -950);
    assert.equal(saldo.evidence.ledger, -900);
    assert.equal(out.resumo.total, 2);
    assert.equal(out.resumo.fatosCompartilhados.length, 0);
    assert.equal(out.resumo.porMoeda[0].magnitudeSaldo, 100);
    assert.equal(out.resumo.porMoeda[0].magnitudeLancamentos, 100);
    assert.equal(out.resumo.porMoeda[0].magnitude, 200);
  }, { snapshot, contracts: contratosDoc({ e1: registro({ extratoEm: '2026-06-20',
    prestacoes: [prestacao({ pagamento: '2026-06-20', saldoApos: 105000 })] }) }) });
});

test('LOAN.15d: fato idêntico comprovado entra uma vez na magnitude e no fato compartilhado', async () => {
  const snapshot = { checkedAt: '2026-06-20T12:00:00.000Z', rows: [
    { accountId: 'e1', kind: 'BANK', currency: 'BRL', ledger: -90000, bank: -100000,
      diff: 10000, deferred: false, externalAsOf: null },
  ] };
  await comBanco({
    contas: [contaEmprestimo({ sync: 'pluggyai', externalId: 'p-e1' })],
    transacoes: [tx({ amount: -90000 })],
  }, async sources => {
    const out = await ask(sources, { checks: ['balances', 'loans'] });
    const kinds = out.ocorrencias.map(item => item.kind).sort();
    assert.deepEqual(kinds, ['balance_divergent', 'loan_balance_mismatch']);
    const emprestimo = out.ocorrencias.find(item => item.kind === 'loan_balance_mismatch');
    const saldo = out.ocorrencias.find(item => item.kind === 'balance_divergent');
    assert.equal(emprestimo.date, '2026-06-20');
    assert.equal(saldo.date, '2026-06-20');
    assert.equal(emprestimo.amount, saldo.amount);
    assert.equal(out.resumo.total, 2);
    const compartilhado = out.resumo.fatosCompartilhados
      .find(fato => fato.motivo === 'mesma_divergencia_de_saldo');
    assert.equal(compartilhado.issueIds.length, 2);
    assert.equal(out.resumo.porMoeda[0].magnitudeSaldo, 0);
    assert.equal(out.resumo.porMoeda[0].magnitudeLancamentos, 100);
    assert.equal(out.resumo.porMoeda[0].magnitude, 100);
  }, { snapshot, contracts: contratosDoc({ e1: registro({ extratoEm: '2026-06-20',
    prestacoes: [prestacao({ pagamento: '2026-06-20', saldoApos: 100000 })] }) }) });
});

test('LOAN.16: issueTypes e cursor recortam as ocorrências de empréstimo', async () => {
  const contas = [contaEmprestimo({ id: 'e1' }), contaEmprestimo({ id: 'e2', nome: 'Empréstimo Boreal' })];
  const itens = [
    itemEmprestimo({ accountId: 'e1', ledgerBalance: -90000 }),
    itemEmprestimo({ accountId: 'e2', ledgerBalance: -80000 }),
  ];
  const sources = fonteSintetica({ contas, itens });
  const executar = MODULO.createExecutor({ size: 1 });
  const args = { de: DE, ate: ATE, asOf: AS_OF, checks: ['loans'] };
  const primeira = await executar(sources, args);
  assert.equal(primeira.ocorrencias.length, 1);
  assert.ok(primeira.nextCursor);
  const segunda = await executar(sources, { ...args, cursor: primeira.nextCursor });
  assert.equal(segunda.ocorrencias.length, 1);
  assert.equal(segunda.nextCursor, undefined);
  const filtrado = await executar(sources, { ...args,
    issueTypes: ['payroll_credit_missing'] });
  assert.deepEqual(filtrado.ocorrencias, []);
  assert.equal(filtrado.meta.checks.loans.divergentes, 2);
  assert.equal(filtrado.resumo.total, 0);
  assert.equal(primeira.resumo.porMoeda[0].porTipo.loan_balance_mismatch, 2);
});

test('LOAN.17: a leitura não grava no banco nem altera o contrato injetado', async () => {
  const db = bancoDeEmprestimo({});
  const contracts = contratosDoc();
  const antes = JSON.parse(JSON.stringify(contracts));
  db.pragma('query_only = ON');
  try {
    const leitura = await consultarConciliacao({ orcamentos: ['b'], de: DE, ate: ATE,
      asOf: AS_OF, incluirEmprestimos: true },
    { db, auditDb: db, balanceSnapshot: null, contractsDoc: contracts, loansDoc: loansDoc() });
    assert.equal(leitura.estado, 'ok');
    assert.equal(leitura.loans.estado, 'ok');
    assert.equal(leitura.loans.accounts[0].ledgerBalance, -100000);
    assert.deepEqual(contracts, antes);
    assert.equal(db.pragma('query_only', { simple: true }), 1);
  } finally {
    db.close();
  }
});
