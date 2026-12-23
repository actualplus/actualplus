'use strict';
// Deslocamento do livro de demonstração para o mês corrente (regra no topo de
// `tools/demo/deslocamento.js`).

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  ANCHOR_DATE, todayInSaoPaulo, deltaMonths, shiftDate, shiftMonth, asOfDate, shiftPlan,
  daysInMonth, isWeekend,
} = require('../tools/demo/deslocamento.js');
const catalog = require('../tools/screenshots/demo/catalog.js');

test('todayInSaoPaulo usa o fuso da persona, não o do processo', () => {
  // 02/01/2027 01:30 UTC ainda é 01/01 em São Paulo (UTC-3).
  assert.equal(todayInSaoPaulo(new Date('2027-01-02T01:30:00Z')), '2027-01-01');
  assert.equal(todayInSaoPaulo(new Date('2027-01-02T03:00:00Z')), '2027-01-02');
});

test('deltaMonths conta meses inteiros, inclusive na virada de ano', () => {
  assert.equal(deltaMonths('2026-06-12', '2026-06-30'), 0);
  assert.equal(deltaMonths('2026-06-12', '2026-11-15'), 5);
  // jun/2026 + 7 meses = jan/2027
  assert.equal(deltaMonths('2026-06-12', '2027-01-20'), 7);
  assert.equal(deltaMonths('2026-06-12', '2027-06-12'), 12);
  assert.equal(deltaMonths('2026-06-12', '2026-03-01'), -3);
});

test('shiftDate preserva o dia do mês', () => {
  assert.equal(shiftDate('2026-06-05', 5), '2026-11-05');
  assert.equal(shiftDate('2025-06-10', 5), '2025-11-10');
});

test('shiftDate atravessa a virada de ano', () => {
  assert.equal(shiftDate('2025-12-19', 2), '2026-02-19');
  // 12/06/2026 +7 meses cai em 12/01/2027 (terça, dia útil)
  assert.equal(shiftDate(ANCHOR_DATE, 7), '2027-01-12');
});

test('shiftDate faz clamp no mês curto e mantém fim de mês no fim', () => {
  assert.equal(daysInMonth('2026-02'), 28);
  assert.equal(shiftDate('2026-01-31', 1), '2026-02-28');
  assert.equal(shiftDate('2026-07-31', 1), '2026-08-31');
  // 31/05/2025 (fim de mês) +9 meses = 28/02/2026, que é sábado: fim de mês
  // continua sendo o último dia, sem recuo para sexta.
  assert.equal(shiftDate('2025-05-31', 9), '2026-02-28');
  assert.equal(isWeekend('2026-02-28'), true);
});

test('shiftDate recua dia útil que caiu no fim de semana, e só esse', () => {
  // 05/06/2026 é sexta; +5 meses = 05/11/2026, quinta — fica.
  assert.equal(shiftDate('2026-06-05', 5), '2026-11-05');
  // 12/06/2026 é sexta; +5 = 12/11/2026, quinta.
  assert.equal(shiftDate(ANCHOR_DATE, 5), '2026-11-12');
  // 08/06/2026 é segunda; +5 = 08/11/2026, domingo → sexta 06/11.
  assert.equal(shiftDate('2026-06-08', 5), '2026-11-06');
  // 13/06/2026 é sábado (passeio de fim de semana): não é empurrado para a
  // sexta, só deslocado em meses — 13/11/2026 é sexta e fica.
  assert.equal(shiftDate('2026-06-13', 5), '2026-11-13');
  // 14/06/2026 é domingo: +5 meses = 14/11/2026, sábado, e fica (nada de recuo).
  assert.equal(shiftDate('2026-06-14', 5), '2026-11-14');
  assert.equal(isWeekend('2026-11-14'), true);
});

test('shiftDate não inventa futuro: a âncora é limitada a hoje', () => {
  const plan = shiftPlan('2026-11-08');
  assert.equal(plan.delta, 5);
  assert.equal(plan.anchor, '2026-11-12');
  assert.equal(plan.asOf, '2026-11-08');
  assert.equal(asOfDate('2027-01-20', 7), '2027-01-12');
});

test('shiftDate é identidade quando o mês é o da âncora', () => {
  assert.equal(shiftDate('2026-06-12', 0), '2026-06-12');
  const plan = shiftPlan('2026-06-12');
  assert.deepEqual(plan, { today: '2026-06-12', delta: 0, asOf: '2026-06-12', anchor: '2026-06-12' });
});

test('shiftMonth desloca a chave do orçamento', () => {
  assert.equal(shiftMonth('2025-06', 5), '2025-11');
  assert.equal(shiftMonth('2026-12', 5), '2027-05');
});

test('o calendário do livro desloca dateOf e mantém os meses da âncora', () => {
  const plan = shiftPlan('2027-01-20');
  const { shiftCalendar } = require('../tools/demo/deslocamento.js');
  const cal = shiftCalendar(plan, catalog);
  assert.equal(cal.MONTHS, catalog.MONTHS);
  assert.equal(cal.TODAY, '2027-01-12');
  assert.equal(cal.OPENING_DATE, '2025-12-31');
  assert.equal(cal.dateOf('2026-06', 5), '2027-01-05');
});
