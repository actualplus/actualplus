'use strict';
// Ferramenta MCP `auditoria_conciliacao` (AUD-02), check `cards`: conciliação
// somente leitura entre a fatura fechada PUBLICADA e o ciclo reconstruído no
// razão do cartão. Fixtures sintéticas, sem rede, sem credenciais e sem valores
// pessoais. O caminho é o real do MCP: banco do orçamento em memória +
// `consultarConciliacao` + `runTool`.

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

// O nome da conta é o papel configurado; sem isto `accountType` a trataria como
// conta corrente. Cada arquivo de teste roda em processo próprio.
const CARTAO = 'Cartão Aurora';
const CARTAO_B = 'Cartão Boreal';
const CARTAO_USD = 'Cartão Aurora USD';
config.actualBudget.creditCardAccounts = [CARTAO, CARTAO_B, CARTAO_USD];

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

/** Conta de cartão integrada, com o id externo da Pluggy. */
function contaCartao({ id = 'cc1', nome = CARTAO, accountId = `p-${id}` } = {}) {
  return { id, nome, accountId };
}

/** Transação sintética no razão do cartão. */
function tx(over = {}) {
  return { id: 't1', acct: 'cc1', amount: -10000, date: '2026-05-15',
    isParent: 0, isChild: 0, parentId: null, transferredId: null, financialId: null,
    category: null, notes: null, importedDescription: null, raw: null, tombstone: 0, ...over };
}

/** Fatura fechada publicada no formato de `bills.json`. */
function fatura(over = {}) {
  return { id: 'bill-jun', dueDate: '2026-06-20', closingDate: '2026-06-10',
    totalAmount: 10000, minimumPaymentAmount: null, totalInstallments: null,
    payments: [], paidAmount: 0, remainingAmount: 10000, ...over };
}

/** Fatura anterior documentada em zero: estabelece o saldo de partida do ciclo
 * seguinte sem depender da leitura de abertura. */
function faturaAnteriorZero(over = {}) {
  return fatura({ id: 'bill-mai-zero', dueDate: '2026-05-20', closingDate: '2026-05-10',
    totalAmount: 0, remainingAmount: 0, payments: [], paidAmount: 0, ...over });
}

/** Documento de faturas por conta Actual. */
function billsDoc(contas = [{ id: 'cc1', bills: [faturaAnteriorZero(), fatura()] }], over = {}) {
  return { schemaVersion: 1, accounts: Object.fromEntries(contas.map(conta => [conta.id, {
    bills: conta.bills,
    lastAttemptAt: conta.lastAttemptAt ?? '2026-06-20T12:00:00.000Z',
    lastAttemptState: conta.lastAttemptState ?? 'success',
  }])) , ...over };
}

/** Documento de metadados revisados do parcelamento (billId/billForecastDate). */
function installmentDoc(contas = []) {
  return { schemaVersion: 1, accounts: Object.fromEntries(contas.map(conta => [conta.id, {
    transactions: conta.transactions ?? {},
    lastAttemptAt: '2026-06-20T12:00:00.000Z',
    lastAttemptState: 'success',
  }])) };
}

/** Coleta completa cobrindo de janeiro a dezembro para a conta. */
function coletaCompleta(contaId = 'cc1', over = {}) {
  return { contaId, janelaDe: '2026-01-01', janelaAte: '2026-12-31', completo: 1,
    desfecho: 'ok', ...over };
}

/** Banco real com contas, transações e itens de coleta. */
function bancoDeCartoes({ contas = [contaCartao()], transacoes = [], coletas = [coletaCompleta()] } = {}) {
  const db = bancoReal();
  const inserirConta = db.prepare(`INSERT INTO accounts
    (id, name, account_sync_source, account_id) VALUES (?, ?, 'pluggyai', ?)`);
  for (const conta of contas) inserirConta.run(conta.id, conta.nome, conta.accountId);
  const inserirTx = db.prepare(`INSERT INTO transactions
    (id, acct, amount, date, isParent, isChild, parent_id, tombstone, transferred_id,
     financial_id, category, notes, imported_description, raw_synced_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const item of transacoes) {
    inserirTx.run(item.id, item.acct, item.amount, Number(item.date.replaceAll('-', '')),
      item.isParent, item.isChild, item.parentId, item.tombstone, item.transferredId,
      item.financialId, item.category, item.notes, item.importedDescription, item.raw);
  }
  const inserirExecucao = db.prepare(`INSERT INTO execucoes_coleta
    (id, orcamento, gatilho, iniciada_em, terminada_em, estado)
    VALUES (?, 'b', 'tick', '2026-01-01T00:00:00.000Z', '2026-12-31T00:00:00.000Z', 'ok')`);
  const inserirItem = db.prepare(`INSERT INTO itens_coleta
    (id, execucao_id, orcamento, conta_id, janela_de, janela_ate, completo, recebidos, desfecho,
     chave_idempotencia, criado_em)
    VALUES (?, ?, 'b', ?, ?, ?, ?, 1, 'ok', ?, '2026-12-31T00:00:00.000Z')`);
  coletas.forEach((item, index) => {
    inserirExecucao.run(`e${index}`);
    inserirItem.run(`i${index}`, `e${index}`, item.contaId, item.janelaDe, item.janelaAte,
      item.completo, `k${index}`);
  });
  return db;
}

/** Fontes do MCP com a conciliação lendo o banco real e os caches injetados. */
function fontesDoBanco(db, bills, installments = installmentDoc()) {
  const sources = fakeSources();
  sources.conciliacao = async query => consultarConciliacao({ ...query, orcamentos: ['b'] },
    { db, auditDb: db, balanceSnapshot: null, billsDoc: bills, installmentDoc: installments });
  return sources;
}

const ask = (sources, args = {}) => runTool(sources, TOOL,
  { de: DE, ate: ATE, asOf: AS_OF, checks: ['cards'], ...args });

/** Executa um cenário de cartão e fecha o banco. */
async function comBanco(opcoes, bills, fn, installments = installmentDoc()) {
  const db = bancoDeCartoes(opcoes);
  try {
    return await fn(fontesDoBanco(db, bills, installments), db);
  } finally {
    db.close();
  }
}

test('CARD.1: fatura fechada publicada sem divergência vira matched com includeMatched', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -10000, date: '2026-05-15' })],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.meta.checks.cards.status, 'ok');
    assert.equal(out.meta.checks.cards.faturas, 1);
    assert.equal(out.meta.checks.cards.semDivergencia, 1);
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.confidence, 'confirmed');
    assert.equal(issue.amount, 100);
    assert.equal(issue.date, '2026-06-10');
    assert.equal(issue.evidence.closedTotal, 100);
    assert.equal(issue.evidence.projection, 100);
    assert.equal(issue.evidence.purchases.amount, 100);
    assert.equal(issue.evidence.paidAmount, null);
    assert.equal(issue.evidence.remaining, null);
    assert.equal(issue.evidence.coverage, 'complete');
    assert.equal(issue.evidence.currency, 'BRL');
    assert.ok(issue.reasonCodes.includes('fatura_conferida'));
    assert.ok(issue.reasonCodes.includes('cobertura_completa'));
    assert.equal(issue.sourceRefs[0].source, 'fatura_publicada');
    assert.deepEqual(issue.ledgerTransactionIds, ['t1']);
  });
});

test('CARD.2: divergência comprovada vira card_bill_mismatch confirmado, separando os componentes', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
  }, billsDoc(), async sources => {
    const out = await ask(sources);
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'card_bill_mismatch');
    assert.equal(issue.confidence, 'confirmed');
    assert.equal(issue.amount, 10);
    assert.equal(issue.evidence.closedTotal, 100);
    assert.equal(issue.evidence.projection, 90);
    assert.equal(issue.evidence.difference, 10);
    assert.equal(issue.evidence.paidAmount, null);
    assert.equal(issue.evidence.remaining, null);
    assert.equal(issue.evidence.coverage, 'complete');
    assert.ok(issue.reasonCodes.includes('valor_divergente'));
    assert.ok(issue.reasonCodes.includes('cobertura_completa'));
    assert.equal(out.resumo.porMoeda[0].total, 1);
    assert.equal(out.resumo.porMoeda[0].magnitude, 10);
    assert.equal(out.meta.checks.cards.divergentes, 1);
  });
});

test('CARD.3: cobertura insuficiente devolve partial com motivo e não confirma valor', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
    coletas: [coletaCompleta('cc1', { completo: 0, desfecho: 'partial' })],
  }, billsDoc(), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'cobertura_parcial');
    assert.equal(out.meta.checks.cards.semCobertura, 1);
    assert.deepEqual(out.ocorrencias, []);
    assert.equal(out.resumo.total, 0);
  });
});

test('CARD.4: sem coleta na janela do ciclo também não confirma divergência', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
    coletas: [],
  }, billsDoc(), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'sem_cobertura');
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.5: ciclos de contas distintas não misturam faturas, cobertura nem divergências', async () => {
  await comBanco({
    contas: [contaCartao({ id: 'cc1', nome: CARTAO }),
      contaCartao({ id: 'cc2', nome: CARTAO_B, accountId: 'p-cc2' })],
    transacoes: [
      tx({ id: 't1', acct: 'cc1', amount: -10000, date: '2026-05-15' }),
      tx({ id: 't2', acct: 'cc2', amount: -40000, date: '2026-05-16' }),
    ],
    coletas: [coletaCompleta('cc1'), coletaCompleta('cc2')],
  }, billsDoc([
    { id: 'cc1', bills: [faturaAnteriorZero(), fatura()] },
    { id: 'cc2', bills: [faturaAnteriorZero({ id: 'bill-mai-zero-b' }),
      fatura({ id: 'bill-jun-b', totalAmount: 50000, remainingAmount: 50000 })] },
  ]), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.faturas, 2);
    assert.equal(out.meta.checks.cards.divergentes, 1);
    const [issue] = out.ocorrencias;
    assert.equal(issue.accountId, 'cc2');
    assert.equal(issue.amount, 100);
    assert.equal(out.ocorrencias.some(item => item.accountId === 'cc1'), false);
  });
});

test('CARD.6: fechamento dentro do recorte inclui o ciclo inteiro, inclusive movimentos anteriores a de', async () => {
  // Sem a leitura do ciclo inteiro o lançamento de 15/05 (antes de de=01/06)
  // ficaria de fora e a fatura pareceria divergente.
  await comBanco({
    transacoes: [tx({ id: 't-antes', amount: -10000, date: '2026-05-15' })],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.ocorrencias.length, 1);
    assert.equal(out.ocorrencias[0].kind, 'matched');
    assert.deepEqual(out.ocorrencias[0].ledgerTransactionIds, ['t-antes']);
    assert.equal(out.meta.checks.cards.status, 'ok');
  });
});

test('CARD.7: corte que precede o fechamento não afirma a fatura fechada', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { asOf: '2026-06-05' });
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'corte_precede_fechamento');
    assert.equal(out.meta.checks.cards.cortePendente, 1);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.8: estorno ou crédito do ciclo abate a fatura sem virar divergência', async () => {
  await comBanco({
    transacoes: [
      tx({ id: 'compra', amount: -12000, date: '2026-05-15' }),
      tx({ id: 'estorno', amount: 2000, date: '2026-05-20' }),
    ],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.purchases.amount, 120);
    assert.equal(issue.evidence.credits.amount, 20);
    assert.deepEqual(issue.ledgerTransactionIds.sort(), ['compra', 'estorno']);
    assert.equal(out.meta.checks.cards.semDivergencia, 1);
  });
});

test('CARD.9: saldo anterior pela abertura de fatura entra uma vez, sem dupla contagem', async () => {
  const abertura = JSON.stringify({ description: 'TOTAL DA FATURA ANTERIOR',
    'creditCardMetadata.feeTypeAdditionalInfo': 'SALDO INICIAL' });
  await comBanco({
    transacoes: [
      tx({ id: 'abertura', amount: -5000, date: '2026-05-11', raw: abertura,
        importedDescription: 'TOTAL DA FATURA ANTERIOR' }),
      tx({ id: 'compra', amount: -5000, date: '2026-05-15' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 5000, remainingAmount: 0, paidAmount: 5000 }),
    fatura(),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.previousBalance, 50);
    assert.equal(issue.evidence.previousSource, 'abertura');
    assert.equal(issue.evidence.purchases.amount, 50);
    assert.equal(issue.evidence.projection, 100);
  });
});

test('CARD.10: compra dividida é lida pelas partes e conciliada como uma só fatura', async () => {
  await comBanco({
    transacoes: [
      tx({ id: 'pai', amount: -10000, date: '2026-05-15', isParent: 1 }),
      tx({ id: 'filho-1', amount: -6000, date: '2026-05-15', isChild: 1, parentId: 'pai' }),
      tx({ id: 'filho-2', amount: -4000, date: '2026-05-15', isChild: 1, parentId: 'pai' }),
    ],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.purchases.count, 2);
    assert.equal(issue.evidence.purchases.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds.sort(), ['filho-1', 'filho-2']);
  });
});

test('CARD.11: coleta falha com cache antigo devolve partial e não confirma divergência', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
  }, billsDoc([{ id: 'cc1', bills: [faturaAnteriorZero(), fatura()],
    lastAttemptAt: '2026-05-01T12:00:00.000Z',
    lastAttemptState: 'unavailable' }]), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'coleta_falhou');
    assert.equal(out.meta.checks.cards.coletaFalhou, 1);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.12: cache bem-sucedido anterior ao fechamento não confirma o total publicado', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
  }, billsDoc([{ id: 'cc1', bills: [faturaAnteriorZero(), fatura()],
    lastAttemptAt: '2026-06-01T12:00:00.000Z' }]),
  async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'cache_anterior_ao_fechamento');
    assert.equal(out.meta.checks.cards.cacheAntigo, 1);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.13: moeda incompatível não compara valor nominal', async () => {
  await comBanco({
    contas: [contaCartao({ id: 'cc1', nome: CARTAO_USD })],
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
  }, billsDoc(), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'moeda_incomparavel');
    assert.equal(out.meta.checks.cards.incomparaveis, 1);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.14: metadado revisado da parcela atribui a compra à fatura publicada', async () => {
  const raw = JSON.stringify({ id: 'pluggy-1', 'creditCardMetadata.billForecastDate': '2026-07' });
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -10000, date: '2026-04-01', raw })],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.deepEqual(issue.ledgerTransactionIds, ['t1']);
  }, installmentDoc([{ id: 'cc1', transactions: {
    'pluggy-1': { purchaseDate: '2026-04-01', billId: 'bill-jun', billForecastDate: '2026-07' },
  } }]));
});

test('CARD.15: includeMatched e issueTypes filtram a página sem esconder o resumo', async () => {
  await comBanco({
    transacoes: [tx({ id: 't1', amount: -9000, date: '2026-05-15' })],
  }, billsDoc(), async sources => {
    const semConcluidos = await ask(sources, { includeMatched: false });
    assert.deepEqual(semConcluidos.ocorrencias.map(item => item.kind), ['card_bill_mismatch']);
    const soDivergencia = await ask(sources, { issueTypes: ['card_bill_mismatch'] });
    assert.deepEqual(soDivergencia.ocorrencias.map(item => item.kind), ['card_bill_mismatch']);
    const outroTipo = await ask(sources, { issueTypes: ['missing_in_ledger'] });
    assert.deepEqual(outroTipo.ocorrencias, []);
    assert.equal(outroTipo.meta.checks.cards.divergentes, 1);
  });
});

test('CARD.16: faturas de cartão paginam com o cursor assinado', async () => {
  await comBanco({
    transacoes: [
      tx({ id: 't0', amount: -1000, date: '2026-04-15' }),
      tx({ id: 't1', amount: -9000, date: '2026-05-15' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero({ id: 'bill-mar-zero', closingDate: '2026-04-10', dueDate: '2026-04-20' }),
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-jun' }),
  ] }]), async sources => {
    const executar = MODULO.createExecutor({ size: 1 });
    const args = { de: '2026-05-01', ate: ATE, asOf: AS_OF, checks: ['cards'] };
    const primeira = await executar(sources, args);
    assert.equal(primeira.ocorrencias.length, 1);
    assert.ok(primeira.nextCursor);
    const segunda = await executar(sources, { ...args, cursor: primeira.nextCursor });
    assert.equal([...primeira.ocorrencias, ...segunda.ocorrencias].length, 2);
    assert.equal(segunda.nextCursor, undefined);
  });
});

test('CARD.17: leitura de conciliação entrega faturas publicadas e linhas do cartão sem escrever', async () => {
  const db = bancoDeCartoes({ transacoes: [tx({ id: 't1', amount: -10000, date: '2026-05-15' })] });
  const contar = () => db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n;
  const antes = contar();
  try {
    const leitura = await consultarConciliacao(
      { orcamentos: ['b'], de: DE, ate: ATE, asOf: AS_OF, incluirCartoes: true },
      { db, auditDb: db, balanceSnapshot: null, billsDoc: billsDoc(),
        installmentDoc: installmentDoc() });
    assert.equal(leitura.cards.estado, 'ok');
    assert.equal(leitura.cards.accounts.length, 1);
    const [cartao] = leitura.cards.accounts;
    assert.equal(cartao.accountId, 'cc1');
    assert.ok(cartao.bills.some(bill => bill.id === 'bill-jun'));
    assert.equal(cartao.rows[0].id, 't1');
    assert.equal(cartao.rows[0].date, '2026-05-15');
    assert.equal(cartao.rows[0].amount, -10000);
    assert.equal(contar(), antes);
  } finally {
    db.close();
  }
});

test('CARD.18: sem conta de cartão o check é not_applicable, nunca divergência', async () => {
  await comBanco({
    contas: [{ id: 'a1', nome: 'Banco Aurora', accountId: 'p-a1' }],
    transacoes: [],
  }, billsDoc([], {}), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'not_applicable');
    assert.equal(out.meta.checks.cards.motivo, 'sem_cartao');
  });
});

test('CARD.19: cartão sem fatura coletada também é not_applicable', async () => {
  await comBanco({ transacoes: [] }, billsDoc([{ id: 'cc1', bills: [] }]), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'not_applicable');
    assert.equal(out.meta.checks.cards.motivo, 'sem_fatura');
  });
});

test('CARD.20: fonte de faturas indisponível não afirma nada', async () => {
  const sources = fakeSources();
  sources.conciliacao = async () => ({ estado: 'unavailable', motivo: 'fonte_faturas_indisponivel',
    inicioCaptura: null, snapshot: null, accounts: [], sourceItems: [], ledgerItems: [],
    collection: [], cards: { estado: 'unavailable', motivo: 'fonte_faturas_indisponivel', accounts: [] } });
  const out = await ask(sources);
  assert.equal(out.meta.checks.cards.status, 'unavailable');
  assert.equal(out.meta.checks.cards.motivo, 'fonte_faturas_indisponivel');
  assert.deepEqual(out.ocorrencias, []);
});

test('CARD.21: abertura no fechamento compartilhado pertence ao ciclo seguinte, sem dupla contagem', async () => {
  const abertura = JSON.stringify({ description: 'TOTAL DA FATURA ANTERIOR',
    'creditCardMetadata.feeTypeAdditionalInfo': 'SALDO INICIAL' });
  await comBanco({
    transacoes: [
      tx({ id: 'compra-mai', amount: -5000, date: '2026-04-15' }),
      tx({ id: 'abertura-jun', amount: -5000, date: '2026-05-10', raw: abertura,
        importedDescription: 'TOTAL DA FATURA ANTERIOR' }),
      tx({ id: 'compra-jun', amount: -5000, date: '2026-05-15' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero({ id: 'bill-mar-zero', closingDate: '2026-03-10', dueDate: '2026-03-20' }),
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 5000, remainingAmount: 5000 }),
    fatura({ id: 'bill-jun', totalAmount: 10000, remainingAmount: 10000 }),
  ] }]), async sources => {
    const out = await ask(sources, { de: '2026-04-01', includeMatched: true });
    assert.equal(out.meta.checks.cards.divergentes, 0, JSON.stringify(out.ocorrencias));
    assert.equal(out.meta.checks.cards.semDivergencia, 2);
    const porFatura = new Map(out.ocorrencias.map(item => [item.evidence.billId, item]));
    assert.equal(porFatura.get('bill-mai').evidence.previousBalance, 0);
    assert.equal(porFatura.get('bill-jun').evidence.previousBalance, 50);
    assert.equal(porFatura.get('bill-jun').evidence.previousSource, 'abertura');
  });
});

test('CARD.22: saldo anterior sem abertura vem da fatura publicada anterior e o pagamento do ciclo abate', async () => {
  await comBanco({
    transacoes: [
      tx({ id: 'compra-jun', amount: -5000, date: '2026-05-15' }),
      tx({ id: 'pagamento', amount: 7000, date: '2026-05-20', transferredId: 'pay-1' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 7000, remainingAmount: 7000 }),
    fatura({ id: 'bill-jun', totalAmount: 5000, remainingAmount: 5000 }),
  ] }]), async sources => {
    const out = await ask(sources, { de: '2026-05-01', includeMatched: true });
    const issue = out.ocorrencias.find(item => item.evidence.billId === 'bill-jun');
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.previousSource, 'fatura_anterior');
    assert.equal(issue.evidence.previousBalance, 70);
    assert.equal(issue.evidence.payments.amount, 70);
    assert.equal(issue.evidence.projection, 50);
  });
});

test('CARD.23: abertura no primeiro dia lido do ciclo é lida mesmo sem fatura anterior no cache', async () => {
  const abertura = JSON.stringify({ description: 'TOTAL DA FATURA ANTERIOR',
    'creditCardMetadata.feeTypeAdditionalInfo': 'SALDO INICIAL' });
  await comBanco({
    transacoes: [
      tx({ id: 'abertura', amount: -5000, date: '2026-05-10', raw: abertura,
        importedDescription: 'TOTAL DA FATURA ANTERIOR' }),
      tx({ id: 'compra', amount: -5000, date: '2026-05-15' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [fatura({ totalAmount: 10000, remainingAmount: 10000 })] }]),
  async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(issue.evidence.previousSource, 'abertura');
    assert.equal(issue.evidence.previousBalance, 50);
    assert.equal(issue.evidence.projection, 100);
  });
});

test('CARD.24: empréstimos sem contrato saem not_applicable e cartões deixam de ser nao_implementado', async () => {
  await comBanco({ transacoes: [] }, billsDoc([{ id: 'cc1', bills: [] }]), async sources => {
    const out = await ask(sources, { checks: ['cards', 'loans'] });
    assert.equal(out.meta.checks.cards.status, 'not_applicable');
    assert.equal(out.meta.checks.loans.status, 'not_applicable');
    assert.equal(out.meta.checks.loans.motivo, 'sem_contrato');
  });
});

test('CARD.25: saldo inicial desconhecido com pagamento do ciclo anterior fica incompleto, sem divergência falsa', async () => {
  // Só a fatura atual no cache e nenhuma abertura: o saldo de partida não é
  // observável. A compra de 100 e o pagamento de 70 da fatura anterior não
  // provam que ele é zero; projetar 30 seria uma divergência inventada.
  await comBanco({
    transacoes: [
      tx({ id: 'compra', amount: -10000, date: '2026-05-15' }),
      tx({ id: 'pagamento', amount: 7000, date: '2026-05-20', transferredId: 'pay-1' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [fatura()] }]), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'reconstrucao_incompleta');
    assert.equal(out.meta.checks.cards.incompletas, 1);
    assert.equal(out.meta.checks.cards.divergentes, 0);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.26: payload achatado com ID explícito da fatura vence janela e previsão, sem metadado revisado', async () => {
  const raw = JSON.stringify({ id: 'pluggy-flat', 'creditCardMetadata.billId': 'bill-jun',
    'creditCardMetadata.billForecastDate': '2026-07' });
  await comBanco({
    transacoes: [
      tx({ id: 'fora-da-janela', amount: -10000, date: '2026-03-01', raw }),
      tx({ id: 'json-invalido', amount: 0, date: '2026-05-15', raw: '{quebrado' }),
    ],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.previousSource, 'fatura_anterior');
    assert.equal(issue.evidence.previousBalance, 0);
    assert.equal(issue.evidence.purchases.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds, ['fora-da-janela']);
    assert.equal(out.meta.checks.cards.status, 'ok');
  });
});

test('CARD.27: payload aninhado com ID explícito da fatura também atribui a compra, sem metadado revisado', async () => {
  const raw = JSON.stringify({ id: 'pluggy-nested',
    creditCardMetadata: { billId: 'bill-jun', billForecastDate: '2026-07' } });
  await comBanco({
    transacoes: [tx({ id: 'fora-da-janela', amount: -10000, date: '2026-03-01', raw })],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.purchases.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds, ['fora-da-janela']);
  });
});

test('CARD.28: ID explícito da fatura no payload prevalece sobre o mês previsto', async () => {
  const deOutraFatura = JSON.stringify({ id: 'pluggy-mai',
    creditCardMetadata: { billId: 'bill-mai-zero', billForecastDate: '2026-06' } });
  await comBanco({
    transacoes: [
      tx({ id: 'compra-de-maio', amount: -3000, date: '2026-05-15', raw: deOutraFatura }),
      tx({ id: 'compra-de-junho', amount: -10000, date: '2026-05-16' }),
    ],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.purchases.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds, ['compra-de-junho']);
  });
});

test('CARD.29: ID explícito da fatura não atravessa contas', async () => {
  const deOutraConta = JSON.stringify({ id: 'pluggy-cc2',
    creditCardMetadata: { billId: 'bill-jun' } });
  await comBanco({
    contas: [contaCartao({ id: 'cc1', nome: CARTAO }),
      contaCartao({ id: 'cc2', nome: CARTAO_B, accountId: 'p-cc2' })],
    transacoes: [
      tx({ id: 't-cc1', acct: 'cc1', amount: -10000, date: '2026-05-15' }),
      tx({ id: 't-cc2', acct: 'cc2', amount: -9000, date: '2026-05-15', raw: deOutraConta }),
    ],
    coletas: [coletaCompleta('cc1'), coletaCompleta('cc2')],
  }, billsDoc([
    { id: 'cc1', bills: [faturaAnteriorZero(), fatura()] },
    { id: 'cc2', bills: [faturaAnteriorZero({ id: 'bill-mai-zero-b' }),
      fatura({ id: 'bill-jun-b', totalAmount: 0, remainingAmount: 0 })] },
  ]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const cc1 = out.ocorrencias.find(item => item.accountId === 'cc1');
    const cc2 = out.ocorrencias.find(item => item.accountId === 'cc2');
    assert.equal(cc1.kind, 'matched');
    assert.deepEqual(cc1.ledgerTransactionIds, ['t-cc1']);
    assert.equal(cc1.evidence.purchases.amount, 100);
    assert.deepEqual(cc2.ledgerTransactionIds, []);
  });
});

test('CARD.30: bilhete revisado prevalece sobre o ID explícito do payload', async () => {
  const payloadDeMaio = JSON.stringify({ id: 'pluggy-1',
    creditCardMetadata: { billId: 'bill-mai-zero' } });
  const payloadDeJunho = JSON.stringify({ id: 'pluggy-2',
    creditCardMetadata: { billId: 'bill-jun' } });
  await comBanco({
    transacoes: [
      tx({ id: 'revisado-junho', amount: -10000, date: '2026-05-15', raw: payloadDeMaio }),
      tx({ id: 'revisado-maio', amount: -3000, date: '2026-05-15', raw: payloadDeJunho }),
    ],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.purchases.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds, ['revisado-junho']);
  }, installmentDoc([{ id: 'cc1', transactions: {
    'pluggy-1': { billId: 'bill-jun', billForecastDate: '2026-06' },
    'pluggy-2': { billId: 'bill-mai-zero', billForecastDate: '2026-05' },
  } }]));
});

test('CARD.31: previsão congelada em mês já fechado não tira a compra do ciclo da data', async () => {
  const raw = JSON.stringify({ id: 'pluggy-stale',
    'creditCardMetadata.billForecastDate': '2026-05' });
  await comBanco({
    transacoes: [tx({ id: 'compra', amount: -10000, date: '2026-05-27', raw })],
  }, billsDoc(), async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.meta.checks.cards.status, 'ok', JSON.stringify(out.ocorrencias));
    assert.equal(out.meta.checks.cards.divergentes, 0);
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.purchases.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds, ['compra']);
  });
});

test('CARD.32: cópia importada do pagamento vinculado, com identidade comum, não soma o pago duas vezes', async () => {
  const mesmaOrigem = JSON.stringify({ id: 'pluggy-copy', operationType: 'PAGAMENTO_FATURA' });
  await comBanco({
    transacoes: [
      tx({ id: 'pagamento', amount: 5000, date: '2026-05-20', transferredId: 'pay-1',
        notes: 'PAGAMENTO FATURA', raw: mesmaOrigem }),
      tx({ id: 'copia', amount: 5000, date: '2026-05-20', financialId: 'fin-copia',
        importedDescription: 'PAGAMENTO FATURA', raw: mesmaOrigem }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 5000, remainingAmount: 5000, payments: [], paidAmount: 0 }),
    fatura({ id: 'bill-jun', totalAmount: 0, remainingAmount: 0 }),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(issue.evidence.payments.amount, 50);
    assert.equal(issue.evidence.projection, 0);
    assert.deepEqual(issue.ledgerTransactionIds, ['pagamento']);
    assert.equal(out.meta.checks.cards.divergentes, 0);
  });
});

test('CARD.33: pagamento no dia do fechamento anterior entra no ciclo seguinte, uma vez só', async () => {
  await comBanco({
    transacoes: [
      tx({ id: 'compra-mai', amount: -5000, date: '2026-04-20' }),
      tx({ id: 'pagamento', amount: 5000, date: '2026-05-10', transferredId: 'pay-1' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-abr-zero', closingDate: '2026-04-10', dueDate: '2026-04-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 5000, remainingAmount: 5000 }),
    fatura({ id: 'bill-jun', totalAmount: 0, remainingAmount: 0 }),
  ] }]), async sources => {
    const out = await ask(sources, { de: '2026-05-01', includeMatched: true });
    assert.equal(out.meta.checks.cards.divergentes, 0, JSON.stringify(out.ocorrencias));
    assert.equal(out.meta.checks.cards.semDivergencia, 2);
    const porFatura = new Map(out.ocorrencias.map(item => [item.evidence.billId, item]));
    assert.equal(porFatura.get('bill-mai').evidence.payments.amount, 0);
    assert.equal(porFatura.get('bill-jun').evidence.payments.amount, 50);
    assert.deepEqual(porFatura.get('bill-jun').ledgerTransactionIds, ['pagamento']);
  });
});

test('CARD.34: pago e restante saem nulos sem afetar a conferência do total fechado', async () => {
  const bills = billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero(),
    fatura({ payments: [{ amount: 10000, date: '2026-06-25' }],
      paidAmount: 10000, remainingAmount: 0 }),
  ] }]);
  await comBanco({
    transacoes: [tx({ id: 'compra', amount: -10000, date: '2026-05-15' })],
  }, bills, async sources => {
    const antes = await ask(sources, { includeMatched: true });
    const [issue] = antes.ocorrencias;
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.paidAmount, null);
    assert.equal(issue.evidence.remaining, null);
    assert.equal(issue.evidence.projection, 100);
    const depois = await ask(sources, { includeMatched: true, asOf: '2026-06-30' });
    assert.equal(depois.ocorrencias[0].evidence.paidAmount, null);
    assert.equal(depois.ocorrencias[0].evidence.remaining, null);
    assert.equal(depois.ocorrencias[0].evidence.projection, 100);
    assert.equal(depois.ocorrencias[0].evidence.difference, 0);
  });
});

test('CARD.35: cache colhido antes do corte não publica pago/restante como atuais', async () => {
  // O cache parou em 12/06, mas o razão registrou a quitação em 18/06 e o corte é
  // 20/06. Como a liquidação histórica não é auditada, pago e restante saem
  // nulos; o total fechado, que é do dia 10/06, continua conferido.
  await comBanco({
    transacoes: [
      tx({ id: 'compra', amount: -10000, date: '2026-05-15' }),
      tx({ id: 'quitacao', amount: 10000, date: '2026-06-18', transferredId: 'pay-1' }),
    ],
  }, billsDoc([{ id: 'cc1', lastAttemptAt: '2026-06-12T12:00:00.000Z', bills: [
    faturaAnteriorZero(), fatura(),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(out.meta.checks.cards.status, 'ok', JSON.stringify(out.meta.checks.cards));
    assert.equal(issue.kind, 'matched');
    assert.equal(issue.evidence.paidAmount, null);
    assert.equal(issue.evidence.remaining, null);
    assert.equal(issue.evidence.projection, 100);
  });
});

test('CARD.36: dois pagamentos legítimos iguais e vinculados contam os dois', async () => {
  await comBanco({
    transacoes: [
      tx({ id: 'pagamento-1', amount: 5000, date: '2026-05-20', transferredId: 'pay-1' }),
      tx({ id: 'pagamento-2', amount: 5000, date: '2026-05-20', transferredId: 'pay-2' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 10000, remainingAmount: 10000 }),
    fatura({ id: 'bill-jun', totalAmount: 0, remainingAmount: 0 }),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(issue.evidence.payments.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds.sort(), ['pagamento-1', 'pagamento-2']);
  });
});

test('CARD.37: duas importações legítimas iguais, sem vínculo, não são cópia uma da outra', async () => {
  const compraFatura = operation => JSON.stringify({ id: `pluggy-pgto-${operation}`, operationType: 'PAGAMENTO_FATURA' });
  await comBanco({
    transacoes: [
      tx({ id: 'pagamento-1', amount: 5000, date: '2026-05-20', financialId: 'fin-1',
        importedDescription: 'PAGAMENTO FATURA', raw: compraFatura(1) }),
      tx({ id: 'pagamento-2', amount: 5000, date: '2026-05-20', financialId: 'fin-2',
        importedDescription: 'PAGAMENTO FATURA', raw: compraFatura(2) }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 10000, remainingAmount: 10000 }),
    fatura({ id: 'bill-jun', totalAmount: 0, remainingAmount: 0 }),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(issue.evidence.payments.amount, 100);
    assert.deepEqual(issue.ledgerTransactionIds.sort(), ['pagamento-1', 'pagamento-2']);
  });
});

test('CARD.38: data e previsão conflitantes sem prova deixam as duas faturas inconclusivas', async () => {
  // A compra de 05/05 tem previsão de junho, mas cai no ciclo de maio. Sem prova
  // de que a previsão envelheceu, nem maio nem junho confirmam o total: contar a
  // compra em um só ciclo criaria uma divergência falsa no outro.
  const raw = JSON.stringify({ id: 'pluggy-conflict',
    'creditCardMetadata.billForecastDate': '2026-06' });
  await comBanco({
    transacoes: [tx({ id: 'compra', amount: -10000, date: '2026-05-05', raw })],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-abr-zero', closingDate: '2026-04-10', dueDate: '2026-04-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-jun' }),
  ] }]), async sources => {
    const out = await ask(sources, { de: '2026-05-01', includeMatched: true });
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'reconstrucao_incompleta');
    assert.equal(out.meta.checks.cards.incompletas, 2);
    assert.equal(out.meta.checks.cards.divergentes, 0);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.39: dois pagamentos iguais, um vinculado e outro importado, contam os dois', async () => {
  // Identidades comprovadamente distintas: o vínculo do transfer e a referência
  // financeira da importação. O valor e o dia iguais não provam cópia.
  const importado = JSON.stringify({ id: 'pluggy-import', operationType: 'PAGAMENTO_FATURA' });
  await comBanco({
    transacoes: [
      tx({ id: 'compra', amount: -10000, date: '2026-05-15' }),
      tx({ id: 'vinculado', amount: 5000, date: '2026-05-20', transferredId: 'pay-1',
        notes: 'PAGAMENTO FATURA' }),
      tx({ id: 'importado', amount: 5000, date: '2026-05-20', financialId: 'fin-import',
        importedDescription: 'PAGAMENTO FATURA', raw: importado }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero(),
    fatura({ totalAmount: 0, remainingAmount: 0 }),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(issue.evidence.payments.count, 2);
    assert.equal(issue.evidence.payments.amount, 100);
    assert.equal(issue.evidence.projection, 0);
    assert.deepEqual(issue.ledgerTransactionIds.sort(), ['compra', 'importado', 'vinculado']);
    assert.equal(out.meta.checks.cards.divergentes, 0);
  });
});

test('CARD.40: pagamento pós-fechamento com id da fatura não altera o total histórico', async () => {
  const raw = JSON.stringify({ id: 'pluggy-pgto-jun',
    creditCardMetadata: { billId: 'bill-jun' } });
  const bills = billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero(),
    fatura({ totalAmount: 10000, remainingAmount: 10000 }),
  ] }]);
  await comBanco({
    transacoes: [
      tx({ id: 'compra', amount: -10000, date: '2026-05-15' }),
      tx({ id: 'pagamento', amount: 10000, date: '2026-06-15', transferredId: 'pay-1', raw }),
    ],
  }, bills, async sources => {
    const noFechamento = await ask(sources, { includeMatched: true, asOf: '2026-06-10' });
    const depois = await ask(sources, { includeMatched: true, asOf: '2026-06-20' });
    for (const out of [noFechamento, depois]) {
      const [issue] = out.ocorrencias;
      assert.equal(issue.kind, 'matched', JSON.stringify(out.ocorrencias));
      assert.equal(issue.evidence.closedTotal, 100);
      assert.equal(issue.evidence.projection, 100);
      assert.equal(issue.evidence.difference, 0);
      assert.equal(issue.evidence.payments.amount, 0);
    }
  });
});

test('CARD.41: previsão comprovadamente vencida não reabre a fatura antiga', async () => {
  // A compra de 27/05 nasceu com previsão de maio, mas a fatura de maio fechou em
  // 10/05. A previsão venceu: a data leva a compra para junho e maio continua
  // conciliada como foi publicada.
  const raw = JSON.stringify({ id: 'pluggy-stale-mai',
    'creditCardMetadata.billForecastDate': '2026-05' });
  await comBanco({
    transacoes: [tx({ id: 'compra', amount: -10000, date: '2026-05-27', raw })],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-abr-zero', closingDate: '2026-04-10', dueDate: '2026-04-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-jun' }),
  ] }]), async sources => {
    const out = await ask(sources, { de: '2026-05-01', includeMatched: true });
    assert.equal(out.meta.checks.cards.status, 'ok', JSON.stringify(out.ocorrencias));
    assert.equal(out.meta.checks.cards.incompletas, 0);
    assert.equal(out.meta.checks.cards.divergentes, 0);
    const porFatura = new Map(out.ocorrencias.map(item => [item.evidence.billId, item]));
    assert.equal(porFatura.get('bill-mai').evidence.purchases.amount, 0);
    assert.equal(porFatura.get('bill-jun').evidence.purchases.amount, 100);
    assert.deepEqual(porFatura.get('bill-jun').ledgerTransactionIds, ['compra']);
  });
});

test('CARD.42: conflito de ciclo fica inconclusivo nas duas consultas isoladas', async () => {
  const raw = JSON.stringify({ id: 'pluggy-conflict',
    'creditCardMetadata.billForecastDate': '2026-06' });
  await comBanco({
    transacoes: [tx({ id: 'compra', amount: -10000, date: '2026-05-05', raw })],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-abr-zero', closingDate: '2026-04-10', dueDate: '2026-04-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 0, remainingAmount: 0 }),
    fatura({ id: 'bill-jun' }),
  ] }]), async sources => {
    const soMaio = await ask(sources, { de: '2026-05-01', ate: '2026-05-31' });
    const soJunho = await ask(sources, { de: '2026-06-01', ate: '2026-06-30' });
    for (const out of [soMaio, soJunho]) {
      assert.equal(out.meta.checks.cards.status, 'partial');
      assert.equal(out.meta.checks.cards.motivo, 'reconstrucao_incompleta');
      assert.equal(out.meta.checks.cards.incompletas, 1);
      assert.equal(out.meta.checks.cards.divergentes, 0);
      assert.deepEqual(out.ocorrencias, []);
    }
  });
});

test('CARD.43: identidade de pagamento incerta com impacto deixa a fatura parcial', async () => {
  // Dois pagamentos iguais, sem vínculo nem referência que prove que são dois.
  // Contar os dois fecha o total; contar um só abriria divergência. O veredito
  // depende da identidade, então nada é confirmado.
  await comBanco({
    transacoes: [
      tx({ id: 'compra', amount: -10000, date: '2026-05-15' }),
      tx({ id: 'pagamento-1', amount: 5000, date: '2026-05-20', notes: 'PAGAMENTO FATURA' }),
      tx({ id: 'pagamento-2', amount: 5000, date: '2026-05-20', notes: 'PAGAMENTO FATURA' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero(),
    fatura({ totalAmount: 0, remainingAmount: 0 }),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'reconstrucao_incompleta');
    assert.equal(out.meta.checks.cards.incompletas, 1);
    assert.equal(out.meta.checks.cards.divergentes, 0);
    assert.deepEqual(out.ocorrencias, []);
    assert.equal(out.resumo.total, 0);
  });
});

test('CARD.44: identidade incerta divergente nos extremos ainda deixa a fatura parcial', async () => {
  // Dois pagamentos iguais, sem vínculo nem referência que prove que são dois.
  // Contar os dois projeta R$ 0 (diferença de R$ 100); contar um projeta R$ 50
  // (diferença de R$ 50). As duas diferenças plausíveis são não nulas e distintas,
  // então nenhuma pode ser confirmada: a incerteza altera o total.
  await comBanco({
    transacoes: [
      tx({ id: 'compra', amount: -10000, date: '2026-05-15' }),
      tx({ id: 'pagamento-1', amount: 5000, date: '2026-05-20', notes: 'PAGAMENTO FATURA' }),
      tx({ id: 'pagamento-2', amount: 5000, date: '2026-05-20', notes: 'PAGAMENTO FATURA' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero(),
    fatura({ totalAmount: 10000, remainingAmount: 10000 }),
  ] }]), async sources => {
    const out = await ask(sources);
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'reconstrucao_incompleta');
    assert.equal(out.meta.checks.cards.incompletas, 1);
    assert.equal(out.meta.checks.cards.divergentes, 0);
    assert.deepEqual(out.ocorrencias, []);
    assert.equal(out.resumo.total, 0);
  });
});

test('CARD.45: fatura sem id único não confirma o total publicado', async () => {
  await comBanco({
    transacoes: [tx({ id: 'compra', amount: -10000, date: '2026-05-15' })],
  }, billsDoc([{ id: 'cc1', bills: [
    faturaAnteriorZero(),
    fatura({ id: 'bill-repetida' }),
    fatura({ id: 'bill-repetida', closingDate: '2026-07-10', dueDate: '2026-07-20',
      totalAmount: 10000, remainingAmount: 10000 }),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'reconstrucao_incompleta');
    assert.equal(out.meta.checks.cards.incompletas, 1);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.46: cache sem data de coleta não prova que o fechamento foi lido', async () => {
  const bills = billsDoc([], { accounts: { cc1: {
    bills: [faturaAnteriorZero(), fatura()], lastAttemptAt: null, lastAttemptState: 'success',
  } } });
  await comBanco({
    transacoes: [tx({ id: 'compra', amount: -10000, date: '2026-05-15' })],
  }, bills, async sources => {
    const out = await ask(sources, { includeMatched: true });
    assert.equal(out.meta.checks.cards.status, 'partial');
    assert.equal(out.meta.checks.cards.motivo, 'cache_anterior_ao_fechamento');
    assert.equal(out.meta.checks.cards.cacheAntigo, 1);
    assert.deepEqual(out.ocorrencias, []);
  });
});

test('CARD.47: ligação explícita entre os registros também prova a cópia do pagamento', async () => {
  await comBanco({
    transacoes: [
      tx({ id: 'pagamento', amount: 5000, date: '2026-05-20', transferredId: 'pay-1',
        notes: 'PAGAMENTO FATURA' }),
      tx({ id: 'copia', amount: 5000, date: '2026-05-20', transferredId: 'pagamento',
        notes: 'PAGAMENTO FATURA' }),
    ],
  }, billsDoc([{ id: 'cc1', bills: [
    fatura({ id: 'bill-mai', closingDate: '2026-05-10', dueDate: '2026-05-20',
      totalAmount: 5000, remainingAmount: 5000 }),
    fatura({ id: 'bill-jun', totalAmount: 0, remainingAmount: 0 }),
  ] }]), async sources => {
    const out = await ask(sources, { includeMatched: true });
    const [issue] = out.ocorrencias;
    assert.equal(issue.kind, 'matched', JSON.stringify(out.ocorrencias));
    assert.equal(issue.evidence.payments.count, 1);
    assert.equal(issue.evidence.payments.amount, 50);
    assert.deepEqual(issue.ledgerTransactionIds, ['pagamento']);
  });
});
