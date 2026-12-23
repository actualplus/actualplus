// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/relatorios-model');

test('Relatórios: janela, plural e meses usam contexto independente', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  assert.equal(en.buildHistoryView({ windowMonths: 1 }).windowLabel, 'History · 1 closed month');
  assert.equal(en.buildHistoryView({ windowMonths: 8 }).windowLabel, 'History · 8 closed months');
  assert.equal(pt.buildHistoryView({ windowMonths: 1 }).windowLabel, 'Histórico · 1 mês fechado');
  assert.equal(pt.buildHistoryView({ windowMonths: 8 }).windowLabel, 'Histórico · 8 meses fechados');
  assert.equal(en.buildHistoryView({ windowMonths: 0 }).windowLabel, 'History');
  assert.equal(pt.buildHistoryView({ windowMonths: 0 }).windowLabel, 'Histórico');
  const enMonths = en.buildHistoryView({ meses: [{ month: '2026-08', label: 'Ago/26' }] }).months;
  const ptMonths = pt.buildHistoryView({ meses: [{ month: '2026-08', label: 'Ago/26' }] }).months;
  assert.equal(enMonths[0].label, 'Aug/26');
  assert.equal(ptMonths[0].label, 'Ago/26');
  // Sem `month` (cache antigo), o rótulo recebido continua sendo a única verdade.
  assert.equal(en.buildHistoryView({ meses: [{ label: '<Mar/26>' }] }).months[0].label, '<Mar/26>');
  // Exportação sem contexto continua pt-BR.
  assert.equal(model.buildHistoryView({ windowMonths: 3 }).windowLabel, 'Histórico · 3 meses fechados');
});

test('Relatórios: transferências mantêm nomes externos e traduzem só o mês', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const payload = [{ month: '2026-08', label: 'Ago/26', byCategory: {
    '📈 Investimentos': { credit: 0, debit: 50000 },
    '🐷 Reserva': { credit: 20000, debit: 0 },
  } }];
  assert.equal(en.buildTransferView(payload).months[0].label, 'Aug/26');
  assert.equal(pt.buildTransferView(payload).months[0].label, 'Ago/26');
  assert.deepEqual(en.buildTransferView(payload).categories.map(c => c.name),
    ['🐷 Reserva', '📈 Investimentos'], 'nomes do orçamento não são traduzidos');
  assert.deepEqual(en.buildTransferView(payload).months[0].movements.map(m => m.value), [20000, -50000]);
});
