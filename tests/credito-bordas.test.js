'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const {
  computeCreditShortTermMonth, fetchCreditShortTermMonth, fetchLast30dUsage,
} = require('../actual/credito-curto-prazo.js');
const { cardTier } = require('../lib/credit-tiers.js');
const { resolveFinancialProfile } = require('../actual/financial-profile.js');
const { writeParameters } = require('./_setup');

const NOW = new Date(2026, 4, 15, 12);

function baseInput(over = {}) {
  return {
    mes: '2026-05', parcial: false,
    receitaBase: { valor: 200000, natureza: 'measured', motivo: null },
    chequeEspecial: [], cartoes: [], ...over,
  };
}

function budgetDb(accounts, transactions) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY, name TEXT, closed INTEGER DEFAULT 0, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, acct TEXT, date INTEGER, amount INTEGER,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0,
      parent_id TEXT, transferred_id TEXT, financial_id TEXT,
      description TEXT, notes TEXT, imported_description TEXT, raw_synced_data TEXT
    );
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0);
  `);
  const insertAccount = db.prepare('INSERT INTO accounts (id, name, offbudget) VALUES (?, ?, ?)');
  for (const account of accounts) insertAccount.run(account.id, account.name, account.offbudget ? 1 : 0);
  const insertTxn = db.prepare(`INSERT INTO transactions
    (id, acct, date, amount, raw_synced_data) VALUES (?, ?, ?, ?, ?)`);
  for (const txn of transactions) insertTxn.run(txn.id, txn.acct, txn.date, txn.amount, txn.raw ?? null);
  return db;
}

const juros = JSON.stringify({ category: 'Interests charged', description: 'JUROS', type: 'DEBIT' });
const iof = JSON.stringify({ category: 'Tax on financial operations', description: 'IOF', type: 'DEBIT' });

// 1. Cheque especial sem nenhuma observação de uso

test('histórico dos últimos 30 dias: conta sem lançamento no razão é indisponível, não zero', () => {
  const db = budgetDb([{ id: 'vazia', name: 'Vazia' }, { id: 'com', name: 'Com' }],
    [{ id: 't', acct: 'com', date: 20260501, amount: -5000 }]);
  const usage = fetchLast30dUsage(['vazia', 'com', 'inexistente'], { now: NOW, db });
  assert.equal(usage.get('vazia'), null);
  assert.equal(usage.get('inexistente'), null);
  assert.equal(usage.get('com').length, 30);
  db.close();
});

test('cheque especial com limite e sem nenhuma leitura no razão fica unknown no mês', () => {
  writeParameters({ contas: [{ id: 'od', rotulo: 'Conta', chequeEspecial: 100000 }] });
  const db = budgetDb([{ id: 'od', name: 'Conta' }], []);
  const result = fetchCreditShortTermMonth('2026-05', { now: NOW, db, income: { valor: 200000 } });
  const account = result.chequeEspecial.contas[0];
  assert.equal(account.faixa, 'unknown');
  assert.equal(account.diasNegativo.valor, null);
  assert.equal(result.chequeEspecial.total.faixa, 'unknown');
  db.close();
});

test('perfil: limite sem saldo do razão nem histórico (histórico indisponível) é unknown', () => {
  const resolved = resolveFinancialProfile({
    entry: null, configuredAccount: { id: 'od', chequeEspecial: 100000 },
    ledgerBalance: null, now: NOW, overdraftUsage: null,
  });
  assert.equal(resolved.overdraft.tier, 'unknown');
});

// 2. Cartão flexível

test('cartão flexível com limite e 80% no fechamento não recebe faixa de uso, no individual e no agregado', () => {
  const flexivel = { contaId: 'f', nome: 'Flex', moeda: 'BRL', limite: 100000, flexible: true,
    fechamentos: [{ data: '2026-05-10', usado: 80000, fatura: 50000 }] };
  const comum = { contaId: 'c', nome: 'Comum', moeda: 'BRL', limite: 100000,
    fechamentos: [{ data: '2026-05-10', usado: 10000, fatura: 10000 }] };
  const so = computeCreditShortTermMonth(baseInput({ cartoes: [flexivel] }));
  assert.equal(so.cartao.cartoes[0].faixaUso, null);
  assert.equal(so.cartao.total.faixaUso, null);
  const misto = computeCreditShortTermMonth(baseInput({ cartoes: [flexivel, comum] }));
  assert.equal(misto.cartao.total.faixaUso, 'ok', 'o cartão flexível não entra na faixa agregada');
});

// 3. Encargos do cheque especial fora do orçamento

test('encargos de conta fora do orçamento são lidos, não zero medido', () => {
  writeParameters({ contas: [{ id: 'od', rotulo: 'Conta', chequeEspecial: 100000 }] });
  const db = budgetDb([{ id: 'od', name: 'Conta', offbudget: true }], [
    { id: 'saldo', acct: 'od', date: 20260501, amount: -20000 },
    { id: 'j', acct: 'od', date: 20260510, amount: -1500, raw: juros },
    { id: 'i', acct: 'od', date: 20260510, amount: -300, raw: iof },
  ]);
  const account = fetchCreditShortTermMonth('2026-05', { now: NOW, db }).chequeEspecial.contas[0];
  assert.equal(account.juros.valor, 15);
  assert.equal(account.iof.valor, 3);
  assert.equal(account.encargos.valor, 18);
  db.close();
});

test('encargos de conta em USD (fora do leitor BRL) ficam null com motivo, não zero', () => {
  writeParameters({ contas: [{ id: 'usd', rotulo: 'Conta USD', chequeEspecial: 100000 }] });
  const db = budgetDb([{ id: 'usd', name: 'Conta USD' }],
    [{ id: 'saldo', acct: 'usd', date: 20260501, amount: -20000 }]);
  const account = fetchCreditShortTermMonth('2026-05', { now: NOW, db }).chequeEspecial.contas[0];
  assert.equal(account.encargos.valor, null);
  assert.match(account.encargos.motivo, /USD|moeda/);
  assert.equal(account.juros.valor, null);
  db.close();
});

// 4. Saldo no fechamento independe do total da fatura

test('fatura sem total mantém o uso no fechamento; só fatura e razão ficam indisponíveis', () => {
  const result = computeCreditShortTermMonth(baseInput({
    cartoes: [{ contaId: 'c', nome: 'Cartão', moeda: 'BRL', limite: 100000,
      fechamentos: [{ data: '2026-05-10', usado: 80000, fatura: null }] }],
  }));
  const card = result.cartao.cartoes[0];
  assert.equal(card.usoNoFechamento.valor, 0.8);
  assert.equal(card.faixaUso, 'critico');
  assert.equal(card.faturaFechada.valor, null);
  assert.ok(card.faturaFechada.motivo);
  assert.equal(card.faturaSobreReceita.valor, null);
  assert.equal(result.cartao.total.faixaUso, 'critico');
  assert.equal(result.cartao.total.faturaFechada.valor, null);
});

test('leitura do razão: fatura armazenada sem totalAmount mantém o fechamento', () => {
  writeParameters({ contas: [{ id: 'card1', rotulo: 'Cartão', papel: 'cartao', limiteCartao: 100000 }] });
  const db = budgetDb([{ id: 'card1', name: 'Cartão' }],
    [{ id: 'compra', acct: 'card1', date: 20260505, amount: -80000 }]);
  const { getDb } = require('../lib/db.js');
  const doc = { schemaVersion: 1, accounts: { card1: { bills: [
    { id: 'b1', dueDate: null, closingDate: '2026-05-10', totalAmount: null,
      minimumPaymentAmount: null, totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 0 },
  ], lastAttemptAt: null, lastAttemptState: 'success' } } };
  const globalDb = getDb();
  globalDb.prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em) VALUES (?, ?, ?, ?)
    ON CONFLICT(nome) DO UPDATE SET versao = excluded.versao, conteudo = excluded.conteudo,
    atualizado_em = excluded.atualizado_em`).run('bills', 1, JSON.stringify(doc), new Date().toISOString());
  try {
    const result = fetchCreditShortTermMonth('2026-05', { now: new Date(2026, 4, 20, 12), db, income: { valor: 200000 } });
    const card = result.cartao.cartoes[0];
    assert.equal(card.usoNoFechamento.valor, 0.8);
    assert.equal(card.faixaUso, 'critico');
    assert.equal(card.faturaFechada.valor, null);
  } finally {
    globalDb.prepare("DELETE FROM documentos WHERE nome = 'bills'").run();
    db.close();
  }
});

// Mesma base para percentual e faixa do uso agregado

const fechamento = usado => [{ data: '2026-05-10', usado, fatura: usado }];
const cartaoBRL = (id, limite, usado, extra = {}) => ({
  contaId: id, nome: id, moeda: 'BRL', limite,
  fechamentos: usado === null ? [] : fechamento(usado), ...extra,
});

test('agregado: cartão com limite e sem fechamento fica fora do percentual e da faixa, declarado', () => {
  const result = computeCreditShortTermMonth(baseInput({
    cartoes: [cartaoBRL('a', 100000, 80000), cartaoBRL('b', 900000, null)],
  }));
  const total = result.cartao.total;
  assert.equal(total.usoNoFechamento.valor, 0.8);
  assert.equal(total.usoNoFechamento.denominador, 1000);
  assert.equal(total.faixaUso, 'critico');
  assert.deepEqual(total.foraDoUso, { semFechamento: 1, flexiveis: 0 });
});

test('agregado: faixa é a faixa do percentual publicado', () => {
  const casos = [[100000, 40000], [100000, 60000], [100000, 85000], [100000, 100000]];
  for (const [limite, usado] of casos) {
    const total = computeCreditShortTermMonth(baseInput({
      cartoes: [cartaoBRL('a', limite, usado), cartaoBRL('b', 900000, null),
        cartaoBRL('f', 500000, 450000, { flexible: true })],
    })).cartao.total;
    assert.equal(total.faixaUso, cardTier({ used: total.usoNoFechamento.valor * 1000000, total: 1000000 }).tier);
  }
});

test('agregado: cartão flexível fica fora do percentual e é contado', () => {
  const result = computeCreditShortTermMonth(baseInput({
    cartoes: [cartaoBRL('c', 100000, 10000), cartaoBRL('f', 100000, 80000, { flexible: true })],
  }));
  const total = result.cartao.total;
  assert.equal(total.usoNoFechamento.valor, 0.1);
  assert.equal(total.usoNoFechamento.denominador, 1000);
  assert.deepEqual(total.foraDoUso, { semFechamento: 0, flexiveis: 1 });
});

test('combinado: cartão flexível fica fora do uso combinado e é declarado', () => {
  const dias = saldo => [{ data: '2026-05-10', saldo }];
  const result = computeCreditShortTermMonth(baseInput({
    chequeEspecial: [{ contaId: 'x', nome: 'X', moeda: 'BRL', limiteContratado: 100000, dias: dias(-10000) }],
    cartoes: [cartaoBRL('f', 100000, 80000, { flexible: true, dias: dias(-80000) })],
  }));
  assert.equal(result.usoCombinado.pico.numerador, 100);
  assert.equal(result.usoCombinado.pico.denominador, 1000);
  assert.equal(result.usoCombinado.pico.valor, 0.1);
  assert.deepEqual(result.usoCombinado.foraDoUso, { flexiveis: 1 });
});
