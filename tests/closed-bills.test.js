'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const {
  normalizeBill, closedBillWindow, openBillWindow, closedBillCards, latestBillBalance, upcomingCardBills,
} = require('../actual/bills');
const { fetchClosedBillTotals, fetchCardCyclePurchases } = require('../actual/insights');
const { buildAlertFingerprint, alertTypesChanged, alertFingerprintAfterDelivery } = require('../lib/state');
const { buildAlertNotifications } = require('../integrations/notify');
const { buildMorningBriefingDocument } = require('../email/morning');
const { getTheme } = require('../email/theme');
const { esquecerDocumentos } = require('./_documentos.js');
const base = () => normalizeBill({ id: 'old', closingDate: '2026-08-28', dueDate: '2026-09-04', totalAmount: 500, payments: [] });
const at = iso => new Date(`${iso}T15:00:00`);

/** Os JSON só são lidos na importação: esquecer a linha faz o próximo `read` importar de novo. */
const reimport = () => esquecerDocumentos('bills', 'installments');

/** Cache isolado do processo de teste: contexto revisado do parcelamento
 * (`installments.json`) e vencimentos publicados (`bills.json`).
 * @param {Record<string, InstallmentDetails>} [transactions]
 * @param {Array<{id: string, dueDate: string}>} [bills] */
function writeCycleCaches(transactions = {}, bills = []) {
  const at = '2026-10-30T00:00:00.000Z';
  const cachedBill = ({ id, dueDate }) => ({ id, dueDate, closingDate: null, totalAmount: 0,
    minimumPaymentAmount: null, totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 0 });
  fs.mkdirSync(config.CACHE_DIR, { recursive: true });
  fs.writeFileSync(path.join(config.CACHE_DIR, 'installments.json'), JSON.stringify({
    schemaVersion: 1,
    accounts: { card: { transactions, lastAttemptAt: at, lastAttemptState: 'success' } },
  }));
  fs.writeFileSync(path.join(config.CACHE_DIR, 'bills.json'), JSON.stringify({
    schemaVersion: 1,
    accounts: { card: { bills: bills.map(cachedBill), lastAttemptAt: at, lastAttemptState: 'success' } },
  }));
  reimport();
}

function clearCycleCaches() {
  const empty = JSON.stringify({ schemaVersion: 1, accounts: {} });
  fs.writeFileSync(path.join(config.CACHE_DIR, 'installments.json'), empty);
  fs.writeFileSync(path.join(config.CACHE_DIR, 'bills.json'), empty);
  reimport();
}
const cards = (bills, iso, totals = { purchases: 123456, purchaseCount: 7, payments: 0 }) =>
  closedBillCards(new Map([['card', bills]]), [{ id: 'card', rotulo: 'Cartão Sintético' }], () => totals, at(iso));
test('fechamento só termina no dia seguinte; domingo vence na segunda e carência termina inclusivamente', () => {
  assert.equal(closedBillWindow([base()], at('2026-09-28')), null);
  const pending = cards([base()], '2026-09-29')[0];
  assert.deepEqual([pending.from, pending.to, pending.due, pending.payBy, pending.estimated, pending.amount],
    ['2026-08-28', '2026-09-28', '2026-10-04', '2026-10-05', true, 123456]);
  assert.equal(cards([base()], '2026-10-07').length, 1);
  assert.equal(cards([base()], '2026-10-08').length, 0);
});

test('feriado fixo avança prazo; ciclos pulados usam só o último; clamp preserva dia original', () => {
  const holiday = normalizeBill({ closingDate: '2026-03-28', dueDate: '2026-04-21', totalAmount: 10 });
  assert.equal(closedBillWindow([holiday], at('2026-04-21')).payBy, '2026-04-22');
  const skipped = cards([base()], '2026-11-01')[0];
  assert.equal(skipped.from, '2026-09-28');
  assert.equal(skipped.to, '2026-10-28');
  const short = normalizeBill({ closingDate: '2026-01-31', dueDate: '2026-02-05', totalAmount: 10 });
  assert.equal(closedBillWindow([short], at('2026-03-01')).to, '2026-02-28');
  assert.equal(closedBillWindow([short], at('2026-04-01')).to, '2026-03-31');
});

test('estimada vence no mesmo mês do fechamento quando o dia de vencimento vem depois', () => {
  const sameMonth = normalizeBill({ closingDate: '2026-09-15', dueDate: '2026-09-25', totalAmount: 10 });
  const w = closedBillWindow([sameMonth], at('2026-10-20'));
  assert.deepEqual([w.from, w.to, w.due, w.payBy, w.estimated],
    ['2026-09-15', '2026-10-15', '2026-10-25', '2026-10-26', true]);
});

test('Bill real substitui estimativa, paga some; rotativo inicia só após carência útil', () => {
  const real = normalizeBill({ id: 'new', closingDate: '2026-09-28', dueDate: '2026-10-04', totalAmount: 1300,
    payments: [{ amount: 100, paymentDate: '2026-10-02' }] });
  const pending = cards([base(), real], '2026-10-04')[0];
  assert.equal(pending.estimated, false);
  assert.equal(pending.amount, 120000);
  assert.equal(pending.to, cards([base()], '2026-10-04')[0].to);
  assert.equal(latestBillBalance([real], at('2026-10-07')).revolving, false);
  assert.equal(latestBillBalance([real], at('2026-10-08')).revolving, true);
  assert.equal(cards([{ ...real, remainingAmount: 0 }], '2026-10-04').length, 0);
  assert.equal(cards([base()], '2026-10-04', { purchases: 1000, purchaseCount: 1, payments: 1000 }).length, 0);
  const partial = cards([base()], '2026-10-04', { purchases: 1000, purchaseCount: 2, payments: 400 })[0];
  assert.equal(partial.amount, 600);
  // A estimada explica o valor: compras do ciclo menos créditos e o que já foi pago depois do fechamento.
  assert.deepEqual(partial.detail, { state: 'closed', start: '2026-08-29', end: '2026-09-28',
    purchases: { count: 2, amount: 1000 }, credits: { count: 0, amount: 0 }, payments: 400 });
  assert.equal(partial.detail.purchases.amount - partial.detail.credits.amount
    - partial.detail.payments, partial.amount);
  assert.equal(pending.detail, null, 'fatura publicada pelo banco não tem conta a mostrar');
});

test('fatura fechada estimada abate o estorno do ciclo e mostra a parte de créditos', () => {
  const pending = cards([base()], '2026-10-04',
    { purchases: 100000, purchaseCount: 2, payments: 5000, credits: 10000, creditCount: 1 })[0];
  assert.equal(pending.amount, 85000);
  assert.deepEqual(pending.detail.credits, { count: 1, amount: 10000 });
  assert.equal(pending.detail.purchases.amount - pending.detail.credits.amount
    - pending.detail.payments, pending.amount);
});

// A fatura ainda não publicada tem o ciclo real no `billForecastDate` do
// payload da Pluggy. Recortar por data joga juros na fatura errada e perde a
// compra do dia do fechamento; o campo manda, e a data só vale sem ele.
test('fatura estimada atribui compras e estornos pelo billForecastDate do ciclo', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT,
      raw_synced_data TEXT)`);
    const insert = db.prepare(`INSERT INTO transactions
      (acct, amount, date, isParent, tombstone, transferred_id, category, notes, imported_description,
       raw_synced_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const forecast = month => JSON.stringify({ 'creditCardMetadata.billForecastDate': month });
    for (const row of [
      // Compra no ciclo e compra no dia do fechamento anterior: as duas na fatura 2026-11.
      ['card', -400000, 20261005, 0, 0, null, null, null, null, forecast('2026-11')],
      ['card', -100000, 20260929, 0, 0, null, null, null, null, forecast('2026-11')],
      // Juros/IOF do dia seguinte ao fechamento pertencem à fatura anterior.
      ['card', -150000, 20260930, 0, 0, null, null, null, null, forecast('2026-10')],
      // Estorno de outro ciclo não abate esta fatura.
      ['card', 25000, 20261001, 0, 0, null, null, null, null, forecast('2026-10')],
      // Estorno com a previsão do ciclo abate.
      ['card', 5000, 20261002, 0, 0, null, null, null, null, forecast('2026-11')],
      ['card', 495000, 20261030, 0, 0, 'pay', null, null, null, null],
    ]) insert.run(...row);
    const bill = normalizeBill({ id: 'prev', closingDate: '2026-09-29', dueDate: '2026-10-05', totalAmount: 0 });
    const win = closedBillWindow([bill], at('2026-10-30'));
    assert.deepEqual([win.to, win.due], ['2026-10-29', '2026-11-05'], 'a fatura estimada vence em 2026-11');
    assert.deepEqual(fetchClosedBillTotals('card', win.from, win.to, '2026-10-30', db, win.due.slice(0, 7)),
      { purchases: 500000, purchaseCount: 2, payments: 495000, cyclePayments: 0, credits: 5000, creditCount: 1 });
    const totals = (id, from, to, today, _unused, forecast) => fetchClosedBillTotals(id, from, to, today, db, forecast);
    assert.deepEqual(closedBillCards(new Map([['card', [bill]]]), [{ id: 'card', rotulo: 'Cartão' }],
      totals, at('2026-10-30')), [], 'pagamento igual à soma das compras do ciclo zera a fatura');
  } finally { db.close(); }
});

test('sem billForecastDate a estimativa continua recortando pela data', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT,
      raw_synced_data TEXT)`);
    const insert = db.prepare(`INSERT INTO transactions
      (acct, amount, date, isParent, tombstone, transferred_id, category, notes, imported_description,
       raw_synced_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const row of [
      ['card', -400000, 20261005, 0, 0, null, null, null, null, null],
      ['card', -100000, 20260929, 0, 0, null, null, null, null, null],
      ['card', -150000, 20260930, 0, 0, null, null, null, null, null],
      ['card', 25000, 20261001, 0, 0, null, null, null, null, null],
      ['card', 495000, 20261030, 0, 0, 'pay', null, null, null, null],
    ]) insert.run(...row);
    const bill = normalizeBill({ id: 'prev', closingDate: '2026-09-29', dueDate: '2026-10-05', totalAmount: 0 });
    const totals = (id, from, to, today, _unused, forecast) => fetchClosedBillTotals(id, from, to, today, db, forecast);
    const pending = closedBillCards(new Map([['card', [bill]]]), [{ id: 'card', rotulo: 'Cartão' }],
      totals, at('2026-10-30'))[0];
    assert.equal(pending.detail.purchases.amount, 550000, 'inclui juros e exclui a compra do dia do fechamento');
    assert.equal(pending.detail.credits.amount, 25000, 'estorno dentro da janela continua abatendo');
    assert.equal(pending.amount, 30000);
  } finally { db.close(); }
});

// O ciclo ABERTO precisa da mesma atribuição: a compra do dia do fechamento que
// a Pluggy joga na fatura seguinte saía da fechada (previsão de outro mês) e
// ficava de fora da aberta (data fora da janela) — sumia das duas estimativas.
test('ciclo aberto atribui pelo billForecastDate: nada some nem conta duas vezes', () => {
  const db = new Database(':memory:');
  const asInt = iso => Number(iso.replaceAll('-', ''));
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT,
      raw_synced_data TEXT)`);
    const insert = db.prepare(`INSERT INTO transactions
      (acct, amount, date, isParent, tombstone, transferred_id, category, notes, imported_description,
       raw_synced_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const forecast = month => JSON.stringify({ 'creditCardMetadata.billForecastDate': month });
    for (const row of [
      // Compra no dia do fechamento (29/10) que o banco põe na fatura de dezembro.
      ['card', -100000, 20261029, 0, 0, null, null, null, null, forecast('2026-12')],
      // Compras e juros da fatura de novembro.
      ['card', -400000, 20261005, 0, 0, null, null, null, null, forecast('2026-11')],
      ['card', -150000, 20260930, 0, 0, null, null, null, null, forecast('2026-11')],
      // Compra de dezembro e compra datada em novembro que o banco põe em novembro.
      ['card', -25000, 20261103, 0, 0, null, null, null, null, forecast('2026-12')],
      ['card', -7000, 20261110, 0, 0, null, null, null, null, forecast('2026-11')],
      ['card', 495000, 20261030, 0, 0, 'pay', null, null, null, null],
    ]) insert.run(...row);
    const bill = normalizeBill({ id: 'prev', closingDate: '2026-09-29', dueDate: '2026-10-05', totalAmount: 0 });
    const today = at('2026-10-30');
    const closed = closedBillWindow([bill], today);
    const open = openBillWindow(bill, today);
    assert.deepEqual([closed.from, closed.to, closed.due], ['2026-09-29', '2026-10-29', '2026-11-05']);
    assert.deepEqual([open.from, open.to, open.due], ['2026-10-29', '2026-11-29', '2026-12-05']);
    const closedTotals = fetchClosedBillTotals('card', closed.from, closed.to, '2026-10-30', db,
      closed.due.slice(0, 7));
    const cycle = fetchCardCyclePurchases('card', asInt(open.from), asInt(open.to), 20261030, db,
      open.due.slice(0, 7));
    assert.deepEqual([closedTotals.purchases, closedTotals.purchaseCount], [557000, 3],
      'fechada: a compra do dia 29 com previsão de dezembro sai');
    assert.deepEqual([cycle.total, cycle.posted.amount, cycle.future.amount], [125000, 100000, 25000],
      'aberta: a compra do dia do fechamento entra');
    assert.equal(closedTotals.purchases + cycle.total, 682000,
      'conservação: toda compra do período está em exatamente uma das duas estimativas');
    const upcoming = upcomingCardBills({
      billsByAccount: new Map([['card', [bill]]]),
      cards: [{ id: 'card', rotulo: 'Cartão', balance: -682000 }],
      ledger: {
        closedTotals: (id, from, to, todayIso, _unused, forecastMonth) =>
          fetchClosedBillTotals(id, from, to, todayIso, db, forecastMonth),
        cyclePurchases: (id, from, to, todayIso, forecastMonth) =>
          fetchCardCyclePurchases(id, asInt(from), asInt(to), asInt(todayIso), db, forecastMonth),
      },
      end: '2026-12-31', now: today,
    });
    const byCycle = Object.fromEntries(upcoming.bills.map(b => [b.cycle, b.amount]));
    assert.deepEqual(byCycle, { closed: 62000, open: 125000 },
      'fechada abatida do pagamento e ciclo aberto com a compra do dia do fechamento');
  } finally { db.close(); }
});

// A previsão do payload congela na primeira importação. Quando o banco revisa
// a fatura da parcela, o contexto atualizado (`installments.json` + `bills.json`)
// manda: a parcela conta no mês do vencimento publicado, mesmo que o payload diga
// outro mês e a data do razão esteja fora da janela do ciclo. Sem contexto vale
// a previsão importada; sem nenhuma das duas, a data do lançamento.
// Há emissor que manda no `billForecastDate` o mês da COMPRA: num cartão que
// fecha dia 15 e vence dia 25, a compra de 27/10 chega com "2026-10", mas a
// fatura de outubro fechou em 15/10 — ela é da de novembro. Confiar na previsão
// tirava a compra da aberta (mês ≠ 2026-11) sem pô-la na fechada (paga).
test('previsão que aponta para fatura já fechada antes da compra segue a data', () => {
  const db = new Database(':memory:');
  const asInt = iso => Number(iso.replaceAll('-', ''));
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT,
      raw_synced_data TEXT)`);
    const insert = db.prepare(`INSERT INTO transactions
      (acct, amount, date, isParent, tombstone, transferred_id, category, notes, imported_description,
       raw_synced_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const forecast = month => JSON.stringify({ 'creditCardMetadata.billForecastDate': month });
    for (const row of [
      // Ciclo de setembro (16/09–15/10), com o mês da compra na previsão.
      ['card', -9990, 20260927, 0, 0, null, null, null, null, forecast('2026-09')],
      ['card', 10339, 20261022, 0, 0, null, null, 'AUT. PGTO. BOLETO REGISTRADO', null, forecast('2026-10')],
      // Ciclo aberto (16/10–15/11): mesmo padrão.
      ['card', -9990, 20261027, 0, 0, null, null, null, null, forecast('2026-10')],
      ['card', -349, 20261027, 0, 0, null, null, null, null, forecast('2026-10')],
      // Juros do dia seguinte ao fechamento continuam na fatura que fechou.
      ['card', -500, 20261016, 0, 0, null, null, null, null, forecast('2026-10')],
    ]) insert.run(...row);
    const bill = normalizeBill({ id: 'out', closingDate: '2026-10-15', dueDate: '2026-10-25', totalAmount: 0 });
    const open = openBillWindow(bill, at('2026-11-15'));
    assert.deepEqual([open.from, open.to, open.due], ['2026-10-15', '2026-11-15', '2026-11-25']);
    const cycle = fetchCardCyclePurchases('card', asInt(open.from), asInt(open.to), 20261115, db,
      open.due.slice(0, 7));
    assert.equal(cycle.total, 10339, 'as compras de 27/10 entram na fatura de novembro');
    const closed = fetchClosedBillTotals('card', '2026-09-15', '2026-10-15', '2026-11-15', db, '2026-10');
    assert.deepEqual([closed.purchases, closed.purchaseCount], [10490, 2],
      'fechada de outubro: compra de 27/09 + juros de 16/10, sem as de 27/10');
  } finally { db.close(); }
});

// Cartão que fecha dia 31: em fevereiro a janela aberta termina em 28/02.
// Recuar 28/02 um mês dava 28/01, e o juro de 01/02 da fatura de fevereiro
// (fechada em 31/01) perdia a previsão só na aberta — contava nas duas.
test('previsão de fatura fechada respeita o dia de fechamento original em fevereiro', () => {
  const db = new Database(':memory:');
  const asInt = iso => Number(iso.replaceAll('-', ''));
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT,
      raw_synced_data TEXT)`);
    db.prepare(`INSERT INTO transactions
      (acct, amount, date, isParent, tombstone, transferred_id, category, notes, imported_description,
       raw_synced_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('card', -1200, 20260201, 0, 0, null, null, null, null,
        JSON.stringify({ 'creditCardMetadata.billForecastDate': '2026-02' }));
    const bill = normalizeBill({ id: 'dez', closingDate: '2025-12-31', dueDate: '2026-01-05', totalAmount: 0 });
    const today = at('2026-02-02');
    const closed = closedBillWindow([bill], today);
    const open = openBillWindow(bill, today);
    assert.deepEqual([closed.to, closed.due, open.from, open.to, open.due],
      ['2026-01-31', '2026-02-05', '2026-01-31', '2026-02-28', '2026-03-05']);
    const closedTotals = fetchClosedBillTotals('card', closed.from, closed.to, '2026-02-02', db,
      closed.due.slice(0, 7));
    const cycle = fetchCardCyclePurchases('card', asInt(open.from), asInt(open.to), 20260202, db,
      open.due.slice(0, 7));
    assert.equal(closedTotals.purchases, 1200, 'o juro fica na fatura que fechou em 31/01');
    assert.equal(cycle.total, 0, 'e não conta de novo na aberta');
  } finally { db.close(); }
});

test('contexto atualizado da parcela corrige o mês da fatura sobre a previsão congelada', () => {
  const db = new Database(':memory:');
  const asInt = iso => Number(iso.replaceAll('-', ''));
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT,
      raw_synced_data TEXT)`);
    const insert = db.prepare(`INSERT INTO transactions
      (acct, amount, date, isParent, tombstone, transferred_id, category, notes, imported_description,
       raw_synced_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const payload = (id, month) => month
      ? JSON.stringify({ id, 'creditCardMetadata.billForecastDate': month }) : null;
    for (const row of [
      // Previsão congelada em dezembro, mas o banco já publicou a fatura de novembro.
      ['card', -100000, 20261010, 0, 0, null, null, 'Corrigida', null, payload('pluggy-1', '2026-12')],
      // Contexto de dezembro com data fora da janela: a consulta precisa trazer a linha.
      ['card', -50000, 20261005, 0, 0, null, null, 'Contexto', null, payload('pluggy-2', '2026-09')],
      // Sem contexto, a previsão importada continua atribuindo dezembro.
      ['card', -30000, 20261010, 0, 0, null, null, 'Previsão', null, payload('pluggy-3', '2026-12')],
      // Sem contexto nem previsão, a data do razão decide.
      ['card', -20000, 20261110, 0, 0, null, null, 'Data', null, null],
      ['card', 495000, 20261030, 0, 0, 'pay', null, null, null, null],
    ]) insert.run(...row);
    writeCycleCaches({
      'pluggy-1': { purchaseDate: '2026-10-10', billId: 'bill-nov', billForecastDate: '2026-12' },
      'pluggy-2': { purchaseDate: '2026-10-05', billId: 'bill-dec', billForecastDate: '2026-09' },
    }, [{ id: 'bill-nov', dueDate: '2026-11-05' }, { id: 'bill-dec', dueDate: '2026-12-05' }]);

    const bill = normalizeBill({ id: 'prev', closingDate: '2026-09-29', dueDate: '2026-10-05', totalAmount: 0 });
    const today = at('2026-10-30');
    const closed = closedBillWindow([bill], today);
    const open = openBillWindow(bill, today);
    const closedTotals = fetchClosedBillTotals('card', closed.from, closed.to, '2026-10-30', db,
      closed.due.slice(0, 7));
    assert.deepEqual([closedTotals.purchases, closedTotals.purchaseCount], [100000, 1],
      'novembro: só a parcela corrigida para a fatura de novembro');
    const cycle = fetchCardCyclePurchases('card', asInt(open.from), asInt(open.to), 20261030, db,
      open.due.slice(0, 7));
    assert.deepEqual([cycle.total, cycle.posted.amount, cycle.future.amount], [100000, 80000, 20000],
      'dezembro: contexto (fora da janela) e previsão importada, sem a parcela corrigida para novembro');
    assert.equal(closedTotals.purchases + cycle.total, 200000,
      'conservação: cada compra conta em exatamente um dos ciclos');
  } finally {
    clearCycleCaches();
    db.close();
  }
});

test('razão: intervalo exclusivo/inclusivo, splits, tombstones, vínculo e corte em hoje', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT,
      raw_synced_data TEXT)`);
    const insert = db.prepare(`INSERT INTO transactions
      (acct, amount, date, isParent, tombstone, transferred_id, category, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const row of [
      ['card', -999, 20260828, 0, 0, null, null, null], ['card', -1000, 20260829, 0, 0, null, null, null],
      ['card', -2000, 20260928, null, 0, null, null, null], ['card', -999, 20260929, 0, 0, null, null, null],
      ['card', -999, 20260901, 1, 0, null, null, null], ['card', -999, 20260901, 0, 1, null, null, null],
      ['card', 999, 20260928, 0, 0, 'x', null, null], ['card', 400, 20260929, 0, 0, 'x', null, null],
      ['card', 999, 20260929, 0, 0, null, 'cat', null], ['card', 999, 20260929, 0, 0, '', 'cat', null],
      ['card', 250, 20260915, 0, 0, null, 'cat', null],
      // Importado sem vínculo, mas com descrição de pagamento, é pagamento e não crédito.
      ['card', 700, 20260930, 0, 0, null, null, 'PGTO.BOLETO REGISTRADO'],
      ['card', 999, 20261005, 0, 0, 'x', null, null], ['other', -999, 20260901, 0, 0, null, null, null],
    ]) insert.run(...row);
    assert.deepEqual(fetchClosedBillTotals('card', '2026-08-28', '2026-09-28', '2026-10-04', db),
      { purchases: 3000, purchaseCount: 2, payments: 1100, cyclePayments: 999, credits: 250, creditCount: 1 });
  } finally { db.close(); }
});

test('fingerprint usa conta e fechamento: novo valor e Bill real não realertam; falha não consome', () => {
  const estimated = cards([base()], '2026-10-04');
  const fp = buildAlertFingerprint({ closedBillCards: estimated });
  assert.deepEqual(fp.closedBills, ['card:2026-09-28']);
  assert.deepEqual(alertTypesChanged({}, fp), ['closed-bill']);
  const real = buildAlertFingerprint({ closedBillCards: [{ ...estimated[0], estimated: false, amount: 999 }] });
  assert.deepEqual(alertTypesChanged(fp, real), []);
  assert.deepEqual(alertFingerprintAfterDelivery({}, fp, []).closedBills, []);
  assert.deepEqual(alertFingerprintAfterDelivery({}, fp, ['closed-bill']).closedBills, fp.closedBills);
  assert.deepEqual(alertTypesChanged({ overdueIds: [] }, buildAlertFingerprint({})), []);
});

test('push mostra estimativa, prazo e respeita 38 caracteres com valor alto', () => {
  const pending = { ...cards([base()], '2026-10-04')[0], name: 'Cartão sintético com nome extenso', amount: 12345678 };
  const notifications = buildAlertNotifications({ closedBillCards: [pending] });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].path, '/contas');
  assert.match(notifications[0].body, /~R\$.*até 05\/10/);
  for (const line of notifications[0].body.split('\n')) assert.ok([...line].length <= 38, line);
});

test('Agenda mostra fatura no vencimento nominal e prazo útil, em HTML/texto; ausente nos outros dias e se quitada', () => {
  const pending = cards([base()], '2026-10-04')[0];
  for (const date of ['2026-10-04', '2026-10-05']) {
    const doc = buildMorningBriefingDocument({ date, closedBillCards: [pending] }, getTheme(), { publicUrl: 'https://example.test' });
    assert.match(doc.html, /Fatura fechada a pagar/);
    assert.match(doc.text, /Cartão Sintético: ~R\$\s1\.234,56 \(estimada, até 05\/10\)/);
    assert.match(doc.html, /\/contas/);
    const real = buildMorningBriefingDocument({ date, closedBillCards: [{ ...pending, estimated: false }] }, getTheme());
    assert.doesNotMatch(real.text, /estimada|~R\$/);
  }
  for (const date of ['2026-10-03', '2026-10-06']) {
    const doc = buildMorningBriefingDocument({ date, closedBillCards: [pending] }, getTheme());
    assert.doesNotMatch(doc.text, /Fatura fechada a pagar/);
  }
  const paid = buildMorningBriefingDocument({ date: '2026-10-04', closedBillCards: [{ ...pending, amount: 0 }] }, getTheme());
  assert.doesNotMatch(paid.html, /Fatura fechada a pagar/);
});

// Faturas que saem do banco na janela: a fechada pelo prazo útil e um ciclo por
// mês, estimado pelas compras já lançadas mais os agendamentos no cartão.
const realBill = () => normalizeBill({ id: 'new', closingDate: '2026-09-28', dueDate: '2026-10-04', totalAmount: 1300,
  payments: [{ amount: 100, paymentDate: '2026-10-02' }] });
/** Compras de um ciclo a partir do total: uma compra já feita, nenhuma futura.
 * @param {number} total */
const purchasesOf = total => ({ total, posted: { count: total ? 1 : 0, amount: total },
  future: { count: 0, amount: 0 }, credits: { count: 0, amount: 0 },
  futureCredits: { count: 0, amount: 0 },
  largest: total ? { name: 'Compra', amount: total } : null });
/** @param {string} iso @param {string} end
 * @param {{bills?: any[], cycles?: Record<string, number|ReturnType<typeof purchasesOf>>, scheduled?: any[],
 *   balance?: number, totals?: () => {purchases: number, purchaseCount: number, payments: number}}} [options]
 *   ciclo por data de início: o total, ou as partes prontas */
const upcoming = (iso, end, { bills = [realBill()], cycles = { '2026-09-28': 50000, '2026-10-28': 7000 },
  scheduled = [], balance, totals = () => ({ purchases: 0, purchaseCount: 0, payments: 0 }) } = {}) => upcomingCardBills({
  billsByAccount: new Map([['card', bills]]),
  cards: [{ id: 'card', rotulo: 'Cartão Sintético', ...(balance === undefined ? {} : { balance }) }],
  ledger: {
    closedTotals: totals,
    cyclePurchases: (_id, from) => {
      const cycle = cycles[from] ?? 0;
      return typeof cycle === 'number' ? purchasesOf(cycle) : cycle;
    },
  },
  scheduled, end, now: at(iso),
});
const shape = result => result.bills.map(b => [b.date, b.amount, b.estimated, b.cycle]);

test('faturas da janela: fechada no prazo útil e um ciclo aberto por mês, até o fim', () => {
  const scheduled = [{ account: 'card', date: '2026-10-10', amount: -2500 },
    { account: 'card', date: '2026-11-10', amount: -2500 }, { account: 'outra', date: '2026-10-10', amount: -9999 },
    { account: 'card', date: '2026-10-11', amount: 4000 }];
  assert.deepEqual(shape(upcoming('2026-10-01', '2026-11-30', { scheduled })), [
    ['2026-10-05', 120000, false, 'closed'], ['2026-11-04', 52500, true, 'open']]);
  // Janela maior alcança o ciclo seguinte; o de janeiro fica fora.
  assert.deepEqual(shape(upcoming('2026-10-01', '2026-12-11', { scheduled })), [
    ['2026-10-05', 120000, false, 'closed'], ['2026-11-04', 52500, true, 'open'],
    ['2026-12-04', 9500, true, 'open']]);
  assert.equal(upcoming('2026-10-01', '2026-11-30').bills[0].name, 'Cartão Sintético');
  assert.equal(upcoming('2026-10-01', '2026-11-30').bills[0].cardId, 'card');
});

test('faturas da janela: vencida na carência é de hoje, depois dela é rotativo; ciclo sem compra não vira fatura', () => {
  assert.deepEqual(shape(upcoming('2026-10-06', '2026-10-31'))[0], ['2026-10-06', 120000, false, 'closed']);
  assert.deepEqual(shape(upcoming('2026-10-08', '2026-10-31'))[0], ['2026-10-08', 120000, false, 'revolving']);
  assert.deepEqual(shape(upcoming('2026-10-01', '2026-12-11', { cycles: {} })),
    [['2026-10-05', 120000, false, 'closed']]);
});

// Onde cairia uma compra hipotética do cenário da Projeção: o calendário dos
// ciclos abertos vem mesmo quando o ciclo ainda não tem compra nenhuma.
test('faturas da janela: o calendário dos ciclos abertos vem com ou sem valor', () => {
  const semCompras = upcoming('2026-10-01', '2026-12-11', { cycles: {} });
  assert.deepEqual(shape(semCompras), [['2026-10-05', 120000, false, 'closed']]);
  assert.deepEqual(semCompras.cycles, [
    { cardId: 'card', from: '2026-09-28', to: '2026-10-28', start: '2026-09-29', date: '2026-11-04' },
    { cardId: 'card', from: '2026-10-28', to: '2026-11-28', start: '2026-10-29', date: '2026-12-04' },
  ]);
  // O ciclo que vence depois da janela não entra.
  assert.equal(upcoming('2026-10-01', '2026-11-30').cycles.length, 1);
});

// A fatura estimada carrega a conta que produz o valor: o que o razão já tem
// (até hoje e com data futura) e os agendamentos no cartão. As partes somam o
// valor, e o maior item vem de qualquer das fontes.
test('faturas da janela: a estimada traz as partes que somam o valor e o maior item', () => {
  const scheduled = [
    { account: 'card', date: '2026-11-10', amount: -2500, name: 'Assinatura' },
    { account: 'card', date: '2026-11-25', amount: -90000, name: 'Compra agendada' },
    { account: 'card', date: '2026-11-11', amount: 4000, name: 'Estorno agendado' },
    { account: 'outra', date: '2026-11-10', amount: -9999, name: 'Outra conta' },
  ];
  const cycles = {
    '2026-09-28': { total: 51000, posted: { count: 3, amount: 50000 }, future: { count: 1, amount: 1000 },
      credits: { count: 0, amount: 0 }, futureCredits: { count: 0, amount: 0 },
      largest: { name: 'Mercado', amount: 30000 } },
    '2026-10-28': { total: 7000, posted: { count: 0, amount: 0 }, future: { count: 2, amount: 7000 },
      credits: { count: 0, amount: 0 }, futureCredits: { count: 0, amount: 0 },
      largest: { name: 'Parcela', amount: 5000 } },
  };
  const [closed, current, next] = upcoming('2026-10-01', '2026-12-11', { scheduled, cycles }).bills;
  assert.equal(closed.detail, null, 'a fechada publicada pelo banco não é estimativa');
  assert.deepEqual(current.detail, { state: 'open', start: '2026-09-29', end: '2026-10-28',
    posted: { count: 3, amount: 50000 }, future: { count: 1, amount: 1000 },
    credits: { count: 0, amount: 0 }, futureCredits: { count: 0, amount: 0 },
    scheduled: { count: 0, amount: 0 }, largest: { name: 'Mercado', amount: 30000 } });
  assert.deepEqual(next.detail, { state: 'open', start: '2026-10-29', end: '2026-11-28',
    posted: { count: 0, amount: 0 }, future: { count: 2, amount: 7000 },
    credits: { count: 0, amount: 0 }, futureCredits: { count: 0, amount: 0 },
    scheduled: { count: 2, amount: 92500 }, largest: { name: 'Compra agendada', amount: 90000 } });
  for (const bill of [current, next]) {
    const { posted, future, credits, futureCredits, scheduled: agenda } = /** @type {any} */ (bill.detail);
    assert.equal(posted.amount + future.amount - credits.amount - futureCredits.amount + agenda.amount,
      bill.amount, 'as partes somam o valor da fatura');
  }
});

// Estorno do ciclo abate o valor da fatura; a parte `credits` explica a diferença.
test('faturas da janela: estorno no ciclo abate a fatura e vira a parte de créditos', () => {
  const result = upcoming('2026-10-01', '2026-11-30', {
    cycles: { '2026-09-28': { total: 1000, posted: { count: 1, amount: 1000 },
      future: { count: 0, amount: 0 }, credits: { count: 1, amount: 100 },
      futureCredits: { count: 0, amount: 0 },
      largest: { name: 'Compra', amount: 1000 } } },
  });
  const open = result.bills.find(bill => bill.cycle === 'open');
  assert.equal(open.amount, 900);
  const detail = /** @type {any} */ (open.detail);
  assert.deepEqual(detail.credits, { count: 1, amount: 100 });
  assert.deepEqual(detail.futureCredits, { count: 0, amount: 0 });
  assert.equal(detail.posted.amount + detail.future.amount - detail.credits.amount
    - detail.futureCredits.amount + detail.scheduled.amount, open.amount);
});

// O estorno com data futura não está na dívida de hoje: ele abate DEPOIS do
// limite, não dentro dele. Limite 800, compras lançadas 1.000, estorno futuro
// 100 ⇒ 700.
test('faturas da janela: estorno futuro abate depois do limite da dívida de hoje', () => {
  const paga = normalizeBill({ id: 'paga', closingDate: '2026-09-28', dueDate: '2026-10-04',
    totalAmount: 100, payments: [{ paymentDate: '2026-10-02', amount: 100 }] });
  const result = upcoming('2026-10-01', '2026-11-30', {
    bills: [paga], balance: -80000,
    cycles: { '2026-09-28': { total: 90000, posted: { count: 1, amount: 100000 },
      future: { count: 0, amount: 0 }, credits: { count: 0, amount: 0 },
      futureCredits: { count: 1, amount: 10000 },
      largest: { name: 'Compra', amount: 100000 } } },
  });
  const open = result.bills.find(bill => bill.cycle === 'open');
  const detail = /** @type {any} */ (open.detail);
  assert.equal(detail.posted.amount, 80000, 'o limite usa só as compras já lançadas');
  assert.deepEqual(detail.futureCredits, { count: 1, amount: 10000 });
  assert.equal(open.amount, 70000, 'o estorno futuro abate por cima do limite');
  assert.equal(detail.posted.amount + detail.future.amount - detail.credits.amount
    - detail.futureCredits.amount + detail.scheduled.amount, open.amount,
  'as partes continuam somando o valor da fatura');
});

// Rotativo (fatura publicada antiga não paga) e fatura fechada ESTIMADA são
// obrigações distintas, as duas dentro da dívida de hoje: o limite do primeiro
// ciclo subtrai a soma. Quando a fechada é a mesma fatura publicada do saldo,
// continua valendo o máximo, para não contar duas vezes.
test('faturas da janela: rotativo e fechada estimada somam no limite; publicada igual é máximo', () => {
  const rotativo = normalizeBill({ id: 'old', closingDate: '2026-07-28', dueDate: '2026-08-04',
    totalAmount: 300, payments: [] });
  const comEstimada = upcoming('2026-09-05', '2026-10-31', {
    bills: [rotativo], balance: -100000,
    totals: () => ({ purchases: 20000, purchaseCount: 1, payments: 0 }),
    cycles: { '2026-08-28': 80000 },
  });
  const aberto = comEstimada.bills.find(bill => bill.cycle === 'open');
  assert.equal(/** @type {any} */ (aberto.detail).posted.amount, 50000,
    'dívida 1.000 − rotativo 300 − fechada estimada 200 = 500');

  const publicada = normalizeBill({ id: 'atual', closingDate: '2026-09-28', dueDate: '2026-10-04',
    totalAmount: 300, payments: [] });
  const mesma = upcoming('2026-10-01', '2026-11-30', {
    bills: [publicada], balance: -100000, cycles: { '2026-09-28': 80000 },
  });
  assert.equal(/** @type {any} */ (mesma.bills.find(bill => bill.cycle === 'open').detail).posted.amount,
    70000, 'a fechada publicada é a mesma obrigação do saldo: subtrai uma vez');
});

// Crédito que sobrou do ciclo anterior já está na dívida de hoje: a parte do
// razão do primeiro ciclo aberto não pode passar dela. Futuros e agendamentos
// continuam somando por cima.
test('faturas da janela: o primeiro ciclo aberto é limitado pela dívida de hoje', () => {
  const paga = normalizeBill({ id: 'paga', closingDate: '2026-09-28', dueDate: '2026-10-04',
    totalAmount: 100, payments: [{ paymentDate: '2026-10-02', amount: 100 }] });
  const result = upcoming('2026-10-01', '2026-12-11', {
    bills: [paga], balance: -80000,
    cycles: { '2026-09-28': { total: 105000, posted: { count: 1, amount: 100000 },
      future: { count: 1, amount: 5000 }, credits: { count: 0, amount: 0 },
      futureCredits: { count: 0, amount: 0 },
      largest: { name: 'Compra', amount: 100000 } }, '2026-10-28': 7000 },
    scheduled: [{ account: 'card', date: '2026-10-10', amount: -2500 }],
  });
  const open = result.bills.find(bill => bill.cycle === 'open');
  const detail = /** @type {any} */ (open.detail);
  assert.equal(detail.posted.amount, 80000, 'o razão fica na dívida de hoje');
  assert.equal(detail.future.amount, 5000, 'lançamento futuro soma por cima');
  assert.equal(open.amount, 80000 + 5000 + 2500);
  assert.equal(detail.posted.amount + detail.future.amount - detail.credits.amount
    - detail.futureCredits.amount + detail.scheduled.amount, open.amount);
  // O ciclo seguinte não é limitado pela dívida de hoje.
  assert.equal(result.bills.filter(bill => bill.cycle === 'open')[1].amount, 7000);
});

// Vencimento no dia 31 e ciclo que fecha em fevereiro: o prazo é o fim de fevereiro
// (28/02/2027, domingo → 01/03), não o "31 de fevereiro" que o JavaScript leva a 3 de março.
test('faturas da janela: vencimento no dia 31 prende no fim do mês curto', () => {
  const bill = normalizeBill({ id: 'jan', closingDate: '2027-01-22', dueDate: '2027-01-31', totalAmount: 500, payments: [] });
  const result = upcoming('2027-01-25', '2027-03-31', { bills: [bill], cycles: { '2027-01-22': 10000 } });
  assert.deepEqual(result.cycles[0], { cardId: 'card', from: '2027-01-22', to: '2027-02-22', start: '2027-01-23', date: '2027-03-01' });
  assert.equal(result.bills.find(b => b.cycle === 'open').date, '2027-03-01');
});

test('faturas da janela: cartão sem fechamento conhecido volta sem data, nunca com valor zero', () => {
  const semData = normalizeBill({ id: 'x', dueDate: '2026-10-04', totalAmount: 900 });
  const result = upcoming('2026-10-01', '2026-12-11', { bills: [semData] });
  assert.deepEqual(result, { bills: [], undated: ['card'], cycles: [] });
  assert.deepEqual(upcoming('2026-10-01', '2026-12-11', { bills: [] }).undated, ['card']);
});

// Saldo POSITIVO do cartão (pagamento a maior) é crédito a abater os ciclos
// projetados, em ordem: o que sobrar de um ciclo passa para o seguinte e a
// fatura nunca fica negativa.
const paidBill = () => normalizeBill({ id: 'paga', closingDate: '2026-09-28', dueDate: '2026-10-04',
  totalAmount: 100, payments: [{ paymentDate: '2026-10-02', amount: 100 }] });
/** Uma compra futura no ciclo, a partir do valor total. @param {number} amount */
const futureCycle = amount => ({ total: amount, posted: { count: 0, amount: 0 },
  future: { count: 1, amount }, credits: { count: 0, amount: 0 },
  futureCredits: { count: 0, amount: 0 }, largest: { name: 'Compra futura', amount } });

test('faturas da janela: saldo positivo do cartão abate a compra futura e zera a fatura', () => {
  const result = upcoming('2026-10-01', '2026-11-30', {
    bills: [paidBill()], balance: 10000, cycles: { '2026-09-28': futureCycle(10000) },
  });
  assert.deepEqual(result.bills, [], 'crédito de 100 cobre a compra futura de 100');
});

test('faturas da janela: crédito do saldo passa para o ciclo seguinte e a fatura nunca fica negativa', () => {
  const result = upcoming('2026-10-01', '2026-12-11', {
    bills: [paidBill()], balance: 10000, cycles: {},
    scheduled: [{ account: 'card', date: '2026-10-10', amount: -6000 },
      { account: 'card', date: '2026-11-10', amount: -8000 }],
  });
  assert.deepEqual(shape(result), [['2026-12-04', 4000, true, 'open']]);
  const detail = /** @type {any} */ (result.bills[0].detail);
  assert.deepEqual(detail.carriedCredit, { amount: 4000 }, 'o 1º ciclo consumiu 60 e sobrou 40');
  assert.equal(detail.posted.amount + detail.future.amount - detail.credits.amount
    - detail.futureCredits.amount + detail.scheduled.amount - detail.carriedCredit.amount,
  result.bills[0].amount);
});

test('faturas da janela: saldo positivo sem nada projetado não vira fatura', () => {
  const result = upcoming('2026-10-01', '2026-12-11', { bills: [paidBill()], balance: 10000, cycles: {} });
  assert.deepEqual(result.bills, []);
  assert.equal(result.cycles.length, 2, 'o calendário dos ciclos continua');
});

test('fatura estimada: pago no ciclo além da fatura anterior abate; sem quitar ou sem total publicado, não', () => {
  const totals = cyclePayments => ({ purchases: 100000, purchaseCount: 3, payments: 10000, cyclePayments });
  const [comExcedente] = cards([base()], '2026-10-04', totals(50000 + 7000));
  assert.equal(comExcedente.amount, 100000 - 10000 - 7000);
  assert.deepEqual(comExcedente.detail.carriedPayment, { amount: 7000 });
  for (const cyclePayments of [50000, 30000, 0]) {
    const [bill] = cards([base()], '2026-10-04', totals(cyclePayments));
    assert.equal(bill.amount, 90000);
    assert.equal('carriedPayment' in bill.detail, false);
  }
  // Ciclo pulado: a fatura que fechou em `from` não foi publicada.
  assert.equal(cards([base()], '2026-11-01', totals(80000))[0].amount, 90000);
  // Pagamento além do devido nunca deixa a fatura negativa.
  assert.equal(cards([base()], '2026-10-04', totals(500000)).length, 0);
});

test('compra à vista movida de fatura pelo banco segue a previsão atual, nas duas estimativas', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE transactions(acct TEXT, amount INTEGER, date INTEGER, isParent INTEGER,
      tombstone INTEGER, transferred_id TEXT, category TEXT, notes TEXT, imported_description TEXT, raw_synced_data TEXT)`);
    const insert = db.prepare(`INSERT INTO transactions (acct, amount, date, isParent, tombstone, raw_synced_data)
      VALUES ('card', ?, ?, 0, 0, ?)`);
    const raw = (id, month) => JSON.stringify({ id, 'creditCardMetadata.billForecastDate': month });
    insert.run(-28116, 20261129, raw('movida', '2026-12'));
    insert.run(-1000, 20261128, raw('parada', '2026-12'));
    const detalhe = billForecastDate => ({ purchaseDate: null, billId: null, billForecastDate });
    writeCycleCaches({ movida: detalhe('2027-01'), parada: detalhe('2026-12') });
    const fechada = fetchClosedBillTotals('card', '2026-10-29', '2026-11-29', '2026-12-01', db, '2026-12');
    const aberta = fetchCardCyclePurchases('card', 20261129, 20261229, 20261201, db, '2027-01');
    assert.equal(fechada.purchases, 1000);
    assert.equal(aberta.total, 28116);
    // Previsão impossível (fatura fechada antes da compra) continua descartada, mesmo vinda da leitura atual.
    writeCycleCaches({ movida: detalhe('2026-10'), parada: detalhe('2026-12') });
    assert.equal(fetchClosedBillTotals('card', '2026-10-29', '2026-11-29', '2026-12-01', db, '2026-12').purchases, 29116);
  } finally { clearCycleCaches(); db.close(); }
});
