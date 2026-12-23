'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const dates = require('../lib/dates.js');

function setupDb(file = ':memory:') {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT,
      acct TEXT, description TEXT, imported_description TEXT, notes TEXT,
      sort_order INTEGER DEFAULT 0, raw_synced_data TEXT, isChild INTEGER
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone,
             isParent AS is_parent, transferred_id AS transfer_id,
             acct AS account, sort_order, notes,
             description AS payee, imported_description AS imported_payee
      FROM transactions;
  `);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)')
    .run('acc-config', 'Conta configurada', 0, 0, 0, 0);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)')
    .run('acc-outside', 'Fora da configuração', 0, 0, 0, 1);
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)')
    .run('cat-new', 'Categoria Nova', 'group-1', 0, 0, 0);
  db.prepare('INSERT INTO category_mapping VALUES (?,?)')
    .run('cat-old', 'cat-new');
  db.prepare('INSERT INTO category_groups VALUES (?,?,?,?)').run('group-1', 'Gastos', 0, 0);
  db.prepare('INSERT INTO payees (id, name) VALUES (?,?)')
    .run('payee-1', 'Beneficiário Manual');
  return db;
}

function insertTxn(db, {
  id, amount = -100, date, account = 'acc-config', category = null,
  payee = null, imported = null, notes = null, sortOrder = 0, transferred = null,
}) {
  db.prepare(`
    INSERT INTO transactions
      (id,amount,date,category,tombstone,isParent,transferred_id,acct,
       description,imported_description,notes,sort_order)
    VALUES (?,?,?,?,0,0,?,?,?,?,?,?)
  `).run(id, amount, date, category, transferred, account, payee, imported, notes, sortOrder);
}

test('fetchAccountsReport traz o mês inteiro da conta (sem janela) e saldo ao encerramento', () => {
  const db = setupDb();
  const previousAccounts = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  try {
    insertTxn(db, { id: 'opening', amount: 5000, date: 20260430 });
    for (let day = 1; day <= 21; day++) {
      insertTxn(db, { id: `may-${day}`, date: 20260500 + day });
    }
    insertTxn(db, {
      id: 'may-payee',
      date: 20260531,
      category: 'cat-old',
      payee: 'payee-1',
    });
    insertTxn(db, { id: 'june', amount: -900, date: 20260603 });
    insertTxn(db, { id: 'outside', amount: -400, date: 20260520, account: 'acc-outside' });

    const { fetchAccountsReport } = require('../actual');
    const report = fetchAccountsReport('2026-05', db);
    const account = report.accounts.onBudget[0];

    assert.equal(report.month, '2026-05');
    assert.equal(account.balance, 2800);
    assert.equal(account.transactionCount, 22);
    // O mês inteiro NÃO viaja: o payload traz só a primeira página; o resto vem sob demanda.
    assert.equal(account.transactions.length, 20);
    // Ordem do extrato: data desc, sort_order desc, id desc; mais de uma página: cursor e revisão.
    assert.deepEqual(account.transactions.map(txn => txn.date),
      account.transactions.map(txn => txn.date).sort().reverse());
    assert.equal(account.transactions.at(-1).id, 'may-3');
    assert.equal(typeof account.nextCursor, 'string');
    assert.match(account.revision, /^[0-9a-f]{16,}$/);
    assert.ok(account.transactions.every(txn => txn.date.startsWith('2026-05')));
    assert.equal(account.transactions[0].description, 'Beneficiário Manual');
    assert.equal(account.transactions[0].categoryName, 'Categoria Nova');
  } finally {
    config.actualBudget.accounts = previousAccounts;
    db.close();
  }
});

test('fetchAccountsReport inclui todas as contas on-budget abertas', () => {
  const db = setupDb();
  const previousAccounts = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  try {
    const { fetchAccountsReport } = require('../actual');
    const report = fetchAccountsReport('2026-05', db);

    assert.deepEqual(report.accounts.onBudget.map(account => account.id), ['acc-config', 'acc-outside']);
    assert.deepEqual(report.scope, {
      source: 'on-budget-ledger+AB_ACCOUNTS',
      omittedOpenAccounts: [],
    });
  } finally {
    config.actualBudget.accounts = previousAccounts;
    db.close();
  }
});

// Saldo contábil por data, separado da dívida total contratada.
test('fetchAccountsReport: cartão e corrente usam o mesmo corte realizado no mês corrente', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 7, 15, 12) });
  const db = setupDb();
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)')
    .run('acc-card', 'Cartão X', 0, 0, 0, 2);
  const previousAccounts = config.actualBudget.accounts;
  const previousContas = config.actualBudget.contas;
  const now = new Date();
  const thisMonth = dates.monthKey(now);
  const thisDay = dates.abDateInt(new Date(now.getFullYear(), now.getMonth(), 10));
  const nextDay = dates.abDateInt(new Date(now.getFullYear(), now.getMonth() + 1, 10));
  config.actualBudget.accounts = [
    { id: 'acc-config', name: 'Conta configurada' },
    { id: 'acc-card', name: 'Cartão X' },
  ];
  config.actualBudget.contas = [
    { id: 'acc-config', rotulo: 'Conta configurada', papel: 'corrente' },
    { id: 'acc-card', rotulo: 'Cartão X', papel: 'cartao' },
  ];
  try {
    insertTxn(db, { id: 'corrente-mes', amount: -100, date: thisDay, account: 'acc-config' });
    insertTxn(db, { id: 'corrente-prox', amount: -900, date: nextDay, account: 'acc-config' });
    insertTxn(db, { id: 'cartao-mes', amount: -1000, date: thisDay, account: 'acc-card' });
    insertTxn(db, { id: 'cartao-prox', amount: -2000, date: nextDay, account: 'acc-card' });

    const { fetchAccountsReport } = require('../actual');
    const report = fetchAccountsReport(thisMonth, db);
    const byId = id => report.accounts.onBudget.find(a => a.id === id);

    assert.equal(byId('acc-config').balance, -100, 'conta corrente corta até hoje');
    assert.equal(byId('acc-card').balance, -1000, 'cartão usa o mesmo corte contábil');
    // O e-mail Orçado vs Realizado separa "Contas" de "Cartões" com esta marca:
    // sem ela, a linha "Contas" somava a fatura (−R$ 2.000,00 contra
    // −R$ 1.000,00 dos outros e-mails, fixture sintético 15/09/2026).
    assert.equal(byId('acc-card').isCreditCard, true, 'cartão marcado por ID');
    assert.equal(byId('acc-config').isCreditCard, false, 'conta corrente não é cartão');
  } finally {
    config.actualBudget.accounts = previousAccounts;
    config.actualBudget.contas = previousContas;
    db.close();
  }
});

test('fetchAccountsReport: mês fechado sem retrato corta o razão no fim do mês', () => {
  const db = setupDb();
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)')
    .run('acc-card', 'Cartão X', 0, 0, 0, 2);
  const previousAccounts = config.actualBudget.accounts;
  const previousContas = config.actualBudget.contas;
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonth = dates.monthKey(prev);
  const prevDay = dates.abDateInt(new Date(prev.getFullYear(), prev.getMonth(), 10));
  const spillDay = dates.abDateInt(new Date(prev.getFullYear(), prev.getMonth() + 1, 10));
  config.actualBudget.accounts = [
    { id: 'acc-config', name: 'Conta configurada' },
    { id: 'acc-card', name: 'Cartão X' },
  ];
  config.actualBudget.contas = [
    { id: 'acc-config', rotulo: 'Conta configurada', papel: 'corrente' },
    { id: 'acc-card', rotulo: 'Cartão X', papel: 'cartao' },
  ];
  try {
    insertTxn(db, { id: 'cartao-fechado', amount: -1000, date: prevDay, account: 'acc-card' });
    insertTxn(db, { id: 'cartao-derramou', amount: -2000, date: spillDay, account: 'acc-card' });

    const { fetchAccountsReport } = require('../actual');
    const report = fetchAccountsReport(prevMonth, db);
    const card = report.accounts.onBudget.find(a => a.id === 'acc-card');

    assert.equal(card.balance, -1000, 'mês fechado não pode carregar a dívida de hoje');
    assert.equal(card.isCreditCard, true, 'a marca de cartão não depende do mês');
  } finally {
    config.actualBudget.accounts = previousAccounts;
    config.actualBudget.contas = previousContas;
    db.close();
  }
});

test('fetchAccountsReport: saldo on-budget histórico usa o razão datado mesmo com retrato de dívida futura', () => {
  const { loadState, saveState } = require('../lib/state.js');
  const db = setupDb();
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)')
    .run('acc-card', 'Nome vivo do cartão', 0, 0, 0, 2);
  const previousAccounts = config.actualBudget.accounts;
  const previousContas = config.actualBudget.contas;
  const previousHistory = loadState().netWorthHistory;
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonth = dates.monthKey(prev);
  const prevDay = dates.abDateInt(new Date(prev.getFullYear(), prev.getMonth(), 10));
  const spillDay = dates.abDateInt(new Date(prev.getFullYear(), prev.getMonth() + 1, 10));
  // O rótulo configurado é a chave do retrato; o nome vivo no Actual mudou depois.
  config.actualBudget.accounts = [
    { id: 'acc-config', name: 'Conta configurada' },
    { id: 'acc-card', name: 'Cartão X' },
  ];
  config.actualBudget.contas = [
    { id: 'acc-config', rotulo: 'Conta configurada', papel: 'corrente' },
    { id: 'acc-card', rotulo: 'Cartão X', papel: 'cartao' },
  ];
  try {
    insertTxn(db, { id: 'cartao-fechado', amount: -1000, date: prevDay, account: 'acc-card' });
    insertTxn(db, { id: 'cartao-parcela', amount: -2000, date: spillDay, account: 'acc-card' });
    insertTxn(db, { id: 'corrente-tardia', amount: -50, date: prevDay, account: 'acc-config' });
    // Retrato do último tick do mês: o cartão com a parcela futura (−3.000) e a
    // conta corrente sem o lançamento importado depois do fechamento (0).
    saveState({ netWorthHistory: { [prevMonth]: { balances: { 'Cartão X': -3000, 'Conta configurada': 0 } } } });

    const { fetchAccountsReport } = require('../actual');
    const report = fetchAccountsReport(prevMonth, db);
    const byId = id => report.accounts.onBudget.find(a => a.id === id);
    assert.equal(byId('acc-card').balance, -1000, 'parcelas posteriores ficam fora do saldo histórico');
    assert.equal(byId('acc-card').balanceSource, 'razao');
    assert.equal(byId('acc-config').balance, -50, 'o razão atualizado concilia com a timeline histórica');

    // Sem a conta no retrato, aquela conta cai no corte do razão.
    saveState({ netWorthHistory: { [prevMonth]: { balances: { 'Cartão X': -3000 } } } });
    const parcial = fetchAccountsReport(prevMonth, db);
    const conta = parcial.accounts.onBudget.find(a => a.id === 'acc-config');
    assert.equal(conta.balance, -50);
    assert.equal(conta.balanceSource, 'razao');

    // Retrato legado (só o total) não diz saldo por conta: corte do razão.
    saveState({ netWorthHistory: { [prevMonth]: 123456 } });
    assert.equal(fetchAccountsReport(prevMonth, db).accounts.onBudget
      .find(a => a.id === 'acc-card').balance, -1000);
  } finally {
    saveState({ netWorthHistory: previousHistory });
    config.actualBudget.accounts = previousAccounts;
    config.actualBudget.contas = previousContas;
    db.close();
  }
});

test('fetchCardCyclePurchases: compras do intervalo (from, to], separadas pelo que já aconteceu', () => {
  const db = setupDb();
  try {
    insertTxn(db, { id: 'no-fechamento', amount: -100, date: 20260829 });
    insertTxn(db, { id: 'dentro', amount: -200, date: 20260830, notes: 'Mercado' });
    insertTxn(db, { id: 'parcela', amount: -50, date: 20260925, imported: 'LOJA 2/3' });
    insertTxn(db, { id: 'no-proximo-fechamento', amount: -300, date: 20260929, notes: 'Parcela do sofá' });
    insertTxn(db, { id: 'depois', amount: -400, date: 20260930 });
    insertTxn(db, { id: 'credito', amount: 500, date: 20260910, category: 'cat-new' });
    insertTxn(db, { id: 'pai', amount: -999, date: 20260910 });
    db.prepare('UPDATE transactions SET isParent = 1 WHERE id = ?').run('pai');

    const { fetchCardCyclePurchases } = require('../actual');
    // Hoje no meio do ciclo: o que tem data adiante é lançamento futuro.
    assert.deepEqual(fetchCardCyclePurchases('acc-config', 20260829, 20260929, 20260910, db), {
      total: 50, posted: { count: 1, amount: 200 }, future: { count: 2, amount: 350 },
      credits: { count: 1, amount: 500 }, futureCredits: { count: 0, amount: 0 },
      largest: { name: 'Parcela do sofá', amount: 300 },
    });
    // O dia de hoje já aconteceu; sem descrição, vale o texto importado.
    const noDia = fetchCardCyclePurchases('acc-config', 20260829, 20260926, 20260925, db);
    assert.deepEqual([noDia.posted, noDia.future], [{ count: 2, amount: 250 }, { count: 0, amount: 0 }]);
    assert.equal(fetchCardCyclePurchases('acc-config', 20260924, 20260926, 20260925, db).largest.name, 'LOJA 2/3');
    assert.deepEqual(fetchCardCyclePurchases('acc-config', 20270101, 20270201, 20260925, db),
      { total: 0, posted: { count: 0, amount: 0 }, future: { count: 0, amount: 0 },
        credits: { count: 0, amount: 0 }, futureCredits: { count: 0, amount: 0 }, largest: null });
  } finally {
    db.close();
  }
});

// Estorno não é compra, mas também não é pagamento de fatura: crédito COM
// categoria e sem vínculo de transferência abate o ciclo; pagamento
// (transferência, ou positivo sem categoria) continua fora.
test('fetchCardCyclePurchases: estorno com categoria abate o ciclo e pagamento não vira crédito', () => {
  const db = setupDb();
  try {
    insertTxn(db, { id: 'compra', amount: -100000, date: 20260910, notes: 'Compra' });
    insertTxn(db, { id: 'estorno', amount: 10000, date: 20260912, notes: 'Estorno', category: 'cat-new' });
    insertTxn(db, { id: 'pagamento', amount: 40000, date: 20260915, transferred: 'bank-tx' });
    insertTxn(db, { id: 'pagamento-solto', amount: 30000, date: 20260916, imported: 'AUT. PGTO. BOLETO REGISTRADO' });
    insertTxn(db, { id: 'fora', amount: 5000, date: 20260930 });

    const { fetchCardCyclePurchases } = require('../actual');
    assert.deepEqual(fetchCardCyclePurchases('acc-config', 20260829, 20260929, 20260925, db), {
      total: 90000, posted: { count: 1, amount: 100000 }, future: { count: 0, amount: 0 },
      credits: { count: 1, amount: 10000 }, futureCredits: { count: 0, amount: 0 },
      largest: { name: 'Compra', amount: 100000 },
    });
  } finally {
    db.close();
  }
});

// Categoria não decide sozinha: usuário e regra de importação categorizam
// pagamento, e estorno pode chegar sem categoria. O positivo sem vínculo é
// pagamento quando a descrição parece pagamento de fatura ou quando a
// categoria é do grupo de transferência; senão é estorno/crédito.
test('estorno x pagamento sem vínculo: descrição e grupo de transferência decidem, não a categoria', () => {
  const db = setupDb();
  try {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?)').run('group-xfer', '🔄 Xfers', 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)')
      .run('cat-xfer', 'Transferência', 'group-xfer', 0, 0, 0);
    insertTxn(db, { id: 'compra', amount: -100000, date: 20260910, notes: 'Compra' });
    // Pagamento com categoria comum: a descrição manda.
    insertTxn(db, { id: 'pgto-descricao', amount: 10000, date: 20260912, category: 'cat-new',
      imported: 'AUT. PGTO. BOLETO REGISTRADO' });
    // Estorno sem categoria e com descrição de loja: crédito.
    insertTxn(db, { id: 'estorno-loja', amount: 5000, date: 20260913, imported: 'Farmácia X' });
    // Pagamento sem descrição de fatura, mas na categoria do grupo de transferência.
    insertTxn(db, { id: 'pgto-grupo', amount: 7000, date: 20260914, category: 'cat-xfer', notes: 'PIX recebido' });

    const { fetchCardCyclePurchases, fetchClosedBillTotals } = require('../actual');
    assert.deepEqual(fetchCardCyclePurchases('acc-config', 20260829, 20260929, 20260925, db), {
      total: 95000, posted: { count: 1, amount: 100000 }, future: { count: 0, amount: 0 },
      credits: { count: 1, amount: 5000 }, futureCredits: { count: 0, amount: 0 },
      largest: { name: 'Compra', amount: 100000 },
    }, 'só o estorno abate o ciclo; os dois pagamentos ficam fora');

    // Pagamentos depois do fechamento, um por descrição e outro pela categoria
    // do grupo de transferência, entram em payments da fatura fechada.
    insertTxn(db, { id: 'pgto-pos', amount: 20000, date: 20261001, category: 'cat-new',
      imported: 'PGTO FATURA' });
    insertTxn(db, { id: 'pgto-xfer-pos', amount: 30000, date: 20261002, category: 'cat-xfer',
      notes: 'Pagamento' });
    assert.deepEqual(fetchClosedBillTotals('acc-config', '2026-08-28', '2026-09-28', '2026-10-03', db),
      { purchases: 100000, purchaseCount: 1, payments: 50000, cyclePayments: 17000, credits: 5000, creditCount: 1 });
  } finally {
    db.close();
  }
});

// Pagamento de fatura importado sem vínculo não é estorno: a descrição de
// pagamento o leva a `payments` da fatura fechada estimada — e zera a fatura de 100.
test('fatura fechada estimada: pagamento sem vínculo e sem categoria abate como pagamento', () => {
  const db = setupDb();
  try {
    insertTxn(db, { id: 'compra', amount: -10000, date: 20260910, notes: 'Compra' });
    insertTxn(db, { id: 'boleto', amount: 10000, date: 20260930, imported: 'PGTO.BOLETO REGISTRADO' });

    const { fetchClosedBillTotals } = require('../actual');
    const { closedBillCards, normalizeBill } = require('../actual/bills');
    assert.deepEqual(fetchClosedBillTotals('acc-config', '2026-08-28', '2026-09-28', '2026-10-01', db),
      { purchases: 10000, purchaseCount: 1, payments: 10000, cyclePayments: 0, credits: 0, creditCount: 0 });

    const bill = normalizeBill({ id: 'f', closingDate: '2026-09-28', dueDate: '2026-10-04', totalAmount: 0 });
    const pending = closedBillCards(new Map([['acc-config', [bill]]]),
      [{ id: 'acc-config', rotulo: 'Cartão' }], fetchClosedBillTotals, new Date('2026-10-01T15:00:00'));
    assert.deepEqual(pending, [], 'fatura de 100 paga por boleto não vinculado some');
  } finally {
    db.close();
  }
});

// O mesmo pagamento caindo no ciclo aberto não abate o ciclo: ele paga a fatura
// anterior. O ciclo aberto segue só com o agendamento de 90.
test('fatura estimada: pagamento sem vínculo no ciclo aberto não abate o ciclo', () => {
  const db = setupDb();
  try {
    insertTxn(db, { id: 'boleto', amount: 10000, date: 20260930, imported: 'PGTO.BOLETO REGISTRADO' });
    const { fetchCardCyclePurchases, fetchClosedBillTotals } = require('../actual');
    const { upcomingCardBills, normalizeBill } = require('../actual/bills');
    const asInt = iso => Number(iso.replaceAll('-', ''));
    const bill = normalizeBill({ id: 'f', closingDate: '2026-09-28', dueDate: '2026-10-04', totalAmount: 0 });
    const { bills } = upcomingCardBills({
      billsByAccount: new Map([['acc-config', [bill]]]),
      cards: [{ id: 'acc-config', rotulo: 'Cartão' }],
      ledger: {
        closedTotals: fetchClosedBillTotals,
        cyclePurchases: (id, from, to, today) =>
          fetchCardCyclePurchases(id, asInt(from), asInt(to), asInt(today), db),
      },
      scheduled: [{ account: 'acc-config', date: '2026-10-10', amount: -9000, name: 'Agendado' }],
      end: '2026-11-30', now: new Date('2026-10-01T15:00:00'),
    });
    assert.deepEqual(bills.map(row => [row.cycle, row.amount]), [['open', 9000]]);
    assert.deepEqual(bills[0].detail.credits, { count: 0, amount: 0 });
  } finally {
    db.close();
  }
});

// O painel de Contas enriquece as linhas do mês com os metadados de parcela que
// vêm do payload importado (caminho de produção `fetchAccountsReport` →
// `withInstallments`). São duas leituras: a do mês e a do índice de parcelas. Se
// um sync do Actual/Pluggy comitar entre elas, a primeira traz linhas do
// snapshot antigo e a segunda, metadados do novo — o payload misturado pode
// entrar no cache de `/api/contas`. As duas têm de sair da MESMA transação de
// leitura.
test('fetchAccountsReport lê mês e parcelas na MESMA transação de leitura', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contas-snapshot-'));
  const file = path.join(dir, 'db.sqlite');
  const writer = setupDb(file);
  // WAL: outra conexão consegue comitar enquanto esta lê, que é o cenário do
  // sync. No journal clássico o leitor bloquearia o escritor.
  writer.pragma('journal_mode = WAL');
  // Conexão de leitura como a da produção (`withDb`), separada do escritor.
  const db = new Database(file, { readonly: true });
  const previousAccounts = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  try {
    insertTxn(writer, { id: 'purchase', amount: -10000, date: 20260510, imported: 'LOJA 1/3' });
    // Payload que um sync gravaria DEPOIS da leitura do mês: a parcela só existe
    // no snapshot novo. O enriquecimento do snapshot antigo não pode vê-la.
    const latePayload = JSON.stringify({
      id: 'pluggy-1',
      descriptionRaw: 'LOJA 1/3',
      originalDate: '2026-05-10',
      'creditCardMetadata.installmentNumber': 1,
      'creditCardMetadata.totalInstallments': 3,
      'creditCardMetadata.purchaseDate': '2026-05-10',
    });
    // Injeta a escrita comitada imediatamente antes da leitura das parcelas —
    // exatamente a janela entre as duas leituras.
    let injected = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = sql => {
      const stmt = prepare(sql);
      if (!sql.includes('t.raw_synced_data')) return stmt;
      const all = stmt.all.bind(stmt);
      stmt.all = (...args) => {
        writer.prepare('UPDATE transactions SET raw_synced_data = ? WHERE id = ?')
          .run(latePayload, 'purchase');
        injected++;
        return all(...args);
      };
      return stmt;
    };

    const { fetchAccountsReport } = require('../actual');
    const account = fetchAccountsReport('2026-05', db).accounts.onBudget[0];
    const purchase = account.transactions.find(txn => txn.id === 'purchase');

    assert.equal(injected, 1, 'o sync comitou na janela entre as duas leituras');
    assert.equal(purchase.amount, -10000);
    assert.equal('installment' in purchase, false,
      'linha do snapshot antigo não pode vir com parcela do snapshot novo');
  } finally {
    config.actualBudget.accounts = previousAccounts;
    db.close();
    writer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchAccountsReport reaproveita o índice de parcelas enquanto o banco não muda', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contas-indice-'));
  const file = path.join(dir, 'db.sqlite');
  const writer = setupDb(file);
  writer.pragma('journal_mode = WAL');
  const previousAccounts = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  const payload = parcela => JSON.stringify({
    id: 'pluggy-1', descriptionRaw: 'LOJA 1/3', originalDate: '2026-05-10',
    'creditCardMetadata.installmentNumber': parcela, 'creditCardMetadata.totalInstallments': 3,
    'creditCardMetadata.purchaseDate': '2026-05-10',
  });
  /** @returns {{report: any, reads: number}} */
  const run = () => {
    const db = new Database(file, { readonly: true });
    let reads = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = sql => {
      if (sql.includes('t.raw_synced_data')) reads++;
      return prepare(sql);
    };
    try { return { report: require('../actual').fetchAccountsReport('2026-05', db), reads }; }
    finally { db.close(); }
  };
  try {
    insertTxn(writer, { id: 'purchase', amount: -10000, date: 20260510, imported: 'LOJA 1/3' });
    writer.prepare('UPDATE transactions SET raw_synced_data = ? WHERE id = ?').run(payload(1), 'purchase');
    const first = run();
    assert.equal(first.reads, 1);
    assert.equal(first.report.accounts.onBudget[0].transactions[0].installment.number, 1);
    const second = run();
    assert.equal(second.reads, 0, 'banco igual: o índice não é reconstruído');
    assert.equal(second.report.accounts.onBudget[0].transactions[0].installment.number, 1);
    // Sync grava depois: nunca servir o índice velho.
    writer.prepare('UPDATE transactions SET raw_synced_data = ? WHERE id = ?').run(payload(2), 'purchase');
    const third = run();
    assert.equal(third.reads, 1, 'banco mudou: reconstrói');
    assert.equal(third.report.accounts.onBudget[0].transactions[0].installment.number, 2);
  } finally {
    config.actualBudget.accounts = previousAccounts;
    writer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Cache hit não é snapshot-consistente por si: um sync que comita depois da marca e
// antes da primeira consulta da transação deixa o mês no estado novo e a marca no
// velho. A marca é revalidada com o snapshot já estabelecido e o índice, reconstruído nele.
test('fetchAccountsReport reconstrói o índice em cache quando um sync comita entre a marca e o snapshot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contas-marca-'));
  const file = path.join(dir, 'db.sqlite');
  const writer = setupDb(file);
  writer.pragma('journal_mode = WAL');
  const previousAccounts = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  const payload = parcela => JSON.stringify({
    id: 'pluggy-1', descriptionRaw: 'LOJA 1/3', originalDate: '2026-05-10',
    'creditCardMetadata.installmentNumber': parcela, 'creditCardMetadata.totalInstallments': 3,
    'creditCardMetadata.purchaseDate': '2026-05-10',
  });
  const run = beforeSnapshot => {
    const db = new Database(file, { readonly: true });
    let reads = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = sql => {
      const stmt = prepare(sql);
      if (sql.includes('t.raw_synced_data')) reads++;
      if (beforeSnapshot && sql.includes('ORDER BY a.sort_order')) {
        const all = stmt.all.bind(stmt);
        stmt.all = (...args) => { beforeSnapshot(); return all(...args); };
      }
      return stmt;
    };
    try { return { report: require('../actual').fetchAccountsReport('2026-05', db), reads }; }
    finally { db.close(); }
  };
  try {
    insertTxn(writer, { id: 'purchase', amount: -10000, date: 20260510, imported: 'LOJA 1/3' });
    writer.prepare('UPDATE transactions SET raw_synced_data = ? WHERE id = ?').run(payload(1), 'purchase');
    run(); // enche o cache com a marca atual
    const raced = run(() => writer.prepare('UPDATE transactions SET raw_synced_data = ? WHERE id = ?')
      .run(payload(2), 'purchase'));
    assert.equal(raced.report.accounts.onBudget[0].transactions[0].installment.number, 2,
      'o mês já está no snapshot novo: a parcela não pode vir do cache velho');
    assert.equal(raced.reads, 1, 'marca mudou antes do snapshot: reconstrói dentro da transação');
    // O índice reconstruído sob marca inconsistente não pode ficar em cache com a marca velha.
    const after = run();
    assert.equal(after.report.accounts.onBudget[0].transactions[0].installment.number, 2);
  } finally {
    config.actualBudget.accounts = previousAccounts;
    writer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchAccountsReport: contas fgts/previdencia saem em accounts.illiquid, por conta, com a defasagem do saldo', () => {
  const db = setupDb();
  db.exec('ALTER TABLE transactions ADD COLUMN financial_id TEXT');
  for (const [id, name, sort] of [['acc-fg', 'FGTS Caixa', 2], ['acc-p1', 'Previdência minha', 3], ['acc-p2', 'Plano filhos', 4]]) {
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run(id, name, 1, 0, 0, sort);
  }
  const add = (id, account, amount, date, financialId) => {
    insertTxn(db, { id, account, amount, date });
    db.prepare('UPDATE transactions SET financial_id = ? WHERE id = ?').run(financialId, id);
  };
  add('fg-open', 'acc-fg', 1000000, 20260110, null);
  add('fg-dep', 'acc-fg', 64000, 20260930, 'holerite:2026-09:mensal:fgts');
  add('p1-open', 'acc-p1', 500000, 20260915, null);
  add('p2-dep', 'acc-p2', 30000, 20260930, 'holerite:2026-09:mensal:prev:2002');
  add('p2-dep-out', 'acc-p2', 99, 20261005, 'holerite:2026-10:mensal:prev:2002');
  const prevAccounts = config.actualBudget.accounts;
  const prevContas = config.actualBudget.contas;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }, { id: 'acc-fg' }, { id: 'acc-p1' }, { id: 'acc-p2' }];
  config.actualBudget.contas = [{ id: 'acc-fg', rotulo: 'FGTS', papel: 'fgts' }, { id: 'acc-p1', rotulo: 'P1', papel: 'previdencia' },
    { id: 'acc-p2', rotulo: 'P2', papel: 'previdencia' }];
  try {
    const { fetchAccountsReport } = require('../actual');
    const report = fetchAccountsReport('2026-09', db);
    const by = Object.fromEntries(report.accounts.illiquid.map(a => [a.id, a]));
    assert.deepEqual(Object.keys(by), ['acc-fg', 'acc-p1', 'acc-p2']);
    assert.deepEqual([by['acc-fg'].papel, by['acc-fg'].balance, by['acc-fg'].lastEntry, by['acc-fg'].lastStatement], ['fgts', 1064000, '2026-09-30', '2026-01-10']);
    assert.equal(by['acc-fg'].stale, true, 'último ajuste há mais de 90 dias, contado até o fim do mês visto');
    assert.equal(by['acc-p1'].stale, false);
    assert.deepEqual([by['acc-p2'].balance, by['acc-p2'].lastEntry, by['acc-p2'].lastStatement], [30000, '2026-09-30', null], 'lançamento de outubro fica fora do mês de setembro');
    assert.deepEqual(report.payrollReference, { fgtsAccumulated: null, insuredCapital: null });
  } finally {
    config.actualBudget.accounts = prevAccounts;
    config.actualBudget.contas = prevContas;
    db.close();
  }
});


test('saldo on-budget concilia com o dashboard até hoje, sem lançamentos futuros ou contas omitidas', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 7, 10, 12) });
  const db = setupDb();
  const previousAccounts = config.actualBudget.accounts;
  const previousContas = config.actualBudget.contas;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  config.actualBudget.contas = [{ id: 'acc-config', papel: 'cartao' }];
  try {
    insertTxn(db, { id: 'abertura', amount: 10000, date: 20260731 });
    insertTxn(db, { id: 'hoje', amount: -1000, date: 20260810 });
    insertTxn(db, { id: 'amanha', amount: -2000, date: 20260811 });
    insertTxn(db, { id: 'proximo-mes', amount: -3000, date: 20260910 });
    insertTxn(db, { id: 'sem-papel', amount: 500, date: 20260810, account: 'acc-outside' });
    const { fetchAccountsReport } = require('../actual');
    const { fetchCashOpeningBalance } = require('../actual/historico.js');
    const report = fetchAccountsReport('2026-08', db);
    const card = report.accounts.onBudget.find(a => a.id === 'acc-config');
    assert.equal(card.balance, 9000, 'saldo realizado até hoje, inclusive cartão');
    assert.equal(card.balanceAsOf, '2026-08-10');
    assert.equal(card.transactions.length, 2, 'extrato mensal continua incluindo amanhã');
    assert.equal(report.accounts.onBudget.length, 2, 'todas as contas on-budget abertas');
    assert.equal(report.accounts.onBudget.reduce((sum, a) => sum + a.balance, 0),
      fetchCashOpeningBalance(db, 20260811));
  } finally {
    config.actualBudget.accounts = previousAccounts;
    config.actualBudget.contas = previousContas;
    db.close();
  }
});

// Extrato paginado por cursor: a contagem mensal fica inteira e a ordem é a do
// mês, mas só a primeira página vai no payload (10 mil lançamentos ≈ 1,75 MB).
function statementMonth(db, count) {
  for (let n = 1; n <= count; n++) insertTxn(db, { id: `m-${String(n).padStart(2, '0')}`, date: 20260500 + (n % 28) + 1, sortOrder: n });
  insertTxn(db, { id: 'junho', date: 20260603 });
}
/** Percorre o extrato inteiro pelo cursor; devolve ids, revisões vistas e nº de pedidos. */
function walkStatement(fetchPage, first, limit = 20) {
  const ids = first.transactions.map(t => t.id);
  const revisions = new Set([first.revision]);
  let cursor = first.nextCursor;
  let calls = 0;
  while (cursor) {
    assert.ok(++calls < 50, 'pedido infinito');
    const page = fetchPage(cursor, limit);
    revisions.add(page.revision);
    ids.push(...page.transactions.map(t => t.id));
    cursor = page.nextCursor;
  }
  return { ids, revisions, calls };
}

for (const total of [45, 60]) {
  test(`fetchAccountStatementPage por cursor percorre ${total} lançamentos na ordem do mês, sem repetir e terminando`, () => {
    const db = setupDb();
    const previousAccounts = config.actualBudget.accounts;
    config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
    try {
      statementMonth(db, total);
      const { fetchAccountsReport, fetchAccountStatementPage } = require('../actual');
      const account = fetchAccountsReport('2026-05', db).accounts.onBudget[0];
      assert.equal(account.transactionCount, total);
      assert.equal(account.transactions.length, 20);
      const walk = walkStatement((cursor, limit) => fetchAccountStatementPage('2026-05', 'acc-config', cursor, limit, db), account);
      assert.equal(new Set(walk.ids).size, total, 'sem repetição entre páginas');
      const expected = db.prepare(`SELECT id FROM transactions WHERE date >= 20260501 AND date < 20260601
        ORDER BY date DESC, sort_order DESC, id DESC`).all().map(r => r.id);
      assert.deepEqual(walk.ids, expected, 'a ordem do mês inteiro é preservada');
      assert.deepEqual([...walk.revisions], [account.revision], 'a mesma revisão no payload e em todas as páginas');
      const last = fetchAccountStatementPage('2026-05', 'acc-config', undefined, 9999, db);
      assert.equal(last.transactions.length, total, 'o limite é respeitado, com teto');
      assert.equal('nextCursor' in last, false, 'sem cursor no fim');
    } finally {
      config.actualBudget.accounts = previousAccounts;
      db.close();
    }
  });
}

test('fetchAccountStatementPage: cursor com sort_order nulo mantém a ordem e a revisão muda quando a data muda dentro do mês', () => {
  const db = setupDb();
  const previousAccounts = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  try {
    for (let n = 1; n <= 30; n++) insertTxn(db, { id: `n-${String(n).padStart(2, '0')}`, date: 20260510 + (n % 3), sortOrder: n % 4 === 0 ? null : n });
    const { fetchAccountsReport, fetchAccountStatementPage } = require('../actual');
    const account = fetchAccountsReport('2026-05', db).accounts.onBudget[0];
    const walk = walkStatement((cursor, limit) => fetchAccountStatementPage('2026-05', 'acc-config', cursor, limit, db), account, 7);
    const expected = db.prepare(`SELECT id FROM transactions WHERE date >= 20260501 AND date < 20260601
      ORDER BY date DESC, sort_order DESC, id DESC`).all().map(r => r.id);
    assert.deepEqual(walk.ids, expected);

    // A data do último lançamento é corrigida dentro do mês: mesma contagem, ordem diferente.
    db.prepare("UPDATE transactions SET date = 20260528 WHERE id = ?").run(expected.at(-1));
    const after = fetchAccountStatementPage('2026-05', 'acc-config', undefined, 20, db);
    assert.notEqual(after.revision, account.revision);
    assert.equal(fetchAccountsReport('2026-05', db).accounts.onBudget[0].revision, after.revision, 'payload e rota concordam');
  } finally {
    config.actualBudget.accounts = previousAccounts;
    db.close();
  }
});

test('fetchAccountStatementPage: conta sem lançamento e cursor inválido', () => {
  const db = setupDb();
  try {
    const { fetchAccountStatementPage } = require('../actual');
    const empty = fetchAccountStatementPage('2026-05', 'inexistente', undefined, 20, db);
    assert.deepEqual(empty.transactions, []);
    assert.equal('nextCursor' in empty, false);
    // Cursor adulterado recomeça do topo em vez de lançar.
    assert.doesNotThrow(() => fetchAccountStatementPage('2026-05', 'inexistente', '%%%lixo', 20, db));
  } finally { db.close(); }
});

// A cor do valor vem da mesma função em todo o sistema; transferência não tem cor.
test('fetchAccountsReport envia flowKind: transferência sem contraparte não vira despesa', () => {
  const db = setupDb();
  const previousAccounts = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'acc-config', name: 'Conta configurada' }];
  try {
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?)').run('group-xfer', 'Xfers', 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('cat-xfer', 'Empréstimo', 'group-xfer', 0, 0, 0);
    insertTxn(db, { id: 'emprestimo', amount: -50000, date: 20260510, category: 'cat-xfer' });
    insertTxn(db, { id: 'mercado', amount: -2000, date: 20260511, category: 'cat-new' });
    const { fetchAccountsReport } = require('../actual');
    const byId = Object.fromEntries(fetchAccountsReport('2026-05', db).accounts.onBudget[0]
      .transactions.map(t => [t.id, t]));
    assert.equal(byId.emprestimo.flowKind, 'transferencia');
    assert.equal(byId.mercado.flowKind, 'despesa');
  } finally {
    config.actualBudget.accounts = previousAccounts;
    db.close();
  }
});

test('fetchAccountStatementPage reutiliza a revisão e a troca se uma parcela fora da primeira página mudar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contas-paginas-'));
  const db = setupDb(path.join(dir, 'db.sqlite'));
  try {
    statementMonth(db, 45);
    const { fetchAccountsReport, fetchAccountStatementPage } = require('../actual');
    const account = fetchAccountsReport('2026-05', db).accounts.onBudget[0];
    const prepare = db.prepare.bind(db);
    let scans = 0;
    db.prepare = sql => {
      if (sql.includes('t.acct = @account') && !sql.includes('LIMIT @take')) scans++;
      return prepare(sql);
    };
    const second = fetchAccountStatementPage('2026-05', account.id, account.nextCursor, 20, db);
    assert.equal(second.revision, account.revision);
    assert.equal(scans, 0);
    db.prepare('UPDATE transactions SET raw_synced_data = ? WHERE id = ?').run(JSON.stringify({
      id: 'pluggy-2', descriptionRaw: 'LOJA 2/3', originalDate: '2026-05-10',
      'creditCardMetadata.installmentNumber': 2, 'creditCardMetadata.totalInstallments': 3,
      'creditCardMetadata.purchaseDate': '2026-05-10',
    }), second.transactions[0].id);
    const updated = fetchAccountStatementPage('2026-05', account.id, account.nextCursor, 20, db);
    assert.equal(updated.transactions[0].installment.number, 2);
    assert.notEqual(updated.revision, account.revision);
    assert.equal(scans, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
