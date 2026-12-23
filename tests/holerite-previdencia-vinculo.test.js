'use strict';
// O vínculo rubrica previdencia → conta fica salvo junto da natureza por código e sobrevive à reimportação.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPayslipStore, applyPayslip, updateNature } = require('../actual/holerite.js');
const { emBanco } = require('./_documentos.js');

const DOC = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const storeOf = () => createPayslipStore(emBanco(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hol-vinc-')), 'h.json')));
const choices = (extra = {}) => ({
  ...Object.fromEntries(DOC().rubricas.map(r => [r.codigo, { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }])), ...extra,
});
const LOANS = [{ id: 'c1', rotulo: 'Consignado' }];

test('conta escolhida para a rubrica previdencia é salva com a natureza', () => {
  const store = storeOf();
  applyPayslip({ doc: DOC(), choices: choices({ 2001: { natureza: 'previdencia', conta: 'p2' } }), store, loans: LOANS });
  assert.equal(store.read().naturezas['2001'].conta, 'p2');
});

test('reimportar sem a escolha mantém o vínculo salvo; a nova escolha o troca', () => {
  const store = storeOf();
  applyPayslip({ doc: DOC(), choices: choices({ 2001: { natureza: 'previdencia', conta: 'p2' } }), store, loans: LOANS });
  applyPayslip({ doc: DOC(), choices: choices(), store, loans: LOANS });
  assert.equal(store.read().naturezas['2001'].conta, 'p2');
  applyPayslip({ doc: DOC(), choices: choices({ 2001: { natureza: 'previdencia', conta: 'p1' } }), store, loans: LOANS });
  assert.equal(store.read().naturezas['2001'].conta, 'p1');
});

test('saveLinks edita o vínculo sem tocar nos holerites; só vale para natureza previdencia', () => {
  const store = storeOf();
  applyPayslip({ doc: DOC(), choices: choices(), store, loans: LOANS });
  const before = store.read().holerites;
  store.saveLinks({ 2001: 'p1', 1001: 'p1' });
  const after = store.read();
  assert.equal(after.naturezas['2001'].conta, 'p1');
  assert.equal(after.naturezas['1001'].conta, undefined, 'imposto não ganha conta');
  assert.deepEqual(after.holerites, before);
});

test('salvar a natureza sem mudá-la mantém a conta de previdência; trocar de natureza remove o vínculo', () => {
  const store = storeOf();
  applyPayslip({ doc: DOC(), choices: choices({ 2001: { natureza: 'previdencia', conta: 'p2' } }), store, loans: LOANS });
  updateNature({ store, codigo: '2001', natureza: 'previdencia', loans: LOANS });
  assert.equal(store.read().naturezas['2001'].conta, 'p2');
  updateNature({ store, codigo: '2001', natureza: 'previdencia', conta: 'p1', loans: LOANS });
  assert.equal(store.read().naturezas['2001'].conta, 'p1', 'a conta informada troca o vínculo');
  updateNature({ store, codigo: '2001', natureza: 'outro', loans: LOANS });
  assert.equal(store.read().naturezas['2001'].conta, undefined);
  updateNature({ store, codigo: '2001', natureza: 'previdencia', loans: LOANS });
  assert.equal(store.read().naturezas['2001'].conta, undefined, 'depois de sair da previdência não há vínculo a manter');
});
