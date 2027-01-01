'use strict';
require('./_setup');

const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const config = require('../config/config.js');
const state = require('../lib/state.js');
const { initPeriodicEmails, dueReportPeriod } = require('../lib/gates.js');
const { annualReviewFixture } = require('./_annual-review-fixture.js');

const brt = (day, time = '22:00:00') => new Date(`${day}T${time}-03:00`);
const PERIOD = '2026-12-31';
let deliver;
before(() => {
  // O transporte guarda createTransport no primeiro require. Cada cenário
  // define apenas o comportamento do servidor simulado.
  mock.method(nodemailer, 'createTransport', () => ({ sendMail: message => deliver(message) }));
});
after(() => mock.restoreAll());
const NOTICE = { key: 'report:annual:2026-12-31', title: 'Revisão anual', href: '/relatorios?month=2026-12', channel: 'email' };

/** Publicações da Revisão anual gravadas no histórico de avisos. */
function noticesOf(t) {
  const record = t.mock.method(require('../lib/notification-history.js'), 'record', () => {});
  return () => record.mock.calls.map(call => call.arguments[0]).filter(item => item.kind === 'report')
    .map(({ key, title, href, channel }) => ({ key, title, href, channel }));
}

function assertClosedYear({ html, text }) {
  for (const body of [html, text]) {
    const normalized = body.replace(/\s+/g, ' ');
    assert.match(normalized, /01\/01\/2026 a 31\/12\/2026/);
    assert.match(normalized, /1º semestre, Jan\/2026 a Jun\/2026/);
    assert.match(normalized, /2º semestre, Jul\/2026 a Dez\/2026/);
  }
}

function reset(t) {
  const originalEmail = config.email.smtpHost;
  const originalNotify = { ...config.notify };
  const keys = ['periodicEmailsStart', 'periodicEmailOutages', 'lastAnnualReviewEmail', 'lastAnnualReviewEmailPeriod'];
  const cleared = Object.fromEntries(keys.map(key => [key, null]));
  const originalState = state.loadState();
  state.saveState(cleared);
  config.email.smtpHost = 'smtp.example.test';
  for (const key of Object.keys(config.notify)) config.notify[key] = 'off';
  config.notify.annual = 'email';
  t.after(() => {
    state.saveState(Object.fromEntries(keys.map(key => [key, originalState[key] ?? null])));
    config.email.smtpHost = originalEmail;
    Object.assign(config.notify, originalNotify);
  });
}

for (const [year, first, second] of /** @type {const} */ ([
  [2024, '02', '03'], [2030, '02', '03'], [2025, '02', '03'], [2026, '02', '05'],
  [2027, '04', '05'], [2028, '03', '04'], [2023, '02', '03'],
])) {
  test(`jan/${year}: vence apenas a partir da última janela do segundo dia útil (${second})`, t => {
    reset(t);
    const period = `${year - 1}-12-31`;
    initPeriodicEmails(brt(period));
    assert.equal(dueReportPeriod('annual', brt(`${year}-01-${first}`)), null);
    assert.equal(dueReportPeriod('annual', brt(`${year}-01-${second}`, '21:59:59')), null);
    assert.equal(dueReportPeriod('annual', brt(`${year}-01-${second}`)), period);
    assert.equal(dueReportPeriod('annual', brt(`${year}-01-${second}`, '23:00:00')), period);
  });
}

test('instalação depois da virada começa pelo próximo fechamento, mesmo com envio manual', t => {
  reset(t);
  state.saveState({ lastAnnualReviewEmail: brt('2027-01-02').toISOString() });
  initPeriodicEmails(brt('2027-01-02'));
  assert.equal(dueReportPeriod('annual', brt('2027-01-05')), null);
  assert.equal(dueReportPeriod('annual', brt('2028-01-04')), '2027-12-31');
});

test('instalação existente ao ganhar a opção não recebe edições de anos já vencidos', t => {
  reset(t);
  state.saveState({ periodicEmailsStart: { day: '2024-02-10', legacy: false }, periodicEmailOutages: {} });
  initPeriodicEmails(brt(PERIOD));
  assert.equal(dueReportPeriod('annual', brt(PERIOD)), null);
  assert.equal(dueReportPeriod('annual', brt('2027-01-05')), PERIOD);
});

test('uma edição que venceu com o canal desligado continua fora da fila', t => {
  reset(t);
  config.notify.annual = 'off';
  initPeriodicEmails(brt(PERIOD));
  assert.equal(dueReportPeriod('annual', brt('2027-01-05')), null);
  config.notify.annual = 'email';
  initPeriodicEmails(brt('2027-01-06'));
  assert.equal(dueReportPeriod('annual', brt('2027-01-06')), null);
  assert.equal(dueReportPeriod('annual', brt('2028-01-04')), '2027-12-31');
});

test('recusa SMTP mantém o ano pendente e o primeiro sucesso impede nova entrega automática', async t => {
  reset(t);
  initPeriodicEmails(brt(PERIOD));
  t.mock.timers.enable({ apis: ['Date'], now: brt('2027-01-05') });
  const annualNotices = noticesOf(t);
  const summary = require('../actual/resumo-anual.js');
  const read = t.mock.method(summary, 'fetchAnnualSummary', async () => annualReviewFixture({ workTrips: true, year: 2026 }));
  const mail = [];
  deliver = async message => {
    mail.push(message);
    if (mail.length === 1) throw Object.assign(new Error('Recusa SMTP de teste'), { responseCode: 550 });
  };
  const { PHASES } = require('../orchestration/pipeline.js');
  const phase = PHASES.find(candidate => candidate.name === 'executiveReport');
  assert.ok(phase);
  const tick = () => phase.fn({ bankSync: { importCompleted: true }, periodicEmailTickAt: new Date() });
  await tick();
  assert.equal(state.loadState().lastAnnualReviewEmailPeriod, null);
  assert.equal(state.loadState().lastAnnualReviewEmail, null);
  assert.deepEqual(annualNotices(), [], 'envio que falhou não entra no histórico');
  assert.equal(dueReportPeriod('annual', new Date()), PERIOD);

  t.mock.timers.setTime(brt('2027-01-06', '07:00:00').getTime());
  await tick();
  assert.equal(state.loadState().lastAnnualReviewEmailPeriod, PERIOD);
  assert.equal(state.loadState().lastAnnualReviewEmail, new Date().toISOString());
  await tick();
  assert.equal(mail.length, 2);
  assert.deepEqual(read.mock.calls.map(call => call.arguments), [
    [2026, { includeWorkTrips: true }], [2026, { includeWorkTrips: true }],
  ]);
  assert.match(mail[1].subject, /Revisão anual · 2026/);
  assert.deepEqual(annualNotices(), [NOTICE]);
  assert.match(mail[1].html, /Viagens a trabalho/);
  assert.match(mail[1].text, /Viagens a trabalho/);
  assertClosedYear(mail[1]);
});


test('o envio manual usa o último ano fechado e atualiza Sobre sem gastar a edição automática', async t => {
  reset(t);
  initPeriodicEmails(brt(PERIOD));
  t.mock.timers.enable({ apis: ['Date'], now: brt('2027-01-04') });
  const annualNotices = noticesOf(t);
  const summary = require('../actual/resumo-anual.js');
  const read = t.mock.method(summary, 'fetchAnnualSummary', async () => annualReviewFixture({ year: 2026 }));
  const mail = [];
  deliver = async message => { mail.push(message); };
  const { runAnnualReview } = require('../orchestration/pipeline.js');
  await runAnnualReview();
  assert.equal(mail.length, 1);
  assertClosedYear(mail[0]);
  assert.deepEqual(annualNotices(), [NOTICE]);
  assert.deepEqual(read.mock.calls[0].arguments, [2026, { includeWorkTrips: true }]);
  assert.equal(state.loadState().lastAnnualReviewEmail, new Date().toISOString());
  assert.equal(state.loadState().lastAnnualReviewEmailPeriod, null);
  assert.equal(dueReportPeriod('annual', brt('2027-01-05')), PERIOD);
});
