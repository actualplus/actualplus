'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { importedPayload } = require('./_pluggy-import.js');
const { computeCreditShortTermMonth, fetchCreditShortTermMonth } = require('../actual/credito-curto-prazo.js');
const { writeParameters } = require('./_setup');
const { installmentsStore } = require('../actual/installments-store.js');

function monthDays(balance, dataInicial = '2026-05-01') {
  return Array.from({ length: 10 }, (_, i) => ({
    data: `2026-05-${String(Number(dataInicial.slice(-2)) + i).padStart(2, '0')}`,
    saldo: balance,
  }));
}

function baseInput(over = {}) {
  return {
    mes: '2026-05', parcial: false,
    receitaBase: { valor: 200000, natureza: 'measured', motivo: null },
    chequeEspecial: [],
    cartoes: [],
    ...over,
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
      parent_id TEXT, sort_order REAL, transferred_id TEXT, description TEXT, notes TEXT, imported_description TEXT, raw_synced_data TEXT
    );
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0);
  `);
  const insertAccount = db.prepare('INSERT INTO accounts (id, name) VALUES (?, ?)');
  for (const account of accounts) insertAccount.run(account.id, account.name);
  const insertTxn = db.prepare(`INSERT INTO transactions
    (id, acct, date, amount, tombstone, isParent, isChild, parent_id, notes, raw_synced_data, sort_order, transferred_id)
    VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`);
  for (const txn of transactions) {
    insertTxn.run(txn.id, txn.acct, txn.date, txn.amount, txn.isParent ?? 0, txn.parentId ? 1 : 0, txn.parentId ?? null, txn.notes ?? null, txn.raw ?? null, txn.sortOrder ?? null, txn.transferId ?? null);
  }
  return db;
}

test('cheque especial: total agrega saldo devedor de contas sem limite conhecido', () => {
  const result = computeCreditShortTermMonth(baseInput({
    chequeEspecial: [
      { contaId: 'com-limite', nome: 'Com limite', moeda: 'BRL', limiteContratado: 100000,
        dias: monthDays(10000), encargos: { juros: 0, iof: 0 } },
      { contaId: 'sem-limite', nome: 'Sem limite', moeda: 'BRL', limiteContratado: null,
        dias: monthDays(-50000), encargos: { juros: 1000, iof: 0 } },
    ],
  }));
  const total = result.chequeEspecial.total;
  assert.equal(total.diasNegativo.valor, 10);
  assert.equal(total.saldoDevedorMedio.valor, 500);
  assert.equal(total.usoMedio.numerador, 500);
  assert.equal(total.usoMedio.denominador, 1000, 'só o limite conhecido entra no denominador');
  assert.equal(total.usoMedio.valor, 0.5);
  assert.equal(total.picoUso.valor, 0.5);
  assert.equal(total.encargos.valor, 10);

  const semDenominador = computeCreditShortTermMonth(baseInput({
    chequeEspecial: [
      { contaId: 'sem-limite', nome: 'Sem limite', moeda: 'BRL', limiteContratado: 0,
        dias: monthDays(-50000), encargos: { juros: 1000, iof: 0 } },
    ],
  }));
  const totalSemLimite = semDenominador.chequeEspecial.total;
  assert.equal(totalSemLimite.diasNegativo.valor, 10);
  assert.equal(totalSemLimite.saldoDevedorMedio.valor, 500);
  assert.equal(totalSemLimite.usoMedio.valor, null);
  assert.equal(totalSemLimite.usoMedio.numerador, 500);
  assert.equal(totalSemLimite.usoMedio.denominador, null);
  assert.match(totalSemLimite.usoMedio.motivo, /limite não informado/);
  assert.match(totalSemLimite.picoUso.motivo, /limite não informado/);
});

test('cartão no mês em andamento corta histórico e fechamentos em hoje', () => {
  writeParameters({ contas: [{ id: 'card1', rotulo: 'Cartão', papel: 'cartao', limiteCartao: 100000 }] });
  const db = budgetDb(
    [{ id: 'card1', name: 'Cartão' }],
    [
      { id: 'compra-passada', acct: 'card1', date: 20260505, amount: -60000 },
      { id: 'compra-futura', acct: 'card1', date: 20260520, amount: -40000 },
    ],
  );
  const { getDb } = require('../lib/db.js');
  const doc = {
    schemaVersion: 1,
    accounts: {
      card1: {
        bills: [
          { id: 'b1', dueDate: null, closingDate: '2026-05-10', totalAmount: 30000,
            minimumPaymentAmount: null, totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 0 },
          { id: 'b2', dueDate: null, closingDate: '2026-05-25', totalAmount: 50000,
            minimumPaymentAmount: null, totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 0 },
        ],
        lastAttemptAt: null, lastAttemptState: 'success',
      },
    },
  };
  const globalDb = getDb();
  const upsert = globalDb.prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em)
    VALUES (?, ?, ?, ?) ON CONFLICT(nome) DO UPDATE SET versao = excluded.versao,
    conteudo = excluded.conteudo, atualizado_em = excluded.atualizado_em`);
  upsert.run('bills', 1, JSON.stringify(doc), new Date().toISOString());
  try {
    const result = fetchCreditShortTermMonth('2026-05', {
      now: new Date(2026, 4, 15, 12), db, income: { valor: 200000 },
    });
    const card = result.cartao.cartoes[0];
    assert.equal(card.usoNoFechamento.valor, 0.6, 'fechamento futuro fora da medição');
    assert.equal(card.faturaFechada.valor, 300, 'fatura futura fora da medição');
    assert.equal(result.usoCombinado.pico.valor, 0.6, 'lançamento futuro fora do pico diário');
    assert.equal(result.usoCombinado.faixa, 'atencao');
  } finally {
    globalDb.prepare("DELETE FROM documentos WHERE nome = 'bills'").run();
    db.close();
  }
});

test('cartão sem limite mantém o maior saldo no fechamento como numerador', () => {
  for (const limite of [null, 0]) {
    const result = computeCreditShortTermMonth(baseInput({
      cartoes: [{
        contaId: 'card', nome: 'Cartão', moeda: 'BRL', limite,
        fechamentos: [{ data: '2026-05-10', usado: 75000, fatura: 50000 }],
        dias: monthDays(-75000),
      }],
    }));
    const card = result.cartao.cartoes[0];
    assert.equal(card.usoNoFechamento.valor, null, `limite ${limite}: percentual indisponível`);
    assert.equal(card.usoNoFechamento.numerador, 750, `limite ${limite}: numerador preservado`);
    assert.equal(card.usoNoFechamento.denominador, null);
    assert.match(card.usoNoFechamento.motivo, /limite não informado/);
    assert.equal(card.faixaUso, 'unknown');
  }
});

test('parcelas futuras: ignora a parcela da fatura aberta mesmo com vencimento no mês seguinte', () => {
  writeParameters({ contas: [{ id: 'card1', rotulo: 'Cartão', papel: 'cartao', limiteCartao: 100000 }] });
  const rawInstallment = (id, number, billForecastDate) => JSON.stringify(importedPayload({
    id, date: '2026-05-10T03:00:00.000Z', description: `LOJA ${number}/3`, amount: 200, type: 'DEBIT',
    creditCardMetadata: {
      installmentNumber: number, totalInstallments: 3,
      purchaseDate: '2026-05-10T03:00:00.000Z', cardNumber: '1234', billForecastDate,
    },
  }));
  const db = budgetDb([{ id: 'card1', name: 'Cartão' }], [
    { id: 'aberta', acct: 'card1', date: 20260510, amount: -20000,
      raw: rawInstallment('pluggy-open', 1, '2026-06') },
    { id: 'futura', acct: 'card1', date: 20260610, amount: -30000,
      raw: rawInstallment('pluggy-future', 2, '2026-07') },
  ]);
  const { getDb } = require('../lib/db.js');
  const doc = {
    schemaVersion: 1,
    accounts: {
      card1: {
        bills: [{
          id: 'b-1', dueDate: '2026-05-10', closingDate: '2026-04-20', totalAmount: 0,
          minimumPaymentAmount: null, totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 0,
        }],
        lastAttemptAt: null, lastAttemptState: 'success',
      },
    },
  };
  const globalDb = getDb();
  const upsert = globalDb.prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em)
    VALUES (?, ?, ?, ?) ON CONFLICT(nome) DO UPDATE SET versao = excluded.versao,
    conteudo = excluded.conteudo, atualizado_em = excluded.atualizado_em`);
  upsert.run('bills', 1, JSON.stringify(doc), new Date().toISOString());
  const read = (income = { valor: 200000 }) => fetchCreditShortTermMonth('2026-05', {
    now: new Date(2026, 4, 15, 12), db, income,
  });
  try {
    const result = read();
    assert.equal(result.parcelasFuturas.valorParcelas.valor, 300,
      'a parcela de maio na fatura aberta de junho fica fora');
    assert.equal(result.parcelasFuturas.valorParcelas.motivo, null);
    const ratio = result.parcelasFuturas.razao;
    assert.deepEqual([ratio.valor, ratio.numerador, ratio.denominador, ratio.natureza, ratio.motivo],
      [0.15, 300, 2000, 'measured', null]);
    assert.deepEqual(result.cartao.cartoes[0].parcelasFuturas, result.parcelasFuturas);

    const semReceita = read(null).parcelasFuturas;
    assert.equal(semReceita.valorParcelas.valor, 300);
    assert.equal(semReceita.razao.valor, null);
    assert.equal(semReceita.razao.numerador, 300);
    assert.match(semReceita.razao.motivo, /receita-base/);

    // O banco publicou o fechamento antecipado da fatura aberta.
    doc.accounts.card1.bills.push({
      ...doc.accounts.card1.bills[0], id: 'b-aberta', closingDate: '2026-05-18', dueDate: '2026-06-10',
    });
    upsert.run('bills', 1, JSON.stringify(doc), new Date().toISOString());
    db.prepare("UPDATE transactions SET date = 20260519, raw_synced_data = ? WHERE id = 'futura'")
      .run(rawInstallment('pluggy-future', 2, null));
    assert.equal(read().parcelasFuturas.valorParcelas.valor, 300, 'usa o próximo fechamento publicado');
    doc.accounts.card1.bills.pop();

    // O fechamento define a janela mesmo quando o banco não entregou o vencimento.
    doc.accounts.card1.bills[0].dueDate = null;
    upsert.run('bills', 1, JSON.stringify(doc), new Date().toISOString());
    db.prepare("UPDATE transactions SET date = 20260520 WHERE id = 'aberta'").run();
    db.prepare("UPDATE transactions SET date = 20260521 WHERE id = 'futura'").run();
    assert.equal(read().parcelasFuturas.valorParcelas.valor, 300, 'o próximo ciclo começa no dia seguinte ao fechamento');

    db.prepare("DELETE FROM transactions WHERE id = 'futura'").run();
    assert.equal(read().parcelasFuturas.valorParcelas.valor, 0, 'só fatura aberta');
    db.prepare("DELETE FROM transactions WHERE id = 'aberta'").run();
    const zero = read().parcelasFuturas;
    assert.deepEqual([zero.valorParcelas.valor, zero.valorParcelas.natureza, zero.razao.valor],
      [0, 'measured', 0]);

    db.prepare('INSERT INTO transactions (id, acct, date, amount, raw_synced_data) VALUES (?, ?, ?, ?, ?)')
      .run('aberta', 'card1', 20260510, -20000, rawInstallment('pluggy-open', 1, '2026-06'));
    globalDb.prepare("DELETE FROM documentos WHERE nome = 'bills'").run();
    const assertCicloDesconhecido = () => {
      const semCiclo = read().parcelasFuturas;
      for (const cell of [semCiclo.valorParcelas, semCiclo.razao]) {
        assert.equal(cell.valor, null);
        assert.equal(cell.motivo, 'ciclo do cartão desconhecido');
      }
    };
    assertCicloDesconhecido();
    doc.accounts.card1.bills[0].closingDate = null;
    doc.accounts.card1.bills[0].dueDate = '2026-05-10';
    upsert.run('bills', 1, JSON.stringify(doc), new Date().toISOString());
    assertCicloDesconhecido();
  } finally {
    globalDb.prepare("DELETE FROM documentos WHERE nome = 'bills'").run();
    db.close();
  }
});

test('parcelas futuras: mês fechado não conta compra feita depois do corte', () => {
  writeParameters({ contas: [{ id: 'card1', rotulo: 'Cartão', papel: 'cartao', limiteCartao: 100000 }] });
  const raw = (id, purchaseDate, billForecastDate) => JSON.stringify(importedPayload({
    id, date: `${purchaseDate}T03:00:00.000Z`, description: 'LOJA 2/3', amount: 200, type: 'DEBIT',
    creditCardMetadata: {
      installmentNumber: 2, totalInstallments: 3,
      purchaseDate: `${purchaseDate}T03:00:00.000Z`, cardNumber: '1234', billForecastDate,
    },
  }));
  const db = budgetDb([{ id: 'card1', name: 'Cartão' }], [
    { id: 'antes', acct: 'card1', date: 20260810, amount: -30000, raw: raw('p-antes', '2026-05-10', '2026-08') },
    { id: 'depois', acct: 'card1', date: 20260805, amount: -40000, raw: raw('p-depois', '2026-07-05', '2026-08') },
  ]);
  const { getDb } = require('../lib/db.js');
  const globalDb = getDb();
  globalDb.prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em) VALUES ('bills', 1, ?, ?)
    ON CONFLICT(nome) DO UPDATE SET conteudo = excluded.conteudo`).run(JSON.stringify({
    schemaVersion: 1,
    accounts: { card1: { lastAttemptAt: null, lastAttemptState: 'success', bills: [{
      id: 'b-1', dueDate: '2026-05-10', closingDate: '2026-04-20', totalAmount: 0, minimumPaymentAmount: null,
      totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 0,
    }] } },
  }), new Date().toISOString());
  cachePurchaseDates({ 'p-antes': '2026-05-10', 'p-depois': '2026-07-05' });
  try {
    const result = fetchCreditShortTermMonth('2026-05', {
      now: new Date(2026, 7, 15, 12), db, income: { valor: 200000 },
    });
    assert.equal(result.parcelasFuturas.valorParcelas.valor, 300);
  } finally {
    cachePurchaseDates({});
    globalDb.prepare("DELETE FROM documentos WHERE nome = 'bills'").run();
    db.close();
  }
});

/** Grava (substituindo) a leitura direta da Pluggy da conta `card1`. */
function cachePurchaseDates(dates) {
  const transactions = Object.fromEntries(Object.entries(dates)
    .map(([id, purchaseDate]) => [id, { purchaseDate, billId: null, billForecastDate: null }]));
  installmentsStore.recordBatch({
    attemptedAt: new Date().toISOString(), successes: new Map([['card1', transactions]]), failures: new Map(),
  });
}

const installmentTxn = ({ id, date, cents, forecast = null, billId = null, purchased = '2026-05-10', number = 2 }) => ({
  id, acct: 'card1', date: Number(date.replaceAll('-', '')), amount: -cents,
  raw: JSON.stringify(importedPayload({
    id: `pluggy-${id}`, date: `${purchased}T03:00:00.000Z`, description: `LOJA ${number}/3`,
    amount: cents / 100, type: 'DEBIT',
    creditCardMetadata: {
      installmentNumber: number, totalInstallments: 3, purchaseDate: `${purchased}T03:00:00.000Z`,
      cardNumber: '1234', billForecastDate: forecast, billId,
    },
  })),
});

const publishedBill = (id, closingDate, dueDate) => ({
  id, closingDate, dueDate, totalAmount: 0, minimumPaymentAmount: null,
  totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 0,
});

function readInstallmentsWithBills(bills, transactions, now = new Date(2026, 4, 15, 12)) {
  writeParameters({ contas: [{ id: 'card1', rotulo: 'Cartão', papel: 'cartao', limiteCartao: 100000 }] });
  const db = budgetDb([{ id: 'card1', name: 'Cartão' }], transactions.map(installmentTxn));
  const { getDb } = require('../lib/db.js');
  const globalDb = getDb();
  globalDb.prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em) VALUES ('bills', 1, ?, ?)
    ON CONFLICT(nome) DO UPDATE SET conteudo = excluded.conteudo`).run(JSON.stringify({
    schemaVersion: 1,
    accounts: { card1: { lastAttemptAt: null, lastAttemptState: 'success', bills } },
  }), new Date().toISOString());
  try {
    return fetchCreditShortTermMonth('2026-05', {
      now, db, income: { valor: 200000 },
    });
  } finally {
    globalDb.prepare("DELETE FROM documentos WHERE nome = 'bills'").run();
    db.close();
  }
}

const APRIL_BILL = publishedBill('anterior', '2026-04-20', '2026-05-10');
const MAY_BILL = publishedBill('aberta', '2026-05-20', '2026-06-10');
const JUNE_BILL = publishedBill('seguinte', '2026-06-20', '2026-07-10');
const OPEN_AND_NEXT = [APRIL_BILL, MAY_BILL, JUNE_BILL];
const END_OF_MAY = new Date(2026, 4, 31, 12);
const AFTER_MAY = new Date(2026, 9, 25, 12);
const UNKNOWN_CYCLE = 'ciclo do cartão desconhecido';
const UNCONFIRMED_DATE = 'data da compra sem confirmação';
const MONTHLY_INSTALLMENTS = [
  { id: 'junho', date: '2026-06-10', cents: 20000, forecast: '2026-06' },
  { id: 'julho', date: '2026-07-10', cents: 30000, forecast: '2026-07' },
];
const DERIVED_INSTALLMENT = {
  id: 'futura', date: '2026-06-10', cents: 30000, billId: 'seguinte', purchased: '2026-06-10',
};

/** @type {Array<{
 *   name: string,
 *   bills: Array<ReturnType<typeof publishedBill>>,
 *   transactions: Array<Parameters<typeof installmentTxn>[0]>,
 *   now?: Date,
 *   purchaseDates?: Record<string, string>,
 *   expected: Array<number|null>,
 *   reason?: string,
 * }>} */
const BILL_CYCLE_CASES = [
  {
    name: 'maio fechado com histórico começando em setembro',
    bills: [publishedBill('setembro', '2026-09-20', '2026-10-10')],
    transactions: MONTHLY_INSTALLMENTS, now: AFTER_MAY,
    expected: [null, null], reason: UNKNOWN_CYCLE,
  },
  {
    name: 'mês corrente com buraco de três meses entre fechamentos publicados',
    bills: [APRIL_BILL, publishedBill('julho', '2026-07-20', '2026-08-10')],
    transactions: MONTHLY_INSTALLMENTS, expected: [300, 300],
  },
  {
    name: 'só o fechamento futuro próximo publicado identifica a fatura aberta',
    bills: [MAY_BILL], transactions: MONTHLY_INSTALLMENTS, expected: [300, 300],
  },
  {
    name: 'fechamento um dia além da folga não identifica a fatura aberta',
    bills: [publishedBill('julho', '2026-07-04', '2026-07-10')],
    transactions: MONTHLY_INSTALLMENTS, now: END_OF_MAY,
    expected: [null, null], reason: UNKNOWN_CYCLE,
  },
  ...[[APRIL_BILL], [APRIL_BILL, MAY_BILL]].map(bills => ({
    name: `fatura ainda aberta no dia do corte com fechamento ${bills.length === 1 ? 'projetado' : 'coletado'}`,
    bills, transactions: MONTHLY_INSTALLMENTS, now: new Date(2026, 4, 20, 12), expected: [300, 300],
  })),
  {
    name: 'fechamento publicado em outro mês vale sobre a projeção',
    bills: [
      publishedBill('anterior', '2026-04-30', '2026-05-10'),
      publishedBill('aberta', '2026-06-01', '2026-07-10'),
    ],
    transactions: MONTHLY_INSTALLMENTS, expected: [0, 0],
  },
  {
    name: 'sem vencimento publicado, ele segue o fechamento publicado dentro da folga',
    bills: [
      publishedBill('anterior', '2026-04-30', '2026-05-10'),
      publishedBill('aberta', '2026-07-03', null),
    ],
    transactions: [
      { id: 'aberta', date: '2026-06-10', cents: 20000, forecast: '2026-07' },
      { id: 'futura', date: '2026-08-10', cents: 30000, forecast: '2026-08' },
    ],
    now: END_OF_MAY, expected: [300, 300],
  },
  {
    name: 'sem nenhum fechamento o valor é nulo com motivo',
    bills: [], transactions: MONTHLY_INSTALLMENTS, expected: [null, null], reason: UNKNOWN_CYCLE,
  },
  {
    // O importador descarta purchaseDate. Sem o cache, originalDate pode variar por parcela.
    name: 'data derivada posterior ao corte no mês corrente usa a fatura identificada',
    bills: OPEN_AND_NEXT, transactions: [
      { ...DERIVED_INSTALLMENT, id: 'aberta', date: '2026-05-10', billId: 'aberta', cents: 20000 },
      DERIVED_INSTALLMENT,
    ],
    expected: [300, 300],
  },
  {
    name: 'data confiável posterior ao corte no mês corrente exclui a compra mesmo com billId',
    bills: OPEN_AND_NEXT, transactions: [DERIVED_INSTALLMENT],
    purchaseDates: { 'pluggy-futura': '2026-06-10' }, expected: [0, 0],
  },
  {
    name: 'data confiável anterior ao corte no mês fechado inclui a compra',
    bills: [...OPEN_AND_NEXT, publishedBill('julho', '2026-07-20', '2026-08-10')],
    transactions: [{ ...DERIVED_INSTALLMENT, billId: 'julho' }],
    purchaseDates: { 'pluggy-futura': '2026-05-10' }, now: AFTER_MAY, expected: [300, 300],
  },
  ...['outubro', null].map(billId => ({
    name: `mês fechado exclui compra derivada posterior mesmo na primeira parcela com billId ${billId ?? 'ausente'}`,
    bills: [...OPEN_AND_NEXT, publishedBill('outubro', '2026-10-20', '2026-10-28')],
    transactions: [
      { id: 'outubro', date: '2026-10-10', cents: 30000, billId, purchased: '2026-10-10', number: 1 },
    ],
    now: AFTER_MAY, expected: [0, 0],
  })),
  {
    name: 'mês fechado sinaliza compra derivada ambígua em fatura posterior conhecida',
    bills: [...OPEN_AND_NEXT, publishedBill('julho', '2026-07-20', '2026-08-10')],
    transactions: [{ ...DERIVED_INSTALLMENT, billId: 'julho' }],
    now: AFTER_MAY, expected: [null, null], reason: UNCONFIRMED_DATE,
  },
];

for (const { name, bills, transactions, now, purchaseDates, expected, reason = null } of BILL_CYCLE_CASES) {
  test(`parcelas futuras: ${name}`, () => {
    cachePurchaseDates(purchaseDates ?? {});
    try {
      const result = readInstallmentsWithBills(bills, transactions, now);
      const card = result.cartao.cartoes[0].parcelasFuturas.valorParcelas;
      const total = result.parcelasFuturas.valorParcelas;
      assert.deepEqual([card.valor, total.valor], expected);
      assert.deepEqual([card.motivo, total.motivo], [reason, reason]);
    } finally {
      cachePurchaseDates({});
    }
  });
}

test('parcelas futuras: sem data confiável nem billId identificado o valor é nulo com motivo', () => {
  for (const billId of [null, 'fatura-não-coletada']) {
    const result = readInstallmentsWithBills(OPEN_AND_NEXT, [
      { id: 'futura', date: '2026-06-10', cents: 30000, forecast: '2026-07', billId, purchased: '2026-06-10' },
    ]);
    for (const cell of [result.cartao.cartoes[0].parcelasFuturas.valorParcelas,
      result.parcelasFuturas.valorParcelas]) {
      assert.deepEqual([cell.valor, cell.motivo], [null, 'data da compra sem confirmação']);
    }
  }
});

test('parcelas futuras: data derivada fora de fatura posterior não torna o valor indisponível', () => {
  const result = readInstallmentsWithBills(OPEN_AND_NEXT, [
    { id: 'aberta', date: '2026-05-18', cents: 20000, forecast: '2026-06', purchased: '2026-05-18' },
  ]);
  assert.equal(result.parcelasFuturas.valorParcelas.valor, 0);
});

const BILL_DEBIT = { id: 'pagamento', amount: -50000, sortOrder: 10, raw: JSON.stringify(importedPayload({
  id: 'pluggy-pagamento', date: '2026-05-10T03:00:00.000Z', description: 'Pagamento de fatura',
  amount: 500, type: 'DEBIT', operationType: 'OPERACAO_CREDITO',
})) };

function readPaymentSignal(opening, entries, configuredCard = true) {
  writeParameters({ contas: [
    { id: 'bank', rotulo: 'Conta', papel: 'corrente', chequeEspecial: 100000 },
    ...(configuredCard ? [{ id: 'card', rotulo: 'Cartão', papel: 'cartao' }] : []),
  ] });
  const db = budgetDb([{ id: 'bank', name: 'Conta' }, { id: 'card', name: 'Cartão' }], [
    { id: 'abertura', acct: 'bank', date: 20260430, amount: opening },
    ...entries.map(entry => ({ acct: 'bank', date: 20260510, ...entry })),
  ]);
  try {
    return fetchCreditShortTermMonth('2026-05', { now: END_OF_MAY, db }).pagamentoFaturaChequeEspecial;
  } finally { db.close(); }
}

test('boleto de aluguel que deixa a conta negativa fica fora do sinal', () => {
  const signal = readPaymentSignal(10000, [
    { id: 'aluguel', amount: -50000, notes: 'Pagamento de boleto do aluguel' },
  ]);
  assert.equal(signal.ocorreu, false);
  assert.deepEqual(signal.ocorrencias, []);
});

test('pagamento Pluggy mede o saldo no lançamento, antes do crédito posterior', () => {
  const credit = { id: 'credito', date: 20260511, amount: 60000 };
  const signal = readPaymentSignal(10000, [credit, BILL_DEBIT]);
  assert.equal(signal.ocorreu, true);
  assert.deepEqual(signal.ocorrencias.map(p => [p.id, p.contaId, p.data, p.saldoAntes, p.saldoDepois]),
    [['pagamento', 'bank', '2026-05-10', 100, -400]]);
  assert.equal(readPaymentSignal(10000, [BILL_DEBIT, { ...credit, date: 20260509 }]).ocorreu, false);
  assert.equal(readPaymentSignal(100000, [BILL_DEBIT, { id: 'aluguel', date: 20260511, amount: -80000 }]).ocorreu, false);
});

test('pagamento Pluggy também ocorre com a conta já negativa', () => {
  const signal = readPaymentSignal(-10000, [BILL_DEBIT]);
  assert.equal(signal.ocorreu, true);
  assert.equal(signal.ocorrencias[0].saldoAntes, -100);
  assert.equal(signal.ocorrencias[0].saldoDepois, -600);
});

test('saldo ou ordem indisponível mantém o pagamento indeterminado', () => {
  const semSaldo = readPaymentSignal(null, [BILL_DEBIT]);
  assert.equal(semSaldo.ocorreu, null);
  assert.match(semSaldo.motivo, /saldo/);
  for (const sortOrder of [null, 10]) {
    const signal = readPaymentSignal(10000, [BILL_DEBIT, { id: 'credito', amount: 60000, sortOrder }]);
    assert.equal(signal.ocorreu, null);
    assert.match(signal.motivo, /ordem/);
  }
});

test('transferência só identifica pagamento se a contraparte for um cartão configurado', () => {
  const entries = [
    { id: 'saida', amount: -50000, transferId: 'entrada' },
    { id: 'entrada', acct: 'card', amount: 50000, transferId: 'saida' },
  ];
  const signal = readPaymentSignal(10000, entries);
  assert.equal(signal.ocorreu, true);
  assert.equal(signal.ocorrencias[0].cartaoId, 'card');
  assert.equal(readPaymentSignal(10000, entries, false).ocorreu, false);
});

test('ordem de importação não resolve pagamentos disputados por movimentos do mesmo dia', () => {
  for (const sortOrder of [5, 20]) {
    const signal = readPaymentSignal(10000, [BILL_DEBIT, { id: 'salario', amount: 60000, sortOrder }]);
    assert.equal(signal.ocorreu, null);
    assert.match(signal.motivo, /ordem/);
  }
  const expense = { id: 'aluguel', amount: -80000, sortOrder: 20 };
  assert.equal(readPaymentSignal(100000, [BILL_DEBIT, expense]).ocorreu, null);
  assert.equal(readPaymentSignal(130000, [BILL_DEBIT, expense]).ocorreu, false);
  const confirmed = readPaymentSignal(10000, [BILL_DEBIT, expense]);
  assert.equal(confirmed.ocorreu, true);
  assert.deepEqual(confirmed.ocorrencias.map(p => [p.saldoAntes, p.saldoDepois]), [[null, null]]);
});

test('payload Pluggy no pai de um split gera um único pagamento pelo total', () => {
  const signal = readPaymentSignal(10000, [
    { ...BILL_DEBIT, isParent: 1 },
    { id: 'parte-1', parentId: BILL_DEBIT.id, amount: -15000 },
    { id: 'parte-2', parentId: BILL_DEBIT.id, amount: -35000 },
  ]);
  assert.equal(signal.ocorreu, true);
  assert.deepEqual(signal.ocorrencias.map(p => [p.id, p.valor, p.saldoDepois]), [['pagamento', 500, -400]]);
});

test('transferência manual para cartão detectado pelo nome identifica o pagamento', t => {
  const accountTypes = require('../actual/account-type.js');
  const { accountType } = accountTypes;
  t.mock.method(accountTypes, 'accountType', (name, id) => accountType(name, id, { creditCardAccounts: ['Cartão'] }));
  const signal = readPaymentSignal(10000, [
    { id: 'saida', amount: -50000, transferId: 'entrada' },
    { id: 'entrada', acct: 'card', amount: 50000, transferId: 'saida' },
  ], false);
  assert.equal(signal.ocorreu, true);
  assert.equal(signal.ocorrencias[0].cartaoId, 'card');
});
