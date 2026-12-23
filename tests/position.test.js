// @ts-check
'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const {
  _fetchFinancialPosition, fetchFinancialPosition,
  _fetchAccountBalanceByRole, fetchAccountBalanceByRole,
} = require('../actual/position.js');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, acct TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0
    );
  `);
  const account = db.prepare(`
    INSERT INTO accounts (id, name, offbudget, closed, tombstone)
    VALUES (?, ?, ?, ?, ?)
  `);
  const transaction = db.prepare(`
    INSERT INTO transactions (id, amount, date, acct, tombstone, isParent)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  account.run('cef', 'Conta Corrente A', 0, 0, 0);
  account.run('visa', 'Visa', 0, 0, 0);
  account.run('loan', 'Empréstimo', 0, 0, 0);
  account.run('usd', 'Conta em Dólar (USD)', 0, 0, 0);
  account.run('off', 'Reserva externa', 1, 0, 0);
  account.run('closed', 'Conta encerrada', 0, 1, 0);
  account.run('deleted', 'Conta apagada', 0, 0, 1);

  transaction.run('cef-old', -780000, 20260808, 'cef', 0, 0);
  transaction.run('visa-old', -1200000, 20260808, 'visa', 0, 0);
  transaction.run('loan-old', -1710000, 20260808, 'loan', 0, 0);
  transaction.run('usd-old', 900000, 20260808, 'usd', 0, 0);
  transaction.run('off-old', 900000, 20260808, 'off', 0, 0);
  transaction.run('closed-old', 900000, 20260808, 'closed', 0, 0);
  transaction.run('deleted-old', 900000, 20260808, 'deleted', 0, 0);
  transaction.run('cef-on-cutoff', 10000, 20260809, 'cef', 0, 0);
  transaction.run('cef-future', 20000, 20260810, 'cef', 0, 0);
  transaction.run('cef-tombstone', 30000, 20260808, 'cef', 1, 0);
  transaction.run('cef-parent', 40000, 20260808, 'cef', 0, 1);
  return db;
}

/**
 * Roda `fn` com a classificação de contas ativa, restaurando depois.
 *
 * A classificação é declarada por ID (`config.actualBudget.contas`), e o nome
 * vem do orçamento — é `actual/accounts.js` que junta os dois. Por isso o
 * fixture abaixo casa os ids do `makeDb()`, e não os nomes: é exatamente a
 * mudança que faz uma renomeação no app do Actual deixar de quebrar a
 * classificação em silêncio.
 */
function comContas({ cartoes = [], emprestimos = [], limites = /** @type {Record<string, number>} */ ({}) }, fn) {
  const ab = config.actualBudget;
  const antes = ab.contas;
  ab.contas = [
    { id: 'cef',  rotulo: 'Conta Corrente A',        papel: 'corrente',   pluggy: false,
      chequeEspecial: limites.cef ?? null },
    { id: 'visa', rotulo: 'Visa',       papel: cartoes.includes('visa') ? 'cartao' : 'corrente',
      pluggy: false, chequeEspecial: null },
    { id: 'loan', rotulo: 'Empréstimo', papel: emprestimos.includes('loan') ? 'emprestimo' : 'corrente',
      pluggy: false, chequeEspecial: null },
    { id: 'off', rotulo: 'Reserva', papel: 'reserva',
      pluggy: false, chequeEspecial: null },
  ];
  try { return fn(); } finally { ab.contas = antes; }
}

/** @returns {ResolvedFinancialProfile} */
function resolvedBank({ contracted = 1000000, used = 500000, unarranged = 0,
  tier = 'ok', origin = 'pluggy-current' } = {}) {
  return {
    actualAccountId: 'cef', kind: 'bank', currency: 'BRL', sourceState: 'current',
    sourceUpdatedAt: '2026-08-24T10:00:00.000Z', creditCard: null,
    overdraft: { contracted, bankContracted: contracted, used, available: Math.max(0, contracted - used),
      unarranged, pct: contracted > 0 ? used / contracted : null,
      tier: /** @type {any} */ (tier),
      usageEstimated: false, origin: /** @type {any} */ (origin) },
  };
}
/** @returns {ResolvedFinancialProfile} */
function resolvedCard({ totalLimit = 1000000, availableLimit = 650000,
  usedLimit = 350000 } = {}) {
  return {
    actualAccountId: 'visa', kind: 'credit-card', currency: 'BRL', sourceState: 'current',
    sourceUpdatedAt: '2026-08-24T10:00:00.000Z', overdraft: null,
    creditCard: { totalLimit, availableLimit, usedLimit, flexible: false,
      customizedLimit: null, lines: [],
      pct: usedLimit / totalLimit, tier: /** @type {any} */ ('normal'), origin: 'pluggy-current' },
  };
}

test('posição usa limite automático atual sem somar cartão à liquidez', () => {
  const db = makeDb();
  try {
    const profiles = new Map([
      ['cef', resolvedBank({ contracted: 1000000, used: 780000 })],
      ['visa', resolvedCard({ totalLimit: 5000000, availableLimit: 3000000 })],
    ]);
    // emprestimos: ['loan'] exclui a conta "Empréstimo" do makeDb() compartilhado
    // da soma de caixa — sem isso o saldo dela (não relacionado a este teste)
    // vaza para liquidezDisponivel e o valor esperado deixa de bater.
    const p = comContas({ cartoes: ['visa'], emprestimos: ['loan'], limites: {} },
      () => _fetchFinancialPosition(db, 20260809, profiles));
    assert.equal(p.limiteTotal, 1000000);
    assert.equal(p.limiteUsado, 780000);
    assert.equal(p.limiteLivre, 220000);
    assert.equal(p.liquidezDisponivel, 220000);
  } finally { db.close(); }
});

test('posição financeira separa caixa, dívidas e limite nas contas BRL on-budget abertas', () => {
  const db = makeDb();
  try {
    const p = comContas({
      cartoes: ['visa'], emprestimos: ['loan'], limites: { cef: 1000000 },
    }, () => _fetchFinancialPosition(db, 20260809));

    assert.equal(p.saldoTotal, -3690000);
    assert.equal(p.caixa, -780000);
    assert.equal(p.limiteUsado, 780000);
    assert.equal(p.limiteLivre, 220000);
    assert.equal(p.liquidezDisponivel, 220000);
    assert.equal(p.contas.some(a => a.name === 'Conta em Dólar (USD)'), false);
  } finally { db.close(); }
});

test('limite estourado não vira folga negativa, e conta positiva não consome limite', () => {
  const db = makeDb();
  try {
    // Conta Corrente A −780.000 + −1.220.000 = −2.000.000 contra limite de 1.000.000.
    db.prepare('INSERT INTO transactions (id, amount, date, acct, tombstone, isParent) VALUES (?,?,?,?,0,0)')
      .run('cef-estouro', -1220000, 20260808, 'cef');
    const estourada = comContas({ cartoes: ['visa'], emprestimos: ['loan'], limites: { cef: 1000000 } },
      () => _fetchFinancialPosition(db, 20260809));
    assert.equal(estourada.limiteUsado, 1000000, 'uso é limitado ao próprio limite');
    assert.equal(estourada.limiteLivre, 0, 'folga nunca é negativa');
    assert.equal(estourada.liquidezDisponivel, 0, 'liquidez nunca é negativa');

    // +3.000.000 deixa a Conta Corrente A em +1.000.000: nada do limite está em uso.
    db.prepare('INSERT INTO transactions (id, amount, date, acct, tombstone, isParent) VALUES (?,?,?,?,0,0)')
      .run('cef-salario', 3000000, 20260808, 'cef');
    const positiva = comContas({ cartoes: ['visa'], emprestimos: ['loan'], limites: { cef: 1000000 } },
      () => _fetchFinancialPosition(db, 20260809));
    assert.equal(positiva.limiteUsado, 0);
    assert.equal(positiva.limiteLivre, 1000000);
    assert.equal(positiva.liquidezDisponivel, 1000000 + 1000000, 'caixa + limite total');
  } finally { db.close(); }
});

test('sem cheque especial o limite é zero conhecido; cheque especial sem limite monitorado é desconhecido (null)', () => {
  const db = makeDb();
  try {
    const semCheque = comContas({ cartoes: ['visa'], emprestimos: ['loan'] },
      () => _fetchFinancialPosition(db, 20260809));
    assert.equal(semCheque.contas.find(conta => conta.id === 'cef').limite, 0,
      'conta sem cheque especial não tem limite, mas o zero é conhecido');

    const semLimiteMonitorado = comContas({ cartoes: ['visa'], emprestimos: ['loan'], limites: { cef: 0 } },
      () => _fetchFinancialPosition(db, 20260809));
    assert.equal(semLimiteMonitorado.contas.find(conta => conta.id === 'cef').limite, null,
      'cheque especial sem limite monitorado não vira zero');
  } finally { db.close(); }
});

test('posição financeira usa data de corte exclusiva', () => {
  const db = makeDb();
  try {
    const antesDoLancamento = _fetchFinancialPosition(db, 20260809);
    const depoisDoLancamento = _fetchFinancialPosition(db, 20260810);

    assert.equal(antesDoLancamento.saldoTotal, -3690000);
    assert.equal(depoisDoLancamento.saldoTotal, -3680000);
  } finally { db.close(); }
});

test('saldoTotal histórico não é afetado por financialProfiles (regressão P1 — pendência do P0)', () => {
  // Simula uma mudança de limite ENTRE o histórico e hoje: se limiteTotal
  // vazasse para saldoTotal, este teste pegaria. saldoTotal é soma pura de
  // transações e não deve variar com financialProfiles.
  const db = makeDb();
  try {
    const semLimite = comContas({ cartoes: ['visa'], emprestimos: ['loan'] },
      () => _fetchFinancialPosition(db, 20260809, new Map()));
    const comLimiteAlto = comContas({ cartoes: ['visa'], emprestimos: ['loan'] },
      () => _fetchFinancialPosition(db, 20260809, new Map([
        ['cef', resolvedBank({ contracted: 99999900, used: 0 })],
      ])));
    assert.equal(semLimite.saldoTotal, comLimiteAlto.saldoTotal);
  } finally { db.close(); }
});

test('posição financeira pública aceita handle injetado sem abrir a base', () => {
  const db = makeDb();
  try {
    assert.equal(fetchFinancialPosition(20260809, db).saldoTotal, -3690000);
  } finally { db.close(); }
});

test('saldo por papel lê a conta Reserva off-budget pelo ID e respeita o corte exclusivo', () => {
  const db = makeDb();
  try {
    db.prepare(`
      INSERT INTO transactions (id, amount, date, acct, tombstone, isParent)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('off-on-cutoff', 100000, 20260809, 'off', 0, 0);

    const antes = comContas({}, () => _fetchAccountBalanceByRole(db, 'reserva', 20260809));
    const depois = comContas({}, () => fetchAccountBalanceByRole('reserva', 20260810, db));

    assert.equal(antes, 900000, 'a conta off-budget entra, mas o lançamento no corte ainda não');
    assert.equal(depois, 1000000, 'a API pública usa o mesmo corte exclusivo');
  } finally { db.close(); }
});

test('saldo por papel devolve null quando a conta configurada não existe mais', () => {
  const db = makeDb();
  const ab = config.actualBudget;
  const antes = ab.contas;
  ab.contas = [{ id: 'ausente', rotulo: 'Reserva', papel: 'reserva' }];
  try {
    assert.equal(_fetchAccountBalanceByRole(db, 'reserva', 20260809), null);
  } finally {
    ab.contas = antes;
    db.close();
  }
});
