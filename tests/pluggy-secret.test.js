'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { statusDoSecret, vencimentoDoSecret } = require('../pluggy/secret.js');

const at = iso => new Date(iso);

test('vencimento = criação + 180 dias; campo vazio usa 24/11/2027 e marca presumido', () => {
  assert.deepEqual(vencimentoDoSecret('2026-12-01'), { expiraEm: '2027-05-30T00:00:00.000Z', presumido: false });
  for (const vazio of [undefined, null, '', 'lixo']) {
    assert.deepEqual(vencimentoDoSecret(vazio), { expiraEm: '2027-11-24T00:00:00.000Z', presumido: true });
  }
});

test('data de geração antes do corte de 24/11/2026 vence em 24/11/2027, sem presumido', () => {
  const regraAntiga = { expiraEm: '2027-11-24T00:00:00.000Z', presumido: false };
  assert.deepEqual(vencimentoDoSecret('2026-06-01'), regraAntiga);
  assert.deepEqual(vencimentoDoSecret('2026-11-23'), regraAntiga);
  assert.deepEqual(vencimentoDoSecret('2026-11-24'), { expiraEm: '2027-05-23T00:00:00.000Z', presumido: false });
});

test('geração informada antes do corte não gera alerta de vencido em dezembro de 2026', () => {
  const s = statusDoSecret({ criadoEm: '2026-06-01', agora: at('2026-12-15T12:00:00Z') });
  assert.equal(s.state, 'ok');
  assert.equal(s.expiresOn, '2027-11-24');
  assert.equal(s.presumido, false);
});

test('alerta a 14 dias, não a 15; a 0 dias ainda é aviso; depois é vencido', () => {
  const criado = '2026-12-01'; // vence 2027-05-30T00:00Z
  const exp = Date.parse('2027-05-30T00:00:00Z');
  const dia = 86_400_000;
  const status = ms => statusDoSecret({ criadoEm: criado, agora: new Date(exp - ms) });
  const meioDia = dias => statusDoSecret({ criadoEm: criado, agora: new Date(exp - dias * dia + 12 * 3_600_000) });
  assert.equal(meioDia(15).state, 'ok');
  assert.equal(meioDia(14).state, 'expiring');
  assert.equal(meioDia(14).daysLeft, 14);
  assert.equal(status(3_600_000).state, 'expiring');
  assert.equal(status(3_600_000).daysLeft, 1, 'expira 28/11 00:00Z = 27/11 20h em Brasília: falta 1 dia de calendário');
  assert.equal(status(0).state, 'expired');
  assert.equal(status(-5 * dia).state, 'expired');
  assert.equal(meioDia(14).expiresOn, '2027-05-30');
  assert.equal(meioDia(14).presumido, false);
});

test('campo vazio: presumido entra no cálculo', () => {
  const s = statusDoSecret({ criadoEm: '', agora: at('2027-11-20T00:00:00Z') });
  assert.equal(s.state, 'expiring');
  assert.equal(s.presumido, true);
  assert.equal(s.expiresOn, '2027-11-24');
});

test('falha observada vence o calendário', () => {
  const s = statusDoSecret({ criadoEm: '2026-12-01', agora: at('2026-12-02T00:00:00Z'), falha: 'pluggy-client-disabled' });
  assert.equal(s.state, 'pluggy-client-disabled');
  assert.equal(statusDoSecret({ criadoEm: '2026-12-01', agora: at('2026-12-02T00:00:00Z'), falha: 'outra' }).state, 'ok');
});

test('contagem por dia de calendário em Brasília, coerente com a data exibida', () => {
  const dias = iso => statusDoSecret({ criadoEm: '2026-12-01', agora: at(iso) }).daysLeft; // vence 2027-05-30
  assert.equal(dias('2027-05-29T12:00:00Z'), 1, 'achado: antes dava 0 ("vence hoje") com a data de amanhã');
  assert.equal(dias('2027-05-29T02:59:00Z'), 2, 'ainda 28/05 em Brasília');
  assert.equal(dias('2027-05-29T03:00:00Z'), 1, 'virada do dia em Brasília (00:00 BRT)');
  assert.equal(dias('2027-05-28T12:00:00Z'), 2);
  assert.equal(dias('2027-05-16T12:00:00Z'), 14);
  assert.equal(dias('2027-05-30T12:00:00Z'), 0, 'vencido: o estado é expired, não "vence hoje"');
});
