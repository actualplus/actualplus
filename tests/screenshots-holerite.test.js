'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildHoleriteFixture, VOLUMES, payDate } = require('../tools/screenshots/holerite-fixture.js');
const { publicFixtures } = require('../tools/screenshots/public-fixtures.js');

test('holerite sintético fecha: proventos − descontos = líquido, em todos os volumes', () => {
  for (const [volume, { months }] of Object.entries(VOLUMES)) {
    const data = buildHoleriteFixture(/** @type {any} */ (volume));
    assert.equal(data.months.length, months, volume);
    assert.equal(data.history.length, months, volume);
    for (const month of data.months) {
      const [section] = data.xray[month].sections;
      const deductions = section.blocks.reduce((sum, b) => sum + b.value, 0);
      assert.equal(section.gross - deductions, section.net, `${volume} ${month}`);
      assert.equal(section.grossItems.reduce((s, i) => s + i.valor, 0), section.gross, `${volume} ${month}`);
      const item = data.conference.items.find(i => i.month === month);
      assert.equal(item.expected, section.net, `${volume} ${month}`);
    }
  }
});

test('holerite sintético segue o calendário: competências consecutivas e crédito só depois da data', () => {
  const few = buildHoleriteFixture('poucos');
  const many = buildHoleriteFixture('muitos');
  assert.deepEqual(few.months, ['2026-05', '2026-04']);
  assert.equal(many.months.at(-1), '2025-06');
  assert.equal(payDate('2026-05'), '2026-06-05');
  assert.equal(payDate('2026-02'), '2026-03-05');
  assert.equal(few.conference.items[0].status, 'upcoming');
  assert.equal(few.conference.items[0].credit, null);
  assert.equal(many.conference.items[0].status, 'ok');
  assert.equal(many.conference.items[0].credit.amount, many.conference.items[0].expected);
});

test('holerite das capturas não carrega nome, empregador, documento ou marca real', () => {
  for (const json of [
    JSON.stringify(buildHoleriteFixture('muitos')),
    JSON.stringify(publicFixtures.routes['/api/holerite']),
  ]) {
    assert.doesNotMatch(json, /Conta B|Conta C|Caixa|Conta Corrente A|Banco do Brasil|\d{3}\.\d{3}\.\d{3}-\d{2}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/i);
  }
  assert.throws(() => buildHoleriteFixture(/** @type {any} */ ('x')), /desconhecido/);
});
