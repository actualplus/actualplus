'use strict';
const { writeParameters, baseParameters } = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const { loadParameters } = require('../lib/parameters.js');
const { readForEditor, applyEdit, applyPluggyVinculos, removePluggyItem } = require('../config/config-editor.js');
const { resolvePluggyItems } = require('../pluggy/items.js');

const ITEM = '11111111-2222-4333-8444-555555555555';
const OUTRO = '66666666-7777-4888-8999-000000000000';

function base(extra = {}) {
  const p = baseParameters();
  p.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [ITEM, OUTRO], ...extra };
  return p;
}

const investimentoDe = dados => dados.contas.find(c => c.papel === 'investimento').investimentoItemIds;

function ligarInvestimento(p, itemIds) {
  p.contas = p.contas.map(c => (c.papel === 'investimento' ? { ...c, investimentoItemIds: itemIds } : c));
}

test('applyPluggyVinculos grava só pluggy.vinculos e a configuração passa a expô-lo', () => {
  writeParameters(base());
  const r = applyPluggyVinculos({ p1: 'b1' });
  assert.equal(r.ok, true);
  assert.deepEqual(loadParameters().data.pluggy.vinculos, { p1: 'b1' });
  assert.deepEqual(loadParameters().data.pluggy.itemIds, [ITEM, OUTRO]);
  assert.deepEqual(config.pluggy.vinculos, { p1: 'b1' });
});

test('salvar a Configuração pela tela preserva os vínculos do Actual+', () => {
  writeParameters(base({ vinculos: { p1: 'b1' } }));
  const r = applyEdit(readForEditor().values);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(loadParameters().data.pluggy.vinculos, { p1: 'b1' });
});

test('removePluggyItem tira o item, os vínculos de investimento e os vínculos das contas dele', () => {
  const p = base({ vinculos: { p1: 'b1', p2: 'b2' } });
  ligarInvestimento(p, [ITEM, OUTRO]);
  writeParameters(p);
  const r = removePluggyItem(ITEM, ['p1']);
  assert.equal(r.removed, true);
  const dados = loadParameters().data;
  assert.deepEqual(dados.pluggy.itemIds, [OUTRO]);
  assert.deepEqual(dados.pluggy.vinculos, { p2: 'b2' });
  assert.deepEqual(investimentoDe(dados), [OUTRO]);
  assert.deepEqual(resolvePluggyItems({ state: {} }).map(i => i.id), [OUTRO]);
});

test('item ligado só a conta de investimento sai da lista e não volta por resolvePluggyItems', () => {
  const p = base({ itemIds: [OUTRO] });
  ligarInvestimento(p, [ITEM]);
  writeParameters(p);
  assert.deepEqual(resolvePluggyItems({ state: {} }).map(i => i.id), [OUTRO, ITEM]);
  assert.equal(removePluggyItem(ITEM, []).removed, true);
  assert.deepEqual(investimentoDe(loadParameters().data), []);
  assert.deepEqual(resolvePluggyItems({ state: {} }).map(i => i.id), [OUTRO]);
});

test('removePluggyItem de item que não está na lista não altera nada', () => {
  writeParameters(base({ vinculos: { p2: 'b2' } }));
  assert.equal(removePluggyItem('00000000-0000-4000-8000-000000000000', []).removed, false);
  assert.deepEqual(loadParameters().data.pluggy.itemIds, [ITEM, OUTRO]);
});

test('resolvePluggyItems usa o nome guardado no estado para item configurado sem nome', () => {
  writeParameters(base());
  const state = { pluggyConexoes: { [ITEM]: { institutionName: 'Nubank' } } };
  const itens = resolvePluggyItems({ state });
  assert.equal(itens.find(i => i.id === ITEM)?.institutionName, 'Nubank');
  assert.match(itens.find(i => i.id === OUTRO)?.institutionName ?? '', /^Item 66666666/);
});
