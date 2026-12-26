'use strict';
// @ts-check
require('./_setup');

/**
 * Página Agendamentos: "Pular próxima ocorrência" na ficha (mesma confirmação,
 * endpoint e avisos do Dashboard) e "Média paga" ao lado dos pagamentos. Servidor
 * falso + fixture real (tools/screenshots/agendamentos-fixture.js), WebKit nas
 * duas resoluções de referência. `SHOTS_DIR` grava as capturas de cada cenário.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { assertNoOverflow } = require('./_web-harness.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { erroInterrompido } = require('./_rota-interrompida.js');

const SCREENS = [
  { label: '390', viewport: IPHONE_VIEWPORT, mobile: true },
  { label: '1440', viewport: DESKTOP_VIEWPORT, mobile: false },
];
const nbsp = (/** @type {string} */ text) => text.replace(/\u00a0/g, ' ');

/** @param {import('node:test').TestContext} t @param {typeof SCREENS[number]} screen @param {(data: any, state: {skipped: boolean}) => any} [reshape] */
async function open(t, screen, reshape) {
  try { await (await launchShared(webkit, { headless: true })).close(); } catch {
    t.skip('WebKit indisponível');
    return null;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(webkit, { headless: true });
  const context = await browser.newContext({ viewport: screen.viewport, hasTouch: screen.mobile, isMobile: screen.mobile });
  const page = await context.newPage();
  let fechando = false;
  t.after(async () => {
    fechando = true;
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  /** @type {any[]} */ const posts = [];
  const state = { skipped: false };
  await page.route('**/api/agendamentos', async route => {
    try {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: reshape ? reshape(json, state) : json });
    } catch (erro) {
      if (fechando && erroInterrompido(erro)) return;
      throw erro;
    }
  });
  await page.route('**/api/schedule-skip', async route => {
    posts.push(JSON.parse(route.request().postData() || '{}'));
    state.skipped = true;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, nextDate: '2026-07-18' }) });
  });
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/agendamentos`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ag-content').waitFor({ state: 'visible', timeout: 15000 });
  return { page, posts, errors };
}

/** @param {import('playwright').Page} page @param {string} id @param {boolean} mobile */
async function openFicha(page, id, mobile) {
  const summary = page.locator(`.ag-row[data-id="${id}"] > summary`);
  if (mobile) await summary.tap(); else await summary.click();
  await page.locator(`.ag-row[data-id="${id}"] .ag-ficha`).waitFor();
}

/** @param {import('playwright').Page} page @param {string} name @param {import('playwright').Locator|null} [focus] rola até o trecho antes de capturar */
async function shot(page, name, focus = null) {
  if (focus) await focus.scrollIntoViewIfNeeded();
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, name + '.png'), fullPage: false });
}

for (const screen of SCREENS) {
  test(`agendamentos ${screen.label}: média paga na ficha com 2+ pagamentos, tooltip e escala nível 4`, async t => {
    const env = await open(t, screen);
    if (!env) return;
    const { page } = env;
    await openFicha(page, 'condominio', screen.mobile);
    const ficha = page.locator('.ag-row[data-id="condominio"] .ag-ficha');
    const avg = ficha.locator('.ag-avg');
    assert.match(nbsp(await avg.locator('.ag-avg-lbl').innerText()), /^Média paga · últimos 4 pagamentos$/);
    assert.equal(nbsp(await avg.locator('.prv').innerText()), 'R$ 706,25', 'média de 714, 716, 715 e 680 reais');
    const badge = avg.locator('.sched-label--up');
    assert.equal(nbsp(await badge.innerText()), '+R$ 26,25', 'selo para cima, como na tabela');
    const tip = nbsp(await avg.locator('.prv').getAttribute('data-tooltip') || '');
    assert.match(tip, /4 vinculados listados na tabela/);
    assert.match(tip, /Valor agendado: R\$ 680,00/);
    assert.equal(await avg.locator('.ag-avg-lbl').getAttribute('data-tooltip'), await avg.locator('.prv').getAttribute('data-tooltip'));
    // Nível 4 da escala monetária: 14px no desktop, 13px no telefone; nunca acima do valor agendado.
    const size = await avg.locator('.prv').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.equal(size, screen.mobile ? 13 : 14);
    const scheduled = await page.locator('.ag-row[data-id="condominio"] > summary .ag-amount .prv').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(size <= scheduled, `média (${size}px) não passa do valor agendado (${scheduled}px)`);
    await assertNoOverflow(page, { label: `ficha com média ${screen.label}` });
    await shot(page, `ficha-media-${screen.label}`, ficha.locator('.ag-pay'));
  });

  test(`agendamentos ${screen.label}: sem média com 0 ou 1 pagamento e sem Pular em data única`, async t => {
    const env = await open(t, screen);
    if (!env) return;
    const { page } = env;
    await openFicha(page, 'aluguel', screen.mobile); // 1 pagamento vinculado
    assert.equal(await page.locator('.ag-row[data-id="aluguel"] .ag-pay').count(), 1);
    assert.equal(await page.locator('.ag-avg').count(), 0, 'com 1 pagamento não há média');
    await shot(page, `ficha-sem-media-1-pagamento-${screen.label}`, page.locator('.ag-row[data-id="aluguel"] .ag-pay'));
    await openFicha(page, 'plano', screen.mobile); // nenhum pagamento
    assert.equal(await page.locator('.ag-row[data-id="plano"] .ag-avg').count(), 0, 'sem pagamentos não há média');
    assert.equal(await page.locator('.ag-row[data-id="plano"] [data-ag-skip]').count(), 1, 'recorrente ativo tem Pular');
    await openFicha(page, 'notebook', screen.mobile); // data única
    assert.equal(await page.locator('.ag-row[data-id="notebook"] [data-ag-skip]').count(), 0, 'data única não tem Pular');
    assert.equal(await page.locator('.ag-done [data-ag-skip]').count(), 0, 'concluídos não têm Pular');
  });

  test(`agendamentos ${screen.label}: Pular confirma, envia a data esperada, avisa e recarrega os dados`, async t => {
    const env = await open(t, screen, (data, state) => {
      if (state.skipped) {
        const item = data.items.find((/** @type {any} */ i) => i.id === 'plano');
        item.next = { ...item.next, date: '2026-07-18', dueDate: '2026-07-18' };
      }
      return data;
    });
    if (!env) return;
    const { page, posts } = env;
    const before = await page.evaluate(() => fetch('/api/agendamentos').then(r => r.json()));
    const plano = before.items.find((/** @type {any} */ i) => i.id === 'plano');
    await openFicha(page, 'plano', screen.mobile);
    const button = page.locator('.ag-row[data-id="plano"] [data-ag-skip]');
    assert.equal(await button.getAttribute('aria-label'), 'Pular agendamento Plano de saúde familiar');
    // Cancelar não envia nada.
    await button.click();
    await page.locator('[role="alertdialog"]').waitFor();
    await shot(page, `dialogo-pular-${screen.label}`);
    assert.match(await page.locator('[role="alertdialog"]').innerText(), /Pular agendamento/);
    await page.locator('[role="alertdialog"] button', { hasText: /Cancelar/ }).click();
    assert.equal(posts.length, 0);
    // Confirmar.
    await button.click();
    await page.locator('[role="alertdialog"] button', { hasText: 'Pular ocorrência' }).click();
    await page.locator('.toast, #toast').filter({ hasText: 'Agendamento pulado. Próxima data:' }).first().waitFor();
    assert.deepEqual(posts, [{ id: 'plano', date: plano.next.dueDate }]);
    await page.waitForFunction(() => /18\/07|18 de jul/i.test(document.querySelector('.ag-row[data-id="plano"]')?.textContent || ''));
    assert.equal(await page.locator('.ag-row[data-id="plano"]').getAttribute('open'), '', 'a ficha continua aberta');
  });
}
