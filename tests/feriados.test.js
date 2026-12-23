'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createFeriadosStore, emptyDocument } = require('../lib/feriados.js');
const { dbFor } = require('./_documentos');

/** @param {string} name */
function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(process.env.ACTUALPLUS_CACHE_DIR || '/tmp', `${name}-`));
  return path.join(dir, 'feriados.json');
}

/** @param {string} filePath */
const isolated = filePath => createFeriadosStore({ filePath, db: dbFor(filePath) });

/** @type {FeriadosDocument} */
const DOC = { schemaVersion: 2, years: { 2026: { fetchedAt: '2026-10-05T12:00:00.000Z', dates: [
  { date: '2026-02-16', name: 'Carnaval' },
  { date: '2026-11-20', name: 'Dia Nacional de Zumbi e da Consciência Negra' },
] } } };

test('store: sem documento é documento vazio e nenhum ano oficial', () => {
  const store = isolated(tempFile('fer'));
  assert.deepEqual(store.read(), emptyDocument());
  assert.equal(store.officialHolidays(2026), null);
});

test('store: grava e relê; a escrita invalida a memória da leitura', () => {
  const filePath = tempFile('fer');
  const store = isolated(filePath);
  assert.equal(store.officialHolidays(2026), null);
  store.write(DOC);
  assert.deepEqual([...store.officialHolidays(2026) ?? []], ['2026-02-16', '2026-11-20']);
  assert.equal(store.officialHolidays(2027), null);
  assert.equal(store.holidayName('2026-02-16'), 'Carnaval');
  assert.equal(store.holidayName('2026-02-17'), null, 'dia comum');
  assert.equal(store.holidayName('2027-01-01'), null, 'ano fora do cache');
});

test('store: documento inválido é recusado na escrita', () => {
  const store = isolated(tempFile('fer'));
  const fetchedAt = DOC.years[2026].fetchedAt;
  // Documentos inválidos de propósito: o tipo os recusaria antes da escrita.
  const doc = (/** @type {any} */ dates) => /** @type {any} */ ({ schemaVersion: 2, years: { 2026: { fetchedAt, dates } } });
  assert.throws(() => store.write({ schemaVersion: 2, years: { 2026: { fetchedAt: 'x', dates: [{ date: '2026-02-16', name: 'Carnaval' }] } } }));
  assert.throws(() => store.write(doc([])), 'ano sem datas não vira lista oficial');
  assert.throws(() => store.write(doc([{ date: '2027-01-01', name: 'Confraternização Universal' }])), 'data de outro ano');
  assert.throws(() => store.write(doc([{ date: '2026-02-16', name: '' }])), 'feriado sem nome');
  assert.throws(() => store.write(doc(['2026-02-16'])), 'formato da versão 1');
});

test('store: cache da versão 1 (só datas) lê como vazio — a fase rebusca com os nomes', () => {
  const filePath = tempFile('fer');
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, years: { 2026: { fetchedAt: DOC.years[2026].fetchedAt, dates: ['2026-02-16'] } } }));
  const store = isolated(filePath);
  assert.equal(store.officialHolidays(2026), null);
});

test('store: arquivo corrompido lê como vazio (o tick seguinte rebusca)', () => {
  const filePath = tempFile('fer');
  fs.writeFileSync(filePath, '{ quebrado');
  const store = isolated(filePath);
  assert.deepEqual(store.read(), emptyDocument());
  assert.equal(store.officialHolidays(2026), null);
});
