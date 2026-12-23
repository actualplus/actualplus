'use strict';
// Aumento do salário base nos e-mails de período: o crédito real decide o dia e
// a semana; a competência decide o mensal. Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { raiseForPeriod } = require('../actual/email-raise.js');

const SALARY = new Set(['cat-sal']);

/** @param {number} valor @param {string|null} [referencia] */
const salarioBase = (valor, referencia = null) => ({
  codigo: '0001', descricao: 'SALARIO BASE', referencia, tipo: 'vencimento',
  valor, natureza: 'provento', saldoDevedor: null,
});

/** @param {string} competencia @param {number} base @param {string} disponibilidade */
const mensal = (competencia, base, disponibilidade) => ({
  competencia, tipo: 'mensal', parcela: null, disponibilidade, liquido: base,
  rubricas: [salarioBase(base)],
});

/** @param {...ReturnType<typeof mensal>} slips */
const docWith = (...slips) => /** @type {any} */ ({
  holerites: Object.fromEntries(slips.map(slip => [`${slip.competencia}:${slip.tipo}`, slip])),
});

/** @param {Array<{date: string, amount?: number, account?: string|null, category?: string|null}>} credits */
function dbWith(credits) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, date INTEGER, amount INTEGER, acct TEXT, category TEXT, tombstone INTEGER, isParent INTEGER
    );
  `);
  const insert = db.prepare('INSERT INTO transactions VALUES (?, ?, ?, ?, ?, 0, 0)');
  for (const [index, credit] of credits.entries()) {
    insert.run(String(index), Number(credit.date.replaceAll('-', '')), credit.amount ?? 1050000,
      credit.account ?? null, credit.category === undefined ? 'cat-sal' : credit.category);
  }
  return db;
}

/** @param {string} banco @param {...ReturnType<typeof mensal>} slips */
const docWithBank = (banco, ...slips) => /** @type {any} */ ({
  holerites: Object.fromEntries(slips.map(slip => [
    `${slip.competencia}:${slip.tipo}`, { ...slip, bancoCredito: banco },
  ])),
  bancos: { [banco]: { conta: 'conta-salario' } },
});

const RAISE_DOC = docWith(
  mensal('2026-08', 1000000, '2026-09-05'),
  mensal('2026-09', 1050000, '2026-10-05'),
);
const RAISE_DOC_BANK = docWithBank('001',
  mensal('2026-08', 1000000, '2026-09-05'),
  mensal('2026-09', 1050000, '2026-10-05'));

test('aumento no e-mail: o mês de competência mostra; o mês seguinte não', () => {
  const september = raiseForPeriod({ doc: RAISE_DOC, month: '2026-09' });
  assert.deepEqual(september,
    { month: '2026-09', from: 1000000, to: 1050000, ratio: 0.05, diff: 50000, previousMonth: '2026-08' });
  assert.equal(raiseForPeriod({ doc: RAISE_DOC, month: '2026-10' }), null);
});

test('aumento no e-mail: dia do crédito mostra com a data efetiva; o dia seguinte não', () => {
  const db = dbWith([{ date: '2026-10-05' }]);
  try {
    const day = raiseForPeriod({
      doc: RAISE_DOC, db, salaryCategoryIds: SALARY, from: '2026-10-05', to: '2026-10-06',
    });
    assert.equal(day?.month, '2026-09');
    assert.equal(day?.creditedOn, '2026-10-05');
    assert.equal(day?.diff, 50000);
    assert.equal(raiseForPeriod({
      doc: RAISE_DOC, db, salaryCategoryIds: SALARY, from: '2026-10-06', to: '2026-10-07',
    }), null);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: semana do crédito mostra; as semanas anterior e seguinte não', () => {
  const db = dbWith([{ date: '2026-10-05' }]);
  try {
    const week = (from, to) => raiseForPeriod({
      doc: RAISE_DOC, db, salaryCategoryIds: SALARY, from, to,
    });
    assert.equal(week('2026-10-04', '2026-10-11')?.creditedOn, '2026-10-05');
    assert.equal(week('2026-09-27', '2026-10-04'), null);
    assert.equal(week('2026-10-11', '2026-10-18'), null);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: sem aumento configurado, nenhum período mostra', () => {
  const db = dbWith([{ date: '2026-10-05', amount: 1000000 }]);
  const semAumento = docWith(
    mensal('2026-08', 1000000, '2026-09-05'),
    mensal('2026-09', 1000000, '2026-10-05'),
  );
  try {
    assert.equal(raiseForPeriod({ doc: semAumento, month: '2026-09' }), null);
    assert.equal(raiseForPeriod({
      doc: semAumento, db, salaryCategoryIds: SALARY, from: '2026-10-04', to: '2026-10-11',
    }), null);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: alta abaixo do limiar não vira selo', () => {
  const abaixo = docWith(
    mensal('2026-08', 1000000, '2026-09-05'),
    mensal('2026-09', 1004000, '2026-10-05'),
  );
  const db = dbWith([{ date: '2026-10-05', amount: 1004000 }]);
  try {
    assert.equal(raiseForPeriod({ doc: abaixo, month: '2026-09' }), null);
    assert.equal(raiseForPeriod({
      doc: abaixo, db, salaryCategoryIds: SALARY, from: '2026-10-05', to: '2026-10-06',
    }), null);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: salário ainda não creditado não mostra no dia nem na semana', () => {
  const db = dbWith([]);
  try {
    assert.equal(raiseForPeriod({
      doc: RAISE_DOC, db, salaryCategoryIds: SALARY, from: '2026-10-05', to: '2026-10-06',
    }), null);
    assert.equal(raiseForPeriod({
      doc: RAISE_DOC, db, salaryCategoryIds: SALARY, from: '2026-10-04', to: '2026-10-11',
    }), null);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: crédito fora da categoria de salário não conta', () => {
  const db = dbWith([{ date: '2026-10-05', category: 'cat-bonus' }]);
  try {
    assert.equal(raiseForPeriod({
      doc: RAISE_DOC, db, salaryCategoryIds: SALARY, from: '2026-10-05', to: '2026-10-06',
    }), null);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: crédito só em outra conta não celebra quando o holerite está vinculado', () => {
  const db = dbWith([{ date: '2026-10-05', account: 'conta-outra' }]);
  try {
    assert.equal(raiseForPeriod({
      doc: RAISE_DOC_BANK, db, salaryCategoryIds: SALARY, from: '2026-10-05', to: '2026-10-06',
    }), null);
    assert.equal(raiseForPeriod({
      doc: RAISE_DOC_BANK, db, salaryCategoryIds: SALARY, from: '2026-10-04', to: '2026-10-11',
    }), null);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: com créditos em duas contas, só o da conta vinculada celebra', () => {
  const db = dbWith([
    { date: '2026-10-05', account: 'conta-outra' },
    { date: '2026-10-06', account: 'conta-salario' },
  ]);
  try {
    const day = raiseForPeriod({
      doc: RAISE_DOC_BANK, db, salaryCategoryIds: SALARY, from: '2026-10-05', to: '2026-10-07',
    });
    assert.equal(day?.month, '2026-09');
    assert.equal(day?.creditedOn, '2026-10-06');
    assert.equal(day?.diff, 50000);
  } finally {
    db.close();
  }
});

test('aumento no e-mail: conta sem mapeamento não restringe o crédito', () => {
  const semVinculo = /** @type {any} */ ({ ...RAISE_DOC_BANK, bancos: {} });
  const db = dbWith([{ date: '2026-10-05', account: 'conta-qualquer' }]);
  try {
    assert.equal(raiseForPeriod({
      doc: semVinculo, db, salaryCategoryIds: SALARY, from: '2026-10-05', to: '2026-10-06',
    })?.creditedOn, '2026-10-05');
  } finally {
    db.close();
  }
});
