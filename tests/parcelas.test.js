'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { purchaseInstallmentOf } = require('../pluggy/payload.js');
const { buildInstallmentIndex, resolveInstallmentEdit, summarizeFutureInstallments,
  readInstallmentRows, withInstallments, installmentStamp } = require('../actual/parcelas.js');
const { planCategoryEdits, fetchInstallmentSources } = require('../actual/parcelas.js');
const { installmentView, matchesTransaction } = require('../web/transacoes-model.js');
const { importedPayload } = require('./_pluggy-import.js');

/** Transação de cartão como a API da Pluggy devolve (sintética).
 * @param {number} number @param {Record<string, any>} [metadata] @param {Record<string, any>} [extra] */
function apiTransaction(number, metadata = {}, extra = {}) {
  return { id: 'pluggy-' + number, date: '2026-10-10T03:00:00.000Z', description: `LOJA EXEMPLO ${number}/3`,
    amount: 200, type: 'DEBIT', creditCardMetadata: { installmentNumber: number, totalInstallments: 3,
      purchaseDate: '2026-10-10T03:00:00.000Z', cardNumber: '1234', ...metadata }, ...extra };
}

/** @returns {any[]} */
function rows(overrides = {}, metadata = {}) {
  return [1, 2, 3].map(number => ({ id: 'part-' + number, accountId: 'card', accountName: 'Cartão',
    date: `2026-${String(number + 9).padStart(2, '0')}-10`, amount: -20000,
    raw_synced_data: JSON.stringify(importedPayload(apiTransaction(number, metadata))), ...overrides }));
}

/** @param {Record<string, InstallmentDetails>} [details] @param {Record<string, string>} [dueDates]
 * @returns {InstallmentContext} */
function context(details = {}, dueDates = {}) {
  const dueDate = (_account, id) => dueDates[id] || null;
  const billMonth = (_account, id) => {
    const current = details[id];
    if (!current) return null;
    return (current.billId && dueDate(_account, current.billId)?.slice(0, 7))
      || current.billForecastDate || null;
  };
  return {
    details: (_account, id) => details[id] || null,
    dueDate,
    billMonth,
    idsForMonth: (_account, month) => Object.keys(details).filter(id => billMonth(_account, id) === month),
  };
}

test('the real Actual import drops purchaseDate; originalDate carries the Pluggy date', () => {
  const imported = JSON.parse(rows()[1].raw_synced_data);
  assert.equal('creditCardMetadata.purchaseDate' in imported, false);
  assert.equal(imported.originalDate, '2026-10-10');
  assert.equal(imported.id, 'pluggy-2');
  assert.equal(purchaseInstallmentOf(imported).purchaseDate, '2026-10-10');
});

test('parser accepts flattened/nested metadata without inferring purchase amount or interest', () => {
  const flattened = JSON.parse(rows()[0].raw_synced_data);
  assert.deepEqual(purchaseInstallmentOf(flattened),
    { number: 1, total: 3, purchaseDate: '2026-10-10', purchaseDateReliable: false, totalAmount: null, billMonth: null, billId: null });
  assert.deepEqual(purchaseInstallmentOf({ creditCardMetadata: {
    installmentNumber: '2', totalInstallments: '3', totalAmount: 600, purchaseDate: '2026-10-10',
  } }), { number: 2, total: 3, purchaseDate: '2026-10-10', purchaseDateReliable: true, totalAmount: 60000, billMonth: null, billId: null });
  for (const payload of [null, [], '{}', 'invalid', { creditCardMetadata: { totalInstallments: 1 } }]) {
    assert.equal(purchaseInstallmentOf(payload), null);
  }
  for (const value of [0, 4, 'not-a-number']) {
    assert.equal(purchaseInstallmentOf({ ...flattened, 'creditCardMetadata.installmentNumber': value }).number, null);
  }
  const undated = { ...flattened, originalDate: undefined };
  assert.equal(purchaseInstallmentOf({ ...undated, 'creditCardMetadata.purchaseDate': '2026-02-31' }).purchaseDate, null);
  assert.equal(purchaseInstallmentOf({ ...undated, 'creditCardMetadata.purchaseDate': 'broken' }).purchaseDate, null);
  assert.equal(purchaseInstallmentOf({ creditCardMetadata: { installmentNumber: 2 } }).total, null);
  assert.equal(purchaseInstallmentOf({ creditCardMetadata: { paymentType: 'INSTALLMENT' } }).number, null);
});

test('complete series resolves every month and ignores user-edited notes/category/payee', () => {
  const source = rows();
  source[0].notes = 'Notebook'; source[1].category = 'work'; source[2].payee = 'new-payee';
  source[2].amount = -20001;
  const group = resolveInstallmentEdit(source, 'part-2');
  assert.deepEqual(group.members.map(member => member.id), ['part-1', 'part-2', 'part-3']);
  assert.equal(group.installment.linkState, 'complete');
  assert.equal(group.installment.totalAmount, null);
  assert.equal(buildInstallmentIndex(source).get('part-3').number, 3);
});

test('duplicates/identical purchases never produce an editable joint group', () => {
  const source = rows();
  const duplicate = { ...source[0], id: 'another-purchase' };
  const index = buildInstallmentIndex([...source, duplicate]);
  assert.equal(index.get('part-2').linkState, 'ambiguous');
  assert.deepEqual(index.get('part-2').transactions, []);
  assert.throws(() => resolveInstallmentEdit([...source, duplicate], 'part-2'), { code: 'INSTALLMENT_LINK' });
  assert.equal(buildInstallmentIndex([...source, ...rows({ accountId: 'other-card', id: 'other' })]).get('part-2').linkState, 'complete');
});

test('incomplete/missing evidence and one locked member block ALL edits', () => {
  assert.throws(() => resolveInstallmentEdit(rows().slice(0, 2), 'part-1'), { code: 'INSTALLMENT_LINK' });
  const source = rows();
  for (const flag of ['isChild', 'isParent', 'offbudget', 'closed', 'accountDeleted', 'transferred_id']) {
    assert.throws(() => resolveInstallmentEdit(source.map((row, i) => i === 2 ? { ...row, [flag]: 1 } : row), 'part-1'), { code: 'INSTALLMENT_LINK' });
  }
  const unknown = rows().map(row => ({ ...row, raw_synced_data: JSON.stringify({
    'creditCardMetadata.totalInstallments': 3, 'creditCardMetadata.installmentNumber': 1,
  }) }));
  assert.equal(buildInstallmentIndex(unknown).get('part-1').linkState, 'unavailable');
  assert.throws(() => resolveInstallmentEdit(unknown, 'part-1'), { code: 'INSTALLMENT_LINK' });
  assert.equal(resolveInstallmentEdit([{ id: 'single', amount: -20000 }], 'single'), null);
  for (const metadata of [{ installmentNumber: 2 }, { paymentType: 'INSTALLMENT' }]) {
    assert.throws(() => resolveInstallmentEdit([{ id: 'unknown', raw_synced_data: { creditCardMetadata: metadata } }], 'unknown'),
      { code: 'INSTALLMENT_LINK' });
  }
});

test('future summary uses actual ledger amounts beyond recent/month window and excludes ineligible rows', () => {
  const source = rows();
  const extra = ['isParent', 'isChild', 'offbudget', 'closed', 'accountDeleted', 'transferred_id']
    .map((flag, i) => ({ ...source[2], id: 'excluded-' + i, [flag]: 1 }));
  extra.push({ ...source[2], accountName: 'Card USD' }, { ...source[2], accountId: 'not-configured' },
    { ...source[2], amount: 20000 }, { ...source[2], raw_synced_data: '{}' });
  // Nome do Actual (nota/favorecido) vence a descrição do banco.
  source[2].name = 'Notebook';
  assert.deepEqual(summarizeFutureInstallments([...source, ...extra], '2026-10-10', ['card']), {
    amount: 40000, count: 2, months: [
      { month: '2026-11', amount: 20000, count: 1, from: '2026-11-10', to: '2026-11-10', items: [
        { id: 'part-2', date: '2026-11-10', name: 'LOJA EXEMPLO 2/3', number: 2, total: 3, amount: 20000 }] },
      { month: '2026-12', amount: 20000, count: 1, from: '2026-12-10', to: '2026-12-10', items: [
        { id: 'part-3', date: '2026-12-10', name: 'Notebook', number: 3, total: 3, amount: 20000 }] },
    ],
  });
});

test('SQL metadata enrichment spans months without exposing raw payload', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, tombstone INTEGER, closed INTEGER);
      CREATE TABLE transactions (id TEXT, acct TEXT, date INTEGER, amount INTEGER, raw_synced_data TEXT,
        isParent INTEGER, isChild INTEGER, transferred_id TEXT, tombstone INTEGER);
      INSERT INTO accounts VALUES ('card', 'Cartão', 0, 0, 0);`);
    const insert = db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, ?, 0, 0, NULL, 0)');
    for (const row of rows()) insert.run(row.id, row.accountId, Number(row.date.replaceAll('-', '')), row.amount, row.raw_synced_data);
    const result = withInstallments(db, [{ id: 'part-2', notes: 'Editada' }]);
    assert.equal(result[0].installment.transactions.length, 3);
    assert.equal(result[0].installment.linkState, 'complete');
    assert.equal('raw_synced_data' in result[0], false);
    assert.equal(readInstallmentRows(db)[0].date, '2026-10-10');
  } finally { db.close(); }
});

test('installment rows carry the Actual name: note first, then payee', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, tombstone INTEGER, closed INTEGER);
      CREATE TABLE payees (id TEXT, name TEXT, tombstone INTEGER);
      CREATE TABLE transactions (id TEXT, acct TEXT, date INTEGER, amount INTEGER, raw_synced_data TEXT,
        isParent INTEGER, isChild INTEGER, transferred_id TEXT, tombstone INTEGER, notes TEXT, description TEXT);
      INSERT INTO accounts VALUES ('card', 'Cartão', 0, 0, 0);
      INSERT INTO payees VALUES ('store', 'Loja Exemplo', 0);`);
    const insert = db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, ?, 0, 0, NULL, 0, ?, ?)');
    const notes = [null, '', 'Notebook'];
    for (const [i, row] of rows().entries()) insert.run(row.id, row.accountId, Number(row.date.replaceAll('-', '')),
      row.amount, row.raw_synced_data, notes[i], i === 0 ? null : 'store');
    assert.deepEqual(readInstallmentRows(db).map(row => row.name), [null, 'Loja Exemplo', 'Notebook']);
  } finally { db.close(); }
});

test('future installment names resolve merged and remapped payees like Actual', () => {
  const db = new Database(':memory:');
  try {
    db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
    db.exec(`INSERT INTO accounts (id, name) VALUES ('card', 'Cartão');
      INSERT INTO payees (id, name, tombstone) VALUES
        ('old-store', 'Nome antigo', 1), ('store', 'Loja Exemplo', 0);
      INSERT INTO payee_mapping (id, targetId) VALUES ('old-store', 'store'), ('store', 'store');`);
    const insert = db.prepare(`INSERT INTO transactions
      (id, acct, date, amount, raw_synced_data, notes, description) VALUES (?, ?, ?, ?, ?, ?, 'old-store')`);
    for (const [i, row] of rows().entries()) insert.run(row.id, row.accountId,
      Number(row.date.replaceAll('-', '')), row.amount, row.raw_synced_data, [null, '', 'Notebook'][i]);
    const actualNames = () => db.prepare(`SELECT COALESCE(NULLIF(t.notes, ''), NULLIF(p.name, '')) AS name
      FROM v_transactions t LEFT JOIN payees p ON p.id = t.payee ORDER BY t.date`).all().map(row => row.name);
    assert.deepEqual(actualNames(), ['Loja Exemplo', 'Loja Exemplo', 'Notebook']);
    assert.deepEqual(readInstallmentRows(db).map(row => row.name), actualNames());
    assert.deepEqual(summarizeFutureInstallments(readInstallmentRows(db), '2026-10-10').months
      .flatMap(month => month.items.map(item => item.name)), ['Loja Exemplo', 'Notebook']);

    // Um remapeamento também vence o favorecido antigo ainda ativo.
    db.exec("UPDATE payees SET tombstone = 0 WHERE id = 'old-store'");
    assert.deepEqual(readInstallmentRows(db).map(row => row.name), actualNames());

    // Favorecido de destino apagado deixa a descrição do banco como alternativa.
    db.exec("UPDATE payees SET tombstone = 1 WHERE id = 'store'");
    assert.deepEqual(readInstallmentRows(db).map(row => row.name), actualNames());
    assert.deepEqual(summarizeFutureInstallments(readInstallmentRows(db), '2026-10-10').months
      .flatMap(month => month.items.map(item => item.name)), ['LOJA EXEMPLO 2/3', 'Notebook']);
  } finally { db.close(); }
});

test('manual category review rejects conflicting choices for one linked purchase', () => {
  const conflict = planCategoryEdits(rows(), [{ id: 'part-1', categoryId: 'a' }, { id: 'part-3', categoryId: 'b' }]);
  assert.equal(conflict.get('part-1').error.code, 'INSTALLMENT_LINK');
  assert.equal(conflict.get('part-3').error.code, 'INSTALLMENT_LINK');
  const same = planCategoryEdits(rows(), [{ id: 'part-1', categoryId: 'a' }, { id: 'part-3', categoryId: 'a' }]);
  assert.equal(same.get('part-1').group.members.length, 3);
  assert.equal(same.get('part-3').group.members.length, 3);
});

test('unknown installment count stays explicit and reported totals use the account currency', () => {
  const unknown = installmentView({ number: 2, total: null, linkState: 'unavailable' });
  assert.equal(unknown.chip, '2/?');
  assert.equal(unknown.label, 'Compra parcelada');
  assert.equal(unknown.coverage, 'Quantidade de parcelas não informada');
  assert.equal(unknown.total, '');
  const dollars = installmentView({ number: 1, total: 3, totalAmount: 60000, linkedCount: 3, linkState: 'complete' },
    undefined, 'USD');
  assert.equal(dollars.chip, '1/3');
  assert.equal(dollars.label, 'Parcela 1 de 3');
  assert.match(dollars.total, /US\$\s600\.00/);
  assert.match(dollars.editHint, /altera as 3 parcelas desta compra/);
});

test('OTHER in both credit and fee fields does not hide a purchase installment', () => {
  // Formato real de um banco: `OTHER` nos dois campos em toda compra parcelada.
  const source = rows({}, { feeType: 'OTHER', otherCreditsType: 'OTHER', paymentType: 'INSTALLMENT' });
  assert.equal(purchaseInstallmentOf(source[0].raw_synced_data).number, 1);
  assert.equal(buildInstallmentIndex(source).get('part-2').linkState, 'complete');
  assert.equal(summarizeFutureInstallments(source, '2026-10-10').count, 2);
});

test('contracted credit and fees numbered as installments are not purchases', () => {
  for (const metadata of [{ otherCreditsType: 'BILL_INSTALLMENT' }, { otherCreditsType: 'LOAN' }, { feeType: 'ANNUAL_FEE' }]) {
    const source = rows({}, metadata);
    assert.equal(purchaseInstallmentOf(source[0].raw_synced_data), null);
    assert.equal(buildInstallmentIndex(source).size, 0);
    assert.equal(summarizeFutureInstallments(source, '2026-10-10').count, 0);
  }
});

test('direct Pluggy details win over the frozen payload and fix per-installment dates', () => {
  // Banco em que a Pluggy avança o `date` de cada parcela: sem a leitura
  // direta, cada parcela parece uma compra diferente.
  const shifted = [1, 2, 3].map(number => ({ ...rows()[number - 1],
    raw_synced_data: JSON.stringify(importedPayload(apiTransaction(number, {}, {
      date: `2026-${String(number + 9).padStart(2, '0')}-10T03:00:00.000Z` }))) }));
  assert.equal(buildInstallmentIndex(shifted).get('part-1').linkState, 'incomplete');
  const current = context(Object.fromEntries([1, 2, 3].map(number => ['pluggy-' + number,
    { purchaseDate: '2026-10-10', billId: null, billForecastDate: null}])));
  const index = buildInstallmentIndex(shifted, current);
  assert.equal(index.get('part-1').linkState, 'complete');
  assert.equal(index.get('part-3').purchaseDate, '2026-10-10');
  assert.equal(resolveInstallmentEdit(shifted, 'part-2', current).context, current);
});

test('bill month comes from the closed bill, then the bank forecast, then the ledger', () => {
  const source = rows({}, { billForecastDate: '2026-12' });
  const current = context({ 'pluggy-2': { purchaseDate: null, billId: 'bill-2', billForecastDate: '2026-11'} },
    { 'bill-2': '2026-11-20' });
  const index = buildInstallmentIndex(source, current);
  assert.equal(index.get('part-1').billMonth, '2026-12');
  assert.equal(index.get('part-1').billDueDate, null);
  assert.equal(index.get('part-2').billMonth, '2026-11');
  assert.equal(index.get('part-2').billDueDate, '2026-11-20');
  assert.equal('billId' in index.get('part-2'), false);
  // Parcela 3 no razão em dezembro, fatura prevista para janeiro.
  const late = rows({}, { billForecastDate: '2027-01' });
  assert.deepEqual(summarizeFutureInstallments([late[1], late[2]], '2026-10-10', null, current).months
    .map(({ items: _items, ...month }) => month), [
    { month: '2026-11', amount: 20000, count: 1, from: '2026-11-10', to: '2026-11-10' },
    { month: '2027-01', amount: 20000, count: 1, from: '2026-12-10', to: '2026-12-10' },
  ]);
});

test('identical purchases split only when merchant or installment value is unambiguous', () => {
  const other = (amount, extra = {}) => rows({ amount }).map((row, i) => ({ ...row, id: 'other-' + (i + 1),
    raw_synced_data: JSON.stringify({ ...JSON.parse(row.raw_synced_data), id: 'pluggy-other-' + (i + 1), ...extra }) }));
  const byValue = buildInstallmentIndex([...rows(), ...other(-5000)]);
  assert.equal(byValue.get('part-1').linkState, 'complete');
  assert.deepEqual(byValue.get('other-2').transactions.map(item => item.id), ['other-1', 'other-2', 'other-3']);
  // Arredondamento de centavos não separa a mesma compra.
  const rounding = rows().map((row, i) => i === 0 ? { ...row, amount: -20002 } : row);
  assert.equal(buildInstallmentIndex([...rounding, ...other(-5000)]).get('part-1').linkState, 'complete');
  assert.equal(buildInstallmentIndex([...rows(), ...other(-20000)]).get('part-1').linkState, 'ambiguous');
  const byMerchant = buildInstallmentIndex([
    ...rows().map(row => ({ ...row, raw_synced_data: JSON.stringify({ ...JSON.parse(row.raw_synced_data), 'merchant.cnpj': '11.111.111/0001-11' }) })),
    ...other(-20000, { 'merchant.cnpj': '22.222.222/0001-22' }),
  ]);
  assert.equal(byMerchant.get('part-1').linkState, 'complete');
  assert.equal(byMerchant.get('other-1').linkState, 'complete');
});

test('bill details read as text in the installment panel', () => {
  const year = new Date().getFullYear();
  const due = installmentView({ number: 1, total: 3, billDueDate: `${year}-11-20`, billMonth: `${year}-11`, linkState: 'complete', linkedCount: 3 });
  assert.equal(due.bill, 'Fatura com vencimento em 20/11');
  const forecast = installmentView({ number: 1, total: 3, billDueDate: null, billMonth: '2026-12', linkState: 'complete', linkedCount: 3 });
  assert.equal(forecast.bill, 'Fatura projetada para dezembro de 2026');
  assert.equal(installmentView({ number: 1, total: 3, linkState: 'complete', linkedCount: 3 }).bill, '');
});

test('installment sources list Pluggy ids of linked open accounts only', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, tombstone INTEGER, closed INTEGER,
        account_sync_source TEXT, account_id TEXT);
      CREATE TABLE transactions (id TEXT, acct TEXT, date INTEGER, amount INTEGER, raw_synced_data TEXT,
        isParent INTEGER, isChild INTEGER, transferred_id TEXT, tombstone INTEGER);
      INSERT INTO accounts VALUES ('card', 'Cartão', 0, 0, 0, 'pluggyai', 'pluggy-card'),
        ('manual', 'Manual', 0, 0, 0, NULL, NULL);`);
    const insert = db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, ?, 0, 0, NULL, 0)');
    for (const row of rows()) insert.run(row.id, row.accountId, Number(row.date.replaceAll('-', '')), row.amount, row.raw_synced_data);
    insert.run('manual-1', 'manual', 20261010, -100, rows()[0].raw_synced_data);
    insert.run('single', 'card', 20261010, -100, JSON.stringify({ id: 'pluggy-single', description: 'X' }));
    // À vista com previsão de fatura recente também é relida; a de fatura antiga, não.
    const forecast = (id, month) => insert.run(id, 'card', 20261010, -100, JSON.stringify({ id, 'creditCardMetadata.billForecastDate': month }));
    const now = new Date();
    forecast('cash-recent', `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
    forecast('cash-old', '2020-01');
    // Previsão importada velha, fatura atual à frente: fica, senão o lote apagaria a revisão.
    forecast('cash-moved', '2020-02');
    const moved = { ...context({}, {}), billMonth: (_account, id) => (id === 'cash-moved' ? '2099-01' : null) };
    assert.deepEqual(fetchInstallmentSources(db, moved), [{ accountId: 'card', name: 'Cartão', pluggyAccountId: 'pluggy-card',
      ids: ['cash-moved', 'cash-recent', 'pluggy-1', 'pluggy-2', 'pluggy-3'] }]);
  } finally { db.close(); }
});

test('the forecast drill-down filters by the same bill month the summary grouped by', () => {
  // Fatura de novembro reúne parcelas de outubro e dezembro no razão; a de
  // dezembro cai no meio. Só o recorte de datas misturaria as duas.
  const metadata = [{ billForecastDate: '2026-11' }, { billForecastDate: '2026-12' }, { billId: 'bill-3' }];
  const source = rows().map((row, i) => ({ ...row,
    raw_synced_data: JSON.stringify(importedPayload(apiTransaction(i + 1, metadata[i]))) }));
  const current = context({}, { 'bill-3': '2026-11-20' });
  const months = summarizeFutureInstallments(source, '2026-09-01', null, current).months;
  assert.deepEqual(months.map(month => [month.month, month.count, month.from, month.to]),
    [['2026-11', 2, '2026-10-10', '2026-12-10'], ['2026-12', 1, '2026-11-10', '2026-11-10']]);
  const index = buildInstallmentIndex(source, current);
  const shown = source.map(row => ({ id: row.id, date: row.date, amount: row.amount, installment: index.get(row.id) }));
  for (const month of months) {
    const state = { installments: true, billMonth: month.month, de: month.from, ate: month.to, kind: 'all', scope: 'all' };
    const visible = shown.filter(transaction => matchesTransaction(transaction, state));
    assert.equal(visible.length, month.count, month.month);
    assert.equal(-visible.reduce((sum, transaction) => sum + transaction.amount, 0), month.amount);
  }
  assert.equal(matchesTransaction({ date: '2026-12-10', amount: -1 }, { billMonth: '2026-12', kind: 'all', scope: 'all' }), false);
});

test('installments already dated but billed next month still count as future', () => {
  // Formato real: compra parcelada de 05/10 na fatura de novembro, consultado em 10/10.
  const source = rows({}, { billForecastDate: '2026-11' }).map((row, i) => ({ ...row,
    date: ['2026-10-05', '2026-11-05', '2026-12-05'][i] }));
  source[1] = { ...source[1], raw_synced_data: JSON.stringify({ ...JSON.parse(source[1].raw_synced_data), 'creditCardMetadata.billForecastDate': '2026-12' }) };
  source[2] = { ...source[2], raw_synced_data: JSON.stringify({ ...JSON.parse(source[2].raw_synced_data), 'creditCardMetadata.billForecastDate': '2027-01' }) };
  assert.deepEqual(summarizeFutureInstallments(source, '2026-10-10').months.map(month => [month.month, month.count, month.from]),
    [['2026-11', 1, '2026-10-05'], ['2026-12', 1, '2026-11-05'], ['2027-01', 1, '2026-12-05']]);
  // Sem fatura informada, a data do razão decide; fatura do mês atual já não é futura.
  assert.equal(summarizeFutureInstallments(rows().map(row => ({ ...row, date: '2026-10-05' })), '2026-10-10').count, 0);
  const currentBill = rows({}, { billForecastDate: '2026-10' }).map(row => ({ ...row, date: '2026-10-05' }));
  assert.equal(summarizeFutureInstallments(currentBill, '2026-10-10').count, 0);
});

/** Banco mínimo para `readInstallmentRows`, em arquivo ou em memória.
 * @param {string} file */
function installmentDb(file) {
  const db = new Database(file);
  db.exec(`CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, tombstone INTEGER, closed INTEGER);
    CREATE TABLE transactions (id TEXT, acct TEXT, date INTEGER, amount INTEGER, raw_synced_data TEXT,
      isParent INTEGER, isChild INTEGER, transferred_id TEXT, tombstone INTEGER);
    INSERT INTO accounts VALUES ('card', 'Cartão', 0, 0, 0);`);
  const insert = db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, ?, 0, 0, NULL, 0)');
  for (const row of rows()) insert.run(row.id, row.accountId, Number(row.date.replaceAll('-', '')), row.amount, row.raw_synced_data);
  return db;
}

/** Conta quantas vezes o índice leu o histórico inteiro.
 * @param {any} db */
function countIndexReads(db) {
  let reads = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = sql => {
    if (sql.includes('FROM transactions t JOIN accounts a')) reads++;
    return prepare(sql);
  };
  return () => reads;
}

test('withInstallments reaproveita o índice entre chamadas sem mudança de marca', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-parcelas-index-'));
  const db = installmentDb(path.join(dir, 'db.sqlite'));
  try {
    const reads = countIndexReads(db);
    const transactions = [{ id: 'part-1' }, { id: 'part-2' }];
    const stamp = installmentStamp(db);
    const first = withInstallments(db, transactions, stamp);
    const second = withInstallments(db, transactions, stamp);
    assert.equal(reads(), 1, 'a segunda chamada usa o índice da primeira');
    assert.equal(first[1].installment.number, 2);
    assert.deepEqual(second, first);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sync na janela da leitura do chamador não deixa índice velho no cache', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-parcelas-sync-'));
  const file = path.join(dir, 'db.sqlite');
  const writer = installmentDb(file);
  writer.pragma('journal_mode = WAL');
  const reader = new Database(file);
  try {
    const reads = countIndexReads(reader);
    // O chamador tira a marca antes de abrir a leitura que alimenta o índice.
    const before = installmentStamp(reader);
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) AS total FROM transactions').get(); // fixa o snapshot
    // Sync comita no WAL entre o snapshot do chamador e withInstallments.
    writer.prepare('UPDATE transactions SET raw_synced_data = ? WHERE id = ?')
      .run(JSON.stringify(importedPayload(apiTransaction(3))), 'part-2');
    const during = withInstallments(reader, [{ id: 'part-2' }], before);
    assert.equal(during[0].installment.number, 2, 'a leitura enxerga o snapshot antigo');
    reader.exec('COMMIT');
    const after = withInstallments(reader, [{ id: 'part-2' }], installmentStamp(reader));
    assert.equal(after[0].installment.number, 3, 'a chamada seguinte reconstrói com o estado novo');
    assert.equal(reads(), 2, 'o índice do snapshot antigo não foi guardado no cache');
  } finally {
    try { reader.close(); } catch {}
    writer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withInstallments não guarda índice para banco em memória', () => {
  const db = installmentDb(':memory:');
  try {
    const reads = countIndexReads(db);
    const transactions = [{ id: 'part-1' }];
    withInstallments(db, transactions);
    withInstallments(db, transactions);
    assert.equal(reads(), 2, 'sem marca de arquivo, cada chamada lê de novo');
  } finally { db.close(); }
});
