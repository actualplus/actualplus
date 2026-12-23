'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { _parseAnbimaYear, refreshHolidays, REFRESH_DAYS } = require('../integrations/anbima/feriados.js');
const { createFeriadosStore } = require('../lib/feriados.js');
const { dbFor } = require('./_documentos');

const page = year => fs.readFileSync(path.join(__dirname, 'fixtures', 'anbima', `feriados-${year}.html`), 'utf8');

test('_parseAnbimaYear lê a página real da ANBIMA, com os feriados móveis e o nome', () => {
  const y2026 = _parseAnbimaYear(page(2026), 2026);
  assert.equal(y2026.length, 13);
  const byDate = new Map(y2026.map(h => [h.date, h.name]));
  assert.equal(byDate.get('2026-01-01'), 'Confraternização Universal');
  assert.equal(byDate.get('2026-02-16'), 'Carnaval');
  assert.equal(byDate.get('2026-04-03'), 'Paixão de Cristo');
  assert.equal(byDate.get('2026-06-04'), 'Corpus Christi');
  assert.equal(byDate.get('2026-11-20'), 'Dia Nacional de Zumbi e da Consciência Negra');
  assert.equal(byDate.get('2026-12-25'), 'Natal');
  assert.deepEqual(y2026.map(h => h.date), y2026.map(h => h.date).sort(), 'ordenado');
  const y2027 = _parseAnbimaYear(page(2027), 2027);
  const names2027 = new Map(y2027.map(h => [h.date, h.name]));
  for (const d of ['2027-02-08', '2027-02-09', '2027-03-26', '2027-05-27']) assert.ok(names2027.has(d), d);
  assert.equal(names2027.get('2027-10-12'), 'Nossa Sr.ª Aparecida - Padroeira do Brasil');
  for (const h of [...y2026, ...y2027]) assert.doesNotMatch(h.name, /[&<>]/, `${h.date}: ${h.name}`);
});

test('_parseAnbimaYear recusa página de outro ano ou sem a tabela', () => {
  assert.throws(() => _parseAnbimaYear(page(2026), 2027), /2027/);
  assert.throws(() => _parseAnbimaYear('<html><body>manutenção</body></html>', 2026), /2026/);
  const semNatal = page(2026).replace('25/12/26', '24/12/26');
  assert.throws(() => _parseAnbimaYear(semNatal, 2026), /25\/12/);
});

/** @param {string} name */
function tempStore(name) {
  const dir = fs.mkdtempSync(path.join(process.env.ACTUALPLUS_CACHE_DIR || '/tmp', `${name}-`));
  const filePath = path.join(dir, 'feriados.json');
  return createFeriadosStore({ filePath, db: dbFor(filePath) });
}

const NOW = new Date('2026-10-05T12:00:00-03:00');

test('refreshHolidays busca o ano anterior, o corrente e o seguinte quando faltam', async () => {
  const store = tempStore('fer-a');
  const asked = [];
  const result = await refreshHolidays({
    store, now: NOW,
    fetchYear: async year => { asked.push(year); return [{ date: `${year}-01-01`, name: 'Confraternização Universal' }, { date: `${year}-12-25`, name: 'Natal' }]; },
  });
  assert.deepEqual(asked, [2025, 2026, 2027]);
  assert.deepEqual(result, { fetched: [2025, 2026, 2027], failed: [], missing: [] });
  assert.deepEqual([...store.officialHolidays(2027) ?? []], ['2027-01-01', '2027-12-25']);
  assert.equal(store.holidayName('2027-12-25'), 'Natal');
});

test('refreshHolidays não rebusca ano recente e rebusca o vencido', async () => {
  const store = tempStore('fer-b');
  const fresh = new Date(NOW.getTime() - 2 * 86400e3).toISOString();
  const stale = new Date(NOW.getTime() - (REFRESH_DAYS + 1) * 86400e3).toISOString();
  store.write({ schemaVersion: 2, years: {
    2025: { fetchedAt: fresh, dates: [{ date: '2025-01-01', name: 'Confraternização Universal' }] },
    2026: { fetchedAt: fresh, dates: [{ date: '2026-01-01', name: 'Confraternização Universal' }] },
    2027: { fetchedAt: stale, dates: [{ date: '2027-01-01', name: 'Confraternização Universal' }] },
  } });
  const asked = [];
  const result = await refreshHolidays({
    store, now: NOW,
    fetchYear: async year => { asked.push(year); return [{ date: `${year}-01-01`, name: 'Confraternização Universal' }, { date: `${year}-02-08`, name: 'Carnaval' }]; },
  });
  assert.deepEqual(asked, [2027]);
  assert.deepEqual(result.fetched, [2027]);
  assert.ok(store.officialHolidays(2027)?.has('2027-02-08'));
});

test('refreshHolidays: falha mantém o ano em cache e aponta o que ficou sem lista oficial', async () => {
  const store = tempStore('fer-c');
  const stale = new Date(NOW.getTime() - (REFRESH_DAYS + 1) * 86400e3).toISOString();
  store.write({ schemaVersion: 2, years: { 2026: { fetchedAt: stale, dates: [{ date: '2026-02-16', name: 'Carnaval' }] } } });
  const result = await refreshHolidays({
    store, now: NOW,
    fetchYear: async () => { throw new Error('ANBIMA respondeu 503'); },
  });
  assert.deepEqual(result.fetched, []);
  assert.deepEqual(result.failed.map(f => f.year), [2025, 2026, 2027]);
  assert.match(result.failed[0].error, /503/);
  assert.deepEqual(result.missing, [2025, 2027], '2026 segue com a lista antiga');
  assert.ok(store.officialHolidays(2026)?.has('2026-02-16'));
});
