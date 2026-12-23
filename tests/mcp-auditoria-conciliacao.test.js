'use strict';
// Ferramenta MCP `auditoria_conciliacao` (AUD-02): conciliação somente leitura entre
// fontes independentes — guarda de saldo, coleta Open Finance e razão. Fixtures
// sintéticas, sem rede, sem credenciais e sem valores reais.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createPager } = require('../daemon/ferramentas/cursor.js');
const { fakeSources } = require('./_mcp-fixture.js');
const MODULO = require('../daemon/ferramentas/modulos/99-auditoria-conciliacao.js');

// Schema real do orçamento e a migração real da trilha de coleta: as fixtures
// destes testes nunca inventam coluna que o banco do Actual não tem.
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

const TOOL = 'auditoria_conciliacao';
const DE = '2026-06-01';
const ATE = '2026-06-30';
const AS_OF = '2026-06-12';
const CHECKS = ['balances', 'transactions', 'transfers'];

/** Conta sintética no formato da fonte. */
function conta(over = {}) {
  return { id: 'a1', name: 'Banco Aurora', currency: 'BRL', integrated: true,
    balanceIntegrated: true, accountType: 'checking', offbudget: false, closed: false, ...over };
}

/** Fotografia da guarda de saldo: uma linha por conta comparada, em centavos. */
function foto(rows, checkedAt = '2026-06-12T12:00:00.000Z') {
  return { checkedAt, rows };
}

function linhaSaldo(over = {}) {
  return { accountId: 'a1', kind: 'BANK', currency: 'BRL', ledger: 9000, bank: 10000,
    diff: -1000, deferred: false, externalAsOf: null, ...over };
}

function itemFonte(over = {}) {
  return { accountId: 'a1', externalId: 'ext-1', date: '2026-06-10', amount: -5000,
    description: 'Pix enviado', status: 'POSTED', ...over };
}

function itemRazao(over = {}) {
  return { id: 't1', accountId: 'a1', date: '2026-06-10', amount: -5000,
    description: 'Pix enviado', financialId: 'ext-1', transferredId: null,
    manual: false, hasSource: true, isChild: false, ...over };
}

function coleta(over = {}) {
  return { contaId: 'a1', janelaDe: '2026-06-01', janelaAte: '2026-06-30',
    completo: true, desfecho: 'ok', iniciadaEm: '2026-06-12T10:00:00.000Z', ...over };
}

/** Fonte em memória; guarda a última consulta para os testes de filtro. */
function fontes(dados = {}) {
  const fonte = /** @type {any} */ (async query => {
    fonte.ultima = query;
    const extra = typeof dados === 'function' ? dados() : dados;
    return { estado: 'ok', motivo: null, inicioCaptura: '2026-01-01T00:00:00.000Z',
      snapshot: null, accounts: [conta()], sourceItems: [], ledgerItems: [], collection: [],
      ...extra };
  });
  return { ...fakeSources(), conciliacao: fonte };
}

const ask = (sources, args = {}) => runTool(sources, TOOL,
  { de: DE, ate: ATE, asOf: AS_OF, checks: CHECKS, ...args });

const tipos = out => out.ocorrencias.map(item => item.kind);

test('A02.1: externo R$ 100 × razão R$ 90 no mesmo corte dá diferença −10', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    snapshot: foto([linhaSaldo({ ledger: 9000, bank: 10000, diff: -1000 })]),
    collection: [coleta()],
  }));
  const [c] = out.contas;
  assert.equal(c.status, 'divergent');
  assert.equal(c.ledgerBalance, 90);
  assert.equal(c.externalBalance, 100);
  assert.equal(c.difference, -10);
  assert.equal(c.balanceType, 'BANK');
  assert.equal(c.source, 'pluggy');
  assert.equal(c.ledgerAsOf, AS_OF);
  assert.equal(c.externalAsOf, AS_OF);
  assert.equal(c.transactionCoverage, 'complete');

  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'balance_divergent');
  assert.equal(issue.confidence, 'confirmed');
  assert.equal(issue.amount, -10);
  assert.deepEqual(issue.ledgerTransactionIds, []);
  assert.equal(issue.sourceRefs[0].source, 'guarda_saldo');
});

test('A02.1b: saldo externo anterior ao corte não confirma a divergência', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    snapshot: foto([linhaSaldo({ ledger: 9000, bank: 10000, diff: -1000,
      externalAsOf: '2026-06-01T12:00:00.000Z' })]),
    collection: [coleta()],
  }), { checks: ['balances'] });
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'balance_divergent');
  assert.equal(issue.confidence, 'candidate');
  assert.ok(issue.reasonCodes.includes('source_stale'));
  assert.equal(out.contas[0].externalAsOf, '2026-06-01');
  assert.equal(out.contas[0].status, 'partial');
});

test('A02.2: sem snapshot independente o saldo é null e indisponível, nunca zero', async () => {
  const out = await ask(fontes({ accounts: [conta()], snapshot: null, collection: [coleta()] }));
  const [c] = out.contas;
  assert.equal(c.status, 'unavailable');
  assert.equal(c.statusReason, 'sem_snapshot_saldo');
  assert.equal(c.ledgerBalance, null);
  assert.equal(c.externalBalance, null);
  assert.equal(c.difference, null);
  assert.equal(c.source, null);
  assert.deepEqual(out.ocorrencias, []);
});

test('A02.3: dois pagamentos iguais empatados viram ambíguo, nunca duplicidade confirmada', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    sourceItems: [itemFonte({ externalId: null })],
    ledgerItems: [
      itemRazao({ id: 't1', financialId: null, hasSource: false }),
      itemRazao({ id: 't2', financialId: null, hasSource: false }),
    ],
    collection: [coleta()],
  }), { checks: ['transactions'] });
  const ambiguo = out.ocorrencias.filter(item => item.kind === 'ambiguous_match');
  assert.equal(ambiguo.length, 1);
  assert.equal(ambiguo[0].confidence, 'ambiguous');
  assert.deepEqual([...ambiguo[0].ledgerTransactionIds].sort(), ['t1', 't2']);
  assert.equal(out.contas[0].ambiguousCount, 1);
  assert.equal(out.ocorrencias.some(item => item.kind === 'missing_in_source'
    && item.confidence === 'confirmed'), false);
});

test('A02.4: ausência na fonte só é confirmada com cobertura completa na janela', async () => {
  const dados = completo => ({
    accounts: [conta()],
    sourceItems: [itemFonte({ externalId: 'ext-9' })],
    collection: [coleta({ completo, desfecho: completo ? 'ok' : 'partial' })],
  });
  const parcial = await ask(fontes(dados(false)), { checks: ['transactions'] });
  const candidato = parcial.ocorrencias.find(item => item.kind === 'missing_in_ledger');
  assert.equal(candidato.confidence, 'candidate');
  assert.ok(candidato.reasonCodes.includes('cobertura_parcial'));

  const completa = await ask(fontes(dados(true)), { checks: ['transactions'] });
  const confirmado = completa.ocorrencias.find(item => item.kind === 'missing_in_ledger');
  assert.equal(confirmado.confidence, 'confirmed');
  assert.ok(confirmado.reasonCodes.includes('cobertura_completa'));
  assert.equal(completa.contas[0].unmatchedSourceCount, 1);
});

test('A02.5: diferença temporal/pendente é explicitada sem virar divergência de valor', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    sourceItems: [itemFonte({ externalId: 'ext-1', date: '2026-06-10', status: 'PENDING', amount: -5000 })],
    ledgerItems: [itemRazao({ id: 't1', financialId: 'ext-1', date: '2026-06-12', amount: -5000 })],
    collection: [coleta()],
  }), { checks: ['transactions'] });
  const issue = out.ocorrencias.find(item => item.kind === 'date_mismatch');
  assert.ok(issue, JSON.stringify(out.ocorrencias));
  assert.equal(issue.confidence, 'confirmed');
  assert.equal(issue.evidence.sourceStatus, 'PENDING');
  assert.equal(issue.evidence.sourceDate, '2026-06-10');
  assert.equal(issue.evidence.ledgerDate, '2026-06-12');
  assert.ok(issue.reasonCodes.includes('pendente_ou_postado'));
  assert.equal(out.ocorrencias.some(item => item.kind === 'transaction_amount_mismatch'), false);
});

test('A02.5b: casamento heurístico com data a 2 dias permanece candidato', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    sourceItems: [itemFonte({ externalId: null, date: '2026-06-08', amount: -5000 })],
    ledgerItems: [itemRazao({ id: 't1', financialId: null, date: '2026-06-10', amount: -5000 })],
    collection: [coleta()],
  }), { checks: ['transactions'] });
  const issue = out.ocorrencias.find(item => item.kind === 'date_mismatch');
  assert.ok(issue, JSON.stringify(out.ocorrencias));
  assert.equal(issue.confidence, 'candidate');
  assert.equal(issue.evidence.days, 2);
  assert.ok(issue.reasonCodes.includes('pendente_ou_postado'));
});

test('A02.5c: parcela de cartão com data da compra não vira divergência de data', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    sourceItems: [itemFonte({ externalId: 'ext-1', date: '2026-01-10', amount: -5000,
      installments: 12 })],
    ledgerItems: [itemRazao({ id: 't1', financialId: 'ext-1', date: '2026-06-10', amount: -5000 })],
    collection: [coleta()],
  }), { checks: ['transactions'] });
  assert.equal(out.ocorrencias.some(item => item.kind === 'date_mismatch'), false,
    JSON.stringify(out.ocorrencias));
});

test('A02.5d: par com valor e data divergentes conta magnitude uma vez pelo valor', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    sourceItems: [itemFonte({ externalId: 'ext-1', date: '2026-06-10', amount: -5000 })],
    ledgerItems: [itemRazao({ id: 't1', financialId: 'ext-1', date: '2026-06-11', amount: -6000 })],
    collection: [coleta()],
  }), { checks: ['transactions'] });
  const kinds = tipos(out);
  assert.ok(kinds.includes('transaction_amount_mismatch'), JSON.stringify(kinds));
  assert.ok(kinds.includes('date_mismatch'), JSON.stringify(kinds));
  assert.equal(out.resumo.porMoeda[0].magnitudeLancamentos, 10);
  assert.equal(out.resumo.porMoeda[0].magnitude, 10);
});

test('A02.6: transferência USD/BRL não gera falso positivo de valor', async () => {
  const out = await ask(fontes({
    accounts: [conta(), conta({ id: 'a2', name: 'Conta Exemplo USD', currency: 'USD' })],
    sourceItems: [
      itemFonte({ rowId: 't1', accountId: 'a1', externalId: 'ext-1', amount: -10000 }),
      itemFonte({ rowId: 't2', accountId: 'a2', externalId: 'ext-2', amount: 50000 }),
    ],
    ledgerItems: [
      itemRazao({ id: 't1', accountId: 'a1', amount: -10000, financialId: 'ext-1', transferredId: 't2' }),
      itemRazao({ id: 't2', accountId: 'a2', amount: 50000, financialId: 'ext-2', transferredId: 't1' }),
    ],
    collection: [coleta(), coleta({ contaId: 'a2' })],
  }), { checks: ['transactions', 'transfers'] });
  assert.deepEqual(tipos(out), ['transfer_currency_review']);
  const [issue] = out.ocorrencias;
  assert.equal(issue.confidence, 'candidate');
  assert.deepEqual([...issue.relatedAccountIds].sort(), ['a1', 'a2']);
  assert.equal(issue.amount, null);
  assert.ok(issue.reasonCodes.includes('moedas_divergentes'));
});

test('A02.7: conta off-budget e conta fechada entram pela cobertura, sem confirmação indevida', async () => {
  const out = await ask(fontes({
    accounts: [conta({ id: 'a1', offbudget: true }), conta({ id: 'a2', closed: true })],
    ledgerItems: [
      itemRazao({ id: 't1', accountId: 'a1', amount: -5000, financialId: 'ext-1', transferredId: 't2' }),
      itemRazao({ id: 't2', accountId: 'a2', amount: 5000, financialId: 'ext-2', transferredId: 't9' }),
    ],
    collection: [
      coleta({ contaId: 'a1', completo: false, desfecho: 'partial' }),
      coleta({ contaId: 'a2', completo: false, desfecho: 'partial' }),
    ],
  }), { checks: ['transfers'] });
  const issues = out.ocorrencias.filter(item => item.kind === 'transfer_unpaired');
  assert.equal(issues.length, 2);
  for (const issue of issues) assert.equal(issue.confidence, 'candidate');
  const daOffBudget = issues.find(item => item.accountId === 'a1');
  const daFechada = issues.find(item => item.accountId === 'a2');
  assert.equal(daOffBudget.evidence.offBudget, true);
  assert.equal(daFechada.evidence.closed, true);
  assert.equal(out.contas.find(c => c.accountId === 'a1').transactionCoverage, 'partial');
});

test('A02.8: o razão nunca é rotulado como fonte bancária', async () => {
  const out = await ask(fontes({
    accounts: [conta({ id: 'a1', integrated: false, balanceIntegrated: false }),
      conta({ id: 'a2', name: 'Banco Aurora 2' })],
    snapshot: foto([linhaSaldo({ accountId: 'a2', ledger: 1000, bank: 1000, diff: 0 })]),
    collection: [coleta({ contaId: 'a2' })],
  }), { checks: ['balances'] });
  const semIntegracao = out.contas.find(c => c.accountId === 'a1');
  const comIntegracao = out.contas.find(c => c.accountId === 'a2');
  assert.equal(semIntegracao.status, 'not_applicable');
  assert.equal(semIntegracao.source, null);
  assert.equal(comIntegracao.status, 'matched');
  assert.equal(comIntegracao.source, 'pluggy');
  assert.equal(JSON.stringify(out).includes('"source":"razao"'), false);
});

test('cartões sem conta de cartão saem not_applicable e empréstimos sem fonte ficam unavailable', async () => {
  const out = await ask(fontes({ accounts: [conta()] }), {
    checks: ['cards', 'loans'],
  });
  assert.equal(out.meta.checks.cards.status, 'not_applicable');
  assert.equal(out.meta.checks.cards.motivo, 'sem_cartao');
  assert.equal(out.meta.checks.loans.status, 'unavailable');
  assert.equal(out.meta.checks.loans.motivo, 'fonte_emprestimos_indisponivel');
  assert.deepEqual(out.ocorrencias, []);
  assert.equal(out.contas[0].status, 'not_applicable');
});

/** Folha sintética no formato de `PayslipDocument.holerites`. */
function folha(over = {}) {
  return { competencia: '2026-06', tipo: 'mensal', parcela: null,
    disponibilidade: '2026-06-05', liquido: 500000, totalVencimentos: 600000,
    totalDescontos: 100000, bancoCredito: '001', ...over };
}

/** Crédito do razão no formato que a fonte de folha entrega. */
function credito(over = {}) {
  return { id: 'c1', date: '2026-06-05', amount: 500000, accountId: 'a1',
    categoryId: 'sal', parentId: null, currency: 'BRL', ...over };
}

/** Bloco de folha da leitura de conciliação. */
function folhas(over = {}) {
  return { estado: 'ok', motivo: null, payslips: [folha()], credits: [credito()],
    banks: { '001': { conta: 'a1' } }, accountCurrencies: { a1: 'BRL' },
    salaryCategoryIds: ['sal'], toleranceCents: 100, windowDays: 3, ...over };
}

const comFolha = dados => fontes({ accounts: [conta()], collection: [coleta()], ...dados });
const soFolha = (sources, args = {}) => ask(sources,
  { checks: ['payroll'], includeMatched: false, ...args });

test('cursor assinado pagina ocorrências e recusa adulteração, filtro ou orçamento diferente', async () => {
  const dados = {
    accounts: [conta()],
    sourceItems: ['ext-1', 'ext-2', 'ext-3', 'ext-4', 'ext-5']
      .map(externalId => itemFonte({ externalId })),
    collection: [coleta()],
  };
  const executar = MODULO.createExecutor({ size: 2, paginate: createPager({ secret: Buffer.alloc(32, 7) }) });
  const args = { de: DE, ate: ATE, asOf: AS_OF, checks: ['transactions'] };
  const primeira = await executar(fontes(dados), args);
  assert.equal(primeira.ocorrencias.length, 2);
  assert.ok(primeira.nextCursor);
  const segunda = await executar(fontes(dados), { ...args, cursor: primeira.nextCursor });
  const terceira = await executar(fontes(dados), { ...args, cursor: segunda.nextCursor });
  assert.deepEqual([...primeira.ocorrencias, ...segunda.ocorrencias, ...terceira.ocorrencias]
    .map(item => item.kind), Array(5).fill('missing_in_ledger'));
  assert.equal(terceira.nextCursor, undefined);
  await assert.rejects(executar(fontes(dados), { ...args, cursor: `${primeira.nextCursor}x` }),
    /invalid_cursor: assinatura/);
  await assert.rejects(executar(fontes(dados), { ...args, cursor: primeira.nextCursor,
    issueTypes: ['missing_in_source'] }), /invalid_cursor: emitido para outros filtros/);
});

test('resumo não soma a divergência de saldo com o lançamento que a explica', async () => {
  const out = await ask(fontes({
    accounts: [conta()],
    snapshot: foto([linhaSaldo({ ledger: 9000, bank: 19000, diff: -10000 })]),
    sourceItems: [itemFonte({ externalId: 'ext-9', amount: -10000 })],
    collection: [coleta()],
  }), { checks: CHECKS });
  assert.equal(out.ocorrencias.length, 2);
  assert.equal(out.resumo.porMoeda[0].magnitude, 100);
  assert.equal(out.resumo.porMoeda[0].magnitudeLancamentos, 100);
  assert.equal(out.resumo.porMoeda[0].magnitudeSaldo, 0);
  assert.equal(out.resumo.fatosCompartilhados.length, 1);
  assert.deepEqual([...out.resumo.fatosCompartilhados[0].issueIds].sort(),
    out.ocorrencias.map(item => item.issueId).sort());
});

test('filtros de tipo e includeMatched controlam a página, e contaId chega à fonte', async () => {
  const dados = {
    accounts: [conta()],
    sourceItems: [itemFonte({ externalId: 'ext-1' }), itemFonte({ externalId: 'ext-9' })],
    ledgerItems: [itemRazao({ id: 't1', financialId: 'ext-1' })],
    collection: [coleta()],
  };
  const sources = fontes(dados);
  const comConcluidos = await ask(sources, { checks: ['transactions'], includeMatched: true });
  assert.ok(comConcluidos.ocorrencias.some(item => item.kind === 'matched'));
  const soAusencia = await ask(sources, { checks: ['transactions'], issueTypes: ['missing_in_ledger'] });
  assert.deepEqual(soAusencia.ocorrencias.map(item => item.kind), ['missing_in_ledger']);
  await ask(sources, { contaId: 'a1' });
  assert.equal(sources.conciliacao.ultima.contaId, 'a1');
  assert.equal(sources.conciliacao.ultima.de, DE);
  assert.equal(sources.conciliacao.ultima.ate, ATE);
});

test('consulta o schema real e devolve contas e transações sem escrever nem abrir rede', async () => {
  const { consultarConciliacao } = require('../actual/conciliacao.js');
  const db = bancoReal();
  db.prepare(`INSERT INTO accounts (id, name, account_sync_source, account_id)
    VALUES ('a1', 'Banco Aurora', 'pluggyai', 'p-a1')`).run();
  // `notes` nulo força a descrição vir de `imported_description` (a coluna real;
  // `imported_payee` só existe como apelido nas views do SDK).
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, financial_id, raw_synced_data, notes)
    VALUES ('t1', 'a1', -5000, 20260610, 'ext-1', ?, NULL)`)
    .run(JSON.stringify({ id: 'ext-1', amount: -50, date: '2026-06-10', description: 'Pix enviado' }));
  db.prepare(`UPDATE transactions SET imported_description = 'Pix enviado' WHERE id = 't1'`).run();
  db.prepare(`INSERT INTO execucoes_coleta (id, orcamento, gatilho, iniciada_em, terminada_em, estado)
    VALUES ('e1', 'b', 'tick', '2026-06-01T00:00:00.000Z', '2026-06-30T00:00:00.000Z', 'ok')`).run();
  db.prepare(`INSERT INTO itens_coleta (id, execucao_id, orcamento, conta_id, janela_de, janela_ate,
      completo, recebidos, desfecho, chave_idempotencia, criado_em)
    VALUES ('i1', 'e1', 'b', 'a1', '2026-06-01', '2026-06-30', 1, 1, 'ok', 'k1',
      '2026-06-30T00:00:00.000Z')`).run();
  const contar = () => ({
    accounts: db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,
    transactions: db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n,
    itens: db.prepare('SELECT COUNT(*) AS n FROM itens_coleta').get().n,
  });
  const antes = contar();
  const fetchOriginal = global.fetch;
  global.fetch = () => { throw new Error('rede proibida'); };
  try {
    const out = await consultarConciliacao(
      { orcamentos: ['b'], de: DE, ate: ATE, asOf: AS_OF },
      { db, auditDb: db, balanceSnapshot: null });
    assert.equal(out.estado, 'ok');
    assert.equal(out.motivo, null);
    assert.deepEqual(out.accounts.map(conta => conta.id), ['a1']);
    assert.equal(out.ledgerItems.length, 1);
    assert.equal(out.ledgerItems[0].description, 'Pix enviado');
    assert.equal(out.sourceItems.length, 1);
    assert.equal(out.sourceItems[0].externalId, 'ext-1');
    assert.equal(out.collection.length, 1);
    assert.equal(out.collection[0].contaId, 'a1');
  } finally {
    global.fetch = fetchOriginal;
    db.close();
  }
  assert.deepEqual({ accounts: antes.accounts, transactions: antes.transactions, itens: antes.itens },
    { accounts: 1, transactions: 1, itens: 1 });
});

test('contaId mantém a perna oposta para validar a transferência recíproca', async () => {
  const { consultarConciliacao } = require('../actual/conciliacao.js');
  const db = bancoReal();
  db.prepare(`INSERT INTO accounts (id, name, account_sync_source, account_id)
    VALUES ('a1', 'Banco Aurora', 'pluggyai', 'p-a1'), ('a2', 'Conta Aurora 2', 'pluggyai', 'p-a2')`).run();
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, transferred_id) VALUES
    ('t1', 'a1', -10000, 20260605, 't2'),
    ('t2', 'a2', 10000, 20260605, 't1')`).run();
  try {
    const leitura = await consultarConciliacao(
      { orcamentos: ['b'], contaId: 'a1', de: DE, ate: ATE, asOf: AS_OF },
      { db, auditDb: db, balanceSnapshot: null });
    assert.deepEqual(leitura.ledgerItems.map(item => item.id).sort(), ['t1', 't2']);
    const out = MODULO.montarResultado(leitura, { de: DE, ate: ATE, asOf: AS_OF,
      checks: ['transfers'], includeMatched: false, issueTypes: [] });
    assert.deepEqual(out.contas.map(conta => conta.accountId), ['a1']);
    assert.equal(out.ocorrencias.some(item => item.kind === 'transfer_unpaired'), false);
  } finally {
    db.close();
  }
});

test('coleta sem dateTo termina no instante da coleta e não cobre janela posterior', async () => {
  // Coleta de 1º/06 bem-sucedida, sem `dateTo`: o fim da cobertura é o momento
  // da coleta, não um limite superior infinito.
  const semFim = { contaId: 'a1', janelaDe: '2026-01-01', janelaAte: null, completo: true,
    desfecho: 'ok', iniciadaEm: '2026-06-01T09:00:00.000Z', terminadaEm: '2026-06-01T09:30:00.000Z' };
  const dados = ledgerItems => ({
    accounts: [conta()], sourceItems: [], ledgerItems, collection: [semFim],
  });
  const maio = await ask(fontes(dados(
    [itemRazao({ id: 't-mai', date: '2026-05-10', financialId: 'ext-mai' })])),
  { de: '2026-05-01', ate: '2026-05-31', checks: ['transactions'] });
  const noIntervalo = maio.ocorrencias.find(item => item.kind === 'missing_in_source');
  assert.equal(noIntervalo.confidence, 'confirmed');
  assert.equal(maio.contas[0].transactionCoverage, 'complete');
  assert.equal(noIntervalo.evidence.coverageTo, '2026-06-01');

  const dezembro = await ask(fontes(dados(
    [itemRazao({ id: 't-dez', date: '2026-12-10', financialId: 'ext-dez' })])),
  { de: '2026-12-01', ate: '2026-12-31', checks: ['transactions'] });
  const posterior = dezembro.ocorrencias.find(item => item.kind === 'missing_in_source');
  assert.equal(posterior.confidence, 'candidate');
  assert.ok(posterior.reasonCodes.includes('sem_cobertura'));
  assert.equal(dezembro.contas[0].transactionCoverage, 'unavailable');
  assert.equal(posterior.evidence.coverage, 'unavailable');
});

test('A02.9: líquido e crédito individuais batem e o par aparece com includeMatched', async () => {
  const out = await soFolha(comFolha({ payroll: folhas() }), { includeMatched: true });
  assert.equal(out.meta.checks.payroll.status, 'ok');
  assert.equal(out.meta.checks.payroll.folhas, 1);
  assert.equal(out.meta.checks.payroll.comCredito, 1);
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'matched');
  assert.equal(issue.confidence, 'confirmed');
  assert.equal(issue.amount, 5000);
  assert.deepEqual(issue.ledgerTransactionIds, ['c1']);
  assert.equal(issue.evidence.competencia, '2026-06');
  assert.equal(issue.evidence.credit.amount, 5000);
  assert.equal(out.resumo.porMoeda[0].total, 0);
});

test('A02.10: divergência comparável vira payroll_credit_mismatch confirmado', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({ credits: [credito({ amount: 490000 })] }),
  }), { issueTypes: ['payroll_credit_mismatch'] });
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'payroll_credit_mismatch');
  assert.equal(issue.confidence, 'confirmed');
  assert.equal(issue.amount, -100);
  assert.equal(issue.evidence.difference, -100);
  assert.equal(issue.evidence.credit.amount, 4900);
  assert.deepEqual(issue.ledgerTransactionIds, ['c1']);
  assert.ok(issue.reasonCodes.includes('valor_divergente'));
  assert.equal(out.meta.checks.payroll.status, 'ok');
});

test('A02.11: dois créditos empatados viram ambíguos, nunca divergência confirmada', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({ credits: [
      credito({ id: 'c1', amount: 490000 }), credito({ id: 'c2', amount: 490000 }),
    ] }),
  }));
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'ambiguous_match');
  assert.equal(issue.confidence, 'ambiguous');
  assert.deepEqual([...issue.ledgerTransactionIds].sort(), ['c1', 'c2']);
  assert.ok(issue.reasonCodes.includes('candidatos_empatados'));
  assert.equal(out.ocorrencias.some(item => item.kind === 'payroll_credit_mismatch'), false);
  assert.equal(out.meta.checks.payroll.status, 'partial');
});

test('A02.12: um crédito disputado por duas folhas vira um ambíguo, sem dupla contagem', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({
      payslips: [folha(), folha({ competencia: '2026-07', disponibilidade: '2026-06-05' })],
      credits: [credito()],
    }),
  }));
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'ambiguous_match');
  assert.equal(issue.confidence, 'ambiguous');
  assert.deepEqual(issue.ledgerTransactionIds, ['c1']);
  assert.ok(issue.reasonCodes.includes('credito_disputado_por_folhas'));
  assert.deepEqual(issue.evidence.folhas.sort(), ['2026-06:mensal', '2026-07:mensal']);
  assert.equal(out.resumo.porMoeda[0].total, 1);
  assert.equal(out.resumo.porMoeda[0].magnitudeLancamentos, 5000);
  assert.equal(out.meta.checks.payroll.ambiguas, 1);
});

test('A02.13: janela ainda aberta não confirma crédito ausente', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({ payslips: [folha({ disponibilidade: '2026-06-10' })], credits: [] }),
  }));
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'payroll_credit_missing');
  assert.equal(issue.confidence, 'candidate');
  assert.ok(issue.reasonCodes.includes('janela_aberta'));
  assert.equal(out.meta.checks.payroll.status, 'partial');
});

test('A02.14: janela fechada só confirma ausência com cobertura completa da conta', async () => {
  const semCredito = folhas({ credits: [] });
  const completa = await soFolha(comFolha({ payroll: semCredito }));
  const confirmado = completa.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
  assert.equal(confirmado.confidence, 'confirmed');
  assert.ok(confirmado.reasonCodes.includes('cobertura_completa'));
  assert.ok(confirmado.reasonCodes.includes('janela_fechada'));

  const parcial = await soFolha(comFolha({ payroll: semCredito, collection: [] }));
  const candidato = parcial.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
  assert.equal(candidato.confidence, 'candidate');
  assert.ok(candidato.reasonCodes.includes('sem_cobertura'));
});

test('A02.15: conta sem vínculo não confirma divergência de valor', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({ banks: {}, credits: [credito({ amount: 490000 })] }),
  }));
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'payroll_credit_mismatch');
  assert.equal(issue.confidence, 'candidate');
  assert.ok(issue.reasonCodes.includes('conta_sem_vinculo'));
  assert.equal(out.meta.checks.payroll.semVinculo, 1);
});

test('A02.16: data de disponibilidade ausente é vínculo ambíguo, nunca ausência', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({ payslips: [folha({ disponibilidade: null })] }),
  }));
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'ambiguous_match');
  assert.equal(issue.confidence, 'ambiguous');
  assert.ok(issue.reasonCodes.includes('sem_data_de_disponibilidade'));
  assert.equal(out.meta.checks.payroll.semData, 1);
});

test('A02.17: fonte de folha indisponível não afirma ausência nem divergência', async () => {
  const out = await soFolha(comFolha({
    payroll: { estado: 'unavailable', motivo: 'fonte_folha_indisponivel' },
  }));
  assert.equal(out.meta.checks.payroll.status, 'unavailable');
  assert.equal(out.meta.checks.payroll.motivo, 'fonte_folha_indisponivel');
  assert.deepEqual(out.ocorrencias, []);
});

test('A02.18: crédito posterior ao corte não influencia a atribuição', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({ credits: [credito({ id: 'c-futuro', date: '2026-06-20' })] }),
  }));
  const issue = out.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
  assert.ok(issue, JSON.stringify(out.ocorrencias));
  assert.equal(issue.confidence, 'confirmed');
  assert.equal(out.ocorrencias.some(item => item.ledgerTransactionIds.includes('c-futuro')), false);
  assert.equal(issue.evidence.candidates.length, 0);
  assert.ok(issue.reasonCodes.includes('janela_fechada'));
});

test('A02.18b: folha posterior ao corte não disputa o crédito da folha atual', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({
      payslips: [folha({ disponibilidade: '2026-06-10' }),
        folha({ competencia: '2026-07', disponibilidade: '2026-06-13' })],
      credits: [credito({ date: '2026-06-11' })],
    }),
  }), { includeMatched: true });
  assert.deepEqual(out.ocorrencias.map(item => item.kind), ['matched']);
  assert.equal(out.ocorrencias[0].evidence.competencia, '2026-06');
  assert.equal(out.meta.checks.payroll.ambiguas, 0);
  assert.equal(out.meta.checks.payroll.futuras, 1);
});

test('A02.19: moeda da conta incomparável não compara valor nominal', async () => {
  const out = await soFolha(comFolha({
    accounts: [conta({ currency: 'USD' })],
    payroll: folhas({ accountCurrencies: { a1: 'USD' },
      credits: [credito({ currency: 'USD', amount: 490000 })] }),
  }));
  assert.deepEqual(out.ocorrencias, []);
  assert.equal(out.meta.checks.payroll.incomparaveis, 1);
  assert.equal(out.meta.checks.payroll.status, 'partial');
});

test('A02.20: contaId restringe a folha e a conciliação recebe o filtro', async () => {
  const sources = fontes({
    accounts: [conta(), conta({ id: 'a2', name: 'Banco Boreal' })],
    collection: [coleta(), coleta({ contaId: 'a2' })],
    payroll: folhas({
      payslips: [folha(), folha({ competencia: '2026-07', disponibilidade: '2026-06-06', bancoCredito: '002' })],
      credits: [credito(), credito({ id: 'c2', accountId: 'a2', date: '2026-06-06' })],
      banks: { '001': { conta: 'a1' }, '002': { conta: 'a2' } },
      accountCurrencies: { a1: 'BRL', a2: 'BRL' },
    }),
  });
  const out = await soFolha(sources, { contaId: 'a1', includeMatched: true });
  assert.equal(sources.conciliacao.ultima.contaId, 'a1');
  assert.deepEqual(out.ocorrencias.map(item => item.accountId), ['a1']);
  assert.equal(out.ocorrencias.length, 1);
  assert.equal(out.meta.checks.payroll.folhas, 1);
});

test('A02.21: ocorrências de folha paginam com o cursor assinado', async () => {
  const tipos = ['mensal', 'plr', 'ferias', 'decimoTerceiro', 'adiantamento'];
  const sources = comFolha({
    payroll: folhas({ payslips: tipos.map(tipo => folha({ tipo })), credits: [] }),
  });
  const executar = MODULO.createExecutor({ size: 2, paginate: createPager({ secret: Buffer.alloc(32, 7) }) });
  const args = { de: DE, ate: ATE, asOf: AS_OF, checks: ['payroll'] };
  const primeira = await executar(sources, args);
  const segunda = await executar(sources, { ...args, cursor: primeira.nextCursor });
  const terceira = await executar(sources, { ...args, cursor: segunda.nextCursor });
  assert.equal(primeira.ocorrencias.length, 2);
  assert.ok(primeira.nextCursor);
  assert.equal(terceira.nextCursor, undefined);
  assert.equal([...primeira.ocorrencias, ...segunda.ocorrencias, ...terceira.ocorrencias].length, 5);
});

test('leitura de conciliação entrega as folhas e os créditos sem escrever no banco', async () => {
  const { consultarConciliacao } = require('../actual/conciliacao.js');
  const db = bancoReal();
  const SALARIO = '💼 Salário Líquido';
  db.prepare(`INSERT INTO accounts (id, name, account_sync_source, account_id)
    VALUES ('a1', 'Banco Aurora', 'pluggyai', 'p-a1')`).run();
  db.prepare(`INSERT INTO categories (id, name, is_income) VALUES ('sal', ?, 1)`).run(SALARIO);
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, category, cleared)
    VALUES ('c1', 'a1', 500000, 20260605, 'sal', 1)`).run();
  const contar = () => db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n;
  const antes = contar();
  try {
    const out = await consultarConciliacao(
      { orcamentos: ['b'], de: DE, ate: ATE, asOf: AS_OF, incluirPayroll: true },
      { db, auditDb: db, balanceSnapshot: null,
        payrollDoc: { holerites: { '2026-06:mensal': folha() },
          bancos: { '001': { conta: 'a1' } } } });
    assert.equal(out.payroll.estado, 'ok');
    assert.deepEqual(out.payroll.payslips.map(item => item.competencia), ['2026-06']);
    assert.deepEqual(out.payroll.credits.map(item => item.id), ['c1']);
    assert.deepEqual(out.payroll.salaryCategoryIds, ['sal']);
    assert.equal(out.payroll.accountCurrencies.a1, 'BRL');
    assert.equal(contar(), antes);
  } finally {
    db.close();
  }
});

test('A02.22: split salarial é lido pelo pai e conciliado como crédito individual', async () => {
  const { consultarConciliacao } = require('../actual/conciliacao.js');
  const { conciliarHolerites } = require('../actual/conciliacao-holerite.js');
  const db = bancoReal();
  const SALARIO = '💼 Salário Líquido';
  db.prepare(`INSERT INTO accounts (id, name, account_sync_source, account_id)
    VALUES ('a1', 'Banco Aurora', 'pluggyai', 'p-a1')`).run();
  db.prepare(`INSERT INTO categories (id, name, is_income) VALUES ('sal', ?, 1)`).run(SALARIO);
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, category, cleared, isParent, isChild, parent_id)
    VALUES ('pai', 'a1', 500000, 20260605, 'sal', 1, 1, 0, NULL),
           ('filho-1', 'a1', 300000, 20260605, 'sal', 1, 0, 1, 'pai'),
           ('filho-2', 'a1', 200000, 20260605, 'sal', 1, 0, 1, 'pai')`).run();
  try {
    const out = await consultarConciliacao(
      { orcamentos: ['b'], de: DE, ate: ATE, asOf: AS_OF, incluirPayroll: true },
      { db, auditDb: db, balanceSnapshot: null,
        payrollDoc: { holerites: { '2026-06:mensal': folha() },
          bancos: { '001': { conta: 'a1' } } } });
    assert.deepEqual(out.payroll.credits.map(item => [item.id, item.parentId]).sort(),
      [['filho-1', 'pai'], ['filho-2', 'pai']]);
    const resultado = conciliarHolerites({ ...out.payroll, de: DE, ate: ATE, asOf: AS_OF });
    assert.equal(resultado.itens[0].status, 'ok');
    assert.equal(resultado.itens[0].credit.id, 'pai');
    assert.equal(resultado.itens[0].credit.amount, 500000);
    assert.equal(resultado.itens[0].difference, 0);
    assert.equal(resultado.contagens.ambiguas, 0);

    const auditoria = await soFolha(comFolha({ payroll: out.payroll }), { includeMatched: true });
    const matched = auditoria.ocorrencias.find(item => item.kind === 'matched');
    assert.ok(matched, JSON.stringify(auditoria.ocorrencias));
    assert.deepEqual(matched.ledgerTransactionIds, ['pai']);
    assert.equal(matched.amount, 5000);
    assert.equal(auditoria.meta.checks.payroll.status, 'ok');
  } finally {
    db.close();
  }
});

test('A02.23: empate entre candidatos piores não anula o crédito exato único', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({ credits: [
      credito(),
      credito({ id: 'c2', amount: 510000 }),
      credito({ id: 'c3', amount: 510000 }),
    ] }),
  }), { includeMatched: true });
  assert.equal(out.meta.checks.payroll.ambiguas, 0);
  assert.equal(out.meta.checks.payroll.status, 'ok');
  const matched = out.ocorrencias.filter(item => item.kind === 'matched');
  assert.equal(matched.length, 1);
  assert.deepEqual(matched[0].ledgerTransactionIds, ['c1']);
  assert.equal(out.ocorrencias.some(item => item.kind === 'ambiguous_match'), false);
});

test('A02.24: dois pares exatos na mesma janela preservam os vínculos distintos', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({
      payslips: [
        folha({ disponibilidade: '2026-06-05' }),
        folha({ competencia: '2026-07', disponibilidade: '2026-06-06', liquido: 600000 }),
      ],
      credits: [credito(), credito({ id: 'c2', date: '2026-06-06', amount: 600000 }),
        credito({ id: 'c3', amount: 100 })],
    }),
  }), { includeMatched: true });
  assert.deepEqual(out.ocorrencias.map(item => item.kind), ['matched', 'matched']);
  assert.deepEqual(out.ocorrencias.flatMap(item => item.ledgerTransactionIds).sort(), ['c1', 'c2']);
  assert.equal(out.ocorrencias.some(item => item.kind === 'ambiguous_match'), false);
  assert.equal(out.meta.checks.payroll.ambiguas, 0);
  assert.equal(out.meta.checks.payroll.comCredito, 2);
});

test('A02.25: um único crédito cobiçado por duas folhas continua ambíguo, sem dupla contagem', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({
      payslips: [
        folha({ disponibilidade: '2026-06-05' }),
        folha({ competencia: '2026-07', disponibilidade: '2026-06-05' }),
      ],
      credits: [credito()],
    }),
  }));
  const [issue] = out.ocorrencias;
  assert.equal(issue.kind, 'ambiguous_match');
  assert.equal(issue.confidence, 'ambiguous');
  assert.deepEqual(issue.ledgerTransactionIds, ['c1']);
  assert.ok(issue.reasonCodes.includes('credito_disputado_por_folhas'));
  assert.deepEqual(issue.evidence.folhas.sort(), ['2026-06:mensal', '2026-07:mensal']);
  assert.equal(out.meta.checks.payroll.ambiguas, 1);
  assert.equal(out.resumo.porMoeda[0].total, 1);
});

test('A02.26: mensal e PLR com mesmo líquido usam a atribuição 1:1 global', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({
      payslips: [
        folha({ disponibilidade: '2026-06-05' }),
        folha({ competencia: '2026-07', tipo: 'plr', disponibilidade: '2026-06-05' }),
      ],
      credits: [
        credito({ id: 'sal', categoryId: 'sal' }),
        credito({ id: 'plr', categoryId: 'plr' }),
      ],
    }),
  }), { includeMatched: true });
  assert.equal(out.meta.checks.payroll.ambiguas, 0);
  assert.equal(out.meta.checks.payroll.comCredito, 2);
  const porTipo = new Map(out.ocorrencias.filter(item => item.kind === 'matched')
    .map(item => [item.evidence.tipo, item.ledgerTransactionIds[0]]));
  assert.equal(porTipo.get('mensal'), 'sal');
  assert.equal(porTipo.get('plr'), 'plr');
  assert.equal(out.ocorrencias.some(item => item.kind === 'ambiguous_match'), false);
});

test('A02.27: créditos idênticos para duas folhas mantêm o empate global real', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({
      payslips: [
        folha({ disponibilidade: '2026-06-05' }),
        folha({ competencia: '2026-07', disponibilidade: '2026-06-05' }),
      ],
      credits: [credito({ id: 'c1' }), credito({ id: 'c2' })],
    }),
  }));
  const ambiguos = out.ocorrencias.filter(item => item.kind === 'ambiguous_match');
  assert.equal(ambiguos.length, 2);
  assert.deepEqual(ambiguos.map(item => item.ledgerTransactionIds[0]).sort(), ['c1', 'c2']);
  for (const issue of ambiguos) {
    assert.ok(issue.reasonCodes.includes('credito_disputado_por_folhas'));
    assert.deepEqual(issue.evidence.folhas.sort(), ['2026-06:mensal', '2026-07:mensal']);
  }
  assert.equal(out.meta.checks.payroll.ambiguas, 2);
  assert.equal(out.meta.checks.payroll.comCredito, 0);
});

test('A02.28: diferença de data decide o crédito único e não vira ambiguidade', async () => {
  const out = await soFolha(comFolha({
    payroll: folhas({
      payslips: [
        folha({ disponibilidade: '2026-06-05' }),
        folha({ competencia: '2026-07', disponibilidade: '2026-06-06' }),
      ],
      credits: [credito()],
    }),
  }), { includeMatched: true });
  assert.equal(out.meta.checks.payroll.ambiguas, 0);
  const matched = out.ocorrencias.find(item => item.kind === 'matched');
  assert.equal(matched.evidence.competencia, '2026-06');
  const missing = out.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
  assert.equal(missing.evidence.competencia, '2026-07');
  assert.equal(out.ocorrencias.some(item => item.kind === 'ambiguous_match'), false);
});

// --- Caminho real do MCP: banco do orçamento em memória + fonte de conciliação ---

/** Banco real com contas, categorias e créditos sintéticos para a folha. */
function bancoDeFolhas({ contas = [{ id: 'a1', name: 'Banco Aurora' }],
  creditos = [], categoria = '💼 Salário Líquido' } = {}) {
  const db = bancoReal();
  for (const conta of contas) {
    db.prepare(`INSERT INTO accounts (id, name) VALUES (?, ?)`).run(conta.id, conta.name);
  }
  db.prepare(`INSERT INTO categories (id, name, is_income) VALUES ('sal', ?, 1)`).run(categoria);
  const inserir = db.prepare(`INSERT INTO transactions
    (id, acct, amount, date, category, cleared, isParent, isChild, parent_id)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`);
  for (const item of creditos) {
    inserir.run(item.id, item.acct ?? 'a1', item.amount, Number(item.date.replaceAll('-', '')),
      item.categoryId ?? 'sal', item.isParent ?? 0, item.isChild ?? 0, item.parentId ?? null);
  }
  return db;
}

/** Fontes do MCP com a conciliação lendo o banco real e o documento de folha injetado. */
function fontesDoBanco(db, holerites, bancos) {
  const { consultarConciliacao } = require('../actual/conciliacao.js');
  const doc = { holerites: Object.fromEntries(holerites.map(item =>
    [`${item.competencia}:${item.tipo}`, item])), bancos };
  const sources = fontes({});
  sources.conciliacao = async query => consultarConciliacao({ ...query, orcamentos: ['b'] },
    { db, auditDb: db, balanceSnapshot: null, payrollDoc: doc });
  return sources;
}

test('A02.29: junho isolado não herda o crédito exato da folha de maio', async () => {
  const db = bancoDeFolhas({ creditos: [credito({ id: 'c-maio', date: '2026-05-31' })] });
  const fontes = fontesDoBanco(db, [
    folha({ competencia: '2026-05', disponibilidade: '2026-05-31' }),
    folha({ competencia: '2026-06', tipo: 'plr', disponibilidade: '2026-06-01', liquido: 600000 }),
  ], { '001': { conta: 'a1' } });
  try {
    const junho = await soFolha(fontes, { de: '2026-06-01', ate: '2026-06-30',
      asOf: AS_OF, includeMatched: true });
    assert.equal(junho.ocorrencias.some(item => item.kind === 'payroll_credit_mismatch'), false,
      JSON.stringify(junho.ocorrencias));
    const falta = junho.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
    assert.ok(falta, JSON.stringify(junho.ocorrencias));
    assert.equal(falta.evidence.competencia, '2026-06');
    assert.equal(falta.confidence, 'candidate');
    assert.ok(falta.reasonCodes.includes('janela_fechada'));
    assert.equal(junho.meta.checks.payroll.folhas, 1);
    assert.equal(junho.meta.checks.payroll.comCredito, 0);
    assert.equal(junho.meta.checks.payroll.ambiguas, 0);

    const ambos = await soFolha(fontes, { de: '2026-05-01', ate: '2026-06-30',
      asOf: AS_OF, includeMatched: true });
    assert.ok(ambos.ocorrencias.some(item => item.kind === 'matched'
      && item.evidence.competencia === '2026-05'), JSON.stringify(ambos.ocorrencias));
    const faltaJunho = ambos.ocorrencias.find(item => item.kind === 'payroll_credit_missing'
      && item.evidence.competencia === '2026-06');
    assert.ok(faltaJunho, JSON.stringify(ambos.ocorrencias));
    assert.equal(ambos.ocorrencias.some(item => item.kind === 'payroll_credit_mismatch'), false);
    assert.equal(ambos.meta.checks.payroll.folhas, 2);
    assert.equal(ambos.meta.checks.payroll.comCredito, 1);
  } finally {
    db.close();
  }
});

test('A02.30: cadeia de três folhas preserva o crédito do vizinho transitivo', async () => {
  const db = bancoDeFolhas({ creditos: [
    credito({ id: 'c-a', date: '2026-05-25', amount: 300000 }),
    credito({ id: 'c-am', date: '2026-05-28', amount: 300000, categoryId: 'outra' }),
    credito({ id: 'c-b', date: '2026-06-02' }),
    credito({ id: 'c-dez', date: '2026-12-05', amount: 900000 }),
  ] });
  const fontes = fontesDoBanco(db, [
    folha({ competencia: '2026-05', tipo: 'plr', disponibilidade: '2026-05-25', liquido: 300000 }),
    folha({ competencia: '2026-05', disponibilidade: '2026-05-31' }),
    folha({ competencia: '2026-06', disponibilidade: '2026-06-05', liquido: 600000 }),
  ], { '001': { conta: 'a1' } });
  try {
    const leitura = await fontes.conciliacao({ de: '2026-06-04', ate: '2026-06-05',
      asOf: AS_OF, incluirPayroll: true });
    assert.deepEqual(leitura.payroll.credits.map(item => item.id).sort(),
      ['c-a', 'c-am', 'c-b']);

    const out = await soFolha(fontes, { de: '2026-06-04', ate: '2026-06-05',
      asOf: AS_OF, includeMatched: true });
    assert.equal(out.ocorrencias.some(item => item.kind === 'payroll_credit_mismatch'), false,
      JSON.stringify(out.ocorrencias));
    const falta = out.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
    assert.ok(falta, JSON.stringify(out.ocorrencias));
    assert.equal(falta.evidence.competencia, '2026-06');
    assert.equal(out.meta.checks.payroll.folhas, 1);
    assert.equal(out.meta.checks.payroll.ambiguas, 0);
  } finally {
    db.close();
  }
});

test('A02.31: consulta por conta não publica nem deixa outra conta disputar o crédito', async () => {
  const db = bancoDeFolhas({
    contas: [{ id: 'a1', name: 'Banco Aurora' }, { id: 'a2', name: 'Banco Boreal' }],
    creditos: [
      credito({ id: 'c-a', date: '2026-05-31' }),
      credito({ id: 'c-d', acct: 'a2', date: '2026-06-05' }),
    ],
  });
  const fontes = fontesDoBanco(db, [
    folha({ competencia: '2026-05', disponibilidade: '2026-05-31' }),
    folha({ competencia: '2026-06', tipo: 'plr', disponibilidade: '2026-06-01', liquido: 600000 }),
    folha({ competencia: '2026-06', disponibilidade: '2026-06-05', bancoCredito: '002' }),
  ], { '001': { conta: 'a1' }, '002': { conta: 'a2' } });
  try {
    const out = await soFolha(fontes, { contaId: 'a1', includeMatched: true });
    assert.equal(out.ocorrencias.some(item => item.kind === 'payroll_credit_mismatch'), false,
      JSON.stringify(out.ocorrencias));
    assert.equal(out.ocorrencias.some(item => item.accountId === 'a2'), false);
    const falta = out.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
    assert.ok(falta, JSON.stringify(out.ocorrencias));
    assert.equal(falta.evidence.competencia, '2026-06');
    assert.equal(out.meta.checks.payroll.folhas, 1);
  } finally {
    db.close();
  }
});

test('A02.32: corte inclusivo inclui a folha e o crédito do próprio asOf', async () => {
  const db = bancoDeFolhas({ creditos: [
    credito({ id: 'c-asof', date: '2026-06-12' }),
    credito({ id: 'c-futuro', date: '2026-06-13', amount: 900000 }),
  ] });
  const fontes = fontesDoBanco(db, [
    folha({ competencia: '2026-06', disponibilidade: '2026-06-12' }),
    folha({ competencia: '2026-06', tipo: 'plr', disponibilidade: '2026-06-11', liquido: 600000 }),
  ], { '001': { conta: 'a1' } });
  try {
    const leitura = await fontes.conciliacao({ de: '2026-06-01', ate: '2026-06-11',
      asOf: '2026-06-12', incluirPayroll: true });
    assert.deepEqual(leitura.payroll.credits.map(item => item.id), ['c-asof']);

    const out = await soFolha(fontes, { de: '2026-06-01', ate: '2026-06-11',
      asOf: '2026-06-12', includeMatched: true });
    assert.equal(out.ocorrencias.some(item => item.kind === 'payroll_credit_mismatch'), false,
      JSON.stringify(out.ocorrencias));
    const falta = out.ocorrencias.find(item => item.kind === 'payroll_credit_missing');
    assert.ok(falta, JSON.stringify(out.ocorrencias));
    assert.equal(falta.evidence.competencia, '2026-06');
    assert.ok(falta.reasonCodes.includes('janela_aberta'));
    assert.equal(out.ocorrencias.some(item => item.ledgerTransactionIds.includes('c-futuro')), false);
  } finally {
    db.close();
  }
});

test('A02.33: disputa na borda publica uma ocorrência por crédito, sem dupla contagem', async () => {
  const db = bancoDeFolhas({ creditos: [credito({ id: 'c-borda', date: '2026-06-01' })] });
  const fontes = fontesDoBanco(db, [
    folha({ competencia: '2026-05', disponibilidade: '2026-05-31' }),
    folha({ competencia: '2026-06', disponibilidade: '2026-06-02' }),
  ], { '001': { conta: 'a1' } });
  try {
    const out = await soFolha(fontes, { includeMatched: true });
    assert.deepEqual(out.ocorrencias.map(item => item.kind), ['ambiguous_match'],
      JSON.stringify(out.ocorrencias));
    const [issue] = out.ocorrencias;
    assert.equal(issue.confidence, 'ambiguous');
    assert.deepEqual(issue.ledgerTransactionIds, ['c-borda']);
    assert.ok(issue.reasonCodes.includes('credito_disputado_por_folhas'));
    assert.deepEqual([...issue.evidence.folhas].sort(), ['2026-05:mensal', '2026-06:mensal']);
    assert.equal(out.meta.checks.payroll.folhas, 1);
    assert.equal(out.meta.checks.payroll.comCredito, 0);
    assert.equal(out.meta.checks.payroll.ambiguas, 1);
    assert.equal(out.resumo.porMoeda[0].total, 1);
    assert.equal(out.resumo.porMoeda[0].magnitude, 5000);
  } finally {
    db.close();
  }
});
