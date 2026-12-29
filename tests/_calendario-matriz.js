'use strict';

const assert = require('node:assert/strict');

const ZONES = ['America/Sao_Paulo', 'UTC', 'Asia/Tokyo'];
const DAYS = [
  '2026-01-01', '2026-01-31', '2026-02-01', '2026-02-28', '2026-03-01',
  '2026-04-03', '2026-04-04', '2026-04-06', '2026-04-07',
  '2026-11-20', '2026-11-23', '2026-12-25', '2026-12-31', '2027-01-01',
  '2028-02-28', '2028-02-29', '2028-03-01',
];
const HOURS = ['21:00:00', '22:00:00', '23:59:59', '00:00:00'];
const HOLIDAYS = new Set(['01-01', '04-03', '11-20', '12-25']);
const DAY_MS = 86_400_000;
const utc = day => Date.parse(day + 'T00:00:00Z');
const dayAt = ms => new Date(ms).toISOString().slice(0, 10);
const shift = (day, amount) => dayAt(utc(day) + amount * DAY_MS);
const int = day => Number(day.replaceAll('-', ''));
const iso = n => String(n).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
const monthOf = day => day.slice(0, 7);
const offsetMonth = (day, n) => dayAt(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + n, 1));
const endOfMonth = day => shift(offsetMonth(day, 1), -1);
const business = day => ![0, 6].includes(new Date(utc(day)).getUTCDay())
  && !HOLIDAYS.has(day.slice(5));

function businessFrom(day, direction) {
  while (!business(day)) day = shift(day, direction);
  return day;
}

function localDate(day, time = '12:00:00') {
  return new Date(day + 'T' + time);
}

function setZone(zone) {
  process.env.TZ = zone;
  assert.equal(new Intl.DateTimeFormat().resolvedOptions().timeZone, zone);
}

function restoreZone(zone) {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
}

function installHolidays(t) {
  const { feriadosStore } = require('../lib/feriados.js');
  t.mock.method(feriadosStore, 'officialHolidays', year =>
    new Set([...HOLIDAYS].map(day => `${year}-${day}`)));
}

module.exports = {
  installHolidays,
  ZONES, DAYS, HOURS, HOLIDAYS, DAY_MS, utc, shift, int, iso, monthOf, offsetMonth, endOfMonth,
  business, businessFrom, localDate, setZone, restoreZone,
};
