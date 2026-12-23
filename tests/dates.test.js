'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  isoDate,
  abDateInt,
  monthKey,
  parseIso,
  parseAbDate,
  addDays,
  daysBetween,
  endOfMonth,
  startOfMonth,
  monthsAgo,
  isBusinessDay,
  isOpenFinanceLagDay,
  horaMinutoBRT,
} = require('../lib/dates.js');

// ─── isoDate ─────────────────────────────────────────────────────────────────

test('isoDate: retorna YYYY-MM-DD para data conhecida', () => {
  assert.equal(isoDate(new Date(2026, 4, 24)), '2026-05-24');
});

test('isoDate: zero-pads mês e dia', () => {
  assert.equal(isoDate(new Date(2025, 0, 3)), '2025-01-03');
});

test('isoDate: dezembro (mês 12)', () => {
  assert.equal(isoDate(new Date(2025, 11, 31)), '2025-12-31');
});

// ─── abDateInt ────────────────────────────────────────────────────────────────

test('abDateInt: retorna inteiro YYYYMMDD', () => {
  assert.equal(abDateInt(new Date(2026, 4, 24)), 20260524);
});

test('abDateInt: primeiro dia do ano', () => {
  assert.equal(abDateInt(new Date(2025, 0, 1)), 20250101);
});

test('abDateInt: último dia do ano', () => {
  assert.equal(abDateInt(new Date(2025, 11, 31)), 20251231);
});

// ─── monthKey ────────────────────────────────────────────────────────────────

test('monthKey: retorna YYYY-MM', () => {
  assert.equal(monthKey(new Date(2026, 4, 24)), '2026-05');
});

test('monthKey: zero-pads mês de um dígito', () => {
  assert.equal(monthKey(new Date(2026, 0, 15)), '2026-01');
});

// ─── parseIso ─────────────────────────────────────────────────────────────────

test('parseIso: converte string para Date sem UTC shift', () => {
  const d = parseIso('2026-05-24');
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(),    4);
  assert.equal(d.getDate(),     24);
});

test('parseIso: round-trip com isoDate', () => {
  const s = '2025-11-07';
  assert.equal(isoDate(parseIso(s)), s);
});

// ─── parseAbDate ──────────────────────────────────────────────────────────────

test('parseAbDate: converte inteiro YYYYMMDD para Date local', () => {
  const d = parseAbDate(20260524);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(),    4);
  assert.equal(d.getDate(),     24);
});

test('parseAbDate: round-trip com abDateInt', () => {
  const n = 20251231;
  assert.equal(abDateInt(parseAbDate(n)), n);
});

// ─── addDays ──────────────────────────────────────────────────────────────────

test('addDays: soma dias dentro do mês', () => {
  assert.equal(addDays('2026-05-10', 5), '2026-05-15');
});

test('addDays: subtrai dias (n negativo)', () => {
  assert.equal(addDays('2026-05-10', -5), '2026-05-05');
});

test('addDays: cruza fim de mês', () => {
  assert.equal(addDays('2026-05-31', 1), '2026-06-01');
});

test('addDays: cruza virada de ano', () => {
  assert.equal(addDays('2025-12-31', 1), '2026-01-01');
});

test('addDays: subtrai cruzando início de mês', () => {
  assert.equal(addDays('2026-06-01', -1), '2026-05-31');
});

// ─── endOfMonth ───────────────────────────────────────────────────────────────

test('endOfMonth: último dia de maio', () => {
  const d = endOfMonth(new Date(2026, 4, 10));
  assert.equal(d.getDate(), 31);
  assert.equal(d.getMonth(), 4);
});

test('endOfMonth: fevereiro em ano bissexto (2024)', () => {
  const d = endOfMonth(new Date(2024, 1, 1));
  assert.equal(d.getDate(), 29);
});

test('endOfMonth: fevereiro em ano não-bissexto (2025)', () => {
  const d = endOfMonth(new Date(2025, 1, 1));
  assert.equal(d.getDate(), 28);
});

test('endOfMonth: dezembro', () => {
  const d = endOfMonth(new Date(2025, 11, 15));
  assert.equal(d.getDate(), 31);
  assert.equal(d.getMonth(), 11);
});

// ─── startOfMonth ─────────────────────────────────────────────────────────────

test('startOfMonth: retorna dia 1 do mês', () => {
  const d = startOfMonth(new Date(2026, 4, 24));
  assert.equal(d.getDate(),  1);
  assert.equal(d.getMonth(), 4);
  assert.equal(d.getFullYear(), 2026);
});

test('startOfMonth: dia 1 de janeiro', () => {
  const d = startOfMonth(new Date(2026, 0, 15));
  assert.equal(d.getDate(),  1);
  assert.equal(d.getMonth(), 0);
});

// ─── monthsAgo ────────────────────────────────────────────────────────────────

test('monthsAgo: 2 meses antes de março é janeiro', () => {
  const d = monthsAgo(new Date(2026, 2, 15), 2);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(),    0);
  assert.equal(d.getDate(),     1);
});

test('monthsAgo: cruza virada de ano (jan - 2 = nov do ano anterior)', () => {
  const d = monthsAgo(new Date(2026, 0, 10), 2);
  assert.equal(d.getFullYear(), 2025);
  assert.equal(d.getMonth(),    10);
  assert.equal(d.getDate(),     1);
});

test('monthsAgo: 0 meses = primeiro dia do mês corrente', () => {
  const d = monthsAgo(new Date(2026, 4, 24), 0);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(),    4);
  assert.equal(d.getDate(),     1);
});

test('monthsAgo: 12 meses antes = mesmo mês do ano anterior', () => {
  const d = monthsAgo(new Date(2026, 4, 1), 12);
  assert.equal(d.getFullYear(), 2025);
  assert.equal(d.getMonth(),    4);
});

// --- daysBetween ---

test('daysBetween: dias consecutivos e mesmo dia', () => {
  assert.equal(daysBetween('2026-06-05', '2026-06-06'), 1);
  assert.equal(daysBetween('2026-06-06', '2026-06-06'), 0);
});

test('daysBetween: negativo quando `to` é anterior', () => {
  assert.equal(daysBetween('2026-06-06', '2026-06-03'), -3);
});

test('daysBetween: atravessa mês e ano', () => {
  assert.equal(daysBetween('2026-01-30', '2026-02-02'), 3);
  assert.equal(daysBetween('2025-12-31', '2026-01-01'), 1);
});

test('daysBetween: atravessa mudança de horário sem erro de arredondamento', () => {
  // Brasil não usa mais DST, mas a normalização para meio-dia deve valer em
  // qualquer TZ — a conta não pode devolver 0 ou 2 para dias adjacentes.
  assert.equal(daysBetween('2026-10-17', '2026-10-18'), 1);
  assert.equal(daysBetween('2026-02-14', '2026-02-15'), 1);
});

// ─── isBusinessDay / isOpenFinanceLagDay ─────────────────────────────────────

test('isBusinessDay: com a lista oficial do ano, feriado móvel e 20/11 não são úteis', () => {
  const { feriadosStore } = require('../lib/feriados.js');
  const before = feriadosStore.read();
  feriadosStore.write({ schemaVersion: 2, years: { 2026: {
    fetchedAt: '2026-10-05T12:00:00.000Z',
    dates: ['2026-01-01', '2026-02-16', '2026-02-17', '2026-04-03', '2026-06-04', '2026-09-07', '2026-11-20', '2026-12-25']
      .map(date => ({ date, name: 'Feriado' })),
  } } });
  try {
    assert.equal(isBusinessDay(new Date(2026, 1, 16)), false, 'segunda de Carnaval');
    assert.equal(isBusinessDay(new Date(2026, 5, 4)), false, 'Corpus Christi');
    assert.equal(isBusinessDay(new Date(2026, 10, 20)), false, 'Consciência Negra');
    assert.equal(isBusinessDay(new Date(2026, 1, 18)), true, 'Quarta de Cinzas é útil');
    assert.equal(isBusinessDay(new Date(2026, 9, 12)), true, 'a lista oficial manda: 12/10 fora dela é útil');
  } finally {
    feriadosStore.write(before);
  }
});

test('isBusinessDay: ano sem lista oficial usa os feriados fixos, inclusive o 20/11', () => {
  assert.equal(isBusinessDay(new Date(2031, 10, 20)), false, 'quinta, 20/11/2031');
  assert.equal(isBusinessDay(new Date(2031, 8, 8)), true, 'segunda comum');
});

test('isBusinessDay: seg–sex é útil, sáb/dom e feriado nacional fixo não', () => {
  assert.equal(isBusinessDay(new Date(2026, 8, 25)), true, 'sexta');
  assert.equal(isBusinessDay(new Date(2026, 8, 26)), false, 'sábado');
  assert.equal(isBusinessDay(new Date(2026, 8, 27)), false, 'domingo');
  assert.equal(isBusinessDay(new Date(2026, 8, 28)), true, 'segunda');
  assert.equal(isBusinessDay(new Date(2026, 8, 7)), false, 'feriado de 7 de setembro');
});

test('isOpenFinanceLagDay: dia não útil e o dia útil seguinte inteiro', () => {
  const noon = (m, d) => new Date(2026, m, d, 12);
  assert.equal(isOpenFinanceLagDay(noon(8, 25)), false, 'sexta após dia útil');
  assert.equal(isOpenFinanceLagDay(noon(8, 26)), true, 'sábado');
  assert.equal(isOpenFinanceLagDay(noon(8, 27)), true, 'domingo');
  assert.equal(isOpenFinanceLagDay(new Date(2026, 8, 28, 23, 59)), true, 'segunda até o fim do dia');
  assert.equal(isOpenFinanceLagDay(new Date(2026, 8, 29, 0, 0)), false, 'terça já compara');
});

test('isOpenFinanceLagDay: feriado de segunda empurra a janela até terça', () => {
  assert.equal(isOpenFinanceLagDay(new Date(2026, 8, 7, 19)), true, 'feriado');
  assert.equal(isOpenFinanceLagDay(new Date(2026, 8, 8, 13)), true, 'terça após o feriado');
  assert.equal(isOpenFinanceLagDay(new Date(2026, 8, 9, 7)), false, 'quarta');
});

test('isOpenFinanceLagDay: feriado de sexta abre a janela na própria sexta', () => {
  // 01/05/2026 é sexta: sex (feriado) + sáb + dom + seg (dia útil seguinte).
  assert.equal(isOpenFinanceLagDay(new Date(2026, 3, 30, 22)), false, 'quinta');
  assert.equal(isOpenFinanceLagDay(new Date(2026, 4, 1, 7)), true, 'sexta feriado');
  assert.equal(isOpenFinanceLagDay(new Date(2026, 4, 4, 13)), true, 'segunda');
  assert.equal(isOpenFinanceLagDay(new Date(2026, 4, 5, 7)), false, 'terça');
});

test('horaMinutoBRT: horário local HH:MM, independente do TZ do processo', () => {
  assert.equal(horaMinutoBRT('2026-09-10T12:49:00-03:00'), '12:49');
  assert.equal(horaMinutoBRT('2026-09-10T03:05:00Z'), '00:05', 'madrugada em BRT');
  assert.equal(horaMinutoBRT(new Date('2026-09-10T23:59:00-03:00')), '23:59');
  assert.equal(horaMinutoBRT(null), null);
  assert.equal(horaMinutoBRT(''), null);
  assert.equal(horaMinutoBRT('ilegível'), null);
});

// ─── lastBusinessDayOnOrBefore / salaryPayday ────────────────────────────────

test('lastBusinessDayOnOrBefore: dia útil fica, feriado e fim de semana recuam', () => {
  const { lastBusinessDayOnOrBefore } = require('../lib/dates.js');
  assert.equal(lastBusinessDayOnOrBefore('2026-12-23'), '2026-12-23');
  assert.equal(lastBusinessDayOnOrBefore('2026-12-25'), '2026-12-24', 'feriado de sexta');
  assert.equal(lastBusinessDayOnOrBefore('2026-12-26'), '2026-12-24', 'sábado depois do feriado');
  assert.equal(lastBusinessDayOnOrBefore('2026-12-27'), '2026-12-24', 'domingo depois do feriado');
  assert.equal(lastBusinessDayOnOrBefore('2026-10-25'), '2026-10-23', 'domingo comum');
});

test('lastBusinessDayOnOrBefore: atravessa a virada do mês e do ano', () => {
  const { lastBusinessDayOnOrBefore } = require('../lib/dates.js');
  assert.equal(lastBusinessDayOnOrBefore('2027-01-01'), '2026-12-31');
  assert.equal(lastBusinessDayOnOrBefore('2027-02-01'), '2027-02-01', 'segunda útil');
});

test('salaryPayday: salário em dia útil é o próprio dia', () => {
  const { salaryPayday } = require('../lib/dates.js');
  assert.equal(salaryPayday('2026-12-22', '2026-12-01'), '2026-12-22');
});

test('salaryPayday: feriado e fim de semana antecipam para o dia útil anterior', () => {
  const { salaryPayday } = require('../lib/dates.js');
  assert.equal(salaryPayday('2026-12-25', '2026-12-01'), '2026-12-24');
  assert.equal(salaryPayday('2026-07-25', '2026-07-01'), '2026-07-24', 'sábado');
  assert.equal(salaryPayday('2026-10-25', '2026-10-01'), '2026-10-23', 'domingo');
});

test('salaryPayday: antecipado já passado vira hoje, nunca o passado', () => {
  const { salaryPayday } = require('../lib/dates.js');
  assert.equal(salaryPayday('2026-12-25', '2026-12-25'), '2026-12-25', 'hoje é o feriado');
  assert.equal(salaryPayday('2026-12-26', '2026-12-26'), '2026-12-26', 'hoje é sábado');
});

test('salaryPayday: salário no começo do mês pode antecipar para o mês anterior', () => {
  const { salaryPayday } = require('../lib/dates.js');
  assert.equal(salaryPayday('2027-01-01', '2026-12-10'), '2026-12-31');
});
