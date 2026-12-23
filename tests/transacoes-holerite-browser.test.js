// @ts-check
'use strict';
// Da fatia do Dashboard à lista de Transações, com o servidor real e dados fictícios.
const { startPayslipServer, FIXED_NOW } = require('./_holerite-linhas-server.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const CAPTURES = process.env.HOLERITE_CAPTURE_DIR;
const SLICE = 'a[href*="grupo=holerite%3Adespesas"]';
// Contribuição e saúde de cada holerite mensal fictício.
const TOTAL = /Descontado no holerite:\s*R\$\s*4\.260,00/;

/** @param {any} server @param {import('playwright').BrowserType} engine @param {number} width */
async function openApp(server, engine, width) {
  const browser = await launchShared(engine,
    engine === webkit ? { headless: true } : chromiumLaunchOptions());
  const context = await browser.newContext({
    viewport: { width, height: width < 500 ? 844 : 900 },
    ...(width < 500 ? { isMobile: true, hasTouch: true } : {}),
  });
  const [name, value] = server.cookie.split(';')[0].split('=');
  await context.addCookies([{ name, value, url: server.base }]);
  const page = await context.newPage();
  await page.clock.setFixedTime(FIXED_NOW);
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  return { browser, page, errors };
}

/** @param {import('playwright').Page} page @param {string} name */
async function capture(page, name) {
  if (!CAPTURES) return;
  fs.mkdirSync(CAPTURES, { recursive: true });
  await page.screenshot({ path: path.join(CAPTURES, name + '.png') });
}

/** @param {import('playwright').Page} page */
async function assertFiltered(page) {
  await page.locator('#f-count').getByText(TOTAL).waitFor();
  assert.match(await page.locator('#f-count').innerText(), /^2 descontos do holerite · /);
  assert.equal(new URL(page.url()).pathname, '/transacoes');
  assert.equal(await page.locator('#trx-list .txn-row').count(), 2);
  assert.equal(await page.locator('#trx-list .txn-row--payslip').count(), 2);
  assert.doesNotMatch(await page.locator('#trx-list .trx-day').innerText(), /R\$|—/);
  // Os gráficos não contam essas linhas: o resumo não mostra um zero enganoso.
  const toggle = page.locator('#trx-charts-toggle');
  const note = 'Os gráficos não incluem descontos do holerite';
  assert.equal(await page.locator('#trx-charts-summary').textContent(), note);
  await toggle.click();
  assert.equal(await page.locator('#trx-charts-body').innerText(), note);
  await toggle.click();
}

/** Lista misturada conta só as transações; mês sem holerite nomeia o grupo, nunca o id.
 * @param {import('playwright').Page} page @param {string} base */
async function assertCountsAndEmptyMonth(page, base) {
  await page.goto(base + '/transacoes');
  await page.locator('#f-count').getByText('linhas do holerite ficam fora do total').waitFor();
  const lines = await page.evaluate(async () => {
    const json = await (await fetch('/api/transacoes')).json();
    return { actual: json.transactions.length, payslip: json.payslipLines.length };
  });
  assert.ok(lines.payslip > 0);
  const count = await page.locator('#f-count').innerText();
  assert.match(count, new RegExp(`^(\\d+ de )?${lines.actual} transações · `));

  await page.goto(base + '/');
  await page.locator(SLICE).first().click();
  await page.locator('#f-count').getByText(TOTAL).waitFor();
  if ((page.viewportSize()?.width ?? 0) < 500) {
    const next = await page.evaluate(() => {
      const now = new Date();
      return new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 1)).toISOString().slice(0, 7);
    });
    await page.locator('button.month-label:visible').first().click();
    await page.locator(`.mp-cell[data-month="${next}"]`).click();
  } else await page.getByRole('button', { name: 'Próximo mês' }).first().click();
  const pill = page.locator('.trx-gpill-lbl');
  await page.waitForFunction(() => !document.querySelector('#trx-list .txn-row--payslip'));
  assert.equal(await pill.innerText(), 'Grupo: Despesas descontadas no holerite');
}

test('fatia do holerite abre Transações filtrada, no mês atual e num fechado', async t => {
  const server = await startPayslipServer();
  try {
    for (const [name, engine, width] of /** @type {const} */ ([
      ['desktop', chromium, 1440], ['telefone', chromium, 390], ['telefone-webkit', webkit, 390],
    ])) {
      await t.test(name, async () => {
        const { browser, page, errors } = await openApp(server, engine, width);
        try {
          await page.goto(server.base + '/');
          await page.locator(SLICE).first().waitFor();
          await page.locator(SLICE).first().click();
          await assertFiltered(page);
          await capture(page, `${name}-filtrada`);

          await page.goto(server.base + '/');
          await page.locator(SLICE).first().waitFor();
          if (width < 500) {
            await page.locator('button.month-label:visible').first().click();
            await page.locator('.mp-cell[data-month="2026-05"]').click();
          }
          else await page.getByRole('button', { name: 'Mês anterior' }).first().click();
          await page.locator(`${SLICE}[href*="de=2026-05-01"]`).first().click();
          await assertFiltered(page);

          // Somente leitura: nada de editar, e o modo de seleção não oferece a linha.
          const rows = page.locator('#trx-list .txn-row--payslip');
          const edits = '[data-cat-edit], [data-payee-edit], [data-desc-edit], [data-tag-edit],'
            + ' [data-txn-sheet]';
          assert.equal(await rows.locator(edits).count(), 0);
          await page.locator('#trx-select-toggle').click();
          assert.equal(await rows.locator('.txn-select, a').count(), 0);
          await page.locator('#trx-bulk [data-bulk-cancel], #trx-bulk-cancel').first().click();

          await page.getByRole('link', { name: /^Abrir holerite: PLANO DE SAUDE/ }).click();
          await page.waitForURL(/\/holerite/);
          // Antes da navegação seguinte: o WebKit acusa o fetch que ela interrompe.
          assert.deepEqual(errors, []);
          await assertCountsAndEmptyMonth(page, server.base);
        } finally { await browser.close(); }
      });
    }
  } finally { await server.stop(); }
});
