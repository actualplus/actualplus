'use strict';
// Empréstimo sem extrato e sem Pluggy usa o custo anual das condições cadastradas
// (Contas > Dívidas > Condições) na escada de destino — inclusive na ordem.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { _loans, _loanRate, buildDestinationLadder } = require('../actual/divida-ou-reserva.js');
const { conditionsStore, applyTerms } = require('../actual/condicoes-divida.js');

const NOW = new Date('2026-06-15T12:00:00');
const TERMS_1 = { tipo: 'prefixado', taxa: { valor: 0.01, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };
const TERMS_2 = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };

/** @param {Array<{id: string, name: string, amount: number}>} rows */
function setupDb(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-condicoes-'));
  const db = new Database(path.join(dir, 'db.sqlite'));
  db.exec(`
    CREATE TABLE accounts (
      id TEXT, name TEXT, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0
    );
    CREATE TABLE transactions (
      acct TEXT, amount INTEGER, date INTEGER, tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0
    );
  `);
  for (const row of rows) {
    db.prepare('INSERT INTO accounts (id, name) VALUES (?, ?)').run(row.id, row.name);
    db.prepare('INSERT INTO transactions (acct, amount, date) VALUES (?, ?, ?)').run(row.id, row.amount, 20260101);
  }
  return { db, dir };
}

function conditionsDoc(entries) {
  return entries.reduce((doc, [id, terms]) => applyTerms(doc, id, terms, '2026-01-01'),
    { schemaVersion: 1, contas: {} });
}

test('empréstimo só com condições usa o custo anual e ordena a escada por ele', () => {
  const originalContas = config.actualBudget.contas;
  const originalRead = conditionsStore.read;
  config.actualBudget.contas = [
    { id: 'alto', rotulo: 'Alto', papel: 'emprestimo', dividaId: null },
    { id: 'baixo', rotulo: 'Baixo', papel: 'emprestimo', dividaId: null },
    { id: 'sem', rotulo: 'Sem', papel: 'emprestimo', dividaId: null },
  ];
  conditionsStore.read = () => conditionsDoc([['alto', TERMS_2], ['baixo', TERMS_1]]);
  const { db, dir } = setupDb([
    { id: 'alto', name: 'Alto', amount: -100000 },
    { id: 'baixo', name: 'Baixo', amount: -100000 },
    { id: 'sem', name: 'Sem', amount: -100000 },
  ]);
  try {
    const loans = _loans(db, NOW);
    const by = Object.fromEntries(loans.map(loan => [loan.id, loan]));
    assert.ok(Math.abs(by.alto.annualRate - (1.02 ** 12 - 1)) < 1e-12);
    assert.equal(by.alto.rateSource, 'condicoes');
    assert.ok(Math.abs(by.baixo.annualRate - (1.01 ** 12 - 1)) < 1e-12);
    assert.equal(by.baixo.rateSource, 'condicoes');
    assert.equal(by.sem.annualRate, null, 'sem condições cadastradas, continua sem taxa');
    assert.equal(by.sem.rateSource, null);

    const { steps } = buildDestinationLadder({ overdrafts: [], revolving: [], loans, reserve: null, reserveYield: null });
    const installments = /** @type {any} */ (steps.find(step => step.id === 'parceladas'));
    assert.deepEqual(installments.items.map(/** @param {any} item */ item => item.id), ['alto', 'baixo', 'sem']);
    assert.deepEqual(installments.items.map(/** @param {any} item */ item => item.rateSource),
      ['condicoes', 'condicoes', null]);
  } finally {
    db.close();
    config.actualBudget.contas = originalContas;
    conditionsStore.read = originalRead;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extrato e Pluggy continuam na frente das condições; sem fonte, sem taxa', () => {
  assert.deepEqual(
    _loanRate({ effectiveAnnualCost: 0.3, bank: { cet: 0.5 }, conditions: { annualCost: 0.1 } }),
    { annualRate: 0.3, rateSource: 'extrato' });
  assert.deepEqual(
    _loanRate({ effectiveAnnualCost: null, bank: { cet: 0.5 }, conditions: { annualCost: 0.1 } }),
    { annualRate: 0.5, rateSource: 'pluggy' });
  assert.deepEqual(
    _loanRate({ effectiveAnnualCost: null, bank: null, conditions: { annualCost: 0.1 } }),
    { annualRate: 0.1, rateSource: 'condicoes' });
  assert.deepEqual(
    _loanRate({ effectiveAnnualCost: null, bank: null, conditions: null }),
    { annualRate: null, rateSource: null });
});
