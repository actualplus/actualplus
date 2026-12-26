'use strict';
require('./_setup');

// Dashboard no navegador: o selo de atraso fica junto do nome no desktop e, no
// telefone, na mesma coluna nas linhas com e sem o botão "Pular" (o mesmo
// agendamento atrasado em duas ocorrências).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard } = require('./_dashboard-harness.js');

const TODAY = '2026-07-06';
const ROW = '#dash-upcoming .sched-row';

function seed(payload) {
  payload.todaySchedules = [];
  payload.upcoming = [];
  payload.overdueSchedules = [
    { id: 'seguro', name: 'Seguro', date: '2026-06-15', amount: -10000, daysLate: 21 },
    { id: 'seguro', name: 'Seguro', date: '2026-06-16', amount: -10000, daysLate: 20 },
    { id: 'luz', name: 'Luz', date: '2026-06-17', amount: -20000, daysLate: 19 },
  ];
}

async function badgeEdges(page) {
  return page.locator(`${ROW} .sched-label`).evaluateAll(els => els.map(el => {
    const { left, right } = el.getBoundingClientRect();
    const row = el.closest('.sched-row');
    const gap = left - row.querySelector('.sched-name-text').getBoundingClientRect().right;
    return { row: row.textContent.trim().slice(0, 12), left, right, gap };
  }));
}

for (const width of [390, 1440]) {
  test(`DASHBOARD: selo de atraso com e sem "Pular" a ${width}px`, async t => {
    const page = await _loadDashboard(t, { width, height: 900 }, seed, { now: `${TODAY}T10:00:00` });
    await page.locator(ROW).first().waitFor();
    assert.equal(await page.locator(`${ROW} button.sched-skip`).count(), 2, 'só a 1ª ocorrência de cada id tem botão');
    const slots = page.locator(`${ROW} .sched-skip--slot`);
    assert.equal(await slots.count(), 1, 'a ocorrência repetida reserva o espaço');
    assert.equal(await slots.first().getAttribute('aria-hidden'), 'true');
    assert.equal(await page.locator(`${ROW} .sched-skip--slot:focus, ${ROW} span.sched-skip[tabindex]`).count(), 0);

    const edges = await badgeEdges(page);
    assert.equal(edges.length, 3);
    if (width >= 1024) {
      for (const e of edges) assert.ok(e.gap >= 0 && e.gap <= 12, `${e.row}: selo a ${e.gap}px do nome`);
      return;
    }
    for (const e of edges) {
      assert.ok(Math.abs(e.right - edges[0].right) < 1, `${width}px: right de ${e.row} difere`);
      assert.ok(Math.abs(e.left - edges[0].left) < 5, `${width}px: left de ${e.row} difere ${JSON.stringify(edges)}`);
    }
  });
}

test('DASHBOARD: linha selecionada continua mostrando o "Pular" e o nome não quebra sílaba no celular', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, seed, { now: `${TODAY}T10:00:00` });
  await page.locator(ROW).first().waitFor();
  const heights = await page.locator(ROW).evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
  assert.ok(Math.max(...heights) < 60, `linhas altas demais: ${heights}`);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator(ROW, { hasText: 'Luz' }).locator('.sched-name-text').click();
  assert.equal(await page.locator(`${ROW} button.sched-skip:visible`).count(), 1);
});
