'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../web/transacoes-model.js');
const Fmt = require('../lib/format-shared.js');
const { createLocaleContext } = require('../lib/i18n.js');

const row = (overrides = {}) => ({
  linkedScheduleId: 's1', scheduleName: 'Aluguel', date: '2000-01-10', amount: -1000,
  flowKind: 'despesa', transferAccount: null, ...overrides,
});
const label = (overrides, locale = 'pt-BR') =>
  Model.scheduleLink(row(overrides), createLocaleContext(locale))?.label;

test('scheduleState: sem vínculo é nulo; até hoje é pago; data futura é agendado', () => {
  assert.equal(Model.scheduleState(row({ linkedScheduleId: null })), null);
  assert.equal(Model.scheduleState(row({ linkedScheduleId: undefined })), null);
  assert.equal(Model.scheduleState(row()), 'pago');
  assert.equal(Model.scheduleState(row({ date: Fmt.todayISO() })), 'pago');
  assert.equal(Model.scheduleState(row({ date: '2099-01-01' })), 'agendado');
});

test('scheduleLink: rótulo por despesa, receita, transferência e futuro', () => {
  assert.equal(Model.scheduleLink(row({ linkedScheduleId: null }), createLocaleContext('pt-BR')), null);
  assert.equal(label({}), 'Quitou o agendamento Aluguel');
  assert.equal(label({ amount: 1000, flowKind: 'receita' }), 'Recebimento do agendamento Aluguel');
  assert.equal(label({ transferAccount: 'Reserva', flowKind: 'interna' }),
    'Transferência do agendamento Aluguel');
  assert.equal(label({ date: '2099-01-01', amount: 1000 }),
    'Lançamento futuro do agendamento Aluguel, ainda não pago');
  assert.equal(label({ scheduleName: null }), 'Quitou o agendamento sem nome');
});

test('scheduleLink: inglês', () => {
  assert.equal(label({}, 'en'), 'Paid the schedule Aluguel');
  assert.equal(label({ amount: 1000 }, 'en'), 'Received from the schedule Aluguel');
  assert.equal(label({ transferAccount: 'Reserva', flowKind: 'interna' }, 'en'),
    'Transfer from the schedule Aluguel');
  assert.equal(label({ date: '2099-01-01' }, 'en'),
    'Future transaction from the schedule Aluguel, not paid yet');
  assert.equal(label({ scheduleName: '' }, 'en'), 'Paid the schedule (unnamed)');
});
