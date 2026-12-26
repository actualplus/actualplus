'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { AxeBuilder } = require('@axe-core/playwright');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');

/** @param {any} t @param {boolean} [mobile] @param {{width:number,height:number}} [viewport] */
async function setup(t, mobile = false, viewport = mobile ? IPHONE_VIEWPORT : DESKTOP_VIEWPORT) {
  let browser;
  try { browser = await launchShared(mobile ? webkit : chromium, mobile ? { headless: true } : chromiumLaunchOptions()); }
  catch (error) { if (!mobile) throw error; t.skip('WebKit unavailable'); return null; }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const errors = [];
  t.after(async () => {
    // O fechamento cancela o prefetch no WebKit; julgue os erros do fluxo antes dele.
    const duringRun = errors.slice();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(duringRun, [], 'no application runtime errors');
  });
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  return { page, base: 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port };
}

async function assertAccessible(page) {
  await page.waitForTimeout(800); // Audit settled colors after the route transition.
  await page.evaluate(() => document.fonts.ready);
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  assert.deepEqual(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) })), []);
}

/** @type {Array<[string, boolean, {width:number, height:number}]>} */
const screens = [['desktop', false, DESKTOP_VIEWPORT], ['iPhone WebKit', true, IPHONE_VIEWPORT],
  ['small WebKit', true, { width: 320, height: 844 }]];
for (const [label, mobile, viewport] of screens) {
  test('installments forecast → month → aligned accessible details: ' + label, async t => {
    const qa = await setup(t, mobile, viewport); if (!qa) return;
    const { page, base } = qa;
    await page.goto(base + '/dashboard');
    // Telefone: o Fluxo é uma aba do card integrado.
    const abaFluxo = page.locator('#dash-hub-tabs [data-hub-view="flow"]');
    if (mobile) await abaFluxo.click();
    await page.locator('#dash-mes-timeline .tl-card').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#dash-installments').count(), 0);
    await page.goto(base + '/forecast');
    const summary = page.locator('#fc-installments');
    await summary.waitFor({ state: 'visible' });
    // Mesmo card e tabela dos vizinhos: parcela é saída, com contagem e total.
    const card = summary.locator('.card.rpt-card');
    assert.equal(await card.count(), 1);
    // A nota de escopo acompanha a tabela; um teto de prosa deixava quase
    // dois terços do quadro vazios no desktop.
    await page.evaluate(() => document.fonts.ready);
    const noteWidth = await summary.locator('.dtable-note').evaluate(el => ({
      note: el.getBoundingClientRect().width,
      table: el.parentElement.querySelector('.dtable').getBoundingClientRect().width,
    }));
    assert.ok(Math.abs(noteWidth.note - noteWidth.table) <= 1,
      'installments scope note uses the available card width: ' + JSON.stringify(noteWidth));
    assert.deepEqual(await summary.locator('.dtable-hd > span').allTextContents(), ['', 'Mês', 'Parcelas', 'Valor']);
    assert.match(semNbsp(await summary.locator('.dtable-row--total').innerText()), /Total geral\s+2\s+−R\$ 350,00/);
    const gap = await page.evaluate(() => {
      const own = document.querySelector('#fc-installments .card').getBoundingClientRect();
      const next = document.querySelector('.fc-tables-grid .card').getBoundingClientRect();
      return Math.round(next.top - own.bottom);
    });
    assert.ok(gap >= 8, 'installments card keeps the card gap before the next card: ' + gap);
    // O mês abre as parcelas no próprio card, recolhido por padrão e sem
    // mandar para Transações.
    assert.equal(await summary.locator('a').count(), 0, 'no link to Transações');
    const month = summary.locator('details.fc-inst-month').first();
    assert.equal(await month.getAttribute('open'), null, 'months start collapsed');
    assert.equal(await month.locator('.fc-inst-items').isVisible(), false);
    if (mobile) await month.locator('summary').tap(); else { await month.locator('summary').focus(); await page.keyboard.press('Enter'); }
    await month.locator('.fc-inst-items li').first().waitFor({ state: 'visible' });
    assert.match(semNbsp(await month.locator('.fc-inst-items').innerText()), /09\/07[\s\S]*AMZN MKTP BR\*2X4F91[\s\S]*2\/3[\s\S]*−R\$ 175,00/);
    assert.ok((await month.locator('summary').boundingBox()).height >= 44, 'month row is a 44px touch target');
    assert.equal(page.url(), base + '/forecast');
    // Saldo nos próximos 60 dias: parcela já lançada leva o chip, só leitura.
    // A compra parcelada é linha da visão de caixa; no saldo bancário, a padrão,
    // ela está dentro da fatura do cartão.
    const projection = page.locator('#fc-projecao');
    await projection.locator('#fc-cash-view').selectOption('caixa');
    const projectionChip = projection.locator('.txn-installment > summary');
    await projectionChip.scrollIntoViewIfNeeded();
    assert.equal(await projection.locator('.txn-installment-chip').innerText(), '2/3');
    if (mobile) await projectionChip.tap(); else { await projectionChip.focus(); await page.keyboard.press('Enter'); }
    const projectionPanel = projection.locator('.txn-installment-panel');
    await projectionPanel.waitFor({ state: 'visible' });
    assert.match(await projectionPanel.innerText(), /Parcela 2 de 3/);
    assert.doesNotMatch(await projectionPanel.innerText(), /altera as/, 'read-only table promises no joint edit');
    const projectionBox = await projectionPanel.boundingBox();
    assert.ok(projectionBox.x >= 0 && projectionBox.x + projectionBox.width <= viewport.width, 'projection details stay inside viewport');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await assertAccessible(page);
    await page.screenshot({ path: '/tmp/actualplus-installments-forecast-' + (mobile ? viewport.width : 'desktop') + '.png', fullPage: true });
    await page.goto(base + '/transacoes?parceladas=1&de=2026-07-09&ate=2026-07-09&fatura=2026-07');
    assert.equal(await page.locator('#f-installments').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('#trx-list').innerText(), /futuro/);
    if (mobile) {
      // No telefone o chip mora na folha da linha (a lista tem só duas linhas).
      const row = page.locator('#trx-list .txn-row', { hasText: 'Compra online' }).first();
      await row.locator('[data-txn-sheet]').click();
      const sheet = page.locator('dialog.txn-sheet[open]');
      await sheet.locator('.txn-installment-chip').waitFor();
      assert.equal(await sheet.locator('.txn-installment-chip').innerText(), '2/3');
      assert.match(await sheet.locator('.txn-sheet-hint').innerText(), /altera as 3 parcelas desta compra/);
      const toggle = sheet.locator('.txn-installment > summary');
      assert.match(await toggle.getAttribute('data-tooltip') || '', /Parcela 2 de 3/,
        'o chip 2/3 precisa de tooltip dizendo de que parcela se trata');
      await toggle.tap();
      const panel = sheet.locator('.txn-installment-panel');
      await panel.waitFor({ state: 'visible' });
      assert.match(await panel.innerText(), /3 de 3 parcelas identificadas/);
      const hit = await toggle.boundingBox(); assert.ok(hit.width >= 44 && hit.height >= 44);
    } else {
      await page.locator('#trx-list .txn-installment-chip').waitFor();
      assert.equal(await page.locator('#trx-list .txn-installment-chip').innerText(), '2/3');
      const toggle = page.locator('#trx-list .txn-installment > summary');
      assert.match(await toggle.getAttribute('data-tooltip') || '', /Parcela 2 de 3/,
        'o chip 2/3 precisa de tooltip dizendo de que parcela se trata');
      const description = page.locator('#trx-list .txn-desc-text');
      const descriptionBox = await description.boundingBox();
      const chipBox = await toggle.boundingBox();
      assert.ok(chipBox.y < descriptionBox.y + descriptionBox.height && chipBox.y + chipBox.height > descriptionBox.y,
        'chip shares the first description line instead of adding a line');
      assert.ok(chipBox.x >= descriptionBox.x + descriptionBox.width - 1, 'chip follows the description');
      await toggle.focus(); await page.keyboard.press('Enter');
      const panel = page.locator('#trx-list .txn-installment-panel');
      await panel.waitFor({ state: 'visible' });
      assert.match(await panel.innerText(), /3 de 3 parcelas identificadas/);
      assert.match(await panel.innerText(), /altera as 3 parcelas desta compra/);
      const box = await panel.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, 'details stay inside viewport');
      const hit = await toggle.boundingBox(); assert.ok(hit.width >= 44 && hit.height >= 44);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await assertAccessible(page);
    await page.screenshot({ path: '/tmp/actualplus-installments-' + (mobile ? viewport.width : 'desktop-final') + '.png' });
  });
}

test('editing one visible installment updates all rendered months and clears cached financial pages', async t => {
  const qa = await setup(t); if (!qa) return;
  const { page, base } = qa;
  const payloads = structuredClone(fixtures.transacoesByMonth);
  const ids = ['u3', 'installment-2', 'installment-3'];
  await page.route('**/api/transacoes?*', route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    return route.fulfill({ json: { ok: true, ...payloads[month] } });
  });
  await page.route('**/api/categories', route => route.fulfill({ json: { ok: true, categories: [{ id: 'shopping', name: 'Compras', group: 'Despesas' }] } }));
  await page.route('**/api/transaction-*', route => {
    const body = route.request().postDataJSON();
    for (const payload of Object.values(payloads)) for (const row of payload.transactions) {
      if (!ids.includes(row.id)) continue;
      if (body.notes) { row.notes = body.notes; row.description = body.notes; }
      else { row.categoryId = body.categoryId; row.categoryName = 'Compras'; }
    }
    return route.fulfill({ json: { ok: true, notes: body.notes, ids, applied: 3, months: ['2026-06', '2026-07', '2026-08'] } });
  });
  await page.goto(base + '/transacoes?parceladas=1&de=2026-06-01&ate=2026-08-31');
  await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-installment').length === 3);
  await page.evaluate(() => cachedFetch('/api/dashboard?month=2026-06'));
  await page.locator('[data-desc-edit="u3"]').click();
  assert.match(await page.locator('.txn-desc-input').getAttribute('aria-description'), /3 parcelas/);
  await page.locator('.txn-desc-input').fill('Notebook');
  await page.locator('.txn-desc-input').press('Enter');
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#trx-list [data-desc-edit]')).every(el => el.textContent === 'Notebook'));
  assert.equal(await page.locator('[data-desc-edit]').count(), 3);
  // A edição repinta a lista ao reler os meses; termine essa atualização
  // antes de iniciar o próximo editor, cujo catálogo chega de forma assíncrona.
  await page.waitForLoadState('networkidle');
  await page.locator('[data-cat-edit="installment-2"]').click();
  await page.locator('.txn-cat-select').selectOption('shopping');
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#trx-list [data-cat-edit]')).every(el => el.textContent?.includes('Compras')));
  assert.equal(await page.locator('[data-cat-edit]').count(), 3);
  assert.equal(await page.evaluate(async () => {
    const record = await /** @type {any} */ (window)._get('/api/dashboard?month=2026-06'); return record === null;
  }), true, 'editing clears the previously cached dashboard');
});

test('Parceladas is one choice of the type chips, never pressed together with another', async t => {
  const qa = await setup(t, true); if (!qa) return;
  const { page, base } = qa;
  const pressed = () => page.locator('.trx-fchips .chip-tog[aria-pressed="true"]').allTextContents();
  await page.goto(base + '/transacoes');
  await page.locator('#trx-list .txn-row').first().waitFor();
  await page.locator('#f-toggle').tap();
  assert.deepEqual(await pressed(), ['Tudo']);

  await page.locator('#f-installments').tap();
  assert.deepEqual(await pressed(), ['Parceladas']);
  assert.equal(new URL(page.url()).searchParams.get('parceladas'), '1');
  const rows = await page.locator('#trx-list .txn-row').count();
  assert.ok(rows > 0, 'only installments listed');
  await page.locator('#trx-list .txn-row').first().locator('[data-txn-sheet]').tap();
  await page.locator('dialog.txn-sheet[open] .txn-installment-chip').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.txn-sheet[open]'));

  // Outro tipo assume a seleção e leva o recorte de parceladas (e a URL) junto.
  await page.locator('.chip-tog[data-kind="out"]').tap();
  assert.deepEqual(await pressed(), ['Saídas']);
  assert.equal(new URL(page.url()).search, '');
  assert.ok(await page.locator('#trx-list .txn-row').count() > rows, 'list is no longer cut to installments');

  // Soltar Parceladas devolve a seleção a Tudo: a fila nunca fica sem escolha.
  await page.locator('#f-installments').tap();
  assert.deepEqual(await pressed(), ['Parceladas']);
  await page.locator('#f-installments').tap();
  assert.deepEqual(await pressed(), ['Tudo']);

  // O link da Projeção chega com o recorte ligado: a página já abre sem Tudo.
  await page.goto(base + '/transacoes?parceladas=1&fatura=2026-07&de=2026-07-09&ate=2026-07-09');
  await page.locator('#trx-list [data-txn-sheet]').first().waitFor();
  assert.deepEqual(await pressed(), ['Parceladas']);
  await page.locator('#f-toggle').tap();
  await page.locator('.chip-tog[data-kind="all"]').tap();
  assert.deepEqual(await pressed(), ['Tudo']);
  assert.equal(new URL(page.url()).searchParams.get('parceladas'), null);
  assert.equal(new URL(page.url()).searchParams.get('fatura'), null);
});
