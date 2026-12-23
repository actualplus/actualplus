'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createIndicadoresStore, emptyDocument } = require('../actual/indicadores-store.js');
const { dbFor } = require('./_documentos');

const SERIE = {
  value: 5.1575, refDate: '2026-09-18', prevValue: 5.1515, prevRefDate: '2026-09-17',
  history: [{ refDate: '2025-09-30', value: 5.4 }], available: true,
};
/** @type {IndicadoresDocument} */
const DOC = {
  schemaVersion: 1, updatedAt: '2026-09-19T10:00:00-03:00',
  lastAttemptAt: '2026-09-19T10:00:00-03:00', lastAttemptState: 'success',
  series: { dolar: SERIE },
};

/** @param {string} filePath */
const isolated = filePath => createIndicadoresStore({ filePath, db: dbFor(filePath) });

test('escreve e relê o documento', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ind-'));
  const store = isolated(path.join(dir, 'indicadores.json'));
  assert.deepEqual(store.read(), emptyDocument());
  store.write(DOC);
  assert.deepEqual(store.read(), DOC);
});

test('documento inválido é rejeitado na escrita', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ind-'));
  const store = isolated(path.join(dir, 'indicadores.json'));
  assert.throws(() => store.write(/** @type {any} */ ({ ...DOC, series: { dolar: { value: 'x' } } })), TypeError);
});

test('arquivo corrompido cai no documento vazio com aviso', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ind-'));
  const file = path.join(dir, 'indicadores.json');
  fs.writeFileSync(file, '{ quebrado');
  let warned = '';
  const store = createIndicadoresStore({ filePath: file, db: dbFor(file), onWarning: m => { warned = m; } });
  assert.deepEqual(store.read(), emptyDocument());
  assert.match(warned, /inválido/i);
});

test('dia da leitura da competência (firstSeen) é opcional: data, null ou ausente', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ind-'));
  const store = isolated(path.join(dir, 'indicadores.json'));
  const withSeen = firstSeen => ({ ...DOC, series: { ipca12: { ...SERIE, firstSeen } } });
  for (const firstSeen of ['2026-10-09', null]) {
    store.write(/** @type {any} */ (withSeen(firstSeen)));
    assert.equal(store.read().series.ipca12.firstSeen, firstSeen);
  }
  assert.throws(() => store.write(/** @type {any} */ (withSeen('09/10/2026'))), TypeError);
});

test('criptomoeda: instante da cotação (readAt) e dia do histórico (historyAt) são validados', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ind-'));
  const store = isolated(path.join(dir, 'indicadores.json'));
  const withFields = extra => /** @type {any} */ ({ ...DOC, series: { btc: { ...SERIE, ...extra } } });
  store.write(withFields({ readAt: '2026-10-13T22:05:00.000Z', historyAt: '2026-10-13' }));
  assert.equal(store.read().series.btc.readAt, '2026-10-13T22:05:00.000Z');
  store.write(withFields({ readAt: '2026-10-13T22:05:00.000Z', historyAt: null }));
  assert.throws(() => store.write(withFields({ readAt: 'ontem' })), TypeError);
  assert.throws(() => store.write(withFields({ historyAt: '13/10/2026' })), TypeError);
});
