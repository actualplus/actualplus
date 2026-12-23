'use strict';
// @ts-check
// Divergência no card Agendamentos do Dashboard: linha atrasada com selo,
// tooltip e "Já paga" em 360/390/412/440/1440. Capturas em
// qa/agendamentos-divergencia/dashboard-<cenário>-<largura>.jpg.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { assertNoOverflow, semNbsp } = require('./_web-harness.js');

const WIDTHS = [360, 390, 412, 440, 1440];
const OUT = path.join(__dirname, '..', 'qa', 'agendamentos-divergencia');

/** @param {'vazio'|'meio'|'cheio'} scenario @param {any} payload */
function applyScenario(scenario, payload) {
  const base = [
    { id: 'late-1', name: 'Condomínio', date: '2026-06-01', dueDate: '2026-05-15', amount: -68000, daysLate: 28 },
    { id: 'late-2', name: 'Internet', date: '2026-06-10', dueDate: '2026-06-08', amount: -12990, daysLate: 4 },
    { id: 'late-3', name: 'Energia', date: '2026-06-12', dueDate: '2026-06-10', amount: -24000, daysLate: 2 },
  ];
  const divergent = scenario === 'vazio' ? 0 : scenario === 'meio' ? 1 : 3;
  payload.overdueSchedules = base.map((row, index) => (index < divergent
    ? { ...row, divergence: true, nextDate: '2026-07-15' }
    : row));
}

test('Dashboard: divergência no card Agendamentos em 360/390/412/440/1440', async t => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await launchShared(chromium);
  t.after(() => browser.close());
  for (const scenario of /** @type {const} */ (['vazio', 'meio', 'cheio'])) {
    for (const width of WIDTHS) {
      const server = createFakeServer();
      await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
      t.after(() => server.close());
      const port = /** @type {any} */ (server.address()).port;
      const payload = buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras,
        { isCurrentMonth: true, currentMonth: '2026-06' });
      applyScenario(scenario, payload);
      const mobile = width < 768;
      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 },
        hasTouch: mobile, isMobile: mobile, timezoneId: 'America/Sao_Paulo' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.route('**/api/dashboard?*', route => route.fulfill({ json: { ...payload, isCurrentMonth: true } }));
      await page.goto(`http://127.0.0.1:${port}/dashboard?month=2026-06`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('#dash-upcoming');
      await card.waitFor({ state: 'visible', timeout: 15000 });
      const badge = card.locator('.sched-label--divergence');
      assert.equal(await badge.count(), scenario === 'vazio' ? 0 : scenario === 'meio' ? 1 : 3,
        `${scenario} ${width}px: um selo por ocorrência divergente`);
      if (scenario !== 'vazio') {
        const tip = semNbsp(await badge.first().getAttribute('data-tooltip'));
        assert.match(tip, /avançou este agendamento para .* sem pagamento registrado para/);
        assert.equal(await card.locator('button[data-paid-id]').count(), scenario === 'meio' ? 1 : 3,
          `${scenario} ${width}px: "Já paga" em cada linha divergente`);
        if (width === 1440) {
          await badge.first().hover();
          const tooltip = page.locator('#js-tooltip');
          await tooltip.waitFor({ state: 'visible', timeout: 3000 });
          assert.match(semNbsp(await tooltip.innerText()), /sem pagamento registrado/);
          await page.mouse.move(0, 0);
        }
      }
      await assertNoOverflow(page, { label: `dashboard ${scenario} ${width}px` });
      assert.deepEqual(errors, [], `${scenario} ${width}px: sem erro de console`);
      await card.screenshot({ path: path.join(OUT, `dashboard-${scenario}-${width}.jpg`), type: 'jpeg', quality: 72 });
      await context.close();
    }
  }
});
