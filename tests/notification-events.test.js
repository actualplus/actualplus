'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n.js');
const { safeHref } = require('../lib/notification-history.js');
const events = require('../lib/notification-events.js');

const pt = createLocaleContext('pt-BR');
const en = createLocaleContext('en');

test('alerta de push usa a mesma chave do alerta ativo do mesmo tipo', () => {
  const fromRow = events.alertEventForRow(
    { id: 'agenda:atrasados', kind: 'schedule', text: '3 agendamentos atrasados', tone: 'bad', href: '/' },
    pt,
  );
  const fromPush = events.alertEvent('overdue', pt);
  assert.equal(fromRow.key, fromPush.key);
  assert.equal(fromRow.kind, 'alert');
  assert.equal(fromRow.title, '3 agendamentos atrasados');
  assert.equal(fromPush.title, 'Conta atrasada');
});

test('cada pendência mantém a identidade da própria conta', () => {
  const saldo = events.alertEventForRow(
    { id: 'saldo:nubank', text: 'Conta B · saldo divergente', tone: 'bad', href: '/contas' }, pt);
  assert.equal(saldo.key, 'alert:row:saldo:nubank',
    'divergência de conciliação não é o push de saldo negativo');

  const divida = events.alertEventForRow(
    { id: 'divida:cartao', text: 'Dívida desatualizada', tone: 'warn', href: '/contas' }, pt);
  assert.equal(divida.key, 'alert:row:divida:cartao');

  const fatura = events.alertEventForRow(
    { id: 'fatura:cartao:2026-11-10', text: 'Fatura a pagar', tone: 'warn', href: '/contas' }, pt);
  assert.equal(fatura.key, 'alert:row:fatura:cartao',
    'a conta identifica a fatura; o ciclo não duplica a linha');

  const credito = events.alertEventForRow(
    { id: 'credito:atencao', text: 'Crédito em atenção', tone: 'bad', href: '/contas' }, pt);
  assert.match(credito.key, /^alert:row:credito:atencao$/,
    'crédito agrega vários tipos: identidade própria da linha');
});

test('contas diferentes do mesmo tipo não compartilham a chave', () => {
  const a = events.alertEventForRow({ id: 'divida:a', text: 'Dívida A', tone: 'warn' }, pt);
  const b = events.alertEventForRow({ id: 'divida:b', text: 'Dívida B', tone: 'warn' }, pt);
  assert.notEqual(a.key, b.key, 'cada conta é uma ocorrência própria');
  const fa = events.alertEventForRow({ id: 'fatura:card:2026-11-10', text: 'Fatura A' }, pt);
  const fb = events.alertEventForRow({ id: 'fatura:card:2026-12-10', text: 'Fatura B' }, pt);
  assert.equal(fa.key, fb.key, 'a mesma conta/cartão não duplica a fatura entre ciclos');
});

test('entrega de fatura ou dívida usa a chave da conta, igual ao sino', () => {
  const ctx = {
    closedBillCards: [{ id: 'cartao', name: 'Conta B' }],
    staleDebts: [{ id: 'financiamento', rotulo: 'Dívida Imóvel' }],
  };
  const [fatura] = events.alertDeliveryEvents('closed-bill', ctx, pt);
  const [divida] = events.alertDeliveryEvents('stale-debt', ctx, pt);
  assert.equal(fatura.key, 'alert:row:fatura:cartao');
  assert.equal(divida.key, 'alert:row:divida:financiamento');
  assert.match(fatura.title, /Conta B/);
  assert.match(divida.title, /Dívida Imóvel/);
});

test('retrato das condições de origem só declara o que foi conferido', () => {
  const snapshot = events.alertConditionSnapshot({
    alertChecks: { overdue: true, negative: true, 'closed-bill': true },
    overdueSchedules: [{ id: 's1' }],
    negativeAccounts: [{ name: 'Conta Corrente A' }],
    overdraftAccounts: [{ name: 'Banco', tier: 'critico', balance: -5000 }],
    closedBillCards: [{ id: 'cartao' }],
    revolvingCards: [{ id: 'cartao' }],
  });
  assert.ok(snapshot.checked.includes('overdue'));
  assert.ok(snapshot.checked.includes('negative'));
  assert.ok(snapshot.checked.includes('closed-bill'));
  assert.ok(!snapshot.checked.includes('overdraft'), 'fonte não conferida não entra');
  assert.ok(!snapshot.checked.includes('revolving'));
  assert.deepEqual(snapshot.active.sort(), [
    'alert:row:fatura:cartao', 'alert:type:negative', 'alert:type:overdue',
  ]);
});

test('retrato: cheque especial crítico só pelo histórico (positivo hoje) não fica ativo', () => {
  const alertChecks = { overdraft: true };
  const positivo = events.alertConditionSnapshot({
    alertChecks,
    overdraftAccounts: [{ name: 'Banco', tier: 'critico', balance: 5000, used: 0 }],
  });
  assert.deepEqual(positivo.active, []);
  const negativo = events.alertConditionSnapshot({
    alertChecks,
    overdraftAccounts: [{ name: 'Banco', tier: 'critico', balance: -5000, used: 5000 }],
  });
  assert.deepEqual(negativo.active, ['alert:type:overdraft']);
});

test('relatórios têm chave por publicação e título no idioma da instalação', () => {
  const diario = events.reportEvent('daily', { context: pt, date: '2026-11-22', href: '/relatorios' });
  assert.equal(diario.key, 'report:daily:2026-11-22');
  assert.equal(diario.title, 'Resumo diário');
  assert.equal(diario.kind, 'report');
  assert.equal(diario.tone, 'ok');
  assert.equal(diario.href, '/relatorios');

  const amanha = events.reportEvent('daily', { context: pt, date: '2026-11-23', href: '/relatorios' });
  assert.notEqual(amanha.key, diario.key, 'publicação de outro dia é outro evento');

  const ingles = events.reportEvent('weekly', { context: en, date: '2026-11-22', href: '/relatorios' });
  assert.equal(ingles.title, 'Weekly summary');
});

test('transações novas: chave estável para o mesmo conjunto, independente da ordem', () => {
  const a = events.newTransactionsEvent({ context: pt, date: '2026-11-22', ids: ['t1', 't2'] });
  const b = events.newTransactionsEvent({ context: pt, date: '2026-11-22', ids: ['t2', 't1', 't1'] });
  assert.equal(a.key, b.key);
  assert.equal(a.title, '2 transações novas');
  assert.equal(a.kind, 'push');
  assert.equal(a.href, '/transacoes');

  const outro = events.newTransactionsEvent({ context: pt, date: '2026-11-22', ids: ['t1', 't3'] });
  assert.notEqual(outro.key, a.key);
});

test('aviso de versão é único por versão e build', () => {
  const a = events.versionEvent({ context: pt, version: '1.2.3', build: 'abc' });
  const b = events.versionEvent({ context: pt, version: '1.2.3', build: 'abc' });
  const c = events.versionEvent({ context: pt, version: '1.2.4', build: 'abc' });
  assert.equal(a.key, b.key);
  assert.notEqual(a.key, c.key);
  assert.equal(a.href, '/sobre');
  assert.equal(a.kind, 'push');
});

test('todo link gerado pelos descritores é interno e seguro', () => {
  const all = [
    events.alertEvent('overdue', pt),
    events.alertEventForRow({ id: 'saldo:x', text: 'Saldo', href: '/contas' }, pt),
    events.reportEvent('monthly', { context: pt, date: '2026-11-01', href: '/relatorios' }),
    events.newTransactionsEvent({ context: pt, date: '2026-11-22', ids: ['t1'] }),
    events.versionEvent({ context: pt, version: '1.2.3', build: 'abc' }),
  ];
  for (const event of all) assert.equal(safeHref(event.href), event.href);
});
