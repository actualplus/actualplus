'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { readUncapturedDebits } = require('../actual/debito-sem-captura.js');
const { collectPendencias, fromUncapturedDebit } = require('../actual/pendencias.js');

function ledger(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT, name TEXT);
    INSERT INTO accounts VALUES ('cc', 'Banco Exemplo'), ('cc2', 'Banco Exemplo'), ('card', 'Banco Exemplo');
    CREATE TABLE transactions (id TEXT, acct TEXT, date INTEGER, amount INTEGER, description TEXT,
      raw_synced_data TEXT, notes TEXT, financial_id TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, transferred_id TEXT);
  `);
  const insert = db.prepare(`INSERT INTO transactions
    (id, acct, date, amount, description, raw_synced_data, notes, financial_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const launch = (id, { acct = 'cc', date = 20261124, amount = -1250, payee = null,
    operationType = 'CARTAO', external = id } = {}) => insert.run(id, acct, date, amount, payee,
    JSON.stringify({ id: external, operationType, type: 'DEBIT', description: 'COMPRA CARTAO DEBITO',
      'paymentData.paymentMethod': operationType === 'PIX' ? 'PIX' : 'OTHER' }), 'Nota manual', external);
  return { db, launch };
}

test('pendência de débito usa o payload e casa captura pela conta, dia e valor', t => {
  const { db, launch } = ledger(t);
  launch('sem-captura');
  launch('captura-outra-conta', { acct: 'cc2', amount: -2300 });
  launch('captura-mesmo-dia', { amount: -2300 });
  launch('captura-outro-dia', { date: 20261123, amount: -2300 });
  launch('vinculada', { amount: -4600 });
  launch('nomeada', { payee: 'loja' });
  launch('pix', { operationType: 'PIX' });
  launch('transferencia', { operationType: 'TED' });
  launch('cartao', { acct: 'card' });
  launch('antiga', { date: 20261024 });
  launch('manual', { external: null });
  const history = {
    gravadas: [{ txId: 'local', contaId: 'cc', dia: '2026-11-24', valor: -2300 }],
    vinculadas: [{ txId: 'vinculada' }],
  };
  const rows = readUncapturedDebits(db, ['cc', 'cc2'], '2026-11-25', () => history);
  const result = collectPendencias({ 'debito-sem-captura': () => fromUncapturedDebit(rows) });
  assert.deepEqual(result.unchecked, []);
  assert.deepEqual(result.items.map(({ id }) => id).sort(),
    ['debito:captura-outra-conta', 'debito:captura-outro-dia', 'debito:sem-captura']);
  assert.deepEqual(result.items.find(item => item.id === 'debito:sem-captura'), {
    id: 'debito:sem-captura', source: 'debito-sem-captura', accountId: 'cc',
    name: 'Banco Exemplo', date: '2026-11-24', amount: -1250,
  });
  const unavailable = collectPendencias({ 'debito-sem-captura': () => fromUncapturedDebit(
    readUncapturedDebits(db, ['cc'], '2026-11-25', () => { throw new Error('capturas indisponíveis'); })) });
  assert.deepEqual(unavailable, { items: [], unchecked: ['debito-sem-captura'] });
});

for (const payee of [null, 'loja']) {
  test(`captura por ID preserva a outra compra de mesmo valor ${payee ? 'com' : 'sem'} favorecido na capturada`, t => {
    const { db, launch } = ledger(t);
    launch('capturada', { payee });
    launch('outra');
    const history = {
      gravadas: [{ txId: 'capturada', contaId: 'cc', dia: '2026-11-24', valor: -1250 }],
      vinculadas: [],
    };
    const rows = readUncapturedDebits(db, ['cc'], '2026-11-25', () => history);
    assert.deepEqual(rows.map(row => row.id), ['outra']);
  });
}

for (const payee of [null, 'loja']) {
  test(`captura com ID antigo preserva compras ambíguas ${payee ? 'com' : 'sem'} favorecido em uma delas`, t => {
    const { db, launch } = ledger(t);
    launch('compra-a', { payee });
    launch('compra-b');
    const history = {
      gravadas: [{ txId: 'id-antigo', contaId: 'cc', dia: '2026-11-24', valor: -1250 }],
      vinculadas: [],
    };
    const rows = readUncapturedDebits(db, ['cc'], '2026-11-25', () => history);
    assert.deepEqual(rows.map(row => row.id), payee ? ['compra-b'] : ['compra-a', 'compra-b']);
  });
}

test('fallback inequívoco considera a compra que sobrou após o vínculo por ID', t => {
  const { db, launch } = ledger(t);
  launch('vinculada');
  launch('capturada');
  const history = {
    gravadas: [{ txId: 'id-antigo', contaId: 'cc', dia: '2026-11-24', valor: -1250 }],
    vinculadas: [{ txId: 'vinculada' }],
  };
  const rows = readUncapturedDebits(db, ['cc'], '2026-11-25', () => history);
  assert.deepEqual(rows, []);
});
